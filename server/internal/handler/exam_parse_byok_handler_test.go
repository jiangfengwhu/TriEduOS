package handler

import (
	"bytes"
	"context"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
	"github.com/jiangfengwhu/TriEduOS/server/internal/middleware"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
)

type stubExhaustedQuotaProvider struct{}

func (stubExhaustedQuotaProvider) GetEffectiveQuotaPolicy(context.Context, string, string) (*repository.AIQuotaPolicy, error) {
	return &repository.AIQuotaPolicy{
		SchoolID:        "sch_exhausted",
		Role:            "teacher",
		DailyTokenLimit: 100,
		Enabled:         true,
	}, nil
}

func (stubExhaustedQuotaProvider) GetDailyPlatformTokens(context.Context, string, string, time.Time) (int64, error) {
	return 9999, nil
}

func TestAIHandler_ParseExamToAssignment_MultipartBYOKAndAntiSpoofing(t *testing.T) {
	gin.SetMode(gin.TestMode)
	t.Cleanup(ai.EnableLoopbackForTest())

	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"choices":[{"message":{"content":"{\"titleZh\":\"随堂测\",\"titleEn\":\"Quiz\",\"maxScore\":10,\"questions\":[{\"id\":\"q1\",\"prompt\":\"1+1=?\",\"type\":\"short-answer\",\"points\":10,\"answer\":\"2\"}],\"rubric\":[{\"criterion\":\"准确\",\"maxPoints\":10,\"description\":\"准确\"}]}"}}]}`))
	}))
	defer upstream.Close()

	reg := ai.NewRegistry(config.AIConfig{DefaultProvider: string(ai.ProviderMock)}, upstream.Client())
	svc := service.NewAIService(reg, nil, nil, nil, nil)
	h := NewAIHandler(svc, nil, false)
	gov := middleware.NewAIGovernor(middleware.AIGovernanceConfig{
		QuotaProvider: stubExhaustedQuotaProvider{},
	})

	r := gin.New()
	r.Use(func(c *gin.Context) {
		c.Set(auth.ContextUserKey, &auth.AuthUser{ID: "tch_1", SchoolID: "sch_exhausted", Role: "teacher"})
		c.Next()
	})
	r.POST("/api/ai/assignments/parse-exam", gov.Middleware("ai.parse_exam"), h.parseExamToAssignment)

	makeReq := func(apiKey, baseURL string, byokHeader bool) *http.Request {
		var buf bytes.Buffer
		mw := multipart.NewWriter(&buf)
		fw, _ := mw.CreateFormFile("file", "exam.txt")
		_, _ = fw.Write([]byte("1. 计算 1+1（10分）"))
		_ = mw.WriteField("provider", "openai")
		if apiKey != "" {
			_ = mw.WriteField("apiKey", apiKey)
		}
		if baseURL != "" {
			_ = mw.WriteField("baseUrl", baseURL)
		}
		_ = mw.Close()
		req := httptest.NewRequest(http.MethodPost, "/api/ai/assignments/parse-exam", &buf)
		req.Header.Set("Content-Type", mw.FormDataContentType())
		if byokHeader {
			req.Header.Set(middleware.HeaderAIBYOK, "1")
		}
		return req
	}

	// 1. Valid personal apiKey + X-AI-BYOK header bypasses exhausted school daily quota and succeeds.
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, makeReq("sk-personal-teacher-key", upstream.URL, true))
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 for valid multipart BYOK exam parse, got %d %s", rec.Code, rec.Body.String())
	}

	// 2. Forged X-AI-BYOK: 1 header with EMPTY apiKey is rejected with 403 BYOK_REQUIRED (cannot bypass quota).
	recSpoof := httptest.NewRecorder()
	r.ServeHTTP(recSpoof, makeReq("", upstream.URL, true))
	if recSpoof.Code != http.StatusForbidden || !strings.Contains(recSpoof.Body.String(), ai.ErrCodeBYOKRequired) {
		t.Fatalf("expected 403 %s for forged X-AI-BYOK header with empty apiKey, got %d %s", ai.ErrCodeBYOKRequired, recSpoof.Code, recSpoof.Body.String())
	}
}
