package middleware

import (
	"bytes"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

func buildMultipartExamRequest(t *testing.T, url, apiKey string, withHeader bool) *http.Request {
	t.Helper()
	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	fw, err := mw.CreateFormFile("file", "quiz.txt")
	if err != nil {
		t.Fatalf("CreateFormFile failed: %v", err)
	}
	_, _ = fw.Write([]byte("1. Solve x + 1 = 2 (10 pts)"))
	if apiKey != "" {
		_ = mw.WriteField("apiKey", apiKey)
	}
	_ = mw.WriteField("subject", "Math")
	_ = mw.Close()

	req := httptest.NewRequest(http.MethodPost, url, &buf)
	req.Header.Set("Content-Type", mw.FormDataContentType())
	if withHeader {
		req.Header.Set(HeaderAIBYOK, "1")
	}
	return req
}

func TestAIGovernor_MultipartExamParseBYOKExemptsExhaustedDailyQuota(t *testing.T) {
	gin.SetMode(gin.TestMode)
	gov := NewAIGovernor(AIGovernanceConfig{
		QuotaProvider: &stubBYOKHeaderQuotaProvider{
			policy: &repository.AIQuotaPolicy{
				SchoolID:        "sch_quota_out",
				Role:            "teacher",
				DailyTokenLimit: 1000,
				Enabled:         true,
			},
			usedTokens: 5000, // School daily quota exhausted
		},
	})

	var (
		seenRequireBYOK bool
		seenFormAPIKey  string
		seenFileContent string
	)
	r := gin.New()
	r.Use(func(c *gin.Context) {
		c.Set(auth.ContextUserKey, &auth.AuthUser{ID: "tch_1", SchoolID: "sch_quota_out", Role: "teacher"})
		c.Next()
	})
	r.POST("/api/ai/assignments/parse-exam", gov.Middleware("ai.parse_exam"), func(c *gin.Context) {
		seenRequireBYOK = ai.IsRequireBYOK(c.Request.Context())
		seenFormAPIKey = strings.TrimSpace(c.PostForm("apiKey"))
		fh, err := c.FormFile("file")
		if err == nil {
			f, _ := fh.Open()
			b, _ := io.ReadAll(f)
			_ = f.Close()
			seenFileContent = string(b)
		}
		c.JSON(http.StatusOK, gin.H{"ok": true})
	})

	t.Run("Multipart form with personal apiKey (no X-AI-BYOK header) bypasses 429 and preserves body", func(t *testing.T) {
		seenRequireBYOK, seenFormAPIKey, seenFileContent = false, "", ""
		req := buildMultipartExamRequest(t, "/api/ai/assignments/parse-exam", "sk-teacher-personal-key", false)
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("expected 200 with multipart personal apiKey, got %d %s", rec.Code, rec.Body.String())
		}
		if !seenRequireBYOK || seenFormAPIKey != "sk-teacher-personal-key" || !strings.Contains(seenFileContent, "Solve x + 1 = 2") {
			t.Fatalf("unexpected downstream state: requireBYOK=%v apiKey=%q file=%q", seenRequireBYOK, seenFormAPIKey, seenFileContent)
		}
	})

	t.Run("Multipart form with X-AI-BYOK header and personal apiKey bypasses 429", func(t *testing.T) {
		seenRequireBYOK, seenFormAPIKey, seenFileContent = false, "", ""
		req := buildMultipartExamRequest(t, "/api/ai/assignments/parse-exam", "sk-teacher-header-key", true)
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("expected 200 with X-AI-BYOK header + apiKey, got %d %s", rec.Code, rec.Body.String())
		}
		if !seenRequireBYOK || seenFormAPIKey != "sk-teacher-header-key" {
			t.Fatalf("unexpected downstream state: requireBYOK=%v apiKey=%q", seenRequireBYOK, seenFormAPIKey)
		}
	})

	t.Run("Multipart form without apiKey or header is blocked with 429 AI_DAILY_QUOTA_EXCEEDED", func(t *testing.T) {
		req := buildMultipartExamRequest(t, "/api/ai/assignments/parse-exam", "", false)
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, req)
		if rec.Code != http.StatusTooManyRequests || !strings.Contains(rec.Body.String(), "AI_DAILY_QUOTA_EXCEEDED") {
			t.Fatalf("expected 429 AI_DAILY_QUOTA_EXCEEDED, got %d %s", rec.Code, rec.Body.String())
		}
	})
}
