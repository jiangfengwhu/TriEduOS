package handler

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/jiangfengwhu/TriEduOS/server/internal/agent"
	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
)

const handlerSamplePNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="

func newTestAuthContext(user *auth.AuthUser) gin.HandlerFunc {
	return func(c *gin.Context) {
		c.Set(auth.ContextUserKey, user)
		c.Next()
	}
}

func TestAgentHandler_CreateRun_MultimodalValidation(t *testing.T) {
	gin.SetMode(gin.TestMode)

	reg := ai.NewRegistry(config.AIConfig{DefaultProvider: string(ai.ProviderMock)}, nil)
	rt := agent.NewRuntimeService(reg, nil, nil)
	h := NewAgentHandler(rt, nil, false)

	student := &auth.AuthUser{
		ID:              "u_stu_1",
		SchoolID:        "school_1",
		Role:            "student",
		PreferredLocale: "zh-CN",
	}

	router := gin.New()
	router.POST("/api/agent/runs", newTestAuthContext(student), h.createRun)

	t.Run("rejects unsupported image format with 400 INVALID_IMAGE_FORMAT", func(t *testing.T) {
		body, _ := json.Marshal(map[string]any{
			"message":      "看图解题",
			"imageDataUrl": "data:image/gif;base64,R0lGODlhAQABAAAAACw=",
		})
		req := httptest.NewRequest(http.MethodPost, "/api/agent/runs", bytes.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)

		if rec.Code != http.StatusBadRequest {
			t.Fatalf("expected 400, got %d body=%s", rec.Code, rec.Body.String())
		}
		if !strings.Contains(rec.Body.String(), "INVALID_IMAGE_FORMAT") || !strings.Contains(rec.Body.String(), "PNG") {
			t.Fatalf("expected INVALID_IMAGE_FORMAT Chinese error, got %s", rec.Body.String())
		}
	})

	t.Run("rejects oversized image data URL with 400 IMAGE_TOO_LARGE", func(t *testing.T) {
		body, _ := json.Marshal(map[string]any{
			"message":      "看图解题",
			"imageDataUrl": "data:image/png;base64," + strings.Repeat("A", ai.MaxChatImageDataURLBytes+128),
		})
		req := httptest.NewRequest(http.MethodPost, "/api/agent/runs", bytes.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)

		if rec.Code != http.StatusBadRequest {
			t.Fatalf("expected 400, got %d body=%s", rec.Code, rec.Body.String())
		}
		if !strings.Contains(rec.Body.String(), "IMAGE_TOO_LARGE") {
			t.Fatalf("expected IMAGE_TOO_LARGE, got %s", rec.Body.String())
		}
	})

	t.Run("rejects JSON body exceeding LargePayloadMaxJSONBodyBytes with 413", func(t *testing.T) {
		huge, _ := json.Marshal(map[string]any{
			"message": strings.Repeat("x", int(apierror.LargePayloadMaxJSONBodyBytes)+1024),
		})
		req := httptest.NewRequest(http.MethodPost, "/api/agent/runs", bytes.NewReader(huge))
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)

		if rec.Code != http.StatusRequestEntityTooLarge {
			t.Fatalf("expected 413, got %d body=%s", rec.Code, rec.Body.String())
		}
	})

	t.Run("rejects too many image attachments with 400 TOO_MANY_IMAGES", func(t *testing.T) {
		atts := make([]map[string]any, 0, ai.MaxChatImageAttachments+1)
		for i := range ai.MaxChatImageAttachments + 1 {
			// Ensure each image is unique so deduplication does not collapse them.
			atts = append(atts, map[string]any{
				"name":     "img.png",
				"mimeType": "image/png",
				"dataUrl":  "data:image/png;base64," + strings.Repeat("A", 12+i*4),
			})
		}
		body, _ := json.Marshal(map[string]any{
			"message":     "批改这五页作业",
			"attachments": atts,
		})
		req := httptest.NewRequest(http.MethodPost, "/api/agent/runs", bytes.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)

		if rec.Code != http.StatusBadRequest {
			t.Fatalf("expected 400, got %d body=%s", rec.Code, rec.Body.String())
		}
		if !strings.Contains(rec.Body.String(), "TOO_MANY_IMAGES") {
			t.Fatalf("expected TOO_MANY_IMAGES, got %s", rec.Body.String())
		}
	})

	t.Run("rejects image attachment when active provider does not support vision", func(t *testing.T) {
		body, _ := json.Marshal(map[string]any{
			"message": "",
			"attachments": []map[string]any{
				{"name": "q.png", "mimeType": "image/png", "dataUrl": handlerSamplePNG},
			},
		})
		req := httptest.NewRequest(http.MethodPost, "/api/agent/runs", bytes.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)

		if rec.Code != http.StatusBadRequest {
			t.Fatalf("expected 400, got %d body=%s", rec.Code, rec.Body.String())
		}
		if !strings.Contains(rec.Body.String(), "VISION_NOT_SUPPORTED") {
			t.Fatalf("expected VISION_NOT_SUPPORTED, got %s", rec.Body.String())
		}
	})

	t.Run("pure text request still validates empty message", func(t *testing.T) {
		body, _ := json.Marshal(map[string]any{"message": "   "})
		req := httptest.NewRequest(http.MethodPost, "/api/agent/runs", bytes.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)

		if rec.Code != http.StatusBadRequest {
			t.Fatalf("expected 400, got %d body=%s", rec.Code, rec.Body.String())
		}
		if !strings.Contains(rec.Body.String(), "VALIDATION_ERROR") {
			t.Fatalf("expected VALIDATION_ERROR, got %s", rec.Body.String())
		}
	})
}

func TestAIHandler_SendTutorMessage_MultimodalValidation(t *testing.T) {
	gin.SetMode(gin.TestMode)

	reg := ai.NewRegistry(config.AIConfig{DefaultProvider: string(ai.ProviderMock)}, nil)
	aiSvc := service.NewAIService(reg, nil, nil, nil, nil)
	h := NewAIHandler(aiSvc, nil, false)

	student := &auth.AuthUser{
		ID:              "u_stu_1",
		SchoolID:        "school_1",
		Role:            "student",
		PreferredLocale: "zh-CN",
	}

	router := gin.New()
	router.POST("/api/student/tutor/sessions/:id/messages", newTestAuthContext(student), h.sendTutorMessage)

	t.Run("rejects unsupported image format with 400 INVALID_IMAGE_FORMAT", func(t *testing.T) {
		body, _ := json.Marshal(map[string]any{
			"content":      "帮我看看这道题",
			"imageDataUrl": "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=",
		})
		req := httptest.NewRequest(http.MethodPost, "/api/student/tutor/sessions/sess_1/messages", bytes.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)

		if rec.Code != http.StatusBadRequest {
			t.Fatalf("expected 400, got %d body=%s", rec.Code, rec.Body.String())
		}
		if !strings.Contains(rec.Body.String(), "INVALID_IMAGE_FORMAT") {
			t.Fatalf("expected INVALID_IMAGE_FORMAT, got %s", rec.Body.String())
		}
	})

	t.Run("rejects oversized image data URL with 400 IMAGE_TOO_LARGE", func(t *testing.T) {
		body, _ := json.Marshal(map[string]any{
			"content": "",
			"attachments": []map[string]any{
				{"name": "huge.png", "dataUrl": "data:image/png;base64," + strings.Repeat("B", ai.MaxChatImageDataURLBytes+128)},
			},
		})
		req := httptest.NewRequest(http.MethodPost, "/api/student/tutor/sessions/sess_1/messages", bytes.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)

		if rec.Code != http.StatusBadRequest {
			t.Fatalf("expected 400, got %d body=%s", rec.Code, rec.Body.String())
		}
		if !strings.Contains(rec.Body.String(), "IMAGE_TOO_LARGE") {
			t.Fatalf("expected IMAGE_TOO_LARGE, got %s", rec.Body.String())
		}
	})

	t.Run("rejects JSON body exceeding LargePayloadMaxJSONBodyBytes with 413", func(t *testing.T) {
		huge, _ := json.Marshal(map[string]any{
			"content": strings.Repeat("y", int(apierror.LargePayloadMaxJSONBodyBytes)+1024),
		})
		req := httptest.NewRequest(http.MethodPost, "/api/student/tutor/sessions/sess_1/messages", bytes.NewReader(huge))
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)

		if rec.Code != http.StatusRequestEntityTooLarge {
			t.Fatalf("expected 413, got %d body=%s", rec.Code, rec.Body.String())
		}
	})

	t.Run("rejects image attachment when active provider lacks vision capability", func(t *testing.T) {
		body, _ := json.Marshal(map[string]any{
			"content":      "",
			"imageDataUrl": handlerSamplePNG,
		})
		req := httptest.NewRequest(http.MethodPost, "/api/student/tutor/sessions/sess_1/messages", bytes.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)

		if rec.Code != http.StatusBadRequest {
			t.Fatalf("expected 400, got %d body=%s", rec.Code, rec.Body.String())
		}
		if !strings.Contains(rec.Body.String(), "VISION_NOT_SUPPORTED") {
			t.Fatalf("expected VISION_NOT_SUPPORTED, got %s", rec.Body.String())
		}
	})

	t.Run("pure text request requires non-empty content", func(t *testing.T) {
		body, _ := json.Marshal(map[string]any{
			"content": "   ",
		})
		req := httptest.NewRequest(http.MethodPost, "/api/student/tutor/sessions/sess_1/messages", bytes.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)

		if rec.Code != http.StatusBadRequest {
			t.Fatalf("expected 400, got %d body=%s", rec.Code, rec.Body.String())
		}
		if !strings.Contains(rec.Body.String(), "VALIDATION_ERROR") {
			t.Fatalf("expected VALIDATION_ERROR, got %s", rec.Body.String())
		}
	})
}
