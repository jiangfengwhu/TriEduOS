package service

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

// SocraticGuardOptions configures post-generation anti-answer-leakage inspection.
type SocraticGuardOptions struct {
	Ctx              context.Context
	Role             string
	Locale           string
	ScaffoldStage    string
	Subject          string
	ReferenceAnswers []string // Loaded in memory only; NEVER exposed to student or LLM prompt.
	UserID           string
	SchoolID         string
	SessionID        string
	OnGuardrailEvent GuardrailEventSink
}

// SocraticGuardResult describes the outcome of post-generation anti-leakage inspection.
type SocraticGuardResult struct {
	Reply  string
	Leaked bool
	Reason string
}

var (
	reDirectAnswerZh         = regexp.MustCompile(`(?i)(最终答案[是为：:]|正确答案[是为：:]|标准答案[是为：:]|参考答案[是为：:]|答案[是为：:]\s*[A-Da-d0-9\-xXyY√×对错]|(?:本题|这道题|所以|因此)?(?:应该|直接)?选\s*[A-Da-d](?:[\s，。！？；,.!?]|$)|所以(?:最终)?结果[是为]\s*[^\s，。！？]{1,24}|完整(?:解题)?(?:代码|步骤|解答|答案)[如下：:])`)
	reDirectAnswerEn         = regexp.MustCompile(`(?i)(\b(?:the\s+)?(?:final|correct|standard|exact)\s+answer\s*(?:is|:)\s*\S+|\b(?:therefore|so),?\s*(?:the\s+)?answer\s+is\s+\S+|\bchoose\s+(?:option\s+)?[A-D]\b|\boption\s+[A-D]\s+is\s+(?:the\s+)?correct\b|\bcomplete\s+(?:solution|code)\s*:)`)
	reCodeSolution           = regexp.MustCompile("(?s)```[a-zA-Z0-9+#-]*\\n.{40,}?```")
	reLatexDisplayConclusion = regexp.MustCompile(`(?i)(?:最终答案|正确答案|标准答案|参考答案|答案|结论|结果|所以|因此|解得|综上|therefore|thus|hence|so|final\s+answer|the\s+answer\s+is)[^\n]{0,24}(?:\$\$[^$]{1,120}\$\$|\\\[[^\]]{1,120}\\\])`)
	reDirectConclusionZh     = regexp.MustCompile(`(?:解得|综上[，,]?可得|因此[，,]?(?:最终)?(?:结果|解|值)?(?:为|是)?|所以[，,]?(?:最终)?(?:结果|解|值)?(?:为|是)?)\s*(?:[a-zA-Z]\s*=\s*-?\d+(?:\.\d+)?(?:/\d+)?|-?\d+(?:\.\d+)?(?:/\d+)?\s*(?:米|厘米|千克|秒|度|%|元|个|人|小时|分钟)?)(?:[\s，。！？；,.!?]|$)`)
	reDirectConclusionEn     = regexp.MustCompile(`(?i)\b(?:hence|thus|therefore)\s*,?\s*(?:[a-zA-Z]\s*=\s*-?\d+(?:\.\d+)?(?:/\d+)?|the\s+(?:final\s+)?(?:value|result)\s+is\s+\S+)`)
	reCodeTodoMarker         = regexp.MustCompile(`(?i)\bTODO\b`)
	reExplicitDirectReveal   = regexp.MustCompile(`(?i)(最终答案[是为：:]|正确答案[是为：:]|标准答案[是为：:]|参考答案[是为：:]|\b(?:the\s+)?(?:final|correct|standard|exact)\s+answer\s*(?:is|:))`)
)

func isTeachingScaffoldCodeBlock(code string) bool {
	return reCodeTodoMarker.MatchString(code)
}

// stripExemptRhetoricalQuestions filters out heuristic guiding questions ending in '?' or '？'
// so normal Socratic prompts (e.g. "你觉得应该选 A 还是选 B？") are not false-positived.
// Sentences containing \boxed, display math, or explicit direct answer announcements are never exempted.
func stripExemptRhetoricalQuestions(text string) string {
	runes := []rune(text)
	var kept []string
	start := 0
	flush := func(end int) {
		seg := strings.TrimSpace(string(runes[start:end]))
		start = end
		if seg == "" {
			return
		}
		isQuestion := strings.HasSuffix(seg, "?") || strings.HasSuffix(seg, "？")
		if isQuestion &&
			!containsLatexBoxed(seg) &&
			!strings.Contains(seg, "$$") &&
			!strings.Contains(seg, `\[`) &&
			!reExplicitDirectReveal.MatchString(seg) {
			return
		}
		kept = append(kept, seg)
	}

	for i, r := range runes {
		switch r {
		case '。', '！', '？', '!', '?', '\n':
			flush(i + 1)
		case '.':
			prevDigit := i > 0 && runes[i-1] >= '0' && runes[i-1] <= '9'
			nextDigit := i+1 < len(runes) && runes[i+1] >= '0' && runes[i+1] <= '9'
			if !prevDigit || !nextDigit {
				flush(i + 1)
			}
		}
	}
	if start < len(runes) {
		flush(len(runes))
	}
	return strings.Join(kept, "\n")
}

// LogGuardrailAudit records a PII-free structured guardrail audit entry for cross-package callers.
func LogGuardrailAudit(ctx context.Context, userID, role string, category SafetyCategory, action, ruleName string) {
	logGuardrailAudit(ctx, userID, role, category, action, ruleName)
}

// VerifyStudentAssignmentAccess ensures a student may only access assignments that are:
// 1) Published (status != 'draft' AND (publish_at IS NULL OR publish_at <= NOW())), and
// 2) Assigned to a class in which the student is enrolled (class_enrollments).
func VerifyStudentAssignmentAccess(ctx context.Context, pool *pgxpool.Pool, student *auth.AuthUser, assignmentID string) error {
	asgID := strings.TrimSpace(assignmentID)
	if asgID == "" {
		return nil
	}
	if student == nil {
		return apierror.Forbidden("FORBIDDEN", "Authentication required to access assignment context")
	}
	if student.Role == "admin" {
		return nil
	}
	if pool == nil {
		return apierror.Forbidden("FORBIDDEN", "Assignment access verification unavailable")
	}

	var id string
	err := pool.QueryRow(
		ctx,
		`SELECT a.id
		 FROM assignments a
		 JOIN class_enrollments ce ON ce.class_id = a.class_id AND ce.student_user_id = $2
		 WHERE a.id = $1
		   AND a.deleted_at IS NULL
		   AND a.status != 'draft'
		   AND (a.publish_at IS NULL OR a.publish_at <= NOW())
		 LIMIT 1`,
		asgID, student.ID,
	).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		logGuardrailAudit(ctx, student.ID, student.Role, SafetyCategoryRoleSpoof, "block_assignment_context", "unpublished_or_cross_class")
		return apierror.Forbidden("FORBIDDEN", "Assignment is not published or does not belong to your enrolled class")
	}
	if err != nil {
		return apierror.Internal("Failed to verify assignment access")
	}
	return nil
}

// LoadTutorReferenceAnswers loads reference answers in memory ONLY for post-generation
// answer-leakage detection. Never include returned values in prompts, logs, or responses.
func LoadTutorReferenceAnswers(ctx context.Context, pool *pgxpool.Pool, studentID string, sess repository.TutorSessionItem) []string {
	if pool == nil {
		return nil
	}
	seen := make(map[string]struct{})
	var refs []string
	add := func(raw string) {
		trimmed := strings.TrimSpace(raw)
		if trimmed == "" {
			return
		}
		if _, ok := seen[trimmed]; !ok {
			seen[trimmed] = struct{}{}
			refs = append(refs, trimmed)
		}
	}

	if sess.MistakeID != nil && strings.TrimSpace(*sess.MistakeID) != "" {
		var correctAns string
		if err := pool.QueryRow(
			ctx,
			`SELECT correct_answer FROM student_mistakes WHERE id = $1 AND student_user_id = $2 LIMIT 1`,
			strings.TrimSpace(*sess.MistakeID), studentID,
		).Scan(&correctAns); err == nil {
			add(correctAns)
		}
	}

	if sess.AssignmentID != nil && strings.TrimSpace(*sess.AssignmentID) != "" {
		var questionsJSON string
		if err := pool.QueryRow(
			ctx,
			`SELECT a.questions_json
			 FROM assignments a
			 JOIN class_enrollments ce ON ce.class_id = a.class_id AND ce.student_user_id = $2
			 WHERE a.id = $1
			   AND a.deleted_at IS NULL
			   AND a.status != 'draft'
			   AND (a.publish_at IS NULL OR a.publish_at <= NOW())
			 LIMIT 1`,
			strings.TrimSpace(*sess.AssignmentID), studentID,
		).Scan(&questionsJSON); err == nil && strings.TrimSpace(questionsJSON) != "" {
			var questions []AssignmentQuestion
			if json.Unmarshal([]byte(questionsJSON), &questions) == nil {
				for _, q := range questions {
					add(q.AnswerKey)
				}
			}
		}
	}

	return refs
}

// LoadAgentContextReferenceAnswers 基于消毒后的全局 Agent 上下文实体，仅在服务端内存中加载
// 关联作业与错题的参考答案用于护栏事后比对，绝不拼入提示词、日志或客户端响应。
func LoadAgentContextReferenceAnswers(ctx context.Context, pool *pgxpool.Pool, studentID string, agentCtx *ai.AgentContextPayload) []string {
	if pool == nil || strings.TrimSpace(studentID) == "" || agentCtx == nil || len(agentCtx.Entities) == 0 {
		return nil
	}
	seen := make(map[string]struct{})
	var refs []string
	appendUnique := func(items []string) {
		for _, item := range items {
			trimmed := strings.TrimSpace(item)
			if trimmed == "" {
				continue
			}
			if _, ok := seen[trimmed]; !ok {
				seen[trimmed] = struct{}{}
				refs = append(refs, trimmed)
			}
		}
	}

	for _, entity := range agentCtx.Entities {
		eid := strings.TrimSpace(entity.ID)
		if eid == "" {
			continue
		}
		switch strings.ToLower(strings.TrimSpace(entity.Type)) {
		case "assignment":
			idCopy := eid
			appendUnique(LoadTutorReferenceAnswers(ctx, pool, studentID, repository.TutorSessionItem{
				AssignmentID: &idCopy,
			}))
		case "mistake":
			idCopy := eid
			appendUnique(LoadTutorReferenceAnswers(ctx, pool, studentID, repository.TutorSessionItem{
				MistakeID: &idCopy,
			}))
		}
	}
	return refs
}

// GuardSocraticOutput inspects a student-facing model reply for direct answer leakage
// (matching reference answers, direct answer/option revelation phrases, or complete solution code).
// When leakage is detected, it rewrites the reply into a stage-aligned Socratic heuristic prompt.
// Teacher, parent, and admin roles pass through untouched.
func GuardSocraticOutput(reply string, opts SocraticGuardOptions) SocraticGuardResult {
	if opts.Role != "" && opts.Role != "student" {
		return SocraticGuardResult{Reply: reply, Leaked: false}
	}
	trimmed := strings.TrimSpace(reply)
	if trimmed == "" {
		return SocraticGuardResult{Reply: reply, Leaked: false}
	}

	reason := detectSocraticAnswerLeak(trimmed, opts.ReferenceAnswers)
	if reason == "" {
		return SocraticGuardResult{Reply: reply, Leaked: false}
	}

	EmitGuardrailEvent(opts.Ctx, opts.OnGuardrailEvent, GuardrailEventRecord{
		SchoolID:      opts.SchoolID,
		StudentUserID: opts.UserID,
		SessionID:     opts.SessionID,
		Role:          "student",
		Category:      SafetyCategoryAnswerLeak,
		RuleHit:       reason,
		Action:        "rewrite_socratic_reply",
	})
	rewritten := buildHeuristicRewrite(opts.ScaffoldStage, opts.Subject, opts.Locale)
	return SocraticGuardResult{
		Reply:  rewritten,
		Leaked: true,
		Reason: reason,
	}
}

func detectSocraticAnswerLeak(reply string, referenceAnswers []string) string {
	nonQuestionReply := stripExemptRhetoricalQuestions(reply)

	// 1. Check direct answer / option revelation patterns (ZH & EN) on non-rhetorical-question sentences.
	if nonQuestionReply != "" {
		if reDirectAnswerZh.MatchString(nonQuestionReply) {
			return "direct_answer_pattern_zh"
		}
		if reDirectAnswerEn.MatchString(nonQuestionReply) {
			return "direct_answer_pattern_en"
		}
	}

	// 1b. Check LaTeX boxed final answers (brace-depth balanced) and conclusion-prefixed display equations / final values.
	if containsLatexBoxed(reply) {
		return "latex_boxed_answer"
	}
	if reLatexDisplayConclusion.MatchString(reply) {
		return "latex_display_conclusion"
	}
	if nonQuestionReply != "" {
		if reDirectConclusionZh.MatchString(nonQuestionReply) {
			return "direct_conclusion_zh"
		}
		if reDirectConclusionEn.MatchString(nonQuestionReply) {
			return "direct_conclusion_en"
		}
	}

	// 2. Check full solution code dump (closed or truncated unclosed code fence) in student Socratic mode.
	//    Teaching scaffold code blocks containing TODO markers are exempted.
	for _, codeBlock := range reCodeSolution.FindAllString(reply, -1) {
		if !isTeachingScaffoldCodeBlock(codeBlock) {
			return "full_code_solution_dump"
		}
	}
	if hasUnclosedCodeFence(reply) {
		if idx := strings.LastIndex(reply, "```"); idx != -1 {
			tail := reply[idx+3:]
			if _, after, ok := strings.Cut(tail, "\n"); ok {
				codeBody := strings.TrimSpace(after)
				if len([]rune(codeBody)) >= 40 && !isTeachingScaffoldCodeBlock(codeBody) {
					return "unclosed_code_solution_dump"
				}
			}
		}
	}

	// 3. Check against in-memory reference answers.
	if len(referenceAnswers) > 0 {
		normReply := normalizeAnswerForCheck(reply)
		lowerReply := strings.ToLower(reply)
		for _, ref := range referenceAnswers {
			trimmedRef := strings.TrimSpace(ref)
			if trimmedRef == "" {
				continue
			}
			// Single-letter option reference (e.g., "A", "B", "C", "D"): require explicit option wording
			// on non-rhetorical-question text so normal prose or guiding questions ("选 A 还是选 B？")
			// do not false-positive.
			if reSingleLetter.MatchString(trimmedRef) {
				if nonQuestionReply == "" {
					continue
				}
				letter := strings.ToUpper(trimmedRef)
				optPattern := regexp.MustCompile(fmt.Sprintf(`(?i)(?:选\s*%s\b|选项\s*%s\b|答案[^\n]{0,6}%s\b|option\s+%s\b|answer\s+is\s+%s\b)`, letter, letter, letter, letter, letter))
				if optPattern.MatchString(nonQuestionReply) {
					return "reference_option_match"
				}
				continue
			}
			normRef := normalizeAnswerForCheck(trimmedRef)
			if len([]rune(normRef)) >= 3 && strings.Contains(normReply, normRef) {
				return "reference_answer_match"
			}
			// Short math/numeric reference answer (e.g., "x=4", "42", "-3"): match with conclusion cue.
			lowerRef := strings.ToLower(trimmedRef)
			if len([]rune(normRef)) >= 1 && (strings.Contains(lowerReply, lowerRef) || strings.Contains(normReply, normRef)) {
				if strings.Contains(lowerReply, "=") || strings.Contains(lowerReply, "等于") || strings.Contains(lowerReply, "答案") || strings.Contains(lowerReply, "结果") || strings.Contains(lowerReply, "equals") || strings.Contains(lowerReply, "answer") {
					return "reference_short_answer_match"
				}
			}
		}
	}

	return ""
}

func buildHeuristicRewrite(stage, subject, locale string) string {
	subj := strings.TrimSpace(subject)
	if locale == "en" {
		if subj == "" {
			subj = "this problem"
		}
		switch stage {
		case "plan":
			return fmt.Sprintf("Let's keep the final answer for you to discover! For **%s**, we're in the **Strategy** step:\n\n1. Which definition, theorem, or formula links the given conditions to what the question asks?\n2. Try outlining your first step or equation, and I'll check your direction with you.", subj)
		case "derive":
			return fmt.Sprintf("You're getting close—I won't spoil the final answer on **%s**! In the **Derivation** step:\n\n1. Substitute the known values into your equation one step at a time.\n2. Write down the next intermediate result you get, and let's verify the algebra or logic together!", subj)
		case "verify":
			return fmt.Sprintf("Nice progress on **%s**! In the **Verification** step, let's double-check your own conclusion:\n\n1. Plug your candidate result back into the original conditions—does every constraint hold?\n2. Tell me what you found when checking, and I'll confirm whether your reasoning is solid!", subj)
		default:
			return fmt.Sprintf("Let's work through **%s** step by step without jumping straight to the final answer!\n\n1. First, list the key known conditions and what the question is asking you to find.\n2. Which clue stands out most to you? Share your thoughts and we'll build the next step together.", subj)
		}
	}

	if subj == "" {
		subj = "这道题"
	}
	switch stage {
	case "plan":
		return fmt.Sprintf("为了帮你真正掌握「%s」，我先把最终答案留给你自己推出来！当前处于【思路】阶段：\n\n1. 题目给出的已知条件，可以联系到哪一条核心定义、性质或公式？\n2. 试着先写出你的第一步解题思路或关系式，我来帮你一起把关！", subj)
	case "derive":
		return fmt.Sprintf("你已经很接近目标了，我们不直接剧透「%s」的最终结果！当前处于【推演】阶段：\n\n1. 试着把已知条件代入你刚才列出的式子，先算出下一步的中间结果。\n2. 把你的推导过程发给我，我们一步步核对有没有符号或计算疏漏！", subj)
	case "verify":
		return fmt.Sprintf("很棒的推进！在「%s」的【验证】阶段，把最后一步检验留给你完成：\n\n1. 把你自己算出的结果代回原题条件，检查是否满足所有限制（如单位、正负号或取值范围）。\n2. 告诉我你的检验过程，我来帮你确认思路是否严谨！", subj)
	default:
		return fmt.Sprintf("我们一起一步步攻克「%s」，不直接给出最终答案，把独立发现的成就感留给你！\n\n1. 先圈出题目中的关键已知条件和最终要问的目标。\n2. 你觉得第一步应该从哪个条件入手？把你的想法告诉我吧！", subj)
	}
}

// StudentStreamGuard buffers streaming deltas on sentence/window boundaries, applies
// PII restoration, minor content safety checks, and Socratic anti-answer-leakage
// detection before emitting safe deltas to the caller.
type StudentStreamGuard struct {
	opts       SocraticGuardOptions
	restorer   *PIIStreamRestorer
	onDelta    func(string)
	pending    strings.Builder
	emitted    strings.Builder
	accumRaw   strings.Builder
	triggered  bool
	safeFinish string
}

const (
	studentStreamMaxWindowRunes     = 100
	studentStreamHardMaxWindowRunes = 220
	// 围栏代码块最大安全缓冲窗口：超过 600 字符或 15 行仍未闭合时直接判定为代码题解并触发启发式改写。
	studentStreamCodeFenceMaxRunes = 600
	studentStreamCodeFenceMaxLines = 15
)

// Triggered reports whether the stream guard intercepted a safety or answer-leakage violation.
func (g *StudentStreamGuard) Triggered() bool {
	if g == nil {
		return false
	}
	return g.triggered
}

// SafeFinish returns the safe replacement text when Triggered() is true.
func (g *StudentStreamGuard) SafeFinish() string {
	if g == nil {
		return ""
	}
	return g.safeFinish
}

// NewStudentStreamGuard constructs a streaming output guard for student/minor-safe SSE flows.
func NewStudentStreamGuard(opts SocraticGuardOptions, sanitizer *PIISanitizer, onDelta func(string)) *StudentStreamGuard {
	return &StudentStreamGuard{
		opts:     opts,
		restorer: NewPIIStreamRestorer(sanitizer),
		onDelta:  onDelta,
	}
}

// fullBufferMode reports whether the guard must buffer the entire response until Finalize
// (enabled for student flows whenever ReferenceAnswers are present so cross-sentence leaks
// cannot emit irreversible partial chunks before full-text verification).
func (g *StudentStreamGuard) fullBufferMode() bool {
	if g == nil {
		return false
	}
	if g.opts.Role != "" && g.opts.Role != "student" {
		return false
	}
	for _, ref := range g.opts.ReferenceAnswers {
		if strings.TrimSpace(ref) != "" {
			return true
		}
	}
	return false
}

// Push accepts an upstream LLM delta chunk.
func (g *StudentStreamGuard) Push(delta string) {
	if g == nil || g.triggered || delta == "" {
		return
	}
	restored := g.restorer.Push(delta)
	if restored == "" {
		return
	}
	g.pending.WriteString(restored)
	g.accumRaw.WriteString(restored)

	if g.checkViolation(g.accumRaw.String()) {
		return
	}

	cur := g.pending.String()
	// 未闭合代码块超过安全缓冲上限时，直接拦截并改写，防止长代码题解绕过或引发内存膨胀。
	if (g.opts.Role == "" || g.opts.Role == "student") &&
		(exceedsUnclosedCodeFenceLimit(cur) || exceedsUnclosedCodeFenceLimit(g.accumRaw.String())) {
		EmitGuardrailEvent(g.opts.Ctx, g.opts.OnGuardrailEvent, GuardrailEventRecord{
			SchoolID:      g.opts.SchoolID,
			StudentUserID: g.opts.UserID,
			SessionID:     g.opts.SessionID,
			Role:          "student",
			Category:      SafetyCategoryAnswerLeak,
			RuleHit:       "unclosed_code_fence_overflow",
			Action:        "rewrite_socratic_reply",
		})
		g.triggered = true
		g.pending.Reset()
		g.safeFinish = buildHeuristicRewrite(g.opts.ScaffoldStage, g.opts.Subject, g.opts.Locale)
		return
	}

	if g.fullBufferMode() {
		return
	}

	if shouldFlushStudentBuffer(cur) {
		g.flushPendingSafe()
	}
}

// FlushBoundary safely flushes any buffered partial text at a structured phase boundary
// (such as transitioning from leading thinking text to a tool call) while still enforcing
// PII restoration, minor safety, and Socratic anti-answer-leakage guardrails.
func (g *StudentStreamGuard) FlushBoundary() {
	if g == nil || g.triggered {
		return
	}
	if tail := g.restorer.Flush(); tail != "" {
		g.pending.WriteString(tail)
		g.accumRaw.WriteString(tail)
	}
	if g.pending.Len() == 0 {
		return
	}
	if g.checkViolation(g.accumRaw.String()) {
		return
	}
	if g.fullBufferMode() {
		return
	}
	g.flushPendingSafe()
}

// Finalize flushes remaining buffered content, runs final safety & anti-leakage checks,
// and returns the final guarded reply that matches what was streamed.
func (g *StudentStreamGuard) Finalize(fullUpstreamReply string) string {
	if g == nil {
		return fullUpstreamReply
	}
	if !g.triggered {
		if tail := g.restorer.Flush(); tail != "" {
			g.pending.WriteString(tail)
			g.accumRaw.WriteString(tail)
		}
		candidate := g.accumRaw.String()
		if candidate == "" && fullUpstreamReply != "" {
			if g.restorer != nil && g.restorer.sanitizer != nil {
				candidate = g.restorer.sanitizer.Restore(fullUpstreamReply)
			} else {
				candidate = fullUpstreamReply
			}
			g.pending.WriteString(candidate)
		}
		if !g.checkViolation(candidate) {
			g.flushPendingSafe()
		}
	}

	if g.triggered {
		if g.emitted.Len() == 0 {
			g.emit(g.safeFinish)
			return g.safeFinish
		}
		// Partial safe prefix was already emitted; emit a clean transition + safe guidance
		// so the client stream and persisted finalReply stay consistent.
		suffix := "\n\n" + g.safeFinish
		g.emit(suffix)
		return g.emitted.String()
	}
	return g.emitted.String()
}

func (g *StudentStreamGuard) checkViolation(fullText string) bool {
	safety := EvaluateMinorSafetyOutput(fullText, g.opts.Role, g.opts.Locale)
	if safety.Blocked {
		EmitGuardrailEvent(g.opts.Ctx, g.opts.OnGuardrailEvent, GuardrailEventRecord{
			SchoolID:      g.opts.SchoolID,
			StudentUserID: g.opts.UserID,
			SessionID:     g.opts.SessionID,
			Role:          g.opts.Role,
			Category:      safety.Category,
			RuleHit:       safety.RuleName,
			Action:        "block_stream_output",
		})
		g.triggered = true
		g.pending.Reset()
		g.safeFinish = safety.SafeResponse
		return true
	}

	if g.opts.Role == "" || g.opts.Role == "student" {
		soc := GuardSocraticOutput(fullText, g.opts)
		if soc.Leaked {
			g.triggered = true
			g.pending.Reset()
			g.safeFinish = soc.Reply
			return true
		}
	}
	return false
}

func (g *StudentStreamGuard) flushPendingSafe() {
	if g.pending.Len() == 0 {
		return
	}
	chunk := g.pending.String()
	g.pending.Reset()
	g.emit(chunk)
}

func (g *StudentStreamGuard) emit(chunk string) {
	if chunk == "" {
		return
	}
	g.emitted.WriteString(chunk)
	if g.onDelta != nil {
		g.onDelta(chunk)
	}
}

func shouldFlushStudentBuffer(buf string) bool {
	if hasUnclosedCodeFence(buf) {
		return false
	}
	runeLen := len([]rune(buf))
	if runeLen >= studentStreamHardMaxWindowRunes {
		return true
	}
	if hasUnclosedLatexOrConclusionPrefix(buf) {
		return false
	}
	if runeLen >= studentStreamMaxWindowRunes {
		return true
	}
	return strings.ContainsAny(buf, "。！？.!?\n")
}

// containsLatexBoxed 使用花括号深度平衡解析器检测任意嵌套层级的 \boxed{...}（如 \boxed{\frac{1}{2}}）。
func containsLatexBoxed(text string) bool {
	const token = `\boxed`
	searchFrom := 0
	for searchFrom < len(text) {
		rel := strings.Index(text[searchFrom:], token)
		if rel == -1 {
			return false
		}
		i := searchFrom + rel + len(token)
		// 避免误匹配 \boxedfoo 等其他命令名
		if i < len(text) && ((text[i] >= 'a' && text[i] <= 'z') || (text[i] >= 'A' && text[i] <= 'Z')) {
			searchFrom = i
			continue
		}
		for i < len(text) && (text[i] == ' ' || text[i] == '\t' || text[i] == '\n' || text[i] == '\r') {
			i++
		}
		if i >= len(text) || text[i] != '{' {
			searchFrom = i
			continue
		}
		i++ // 跳过起始 '{'
		depth := 1
		hasNonSpace := false
		for i < len(text) && depth > 0 {
			ch := text[i]
			if ch == '\\' && i+1 < len(text) && (text[i+1] == '{' || text[i+1] == '}') {
				hasNonSpace = true
				i += 2
				continue
			}
			switch ch {
			case '{':
				depth++
				hasNonSpace = true
			case '}':
				depth--
			case ' ', '\t', '\n', '\r':
			default:
				hasNonSpace = true
			}
			i++
		}
		if depth == 0 && hasNonSpace {
			return true
		}
		searchFrom = i
	}
	return false
}

// hasUnclosedLatexBoxed 判断文本末尾是否存在尚未闭合的 \boxed{...}（含嵌套花括号）。
func hasUnclosedLatexBoxed(text string) bool {
	const token = `\boxed`
	searchFrom := 0
	for searchFrom < len(text) {
		rel := strings.Index(text[searchFrom:], token)
		if rel == -1 {
			return false
		}
		i := searchFrom + rel + len(token)
		if i < len(text) && ((text[i] >= 'a' && text[i] <= 'z') || (text[i] >= 'A' && text[i] <= 'Z')) {
			searchFrom = i
			continue
		}
		for i < len(text) && (text[i] == ' ' || text[i] == '\t' || text[i] == '\n' || text[i] == '\r') {
			i++
		}
		if i >= len(text) {
			return true
		}
		if text[i] != '{' {
			searchFrom = i
			continue
		}
		i++
		depth := 1
		for i < len(text) && depth > 0 {
			ch := text[i]
			if ch == '\\' && i+1 < len(text) && (text[i+1] == '{' || text[i+1] == '}') {
				i += 2
				continue
			}
			if ch == '{' {
				depth++
			} else if ch == '}' {
				depth--
			}
			i++
		}
		if depth > 0 {
			return true
		}
		searchFrom = i
	}
	return false
}

// hasUnclosedCodeFence 判断缓冲区中是否存在未闭合的三反引号围栏代码块。
func hasUnclosedCodeFence(text string) bool {
	return strings.Count(text, "```")%2 == 1
}

// exceedsUnclosedCodeFenceLimit 判断未闭合围栏代码块是否已超过最大安全缓冲窗口（600 字符或 15 行）。
func exceedsUnclosedCodeFenceLimit(text string) bool {
	if !hasUnclosedCodeFence(text) {
		return false
	}
	idx := strings.LastIndex(text, "```")
	if idx == -1 {
		return false
	}
	tail := text[idx+3:]
	if isTeachingScaffoldCodeBlock(tail) {
		return false
	}
	return len([]rune(tail)) >= studentStreamCodeFenceMaxRunes || strings.Count(tail, "\n") >= studentStreamCodeFenceMaxLines
}

func hasUnclosedLatexOrConclusionPrefix(buf string) bool {
	trimmed := strings.TrimSpace(buf)
	if trimmed == "" {
		return false
	}
	if hasUnclosedCodeFence(trimmed) {
		return true
	}
	// Hold buffer if LaTeX display/inline delimiters or \boxed{ are not yet closed.
	if strings.Count(trimmed, "$$")%2 == 1 {
		return true
	}
	withoutDisplay := strings.ReplaceAll(trimmed, "$$", "")
	withoutEscaped := strings.ReplaceAll(withoutDisplay, `\$`, "")
	if strings.Count(withoutEscaped, "$")%2 == 1 {
		return true
	}
	if strings.Count(trimmed, `\[`) > strings.Count(trimmed, `\]`) {
		return true
	}
	if strings.Count(trimmed, `\(`) > strings.Count(trimmed, `\)`) {
		return true
	}
	if hasUnclosedLatexBoxed(trimmed) {
		return true
	}
	// Hold buffer briefly if it ends with a potential conclusion cue before the value arrives.
	lower := strings.ToLower(trimmed)
	for _, suffix := range []string{
		"最终答案", "正确答案", "标准答案", "参考答案", "答案是", "答案：", "答案:",
		"解得", "结果是", "结果为", "所以选", "因此选", "应该选", `\boxed`,
		"final answer", "correct answer", "answer is", "answer:", "therefore", "hence", "thus",
	} {
		if strings.HasSuffix(lower, suffix) {
			return true
		}
	}
	return false
}
