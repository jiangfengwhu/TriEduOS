package main

import (
	"context"
	"log/slog"
	"slices"
	"sync"
	"testing"
	"time"
)

type stubShutdownable struct {
	name            string
	mu              *sync.Mutex
	order           *[]string
	delay           time.Duration
	sawCanceledCtx  bool
	ctxHasDeadline  bool
	remainingBudget time.Duration
}

func (s *stubShutdownable) Shutdown(ctx context.Context) error {
	if s.delay > 0 {
		select {
		case <-time.After(s.delay):
		case <-ctx.Done():
		}
	}
	s.mu.Lock()
	*s.order = append(*s.order, s.name)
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
		mu    sync.Mutex
		order []string
	)
	httpSrv := &stubShutdownable{name: "http", mu: &mu, order: &order, delay: 40 * time.Millisecond}
	agentRt := &stubShutdownable{name: "agent", mu: &mu, order: &order, delay: 40 * time.Millisecond}
	metering := &stubShutdownable{name: "ai_metering", mu: &mu, order: &order}
	asg := &stubShutdownable{name: "assignment", mu: &mu, order: &order}
	staff := &stubShutdownable{name: "staff", mu: &mu, order: &order}
	obs := &stubShutdownable{name: "observability", mu: &mu, order: &order}

	// Give business shutdown a very short 30ms budget so it expires before obs runs,
	// verifying that obsService still gets its own fresh independent timeout context.
	runGracefulShutdown(
		slog.Default(),
		30*time.Millisecond,
		500*time.Millisecond,
		httpSrv,
		agentRt,
		metering,
		asg,
		staff,
		obs,
	)

	wantOrder := []string{"http", "agent", "ai_metering", "assignment", "staff", "observability"}
	if !slices.Equal(order, wantOrder) {
		t.Fatalf("unexpected shutdown order: got %v, want %v", order, wantOrder)
	}
	if !asg.sawCanceledCtx {
		t.Fatal("expected shared business shutdownCtx to be expired by the time assignment service shuts down")
	}
	if obs.sawCanceledCtx {
		t.Fatal("expected obsService.Shutdown to receive a fresh non-canceled independent context")
	}
	if !obs.ctxHasDeadline || obs.remainingBudget <= 100*time.Millisecond {
		t.Fatalf("expected obsService.Shutdown to have independent deadline budget, got hasDeadline=%v remaining=%v", obs.ctxHasDeadline, obs.remainingBudget)
	}
}
