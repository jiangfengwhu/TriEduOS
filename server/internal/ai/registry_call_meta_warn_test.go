package ai

import (
	"context"
	"log/slog"
	"sync"
	"testing"

	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
)

type capturedLogRecord struct {
	Level slog.Level
	Msg   string
	Attrs map[string]any
}

type capturingSlogHandler struct {
	mu      sync.Mutex
	records []capturedLogRecord
}

func (h *capturingSlogHandler) Enabled(_ context.Context, _ slog.Level) bool {
	return true
}

func (h *capturingSlogHandler) Handle(_ context.Context, r slog.Record) error {
	attrs := make(map[string]any)
	r.Attrs(func(a slog.Attr) bool {
		attrs[a.Key] = a.Value.Any()
		return true
	})
	h.mu.Lock()
	h.records = append(h.records, capturedLogRecord{
		Level: r.Level,
		Msg:   r.Message,
		Attrs: attrs,
	})
	h.mu.Unlock()
	return nil
}

func (h *capturingSlogHandler) WithAttrs(_ []slog.Attr) slog.Handler { return h }
func (h *capturingSlogHandler) WithGroup(_ string) slog.Handler      { return h }

func (h *capturingSlogHandler) countMissingMetaWarnings() int {
	h.mu.Lock()
	defer h.mu.Unlock()
	n := 0
	for _, rec := range h.records {
		if rec.Level == slog.LevelWarn && rec.Msg == "ai_call_meta_missing" {
			n++
		}
	}
	return n
}

func (h *capturingSlogHandler) reset() {
	h.mu.Lock()
	h.records = nil
	h.mu.Unlock()
}

func TestRegistry_WarnMissingCallMeta(t *testing.T) {
	capHandler := &capturingSlogHandler{}
	prevLogger := slog.Default()
	slog.SetDefault(slog.New(capHandler))
	t.Cleanup(func() {
		slog.SetDefault(prevLogger)
	})

	reg := NewRegistry(config.AIConfig{DefaultProvider: "mock"}, nil)
	req := ChatRequest{
		Provider: ProviderMock,
		Role:     "teacher",
		Messages: []Message{{Role: "user", Content: "你好"}},
	}

	// 1. 缺失 CallMeta 时输出 ai_call_meta_missing 告警，但不阻断调用
	resp, err := reg.Chat(context.Background(), req)
	if err != nil || resp.Reply == "" {
		t.Fatalf("expected non-blocking mock Chat response, err=%v reply=%q", err, resp.Reply)
	}
	if capHandler.countMissingMetaWarnings() == 0 {
		t.Fatalf("expected ai_call_meta_missing warning when CallMeta is empty")
	}

	// 2. ChatStream 缺失 SchoolID 时同样输出告警
	capHandler.reset()
	ctxMissingSchool := WithCallMeta(context.Background(), CallMeta{Endpoint: "teacher.report_card.ai_draft"})
	if _, err := reg.ChatStream(ctxMissingSchool, req, nil); err != nil {
		t.Fatalf("ChatStream failed: %v", err)
	}
	if capHandler.countMissingMetaWarnings() == 0 {
		t.Fatalf("expected ai_call_meta_missing warning when SchoolID is missing")
	}

	// 3. 携带完整 Endpoint 与 SchoolID 时不触发告警
	capHandler.reset()
	ctxComplete := WithCallMeta(context.Background(), CallMeta{
		SchoolID: "sch_01",
		UserID:   "usr_01",
		Role:     "teacher",
		Endpoint: "teacher.report_card.ai_draft",
	})
	if _, err := reg.Chat(ctxComplete, req); err != nil {
		t.Fatalf("Chat with complete CallMeta failed: %v", err)
	}
	if n := capHandler.countMissingMetaWarnings(); n != 0 {
		t.Fatalf("expected 0 ai_call_meta_missing warnings with complete CallMeta, got %d", n)
	}

	// 4. ai.test 连接测试豁免（无 SchoolID 也不告警）
	capHandler.reset()
	ctxTest := WithCallMeta(context.Background(), CallMeta{Endpoint: "ai.test"})
	_ = reg.TestConnection(ctxTest, TestConnectionRequest{Provider: "mock"})
	if n := capHandler.countMissingMetaWarnings(); n != 0 {
		t.Fatalf("expected 0 ai_call_meta_missing warnings for ai.test, got %d", n)
	}
}
