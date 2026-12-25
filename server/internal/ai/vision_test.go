package ai

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
)

const samplePNGDataURL = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="

func TestRecognizeMistakePhoto_MultiVendorRoutingAndLaTeX(t *testing.T) {
	ctx := context.Background()

	t.Run("Gemini multimodal inlineData + LaTeX prompt", func(t *testing.T) {
		var capturedBody string
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			b, _ := io.ReadAll(r.Body)
			capturedBody = string(b)
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{
				"candidates": [{
					"finishReason": "STOP",
					"content": {
						"parts": [{
							"text": "{\"subject\":\"数学\",\"knowledgePoint\":\"二次函数\",\"questionText\":\"求 $y = x^2 - 4x + 3$ 的顶点坐标\",\"studentAnswer\":\"(2, 1)\",\"correctAnswer\":\"$(2, -1)$\",\"errorReason\":\"配方常数项符号出错\"}"
						}]
					}
				}]
			}`))
		}))
		defer srv.Close()

		reg := NewRegistry(config.AIConfig{
			DefaultProvider: "gemini",
			GeminiAPIKey:    "gem-secret-123",
			GeminiBaseURL:   srv.URL,
			GeminiModel:     "gemini-2.5-flash",
		}, srv.Client())

		res := RecognizeMistakePhoto(ctx, reg, RecognizeMistakePhotoInput{
			ImageDataURL: samplePNGDataURL,
			Subject:      "数学",
		})
		if !res.Recognized || res.Draft == nil {
			t.Fatalf("expected Gemini recognition success, got %+v", res)
		}
		if res.Draft.KnowledgePoint != "二次函数" || !strings.Contains(res.Draft.QuestionText, "$y = x^2 - 4x + 3$") {
			t.Fatalf("unexpected draft: %+v", res.Draft)
		}
		if !strings.Contains(capturedBody, `"inlineData"`) || !strings.Contains(capturedBody, `"image/png"`) {
			t.Fatalf("expected Gemini inlineData multimodal payload, got: %s", capturedBody)
		}
		if !strings.Contains(capturedBody, "LaTeX") {
			t.Fatalf("expected LaTeX instruction in prompt, got: %s", capturedBody)
		}
	})

	t.Run("Anthropic multimodal base64 image block", func(t *testing.T) {
		var capturedBody string
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			b, _ := io.ReadAll(r.Body)
			capturedBody = string(b)
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{
				"stop_reason": "end_turn",
				"content": [{
					"type": "text",
					"text": "{\"subject\":\"物理\",\"knowledgePoint\":\"牛顿第二定律\",\"questionText\":\"求加速度 $a = \\\\frac{F}{m}$\",\"studentAnswer\":\"\",\"correctAnswer\":\"$a = 2\\\\text{ m/s}^2$\",\"errorReason\":\"单位换算错误\"}"
				}]
			}`))
		}))
		defer srv.Close()

		reg := NewRegistry(config.AIConfig{
			DefaultProvider:  "anthropic",
			AnthropicAPIKey:  "ant-secret-456",
			AnthropicBaseURL: srv.URL,
			AnthropicModel:   "claude-3-5-sonnet-latest",
		}, srv.Client())

		res := RecognizeMistakePhoto(ctx, reg, RecognizeMistakePhotoInput{
			RequestProviderConfig: RequestProviderConfig{
				Provider: "anthropic",
				Locale:   "en",
			},
			ImageDataURL: samplePNGDataURL,
		})
		if !res.Recognized || res.Draft == nil {
			t.Fatalf("expected Anthropic recognition success, got %+v", res)
		}
		if res.Draft.Subject != "物理" {
			t.Fatalf("unexpected subject: %+v", res.Draft)
		}
		if !strings.Contains(capturedBody, `"type":"image"`) || !strings.Contains(capturedBody, `"media_type":"image/png"`) {
			t.Fatalf("expected Anthropic base64 image block, got: %s", capturedBody)
		}
	})

	t.Run("Custom OpenAI-compatible multimodal image_url", func(t *testing.T) {
		var payload map[string]any
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			_ = json.NewDecoder(r.Body).Decode(&payload)
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{
				"choices": [{
					"finish_reason": "stop",
					"message": {
						"content": "{\"subject\":\"化学\",\"knowledgePoint\":\"氧化还原反应\",\"questionText\":\"配平 $\\\\text{Fe}_2\\\\text{O}_3 + \\\\text{CO}$\",\"studentAnswer\":\"\",\"correctAnswer\":\"$\\\\text{Fe}_2\\\\text{O}_3 + 3\\\\text{CO} = 2\\\\text{Fe} + 3\\\\text{CO}_2$\",\"errorReason\":\"电子守恒未配平\"}"
					}
				}]
			}`))
		}))
		defer srv.Close()

		reg := NewRegistry(config.AIConfig{
			DefaultProvider: "custom",
			CustomAIBaseURL: srv.URL,
			CustomAIModel:   "qwen-vl-max",
		}, srv.Client())

		res := RecognizeMistakePhoto(ctx, reg, RecognizeMistakePhotoInput{
			RequestProviderConfig: RequestProviderConfig{Provider: "custom"},
			ImageDataURL:          samplePNGDataURL,
		})
		if !res.Recognized || res.Draft == nil || res.Draft.Subject != "化学" {
			t.Fatalf("expected Custom OpenAI recognition success, got %+v", res)
		}
		raw, _ := json.Marshal(payload)
		if !strings.Contains(string(raw), `"image_url"`) {
			t.Fatalf("expected image_url part in OpenAI-compatible payload: %s", string(raw))
		}
	})
}

func TestRecognizeMistakePhoto_Guardrails(t *testing.T) {
	ctx := context.Background()
	reg := NewRegistry(config.AIConfig{DefaultProvider: "mock"}, nil)

	t.Run("Rejects invalid image data URL", func(t *testing.T) {
		res := RecognizeMistakePhoto(ctx, reg, RecognizeMistakePhotoInput{
			ImageDataURL: "https://example.com/not-data-url.png",
		})
		if res.Recognized || res.Reason != "NO_IMAGE_DATA" {
			t.Fatalf("expected NO_IMAGE_DATA, got %+v", res)
		}
	})

	t.Run("Rejects oversized payload", func(t *testing.T) {
		huge := "data:image/png;base64," + strings.Repeat("A", maxVisionImageDataURLBytes+100)
		res := RecognizeMistakePhoto(ctx, reg, RecognizeMistakePhotoInput{
			ImageDataURL: huge,
		})
		if res.Recognized || res.Reason != "IMAGE_TOO_LARGE" {
			t.Fatalf("expected IMAGE_TOO_LARGE, got %+v", res)
		}
	})

	t.Run("Returns VISION_TIMEOUT on slow upstream", func(t *testing.T) {
		origTimeout := visionRequestTimeout
		visionRequestTimeout = 60 * time.Millisecond
		defer func() { visionRequestTimeout = origTimeout }()

		slowSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			select {
			case <-time.After(300 * time.Millisecond):
				w.WriteHeader(http.StatusOK)
			case <-r.Context().Done():
			}
		}))
		defer slowSrv.Close()

		slowReg := NewRegistry(config.AIConfig{
			DefaultProvider: "openai",
			OpenAIAPIKey:    "sk-timeout-secret",
			OpenAIBaseURL:   slowSrv.URL,
		}, slowSrv.Client())

		res := RecognizeMistakePhoto(ctx, slowReg, RecognizeMistakePhotoInput{
			ImageDataURL: samplePNGDataURL,
		})
		if res.Recognized || res.Reason != "VISION_TIMEOUT" {
			t.Fatalf("expected VISION_TIMEOUT, got %+v", res)
		}
	})

	t.Run("Does not leak API key in failure reason", func(t *testing.T) {
		secretKey := "sk-super-secret-leak-check-999"
		errSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.WriteHeader(http.StatusUnauthorized)
			_, _ = w.Write([]byte("invalid key: " + secretKey))
		}))
		defer errSrv.Close()

		errReg := NewRegistry(config.AIConfig{DefaultProvider: "openai"}, errSrv.Client())
		res := RecognizeMistakePhoto(ctx, errReg, RecognizeMistakePhotoInput{
			RequestProviderConfig: RequestProviderConfig{
				Provider: "openai",
				APIKey:   secretKey,
				BaseURL:  errSrv.URL,
			},
			ImageDataURL: samplePNGDataURL,
		})
		if res.Recognized || res.Reason != "VISION_HTTP_401" || strings.Contains(res.Reason, secretKey) {
			t.Fatalf("expected sanitized VISION_HTTP_401 without secret, got %+v", res)
		}
	})
}
