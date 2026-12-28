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
	mu           sync.Mutex
	lastRunID    *string
	activeRunID  string
	activeStatus string
	runMessages  map[string]string
	insertedRuns []string
}

type fakeSessionScanRow struct {
	scan func(dest ...any) error
}

func (r fakeSessionScanRow) Scan(dest ...any) error { return r.scan(dest...) }

type fakeCreateRunTx struct {
	fakeAgentTx
	store *fakeSessionRowStore
}

func (tx *fakeCreateRunTx) QueryRow(_ context.Context, sql string, args ...any) pgx.Row {
	switch {
	case strings.Contains(sql, "FROM agent_sessions"):
		return fakeSessionScanRow{scan: func(dest ...any) error {
			tx.store.mu.Lock()
			defer tx.store.mu.Unlock()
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
		msgJSON, _ := args[11].(string)
		tx.store.insertedRuns = append(tx.store.insertedRuns, runID)
		tx.store.activeRunID = runID
		tx.store.activeStatus = "queued"
		if tx.store.runMessages == nil {
			tx.store.runMessages = make(map[string]string)
		}
		tx.store.runMessages[runID] = msgJSON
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
