package main

import (
	"context"
	"log/slog"
	"sync"
	"testing"
	"time"
)

type stubShutdownable struct {
	name            string
	mu              *sync.Mutex
	events          *[]string
	delay           time.Duration
	sawCanceledCtx  bool
	ctxHasDeadline  bool
	remainingBudget time.Duration
}

func (s *stubShutdownable) Shutdown(ctx context.Context) error {
	s.mu.Lock()
	*s.events = append(*s.events, "start:"+s.name)
	s.mu.Unlock()

	if s.delay > 0 {
		select {
		case <-time.After(s.delay):
		case <-ctx.Done():
		}
	}

	s.mu.Lock()
	*s.events = append(*s.events, "end:"+s.name)
	s.sawCanceledCtx = ctx.Err() != nil
	if dl, ok := ctx.Deadline(); ok {
		s.ctxHasDeadline = true
		s.remainingBudget = time.Until(dl)
	}
	s.mu.Unlock()
	return ctx.Err()
}

func TestRunGracefulShutdownOrderAndIndependentObsTimeout(t *testing.T) {
	var (
		mu     sync.Mutex
		events []string
	)
	httpSrv := &stubShutdownable{name: "http", mu: &mu, events: &events, delay: 20 * time.Millisecond}
	comm := &stubShutdownable{name: "communication", mu: &mu, events: &events, delay: 10 * time.Millisecond}
	agentRt := &stubShutdownable{name: "agent", mu: &mu, events: &events, delay: 60 * time.Millisecond}
	asg := &stubShutdownable{name: "assignment", mu: &mu, events: &events, delay: 10 * time.Millisecond}
	obs := &stubShutdownable{name: "observability", mu: &mu, events: &events}

	// Give Phase 2 business shutdown a short 30ms budget so agentRt hits timeout,
	// while verifying Phase 1 (HTTP) completes before Phase 2 starts, all Phase 2
	// services complete before Phase 3 (obs) starts, and obs gets a fresh independent context.
	runGracefulShutdown(
		slog.Default(),
		200*time.Millisecond,
		30*time.Millisecond,
		500*time.Millisecond,
		httpSrv,
		[]shutdownStep{
			{name: "communication service", svc: comm},
			{name: "agent runtime", svc: agentRt},
			{name: "assignment service", svc: asg},
		},
		obs,
	)

	if len(events) < 2 || events[0] != "start:http" || events[1] != "end:http" {
		t.Fatalf("expected HTTP server to start and finish before any business service, got events=%v", events)
	}
	if events[len(events)-2] != "start:observability" || events[len(events)-1] != "end:observability" {
		t.Fatalf("expected observability service to run last after all business services finish, got events=%v", events)
	}
	if !agentRt.sawCanceledCtx {
		t.Fatal("expected slow business service to observe expired shared business context")
	}
	if obs.sawCanceledCtx {
		t.Fatal("expected obsService.Shutdown to receive a fresh non-canceled independent context")
	}
	if !obs.ctxHasDeadline || obs.remainingBudget <= 100*time.Millisecond {
		t.Fatalf("expected obsService.Shutdown to have independent deadline budget, got hasDeadline=%v remaining=%v", obs.ctxHasDeadline, obs.remainingBudget)
	}
}

func TestRunGracefulShutdownParallelBusinessTimeoutBound(t *testing.T) {
	var (
		mu     sync.Mutex
		events []string
	)
	httpSrv := &stubShutdownable{name: "http", mu: &mu, events: &events, delay: 10 * time.Millisecond}
	obs := &stubShutdownable{name: "observability", mu: &mu, events: &events, delay: 10 * time.Millisecond}

	// 6 business services each wanting 250ms; under parallel shared 60ms budget,
	// Phase 2 must complete in ~60ms rather than 6*60ms=360ms or 6*250ms=1500ms.
	bizNames := []string{"gov", "paper_scan", "voice", "communication", "billing", "staff"}
	steps := make([]shutdownStep, 0, len(bizNames))
	stubs := make([]*stubShutdownable, 0, len(bizNames))
	for _, name := range bizNames {
		st := &stubShutdownable{name: name, mu: &mu, events: &events, delay: 250 * time.Millisecond}
		stubs = append(stubs, st)
		steps = append(steps, shutdownStep{name: name, svc: st})
	}

	start := time.Now()
	runGracefulShutdown(
		slog.Default(),
		100*time.Millisecond,
		60*time.Millisecond,
		300*time.Millisecond,
		httpSrv,
		steps,
		obs,
	)
	elapsed := time.Since(start)

	if elapsed >= 250*time.Millisecond {
		t.Fatalf("expected parallel Phase 2 shutdown to stay bounded by single 60ms budget, elapsed=%v", elapsed)
	}
	for _, st := range stubs {
		if !st.sawCanceledCtx {
			t.Fatalf("expected blocking business service %q to observe canceled shared context", st.name)
		}
	}
	if obs.sawCanceledCtx {
		t.Fatal("expected obsService.Shutdown to receive fresh independent context after Phase 2 timeout")
	}
	if events[len(events)-2] != "start:observability" || events[len(events)-1] != "end:observability" {
		t.Fatalf("expected observability to run strictly after Phase 2 completes, got events=%v", events)
	}
}
