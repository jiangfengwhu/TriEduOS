package service

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/db"
	"github.com/jiangfengwhu/TriEduOS/server/internal/mail"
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
	for i := range count {
		idx := startIdx + i
		out = append(out, WeeklyReportCandidate{
			SchoolID:        schoolID,
			ParentUserID:    fmt.Sprintf("%s_p%03d", schoolID, idx),
			ParentName:      fmt.Sprintf("家长%03d", idx),
			PreferredLocale: "zh-CN",
			StudentUserID:   fmt.Sprintf("%s_s%03d", schoolID, idx),
			CronExpr:        defaultWeeklyReportCronExpr,
			Timezone:        defaultWeeklyReportTimezone,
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
		now:               func() time.Time { return time.Date(2027, 1, 1, 12, 0, 0, 0, time.UTC) },
	}

	runCtx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()

	start := time.Now()
	summary, err := sched.RunOnce(runCtx, time.Date(2027, 1, 1, 12, 0, 0, 0, time.UTC))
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
		now:               func() time.Time { return time.Date(2027, 1, 1, 12, 0, 0, 0, time.UTC) },
	}

	outerCtx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()

	start := time.Now()
	summary, err := sched.RunOnce(outerCtx, time.Date(2027, 1, 1, 12, 0, 0, 0, time.UTC))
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
		now:               func() time.Time { return time.Date(2027, 1, 1, 12, 0, 0, 0, time.UTC) },
	}
	sched.SetErrorRecorder(observability.ErrorRecorderFunc(func(_ context.Context, _ observability.ServerErrorRecord) {
		recordedPanics.Add(1)
	}))

	summary, err := sched.RunOnce(context.Background(), time.Date(2027, 1, 1, 12, 0, 0, 0, time.UTC))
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

	t0 := time.Date(2027, 1, 1, 11, 30, 0, 0, time.UTC)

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

	t0 := time.Date(2027, 1, 1, 11, 30, 0, 0, time.UTC)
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
		now:               func() time.Time { return time.Date(2027, 1, 1, 12, 0, 0, 0, time.UTC) },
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

func TestIsWeeklyReportScheduleDue(t *testing.T) {
	shanghai := defaultShanghaiLocation()
	nyLoc, err := time.LoadLocation("America/New_York")
	if err != nil {
		t.Fatalf("LoadLocation(America/New_York) failed: %v", err)
	}

	cases := []struct {
		name     string
		cronExpr string
		timezone string
		now      time.Time
		want     bool
	}{
		{
			name:     "friday 19:00 skipped on monday early morning",
			cronExpr: "0 19 * * 5",
			timezone: "Asia/Shanghai",
			now:      time.Date(2026, 12, 28, 0, 5, 0, 0, shanghai),
			want:     false,
		},
		{
			name:     "friday 19:00 skipped at friday 18:59",
			cronExpr: "0 19 * * 5",
			timezone: "Asia/Shanghai",
			now:      time.Date(2027, 1, 1, 18, 59, 0, 0, shanghai),
			want:     false,
		},
		{
			name:     "friday 19:00 skipped during 30m grace buffer at friday 19:29",
			cronExpr: "0 19 * * 5",
			timezone: "Asia/Shanghai",
			now:      time.Date(2027, 1, 1, 19, 29, 0, 0, shanghai),
			want:     false,
		},
		{
			name:     "friday 19:00 due at friday 19:30",
			cronExpr: "0 19 * * 5",
			timezone: "Asia/Shanghai",
			now:      time.Date(2027, 1, 1, 19, 30, 0, 0, shanghai),
			want:     true,
		},
		{
			name:     "staggered friday 19:17 skipped at 19:46 and due at 19:47",
			cronExpr: "17 19 * * 5",
			timezone: "Asia/Shanghai",
			now:      time.Date(2027, 1, 1, 19, 46, 0, 0, shanghai),
			want:     false,
		},
		{
			name:     "staggered friday 19:17 due at 19:47",
			cronExpr: "17 19 * * 5",
			timezone: "Asia/Shanghai",
			now:      time.Date(2027, 1, 1, 19, 47, 0, 0, shanghai),
			want:     true,
		},
		{
			name:     "sunday 19:00 (dow 0) skipped on friday evening",
			cronExpr: "0 19 * * 0",
			timezone: "Asia/Shanghai",
			now:      time.Date(2027, 1, 1, 20, 0, 0, 0, shanghai),
			want:     false,
		},
		{
			name:     "sunday 19:00 (dow 0) due at sunday 19:30",
			cronExpr: "0 19 * * 0",
			timezone: "Asia/Shanghai",
			now:      time.Date(2027, 1, 3, 19, 30, 0, 0, shanghai),
			want:     true,
		},
		{
			name:     "sunday 19:00 (dow 7) due at sunday 19:30",
			cronExpr: "0 19 * * 7",
			timezone: "",
			now:      time.Date(2027, 1, 3, 19, 30, 0, 0, shanghai),
			want:     true,
		},
		{
			name:     "invalid cron falls back to Asia/Shanghai friday 19:00 (skipped monday)",
			cronExpr: "not-a-cron",
			timezone: "Asia/Shanghai",
			now:      time.Date(2026, 12, 28, 0, 10, 0, 0, shanghai),
			want:     false,
		},
		{
			name:     "invalid cron falls back to Asia/Shanghai friday 19:00 (due friday 19:30)",
			cronExpr: "99 99 * * 9",
			timezone: "Asia/Shanghai",
			now:      time.Date(2027, 1, 1, 19, 30, 0, 0, shanghai),
			want:     true,
		},
		{
			name:     "invalid timezone falls back to Asia/Shanghai friday 19:00 (skipped friday 18:59 CST)",
			cronExpr: "0 19 * * 0",
			timezone: "Mars/Olympus_Mons",
			now:      time.Date(2027, 1, 1, 18, 59, 0, 0, shanghai),
			want:     false,
		},
		{
			name:     "invalid timezone falls back to Asia/Shanghai friday 19:00 (due friday 19:30 CST)",
			cronExpr: "0 19 * * 0",
			timezone: "Mars/Olympus_Mons",
			now:      time.Date(2027, 1, 1, 19, 30, 0, 0, shanghai),
			want:     true,
		},
		{
			name:     "custom valid timezone America/New_York skipped before friday 19:30 NY",
			cronExpr: "0 19 * * 5",
			timezone: "America/New_York",
			now:      time.Date(2027, 1, 1, 19, 29, 0, 0, nyLoc),
			want:     false,
		},
		{
			name:     "custom valid timezone America/New_York due at friday 19:30 NY",
			cronExpr: "0 19 * * 5",
			timezone: "America/New_York",
			now:      time.Date(2027, 1, 1, 19, 30, 0, 0, nyLoc),
			want:     true,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := isWeeklyReportScheduleDue(tc.cronExpr, tc.timezone, tc.now.UTC(), defaultWeeklyReportGraceWait)
			if got != tc.want {
				t.Fatalf("isWeeklyReportScheduleDue(%q, %q, %v) = %v, want %v", tc.cronExpr, tc.timezone, tc.now, got, tc.want)
			}
		})
	}
}

func TestWeeklyReportScheduler_ScheduleGateAndTimezonePassthrough(t *testing.T) {
	shanghai := defaultShanghaiLocation()
	candidates := []WeeklyReportCandidate{
		{
			SchoolID:        "sch_gate",
			ParentUserID:    "usr_p_fri",
			ParentName:      "周五家长",
			PreferredLocale: "zh-CN",
			StudentUserID:   "usr_s_fri",
			CronExpr:        "0 19 * * 5",
			Timezone:        "Asia/Shanghai",
		},
		{
			SchoolID:        "sch_gate",
			ParentUserID:    "usr_p_sun",
			ParentName:      "周日家长",
			PreferredLocale: "en",
			StudentUserID:   "usr_s_sun",
			CronExpr:        "0 19 * * 0",
			Timezone:        "Asia/Tokyo",
		},
	}
	store := newCursorFakeWeeklyReportStore(candidates)

	var (
		mu             sync.Mutex
		generatedTZMap = make(map[string]string)
	)
	gen := &funcWeeklyReportGenerator{
		fn: func(_ context.Context, parent *auth.AuthUser, studentID string, in GenerateWeeklyReportInput) (repository.ParentWeeklyReportItem, error) {
			mu.Lock()
			generatedTZMap[parent.ID] = in.Timezone
			mu.Unlock()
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
		workerConcurrency: 2,
		itemTimeout:       2 * time.Second,
	}

	// 1. Monday 00:10 CST: neither Friday nor Sunday schedule is due.
	monEarly := time.Date(2026, 12, 28, 0, 10, 0, 0, shanghai).UTC()
	resMon, err := sched.RunOnce(context.Background(), monEarly)
	if err != nil {
		t.Fatalf("Monday RunOnce failed: %v", err)
	}
	if resMon.Scanned != 0 || resMon.Generated != 0 || store.notifiedCnt != 0 {
		t.Fatalf("expected Monday early morning to skip all candidates, got %+v notified=%d", resMon, store.notifiedCnt)
	}

	// 2. Friday 18:59 CST: still before Friday 19:00 + 30m grace.
	friBefore := time.Date(2027, 1, 1, 18, 59, 0, 0, shanghai).UTC()
	resFriBefore, err := sched.RunOnce(context.Background(), friBefore)
	if err != nil {
		t.Fatalf("Friday 18:59 RunOnce failed: %v", err)
	}
	if resFriBefore.Scanned != 0 || resFriBefore.Generated != 0 || store.notifiedCnt != 0 {
		t.Fatalf("expected Friday 18:59 to skip all candidates, got %+v notified=%d", resFriBefore, store.notifiedCnt)
	}

	// 3. Friday 19:30 CST: only Friday parent is due; Sunday parent stays skipped.
	friDue := time.Date(2027, 1, 1, 19, 30, 0, 0, shanghai).UTC()
	resFriDue, err := sched.RunOnce(context.Background(), friDue)
	if err != nil {
		t.Fatalf("Friday 19:30 RunOnce failed: %v", err)
	}
	if resFriDue.Scanned != 1 || resFriDue.Generated != 1 || store.notifiedCnt != 1 {
		t.Fatalf("expected only Friday candidate generated at 19:30, got %+v notified=%d", resFriDue, store.notifiedCnt)
	}
	if gotTZ := generatedTZMap["usr_p_fri"]; gotTZ != "Asia/Shanghai" {
		t.Fatalf("expected Friday candidate timezone Asia/Shanghai, got %q", gotTZ)
	}
	if _, sunRan := generatedTZMap["usr_p_sun"]; sunRan {
		t.Fatalf("expected Sunday candidate not to run on Friday evening")
	}

	// 4. Friday 20:30 CST: Friday parent already has a report -> idempotent skip; Sunday still not due.
	friLater := time.Date(2027, 1, 1, 20, 30, 0, 0, shanghai).UTC()
	resFriLater, err := sched.RunOnce(context.Background(), friLater)
	if err != nil {
		t.Fatalf("Friday 20:30 RunOnce failed: %v", err)
	}
	if resFriLater.Scanned != 0 || resFriLater.Generated != 0 || store.notifiedCnt != 1 {
		t.Fatalf("expected idempotent skip on Friday 20:30, got %+v notified=%d", resFriLater, store.notifiedCnt)
	}

	// 5. Sunday 19:30 CST (= 20:30 Asia/Tokyo): Sunday parent is now due and receives Asia/Tokyo timezone.
	sunDue := time.Date(2027, 1, 3, 19, 30, 0, 0, shanghai).UTC()
	resSunDue, err := sched.RunOnce(context.Background(), sunDue)
	if err != nil {
		t.Fatalf("Sunday 19:30 RunOnce failed: %v", err)
	}
	if resSunDue.Scanned != 1 || resSunDue.Generated != 1 || store.notifiedCnt != 2 {
		t.Fatalf("expected Sunday candidate generated at Sunday 19:30, got %+v notified=%d", resSunDue, store.notifiedCnt)
	}
	if gotTZ := generatedTZMap["usr_p_sun"]; gotTZ != "Asia/Tokyo" {
		t.Fatalf("expected Sunday candidate timezone Asia/Tokyo passed through, got %q", gotTZ)
	}
}

func TestPGWeeklyReportStore_ListMissingCandidatesWorkflowAndDemoGate(t *testing.T) {
	testDSN := strings.TrimSpace(os.Getenv("TEST_DATABASE_URL"))
	if testDSN == "" {
		t.Skip("TEST_DATABASE_URL is not set; skipping PostgreSQL 16 weekly report scheduler store test")
	}

	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()

	adminPool, err := db.OpenPostgres(ctx, db.PoolConfig{URL: testDSN, MaxConns: 2, MinConns: 1})
	if err != nil {
		t.Fatalf("OpenPostgres(admin) failed: %v", err)
	}
	defer adminPool.Close()

	schemaName := fmt.Sprintf("test_wrs_%d", time.Now().UTC().UnixNano())
	if _, err := adminPool.Exec(ctx, fmt.Sprintf(`CREATE SCHEMA "%s"`, schemaName)); err != nil {
		t.Fatalf("create schema failed: %v", err)
	}
	t.Cleanup(func() {
		cleanupCtx, cleanupCancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cleanupCancel()
		_, _ = adminPool.Exec(cleanupCtx, fmt.Sprintf(`DROP SCHEMA IF EXISTS "%s" CASCADE`, schemaName))
	})

	pool, err := db.OpenPostgres(ctx, db.PoolConfig{URL: testDSN, MaxConns: 4, MinConns: 1, SearchPath: schemaName})
	if err != nil {
		t.Fatalf("OpenPostgres(schema) failed: %v", err)
	}
	defer pool.Close()

	migrationsDir := filepath.Join("..", "..", "migrations")
	if _, err := db.RunMigrations(ctx, pool, migrationsDir); err != nil {
		t.Fatalf("RunMigrations failed: %v", err)
	}

	nowUTC := time.Date(2027, 1, 1, 12, 0, 0, 0, time.UTC)
	weekStart, weekEnd := ComputeWeeklyReportWindow(nowUTC)

	// Create a real non-demo school and a demo school.
	if _, err := pool.Exec(ctx, `
		INSERT INTO schools (id, name, name_en, code, is_demo)
		VALUES ('sch_real_wrs', '实测实验中学', 'Real Test High School', 'REALWRS', FALSE),
		       ('sch_demo_wrs', '演示体验学校', 'Demo Experience School', 'DEMOWRS', TRUE)
		ON CONFLICT (id) DO NOTHING
	`); err != nil {
		t.Fatalf("insert schools failed: %v", err)
	}

	// Insert test users:
	// 1) p_enabled + s_enabled: real school, enabled workflow -> MUST be returned
	// 2) p_disabled + s_disabled: real school, disabled workflow (even with announcement alerts enabled) -> MUST be skipped
	// 3) p_existing + s_existing: real school, enabled workflow, already has report for week -> MUST be skipped
	// 4) p_demo_sch + s_demo_sch: demo school, enabled workflow -> MUST be skipped
	// 5) usr_parent_01 (in auth.DemoUserIDs) + s_demo_usr: real school, built-in demo user, enabled workflow -> MUST be skipped
	if _, err := pool.Exec(ctx, `
		INSERT INTO users (id, school_id, email, display_name, display_name_en, role, status)
		VALUES
			('usr_p_enabled',  'sch_real_wrs', 'p_enabled@example.com',  '开启周报家长', 'Enabled Parent',  'parent',  'active'),
			('usr_s_enabled',  'sch_real_wrs', 's_enabled@example.com',  '开启周报学生', 'Enabled Student', 'student', 'active'),
			('usr_p_disabled', 'sch_real_wrs', 'p_disabled@example.com', '关闭周报家长', 'Disabled Parent', 'parent',  'active'),
			('usr_s_disabled', 'sch_real_wrs', 's_disabled@example.com', '关闭周报学生', 'Disabled Student', 'student', 'active'),
			('usr_p_existing', 'sch_real_wrs', 'p_existing@example.com', '已有周报家长', 'Existing Parent', 'parent',  'active'),
			('usr_s_existing', 'sch_real_wrs', 's_existing@example.com', '已有周报学生', 'Existing Student', 'student', 'active'),
			('usr_p_demo_sch', 'sch_demo_wrs', 'p_demo_sch@example.com', '演示校家长',   'Demo School Parent', 'parent',  'active'),
			('usr_s_demo_sch', 'sch_demo_wrs', 's_demo_sch@example.com', '演示校学生',   'Demo School Student', 'student', 'active'),
			('usr_s_demo_usr', 'sch_real_wrs', 's_demo_usr@example.com', '演示号学生',   'Demo User Student', 'student', 'active')
	`); err != nil {
		t.Fatalf("insert users failed: %v", err)
	}
	if _, err := pool.Exec(ctx, `
		INSERT INTO users (id, school_id, email, display_name, display_name_en, role, status)
		VALUES ('usr_parent_01', 'sch_real_wrs', 'p_demo_usr@example.com', '演示号家长', 'Demo User Parent', 'parent', 'active')
		ON CONFLICT (id) DO UPDATE SET school_id = EXCLUDED.school_id, status = 'active'
	`); err != nil {
		t.Fatalf("upsert demo user failed: %v", err)
	}

	if _, err := pool.Exec(ctx, `
		INSERT INTO parent_student_links (id, parent_user_id, student_user_id, relationship)
		VALUES
			('psl_1', 'usr_p_enabled',  'usr_s_enabled',  'guardian'),
			('psl_2', 'usr_p_disabled', 'usr_s_disabled', 'guardian'),
			('psl_3', 'usr_p_existing', 'usr_s_existing', 'guardian'),
			('psl_4', 'usr_p_demo_sch', 'usr_s_demo_sch', 'guardian'),
			('psl_5', 'usr_parent_01',  'usr_s_demo_usr', 'guardian')
	`); err != nil {
		t.Fatalf("insert parent_student_links failed: %v", err)
	}

	// Ensure disabled parent still has announcement alerts turned ON to prove agent_workflows is the sole source of truth.
	if _, err := pool.Exec(ctx, `
		INSERT INTO notification_preferences (user_id, enable_announcement_alerts)
		VALUES ('usr_p_disabled', 1)
		ON CONFLICT (user_id) DO UPDATE SET enable_announcement_alerts = 1
	`); err != nil {
		t.Fatalf("insert notification_preferences failed: %v", err)
	}

	if _, err := pool.Exec(ctx, `
		INSERT INTO agent_workflows (
			id, school_id, user_id, role, student_id, name, template_type,
			cron_expr, timezone, custom_prompt, enabled, created_at, updated_at
		) VALUES
			('agwf_enabled',  'sch_real_wrs', 'usr_p_enabled',  'parent', 'usr_s_enabled',  '每周成长简报', 'parent_weekly_growth_brief', '0 19 * * 0', 'Asia/Tokyo',    '', TRUE,  $1, $1),
			('agwf_disabled', 'sch_real_wrs', 'usr_p_disabled', 'parent', 'usr_s_disabled', '每周成长简报', 'parent_weekly_growth_brief', '0 19 * * 5', 'Asia/Shanghai', '', FALSE, $1, $1),
			('agwf_existing', 'sch_real_wrs', 'usr_p_existing', 'parent', 'usr_s_existing', '每周成长简报', 'parent_weekly_growth_brief', '0 19 * * 5', 'Asia/Shanghai', '', TRUE,  $1, $1),
			('agwf_demo_sch', 'sch_demo_wrs', 'usr_p_demo_sch', 'parent', 'usr_s_demo_sch', '每周成长简报', 'parent_weekly_growth_brief', '0 19 * * 5', 'Asia/Shanghai', '', TRUE,  $1, $1),
			('agwf_demo_usr', 'sch_real_wrs', 'usr_parent_01',  'parent', 'usr_s_demo_usr', '每周成长简报', 'parent_weekly_growth_brief', '0 19 * * 5', 'Asia/Shanghai', '', TRUE,  $1, $1)
	`, nowUTC); err != nil {
		t.Fatalf("insert agent_workflows failed: %v", err)
	}

	if _, err := pool.Exec(ctx, `
		INSERT INTO parent_weekly_reports (
			id, school_id, student_user_id, parent_user_id, week_start, week_end,
			title, summary, highlights_json, weak_points_json, parent_tips_json, created_at
		) VALUES (
			'pwr_existing_1', 'sch_real_wrs', 'usr_s_existing', 'usr_p_existing', $1, $2,
			'本周周报', '已完成', '[]', '[]', '[]', $3
		)
	`, weekStart, weekEnd, nowUTC); err != nil {
		t.Fatalf("insert parent_weekly_reports failed: %v", err)
	}

	store := &pgWeeklyReportStore{pool: pool}
	got, err := store.ListMissingWeeklyReportCandidatesAfter(ctx, weekStart, weekEnd, weeklyReportCursor{}, 50)
	if err != nil {
		t.Fatalf("ListMissingWeeklyReportCandidatesAfter failed: %v", err)
	}
	if len(got) != 1 {
		t.Fatalf("expected exactly 1 eligible candidate, got %d: %+v", len(got), got)
	}
	c := got[0]
	if c.ParentUserID != "usr_p_enabled" || c.StudentUserID != "usr_s_enabled" {
		t.Fatalf("unexpected candidate: %+v", c)
	}
	if c.CronExpr != "0 19 * * 0" || c.Timezone != "Asia/Tokyo" {
		t.Fatalf("expected CronExpr='0 19 * * 0' Timezone='Asia/Tokyo', got cron=%q tz=%q", c.CronExpr, c.Timezone)
	}
}

type stubWeeklyMailer struct {
	mu         sync.Mutex
	configured bool
	provider   string
	sendFn     func(ctx context.Context, msg mail.Message) error
	sent       []mail.Message
}

func (m *stubWeeklyMailer) Provider() string {
	if m.provider != "" {
		return m.provider
	}
	return "resend"
}

func (m *stubWeeklyMailer) IsConfigured() bool {
	return m.configured
}

func (m *stubWeeklyMailer) Send(ctx context.Context, msg mail.Message) error {
	if m.sendFn != nil {
		if err := m.sendFn(ctx, msg); err != nil {
			return err
		}
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	m.sent = append(m.sent, msg)
	return nil
}

func (m *stubWeeklyMailer) sentCount() int {
	m.mu.Lock()
	defer m.mu.Unlock()
	return len(m.sent)
}

func (m *stubWeeklyMailer) sentMessages() []mail.Message {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := make([]mail.Message, len(m.sent))
	copy(out, m.sent)
	return out
}

type idempotentFakeWeeklyReportStore struct {
	*cursorFakeWeeklyReportStore
	claimMu    sync.Mutex
	claimedIDs map[string]bool
}

func newIdempotentFakeWeeklyReportStore(candidates []WeeklyReportCandidate) *idempotentFakeWeeklyReportStore {
	return &idempotentFakeWeeklyReportStore{
		cursorFakeWeeklyReportStore: newCursorFakeWeeklyReportStore(candidates),
		claimedIDs:                  make(map[string]bool),
	}
}

func (s *idempotentFakeWeeklyReportStore) ClaimWeeklyReportEmailDelivery(_ context.Context, reportID string) (bool, error) {
	s.claimMu.Lock()
	defer s.claimMu.Unlock()
	if s.claimedIDs[reportID] {
		return false, nil
	}
	s.claimedIDs[reportID] = true
	return true, nil
}

func (s *idempotentFakeWeeklyReportStore) ReleaseWeeklyReportEmailDelivery(_ context.Context, reportID string) error {
	s.claimMu.Lock()
	defer s.claimMu.Unlock()
	delete(s.claimedIDs, reportID)
	return nil
}

func TestWeeklyReportScheduler_EmailSummaryDeliveryAndIdempotency(t *testing.T) {
	candidates := []WeeklyReportCandidate{
		{
			SchoolID:                 "sch_mail",
			SchoolName:               "星火实验中学",
			ParentUserID:             "p_zh",
			ParentEmail:              "parent.zh@school.edu",
			ParentName:               "李家长",
			PreferredLocale:          "zh-CN",
			StudentUserID:            "s_zh",
			StudentName:              "李明",
			CronExpr:                 defaultWeeklyReportCronExpr,
			Timezone:                 defaultWeeklyReportTimezone,
			EnableWeeklyEmailSummary: true,
			WeeklyEmailFrequency:     "weekly",
		},
		{
			SchoolID:                 "sch_mail",
			SchoolName:               "星火实验中学",
			SchoolNameEn:             "Starlight School",
			ParentUserID:             "p_en",
			ParentEmail:              "parent.en@school.edu",
			ParentName:               "王家长",
			ParentNameEn:             "Alex Wang",
			PreferredLocale:          "en",
			StudentUserID:            "s_en",
			StudentName:              "王小乐",
			StudentNameEn:            "Leo Wang",
			CronExpr:                 defaultWeeklyReportCronExpr,
			Timezone:                 defaultWeeklyReportTimezone,
			EnableWeeklyEmailSummary: true,
			WeeklyEmailFrequency:     "weekly",
		},
		{
			SchoolID:                 "sch_mail",
			ParentUserID:             "p_unsub",
			ParentEmail:              "unsub@school.edu",
			ParentName:               "未订阅家长",
			PreferredLocale:          "zh-CN",
			StudentUserID:            "s_unsub",
			StudentName:              "孩子A",
			CronExpr:                 defaultWeeklyReportCronExpr,
			Timezone:                 defaultWeeklyReportTimezone,
			EnableWeeklyEmailSummary: false,
			WeeklyEmailFrequency:     "off",
		},
		{
			SchoolID:                 "sch_mail",
			ParentUserID:             "p_demo",
			ParentEmail:              "demo@school.edu",
			ParentName:               "演示家长",
			PreferredLocale:          "zh-CN",
			IsDemo:                   true,
			StudentUserID:            "s_demo",
			StudentName:              "孩子B",
			CronExpr:                 defaultWeeklyReportCronExpr,
			Timezone:                 defaultWeeklyReportTimezone,
			EnableWeeklyEmailSummary: true,
			WeeklyEmailFrequency:     "weekly",
		},
		{
			SchoolID:                 "sch_mail",
			ParentUserID:             "p_no_email",
			ParentEmail:              "invalid-email",
			ParentName:               "无邮箱家长",
			PreferredLocale:          "zh-CN",
			StudentUserID:            "s_no_email",
			StudentName:              "孩子C",
			CronExpr:                 defaultWeeklyReportCronExpr,
			Timezone:                 defaultWeeklyReportTimezone,
			EnableWeeklyEmailSummary: true,
			WeeklyEmailFrequency:     "weekly",
		},
	}

	store := newIdempotentFakeWeeklyReportStore(candidates)
	mailer := &stubWeeklyMailer{configured: true}
	gen := &funcWeeklyReportGenerator{
		fn: func(_ context.Context, parent *auth.AuthUser, studentID string, in GenerateWeeklyReportInput) (repository.ParentWeeklyReportItem, error) {
			return repository.ParentWeeklyReportItem{
				ID:            "pwr_" + parent.ID + "_" + studentID,
				StudentUserID: studentID,
				ParentUserID:  parent.ID,
				WeekStart:     in.WeekStart,
				WeekEnd:       in.WeekEnd,
				Summary:       "Weekly progress summary",
				Highlights:    []string{"On-time attendance"},
				WeakPoints:    []string{"Pending math worksheet"},
				ParentTips:    []string{"Review mistakes together"},
			}, nil
		},
	}

	svc := NewWeeklyReportSchedulerService(nil, nil)
	svc.store = store
	svc.generator = gen
	svc.SetMailer(mailer)
	svc.SetAppBaseURL("https://portal.school.edu")

	fridayNightUTC := time.Date(2026, 12, 25, 13, 0, 0, 0, time.UTC) // Friday 21:00 CST (past 19:00 + 30m grace)
	res1, err := svc.RunOnce(context.Background(), fridayNightUTC)
	if err != nil {
		t.Fatalf("first RunOnce failed: %v", err)
	}
	if res1.Generated != 5 || res1.EmailSent != 2 || res1.EmailFailed != 0 {
		t.Fatalf("unexpected first run summary: %+v", res1)
	}
	if mailer.sentCount() != 2 {
		t.Fatalf("expected 2 emails sent, got %d", mailer.sentCount())
	}

	msgs := mailer.sentMessages()
	var sawZh, sawEn bool
	for _, m := range msgs {
		if m.To == "parent.zh@school.edu" {
			sawZh = strings.Contains(m.Subject, "李明") && strings.Contains(m.HTMLBody, "https://portal.school.edu/#/parent/weekly-report?")
		}
		if m.To == "parent.en@school.edu" {
			sawEn = strings.Contains(m.Subject, "Leo Wang") && strings.Contains(m.Subject, "Weekly Learning Summary")
		}
	}
	if !sawZh || !sawEn {
		t.Fatalf("expected both localized zh-CN and en emails, got: %+v", msgs)
	}

	// Simulate duplicate sweep returning the same candidates & report IDs (e.g., cursor wrap / retry):
	// idempotency store must prevent duplicate email delivery.
	res2, err := svc.RunOnce(context.Background(), fridayNightUTC)
	if err != nil {
		t.Fatalf("second RunOnce failed: %v", err)
	}
	if res2.EmailSent != 0 || mailer.sentCount() != 2 {
		t.Fatalf("expected duplicate sweep to send 0 additional emails, got res2=%+v total=%d", res2, mailer.sentCount())
	}
}

func TestWeeklyReportScheduler_EmailUnconfiguredAndFailureIsolation(t *testing.T) {
	candidates := []WeeklyReportCandidate{
		{
			SchoolID:                 "sch_iso",
			ParentUserID:             "p_fail",
			ParentEmail:              "fail@school.edu",
			ParentName:               "家长1",
			PreferredLocale:          "zh-CN",
			StudentUserID:            "s_fail",
			StudentName:              "学生1",
			CronExpr:                 defaultWeeklyReportCronExpr,
			Timezone:                 defaultWeeklyReportTimezone,
			EnableWeeklyEmailSummary: true,
			WeeklyEmailFrequency:     "weekly",
		},
		{
			SchoolID:                 "sch_iso",
			ParentUserID:             "p_ok",
			ParentEmail:              "ok@school.edu",
			ParentName:               "家长2",
			PreferredLocale:          "zh-CN",
			StudentUserID:            "s_ok",
			StudentName:              "学生2",
			CronExpr:                 defaultWeeklyReportCronExpr,
			Timezone:                 defaultWeeklyReportTimezone,
			EnableWeeklyEmailSummary: true,
			WeeklyEmailFrequency:     "weekly",
		},
	}

	// 1. Unconfigured mailer silently skips email without blocking report generation or in-app notifications.
	store1 := newIdempotentFakeWeeklyReportStore(candidates)
	gen := &funcWeeklyReportGenerator{
		fn: func(_ context.Context, parent *auth.AuthUser, studentID string, in GenerateWeeklyReportInput) (repository.ParentWeeklyReportItem, error) {
			return repository.ParentWeeklyReportItem{
				ID:            "pwr_" + parent.ID,
				StudentUserID: studentID,
				ParentUserID:  parent.ID,
				WeekStart:     in.WeekStart,
				WeekEnd:       in.WeekEnd,
				Summary:       "Summary",
			}, nil
		},
	}
	svcUnconf := NewWeeklyReportSchedulerService(nil, nil)
	svcUnconf.store = store1
	svcUnconf.generator = gen
	svcUnconf.SetMailer(&stubWeeklyMailer{configured: false})

	fridayNightUTC := time.Date(2026, 12, 25, 13, 0, 0, 0, time.UTC)
	resUnconf, err := svcUnconf.RunOnce(context.Background(), fridayNightUTC)
	if err != nil {
		t.Fatalf("unconfigured RunOnce failed: %v", err)
	}
	if resUnconf.Generated != 2 || resUnconf.EmailSent != 0 || resUnconf.EmailFailed != 0 || store1.notifiedCnt != 2 {
		t.Fatalf("expected unconfigured mailer to silently skip without blocking notifications, got res=%+v notified=%d", resUnconf, store1.notifiedCnt)
	}

	// 2. Mailer failure for one candidate records backend error, releases claim, and does not block in-app notifications or sibling candidates.
	store2 := newIdempotentFakeWeeklyReportStore(candidates)
	var (
		recMu   sync.Mutex
		records []observability.ServerErrorRecord
	)
	flakyMailer := &stubWeeklyMailer{
		configured: true,
		sendFn: func(_ context.Context, msg mail.Message) error {
			if msg.To == "fail@school.edu" {
				return errors.New("smtp connection refused")
			}
			return nil
		},
	}
	svcFail := NewWeeklyReportSchedulerService(nil, nil)
	svcFail.store = store2
	svcFail.generator = gen
	svcFail.SetMailer(flakyMailer)
	svcFail.SetErrorRecorder(observability.ErrorRecorderFunc(func(_ context.Context, rec observability.ServerErrorRecord) {
		recMu.Lock()
		records = append(records, rec)
		recMu.Unlock()
	}))

	resFail, err := svcFail.RunOnce(context.Background(), fridayNightUTC)
	if err != nil {
		t.Fatalf("flaky mailer RunOnce failed: %v", err)
	}
	if resFail.Generated != 2 || resFail.SkippedOrFailed != 0 || resFail.EmailSent != 1 || resFail.EmailFailed != 1 {
		t.Fatalf("unexpected flaky mailer run summary: %+v", resFail)
	}
	if store2.notifiedCnt != 2 {
		t.Fatalf("expected in-app notifications for all 2 candidates despite mail error, got %d", store2.notifiedCnt)
	}
	recMu.Lock()
	recCount := len(records)
	recMu.Unlock()
	if recCount != 1 {
		t.Fatalf("expected 1 error recorded via ErrorRecorder, got %d", recCount)
	}
	// Verify failed delivery claim was released while succeeded one stayed claimed.
	store2.claimMu.Lock()
	failStillClaimed := store2.claimedIDs["pwr_p_fail"]
	okStillClaimed := store2.claimedIDs["pwr_p_ok"]
	store2.claimMu.Unlock()
	if failStillClaimed {
		t.Fatalf("expected failed email claim to be released for retry")
	}
	if !okStillClaimed {
		t.Fatalf("expected succeeded email claim to remain persisted")
	}
}

type existingReportFakeStore struct {
	*idempotentFakeWeeklyReportStore
	existingReports map[string]repository.ParentWeeklyReportItem
}

func (s *existingReportFakeStore) GetWeeklyReportByID(_ context.Context, reportID string) (repository.ParentWeeklyReportItem, error) {
	rep, ok := s.existingReports[reportID]
	if !ok {
		return repository.ParentWeeklyReportItem{}, errors.New("not found")
	}
	return rep, nil
}

func TestWeeklyReportScheduler_DecoupledEmailOnlyAndExistingReportBackfillAndMultiChild(t *testing.T) {
	weekStart := "2026-12-21"
	weekEnd := "2026-12-27"

	candidates := []WeeklyReportCandidate{
		// 1. 仅开启每周邮件摘要（无 agent_workflows，CronExpr/Timezone 均为空 -> 默认周五 19:00 Asia/Shanghai）
		{
			SchoolID:                 "sch_decoupled",
			SchoolName:               "星火实验中学",
			ParentUserID:             "p_email_only",
			ParentEmail:              "email.only@school.edu",
			ParentName:               "陈家长",
			PreferredLocale:          "zh-CN",
			StudentUserID:            "s_email_only",
			StudentName:              "陈小星",
			CronExpr:                 "",
			Timezone:                 "",
			EnableWeeklyEmailSummary: true,
			WeeklyEmailFrequency:     "weekly",
		},
		// 2. 本周已手动生成过周报且 email_sent_at IS NULL 的已订阅家长 -> 走复用补发分支
		{
			SchoolID:                 "sch_decoupled",
			SchoolName:               "星火实验中学",
			ParentUserID:             "p_manual_backfill",
			ParentEmail:              "manual.backfill@school.edu",
			ParentName:               "林家长",
			PreferredLocale:          "zh-CN",
			StudentUserID:            "s_manual_backfill",
			StudentName:              "林思远",
			CronExpr:                 "",
			Timezone:                 "",
			EnableWeeklyEmailSummary: true,
			WeeklyEmailFrequency:     "weekly",
			ExistingReportID:         "pwr_manual_existing_01",
		},
		// 3. 同一多孩家长的孩子 A（开启按孩订阅）与孩子 B（关闭按孩订阅）
		{
			SchoolID:                 "sch_decoupled",
			SchoolName:               "星火实验中学",
			ParentUserID:             "p_multi",
			ParentEmail:              "multi.parent@school.edu",
			ParentName:               "周家长",
			PreferredLocale:          "zh-CN",
			StudentUserID:            "s_multi_1",
			StudentName:              "周大宝",
			CronExpr:                 "",
			Timezone:                 "",
			EnableWeeklyEmailSummary: true,
			WeeklyEmailFrequency:     "weekly",
		},
		{
			SchoolID:                 "sch_decoupled",
			SchoolName:               "星火实验中学",
			ParentUserID:             "p_multi",
			ParentEmail:              "multi.parent@school.edu",
			ParentName:               "周家长",
			PreferredLocale:          "zh-CN",
			StudentUserID:            "s_multi_2",
			StudentName:              "周二宝",
			CronExpr:                 defaultWeeklyReportCronExpr,
			Timezone:                 defaultWeeklyReportTimezone,
			EnableWeeklyEmailSummary: false,
			WeeklyEmailFrequency:     "off",
		},
	}

	baseStore := newIdempotentFakeWeeklyReportStore(candidates)
	store := &existingReportFakeStore{
		idempotentFakeWeeklyReportStore: baseStore,
		existingReports: map[string]repository.ParentWeeklyReportItem{
			"pwr_manual_existing_01": {
				ID:            "pwr_manual_existing_01",
				StudentUserID: "s_manual_backfill",
				ParentUserID:  "p_manual_backfill",
				WeekStart:     weekStart,
				WeekEnd:       weekEnd,
				Summary:       "周三家长已手动查看的成长周报内容",
				Highlights:    []string{"语文背诵全对"},
				WeakPoints:    []string{"英语听力待巩固"},
				ParentTips:    []string{"周末睡前听 10 分钟英语音频"},
			},
		},
	}

	var generatedFor sync.Map
	gen := &funcWeeklyReportGenerator{
		fn: func(_ context.Context, parent *auth.AuthUser, studentID string, in GenerateWeeklyReportInput) (repository.ParentWeeklyReportItem, error) {
			generatedFor.Store(parent.ID+":"+studentID, true)
			store.markGenerated(parent.ID, studentID, in.WeekStart, in.WeekEnd)
			return repository.ParentWeeklyReportItem{
				ID:            "pwr_gen_" + parent.ID + "_" + studentID,
				StudentUserID: studentID,
				ParentUserID:  parent.ID,
				WeekStart:     in.WeekStart,
				WeekEnd:       in.WeekEnd,
				Summary:       "自动生成的成长摘要",
			}, nil
		},
	}

	mailer := &stubWeeklyMailer{configured: true}
	svc := NewWeeklyReportSchedulerService(nil, nil)
	svc.store = store
	svc.generator = gen
	svc.SetMailer(mailer)
	svc.SetAppBaseURL("https://portal.school.edu")

	// 周五 18:00 CST（尚未到达默认周五 19:00 + 30m 宽限窗口）-> 均不触发
	beforeFridayWindowUTC := time.Date(2026, 12, 25, 10, 0, 0, 0, time.UTC)
	resEarly, err := svc.RunOnce(context.Background(), beforeFridayWindowUTC)
	if err != nil {
		t.Fatalf("early RunOnce failed: %v", err)
	}
	if resEarly.Scanned != 0 || resEarly.Generated != 0 || resEarly.EmailSent != 0 {
		t.Fatalf("expected 0 scanned before Friday 19:00 window, got %+v", resEarly)
	}

	// 周五 20:00 CST（已过默认周五 19:00 + 30m 宽限窗口）
	afterFridayWindowUTC := time.Date(2026, 12, 25, 12, 0, 0, 0, time.UTC)
	res1, err := svc.RunOnce(context.Background(), afterFridayWindowUTC)
	if err != nil {
		t.Fatalf("first RunOnce failed: %v", err)
	}
	// 3 位无周报候选生成周报（email_only, multi_1, multi_2），1 位已有手动周报直接复用补发不重新生成
	if res1.Scanned != 4 || res1.Generated != 3 || res1.EmailSent != 3 || res1.EmailFailed != 0 {
		t.Fatalf("unexpected first run summary: %+v", res1)
	}
	if _, regenerated := generatedFor.Load("p_manual_backfill:s_manual_backfill"); regenerated {
		t.Fatalf("existing manual report must be reused without calling generator")
	}

	msgs := mailer.sentMessages()
	if len(msgs) != 3 {
		t.Fatalf("expected 3 emails sent, got %d", len(msgs))
	}
	var sawEmailOnly, sawManualBackfill, sawMultiChild1, sawMultiChild2 bool
	for _, m := range msgs {
		switch m.To {
		case "email.only@school.edu":
			sawEmailOnly = strings.Contains(m.Subject, "陈小星") &&
				strings.Contains(m.TextBody, "childId=s_email_only&reportId=pwr_gen_p_email_only_s_email_only")
		case "manual.backfill@school.edu":
			sawManualBackfill = strings.Contains(m.Subject, "林思远") &&
				strings.Contains(m.TextBody, "周三家长已手动查看的成长周报内容") &&
				strings.Contains(m.TextBody, "childId=s_manual_backfill&reportId=pwr_manual_existing_01")
		case "multi.parent@school.edu":
			if strings.Contains(m.Subject, "周大宝") {
				sawMultiChild1 = true
			}
			if strings.Contains(m.Subject, "周二宝") {
				sawMultiChild2 = true
			}
		}
	}
	if !sawEmailOnly {
		t.Fatalf("expected email-only parent without workflow to receive email with canonical childId/reportId link")
	}
	if !sawManualBackfill {
		t.Fatalf("expected existing manual report to be reused for email backfill")
	}
	if !sawMultiChild1 || sawMultiChild2 {
		t.Fatalf("expected multi-child parent to receive email only for subscribed child1, got child1=%v child2=%v", sawMultiChild1, sawMultiChild2)
	}

	// 二次扫描：已补发周报已被 ClaimWeeklyReportEmailDelivery 幂等锁定，不会重复发信
	res2, err := svc.RunOnce(context.Background(), afterFridayWindowUTC)
	if err != nil {
		t.Fatalf("second RunOnce failed: %v", err)
	}
	if res2.EmailSent != 0 || mailer.sentCount() != 3 {
		t.Fatalf("expected 0 duplicate emails on second sweep, got res2=%+v total=%d", res2, mailer.sentCount())
	}
}

func TestWeeklyReportScheduler_SQLDecoupledEmailAndPerChildIsolation(t *testing.T) {
	dsn := strings.TrimSpace(os.Getenv("TEST_DATABASE_URL"))
	if dsn == "" {
		t.Skip("TEST_DATABASE_URL not set; skipping real PostgreSQL decoupled scheduler SQL test")
	}

	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()

	adminPool, err := db.OpenPostgres(ctx, db.PoolConfig{URL: dsn, MaxConns: 2, MinConns: 1})
	if err != nil {
		t.Fatalf("OpenPostgres(admin) failed: %v", err)
	}
	defer adminPool.Close()

	schemaName := fmt.Sprintf("test_wrs_dec_%d", time.Now().UTC().UnixNano())
	if _, err := adminPool.Exec(ctx, fmt.Sprintf(`CREATE SCHEMA "%s"`, schemaName)); err != nil {
		t.Fatalf("create schema failed: %v", err)
	}
	t.Cleanup(func() {
		cleanupCtx, cleanupCancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cleanupCancel()
		_, _ = adminPool.Exec(cleanupCtx, fmt.Sprintf(`DROP SCHEMA IF EXISTS "%s" CASCADE`, schemaName))
	})

	pool, err := db.OpenPostgres(ctx, db.PoolConfig{URL: dsn, MaxConns: 4, MinConns: 1, SearchPath: schemaName})
	if err != nil {
		t.Fatalf("OpenPostgres(schema) failed: %v", err)
	}
	defer pool.Close()

	migrationsDir := filepath.Join("..", "..", "migrations")
	if _, err := db.RunMigrations(ctx, pool, migrationsDir); err != nil {
		t.Fatalf("db.RunMigrations failed: %v", err)
	}

	nowUTC := time.Date(2027, 2, 12, 12, 0, 0, 0, time.UTC)
	weekStart, weekEnd := ComputeWeeklyReportWindow(nowUTC)

	if _, err := pool.Exec(ctx, `
		INSERT INTO schools (id, name, name_en, code, is_demo)
		VALUES ('sch_dec_sql', '解耦测试中学', 'Decoupled Test School', 'DECSQL', FALSE)
	`); err != nil {
		t.Fatalf("insert school failed: %v", err)
	}
	if _, err := pool.Exec(ctx, `
		INSERT INTO users (id, school_id, email, display_name, role, status)
		VALUES
			('usr_p_mailonly', 'sch_dec_sql', 'mailonly@example.com', '仅邮件家长', 'parent',  'active'),
			('usr_s_mailonly', 'sch_dec_sql', 's_mailonly@example.com', '仅邮件学生', 'student', 'active'),
			('usr_p_backfill', 'sch_dec_sql', 'backfill@example.com', '补发家长', 'parent',  'active'),
			('usr_s_backfill', 'sch_dec_sql', 's_backfill@example.com', '补发学生', 'student', 'active'),
			('usr_p_multi',    'sch_dec_sql', 'multi@example.com', '多孩家长', 'parent',  'active'),
			('usr_s_multi_a',  'sch_dec_sql', 's_multi_a@example.com', '大宝', 'student', 'active'),
			('usr_s_multi_b',  'sch_dec_sql', 's_multi_b@example.com', '二宝', 'student', 'active')
	`); err != nil {
		t.Fatalf("insert users failed: %v", err)
	}
	if _, err := pool.Exec(ctx, `
		INSERT INTO parent_student_links (id, parent_user_id, student_user_id, relationship)
		VALUES
			('psl_dec_1', 'usr_p_mailonly', 'usr_s_mailonly', 'guardian'),
			('psl_dec_2', 'usr_p_backfill', 'usr_s_backfill', 'guardian'),
			('psl_dec_3', 'usr_p_multi',    'usr_s_multi_a',  'guardian'),
			('psl_dec_4', 'usr_p_multi',    'usr_s_multi_b',  'guardian')
	`); err != nil {
		t.Fatalf("insert parent_student_links failed: %v", err)
	}

	// 1. usr_p_mailonly: 仅通过账号级 notification_preferences 开启，无 agent_workflows
	if _, err := pool.Exec(ctx, `
		INSERT INTO notification_preferences (user_id, enable_weekly_email_summary, weekly_email_frequency)
		VALUES ('usr_p_mailonly', 1, 'weekly')
	`); err != nil {
		t.Fatalf("insert notification_preferences failed: %v", err)
	}

	// 2. usr_p_backfill: 按孩订阅开启，且本周已有手动周报但 email_sent_at IS NULL
	commRepo := repository.NewCommunicationRepository(pool)
	if _, _, err := commRepo.UpsertParentChildWeeklyEmailSubscription(ctx, "usr_p_backfill", "usr_s_backfill", true, "weekly"); err != nil {
		t.Fatalf("UpsertParentChildWeeklyEmailSubscription backfill failed: %v", err)
	}
	if _, err := pool.Exec(ctx, `
		INSERT INTO parent_weekly_reports (
			id, school_id, student_user_id, parent_user_id, week_start, week_end,
			title, summary, highlights_json, weak_points_json, parent_tips_json, created_at
		) VALUES (
			'pwr_dec_backfill_1', 'sch_dec_sql', 'usr_s_backfill', 'usr_p_backfill', $1, $2,
			'手动周报', '已有周报待补发邮件', '[]', '[]', '[]', $3
		)
	`, weekStart, weekEnd, nowUTC); err != nil {
		t.Fatalf("insert parent_weekly_reports failed: %v", err)
	}

	// 3. usr_p_multi: 仅给大宝开启按孩邮件订阅，二宝显式关闭
	if _, _, err := commRepo.UpsertParentChildWeeklyEmailSubscription(ctx, "usr_p_multi", "usr_s_multi_a", true, "weekly"); err != nil {
		t.Fatalf("UpsertParentChildWeeklyEmailSubscription multi_a failed: %v", err)
	}
	if _, _, err := commRepo.UpsertParentChildWeeklyEmailSubscription(ctx, "usr_p_multi", "usr_s_multi_b", false, "off"); err != nil {
		t.Fatalf("UpsertParentChildWeeklyEmailSubscription multi_b failed: %v", err)
	}

	store := &pgWeeklyReportStore{pool: pool}
	got, err := store.ListMissingWeeklyReportCandidatesAfter(ctx, weekStart, weekEnd, weeklyReportCursor{}, 50)
	if err != nil {
		t.Fatalf("ListMissingWeeklyReportCandidatesAfter failed: %v", err)
	}
	byKey := make(map[string]WeeklyReportCandidate, len(got))
	for _, c := range got {
		if c.SchoolID == "sch_dec_sql" {
			byKey[c.ParentUserID+":"+c.StudentUserID] = c
		}
	}
	if len(byKey) != 3 {
		t.Fatalf("expected 3 eligible candidates in sch_dec_sql, got %d: %+v", len(byKey), byKey)
	}
	if c, ok := byKey["usr_p_mailonly:usr_s_mailonly"]; !ok || !c.EnableWeeklyEmailSummary || c.ExistingReportID != "" {
		t.Fatalf("expected email-only candidate without workflow, got: %+v", c)
	}
	if c, ok := byKey["usr_p_backfill:usr_s_backfill"]; !ok || c.ExistingReportID != "pwr_dec_backfill_1" {
		t.Fatalf("expected existing unsent report candidate with ExistingReportID=pwr_dec_backfill_1, got: %+v", c)
	}
	if _, ok := byKey["usr_p_multi:usr_s_multi_a"]; !ok {
		t.Fatalf("expected subscribed multi_a to be admitted")
	}
	if _, ok := byKey["usr_p_multi:usr_s_multi_b"]; ok {
		t.Fatalf("expected unsubscribed multi_b to be excluded")
	}

	// 抢占补发周报的 email_sent_at 后，二次查询不应再返回该候选
	claimed, err := store.ClaimWeeklyReportEmailDelivery(ctx, "pwr_dec_backfill_1")
	if err != nil || !claimed {
		t.Fatalf("expected ClaimWeeklyReportEmailDelivery to succeed, claimed=%v err=%v", claimed, err)
	}
	gotAfterClaim, err := store.ListMissingWeeklyReportCandidatesAfter(ctx, weekStart, weekEnd, weeklyReportCursor{}, 50)
	if err != nil {
		t.Fatalf("ListMissingWeeklyReportCandidatesAfter after claim failed: %v", err)
	}
	for _, c := range gotAfterClaim {
		if c.ParentUserID == "usr_p_backfill" && c.StudentUserID == "usr_s_backfill" {
			t.Fatalf("claimed backfill report should not be returned again: %+v", c)
		}
	}
}
