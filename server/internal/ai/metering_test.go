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
		AllowFallback: new(false),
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
		AllowFallback: new(false),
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

func TestEstimatePromptTokens_IncludesSharedImageTokenConstant(t *testing.T) {
	const sampleImg = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
	textOnly := Message{Role: "user", Content: "请帮我讲解这道几何题"}
	withImg := Message{Role: "user", Content: "请帮我讲解这道几何题", ImageDataURL: sampleImg}

	baseTokens := EstimatePromptTokens([]Message{textOnly})
	imgTokens := EstimatePromptTokens([]Message{withImg})
	if imgTokens-baseTokens != EstimatedImageTokens {
		t.Fatalf("expected EstimatePromptTokens to add %d tokens for ImageDataURL, got diff=%d (base=%d img=%d)",
			EstimatedImageTokens, imgTokens-baseTokens, baseTokens, imgTokens)
	}

	budgetBase := estimateSingleMessageTokens(textOnly)
	budgetImg := estimateSingleMessageTokens(withImg)
	if budgetImg-budgetBase != EstimatedImageTokens {
		t.Fatalf("expected estimateSingleMessageTokens to share EstimatedImageTokens (%d), got diff=%d",
			EstimatedImageTokens, budgetImg-budgetBase)
	}
}

func TestStreamingInterruptAndCancelPartialMeteringNoFailover(t *testing.T) {
	type tc struct {
		name           string
		provider       ProviderID
		model          string
		cancelOnDelta  bool
		expectedCode   string
		expectedPrompt int // 0 means estimated (>0)
		handler        func(w http.ResponseWriter, r *http.Request)
	}

	cases := []tc{
		{
			name:          "OpenAI stream canceled by client after partial delta",
			provider:      ProviderOpenAI,
			model:         "gpt-4o-mini",
			cancelOnDelta: true,
			expectedCode:  "CONTEXT_CANCELED",
			handler: func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "text/event-stream")
				flusher, _ := w.(http.Flusher)
				time.Sleep(10 * time.Millisecond)
				_, _ = fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"第一步：先移项整理方程，\"}}]}\n\n")
				if flusher != nil {
					flusher.Flush()
				}
				<-r.Context().Done()
			},
		},
		{
			name:          "OpenAI mid-stream error after partial delta",
			provider:      ProviderOpenAI,
			model:         "gpt-4o-mini",
			cancelOnDelta: false,
			expectedCode:  "AI_UPSTREAM_ERROR",
			handler: func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "text/event-stream")
				flusher, _ := w.(http.Flusher)
				time.Sleep(10 * time.Millisecond)
				_, _ = fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"这是一段中途断开的回复内容\"}}]}\n\n")
				if flusher != nil {
					flusher.Flush()
				}
				_, _ = fmt.Fprint(w, "event: error\ndata: {\"error\":{\"message\":\"upstream stream aborted\"}}\n\n")
			},
		},
		{
			name:           "Anthropic stream canceled after message_start and partial delta",
			provider:       ProviderAnthropic,
			model:          "claude-3-5-sonnet-20241022",
			cancelOnDelta:  true,
			expectedCode:   "CONTEXT_CANCELED",
			expectedPrompt: 88,
			handler: func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "text/event-stream")
				flusher, _ := w.(http.Flusher)
				time.Sleep(10 * time.Millisecond)
				_, _ = fmt.Fprint(w, "data: {\"type\":\"message_start\",\"message\":{\"usage\":{\"input_tokens\":88,\"cache_read_input_tokens\":40,\"cache_creation_input_tokens\":10}}}\n\n")
				_, _ = fmt.Fprint(w, "data: {\"type\":\"content_block_delta\",\"delta\":{\"type\":\"text_delta\",\"text\":\"勾股定理指出直角三角形\"}}\n\n")
				if flusher != nil {
					flusher.Flush()
				}
				<-r.Context().Done()
			},
		},
		{
			name:           "Anthropic mid-stream error preserves input_tokens and partial output",
			provider:       ProviderAnthropic,
			model:          "claude-3-5-sonnet-20241022",
			cancelOnDelta:  false,
			expectedCode:   "AI_UPSTREAM_ERROR",
			expectedPrompt: 64,
			handler: func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "text/event-stream")
				flusher, _ := w.(http.Flusher)
				time.Sleep(10 * time.Millisecond)
				_, _ = fmt.Fprint(w, "data: {\"type\":\"message_start\",\"message\":{\"usage\":{\"input_tokens\":64}}}\n\n")
				_, _ = fmt.Fprint(w, "data: {\"type\":\"content_block_delta\",\"delta\":{\"type\":\"text_delta\",\"text\":\"部分生成的解答内容\"}}\n\n")
				if flusher != nil {
					flusher.Flush()
				}
				_, _ = fmt.Fprint(w, "data: {\"type\":\"error\",\"error\":{\"type\":\"overloaded_error\",\"message\":\"stream interrupted\"}}\n\n")
			},
		},
		{
			name:           "Gemini stream canceled after partial chunk and usageMetadata",
			provider:       ProviderGemini,
			model:          "gemini-2.5-flash",
			cancelOnDelta:  true,
			expectedCode:   "CONTEXT_CANCELED",
			expectedPrompt: 52,
			handler: func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "text/event-stream")
				flusher, _ := w.(http.Flusher)
				time.Sleep(10 * time.Millisecond)
				_, _ = fmt.Fprint(w, "data: {\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"解方程第一步是将常数项移到右边\"}]}}],\"usageMetadata\":{\"promptTokenCount\":52,\"candidatesTokenCount\":0,\"totalTokenCount\":52,\"cachedContentTokenCount\":16,\"thoughtsTokenCount\":12}}\n\n")
				if flusher != nil {
					flusher.Flush()
				}
				<-r.Context().Done()
			},
		},
		{
			name:           "Gemini mid-stream error preserves partial tokens and TTFT",
			provider:       ProviderGemini,
			model:          "gemini-2.5-flash",
			cancelOnDelta:  false,
			expectedCode:   "AI_UPSTREAM_ERROR",
			expectedPrompt: 45,
			handler: func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "text/event-stream")
				flusher, _ := w.(http.Flusher)
				time.Sleep(10 * time.Millisecond)
				_, _ = fmt.Fprint(w, "data: {\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"二次函数顶点坐标公式为\"}]}}],\"usageMetadata\":{\"promptTokenCount\":45,\"candidatesTokenCount\":11,\"totalTokenCount\":56}}\n\n")
				if flusher != nil {
					flusher.Flush()
				}
				_, _ = fmt.Fprint(w, "data: {\"error\":{\"code\":503,\"status\":\"UNAVAILABLE\",\"message\":\"connection reset\"}}\n\n")
			},
		},
	}

	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			var primaryHits atomic.Int32
			primarySrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				primaryHits.Add(1)
				c.handler(w, r)
			}))
			defer primarySrv.Close()

			// Backup server to verify NO cross-provider failover occurs after partial delta / cancel.
			var backupHits atomic.Int32
			backupSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				backupHits.Add(1)
				w.Header().Set("Content-Type", "text/event-stream")
				_, _ = fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"SHOULD_NOT_FAILOVER\"}}]}\n\n")
				_, _ = fmt.Fprint(w, "data: [DONE]\n\n")
			}))
			defer backupSrv.Close()

			cfg := config.AIConfig{
				DefaultProvider:  string(c.provider),
				OpenAIBaseURL:    backupSrv.URL,
				OpenAIAPIKey:     "sk-backup-openai",
				OpenAIModel:      "gpt-4o-mini",
				AnthropicBaseURL: backupSrv.URL,
				AnthropicAPIKey:  "sk-backup-anthropic",
				AnthropicModel:   "claude-3-5-sonnet-20241022",
				GeminiBaseURL:    backupSrv.URL,
				GeminiAPIKey:     "AIza-backup-gemini",
				GeminiModel:      "gemini-2.5-flash",
			}
			switch c.provider {
			case ProviderOpenAI:
				cfg.OpenAIBaseURL = primarySrv.URL
				cfg.OpenAIAPIKey = "sk-primary-openai"
				cfg.OpenAIModel = c.model
			case ProviderAnthropic:
				cfg.AnthropicBaseURL = primarySrv.URL
				cfg.AnthropicAPIKey = "sk-primary-anthropic"
				cfg.AnthropicModel = c.model
			case ProviderGemini:
				cfg.GeminiBaseURL = primarySrv.URL
				cfg.GeminiAPIKey = "AIza-primary-gemini"
				cfg.GeminiModel = c.model
			}

			var captured UsageEvent
			var eventCount atomic.Int32
			reg := NewRegistryWithOptions(cfg, primarySrv.Client(), RegistryOptions{
				RetryPolicy: &RetryPolicy{MaxRetries: 2, BaseBackoff: time.Millisecond, MaxBackoff: 5 * time.Millisecond},
				UsageHook: func(_ context.Context, ev UsageEvent) {
					captured = ev
					eventCount.Add(1)
				},
			})

			ctx, cancel := context.WithCancel(WithCallMeta(context.Background(), CallMeta{
				SchoolID: "sch_stream_test",
				UserID:   "stu_01",
				Role:     "student",
				Endpoint: "ai.chat.stream",
			}))
			defer cancel()

			_, err := reg.ChatStream(ctx, ChatRequest{
				Provider:      c.provider,
				Model:         c.model,
				AllowFallback: new(true),
				Messages:      []Message{{Role: "user", Content: "请详细讲解这道数学题的解题步骤"}},
			}, func(delta string, _ StreamDeltaMeta) {
				if c.cancelOnDelta && delta != "" {
					cancel()
				}
			})
			if err == nil {
				t.Fatalf("expected ChatStream to return error on cancel/interrupt")
			}
			if primaryHits.Load() != 1 {
				t.Fatalf("expected exactly 1 primary attempt (no retry after partial delta), got %d", primaryHits.Load())
			}
			if backupHits.Load() != 0 {
				t.Fatalf("expected 0 backup failover hits after partial delta/cancel, got %d", backupHits.Load())
			}
			if eventCount.Load() != 1 {
				t.Fatalf("expected 1 UsageEvent emitted, got %d", eventCount.Load())
			}
			if captured.Status != "error" || captured.ErrorCode != c.expectedCode {
				t.Fatalf("expected status=error code=%q, got status=%q code=%q", c.expectedCode, captured.Status, captured.ErrorCode)
			}
			if captured.PromptTokens <= 0 || captured.CompletionTokens <= 0 || captured.TotalTokens <= 0 {
				t.Fatalf("expected positive partial tokens, got prompt=%d completion=%d total=%d",
					captured.PromptTokens, captured.CompletionTokens, captured.TotalTokens)
			}
			if c.expectedPrompt > 0 && captured.PromptTokens != c.expectedPrompt {
				t.Fatalf("expected upstream prompt tokens %d, got %d", c.expectedPrompt, captured.PromptTokens)
			}
			if captured.TTFTMs <= 0 {
				t.Fatalf("expected positive TTFTMs on partial stream, got %d", captured.TTFTMs)
			}
			if captured.KeySource != KeySourcePlatform {
				t.Fatalf("expected KeySource=platform so daily quota ledger counts it, got %q", captured.KeySource)
			}
		})
	}
}

func TestCacheAndReasoningTokenDetailsAcrossAllThreeProviders(t *testing.T) {
	// 1. OpenAI (non-stream + stream)
	openaiSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		if strings.Contains(string(raw), `"stream":true`) {
			w.Header().Set("Content-Type", "text/event-stream")
			_, _ = fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"OpenAI流式\"}}]}\n\n")
			_, _ = fmt.Fprint(w, "data: {\"choices\":[],\"usage\":{\"prompt_tokens\":1000,\"completion_tokens\":400,\"total_tokens\":1400,\"prompt_tokens_details\":{\"cached_tokens\":600},\"completion_tokens_details\":{\"reasoning_tokens\":150}}}\n\n")
			_, _ = fmt.Fprint(w, "data: [DONE]\n\n")
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{
			"choices": [{"finish_reason": "stop", "message": {"role": "assistant", "content": "OpenAI非流式"}}],
			"usage": {
				"prompt_tokens": 1000,
				"completion_tokens": 400,
				"total_tokens": 1400,
				"prompt_tokens_details": {"cached_tokens": 600},
				"completion_tokens_details": {"reasoning_tokens": 150}
			}
		}`))
	}))
	defer openaiSrv.Close()

	// 2. Anthropic (non-stream + stream)
	anthropicSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		if strings.Contains(string(raw), `"stream":true`) {
			w.Header().Set("Content-Type", "text/event-stream")
			_, _ = fmt.Fprint(w, "data: {\"type\":\"message_start\",\"message\":{\"usage\":{\"input_tokens\":200,\"cache_read_input_tokens\":500,\"cache_creation_input_tokens\":100}}}\n\n")
			_, _ = fmt.Fprint(w, "data: {\"type\":\"content_block_delta\",\"delta\":{\"type\":\"text_delta\",\"text\":\"Claude流式\"}}\n\n")
			_, _ = fmt.Fprint(w, "data: {\"type\":\"message_delta\",\"usage\":{\"output_tokens\":80}}\n\n")
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{
			"stop_reason": "end_turn",
			"content": [{"type": "text", "text": "Claude非流式"}],
			"usage": {"input_tokens": 200, "output_tokens": 80, "cache_read_input_tokens": 500, "cache_creation_input_tokens": 100}
		}`))
	}))
	defer anthropicSrv.Close()

	// 3. Gemini (non-stream + stream)
	geminiSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.Contains(r.URL.Path, "streamGenerateContent") {
			w.Header().Set("Content-Type", "text/event-stream")
			_, _ = fmt.Fprint(w, "data: {\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"Gemini流式\"}]}}],\"usageMetadata\":{\"promptTokenCount\":800,\"candidatesTokenCount\":200,\"totalTokenCount\":1250,\"cachedContentTokenCount\":300,\"thoughtsTokenCount\":250}}\n\n")
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{
			"candidates": [{"finishReason": "STOP", "content": {"parts": [{"text": "Gemini非流式"}]}}],
			"usageMetadata": {"promptTokenCount": 800, "candidatesTokenCount": 200, "totalTokenCount": 1250, "cachedContentTokenCount": 300, "thoughtsTokenCount": 250}
		}`))
	}))
	defer geminiSrv.Close()

	var events []UsageEvent
	reg := NewRegistryWithOptions(config.AIConfig{
		DefaultProvider:  "mock",
		OpenAIBaseURL:    openaiSrv.URL,
		OpenAIAPIKey:     "sk-oai-test",
		OpenAIModel:      "gpt-4o",
		AnthropicBaseURL: anthropicSrv.URL,
		AnthropicAPIKey:  "sk-ant-test",
		AnthropicModel:   "claude-3-5-sonnet-20241022",
		GeminiBaseURL:    geminiSrv.URL,
		GeminiAPIKey:     "AIza-gem-test",
		GeminiModel:      "gemini-2.5-flash",
	}, openaiSrv.Client(), RegistryOptions{
		UsageHook: func(_ context.Context, ev UsageEvent) { events = append(events, ev) },
	})

	// OpenAI non-stream & stream
	oaiResp, err := reg.Chat(context.Background(), ChatRequest{Provider: ProviderOpenAI, AllowFallback: new(false), Messages: []Message{{Role: "user", Content: "hi"}}})
	if err != nil {
		t.Fatalf("OpenAI Chat failed: %v", err)
	}
	if oaiResp.Usage.CachedTokens != 600 || oaiResp.Usage.ReasoningTokens != 150 || oaiResp.Usage.EstimatedCostMicros <= 0 {
		t.Fatalf("unexpected OpenAI Chat usage: %+v", oaiResp.Usage)
	}
	oaiStreamResp, err := reg.ChatStream(context.Background(), ChatRequest{Provider: ProviderOpenAI, AllowFallback: new(false), Messages: []Message{{Role: "user", Content: "hi"}}}, func(string, StreamDeltaMeta) {})
	if err != nil {
		t.Fatalf("OpenAI ChatStream failed: %v", err)
	}
	if oaiStreamResp.Usage.CachedTokens != 600 || oaiStreamResp.Usage.ReasoningTokens != 150 || oaiStreamResp.Usage.EstimatedCostMicros <= 0 {
		t.Fatalf("unexpected OpenAI ChatStream usage: %+v", oaiStreamResp.Usage)
	}

	// Anthropic non-stream & stream
	antResp, err := reg.Chat(context.Background(), ChatRequest{Provider: ProviderAnthropic, AllowFallback: new(false), Messages: []Message{{Role: "user", Content: "hi"}}})
	if err != nil {
		t.Fatalf("Anthropic Chat failed: %v", err)
	}
	if antResp.Usage.CachedTokens != 500 || antResp.Usage.CacheCreationTokens != 100 || antResp.Usage.EstimatedCostMicros <= 0 {
		t.Fatalf("unexpected Anthropic Chat usage: %+v", antResp.Usage)
	}
	antStreamResp, err := reg.ChatStream(context.Background(), ChatRequest{Provider: ProviderAnthropic, AllowFallback: new(false), Messages: []Message{{Role: "user", Content: "hi"}}}, func(string, StreamDeltaMeta) {})
	if err != nil {
		t.Fatalf("Anthropic ChatStream failed: %v", err)
	}
	if antStreamResp.Usage.CachedTokens != 500 || antStreamResp.Usage.CacheCreationTokens != 100 || antStreamResp.Usage.EstimatedCostMicros <= 0 {
		t.Fatalf("unexpected Anthropic ChatStream usage: %+v", antStreamResp.Usage)
	}

	// Gemini non-stream & stream
	gemResp, err := reg.Chat(context.Background(), ChatRequest{Provider: ProviderGemini, AllowFallback: new(false), Messages: []Message{{Role: "user", Content: "hi"}}})
	if err != nil {
		t.Fatalf("Gemini Chat failed: %v", err)
	}
	if gemResp.Usage.CachedTokens != 300 || gemResp.Usage.ReasoningTokens != 250 || gemResp.Usage.EstimatedCostMicros <= 0 {
		t.Fatalf("unexpected Gemini Chat usage: %+v", gemResp.Usage)
	}
	gemStreamResp, err := reg.ChatStream(context.Background(), ChatRequest{Provider: ProviderGemini, AllowFallback: new(false), Messages: []Message{{Role: "user", Content: "hi"}}}, func(string, StreamDeltaMeta) {})
	if err != nil {
		t.Fatalf("Gemini ChatStream failed: %v", err)
	}
	if gemStreamResp.Usage.CachedTokens != 300 || gemStreamResp.Usage.ReasoningTokens != 250 || gemStreamResp.Usage.EstimatedCostMicros <= 0 {
		t.Fatalf("unexpected Gemini ChatStream usage: %+v", gemStreamResp.Usage)
	}

	if len(events) != 6 {
		t.Fatalf("expected 6 UsageEvents, got %d", len(events))
	}
	for i, ev := range events {
		if ev.EstimatedCostMicros <= 0 {
			t.Fatalf("event[%d] (%s) expected positive EstimatedCostMicros, got %+v", i, ev.Provider, ev)
		}
	}
}

