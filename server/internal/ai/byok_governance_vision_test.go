package ai

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
)

func TestSchoolBYOK_MeteringKeySourceAndSanitization(t *testing.T) {
	const schoolSecret = "sk-school-secret-byok-987654321"

	t.Run("Chat, ChatStream, and ChatWithToolsStream record KeySourceBYOK", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			isStream, _ := body["stream"].(bool)
			if isStream {
				w.Header().Set("Content-Type", "text/event-stream")
				_, _ = w.Write([]byte("data: {\"choices\":[{\"delta\":{\"content\":\"你好\"}}]}\n\n"))
				_, _ = w.Write([]byte("data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"stop\"}],\"usage\":{\"prompt_tokens\":10,\"completion_tokens\":5,\"total_tokens\":15}}\n\n"))
				_, _ = w.Write([]byte("data: [DONE]\n\n"))
				return
			}
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{
				"choices": [{"finish_reason": "stop", "message": {"content": "校级密钥回复成功"}}],
				"usage": {"prompt_tokens": 12, "completion_tokens": 8, "total_tokens": 20}
			}`))
		}))
		defer srv.Close()

		var (
			mu     sync.Mutex
			events []UsageEvent
		)
		reg := NewRegistryWithOptions(config.AIConfig{DefaultProvider: "mock"}, srv.Client(), RegistryOptions{
			UsageHook: func(_ context.Context, ev UsageEvent) {
				mu.Lock()
				events = append(events, ev)
				mu.Unlock()
			},
		})
		reg.SetSchoolConfigResolver(func(_ context.Context, schoolID string) (*SchoolAIConfig, error) {
			if schoolID == "school-byok-1" {
				return &SchoolAIConfig{
					Provider: ProviderOpenAI,
					APIKey:   schoolSecret,
					BaseURL:  srv.URL,
					Model:    "gpt-4o-mini",
				}, nil
			}
			return nil, nil
		})

		ctx := WithCallMeta(context.Background(), CallMeta{
			SchoolID: "school-byok-1",
			UserID:   "u-1",
			Role:     "teacher",
			Endpoint: "ai.chat",
		})

		if _, err := reg.Chat(ctx, ChatRequest{
			Role:     "teacher",
			Messages: []Message{{Role: "user", Content: "hi"}},
		}); err != nil {
			t.Fatalf("Chat failed: %v", err)
		}

		if _, err := reg.ChatStream(ctx, ChatRequest{
			Role:     "teacher",
			Messages: []Message{{Role: "user", Content: "hi stream"}},
		}, func(string, StreamDeltaMeta) {}); err != nil {
			t.Fatalf("ChatStream failed: %v", err)
		}

		if _, err := reg.ChatWithToolsStream(ctx, ChatRequest{
			Role:     "teacher",
			Messages: []Message{{Role: "user", Content: "hi tools"}},
			Tools: []ToolDefinition{
				{Name: "dummy_tool", Description: "test tool"},
			},
		}, func(context.Context, ToolCall, int, string) (ToolExecutionOutcome, error) {
			return ToolExecutionOutcome{Output: `{"ok":true}`}, nil
		}, func(string, StreamDeltaMeta) {}); err != nil {
			t.Fatalf("ChatWithToolsStream failed: %v", err)
		}

		mu.Lock()
		defer mu.Unlock()
		if len(events) != 3 {
			t.Fatalf("expected 3 usage events, got %d", len(events))
		}
		for i, ev := range events {
			if ev.KeySource != KeySourceBYOK {
				t.Fatalf("event[%d] expected KeySource=%q, got %q (provider=%s, requested=%s)", i, KeySourceBYOK, ev.KeySource, ev.Provider, ev.RequestedProvider)
			}
		}
	})

	t.Run("Error paths in Chat, ChatStream, and ChatWithToolsStream sanitize school API key", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.WriteHeader(http.StatusUnauthorized)
			_, _ = w.Write([]byte("invalid credentials: " + schoolSecret))
		}))
		defer srv.Close()

		var (
			mu     sync.Mutex
			events []UsageEvent
		)
		reg := NewRegistryWithOptions(config.AIConfig{DefaultProvider: "mock"}, srv.Client(), RegistryOptions{
			RetryPolicy: &RetryPolicy{MaxRetries: 0, BaseBackoff: time.Millisecond, MaxBackoff: time.Millisecond},
			UsageHook: func(_ context.Context, ev UsageEvent) {
				mu.Lock()
				events = append(events, ev)
				mu.Unlock()
			},
		})
		reg.SetSchoolConfigResolver(func(_ context.Context, schoolID string) (*SchoolAIConfig, error) {
			return &SchoolAIConfig{
				Provider: ProviderOpenAI,
				APIKey:   schoolSecret,
				BaseURL:  srv.URL,
				Model:    "gpt-4o-mini",
			}, nil
		})

		ctx := WithCallMeta(context.Background(), CallMeta{SchoolID: "school-err-1", UserID: "u-1", Role: "teacher"})

		_, err1 := reg.Chat(ctx, ChatRequest{Role: "teacher", Messages: []Message{{Role: "user", Content: "hi"}}})
		_, err2 := reg.ChatStream(ctx, ChatRequest{Role: "teacher", Messages: []Message{{Role: "user", Content: "hi"}}}, nil)
		_, err3 := reg.ChatWithToolsStream(ctx, ChatRequest{
			Role:     "teacher",
			Messages: []Message{{Role: "user", Content: "hi"}},
			Tools:    []ToolDefinition{{Name: "t1", Description: "d1"}},
		}, func(context.Context, ToolCall, int, string) (ToolExecutionOutcome, error) {
			return ToolExecutionOutcome{}, nil
		}, nil)

		for idx, err := range []error{err1, err2, err3} {
			if err == nil {
				t.Fatalf("call %d expected error, got nil", idx)
			}
			if strings.Contains(err.Error(), schoolSecret) {
				t.Fatalf("call %d leaked school secret in error: %s", idx, err.Error())
			}
		}

		mu.Lock()
		defer mu.Unlock()
		for idx, ev := range events {
			if strings.Contains(ev.ErrorMessage, schoolSecret) || strings.Contains(ev.ErrorCode, schoolSecret) {
				t.Fatalf("usage event %d leaked school secret: %+v", idx, ev)
			}
			if ev.KeySource != KeySourceBYOK {
				t.Fatalf("usage event %d expected KeySourceBYOK on school error, got %q", idx, ev.KeySource)
			}
		}
	})
}

func TestSchoolBYOK_TenantScopedCircuitBreakerIsolation(t *testing.T) {
	var schoolAHits atomic.Int32
	badSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		schoolAHits.Add(1)
		w.WriteHeader(http.StatusServiceUnavailable)
		_, _ = w.Write([]byte("upstream overloaded"))
	}))
	defer badSrv.Close()

	goodSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"choices":[{"finish_reason":"stop","message":{"content":"healthy"}}]}`))
	}))
	defer goodSrv.Close()

	now := time.Date(2026, 6, 1, 10, 0, 0, 0, time.UTC)
	reg := NewRegistryWithOptions(config.AIConfig{
		DefaultProvider: "openai",
		OpenAIAPIKey:    "sk-platform-healthy",
		OpenAIBaseURL:   goodSrv.URL,
	}, goodSrv.Client(), RegistryOptions{
		RetryPolicy: &RetryPolicy{MaxRetries: 0, BaseBackoff: time.Millisecond, MaxBackoff: time.Millisecond},
		CircuitBreaker: &CircuitBreakerConfig{
			FailureThreshold: 2,
			Cooldown:         30 * time.Second,
			MaxScopedEntries: 2,
			Now:              func() time.Time { return now },
		},
	})
	reg.SetSchoolConfigResolver(func(_ context.Context, schoolID string) (*SchoolAIConfig, error) {
		switch schoolID {
		case "school-A":
			return &SchoolAIConfig{Provider: ProviderOpenAI, APIKey: "sk-school-A-bad", BaseURL: badSrv.URL}, nil
		case "school-B":
			return &SchoolAIConfig{Provider: ProviderOpenAI, APIKey: "sk-school-B-good", BaseURL: goodSrv.URL}, nil
		default:
			return nil, nil
		}
	})

	ctxA := WithCallMeta(context.Background(), CallMeta{SchoolID: "school-A", UserID: "u-a", Role: "teacher"})
	ctxB := WithCallMeta(context.Background(), CallMeta{SchoolID: "school-B", UserID: "u-b", Role: "teacher"})
	ctxPlatform := WithCallMeta(context.Background(), CallMeta{SchoolID: "school-platform", UserID: "u-p", Role: "teacher"})

	// 2 failures open School A's scoped circuit breaker
	for range 2 {
		if _, err := reg.Chat(ctxA, ChatRequest{Role: "teacher", Messages: []Message{{Role: "user", Content: "hi"}}}); err == nil {
			t.Fatalf("expected failure for school-A")
		}
	}
	hitsBeforeFastFail := schoolAHits.Load()

	// 3rd call for School A should fail fast via scoped breaker without hitting upstream
	_, err := reg.Chat(ctxA, ChatRequest{Role: "teacher", Messages: []Message{{Role: "user", Content: "hi"}}})
	if err == nil || !strings.Contains(err.Error(), "circuit breaker open") {
		t.Fatalf("expected circuit breaker open error for school-A, got: %v", err)
	}
	if schoolAHits.Load() != hitsBeforeFastFail {
		t.Fatalf("expected fast-fail without hitting upstream; hits went from %d to %d", hitsBeforeFastFail, schoolAHits.Load())
	}

	// School B and platform default must remain unaffected
	if respB, err := reg.Chat(ctxB, ChatRequest{Role: "teacher", Messages: []Message{{Role: "user", Content: "hi"}}}); err != nil || respB.Reply != "healthy" {
		t.Fatalf("expected school-B to succeed, got resp=%+v err=%v", respB, err)
	}
	if respP, err := reg.Chat(ctxPlatform, ChatRequest{Role: "teacher", Messages: []Message{{Role: "user", Content: "hi"}}}); err != nil || respP.Reply != "healthy" {
		t.Fatalf("expected platform default to succeed, got resp=%+v err=%v", respP, err)
	}

	// Verify bounded LRU eviction on scoped breakers (MaxScopedEntries == 2)
	reg.breakers.RecordFailureScoped(ProviderOpenAI, "tenant:openai:s1:aaa", "err")
	reg.breakers.RecordFailureScoped(ProviderOpenAI, "tenant:openai:s2:bbb", "err")
	reg.breakers.RecordFailureScoped(ProviderOpenAI, "tenant:openai:s3:ccc", "err")
	if got := reg.breakers.ScopedEntryCount(); got > 2 {
		t.Fatalf("expected bounded scoped breaker count <= 2, got %d", got)
	}
}

func TestSchoolBYOK_DefaultNoSilentPlatformFallbackAndExplicitOptIn(t *testing.T) {
	badSchoolSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusServiceUnavailable)
		_, _ = w.Write([]byte("school key quota exhausted"))
	}))
	defer badSchoolSrv.Close()

	var platformBackupHits atomic.Int32
	platformBackupSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		platformBackupHits.Add(1)
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{
			"candidates": [{"finishReason": "STOP", "content": {"parts": [{"text": "backup platform reply"}]}}]
		}`))
	}))
	defer platformBackupSrv.Close()

	var (
		mu     sync.Mutex
		events []UsageEvent
	)
	reg := NewRegistryWithOptions(config.AIConfig{
		DefaultProvider: "openai",
		GeminiAPIKey:    "gem-platform-key",
		GeminiBaseURL:   platformBackupSrv.URL,
	}, badSchoolSrv.Client(), RegistryOptions{
		RetryPolicy:   &RetryPolicy{MaxRetries: 0, BaseBackoff: time.Millisecond, MaxBackoff: time.Millisecond},
		FallbackOrder: []ProviderID{ProviderGemini},
		UsageHook: func(_ context.Context, ev UsageEvent) {
			mu.Lock()
			events = append(events, ev)
			mu.Unlock()
		},
	})
	reg.SetSchoolConfigResolver(func(_ context.Context, schoolID string) (*SchoolAIConfig, error) {
		return &SchoolAIConfig{
			Provider: ProviderOpenAI,
			APIKey:   "sk-school-primary-secret",
			BaseURL:  badSchoolSrv.URL,
		}, nil
	})

	ctx := WithCallMeta(context.Background(), CallMeta{SchoolID: "school-no-fb", UserID: "u-1", Role: "teacher"})

	// Default: must NOT silently fall back to platform Gemini
	if _, err := reg.Chat(ctx, ChatRequest{
		Role:          "teacher",
		AllowFallback: new(true),
		Messages:      []Message{{Role: "user", Content: "hi"}},
	}); err == nil {
		t.Fatalf("expected error when school BYOK fails with default platform fallback disabled")
	}
	if platformBackupHits.Load() != 0 {
		t.Fatalf("expected 0 hits to platform backup provider by default, got %d", platformBackupHits.Load())
	}

	// Explicit opt-in: allow failover to platform provider and bill as KeySourcePlatform
	reg.SetAllowSchoolBYOKPlatformFallback(true)
	resp, err := reg.Chat(ctx, ChatRequest{
		Role:          "teacher",
		AllowFallback: new(true),
		Messages:      []Message{{Role: "user", Content: "hi"}},
	})
	if err != nil {
		t.Fatalf("expected explicit opt-in fallback to succeed, got err=%v", err)
	}
	if !resp.UsedFallback || resp.Provider != ProviderGemini {
		t.Fatalf("expected failover to Gemini, got resp=%+v", resp)
	}
	if platformBackupHits.Load() != 1 {
		t.Fatalf("expected 1 hit to platform backup provider, got %d", platformBackupHits.Load())
	}

	mu.Lock()
	lastEv := events[len(events)-1]
	mu.Unlock()
	if lastEv.KeySource != KeySourcePlatform || !lastEv.UsedFallback {
		t.Fatalf("expected platform attribution on explicit school BYOK fallback, got %+v", lastEv)
	}
}

func TestRecognizeMistakePhoto_SchoolVisionRoutingAndBlankQuestionGuardrail(t *testing.T) {
	t.Run("Routes to school vision config when global default is mock", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{
				"choices": [{
					"finish_reason": "stop",
					"message": {
						"content": "{\"subject\":\"数学\",\"knowledgePoint\":\"一元二次方程\",\"questionText\":\"解方程 $x^2 - 5x + 6 = 0$\",\"studentAnswer\":\"x=1, x=6\",\"correctAnswer\":\"$x_1=2, x_2=3$\",\"errorReason\":\"因式分解符号错误\"}"
					}
				}]
			}`))
		}))
		defer srv.Close()

		var capturedEvent *UsageEvent
		reg := NewRegistryWithOptions(config.AIConfig{DefaultProvider: "mock"}, srv.Client(), RegistryOptions{
			UsageHook: func(_ context.Context, ev UsageEvent) {
				cp := ev
				capturedEvent = &cp
			},
		})
		reg.SetSchoolConfigResolver(func(_ context.Context, schoolID string) (*SchoolAIConfig, error) {
			if schoolID == "school-vision-1" {
				return &SchoolAIConfig{
					Provider: ProviderOpenAI,
					APIKey:   "sk-school-vision-key",
					BaseURL:  srv.URL,
					Model:    "gpt-4o",
				}, nil
			}
			return nil, nil
		})

		ctx := WithCallMeta(context.Background(), CallMeta{
			SchoolID: "school-vision-1",
			UserID:   "stu-1",
			Role:     "student",
			Endpoint: "student.mistake_photo",
		})
		res := RecognizeMistakePhoto(ctx, reg, RecognizeMistakePhotoInput{
			ImageDataURL: samplePNGDataURL,
		})
		if !res.Recognized || res.Draft == nil {
			t.Fatalf("expected school vision recognition success, got %+v", res)
		}
		if res.Draft.IsBlankQuestion || res.Draft.GuidanceMode != "mistake_review" {
			t.Fatalf("expected mistake_review mode for answered question, got %+v", res.Draft)
		}
		if res.Draft.CorrectAnswer == "" {
			t.Fatalf("expected correctAnswer preserved when student wrote an attempt")
		}
		if capturedEvent == nil || capturedEvent.SchoolID != "school-vision-1" || capturedEvent.UserID != "stu-1" || capturedEvent.KeySource != KeySourceBYOK {
			t.Fatalf("unexpected usage event: %+v", capturedEvent)
		}
	})

	t.Run("Blank question post-validation strips leaked correctAnswer and sanitizes errorReason", func(t *testing.T) {
		for _, placeholder := range []string{"", "无", "未作答", "略", "N/A"} {
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				payload, _ := json.Marshal(map[string]string{
					"subject":        "数学",
					"knowledgePoint": "勾股定理",
					"questionText":   "直角三角形两直角边分别为 3 和 4，求斜边长。",
					"studentAnswer":  placeholder,
					"correctAnswer":  "5",
					"errorReason":    "正确答案是 5，解得 c=5。",
				})
				resp, _ := json.Marshal(map[string]any{
					"choices": []map[string]any{{
						"finish_reason": "stop",
						"message":       map[string]string{"content": string(payload)},
					}},
				})
				_, _ = w.Write(resp)
			}))
			reg := NewRegistry(config.AIConfig{
				DefaultProvider: "openai",
				OpenAIAPIKey:    "sk-test-vision",
				OpenAIBaseURL:   srv.URL,
			}, srv.Client())

			res := RecognizeMistakePhoto(context.Background(), reg, RecognizeMistakePhotoInput{
				ImageDataURL: samplePNGDataURL,
			})
			srv.Close()

			if !res.Recognized || res.Draft == nil {
				t.Fatalf("placeholder %q: expected recognized draft, got %+v", placeholder, res)
			}
			if res.Draft.CorrectAnswer != "" {
				t.Fatalf("placeholder %q: expected empty CorrectAnswer on blank question, got %q", placeholder, res.Draft.CorrectAnswer)
			}
			if !res.Draft.IsBlankQuestion || res.Draft.GuidanceMode != "socratic_hint" || !res.Draft.AnswerGuardTriggered {
				t.Fatalf("placeholder %q: expected blank question guardrail metadata, got %+v", placeholder, res.Draft)
			}
			if strings.Contains(res.Draft.ErrorReason, "正确答案") || strings.Contains(res.Draft.ErrorReason, "解得") {
				t.Fatalf("placeholder %q: expected sanitized Socratic hint without answer leak, got %q", placeholder, res.Draft.ErrorReason)
			}
		}
	})
}
