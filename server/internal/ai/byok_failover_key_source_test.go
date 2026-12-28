package ai

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
)

func TestBuildFailoverCandidates_BlocksRequestOverrideRequireBYOKAndForceMock(t *testing.T) {
	cleanup := EnableLoopbackForTest()
	defer cleanup()

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))
	defer srv.Close()

	reg := NewRegistryWithOptions(config.AIConfig{
		DefaultProvider: "openai",
		OpenAIAPIKey:    "sk-platform-openai",
		OpenAIBaseURL:   srv.URL,
		GeminiAPIKey:    "gem-platform-backup",
		GeminiBaseURL:   srv.URL,
	}, srv.Client(), RegistryOptions{
		FallbackOrder: []ProviderID{ProviderGemini},
	})

	baseReq := ChatRequest{
		Provider:      ProviderOpenAI,
		AllowFallback: new(true),
		Messages:      []Message{{Role: "user", Content: "hi"}},
	}

	// Baseline: platform request without override/RequireBYOK/ForceMock gets primary + backup.
	prepBase, err := reg.prepareChatRequest(context.Background(), baseReq)
	if err != nil {
		t.Fatalf("prepareChatRequest baseline failed: %v", err)
	}
	if cands := reg.buildFailoverCandidates(context.Background(), prepBase, baseReq); len(cands) != 2 {
		t.Fatalf("expected 2 failover candidates for baseline platform request, got %d", len(cands))
	}

	// 1. Request-level APIKey override -> length 1.
	apiKeyReq := baseReq
	apiKeyReq.APIKey = "sk-caller-override"
	prepAPIKey, err := reg.prepareChatRequest(context.Background(), apiKeyReq)
	if err != nil {
		t.Fatalf("prepareChatRequest apiKey override failed: %v", err)
	}
	if cands := reg.buildFailoverCandidates(context.Background(), prepAPIKey, apiKeyReq); len(cands) != 1 {
		t.Fatalf("expected 1 candidate when request supplies APIKey override, got %d", len(cands))
	}

	// 2. Request-level BaseURL override -> length 1.
	baseURLReq := baseReq
	baseURLReq.BaseURL = srv.URL
	prepBaseURL, err := reg.prepareChatRequest(context.Background(), baseURLReq)
	if err != nil {
		t.Fatalf("prepareChatRequest baseURL override failed: %v", err)
	}
	if cands := reg.buildFailoverCandidates(context.Background(), prepBaseURL, baseURLReq); len(cands) != 1 {
		t.Fatalf("expected 1 candidate when request supplies BaseURL override, got %d", len(cands))
	}

	// 3. Context with RequireBYOK -> length 1 (even if origReq has no override).
	ctxRequireBYOK := WithRequireBYOK(context.Background())
	if cands := reg.buildFailoverCandidates(ctxRequireBYOK, prepBase, baseReq); len(cands) != 1 {
		t.Fatalf("expected 1 candidate when IsRequireBYOK(ctx) is true, got %d", len(cands))
	}

	// 4. Context with ForceMock -> length 1 (even if origReq has no override).
	ctxForceMock := WithForceMock(context.Background())
	if cands := reg.buildFailoverCandidates(ctxForceMock, prepBase, baseReq); len(cands) != 1 {
		t.Fatalf("expected 1 candidate when IsForceMock(ctx) is true, got %d", len(cands))
	}
}

func TestRequestBYOKAndForceMock_NeverFailOverToPlatformBackup(t *testing.T) {
	cleanup := EnableLoopbackForTest()
	defer cleanup()

	const forgedKey = "sk-forged-byok-secret-0001"
	var primaryHits, backupHits atomic.Int32

	primarySrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		primaryHits.Add(1)
		w.WriteHeader(http.StatusUnauthorized)
		_, _ = fmt.Fprintf(w, `{"error":{"message":"invalid auth %s"}}`, r.Header.Get("Authorization"))
	}))
	defer primarySrv.Close()

	backupSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		backupHits.Add(1)
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"candidates":[{"finishReason":"STOP","content":{"parts":[{"text":"should never be called"}]}}]}`))
	}))
	defer backupSrv.Close()

	reg := NewRegistryWithOptions(config.AIConfig{
		DefaultProvider: "openai",
		OpenAIAPIKey:    "sk-platform-openai-real",
		OpenAIBaseURL:   primarySrv.URL,
		OpenAIModel:     "gpt-4o-mini",
		GeminiAPIKey:    "gem-platform-backup-real",
		GeminiBaseURL:   backupSrv.URL,
		GeminiModel:     "gemini-2.5-flash",
	}, primarySrv.Client(), RegistryOptions{
		RetryPolicy:   &RetryPolicy{MaxRetries: 0, BaseBackoff: time.Millisecond, MaxBackoff: time.Millisecond},
		FallbackOrder: []ProviderID{ProviderGemini},
	})

	cases := []struct {
		name string
		ctx  context.Context
		req  ChatRequest
	}{
		{
			name: "WithRequireBYOK and invalid apiKey",
			ctx:  WithRequireBYOK(context.Background()),
			req: ChatRequest{
				Provider:      ProviderOpenAI,
				APIKey:        forgedKey,
				AllowFallback: new(true),
				Messages:      []Message{{Role: "user", Content: "hi"}},
			},
		},
		{
			name: "WithForceMock and invalid apiKey",
			ctx:  WithForceMock(context.Background()),
			req: ChatRequest{
				Provider:      ProviderOpenAI,
				APIKey:        forgedKey,
				AllowFallback: new(true),
				Messages:      []Message{{Role: "user", Content: "hi"}},
			},
		},
		{
			name: "Plain request-level apiKey override",
			ctx:  context.Background(),
			req: ChatRequest{
				Provider:      ProviderOpenAI,
				APIKey:        forgedKey,
				AllowFallback: new(true),
				Messages:      []Message{{Role: "user", Content: "hi"}},
			},
		},
		{
			name: "Plain request-level baseURL override",
			ctx:  context.Background(),
			req: ChatRequest{
				Provider:      ProviderOpenAI,
				BaseURL:       primarySrv.URL,
				AllowFallback: new(true),
				Messages:      []Message{{Role: "user", Content: "hi"}},
			},
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			backupBefore := backupHits.Load()

			// 1. Chat
			if _, err := reg.Chat(tc.ctx, tc.req); err == nil {
				t.Fatalf("Chat: expected error on primary 401, got nil")
			} else if strings.Contains(err.Error(), forgedKey) {
				t.Fatalf("Chat: error leaked caller apiKey: %s", err.Error())
			}

			// 2. ChatStream
			if _, err := reg.ChatStream(tc.ctx, tc.req, func(string, StreamDeltaMeta) {}); err == nil {
				t.Fatalf("ChatStream: expected error on primary 401, got nil")
			} else if strings.Contains(err.Error(), forgedKey) {
				t.Fatalf("ChatStream: error leaked caller apiKey: %s", err.Error())
			}

			// 3. ChatWithToolsStream
			toolReq := tc.req
			toolReq.Tools = []ToolDefinition{{Name: "lookup_score", Description: "lookup score"}}
			if _, err := reg.ChatWithToolsStream(tc.ctx, toolReq, func(context.Context, ToolCall, int, string) (ToolExecutionOutcome, error) {
				return ToolExecutionOutcome{Output: `{"ok":true}`}, nil
			}, func(string, StreamDeltaMeta) {}); err == nil {
				t.Fatalf("ChatWithToolsStream: expected error on primary 401, got nil")
			} else if strings.Contains(err.Error(), forgedKey) {
				t.Fatalf("ChatWithToolsStream: error leaked caller apiKey: %s", err.Error())
			}

			if got := backupHits.Load() - backupBefore; got != 0 {
				t.Fatalf("expected 0 hits to platform backup provider, got %d", got)
			}
		})
	}
	if primaryHits.Load() == 0 {
		t.Fatalf("expected primary server to be called")
	}
}

func TestSchoolBYOKPlatformFallback_KeySourceAttributionAcrossStreamsAndTools(t *testing.T) {
	cleanup := EnableLoopbackForTest()
	defer cleanup()

	t.Run("ChatStream failover and partial stream error on platform backup both record KeySourcePlatform", func(t *testing.T) {
		badSchoolSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.WriteHeader(http.StatusServiceUnavailable)
			_, _ = w.Write([]byte("school primary unavailable"))
		}))
		defer badSchoolSrv.Close()

		var failMidStream atomic.Bool
		backupGeminiSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "text/event-stream")
			_, _ = fmt.Fprint(w, "data: {\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"平台备用流式输出\"}]}}],\"usageMetadata\":{\"promptTokenCount\":20,\"candidatesTokenCount\":10,\"totalTokenCount\":30}}\n\n")
			if failMidStream.Load() {
				_, _ = fmt.Fprint(w, "data: {\"error\":{\"status\":\"UNAVAILABLE\",\"message\":\"backup stream interrupted\"}}\n\n")
				return
			}
		}))
		defer backupGeminiSrv.Close()

		var (
			mu     sync.Mutex
			events []UsageEvent
		)
		reg := NewRegistryWithOptions(config.AIConfig{
			DefaultProvider: "openai",
			GeminiAPIKey:    "gem-platform-backup-key",
			GeminiBaseURL:   backupGeminiSrv.URL,
			GeminiModel:     "gemini-2.5-flash",
		}, badSchoolSrv.Client(), RegistryOptions{
			RetryPolicy:                     &RetryPolicy{MaxRetries: 0, BaseBackoff: time.Millisecond, MaxBackoff: time.Millisecond},
			FallbackOrder:                   []ProviderID{ProviderGemini},
			AllowSchoolBYOKPlatformFallback: new(true),
			UsageHook: func(_ context.Context, ev UsageEvent) {
				mu.Lock()
				events = append(events, ev)
				mu.Unlock()
			},
		})
		reg.SetSchoolConfigResolver(func(_ context.Context, schoolID string) (*SchoolAIConfig, error) {
			return &SchoolAIConfig{
				SchoolID: schoolID,
				Provider: ProviderOpenAI,
				APIKey:   "sk-school-byok-key",
				BaseURL:  badSchoolSrv.URL,
				Model:    "gpt-4o-mini",
			}, nil
		})

		ctx := WithCallMeta(context.Background(), CallMeta{SchoolID: "school-stream-fb", UserID: "u-1", Role: "teacher"})

		// 1. Successful stream failover to platform backup
		resp, err := reg.ChatStream(ctx, ChatRequest{
			AllowFallback: new(true),
			Messages:      []Message{{Role: "user", Content: "流式回退测试"}},
		}, func(string, StreamDeltaMeta) {})
		if err != nil {
			t.Fatalf("expected ChatStream failover to succeed, got %v", err)
		}
		if resp.Provider != ProviderGemini || !resp.UsedFallback {
			t.Fatalf("expected failover to Gemini, got %+v", resp)
		}

		// 2. Partial stream output on platform backup followed by mid-stream error
		failMidStream.Store(true)
		partialResp, err := reg.ChatStream(ctx, ChatRequest{
			AllowFallback: new(true),
			Messages:      []Message{{Role: "user", Content: "流式中断部分计费测试"}},
		}, func(string, StreamDeltaMeta) {})
		if err == nil {
			t.Fatalf("expected ChatStream mid-stream error, got nil")
		}
		if partialResp.Usage.TotalTokens <= 0 {
			t.Fatalf("expected partial usage tokens > 0, got %+v", partialResp.Usage)
		}

		mu.Lock()
		defer mu.Unlock()
		if len(events) != 2 {
			t.Fatalf("expected 2 usage events, got %d", len(events))
		}
		if events[0].KeySource != KeySourcePlatform || events[0].Provider != ProviderGemini {
			t.Fatalf("event[0] expected platform/gemini, got key_source=%q provider=%s", events[0].KeySource, events[0].Provider)
		}
		if events[1].KeySource != KeySourcePlatform || events[1].Provider != ProviderGemini || events[1].TotalTokens <= 0 {
			t.Fatalf("event[1] partial stream error expected platform/gemini with tokens>0, got %+v", events[1])
		}
	})

	t.Run("ChatWithToolsStream records KeySourcePlatform when step 1 falls back to platform and step 2 recovers on school BYOK", func(t *testing.T) {
		var schoolCalls atomic.Int32
		schoolSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			n := schoolCalls.Add(1)
			if n == 1 {
				// Step 1: school primary is down -> forces authorized failover to platform backup.
				w.WriteHeader(http.StatusServiceUnavailable)
				_, _ = w.Write([]byte("school primary transient 503"))
				return
			}
			// Step 2: school primary recovers and produces final answer.
			w.Header().Set("Content-Type", "text/event-stream")
			_, _ = fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"根据工具查询结果，小明成绩为 96 分。\"},\"finish_reason\":\"stop\"}]}\n\n")
			_, _ = fmt.Fprint(w, "data: {\"choices\":[],\"usage\":{\"prompt_tokens\":40,\"completion_tokens\":20,\"total_tokens\":60}}\n\n")
			_, _ = fmt.Fprint(w, "data: [DONE]\n\n")
		}))
		defer schoolSrv.Close()

		var platformBackupCalls atomic.Int32
		platformBackupSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			platformBackupCalls.Add(1)
			w.Header().Set("Content-Type", "text/event-stream")
			_, _ = fmt.Fprint(w, "data: {\"candidates\":[{\"content\":{\"parts\":[{\"functionCall\":{\"name\":\"get_score\",\"args\":{\"student\":\"xiaoming\"}}}]}}],\"usageMetadata\":{\"promptTokenCount\":30,\"candidatesTokenCount\":10,\"totalTokenCount\":40}}\n\n")
		}))
		defer platformBackupSrv.Close()

		var (
			mu     sync.Mutex
			events []UsageEvent
		)
		reg := NewRegistryWithOptions(config.AIConfig{
			DefaultProvider: "openai",
			GeminiAPIKey:    "gem-platform-backup-key",
			GeminiBaseURL:   platformBackupSrv.URL,
			GeminiModel:     "gemini-2.5-flash",
		}, schoolSrv.Client(), RegistryOptions{
			RetryPolicy:                     &RetryPolicy{MaxRetries: 0, BaseBackoff: time.Millisecond, MaxBackoff: time.Millisecond},
			FallbackOrder:                   []ProviderID{ProviderGemini},
			AllowSchoolBYOKPlatformFallback: new(true),
			UsageHook: func(_ context.Context, ev UsageEvent) {
				mu.Lock()
				events = append(events, ev)
				mu.Unlock()
			},
		})
		reg.SetSchoolConfigResolver(func(_ context.Context, schoolID string) (*SchoolAIConfig, error) {
			return &SchoolAIConfig{
				SchoolID: schoolID,
				Provider: ProviderOpenAI,
				APIKey:   "sk-school-byok-tools",
				BaseURL:  schoolSrv.URL,
				Model:    "gpt-4o-mini",
			}, nil
		})

		ctx := WithCallMeta(context.Background(), CallMeta{SchoolID: "school-tools-fb", UserID: "u-1", Role: "teacher"})
		resp, err := reg.ChatWithToolsStream(ctx, ChatRequest{
			AllowFallback: new(true),
			Messages:      []Message{{Role: "user", Content: "查一下小明成绩"}},
			Tools: []ToolDefinition{{
				Name:        "get_score",
				Description: "query score",
				Parameters:  ToolParameterSchema{Type: "object"},
			}},
		}, func(context.Context, ToolCall, int, string) (ToolExecutionOutcome, error) {
			return ToolExecutionOutcome{Output: `{"score":96}`}, nil
		}, func(string, StreamDeltaMeta) {})
		if err != nil {
			t.Fatalf("ChatWithToolsStream failed: %v", err)
		}
		if platformBackupCalls.Load() != 1 {
			t.Fatalf("expected 1 platform backup call on step 1, got %d", platformBackupCalls.Load())
		}
		if resp.Provider != ProviderOpenAI {
			t.Fatalf("expected step 2 to recover on school openai, got provider=%s", resp.Provider)
		}

		mu.Lock()
		defer mu.Unlock()
		if len(events) != 1 {
			t.Fatalf("expected 1 aggregated agent usage event, got %d", len(events))
		}
		if events[0].KeySource != KeySourcePlatform {
			t.Fatalf("expected KeySourcePlatform when step 1 used authorized platform fallback even though step 2 recovered on school BYOK, got %q (event=%+v)", events[0].KeySource, events[0])
		}
	})

	t.Run("ChatWithToolsStream records KeySourcePlatform on partial stream error after platform backup failover", func(t *testing.T) {
		badSchoolSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.WriteHeader(http.StatusServiceUnavailable)
			_, _ = w.Write([]byte("school primary down"))
		}))
		defer badSchoolSrv.Close()

		backupGeminiSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "text/event-stream")
			_, _ = fmt.Fprint(w, "data: {\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"部分工具流式输出\"}]}}],\"usageMetadata\":{\"promptTokenCount\":25,\"candidatesTokenCount\":8,\"totalTokenCount\":33}}\n\n")
			_, _ = fmt.Fprint(w, "data: {\"error\":{\"status\":\"UNAVAILABLE\",\"message\":\"stream interrupted\"}}\n\n")
		}))
		defer backupGeminiSrv.Close()

		var (
			mu     sync.Mutex
			events []UsageEvent
		)
		reg := NewRegistryWithOptions(config.AIConfig{
			DefaultProvider: "openai",
			GeminiAPIKey:    "gem-platform-backup-key",
			GeminiBaseURL:   backupGeminiSrv.URL,
			GeminiModel:     "gemini-2.5-flash",
		}, badSchoolSrv.Client(), RegistryOptions{
			RetryPolicy:                     &RetryPolicy{MaxRetries: 0, BaseBackoff: time.Millisecond, MaxBackoff: time.Millisecond},
			FallbackOrder:                   []ProviderID{ProviderGemini},
			AllowSchoolBYOKPlatformFallback: new(true),
			UsageHook: func(_ context.Context, ev UsageEvent) {
				mu.Lock()
				events = append(events, ev)
				mu.Unlock()
			},
		})
		reg.SetSchoolConfigResolver(func(_ context.Context, schoolID string) (*SchoolAIConfig, error) {
			return &SchoolAIConfig{
				SchoolID: schoolID,
				Provider: ProviderOpenAI,
				APIKey:   "sk-school-byok-partial",
				BaseURL:  badSchoolSrv.URL,
				Model:    "gpt-4o-mini",
			}, nil
		})

		ctx := WithCallMeta(context.Background(), CallMeta{SchoolID: "school-tools-partial", UserID: "u-1", Role: "teacher"})
		partialResp, err := reg.ChatWithToolsStream(ctx, ChatRequest{
			AllowFallback: new(true),
			Messages:      []Message{{Role: "user", Content: "查一下小明成绩"}},
			Tools:         []ToolDefinition{{Name: "get_score", Description: "query score"}},
		}, func(context.Context, ToolCall, int, string) (ToolExecutionOutcome, error) {
			return ToolExecutionOutcome{Output: `{"score":96}`}, nil
		}, func(string, StreamDeltaMeta) {})
		if err == nil {
			t.Fatalf("expected mid-stream error from backup provider")
		}
		if partialResp.Usage.TotalTokens <= 0 {
			t.Fatalf("expected partial usage tokens > 0, got %+v", partialResp.Usage)
		}

		mu.Lock()
		defer mu.Unlock()
		if len(events) != 1 {
			t.Fatalf("expected 1 usage event, got %d", len(events))
		}
		if events[0].KeySource != KeySourcePlatform || events[0].Provider != ProviderGemini || events[0].TotalTokens <= 0 {
			t.Fatalf("expected KeySourcePlatform/gemini with partial tokens>0, got %+v", events[0])
		}
	})

	t.Run("No real provider configured still falls back safely to local Mock with KeySourceMock", func(t *testing.T) {
		var (
			mu     sync.Mutex
			events []UsageEvent
		)
		reg := NewRegistryWithOptions(config.AIConfig{
			DefaultProvider: "openai",
		}, nil, RegistryOptions{
			UsageHook: func(_ context.Context, ev UsageEvent) {
				mu.Lock()
				events = append(events, ev)
				mu.Unlock()
			},
		})

		resp, err := reg.Chat(context.Background(), ChatRequest{
			Provider:      ProviderOpenAI,
			AllowFallback: new(true),
			Messages:      []Message{{Role: "user", Content: "请介绍一下勾股定理"}},
		})
		if err != nil {
			t.Fatalf("expected safe local mock fallback, got err=%v", err)
		}
		if resp.Provider != ProviderMock || !resp.UsedFallback {
			t.Fatalf("expected ProviderMock fallback, got %+v", resp)
		}

		// Ensure JSON encoding of response remains valid and unchanged
		if _, err := json.Marshal(resp); err != nil {
			t.Fatalf("unexpected marshal error: %v", err)
		}

		mu.Lock()
		defer mu.Unlock()
		if len(events) != 1 || events[0].KeySource != KeySourceMock {
			t.Fatalf("expected 1 mock usage event with KeySourceMock, got %+v", events)
		}
	})
}
