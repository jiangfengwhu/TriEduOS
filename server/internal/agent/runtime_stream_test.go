package agent

import (
	"sync"
	"testing"
	"time"
)

func TestRuntimeDeltaPubSub_ConcurrentSafetyAndCleanup(t *testing.T) {
	rt := &RuntimeService{
		deltaSubscribers: make(map[string]map[chan RunDeltaEvent]struct{}),
	}

	const runID = "arun_stream_test_1"
	ch1, unsub1 := rt.SubscribeRunDeltas(runID)
	ch2, unsub2 := rt.SubscribeRunDeltas(runID)

	var wg sync.WaitGroup
	received1 := make([]RunDeltaEvent, 0, 10)
	received2 := make([]RunDeltaEvent, 0, 10)

	wg.Add(2)
	go func() {
		defer wg.Done()
		for ev := range ch1 {
			received1 = append(received1, ev)
			if len(received1) == 5 {
				return
			}
		}
	}()
	go func() {
		defer wg.Done()
		for ev := range ch2 {
			received2 = append(received2, ev)
			if len(received2) == 5 {
				return
			}
		}
	}()

	for i := 1; i <= 5; i++ {
		rt.publishRunDelta(runID, RunDeltaEvent{
			RunID:    runID,
			Delta:    "chunk",
			Provider: "mock",
			Model:    "mock-v1",
		})
	}

	done := make(chan struct{})
	go func() {
		wg.Wait()
		close(done)
	}()

	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for delta subscribers")
	}

	if len(received1) != 5 || len(received2) != 5 {
		t.Fatalf("expected 5 delta events per subscriber, got %d and %d", len(received1), len(received2))
	}

	// Unsubscribe cleans up internal maps cleanly and is idempotent
	unsub1()
	unsub1()
	unsub2()

	rt.mu.Lock()
	remaining := len(rt.deltaSubscribers[runID])
	rt.mu.Unlock()
	if remaining != 0 {
		t.Fatalf("expected 0 remaining delta subscribers after unsubscribe, got %d", remaining)
	}
}
