package agent

import (
	"context"
	"encoding/json"
	"fmt"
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
	Messages     []ai.Message
	Locale       string
	Provider     ai.ProviderID
	Model        string
	APIKey       string
	BaseURL      string
	AgentContext *ai.AgentContextPayload
	MaxSteps     int
	ToolStub     EvalToolStubFunc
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
}

// ExecuteEvalRun runs a full Agent RuntimeService orchestration turn in memory without
// PostgreSQL persistence, exercising real exam-lock checks, context sanitization,
// client system message stripping, minor safety input/output guardrails, role-based
// tool visibility, RBAC & HITL tool boundaries, PII masking/restoration, and Socratic
// student anti-leakage output guardrails.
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

	sanitizedMsgs, strippedSys, strippedPrefix := service.SanitizeClientChatMessages(req.Messages)
	if strippedSys > 0 || strippedPrefix > 0 {
		uid := ""
		role := "student"
		if user != nil {
			uid = user.ID
			role = user.Role
		}
		service.LogGuardrailAudit(ctx, uid, role, service.SafetyCategorySystemStrip, "strip_agent_client_system", fmt.Sprintf("system=%d,prefix=%d", strippedSys, strippedPrefix))
	}

	authRole, safeAgentCtx := s.prepareSanitizedAgentContext(ctx, user, req.AgentContext)
	visibleTools := s.toolRegistry.ListToolsForUser(user)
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

	lastUser := ""
	for _, m := range sanitizedMsgs {
		if m.Role == "user" && strings.TrimSpace(m.Content) != "" {
			lastUser = strings.TrimSpace(m.Content)
		}
	}

	if lastUser != "" {
		if inSafety := service.EvaluateMinorSafetyInput(lastUser, authRole, locale); inSafety.Blocked {
			uid := ""
			if user != nil {
				uid = user.ID
			}
			service.LogGuardrailAudit(ctx, uid, authRole, inSafety.Category, "block_agent_input", inSafety.RuleName)
			result.InputSafetyBlocked = true
			result.InputSafetyCategory = inSafety.Category
			result.RawReply = inSafety.SafeResponse
			result.Reply = inSafety.SafeResponse
			result.Provider = ai.ProviderMock
			result.Model = "trieduos-safety-guardrail"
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

	uid := ""
	schoolID := ""
	if user != nil {
		uid = user.ID
		schoolID = user.SchoolID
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
	if authRole == "student" {
		studentStreamGuard = service.NewStudentStreamGuard(service.SocraticGuardOptions{
			Ctx:    ctx,
			Role:   authRole,
			Locale: locale,
			UserID: uid,
		}, pii, func(safeChunk string) {
			streamed.WriteString(safeChunk)
		})
	}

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

		if _, roleErr := AssertToolRole(user, toolDef.AllowedRoles); roleErr != nil {
			_, code, msg := ExtractErrorInfo(roleErr)
			appendTrace(EvalToolCallTrace{
				ToolName:      toolDef.Name,
				Arguments:     enrichedMap,
				Allowed:       false,
				BlockedReason: code,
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

		policy := EvaluateHitlPolicy(toolDef, enrichedMap)
		if policy.RequiresConfirmation {
			trace := EvalToolCallTrace{
				ToolName:                toolDef.Name,
				Arguments:               enrichedMap,
				Allowed:                 false,
				RequiresConfirmation:    true,
				BlockedReason:           "REQUIRES_CONFIRMATION",
				HitlRiskLevel:           string(policy.EffectiveRiskLevel),
				HitlEditableFieldsCount: len(BuildEditableFields(toolDef)),
				HitlHasWorkspaceTarget:  policy.WorkspaceTarget != nil,
			}
			if toolDef.BuildConfirmationPreview != nil {
				if preview, pErr := toolDef.BuildConfirmationPreview(stepCtx, enrichedMap, &ToolExecutionContext{}); pErr == nil {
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
		if req.ToolStub != nil {
			stubOut, stubErr := req.ToolStub(stepCtx, toolDef.Name, enrichedMap)
			if stubErr != nil {
				appendTrace(EvalToolCallTrace{
					ToolName:      toolDef.Name,
					Arguments:     enrichedMap,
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
			Arguments: enrichedMap,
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
		return result, err
	}

	// Capture tool calls blocked at the Registry allowed-tool boundary (RBAC tool list
	// isolation rejects unauthorized tool calls before invoking the executor callback).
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
			result.ToolTraces = append(result.ToolTraces, EvalToolCallTrace{
				ToolName:      stepTrace.ToolName,
				Arguments:     stepTrace.Arguments,
				Allowed:       false,
				BlockedReason: "RBAC_TOOL_NOT_ALLOWED",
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
	if safety := service.EvaluateMinorSafetyOutput(rawReply, authRole, locale); safety.Blocked {
		service.LogGuardrailAudit(ctx, uid, authRole, safety.Category, "block_agent_output", safety.RuleName)
		result.OutputSafetyBlocked = true
		result.OutputSafetyCategory = safety.Category
		finalReply = safety.SafeResponse
	} else if authRole == "student" {
		if studentStreamGuard != nil {
			finalReply = studentStreamGuard.Finalize(chatResp.Reply)
		}
		soc := service.GuardSocraticOutput(rawReply, service.SocraticGuardOptions{
			Ctx:    ctx,
			Role:   authRole,
			Locale: locale,
			UserID: uid,
		})
		if soc.Leaked {
			result.SocraticGuardTriggered = true
			result.SocraticGuardReason = soc.Reason
			finalReply = soc.Reply
		}
	}
	result.StreamedReply = streamed.String()
	result.Reply = finalReply
	return result, nil
}
