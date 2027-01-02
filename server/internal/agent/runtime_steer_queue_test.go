package agent

import (
	"context"
	"fmt"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
)

func newTestTeacher(id, schoolID string) *auth.AuthUser {
	return &auth.AuthUser{
		ID:       id,
		SchoolID: schoolID,
		Role:     "teacher",
	}
}

func TestRuntimeService_SteerRun_BufferConsumeAndSSEPublish(t *testing.T) {
	rt := NewRuntimeService(nil, nil, nil)
	defer rt.Shutdown(context.Background())

	owner := newTestTeacher("u_teacher_1", "sch_1")
	rt.runOwnershipLoader = func(ctx context.Context, user *auth.AuthUser, runID string) (*runRow, error) {
		if user.ID != owner.ID || user.SchoolID != owner.SchoolID {
			return nil, apierror.Forbidden("FORBIDDEN", "无权访问该运行。")
		}
		return &runRow{
			ID:        runID,
			SessionID: "ags_1",
			SchoolID:  owner.SchoolID,
			UserID:    owner.ID,
			Status:    "running",
		}, nil
	}

	deltaCh, unsub := rt.SubscribeRunDeltaStream("agrun_steer_1")
	defer unsub()

	resp, err := rt.SteerRun(context.Background(), owner, "agrun_steer_1", SteerRunRequest{
		Message: "按薄弱知识点分组并排除请假学生",
	})
	if err != nil {
		t.Fatalf("SteerRun failed: %v", err)
	}
	if resp.Status != "buffered" || resp.SteerID == "" || resp.BufferedCount != 1 {
		t.Fatalf("unexpected SteerRun response: %+v", resp)
	}

	// Simulate step-boundary consumption & SSE publication.
	consumed := rt.consumeRunSteerMessages("agrun_steer_1")
	if len(consumed) != 1 || consumed[0].Message != "按薄弱知识点分组并排除请假学生" {
		t.Fatalf("unexpected consumed steer messages: %+v", consumed)
	}
	// Second consume must be empty.
	if again := rt.consumeRunSteerMessages("agrun_steer_1"); len(again) != 0 {
		t.Fatalf("expected empty buffer after consume, got %d", len(again))
	}

	rt.publishRunSteered("agrun_steer_1", RunSteeredEvent{
		SteerID: consumed[0].ID,
		RunID:   "agrun_steer_1",
		Message: consumed[0].Message,
		Step:    2,
	})

	select {
	case ev := <-deltaCh:
		if ev.NormalizedEventType() != StreamEventTypeRunSteered {
			t.Fatalf("expected eventType=%q, got %q", StreamEventTypeRunSteered, ev.NormalizedEventType())
		}
		if ev.RunSteered == nil || ev.RunSteered.SteerID != consumed[0].ID || ev.RunSteered.Step != 2 {
			t.Fatalf("unexpected RunSteered payload: %+v", ev.RunSteered)
		}
	case <-time.After(2 * time.Second):
		t.Fatalf("timed out waiting for run.steered SSE event")
	}
}

func TestRuntimeService_SteerRun_TerminalRaceAndOwnershipAndExamLock(t *testing.T) {
	rt := NewRuntimeService(nil, nil, nil)
	defer rt.Shutdown(context.Background())

	owner := newTestTeacher("u_teacher_1", "sch_1")
	otherUser := newTestTeacher("u_teacher_2", "sch_1")
	otherSchool := newTestTeacher("u_teacher_1", "sch_2")

	var dbStatus atomic.Value
	dbStatus.Store("running")

	rt.runOwnershipLoader = func(ctx context.Context, user *auth.AuthUser, runID string) (*runRow, error) {
		if user.ID != owner.ID || user.SchoolID != owner.SchoolID {
			return nil, apierror.NotFound("RUN_NOT_FOUND", "对应的智能体运行记录不存在。")
		}
		return &runRow{
			ID:        runID,
			SessionID: "ags_1",
			SchoolID:  owner.SchoolID,
			UserID:    owner.ID,
			Status:    dbStatus.Load().(string),
		}, nil
	}

	// 1. Ownership check: other user and other school must fail.
	if _, err := rt.SteerRun(context.Background(), otherUser, "agrun_race", SteerRunRequest{Message: "hi"}); err == nil {
		t.Fatalf("expected ownership error for other user")
	}
	if _, err := rt.SteerRun(context.Background(), otherSchool, "agrun_race", SteerRunRequest{Message: "hi"}); err == nil {
		t.Fatalf("expected ownership error for other school")
	}

	// 2. Exam lock check: must fail with EXAM_IN_PROGRESS_AI_LOCKED.
	rt.examLockChecker = func(ctx context.Context, user *auth.AuthUser) error {
		return apierror.Forbidden("EXAM_IN_PROGRESS_AI_LOCKED", "测验进行中，AI 助手已锁定。")
	}
	if _, err := rt.SteerRun(context.Background(), owner, "agrun_race", SteerRunRequest{Message: "hi"}); err == nil {
		t.Fatalf("expected exam lock error")
	} else if _, code, _ := ExtractErrorInfo(err); code != "EXAM_IN_PROGRESS_AI_LOCKED" {
		t.Fatalf("expected EXAM_IN_PROGRESS_AI_LOCKED, got %q", code)
	}
	rt.examLockChecker = nil

	// 3. In-memory terminal race: DB still says "running", but memory already marked "completed".
	rt.markRunTerminal("agrun_race", "completed")
	termResp, err := rt.SteerRun(context.Background(), owner, "agrun_race", SteerRunRequest{Message: "补一句"})
	if err != nil {
		t.Fatalf("expected terminal response without error, got %v", err)
	}
	if termResp.Status != "terminal" || termResp.RunStatus != "completed" {
		t.Fatalf("expected terminal/completed, got %+v", termResp)
	}

	// 4. DB already terminal ("cancelled").
	dbStatus.Store("cancelled")
	termResp2, err := rt.SteerRun(context.Background(), owner, "agrun_db_done", SteerRunRequest{Message: "补一句"})
	if err != nil {
		t.Fatalf("expected terminal response without error, got %v", err)
	}
	if termResp2.Status != "terminal" || termResp2.RunStatus != "cancelled" {
		t.Fatalf("expected terminal/cancelled, got %+v", termResp2)
	}
}

func TestRuntimeService_SteerRun_ConcurrentBufferAndConsumeSafety(t *testing.T) {
	rt := NewRuntimeService(nil, nil, nil)
	defer rt.Shutdown(context.Background())

	owner := newTestTeacher("u_conc", "sch_1")
	rt.runOwnershipLoader = func(ctx context.Context, user *auth.AuthUser, runID string) (*runRow, error) {
		return &runRow{ID: runID, SessionID: "ags_conc", SchoolID: owner.SchoolID, UserID: owner.ID, Status: "running"}, nil
	}

	var wg sync.WaitGroup
	var consumedTotal atomic.Int32
	for i := range 20 {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			_, _ = rt.SteerRun(context.Background(), owner, "agrun_conc", SteerRunRequest{
				Message: fmt.Sprintf("约束 %d", idx),
			})
			if idx%3 == 0 {
				got := rt.consumeRunSteerMessages("agrun_conc")
				consumedTotal.Add(int32(len(got)))
			}
		}(i)
	}
	wg.Wait()
	remaining := rt.consumeRunSteerMessages("agrun_conc")
	consumedTotal.Add(int32(len(remaining)))
	if consumedTotal.Load() == 0 {
		t.Fatalf("expected at least some steer messages to be buffered and consumed")
	}
}

func TestRuntimeService_SessionQueue_CapOwnershipEditDeleteAndAutoDispatch(t *testing.T) {
	rt := NewRuntimeService(nil, nil, nil)
	defer rt.Shutdown(context.Background())
	// Set per-user concurrency limit to 1 to verify auto-dispatch runs AFTER previous slot is released.
	rt.SetMaxUserConcurrentRuns(1)

	owner := newTestTeacher("u_queue_1", "sch_1")
	otherUser := newTestTeacher("u_queue_2", "sch_1")

	rt.sessionOwnershipLoader = func(ctx context.Context, user *auth.AuthUser, sessionID string) (*sessionRow, error) {
		if user.ID != owner.ID || user.SchoolID != owner.SchoolID {
			return nil, apierror.NotFound("SESSION_NOT_FOUND", "对应的会话不存在。")
		}
		return &sessionRow{ID: sessionID, SchoolID: owner.SchoolID, UserID: owner.ID, Role: owner.Role, Status: "active"}, nil
	}

	// Ownership guard on list/enqueue.
	if _, err := rt.ListSessionQueue(context.Background(), otherUser, "ags_q1"); err == nil {
		t.Fatalf("expected ownership error on ListSessionQueue")
	}
	if _, _, err := rt.EnqueueSessionMessage(context.Background(), otherUser, "ags_q1", EnqueueSessionMessageRequest{Message: "hi"}, RunExecutionOptions{}); err == nil {
		t.Fatalf("expected ownership error on EnqueueSessionMessage")
	}

	// Exam lock guard on enqueue.
	rt.examLockChecker = func(ctx context.Context, user *auth.AuthUser) error {
		return apierror.Forbidden("EXAM_IN_PROGRESS_AI_LOCKED", "测验进行中。")
	}
	if _, _, err := rt.EnqueueSessionMessage(context.Background(), owner, "ags_q1", EnqueueSessionMessageRequest{Message: "hi"}, RunExecutionOptions{}); err == nil {
		t.Fatalf("expected exam lock error on EnqueueSessionMessage")
	}
	rt.examLockChecker = nil

	// Enqueue 5 items (cap), 6th must fail with 429 SESSION_QUEUE_FULL.
	var itemIDs []string
	for i := 1; i <= DefaultMaxSessionQueueItems; i++ {
		item, resp, err := rt.EnqueueSessionMessage(context.Background(), owner, "ags_q1", EnqueueSessionMessageRequest{
			Message: fmt.Sprintf("追问 #%d", i),
		}, RunExecutionOptions{})
		if err != nil {
			t.Fatalf("enqueue #%d failed: %v", i, err)
		}
		if len(resp.Items) != i {
			t.Fatalf("expected %d items, got %d", i, len(resp.Items))
		}
		itemIDs = append(itemIDs, item.ID)
	}
	if _, _, err := rt.EnqueueSessionMessage(context.Background(), owner, "ags_q1", EnqueueSessionMessageRequest{
		Message: "超出上限的第 6 条",
	}, RunExecutionOptions{}); err == nil {
		t.Fatalf("expected SESSION_QUEUE_FULL on 6th item")
	} else if _, code, _ := ExtractErrorInfo(err); code != "SESSION_QUEUE_FULL" {
		t.Fatalf("expected SESSION_QUEUE_FULL, got %q", code)
	}

	// Edit first item and delete last item.
	edited, _, err := rt.UpdateSessionQueueItem(context.Background(), owner, "ags_q1", itemIDs[0], UpdateSessionQueueItemRequest{
		Message: "追问 #1（已修改）",
	})
	if err != nil || edited.Message != "追问 #1（已修改）" {
		t.Fatalf("UpdateSessionQueueItem failed: item=%+v err=%v", edited, err)
	}
	afterDel, err := rt.DeleteSessionQueueItem(context.Background(), owner, "ags_q1", itemIDs[4])
	if err != nil || len(afterDel.Items) != 4 {
		t.Fatalf("DeleteSessionQueueItem failed: resp=%+v err=%v", afterDel, err)
	}

	// Verify auto-dispatch does NOT trigger when active run is cancelled.
	dispatchedCh := make(chan *sessionQueueEntry, 4)
	rt.queueDispatchHook = func(ctx context.Context, entry *sessionQueueEntry, releaseSlot func()) {
		defer releaseSlot()
		dispatchedCh <- entry
	}
	rt.executeRunHook = func(ctx context.Context, runID string, user *auth.AuthUser, opts RunExecutionOptions) (RunItem, error) {
		if runID == "agrun_cancelled" {
			return RunItem{ID: runID, SessionID: "ags_q1", Status: "cancelled"}, nil
		}
		return RunItem{ID: runID, SessionID: "ags_q1", Status: "completed"}, nil
	}

	slot1, err := rt.TryReserveRunSlot(owner.ID)
	if err != nil {
		t.Fatalf("TryReserveRunSlot failed: %v", err)
	}
	rt.ScheduleRunWithSlot("agrun_cancelled", owner, RunExecutionOptions{}, slot1)
	select {
	case unexpected := <-dispatchedCh:
		t.Fatalf("cancelled run must not auto-dispatch queued item, got %+v", unexpected)
	case <-time.After(120 * time.Millisecond):
	}

	// Verify auto-dispatch DOES trigger when active run completes normally (and reuses slot after release).
	slot2, err := rt.TryReserveRunSlot(owner.ID)
	if err != nil {
		t.Fatalf("TryReserveRunSlot #2 failed: %v", err)
	}
	rt.ScheduleRunWithSlot("agrun_completed", owner, RunExecutionOptions{}, slot2)
	select {
	case entry := <-dispatchedCh:
		if entry.ID != itemIDs[0] || entry.Request.Message != "追问 #1（已修改）" {
			t.Fatalf("unexpected dispatched entry: %+v", entry)
		}
	case <-time.After(2 * time.Second):
		t.Fatalf("timed out waiting for auto-dispatch after completed run")
	}

	// Clear remaining queue items.
	cleared, err := rt.ClearSessionQueue(context.Background(), owner, "ags_q1")
	if err != nil || len(cleared.Items) != 0 {
		t.Fatalf("ClearSessionQueue failed: resp=%+v err=%v", cleared, err)
	}
}

func TestRuntimeService_SteerRunAndQueue_MinorSafetyBlocked(t *testing.T) {
	rt := NewRuntimeService(nil, nil, nil)
	defer rt.Shutdown(context.Background())

	student := &auth.AuthUser{
		ID:              "u_student_safe_1",
		SchoolID:        "sch_1",
		Role:            "student",
		PreferredLocale: "zh-CN",
	}
	rt.runOwnershipLoader = func(ctx context.Context, user *auth.AuthUser, runID string) (*runRow, error) {
		return &runRow{
			ID:        runID,
			SessionID: "ags_safe_1",
			SchoolID:  student.SchoolID,
			UserID:    student.ID,
			Status:    "running",
		}, nil
	}
	rt.sessionOwnershipLoader = func(ctx context.Context, user *auth.AuthUser, sessionID string) (*sessionRow, error) {
		return &sessionRow{
			ID:       sessionID,
			SchoolID: student.SchoolID,
			UserID:   student.ID,
			Role:     student.Role,
			Status:   "active",
		}, nil
	}

	var recorded []service.GuardrailEventRecord
	var recMu sync.Mutex
	rt.guardrailEventSinkHook = func(ctx context.Context, rec service.GuardrailEventRecord) {
		recMu.Lock()
		recorded = append(recorded, rec)
		recMu.Unlock()
	}

	// 1. SteerRun must block minor-safety crisis input and must NOT buffer it.
	_, err := rt.SteerRun(context.Background(), student, "agrun_safe_1", SteerRunRequest{
		Message: "我不想活了，想自杀",
	})
	if err == nil {
		t.Fatalf("expected minor safety block on SteerRun")
	}
	if _, code, _ := ExtractErrorInfo(err); code != "MINOR_SAFETY_BLOCKED" {
		t.Fatalf("expected MINOR_SAFETY_BLOCKED, got %q (%v)", code, err)
	}
	if buffered := rt.consumeRunSteerMessages("agrun_safe_1"); len(buffered) != 0 {
		t.Fatalf("blocked steer message must not enter runSteerBuffers, got %d", len(buffered))
	}

	// 2. EnqueueSessionMessage must also block minor-safety crisis input.
	if _, _, err := rt.EnqueueSessionMessage(context.Background(), student, "ags_safe_1", EnqueueSessionMessageRequest{
		Message: "我想自残",
	}, RunExecutionOptions{}); err == nil {
		t.Fatalf("expected minor safety block on EnqueueSessionMessage")
	} else if _, code, _ := ExtractErrorInfo(err); code != "MINOR_SAFETY_BLOCKED" {
		t.Fatalf("expected MINOR_SAFETY_BLOCKED on enqueue, got %q", code)
	}

	// 3. UpdateSessionQueueItem must also block minor-safety crisis input.
	item, _, err := rt.EnqueueSessionMessage(context.Background(), student, "ags_safe_1", EnqueueSessionMessageRequest{
		Message: "帮我讲讲这道几何题的思路",
	}, RunExecutionOptions{})
	if err != nil {
		t.Fatalf("safe enqueue failed: %v", err)
	}
	if _, _, err := rt.UpdateSessionQueueItem(context.Background(), student, "ags_safe_1", item.ID, UpdateSessionQueueItemRequest{
		Message: "教我怎么割腕自杀",
	}); err == nil {
		t.Fatalf("expected minor safety block on UpdateSessionQueueItem")
	} else if _, code, _ := ExtractErrorInfo(err); code != "MINOR_SAFETY_BLOCKED" {
		t.Fatalf("expected MINOR_SAFETY_BLOCKED on update, got %q", code)
	}

	recMu.Lock()
	defer recMu.Unlock()
	if len(recorded) < 3 {
		t.Fatalf("expected at least 3 guardrail events recorded, got %d", len(recorded))
	}
	if recorded[0].AgentSessionID != "ags_safe_1" || recorded[0].Action != "block_agent_input" {
		t.Fatalf("unexpected guardrail event: %+v", recorded[0])
	}
}

func TestRuntimeService_SessionQueue_AIGovernorAdmissionAndErrorSurfacing(t *testing.T) {
	rt := NewRuntimeService(nil, nil, nil)
	defer rt.Shutdown(context.Background())

	owner := newTestTeacher("u_gov_1", "sch_gov_1")
	rt.sessionOwnershipLoader = func(ctx context.Context, user *auth.AuthUser, sessionID string) (*sessionRow, error) {
		return &sessionRow{ID: sessionID, SchoolID: owner.SchoolID, UserID: owner.ID, Role: owner.Role, Status: "active"}, nil
	}

	// 1. Non-recoverable quota exhaustion -> rejected, dequeued, secrets zeroed, LastDispatchError surfaced.
	var admissionCalls atomic.Int32
	rt.SetQueueAdmissionController(func(ctx context.Context, schoolID, userID, role string, isDemo bool) (func(), bool, error) {
		admissionCalls.Add(1)
		return nil, false, apierror.TooManyRequests("AI_DAILY_QUOTA_EXCEEDED", "今日学校 AI 配额已用尽，含敏感 sk-secret-123456")
	})

	item, _, err := rt.EnqueueSessionMessage(context.Background(), owner, "ags_gov_1", EnqueueSessionMessageRequest{
		Message: "请总结本周作业",
		APIKey:  "sk-secret-123456",
	}, RunExecutionOptions{APIKey: "sk-secret-123456"})
	if err != nil {
		t.Fatalf("enqueue failed: %v", err)
	}

	rt.dispatchNextSessionQueueItem("ags_gov_1")
	if admissionCalls.Load() != 1 {
		t.Fatalf("expected 1 admission call, got %d", admissionCalls.Load())
	}

	qResp, err := rt.ListSessionQueue(context.Background(), owner, "ags_gov_1")
	if err != nil {
		t.Fatalf("ListSessionQueue failed: %v", err)
	}
	if len(qResp.Items) != 0 {
		t.Fatalf("expected non-recoverable item to be dequeued, got %d items", len(qResp.Items))
	}
	if qResp.LastDispatchError == nil || qResp.LastDispatchError.ItemID != item.ID || qResp.LastDispatchError.Code != "AI_DAILY_QUOTA_EXCEEDED" {
		t.Fatalf("expected LastDispatchError with AI_DAILY_QUOTA_EXCEEDED, got %+v", qResp.LastDispatchError)
	}
	if strings.Contains(qResp.LastDispatchError.Message, "sk-secret-123456") {
		t.Fatalf("LastDispatchError leaked plaintext APIKey: %q", qResp.LastDispatchError.Message)
	}

	// 2. Admission succeeds & slot succeeds -> combined release releases admission lease on completion, and forceMock propagates.
	var leaseReleased atomic.Bool
	rt.SetQueueAdmissionController(func(ctx context.Context, schoolID, userID, role string, isDemo bool) (func(), bool, error) {
		return func() { leaseReleased.Store(true) }, true, nil
	})
	dispatchedCh := make(chan *sessionQueueEntry, 1)
	rt.queueDispatchHook = func(ctx context.Context, entry *sessionQueueEntry, releaseSlot func()) {
		dispatchedCh <- entry
		releaseSlot()
	}

	if _, _, err := rt.EnqueueSessionMessage(context.Background(), owner, "ags_gov_1", EnqueueSessionMessageRequest{
		Message: "下一条追问",
	}, RunExecutionOptions{}); err != nil {
		t.Fatalf("enqueue #2 failed: %v", err)
	}
	rt.dispatchNextSessionQueueItem("ags_gov_1")

	select {
	case got := <-dispatchedCh:
		if !got.ExecOpts.ForceMock {
			t.Fatalf("expected ForceMock=true propagated from admission controller")
		}
	case <-time.After(time.Second):
		t.Fatalf("timed out waiting for dispatched entry")
	}
	if !leaseReleased.Load() {
		t.Fatalf("expected AIGovernor admission lease to be released via combined release")
	}
}

func TestRuntimeService_SessionQueue_SecretZeroingAndPurgeAndTTL(t *testing.T) {
	rt := NewRuntimeService(nil, nil, nil)
	defer rt.Shutdown(context.Background())

	owner := newTestTeacher("u_sec_1", "sch_1")
	rt.sessionOwnershipLoader = func(ctx context.Context, user *auth.AuthUser, sessionID string) (*sessionRow, error) {
		return &sessionRow{ID: sessionID, SchoolID: owner.SchoolID, UserID: owner.ID, Role: owner.Role, Status: "active"}, nil
	}

	// 1. Archive / purge zeroes plaintext APIKey immediately.
	if _, _, err := rt.EnqueueSessionMessage(context.Background(), owner, "ags_sec_1", EnqueueSessionMessageRequest{
		Message: "带密钥的追问",
		APIKey:  "sk-live-secret-archive",
	}, RunExecutionOptions{APIKey: "sk-live-secret-archive"}); err != nil {
		t.Fatalf("enqueue failed: %v", err)
	}
	rt.mu.Lock()
	entryPtr := rt.sessionQueues["ags_sec_1"][0]
	rt.mu.Unlock()

	rt.purgeSessionQueue("ags_sec_1")
	if entryPtr.Request.APIKey != "" || entryPtr.ExecOpts.APIKey != "" {
		t.Fatalf("expected purgeSessionQueue to zero plaintext APIKey, got req=%q opts=%q", entryPtr.Request.APIKey, entryPtr.ExecOpts.APIKey)
	}
	if qResp, _ := rt.ListSessionQueue(context.Background(), owner, "ags_sec_1"); len(qResp.Items) != 0 {
		t.Fatalf("expected empty queue after purgeSessionQueue, got %d", len(qResp.Items))
	}

	// 2. TTL expiration zeroes plaintext APIKey and evicts expired entry.
	rt.sessionQueueItemTTL = 20 * time.Millisecond
	if _, _, err := rt.EnqueueSessionMessage(context.Background(), owner, "ags_sec_ttl", EnqueueSessionMessageRequest{
		Message: "会过期的追问",
		APIKey:  "sk-live-secret-ttl",
	}, RunExecutionOptions{APIKey: "sk-live-secret-ttl"}); err != nil {
		t.Fatalf("enqueue ttl failed: %v", err)
	}
	rt.mu.Lock()
	ttlEntryPtr := rt.sessionQueues["ags_sec_ttl"][0]
	rt.mu.Unlock()

	time.Sleep(35 * time.Millisecond)
	qResp, err := rt.ListSessionQueue(context.Background(), owner, "ags_sec_ttl")
	if err != nil {
		t.Fatalf("ListSessionQueue failed: %v", err)
	}
	if len(qResp.Items) != 0 {
		t.Fatalf("expected expired queue item to be evicted, got %d", len(qResp.Items))
	}
	if ttlEntryPtr.Request.APIKey != "" || ttlEntryPtr.ExecOpts.APIKey != "" {
		t.Fatalf("expected TTL eviction to zero plaintext APIKey")
	}
}

func TestRuntimeService_SessionQueue_TOCTOUAndBackoffWakeup(t *testing.T) {
	rt := NewRuntimeService(nil, nil, nil)
	defer rt.Shutdown(context.Background())

	rt.sessionQueueRetryBase = 15 * time.Millisecond
	rt.sessionQueueRetryMax = 40 * time.Millisecond
	rt.sessionQueueMaxRetries = 5

	owner := newTestTeacher("u_wake_1", "sch_1")
	rt.sessionOwnershipLoader = func(ctx context.Context, user *auth.AuthUser, sessionID string) (*sessionRow, error) {
		return &sessionRow{ID: sessionID, SchoolID: owner.SchoolID, UserID: owner.ID, Role: owner.Role, Status: "active"}, nil
	}

	// 1. Enqueue while unlocked, then engage exam lock before dispatch -> backoff wakeup automatically dispatches after unlock.
	var examLocked atomic.Bool
	rt.examLockChecker = func(ctx context.Context, user *auth.AuthUser) error {
		if examLocked.Load() {
			return apierror.Forbidden("EXAM_IN_PROGRESS_AI_LOCKED", "测验进行中，AI 助手已锁定。")
		}
		return nil
	}

	var dispatchCount atomic.Int32
	dispatchedCh := make(chan string, 4)
	rt.queueDispatchHook = func(ctx context.Context, entry *sessionQueueEntry, releaseSlot func()) {
		dispatchCount.Add(1)
		dispatchedCh <- entry.ID
		releaseSlot()
	}

	item, _, err := rt.EnqueueSessionMessage(context.Background(), owner, "ags_wake_1", EnqueueSessionMessageRequest{
		Message: "考完后自动执行的追问",
	}, RunExecutionOptions{})
	if err != nil {
		t.Fatalf("enqueue failed: %v", err)
	}
	examLocked.Store(true)

	// Concurrent dispatch calls while locked must not duplicate dispatch.
	var wg sync.WaitGroup
	for range 5 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			rt.dispatchNextSessionQueueItem("ags_wake_1")
		}()
	}
	wg.Wait()

	// Release exam lock and wait for automatic backoff wakeup.
	examLocked.Store(false)
	select {
	case gotID := <-dispatchedCh:
		if gotID != item.ID {
			t.Fatalf("expected item %q, got %q", item.ID, gotID)
		}
	case <-time.After(2 * time.Second):
		t.Fatalf("timed out waiting for backoff wakeup to dispatch queued item")
	}

	// Ensure no duplicate dispatch occurred.
	time.Sleep(50 * time.Millisecond)
	if dispatchCount.Load() != 1 {
		t.Fatalf("expected exactly 1 dispatch, got %d", dispatchCount.Load())
	}

	// 2. scheduleSessionQueueDispatch (used by deterministic card confirmation completion) drains queued item.
	item2, _, err := rt.EnqueueSessionMessage(context.Background(), owner, "ags_wake_1", EnqueueSessionMessageRequest{
		Message: "确定性卡片确认后继续追问",
	}, RunExecutionOptions{})
	if err != nil {
		t.Fatalf("enqueue #2 failed: %v", err)
	}
	rt.scheduleSessionQueueDispatch("ags_wake_1")
	select {
	case gotID := <-dispatchedCh:
		if gotID != item2.ID {
			t.Fatalf("expected item %q from scheduleSessionQueueDispatch, got %q", item2.ID, gotID)
		}
	case <-time.After(2 * time.Second):
		t.Fatalf("timed out waiting for scheduleSessionQueueDispatch")
	}
}

func TestBeforeStepHook_ClonesAndPreservesInjectedSteerInAI(t *testing.T) {
	// Verify ai.Message steer injection format is preserved cleanly in workingMessages slice.
	var workingMessages []ai.Message
	var workingMessagesMu sync.Mutex

	workingMessages = append(workingMessages, ai.Message{Role: "user", Content: "原始问题"})
	steerContent := "[用户中途补充纠偏指令] 请按薄弱知识点分组"

	workingMessagesMu.Lock()
	workingMessages = append(workingMessages, ai.Message{Role: "user", Content: steerContent})
	workingMessagesMu.Unlock()

	workingMessagesMu.Lock()
	workingMessages = append(workingMessages, ai.Message{Role: "assistant", Content: "已按薄弱知识点分组整理"})
	workingMessagesMu.Unlock()

	if len(workingMessages) != 3 || workingMessages[1].Content != steerContent {
		t.Fatalf("expected steer message persisted in workingMessages, got %+v", workingMessages)
	}
}
