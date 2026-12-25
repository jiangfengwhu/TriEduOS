package ai

import (
	"context"
	"testing"
)

type panicReader struct{}

func (panicReader) Read(_ []byte) (int, error) {
	panic("simulated upstream SSE reader panic")
}

func TestConsumeSSEStreamRecoversScannerPanic(t *testing.T) {
	err := consumeSSEStream(context.Background(), panicReader{}, "test-sse", func(_, _ string) error {
		return nil
	})
	if err != nil {
		t.Fatalf("expected consumeSSEStream to exit cleanly after scanner panic recovery, got: %v", err)
	}
}
