package agent

import (
	"context"
	"sync"

	"github.com/jiangfengwhu/TriEduOS/server/internal/observability"
)

const (
	defaultDeltaChannelBuffer = 256
	maxPendingDeltaBytes      = 64 * 1024
	maxPendingDeltaQueueItems = 64
)

// RunDeltaStreamEvent is a sequenced, backpressure-aware real-time delta event pushed to SSE streams.
// Its JSON shape is strictly backward compatible with RunDeltaEvent while adding a monotonic seq field.
type RunDeltaStreamEvent struct {
	Seq          uint64 `json:"seq"`
	RunID        string `json:"runId"`
	Delta        string `json:"delta"`
	Provider     string `json:"provider,omitempty"`
	Model        string `json:"model,omitempty"`
	Coalesced    int    `json:"coalesced,omitempty"`
	RequiresSync bool   `json:"-"`
}

type deltaSub struct {
	runID string

	mu        sync.Mutex
	closed    bool
	pumping   bool
	needSync  bool
	lastSeq   uint64
	pending   []RunDeltaStreamEvent
	maxBytes  int
	maxItems  int
	notify    chan struct{}
	done      chan struct{}
	exited    chan struct{}
	streamOut chan RunDeltaStreamEvent
	legacyOut chan RunDeltaEvent
}

func newDeltaSub(runID string, bufSize, maxBytes, maxItems int, legacy bool, recorder ...observability.ErrorRecorder) *deltaSub {
	if bufSize <= 0 {
		bufSize = defaultDeltaChannelBuffer
	}
	if maxBytes <= 0 {
		maxBytes = maxPendingDeltaBytes
	}
	if maxItems <= 0 {
		maxItems = maxPendingDeltaQueueItems
	}
	var rec observability.ErrorRecorder
	if len(recorder) > 0 && recorder[0] != nil {
		rec = recorder[0]
	} else {
		rec = observability.ErrorRecorderFunc(func(ctx context.Context, r observability.ServerErrorRecord) {
			if def := observability.DefaultErrorRecorder(); def != nil {
				def.RecordBackendError(ctx, r)
			}
		})
	}
	s := &deltaSub{
		runID:    runID,
		maxBytes: maxBytes,
		maxItems: maxItems,
		notify:   make(chan struct{}, 1),
		done:     make(chan struct{}),
		exited:   make(chan struct{}),
	}
	if legacy {
		s.legacyOut = make(chan RunDeltaEvent, bufSize)
	} else {
		s.streamOut = make(chan RunDeltaStreamEvent, bufSize)
	}
	observability.SafeGo(context.Background(), "agent_delta_pump", rec, s.pump)
	return s
}

func (s *deltaSub) trySendFast(ev RunDeltaStreamEvent) bool {
	if s.legacyOut != nil {
		select {
		case s.legacyOut <- RunDeltaEvent{
			RunID:    ev.RunID,
			Delta:    ev.Delta,
			Provider: ev.Provider,
			Model:    ev.Model,
		}:
			return true
		default:
			return false
		}
	}
	select {
	case s.streamOut <- ev:
		return true
	default:
		return false
	}
}

func (s *deltaSub) enqueue(ev RunDeltaStreamEvent) (triggeredSync bool) {
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return false
	}
	s.lastSeq = ev.Seq

	// Fast path: preserve strict FIFO by only bypassing queue when no pending items or in-flight pump item exist.
	if len(s.pending) == 0 && !s.pumping && !s.needSync {
		if s.trySendFast(ev) {
			s.mu.Unlock()
			return false
		}
	}

	// Backpressure path: coalesce adjacent text deltas with matching metadata instead of silently dropping.
	if n := len(s.pending); n > 0 {
		last := &s.pending[n-1]
		if last.Provider == ev.Provider && last.Model == ev.Model && !last.RequiresSync {
			if len(last.Delta)+len(ev.Delta) <= s.maxBytes {
				last.Delta += ev.Delta
				last.Seq = ev.Seq
				last.Coalesced++
			} else {
				// Safety cap hit under extreme stall: signal sync pull so client reconciles from DB.
				s.needSync = true
				triggeredSync = true
			}
			s.signalNotifyLocked()
			s.mu.Unlock()
			return triggeredSync
		}
	}

	if len(s.pending) < s.maxItems {
		s.pending = append(s.pending, ev)
	} else {
		s.needSync = true
		triggeredSync = true
	}
	s.signalNotifyLocked()
	s.mu.Unlock()
	return triggeredSync
}

func (s *deltaSub) signalNotifyLocked() {
	select {
	case s.notify <- struct{}{}:
	default:
	}
}

func (s *deltaSub) pump() {
	defer close(s.exited)
	for {
		select {
		case <-s.done:
			return
		case <-s.notify:
		}

		for {
			s.mu.Lock()
			if s.closed {
				s.mu.Unlock()
				return
			}
			var ev RunDeltaStreamEvent
			hasEv := false
			if len(s.pending) > 0 {
				ev = s.pending[0]
				s.pending = s.pending[1:]
				if s.needSync {
					ev.RequiresSync = true
					s.needSync = false
				}
				s.pumping = true
				hasEv = true
			} else if s.needSync {
				ev = RunDeltaStreamEvent{
					Seq:          s.lastSeq,
					RunID:        s.runID,
					RequiresSync: true,
				}
				s.needSync = false
				s.pumping = true
				hasEv = true
			}
			if !hasEv {
				s.pumping = false
				s.mu.Unlock()
				break
			}
			s.mu.Unlock()

			if s.legacyOut != nil {
				// Legacy channel only carries non-empty deltas.
				if ev.Delta != "" {
					legacyEv := RunDeltaEvent{
						RunID:    ev.RunID,
						Delta:    ev.Delta,
						Provider: ev.Provider,
						Model:    ev.Model,
					}
					select {
					case s.legacyOut <- legacyEv:
					case <-s.done:
						return
					}
				}
			} else {
				select {
				case s.streamOut <- ev:
				case <-s.done:
					return
				}
			}

			s.mu.Lock()
			if len(s.pending) == 0 && !s.needSync {
				s.pumping = false
			}
			s.mu.Unlock()
		}
	}
}

func (s *deltaSub) close() {
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		<-s.exited
		return
	}
	s.closed = true
	close(s.done)
	s.mu.Unlock()
	<-s.exited
}

// runEventBus is an in-process pub/sub bus for run state change notifications and reliable sequenced delta delivery.
type runEventBus struct {
	mu               sync.Mutex
	runSubscribers   map[string]map[chan struct{}]struct{}
	deltaSubs        map[string]map[*deltaSub]struct{}
	deltaSeqs        map[string]uint64
	deltaBufSize     int
	deltaMaxBytes    int
	deltaMaxItems    int
	errorRecorder    observability.ErrorRecorder
}

func (b *runEventBus) setErrorRecorder(recorder observability.ErrorRecorder) {
	if b == nil {
		return
	}
	b.mu.Lock()
	b.errorRecorder = recorder
	b.mu.Unlock()
}

func (b *runEventBus) getErrorRecorderLocked() observability.ErrorRecorder {
	if b != nil && b.errorRecorder != nil {
		return b.errorRecorder
	}
	return observability.ErrorRecorderFunc(func(ctx context.Context, rec observability.ServerErrorRecord) {
		if def := observability.DefaultErrorRecorder(); def != nil {
			def.RecordBackendError(ctx, rec)
		}
	})
}

func newRunEventBus() *runEventBus {
	return &runEventBus{
		runSubscribers: make(map[string]map[chan struct{}]struct{}),
		deltaSubs:      make(map[string]map[*deltaSub]struct{}),
		deltaSeqs:      make(map[string]uint64),
		deltaBufSize:   defaultDeltaChannelBuffer,
		deltaMaxBytes:  maxPendingDeltaBytes,
		deltaMaxItems:  maxPendingDeltaQueueItems,
	}
}

func (b *runEventBus) subscribeRun(runID string) (<-chan struct{}, func()) {
	ch := make(chan struct{}, 1)
	b.mu.Lock()
	if b.runSubscribers[runID] == nil {
		b.runSubscribers[runID] = make(map[chan struct{}]struct{})
	}
	b.runSubscribers[runID][ch] = struct{}{}
	b.mu.Unlock()

	var once sync.Once
	unsub := func() {
		once.Do(func() {
			b.mu.Lock()
			if m, ok := b.runSubscribers[runID]; ok {
				delete(m, ch)
				if len(m) == 0 {
					delete(b.runSubscribers, runID)
				}
			}
			b.mu.Unlock()
		})
	}
	return ch, unsub
}

func (b *runEventBus) notifyRun(runID string) {
	b.mu.Lock()
	defer b.mu.Unlock()
	for ch := range b.runSubscribers[runID] {
		select {
		case ch <- struct{}{}:
		default:
		}
	}
}

func (b *runEventBus) subscribeDeltaStream(runID string) (<-chan RunDeltaStreamEvent, func()) {
	b.mu.Lock()
	sub := newDeltaSub(runID, b.deltaBufSize, b.deltaMaxBytes, b.deltaMaxItems, false, b.getErrorRecorderLocked())
	if b.deltaSubs[runID] == nil {
		b.deltaSubs[runID] = make(map[*deltaSub]struct{})
	}
	b.deltaSubs[runID][sub] = struct{}{}
	b.mu.Unlock()

	var once sync.Once
	unsub := func() {
		once.Do(func() {
			b.mu.Lock()
			if m, ok := b.deltaSubs[runID]; ok {
				delete(m, sub)
				if len(m) == 0 {
					delete(b.deltaSubs, runID)
				}
			}
			b.mu.Unlock()
			sub.close()
		})
	}
	return sub.streamOut, unsub
}

func (b *runEventBus) subscribeDeltaLegacy(runID string) (chan RunDeltaEvent, func()) {
	b.mu.Lock()
	sub := newDeltaSub(runID, b.deltaBufSize, b.deltaMaxBytes, b.deltaMaxItems, true, b.getErrorRecorderLocked())
	if b.deltaSubs[runID] == nil {
		b.deltaSubs[runID] = make(map[*deltaSub]struct{})
	}
	b.deltaSubs[runID][sub] = struct{}{}
	b.mu.Unlock()

	var once sync.Once
	unsub := func() {
		once.Do(func() {
			b.mu.Lock()
			if m, ok := b.deltaSubs[runID]; ok {
				delete(m, sub)
				if len(m) == 0 {
					delete(b.deltaSubs, runID)
				}
			}
			b.mu.Unlock()
			sub.close()
		})
	}
	return sub.legacyOut, unsub
}

func (b *runEventBus) publishDelta(runID string, ev RunDeltaEvent) uint64 {
	if ev.Delta == "" {
		return 0
	}
	b.mu.Lock()
	b.deltaSeqs[runID]++
	seq := b.deltaSeqs[runID]
	subs := make([]*deltaSub, 0, len(b.deltaSubs[runID]))
	for sub := range b.deltaSubs[runID] {
		subs = append(subs, sub)
	}
	b.mu.Unlock()

	streamEv := RunDeltaStreamEvent{
		Seq:      seq,
		RunID:    ev.RunID,
		Delta:    ev.Delta,
		Provider: ev.Provider,
		Model:    ev.Model,
	}
	if streamEv.RunID == "" {
		streamEv.RunID = runID
	}

	needNotify := false
	for _, sub := range subs {
		if sub.enqueue(streamEv) {
			needNotify = true
		}
	}
	if needNotify {
		b.notifyRun(runID)
	}
	return seq
}

func (b *runEventBus) clearRunSeq(runID string) {
	b.mu.Lock()
	delete(b.deltaSeqs, runID)
	b.mu.Unlock()
}
