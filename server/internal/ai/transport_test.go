package ai

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
)

func TestDefaultHTTPClient_TunedTransportAndNoGlobalTimeout(t *testing.T) {
	reg := NewRegistry(config.AIConfig{DefaultProvider: "openai"}, nil)
	client := reg.HTTPClient()
	if client == nil {
		t.Fatal("expected non-nil default HTTP client")
	}
	if client.Timeout != 0 {
		t.Fatalf("expected default HTTP client Timeout=0 so long SSE streams are not truncated, got %v", client.Timeout)
	}

	tr, ok := client.Transport.(*http.Transport)
	if !ok || tr == nil {
		t.Fatalf("expected *http.Transport on default HTTP client, got %T", client.Transport)
	}
	if tr.MaxIdleConns < 100 {
		t.Errorf("expected MaxIdleConns >= 100, got %d", tr.MaxIdleConns)
	}
	if tr.MaxIdleConnsPerHost < 32 {
		t.Errorf("expected MaxIdleConnsPerHost >= 32, got %d", tr.MaxIdleConnsPerHost)
	}
	if tr.MaxConnsPerHost < 32 {
		t.Errorf("expected MaxConnsPerHost >= 32, got %d", tr.MaxConnsPerHost)
	}
	if tr.IdleConnTimeout != defaultIdleConnTimeout {
		t.Errorf("expected IdleConnTimeout=%v, got %v", defaultIdleConnTimeout, tr.IdleConnTimeout)
	}
	if tr.TLSHandshakeTimeout != defaultTLSHandshakeTimeout {
		t.Errorf("expected TLSHandshakeTimeout=%v, got %v", defaultTLSHandshakeTimeout, tr.TLSHandshakeTimeout)
	}
	if tr.ResponseHeaderTimeout != defaultResponseHeaderTimeout {
		t.Errorf("expected ResponseHeaderTimeout=%v, got %v", defaultResponseHeaderTimeout, tr.ResponseHeaderTimeout)
	}
}

func TestStreaming_NotTruncatedByNonStreamTimeout(t *testing.T) {
	defer EnableLoopbackForTest()()

	origTimeout := defaultNonStreamTimeout
	defaultNonStreamTimeout = 50 * time.Millisecond
	defer func() { defaultNonStreamTimeout = origTimeout }()

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Accept") == "text/event-stream" {
			w.Header().Set("Content-Type", "text/event-stream")
			w.WriteHeader(http.StatusOK)
			flusher, _ := w.(http.Flusher)

			// Emit chunks spanning ~150ms (3x longer than defaultNonStreamTimeout)
			parts := []string{"长流", "回答", "不会被", "截断"}
			for _, p := range parts {
				fmt.Fprintf(w, ": heartbeat\n\n")
				fmt.Fprintf(w, "data: {\"choices\":[{\"delta\":{\"content\":%q}}]}\n\n", p)
				if flusher != nil {
					flusher.Flush()
				}
				time.Sleep(35 * time.Millisecond)
			}
			fmt.Fprint(w, "data: [DONE]\n\n")
			if flusher != nil {
				flusher.Flush()
			}
			return
		}

		// Non-streaming request hangs longer than defaultNonStreamTimeout
		select {
		case <-time.After(250 * time.Millisecond):
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"choices":[{"message":{"content":"late"}}]}`))
		case <-r.Context().Done():
		}
	}))
	defer srv.Close()

	// Use defaultHTTPClient() (nil passed to NewRegistry) to verify default client behavior end-to-end
	reg := NewRegistry(config.AIConfig{
		DefaultProvider: "openai",
		OpenAIAPIKey:    "sk-stream-test",
		OpenAIBaseURL:   srv.URL,
		OpenAIModel:     "gpt-4o-mini",
	}, nil)

	var streamed strings.Builder
	res, err := reg.ChatStream(context.Background(), ChatRequest{
		Provider:      ProviderOpenAI,
		AllowFallback: boolPtr(false),
		Messages:      []Message{{Role: "user", Content: "请持续输出"}},
	}, func(delta string, _ StreamDeltaMeta) {
		streamed.WriteString(delta)
	})
	if err != nil {
		t.Fatalf("expected long stream to succeed without being cut by non-stream timeout, got err: %v", err)
	}
	if streamed.String() != "长流回答不会被截断" || res.Reply != "长流回答不会被截断" {
		t.Fatalf("unexpected streamed reply: streamed=%q reply=%q", streamed.String(), res.Reply)
	}

	// Non-streaming call SHOULD still be bounded by defaultNonStreamTimeout
	_, err = reg.Chat(context.Background(), ChatRequest{
		Provider:      ProviderOpenAI,
		AllowFallback: boolPtr(false),
		Messages:      []Message{{Role: "user", Content: "slow non-stream"}},
	})
	if err == nil {
		t.Fatal("expected non-streaming request to time out when exceeding defaultNonStreamTimeout")
	}
}

func TestSharedHTTPHelpers_ErrorSanitizationAndTruncation(t *testing.T) {
	secret := "sk-top-secret-token-xyz"
	longBody := "upstream failed for key " + secret + " " + strings.Repeat("E", 300)

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusTooManyRequests)
		_, _ = w.Write([]byte(longBody))
	}))
	defer srv.Close()

	err := doAIJSONRequest(context.Background(), aiHTTPRequest{
		Client:     srv.Client(),
		Endpoint:   srv.URL,
		Body:       map[string]any{"ping": true},
		Secret:     secret,
		ErrorLabel: "TestVendor API error",
	}, nil)
	if err == nil {
		t.Fatal("expected error on 429 response")
	}
	msg := err.Error()
	if strings.Contains(msg, secret) {
		t.Fatalf("error leaked secret: %q", msg)
	}
	if !strings.Contains(msg, "[REDACTED]") || !strings.Contains(msg, "TestVendor API error (429):") {
		t.Fatalf("unexpected error format: %q", msg)
	}
	prefix := "TestVendor API error (429): "
	snippet := strings.TrimPrefix(msg, prefix)
	if len(snippet) > maxErrorSnippetBytes {
		t.Fatalf("expected error snippet <= %d bytes, got %d", maxErrorSnippetBytes, len(snippet))
	}

	// Stream helper should apply the exact same sanitization & truncation
	_, streamErr := doAIStreamRequest(context.Background(), aiHTTPRequest{
		Client:     srv.Client(),
		Endpoint:   srv.URL,
		Body:       map[string]any{"stream": true},
		Secret:     secret,
		ErrorLabel: "TestVendor API error",
	})
	if streamErr == nil || strings.Contains(streamErr.Error(), secret) || !strings.Contains(streamErr.Error(), "(429)") {
		t.Fatalf("unexpected stream error: %v", streamErr)
	}
}

type failingReader struct {
	data string
	read bool
	err  error
}

func (f *failingReader) Read(p []byte) (int, error) {
	if !f.read {
		f.read = true
		n := copy(p, f.data)
		return n, nil
	}
	return 0, f.err
}

func TestConsumeSSEStream_HeartbeatsLargeLinesAndErrors(t *testing.T) {
	largeVal := strings.Repeat("a", 128*1024) // > 64 KiB default bufio.Scanner limit
	streamPayload := strings.Join([]string{
		"",
		": keep-alive heartbeat",
		"event: ping",
		"data: ",
		fmt.Sprintf("data: {\"text\":%q}", largeVal),
		"data: [DONE]",
		"data: {\"text\":\"after-done\"}",
	}, "\n") + "\n"

	var frames []string
	err := consumeSSEStream(context.Background(), strings.NewReader(streamPayload), "Test stream error", func(_ string, data string) error {
		frames = append(frames, data)
		return nil
	})
	if err != nil {
		t.Fatalf("consumeSSEStream failed: %v", err)
	}
	if len(frames) != 2 || !strings.Contains(frames[0], largeVal) || frames[1] != `{"text":"after-done"}` {
		t.Fatalf("unexpected SSE frames count=%d", len(frames))
	}

	// Reader error propagation
	boom := errors.New("connection reset")
	err = consumeSSEStream(context.Background(), &failingReader{data: "data: ok\n", err: boom}, "Vendor stream error", func(string, string) error { return nil })
	if err == nil || !errors.Is(err, boom) || !strings.Contains(err.Error(), "Vendor stream error") {
		t.Fatalf("expected wrapped reader error, got %v", err)
	}

	// Context cancellation propagation
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	err = consumeSSEStream(ctx, io.NopCloser(strings.NewReader("data: hello\n")), "Vendor stream error", func(string, string) error { return nil })
	if !errors.Is(err, context.Canceled) {
		t.Fatalf("expected context.Canceled, got %v", err)
	}
}
