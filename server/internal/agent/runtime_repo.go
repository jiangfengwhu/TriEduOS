package agent

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
)

// errTxAbort is a sentinel error returned from an agent transaction callback to
// intentionally roll back and exit without treating the abort as an error.
var errTxAbort = errors.New("agent: abort transaction")

type agentTxBeginner interface {
	Begin(ctx context.Context) (pgx.Tx, error)
}

// runTx executes fn inside a PostgreSQL transaction via pgx.BeginFunc.
// It returns (true, nil) when the transaction commits, (false, nil) when fn
// returns errTxAbort (rolling back cleanly), and (false, err) on any other error.
func runTx(ctx context.Context, pool *pgxpool.Pool, fn func(pgx.Tx) error) (bool, error) {
	if pool == nil {
		return false, apierror.New(503, "DB_UNAVAILABLE", "Database connection is not configured")
	}
	return runTxWith(ctx, pool, fn)
}

func runTxWith(ctx context.Context, db agentTxBeginner, fn func(pgx.Tx) error) (bool, error) {
	err := pgx.BeginFunc(ctx, db, fn)
	if err == nil {
		return true, nil
	}
	if errors.Is(err, errTxAbort) {
		return false, nil
	}
	return false, err
}

type dbQuerier interface {
	Exec(ctx context.Context, sql string, arguments ...any) (pgconn.CommandTag, error)
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
}

// persistRunUsageMetrics 将本次执行累计的 Token 用量、TTFT、耗时与 LLM 调用次数回写至 agent_runs。
func persistRunUsageMetrics(ctx context.Context, db dbQuerier, runID string, usage ai.UsageMetrics, runLatencyMs int64) error {
	if db == nil {
		return nil
	}
	_, err := db.Exec(ctx, `
		UPDATE agent_runs
		SET prompt_tokens = prompt_tokens + $1,
		    completion_tokens = completion_tokens + $2,
		    total_tokens = total_tokens + $3,
		    ttft_ms = CASE WHEN ttft_ms = 0 AND $4 > 0 THEN $4 ELSE ttft_ms END,
		    latency_ms = latency_ms + $5,
		    llm_calls_count = llm_calls_count + $6
		WHERE id = $7`,
		usage.PromptTokens,
		usage.CompletionTokens,
		usage.TotalTokens,
		usage.TTFTMs,
		runLatencyMs,
		max(usage.LLMCallsCount, 1),
		runID,
	)
	return err
}

type runtimeRepo struct {
	pool *pgxpool.Pool
}

func newRuntimeRepo(pool *pgxpool.Pool) *runtimeRepo {
	return &runtimeRepo{pool: pool}
}

type sessionRow struct {
	ID        string
	SchoolID  string
	UserID    string
	Role      string
	StudentID *string
	Title     string
	Status    string
	LastRunID *string
	CreatedAt time.Time
	UpdatedAt time.Time
}

type runRow struct {
	ID               string
	SessionID        string
	SchoolID         string
	UserID           string
	Role             string
	StudentID        *string
	Status           string
	Provider         *string
	Model            *string
	Locale           string
	InputMessage     string
	AttachmentsJSON  string
	MessagesJSON     string
	FinalOutput      string
	ResultCardsJSON  string
	ErrorCode        *string
	ErrorMessage     *string
	LastSeq          int
	PromptTokens     int
	CompletionTokens int
	TotalTokens      int
	TTFTMs           int64
	LatencyMs        int64
	LLMCallsCount    int
	HeartbeatAt      time.Time
	TimeoutAt        time.Time
	StartedAt        *time.Time
	CompletedAt      *time.Time
	CreatedAt        time.Time
	UpdatedAt        time.Time
}

type stepRow struct {
	ID          string
	RunID       string
	Seq         int
	StepType    string
	Title       string
	PayloadJSON string
	CreatedAt   time.Time
}

type pendingActionRow struct {
	ID                 string
	RunID              string
	SessionID          string
	StepSeq            int
	SchoolID           string
	ActorUserID        string
	ActorRole          string
	ToolName           string
	ToolCallID         string
	RiskLevel          string
	Title              string
	Summary            string
	ImpactSummary      string
	ParamsSnapshotJSON  string
	EditableFieldsJSON  string
	EditedParamsJSON    *string
	WorkspaceTargetJSON *string
	IdempotencyKey      string
	Status             string
	ExpiresAt          time.Time
	DecidedBy          *string
	DecidedAt          *time.Time
	ConfirmedAt        *time.Time
	ExecutedAt         *time.Time
	ResultJSON         *string
	ErrorMessage       *string
	CreatedAt          time.Time
	UpdatedAt          time.Time
}

type auditLogRow struct {
	ID              string
	SchoolID        string
	ActorUserID     string
	ActorRole       string
	SessionID       *string
	RunID           *string
	PendingActionID *string
	ToolName        string
	RiskLevel       string
	Decision        string
	ParamsBefore    string
	ParamsAfter     *string
	OutcomeStatus   string
	ErrorCode       *string
	ErrorMessage    *string
	IdempotencyKey  *string
	CreatedAt       time.Time
}

func formatTime(t time.Time) string {
	return t.UTC().Format(time.RFC3339)
}

func formatTimePtr(t *time.Time) *string {
	if t == nil {
		return nil
	}
	s := t.UTC().Format(time.RFC3339)
	return &s
}

func safeJSONUnmarshal[T any](raw string, fallback T) T {
	if strings.TrimSpace(raw) == "" {
		return fallback
	}
	var out T
	if err := json.Unmarshal([]byte(raw), &out); err != nil {
		return fallback
	}
	return out
}

func mapSessionRow(r sessionRow) SessionItem {
	return SessionItem{
		ID:        r.ID,
		SchoolID:  r.SchoolID,
		UserID:    r.UserID,
		Role:      r.Role,
		StudentID: r.StudentID,
		Title:     r.Title,
		Status:    r.Status,
		LastRunID: r.LastRunID,
		CreatedAt: formatTime(r.CreatedAt),
		UpdatedAt: formatTime(r.UpdatedAt),
	}
}

func mapRunRow(r runRow) RunItem {
	locale := "zh-CN"
	if r.Locale == "en" {
		locale = "en"
	}
	cards := safeJSONUnmarshal(r.ResultCardsJSON, []map[string]any{})
	if cards == nil {
		cards = []map[string]any{}
	}
	attachments := safeJSONUnmarshal(r.AttachmentsJSON, []ai.ImageAttachment{})
	if len(attachments) == 0 {
		attachments = nil
	}
	return RunItem{
		ID:               r.ID,
		SessionID:        r.SessionID,
		SchoolID:         r.SchoolID,
		UserID:           r.UserID,
		Role:             r.Role,
		StudentID:        r.StudentID,
		Status:           r.Status,
		Provider:         r.Provider,
		Model:            r.Model,
		Locale:           locale,
		InputMessage:     r.InputMessage,
		Attachments:      attachments,
		FinalOutput:      r.FinalOutput,
		ResultCards:      cards,
		Citations:        []CitationItem{},
		ErrorCode:        r.ErrorCode,
		ErrorMessage:     r.ErrorMessage,
		LastSeq:          r.LastSeq,
		PromptTokens:     r.PromptTokens,
		CompletionTokens: r.CompletionTokens,
		TotalTokens:      r.TotalTokens,
		TTFTMs:           r.TTFTMs,
		LatencyMs:        r.LatencyMs,
		LLMCallsCount:    r.LLMCallsCount,
		HeartbeatAt:      formatTime(r.HeartbeatAt),
		TimeoutAt:        formatTime(r.TimeoutAt),
		StartedAt:        formatTimePtr(r.StartedAt),
		CompletedAt:      formatTimePtr(r.CompletedAt),
		CreatedAt:        formatTime(r.CreatedAt),
		UpdatedAt:        formatTime(r.UpdatedAt),
	}
}

func mapStepRow(r stepRow) RunStepItem {
	payload := safeJSONUnmarshal(r.PayloadJSON, map[string]any{})
	if payload == nil {
		payload = map[string]any{}
	}
	return RunStepItem{
		ID:        r.ID,
		RunID:     r.RunID,
		Seq:       r.Seq,
		StepType:  r.StepType,
		Title:     r.Title,
		Payload:   payload,
		CreatedAt: formatTime(r.CreatedAt),
	}
}

func mapPendingActionRow(r pendingActionRow) PendingActionItem {
	paramsSnap := safeJSONUnmarshal(r.ParamsSnapshotJSON, map[string]any{})
	if paramsSnap == nil {
		paramsSnap = map[string]any{}
	}
	editable := safeJSONUnmarshal(r.EditableFieldsJSON, []EditableField{})
	if editable == nil {
		editable = []EditableField{}
	}
	var edited map[string]any
	if r.EditedParamsJSON != nil && strings.TrimSpace(*r.EditedParamsJSON) != "" {
		edited = safeJSONUnmarshal(*r.EditedParamsJSON, map[string]any{})
	}
	var wsTarget *WorkspacePrefillTarget
	if r.WorkspaceTargetJSON != nil && strings.TrimSpace(*r.WorkspaceTargetJSON) != "" {
		var parsed WorkspacePrefillTarget
		if err := json.Unmarshal([]byte(*r.WorkspaceTargetJSON), &parsed); err == nil && (parsed.Tab != "" || parsed.FormKey != "") {
			wsTarget = &parsed
		}
	}
	var res map[string]any
	if r.ResultJSON != nil && strings.TrimSpace(*r.ResultJSON) != "" {
		res = safeJSONUnmarshal(*r.ResultJSON, map[string]any{})
	}
	return PendingActionItem{
		ID:              r.ID,
		RunID:           r.RunID,
		SessionID:       r.SessionID,
		StepSeq:         r.StepSeq,
		SchoolID:        r.SchoolID,
		ActorUserID:     r.ActorUserID,
		ActorRole:       r.ActorRole,
		ToolName:        r.ToolName,
		ToolCallID:      r.ToolCallID,
		RiskLevel:       RiskLevel(r.RiskLevel),
		Title:           r.Title,
		Summary:         r.Summary,
		ImpactSummary:   r.ImpactSummary,
		ParamsSnapshot:  paramsSnap,
		EditableFields:  editable,
		EditedParams:    edited,
		WorkspaceTarget: wsTarget,
		RefreshDomains:  BuildWorkspaceRefreshDomains(r.ToolName),
		IdempotencyKey:  r.IdempotencyKey,
		Status:         r.Status,
		ExpiresAt:      formatTime(r.ExpiresAt),
		DecidedBy:      r.DecidedBy,
		DecidedAt:      formatTimePtr(r.DecidedAt),
		ConfirmedAt:    formatTimePtr(r.ConfirmedAt),
		ExecutedAt:     formatTimePtr(r.ExecutedAt),
		Result:         res,
		ErrorMessage:   r.ErrorMessage,
		CreatedAt:      formatTime(r.CreatedAt),
		UpdatedAt:      formatTime(r.UpdatedAt),
	}
}

func mapAuditLogRow(r auditLogRow) AuditLogItem {
	before := safeJSONUnmarshal(r.ParamsBefore, map[string]any{})
	if before == nil {
		before = map[string]any{}
	}
	var after map[string]any
	if r.ParamsAfter != nil && strings.TrimSpace(*r.ParamsAfter) != "" {
		after = safeJSONUnmarshal(*r.ParamsAfter, map[string]any{})
	}
	return AuditLogItem{
		ID:              r.ID,
		SchoolID:        r.SchoolID,
		ActorUserID:     r.ActorUserID,
		ActorRole:       r.ActorRole,
		SessionID:       r.SessionID,
		RunID:           r.RunID,
		PendingActionID: r.PendingActionID,
		ToolName:        r.ToolName,
		RiskLevel:       RiskLevel(r.RiskLevel),
		Decision:        r.Decision,
		ParamsBefore:    before,
		ParamsAfter:     after,
		OutcomeStatus:   r.OutcomeStatus,
		ErrorCode:       r.ErrorCode,
		ErrorMessage:    r.ErrorMessage,
		IdempotencyKey:  r.IdempotencyKey,
		CreatedAt:       formatTime(r.CreatedAt),
	}
}

func scanSession(row pgx.Row) (sessionRow, error) {
	var r sessionRow
	err := row.Scan(
		&r.ID, &r.SchoolID, &r.UserID, &r.Role, &r.StudentID,
		&r.Title, &r.Status, &r.LastRunID, &r.CreatedAt, &r.UpdatedAt,
	)
	return r, err
}

func scanRun(row pgx.Row) (runRow, error) {
	var r runRow
	err := row.Scan(
		&r.ID, &r.SessionID, &r.SchoolID, &r.UserID, &r.Role, &r.StudentID,
		&r.Status, &r.Provider, &r.Model, &r.Locale, &r.InputMessage, &r.AttachmentsJSON, &r.MessagesJSON,
		&r.FinalOutput, &r.ResultCardsJSON, &r.ErrorCode, &r.ErrorMessage,
		&r.LastSeq, &r.PromptTokens, &r.CompletionTokens, &r.TotalTokens,
		&r.TTFTMs, &r.LatencyMs, &r.LLMCallsCount,
		&r.HeartbeatAt, &r.TimeoutAt, &r.StartedAt, &r.CompletedAt,
		&r.CreatedAt, &r.UpdatedAt,
	)
	return r, err
}

func scanRunMeta(row pgx.Row) (runRow, error) {
	var r runRow
	err := row.Scan(
		&r.ID, &r.SessionID, &r.SchoolID, &r.UserID, &r.Role, &r.StudentID,
		&r.Status, &r.Provider, &r.Model, &r.Locale, &r.InputMessage, &r.AttachmentsJSON,
		&r.FinalOutput, &r.ResultCardsJSON, &r.ErrorCode, &r.ErrorMessage,
		&r.LastSeq, &r.PromptTokens, &r.CompletionTokens, &r.TotalTokens,
		&r.TTFTMs, &r.LatencyMs, &r.LLMCallsCount,
		&r.HeartbeatAt, &r.TimeoutAt, &r.StartedAt, &r.CompletedAt,
		&r.CreatedAt, &r.UpdatedAt,
	)
	return r, err
}

func scanRunMetaWithSessionTitle(row pgx.Row) (runRow, string, error) {
	var r runRow
	var sessionTitle string
	err := row.Scan(
		&r.ID, &r.SessionID, &r.SchoolID, &r.UserID, &r.Role, &r.StudentID,
		&r.Status, &r.Provider, &r.Model, &r.Locale, &r.InputMessage, &r.AttachmentsJSON,
		&r.FinalOutput, &r.ResultCardsJSON, &r.ErrorCode, &r.ErrorMessage,
		&r.LastSeq, &r.PromptTokens, &r.CompletionTokens, &r.TotalTokens,
		&r.TTFTMs, &r.LatencyMs, &r.LLMCallsCount,
		&r.HeartbeatAt, &r.TimeoutAt, &r.StartedAt, &r.CompletedAt,
		&r.CreatedAt, &r.UpdatedAt, &sessionTitle,
	)
	return r, sessionTitle, err
}

func scanStep(row pgx.Row) (stepRow, error) {
	var r stepRow
	err := row.Scan(&r.ID, &r.RunID, &r.Seq, &r.StepType, &r.Title, &r.PayloadJSON, &r.CreatedAt)
	return r, err
}

func scanPendingAction(row pgx.Row) (pendingActionRow, error) {
	var r pendingActionRow
	err := row.Scan(
		&r.ID, &r.RunID, &r.SessionID, &r.StepSeq, &r.SchoolID,
		&r.ActorUserID, &r.ActorRole, &r.ToolName, &r.ToolCallID, &r.RiskLevel,
		&r.Title, &r.Summary, &r.ImpactSummary, &r.ParamsSnapshotJSON, &r.EditableFieldsJSON,
		&r.EditedParamsJSON, &r.WorkspaceTargetJSON, &r.IdempotencyKey, &r.Status, &r.ExpiresAt,
		&r.DecidedBy, &r.DecidedAt, &r.ConfirmedAt, &r.ExecutedAt,
		&r.ResultJSON, &r.ErrorMessage, &r.CreatedAt, &r.UpdatedAt,
	)
	return r, err
}

func scanAuditLog(row pgx.Row) (auditLogRow, error) {
	var r auditLogRow
	err := row.Scan(
		&r.ID, &r.SchoolID, &r.ActorUserID, &r.ActorRole, &r.SessionID,
		&r.RunID, &r.PendingActionID, &r.ToolName, &r.RiskLevel, &r.Decision,
		&r.ParamsBefore, &r.ParamsAfter, &r.OutcomeStatus, &r.ErrorCode,
		&r.ErrorMessage, &r.IdempotencyKey, &r.CreatedAt,
	)
	return r, err
}

const (
	sessionSelectCols  = `id, school_id, user_id, role, student_id, title, status, last_run_id, created_at, updated_at`
	runSelectCols      = `id, session_id, school_id, user_id, role, student_id, status, provider, model, locale, input_message, attachments_json, messages_json, final_output, result_cards_json, error_code, error_message, last_seq, prompt_tokens, completion_tokens, total_tokens, ttft_ms, latency_ms, llm_calls_count, heartbeat_at, timeout_at, started_at, completed_at, created_at, updated_at`
	runMetaSelectCols  = `id, session_id, school_id, user_id, role, student_id, status, provider, model, locale, input_message, attachments_json, final_output, result_cards_json, error_code, error_message, last_seq, prompt_tokens, completion_tokens, total_tokens, ttft_ms, latency_ms, llm_calls_count, heartbeat_at, timeout_at, started_at, completed_at, created_at, updated_at`
	runMetaSelectColsR = `r.id, r.session_id, r.school_id, r.user_id, r.role, r.student_id, r.status, r.provider, r.model, r.locale, r.input_message, r.attachments_json, r.final_output, r.result_cards_json, r.error_code, r.error_message, r.last_seq, r.prompt_tokens, r.completion_tokens, r.total_tokens, r.ttft_ms, r.latency_ms, r.llm_calls_count, r.heartbeat_at, r.timeout_at, r.started_at, r.completed_at, r.created_at, r.updated_at`
	stepSelectCols     = `id, run_id, seq, step_type, title, payload_json, created_at`
	actionSelectCols   = `id, run_id, session_id, step_seq, school_id, actor_user_id, actor_role, tool_name, tool_call_id, risk_level, title, summary, impact_summary, params_snapshot_json, editable_fields_json, edited_params_json, workspace_target_json, idempotency_key, status, expires_at, decided_by, decided_at, confirmed_at, executed_at, result_json, error_message, created_at, updated_at`
	auditSelectCols    = `id, school_id, actor_user_id, actor_role, session_id, run_id, pending_action_id, tool_name, risk_level, decision, params_before_json, params_after_json, outcome_status, error_code, error_message, idempotency_key, created_at`
)

func (r *runtimeRepo) getSessionByID(ctx context.Context, id string) (*sessionRow, error) {
	row, err := scanSession(r.pool.QueryRow(ctx, `SELECT `+sessionSelectCols+` FROM agent_sessions WHERE id = $1 LIMIT 1`, id))
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, nil
		}
		return nil, err
	}
	return &row, nil
}

func (r *runtimeRepo) getRunByID(ctx context.Context, id string) (*runRow, error) {
	row, err := scanRun(r.pool.QueryRow(ctx, `SELECT `+runSelectCols+` FROM agent_runs WHERE id = $1 LIMIT 1`, id))
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, nil
		}
		return nil, err
	}
	return &row, nil
}

type runFallbackMeta struct {
	UsedFallback   bool
	FallbackReason string
}

// shouldParseStepMetaPayload 在 JSON 反序列化前对 payload_json 做轻量关键字预过滤，
// 按 step_type 判断是否可能包含 fallback 或 citation 元数据，跳过大量纯文本步骤的解析开销。
func shouldParseStepMetaPayload(stepType, payloadJSON string) (wantFallback bool, wantCitations bool) {
	if payloadJSON == "" {
		return false, false
	}
	switch stepType {
	case "status_change":
		return strings.Contains(payloadJSON, "usedFallback") || strings.Contains(payloadJSON, "fallbackReason"), false
	case "tool_result":
		return false, strings.Contains(payloadJSON, "citation")
	case "assistant_message":
		return strings.Contains(payloadJSON, "usedFallback") || strings.Contains(payloadJSON, "fallbackReason"),
			strings.Contains(payloadJSON, "citation")
	default:
		return false, false
	}
}

// mergeRunStepMetaPayload 按 step_type 从单条步骤的 payload_json 中提取 fallback 与 citations 元数据。
// 返回值表示本次是否实际执行了 JSON 反序列化。
func mergeRunStepMetaPayload(
	runID, stepType, payloadJSON string,
	fbMeta map[string]runFallbackMeta,
	groupedCitations map[string][]CitationItem,
) bool {
	wantFallback, wantCitations := shouldParseStepMetaPayload(stepType, payloadJSON)
	if !wantFallback && !wantCitations {
		return false
	}
	payload := safeJSONUnmarshal(payloadJSON, map[string]any{})
	if wantFallback {
		if uf, ok := payload["usedFallback"].(bool); ok && uf {
			cur := fbMeta[runID]
			cur.UsedFallback = true
			if fr, ok := payload["fallbackReason"].(string); ok && strings.TrimSpace(fr) != "" {
				cur.FallbackReason = strings.TrimSpace(fr)
			}
			fbMeta[runID] = cur
		} else if fr, ok := payload["fallbackReason"].(string); ok && strings.TrimSpace(fr) != "" {
			cur := fbMeta[runID]
			if cur.FallbackReason == "" {
				cur.FallbackReason = strings.TrimSpace(fr)
				fbMeta[runID] = cur
			}
		}
	}
	if wantCitations {
		if cits := extractCitationsFromStepPayload(payload); len(cits) > 0 {
			groupedCitations[runID] = append(groupedCitations[runID], cits...)
		}
	}
	return true
}

// loadRunStepMetaByRunIDs 在单次查询中从 agent_run_steps 读取指定运行的
// usedFallback / fallbackReason 与结构化 citations 元数据（零 Schema 迁移）。
func (r *runtimeRepo) loadRunStepMetaByRunIDs(ctx context.Context, runIDs []string) (map[string]runFallbackMeta, map[string][]CitationItem) {
	fbOut := make(map[string]runFallbackMeta)
	citOut := make(map[string][]CitationItem)
	if r == nil || r.pool == nil || len(runIDs) == 0 {
		return fbOut, citOut
	}
	rows, err := r.pool.Query(ctx, `
		SELECT run_id, step_type, payload_json
		FROM agent_run_steps
		WHERE run_id = ANY($1::text[])
		  AND step_type IN ('assistant_message', 'status_change', 'tool_result')
		ORDER BY run_id ASC, seq ASC`,
		runIDs,
	)
	if err != nil {
		return fbOut, citOut
	}
	defer rows.Close()

	grouped := make(map[string][]CitationItem)
	for rows.Next() {
		var rid, stepType, payloadJSON string
		if sErr := rows.Scan(&rid, &stepType, &payloadJSON); sErr != nil {
			continue
		}
		mergeRunStepMetaPayload(rid, stepType, payloadJSON, fbOut, grouped)
	}
	for rid, list := range grouped {
		citOut[rid] = dedupeAndCapCitations(DefaultMaxRunCitations, list)
	}
	return fbOut, citOut
}

func applyFallbackMetaToRun(item *RunItem, metaMap map[string]runFallbackMeta) {
	if item == nil {
		return
	}
	if meta, ok := metaMap[item.ID]; ok {
		item.UsedFallback = meta.UsedFallback
		item.FallbackReason = meta.FallbackReason
	}
}

func applyCitationsToRun(item *RunItem, citationsMap map[string][]CitationItem) {
	if item == nil {
		return
	}
	if list, ok := citationsMap[item.ID]; ok && len(list) > 0 {
		item.Citations = dedupeAndCapCitations(DefaultMaxRunCitations, list)
		return
	}
	if item.Citations == nil {
		item.Citations = []CitationItem{}
	}
}

// extractRunStepMetaAndSortSteps 在单次内存遍历中过滤 assistant_delta，
// 提取 usedFallback/fallbackReason 与结构化 citations，并按 created_at ASC, seq ASC 排序。
// 输入 rawSteps 预期已按 (run_id, seq ASC) 索引顺序读取。
func extractRunStepMetaAndSortSteps(rawSteps []stepRow) ([]RunStepItem, map[string]runFallbackMeta, map[string][]CitationItem) {
	fbMeta := make(map[string]runFallbackMeta)
	groupedCitations := make(map[string][]CitationItem)
	if len(rawSteps) == 0 {
		return make([]RunStepItem, 0), fbMeta, make(map[string][]CitationItem)
	}

	type sortableStep struct {
		item      RunStepItem
		createdAt time.Time
	}
	sortable := make([]sortableStep, 0, len(rawSteps))

	for _, st := range rawSteps {
		if st.StepType == "assistant_delta" {
			continue
		}
		item := mapStepRow(st)
		if st.StepType == "assistant_message" || st.StepType == "status_change" {
			if uf, ok := item.Payload["usedFallback"].(bool); ok && uf {
				cur := fbMeta[st.RunID]
				cur.UsedFallback = true
				if fr, ok := item.Payload["fallbackReason"].(string); ok && strings.TrimSpace(fr) != "" {
					cur.FallbackReason = strings.TrimSpace(fr)
				}
				fbMeta[st.RunID] = cur
			} else if fr, ok := item.Payload["fallbackReason"].(string); ok && strings.TrimSpace(fr) != "" {
				cur := fbMeta[st.RunID]
				if cur.FallbackReason == "" {
					cur.FallbackReason = strings.TrimSpace(fr)
					fbMeta[st.RunID] = cur
				}
			}
		}
		if st.StepType == "tool_result" || st.StepType == "assistant_message" {
			if cits := extractCitationsFromStepPayload(item.Payload); len(cits) > 0 {
				groupedCitations[st.RunID] = append(groupedCitations[st.RunID], cits...)
			}
		}
		sortable = append(sortable, sortableStep{
			item:      item,
			createdAt: st.CreatedAt,
		})
	}

	citationsMap := make(map[string][]CitationItem, len(groupedCitations))
	for rid, list := range groupedCitations {
		citationsMap[rid] = dedupeAndCapCitations(DefaultMaxRunCitations, list)
	}

	slices.SortStableFunc(sortable, func(a, b sortableStep) int {
		if c := a.createdAt.Compare(b.createdAt); c != 0 {
			return c
		}
		return cmp.Compare(a.item.Seq, b.item.Seq)
	})

	steps := make([]RunStepItem, len(sortable))
	for i := range sortable {
		steps[i] = sortable[i].item
	}
	return steps, fbMeta, citationsMap
}

func (r *runtimeRepo) getActionByID(ctx context.Context, id string) (*pendingActionRow, error) {
	row, err := scanPendingAction(r.pool.QueryRow(ctx, `SELECT `+actionSelectCols+` FROM agent_pending_actions WHERE id = $1 LIMIT 1`, id))
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, nil
		}
		return nil, err
	}
	return &row, nil
}

func (r *runtimeRepo) appendStepTx(ctx context.Context, tx pgx.Tx, runID string, curSeq *int, stepType, title string, payload map[string]any, now time.Time) (RunStepItem, error) {
	nextSeq := *curSeq + 1
	stepID := "ags_" + ai.RandomHex(6)
	payloadBytes, _ := json.Marshal(payload)

	if _, err := tx.Exec(ctx, `
		INSERT INTO agent_run_steps (id, run_id, seq, step_type, title, payload_json, created_at)
		VALUES ($1, $2, $3, $4, $5, $6, $7)`,
		stepID, runID, nextSeq, stepType, title, string(payloadBytes), now,
	); err != nil {
		return RunStepItem{}, err
	}
	*curSeq = nextSeq

	return RunStepItem{
		ID:        stepID,
		RunID:     runID,
		Seq:       nextSeq,
		StepType:  stepType,
		Title:     title,
		Payload:   payload,
		CreatedAt: formatTime(now),
	}, nil
}

func (r *runtimeRepo) appendStep(ctx context.Context, runID, stepType, title string, payload map[string]any) (RunStepItem, error) {
	var step RunStepItem
	if _, err := runTx(ctx, r.pool, func(tx pgx.Tx) error {
		// Lock the parent run row so concurrent step appends serialize cleanly on seq
		var curSeq int
		if err := tx.QueryRow(ctx, `SELECT last_seq FROM agent_runs WHERE id = $1 FOR UPDATE`, runID).Scan(&curSeq); err != nil {
			return err
		}
		now := time.Now().UTC()
		var err error
		step, err = r.appendStepTx(ctx, tx, runID, &curSeq, stepType, title, payload, now)
		if err != nil {
			return err
		}

		_, err = tx.Exec(ctx, `
			UPDATE agent_runs SET last_seq = $1, heartbeat_at = $2, updated_at = $2 WHERE id = $3`,
			curSeq, now, runID,
		)
		return err
	}); err != nil {
		return RunStepItem{}, err
	}

	return step, nil
}

type batchStepSpec struct {
	StepType string
	Title    string
	Payload  map[string]any
}

// startRunBatch transitions a run to 'running' and appends initial steps (status_change, plan)
// in a single transaction, eliminating multiple serial lock acquisitions and round-trips.
func (r *runtimeRepo) startRunBatch(ctx context.Context, runID string, steps []batchStepSpec) ([]RunStepItem, error) {
	var created []RunStepItem
	committed, err := runTx(ctx, r.pool, func(tx pgx.Tx) error {
		var curSeq int
		if err := tx.QueryRow(ctx, `
			SELECT last_seq FROM agent_runs
			WHERE id = $1 AND status IN ('queued', 'running', 'awaiting_confirmation')
			FOR UPDATE`, runID,
		).Scan(&curSeq); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return errTxAbort
			}
			return err
		}

		now := time.Now().UTC()
		created = make([]RunStepItem, 0, len(steps))
		for _, spec := range steps {
			st, err := r.appendStepTx(ctx, tx, runID, &curSeq, spec.StepType, spec.Title, spec.Payload, now)
			if err != nil {
				return err
			}
			created = append(created, st)
		}

		_, err := tx.Exec(ctx, `
			UPDATE agent_runs
			SET status = 'running',
			    started_at = COALESCE(started_at, $1),
			    last_seq = $2,
			    heartbeat_at = $1,
			    updated_at = $1
			WHERE id = $3`,
			now, curSeq, runID,
		)
		return err
	})
	if err != nil {
		return nil, err
	}
	if !committed {
		return nil, nil
	}
	return created, nil
}

// commitStepsAndAudit writes an optional audit log, appends one or more steps, and updates
// last_seq and heartbeat_at in a single database transaction with one parent row lock.
func (r *runtimeRepo) commitStepsAndAudit(ctx context.Context, runID string, auditIn *writeAuditInput, steps []batchStepSpec) ([]RunStepItem, error) {
	var created []RunStepItem
	if _, err := runTx(ctx, r.pool, func(tx pgx.Tx) error {
		var curSeq int
		if err := tx.QueryRow(ctx, `SELECT last_seq FROM agent_runs WHERE id = $1 FOR UPDATE`, runID).Scan(&curSeq); err != nil {
			return err
		}

		if auditIn != nil {
			if _, err := r.writeAuditLogWith(ctx, tx, *auditIn); err != nil {
				return err
			}
		}

		now := time.Now().UTC()
		created = make([]RunStepItem, 0, len(steps))
		for _, spec := range steps {
			st, err := r.appendStepTx(ctx, tx, runID, &curSeq, spec.StepType, spec.Title, spec.Payload, now)
			if err != nil {
				return err
			}
			created = append(created, st)
		}

		_, err := tx.Exec(ctx, `
			UPDATE agent_runs SET last_seq = $1, heartbeat_at = $2, updated_at = $2 WHERE id = $3`,
			curSeq, now, runID,
		)
		return err
	}); err != nil {
		return nil, err
	}
	return created, nil
}

type writeAuditInput struct {
	SchoolID        string
	ActorUserID     string
	ActorRole       string
	SessionID       *string
	RunID           *string
	PendingActionID *string
	ToolName        string
	RiskLevel       RiskLevel
	Decision        string
	ParamsBefore    map[string]any
	ParamsAfter     map[string]any
	OutcomeStatus   string
	ErrorCode       *string
	ErrorMessage    *string
	IdempotencyKey  *string
}

func (r *runtimeRepo) writeAuditLog(ctx context.Context, in writeAuditInput) (string, error) {
	return r.writeAuditLogWith(ctx, r.pool, in)
}

func (r *runtimeRepo) writeAuditLogWith(ctx context.Context, q dbQuerier, in writeAuditInput) (string, error) {
	id := "aal_" + ai.RandomHex(6)
	now := time.Now().UTC()
	beforeBytes, _ := json.Marshal(in.ParamsBefore)
	var afterStr *string
	if in.ParamsAfter != nil {
		b, _ := json.Marshal(in.ParamsAfter)
		s := string(b)
		afterStr = &s
	}
	_, err := q.Exec(ctx, `
		INSERT INTO agent_audit_logs (
			id, school_id, actor_user_id, actor_role, session_id, run_id,
			pending_action_id, tool_name, risk_level, decision,
			params_before_json, params_after_json, outcome_status,
			error_code, error_message, idempotency_key, created_at
		) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)`,
		id, in.SchoolID, in.ActorUserID, in.ActorRole, in.SessionID, in.RunID,
		in.PendingActionID, in.ToolName, string(in.RiskLevel), in.Decision,
		string(beforeBytes), afterStr, in.OutcomeStatus,
		in.ErrorCode, in.ErrorMessage, in.IdempotencyKey, now,
	)
	return id, err
}

func (r *runtimeRepo) dispatchAgentNotificationWith(
	ctx context.Context,
	q dbQuerier,
	schoolID, userID, role string,
	studentID *string,
	severity, title, body, targetEntityID string,
) error {
	if q == nil {
		return nil
	}
	if severity == "" {
		severity = "info"
	}
	// Check user preference enable_agent_alerts (default enabled = 1)
	var enabled int
	err := q.QueryRow(ctx, `SELECT enable_agent_alerts FROM notification_preferences WHERE user_id = $1 LIMIT 1`, userID).Scan(&enabled)
	if err == nil && enabled == 0 {
		return nil
	}
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return err
	}

	notifID := "ntf_" + ai.RandomHex(6)
	_, err = q.Exec(ctx, `
		INSERT INTO notifications (
			id, school_id, user_id, role, category, severity, title, body,
			target_view, target_entity_id, child_student_id, is_read, created_at
		) VALUES ($1,$2,$3,$4,'agent',$5,$6,$7,'ai_assistant',$8,$9,0,NOW())`,
		notifID, schoolID, userID, role, severity, title, body, targetEntityID, studentID,
	)
	return err
}

func strPtr(s string) *string {
	if strings.TrimSpace(s) == "" {
		return nil
	}
	v := strings.TrimSpace(s)
	return &v
}

func buildInClause(startIdx, count int) string {
	parts := make([]string, count)
	for i := range count {
		parts[i] = fmt.Sprintf("$%d", startIdx+i)
	}
	return strings.Join(parts, ",")
}
