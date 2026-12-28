package agent

import (
	"context"
	"encoding/json"
	"sync"

	"github.com/jiangfengwhu/TriEduOS/server/internal/observability"
)

const (
	defaultDeltaChannelBuffer = 256
	maxPendingDeltaBytes      = 64 * 1024
	maxPendingDeltaQueueItems = 64
	defaultEventRingMaxItems  = 64
	defaultEventRingMaxBytes  = 64 * 1024

	StreamEventTypeDelta         = "delta"
	StreamEventTypeCardPreview   = "card_preview"
	StreamEventTypeCitationDelta = "citation_delta"
)

// CardPreviewEvent carries a progressive, pre-persistence structured card preview emitted during tool execution.
type CardPreviewEvent struct {
	PreviewID   string             `json:"previewId"`
	ToolCallID  string             `json:"toolCallId,omitempty"`
	ToolName    string             `json:"toolName,omitempty"`
	CardType    string             `json:"cardType,omitempty"`
	UIComponent string             `json:"uiComponent,omitempty"`
	Title       string             `json:"title,omitempty"`
	Summary     string             `json:"summary,omitempty"`
	Status      string             `json:"status,omitempty"` // "loading" | "streaming" | "ready" | "error"
	Metrics     []ResultCardMetric `json:"metrics,omitempty"`
	Items       []ResultCardItem   `json:"items,omitempty"`
	UIPayload   map[string]any     `json:"uiPayload,omitempty"`
	Progress    *int               `json:"progress,omitempty"`
	Card        *ResultCard        `json:"card,omitempty"`
}

// RunDeltaStreamEvent is a sequenced, backpressure-aware real-time event pushed to SSE streams.
// Its JSON shape is strictly backward compatible with RunDeltaEvent while adding a monotonic seq field
// and optional typed progressive payloads (card_preview, citation_delta).
type RunDeltaStreamEvent struct {
	Seq          uint64            `json:"seq"`
	RunID        string            `json:"runId"`
	EventType    string            `json:"eventType,omitempty"`
	Delta        string            `json:"delta,omitempty"`
	Provider     string            `json:"provider,omitempty"`
	Model        string            `json:"model,omitempty"`
	Coalesced    int               `json:"coalesced,omitempty"`
	ToolCallID   string            `json:"toolCallId,omitempty"`
	ToolName     string            `json:"toolName,omitempty"`
	CardPreview  *CardPreviewEvent `json:"cardPreview,omitempty"`
	Citations    []CitationItem    `json:"citations,omitempty"`
	RequiresSync bool              `json:"-"`
}

// NormalizedEventType returns the canonical SSE event type for a real-time stream event.
func (e RunDeltaStreamEvent) NormalizedEventType() string {
	switch e.EventType {
	case StreamEventTypeCardPreview, StreamEventTypeCitationDelta, StreamEventTypeDelta:
		return e.EventType
	default:
		return StreamEventTypeDelta
	}
}

func estimateStreamEventBytes(ev RunDeltaStreamEvent) int {
	if ev.NormalizedEventType() == StreamEventTypeDelta && ev.CardPreview == nil && len(ev.Citations) == 0 {
		return len(ev.Delta)
	}
	if raw, err := json.Marshal(ev); err == nil {
		return len(raw)
	}
	return len(ev.Delta) + 128
}

type pendingStreamEvent struct {
	ev   RunDeltaStreamEvent
	size int
}

type runEventRing struct {
	items      []pendingStreamEvent
	totalBytes int
	maxItems   int
	maxBytes   int
}

func newRunEventRing(maxItems, maxBytes int) *runEventRing {
	if maxItems <= 0 {
		maxItems = defaultEventRingMaxItems
	}
	if maxBytes <= 0 {
		maxBytes = defaultEventRingMaxBytes
	}
	return &runEventRing{
		items:    make([]pendingStreamEvent, 0, min(maxItems, 16)),
		maxItems: maxItems,
		maxBytes: maxBytes,
	}
}

func (r *runEventRing) append(ev RunDeltaStreamEvent, size int) {
	if size <= 0 {
		size = 1
	}
	if size > r.maxBytes {
		return
	}
	r.items = append(r.items, pendingStreamEvent{ev: ev, size: size})
	r.totalBytes += size
	for len(r.items) > r.maxItems || r.totalBytes > r.maxBytes {
		r.totalBytes -= r.items[0].size
		r.items = r.items[1:]
	}
}

func (r *runEventRing) replayAfter(afterSeq uint64) []RunDeltaStreamEvent {
	if r == nil || len(r.items) == 0 {
		return nil
	}
	out := make([]RunDeltaStreamEvent, 0, len(r.items))
	for _, item := range r.items {
		if item.ev.Seq > afterSeq {
			out = append(out, item.ev)
		}
	}
	return out
}

type deltaSub struct {
	runID string

	mu           sync.Mutex
	closed       bool
	pumping      bool
	needSync     bool
	lastSeq      uint64
	pending      []pendingStreamEvent
	pendingBytes int
	maxBytes     int
	maxItems     int
	notify       chan struct{}
	done         chan struct{}
	exited       chan struct{}
	streamOut    chan RunDeltaStreamEvent
	legacyOut    chan RunDeltaEvent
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
		if ev.NormalizedEventType() != StreamEventTypeDelta || ev.Delta == "" {
			return true
		}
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
	evType := ev.NormalizedEventType()
	if s.legacyOut != nil && (evType != StreamEventTypeDelta || ev.Delta == "") {
		return false
	}
	evSize := estimateStreamEventBytes(ev)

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

	// Backpressure path:
	// 1. Coalesce adjacent text deltas with matching metadata instead of silently dropping.
	if evType == StreamEventTypeDelta && len(s.pending) > 0 {
		last := &s.pending[len(s.pending)-1]
		if last.ev.NormalizedEventType() == StreamEventTypeDelta &&
			last.ev.Provider == ev.Provider &&
			last.ev.Model == ev.Model &&
			!last.ev.RequiresSync {
			if s.pendingBytes+evSize <= s.maxBytes {
				last.ev.Delta += ev.Delta
				last.ev.Seq = ev.Seq
				last.ev.Coalesced++
				last.size += evSize
				s.pendingBytes += evSize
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

	// 2. Coalesce card_preview updates with the same stable previewId under backpressure.
	if evType == StreamEventTypeCardPreview && ev.CardPreview != nil && ev.CardPreview.PreviewID != "" {
		for i := len(s.pending) - 1; i >= 0; i-- {
			item := &s.pending[i]
			if item.ev.NormalizedEventType() == StreamEventTypeCardPreview &&
				item.ev.CardPreview != nil &&
				item.ev.CardPreview.PreviewID == ev.CardPreview.PreviewID &&
				!item.ev.RequiresSync {
				nextBytes := s.pendingBytes - item.size + evSize
				if nextBytes <= s.maxBytes {
					item.ev = ev
					item.size = evSize
					s.pendingBytes = nextBytes
				} else {
					s.needSync = true
					triggeredSync = true
				}
				s.signalNotifyLocked()
				s.mu.Unlock()
				return triggeredSync
			}
		}
	}

	if len(s.pending) < s.maxItems && s.pendingBytes+evSize <= s.maxBytes {
		s.pending = append(s.pending, pendingStreamEvent{ev: ev, size: evSize})
		s.pendingBytes += evSize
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
				item := s.pending[0]
				s.pending = s.pending[1:]
				s.pendingBytes -= item.size
				if s.pendingBytes < 0 {
					s.pendingBytes = 0
				}
				ev = item.ev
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
					EventType:    StreamEventTypeDelta,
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
				// Legacy channel only carries non-empty text deltas.
				if ev.NormalizedEventType() == StreamEventTypeDelta && ev.Delta != "" {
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
	mu             sync.Mutex
	runSubscribers map[string]map[chan struct{}]struct{}
	deltaSubs      map[string]map[*deltaSub]struct{}
	deltaSeqs      map[string]uint64
	eventRings     map[string]*runEventRing
	deltaBufSize   int
	deltaMaxBytes  int
	deltaMaxItems  int
	errorRecorder  observability.ErrorRecorder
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
		eventRings:     make(map[string]*runEventRing),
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
	return b.publishEvent(runID, RunDeltaStreamEvent{
		RunID:     ev.RunID,
		EventType: StreamEventTypeDelta,
		Delta:     ev.Delta,
		Provider:  ev.Provider,
		Model:     ev.Model,
	})
}

func (b *runEventBus) publishEvent(runID string, ev RunDeltaStreamEvent) uint64 {
	evType := ev.NormalizedEventType()
	switch evType {
	case StreamEventTypeCardPreview:
		if ev.CardPreview == nil {
			return 0
		}
	case StreamEventTypeCitationDelta:
		if len(ev.Citations) == 0 {
			return 0
		}
	default:
		evType = StreamEventTypeDelta
		if ev.Delta == "" {
			return 0
		}
	}

	ev.EventType = evType
	if ev.RunID == "" {
		ev.RunID = runID
	}

	b.mu.Lock()
	b.deltaSeqs[runID]++
	seq := b.deltaSeqs[runID]
	ev.Seq = seq

	if b.eventRings == nil {
		b.eventRings = make(map[string]*runEventRing)
	}
	ring := b.eventRings[runID]
	if ring == nil {
		ring = newRunEventRing(b.deltaMaxItems, b.deltaMaxBytes)
		b.eventRings[runID] = ring
	}
	ring.append(ev, estimateStreamEventBytes(ev))

	subs := make([]*deltaSub, 0, len(b.deltaSubs[runID]))
	for sub := range b.deltaSubs[runID] {
		subs = append(subs, sub)
	}
	b.mu.Unlock()

	needNotify := false
	for _, sub := range subs {
		if sub.enqueue(ev) {
			needNotify = true
		}
	}
	if needNotify {
		b.notifyRun(runID)
	}
	return seq
}

func (b *runEventBus) replayEventsAfter(runID string, afterSeq uint64) []RunDeltaStreamEvent {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.eventRings == nil {
		return nil
	}
	return b.eventRings[runID].replayAfter(afterSeq)
}

func (b *runEventBus) clearRunSeq(runID string) {
	b.mu.Lock()
	delete(b.deltaSeqs, runID)
	delete(b.eventRings, runID)
	b.mu.Unlock()
}
