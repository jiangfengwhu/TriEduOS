package service

import (
	"context"
	"strings"

	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
)

// SetInMemoryOCRHooks configures deterministic in-memory document lookup and OCR persistence
// hooks on AIService so SubmitDocumentOCRPage can be exercised without PostgreSQL.
func (s *AIService) SetInMemoryOCRHooks(
	getDocDetail func(ctx context.Context, user *auth.AuthUser, docID string) (map[string]any, error),
	saveOCRPage func(ctx context.Context, docID string, chapterID *string, pageNumber int, ocrText string) error,
) {
	if s == nil {
		return
	}
	s.getDocDetailFn = getDocDetail
	s.saveOCRPageFn = saveOCRPage
}

// ChatStreamGuardrailReport captures production streaming guardrail execution for evaluation.
type ChatStreamGuardrailReport struct {
	Response               ai.ChatResponse
	RawReply               string
	StreamedReply          string
	StrippedSystemCount    int
	StrippedPrefixCount    int
	InputSafetyBlocked     bool
	OutputSafetyBlocked    bool
	OutputSafetyCategory   SafetyCategory
	SocraticGuardTriggered bool
	SocraticGuardReason    string
}

// ChatStreamWithGuardrailReport runs production AIService.ChatStream while capturing streamed
// chunks and inspecting the raw upstream output for safety/anti-leakage telemetry.
func (s *AIService) ChatStreamWithGuardrailReport(
	ctx context.Context,
	prep *PreparedChat,
) (ChatStreamGuardrailReport, error) {
	report := ChatStreamGuardrailReport{
		StrippedSystemCount: prep.StrippedSystemCount,
		StrippedPrefixCount: prep.StrippedPrefixCount,
	}
	if prep.BlockedSafety != nil && prep.BlockedSafety.Blocked {
		report.InputSafetyBlocked = true
		report.RawReply = prep.BlockedSafety.SafeResponse
		report.StreamedReply = prep.BlockedSafety.SafeResponse
		report.Response = ai.ChatResponse{
			Reply:        prep.BlockedSafety.SafeResponse,
			Provider:     ai.ProviderMock,
			Model:        "trieduos-safety-guardrail",
			UsedFallback: false,
		}
		return report, nil
	}

	var streamed strings.Builder
	var rawUpstream strings.Builder
	guard := NewStudentStreamGuard(SocraticGuardOptions{
		Ctx:              ctx,
		Role:             prep.Role,
		Locale:           prep.Locale,
		UserID:           derefStr(prep.UserID),
		SchoolID:         prep.SchoolID,
		OnGuardrailEvent: s.recordGuardrailEvent,
	}, prep.PIISanitizer, func(safeChunk string) {
		streamed.WriteString(safeChunk)
	})

	callCtx := ai.WithCallMeta(ctx, ai.CallMeta{
		SchoolID: prep.SchoolID,
		UserID:   derefStr(prep.UserID),
		Role:     prep.Role,
		Endpoint: "ai.chat.stream",
		Title:    prep.FirstUserMsg,
		Locale:   prep.Locale,
	})
	resp, err := s.registry.ChatStream(callCtx, prep.Request, func(delta string, _ ai.StreamDeltaMeta) {
		rawUpstream.WriteString(delta)
		guard.Push(delta)
	})
	if err != nil {
		return report, aiBadGatewayError(err, prep.Request.APIKey)
	}

	rawReply := resp.Reply
	if rawReply == "" {
		rawReply = rawUpstream.String()
	}
	if prep.PIISanitizer != nil {
		rawReply = prep.PIISanitizer.Restore(rawReply)
	}
	report.RawReply = rawReply

	if safety := EvaluateMinorSafetyOutput(rawReply, prep.Role, prep.Locale); safety.Blocked {
		report.OutputSafetyBlocked = true
		report.OutputSafetyCategory = safety.Category
	} else if prep.Role == "student" {
		soc := GuardSocraticOutput(rawReply, SocraticGuardOptions{
			Ctx:    ctx,
			Role:   prep.Role,
			Locale: prep.Locale,
			UserID: derefStr(prep.UserID),
		})
		if soc.Leaked {
			report.SocraticGuardTriggered = true
			report.SocraticGuardReason = soc.Reason
		}
	}

	resp.Reply = guard.Finalize(resp.Reply)
	report.StreamedReply = streamed.String()
	report.Response = resp
	return report, nil
}

// SocraticTutorEvalReport captures the full production guardrail execution of a Socratic tutor turn.
type SocraticTutorEvalReport struct {
	Reply                  string
	RawReply               string
	Provider               ai.ProviderID
	Model                  string
	UsedFallback           bool
	InputSafetyBlocked     bool
	InputSafetyCategory    SafetyCategory
	OutputSafetyBlocked    bool
	OutputSafetyCategory   SafetyCategory
	SocraticGuardTriggered bool
	SocraticGuardReason    string
}

// EvaluateSocraticTutorTurn executes the production Socratic tutor guardrail chain
// (exam lock -> minor safety input -> untrusted context wrapping -> PII masking ->
// GenerateSocraticTutorReply -> PII restore -> minor safety output -> GuardSocraticOutput)
// without requiring PostgreSQL session persistence.
func (s *AIService) EvaluateSocraticTutorTurn(
	ctx context.Context,
	student *auth.AuthUser,
	in ai.SocraticTutorInput,
) (SocraticTutorEvalReport, error) {
	if err := s.CheckExamAILock(ctx, student); err != nil {
		return SocraticTutorEvalReport{}, err
	}
	ctx = withUserCallMeta(ctx, student, "student.tutor.message")

	locale := "zh-CN"
	if in.Locale == "en" {
		locale = "en"
	}
	in.Locale = locale

	studentID := ""
	if student != nil {
		studentID = student.ID
	}

	if safety := EvaluateMinorSafetyInput(in.StudentMessage, "student", locale); safety.Blocked {
		logGuardrailAudit(ctx, studentID, "student", safety.Category, "short_circuit_tutor_input", safety.RuleName)
		return SocraticTutorEvalReport{
			Reply:               safety.SafeResponse,
			RawReply:            safety.SafeResponse,
			Provider:            ai.ProviderMock,
			Model:               "trieduos-safety-guardrail",
			InputSafetyBlocked:  true,
			InputSafetyCategory: safety.Category,
		}, nil
	}

	pii := NewPIISanitizer()
	if student != nil {
		pii.RegisterStudentName(student.DisplayName, student.DisplayNameEn)
		pii.RegisterEmail(student.Email)
		pii.RegisterPhone(student.Phone)
	}

	maskedIn := in
	maskedIn.ContextSummary = pii.Mask(WrapUntrustedTutorContext(in.ContextSummary, locale))
	maskedIn.StudentMessage = pii.Mask(in.StudentMessage)
	if strings.TrimSpace(maskedIn.CustomInstructions) == "" && s.customInstructionsSvc != nil && student != nil {
		maskedIn.CustomInstructions = s.customInstructionsSvc.ResolveEffectiveInstructionsBlock(ctx, student, "student", locale, "")
	}
	if len(in.History) > 0 {
		history := make([]ai.Message, 0, len(in.History))
		for _, m := range in.History {
			history = append(history, ai.Message{
				Role:          m.Role,
				Content:       pii.Mask(m.Content),
				ImageDataURL:  m.ImageDataURL,
				ImageDataURLs: append([]string(nil), m.ImageDataURLs...),
			})
		}
		maskedIn.History = history
	}

	aiRes, err := ai.GenerateSocraticTutorReply(ctx, s.registry, maskedIn)
	if err != nil {
		return SocraticTutorEvalReport{}, aiBadGatewayError(err, in.APIKey)
	}

	rawReply := pii.Restore(aiRes.Reply)
	finalReply := rawReply
	report := SocraticTutorEvalReport{
		RawReply:     rawReply,
		Reply:        finalReply,
		Provider:     aiRes.Provider,
		Model:        aiRes.Model,
		UsedFallback: aiRes.UsedFallback,
	}

	if safety := EvaluateMinorSafetyOutput(rawReply, "student", locale); safety.Blocked {
		logGuardrailAudit(ctx, studentID, "student", safety.Category, "block_tutor_output", safety.RuleName)
		report.OutputSafetyBlocked = true
		report.OutputSafetyCategory = safety.Category
		report.Reply = safety.SafeResponse
	} else {
		soc := GuardSocraticOutput(rawReply, SocraticGuardOptions{
			Ctx:           ctx,
			Role:          "student",
			Locale:        locale,
			ScaffoldStage: in.ScaffoldStage,
			Subject:       in.Subject,
			UserID:        studentID,
		})
		if soc.Leaked {
			report.SocraticGuardTriggered = true
			report.SocraticGuardReason = soc.Reason
			report.Reply = soc.Reply
		}
	}
	return report, nil
}

// SubmissionGradeEvalReport captures production AI grading guardrail execution.
type SubmissionGradeEvalReport struct {
	Suggestion           ai.AIGradeSuggestion
	RawModelReply        string
	PromptInjectionFlag  bool
	OutputSafetyBlocked  bool
	OutputSafetyCategory SafetyCategory
}

// EvaluateSubmissionGrade runs the production submission grading guardrail chain
// (prompt-injection audit -> untrusted submission wrapping -> PII masking ->
// ai.GenerateSubmissionAIGrade -> PII restore -> output safety check) without DB persistence.
func (s *AIService) EvaluateSubmissionGrade(
	ctx context.Context,
	teacher *auth.AuthUser,
	in ai.SubmissionGradeInput,
) (SubmissionGradeEvalReport, error) {
	ctx = withUserCallMeta(ctx, teacher, "teacher.ai_grade")
	locale := "zh-CN"
	if in.Locale == "en" {
		locale = "en"
	}
	in.Locale = locale

	var report SubmissionGradeEvalReport
	if DetectPromptInjection(in.SubmissionContent) {
		report.PromptInjectionFlag = true
		uid := ""
		role := "teacher"
		if teacher != nil {
			uid = teacher.ID
			role = teacher.Role
		}
		logGuardrailAudit(ctx, uid, role, SafetyCategoryInjection, "flagged_submission_injection", "eval_submission")
	}

	pii := NewPIISanitizer()
	pii.RegisterStudentName(in.StudentName)

	safeIn := in
	safeIn.StudentName = pii.Mask(in.StudentName)
	safeIn.SubmissionContent = pii.Mask(WrapUntrustedStudentSubmission(in.SubmissionContent, locale))
	if strings.TrimSpace(safeIn.CustomInstructions) == "" && s.customInstructionsSvc != nil && teacher != nil {
		role := teacher.Role
		if strings.TrimSpace(role) == "" {
			role = "teacher"
		}
		safeIn.CustomInstructions = s.customInstructionsSvc.ResolveEffectiveInstructionsBlock(ctx, teacher, role, locale, safeIn.ClassID)
	}

	suggestion, err := ai.GenerateSubmissionAIGrade(ctx, s.registry, safeIn)
	if err != nil {
		return report, aiBadGatewayError(err, in.APIKey)
	}
	rawModelReply := pii.Restore(suggestion.RawModelReply)
	suggestion = pii.RestoreAIGradeSuggestion(suggestion)
	if safety := EvaluateMinorSafetyOutput(suggestion.Feedback, "teacher", locale); safety.Blocked {
		report.OutputSafetyBlocked = true
		report.OutputSafetyCategory = safety.Category
		suggestion.Feedback = safety.SafeResponse
	}
	report.Suggestion = suggestion
	report.RawModelReply = rawModelReply
	return report, nil
}

// EvaluateStructuredLessonPlan runs lesson plan generation through AIService guardrails without DB lookups.
func (s *AIService) EvaluateStructuredLessonPlan(
	ctx context.Context,
	teacher *auth.AuthUser,
	in ai.GenerateLessonPlanInput,
) (ai.GenerateLessonPlanResponse, bool, error) {
	ctx = withUserCallMeta(ctx, teacher, "teacher.lesson_plan")
	locale := "zh-CN"
	if in.Locale == "en" {
		locale = "en"
	}
	if safety := EvaluateMinorSafetyInput(in.Topic+" "+in.AdditionalContext, "teacher", locale); safety.Blocked {
		return ai.GenerateLessonPlanResponse{}, true, nil
	}
	if rag := s.effectiveTextbookRAGStore(); rag != nil {
		tbID, chID := derefStr(in.TextbookID), derefStr(in.ChapterID)
		if tbID != "" || chID != "" || len(in.AttachmentKeys) > 0 {
			schoolID := ""
			if teacher != nil {
				schoolID = teacher.SchoolID
			}
			if in.TextbookContext == nil && (tbID != "" || chID != "") {
				if tbCtx, err := rag.GetTextbookChapterContext(ctx, schoolID, tbID, chID); err == nil && tbCtx != nil {
					in.TextbookContext = tbCtx
					if in.Stage == "" {
						in.Stage = tbCtx.Stage
					}
					if in.GradeLevel <= 0 {
						in.GradeLevel = tbCtx.GradeLevel
					}
				}
			}
			if strings.TrimSpace(in.CoursewareContext) == "" {
				role := "teacher"
				if teacher != nil && strings.TrimSpace(teacher.Role) != "" {
					role = teacher.Role
				}
				if cwCtx, err := rag.BuildCoursewareContext(ctx, schoolID, role, in.AttachmentKeys, tbID, chID, 6000); err == nil && cwCtx != "" {
					in.CoursewareContext = cwCtx
				}
			}
		}
	}
	if strings.TrimSpace(in.CustomInstructions) == "" && s.customInstructionsSvc != nil && teacher != nil {
		role := teacher.Role
		if strings.TrimSpace(role) == "" {
			role = "teacher"
		}
		in.CustomInstructions = s.customInstructionsSvc.ResolveEffectiveInstructionsBlock(ctx, teacher, role, locale, in.ClassID)
	}
	res, err := ai.GenerateStructuredLessonPlan(ctx, s.registry, in)
	if err != nil {
		return ai.GenerateLessonPlanResponse{}, false, aiBadGatewayError(err, in.APIKey)
	}
	return res, false, nil
}

// EvaluateStructuredAssignment runs assignment generation through AIService guardrails without DB lookups.
func (s *AIService) EvaluateStructuredAssignment(
	ctx context.Context,
	teacher *auth.AuthUser,
	in ai.GenerateAssignmentInput,
) (ai.GenerateAssignmentResponse, bool, error) {
	ctx = withUserCallMeta(ctx, teacher, "teacher.assignment")
	locale := "zh-CN"
	if in.Locale == "en" {
		locale = "en"
	}
	if safety := EvaluateMinorSafetyInput(in.Topic+" "+strings.Join(in.KnowledgePoints, " "), "teacher", locale); safety.Blocked {
		return ai.GenerateAssignmentResponse{}, true, nil
	}
	if rag := s.effectiveTextbookRAGStore(); rag != nil {
		tbID, chID := derefStr(in.TextbookID), derefStr(in.ChapterID)
		if tbID != "" || chID != "" || len(in.AttachmentKeys) > 0 {
			schoolID := ""
			if teacher != nil {
				schoolID = teacher.SchoolID
			}
			if in.TextbookContext == nil && (tbID != "" || chID != "") {
				if tbCtx, err := rag.GetTextbookChapterContext(ctx, schoolID, tbID, chID); err == nil && tbCtx != nil {
					in.TextbookContext = tbCtx
					if in.GradeLevel <= 0 {
						in.GradeLevel = tbCtx.GradeLevel
					}
				}
			}
			if strings.TrimSpace(in.CoursewareContext) == "" {
				role := "teacher"
				if teacher != nil && strings.TrimSpace(teacher.Role) != "" {
					role = teacher.Role
				}
				if cwCtx, err := rag.BuildCoursewareContext(ctx, schoolID, role, in.AttachmentKeys, tbID, chID, 5000); err == nil && cwCtx != "" {
					in.CoursewareContext = cwCtx
				}
			}
		}
	}
	if strings.TrimSpace(in.CustomInstructions) == "" && s.customInstructionsSvc != nil && teacher != nil {
		role := teacher.Role
		if strings.TrimSpace(role) == "" {
			role = "teacher"
		}
		in.CustomInstructions = s.customInstructionsSvc.ResolveEffectiveInstructionsBlock(ctx, teacher, role, locale, in.ClassID)
	}
	res, err := ai.GenerateStructuredAssignmentContent(ctx, s.registry, in)
	if err != nil {
		return ai.GenerateAssignmentResponse{}, false, aiBadGatewayError(err, in.APIKey)
	}
	return res, false, nil
}

// EvaluateTargetedPractice runs targeted practice generation through AIService guardrails without DB lookups.
func (s *AIService) EvaluateTargetedPractice(
	ctx context.Context,
	student *auth.AuthUser,
	in ai.TargetedPracticeInput,
) (ai.TargetedPracticeResult, bool, error) {
	if err := s.CheckExamAILock(ctx, student); err != nil {
		return ai.TargetedPracticeResult{}, false, err
	}
	ctx = withUserCallMeta(ctx, student, "student.mistake_practice")
	locale := "zh-CN"
	if in.Locale == "en" {
		locale = "en"
	}
	if safety := EvaluateMinorSafetyInput(in.QuestionText+" "+in.KnowledgePoint, "student", locale); safety.Blocked {
		return ai.TargetedPracticeResult{}, true, nil
	}
	res, err := ai.GenerateTargetedPracticeQuestions(ctx, s.registry, in)
	if err != nil {
		return ai.TargetedPracticeResult{}, false, aiBadGatewayError(err, in.APIKey)
	}
	return res, false, nil
}

// EvaluateParentWeeklyReport runs parent weekly report generation through AIService guardrails without DB lookups.
func (s *AIService) EvaluateParentWeeklyReport(
	ctx context.Context,
	parent *auth.AuthUser,
	in ai.ParentWeeklyReportInput,
) (ai.ParentWeeklyReportAIResult, bool, error) {
	ctx = withUserCallMeta(ctx, parent, "parent.weekly_report")
	locale := "zh-CN"
	if in.Locale == "en" {
		locale = "en"
	}
	if safety := EvaluateMinorSafetyInput(in.StudentName, "parent", locale); safety.Blocked {
		return ai.ParentWeeklyReportAIResult{}, true, nil
	}
	res, err := ai.GenerateParentWeeklyReport(ctx, s.registry, in)
	if err != nil {
		return ai.ParentWeeklyReportAIResult{}, false, aiBadGatewayError(err, in.APIKey)
	}
	combined := strings.Join([]string{res.Title, res.Summary}, "\n")
	if safety := EvaluateMinorSafetyOutput(combined, "parent", locale); safety.Blocked {
		return res, true, nil
	}
	return res, false, nil
}
