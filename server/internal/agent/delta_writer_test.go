package agent

import (
	"context"
	"errors"
	"fmt"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
	"unicode/utf8"
)

func waitForGoroutinesToSettle(t *testing.T, baseline int) {
	t.Helper()
	deadline := time.Now().Add(1 * time.Second)
	for time.Now().Before(deadline) {
		if runtime.NumGoroutine() <= baseline+2 {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatalf("potential goroutine leak: baseline=%d current=%d", baseline, runtime.NumGoroutine())
}

func TestAsyncDeltaWriter_SlowDBNonBlockingAndCoalescing(t *testing.T) {
	baselineGoroutines := runtime.NumGoroutine()

	rt := NewRuntimeService(nil, nil, nil)
	const runID = "arun_async_delta_slow_db"
	sseCh, unsubSSE := rt.SubscribeRunDeltaStream(runID)
	defer unsubSSE()

	var (
		mu             sync.Mutex
		persistedParts []string
		writeCount     atomic.Int32
	)
	const simulatedDBDelay = 60 * time.Millisecond

	writer := newAsyncDeltaWriter(deltaWriterConfig{
		RuneThreshold: 80,
		FlushWindow:   350 * time.Millisecond,
		WriteTimeout:  2 * time.Second,
		BaseCtx:       context.Background(),
	}, func(ctx context.Context, chunk string, prov string) error {
		writeCount.Add(1)
		time.Sleep(simulatedDBDelay)
		mu.Lock()
		persistedParts = append(persistedParts, chunk)
		mu.Unlock()
		return nil
	})

	// Push 120 chunks * 10 runes = 1200 runes.
	// Synchronously with threshold=80, this would trigger 15 DB writes (~900ms blocking).
	// Asynchronously, the hot loop must return almost immediately while SSE pushes flow unblocked.
	const totalChunks = 120
	var expected strings.Builder
	start := time.Now()
	for i := range totalChunks {
		chunk := fmt.Sprintf("片段%03d测试内容", i) // 9 runes each -> 1080 runes total
		expected.WriteString(chunk)
		rt.publishRunDelta(runID, RunDeltaEvent{
			RunID:    runID,
			Delta:    chunk,
			Provider: "mock",
			Model:    "mock-v1",
		})
		writer.Append(chunk, "mock")
	}
	hotLoopElapsed := time.Since(start)
	if hotLoopElapsed > 100*time.Millisecond {
		t.Fatalf("expected non-blocking hot loop under slow DB writes, took %v", hotLoopElapsed)
	}

	// Verify SSE consumer receives all streamed deltas immediately without waiting for DB persistence.
	var sseReceived strings.Builder
	sseDeadline := time.After(500 * time.Millisecond)
	for sseReceived.Len() < expected.Len() {
		select {
		case ev := <-sseCh:
			sseReceived.WriteString(ev.Delta)
		case <-sseDeadline:
			t.Fatalf("timed out reading SSE deltas: got %d/%d bytes", sseReceived.Len(), expected.Len())
		}
	}
	if sseReceived.String() != expected.String() {
		t.Fatalf("SSE delta content mismatch: got %d bytes, want %d bytes", sseReceived.Len(), expected.Len())
	}

	// Drain and close writer cleanly.
	closeCtx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	if err := writer.Close(closeCtx); err != nil {
		t.Fatalf("Close returned unexpected error: %v", err)
	}

	mu.Lock()
	gotPersisted := strings.Join(persistedParts, "")
	mu.Unlock()
	if gotPersisted != expected.String() {
		t.Fatalf("persisted delta mismatch: got len=%d, want len=%d", len(gotPersisted), expected.Len())
	}

	// Because DB writes took 60ms each while all 120 chunks arrived in <1ms,
	// pending chunks must have coalesced into very few DB writes (far fewer than 13).
	if wc := writeCount.Load(); wc > 4 {
		t.Fatalf("expected heavy coalescing under slow DB writes (<= 4 writes), got %d writes", wc)
	}

	unsubSSE()
	waitForGoroutinesToSettle(t, baselineGoroutines)
}

func TestAsyncDeltaWriter_WindowFlushAndUnicodeRuneThreshold(t *testing.T) {
	baselineGoroutines := runtime.NumGoroutine()

	type writeRecord struct {
		chunk    string
		provider string
	}
	var (
		mu      sync.Mutex
		records []writeRecord
		flushed = make(chan struct{}, 8)
	)

	writer := newAsyncDeltaWriter(deltaWriterConfig{
		RuneThreshold: 10,
		FlushWindow:   80 * time.Millisecond,
		WriteTimeout:  2 * time.Second,
	}, func(ctx context.Context, chunk string, prov string) error {
		mu.Lock()
		records = append(records, writeRecord{chunk: chunk, provider: prov})
		mu.Unlock()
		flushed <- struct{}{}
		return nil
	})
	defer func() {
		_ = writer.Close(context.Background())
		waitForGoroutinesToSettle(t, baselineGoroutines)
	}()

	// Sub-threshold multi-byte Unicode chunk (5 runes, >10 bytes) should wait for FlushWindow, not byte length.
	subThreshold := "你好世界🎓"
	if utf8.RuneCountInString(subThreshold) != 5 {
		t.Fatalf("expected 5 runes, got %d", utf8.RuneCountInString(subThreshold))
	}
	writer.Append(subThreshold, "deepseek")

	select {
	case <-flushed:
		t.Fatal("expected sub-threshold multi-byte chunk not to flush immediately")
	case <-time.After(30 * time.Millisecond):
	}

	// Should flush automatically after FlushWindow (80ms).
	select {
	case <-flushed:
	case <-time.After(500 * time.Millisecond):
		t.Fatal("timed out waiting for window-based flush")
	}

	// Hitting RuneThreshold (10 runes) should trigger immediate flush without waiting for FlushWindow.
	start := time.Now()
	writer.Append("一二三四五六七八九十", "openai")
	select {
	case <-flushed:
		if elapsed := time.Since(start); elapsed > 60*time.Millisecond {
			t.Fatalf("expected threshold flush to happen immediately, took %v", elapsed)
		}
	case <-time.After(500 * time.Millisecond):
		t.Fatal("timed out waiting for threshold flush")
	}

	mu.Lock()
	defer mu.Unlock()
	if len(records) != 2 {
		t.Fatalf("expected 2 persisted batches, got %d", len(records))
	}
	if records[0].chunk != subThreshold || records[0].provider != "deepseek" {
		t.Fatalf("unexpected first batch: %+v", records[0])
	}
	if records[1].chunk != "一二三四五六七八九十" || records[1].provider != "openai" {
		t.Fatalf("unexpected second batch: %+v", records[1])
	}
}

func TestAsyncDeltaWriter_InterleavedStepsStrictOrdering(t *testing.T) {
	baselineGoroutines := runtime.NumGoroutine()

	type recordedStep struct {
		seq      int
		stepType string
		content  string
	}
	var (
		stepMu sync.Mutex
		steps  []recordedStep
	)
	appendStep := func(stepType, content string, delay time.Duration) {
		if delay > 0 {
			time.Sleep(delay)
		}
		stepMu.Lock()
		seq := len(steps) + 1
		steps = append(steps, recordedStep{
			seq:      seq,
			stepType: stepType,
			content:  content,
		})
		stepMu.Unlock()
	}

	writer := newAsyncDeltaWriter(deltaWriterConfig{
		RuneThreshold: 12,
		FlushWindow:   200 * time.Millisecond,
		WriteTimeout:  2 * time.Second,
	}, func(ctx context.Context, chunk string, prov string) error {
		appendStep("assistant_delta", chunk, 25*time.Millisecond)
		return nil
	})

	// Phase 1: stream deltas before tool_call
	phase1Chunks := []string{"正在为你查询", "本周的课表与", "作业安排，", "请稍候..."}
	for _, c := range phase1Chunks {
		writer.Append(c, "mock")
	}
	// Must drain before non-delta tool_call step
	if err := writer.Flush(context.Background()); err != nil {
		t.Fatalf("Flush before tool_call failed: %v", err)
	}
	appendStep("tool_call", "list_assignments", 0)
	appendStep("tool_result", "ok", 0)

	// Phase 2: stream deltas after tool_result before confirmation_required
	phase2Chunks := []string{"已找到待提交作业，", "准备为你创建提醒。"}
	for _, c := range phase2Chunks {
		writer.Append(c, "mock")
	}
	if err := writer.Flush(context.Background()); err != nil {
		t.Fatalf("Flush before confirmation_required failed: %v", err)
	}
	appendStep("confirmation_required", "create_reminder", 0)

	// Phase 3: final deltas before completion
	phase3Chunks := []string{"全部处理完成！"}
	for _, c := range phase3Chunks {
		writer.Append(c, "mock")
	}
	if err := writer.Close(context.Background()); err != nil {
		t.Fatalf("Close failed: %v", err)
	}
	appendStep("assistant_message", "final_reply", 0)
	appendStep("status_change", "completed", 0)

	stepMu.Lock()
	defer stepMu.Unlock()

	// Verify strictly monotonic sequence numbers
	for i, st := range steps {
		if st.seq != i+1 {
			t.Fatalf("expected strictly monotonic seq %d, got %d at step %+v", i+1, st.seq, st)
		}
	}

	// Locate indices of non-delta steps and verify delta segments appear strictly in order
	findIdx := func(stepType string) int {
		for i, st := range steps {
			if st.stepType == stepType {
				return i
			}
		}
		return -1
	}
	toolCallIdx := findIdx("tool_call")
	toolResIdx := findIdx("tool_result")
	confirmIdx := findIdx("confirmation_required")
	msgIdx := findIdx("assistant_message")
	statusIdx := findIdx("status_change")

	if !(toolCallIdx > 0 && toolCallIdx < toolResIdx && toolResIdx < confirmIdx && confirmIdx < msgIdx && msgIdx < statusIdx) {
		t.Fatalf("unexpected step ordering: %+v", steps)
	}

	collectDeltas := func(from, to int) string {
		var b strings.Builder
		for i := from; i < to; i++ {
			if steps[i].stepType == "assistant_delta" {
				b.WriteString(steps[i].content)
			}
		}
		return b.String()
	}

	if got := collectDeltas(0, toolCallIdx); got != strings.Join(phase1Chunks, "") {
		t.Fatalf("phase 1 deltas mismatch: got %q, want %q", got, strings.Join(phase1Chunks, ""))
	}
	if got := collectDeltas(toolResIdx+1, confirmIdx); got != strings.Join(phase2Chunks, "") {
		t.Fatalf("phase 2 deltas mismatch: got %q, want %q", got, strings.Join(phase2Chunks, ""))
	}
	if got := collectDeltas(confirmIdx+1, msgIdx); got != strings.Join(phase3Chunks, "") {
		t.Fatalf("phase 3 deltas mismatch: got %q, want %q", got, strings.Join(phase3Chunks, ""))
	}

	waitForGoroutinesToSettle(t, baselineGoroutines)
}

func TestAsyncDeltaWriter_ContextCancellationAndPersistErrorDrain(t *testing.T) {
	baselineGoroutines := runtime.NumGoroutine()

	runCtx, cancelRun := context.WithCancel(context.Background())

	var (
		mu             sync.Mutex
		persisted      strings.Builder
		sawCanceledCtx atomic.Bool
		firstStarted   = make(chan struct{})
		releaseFirst   = make(chan struct{})
		firstOnce      sync.Once
	)

	writer := newAsyncDeltaWriter(deltaWriterConfig{
		RuneThreshold: 5,
		FlushWindow:   200 * time.Millisecond,
		WriteTimeout:  2 * time.Second,
		BaseCtx:       runCtx,
	}, func(writeCtx context.Context, chunk string, prov string) error {
		firstOnce.Do(func() {
			close(firstStarted)
			<-releaseFirst
		})
		if writeCtx.Err() != nil {
			sawCanceledCtx.Store(true)
			return writeCtx.Err()
		}
		mu.Lock()
		persisted.WriteString(chunk)
		mu.Unlock()
		return nil
	})

	// Trigger first in-flight write
	writer.Append("12345", "mock")
	<-firstStarted

	// Buffer more deltas while first write is in flight, then cancel runCtx
	writer.Append("67890", "mock")
	writer.Append("abcde", "mock")
	cancelRun()
	close(releaseFirst)

	// Close with a fresh bounded drain context must flush all buffered deltas cleanly.
	drainCtx, drainCancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer drainCancel()
	if err := writer.Close(drainCtx); err != nil {
		t.Fatalf("Close after cancellation failed: %v", err)
	}
	// Idempotent Close and post-close Append must be safe no-ops.
	if err := writer.Close(drainCtx); err != nil {
		t.Fatalf("second Close failed: %v", err)
	}
	writer.Append("ignored_after_close", "mock")

	if sawCanceledCtx.Load() {
		t.Fatal("expected detached writeCtx so buffered deltas are not dropped on run cancellation")
	}
	mu.Lock()
	got := persisted.String()
	mu.Unlock()
	if got != "1234567890abcde" {
		t.Fatalf("expected full drained deltas %q, got %q", "1234567890abcde", got)
	}

	// Verify persist error does not deadlock Flush/Close or leak goroutines.
	errWriter := newAsyncDeltaWriter(deltaWriterConfig{
		RuneThreshold: 4,
		FlushWindow:   50 * time.Millisecond,
		WriteTimeout:  1 * time.Second,
	}, func(ctx context.Context, chunk string, prov string) error {
		return errors.New("simulated db error")
	})
	errWriter.Append("abcd", "mock")
	if err := errWriter.Flush(context.Background()); err != nil {
		t.Fatalf("Flush on failing persist should not hang/error: %v", err)
	}
	if err := errWriter.Close(context.Background()); err != nil {
		t.Fatalf("Close on failing persist should not hang/error: %v", err)
	}

	waitForGoroutinesToSettle(t, baselineGoroutines)
}

func TestAsyncDeltaWriter_ConcurrentRaceAndZeroGoroutineLeak(t *testing.T) {
	baselineGoroutines := runtime.NumGoroutine()

	var (
		mu          sync.Mutex
		totalRunes  int
		persistCall atomic.Int32
	)
	writer := newAsyncDeltaWriter(deltaWriterConfig{
		RuneThreshold: 20,
		FlushWindow:   15 * time.Millisecond,
		WriteTimeout:  2 * time.Second,
	}, func(ctx context.Context, chunk string, prov string) error {
		persistCall.Add(1)
		time.Sleep(2 * time.Millisecond)
		mu.Lock()
		totalRunes += utf8.RuneCountInString(chunk)
		mu.Unlock()
		return nil
	})

	const workers = 6
	const iters = 30
	var wg sync.WaitGroup
	for w := range workers {
		wg.Add(1)
		go func(id int) {
			defer wg.Done()
			for i := range iters {
				writer.SetProvider("mock")
				_ = writer.Provider()
				writer.Append(fmt.Sprintf("w%d-%02d", id, i), "mock")
				if i%10 == 0 {
					_ = writer.Flush(context.Background())
				}
			}
		}(w)
	}
	wg.Wait()

	// Concurrent Close calls must be race-free and idempotent.
	var closeWg sync.WaitGroup
	for range 4 {
		closeWg.Add(1)
		go func() {
			defer closeWg.Done()
			if err := writer.Close(context.Background()); err != nil {
				t.Errorf("concurrent Close failed: %v", err)
			}
		}()
	}
	closeWg.Wait()

	expectedRunes := workers * iters * 5 // "wX-YY" is 5 runes
	mu.Lock()
	gotRunes := totalRunes
	mu.Unlock()
	if gotRunes != expectedRunes {
		t.Fatalf("expected %d total persisted runes, got %d (persist calls=%d)", expectedRunes, gotRunes, persistCall.Load())
	}

	waitForGoroutinesToSettle(t, baselineGoroutines)
}
