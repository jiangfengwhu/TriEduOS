package service

import (
	"context"
	"errors"
	"fmt"
	"sort"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/observability"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

type cursorFakeWeeklyReportStore struct {
	mu          sync.Mutex
	candidates  []WeeklyReportCandidate
	generated   map[string]int
	notifiedCnt int
	seenCursors []weeklyReportCursor
}

func newCursorFakeWeeklyReportStore(candidates []WeeklyReportCandidate) *cursorFakeWeeklyReportStore {
	return &cursorFakeWeeklyReportStore{
		candidates: candidates,
		generated:  make(map[string]int),
	}
}

func (f *cursorFakeWeeklyReportStore) missingLocked(weekStart, weekEnd string) []WeeklyReportCandidate {
	out := make([]WeeklyReportCandidate, 0, len(f.candidates))
	for _, c := range f.candidates {
		key := c.ParentUserID + ":" + c.StudentUserID + ":" + weekStart + ":" + weekEnd
		if f.generated[key] == 0 {
			out = append(out, c)
		}
	}
	sort.Slice(out, func(i, j int) bool {
		return compareWeeklyReportCandidate(out[i], out[j]) < 0
	})
	return out
}

func (f *cursorFakeWeeklyReportStore) ListMissingWeeklyReportCandidates(
	_ context.Context,
	weekStart, weekEnd string,
	limit int,
) ([]WeeklyReportCandidate, error) {
	return f.ListMissingWeeklyReportCandidatesAfter(context.Background(), weekStart, weekEnd, weeklyReportCursor{}, limit)
}

func (f *cursorFakeWeeklyReportStore) ListMissingWeeklyReportCandidatesAfter(
	_ context.Context,
	weekStart, weekEnd string,
	cursor weeklyReportCursor,
	limit int,
) ([]WeeklyReportCandidate, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.seenCursors = append(f.seenCursors, cursor)

	missing := f.missingLocked(weekStart, weekEnd)
	if len(missing) == 0 {
		return nil, nil
	}
	ordered := missing
	if cursor.isSetForWeek(weekStart, weekEnd) {
		after := make([]WeeklyReportCandidate, 0, len(missing))
		wrap := make([]WeeklyReportCandidate, 0, len(missing))
		for _, c := range missing {
			if compareCandidateWithCursor(c, cursor) > 0 {
				after = append(after, c)
			} else {
				wrap = append(wrap, c)
			}
		}
		ordered = append(after, wrap...)
	}
	if limit > 0 && len(ordered) > limit {
		ordered = ordered[:limit]
	}
	return ordered, nil
}

func (f *cursorFakeWeeklyReportStore) DispatchWeeklyReportReadyNotification(
	_ context.Context,
	_ WeeklyReportCandidate,
	_ repository.ParentWeeklyReportItem,
) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.notifiedCnt++
}

func (f *cursorFakeWeeklyReportStore) markGenerated(parentID, studentID, weekStart, weekEnd string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	key := parentID + ":" + studentID + ":" + weekStart + ":" + weekEnd
	f.generated[key]++
}

type funcWeeklyReportGenerator struct {
	fn func(ctx context.Context, parent *auth.AuthUser, studentID string, in GenerateWeeklyReportInput) (repository.ParentWeeklyReportItem, error)
}

func (g *funcWeeklyReportGenerator) GenerateParentWeeklyReport(
	ctx context.Context,
	parent *auth.AuthUser,
	studentID string,
	in GenerateWeeklyReportInput,
) (repository.ParentWeeklyReportItem, error) {
	return g.fn(ctx, parent, studentID, in)
}

func makeTestCandidates(schoolID string, count int, startIdx int) []WeeklyReportCandidate {
	out := make([]WeeklyReportCandidate, 0, count)
	for i := 0; i < count; i++ {
		idx := startIdx + i
		out = append(out, WeeklyReportCandidate{
			SchoolID:        schoolID,
			ParentUserID:    fmt.Sprintf("%s_p%03d", schoolID, idx),
			ParentName:      fmt.Sprintf("家长%03d", idx),
			PreferredLocale: "zh-CN",
			StudentUserID:   fmt.Sprintf("%s_s%03d", schoolID, idx),
		})
	}
	return out
}

func TestWeeklyReportScheduler_BoundedWorkerPoolThroughput(t *testing.T) {
	candidates := makeTestCandidates("sch_perf", 50, 1)
	store := newCursorFakeWeeklyReportStore(candidates)

	var (
		inFlight    atomic.Int64
		maxInFlight atomic.Int64
	)

	gen := &funcWeeklyReportGenerator{
		fn: func(ctx context.Context, parent *auth.AuthUser, studentID string, in GenerateWeeklyReportInput) (repository.ParentWeeklyReportItem, error) {
			cur := inFlight.Add(1)
			for {
				prev := maxInFlight.Load()
				if cur <= prev || maxInFlight.CompareAndSwap(prev, cur) {
					break
				}
			}
			defer inFlight.Add(-1)

			// Simulate external LLM latency (40ms represents ~5s scaled down for fast deterministic CI).
			// 50 items serially = 2000ms; with 6 bounded workers = ~360ms.
			select {
			case <-time.After(40 * time.Millisecond):
			case <-ctx.Done():
				return repository.ParentWeeklyReportItem{}, ctx.Err()
			}
			store.markGenerated(parent.ID, studentID, in.WeekStart, in.WeekEnd)
			return repository.ParentWeeklyReportItem{
				ID:        "pwr_" + parent.ID,
				WeekStart: in.WeekStart,
				WeekEnd:   in.WeekEnd,
			}, nil
		},
	}

	sched := &WeeklyReportSchedulerService{
		store:             store,
		generator:         gen,
		batchLimit:        50,
		workerConcurrency: 6,
		itemTimeout:       5 * time.Second,
		now:               func() time.Time { return time.Date(2026, 12, 28, 12, 0, 0, 0, time.UTC) },
	}

	runCtx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()

	start := time.Now()
	summary, err := sched.RunOnce(runCtx, time.Date(2026, 12, 28, 12, 0, 0, 0, time.UTC))
	elapsed := time.Since(start)
	if err != nil {
		t.Fatalf("RunOnce returned error: %v", err)
	}
	if summary.Scanned != 50 || summary.Generated != 50 || summary.FallbackUsed != 0 || summary.SkippedOrFailed != 0 {
		t.Fatalf("unexpected summary: %+v", summary)
	}
	if store.notifiedCnt != 50 {
		t.Fatalf("expected 50 notifications, got %d", store.notifiedCnt)
	}
	peak := maxInFlight.Load()
	if peak > 6 {
		t.Fatalf("worker pool exceeded concurrency limit 6: peak=%d", peak)
	}
	if peak < 2 {
		t.Fatalf("expected concurrent execution, got peak=%d", peak)
	}
	// Serial execution of 50 * 40ms would take >= 2000ms; bounded 6-worker pool must finish well under 1300ms.
	if elapsed >= 1300*time.Millisecond {
		t.Fatalf("expected bounded concurrency speedup (<1.3s), took %v", elapsed)
	}
}

func TestWeeklyReportScheduler_ItemSubTimeoutFallbackDoesNotBlockSiblings(t *testing.T) {
	candidates := makeTestCandidates("sch_to", 6, 1)
	store := newCursorFakeWeeklyReportStore(candidates)

	slowParentID := candidates[0].ParentUserID
	var (
		slowTimedOut      atomic.Bool
		slowFallbackUsed  atomic.Bool
		siblingsDoneEarly atomic.Int64
	)
	slowTimeoutGate := make(chan struct{})

	gen := &funcWeeklyReportGenerator{
		fn: func(ctx context.Context, parent *auth.AuthUser, studentID string, in GenerateWeeklyReportInput) (repository.ParentWeeklyReportItem, error) {
			isMock := ai.IsForceMock(ctx)
			if parent.ID == slowParentID && !isMock {
				// Block until the per-item sub-timeout expires (much shorter than outer budget).
				<-ctx.Done()
				if errors.Is(ctx.Err(), context.DeadlineExceeded) {
					slowTimedOut.Store(true)
				}
				close(slowTimeoutGate)
				return repository.ParentWeeklyReportItem{}, ctx.Err()
			}
			if parent.ID == slowParentID && isMock {
				slowFallbackUsed.Store(true)
				store.markGenerated(parent.ID, studentID, in.WeekStart, in.WeekEnd)
				return repository.ParentWeeklyReportItem{
					ID:           "pwr_fallback_" + parent.ID,
					WeekStart:    in.WeekStart,
					WeekEnd:      in.WeekEnd,
					UsedFallback: true,
				}, nil
			}

			// Fast sibling items finish well before slow item times out.
			time.Sleep(10 * time.Millisecond)
			select {
			case <-slowTimeoutGate:
				// Slow item already timed out; still fine, just don't count as early.
			default:
				siblingsDoneEarly.Add(1)
			}
			store.markGenerated(parent.ID, studentID, in.WeekStart, in.WeekEnd)
			return repository.ParentWeeklyReportItem{
				ID:        "pwr_" + parent.ID,
				WeekStart: in.WeekStart,
				WeekEnd:   in.WeekEnd,
			}, nil
		},
	}

	sched := &WeeklyReportSchedulerService{
		store:             store,
		generator:         gen,
		batchLimit:        10,
		workerConcurrency: 6,
		itemTimeout:       80 * time.Millisecond,
		now:               func() time.Time { return time.Date(2026, 12, 28, 12, 0, 0, 0, time.UTC) },
	}

	outerCtx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()

	start := time.Now()
	summary, err := sched.RunOnce(outerCtx, time.Date(2026, 12, 28, 12, 0, 0, 0, time.UTC))
	elapsed := time.Since(start)
	if err != nil {
		t.Fatalf("RunOnce failed: %v", err)
	}
	if summary.Scanned != 6 || summary.Generated != 6 || summary.FallbackUsed != 1 || summary.SkippedOrFailed != 0 {
		t.Fatalf("unexpected summary: %+v", summary)
	}
	if !slowTimedOut.Load() || !slowFallbackUsed.Load() {
		t.Fatalf("expected slow item to time out and degrade to mock fallback: timedOut=%v fallback=%v",
			slowTimedOut.Load(), slowFallbackUsed.Load())
	}
	if siblingsDoneEarly.Load() == 0 {
		t.Fatalf("expected sibling workers to finish without being blocked by slow item")
	}
	if elapsed > 1*time.Second {
		t.Fatalf("expected sweep to complete well within outer budget, took %v", elapsed)
	}
}

func TestWeeklyReportScheduler_FailureIsolationAndPanicRecovery(t *testing.T) {
	candidates := makeTestCandidates("sch_iso", 6, 1)
	store := newCursorFakeWeeklyReportStore(candidates)

	failParentID := candidates[0].ParentUserID
	panicParentID := candidates[1].ParentUserID

	var recordedPanics atomic.Int64
	gen := &funcWeeklyReportGenerator{
		fn: func(ctx context.Context, parent *auth.AuthUser, studentID string, in GenerateWeeklyReportInput) (repository.ParentWeeklyReportItem, error) {
			if parent.ID == failParentID {
				return repository.ParentWeeklyReportItem{}, errors.New("persistent db failure")
			}
			if parent.ID == panicParentID {
				panic("unexpected generator panic")
			}
			time.Sleep(15 * time.Millisecond)
			store.markGenerated(parent.ID, studentID, in.WeekStart, in.WeekEnd)
			return repository.ParentWeeklyReportItem{
				ID:        "pwr_" + parent.ID,
				WeekStart: in.WeekStart,
				WeekEnd:   in.WeekEnd,
			}, nil
		},
	}

	sched := &WeeklyReportSchedulerService{
		store:             store,
		generator:         gen,
		batchLimit:        10,
		workerConcurrency: 4,
		itemTimeout:       2 * time.Second,
		now:               func() time.Time { return time.Date(2026, 12, 28, 12, 0, 0, 0, time.UTC) },
	}
	sched.SetErrorRecorder(observability.ErrorRecorderFunc(func(_ context.Context, _ observability.ServerErrorRecord) {
		recordedPanics.Add(1)
	}))

	summary, err := sched.RunOnce(context.Background(), time.Date(2026, 12, 28, 12, 0, 0, 0, time.UTC))
	if err != nil {
		t.Fatalf("RunOnce should isolate item failures and panics, got error: %v", err)
	}
	if summary.Scanned != 6 || summary.Generated != 4 || summary.SkippedOrFailed != 2 {
		t.Fatalf("unexpected summary: %+v", summary)
	}
	if store.notifiedCnt != 4 {
		t.Fatalf("expected 4 notifications for succeeded siblings, got %d", store.notifiedCnt)
	}
	if recordedPanics.Load() != 1 {
		t.Fatalf("expected 1 recovered panic recorded, got %d", recordedPanics.Load())
	}
}

func TestWeeklyReportScheduler_CrossCycleCursorAndFailureCooldownAntiStarvation(t *testing.T) {
	// 12 candidates across two schools: sch_a (6) + sch_b (6), batchLimit = 5.
	// First 5 candidates in sch_a permanently fail until cooldown expires.
	candidates := append(makeTestCandidates("sch_a", 6, 1), makeTestCandidates("sch_b", 6, 1)...)
	store := newCursorFakeWeeklyReportStore(candidates)

	failingParents := map[string]bool{
		"sch_a_p001": true,
		"sch_a_p002": true,
		"sch_a_p003": true,
		"sch_a_p004": true,
		"sch_a_p005": true,
	}
	var failMu sync.Mutex

	gen := &funcWeeklyReportGenerator{
		fn: func(_ context.Context, parent *auth.AuthUser, studentID string, in GenerateWeeklyReportInput) (repository.ParentWeeklyReportItem, error) {
			failMu.Lock()
			shouldFail := failingParents[parent.ID]
			failMu.Unlock()
			if shouldFail {
				return repository.ParentWeeklyReportItem{}, errors.New("upstream error")
			}
			store.markGenerated(parent.ID, studentID, in.WeekStart, in.WeekEnd)
			return repository.ParentWeeklyReportItem{
				ID:        "pwr_" + parent.ID,
				WeekStart: in.WeekStart,
				WeekEnd:   in.WeekEnd,
			}, nil
		},
	}

	sched := &WeeklyReportSchedulerService{
		store:             store,
		generator:         gen,
		batchLimit:        5,
		workerConcurrency: 3,
		itemTimeout:       2 * time.Second,
		failureCooldown:   2 * time.Hour,
	}

	t0 := time.Date(2026, 12, 28, 10, 0, 0, 0, time.UTC)

	// Sweep 1: processes sch_a_p001..sch_a_p005 -> all 5 fail and enter cooldown; cursor advances to sch_a_p005.
	res1, err := sched.RunOnce(context.Background(), t0)
	if err != nil {
		t.Fatalf("sweep 1 failed: %v", err)
	}
	if res1.Scanned != 5 || res1.Generated != 0 || res1.SkippedOrFailed != 5 {
		t.Fatalf("unexpected sweep 1 summary: %+v", res1)
	}

	// Sweep 2 (10m later): cursor advances past sch_a_p005 -> covers sch_a_p006 and sch_b_p001..sch_b_p004!
	res2, err := sched.RunOnce(context.Background(), t0.Add(10*time.Minute))
	if err != nil {
		t.Fatalf("sweep 2 failed: %v", err)
	}
	if res2.Scanned != 5 || res2.Generated != 5 || res2.SkippedOrFailed != 0 {
		t.Fatalf("expected sweep 2 to advance cursor and generate 5 tail candidates, got %+v", res2)
	}
	if len(store.seenCursors) < 2 || store.seenCursors[1].ParentUserID != "sch_a_p005" {
		t.Fatalf("expected sweep 2 cursor at sch_a_p005, got %+v", store.seenCursors)
	}

	// Sweep 3 (20m later): covers remaining sch_b_p005..sch_b_p006 while skipping cooled-down sch_a_p001..sch_a_p005.
	res3, err := sched.RunOnce(context.Background(), t0.Add(20*time.Minute))
	if err != nil {
		t.Fatalf("sweep 3 failed: %v", err)
	}
	if res3.Scanned != 2 || res3.Generated != 2 || res3.SkippedOrFailed != 0 {
		t.Fatalf("expected sweep 3 to generate remaining 2 tail candidates, got %+v", res3)
	}

	// Sweep 4 (30m later): all remaining missing candidates are still in cooldown -> 0 scanned.
	res4, err := sched.RunOnce(context.Background(), t0.Add(30*time.Minute))
	if err != nil {
		t.Fatalf("sweep 4 failed: %v", err)
	}
	if res4.Scanned != 0 || res4.Generated != 0 {
		t.Fatalf("expected sweep 4 to skip cooled-down failures, got %+v", res4)
	}

	// Sweep 5 (3h later, after 2h cooldown expires, upstream recovered): retries sch_a_p001..sch_a_p005 and succeeds.
	failMu.Lock()
	for k := range failingParents {
		failingParents[k] = false
	}
	failMu.Unlock()

	res5, err := sched.RunOnce(context.Background(), t0.Add(3*time.Hour))
	if err != nil {
		t.Fatalf("sweep 5 failed: %v", err)
	}
	if res5.Scanned != 5 || res5.Generated != 5 || res5.SkippedOrFailed != 0 {
		t.Fatalf("expected sweep 5 to retry and succeed after cooldown, got %+v", res5)
	}
	if store.notifiedCnt != 12 {
		t.Fatalf("expected all 12 families notified exactly once, got %d", store.notifiedCnt)
	}
}

func TestWeeklyReportScheduler_PlainStoreInMemoryCursorRotation(t *testing.T) {
	// Verify anti-starvation also works for stores implementing only weeklyReportStore (without cursorWeeklyReportStore).
	candidates := makeTestCandidates("sch_plain", 8, 1)
	store := &fakeWeeklyReportStore{
		candidates: candidates,
		generated:  make(map[string]bool),
	}

	var mu sync.Mutex
	seenInRun := make([][]string, 0, 2)
	currentRun := 0

	gen := &funcWeeklyReportGenerator{
		fn: func(_ context.Context, parent *auth.AuthUser, studentID string, in GenerateWeeklyReportInput) (repository.ParentWeeklyReportItem, error) {
			mu.Lock()
			for len(seenInRun) <= currentRun {
				seenInRun = append(seenInRun, nil)
			}
			seenInRun[currentRun] = append(seenInRun[currentRun], parent.ID)
			mu.Unlock()

			// Leave first 4 ungenerated (simulate persistent failure) to verify cursor advances on run 2.
			if parent.ID <= "sch_plain_p004" {
				return repository.ParentWeeklyReportItem{}, errors.New("boom")
			}
			store.mu.Lock()
			store.generated[parent.ID+":"+studentID+":"+in.WeekStart+":"+in.WeekEnd] = true
			store.mu.Unlock()
			return repository.ParentWeeklyReportItem{
				ID:        "pwr_" + parent.ID,
				WeekStart: in.WeekStart,
				WeekEnd:   in.WeekEnd,
			}, nil
		},
	}

	sched := &WeeklyReportSchedulerService{
		store:             store,
		generator:         gen,
		batchLimit:        4,
		workerConcurrency: 4,
		itemTimeout:       2 * time.Second,
		failureCooldown:   1 * time.Hour,
	}

	t0 := time.Date(2026, 12, 28, 10, 0, 0, 0, time.UTC)
	res1, err := sched.RunOnce(context.Background(), t0)
	if err != nil {
		t.Fatalf("run 1 failed: %v", err)
	}
	if res1.Scanned != 4 || res1.SkippedOrFailed != 4 {
		t.Fatalf("unexpected run 1 summary: %+v", res1)
	}

	mu.Lock()
	currentRun = 1
	mu.Unlock()

	res2, err := sched.RunOnce(context.Background(), t0.Add(5*time.Minute))
	if err != nil {
		t.Fatalf("run 2 failed: %v", err)
	}
	if res2.Scanned != 4 || res2.Generated != 4 {
		t.Fatalf("expected run 2 to rotate cursor to tail 4 candidates, got %+v", res2)
	}
}

func TestWeeklyReportScheduler_GracefulShutdownWithInFlightWorkers(t *testing.T) {
	candidates := makeTestCandidates("sch_sd", 8, 1)
	store := newCursorFakeWeeklyReportStore(candidates)

	var (
		activeWorkers atomic.Int64
		startedOnce   sync.Once
	)
	workersStarted := make(chan struct{})

	gen := &funcWeeklyReportGenerator{
		fn: func(ctx context.Context, parent *auth.AuthUser, studentID string, in GenerateWeeklyReportInput) (repository.ParentWeeklyReportItem, error) {
			activeWorkers.Add(1)
			defer activeWorkers.Add(-1)
			startedOnce.Do(func() { close(workersStarted) })

			<-ctx.Done()
			return repository.ParentWeeklyReportItem{}, ctx.Err()
		},
	}

	sched := &WeeklyReportSchedulerService{
		store:             store,
		generator:         gen,
		batchLimit:        8,
		workerConcurrency: 4,
		itemTimeout:       5 * time.Second,
		runBudget:         10 * time.Second,
		now:               func() time.Time { return time.Date(2026, 12, 28, 12, 0, 0, 0, time.UTC) },
	}

	loopCtx, loopCancel := context.WithCancel(context.Background())
	sched.StartLoop(loopCtx, 10*time.Millisecond)

	select {
	case <-workersStarted:
	case <-time.After(2 * time.Second):
		loopCancel()
		t.Fatalf("timed out waiting for background worker pool to start")
	}

	// Cancel loop context while workers are actively in-flight, then verify clean Shutdown.
	loopCancel()
	sdCtx, sdCancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer sdCancel()
	if err := sched.Shutdown(sdCtx); err != nil {
		t.Fatalf("Shutdown failed: %v", err)
	}
	if remaining := activeWorkers.Load(); remaining != 0 {
		t.Fatalf("expected 0 active workers after Shutdown, got %d", remaining)
	}
	store.mu.Lock()
	for k, cnt := range store.generated {
		if cnt > 1 {
			t.Fatalf("duplicate report generated for %s: count=%d", k, cnt)
		}
	}
	store.mu.Unlock()
}
