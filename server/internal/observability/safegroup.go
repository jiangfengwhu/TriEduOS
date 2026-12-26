package observability

import (
	"context"
	"fmt"
	"log/slog"
	"runtime/debug"
	"strings"
	"sync"

	"golang.org/x/sync/errgroup"
)

// SafeGroup wraps golang.org/x/sync/errgroup.Group with panic recovery,
// redacted stack logging via slog, and ErrorRecorder persistence.
//
// When any goroutine launched via Go or TryGo panics, SafeGroup recovers the panic,
// logs a redacted ERROR record, persists it via the configured ErrorRecorder
// (or DefaultErrorRecorder() when nil), and converts the panic into an error returned
// by Wait() so errgroup's context-cancellation semantics are preserved.
type SafeGroup struct {
	initOnce sync.Once
	g        *errgroup.Group
	ctx      context.Context
	name     string
	recorder ErrorRecorder
}

// SafeGroupWithContext returns a new SafeGroup and an associated Context derived from ctx,
// matching errgroup.WithContext semantics with built-in panic recovery.
func SafeGroupWithContext(ctx context.Context, name string) (*SafeGroup, context.Context) {
	if ctx == nil {
		ctx = context.Background()
	}
	eg, gctx := errgroup.WithContext(ctx)
	return &SafeGroup{
		g:    eg,
		ctx:  gctx,
		name: strings.TrimSpace(name),
	}, gctx
}

// NewSafeGroup returns a new SafeGroup without canceling ctx on subtask errors,
// matching a plain errgroup.Group while preserving ctx (for request_id/slog) and panic recovery.
func NewSafeGroup(ctx context.Context, name string) *SafeGroup {
	if ctx == nil {
		ctx = context.Background()
	}
	return &SafeGroup{
		g:    &errgroup.Group{},
		ctx:  ctx,
		name: strings.TrimSpace(name),
	}
}

func (sg *SafeGroup) ensureGroup() *errgroup.Group {
	sg.initOnce.Do(func() {
		if sg.g == nil {
			sg.g = &errgroup.Group{}
		}
	})
	return sg.g
}

// SetName sets a human-readable group name used in panic logs and error records.
func (sg *SafeGroup) SetName(name string) *SafeGroup {
	if sg == nil {
		return nil
	}
	sg.name = strings.TrimSpace(name)
	return sg
}

// SetRecorder sets an explicit ErrorRecorder for this SafeGroup.
// If unset (nil), SafeGroup falls back to DefaultErrorRecorder().
func (sg *SafeGroup) SetRecorder(recorder ErrorRecorder) *SafeGroup {
	if sg == nil {
		return nil
	}
	sg.recorder = recorder
	return sg
}

// SetLimit limits the number of active goroutines in this group to at most n.
func (sg *SafeGroup) SetLimit(n int) {
	if sg == nil {
		return
	}
	sg.ensureGroup().SetLimit(n)
}

func (sg *SafeGroup) wrap(fn func() error) func() error {
	return func() (err error) {
		defer func() {
			if r := recover(); r != nil {
				ctx := sg.ctx
				if ctx == nil {
					ctx = context.Background()
				}
				groupName := strings.TrimSpace(sg.name)
				if groupName == "" {
					groupName = "safegroup"
				}
				panicMsg := RedactString(fmt.Sprintf("%v", r), DefaultMaxMsgBytes)
				stack := RedactStack(debug.Stack(), DefaultMaxStackByte)
				reqID := RequestIDFromContext(ctx)

				slog.Default().LogAttrs(ctx, slog.LevelError, "safegroup_panic_recovered",
					slog.String("group", groupName),
					slog.String("panic", panicMsg),
					slog.String("stack", stack),
				)

				rec := sg.recorder
				if rec == nil {
					rec = DefaultErrorRecorder()
				}
				if rec != nil {
					rec.RecordBackendError(ctx, ServerErrorRecord{
						RequestID:      reqID,
						ErrorType:      "SafeGroupPanic",
						Message:        panicMsg,
						Stack:          stack,
						Route:          "safegroup/" + groupName,
						Role:           "system",
						ReleaseVersion: CurrentReleaseVersion(),
						Metadata: map[string]any{
							"group": groupName,
						},
					})
				}

				err = fmt.Errorf("safegroup %s panic: %s", groupName, panicMsg)
			}
		}()

		return fn()
	}
}

// Go calls the given function in a new goroutine wrapped with panic recovery.
func (sg *SafeGroup) Go(fn func() error) {
	if sg == nil || fn == nil {
		return
	}
	sg.ensureGroup().Go(sg.wrap(fn))
}

// TryGo calls the given function in a new goroutine only if the number of active
// goroutines in the group is currently below the configured limit.
func (sg *SafeGroup) TryGo(fn func() error) bool {
	if sg == nil || fn == nil {
		return false
	}
	return sg.ensureGroup().TryGo(sg.wrap(fn))
}

// Wait blocks until all function calls from the Go/TryGo methods have returned,
// then returns the first non-nil error (including any recovered panic error).
func (sg *SafeGroup) Wait() error {
	if sg == nil {
		return nil
	}
	return sg.ensureGroup().Wait()
}
