package ai

import (
	"context"
	"errors"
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

func TestThreeVendors_ToolModeRealTimeStreamingAndPartialDisconnect(t *testing.T) {
	tools := []ToolDefinition{{
		Name:        "search_knowledge",
		Description: "检索知识点",
		Parameters:  ToolParameterSchema{Type: "object"},
	}}

	type vendorCase struct {
		name     string
		provider ProviderID
		writeOne func(w http.ResponseWriter, text string, final bool)
		buildCfg func(url string) config.AIConfig
	}

	cases := []vendorCase{
		{
			name:     "OpenAI",
			provider: ProviderOpenAI,
			writeOne: func(w http.ResponseWriter, text string, final bool) {
				if final {
					_, _ = fmt.Fprintf(w, "data: {\"choices\":[{\"delta\":{\"content\":%q},\"finish_reason\":\"stop\"}]}\n\n", text)
					_, _ = fmt.Fprint(w, "data: [DONE]\n\n")
					return
				}
				_, _ = fmt.Fprintf(w, "data: {\"choices\":[{\"delta\":{\"content\":%q}}]}\n\n", text)
			},
			buildCfg: func(url string) config.AIConfig {
				return config.AIConfig{DefaultProvider: "openai", OpenAIAPIKey: "sk-test", OpenAIBaseURL: url, OpenAIModel: "gpt-4o-mini"}
			},
		},
		{
			name:     "Anthropic",
			provider: ProviderAnthropic,
			writeOne: func(w http.ResponseWriter, text string, final bool) {
				_, _ = fmt.Fprintf(w, "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"text_delta\",\"text\":%q}}\n\n", text)
				if final {
					_, _ = fmt.Fprint(w, "event: message_delta\ndata: {\"type\":\"message_delta\",\"delta\":{\"stop_reason\":\"end_turn\"},\"usage\":{\"output_tokens\":8}}\n\n")
					_, _ = fmt.Fprint(w, "event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n")
				}
			},
			buildCfg: func(url string) config.AIConfig {
				return config.AIConfig{DefaultProvider: "anthropic", AnthropicAPIKey: "sk-ant-test", AnthropicBaseURL: url, AnthropicModel: "claude-3-5-sonnet-latest"}
			},
		},
		{
			name:     "Gemini",
			provider: ProviderGemini,
			writeOne: func(w http.ResponseWriter, text string, final bool) {
				if final {
					_, _ = fmt.Fprintf(w, "data: {\"candidates\":[{\"content\":{\"parts\":[{\"text\":%q}]},\"finishReason\":\"STOP\"}]}\n\n", text)
					return
				}
				_, _ = fmt.Fprintf(w, "data: {\"candidates\":[{\"content\":{\"parts\":[{\"text\":%q}]}}]}\n\n", text)
			},
			buildCfg: func(url string) config.AIConfig {
				return config.AIConfig{DefaultProvider: "gemini", GeminiAPIKey: "gem-test", GeminiBaseURL: url, GeminiModel: "gemini-2.5-flash"}
			},
		},
	}

	for _, tc := range cases {
		t.Run(tc.name+"_携带工具定义时首帧即时透传且记录双口径TTFT", func(t *testing.T) {
			releaseSecond := make(chan struct{})
			firstDeltaSeen := make(chan string, 1)

			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "text/event-stream")
				flusher, _ := w.(http.Flusher)
				tc.writeOne(w, "首包实时", false)
				flusher.Flush()
				select {
				case <-releaseSecond:
				case <-time.After(2 * time.Second):
				}
				tc.writeOne(w, "尾包完成", true)
				flusher.Flush()
			}))
			defer srv.Close()

			reg := NewRegistry(tc.buildCfg(srv.URL), srv.Client())
			var capturedUsage UsageEvent
			reg.SetUsageHook(func(_ context.Context, ev UsageEvent) {
				capturedUsage = ev
			})

			var mu sync.Mutex
			var deltas []string
			done := make(chan struct {
				resp ChatResponse
				err  error
			}, 1)
			go func() {
				resp, err := reg.ChatWithToolsStream(context.Background(), ChatRequest{
					Provider:      tc.provider,
					AllowFallback: new(false),
					Messages:      []Message{{Role: "user", Content: "请讲解二次函数"}},
					Tools:         tools,
					ToolChoice:    "auto",
				}, func(_ context.Context, _ ToolCall, _ int, _ string) (ToolExecutionOutcome, error) {
					return ToolExecutionOutcome{Output: "ok"}, nil
				}, func(delta string, _ StreamDeltaMeta) {
					if delta == "" {
						return
					}
					mu.Lock()
					deltas = append(deltas, delta)
					mu.Unlock()
					if delta == "首包实时" {
						select {
						case firstDeltaSeen <- delta:
						default:
						}
					}
				})
				done <- struct {
					resp ChatResponse
					err  error
				}{resp: resp, err: err}
			}()

			select {
			case <-firstDeltaSeen:
				close(releaseSecond)
			case <-time.After(1 * time.Second):
				close(releaseSecond)
				t.Fatalf("[%s] 携带工具定义时首帧未在流结束前即时触发 onDelta", tc.name)
			}

			out := <-done
			if out.err != nil {
				t.Fatalf("[%s] ChatWithToolsStream 失败: %v", tc.name, out.err)
			}
			mu.Lock()
			joined := strings.Join(deltas, "")
			mu.Unlock()
			if joined != "首包实时尾包完成" || out.resp.Reply != "首包实时尾包完成" {
				t.Fatalf("[%s] 流式输出不一致: joined=%q reply=%q", tc.name, joined, out.resp.Reply)
			}
			if out.resp.Usage.UpstreamTTFTMs <= 0 || out.resp.Usage.ClientTTFTMs <= 0 || capturedUsage.UpstreamTTFTMs <= 0 || capturedUsage.ClientTTFTMs <= 0 {
				t.Fatalf("[%s] 双口径 TTFT 未正确记录: resp=%+v hook=%+v", tc.name, out.resp.Usage, capturedUsage)
			}
		})

		t.Run(tc.name+"_流中途断开保留已输出部分内容", func(t *testing.T) {
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				hj, ok := w.(http.Hijacker)
				if !ok {
					t.Error("ResponseWriter does not support Hijacker")
					return
				}
				conn, buf, err := hj.Hijack()
				if err != nil {
					return
				}
				_, _ = buf.WriteString("HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nTransfer-Encoding: chunked\r\n\r\n")
				var sb strings.Builder
				switch tc.provider {
				case ProviderOpenAI:
					sb.WriteString("data: {\"choices\":[{\"delta\":{\"content\":\"已生成前半段\"}}]}\n\n")
				case ProviderAnthropic:
					sb.WriteString("event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"text_delta\",\"text\":\"已生成前半段\"}}\n\n")
				case ProviderGemini:
					sb.WriteString("data: {\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"已生成前半段\"}]}}]}\n\n")
				}
				chunk := sb.String()
				_, _ = buf.WriteString(fmt.Sprintf("%x\r\n%s\r\n", len(chunk), chunk))
				_ = buf.Flush()
				_ = conn.Close()
			}))
			defer srv.Close()

			reg := NewRegistry(tc.buildCfg(srv.URL), srv.Client())
			var deltas []string
			_, err := reg.ChatWithToolsStream(context.Background(), ChatRequest{
				Provider:      tc.provider,
				AllowFallback: new(false),
				Messages:      []Message{{Role: "user", Content: "请输出长文本"}},
				Tools:         tools,
				ToolChoice:    "auto",
			}, func(_ context.Context, _ ToolCall, _ int, _ string) (ToolExecutionOutcome, error) {
				return ToolExecutionOutcome{Output: "ok"}, nil
			}, func(delta string, _ StreamDeltaMeta) {
				if delta != "" {
					deltas = append(deltas, delta)
				}
			})
			if err == nil {
				t.Fatalf("[%s] 预期流中途断开返回错误", tc.name)
			}
			if strings.Join(deltas, "") != "已生成前半段" {
				t.Fatalf("[%s] 流中断时应保留已实时输出内容，实际=%v", tc.name, deltas)
			}
		})
	}
}

func TestUpstreamTimeoutVsCallerCancel_RetryAndCircuitBreakerHalfOpen(t *testing.T) {
	origNonStreamTimeout := defaultNonStreamTimeout
	defaultNonStreamTimeout = 45 * time.Millisecond
	defer func() { defaultNonStreamTimeout = origNonStreamTimeout }()

	var serverHits atomic.Int32
	slowSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		serverHits.Add(1)
		select {
		case <-time.After(300 * time.Millisecond):
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"choices":[{"message":{"content":"too late"}}]}`))
		case <-r.Context().Done():
		}
	}))
	defer slowSrv.Close()

	t.Run("调用方 ctx 主动取消或超时判定不可重试且不计入熔断", func(t *testing.T) {
		reg := NewRegistryWithOptions(config.AIConfig{
			DefaultProvider: "openai",
			OpenAIAPIKey:    "sk-test",
			OpenAIBaseURL:   slowSrv.URL,
		}, slowSrv.Client(), RegistryOptions{
			RetryPolicy: &RetryPolicy{MaxRetries: 0, BaseBackoff: time.Millisecond, MaxBackoff: time.Millisecond},
			CircuitBreaker: &CircuitBreakerConfig{
				FailureThreshold: 2,
				Cooldown:         50 * time.Millisecond,
			},
		})

		// 1) 调用方主动 cancel
		cancelCtx, cancel := context.WithCancel(context.Background())
		go func() {
			time.Sleep(15 * time.Millisecond)
			cancel()
		}()
		err := doAIJSONRequest(cancelCtx, aiHTTPRequest{
			Client:     slowSrv.Client(),
			Endpoint:   slowSrv.URL,
			Body:       map[string]any{"x": 1},
			ErrorLabel: "OpenAI API error",
			Retry:      &RetryPolicy{MaxRetries: 0},
		}, nil)
		if !errors.Is(err, context.Canceled) {
			t.Fatalf("期望 context.Canceled，实际: %v", err)
		}
		if IsRetryableError(err) {
			t.Fatalf("调用方取消不应被判定为可重试: %v", err)
		}
		if shouldRecordCircuitFailure(cancelCtx, err) {
			t.Fatalf("调用方取消不应计入熔断器失败")
		}

		// 2) 调用方自带更短的 deadline
		callerTimeoutCtx, timeoutCancel := context.WithTimeout(context.Background(), 15*time.Millisecond)
		defer timeoutCancel()
		_, chatErr := reg.Chat(callerTimeoutCtx, ChatRequest{
			Provider:      ProviderOpenAI,
			AllowFallback: new(false),
			Messages:      []Message{{Role: "user", Content: "hi"}},
		})
		if chatErr == nil {
			t.Fatal("预期调用方超时返回错误")
		}
		snap := reg.breakers.Snapshot(ProviderOpenAI)
		if snap.State != CircuitClosed || snap.ConsecutiveFailures != 0 {
			t.Fatalf("调用方超时不应计入熔断失败，实际状态=%+v", snap)
		}
	})

	t.Run("内部上游超时判定可重试并打开熔断器且半开探测超时立即重开", func(t *testing.T) {
		var nowMu sync.Mutex
		now := time.Date(2026, 12, 26, 12, 0, 0, 0, time.UTC)
		nowFn := func() time.Time {
			nowMu.Lock()
			defer nowMu.Unlock()
			return now
		}
		advance := func(d time.Duration) {
			nowMu.Lock()
			now = now.Add(d)
			nowMu.Unlock()
		}

		// 直接验证 doAIJSONRequest 返回的结构化 UpstreamTimeoutError
		rawErr := doAIJSONRequest(context.Background(), aiHTTPRequest{
			Client:     slowSrv.Client(),
			Endpoint:   slowSrv.URL,
			Body:       map[string]any{"x": 1},
			ErrorLabel: "OpenAI API error",
			Retry:      &RetryPolicy{MaxRetries: 0},
		}, nil)
		timeoutErr, ok := errors.AsType[*UpstreamTimeoutError](rawErr)
		if !ok || timeoutErr.Kind != TimeoutKindUpstreamRequest {
			t.Fatalf("期望返回 UpstreamTimeoutError(upstream_timeout)，实际: %T %v", rawErr, rawErr)
		}
		if !IsRetryableError(rawErr) || !shouldRecordCircuitFailure(context.Background(), rawErr) {
			t.Fatalf("内部上游超时必须判定为可重试且计入熔断失败: err=%v", rawErr)
		}

		reg := NewRegistryWithOptions(config.AIConfig{
			DefaultProvider: "openai",
			OpenAIAPIKey:    "sk-test",
			OpenAIBaseURL:   slowSrv.URL,
		}, slowSrv.Client(), RegistryOptions{
			RetryPolicy: &RetryPolicy{MaxRetries: 0, BaseBackoff: time.Millisecond, MaxBackoff: time.Millisecond},
			CircuitBreaker: &CircuitBreakerConfig{
				FailureThreshold: 2,
				Cooldown:         30 * time.Second,
				Now:              nowFn,
			},
		})

		// 连续 2 次内部超时 -> 熔断器打开
		for i := 1; i <= 2; i++ {
			_, err := reg.Chat(context.Background(), ChatRequest{
				Provider:      ProviderOpenAI,
				AllowFallback: new(false),
				Messages:      []Message{{Role: "user", Content: "hang"}},
			})
			if err == nil {
				t.Fatalf("第 %d 次预期超时失败", i)
			}
		}
		snap := reg.breakers.Snapshot(ProviderOpenAI)
		if snap.State != CircuitOpen || snap.ConsecutiveFailures != 2 {
			t.Fatalf("连续 2 次内部超时后熔断器应为 Open，实际: %+v", snap)
		}

		// 冷却期到达 -> 进入 Half-Open
		advance(31 * time.Second)
		if halfSnap := reg.breakers.Snapshot(ProviderOpenAI); halfSnap.State != CircuitHalfOpen {
			t.Fatalf("冷却期后预期 Half-Open，实际: %+v", halfSnap)
		}

		// 半开探测再次超时 -> 立即重开熔断器（而不是 CancelProbe）
		_, err := reg.Chat(context.Background(), ChatRequest{
			Provider:      ProviderOpenAI,
			AllowFallback: new(false),
			Messages:      []Message{{Role: "user", Content: "half-open probe"}},
		})
		if err == nil {
			t.Fatal("半开探测预期超时失败")
		}
		reopenedSnap := reg.breakers.Snapshot(ProviderOpenAI)
		if reopenedSnap.State != CircuitOpen || reopenedSnap.ConsecutiveFailures != 3 {
			t.Fatalf("半开探测超时后熔断器应立即重开，实际: %+v", reopenedSnap)
		}
	})
}

func TestConsumeSSEStream_HeartbeatsDoNotResetIdleAndTotalTimeoutCap(t *testing.T) {
	t.Run("持续发送空行和注释心跳不重置空闲计时，触发结构化空闲超时并计入熔断", func(t *testing.T) {
		origIdle := defaultStreamIdleTimeout
		origTotal := defaultStreamTotalTimeout
		defaultStreamIdleTimeout = 70 * time.Millisecond
		defaultStreamTotalTimeout = 2 * time.Second
		defer func() {
			defaultStreamIdleTimeout = origIdle
			defaultStreamTotalTimeout = origTotal
		}()

		pr, pw := io.Pipe()
		stopWriter := make(chan struct{})
		go func() {
			defer pw.Close()
			ticker := time.NewTicker(15 * time.Millisecond)
			defer ticker.Stop()
			for {
				select {
				case <-stopWriter:
					return
				case <-ticker.C:
					if _, err := io.WriteString(pw, "\n: keep-alive\nevent: ping\ndata: \n\n"); err != nil {
						return
					}
				}
			}
		}()
		defer close(stopWriter)

		start := time.Now()
		err := consumeSSEStream(context.Background(), pr, "OpenAI stream error", func(_, _ string) error {
			t.Errorf("空行与注释心跳不应触发 onEvent")
			return nil
		})
		elapsed := time.Since(start)
		if err == nil {
			t.Fatal("预期仅发送心跳和空行时触发空闲超时")
		}
		timeoutErr, ok := errors.AsType[*UpstreamTimeoutError](err)
		if !ok || timeoutErr.Kind != TimeoutKindStreamIdle {
			t.Fatalf("期望 UpstreamTimeoutError(stream_idle_timeout)，实际: %T %v", err, err)
		}
		if !IsRetryableError(err) || !shouldRecordCircuitFailure(context.Background(), err) {
			t.Fatalf("流式空闲超时应可重试且计入熔断失败: %v", err)
		}
		if elapsed > 500*time.Millisecond {
			t.Fatalf("空闲超时等待过长（疑似被心跳重置）: %v", elapsed)
		}
	})

	t.Run("缓慢滴流超过流式总超时上限时强制中止并释放连接", func(t *testing.T) {
		origIdle := defaultStreamIdleTimeout
		origTotal := defaultStreamTotalTimeout
		defaultStreamIdleTimeout = 200 * time.Millisecond
		defaultStreamTotalTimeout = 120 * time.Millisecond
		defer func() {
			defaultStreamIdleTimeout = origIdle
			defaultStreamTotalTimeout = origTotal
		}()

		serverDone := make(chan struct{})
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			defer close(serverDone)
			w.Header().Set("Content-Type", "text/event-stream")
			flusher, _ := w.(http.Flusher)
			ticker := time.NewTicker(25 * time.Millisecond)
			defer ticker.Stop()
			for range 40 {
				select {
				case <-r.Context().Done():
					return
				case <-ticker.C:
					_, _ = fmt.Fprintf(w, "data: {\"choices\":[{\"delta\":{\"content\":\"滴\"}}]}\n\n")
					flusher.Flush()
				}
			}
		}))
		defer srv.Close()

		reg := NewRegistryWithOptions(config.AIConfig{
			DefaultProvider: "openai",
			OpenAIAPIKey:    "sk-test",
			OpenAIBaseURL:   srv.URL,
		}, srv.Client(), RegistryOptions{
			RetryPolicy: &RetryPolicy{MaxRetries: 0, BaseBackoff: time.Millisecond, MaxBackoff: time.Millisecond},
		})

		var count atomic.Int32
		start := time.Now()
		_, err := reg.ChatStream(context.Background(), ChatRequest{
			Provider:      ProviderOpenAI,
			AllowFallback: new(false),
			Messages:      []Message{{Role: "user", Content: "slow drip"}},
		}, func(delta string, _ StreamDeltaMeta) {
			if delta != "" {
				count.Add(1)
			}
		})
		elapsed := time.Since(start)
		if err == nil {
			t.Fatal("预期缓慢滴流超过总超时上限时返回错误")
		}
		if !strings.Contains(err.Error(), "stream total timeout") {
			t.Fatalf("期望错误包含 stream total timeout，实际: %v", err)
		}
		if count.Load() == 0 {
			t.Fatalf("预期总超时触发前已收到部分滴流文本")
		}
		if elapsed > 600*time.Millisecond {
			t.Fatalf("流式总超时上限未及时生效，耗时 %v", elapsed)
		}
		// 验证熔断器已记录失败
		if snap := reg.breakers.Snapshot(ProviderOpenAI); snap.ConsecutiveFailures != 1 {
			t.Fatalf("流式总超时应计入熔断失败，实际: %+v", snap)
		}
		select {
		case <-serverDone:
		case <-time.After(1 * time.Second):
			t.Fatal("流式总超时后服务端连接未被及时关闭回收")
		}
	})
}

func TestStreamRetryBoundary_PreOutputRetryAndPostOutputForbidWithCircuitAccounting(t *testing.T) {
	origIdle := defaultStreamIdleTimeout
	origTotal := defaultStreamTotalTimeout
	defaultStreamIdleTimeout = 50 * time.Millisecond
	defaultStreamTotalTimeout = 2 * time.Second
	defer func() {
		defaultStreamIdleTimeout = origIdle
		defaultStreamTotalTimeout = origTotal
	}()

	t.Run("产生有效输出前发生空闲超时允许自动重试恢复", func(t *testing.T) {
		var attempts atomic.Int32
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			n := attempts.Add(1)
			w.Header().Set("Content-Type", "text/event-stream")
			flusher, _ := w.(http.Flusher)
			if n == 1 {
				// 仅发送注释心跳，不输出有效数据，触发空闲超时
				_, _ = fmt.Fprint(w, ": keep-alive\n\n")
				flusher.Flush()
				select {
				case <-time.After(200 * time.Millisecond):
				case <-r.Context().Done():
				}
				return
			}
			_, _ = fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"重试成功\"},\"finish_reason\":\"stop\"}]}\n\n")
			_, _ = fmt.Fprint(w, "data: [DONE]\n\n")
			flusher.Flush()
		}))
		defer srv.Close()

		reg := NewRegistryWithOptions(config.AIConfig{
			DefaultProvider: "openai",
			OpenAIAPIKey:    "sk-test",
			OpenAIBaseURL:   srv.URL,
		}, srv.Client(), RegistryOptions{
			RetryPolicy: &RetryPolicy{MaxRetries: 1, BaseBackoff: 5 * time.Millisecond, MaxBackoff: 10 * time.Millisecond},
		})

		var deltas []string
		resp, err := reg.ChatStream(context.Background(), ChatRequest{
			Provider:      ProviderOpenAI,
			AllowFallback: new(false),
			Messages:      []Message{{Role: "user", Content: "hi"}},
		}, func(delta string, _ StreamDeltaMeta) {
			if delta != "" {
				deltas = append(deltas, delta)
			}
		})
		if err != nil {
			t.Fatalf("产生输出前空闲超时应自动重试成功，实际报错: %v", err)
		}
		if attempts.Load() != 2 || resp.Reply != "重试成功" || strings.Join(deltas, "") != "重试成功" {
			t.Fatalf("重试结果异常: attempts=%d reply=%q deltas=%v", attempts.Load(), resp.Reply, deltas)
		}
	})

	t.Run("已输出部分文本后发生空闲超时禁止重试与降级但计入熔断失败", func(t *testing.T) {
		var primaryHits, backupHits atomic.Int32
		primarySrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			primaryHits.Add(1)
			w.Header().Set("Content-Type", "text/event-stream")
			flusher, _ := w.(http.Flusher)
			_, _ = fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"前半段内容\"}}]}\n\n")
			flusher.Flush()
			// 后续只发心跳不再吐字，触发空闲超时
			ticker := time.NewTicker(15 * time.Millisecond)
			defer ticker.Stop()
			for {
				select {
				case <-r.Context().Done():
					return
				case <-ticker.C:
					_, _ = fmt.Fprint(w, ": keep-alive\n\n")
					flusher.Flush()
				}
			}
		}))
		defer primarySrv.Close()

		backupSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			backupHits.Add(1)
			w.Header().Set("Content-Type", "text/event-stream")
			_, _ = fmt.Fprint(w, "data: {\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"不应该被调用\"}]},\"finishReason\":\"STOP\"}]}\n\n")
		}))
		defer backupSrv.Close()

		reg := NewRegistryWithOptions(config.AIConfig{
			DefaultProvider: "openai",
			OpenAIAPIKey:    "sk-primary",
			OpenAIBaseURL:   primarySrv.URL,
			GeminiAPIKey:    "gm-backup",
			GeminiBaseURL:   backupSrv.URL,
		}, primarySrv.Client(), RegistryOptions{
			RetryPolicy:   &RetryPolicy{MaxRetries: 2, BaseBackoff: 5 * time.Millisecond, MaxBackoff: 10 * time.Millisecond},
			FallbackOrder: []ProviderID{ProviderGemini},
			CircuitBreaker: &CircuitBreakerConfig{
				FailureThreshold: 1,
				Cooldown:         30 * time.Second,
			},
		})

		var deltas []string
		_, err := reg.ChatStream(context.Background(), ChatRequest{
			Provider:      ProviderOpenAI,
			AllowFallback: new(true),
			Messages:      []Message{{Role: "user", Content: "hi"}},
		}, func(delta string, _ StreamDeltaMeta) {
			if delta != "" {
				deltas = append(deltas, delta)
			}
		})
		if err == nil {
			t.Fatal("已输出部分文本后空闲超时应返回错误")
		}
		if primaryHits.Load() != 1 {
			t.Fatalf("已输出部分文本后禁止同厂商静默重试，实际 primaryHits=%d", primaryHits.Load())
		}
		if backupHits.Load() != 0 {
			t.Fatalf("已输出部分文本后禁止跨厂商整段降级，实际 backupHits=%d", backupHits.Load())
		}
		if strings.Join(deltas, "") != "前半段内容" {
			t.Fatalf("已输出部分内容应保留，实际=%v", deltas)
		}
		snap := reg.breakers.Snapshot(ProviderOpenAI)
		if snap.State != CircuitOpen || snap.ConsecutiveFailures != 1 {
			t.Fatalf("已输出部分文本后的空闲超时必须计入熔断失败并打开熔断器，实际=%+v", snap)
		}
	})
}

type stubToolStreamAdapter struct {
	id         ProviderID
	chatFn     func(ctx context.Context, req ChatRequest) (InvocationResult, error)
	streamFn   func(ctx context.Context, req ChatRequest, onDelta DeltaCallback) (InvocationResult, error)
	configured bool
}

func (a *stubToolStreamAdapter) ID() ProviderID         { return a.id }
func (a *stubToolStreamAdapter) Name() string           { return string(a.id) }
func (a *stubToolStreamAdapter) Mode() string           { return "stub" }
func (a *stubToolStreamAdapter) DefaultModel() string   { return "stub-model" }
func (a *stubToolStreamAdapter) IsConfigured() bool     { return a.configured }
func (a *stubToolStreamAdapter) IsConfiguredForRequest(_, _ string) bool { return a.configured }
func (a *stubToolStreamAdapter) GetStatus(isDefault bool) ProviderStatus {
	return ProviderStatus{ID: a.id, Configured: a.configured, IsDefault: isDefault}
}
func (a *stubToolStreamAdapter) Capabilities() ProviderCapabilities {
	return ProviderCapabilities{
		Streaming:        true,
		ToolCalling:      true,
		MaxContextTokens: 8192,
	}
}
func (a *stubToolStreamAdapter) Chat(ctx context.Context, req ChatRequest) (InvocationResult, error) {
	if a.chatFn != nil {
		return a.chatFn(ctx, req)
	}
	return InvocationResult{}, errors.New("not implemented")
}
func (a *stubToolStreamAdapter) ChatStream(ctx context.Context, req ChatRequest, onDelta DeltaCallback) (InvocationResult, error) {
	if a.streamFn != nil {
		return a.streamFn(ctx, req, onDelta)
	}
	return InvocationResult{}, errors.New("not implemented")
}

func TestChatToolStep_StreamTTFTBackfillAndEmptyPartialUsageGuard(t *testing.T) {
	t.Run("流式成功且上游未返回TTFTMs时自动回填ClientTTFTMs", func(t *testing.T) {
		reg := NewRegistryWithOptions(config.AIConfig{DefaultProvider: "openai"}, http.DefaultClient, RegistryOptions{
			RetryPolicy: &RetryPolicy{MaxRetries: 0, BaseBackoff: time.Millisecond, MaxBackoff: time.Millisecond},
		})
		reg.providers[ProviderOpenAI] = &stubToolStreamAdapter{
			id:         ProviderOpenAI,
			configured: true,
			streamFn: func(_ context.Context, _ ChatRequest, onDelta DeltaCallback) (InvocationResult, error) {
				if onDelta != nil {
					onDelta("工具流式回答")
				}
				return InvocationResult{
					Model:            "gpt-4o-mini",
					Reply:            "工具流式回答",
					PromptTokens:     12,
					CompletionTokens: 6,
					TotalTokens:      18,
					// 刻意留空 TTFTMs/UpstreamTTFTMs/ClientTTFTMs，验证 normalizeStreamTTFT 兜底回填。
				}, nil
			},
		}

		var deltas []string
		stepResp, usedReact, emittedLive, _, err := reg.chatToolStep(
			context.Background(),
			ChatRequest{
				Provider:      ProviderOpenAI,
				AllowFallback: new(false),
				Messages:      []Message{{Role: "user", Content: "请给出提示"}},
				Tools:         []ToolDefinition{{Name: "lookup", Description: "lookup"}},
			},
			1,
			map[ProviderID]bool{},
			func(delta string, _ StreamDeltaMeta) {
				deltas = append(deltas, delta)
			},
		)
		if err != nil {
			t.Fatalf("chatToolStep 预期成功，实际失败: %v", err)
		}
		if usedReact || !emittedLive {
			t.Fatalf("预期原生实时流式成功，实际 usedReact=%v emittedLive=%v", usedReact, emittedLive)
		}
		if strings.Join(deltas, "") != "工具流式回答" {
			t.Fatalf("流式输出不匹配: %v", deltas)
		}
		if stepResp.Usage.ClientTTFTMs <= 0 {
			t.Fatalf("预期 ClientTTFTMs > 0，实际=%d", stepResp.Usage.ClientTTFTMs)
		}
		if stepResp.Usage.TTFTMs != stepResp.Usage.ClientTTFTMs {
			t.Fatalf("预期 TTFTMs 兜底回填为 ClientTTFTMs(%d)，实际=%d", stepResp.Usage.ClientTTFTMs, stepResp.Usage.TTFTMs)
		}

		// 验证无 ClientTTFTMs 时也会回退使用 UpstreamTTFTMs。
		upstreamOnly := normalizeStreamTTFT(InvocationResult{UpstreamTTFTMs: 42}, 0)
		if upstreamOnly.TTFTMs != 42 {
			t.Fatalf("预期 TTFTMs 回退为 UpstreamTTFTMs(42)，实际=%d", upstreamOnly.TTFTMs)
		}
	})

	t.Run("流式失败且无有效用量指标时不返回空部分用量响应", func(t *testing.T) {
		reg := NewRegistryWithOptions(config.AIConfig{DefaultProvider: "openai"}, http.DefaultClient, RegistryOptions{
			RetryPolicy: &RetryPolicy{MaxRetries: 0, BaseBackoff: time.Millisecond, MaxBackoff: time.Millisecond},
		})
		reg.providers[ProviderOpenAI] = &stubToolStreamAdapter{
			id:         ProviderOpenAI,
			configured: true,
			streamFn: func(_ context.Context, _ ChatRequest, _ DeltaCallback) (InvocationResult, error) {
				return InvocationResult{}, errors.New("upstream stream failed before output")
			},
		}

		stepResp, _, emittedLive, _, err := reg.chatToolStep(
			context.Background(),
			ChatRequest{
				Provider:      ProviderOpenAI,
				AllowFallback: new(false),
				Messages:      []Message{{Role: "user", Content: "请给出提示"}},
				Tools:         []ToolDefinition{{Name: "lookup", Description: "lookup"}},
			},
			1,
			map[ProviderID]bool{},
			func(string, StreamDeltaMeta) {},
		)
		if err == nil {
			t.Fatal("预期 chatToolStep 返回错误")
		}
		if emittedLive {
			t.Fatal("预期未输出任何实时文本")
		}
		if stepResp.Provider != "" || hasUsageMetrics(stepResp.Usage) {
			t.Fatalf("无有效用量指标时不应返回空部分用量响应，实际=%+v", stepResp)
		}
	})

	t.Run("仅触发部分用量捕获但Usage指标全为零时不返回空部分用量响应", func(t *testing.T) {
		for _, allowFallback := range []bool{false, true} {
			name := "allowFallback=false"
			if allowFallback {
				name = "allowFallback=true"
			}
			t.Run(name, func(t *testing.T) {
				reg := NewRegistryWithOptions(config.AIConfig{DefaultProvider: "openai"}, http.DefaultClient, RegistryOptions{
					RetryPolicy:   &RetryPolicy{MaxRetries: 0, BaseBackoff: time.Millisecond, MaxBackoff: time.Millisecond},
					FallbackOrder: []ProviderID{},
				})
				stub := &stubToolStreamAdapter{id: ProviderOpenAI, configured: true}
				reg.providers[ProviderOpenAI] = stub

				prep := preparedRequest{
					sessionID:         "sess_empty_usage",
					requestedProvider: ProviderOpenAI,
					adapter:           stub,
					isConfigured:      true,
					allowFallback:     allowFallback,
					startedAt:         time.Now(),
					// Messages 为空且返回空白 Reply，使 hasPartialInvocationUsage 为真但所有 Usage 指标均为 0。
					normalized: ChatRequest{Provider: ProviderOpenAI},
				}

				execRes, err := reg.executeWithFailover(context.Background(), failoverConfig{
					prep:               prep,
					origReq:            ChatRequest{Provider: ProviderOpenAI},
					emptyFailureFormat: `AI provider "%s" tool request failed`,
					invokeCandidate: func(_ failoverCandidate) failoverAttemptResult {
						return failoverAttemptResult{
							res:                InvocationResult{Reply: " "},
							err:                errors.New("stream aborted with zero usage"),
							enablePartialUsage: true,
						}
					},
				})
				if err == nil {
					t.Fatal("预期 executeWithFailover 返回错误")
				}
				if execRes.partialUsage.resp.Provider == "" {
					t.Fatal("测试前置条件未满足：预期已触发 capturePartialUsage")
				}
				if hasUsageMetrics(execRes.partialUsage.resp.Usage) {
					t.Fatalf("测试前置条件未满足：预期 Usage 指标全为零，实际=%+v", execRes.partialUsage.resp.Usage)
				}
				if execRes.resp.Provider != "" || hasUsageMetrics(execRes.resp.Usage) {
					t.Fatalf("无有效用量指标时应返回零值 ChatResponse，实际=%+v", execRes.resp)
				}
			})
		}
	})
}

