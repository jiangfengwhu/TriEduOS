package ai

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"

	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
)

func TestAnthropicPromptCaching_TotalTokensAndNoDoubleBilling(t *testing.T) {
	// claude-3-5-sonnet: input=$3.00/1M, cache_read=$0.30/1M, cache_create=$3.75/1M, output=$15.00/1M
	// 100k uncached ($0.30) + 1,000k cache_read ($0.30) + 200k cache_create ($0.75) + 100k output ($1.50)
	// = $2.85 = 2_850_000 micros; TotalTokens = 100_000 + 200_000 + 1_000_000 + 100_000 = 1_400_000
	const (
		wantInput       = 100_000
		wantCacheCreate = 200_000
		wantCacheRead   = 1_000_000
		wantOutput      = 100_000
		wantTotal       = wantInput + wantCacheCreate + wantCacheRead + wantOutput
		wantCostMicros  = int64(2_850_000)
	)

	t.Run("non-streaming Chat includes cache creation and read tokens in TotalTokens without double-billing", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			_, _ = fmt.Fprintf(w, `{
				"id": "msg_cache_nonstream",
				"type": "message",
				"role": "assistant",
				"content": [{"type": "text", "text": "已基于缓存上下文完成解答。"}],
				"stop_reason": "end_turn",
				"usage": {
					"input_tokens": %d,
					"cache_creation_input_tokens": %d,
					"cache_read_input_tokens": %d,
					"output_tokens": %d
				}
			}`, wantInput, wantCacheCreate, wantCacheRead, wantOutput)
		}))
		defer srv.Close()

		var captured UsageEvent
		reg := NewRegistryWithOptions(config.AIConfig{
			DefaultProvider:  "anthropic",
			AnthropicBaseURL: srv.URL,
			AnthropicAPIKey:  "sk-ant-test-key",
			AnthropicModel:   "claude-3-5-sonnet-20241022",
		}, srv.Client(), RegistryOptions{
			UsageHook: func(_ context.Context, ev UsageEvent) { captured = ev },
		})

		res, err := reg.Chat(context.Background(), ChatRequest{
			Provider:      ProviderAnthropic,
			Model:         "claude-3-5-sonnet-20241022",
			AllowFallback: new(false),
			Messages:      []Message{{Role: "user", Content: "请总结错题原因"}},
		})
		if err != nil {
			t.Fatalf("Anthropic Chat failed: %v", err)
		}
		if res.Usage.PromptTokens != wantInput || res.Usage.CompletionTokens != wantOutput {
			t.Fatalf("unexpected prompt/completion tokens: %+v", res.Usage)
		}
		if res.Usage.CachedTokens != wantCacheRead || res.Usage.CacheCreationTokens != wantCacheCreate {
			t.Fatalf("unexpected cache tokens: %+v", res.Usage)
		}
		if res.Usage.TotalTokens != wantTotal || captured.TotalTokens != wantTotal {
			t.Fatalf("expected TotalTokens=%d (including cache read/create), got resp=%d ev=%d", wantTotal, res.Usage.TotalTokens, captured.TotalTokens)
		}
		if res.Usage.EstimatedCostMicros != wantCostMicros || captured.EstimatedCostMicros != wantCostMicros {
			t.Fatalf("expected discounted cache cost %d micros (no double-billing), got resp=%d ev=%d", wantCostMicros, res.Usage.EstimatedCostMicros, captured.EstimatedCostMicros)
		}
	})

	t.Run("streaming ChatStream includes cache creation and read tokens in TotalTokens without double-billing", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "text/event-stream")
			_, _ = fmt.Fprintf(w, "event: message_start\ndata: {\"type\":\"message_start\",\"message\":{\"usage\":{\"input_tokens\":%d,\"cache_creation_input_tokens\":%d,\"cache_read_input_tokens\":%d}}}\n\n", wantInput, wantCacheCreate, wantCacheRead)
			_, _ = fmt.Fprint(w, "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"text_delta\",\"text\":\"流式缓存响应\"}}\n\n")
			_, _ = fmt.Fprintf(w, "event: message_delta\ndata: {\"type\":\"message_delta\",\"delta\":{\"stop_reason\":\"end_turn\"},\"usage\":{\"output_tokens\":%d}}\n\n", wantOutput)
			_, _ = fmt.Fprint(w, "event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n")
		}))
		defer srv.Close()

		var captured UsageEvent
		reg := NewRegistryWithOptions(config.AIConfig{
			DefaultProvider:  "anthropic",
			AnthropicBaseURL: srv.URL,
			AnthropicAPIKey:  "sk-ant-test-key",
			AnthropicModel:   "claude-3-5-sonnet-20241022",
		}, srv.Client(), RegistryOptions{
			UsageHook: func(_ context.Context, ev UsageEvent) { captured = ev },
		})

		res, err := reg.ChatStream(context.Background(), ChatRequest{
			Provider:      ProviderAnthropic,
			Model:         "claude-3-5-sonnet-20241022",
			AllowFallback: new(false),
			Messages:      []Message{{Role: "user", Content: "流式总结"}},
		}, func(string, StreamDeltaMeta) {})
		if err != nil {
			t.Fatalf("Anthropic ChatStream failed: %v", err)
		}
		if res.Usage.TotalTokens != wantTotal || captured.TotalTokens != wantTotal {
			t.Fatalf("expected stream TotalTokens=%d, got resp=%d ev=%d", wantTotal, res.Usage.TotalTokens, captured.TotalTokens)
		}
		if res.Usage.EstimatedCostMicros != wantCostMicros || captured.EstimatedCostMicros != wantCostMicros {
			t.Fatalf("expected stream cost %d micros, got resp=%d ev=%d", wantCostMicros, res.Usage.EstimatedCostMicros, captured.EstimatedCostMicros)
		}
	})
}

func TestStreamToolCallInterruption_PartialCompletionTokensAcrossThreeProviders(t *testing.T) {
	t.Run("OpenAI partial tool call stream preserves CompletionTokens > 0", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "text/event-stream")
			_, _ = fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"id\":\"call_oai_1\",\"function\":{\"name\":\"query_grade\",\"arguments\":\"{\\\"student\\\":\\\"张\"}}]}}]}\n\n")
			_, _ = fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"function\":{\"arguments\":\"三\\\",\\\"subject\\\":\\\"math\"}}]}}]}\n\n")
			_, _ = fmt.Fprint(w, "data: {\"error\":{\"message\":\"upstream connection reset\"}}\n\n")
		}))
		defer srv.Close()

		p := NewOpenAIProvider(config.AIConfig{
			OpenAIBaseURL: srv.URL,
			OpenAIAPIKey:  "sk-oai-test",
			OpenAIModel:   "gpt-4o-mini",
		}, srv.Client())

		partial, err := p.ChatStream(context.Background(), ChatRequest{
			Model:    "gpt-4o-mini",
			Messages: []Message{{Role: "user", Content: "查询张三数学成绩"}},
		}, nil)
		if err == nil {
			t.Fatalf("expected stream error on OpenAI interruption")
		}
		if partial.CompletionTokens <= 0 {
			t.Fatalf("expected OpenAI partial CompletionTokens > 0, got %+v", partial)
		}
		if len(partial.ToolCalls) != 1 || partial.ToolCalls[0].Name != "query_grade" || !strings.Contains(partial.ToolCalls[0].RawArguments, "张三") {
			t.Fatalf("expected accumulated partial tool call, got %+v", partial.ToolCalls)
		}
	})

	t.Run("Anthropic partial tool call stream preserves CompletionTokens > 0 and cache tokens", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "text/event-stream")
			_, _ = fmt.Fprint(w, "event: message_start\ndata: {\"type\":\"message_start\",\"message\":{\"usage\":{\"input_tokens\":80,\"cache_read_input_tokens\":500,\"cache_creation_input_tokens\":100}}}\n\n")
			_, _ = fmt.Fprint(w, "event: content_block_start\ndata: {\"type\":\"content_block_start\",\"index\":0,\"content_block\":{\"type\":\"tool_use\",\"id\":\"toolu_1\",\"name\":\"query_grade\"}}\n\n")
			_, _ = fmt.Fprint(w, "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"input_json_delta\",\"partial_json\":\"{\\\"student\\\":\\\"李四\\\",\\\"subject\\\":\\\"phys\"}}\n\n")
			_, _ = fmt.Fprint(w, "event: error\ndata: {\"type\":\"error\",\"error\":{\"type\":\"overloaded_error\",\"message\":\"stream interrupted\"}}\n\n")
		}))
		defer srv.Close()

		p := NewAnthropicProvider(config.AIConfig{
			AnthropicBaseURL: srv.URL,
			AnthropicAPIKey:  "sk-ant-test",
			AnthropicModel:   "claude-3-5-sonnet-20241022",
		}, srv.Client())

		partial, err := p.ChatStream(context.Background(), ChatRequest{
			Model:    "claude-3-5-sonnet-20241022",
			Messages: []Message{{Role: "user", Content: "查询李四物理成绩"}},
		}, nil)
		if err == nil {
			t.Fatalf("expected stream error on Anthropic interruption")
		}
		if partial.CompletionTokens <= 0 {
			t.Fatalf("expected Anthropic partial CompletionTokens > 0, got %+v", partial)
		}
		if partial.TotalTokens != 80+500+100+partial.CompletionTokens {
			t.Fatalf("expected Anthropic partial TotalTokens to include input+cache+estimatedCompletion (%d), got %d", 80+500+100+partial.CompletionTokens, partial.TotalTokens)
		}
		if len(partial.ToolCalls) != 1 || partial.ToolCalls[0].Name != "query_grade" || !strings.Contains(partial.ToolCalls[0].RawArguments, "李四") {
			t.Fatalf("expected accumulated Anthropic partial tool call, got %+v", partial.ToolCalls)
		}
	})

	t.Run("Gemini partial tool call stream preserves CompletionTokens > 0", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "text/event-stream")
			_, _ = fmt.Fprint(w, "data: {\"candidates\":[{\"content\":{\"parts\":[{\"functionCall\":{\"name\":\"query_grade\",\"args\":{\"student\":\"王五\",\"subject\":\"english\"}}}]}}],\"usageMetadata\":{\"promptTokenCount\":95}}\n\n")
			_, _ = fmt.Fprint(w, "data: {\"error\":{\"status\":\"UNAVAILABLE\",\"message\":\"stream dropped\"}}\n\n")
		}))
		defer srv.Close()

		p := NewGeminiProvider(config.AIConfig{
			GeminiBaseURL: srv.URL,
			GeminiAPIKey:  "AIza-test",
			GeminiModel:   "gemini-2.5-flash",
		}, srv.Client())

		partial, err := p.ChatStream(context.Background(), ChatRequest{
			Model:    "gemini-2.5-flash",
			Messages: []Message{{Role: "user", Content: "查询王五英语成绩"}},
		}, nil)
		if err == nil {
			t.Fatalf("expected stream error on Gemini interruption")
		}
		if partial.CompletionTokens <= 0 {
			t.Fatalf("expected Gemini partial CompletionTokens > 0, got %+v", partial)
		}
		if len(partial.ToolCalls) != 1 || partial.ToolCalls[0].Name != "query_grade" {
			t.Fatalf("expected accumulated Gemini partial tool call, got %+v", partial.ToolCalls)
		}
	})
}

func TestChatWithToolsStream_RetainsFailedStepPartialUsage(t *testing.T) {
	var stepCalls atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		n := stepCalls.Add(1)
		w.Header().Set("Content-Type", "text/event-stream")
		if n == 1 {
			_, _ = fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"id\":\"call_step_1\",\"function\":{\"name\":\"get_score\",\"arguments\":\"{\\\"student\\\":\\\"xiaoming\\\"}\"}}]},\"finish_reason\":\"tool_calls\"}]}\n\n")
			_, _ = fmt.Fprint(w, "data: {\"choices\":[],\"usage\":{\"prompt_tokens\":120,\"completion_tokens\":30,\"total_tokens\":150}}\n\n")
			_, _ = fmt.Fprint(w, "data: [DONE]\n\n")
			return
		}
		// Step 2 streams partial tool call args and then fails mid-stream
		_, _ = fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"id\":\"call_step_2\",\"function\":{\"name\":\"get_attendance\",\"arguments\":\"{\\\"student\\\":\\\"xiaoming\\\",\\\"month\\\":\\\"2026-12\"}}]}}]}\n\n")
		_, _ = fmt.Fprint(w, "data: {\"error\":{\"message\":\"upstream stream aborted\"}}\n\n")
	}))
	defer srv.Close()

	var mu sync.Mutex
	var events []UsageEvent

	reg := NewRegistryWithOptions(config.AIConfig{
		DefaultProvider: "openai",
		OpenAIBaseURL:   srv.URL,
		OpenAIAPIKey:    "sk-platform-test",
		OpenAIModel:     "gpt-4o-mini",
	}, srv.Client(), RegistryOptions{
		UsageHook: func(_ context.Context, ev UsageEvent) {
			mu.Lock()
			events = append(events, ev)
			mu.Unlock()
		},
	})

	partialResp, err := reg.ChatWithToolsStream(context.Background(), ChatRequest{
		Provider: ProviderOpenAI,
		Model:    "gpt-4o-mini",
		Messages: []Message{{Role: "user", Content: "查询小明成绩并核对考勤情况"}},
		Tools: []ToolDefinition{
			{Name: "get_score", Description: "score", Parameters: ToolParameterSchema{Type: "object"}},
			{Name: "get_attendance", Description: "attendance", Parameters: ToolParameterSchema{Type: "object"}},
		},
	}, func(_ context.Context, tc ToolCall, _ int, _ string) (ToolExecutionOutcome, error) {
		return ToolExecutionOutcome{Output: `{"score":96}`}, nil
	}, func(string, StreamDeltaMeta) {})

	if err == nil {
		t.Fatalf("expected error when step 2 stream aborts")
	}
	// Step 1 had prompt=120, completion=30, total=150; Step 2 must contribute >0 prompt & >0 completion!
	if partialResp.Usage.LLMCallsCount != 2 {
		t.Fatalf("expected LLMCallsCount=2, got %d", partialResp.Usage.LLMCallsCount)
	}
	if partialResp.Usage.PromptTokens <= 120 {
		t.Fatalf("expected PromptTokens to include step 2 (>120), got %d", partialResp.Usage.PromptTokens)
	}
	if partialResp.Usage.CompletionTokens <= 30 {
		t.Fatalf("expected CompletionTokens to include step 2 partial tool call (>30), got %d", partialResp.Usage.CompletionTokens)
	}
	if partialResp.Usage.TotalTokens <= 150 {
		t.Fatalf("expected TotalTokens > 150, got %d", partialResp.Usage.TotalTokens)
	}

	mu.Lock()
	defer mu.Unlock()
	if len(events) != 1 {
		t.Fatalf("expected 1 UsageEvent, got %d", len(events))
	}
	ev := events[0]
	if ev.Status != "error" {
		t.Fatalf("expected UsageEvent status=error, got %q", ev.Status)
	}
	if ev.PromptTokens != partialResp.Usage.PromptTokens ||
		ev.CompletionTokens != partialResp.Usage.CompletionTokens ||
		ev.TotalTokens != partialResp.Usage.TotalTokens ||
		ev.LLMCallsCount != 2 {
		t.Fatalf("UsageEvent does not match accumulated partial usage: ev=%+v resp=%+v", ev, partialResp.Usage)
	}
}

func TestGeminiProvider_StripsLeadingModelsPrefixInRequestPath(t *testing.T) {
	var paths []string
	var mu sync.Mutex
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		paths = append(paths, r.URL.EscapedPath())
		mu.Unlock()
		if strings.HasSuffix(r.URL.Path, ":streamGenerateContent") {
			w.Header().Set("Content-Type", "text/event-stream")
			_, _ = fmt.Fprint(w, "data: {\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"流式正常\"}]},\"finishReason\":\"STOP\"}],\"usageMetadata\":{\"promptTokenCount\":10,\"candidatesTokenCount\":5,\"totalTokenCount\":15}}\n\n")
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = fmt.Fprint(w, `{"candidates":[{"content":{"parts":[{"text":"非流式正常"}]},"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":10,"candidatesTokenCount":5,"totalTokenCount":15}}`)
	}))
	defer srv.Close()

	p := NewGeminiProvider(config.AIConfig{
		GeminiBaseURL: srv.URL + "/v1beta",
		GeminiAPIKey:  "AIza-test-key",
		GeminiModel:   "models/gemini-2.5-flash",
	}, srv.Client())

	if _, err := p.Chat(context.Background(), ChatRequest{
		Model:    "models/gemini-2.5-flash",
		Messages: []Message{{Role: "user", Content: "hello"}},
	}); err != nil {
		t.Fatalf("Gemini Chat failed: %v", err)
	}

	if _, err := p.ChatStream(context.Background(), ChatRequest{
		Model:    "models/gemini-2.5-flash",
		Messages: []Message{{Role: "user", Content: "hello stream"}},
	}, nil); err != nil {
		t.Fatalf("Gemini ChatStream failed: %v", err)
	}

	mu.Lock()
	defer mu.Unlock()
	if len(paths) != 2 {
		t.Fatalf("expected 2 requests, got %d (%v)", len(paths), paths)
	}
	if paths[0] != "/v1beta/models/gemini-2.5-flash:generateContent" {
		t.Fatalf("unexpected Chat path: got %q, want %q", paths[0], "/v1beta/models/gemini-2.5-flash:generateContent")
	}
	if paths[1] != "/v1beta/models/gemini-2.5-flash:streamGenerateContent" {
		t.Fatalf("unexpected ChatStream path: got %q, want %q", paths[1], "/v1beta/models/gemini-2.5-flash:streamGenerateContent")
	}
}
