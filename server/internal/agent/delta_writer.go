package agent

import (
	"context"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/jiangfengwhu/TriEduOS/server/internal/observability"
)

const (
	defaultDeltaPersistRuneThreshold = 80
	defaultDeltaPersistWindow        = 350 * time.Millisecond
	defaultDeltaWriteTimeout         = 5 * time.Second
	defaultDeltaDrainTimeout         = 5 * time.Second
)

type deltaPersistFunc func(ctx context.Context, chunk string, provider string) error

type deltaWriterConfig struct {
	RuneThreshold int
	FlushWindow   time.Duration
	WriteTimeout  time.Duration
	BaseCtx       context.Context
	ErrorRecorder observability.ErrorRecorder
}

type deltaDrainWaiter struct {
	targetSeq uint64
	done      chan struct{}
}

// asyncDeltaWriter decouples LLM streaming callbacks from synchronous database writes.
// It uses a single bounded background goroutine that coalesces incoming deltas in memory
// while database writes are in flight, tracks rune counts without allocating []rune slices,
// and supports strict synchronous Flush (before non-delta steps) and idempotent Close.
type asyncDeltaWriter struct {
	persistFn     deltaPersistFunc
	runeThreshold int
	flushWindow   time.Duration
	writeTimeout  time.Duration
	baseCtx       context.Context
	errorRecorder observability.ErrorRecorder

	mu             sync.Mutex
	buf            strings.Builder
	runeCount      int
	provider       string
	batchStart     time.Time
	appendSeq      uint64
	persistedSeq   uint64
	flushTargetSeq uint64
	writing        bool
	started        bool
	closed         bool
	waiters        []deltaDrainWaiter

	notifyCh chan struct{}
	doneCh   chan struct{}
}

func newAsyncDeltaWriter(cfg deltaWriterConfig, persistFn deltaPersistFunc) *asyncDeltaWriter {
	if cfg.RuneThreshold <= 0 {
		cfg.RuneThreshold = defaultDeltaPersistRuneThreshold
	}
	if cfg.FlushWindow <= 0 {
		cfg.FlushWindow = defaultDeltaPersistWindow
	}
	if cfg.WriteTimeout <= 0 {
		cfg.WriteTimeout = defaultDeltaWriteTimeout
	}
	baseCtx := cfg.BaseCtx
	if baseCtx == nil {
		baseCtx = context.Background()
	}
	return &asyncDeltaWriter{
		persistFn:     persistFn,
		runeThreshold: cfg.RuneThreshold,
		flushWindow:   cfg.FlushWindow,
		writeTimeout:  cfg.WriteTimeout,
		baseCtx:       baseCtx,
		errorRecorder: cfg.ErrorRecorder,
		notifyCh:      make(chan struct{}, 1),
	}
}

func (w *asyncDeltaWriter) SetProvider(provider string) {
	if provider == "" {
		return
	}
	w.mu.Lock()
	w.provider = provider
	w.mu.Unlock()
}

func (w *asyncDeltaWriter) Provider() string {
	w.mu.Lock()
	prov := w.provider
	w.mu.Unlock()
	return prov
}

func (w *asyncDeltaWriter) signalNotifyLocked() {
	select {
	case w.notifyCh <- struct{}{}:
	default:
	}
}

func (w *asyncDeltaWriter) ensureStartedLocked() {
	if w.started {
		return
	}
	w.started = true
	w.doneCh = make(chan struct{})
	observability.SafeGo(context.WithoutCancel(w.baseCtx), "agent_delta_writer", w.errorRecorder, w.loop)
}

// Append buffers a delta chunk in memory and wakes the background writer when needed.
// It never performs database I/O and never blocks the streaming hot path.
func (w *asyncDeltaWriter) Append(chunk string, provider string) {
	if chunk == "" || w.persistFn == nil {
		return
	}
	w.mu.Lock()
	if w.closed {
		w.mu.Unlock()
		return
	}
	wasEmpty := w.buf.Len() == 0
	w.buf.WriteString(chunk)
	w.runeCount += utf8.RuneCountInString(chunk)
	if provider != "" {
		w.provider = provider
	}
	if wasEmpty {
		w.batchStart = time.Now()
	}
	w.appendSeq++
	w.ensureStartedLocked()
	if wasEmpty || w.runeCount >= w.runeThreshold || w.flushTargetSeq > w.persistedSeq {
		w.signalNotifyLocked()
	}
	w.mu.Unlock()
}

// Flush synchronously drains all deltas appended before Flush was called (including any
// in-flight database write) without stopping the background writer.
func (w *asyncDeltaWriter) Flush(ctx context.Context) error {
	if ctx == nil {
		ctx = context.Background()
	}
	w.mu.Lock()
	if !w.started {
		w.mu.Unlock()
		return nil
	}
	if w.closed {
		doneCh := w.doneCh
		w.mu.Unlock()
		select {
		case <-doneCh:
			return nil
		case <-ctx.Done():
			return ctx.Err()
		}
	}
	targetSeq := w.appendSeq
	if w.buf.Len() == 0 && !w.writing && w.persistedSeq >= targetSeq {
		w.mu.Unlock()
		return nil
	}
	if targetSeq > w.flushTargetSeq {
		w.flushTargetSeq = targetSeq
	}
	waitCh := make(chan struct{})
	w.waiters = append(w.waiters, deltaDrainWaiter{
		targetSeq: targetSeq,
		done:      waitCh,
	})
	doneCh := w.doneCh
	w.signalNotifyLocked()
	w.mu.Unlock()

	select {
	case <-waitCh:
		return nil
	case <-doneCh:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

// Close marks the writer closed, flushes all remaining buffered deltas, and waits for
// the background goroutine to exit cleanly. Safe to call multiple times.
func (w *asyncDeltaWriter) Close(ctx context.Context) error {
	if ctx == nil {
		ctx = context.Background()
	}
	w.mu.Lock()
	w.closed = true
	if !w.started {
		w.mu.Unlock()
		return nil
	}
	doneCh := w.doneCh
	w.signalNotifyLocked()
	w.mu.Unlock()

	select {
	case <-doneCh:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

func (w *asyncDeltaWriter) finishLoop() {
	w.mu.Lock()
	w.writing = false
	for _, waiter := range w.waiters {
		close(waiter.done)
	}
	w.waiters = nil
	doneCh := w.doneCh
	w.mu.Unlock()
	if doneCh != nil {
		close(doneCh)
	}
}

func (w *asyncDeltaWriter) notifyWaitersLocked() {
	if len(w.waiters) == 0 {
		return
	}
	remaining := w.waiters[:0]
	for _, waiter := range w.waiters {
		if waiter.targetSeq <= w.persistedSeq {
			close(waiter.done)
		} else {
			remaining = append(remaining, waiter)
		}
	}
	w.waiters = remaining
}

func (w *asyncDeltaWriter) loop() {
	defer w.finishLoop()

	var timer *time.Timer
	stopTimer := func() {
		if timer != nil {
			if !timer.Stop() {
				select {
				case <-timer.C:
				default:
				}
			}
		}
	}
	defer stopTimer()

	for {
		w.mu.Lock()
		hasPending := w.buf.Len() > 0
		shouldFlush := false
		var waitDuration time.Duration

		if hasPending {
			elapsed := time.Since(w.batchStart)
			if w.closed ||
				w.runeCount >= w.runeThreshold ||
				w.flushTargetSeq > w.persistedSeq ||
				elapsed >= w.flushWindow {
				shouldFlush = true
			} else {
				waitDuration = w.flushWindow - elapsed
			}
		}

		if shouldFlush {
			chunk := w.buf.String()
			prov := w.provider
			batchSeq := w.appendSeq
			w.buf.Reset()
			w.runeCount = 0
			w.writing = true
			w.mu.Unlock()

			// Detach from request/run cancellation while enforcing a strict per-write timeout,
			// so in-flight and final drain writes do not drop buffered deltas on cancellation
			// and never hang indefinitely.
			writeCtx, cancel := context.WithTimeout(context.WithoutCancel(w.baseCtx), w.writeTimeout)
			_ = w.persistFn(writeCtx, chunk, prov)
			cancel()

			w.mu.Lock()
			w.writing = false
			w.persistedSeq = batchSeq
			w.notifyWaitersLocked()
			w.mu.Unlock()
			continue
		}

		if w.closed {
			w.notifyWaitersLocked()
			w.mu.Unlock()
			return
		}

		w.mu.Unlock()

		if hasPending {
			if timer == nil {
				timer = time.NewTimer(waitDuration)
			} else {
				stopTimer()
				timer.Reset(waitDuration)
			}
			select {
			case <-w.notifyCh:
				stopTimer()
			case <-timer.C:
			}
		} else {
			<-w.notifyCh
		}
	}
}
