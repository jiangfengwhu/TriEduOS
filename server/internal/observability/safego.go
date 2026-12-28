package observability

import (
	"context"
	"fmt"
	"log/slog"
	"runtime/debug"
	"strings"
	"sync"
)

// ErrorRecorderFunc adapts a function to the ErrorRecorder interface.
type ErrorRecorderFunc func(ctx context.Context, rec ServerErrorRecord)

// RecordBackendError invokes f(ctx, rec).
func (f ErrorRecorderFunc) RecordBackendError(ctx context.Context, rec ServerErrorRecord) {
	if f != nil {
		f(ctx, rec)
	}
}

var (
	defaultErrorRecorderMu sync.RWMutex
	defaultErrorRecorder   ErrorRecorder
)

// SetDefaultErrorRecorder registers the process-wide default ErrorRecorder used by
// SafeGroup and background helpers that do not hold an explicit per-instance recorder.
// Passing nil clears the default recorder.
func SetDefaultErrorRecorder(recorder ErrorRecorder) {
	defaultErrorRecorderMu.Lock()
	defaultErrorRecorder = recorder
	defaultErrorRecorderMu.Unlock()
}

// DefaultErrorRecorder returns the currently registered process-wide ErrorRecorder, or nil.
func DefaultErrorRecorder() ErrorRecorder {
	defaultErrorRecorderMu.RLock()
	rec := defaultErrorRecorder
	defaultErrorRecorderMu.RUnlock()
	return rec
}

// RecordRecoveredPanic logs a recovered panic at ERROR level with a redacted stack trace
// and persists a GoroutinePanic record to recorder when non-nil.
// Callers in resident loops or async goroutines can invoke this from a defer recover()
// block to guarantee uniform panic observability without terminating the process.
func RecordRecoveredPanic(ctx context.Context, name string, recorder ErrorRecorder, r any, extraAttrs ...slog.Attr) {
	if r == nil {
		return
	}
	if ctx == nil {
		ctx = context.Background()
	}
	goroutineName := strings.TrimSpace(name)
	if goroutineName == "" {
		goroutineName = "background"
	}

	panicMsg := RedactString(fmt.Sprintf("%v", r), DefaultMaxMsgBytes)
	stack := RedactStack(debug.Stack(), DefaultMaxStackByte)
	reqID := RequestIDFromContext(ctx)

	attrs := make([]slog.Attr, 0, 3+len(extraAttrs))
	attrs = append(attrs,
		slog.String("goroutine", goroutineName),
		slog.String("panic", panicMsg),
		slog.String("stack", stack),
	)
	attrs = append(attrs, extraAttrs...)
	slog.Default().LogAttrs(ctx, slog.LevelError, "goroutine_panic_recovered", attrs...)

	if recorder != nil {
		meta := map[string]any{
			"goroutine": goroutineName,
		}
		for _, a := range extraAttrs {
			if strings.TrimSpace(a.Key) != "" {
				meta[a.Key] = a.Value.Any()
			}
		}
		recorder.RecordBackendError(ctx, ServerErrorRecord{
			RequestID:      reqID,
			ErrorType:      "GoroutinePanic",
			Message:        panicMsg,
			Stack:          stack,
			Route:          "goroutine/" + goroutineName,
			Role:           "system",
			ReleaseVersion: CurrentReleaseVersion(),
			Metadata:       meta,
		})
	}
}

// SafeGo launches fn in a background goroutine wrapped with panic recovery,
// redacted stack logging via slog, and optional ErrorRecorder persistence.
//
// Any defer statements registered inside fn (such as close(doneCh) or wg.Done())
// execute before SafeGo's outer recover runs, preserving channel/WaitGroup cleanup
// semantics even when fn panics.
//
// Callers running inside the observability persistence pipeline itself (such as
// backendWorker) MUST pass recorder=nil to avoid recursive error recording.
func SafeGo(ctx context.Context, name string, recorder ErrorRecorder, fn func()) {
	if fn == nil {
		return
	}
	if ctx == nil {
		ctx = context.Background()
	}
	goroutineName := strings.TrimSpace(name)
	if goroutineName == "" {
		goroutineName = "background"
	}

	go func() {
		defer func() {
			if r := recover(); r != nil {
				RecordRecoveredPanic(ctx, goroutineName, recorder, r)
			}
		}()

		fn()
	}()
}
