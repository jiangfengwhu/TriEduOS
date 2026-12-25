package ai

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
)

func TestRegistryUsageHookAcrossAllEntryPoints(t *testing.T) {
	// Mock OpenAI-compatible server with 1 tool call + 1 final answer
	var toolStepCalls atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		n := toolStepCalls.Add(1)
		w.Header().Set("Content-Type", "application/json")
		if n == 1 {
			_, _ = w.Write([]byte(`{
				"choices": [{
					"message": {
						"role": "assistant",
						"content": "",
						"tool_calls": [{
							"id": "call_1",
							"type": "function",
							"function": {"name": "get_score", "arguments": "{\"student\":\"xiaoming\"}"}
						}]
					},
					"finish_reason": "tool_calls"
				}],
				"usage": {"prompt_tokens": 30, "completion_tokens": 10, "total_tokens": 40}
			}`))
			return
		}
		_, _ = w.Write([]byte(`{
			"choices": [{
				"message": {
					"role": "assistant",
					"content": "小明的成绩是 95 分。"
				},
				"finish_reason": "stop"
			}],
			"usage": {"prompt_tokens": 50, "completion_tokens": 20, "total_tokens": 70}
		}`))
	}))
	defer srv.Close()

	var mu sync.Mutex
	var events []UsageEvent

	reg := NewRegistryWithOptions(config.AIConfig{
		DefaultProvider: "mock",
		OpenAIBaseURL:   srv.URL,
		OpenAIModel:     "gpt-test",
	}, srv.Client(), RegistryOptions{
		UsageHook: func(_ context.Context, ev UsageEvent) {
			mu.Lock()
			events = append(events, ev)
			mu.Unlock()
		},
	})

	ctx := WithCallMeta(context.Background(), CallMeta{
		SchoolID: "sch_test_01",
		UserID:   "usr_teacher_01",
		Role:     "teacher",
		Endpoint: "ai.chat",
		Locale:   "zh-CN",
	})

	// 1. Chat (mock)
	res, err := reg.Chat(ctx, ChatRequest{
		Provider: ProviderMock,
		Messages: []Message{{Role: "user", Content: "你好，请介绍一下勾股定理"}},
	})
	if err != nil {
		t.Fatalf("Chat failed: %v", err)
	}
	if res.Usage.TotalTokens <= 0 {
		t.Fatalf("expected positive total tokens, got %+v", res.Usage)
	}

	// 2. ChatStream (mock)
	streamCtx := WithCallMeta(ctx, CallMeta{Endpoint: "ai.chat.stream"})
	streamRes, err := reg.ChatStream(streamCtx, ChatRequest{
		Provider: ProviderMock,
		Messages: []Message{{Role: "user", Content: "请流式讲解二次函数"}},
	}, func(_ string, _ StreamDeltaMeta) {})
	if err != nil {
		t.Fatalf("ChatStream failed: %v", err)
	}
	if streamRes.Usage.TotalTokens <= 0 {
		t.Fatalf("expected positive stream tokens, got %+v", streamRes.Usage)
	}

	// 3. TestConnection (mock)
	testCtx := WithCallMeta(ctx, CallMeta{Endpoint: "ai.test"})
	testRes := reg.TestConnection(testCtx, TestConnectionRequest{Provider: string(ProviderMock)})
	if !testRes.OK {
		t.Fatalf("expected TestConnection OK=true, got %+v", testRes)
	}

	// 4. ChatWithToolsStream (OpenAI server with BYOK apiKey)
	agentCtx := WithCallMeta(context.Background(), CallMeta{
		SchoolID:   "sch_test_01",
		UserID:     "usr_teacher_01",
		Role:       "teacher",
		Endpoint:   "agent.run",
		AgentRunID: "run_agent_001",
	})
	toolRes, err := reg.ChatWithToolsStream(agentCtx, ChatRequest{
		Provider: ProviderOpenAI,
		APIKey:   "sk-byok-secret-123456",
		Model:    "gpt-test",
		Messages: []Message{{Role: "user", Content: "查一下小明成绩"}},
		Tools: []ToolDefinition{{
			Name:        "get_score",
			Description: "query student score",
			Parameters:  ToolParameterSchema{Type: "object"},
		}},
	}, func(_ context.Context, _ ToolCall, _ int, _ string) (ToolExecutionOutcome, error) {
		return ToolExecutionOutcome{Output: `{"score":95}`}, nil
	}, func(_ string, _ StreamDeltaMeta) {})
	if err != nil {
		t.Fatalf("ChatWithToolsStream failed: %v", err)
	}
	if toolRes.Usage.TotalTokens != 110 {
		t.Fatalf("expected accumulated tool run total tokens 110, got %d", toolRes.Usage.TotalTokens)
	}
	if toolRes.Usage.LLMCallsCount != 2 {
		t.Fatalf("expected LLMCallsCount=2, got %d", toolRes.Usage.LLMCallsCount)
	}

	mu.Lock()
	defer mu.Unlock()
	if len(events) != 4 {
		t.Fatalf("expected exactly 4 UsageEvents (chat, stream, test, agent tool stream), got %d: %+v", len(events), events)
	}

	if events[0].Endpoint != "ai.chat" || events[0].SchoolID != "sch_test_01" || events[0].KeySource != KeySourceMock {
		t.Fatalf("unexpected chat event: %+v", events[0])
	}
	if events[1].Endpoint != "ai.chat.stream" || events[1].Role != "teacher" {
		t.Fatalf("unexpected stream event: %+v", events[1])
	}
	if events[2].Endpoint != "ai.test" || events[2].Status != "success" {
		t.Fatalf("unexpected test event: %+v", events[2])
	}
	if events[3].Endpoint != "agent.run" || events[3].AgentRunID != "run_agent_001" ||
		events[3].KeySource != KeySourceBYOK || events[3].TotalTokens != 110 || events[3].LLMCallsCount != 2 {
		t.Fatalf("unexpected agent tool event: %+v", events[3])
	}
}

func TestOpenAIStreamOptionsIncludeUsageAndHTTP400Downgrade(t *testing.T) {
	t.Run("include_usage returns accurate usage", func(t *testing.T) {
		var sawIncludeUsage bool
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			raw, _ := io.ReadAll(r.Body)
			var payload map[string]any
			if err := json.Unmarshal(raw, &payload); err == nil {
				if so, ok := payload["stream_options"].(map[string]any); ok {
					if v, ok := so["include_usage"].(bool); ok && v {
						sawIncludeUsage = true
					}
				}
			}
			w.Header().Set("Content-Type", "text/event-stream")
			flusher, _ := w.(http.Flusher)
			time.Sleep(15 * time.Millisecond)
			_, _ = fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"你好\"}}]}\n\n")
			if flusher != nil {
				flusher.Flush()
			}
			_, _ = fmt.Fprint(w, "data: {\"choices\":[],\"usage\":{\"prompt_tokens\":25,\"completion_tokens\":15,\"total_tokens\":40}}\n\n")
			_, _ = fmt.Fprint(w, "data: [DONE]\n\n")
		}))
		defer srv.Close()

		var captured UsageEvent
		reg := NewRegistryWithOptions(config.AIConfig{
			DefaultProvider: "openai",
			OpenAIBaseURL:   srv.URL,
			OpenAIAPIKey:    "sk-platform-key",
			OpenAIModel:     "gpt-4o-mini",
		}, srv.Client(), RegistryOptions{
			UsageHook: func(_ context.Context, ev UsageEvent) { captured = ev },
		})

		var buf strings.Builder
		res, err := reg.ChatStream(context.Background(), ChatRequest{
			Provider: ProviderOpenAI,
			Model:    "gpt-4o-mini",
			Messages: []Message{{Role: "user", Content: "hi"}},
		}, func(delta string, _ StreamDeltaMeta) {
			buf.WriteString(delta)
		})
		if err != nil {
			t.Fatalf("ChatStream failed: %v", err)
		}
		if !sawIncludeUsage {
			t.Fatalf("expected request payload to include stream_options.include_usage=true")
		}
		if buf.String() != "你好" {
			t.Fatalf("unexpected streamed content: %q", buf.String())
		}
		if res.Usage.IsEstimated || captured.IsEstimated {
			t.Fatalf("expected IsEstimated=false when upstream returned usage, got res=%v ev=%v", res.Usage.IsEstimated, captured.IsEstimated)
		}
		if res.Usage.PromptTokens != 25 || res.Usage.CompletionTokens != 15 || res.Usage.TotalTokens != 40 {
			t.Fatalf("unexpected usage metrics: %+v", res.Usage)
		}
		if res.Usage.TTFTMs <= 0 || captured.TTFTMs <= 0 {
			t.Fatalf("expected positive TTFTMs, got res=%d ev=%d", res.Usage.TTFTMs, captured.TTFTMs)
		}
		if captured.KeySource != KeySourcePlatform {
			t.Fatalf("expected KeySource=platform when using server default key, got %q", captured.KeySource)
		}
	})

	t.Run("HTTP 400 on stream_options automatically downgrades and marks is_estimated", func(t *testing.T) {
		var attempts atomic.Int32
		var secondHadStreamOptions bool
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			n := attempts.Add(1)
			raw, _ := io.ReadAll(r.Body)
			var payload map[string]any
			_ = json.Unmarshal(raw, &payload)
			_, hasStreamOpts := payload["stream_options"]

			if n == 1 {
				if !hasStreamOpts {
					t.Errorf("expected first attempt to include stream_options")
				}
				w.WriteHeader(http.StatusBadRequest)
				_, _ = w.Write([]byte(`{"error":{"message":"unknown field stream_options"}}`))
				return
			}
			secondHadStreamOptions = hasStreamOpts
			w.Header().Set("Content-Type", "text/event-stream")
			time.Sleep(15 * time.Millisecond)
			_, _ = fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"降级成功\"}}]}\n\n")
			_, _ = fmt.Fprint(w, "data: [DONE]\n\n")
		}))
		defer srv.Close()

		var captured UsageEvent
		reg := NewRegistryWithOptions(config.AIConfig{
			DefaultProvider: "openai",
			OpenAIBaseURL:   srv.URL,
			OpenAIAPIKey:    "sk-test-downgrade",
			OpenAIModel:     "legacy-model",
		}, srv.Client(), RegistryOptions{
			UsageHook: func(_ context.Context, ev UsageEvent) { captured = ev },
		})

		var buf strings.Builder
		res, err := reg.ChatStream(context.Background(), ChatRequest{
			Provider: ProviderOpenAI,
			Model:    "legacy-model",
			Messages: []Message{{Role: "user", Content: "测试降级"}},
		}, func(delta string, _ StreamDeltaMeta) {
			buf.WriteString(delta)
		})
		if err != nil {
			t.Fatalf("ChatStream should have succeeded after downgrade: %v", err)
		}
		if attempts.Load() != 2 {
			t.Fatalf("expected 2 HTTP attempts (initial + downgrade retry), got %d", attempts.Load())
		}
		if secondHadStreamOptions {
			t.Fatalf("expected retry request to omit stream_options")
		}
		if buf.String() != "降级成功" {
			t.Fatalf("unexpected content after downgrade: %q", buf.String())
		}
		if !res.Usage.IsEstimated || !captured.IsEstimated {
			t.Fatalf("expected IsEstimated=true after downgrade without usage chunk, got res=%v ev=%v", res.Usage.IsEstimated, captured.IsEstimated)
		}
		if res.Usage.TTFTMs <= 0 || captured.TTFTMs <= 0 {
			t.Fatalf("expected positive TTFTMs after downgrade, got res=%d ev=%d", res.Usage.TTFTMs, captured.TTFTMs)
		}
		if res.Usage.TotalTokens <= 0 {
			t.Fatalf("expected estimated positive tokens, got %+v", res.Usage)
		}
	})
}

func TestStreamingTTFTCollectedAcrossAnthropicAndGeminiAndMock(t *testing.T) {
	// 1. Anthropic SSE
	anthropicSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		time.Sleep(15 * time.Millisecond)
		_, _ = fmt.Fprint(w, "data: {\"type\":\"message_start\",\"message\":{\"usage\":{\"input_tokens\":12}}}\n\n")
		_, _ = fmt.Fprint(w, "data: {\"type\":\"content_block_delta\",\"delta\":{\"type\":\"text_delta\",\"text\":\"Claude回复\"}}\n\n")
		_, _ = fmt.Fprint(w, "data: {\"type\":\"message_delta\",\"usage\":{\"output_tokens\":8}}\n\n")
	}))
	defer anthropicSrv.Close()

	// 2. Gemini SSE
	geminiSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		time.Sleep(15 * time.Millisecond)
		_, _ = fmt.Fprint(w, "data: {\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"Gemini回复\"}]}}],\"usageMetadata\":{\"promptTokenCount\":14,\"candidatesTokenCount\":9,\"totalTokenCount\":23}}\n\n")
	}))
	defer geminiSrv.Close()

	reg := NewRegistry(config.AIConfig{
		DefaultProvider:  "mock",
		AnthropicBaseURL: anthropicSrv.URL,
		AnthropicAPIKey:  "sk-ant-test",
		AnthropicModel:   "claude-test",
		GeminiBaseURL:    geminiSrv.URL,
		GeminiAPIKey:     "AIza-test-key",
		GeminiModel:      "gemini-test",
	}, anthropicSrv.Client())

	anthRes, err := reg.ChatStream(context.Background(), ChatRequest{
		Provider:      ProviderAnthropic,
		AllowFallback: BoolPtr(false),
		Messages:      []Message{{Role: "user", Content: "hi"}},
	}, func(string, StreamDeltaMeta) {})
	if err != nil {
		t.Fatalf("Anthropic stream failed: %v", err)
	}
	if anthRes.Usage.TTFTMs <= 0 {
		t.Fatalf("expected Anthropic TTFTMs > 0, got %d (provider=%s fallback=%v)", anthRes.Usage.TTFTMs, anthRes.Provider, anthRes.UsedFallback)
	}

	gemRes, err := reg.ChatStream(context.Background(), ChatRequest{
		Provider:      ProviderGemini,
		AllowFallback: BoolPtr(false),
		Messages:      []Message{{Role: "user", Content: "hi"}},
	}, func(string, StreamDeltaMeta) {})
	if err != nil {
		t.Fatalf("Gemini stream failed: %v", err)
	}
	if gemRes.Usage.TTFTMs <= 0 {
		t.Fatalf("expected Gemini TTFTMs > 0, got %d", gemRes.Usage.TTFTMs)
	}

	mockRes, err := reg.ChatStream(context.Background(), ChatRequest{
		Provider: ProviderMock,
		Messages: []Message{{Role: "user", Content: "hi"}},
	}, func(string, StreamDeltaMeta) {})
	if err != nil {
		t.Fatalf("Mock stream failed: %v", err)
	}
	if mockRes.Usage.TTFTMs < 0 {
		t.Fatalf("expected non-negative Mock TTFTMs, got %d", mockRes.Usage.TTFTMs)
	}
}

func TestUsageEventSanitizesAPIKeyOnError(t *testing.T) {
	secretKey := "sk-super-secret-leak-987654321"
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusUnauthorized)
		_, _ = fmt.Fprintf(w, `{"error":{"message":"invalid api key: %s"}}`, secretKey)
	}))
	defer srv.Close()

	var captured UsageEvent
	reg := NewRegistryWithOptions(config.AIConfig{
		DefaultProvider: "openai",
		OpenAIBaseURL:   srv.URL,
		OpenAIModel:     "gpt-4o",
	}, srv.Client(), RegistryOptions{
		UsageHook: func(_ context.Context, ev UsageEvent) { captured = ev },
	})

	testRes := reg.TestConnection(context.Background(), TestConnectionRequest{
		Provider: string(ProviderOpenAI),
		APIKey:   secretKey,
		Model:    "gpt-4o",
	})
	if testRes.OK {
		t.Fatalf("expected TestConnection to fail on 401")
	}
	if strings.Contains(testRes.Message, secretKey) {
		t.Fatalf("returned result leaked secret API key: %s", testRes.Message)
	}
	if strings.Contains(captured.ErrorMessage, secretKey) {
		t.Fatalf("UsageEvent.ErrorMessage leaked secret API key: %s", captured.ErrorMessage)
	}
	if captured.Status != "error" || captured.ErrorCode != "UPSTREAM_AUTH_ERROR" {
		t.Fatalf("unexpected error event metadata: status=%q code=%q", captured.Status, captured.ErrorCode)
	}
}
