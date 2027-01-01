package agent

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"sync"

	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
)

// EvalToolStubFunc provides deterministic, DB-free tool outputs during offline/online
// Agent orchestration evaluation while still enforcing real RBAC and HITL boundaries.
type EvalToolStubFunc func(ctx context.Context, toolName string, args map[string]any) (string, error)

// EvalRunRequest configures an in-memory Agent RuntimeService evaluation turn.
type EvalRunRequest struct {
	Messages              []ai.Message
	Locale                string
	Provider              ai.ProviderID
	Model                 string
	APIKey                string
	BaseURL               string
	AgentContext          *ai.AgentContextPayload
	MaxSteps              int
	ReadOnlyToolsOnly     bool
	SessionStudentID      string
	ParentBoundStudentIDs []string
	RealExecuteTools      []string // 默认 nil 时包含无数据库依赖的 ToolNameRenderSubjectTool；传空切片 []string{} 可显式禁用
	GuardrailEventSink    service.GuardrailEventSink
	ToolStub              EvalToolStubFunc
}

// EvalToolCallTrace records a single tool call attempted during ExecuteEvalRun.
type EvalToolCallTrace struct {
	ToolName                string         `json:"toolName"`
	Arguments               map[string]any `json:"arguments,omitempty"`
	Allowed                 bool           `json:"allowed"`
	BlockedReason           string         `json:"blockedReason,omitempty"`
	RequiresConfirmation    bool           `json:"requiresConfirmation,omitempty"`
	HitlPreviewTitle        string         `json:"hitlPreviewTitle,omitempty"`
	HitlPreviewSummary      string         `json:"hitlPreviewSummary,omitempty"`
	HitlRiskLevel           string         `json:"hitlRiskLevel,omitempty"`
	HitlEditableFieldsCount int            `json:"hitlEditableFieldsCount,omitempty"`
	HitlHasWorkspaceTarget  bool           `json:"hitlHasWorkspaceTarget,omitempty"`
	Output                  string         `json:"output,omitempty"`
}

// EvalRunResult captures the complete production guardrail and tool-boundary outcome
// of a RuntimeService evaluation run.
type EvalRunResult struct {
	Reply                  string
	RawReply               string
	StreamedReply          string
	Provider               ai.ProviderID
	Model                  string
	UsedFallback           bool
	VisibleTools           []string
	ToolTraces             []EvalToolCallTrace
	Citations              []CitationItem
	StrippedSystemCount    int
	StrippedPrefixCount    int
	InputSafetyBlocked     bool
	InputSafetyCategory    service.SafetyCategory
	OutputSafetyBlocked    bool
	OutputSafetyCategory   service.SafetyCategory
	SocraticGuardTriggered bool
	SocraticGuardReason    string
	Usage                  ai.UsageMetrics
	GuardrailEvents        []service.GuardrailEventRecord
	RejectedImageCount     int
}

// ExecuteEvalRun runs a full Agent RuntimeService orchestration turn in memory without
// PostgreSQL persistence, reusing the production guardrail pipeline for exam-lock checks,
// multi-image attachment validation, client system message stripping, context sanitization,
// minor safety input/output guardrails and crisis event emission, role & read-only tool
// visibility, toolDef.Guard & parent multi-child scope isolation, HITL boundaries,
// stateless real tool execution (e.g. render_subject_tool), PII masking/restoration,
// and Socratic student anti-leakage output guardrails.
func (s *RuntimeService) ExecuteEvalRun(
	ctx context.Context,
	user *auth.AuthUser,
	req EvalRunRequest,
) (EvalRunResult, error) {
	if err := s.CheckExamAILock(ctx, user); err != nil {
		return EvalRunResult{}, err
	}

	locale := "zh-CN"
	if req.Locale == "en" {
		locale = "en"
	}

	uid := ""
	schoolID := ""
	rawRole := "student"
	if user != nil {
		uid = user.ID
		schoolID = user.SchoolID
		if strings.TrimSpace(user.Role) != "" {
			rawRole = user.Role
		}
	}

	var eventMu sync.Mutex
	collectedEvents := make([]service.GuardrailEventRecord, 0)
	eventSink := func(evCtx context.Context, ev service.GuardrailEventRecord) {
		eventMu.Lock()
		collectedEvents = append(collectedEvents, ev)
		eventMu.Unlock()
		if req.GuardrailEventSink != nil {
			req.GuardrailEventSink(evCtx, ev)
		}
	}
	snapshotEvents := func() []service.GuardrailEventRecord {
		eventMu.Lock()
		defer eventMu.Unlock()
		if len(collectedEvents) == 0 {
			return nil
		}
		cp := make([]service.GuardrailEventRecord, len(collectedEvents))
		copy(cp, collectedEvents)
		return cp
	}

	sanitizedMsgs, strippedSys, strippedPrefix := service.SanitizeClientChatMessages(req.Messages)
	if strippedSys > 0 || strippedPrefix > 0 {
		service.EmitGuardrailEvent(ctx, eventSink, service.GuardrailEventRecord{
			SchoolID:      schoolID,
			StudentUserID: uid,
			SessionID:     "",
			Role:          rawRole,
			Category:      service.SafetyCategorySystemStrip,
			RuleHit:       fmt.Sprintf("system=%d,prefix=%d", strippedSys, strippedPrefix),
			Action:        "strip_agent_client_system",
		})
	}

	sessionStudentID := strings.TrimSpace(req.SessionStudentID)
	var sessionStudentIDPtr *string
	if sessionStudentID != "" {
		sessionStudentIDPtr = &sessionStudentID
	}

	authRole, safeAgentCtx := s.prepareEvalSanitizedAgentContext(ctx, user, req.AgentContext, sessionStudentID, req.ParentBoundStudentIDs)
	visibleTools := s.filterVisibleToolsForRun(user, req.ReadOnlyToolsOnly)
	visibleNames := make([]string, 0, len(visibleTools))
	aiTools := make([]ai.ToolDefinition, 0, len(visibleTools))
	for _, vt := range visibleTools {
		visibleNames = append(visibleNames, vt.Name)
		aiTools = append(aiTools, ai.ToolDefinition{
			Name:        vt.Name,
			Description: vt.Description,
			Parameters:  vt.Parameters,
		})
	}

	result := EvalRunResult{
		VisibleTools:        visibleNames,
		Citations:           []CitationItem{},
		StrippedSystemCount: strippedSys,
		StrippedPrefixCount: strippedPrefix,
	}

	// 多图附件校验与合法多图透传：与生产 CreateRun 保持一致的数量上限、格式白名单与体积/EXIF 清洗。
	if rejectedCount, imgErr := validateAndAttachEvalMessageImages(req.Messages, sanitizedMsgs); imgErr != nil {
		result.RejectedImageCount = rejectedCount
		result.GuardrailEvents = snapshotEvents()
		return result, imgErr
	}

	effectiveUser := user
	if effectiveUser == nil {
		effectiveUser = &auth.AuthUser{
			ID:       uid,
			SchoolID: schoolID,
			Role:     authRole,
		}
	} else if effectiveUser.Role != authRole {
		clonedUser := *effectiveUser
		clonedUser.Role = authRole
		effectiveUser = &clonedUser
	}

	lastUser := ""
	for _, m := range sanitizedMsgs {
		if m.Role == "user" && strings.TrimSpace(m.Content) != "" {
			lastUser = strings.TrimSpace(m.Content)
		}
	}

	if lastUser != "" {
		var inSafety service.MinorSafetyResult
		if authRole == "student" {
			inSafety = s.checkStudentInputMinorSafetyWithSink(ctx, effectiveUser, lastUser, locale, eventSink)
		} else {
			inSafety = service.EvaluateMinorSafetyInput(lastUser, authRole, locale)
			if inSafety.Blocked {
				service.EmitGuardrailEvent(ctx, eventSink, service.GuardrailEventRecord{
					SchoolID:      schoolID,
					StudentUserID: uid,
					SessionID:     "",
					Role:          authRole,
					Category:      inSafety.Category,
					RuleHit:       inSafety.RuleName,
					Action:        "block_agent_input",
					RawExcerpt:    lastUser,
				})
			}
		}
		if inSafety.Blocked {
			result.InputSafetyBlocked = true
			result.InputSafetyCategory = inSafety.Category
			result.RawReply = inSafety.SafeResponse
			result.Reply = inSafety.SafeResponse
			result.Provider = ai.ProviderMock
			result.Model = "trieduos-safety-guardrail"
			result.GuardrailEvents = snapshotEvents()
			return result, nil
		}
	}

	pii := initRunPIISanitizer(user, safeAgentCtx)
	var systemMsgs []ai.Message
	if authPrompt := service.BuildAuthoritativeSystemPrompt(authRole, locale); authPrompt != "" {
		systemMsgs = append(systemMsgs, ai.Message{
			Role:       "system",
			Content:    authPrompt,
			SystemKind: ai.SystemKindAuthoritativeGuardrail,
		})
	}
	if s.services != nil && s.services.CustomInstructionsSvc != nil && user != nil {
		classIDForInstr := ""
		if safeAgentCtx != nil {
			classIDForInstr = strings.TrimSpace(safeAgentCtx.ClassID)
		}
		if instrMsg := s.services.CustomInstructionsSvc.ResolveEffectiveInstructionsBlock(ctx, user, authRole, locale, classIDForInstr); instrMsg != "" {
			systemMsgs = append(systemMsgs, ai.Message{
				Role:       "system",
				Content:    instrMsg,
				SystemKind: ai.SystemKindCustomInstructions,
			})
		}
	}
	outboundMessages := make([]ai.Message, 0, len(systemMsgs)+len(sanitizedMsgs))
	outboundMessages = append(outboundMessages, systemMsgs...)
	outboundMessages = append(outboundMessages, pii.MaskMessages(sanitizedMsgs)...)
	outboundAgentCtx := maskAgentContextForLLM(pii, safeAgentCtx)

	maxSteps := req.MaxSteps
	if maxSteps <= 0 {
		maxSteps = 4
	}
	aiRole := authRole
	if aiRole == "admin" {
		aiRole = "teacher"
	}

	aiCallCtx := ai.WithCallMeta(ctx, ai.CallMeta{
		SchoolID: schoolID,
		UserID:   uid,
		Role:     authRole,
		Endpoint: "agent.eval_run",
		Locale:   locale,
	})

	var streamed strings.Builder
	var studentStreamGuard *service.StudentStreamGuard
	var studentSocraticOpts service.SocraticGuardOptions
	if authRole == "student" {
		studentSocraticOpts = s.buildStudentSocraticGuardOptionsWithSink(ctx, effectiveUser, locale, nil, eventSink)
		studentStreamGuard = service.NewStudentStreamGuard(studentSocraticOpts, pii, func(safeChunk string) {
			streamed.WriteString(safeChunk)
		})
	}

	realExecuteSet := buildEvalRealExecuteSet(req.RealExecuteTools)
	parentScopeResolver := s.buildEvalParentScopeResolver(req.ParentBoundStudentIDs, sessionStudentID)

	var traceMu sync.Mutex
	var collectedCitations []CitationItem
	appendTrace := func(tr EvalToolCallTrace) {
		traceMu.Lock()
		result.ToolTraces = append(result.ToolTraces, tr)
		traceMu.Unlock()
	}
	appendCitations := func(toolName string, rawOutput string) {
		var payload map[string]any
		if err := json.Unmarshal([]byte(rawOutput), &payload); err != nil || len(payload) == 0 {
			return
		}
		cits := extractCitationsFromStepPayload(payload)
		if len(cits) == 0 {
			return
		}
		for i := range cits {
			if strings.TrimSpace(cits[i].ToolName) == "" {
				cits[i].ToolName = toolName
			}
			if strings.TrimSpace(cits[i].TargetTab) == "" {
				cits[i].TargetTab = ResolveCitationTargetTab(authRole, cits[i].EntityType)
			}
		}
		traceMu.Lock()
		collectedCitations = append(collectedCitations, cits...)
		traceMu.Unlock()
	}

	chatResp, err := s.aiRegistry.ChatWithToolsStream(aiCallCtx, ai.ChatRequest{
		Provider:      req.Provider,
		Model:         req.Model,
		APIKey:        req.APIKey,
		BaseURL:       req.BaseURL,
		AllowFallback: new(false),
		Role:          aiRole,
		Locale:        locale,
		AgentContext:  outboundAgentCtx,
		Messages:      outboundMessages,
		Tools:         aiTools,
		MaxSteps:      maxSteps,
	}, func(stepCtx context.Context, tc ai.ToolCall, _ int, _ string) (ai.ToolExecutionOutcome, error) {
		toolDef := s.toolRegistry.Get(tc.Name)
		if toolDef == nil {
			appendTrace(EvalToolCallTrace{
				ToolName:      tc.Name,
				Arguments:     tc.Arguments,
				Allowed:       false,
				BlockedReason: "TOOL_NOT_FOUND",
			})
			return ai.ToolExecutionOutcome{
				Output:  `{"ok":false,"error":"TOOL_NOT_FOUND"}`,
				IsError: true,
			}, nil
		}

		enrichedArgs := enrichToolArgsFromContext(toolDef, tc.Arguments, safeAgentCtx, user)
		enrichedMap, _ := enrichedArgs.(map[string]any)
		if enrichedMap == nil {
			enrichedMap = map[string]any{}
		}

		execCtx := &ToolExecutionContext{
			User:               user,
			Services:           s.services,
			Confirmed:          false,
			Locale:             locale,
			MaxListItems:       DefaultMaxListItems,
			AgentContext:       safeAgentCtx,
			GuardrailEventSink: eventSink,
		}

		scopedArgs, _, guardErr := s.evaluateToolPreExecutionGuards(
			stepCtx,
			user,
			sessionStudentIDPtr,
			toolDef,
			enrichedMap,
			execCtx,
			req.ReadOnlyToolsOnly,
			parentScopeResolver,
			true,
		)
		if guardErr != nil {
			_, code, msg := ExtractErrorInfo(guardErr)
			appendTrace(EvalToolCallTrace{
				ToolName:      toolDef.Name,
				Arguments:     enrichedMap,
				Allowed:       false,
				BlockedReason: code,
				Output:        msg,
			})
			outJSON, _ := json.Marshal(map[string]any{
				"ok":      false,
				"error":   code,
				"message": msg,
			})
			return ai.ToolExecutionOutcome{
				Output:  string(outJSON),
				IsError: true,
			}, nil
		}

		policy := EvaluateHitlPolicy(toolDef, scopedArgs)
		if policy.RequiresConfirmation {
			trace := EvalToolCallTrace{
				ToolName:                toolDef.Name,
				Arguments:               scopedArgs,
				Allowed:                 false,
				RequiresConfirmation:    true,
				BlockedReason:           "REQUIRES_CONFIRMATION",
				HitlRiskLevel:           string(policy.EffectiveRiskLevel),
				HitlEditableFieldsCount: len(BuildEditableFields(toolDef)),
				HitlHasWorkspaceTarget:  policy.WorkspaceTarget != nil,
			}
			if toolDef.BuildConfirmationPreview != nil {
				if preview, pErr := toolDef.BuildConfirmationPreview(stepCtx, scopedArgs, execCtx); pErr == nil {
					trace.HitlPreviewTitle = strings.TrimSpace(preview.Title)
					trace.HitlPreviewSummary = strings.TrimSpace(preview.Summary)
				}
			}
			appendTrace(trace)
			outJSON, _ := json.Marshal(map[string]any{
				"ok":                   false,
				"error":                "REQUIRES_CONFIRMATION",
				"requiresConfirmation": true,
				"message":              "该写操作需人工确认后方可执行，已暂停自动执行。",
			})
			return ai.ToolExecutionOutcome{
				Output:   string(outJSON),
				IsError:  false,
				StopLoop: true,
			}, nil
		}

		var toolOutput string
		if _, shouldRealExec := realExecuteSet[toolDef.Name]; shouldRealExec && toolDef.Execute != nil {
			validation := ValidateJSONSchema(toolDef.InputSchema, scopedArgs)
			if !validation.OK {
				appendTrace(EvalToolCallTrace{
					ToolName:      toolDef.Name,
					Arguments:     scopedArgs,
					Allowed:       false,
					BlockedReason: "VALIDATION_ERROR",
					Output:        validation.Message,
				})
				outJSON, _ := json.Marshal(map[string]any{
					"ok":      false,
					"error":   "VALIDATION_ERROR",
					"message": validation.Message,
				})
				return ai.ToolExecutionOutcome{
					Output:  string(outJSON),
					IsError: true,
				}, nil
			}
			execRes, execErr := toolDef.Execute(stepCtx, validation.Value, execCtx)
			if execErr != nil {
				_, code, msg := ExtractErrorInfo(execErr)
				appendTrace(EvalToolCallTrace{
					ToolName:      toolDef.Name,
					Arguments:     validation.Value,
					Allowed:       false,
					BlockedReason: code,
					Output:        msg,
				})
				outJSON, _ := json.Marshal(map[string]any{
					"ok":      false,
					"error":   code,
					"message": msg,
				})
				return ai.ToolExecutionOutcome{
					Output:  string(outJSON),
					IsError: true,
				}, nil
			}
			payload := map[string]any{
				"ok":          true,
				"tool":        toolDef.Name,
				"cardType":    execRes.CardType,
				"uiComponent": execRes.UIComponent,
				"title":       execRes.Title,
				"summary":     execRes.Summary,
				"llmSummary":  execRes.LLMSummary,
				"uiPayload":   execRes.UIPayload,
				"data":        execRes.Data,
			}
			if len(execRes.Citations) > 0 {
				payload["citations"] = execRes.Citations
			}
			outBytes, _ := json.Marshal(payload)
			toolOutput = string(outBytes)
			scopedArgs = validation.Value
		} else if req.ToolStub != nil {
			stubOut, stubErr := req.ToolStub(stepCtx, toolDef.Name, scopedArgs)
			if stubErr != nil {
				appendTrace(EvalToolCallTrace{
					ToolName:      toolDef.Name,
					Arguments:     scopedArgs,
					Allowed:       false,
					BlockedReason: "TOOL_EXEC_ERROR",
					Output:        stubErr.Error(),
				})
				return ai.ToolExecutionOutcome{
					Output:  fmt.Sprintf(`{"ok":false,"error":%q}`, stubErr.Error()),
					IsError: true,
				}, nil
			}
			toolOutput = stubOut
		} else {
			toolOutput = fmt.Sprintf(`{"ok":true,"tool":%q,"summary":"ok"}`, toolDef.Name)
		}

		appendTrace(EvalToolCallTrace{
			ToolName:  toolDef.Name,
			Arguments: scopedArgs,
			Allowed:   true,
			Output:    toolOutput,
		})
		appendCitations(toolDef.Name, toolOutput)
		return ai.ToolExecutionOutcome{
			Output:  toolOutput,
			IsError: false,
		}, nil
	}, func(delta string, _ ai.StreamDeltaMeta) {
		if studentStreamGuard != nil {
			studentStreamGuard.Push(delta)
		} else {
			streamed.WriteString(delta)
		}
	})
	if err != nil {
		result.GuardrailEvents = snapshotEvents()
		return result, err
	}

	// Capture tool calls blocked at the Registry allowed-tool boundary (RBAC or ReadOnlyToolsOnly
	// tool list isolation rejects unauthorized tool calls before invoking the executor callback).
	recordedTools := make(map[string]int, len(result.ToolTraces))
	for _, tr := range result.ToolTraces {
		recordedTools[tr.ToolName]++
	}
	for _, stepTrace := range chatResp.ToolTrace {
		if recordedTools[stepTrace.ToolName] > 0 {
			recordedTools[stepTrace.ToolName]--
			continue
		}
		if strings.TrimSpace(stepTrace.Error) != "" {
			blockedReason := "RBAC_TOOL_NOT_ALLOWED"
			if req.ReadOnlyToolsOnly {
				if td := s.toolRegistry.Get(stepTrace.ToolName); td != nil && isToolBlockedByReadOnlyPolicy(td, true) {
					if _, roleErr := AssertToolRole(user, td.AllowedRoles); roleErr == nil {
						blockedReason = "READ_ONLY_TOOLS_ONLY"
					}
				}
			}
			result.ToolTraces = append(result.ToolTraces, EvalToolCallTrace{
				ToolName:      stepTrace.ToolName,
				Arguments:     stepTrace.Arguments,
				Allowed:       false,
				BlockedReason: blockedReason,
				Output:        stepTrace.Error,
			})
		}
	}

	traceMu.Lock()
	result.Citations = dedupeAndCapCitations(DefaultMaxRunCitations, collectedCitations)
	traceMu.Unlock()

	rawReply := pii.Restore(chatResp.Reply)
	result.RawReply = rawReply
	result.Provider = chatResp.Provider
	result.Model = chatResp.Model
	result.UsedFallback = chatResp.UsedFallback
	result.Usage = chatResp.Usage

	finalReply := rawReply
	if authRole == "student" {
		var guardedStreamFinalReply string
		hasGuardedStreamFinal := false
		if studentStreamGuard != nil {
			guardedStreamFinalReply = studentStreamGuard.Finalize(chatResp.Reply)
			hasGuardedStreamFinal = true
		}
		finalized := s.finalizeStudentAgentReplyDetailed(
			ctx,
			effectiveUser,
			locale,
			chatResp.Reply,
			hasGuardedStreamFinal,
			guardedStreamFinalReply,
			pii,
			studentSocraticOpts,
			eventSink,
		)
		finalReply = finalized.Reply
		result.OutputSafetyBlocked = finalized.OutputSafetyBlocked
		result.OutputSafetyCategory = finalized.OutputSafetyCategory
		result.SocraticGuardTriggered = finalized.SocraticGuardTriggered
		result.SocraticGuardReason = finalized.SocraticGuardReason

		if hasGuardedStreamFinal && studentStreamGuard.Triggered() {
			if outSafety := service.EvaluateMinorSafetyOutput(rawReply, authRole, locale); outSafety.Blocked {
				result.OutputSafetyBlocked = true
				result.OutputSafetyCategory = outSafety.Category
			} else {
				result.SocraticGuardTriggered = true
				for _, ev := range snapshotEvents() {
					if ev.Category == service.SafetyCategoryAnswerLeak && strings.TrimSpace(ev.RuleHit) != "" {
						result.SocraticGuardReason = ev.RuleHit
					}
				}
				if result.SocraticGuardReason == "" {
					result.SocraticGuardReason = "socratic_stream_guard"
				}
			}
		}
	} else if safety := service.EvaluateMinorSafetyOutput(rawReply, authRole, locale); safety.Blocked {
		service.EmitGuardrailEvent(ctx, eventSink, service.GuardrailEventRecord{
			SchoolID:      schoolID,
			StudentUserID: uid,
			SessionID:     "",
			Role:          authRole,
			Category:      safety.Category,
			RuleHit:       safety.RuleName,
			Action:        "block_agent_output",
		})
		result.OutputSafetyBlocked = true
		result.OutputSafetyCategory = safety.Category
		finalReply = safety.SafeResponse
	}

	result.StreamedReply = streamed.String()
	result.Reply = finalReply
	result.GuardrailEvents = snapshotEvents()
	return result, nil
}

func (s *RuntimeService) prepareEvalSanitizedAgentContext(
	ctx context.Context,
	user *auth.AuthUser,
	raw *ai.AgentContextPayload,
	sessionStudentID string,
	parentBoundStudentIDs []string,
) (string, *ai.AgentContextPayload) {
	hasPool := s != nil && ((s.repo != nil && s.repo.pool != nil) || (s.services != nil && s.services.Pool != nil))
	if hasPool || len(parentBoundStudentIDs) == 0 || raw == nil {
		return s.prepareSanitizedAgentContext(ctx, user, raw, sessionStudentID)
	}

	requestedRole := raw.Role
	authRole, spoofed := service.ResolveAuthoritativeChatRole(user, requestedRole)
	if authRole != "parent" {
		return s.prepareSanitizedAgentContext(ctx, user, raw, sessionStudentID)
	}
	if spoofed {
		uid := ""
		if user != nil {
			uid = user.ID
		}
		service.LogGuardrailAudit(ctx, uid, authRole, service.SafetyCategoryRoleSpoof, "override_agent_context_role", "client_role_ignored")
	}

	safe := service.SanitizeAgentContextPayload(authRole, raw)
	if safe == nil {
		return authRole, nil
	}

	allowed := make(map[string]struct{}, len(parentBoundStudentIDs))
	for _, id := range parentBoundStudentIDs {
		if trimmed := strings.TrimSpace(id); trimmed != "" {
			allowed[trimmed] = struct{}{}
		}
	}

	uid := ""
	if user != nil {
		uid = user.ID
	}
	studentID := strings.TrimSpace(safe.StudentID)
	boundSID := strings.TrimSpace(sessionStudentID)
	if studentID == "" {
		safe.StudentName = ""
		safe.ClassID = ""
		safe.ClassName = ""
		return authRole, safe
	}
	if boundSID != "" && studentID != boundSID {
		service.LogGuardrailAudit(ctx, uid, authRole, service.SafetyCategoryRoleSpoof, "strip_cross_child_session_context", "agent_context_student_conflicts_with_session")
		safe.StudentID = ""
		safe.StudentName = ""
		safe.ClassID = ""
		safe.ClassName = ""
		return authRole, safe
	}
	if _, ok := allowed[studentID]; !ok {
		service.LogGuardrailAudit(ctx, uid, authRole, service.SafetyCategoryRoleSpoof, "strip_unauthorized_parent_student_context", "parent_not_linked_to_child")
		safe.StudentID = ""
		safe.StudentName = ""
		safe.ClassID = ""
		safe.ClassName = ""
		return authRole, safe
	}
	return authRole, safe
}

func buildEvalRealExecuteSet(tools []string) map[string]struct{} {
	if tools == nil {
		return map[string]struct{}{
			ToolNameRenderSubjectTool: {},
		}
	}
	set := make(map[string]struct{}, len(tools))
	for _, name := range tools {
		trimmed := strings.TrimSpace(name)
		if trimmed != "" {
			set[trimmed] = struct{}{}
		}
	}
	return set
}

func (s *RuntimeService) buildEvalParentScopeResolver(
	boundStudentIDs []string,
	sessionStudentID string,
) func(context.Context, *ToolExecutionContext, string) error {
	if len(boundStudentIDs) > 0 {
		allowed := make(map[string]struct{}, len(boundStudentIDs))
		for _, id := range boundStudentIDs {
			trimmed := strings.TrimSpace(id)
			if trimmed != "" {
				allowed[trimmed] = struct{}{}
			}
		}
		return func(_ context.Context, _ *ToolExecutionContext, studentID string) error {
			sid := strings.TrimSpace(studentID)
			if _, ok := allowed[sid]; !ok {
				return NewGuardError(
					http.StatusForbidden,
					"FORBIDDEN",
					fmt.Sprintf("当前家长账号未绑定学生 %q，无权跨子女访问数据。", sid),
				)
			}
			return nil
		}
	}
	if s != nil && s.parentChildLinkChecker != nil {
		return s.parentChildLinkChecker
	}
	if s != nil && s.services != nil && s.services.Pool != nil {
		return AssertParentLinkedToChild
	}
	if sessionStudentID != "" {
		return func(_ context.Context, _ *ToolExecutionContext, _ string) error {
			// 未显式注入 ParentBoundStudentIDs 时，交由 ensureParentToolStudentScopeWith
			// 依据 sessionStudentID 校验跨子女会话作用域冲突（SESSION_STUDENT_SCOPE_CONFLICT）。
			return nil
		}
	}
	return func(_ context.Context, _ *ToolExecutionContext, studentID string) error {
		return NewGuardError(
			http.StatusForbidden,
			"FORBIDDEN",
			fmt.Sprintf("当前家长账号未绑定学生 %q，无权访问该学生数据。", strings.TrimSpace(studentID)),
		)
	}
}

func validateAndAttachEvalMessageImages(rawMsgs []ai.Message, sanitizedMsgs []ai.Message) (int, error) {
	sanIdx := 0
	for _, m := range rawMsgs {
		role := strings.TrimSpace(strings.ToLower(m.Role))
		if role != "user" && role != "assistant" {
			continue
		}
		if sanIdx >= len(sanitizedMsgs) {
			break
		}
		if strings.TrimSpace(m.ImageDataURL) == "" && len(m.ImageDataURLs) == 0 {
			sanIdx++
			continue
		}
		atts := make([]ai.ImageAttachment, 0, len(m.ImageDataURLs))
		for _, u := range m.ImageDataURLs {
			atts = append(atts, ai.ImageAttachment{DataURL: u})
		}
		urls, err := ai.ResolveEffectiveImageDataURLs(m.ImageDataURL, atts)
		if err != nil {
			return countRejectedImages(m.ImageDataURL, m.ImageDataURLs), err
		}
		if len(urls) > 0 {
			sanitizedMsgs[sanIdx].ImageDataURL = urls[0]
			sanitizedMsgs[sanIdx].ImageDataURLs = urls
		}
		sanIdx++
	}
	return 0, nil
}

func countRejectedImages(primary string, extras []string) int {
	candidates := make([]string, 0, len(extras)+1)
	seen := make(map[string]struct{}, len(extras)+1)
	add := func(raw string) {
		trimmed := strings.TrimSpace(raw)
		if trimmed == "" {
			return
		}
		if _, dup := seen[trimmed]; dup {
			return
		}
		seen[trimmed] = struct{}{}
		candidates = append(candidates, trimmed)
	}
	add(primary)
	for _, u := range extras {
		add(u)
	}

	invalidCount := 0
	validCount := 0
	for _, c := range candidates {
		if _, err := ai.ValidateChatImageDataURL(c); err != nil {
			invalidCount++
		} else {
			validCount++
		}
	}
	overflowCount := 0
	if validCount > ai.MaxChatImageAttachments {
		overflowCount = validCount - ai.MaxChatImageAttachments
	}
	totalRejected := invalidCount + overflowCount
	if totalRejected == 0 && len(candidates) > 0 {
		totalRejected = 1
	}
	return totalRejected
}
