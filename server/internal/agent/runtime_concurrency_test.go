package agent

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
)

func TestRuntimeServiceConcurrencySlotLimits(t *testing.T) {
	rt := NewRuntimeService(nil, nil, nil)
	rt.SetMaxConcurrentRuns(3)
	rt.SetMaxUserConcurrentRuns(2)

	// User A reserves 2 slots -> OK
	relA1, err := rt.TryReserveRunSlot("user_a")
	if err != nil {
		t.Fatalf("expected user_a slot 1 to succeed, got %v", err)
	}
	relA2, err := rt.TryReserveRunSlot("user_a")
	if err != nil {
		t.Fatalf("expected user_a slot 2 to succeed, got %v", err)
	}

	// User A 3rd concurrent slot -> 429 AGENT_USER_CONCURRENCY_LIMITED
	if _, err := rt.TryReserveRunSlot("user_a"); err == nil {
		t.Fatalf("expected user_a slot 3 to fail with per-user concurrency limit")
	} else {
		if appErr, ok := errors.AsType[*apierror.AppError](err); !ok || appErr.Status != http.StatusTooManyRequests || appErr.Code != "AGENT_USER_CONCURRENCY_LIMITED" {
			t.Fatalf("unexpected error for user concurrency limit: %v", err)
		}
	}

	// User B reserves 1 slot -> reaches global limit (3/3)
	relB1, err := rt.TryReserveRunSlot("user_b")
	if err != nil {
		t.Fatalf("expected user_b slot 1 to succeed, got %v", err)
	}

	// User C reserves 1 slot -> 429 AGENT_CONCURRENCY_LIMITED (global full)
	if _, err := rt.TryReserveRunSlot("user_c"); err == nil {
		t.Fatalf("expected user_c slot 1 to fail with global concurrency limit")
	} else {
		if appErr, ok := errors.AsType[*apierror.AppError](err); !ok || appErr.Status != http.StatusTooManyRequests || appErr.Code != "AGENT_CONCURRENCY_LIMITED" {
			t.Fatalf("unexpected error for global concurrency limit: %v", err)
		}
	}

	// Release one slot from user_a -> user_c can now reserve
	relA1()
	relC1, err := rt.TryReserveRunSlot("user_c")
	if err != nil {
		t.Fatalf("expected user_c slot to succeed after user_a released one, got %v", err)
	}

	// Cleanup all slots
	relA2()
	relB1()
	relC1()

	// Calling release again should be idempotent
	relA1()
}

func TestRuntimeServiceBackgroundWorkflowSubBudgetProtectsInteractive(t *testing.T) {
	rt := NewRuntimeService(nil, nil, nil)
	rt.SetMaxConcurrentRuns(8)
	rt.SetMaxBackgroundWorkflowRuns(2)
	rt.SetMaxUserConcurrentRuns(2)

	// Simulate a top-of-the-hour burst of 20 scheduled workflows from distinct users.
	var bgReleases []func()
	bgLimited := 0
	for i := range 20 {
		uid := "wf_user_" + string(rune('a'+i))
		rel, err := rt.TryReserveBackgroundWorkflowSlot(uid)
		if err != nil {
			appErr, ok := errors.AsType[*apierror.AppError](err)
			if !ok || appErr.Status != http.StatusTooManyRequests || appErr.Code != "AGENT_BACKGROUND_CONCURRENCY_LIMITED" {
				t.Fatalf("expected 429 AGENT_BACKGROUND_CONCURRENCY_LIMITED, got %v", err)
			}
			bgLimited++
			continue
		}
		bgReleases = append(bgReleases, rel)
	}
	if len(bgReleases) != 2 || bgLimited != 18 {
		t.Fatalf("expected exactly 2 background slots reserved and 18 rejected, got reserved=%d rejected=%d", len(bgReleases), bgLimited)
	}

	// Foreground interactive Agent conversations must still acquire all 6 remaining reserved slots
	// without hitting 429 AGENT_CONCURRENCY_LIMITED.
	var fgReleases []func()
	for i := range 6 {
		uid := "fg_user_" + string(rune('a'+i))
		rel, err := rt.TryReserveRunSlot(uid)
		if err != nil {
			t.Fatalf("expected foreground interactive slot %d to succeed while background pool is full, got %v", i+1, err)
		}
		fgReleases = append(fgReleases, rel)
	}

	// 9th global slot (7th foreground while 2 background are running) should now hit global limit.
	if _, err := rt.TryReserveRunSlot("fg_user_overflow"); err == nil {
		t.Fatalf("expected global concurrency limit when all 8 slots are occupied")
	}

	// Releasing 1 background slot allows another background workflow to be admitted, and is idempotent.
	bgReleases[0]()
	bgReleases[0]()
	relNext, err := rt.TryReserveBackgroundWorkflowSlot("wf_user_next")
	if err != nil {
		t.Fatalf("expected background slot to be available after release, got %v", err)
	}
	relNext()
	bgReleases[1]()
	for _, rel := range fgReleases {
		rel()
	}
}

type fakeSessionRowStore struct {
	mu             sync.Mutex
	lastRunID      *string
	activeRunID    string
	activeStatus   string
	runMessages    map[string]string
	insertedRuns   []string
	pendingActions []pendingActionRow
	sessionLockHit int
}

type fakePendingActionRows struct {
	pgx.Rows
	rows []pendingActionRow
	idx  int
}

func (r *fakePendingActionRows) Close()                                       {}
func (r *fakePendingActionRows) Err() error                                   { return nil }
func (r *fakePendingActionRows) CommandTag() pgconn.CommandTag                { return pgconn.CommandTag{} }
func (r *fakePendingActionRows) FieldDescriptions() []pgconn.FieldDescription { return nil }
func (r *fakePendingActionRows) Next() bool {
	if r.idx >= len(r.rows) {
		return false
	}
	r.idx++
	return true
}
func (r *fakePendingActionRows) Scan(dest ...any) error {
	row := r.rows[r.idx-1]
	*(dest[0].(*string)) = row.ID
	*(dest[1].(*string)) = row.RunID
	*(dest[2].(*string)) = row.SessionID
	*(dest[3].(*int)) = row.StepSeq
	*(dest[4].(*string)) = row.SchoolID
	*(dest[5].(*string)) = row.ActorUserID
	*(dest[6].(*string)) = row.ActorRole
	*(dest[7].(*string)) = row.ToolName
	*(dest[8].(*string)) = row.ToolCallID
	*(dest[9].(*string)) = row.RiskLevel
	*(dest[10].(*string)) = row.Title
	*(dest[11].(*string)) = row.Summary
	*(dest[12].(*string)) = row.ImpactSummary
	*(dest[13].(*string)) = row.ParamsSnapshotJSON
	*(dest[14].(*string)) = row.EditableFieldsJSON
	*(dest[15].(**string)) = row.EditedParamsJSON
	*(dest[16].(**string)) = row.WorkspaceTargetJSON
	*(dest[17].(*string)) = row.IdempotencyKey
	*(dest[18].(*string)) = row.Status
	*(dest[19].(*time.Time)) = row.ExpiresAt
	*(dest[20].(**string)) = row.DecidedBy
	*(dest[21].(**time.Time)) = row.DecidedAt
	*(dest[22].(**time.Time)) = row.ConfirmedAt
	*(dest[23].(**time.Time)) = row.ExecutedAt
	*(dest[24].(**string)) = row.ResultJSON
	*(dest[25].(**string)) = row.ErrorMessage
	*(dest[26].(*time.Time)) = row.CreatedAt
	*(dest[27].(*time.Time)) = row.UpdatedAt
	return nil
}
func (r *fakePendingActionRows) Values() ([]any, error) { return nil, nil }
func (r *fakePendingActionRows) RawValues() [][]byte    { return nil }
func (r *fakePendingActionRows) Conn() *pgx.Conn        { return nil }

type fakeSessionScanRow struct {
	scan func(dest ...any) error
}

func (r fakeSessionScanRow) Scan(dest ...any) error { return r.scan(dest...) }

type fakeCreateRunTx struct {
	fakeAgentTx
	store *fakeSessionRowStore
}

func (tx *fakeCreateRunTx) Query(_ context.Context, sql string, args ...any) (pgx.Rows, error) {
	if strings.Contains(sql, "FROM agent_pending_actions") {
		tx.store.mu.Lock()
		defer tx.store.mu.Unlock()
		sessionID, _ := args[0].(string)
		userID, _ := args[1].(string)
		schoolID, _ := args[2].(string)
		runID, _ := args[3].(string)
		toolName, _ := args[4].(string)
		now, _ := args[5].(time.Time)
		matched := make([]pendingActionRow, 0)
		for i := len(tx.store.pendingActions) - 1; i >= 0; i-- {
			pa := tx.store.pendingActions[i]
			if pa.SessionID == sessionID &&
				pa.ActorUserID == userID &&
				pa.SchoolID == schoolID &&
				pa.RunID == runID &&
				pa.ToolName == toolName &&
				pa.Status == "pending" &&
				pa.ExpiresAt.After(now) {
				matched = append(matched, pa)
			}
		}
		return &fakePendingActionRows{rows: matched}, nil
	}
	return &fakePendingActionRows{}, nil
}

func (tx *fakeCreateRunTx) QueryRow(_ context.Context, sql string, args ...any) pgx.Row {
	switch {
	case strings.Contains(sql, "FROM agent_sessions"):
		return fakeSessionScanRow{scan: func(dest ...any) error {
			tx.store.mu.Lock()
			defer tx.store.mu.Unlock()
			if strings.Contains(sql, "FOR UPDATE") {
				tx.store.sessionLockHit++
			}
			ptr := dest[0].(**string)
			if tx.store.lastRunID != nil {
				v := *tx.store.lastRunID
				*ptr = &v
			} else {
				*ptr = nil
			}
			return nil
		}}
	case strings.Contains(sql, "status IN ('queued', 'running', 'awaiting_confirmation')"):
		return fakeSessionScanRow{scan: func(dest ...any) error {
			tx.store.mu.Lock()
			defer tx.store.mu.Unlock()
			if tx.store.activeRunID == "" {
				return pgx.ErrNoRows
			}
			*(dest[0].(*string)) = tx.store.activeRunID
			*(dest[1].(*string)) = tx.store.activeStatus
			return nil
		}}
	case strings.Contains(sql, "SELECT messages_json FROM agent_runs"):
		runID, _ := args[0].(string)
		return fakeSessionScanRow{scan: func(dest ...any) error {
			tx.store.mu.Lock()
			defer tx.store.mu.Unlock()
			raw, ok := tx.store.runMessages[runID]
			if !ok {
				return pgx.ErrNoRows
			}
			*(dest[0].(*string)) = raw
			return nil
		}}
	default:
		return fakeSessionScanRow{scan: func(dest ...any) error { return pgx.ErrNoRows }}
	}
}

func (tx *fakeCreateRunTx) Exec(_ context.Context, sql string, args ...any) (pgconn.CommandTag, error) {
	tx.store.mu.Lock()
	defer tx.store.mu.Unlock()
	switch {
	case strings.Contains(sql, "INSERT INTO agent_runs"):
		runID, _ := args[0].(string)
		tx.store.insertedRuns = append(tx.store.insertedRuns, runID)
		if strings.Contains(sql, "'awaiting_confirmation'") {
			tx.store.activeRunID = runID
			tx.store.activeStatus = "awaiting_confirmation"
		} else if len(args) > 6 {
			if statusArg, ok := args[6].(string); ok && (statusArg == "completed" || statusArg == "failed") {
				// Terminal Path B run does not remain active.
			} else {
				tx.store.activeRunID = runID
				tx.store.activeStatus = "queued"
			}
		} else {
			tx.store.activeRunID = runID
			tx.store.activeStatus = "queued"
		}
		if len(args) > 11 {
			if msgJSON, ok := args[11].(string); ok {
				if tx.store.runMessages == nil {
					tx.store.runMessages = make(map[string]string)
				}
				tx.store.runMessages[runID] = msgJSON
			}
		}
	case strings.Contains(sql, "INSERT INTO agent_pending_actions"):
		pa := pendingActionRow{
			ID:                 args[0].(string),
			RunID:              args[1].(string),
			SessionID:          args[2].(string),
			StepSeq:            args[3].(int),
			SchoolID:           args[4].(string),
			ActorUserID:        args[5].(string),
			ActorRole:          args[6].(string),
			ToolName:           args[7].(string),
			ToolCallID:         args[8].(string),
			RiskLevel:          args[9].(string),
			Title:              args[10].(string),
			Summary:            args[11].(string),
			ImpactSummary:      args[12].(string),
			ParamsSnapshotJSON: args[13].(string),
			EditableFieldsJSON: args[14].(string),
			IdempotencyKey:     args[16].(string),
			Status:             "pending",
			ExpiresAt:          args[17].(time.Time),
			CreatedAt:          args[18].(time.Time),
			UpdatedAt:          args[18].(time.Time),
		}
		tx.store.pendingActions = append(tx.store.pendingActions, pa)
	case strings.Contains(sql, "UPDATE agent_sessions SET last_run_id"):
		runID, _ := args[0].(string)
		v := runID
		tx.store.lastRunID = &v
	}
	return pgconn.CommandTag{}, nil
}

type fakeCreateRunBeginner struct {
	store *fakeSessionRowStore
}

func (b *fakeCreateRunBeginner) Begin(_ context.Context) (pgx.Tx, error) {
	return &fakeCreateRunTx{store: b.store}, nil
}

func TestCreateRun_SessionMutex409ConflictAndPostTerminalContextInheritance(t *testing.T) {
	rt := NewRuntimeService(nil, nil, nil)
	rt.SetMaxConcurrentRuns(8)
	rt.SetMaxUserConcurrentRuns(8)

	store := &fakeSessionRowStore{
		runMessages: make(map[string]string),
	}
	rt.createRunTxBeginner = &fakeCreateRunBeginner{store: store}
	rt.examLockChecker = func(_ context.Context, _ *auth.AuthUser) error { return nil }
	rt.sessionOwnershipLoader = func(_ context.Context, user *auth.AuthUser, sessionID string) (*sessionRow, error) {
		now := time.Now().UTC()
		return &sessionRow{
			ID:        sessionID,
			SchoolID:  user.SchoolID,
			UserID:    user.ID,
			Role:      user.Role,
			Title:     "并发互斥会话",
			Status:    "active",
			CreatedAt: now,
			UpdatedAt: now,
		}, nil
	}

	user := &auth.AuthUser{ID: "usr_t_mutex", Role: "teacher", SchoolID: "sch_1"}
	const sessionID = "agsess_mutex_1"

	// Concurrently fire 4 CreateRun requests on the same session.
	const workers = 4
	type result struct {
		resp CreateRunResponse
		err  error
	}
	results := make([]result, workers)
	start := make(chan struct{})
	var wg sync.WaitGroup
	for i := range workers {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			<-start
			releaseSlot, slotErr := rt.TryReserveRunSlot(user.ID)
			if slotErr != nil {
				results[idx] = result{err: slotErr}
				return
			}
			resp, err := rt.CreateRun(context.Background(), user, CreateRunRequest{
				SessionID: sessionID,
				Message:   "并发消息",
			})
			if err != nil {
				releaseSlot()
			} else {
				defer releaseSlot()
			}
			results[idx] = result{resp: resp, err: err}
		}(i)
	}
	close(start)
	wg.Wait()

	var okRunID string
	successCount := 0
	conflictCount := 0
	for _, r := range results {
		if r.err == nil {
			successCount++
			okRunID = r.resp.Run.ID
			continue
		}
		appErr, ok := errors.AsType[*apierror.AppError](r.err)
		if !ok || appErr.Status != http.StatusConflict || appErr.Code != "AGENT_SESSION_BUSY" {
			t.Fatalf("expected 409 AGENT_SESSION_BUSY, got %v", r.err)
		}
		if appErr.Details["activeRunId"] == "" || appErr.Details["activeStatus"] != "queued" {
			t.Fatalf("expected activeRunId and activeStatus=queued in 409 details, got %+v", appErr.Details)
		}
		conflictCount++
	}
	if successCount != 1 || conflictCount != workers-1 {
		t.Fatalf("expected exactly 1 success and %d 409 conflicts, got success=%d conflict=%d", workers-1, successCount, conflictCount)
	}

	// Verify activeUserRuns slot count rolled back cleanly and sessionCreateLocks has no leaks.
	rt.mu.Lock()
	activeGlobal := rt.activeGlobalRuns
	activeUser := rt.activeUserRuns[user.ID]
	lockEntries := len(rt.sessionCreateLocks)
	rt.mu.Unlock()
	if activeGlobal != 0 || activeUser != 0 {
		t.Fatalf("expected concurrency slots to roll back to 0, got global=%d user=%d", activeGlobal, activeUser)
	}
	if lockEntries != 0 {
		t.Fatalf("expected sessionCreateLocks to be cleaned up, got %d entries", lockEntries)
	}

	// Simulate first run finishing (completed) with assistant reply in messages_json.
	store.mu.Lock()
	prevHistory, _ := json.Marshal([]ai.Message{
		{Role: "user", Content: "第一轮问题"},
		{Role: "assistant", Content: "第一轮回答"},
	})
	store.runMessages[okRunID] = string(prevHistory)
	store.activeRunID = ""
	store.activeStatus = ""
	store.mu.Unlock()

	// Next CreateRun on the same session must succeed immediately and inherit previous messages_json.
	nextResp, err := rt.CreateRun(context.Background(), user, CreateRunRequest{
		SessionID: sessionID,
		Message:   "第二轮追问",
	})
	if err != nil {
		t.Fatalf("expected CreateRun after terminal state to succeed, got %v", err)
	}
	store.mu.Lock()
	nextMsgJSON := store.runMessages[nextResp.Run.ID]
	store.mu.Unlock()
	if !strings.Contains(nextMsgJSON, "第一轮问题") || !strings.Contains(nextMsgJSON, "第一轮回答") || !strings.Contains(nextMsgJSON, "第二轮追问") {
		t.Fatalf("expected second run to inherit previous messages_json context, got %s", nextMsgJSON)
	}
}

func TestInvokeCardTool_PathA_ConcurrentSameActionIdempotentReuseAnd409OnMismatch(t *testing.T) {
	reg := NewToolRegistry()
	reg.Register(&ToolDefinition{
		Name:         "test_card_approve_leave",
		Description:  "写卡片动作：审批请假",
		Category:     CategoryAssignmentGrading,
		RiskLevel:    RiskWrite,
		AllowedRoles: []string{"teacher"},
		InputSchema: JSONSchema{
			Type: "object",
			Properties: map[string]*JSONSchema{
				"requestId": {Type: "string"},
				"decision":  {Type: "string"},
			},
			Required: []string{"requestId", "decision"},
		},
		Execute: func(_ context.Context, _ map[string]any, _ *ToolExecutionContext) (ToolHandlerResult, error) {
			return ToolHandlerResult{CardType: "test_write", Title: "已审批", Summary: "ok"}, nil
		},
	})

	rt := NewRuntimeService(nil, reg, nil)
	store := &fakeSessionRowStore{runMessages: make(map[string]string)}
	rt.createRunTxBeginner = &fakeCreateRunBeginner{store: store}
	rt.examLockChecker = func(_ context.Context, _ *auth.AuthUser) error { return nil }
	rt.sessionOwnershipLoader = func(_ context.Context, user *auth.AuthUser, sessionID string) (*sessionRow, error) {
		now := time.Now().UTC()
		return &sessionRow{
			ID:        sessionID,
			SchoolID:  user.SchoolID,
			UserID:    user.ID,
			Role:      user.Role,
			Title:     "卡片幂等会话",
			Status:    "active",
			CreatedAt: now,
			UpdatedAt: now,
		}, nil
	}

	user := &auth.AuthUser{ID: "usr_t_card", Role: "teacher", SchoolID: "sch_1"}
	const sessionID = "agsess_card_idem_1"

	// 1. 并发连点 4 次相同写卡片动作：仅产生 1 条待确认单且全部返回一致的 PendingAction.ID 与 Run.ID
	const workers = 4
	type result struct {
		resp InvokeCardToolResponse
		err  error
	}
	results := make([]result, workers)
	start := make(chan struct{})
	var wg sync.WaitGroup
	for i := range workers {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			<-start
			resp, err := rt.InvokeCardTool(context.Background(), user, sessionID, InvokeCardToolRequest{
				ToolName: "test_card_approve_leave",
				Args: map[string]any{
					"requestId": "lv_1001",
					"decision":  "approved",
				},
				CardID:   "card_leave_1",
				ActionID: "approve_lv_1001",
				Label:    "批准请假",
			}, "req_card_idem")
			results[idx] = result{resp: resp, err: err}
		}(i)
	}
	close(start)
	wg.Wait()

	var firstActionID, firstRunID string
	for i, r := range results {
		if r.err != nil {
			t.Fatalf("worker %d failed unexpectedly: %v", i, r.err)
		}
		if r.resp.Status != "awaiting_confirmation" || r.resp.PendingAction == nil {
			t.Fatalf("worker %d expected awaiting_confirmation with PendingAction, got %+v", i, r.resp)
		}
		if i == 0 {
			firstActionID = r.resp.PendingAction.ID
			firstRunID = r.resp.Run.ID
		} else {
			if r.resp.PendingAction.ID != firstActionID {
				t.Fatalf("worker %d got different PendingAction.ID=%q want %q", i, r.resp.PendingAction.ID, firstActionID)
			}
			if r.resp.Run.ID != firstRunID {
				t.Fatalf("worker %d got different Run.ID=%q want %q", i, r.resp.Run.ID, firstRunID)
			}
		}
	}

	store.mu.Lock()
	pendingCount := len(store.pendingActions)
	insertedRuns := len(store.insertedRuns)
	lockHits := store.sessionLockHit
	lastRunBeforeConflict := ""
	if store.lastRunID != nil {
		lastRunBeforeConflict = *store.lastRunID
	}
	store.mu.Unlock()

	if pendingCount != 1 {
		t.Fatalf("expected exactly 1 pending action row, got %d", pendingCount)
	}
	if insertedRuns != 1 {
		t.Fatalf("expected exactly 1 inserted run, got %d", insertedRuns)
	}
	if lockHits < workers {
		t.Fatalf("expected FOR UPDATE session lock on every tx, got %d hits for %d workers", lockHits, workers)
	}
	if lastRunBeforeConflict != firstRunID {
		t.Fatalf("expected last_run_id=%q, got %q", firstRunID, lastRunBeforeConflict)
	}

	// 2. 同会话发起不同参数的写卡片动作：必须返回 409 AGENT_SESSION_BUSY 且不覆写 last_run_id
	_, err := rt.InvokeCardTool(context.Background(), user, sessionID, InvokeCardToolRequest{
		ToolName: "test_card_approve_leave",
		Args: map[string]any{
			"requestId": "lv_1001",
			"decision":  "rejected",
		},
		CardID:   "card_leave_1",
		ActionID: "reject_lv_1001",
		Label:    "驳回请假",
	}, "req_card_diff")
	appErr, ok := errors.AsType[*apierror.AppError](err)
	if !ok || appErr.Status != http.StatusConflict || appErr.Code != "AGENT_SESSION_BUSY" {
		t.Fatalf("expected 409 AGENT_SESSION_BUSY for mismatched pending action, got %v", err)
	}

	// 3. 将已有待确认单标记为已过期，再次点击同动作不应复用过期单，应返回 409 AGENT_SESSION_BUSY
	store.mu.Lock()
	store.pendingActions[0].ExpiresAt = time.Now().UTC().Add(-1 * time.Minute)
	store.mu.Unlock()

	_, err = rt.InvokeCardTool(context.Background(), user, sessionID, InvokeCardToolRequest{
		ToolName: "test_card_approve_leave",
		Args: map[string]any{
			"requestId": "lv_1001",
			"decision":  "approved",
		},
	}, "req_card_expired")
	appErr, ok = errors.AsType[*apierror.AppError](err)
	if !ok || appErr.Status != http.StatusConflict || appErr.Code != "AGENT_SESSION_BUSY" {
		t.Fatalf("expected 409 AGENT_SESSION_BUSY when existing pending action is expired, got %v", err)
	}

	store.mu.Lock()
	if store.lastRunID == nil || *store.lastRunID != firstRunID {
		t.Fatalf("expected last_run_id preserved as %q, got %v", firstRunID, store.lastRunID)
	}
	store.mu.Unlock()

	rt.mu.Lock()
	lockEntries := len(rt.sessionCreateLocks)
	rt.mu.Unlock()
	if lockEntries != 0 {
		t.Fatalf("expected sessionCreateLocks cleaned up, got %d", lockEntries)
	}
}

func TestInvokeCardTool_ActiveRunConflict_PathAAndPathBPreserveLastRunID(t *testing.T) {
	reg := NewToolRegistry()
	reg.Register(&ToolDefinition{
		Name:         "test_card_write_busy",
		Description:  "写卡片动作",
		Category:     CategoryAssignmentGrading,
		RiskLevel:    RiskWrite,
		AllowedRoles: []string{"teacher"},
		InputSchema:  JSONSchema{Type: "object"},
		Execute: func(_ context.Context, _ map[string]any, _ *ToolExecutionContext) (ToolHandlerResult, error) {
			return ToolHandlerResult{CardType: "test_write", Title: "ok", Summary: "ok"}, nil
		},
	})
	reg.Register(&ToolDefinition{
		Name:         "test_card_read_busy",
		Description:  "只读卡片动作",
		Category:     CategoryStudentLearning,
		RiskLevel:    RiskRead,
		AllowedRoles: []string{"teacher"},
		InputSchema:  JSONSchema{Type: "object"},
		Execute: func(_ context.Context, _ map[string]any, _ *ToolExecutionContext) (ToolHandlerResult, error) {
			return ToolHandlerResult{CardType: "test_read", Title: "只读卡片", Summary: "查询结果"}, nil
		},
	})

	rt := NewRuntimeService(nil, reg, nil)
	activeRunID := "agrun_chat_streaming_1"
	store := &fakeSessionRowStore{
		lastRunID:    &activeRunID,
		activeRunID:  activeRunID,
		activeStatus: "running",
		runMessages:  make(map[string]string),
	}
	rt.createRunTxBeginner = &fakeCreateRunBeginner{store: store}
	rt.examLockChecker = func(_ context.Context, _ *auth.AuthUser) error { return nil }
	rt.sessionOwnershipLoader = func(_ context.Context, user *auth.AuthUser, sessionID string) (*sessionRow, error) {
		now := time.Now().UTC()
		return &sessionRow{
			ID:        sessionID,
			SchoolID:  user.SchoolID,
			UserID:    user.ID,
			Role:      user.Role,
			Title:     "活跃运行会话",
			Status:    "active",
			LastRunID: &activeRunID,
			CreatedAt: now,
			UpdatedAt: now,
		}, nil
	}

	user := &auth.AuthUser{ID: "usr_t_busy", Role: "teacher", SchoolID: "sch_1"}
	const sessionID = "agsess_busy_1"

	// 1. Path A 写动作在 running 期间必须返回 409 AGENT_SESSION_BUSY 且不篡改 last_run_id
	_, err := rt.InvokeCardTool(context.Background(), user, sessionID, InvokeCardToolRequest{
		ToolName: "test_card_write_busy",
	}, "req_busy_a")
	appErr, ok := errors.AsType[*apierror.AppError](err)
	if !ok || appErr.Status != http.StatusConflict || appErr.Code != "AGENT_SESSION_BUSY" {
		t.Fatalf("expected 409 AGENT_SESSION_BUSY for Path A, got %v", err)
	}
	if appErr.Details["activeRunId"] != activeRunID || appErr.Details["activeStatus"] != "running" {
		t.Fatalf("unexpected 409 details for Path A: %+v", appErr.Details)
	}

	// 2. Path B 只读动作在 running 期间同样返回 409 AGENT_SESSION_BUSY 且不篡改 last_run_id
	_, err = rt.InvokeCardTool(context.Background(), user, sessionID, InvokeCardToolRequest{
		ToolName: "test_card_read_busy",
	}, "req_busy_b")
	appErr, ok = errors.AsType[*apierror.AppError](err)
	if !ok || appErr.Status != http.StatusConflict || appErr.Code != "AGENT_SESSION_BUSY" {
		t.Fatalf("expected 409 AGENT_SESSION_BUSY for Path B, got %v", err)
	}

	store.mu.Lock()
	if store.lastRunID == nil || *store.lastRunID != activeRunID {
		t.Fatalf("expected last_run_id unchanged (%q), got %v", activeRunID, store.lastRunID)
	}
	if len(store.insertedRuns) != 0 {
		t.Fatalf("expected 0 inserted runs while active run exists, got %d", len(store.insertedRuns))
	}
	// 3. 活跃运行进入终态后，只读卡片动作恢复正常执行并更新 last_run_id
	store.activeRunID = ""
	store.activeStatus = ""
	store.mu.Unlock()

	readResp, err := rt.InvokeCardTool(context.Background(), user, sessionID, InvokeCardToolRequest{
		ToolName: "test_card_read_busy",
	}, "req_idle_b")
	if err != nil {
		t.Fatalf("expected Path B to succeed once session is idle, got %v", err)
	}
	if readResp.Status != "completed" || readResp.Run.ID == "" {
		t.Fatalf("unexpected Path B response: %+v", readResp)
	}
	store.mu.Lock()
	if store.lastRunID == nil || *store.lastRunID != readResp.Run.ID {
		t.Fatalf("expected last_run_id updated to %q, got %v", readResp.Run.ID, store.lastRunID)
	}
	store.mu.Unlock()
}
