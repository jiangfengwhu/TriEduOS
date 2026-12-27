package agent

import (
	"bytes"
	"context"
	"encoding/json"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/observability"
)

type schedulerSpyRecorder struct {
	mu      sync.Mutex
	records []observability.ServerErrorRecord
	notify  chan struct{}
}

func (s *schedulerSpyRecorder) RecordBackendError(_ context.Context, rec observability.ServerErrorRecord) {
	s.mu.Lock()
	s.records = append(s.records, rec)
	s.mu.Unlock()
	if s.notify != nil {
		select {
		case s.notify <- struct{}{}:
		default:
		}
	}
}

func (s *schedulerSpyRecorder) snapshot() []observability.ServerErrorRecord {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]observability.ServerErrorRecord, len(s.records))
	copy(out, s.records)
	return out
}

type schedulerSyncBuffer struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (b *schedulerSyncBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.Write(p)
}

func (b *schedulerSyncBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.String()
}

func TestStartWorkflowSchedulerLoop_RecoversPerTickPanicAndContinues(t *testing.T) {
	logBuf := &schedulerSyncBuffer{}
	observability.InitLogger("production", "info", logBuf)

	spy := &schedulerSpyRecorder{notify: make(chan struct{}, 2)}
	prevRec := observability.DefaultErrorRecorder()
	observability.SetDefaultErrorRecorder(spy)
	t.Cleanup(func() {
		observability.SetDefaultErrorRecorder(prevRec)
	})

	secret := "sk-scheduler-secret-1234567890"
	var ticks atomic.Int32
	secondTickCh := make(chan struct{}, 1)

	hook := func(ctx context.Context, _ *RuntimeService, _ time.Time) {
		n := ticks.Add(1)
		if n == 1 {
			panic("workflow scan boom with " + secret)
		}
		if n == 2 {
			select {
			case secondTickCh <- struct{}{}:
			default:
			}
		}
	}
	workflowSchedulerScanHook.Store(&hook)
	t.Cleanup(func() {
		workflowSchedulerScanHook.Store(nil)
	})

	baseCtx, baseCancel := context.WithCancel(observability.WithRequestID(context.Background(), "req-wf-sched-1"))
	defer baseCancel()
	svc := &RuntimeService{
		baseCtx: baseCtx,
	}

	loopCtx, loopCancel := context.WithCancel(context.Background())
	svc.StartWorkflowSchedulerLoop(loopCtx, 10*time.Millisecond)

	// Wait for the panic on tick 1 to be recorded.
	select {
	case <-spy.notify:
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for GoroutinePanic record from StartWorkflowSchedulerLoop")
	}

	// Verify the resident loop survived tick 1's panic and executed tick 2.
	select {
	case <-secondTickCh:
	case <-time.After(2 * time.Second):
		t.Fatal("expected workflow scheduler loop to continue running after single-round panic")
	}

	// Graceful shutdown: WaitGroup finishes and running flag resets.
	loopCancel()
	done := make(chan struct{})
	go func() {
		svc.wg.Wait()
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for workflow scheduler loop graceful shutdown")
	}

	svc.mu.Lock()
	stillRunning := svc.workflowSchedulerRunning
	svc.mu.Unlock()
	if stillRunning {
		t.Fatalf("expected workflowSchedulerRunning=false after shutdown")
	}

	records := spy.snapshot()
	if len(records) != 1 {
		t.Fatalf("expected 1 GoroutinePanic record, got %d: %+v", len(records), records)
	}
	if records[0].ErrorType != "GoroutinePanic" || records[0].Route != "goroutine/agent_workflow_scheduler" {
		t.Fatalf("unexpected error record: %+v", records[0])
	}
	if strings.TrimSpace(records[0].Stack) == "" {
		t.Fatalf("expected non-empty stack trace in GoroutinePanic record")
	}
	if strings.Contains(records[0].Message, secret) || strings.Contains(records[0].Stack, secret) {
		t.Fatalf("GoroutinePanic record leaked secret: %+v", records[0])
	}

	rawLogs := logBuf.String()
	if strings.Contains(rawLogs, secret) {
		t.Fatalf("logs leaked secret: %s", rawLogs)
	}
	var sawPanicLog bool
	for line := range strings.SplitSeq(rawLogs, "\n") {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		var entry map[string]any
		if json.Unmarshal([]byte(line), &entry) != nil {
			continue
		}
		if entry["msg"] == "goroutine_panic_recovered" && entry["level"] == "ERROR" && entry["goroutine"] == "agent_workflow_scheduler" {
			if stack, _ := entry["stack"].(string); strings.TrimSpace(stack) != "" {
				sawPanicLog = true
			}
		}
	}
	if !sawPanicLog {
		t.Fatalf("expected ERROR goroutine_panic_recovered log with redacted stack, got:\n%s", rawLogs)
	}
}

func TestAvailableBackgroundWorkflowSlots(t *testing.T) {
	var nilSvc *RuntimeService
	if got := nilSvc.AvailableBackgroundWorkflowSlots(); got != 0 {
		t.Fatalf("expected 0 slots for nil service, got %d", got)
	}

	rt := NewRuntimeService(nil, nil, nil)
	rt.SetMaxConcurrentRuns(8)
	rt.SetMaxBackgroundWorkflowRuns(2)
	rt.SetMaxUserConcurrentRuns(2)

	if got := rt.AvailableBackgroundWorkflowSlots(); got != 2 {
		t.Fatalf("expected 2 initial background slots, got %d", got)
	}

	relBg1, err := rt.TryReserveBackgroundWorkflowSlot("bg_u1")
	if err != nil {
		t.Fatalf("reserve bg 1: %v", err)
	}
	if got := rt.AvailableBackgroundWorkflowSlots(); got != 1 {
		t.Fatalf("expected 1 background slot after 1 reservation, got %d", got)
	}

	relBg2, err := rt.TryReserveBackgroundWorkflowSlot("bg_u2")
	if err != nil {
		t.Fatalf("reserve bg 2: %v", err)
	}
	if got := rt.AvailableBackgroundWorkflowSlots(); got != 0 {
		t.Fatalf("expected 0 background slots when full, got %d", got)
	}

	relBg1()
	if got := rt.AvailableBackgroundWorkflowSlots(); got != 1 {
		t.Fatalf("expected 1 background slot after releasing 1, got %d", got)
	}

	// Fill remaining global slots with foreground interactive runs (total activeGlobal = 1 bg + 7 fg = 8).
	var fgRels []func()
	for i := range 7 {
		rel, err := rt.TryReserveRunSlot("fg_u_" + string(rune('a'+i)))
		if err != nil {
			t.Fatalf("reserve fg %d: %v", i, err)
		}
		fgRels = append(fgRels, rel)
	}
	if got := rt.AvailableBackgroundWorkflowSlots(); got != 0 {
		t.Fatalf("expected 0 background slots when global budget is saturated, got %d", got)
	}

	// Releasing 1 foreground slot frees 1 global slot, restoring 1 available background slot.
	fgRels[0]()
	if got := rt.AvailableBackgroundWorkflowSlots(); got != 1 {
		t.Fatalf("expected 1 background slot after freeing 1 global slot, got %d", got)
	}

	relBg2()
	for _, rel := range fgRels[1:] {
		rel()
	}
	if got := rt.AvailableBackgroundWorkflowSlots(); got != 2 {
		t.Fatalf("expected 2 background slots after full cleanup, got %d", got)
	}
}

func TestStartWorkflowSchedulerLoop_SlotFreedWakeupDrainsBacklog(t *testing.T) {
	scanCh := make(chan struct{}, 4)
	hook := func(ctx context.Context, _ *RuntimeService, _ time.Time) {
		select {
		case scanCh <- struct{}{}:
		default:
		}
	}
	workflowSchedulerScanHook.Store(&hook)
	t.Cleanup(func() {
		workflowSchedulerScanHook.Store(nil)
	})

	rt := NewRuntimeService(nil, nil, nil)
	rt.SetMaxConcurrentRuns(4)
	rt.SetMaxBackgroundWorkflowRuns(2)
	rt.mu.Lock()
	rt.workflowSlotWakeupDelay = 20 * time.Millisecond
	rt.mu.Unlock()

	rel, err := rt.TryReserveBackgroundWorkflowSlot("wf_wakeup_user")
	if err != nil {
		t.Fatalf("reserve bg slot: %v", err)
	}
	rt.workflowHasBacklog.Store(true)

	loopCtx, loopCancel := context.WithCancel(context.Background())
	// Use a long ticker interval (10s) to prove wake-up comes from slot release, not the periodic ticker.
	rt.StartWorkflowSchedulerLoop(loopCtx, 10*time.Second)

	// Releasing the background slot while backlog is true should trigger a prompt wake-up scan.
	rel()

	select {
	case <-scanCh:
	case <-time.After(1 * time.Second):
		t.Fatal("expected scheduler loop to wake up promptly after background slot release")
	}

	loopCancel()
	shutCtx, shutCancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer shutCancel()
	if err := rt.Shutdown(shutCtx); err != nil {
		t.Fatalf("Shutdown: %v", err)
	}
}

func TestProcessDueWorkflows_20ConcurrentDue_ZeroDropsAndSlotFullGuard_PG(t *testing.T) {
	pool := openAgentTestDB(t)
	ctx := context.Background()

	suffix := time.Now().Format("20060102150405") + "_" + strings.ReplaceAll(t.Name(), "/", "_")
	schoolID := "sch_wf20_" + suffix[len(suffix)-12:]
	if _, err := pool.Exec(ctx, `INSERT INTO schools (id, code, name, name_en) VALUES ($1, $2, '洪峰测试学校', 'Burst Test School')`, schoolID, "code_"+schoolID); err != nil {
		t.Fatalf("insert school: %v", err)
	}

	const totalWorkflows = 20
	userIDs := make([]string, totalWorkflows)
	wfIDs := make([]string, totalWorkflows)
	past := time.Now().UTC().Add(-5 * time.Minute).Truncate(time.Second)

	t.Cleanup(func() {
		cCtx, cCancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cCancel()
		_, _ = pool.Exec(cCtx, `DELETE FROM notifications WHERE school_id = $1`, schoolID)
		_, _ = pool.Exec(cCtx, `DELETE FROM agent_workflow_runs WHERE school_id = $1`, schoolID)
		_, _ = pool.Exec(cCtx, `DELETE FROM agent_workflows WHERE school_id = $1`, schoolID)
		_, _ = pool.Exec(cCtx, `DELETE FROM agent_run_steps WHERE run_id IN (SELECT id FROM agent_runs WHERE school_id = $1)`, schoolID)
		_, _ = pool.Exec(cCtx, `DELETE FROM agent_runs WHERE school_id = $1`, schoolID)
		_, _ = pool.Exec(cCtx, `DELETE FROM agent_sessions WHERE school_id = $1`, schoolID)
		_, _ = pool.Exec(cCtx, `DELETE FROM users WHERE school_id = $1`, schoolID)
		_, _ = pool.Exec(cCtx, `DELETE FROM schools WHERE id = $1`, schoolID)
	})

	for i := range totalWorkflows {
		uid := schoolID + "_t_" + string(rune('a'+i))
		wfID := schoolID + "_wf_" + string(rune('a'+i))
		userIDs[i] = uid
		wfIDs[i] = wfID
		if _, err := pool.Exec(ctx, `
			INSERT INTO users (id, school_id, email, display_name, display_name_en, role, status)
			VALUES ($1, $2, $1 || '@test.edu', '测试教师', 'Test Teacher', 'teacher', 'active')`,
			uid, schoolID,
		); err != nil {
			t.Fatalf("insert user %d: %v", i, err)
		}
		if _, err := pool.Exec(ctx, `
			INSERT INTO agent_workflows (
				id, school_id, user_id, role, name, template_type,
				cron_expr, timezone, custom_prompt, enabled, next_run_at, created_at, updated_at
			) VALUES ($1, $2, $3, 'teacher', '洪峰周报测试', $4, '0 19 * * 5', 'Asia/Shanghai', '', TRUE, $5, NOW(), NOW())`,
			wfID, schoolID, uid, string(TemplateTeacherDailyMissingHomework), past,
		); err != nil {
			t.Fatalf("insert workflow %d: %v", i, err)
		}
	}

	rt := NewRuntimeService(nil, NewDefaultToolRegistry(), &ServiceBundle{Pool: pool})
	rt.SetMaxConcurrentRuns(8)
	rt.SetMaxBackgroundWorkflowRuns(2)
	rt.SetMaxUserConcurrentRuns(2)
	t.Cleanup(func() {
		shutCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = rt.Shutdown(shutCtx)
	})

	firstBatchGate := make(chan struct{})
	var firstBatchStarted atomic.Int32
	var completedCount atomic.Int32
	rt.executeRunHook = func(execCtx context.Context, runID string, user *auth.AuthUser, opts RunExecutionOptions) (RunItem, error) {
		if firstBatchStarted.Add(1) <= 2 {
			<-firstBatchGate
		}
		completedCount.Add(1)
		return RunItem{ID: runID, Status: "completed"}, nil
	}

	// Round 1: with maxBackgroundRuns=2, exactly 2 workflows are dispatched; remaining 18 stay untouched.
	now := time.Now().UTC()
	d1 := rt.ProcessDueWorkflows(ctx, now)
	if d1 != 2 {
		t.Fatalf("expected round 1 to dispatch exactly 2 workflows, got %d", d1)
	}
	if avail := rt.AvailableBackgroundWorkflowSlots(); avail != 0 {
		t.Fatalf("expected 0 available background slots while 2 are running, got %d", avail)
	}

	// Round 2 while slots are full: must dispatch 0, must NOT advance next_run_at on the remaining 18,
	// and must NOT insert any skipped_concurrency rows.
	dFull := rt.ProcessDueWorkflows(ctx, now)
	if dFull != 0 {
		t.Fatalf("expected 0 dispatched when background slots are full, got %d", dFull)
	}

	var untouchedDue int
	if err := pool.QueryRow(ctx, `
		SELECT COUNT(*) FROM agent_workflows
		WHERE school_id = $1 AND next_run_at = $2`,
		schoolID, past,
	).Scan(&untouchedDue); err != nil {
		t.Fatalf("count untouched due workflows: %v", err)
	}
	if untouchedDue != totalWorkflows-2 {
		t.Fatalf("expected %d remaining due workflows to keep next_run_at unchanged when slots full, got %d", totalWorkflows-2, untouchedDue)
	}

	var skippedCount int
	if err := pool.QueryRow(ctx, `
		SELECT COUNT(*) FROM agent_workflow_runs
		WHERE school_id = $1 AND status = 'skipped_concurrency'`,
		schoolID,
	).Scan(&skippedCount); err != nil {
		t.Fatalf("count skipped_concurrency: %v", err)
	}
	if skippedCount != 0 {
		t.Fatalf("expected 0 skipped_concurrency rows, got %d", skippedCount)
	}

	// Unblock first batch and drain all remaining 18 workflows across consecutive rounds.
	close(firstBatchGate)

	totalDispatched := d1
	deadline := time.Now().Add(15 * time.Second)
	for totalDispatched < totalWorkflows && time.Now().Before(deadline) {
		if rt.AvailableBackgroundWorkflowSlots() > 0 {
			totalDispatched += rt.ProcessDueWorkflows(ctx, time.Now().UTC())
		}
		time.Sleep(15 * time.Millisecond)
	}

	// Wait for all 20 executions to complete and release slots.
	for (completedCount.Load() < totalWorkflows || rt.AvailableBackgroundWorkflowSlots() != 2) && time.Now().Before(deadline) {
		time.Sleep(15 * time.Millisecond)
	}

	if totalDispatched != totalWorkflows || completedCount.Load() != totalWorkflows {
		t.Fatalf("expected all %d workflows dispatched & completed, got dispatched=%d completed=%d",
			totalWorkflows, totalDispatched, completedCount.Load())
	}
	if avail := rt.AvailableBackgroundWorkflowSlots(); avail != 2 {
		t.Fatalf("background slot leak detected: expected 2 available slots after completion, got %d", avail)
	}
	if err := pool.QueryRow(ctx, `
		SELECT COUNT(*) FROM agent_workflow_runs
		WHERE school_id = $1 AND status = 'skipped_concurrency'`,
		schoolID,
	).Scan(&skippedCount); err != nil {
		t.Fatalf("re-count skipped_concurrency: %v", err)
	}
	if skippedCount != 0 {
		t.Fatalf("expected 0 skipped_concurrency rows after draining 20 workflows, got %d", skippedCount)
	}
}
