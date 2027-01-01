package agent

import (
	"context"
	"encoding/json"
	"fmt"
	"maps"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/textutil"
)

// ToolRegistry manages declarative Agent tool registration, role-scoped discovery,
// and the unified 7-step execution pipeline.
type ToolRegistry struct {
	mu    sync.RWMutex
	order []string
	tools map[string]*ToolDefinition
}

func NewToolRegistry() *ToolRegistry {
	return &ToolRegistry{
		tools: make(map[string]*ToolDefinition),
	}
}

func (r *ToolRegistry) Register(tool *ToolDefinition) *ToolRegistry {
	if tool == nil || strings.TrimSpace(tool.Name) == "" {
		return r
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if _, exists := r.tools[tool.Name]; !exists {
		r.order = append(r.order, tool.Name)
	}
	r.tools[tool.Name] = tool
	return r
}

func (r *ToolRegistry) RegisterMany(tools []*ToolDefinition) *ToolRegistry {
	for _, t := range tools {
		r.Register(t)
	}
	return r
}

func (r *ToolRegistry) Get(name string) *ToolDefinition {
	r.mu.RLock()
	defer r.mu.RUnlock()
	return r.tools[name]
}

func (r *ToolRegistry) ListAll() []*ToolDefinition {
	r.mu.RLock()
	defer r.mu.RUnlock()
	out := make([]*ToolDefinition, 0, len(r.order))
	for _, name := range r.order {
		if t, ok := r.tools[name]; ok {
			out = append(out, t)
		}
	}
	return out
}

func (r *ToolRegistry) ListToolsForUser(user *auth.AuthUser) []VisibleTool {
	if user == nil {
		return nil
	}
	r.mu.RLock()
	defer r.mu.RUnlock()
	visible := make([]VisibleTool, 0, len(r.order))
	for _, name := range r.order {
		tool := r.tools[name]
		if tool == nil || !roleAllowed(user.Role, tool.AllowedRoles) {
			continue
		}
		visible = append(visible, VisibleTool{
			Name:                 tool.Name,
			Description:          tool.Description,
			Category:             tool.Category,
			RiskLevel:            tool.RiskLevel,
			RequiresConfirmation: tool.RequiresConfirmation || tool.RiskLevel == RiskHighRisk,
			Parameters:           tool.InputSchema.ToAIToolParameters(),
		})
	}
	return visible
}

func roleAllowed(role string, allowed []string) bool {
	if len(allowed) == 0 {
		return true
	}
	return slices.Contains(allowed, role)
}

// Execute runs the unified 7-step Agent tool execution pipeline:
// 1. Tool lookup
// 2. RBAC role check
// 3. Zero-dependency JSON Schema validation
// 4. Multi-tenant data isolation guard
// 5. High-risk / write confirmation gate
// 6. Domain service execution
// 7. List truncation + ResultCard & audit assembly
func (r *ToolRegistry) Execute(ctx context.Context, toolName string, rawArgs any, opts ToolExecuteOptions) ToolExecutionResult {
	startedAt := time.Now()
	auditID := CreateAuditID()
	ts := startedAt.UTC().Format(time.RFC3339)

	finalize := func(status string, card ResultCard, category ToolCategory, risk RiskLevel, errCode, llmSummary string, data any, piiEntities *ToolPIIEntities, citations []CitationItem) ToolExecutionResult {
		uid, urole, sid := "anonymous", "anonymous", "unknown"
		if opts.User != nil {
			uid = opts.User.ID
			urole = opts.User.Role
			sid = opts.User.SchoolID
		}
		audit := ToolAuditRecord{
			AuditID:    auditID,
			ToolName:   toolName,
			Category:   category,
			UserID:     uid,
			UserRole:   urole,
			SchoolID:   sid,
			RiskLevel:  risk,
			Status:     status,
			Confirmed:  opts.Confirmed,
			DurationMs: time.Since(startedAt).Milliseconds(),
			Timestamp:  ts,
			ErrorCode:  errCode,
			Summary:    card.Summary,
		}
		if opts.AuditSink != nil {
			opts.AuditSink(audit)
		}
		if llmSummary == "" {
			llmSummary = BuildCompactLLMSummary(card)
		}
		var normalizedCitations []CitationItem
		if len(citations) > 0 {
			stamped := make([]CitationItem, 0, len(citations))
			for _, c := range citations {
				if strings.TrimSpace(c.ToolName) == "" {
					c.ToolName = toolName
				}
				stamped = append(stamped, c)
			}
			normalizedCitations = dedupeAndCapCitations(DefaultMaxRunCitations, stamped)
		}
		return ToolExecutionResult{
			OK:          status == "ok",
			ToolName:    toolName,
			Status:      status,
			Card:        card,
			LLMSummary:  llmSummary,
			Data:        data,
			Audit:       audit,
			PIIEntities: piiEntities,
			Citations:   normalizedCitations,
		}
	}

	// 1. Lookup
	tool := r.Get(toolName)
	if tool == nil {
		card := ResultCard{
			CardID:    CreateCardID(),
			CardType:  "error",
			Title:     "未找到对应工具",
			Summary:   fmt.Sprintf(`工具 %q 未在注册表中注册。`, toolName),
			Status:    "error",
			RiskLevel: RiskRead,
			ErrorCode: "TOOL_NOT_FOUND",
			AuditID:   auditID,
		}
		return finalize("error", card, "unknown", RiskRead, "TOOL_NOT_FOUND", "", nil, nil, nil)
	}

	// 2. RBAC
	verifiedUser, err := AssertToolRole(opts.User, tool.AllowedRoles)
	if err != nil {
		_, code, msg := ExtractErrorInfo(err)
		card := ResultCard{
			CardID:    CreateCardID(),
			CardType:  "error",
			Title:     "权限校验未通过",
			Summary:   msg,
			Status:    "error",
			RiskLevel: tool.RiskLevel,
			ErrorCode: code,
			AuditID:   auditID,
		}
		return finalize("error", card, tool.Category, tool.RiskLevel, code, "", nil, nil, nil)
	}

	// 3. Context-aware parameter completion + JSON Schema validation
	enrichedArgs := enrichToolArgsFromContext(tool, rawArgs, opts.AgentContext, verifiedUser)
	validation := ValidateJSONSchema(tool.InputSchema, enrichedArgs)
	if !validation.OK {
		card := ResultCard{
			CardID:           CreateCardID(),
			CardType:         "error",
			Title:            "参数校验失败",
			Summary:          validation.Message,
			Status:           "error",
			RiskLevel:        tool.RiskLevel,
			ErrorCode:        "VALIDATION_ERROR",
			ValidationErrors: validation.Errors,
			AuditID:          auditID,
		}
		return finalize("error", card, tool.Category, tool.RiskLevel, "VALIDATION_ERROR", "", nil, nil, nil)
	}

	locale := opts.Locale
	if locale == "" {
		locale = verifiedUser.PreferredLocale
	}
	if locale != "en" {
		locale = "zh-CN"
	}
	maxList := opts.MaxListItems
	if maxList <= 0 {
		maxList = DefaultMaxListItems
	}

	execCtx := &ToolExecutionContext{
		User:              verifiedUser,
		Services:          opts.Services,
		Confirmed:         opts.Confirmed,
		ConfirmationToken: opts.ConfirmationToken,
		Locale:            locale,
		RequestID:         opts.RequestID,
		MaxListItems:      maxList,
		AgentContext:      opts.AgentContext,
	}

	// 4. Data isolation guard
	if tool.Guard != nil {
		if guardErr := tool.Guard(ctx, validation.Value, execCtx); guardErr != nil {
			_, code, msg := ExtractErrorInfo(guardErr)
			card := ResultCard{
				CardID:    CreateCardID(),
				CardType:  "error",
				Title:     "工具执行被拦截或失败",
				Summary:   msg,
				Status:    "error",
				RiskLevel: tool.RiskLevel,
				ErrorCode: code,
				AuditID:   auditID,
			}
			return finalize("error", card, tool.Category, tool.RiskLevel, code, "", nil, nil, nil)
		}
	}

	// 5. High-risk confirmation gate
	needsConfirmation := tool.RequiresConfirmation || tool.RiskLevel == RiskHighRisk
	if needsConfirmation && !execCtx.Confirmed {
		preview := ConfirmationPreview{
			Title:   fmt.Sprintf("待确认高风险操作：%s", tool.Name),
			Summary: fmt.Sprintf("工具 %s 属于高风险操作，请用户明确确认后再执行数据库写入。", tool.Name),
		}
		if tool.BuildConfirmationPreview != nil {
			if p, pErr := tool.BuildConfirmationPreview(ctx, validation.Value, execCtx); pErr == nil {
				preview = p
			}
		}
		token := fmt.Sprintf("confirm_%s_%s", tool.Name, ai.RandomHex(6))
		card := ResultCard{
			CardID:            CreateCardID(),
			SchemaVersion:     DefaultResultCardSchemaVersion,
			CardType:          "confirmation",
			UIComponent:       "confirmation",
			Title:             preview.Title,
			Summary:           preview.Summary,
			Status:            "pending_confirmation",
			RiskLevel:         tool.RiskLevel,
			Metrics:           preview.Metrics,
			Items:             preview.Items,
			ConfirmationToken: token,
			Actions: []ResultCardAction{
				{
					ID:    "confirm",
					Label: "确认执行",
					Kind:  "confirm",
					Payload: map[string]any{
						"toolName":          tool.Name,
						"confirmationToken": token,
						"args":              validation.Value,
					},
				},
				{
					ID:      "cancel",
					Label:   "取消",
					Kind:    "cancel",
					Payload: map[string]any{"toolName": tool.Name},
				},
			},
			AuditID: auditID,
		}
		return finalize("pending_confirmation", card, tool.Category, tool.RiskLevel, "", "", nil, nil, nil)
	}

	// 6. Domain service execution (streaming emitters attached only after RBAC, guard, and confirmation gates pass)
	execCtx.OnCardPreview = opts.OnCardPreview
	execCtx.OnCitationDelta = opts.OnCitationDelta
	res, execErr := tool.Execute(ctx, validation.Value, execCtx)
	if execErr != nil {
		_, code, msg := ExtractErrorInfo(execErr)
		card := ResultCard{
			CardID:    CreateCardID(),
			CardType:  "error",
			Title:     "工具执行被拦截或失败",
			Summary:   msg,
			Status:    "error",
			RiskLevel: tool.RiskLevel,
			ErrorCode: code,
			AuditID:   auditID,
		}
		return finalize("error", card, tool.Category, tool.RiskLevel, code, "", nil, nil, nil)
	}

	// 7. Truncation & card assembly
	finalItems := res.Items
	finalTotal := res.TotalCount
	finalTruncated := res.Truncated
	if len(finalItems) > execCtx.MaxListItems {
		total := len(finalItems)
		finalItems = finalItems[:execCtx.MaxListItems]
		if finalTotal == nil {
			finalTotal = &total
		}
		finalTruncated = true
	}

	cardID := strings.TrimSpace(res.CardID)
	if cardID == "" {
		cardID = CreateCardID()
	}
	schemaVersion := strings.TrimSpace(res.SchemaVersion)
	if schemaVersion == "" && strings.TrimSpace(res.UIComponent) != "" {
		schemaVersion = DefaultResultCardSchemaVersion
	}

	card := ResultCard{
		CardID:        cardID,
		SchemaVersion: schemaVersion,
		CardType:      res.CardType,
		UIComponent:   strings.TrimSpace(res.UIComponent),
		UIPayload:     SanitizeUIPayload(res.UIPayload),
		Title:         res.Title,
		Summary:       res.Summary,
		Status:        "ok",
		RiskLevel:     tool.RiskLevel,
		Metrics:       res.Metrics,
		Items:         finalItems,
		Actions:       res.Actions,
		FollowUpChips: res.FollowUpChips,
		TotalCount:    finalTotal,
		Truncated:     finalTruncated,
		AuditID:       auditID,
	}

	return finalize("ok", card, tool.Category, tool.RiskLevel, "", res.LLMSummary, res.Data, res.PIIEntities, res.Citations)
}

// NewDefaultToolRegistry creates a ToolRegistry pre-loaded with all core education Agent tools.
func NewDefaultToolRegistry() *ToolRegistry {
	reg := NewToolRegistry()
	reg.RegisterMany(AssignmentGradingTools())
	reg.RegisterMany(AttendanceLeaveTools())
	reg.RegisterMany(BehaviorTools())
	reg.RegisterMany(HomeSchoolTools())
	reg.RegisterMany(KnowledgeCoursewareTools())
	reg.RegisterMany(StudentLearningTools())
	reg.RegisterMany(TimetableAnnouncementTools())
	reg.RegisterMany(TeacherWorkflowTools())
	reg.RegisterMany(TeacherWave56DTools())
	reg.RegisterMany(SubjectToolTools())
	return reg
}

// enrichToolArgsFromContext fills missing context-backed defaults (e.g. classId, studentId,
// lessonPlanId, mistakeId, announcementId, commentId, assignmentId, textbookId) from the
// structured AgentContextPayload without mutating the original map.
//
// Resolution priority:
//  1. Model explicit arguments (never overwritten).
//  2. @-referenced entities in agentCtx.Entities (manualAttached entities take precedence).
//  3. Current page fallback (agentCtx.ClassID / agentCtx.StudentID), strictly suppressed when
//     a cross-class @ reference is present so current-page classId is never silently leaked.
//
// All populated values still pass strict JSON Schema validation and RBAC/multi-tenant Guard checks.
func enrichToolArgsFromContext(
	tool *ToolDefinition,
	rawArgs any,
	agentCtx *ai.AgentContextPayload,
	user *auth.AuthUser,
) any {
	if tool == nil || agentCtx == nil || len(tool.InputSchema.Properties) == 0 {
		return rawArgs
	}
	var src map[string]any
	if rawArgs == nil {
		src = map[string]any{}
	} else if m, ok := rawArgs.(map[string]any); ok {
		src = m
	} else {
		return rawArgs
	}

	cloned := make(map[string]any, len(src)+4)
	maps.Copy(cloned, src)

	// Order entities so explicitly @-referenced (manualAttached == true) entities are consumed first.
	orderedEntities := orderFocusedEntitiesByManualRef(agentCtx.Entities)
	pageClassID := strings.TrimSpace(agentCtx.ClassID)
	hasCrossClassRef := detectCrossClassEntityReference(orderedEntities, pageClassID)

	// Step 2: Fill entity-ID properties from @-referenced / focused entities (when not explicitly provided).
	fillFromEntityType := func(propName string, entityTypes ...string) bool {
		if _, hasProp := tool.InputSchema.Properties[propName]; !hasProp {
			return false
		}
		if strArg(cloned, propName) != "" {
			return false
		}
		for _, ent := range orderedEntities {
			et := strings.ToLower(strings.TrimSpace(ent.Type))
			eid := strings.TrimSpace(ent.ID)
			if eid == "" {
				continue
			}
			for _, want := range entityTypes {
				if et == want {
					cloned[propName] = eid
					return true
				}
			}
		}
		return false
	}

	fillFromEntityType("assignmentId", "assignment")
	fillFromEntityType("lessonPlanId", "lesson_plan")
	fillFromEntityType("mistakeId", "mistake")
	fillFromEntityType("announcementId", "announcement")
	fillFromEntityType("commentId", "class_qa")
	fillFromEntityType("textbookId", "textbook")

	// Handle studentId: explicit arg > @-referenced student entity > page StudentID,
	// preserving strict student self-only and parent cross-child conflict guards.
	if _, hasProp := tool.InputSchema.Properties["studentId"]; hasProp {
		if strArg(cloned, "studentId") == "" {
			pageStudentID := strings.TrimSpace(agentCtx.StudentID)
			parentConflict := hasParentStudentMismatch(user, pageStudentID, orderedEntities)
			if !parentConflict {
				candidateStudentID := ""
				// Prefer @-referenced / focused student entity first.
				for _, ent := range orderedEntities {
					if strings.EqualFold(strings.TrimSpace(ent.Type), "student") {
						if eid := strings.TrimSpace(ent.ID); eid != "" {
							candidateStudentID = eid
							break
						}
					}
				}
				// Fallback to page-level StudentID.
				if candidateStudentID == "" {
					candidateStudentID = pageStudentID
				}
				if candidateStudentID != "" {
					allowFill := true
					if user != nil && user.Role == "student" && candidateStudentID != user.ID {
						allowFill = false
					}
					if allowFill {
						cloned["studentId"] = candidateStudentID
					}
				}
			}
		}
	}

	// Handle classId: explicit arg > @-referenced class entity (or entity metadata classId) > page ClassID.
	// When a cross-class @ reference is detected, NEVER silently fall back to current page ClassID.
	if _, hasProp := tool.InputSchema.Properties["classId"]; hasProp {
		if strArg(cloned, "classId") == "" {
			if entityClassID := resolveClassIDFromEntities(orderedEntities); entityClassID != "" {
				cloned["classId"] = entityClassID
			} else if !hasCrossClassRef && pageClassID != "" {
				cloned["classId"] = pageClassID
			}
		}
	}

	return cloned
}

func isManualAttachedFocusedEntity(ent ai.AgentFocusedEntity) bool {
	if len(ent.Metadata) == 0 {
		return false
	}
	b, ok := ent.Metadata["manualAttached"].(bool)
	return ok && b
}

func orderFocusedEntitiesByManualRef(entities []ai.AgentFocusedEntity) []ai.AgentFocusedEntity {
	if len(entities) <= 1 {
		return entities
	}
	ordered := make([]ai.AgentFocusedEntity, 0, len(entities))
	for _, ent := range entities {
		if isManualAttachedFocusedEntity(ent) {
			ordered = append(ordered, ent)
		}
	}
	for _, ent := range entities {
		if !isManualAttachedFocusedEntity(ent) {
			ordered = append(ordered, ent)
		}
	}
	return ordered
}

func entityMetadataClassID(ent ai.AgentFocusedEntity) string {
	if len(ent.Metadata) == 0 {
		return ""
	}
	if s, ok := ent.Metadata["classId"].(string); ok {
		return strings.TrimSpace(s)
	}
	return ""
}

func resolveClassIDFromEntities(orderedEntities []ai.AgentFocusedEntity) string {
	for _, ent := range orderedEntities {
		if strings.EqualFold(strings.TrimSpace(ent.Type), "class") {
			if eid := strings.TrimSpace(ent.ID); eid != "" {
				return eid
			}
		}
	}
	for _, ent := range orderedEntities {
		if cid := entityMetadataClassID(ent); cid != "" {
			return cid
		}
	}
	return ""
}

func detectCrossClassEntityReference(orderedEntities []ai.AgentFocusedEntity, pageClassID string) bool {
	if len(orderedEntities) == 0 || pageClassID == "" {
		return false
	}
	for _, ent := range orderedEntities {
		et := strings.ToLower(strings.TrimSpace(ent.Type))
		eid := strings.TrimSpace(ent.ID)
		metaClassID := entityMetadataClassID(ent)

		// Explicit class entity pointing to a different class.
		if et == "class" && eid != "" && eid != pageClassID {
			return true
		}
		// Any entity declaring ownership of a different class.
		if metaClassID != "" && metaClassID != pageClassID {
			return true
		}
		// Any manually @-attached cross-page entity (student, lesson_plan, mistake, announcement,
		// assignment, class_qa) without an explicit matching classId must not inherit current page classId.
		if isManualAttachedFocusedEntity(ent) && metaClassID == "" {
			switch et {
			case "student", "lesson_plan", "mistake", "announcement", "assignment", "class_qa":
				return true
			}
		}
	}
	return false
}

func hasParentStudentMismatch(user *auth.AuthUser, pageStudentID string, entities []ai.AgentFocusedEntity) bool {
	if user == nil || user.Role != "parent" || pageStudentID == "" {
		return false
	}
	for _, ent := range entities {
		if strings.EqualFold(strings.TrimSpace(ent.Type), "student") {
			if eid := strings.TrimSpace(ent.ID); eid != "" && eid != pageStudentID {
				return true
			}
		}
	}
	return false
}

// -------------------- Shared Helpers --------------------

func CreateAuditID() string {
	return "audit_" + ai.RandomHex(6)
}

func CreateCardID() string {
	return "card_" + ai.RandomHex(6)
}

const (
	maxCompactSummaryStatusRunes      = 32
	maxCompactSummaryTitleRunes       = 120
	maxCompactSummaryBodyRunes        = 320
	maxCompactSummaryMetricLabelRunes = 48
	maxCompactSummaryMetricValueRunes = 64
	maxCompactSummaryMetricUnitRunes  = 24
	maxCompactSummaryItemTitleRunes   = 120
)

// sanitizeCompactSummaryField 对进入默认 LLMSummary 的单个业务字段执行控制字符清理、
// 单行折叠、保留前缀中和、闭合定界标签转义与长度截断，防止多行伪造指令破坏摘要结构。
func sanitizeCompactSummaryField(raw string, maxRunes int) string {
	cleaned := textutil.SanitizeControlChars(raw)
	cleaned = strings.Join(strings.Fields(cleaned), " ")
	cleaned = textutil.NeutralizePredictablePrefixes(cleaned)
	cleaned = textutil.EscapeUntrustedDelimiterTags(cleaned)
	return textutil.TruncateRunesWithEllipsis(cleaned, maxRunes)
}

func BuildCompactLLMSummary(card ResultCard) string {
	status := sanitizeCompactSummaryField(card.Status, maxCompactSummaryStatusRunes)
	title := sanitizeCompactSummaryField(card.Title, maxCompactSummaryTitleRunes)
	summary := sanitizeCompactSummaryField(card.Summary, maxCompactSummaryBodyRunes)

	var parts []string
	parts = append(parts, fmt.Sprintf("[%s] %s: %s", status, title, summary))
	if len(card.Metrics) > 0 {
		mParts := make([]string, 0, len(card.Metrics))
		for _, m := range card.Metrics {
			label := sanitizeCompactSummaryField(m.Label, maxCompactSummaryMetricLabelRunes)
			val := sanitizeCompactSummaryField(fmt.Sprintf("%v", m.Value), maxCompactSummaryMetricValueRunes)
			unit := sanitizeCompactSummaryField(m.Unit, maxCompactSummaryMetricUnitRunes)
			mParts = append(mParts, fmt.Sprintf("%s=%s%s", label, val, unit))
		}
		parts = append(parts, "Metrics: "+strings.Join(mParts, ", "))
	}
	if len(card.Items) > 0 {
		limit := min(len(card.Items), 5)
		iParts := make([]string, 0, limit)
		for _, it := range card.Items[:limit] {
			iParts = append(iParts, sanitizeCompactSummaryField(it.Title, maxCompactSummaryItemTitleRunes))
		}
		parts = append(parts, "Items: "+strings.Join(iParts, " | "))
	}
	return strings.Join(parts, "\n")
}

func TruncateItems(items []ResultCardItem, max int) ([]ResultCardItem, int, bool) {
	total := len(items)
	if max <= 0 {
		max = DefaultMaxListItems
	}
	if total <= max {
		return items, total, false
	}
	return items[:max], total, true
}

func cardToMap(card ResultCard) map[string]any {
	b, _ := json.Marshal(card)
	var m map[string]any
	_ = json.Unmarshal(b, &m)
	return m
}

func strArg(args map[string]any, key string) string {
	if v, ok := args[key].(string); ok {
		return strings.TrimSpace(v)
	}
	return ""
}

func boolArg(args map[string]any, key string, def bool) bool {
	if v, ok := args[key].(bool); ok {
		return v
	}
	return def
}

func intArg(args map[string]any, key string, def int) int {
	if f, ok := toFloat64(args[key]); ok {
		return int(f)
	}
	return def
}

func floatArg(args map[string]any, key string) (float64, bool) {
	return toFloat64(args[key])
}

func strSliceArg(args map[string]any, key string) []string {
	slice, ok := toAnySlice(args[key])
	if !ok {
		return nil
	}
	out := make([]string, 0, len(slice))
	for _, item := range slice {
		if s, ok := item.(string); ok && strings.TrimSpace(s) != "" {
			out = append(out, strings.TrimSpace(s))
		}
	}
	return out
}

func mapStr(m map[string]any, key string) string {
	if m == nil {
		return ""
	}
	if s, ok := m[key].(string); ok {
		return s
	}
	return ""
}

func mapInt(m map[string]any, key string) int {
	if m == nil {
		return 0
	}
	if f, ok := toFloat64(m[key]); ok {
		return int(f)
	}
	return 0
}
