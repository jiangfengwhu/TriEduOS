package agent

import (
	"context"
	"fmt"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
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
