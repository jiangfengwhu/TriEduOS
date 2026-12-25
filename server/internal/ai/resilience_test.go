package ai

import (
	"context"
	"encoding/json"
	"errors"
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

func fastRetryPolicy() *RetryPolicy {
	return &RetryPolicy{
		MaxRetries:  2,
		BaseBackoff: 5 * time.Millisecond,
		MaxBackoff:  50 * time.Millisecond,
	}
}

func TestParseRetryAfter_SecondsAndHTTPDate(t *testing.T) {
	now := time.Date(2026, 6, 1, 12, 0, 0, 0, time.UTC)

	if d, ok := ParseRetryAfter("2", now); !ok || d != 2*time.Second {
		t.Fatalf("expected 2s, got (%v, %v)", d, ok)
	}
	if d, ok := ParseRetryAfter("0", now); !ok || d != 0 {
		t.Fatalf("expected 0s, got (%v, %v)", d, ok)
	}
	future := now.Add(3 * time.Second).UTC().Format(http.TimeFormat)
	if d, ok := ParseRetryAfter(future, now); !ok || d != 3*time.Second {
		t.Fatalf("expected 3s from HTTP-date %q, got (%v, %v)", future, d, ok)
	}
	past := now.Add(-5 * time.Second).UTC().Format(http.TimeFormat)
	if d, ok := ParseRetryAfter(past, now); !ok || d != 0 {
		t.Fatalf("expected 0s for past HTTP-date, got (%v, %v)", d, ok)
	}
	if _, ok := ParseRetryAfter("not-a-date", now); ok {
		t.Fatal("expected invalid Retry-After to return ok=false")
	}
}

func TestResilience_RetryRecoveryAcrossAllThreeVendors(t *testing.T) {
	t.Run("OpenAI Chat and ChatStream recover from 429 Retry-After and 503", func(t *testing.T) {
		var chatAttempts, streamAttempts atomic.Int32
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			isStream, _ := body["stream"].(bool)
			if isStream {
				n := streamAttempts.Add(1)
				if n == 1 {
					w.Header().Set("Retry-After", "0")
					http.Error(w, "rate limited", http.StatusTooManyRequests)
					return
				}
				if n == 2 {
					http.Error(w, "service unavailable", http.StatusServiceUnavailable)
					return
				}
				w.Header().Set("Content-Type", "text/event-stream")
				fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"OpenAI recovered\"}}]}\n\n")
				fmt.Fprint(w, "data: [DONE]\n\n")
				return
			}

			n := chatAttempts.Add(1)
			if n == 1 {
				w.Header().Set("Retry-After", "0")
				http.Error(w, "rate limited", http.StatusTooManyRequests)
				return
			}
			if n == 2 {
				http.Error(w, "bad gateway", http.StatusBadGateway)
				return
			}
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"choices": []map[string]any{
					{"message": map[string]any{"content": "OpenAI chat ok"}, "finish_reason": "stop"},
				},
			})
		}))
		defer srv.Close()

		reg := NewRegistryWithOptions(config.AIConfig{
			DefaultProvider: "openai",
			OpenAIAPIKey:    "sk-openai-retry",
			OpenAIBaseURL:   srv.URL,
		}, srv.Client(), RegistryOptions{RetryPolicy: fastRetryPolicy()})

		res, err := reg.Chat(context.Background(), ChatRequest{
			Provider:      ProviderOpenAI,
			AllowFallback: BoolPtr(false),
			Messages:      []Message{{Role: "user", Content: "hi"}},
		})
		if err != nil || res.Reply != "OpenAI chat ok" || chatAttempts.Load() != 3 {
			t.Fatalf("expected OpenAI chat recovery on 3rd attempt, got res=%+v err=%v attempts=%d", res, err, chatAttempts.Load())
		}

		var streamed strings.Builder
		sRes, err := reg.ChatStream(context.Background(), ChatRequest{
			Provider:      ProviderOpenAI,
			AllowFallback: BoolPtr(false),
			Messages:      []Message{{Role: "user", Content: "hi stream"}},
		}, func(delta string, _ StreamDeltaMeta) {
			streamed.WriteString(delta)
		})
		if err != nil || streamed.String() != "OpenAI recovered" || sRes.Reply != "OpenAI recovered" || streamAttempts.Load() != 3 {
			t.Fatalf("expected OpenAI stream recovery on 3rd attempt, got res=%+v streamed=%q err=%v attempts=%d", sRes, streamed.String(), err, streamAttempts.Load())
		}
	})

	t.Run("Anthropic Chat and ChatStream recover from 429 HTTP-date and 502", func(t *testing.T) {
		var chatAttempts, streamAttempts atomic.Int32
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			isStream, _ := body["stream"].(bool)
			if isStream {
				n := streamAttempts.Add(1)
				if n == 1 {
					w.Header().Set("Retry-After", time.Now().UTC().Format(http.TimeFormat))
					http.Error(w, "rate limited", http.StatusTooManyRequests)
					return
				}
				w.Header().Set("Content-Type", "text/event-stream")
				fmt.Fprint(w, "data: {\"type\":\"content_block_delta\",\"delta\":{\"type\":\"text_delta\",\"text\":\"Claude recovered\"}}\n\n")
				return
			}
			n := chatAttempts.Add(1)
			if n == 1 {
				http.Error(w, "bad gateway", http.StatusBadGateway)
				return
			}
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"stop_reason": "end_turn",
				"content":     []map[string]any{{"type": "text", "text": "Anthropic chat ok"}},
			})
		}))
		defer srv.Close()

		reg := NewRegistryWithOptions(config.AIConfig{
			DefaultProvider:  "anthropic",
			AnthropicAPIKey:  "sk-ant-retry",
			AnthropicBaseURL: srv.URL,
		}, srv.Client(), RegistryOptions{RetryPolicy: fastRetryPolicy()})

		res, err := reg.Chat(context.Background(), ChatRequest{
			Provider:      ProviderAnthropic,
			AllowFallback: BoolPtr(false),
			Messages:      []Message{{Role: "user", Content: "hi"}},
		})
		if err != nil || res.Reply != "Anthropic chat ok" || chatAttempts.Load() != 2 {
			t.Fatalf("expected Anthropic chat recovery on 2nd attempt, got res=%+v err=%v attempts=%d", res, err, chatAttempts.Load())
		}

		var streamed strings.Builder
		sRes, err := reg.ChatStream(context.Background(), ChatRequest{
			Provider:      ProviderAnthropic,
			AllowFallback: BoolPtr(false),
			Messages:      []Message{{Role: "user", Content: "hi stream"}},
		}, func(delta string, _ StreamDeltaMeta) {
			streamed.WriteString(delta)
		})
		if err != nil || streamed.String() != "Claude recovered" || sRes.Reply != "Claude recovered" || streamAttempts.Load() != 2 {
			t.Fatalf("expected Anthropic stream recovery on 2nd attempt, got res=%+v streamed=%q err=%v attempts=%d", sRes, streamed.String(), err, streamAttempts.Load())
		}
	})

	t.Run("Gemini Chat and ChatStream recover from 503 and 504", func(t *testing.T) {
		var chatAttempts, streamAttempts atomic.Int32
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if strings.Contains(r.URL.Path, ":streamGenerateContent") {
				n := streamAttempts.Add(1)
				if n == 1 {
					http.Error(w, "gateway timeout", http.StatusGatewayTimeout)
					return
				}
				w.Header().Set("Content-Type", "text/event-stream")
				fmt.Fprint(w, "data: {\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"Gemini recovered\"}]},\"finishReason\":\"STOP\"}]}\n\n")
				return
			}
			n := chatAttempts.Add(1)
			if n == 1 {
				http.Error(w, "service unavailable", http.StatusServiceUnavailable)
				return
			}
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"candidates": []map[string]any{
					{"finishReason": "STOP", "content": map[string]any{"parts": []map[string]any{{"text": "Gemini chat ok"}}}},
				},
			})
		}))
		defer srv.Close()

		reg := NewRegistryWithOptions(config.AIConfig{
			DefaultProvider: "gemini",
			GeminiAPIKey:    "gem-retry-key",
			GeminiBaseURL:   srv.URL,
		}, srv.Client(), RegistryOptions{RetryPolicy: fastRetryPolicy()})

		res, err := reg.Chat(context.Background(), ChatRequest{
			Provider:      ProviderGemini,
			AllowFallback: BoolPtr(false),
			Messages:      []Message{{Role: "user", Content: "hi"}},
		})
		if err != nil || res.Reply != "Gemini chat ok" || chatAttempts.Load() != 2 {
			t.Fatalf("expected Gemini chat recovery on 2nd attempt, got res=%+v err=%v attempts=%d", res, err, chatAttempts.Load())
		}

		var streamed strings.Builder
		sRes, err := reg.ChatStream(context.Background(), ChatRequest{
			Provider:      ProviderGemini,
			AllowFallback: BoolPtr(false),
			Messages:      []Message{{Role: "user", Content: "hi stream"}},
		}, func(delta string, _ StreamDeltaMeta) {
			streamed.WriteString(delta)
		})
		if err != nil || streamed.String() != "Gemini recovered" || sRes.Reply != "Gemini recovered" || streamAttempts.Load() != 2 {
			t.Fatalf("expected Gemini stream recovery on 2nd attempt, got res=%+v streamed=%q err=%v attempts=%d", sRes, streamed.String(), err, streamAttempts.Load())
		}
	})
}

func TestResilience_ClientErrorsDoNotRetryAndCtxCancelAbortsBackoff(t *testing.T) {
	for _, code := range []int{400, 401, 403, 404, 422} {
		t.Run(fmt.Sprintf("HTTP_%d_no_retry", code), func(t *testing.T) {
			var attempts atomic.Int32
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				attempts.Add(1)
				http.Error(w, "client error", code)
			}))
			defer srv.Close()

			err := doAIJSONRequest(context.Background(), aiHTTPRequest{
				Client:     srv.Client(),
				Endpoint:   srv.URL,
				Body:       map[string]any{"x": 1},
				ErrorLabel: "Test API error",
				Retry:      fastRetryPolicy(),
			}, nil)
			if err == nil {
				t.Fatalf("expected error for HTTP %d", code)
			}
			if attempts.Load() != 1 {
				t.Fatalf("expected exactly 1 attempt for non-retryable HTTP %d, got %d", code, attempts.Load())
			}
			if IsRetryableError(err) {
				t.Fatalf("HTTP %d error must not be classified as retryable", code)
			}
		})
	}

	t.Run("ctx cancel aborts Retry-After backoff immediately", func(t *testing.T) {
		var attempts atomic.Int32
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			attempts.Add(1)
			w.Header().Set("Retry-After", "10")
			http.Error(w, "slow down", http.StatusTooManyRequests)
		}))
		defer srv.Close()

		ctx, cancel := context.WithTimeout(context.Background(), 40*time.Millisecond)
		defer cancel()

		start := time.Now()
		err := doAIJSONRequest(ctx, aiHTTPRequest{
			Client:     srv.Client(),
			Endpoint:   srv.URL,
			Body:       map[string]any{"x": 1},
			ErrorLabel: "Test API error",
			Retry: &RetryPolicy{
				MaxRetries:  3,
				BaseBackoff: 5 * time.Second,
				MaxBackoff:  15 * time.Second,
			},
		}, nil)
		elapsed := time.Since(start)
		if err == nil || !errors.Is(err, context.DeadlineExceeded) {
			t.Fatalf("expected context.DeadlineExceeded, got %v", err)
		}
		if elapsed > 500*time.Millisecond {
			t.Fatalf("expected backoff to abort immediately on ctx.Done(), took %v", elapsed)
		}
		if attempts.Load() != 1 {
			t.Fatalf("expected only 1 attempt before ctx cancel during backoff, got %d", attempts.Load())
		}
	})
}

func TestChatStream_ForbidsRetryAndFailoverAfterFirstDelta(t *testing.T) {
	var primaryCalls, backupCalls atomic.Int32

	primarySrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		primaryCalls.Add(1)
		hj, ok := w.(http.Hijacker)
		if !ok {
			t.Error("ResponseWriter does not support Hijacker")
			return
		}
		conn, buf, err := hj.Hijack()
		if err != nil {
			return
		}
		// Write chunked HTTP 200 response with one valid SSE delta, then abruptly close connection
		// without terminating chunk so the client reader encounters an unexpected EOF mid-stream.
		_, _ = buf.WriteString("HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nTransfer-Encoding: chunked\r\n\r\n")
		chunk := "data: {\"choices\":[{\"delta\":{\"content\":\"partial\"}}]}\n\n"
		_, _ = buf.WriteString(fmt.Sprintf("%x\r\n%s\r\n", len(chunk), chunk))
		_ = buf.Flush()
		_ = conn.Close()
	}))
	defer primarySrv.Close()

	backupSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		backupCalls.Add(1)
		w.Header().Set("Content-Type", "text/event-stream")
		fmt.Fprint(w, "data: {\"type\":\"content_block_delta\",\"delta\":{\"type\":\"text_delta\",\"text\":\"backup\"}}\n\n")
	}))
	defer backupSrv.Close()

	reg := NewRegistryWithOptions(config.AIConfig{
		DefaultProvider:  "openai",
		OpenAIAPIKey:     "sk-primary",
		OpenAIBaseURL:    primarySrv.URL,
		AnthropicAPIKey:  "sk-backup",
		AnthropicBaseURL: backupSrv.URL,
	}, primarySrv.Client(), RegistryOptions{
		RetryPolicy:   fastRetryPolicy(),
		FallbackOrder: []ProviderID{ProviderAnthropic},
	})

	var received []string
	_, err := reg.ChatStream(context.Background(), ChatRequest{
		Provider:      ProviderOpenAI,
		AllowFallback: BoolPtr(true),
		Messages:      []Message{{Role: "user", Content: "stream test"}},
	}, func(delta string, _ StreamDeltaMeta) {
		received = append(received, delta)
	})
	if err == nil {
		t.Fatal("expected stream error after abrupt mid-stream disconnect")
	}
	if len(received) != 1 || received[0] != "partial" {
		t.Fatalf("expected exactly one emitted delta 'partial', got %v", received)
	}
	if primaryCalls.Load() != 1 {
		t.Fatalf("must not retry primary after emitting first delta, got %d calls", primaryCalls.Load())
	}
	if backupCalls.Load() != 0 {
		t.Fatalf("must not failover to backup after emitting first delta, got %d calls", backupCalls.Load())
	}
}

func TestCircuitBreaker_StateMachineListProvidersAndOverrideIsolation(t *testing.T) {
	var nowMu sync.Mutex
	curTime := time.Date(2026, 6, 1, 12, 0, 0, 0, time.UTC)
	fakeNow := func() time.Time {
		nowMu.Lock()
		defer nowMu.Unlock()
		return curTime
	}
	advance := func(d time.Duration) {
		nowMu.Lock()
		curTime = curTime.Add(d)
		nowMu.Unlock()
	}

	var primaryFail atomic.Bool
	primaryFail.Store(true)
	var primaryCalls, backupCalls atomic.Int32

	primarySrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		primaryCalls.Add(1)
		if primaryFail.Load() {
			http.Error(w, "upstream overloaded", http.StatusServiceUnavailable)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"choices": []map[string]any{
				{"message": map[string]any{"content": "primary recovered"}, "finish_reason": "stop"},
			},
		})
	}))
	defer primarySrv.Close()

	backupSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		backupCalls.Add(1)
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"stop_reason": "end_turn",
			"content":     []map[string]any{{"type": "text", "text": "backup anthropic ok"}},
		})
	}))
	defer backupSrv.Close()

	reg := NewRegistryWithOptions(config.AIConfig{
		DefaultProvider:  "openai",
		OpenAIAPIKey:     "sk-server-openai",
		OpenAIBaseURL:    primarySrv.URL,
		AnthropicAPIKey:  "sk-server-anthropic",
		AnthropicBaseURL: backupSrv.URL,
	}, primarySrv.Client(), RegistryOptions{
		RetryPolicy: &RetryPolicy{MaxRetries: 0, BaseBackoff: time.Millisecond, MaxBackoff: time.Millisecond},
		CircuitBreaker: &CircuitBreakerConfig{
			FailureThreshold: 2,
			Cooldown:         10 * time.Second,
			Now:              fakeNow,
		},
		FallbackOrder: []ProviderID{ProviderAnthropic},
	})

	findStatus := func(id ProviderID) ProviderStatus {
		for _, p := range reg.ListProviders().Providers {
			if p.ID == id {
				return p
			}
		}
		t.Fatalf("provider %s not found in ListProviders", id)
		return ProviderStatus{}
	}

	// 0. Request-level APIKey override failures must NOT trip the global circuit breaker.
	for i := 0; i < 3; i++ {
		_, _ = reg.Chat(context.Background(), ChatRequest{
			Provider:      ProviderOpenAI,
			APIKey:        "sk-user-bad-override",
			AllowFallback: BoolPtr(false),
			Messages:      []Message{{Role: "user", Content: "override test"}},
		})
	}
	if st := findStatus(ProviderOpenAI); !st.Healthy {
		t.Fatalf("request-level override failures must not trip global circuit breaker, got %+v", st)
	}

	// 1. Two consecutive server-level 503 failures trip OpenAI breaker to Open and failover to Anthropic.
	for i := 0; i < 2; i++ {
		resp, err := reg.Chat(context.Background(), ChatRequest{
			Provider:      ProviderOpenAI,
			AllowFallback: BoolPtr(true),
			Messages:      []Message{{Role: "user", Content: "hello"}},
		})
		if err != nil || resp.Provider != ProviderAnthropic || !resp.UsedFallback {
			t.Fatalf("call %d: expected failover to anthropic, got resp=%+v err=%v", i, resp, err)
		}
	}

	openStatus := findStatus(ProviderOpenAI)
	if openStatus.Healthy || !strings.Contains(strings.ToLower(openStatus.Reason), "circuit breaker open") {
		t.Fatalf("expected OpenAI Healthy=false with open reason in ListProviders, got %+v", openStatus)
	}
	if active := reg.ListProviders().ActiveProvider; active != ProviderAnthropic {
		t.Fatalf("expected ActiveProvider=anthropic while openai is open, got %s", active)
	}

	// 2. While Open (within cooldown), primary must be skipped completely (0 new calls to primary).
	callsBeforeSkip := primaryCalls.Load()
	resp, err := reg.Chat(context.Background(), ChatRequest{
		Provider:      ProviderOpenAI,
		AllowFallback: BoolPtr(true),
		Messages:      []Message{{Role: "user", Content: "during cooldown"}},
	})
	if err != nil || resp.Provider != ProviderAnthropic || primaryCalls.Load() != callsBeforeSkip {
		t.Fatalf("expected immediate skip of open primary, got resp=%+v err=%v primaryCalls=%d (was %d)",
			resp, err, primaryCalls.Load(), callsBeforeSkip)
	}

	// 3. Advance clock past cooldown -> Half-Open -> probe fails -> re-opens circuit.
	advance(11 * time.Second)
	if st := findStatus(ProviderOpenAI); st.Healthy {
		t.Fatalf("expected OpenAI still unhealthy in half-open before probe succeeds, got %+v", st)
	}
	resp, err = reg.Chat(context.Background(), ChatRequest{
		Provider:      ProviderOpenAI,
		AllowFallback: BoolPtr(true),
		Messages:      []Message{{Role: "user", Content: "failed probe"}},
	})
	if err != nil || resp.Provider != ProviderAnthropic || primaryCalls.Load() != callsBeforeSkip+1 {
		t.Fatalf("expected 1 half-open probe then failover, got resp=%+v err=%v calls=%d", resp, err, primaryCalls.Load())
	}
	if st := findStatus(ProviderOpenAI); st.Healthy {
		t.Fatalf("expected OpenAI re-opened after failed probe, got %+v", st)
	}

	// 4. Advance clock past cooldown again, primary recovers -> Half-Open probe succeeds -> Closed (Healthy: true).
	primaryFail.Store(false)
	advance(11 * time.Second)
	resp, err = reg.Chat(context.Background(), ChatRequest{
		Provider:      ProviderOpenAI,
		AllowFallback: BoolPtr(true),
		Messages:      []Message{{Role: "user", Content: "recovery probe"}},
	})
	if err != nil || resp.Provider != ProviderOpenAI || resp.UsedFallback || resp.Reply != "primary recovered" {
		t.Fatalf("expected primary recovery on half-open probe, got resp=%+v err=%v", resp, err)
	}
	if st := findStatus(ProviderOpenAI); !st.Healthy {
		t.Fatalf("expected OpenAI Healthy=true after successful probe, got %+v", st)
	}

	// 5. Concurrency safety under -race.
	var wg sync.WaitGroup
	mgr := NewCircuitBreakerManager(CircuitBreakerConfig{FailureThreshold: 3, Cooldown: 50 * time.Millisecond})
	for i := 0; i < 16; i++ {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			for j := 0; j < 20; j++ {
				allowed, isProbe := mgr.Allow(ProviderOpenAI)
				if allowed {
					if (idx+j)%3 == 0 {
						mgr.RecordFailure(ProviderOpenAI, "503")
					} else if isProbe && (idx+j)%5 == 0 {
						mgr.CancelProbe(ProviderOpenAI)
					} else {
						mgr.RecordSuccess(ProviderOpenAI)
					}
				}
				_ = mgr.Snapshot(ProviderOpenAI)
			}
		}(i)
	}
	wg.Wait()
}

func TestRegistry_FailoverParameterIsolationMockFallbackAndTestConnection(t *testing.T) {
	primarySecret := "sk-primary-secret-leak-check"
	var backupReceivedAuth, backupReceivedModel string
	var backupCalls atomic.Int32
	var backupFail atomic.Bool

	primarySrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusServiceUnavailable)
		fmt.Fprintf(w, "primary down for key %s", primarySecret)
	}))
	defer primarySrv.Close()

	backupSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		backupCalls.Add(1)
		backupReceivedAuth = r.Header.Get("x-api-key")
		var body map[string]any
		_ = json.NewDecoder(r.Body).Decode(&body)
		backupReceivedModel, _ = body["model"].(string)
		if backupFail.Load() {
			http.Error(w, "backup also down", http.StatusServiceUnavailable)
			return
		}
		if stream, _ := body["stream"].(bool); stream {
			w.Header().Set("Content-Type", "text/event-stream")
			fmt.Fprint(w, "data: {\"type\":\"content_block_delta\",\"delta\":{\"type\":\"text_delta\",\"text\":\"backup stream ok\"}}\n\n")
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"stop_reason": "end_turn",
			"content":     []map[string]any{{"type": "text", "text": "backup chat ok"}},
		})
	}))
	defer backupSrv.Close()

	t.Setenv("AI_FALLBACK_ORDER", "anthropic,gemini")
	reg := NewRegistryWithOptions(config.AIConfig{
		DefaultProvider:  "openai",
		OpenAIAPIKey:     primarySecret,
		OpenAIBaseURL:    primarySrv.URL,
		OpenAIModel:      "gpt-4o-mini",
		AnthropicAPIKey:  "sk-backup-anthropic-real",
		AnthropicBaseURL: backupSrv.URL,
		AnthropicModel:   "claude-3-5-sonnet-latest",
	}, primarySrv.Client(), RegistryOptions{
		RetryPolicy: &RetryPolicy{MaxRetries: 0, BaseBackoff: time.Millisecond, MaxBackoff: time.Millisecond},
	})

	// 1. Failover resets primary-specific Model, APIKey, BaseURL and sanitizes FallbackReason.
	resp, err := reg.Chat(context.Background(), ChatRequest{
		Provider:      ProviderOpenAI,
		Model:         "gpt-4o-primary-only",
		APIKey:        primarySecret,
		BaseURL:       primarySrv.URL,
		AllowFallback: BoolPtr(true),
		Messages:      []Message{{Role: "user", Content: "test failover"}},
	})
	if err != nil {
		t.Fatalf("expected failover to succeed, got err=%v", err)
	}
	if resp.Provider != ProviderAnthropic || resp.RequestedProvider != ProviderOpenAI || !resp.UsedFallback {
		t.Fatalf("unexpected failover metadata: %+v", resp)
	}
	if backupReceivedAuth != "sk-backup-anthropic-real" {
		t.Fatalf("expected backup server API key, got %q", backupReceivedAuth)
	}
	if backupReceivedModel != "claude-3-5-sonnet-latest" {
		t.Fatalf("expected backup default model (primary model reset), got %q", backupReceivedModel)
	}
	if strings.Contains(resp.FallbackReason, primarySecret) || !strings.Contains(resp.FallbackReason, "[REDACTED]") {
		t.Fatalf("FallbackReason must redact secret, got %q", resp.FallbackReason)
	}

	// 2. ChatStream also fails over to backup external provider before emitting first delta.
	var streamBuf strings.Builder
	var deltaProvider ProviderID
	sResp, err := reg.ChatStream(context.Background(), ChatRequest{
		Provider:      ProviderOpenAI,
		AllowFallback: BoolPtr(true),
		Messages:      []Message{{Role: "user", Content: "test stream failover"}},
	}, func(delta string, meta StreamDeltaMeta) {
		deltaProvider = meta.Provider
		streamBuf.WriteString(delta)
	})
	if err != nil || sResp.Provider != ProviderAnthropic || deltaProvider != ProviderAnthropic || streamBuf.String() != "backup stream ok" {
		t.Fatalf("unexpected stream failover result: resp=%+v deltaProvider=%s buf=%q err=%v", sResp, deltaProvider, streamBuf.String(), err)
	}

	// 3. TestConnection MUST disable failover and strictly test target provider.
	backupBefore := backupCalls.Load()
	tcRes := reg.TestConnection(context.Background(), TestConnectionRequest{
		Provider: "openai",
	})
	if tcRes.OK || tcRes.Provider != ProviderOpenAI {
		t.Fatalf("expected TestConnection to fail on openai without failover, got %+v", tcRes)
	}
	if backupCalls.Load() != backupBefore {
		t.Fatalf("TestConnection must never invoke backup provider, backupCalls increased from %d to %d", backupBefore, backupCalls.Load())
	}
	if strings.Contains(tcRes.Error, primarySecret) {
		t.Fatalf("TestConnection error leaked secret: %q", tcRes.Error)
	}

	// 4. When ALL configured external providers fail, MUST return explicit error instead of silently falling back to Mock.
	backupFail.Store(true)
	_, err = reg.Chat(context.Background(), ChatRequest{
		Provider:      ProviderOpenAI,
		AllowFallback: BoolPtr(true),
		Messages:      []Message{{Role: "user", Content: "all down"}},
	})
	if err == nil {
		t.Fatalf("expected explicit error when all configured external providers fail, not silent mock fallback")
	}
	if strings.Contains(err.Error(), primarySecret) {
		t.Fatalf("error leaked primarySecret: %q", err.Error())
	}
}

func TestChatWithToolsStream_ReActMemoryAndAlternatingLoopDetection(t *testing.T) {
	t.Run("Remembers ReAct downgrade across 3-step loop (native tools sent only once)", func(t *testing.T) {
		var nativeAttempts, reactCalls atomic.Int32
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			if _, hasTools := body["tools"]; hasTools {
				nativeAttempts.Add(1)
				w.WriteHeader(http.StatusBadRequest)
				_, _ = w.Write([]byte(`{"error":{"type":"invalid_request_error","message":"This model does not support tools"}}`))
				return
			}
			n := reactCalls.Add(1)
			var content string
			switch n {
			case 1:
				content = `{"type":"tool_call","tool":"step_one","arguments":{"k":"1"}}`
			case 2:
				content = `{"type":"tool_call","tool":"step_two","arguments":{"k":"2"}}`
			default:
				content = `{"type":"final","reply":"三步 ReAct 完成"}`
			}
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"choices": []map[string]any{
					{"message": map[string]any{"role": "assistant", "content": content}, "finish_reason": "stop"},
				},
			})
		}))
		defer srv.Close()

		reg := NewRegistryWithOptions(config.AIConfig{
			DefaultProvider: "openai",
			OpenAIAPIKey:    "sk-react-mem",
			OpenAIBaseURL:   srv.URL,
		}, srv.Client(), RegistryOptions{RetryPolicy: fastRetryPolicy()})

		resp, err := reg.ChatWithToolsStream(context.Background(), ChatRequest{
			Provider:      ProviderOpenAI,
			AllowFallback: BoolPtr(false),
			Messages:      []Message{{Role: "user", Content: "执行两步查询"}},
			Tools: []ToolDefinition{
				{Name: "step_one", Description: "first", Parameters: ToolParameterSchema{Type: "object"}},
				{Name: "step_two", Description: "second", Parameters: ToolParameterSchema{Type: "object"}},
			},
		}, func(_ context.Context, tc ToolCall, _ int, _ string) (ToolExecutionOutcome, error) {
			return ToolExecutionOutcome{Output: `{"ok":true,"tool":"` + tc.Name + `"}`}, nil
		}, nil)
		if err != nil {
			t.Fatalf("ChatWithToolsStream failed: %v", err)
		}
		if resp.Reply != "三步 ReAct 完成" || len(resp.ToolTrace) != 2 {
			t.Fatalf("unexpected response: %+v", resp)
		}
		if nativeAttempts.Load() != 1 {
			t.Fatalf("expected native tools attempted only ONCE (step 1), got %d attempts", nativeAttempts.Load())
		}
		if reactCalls.Load() != 3 {
			t.Fatalf("expected 3 ReAct calls (step 1, step 2, final step 3), got %d", reactCalls.Load())
		}
	})

	t.Run("Detects alternating A -> B -> A -> B tool loop and exits with loop_detected", func(t *testing.T) {
		var step atomic.Int32
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			n := step.Add(1)
			toolName := "toolA"
			if n%2 == 0 {
				toolName = "toolB"
			}
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"choices": []map[string]any{
					{
						"finish_reason": "tool_calls",
						"message": map[string]any{
							"role":    "assistant",
							"content": "",
							"tool_calls": []map[string]any{
								{
									"id":   fmt.Sprintf("tc_%d", n),
									"type": "function",
									"function": map[string]any{
										"name":      toolName,
										"arguments": `{"q":"same"}`,
									},
								},
							},
						},
					},
				},
			})
		}))
		defer srv.Close()

		reg := NewRegistryWithOptions(config.AIConfig{
			DefaultProvider: "openai",
			OpenAIAPIKey:    "sk-loop-detect",
			OpenAIBaseURL:   srv.URL,
		}, srv.Client(), RegistryOptions{RetryPolicy: fastRetryPolicy()})

		resp, err := reg.ChatWithToolsStream(context.Background(), ChatRequest{
			Provider:       ProviderOpenAI,
			AllowFallback:  BoolPtr(false),
			MaxSteps:       8,
			ToolLoopConfig: &MultiStepConfig{MaxSteps: 8, MaxDuplicateCalls: 2},
			Messages:       []Message{{Role: "user", Content: "循环测试"}},
			Tools: []ToolDefinition{
				{Name: "toolA", Description: "A", Parameters: ToolParameterSchema{Type: "object"}},
				{Name: "toolB", Description: "B", Parameters: ToolParameterSchema{Type: "object"}},
			},
		}, func(_ context.Context, tc ToolCall, _ int, _ string) (ToolExecutionOutcome, error) {
			return ToolExecutionOutcome{Output: `{"from":"` + tc.Name + `"}`}, nil
		}, nil)
		if err != nil {
			t.Fatalf("ChatWithToolsStream returned error: %v", err)
		}
		if resp.FinishReason != "loop_detected" {
			t.Fatalf("expected finishReason=loop_detected on A->B->A->B cycle, got %q (steps=%d)", resp.FinishReason, step.Load())
		}
		if step.Load() != 4 {
			t.Fatalf("expected early exit on 4th step (A, B, A, B), got %d steps", step.Load())
		}
	})
}

func TestAnthropicAndGemini_ProtocolAlignment(t *testing.T) {
	t.Run("Anthropic merges consecutive user plain text, image, and tool_result messages", func(t *testing.T) {
		serialized := serializeAnthropicMessages([]Message{
			{Role: "system", Content: "sys"},
			{Role: "user", Content: "第一条纯文本"},
			{Role: "user", Content: "第二条纯文本"},
			{Role: "user", Content: "带图片", ImageDataURL: samplePNGDataURL},
			{Role: "assistant", Content: "收到"},
			{Role: "user", Content: "再查一次"},
			{Role: "tool", ToolCallID: "tu_1", Content: `{"ok":true}`},
		})
		if len(serialized) != 3 {
			t.Fatalf("expected 3 alternating messages (user, assistant, user), got %d: %+v", len(serialized), serialized)
		}
		if serialized[0]["role"] != "user" || serialized[1]["role"] != "assistant" || serialized[2]["role"] != "user" {
			t.Fatalf("unexpected roles: %+v", serialized)
		}
		firstBlocks, ok := serialized[0]["content"].([]any)
		if !ok || len(firstBlocks) != 4 {
			t.Fatalf("expected 4 merged blocks in first user turn (text, text, image, text), got %T %+v", serialized[0]["content"], serialized[0]["content"])
		}
		lastBlocks, ok := serialized[2]["content"].([]any)
		if !ok || len(lastBlocks) != 2 {
			t.Fatalf("expected 2 merged blocks in second user turn (text + tool_result), got %T %+v", serialized[2]["content"], serialized[2]["content"])
		}
	})

	t.Run("Anthropic max_tokens uses configurable default 4096, env override, and per-request override", func(t *testing.T) {
		t.Setenv("AI_ANTHROPIC_MAX_TOKENS", "")
		t.Setenv("ANTHROPIC_MAX_TOKENS", "")
		pDefault := NewAnthropicProvider(config.AIConfig{AnthropicAPIKey: "k"}, nil)
		bodyDefault := pDefault.buildBody(ChatRequest{Messages: []Message{{Role: "user", Content: "hi"}}}, "claude-3-5-sonnet-latest", false)
		if bodyDefault["max_tokens"] != DefaultAnthropicMaxTokens {
			t.Fatalf("expected default max_tokens=%d, got %v", DefaultAnthropicMaxTokens, bodyDefault["max_tokens"])
		}

		bodyOverride := pDefault.buildBody(ChatRequest{MaxTokens: 8192, Messages: []Message{{Role: "user", Content: "hi"}}}, "claude-3-5-sonnet-latest", false)
		if bodyOverride["max_tokens"] != 8192 {
			t.Fatalf("expected per-request max_tokens=8192, got %v", bodyOverride["max_tokens"])
		}

		t.Setenv("AI_ANTHROPIC_MAX_TOKENS", "6144")
		pEnv := NewAnthropicProvider(config.AIConfig{AnthropicAPIKey: "k"}, nil)
		bodyEnv := pEnv.buildBody(ChatRequest{Messages: []Message{{Role: "user", Content: "hi"}}}, "claude-3-5-sonnet-latest", false)
		if bodyEnv["max_tokens"] != 6144 {
			t.Fatalf("expected env-configured max_tokens=6144, got %v", bodyEnv["max_tokens"])
		}
	})

	t.Run("Gemini merges parallel tool messages into a single user turn with multiple functionResponse parts", func(t *testing.T) {
		contents := serializeGeminiContents([]Message{
			{Role: "system", Content: "sys"},
			{Role: "user", Content: "并行查两项数据"},
			{
				Role: "assistant",
				ToolCalls: []ToolCall{
					{ID: "tc_1", Name: "get_weather", Arguments: map[string]any{"city": "Wuhan"}},
					{ID: "tc_2", Name: "get_time", Arguments: map[string]any{"tz": "Asia/Shanghai"}},
				},
			},
			{Role: "tool", ToolCallID: "tc_1", ToolName: "get_weather", Content: `{"temp":26}`},
			{Role: "tool", ToolCallID: "tc_2", ToolName: "get_time", Content: `{"hour":10}`},
		})

		if len(contents) != 3 {
			t.Fatalf("expected 3 content turns (user, model, merged user tool responses), got %d: %+v", len(contents), contents)
		}
		if contents[2]["role"] != "user" {
			t.Fatalf("expected 3rd turn role=user, got %v", contents[2]["role"])
		}
		parts, ok := contents[2]["parts"].([]any)
		if !ok || len(parts) != 2 {
			t.Fatalf("expected 2 merged functionResponse parts in single user turn, got %+v", contents[2]["parts"])
		}
		fr0 := parts[0].(map[string]any)["functionResponse"].(map[string]any)
		fr1 := parts[1].(map[string]any)["functionResponse"].(map[string]any)
		if fr0["name"] != "get_weather" || fr1["name"] != "get_time" {
			t.Fatalf("unexpected functionResponse order/names: %+v, %+v", fr0, fr1)
		}
	})
}
