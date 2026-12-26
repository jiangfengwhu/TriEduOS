package ai

import (
	"bytes"
	"context"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/observability"
)

type panicReader struct{}

func (panicReader) Read(_ []byte) (int, error) {
	panic("simulated upstream SSE reader panic with sk-1234567890abcdef")
}

type spyRecorder struct {
	mu      sync.Mutex
	records []observability.ServerErrorRecord
	notify  chan struct{}
}

func (s *spyRecorder) RecordBackendError(_ context.Context, rec observability.ServerErrorRecord) {
	s.mu.Lock()
	s.records = append(s.records, rec)
	s.mu.Unlock()
	if s.notify != nil {
		select {
		case s.notify <- struct{}{}:
		default:
		}
	}
}

func (s *spyRecorder) snapshot() []observability.ServerErrorRecord {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]observability.ServerErrorRecord, len(s.records))
	copy(out, s.records)
	return out
}

func TestConsumeSSEStreamRecoversScannerPanic(t *testing.T) {
	rec := &spyRecorder{notify: make(chan struct{}, 1)}
	prev := observability.DefaultErrorRecorder()
	observability.SetDefaultErrorRecorder(rec)
	t.Cleanup(func() { observability.SetDefaultErrorRecorder(prev) })

	ctx := observability.WithRequestID(context.Background(), "req-ai-sse-panic-1")
	err := consumeSSEStream(ctx, panicReader{}, "test-sse", func(_, _ string) error {
		return nil
	})
	if err != nil {
		t.Fatalf("expected consumeSSEStream to exit cleanly after scanner panic recovery, got: %v", err)
	}

	select {
	case <-rec.notify:
	case <-time.After(2 * time.Second):
		t.Fatal("expected ai_sse_scanner panic to be recorded via DefaultErrorRecorder")
	}
	records := rec.snapshot()
	if len(records) != 1 || records[0].Route != "goroutine/ai_sse_scanner" || records[0].RequestID != "req-ai-sse-panic-1" {
		t.Fatalf("unexpected recorded scanner panic: %+v", records)
	}
	if strings.Contains(records[0].Message, "sk-1234567890abcdef") {
		t.Fatalf("scanner panic record leaked secret: %+v", records[0])
	}
}

func TestExecuteToolCallsBatchOuterPanicRecovery(t *testing.T) {
	var logBuf bytes.Buffer
	observability.InitLogger("production", "info", &logBuf)

	rec := &spyRecorder{}
	prev := observability.DefaultErrorRecorder()
	observability.SetDefaultErrorRecorder(rec)
	t.Cleanup(func() { observability.SetDefaultErrorRecorder(prev) })

	// Calling with a nil executor map / panicking tool executor in parallel batch mode
	// verifies both concurrent semaphore release and outer/inner panic safety.
	allowed := map[string]ToolDefinition{
		"ok_tool":    {Name: "ok_tool"},
		"panic_tool": {Name: "panic_tool"},
	}
	calls := []ToolCall{
		{ID: "tc_1", Name: "ok_tool", Arguments: map[string]any{}},
		{ID: "tc_2", Name: "panic_tool", Arguments: map[string]any{}},
		{ID: "tc_3", Name: "ok_tool", Arguments: map[string]any{}},
	}
	executor := func(_ context.Context, tc ToolCall, _ int, _ string) (ToolExecutionOutcome, error) {
		if tc.Name == "panic_tool" {
			panic("tool exploded with sk-secret-key-9999999999")
		}
		return ToolExecutionOutcome{Output: `{"ok":true}`}, nil
	}

	results := executeToolCallsBatch(
		observability.WithRequestID(context.Background(), "req-tool-batch-1"),
		calls,
		allowed,
		executor,
		1,
		"sess_1",
		false,
		"sk-secret-key-9999999999",
		2,
	)
	if len(results) != 3 {
		t.Fatalf("expected 3 results, got %d", len(results))
	}
	if results[0].traceStep.Error != "" || results[2].traceStep.Error != "" {
		t.Fatalf("expected ok_tool calls to succeed, got: %+v, %+v", results[0], results[2])
	}
	if results[1].traceStep.Error == "" || !strings.Contains(results[1].toolMsg.Content, "TOOL_EXECUTION_ERROR") {
		t.Fatalf("expected panic_tool to return TOOL_EXECUTION_ERROR, got: %+v", results[1])
	}
	if strings.Contains(results[1].traceStep.Error, "sk-secret-key-9999999999") {
		t.Fatalf("tool panic result leaked secret: %+v", results[1])
	}
}
