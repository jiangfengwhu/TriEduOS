package middleware

import (
	"bytes"
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

type stubBYOKHeaderQuotaProvider struct {
	policy     *repository.AIQuotaPolicy
	usedTokens int64
}

func (s *stubBYOKHeaderQuotaProvider) GetEffectiveQuotaPolicy(ctx context.Context, schoolID, role string) (*repository.AIQuotaPolicy, error) {
	return s.policy, nil
}

func (s *stubBYOKHeaderQuotaProvider) GetDailyPlatformTokens(ctx context.Context, schoolID, role string, date time.Time) (int64, error) {
	return s.usedTokens, nil
}

func TestAIGovernor_BYOKHeaderExemptsLargePayloadAndMarksRequireBYOK(t *testing.T) {
	gin.SetMode(gin.TestMode)
	gov := NewAIGovernor(AIGovernanceConfig{
		QuotaProvider: &stubBYOKHeaderQuotaProvider{
			policy: &repository.AIQuotaPolicy{
				SchoolID:        "sch_1",
				Role:            "student",
				DailyTokenLimit: 1000,
				Enabled:         true,
			},
			usedTokens: 2000, // Quota exhausted
		},
	})

	var seenRequireBYOK bool
	r := gin.New()
	r.Use(func(c *gin.Context) {
		c.Set("authUser", &auth.AuthUser{ID: "stu_1", SchoolID: "sch_1", Role: "student"})
		c.Next()
	})
	r.POST("/api/ai/chat", gov.Middleware("ai.chat"), func(c *gin.Context) {
		seenRequireBYOK = ai.IsRequireBYOK(c.Request.Context())
		c.JSON(http.StatusOK, gin.H{"ok": true})
	})

	// Large payload (> 256 KiB) with X-AI-BYOK: 1 header bypasses daily quota and sets RequireBYOK.
	largeBody := `{"content":"` + strings.Repeat("A", 300*1024) + `","apiKey":"sk-personal-key"}`
	req := httptest.NewRequest(http.MethodPost, "/api/ai/chat", bytes.NewBufferString(largeBody))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set(HeaderAIBYOK, "1")
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 with X-AI-BYOK header, got %d %s", rec.Code, rec.Body.String())
	}
	if !seenRequireBYOK {
		t.Fatalf("expected ai.IsRequireBYOK(ctx) to be true when bypassing quota via X-AI-BYOK header")
	}
}

func TestAIGovernor_BodyAPIKeyExemptsAndMarksRequireBYOK(t *testing.T) {
	gin.SetMode(gin.TestMode)
	authenticator := newGovTestAuth()
	gov := NewAIGovernor(AIGovernanceConfig{
		QuotaProvider: &stubBYOKHeaderQuotaProvider{
			policy: &repository.AIQuotaPolicy{
				SchoolID:        "sch_1",
				Role:            "student",
				DailyTokenLimit: 1000,
				Enabled:         true,
			},
			usedTokens: 2000, // Quota exhausted
		},
	})

	var seenRequireBYOK bool
	r := gin.New()
	r.POST("/api/ai/chat", authenticator.RequireAuth(), gov.Middleware("ai.chat"), func(c *gin.Context) {
		seenRequireBYOK = ai.IsRequireBYOK(c.Request.Context())
		c.JSON(http.StatusOK, gin.H{"ok": true})
	})

	req := httptest.NewRequest(http.MethodPost, "/api/ai/chat", bytes.NewBufferString(`{"content":"hi","apiKey":"sk-personal-key"}`))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer tok:stu_1:sch_1:student")
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 with valid body apiKey, got %d %s", rec.Code, rec.Body.String())
	}
	if !seenRequireBYOK {
		t.Fatalf("expected ai.IsRequireBYOK(ctx) to be true when bypassing quota via body apiKey")
	}
}

func TestAIGovernor_SchoolBYOKDoesNotMarkRequireBYOK(t *testing.T) {
	gin.SetMode(gin.TestMode)
	authenticator := newGovTestAuth()
	gov := NewAIGovernor(AIGovernanceConfig{
		QuotaProvider: &stubBYOKHeaderQuotaProvider{
			policy: &repository.AIQuotaPolicy{
				SchoolID:        "sch_byok",
				Role:            "teacher",
				DailyTokenLimit: 1000,
				Enabled:         true,
			},
			usedTokens: 5000, // Quota exhausted
		},
		SchoolBYOKChecker: func(_ context.Context, schoolID string) (bool, error) {
			return schoolID == "sch_byok", nil
		},
	})

	var seenRequireBYOK bool
	r := gin.New()
	r.POST("/api/ai/chat", authenticator.RequireAuth(), gov.Middleware("ai.chat"), func(c *gin.Context) {
		seenRequireBYOK = ai.IsRequireBYOK(c.Request.Context())
		c.JSON(http.StatusOK, gin.H{"ok": true})
	})

	cases := []struct {
		name   string
		body   string
		header string
	}{
		{name: "plain_body", body: `{"content":"hello"}`},
		{name: "with_byok_header", body: `{"content":"hello"}`, header: "1"},
		{name: "with_body_apikey", body: `{"content":"hello","apiKey":"sk-user"}`},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			seenRequireBYOK = true
			req := httptest.NewRequest(http.MethodPost, "/api/ai/chat", bytes.NewBufferString(tc.body))
			req.Header.Set("Content-Type", "application/json")
			req.Header.Set("Authorization", "Bearer tok:tch_1:sch_byok:teacher")
			if tc.header != "" {
				req.Header.Set(HeaderAIBYOK, tc.header)
			}
			rec := httptest.NewRecorder()
			r.ServeHTTP(rec, req)

			if rec.Code != http.StatusOK {
				t.Fatalf("expected 200 with school BYOK active, got %d %s", rec.Code, rec.Body.String())
			}
			if seenRequireBYOK {
				t.Fatalf("expected ai.IsRequireBYOK(ctx) to be false when school BYOK is active")
			}
		})
	}
}

func TestAIGovernor_AgentActionConfirmDisablesRequestLevelBYOKExemption(t *testing.T) {
	gin.SetMode(gin.TestMode)

	authenticator := newGovTestAuth()
	var schoolBYOK bool
	gov := NewAIGovernor(AIGovernanceConfig{
		QuotaProvider: &stubBYOKHeaderQuotaProvider{
			policy: &repository.AIQuotaPolicy{
				SchoolID:        "sch_confirm",
				Role:            "teacher",
				DailyTokenLimit: 1000,
				Enabled:         true,
			},
			usedTokens: 5000, // Quota exhausted
		},
		SchoolBYOKChecker: func(_ context.Context, schoolID string) (bool, error) {
			return schoolID == "sch_confirm" && schoolBYOK, nil
		},
	})

	var seenRequireBYOK bool
	r := gin.New()
	r.POST("/api/agent/actions/:actionId/confirm", authenticator.RequireAuth(), gov.MiddlewareAsync("agent.action.confirm"), func(c *gin.Context) {
		seenRequireBYOK = ai.IsRequireBYOK(c.Request.Context())
		c.JSON(http.StatusOK, gin.H{"ok": true})
	})

	// 1. Request-body apiKey must NOT exempt agent.action.confirm from exhausted daily quota.
	reqBodyBYOK := httptest.NewRequest(http.MethodPost, "/api/agent/actions/act_1/confirm", bytes.NewBufferString(`{"apiKey":"sk-spoof","idempotencyKey":"k1"}`))
	reqBodyBYOK.Header.Set("Content-Type", "application/json")
	reqBodyBYOK.Header.Set("Authorization", "Bearer tok:tch_1:sch_confirm:teacher")
	recBodyBYOK := httptest.NewRecorder()
	r.ServeHTTP(recBodyBYOK, reqBodyBYOK)
	if recBodyBYOK.Code != http.StatusTooManyRequests || !strings.Contains(recBodyBYOK.Body.String(), "AI_DAILY_QUOTA_EXCEEDED") {
		t.Fatalf("expected 429 AI_DAILY_QUOTA_EXCEEDED for agent.action.confirm with body apiKey, got %d %s", recBodyBYOK.Code, recBodyBYOK.Body.String())
	}

	// 2. X-AI-BYOK header must NOT exempt agent.action.confirm from exhausted daily quota.
	reqHeaderBYOK := httptest.NewRequest(http.MethodPost, "/api/agent/actions/act_1/confirm", bytes.NewBufferString(`{"idempotencyKey":"k2"}`))
	reqHeaderBYOK.Header.Set("Content-Type", "application/json")
	reqHeaderBYOK.Header.Set("Authorization", "Bearer tok:tch_1:sch_confirm:teacher")
	reqHeaderBYOK.Header.Set(HeaderAIBYOK, "1")
	recHeaderBYOK := httptest.NewRecorder()
	r.ServeHTTP(recHeaderBYOK, reqHeaderBYOK)
	if recHeaderBYOK.Code != http.StatusTooManyRequests || !strings.Contains(recHeaderBYOK.Body.String(), "AI_DAILY_QUOTA_EXCEEDED") {
		t.Fatalf("expected 429 AI_DAILY_QUOTA_EXCEEDED for agent.action.confirm with X-AI-BYOK header, got %d %s", recHeaderBYOK.Code, recHeaderBYOK.Body.String())
	}

	// 3. School-level BYOK MUST still exempt agent.action.confirm without setting RequireBYOK.
	schoolBYOK = true
	gov.InvalidateSchoolBYOK("sch_confirm")
	seenRequireBYOK = true
	reqSchool := httptest.NewRequest(http.MethodPost, "/api/agent/actions/act_1/confirm", bytes.NewBufferString(`{"idempotencyKey":"k3"}`))
	reqSchool.Header.Set("Content-Type", "application/json")
	reqSchool.Header.Set("Authorization", "Bearer tok:tch_1:sch_confirm:teacher")
	recSchool := httptest.NewRecorder()
	r.ServeHTTP(recSchool, reqSchool)
	if recSchool.Code != http.StatusOK {
		t.Fatalf("expected 200 for agent.action.confirm with school BYOK active, got %d %s", recSchool.Code, recSchool.Body.String())
	}
	if seenRequireBYOK {
		t.Fatalf("expected ai.IsRequireBYOK(ctx) to be false for school BYOK on agent.action.confirm")
	}
}

type trackingReadCloser struct {
	r          io.Reader
	readCalls  atomic.Int64
	bytesRead  atomic.Int64
	closeCalls atomic.Int64
}

func (tr *trackingReadCloser) Read(p []byte) (int, error) {
	tr.readCalls.Add(1)
	n, err := tr.r.Read(p)
	tr.bytesRead.Add(int64(n))
	return n, err
}

func (tr *trackingReadCloser) Close() error {
	tr.closeCalls.Add(1)
	return nil
}

func TestAIGovernor_ShortCircuitsBodyReadWhenQuotaInactiveOrNotExhausted(t *testing.T) {
	gin.SetMode(gin.TestMode)
	authenticator := newGovTestAuth()

	largePayload := `{"imageDataUrl":"data:image/png;base64,` + strings.Repeat("A", 2*1024*1024) + `","apiKey":"sk-ignored-until-needed"}`

	cases := []struct {
		name              string
		provider          AIQuotaProvider
		schoolBYOK        bool
		endpoint          string
		byokHeader        string
		wantRequireBYOK   bool
		wantBodyReadInMW  bool
	}{
		{
			name:             "no_quota_provider_skips_body_read",
			provider:         nil,
			endpoint:         "ai.vision",
			wantRequireBYOK:  false,
			wantBodyReadInMW: false,
		},
		{
			name: "policy_disabled_skips_body_read",
			provider: &stubBYOKHeaderQuotaProvider{
				policy: &repository.AIQuotaPolicy{
					SchoolID:        "sch_sc",
					Role:            "teacher",
					DailyTokenLimit: 1000,
					Enabled:         false,
				},
				usedTokens: 5000,
			},
			endpoint:         "ai.vision",
			wantRequireBYOK:  false,
			wantBodyReadInMW: false,
		},
		{
			name: "zero_daily_limit_skips_body_read",
			provider: &stubBYOKHeaderQuotaProvider{
				policy: &repository.AIQuotaPolicy{
					SchoolID:        "sch_sc",
					Role:            "teacher",
					DailyTokenLimit: 0,
					Enabled:         true,
				},
				usedTokens: 5000,
			},
			endpoint:         "ai.vision",
			wantRequireBYOK:  false,
			wantBodyReadInMW: false,
		},
		{
			name:             "quota_inactive_with_byok_header_marks_require_byok_without_reading_body",
			provider:         nil,
			endpoint:         "ai.vision",
			byokHeader:       "1",
			wantRequireBYOK:  true,
			wantBodyReadInMW: false,
		},
		{
			name:             "quota_inactive_with_byok_header_and_school_byok_does_not_mark_require_byok",
			provider:         nil,
			schoolBYOK:       true,
			endpoint:         "ai.vision",
			byokHeader:       "1",
			wantRequireBYOK:  false,
			wantBodyReadInMW: false,
		},
		{
			name:             "quota_inactive_with_byok_header_on_agent_invoke_does_not_mark_require_byok",
			provider:         nil,
			endpoint:         "agent.action.invoke",
			byokHeader:       "1",
			wantRequireBYOK:  false,
			wantBodyReadInMW: false,
		},
		{
			name: "quota_active_not_exhausted_skips_body_read",
			provider: &stubBYOKHeaderQuotaProvider{
				policy: &repository.AIQuotaPolicy{
					SchoolID:        "sch_sc",
					Role:            "teacher",
					DailyTokenLimit: 10000,
					Enabled:         true,
				},
				usedTokens: 4000,
			},
			endpoint:         "ai.vision",
			wantRequireBYOK:  false,
			wantBodyReadInMW: false,
		},
		{
			name: "quota_exhausted_with_byok_header_short_circuits_without_body_read",
			provider: &stubBYOKHeaderQuotaProvider{
				policy: &repository.AIQuotaPolicy{
					SchoolID:        "sch_sc",
					Role:            "teacher",
					DailyTokenLimit: 1000,
					Enabled:         true,
				},
				usedTokens: 5000,
			},
			endpoint:         "ai.vision",
			byokHeader:       "true",
			wantRequireBYOK:  true,
			wantBodyReadInMW: false,
		},
		{
			name: "quota_exhausted_with_school_byok_short_circuits_without_body_read",
			provider: &stubBYOKHeaderQuotaProvider{
				policy: &repository.AIQuotaPolicy{
					SchoolID:        "sch_sc",
					Role:            "teacher",
					DailyTokenLimit: 1000,
					Enabled:         true,
				},
				usedTokens: 5000,
			},
			schoolBYOK:       true,
			endpoint:         "ai.vision",
			wantRequireBYOK:  false,
			wantBodyReadInMW: false,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			gov := NewAIGovernor(AIGovernanceConfig{
				QuotaProvider: tc.provider,
				SchoolBYOKChecker: func(_ context.Context, _ string) (bool, error) {
					return tc.schoolBYOK, nil
				},
			})

			var (
				readsBeforeHandler int64
				seenRequireBYOK    bool
			)
			body := &trackingReadCloser{r: strings.NewReader(largePayload)}

			r := gin.New()
			r.POST("/api/ai/test", authenticator.RequireAuth(), gov.Middleware(tc.endpoint), func(c *gin.Context) {
				readsBeforeHandler = body.readCalls.Load()
				seenRequireBYOK = ai.IsRequireBYOK(c.Request.Context())
				c.JSON(http.StatusOK, gin.H{"ok": true})
			})

			req := httptest.NewRequest(http.MethodPost, "/api/ai/test", body)
			req.ContentLength = int64(len(largePayload))
			req.Header.Set("Content-Type", "application/json")
			req.Header.Set("Authorization", "Bearer tok:tch_sc:sch_sc:teacher")
			if tc.byokHeader != "" {
				req.Header.Set(HeaderAIBYOK, tc.byokHeader)
			}

			rec := httptest.NewRecorder()
			r.ServeHTTP(rec, req)

			if rec.Code != http.StatusOK {
				t.Fatalf("expected 200, got %d body=%s", rec.Code, rec.Body.String())
			}
			if !tc.wantBodyReadInMW && readsBeforeHandler != 0 {
				t.Fatalf("expected 0 body reads inside middleware, got %d", readsBeforeHandler)
			}
			if seenRequireBYOK != tc.wantRequireBYOK {
				t.Fatalf("expected ai.IsRequireBYOK=%v, got %v", tc.wantRequireBYOK, seenRequireBYOK)
			}
		})
	}
}

func TestAIGovernor_AgentActionInvokeDisablesRequestBYOKWithoutReadingBody(t *testing.T) {
	gin.SetMode(gin.TestMode)
	authenticator := newGovTestAuth()

	gov := NewAIGovernor(AIGovernanceConfig{
		QuotaProvider: &stubBYOKHeaderQuotaProvider{
			policy: &repository.AIQuotaPolicy{
				SchoolID:        "sch_invoke",
				Role:            "teacher",
				DailyTokenLimit: 1000,
				Enabled:         true,
			},
			usedTokens: 2000, // exhausted
		},
	})

	r := gin.New()
	r.POST("/api/agent/actions/invoke", authenticator.RequireAuth(), gov.Middleware("agent.action.invoke"), func(c *gin.Context) {
		c.JSON(http.StatusOK, gin.H{"ok": true})
	})

	payload := `{"apiKey":"sk-spoof","tool":"grade"}`
	body := &trackingReadCloser{r: strings.NewReader(payload)}
	req := httptest.NewRequest(http.MethodPost, "/api/agent/actions/invoke", body)
	req.ContentLength = int64(len(payload))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer tok:tch_inv:sch_invoke:teacher")
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, req)

	if rec.Code != http.StatusTooManyRequests || !strings.Contains(rec.Body.String(), "AI_DAILY_QUOTA_EXCEEDED") {
		t.Fatalf("expected 429 AI_DAILY_QUOTA_EXCEEDED for agent.action.invoke, got %d %s", rec.Code, rec.Body.String())
	}
	if body.readCalls.Load() != 0 {
		t.Fatalf("expected 0 body reads for disabled request-BYOK endpoint agent.action.invoke, got %d", body.readCalls.Load())
	}
}

func BenchmarkAIGovernor_LargePayload_QuotaNotExhausted(b *testing.B) {
	gin.SetMode(gin.ReleaseMode)
	gov := NewAIGovernor(AIGovernanceConfig{
		DefaultUserRPM:      1_000_000,
		DefaultSchoolRPM:    1_000_000,
		DefaultUserConcurr:  1000,
		DefaultSchoolConcur: 1000,
		QuotaProvider: &stubBYOKHeaderQuotaProvider{
			policy: &repository.AIQuotaPolicy{
				SchoolID:        "sch_bench",
				Role:            "teacher",
				DailyTokenLimit: 1_000_000,
				RPMLimit:        1_000_000,
				MaxConcurrent:   1000,
				Enabled:         true,
			},
			usedTokens: 10_000,
		},
	})

	r := gin.New()
	r.Use(func(c *gin.Context) {
		c.Set(auth.ContextUserKey, &auth.AuthUser{ID: "tch_bench", SchoolID: "sch_bench", Role: "teacher"})
		c.Next()
	})
	r.POST("/api/ai/vision", gov.Middleware("ai.vision"), func(c *gin.Context) {
		c.Status(http.StatusOK)
	})

	payload := []byte(`{"imageDataUrl":"data:image/png;base64,` + strings.Repeat("A", 2*1024*1024) + `"}`)

	b.ReportAllocs()
	b.ResetTimer()
	for range b.N {
		req := httptest.NewRequest(http.MethodPost, "/api/ai/vision", bytes.NewReader(payload))
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			b.Fatalf("expected 200, got %d", rec.Code)
		}
	}
}

func BenchmarkAIGovernor_LargePayload_BYOKHeaderShortCircuit(b *testing.B) {
	gin.SetMode(gin.ReleaseMode)
	gov := NewAIGovernor(AIGovernanceConfig{
		DefaultUserRPM:      1_000_000,
		DefaultSchoolRPM:    1_000_000,
		DefaultUserConcurr:  1000,
		DefaultSchoolConcur: 1000,
		QuotaProvider: &stubBYOKHeaderQuotaProvider{
			policy: &repository.AIQuotaPolicy{
				SchoolID:        "sch_bench_hdr",
				Role:            "teacher",
				DailyTokenLimit: 1000,
				RPMLimit:        1_000_000,
				MaxConcurrent:   1000,
				Enabled:         true,
			},
			usedTokens: 5000, // exhausted
		},
	})

	r := gin.New()
	r.Use(func(c *gin.Context) {
		c.Set(auth.ContextUserKey, &auth.AuthUser{ID: "tch_bench_hdr", SchoolID: "sch_bench_hdr", Role: "teacher"})
		c.Next()
	})
	r.POST("/api/ai/vision", gov.Middleware("ai.vision"), func(c *gin.Context) {
		c.Status(http.StatusOK)
	})

	payload := []byte(`{"imageDataUrl":"data:image/png;base64,` + strings.Repeat("A", 2*1024*1024) + `","apiKey":"sk-bench"}`)

	b.ReportAllocs()
	b.ResetTimer()
	for range b.N {
		req := httptest.NewRequest(http.MethodPost, "/api/ai/vision", bytes.NewReader(payload))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set(HeaderAIBYOK, "1")
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			b.Fatalf("expected 200, got %d", rec.Code)
		}
	}
}

func BenchmarkRequestHasBYOKKey_KnownContentLength(b *testing.B) {
	gin.SetMode(gin.ReleaseMode)
	payload := []byte(`{"imageDataUrl":"data:image/png;base64,` + strings.Repeat("A", 1*1024*1024) + `","apiKey":"sk-bench-fallback"}`)

	b.ReportAllocs()
	b.ResetTimer()
	for range b.N {
		rec := httptest.NewRecorder()
		c, _ := gin.CreateTestContext(rec)
		req := httptest.NewRequest(http.MethodPost, "/api/ai/vision", bytes.NewReader(payload))
		req.Header.Set("Content-Type", "application/json")
		c.Request = req
		if !requestHasBYOKKey(c) {
			b.Fatalf("expected apiKey detected")
		}
		_ = c.Request.Body.Close()
	}
}
