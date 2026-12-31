package middleware

import (
	"context"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

type stubDailyQuotaProvider struct {
	policy     *repository.AIQuotaPolicy
	usedTokens int64
}

func (s *stubDailyQuotaProvider) GetEffectiveQuotaPolicy(_ context.Context, _, _ string) (*repository.AIQuotaPolicy, error) {
	return s.policy, nil
}

func (s *stubDailyQuotaProvider) GetDailyPlatformTokens(_ context.Context, _, _ string, _ time.Time) (int64, error) {
	return s.usedTokens, nil
}

func withTestAuthUser(user *auth.AuthUser) gin.HandlerFunc {
	return func(c *gin.Context) {
		c.Set(auth.ContextUserKey, user)
		c.Next()
	}
}

func TestAIGovernorFamilyPackReservationInjectionAndDeferRelease(t *testing.T) {
	gin.SetMode(gin.TestMode)

	quotaProvider := &stubDailyQuotaProvider{
		policy: &repository.AIQuotaPolicy{
			SchoolID:        "sch_fp",
			Role:            "student",
			DailyTokenLimit: 10000,
			RPMLimit:        20,
			MaxConcurrent:   4,
			Enabled:         true,
		},
		usedTokens: 10000, // 日配额已耗尽
	}

	t.Run("success injects CallMeta and keeps reservation for atomic deduction", func(t *testing.T) {
		var mu sync.Mutex
		var released []string
		var capturedMeta ai.CallMeta

		gov := NewAIGovernor(AIGovernanceConfig{
			QuotaProvider: quotaProvider,
			FamilyPackReserver: func(_ context.Context, schoolID, userID, role, _ string, _ int64, _ time.Duration, _ time.Time) (string, bool, error) {
				if schoolID != "sch_fp" || userID != "stu_1" || role != "student" {
					t.Errorf("unexpected reserve args: %s %s %s", schoolID, userID, role)
				}
				return "fpres_ok_1", true, nil
			},
			FamilyPackReleaser: func(_ context.Context, reservationID string) error {
				mu.Lock()
				released = append(released, reservationID)
				mu.Unlock()
				return nil
			},
		})

		r := gin.New()
		r.POST("/ai", withTestAuthUser(&auth.AuthUser{ID: "stu_1", SchoolID: "sch_fp", Role: "student"}), gov.Middleware("/api/ai/chat"), func(c *gin.Context) {
			capturedMeta = ai.CallMetaFromContext(c.Request.Context())
			c.JSON(http.StatusOK, gin.H{"ok": true})
		})

		w := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodPost, "/ai", nil)
		r.ServeHTTP(w, req)

		if w.Code != http.StatusOK {
			t.Fatalf("expected 200, got %d body=%s", w.Code, w.Body.String())
		}
		if !capturedMeta.FamilyPackBilled || capturedMeta.FamilyPackReservationID != "fpres_ok_1" {
			t.Fatalf("expected CallMeta with FamilyPackBilled=true and resID=fpres_ok_1, got %+v", capturedMeta)
		}
		mu.Lock()
		defer mu.Unlock()
		if len(released) != 0 {
			t.Fatalf("expected reservation not released on 200 handoff, got released=%v", released)
		}
	})

	t.Run("handler error releases reservation via defer", func(t *testing.T) {
		var mu sync.Mutex
		var released []string

		gov := NewAIGovernor(AIGovernanceConfig{
			QuotaProvider: quotaProvider,
			FamilyPackReserver: func(_ context.Context, _, _, _, _ string, _ int64, _ time.Duration, _ time.Time) (string, bool, error) {
				return "fpres_err_1", true, nil
			},
			FamilyPackReleaser: func(_ context.Context, reservationID string) error {
				mu.Lock()
				released = append(released, reservationID)
				mu.Unlock()
				return nil
			},
		})

		r := gin.New()
		r.POST("/ai", withTestAuthUser(&auth.AuthUser{ID: "stu_1", SchoolID: "sch_fp", Role: "student"}), gov.Middleware("/api/ai/chat"), func(c *gin.Context) {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "boom"})
		})

		w := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodPost, "/ai", nil)
		r.ServeHTTP(w, req)

		if w.Code != http.StatusInternalServerError {
			t.Fatalf("expected 500, got %d", w.Code)
		}
		mu.Lock()
		defer mu.Unlock()
		if len(released) != 1 || released[0] != "fpres_err_1" {
			t.Fatalf("expected reservation fpres_err_1 released on 500, got %v", released)
		}
	})

	t.Run("exhausted family pack rejects with 429 AI_DAILY_QUOTA_EXCEEDED", func(t *testing.T) {
		gov := NewAIGovernor(AIGovernanceConfig{
			QuotaProvider: quotaProvider,
			FamilyPackReserver: func(_ context.Context, _, _, _, _ string, _ int64, _ time.Duration, _ time.Time) (string, bool, error) {
				return "", false, nil
			},
		})

		r := gin.New()
		r.POST("/ai", withTestAuthUser(&auth.AuthUser{ID: "stu_1", SchoolID: "sch_fp", Role: "student"}), gov.Middleware("/api/ai/chat"), func(c *gin.Context) {
			c.JSON(http.StatusOK, gin.H{"ok": true})
		})

		w := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodPost, "/ai", nil)
		r.ServeHTTP(w, req)

		if w.Code != http.StatusTooManyRequests {
			t.Fatalf("expected 429 when family pack exhausted, got %d body=%s", w.Code, w.Body.String())
		}
	})

	t.Run("fallback to FamilyBonusChecker when reserver disabled still marks FamilyPackBilled", func(t *testing.T) {
		var capturedMeta ai.CallMeta
		gov := NewAIGovernor(AIGovernanceConfig{
			QuotaProvider: quotaProvider,
			FamilyBonusChecker: func(_ context.Context, _, _, _ string, _ time.Time) (int64, error) {
				return 5000, nil
			},
		})

		r := gin.New()
		r.POST("/ai", withTestAuthUser(&auth.AuthUser{ID: "par_1", SchoolID: "sch_fp", Role: "parent"}), gov.Middleware("/api/ai/chat"), func(c *gin.Context) {
			capturedMeta = ai.CallMetaFromContext(c.Request.Context())
			c.JSON(http.StatusOK, gin.H{"ok": true})
		})

		w := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodPost, "/ai", nil)
		r.ServeHTTP(w, req)

		if w.Code != http.StatusOK {
			t.Fatalf("expected 200, got %d", w.Code)
		}
		if !capturedMeta.FamilyPackBilled {
			t.Fatalf("expected FamilyPackBilled=true on fallback path, got %+v", capturedMeta)
		}
	})
}
