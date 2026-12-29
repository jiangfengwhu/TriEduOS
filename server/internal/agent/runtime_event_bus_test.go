package agent

import (
	"context"
	"fmt"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
)

func TestEventBus_RunNotifyAndCleanup(t *testing.T) {
	rt := NewRuntimeService(nil, nil, nil)
	const runID = "agrun_notify_test"

	ch, unsub := rt.SubscribeRun(runID)

	start := time.Now()
	rt.notifyRun(runID)

	select {
	case <-ch:
		if time.Since(start) > 100*time.Millisecond {
			t.Fatalf("expected immediate notification, took %v", time.Since(start))
		}
	case <-time.After(500 * time.Millisecond):
		t.Fatal("timed out waiting for run notification")
	}

	unsub()
	unsub() // idempotent

	bus := rt.getEventBus()
	bus.mu.Lock()
	remaining := len(bus.runSubscribers[runID])
	bus.mu.Unlock()
	if remaining != 0 {
		t.Fatalf("expected 0 run subscribers after unsub, got %d", remaining)
	}
}

func TestEventBus_DeltaMonotonicSeqAndBackpressureCoalescing_NoDrop(t *testing.T) {
	rt := NewRuntimeService(nil, nil, nil)
	const runID = "agrun_delta_backpressure"

	// Use a small buffer to deterministically force backpressure and coalescing.
	bus := rt.getEventBus()
	bus.mu.Lock()
	bus.deltaBufSize = 8
	bus.deltaMaxBytes = 64 * 1024
	bus.mu.Unlock()

	goroutinesBefore := runtime.NumGoroutine()
	ch, unsub := rt.SubscribeRunDeltaStream(runID)

	// Publish 120 chunks BEFORE consumer reads anything (15x buffer capacity).
	var expected strings.Builder
	const totalChunks = 120
	for i := 1; i <= totalChunks; i++ {
		chunk := fmt.Sprintf("[%03d]", i)
		expected.WriteString(chunk)
		rt.publishRunDelta(runID, RunDeltaEvent{
			RunID:    runID,
			Delta:    chunk,
			Provider: "mock",
			Model:    "mock-v1",
		})
	}

	// Now drain all delivered events until concatenated text matches expected.
	var received strings.Builder
	var lastSeq uint64
	coalescedCount := 0
	deadline := time.After(2 * time.Second)

	for received.Len() < expected.Len() {
		select {
		case ev := <-ch:
			if ev.Seq <= lastSeq {
				t.Fatalf("expected strictly monotonic seq, got %d after %d", ev.Seq, lastSeq)
			}
			lastSeq = ev.Seq
			received.WriteString(ev.Delta)
			coalescedCount += ev.Coalesced
		case <-deadline:
			t.Fatalf("timed out waiting for coalesced deltas; got %d/%d bytes", received.Len(), expected.Len())
		}
	}

	if received.String() != expected.String() {
		t.Fatalf("delta content mismatch under backpressure:\ngot len=%d\nwant len=%d", received.Len(), expected.Len())
	}
	if lastSeq != totalChunks {
		t.Fatalf("expected final monotonic seq=%d, got %d", totalChunks, lastSeq)
	}
	if coalescedCount == 0 {
		t.Fatalf("expected backpressure coalescing to occur, got coalescedCount=0")
	}

	unsub()
	unsub() // idempotent

	// Verify pump goroutine exited cleanly with no leak.
	time.Sleep(20 * time.Millisecond)
	if goroutinesAfter := runtime.NumGoroutine(); goroutinesAfter > goroutinesBefore+2 {
		t.Fatalf("potential goroutine leak: before=%d after=%d", goroutinesBefore, goroutinesAfter)
	}
}

func TestEventBus_DeltaExtremeBackpressureTriggersSync(t *testing.T) {
	rt := NewRuntimeService(nil, nil, nil)
	const runID = "agrun_delta_sync_fallback"

	bus := rt.getEventBus()
	bus.mu.Lock()
	bus.deltaBufSize = 2
	bus.deltaMaxBytes = 16 // tiny cap to trigger extreme backpressure sync fallback
	bus.mu.Unlock()

	notifyCh, unsubNotify := rt.SubscribeRun(runID)
	defer unsubNotify()

	deltaCh, unsubDelta := rt.SubscribeRunDeltaStream(runID)
	defer unsubDelta()

	// Publish far more bytes than deltaBufSize + deltaMaxBytes without reading.
	for range 20 {
		rt.publishRunDelta(runID, RunDeltaEvent{
			RunID:    runID,
			Delta:    "0123456789",
			Provider: "mock",
			Model:    "mock-v1",
		})
	}

	// Expect notifyRun to have been signaled for sync reconciliation.
	select {
	case <-notifyCh:
	case <-time.After(500 * time.Millisecond):
		t.Fatal("expected notifyRun signal on extreme delta backpressure")
	}

	// Expect at least one received delta event to carry RequiresSync=true.
	sawSync := false
	deadline := time.After(500 * time.Millisecond)
	for !sawSync {
		select {
		case ev := <-deltaCh:
			if ev.RequiresSync {
				sawSync = true
			}
		case <-deadline:
			t.Fatal("expected RequiresSync=true under extreme backpressure")
		}
	}
}

func TestRuntimeService_BoundedConcurrencyAndGracefulShutdown(t *testing.T) {
	rt := NewRuntimeService(nil, nil, nil)
	rt.SetMaxConcurrentRuns(2)

	// Occupy both semaphore slots manually to verify ScheduleRun respects the bound and Shutdown unblocks waiters.
	sem := rt.getRunSem()
	sem <- struct{}{}
	sem <- struct{}{}

	user := &auth.AuthUser{ID: "u1", Role: "teacher", SchoolID: "s1"}
	var scheduled atomic.Int32
	var wg sync.WaitGroup
	for i := range 4 {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			rt.ScheduleRun(fmt.Sprintf("run_bounded_%d", idx), user, RunExecutionOptions{
				APIKey: "sk-secret-test",
			})
			scheduled.Add(1)
		}(i)
	}
	wg.Wait()
	if scheduled.Load() != 4 {
		t.Fatalf("expected 4 ScheduleRun calls to enqueue without blocking caller, got %d", scheduled.Load())
	}

	// Shutdown cancels baseCtx so queued workers waiting on sem exit cleanly without hanging.
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	if err := rt.Shutdown(ctx); err != nil {
		t.Fatalf("expected graceful Shutdown to unblock queued workers, got err: %v", err)
	}
	<-sem
	<-sem
}

func TestRuntimeService_CleanupEphemeralOptsAndPanicPath(t *testing.T) {
	rt := NewRuntimeService(nil, nil, nil)
	const runID = "agrun_cleanup_test"

	rt.mu.Lock()
	rt.ephemeralOpts[runID] = RunExecutionOptions{APIKey: "sk-sensitive-byok-key"}
	rt.mu.Unlock()
	rt.markRunCancelledInMemory(runID)
	rt.publishRunDelta(runID, RunDeltaEvent{RunID: runID, Delta: "hi"})

	if !rt.isRunCancelledInMemory(runID) {
		t.Fatal("expected runID to be marked cancelled in memory")
	}

	// failRunAfterPanic should clean up ephemeralOpts even when repo is nil.
	rt.failRunAfterPanic(runID, &auth.AuthUser{ID: "u1", Role: "teacher", SchoolID: "s1"}, "boom")

	rt.mu.Lock()
	_, hasOpts := rt.ephemeralOpts[runID]
	_, hasCancelled := rt.cancelledRuns[runID]
	rt.mu.Unlock()

	if hasOpts {
		t.Fatal("expected ephemeralOpts to be cleaned up after failRunAfterPanic")
	}
	if hasCancelled {
		t.Fatal("expected cancelledRuns to be cleaned up")
	}

	bus := rt.getEventBus()
	bus.mu.Lock()
	_, hasSeq := bus.deltaSeqs[runID]
	_, hasRing := bus.eventRings[runID]
	bus.mu.Unlock()
	if hasSeq {
		t.Fatal("expected deltaSeqs to be cleaned up")
	}
	if hasRing {
		t.Fatal("expected eventRings to be cleaned up")
	}
}

func TestEventBus_TypedCardPreviewAndCitationDelta_BackpressureAndRingReplay(t *testing.T) {
	rt := NewRuntimeService(nil, nil, nil)
	const runID = "agrun_typed_events_test"

	streamCh, unsubStream := rt.SubscribeRunDeltaStream(runID)
	defer unsubStream()

	// Publish citation_delta, card_preview, and text delta in sequence.
	citSeq := rt.publishRunCitationDelta(runID, "tc_1", "get_attendance", []CitationItem{
		{CitationID: "cit_1", EntityType: "attendance", EntityID: "att_1", Label: "今日考勤"},
	})
	previewSeq := rt.publishRunCardPreview(runID, CardPreviewEvent{
		PreviewID:   "preview_tc_1",
		ToolCallID:  "tc_1",
		ToolName:    "get_attendance",
		CardType:    "attendance_summary",
		Title:       "考勤统计预览",
		Summary:     "正在汇总...",
		Status:      "streaming",
		UIPayload:   map[string]any{"count": 32},
	})
	rt.publishRunDelta(runID, RunDeltaEvent{
		RunID:    runID,
		Delta:    "正在分析考勤数据",
		Provider: "mock",
		Model:    "mock-v1",
	})

	if citSeq != 1 || previewSeq != 2 {
		t.Fatalf("expected monotonic seq 1 and 2, got cit=%d preview=%d", citSeq, previewSeq)
	}

	// Stream subscriber receives all 3 typed events in strict order.
	got := make([]RunDeltaStreamEvent, 0, 3)
	deadline := time.After(1 * time.Second)
	for len(got) < 3 {
		select {
		case ev := <-streamCh:
			got = append(got, ev)
		case <-deadline:
			t.Fatalf("timed out waiting for typed stream events, got %d", len(got))
		}
	}
	if got[0].NormalizedEventType() != StreamEventTypeCitationDelta || len(got[0].Citations) != 1 || got[0].Citations[0].ToolName != "get_attendance" {
		t.Fatalf("unexpected citation_delta event: %+v", got[0])
	}
	if got[1].NormalizedEventType() != StreamEventTypeCardPreview || got[1].CardPreview == nil || got[1].CardPreview.PreviewID != "preview_tc_1" {
		t.Fatalf("unexpected card_preview event: %+v", got[1])
	}
	if got[2].NormalizedEventType() != StreamEventTypeDelta || got[2].Delta != "正在分析考勤数据" {
		t.Fatalf("unexpected delta event: %+v", got[2])
	}

	// Ring buffer replay returns only events after seq=1 (preview + delta).
	replayed := rt.ReplayRunStreamEvents(runID, 1)
	if len(replayed) != 2 || replayed[0].Seq != 2 || replayed[1].Seq != 3 {
		t.Fatalf("expected ring replay [seq=2, seq=3], got %+v", replayed)
	}

	// Extreme backpressure on large card_preview triggers RequiresSync & notifyRun without deadlock.
	const bpRunID = "agrun_typed_backpressure"
	bus := rt.getEventBus()
	bus.mu.Lock()
	bus.deltaBufSize = 1
	bus.deltaMaxBytes = 64
	bus.mu.Unlock()

	notifyCh, unsubNotify := rt.SubscribeRun(bpRunID)
	defer unsubNotify()
	bpCh, unsubBP := rt.SubscribeRunDeltaStream(bpRunID)
	defer unsubBP()

	for i := range 10 {
		rt.publishRunCardPreview(bpRunID, CardPreviewEvent{
			PreviewID: fmt.Sprintf("preview_bp_%d", i),
			Title:     "大型卡片预览",
			Summary:   strings.Repeat("x", 128),
			Status:    "streaming",
		})
	}

	select {
	case <-notifyCh:
	case <-time.After(500 * time.Millisecond):
		t.Fatal("expected notifyRun on card_preview backpressure overflow")
	}

	sawSync := false
	bpDeadline := time.After(500 * time.Millisecond)
	for !sawSync {
		select {
		case ev := <-bpCh:
			if ev.RequiresSync {
				sawSync = true
			}
		case <-bpDeadline:
			t.Fatal("expected RequiresSync=true on card_preview backpressure overflow")
		}
	}
}

func TestEventBus_RingEvictionAndOversizeProtection(t *testing.T) {
	t.Run("区分无新事件、完整回放与游标已淘汰未命中", func(t *testing.T) {
		rt := NewRuntimeService(nil, nil, nil)
		const runID = "agrun_ring_eviction"

		bus := rt.getEventBus()
		bus.mu.Lock()
		bus.deltaMaxItems = 3
		bus.deltaMaxBytes = 4096
		bus.mu.Unlock()

		for i := 1; i <= 5; i++ {
			rt.publishRunDelta(runID, RunDeltaEvent{
				RunID: runID,
				Delta: fmt.Sprintf("chunk-%d", i),
			})
		}

		// Ring keeps [3, 4, 5], evictedMaxSeq=2, maxSeq=5.
		upToDate := rt.ReplayRunStreamEventsWithStatus(runID, 5)
		if upToDate.Missed || upToDate.OversizeDropped || len(upToDate.Events) != 0 {
			t.Fatalf("expected up-to-date cursor to return empty without Missed, got %+v", upToDate)
		}

		exactBoundary := rt.ReplayRunStreamEventsWithStatus(runID, 2)
		if exactBoundary.Missed || len(exactBoundary.Events) != 3 || exactBoundary.Events[0].Seq != 3 {
			t.Fatalf("expected boundary cursor afterSeq=2 to replay [3,4,5] without Missed, got %+v", exactBoundary)
		}

		evicted := rt.ReplayRunStreamEventsWithStatus(runID, 1)
		if !evicted.Missed || evicted.EvictedMaxSeq != 2 || len(evicted.Events) != 3 {
			t.Fatalf("expected evicted cursor afterSeq=1 to set Missed=true and EvictedMaxSeq=2, got %+v", evicted)
		}

		crossInstance := rt.ReplayRunStreamEventsWithStatus("agrun_unknown_on_this_node", 3)
		if !crossInstance.Missed || len(crossInstance.Events) != 0 {
			t.Fatalf("expected missing ring with afterSeq>0 to report Missed=true, got %+v", crossInstance)
		}
	})

	t.Run("超限 card_preview 降级保留元数据并置位 RequiresSync 与 OversizeDropped", func(t *testing.T) {
		rt := NewRuntimeService(nil, nil, nil)
		const runID = "agrun_oversize_preview"

		bus := rt.getEventBus()
		bus.mu.Lock()
		bus.deltaMaxItems = 8
		bus.deltaMaxBytes = 1024 // small enough to reject large UIPayload, large enough for metadata-only preview
		bus.mu.Unlock()

		rt.publishRunDelta(runID, RunDeltaEvent{RunID: runID, Delta: "start"})
		oversizeSeq := rt.publishRunCardPreview(runID, CardPreviewEvent{
			PreviewID:   "preview_big_1",
			ToolCallID:  "tc_big_1",
			ToolName:    "analyze_grades",
			CardType:    "grade_analytics",
			Title:       "大型学情分析预览",
			Summary:     "正在汇总全班成绩分布...",
			Status:      "streaming",
			UIPayload:   map[string]any{"blob": strings.Repeat("A", 4096)},
		})
		if oversizeSeq != 2 {
			t.Fatalf("expected oversize card_preview seq=2, got %d", oversizeSeq)
		}

		res := rt.ReplayRunStreamEventsWithStatus(runID, 1)
		if !res.OversizeDropped || !res.Missed {
			t.Fatalf("expected OversizeDropped=true and Missed=true for oversize card_preview, got %+v", res)
		}
		if len(res.Events) != 1 {
			t.Fatalf("expected degraded card_preview to be retained in ring, got %d events", len(res.Events))
		}
		ev := res.Events[0]
		if ev.CardPreview == nil || ev.CardPreview.PreviewID != "preview_big_1" || ev.CardPreview.Title != "大型学情分析预览" {
			t.Fatalf("expected degraded card_preview metadata to be preserved, got %+v", ev.CardPreview)
		}
		if ev.CardPreview.UIPayload != nil || !ev.RequiresSync {
			t.Fatalf("expected degraded card_preview to strip UIPayload and set RequiresSync=true, got %+v", ev)
		}
	})

	t.Run("超限非卡片事件触发 OversizeDropped 与 Missed 标记", func(t *testing.T) {
		rt := NewRuntimeService(nil, nil, nil)
		const runID = "agrun_oversize_delta"

		bus := rt.getEventBus()
		bus.mu.Lock()
		bus.deltaMaxItems = 8
		bus.deltaMaxBytes = 64
		bus.mu.Unlock()

		rt.publishRunDelta(runID, RunDeltaEvent{RunID: runID, Delta: "ok"})
		rt.publishRunDelta(runID, RunDeltaEvent{RunID: runID, Delta: strings.Repeat("Z", 256)})

		res := rt.ReplayRunStreamEventsWithStatus(runID, 1)
		if !res.OversizeDropped || !res.Missed || res.EvictedMaxSeq != 2 {
			t.Fatalf("expected oversize delta to set OversizeDropped=true, Missed=true, EvictedMaxSeq=2, got %+v", res)
		}
	})
}
