package middleware

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

func TestAIGovernor_DailyQuotaExceededRoleDifferentiation(t *testing.T) {
	gin.SetMode(gin.TestMode)

	fixedNow := time.Date(2026, 12, 27, 10, 30, 0, 0, time.UTC)

	tests := []struct {
		role               string
		wantRecoveryAction string
		wantAllowByok      bool
		forbidByokTerms    bool
	}{
		{
			role:               "student",
			wantRecoveryAction: "request_expansion",
			wantAllowByok:      false,
			forbidByokTerms:    true,
		},
		{
			role:               "parent",
			wantRecoveryAction: "request_expansion",
			wantAllowByok:      false,
			forbidByokTerms:    true,
		},
		{
			role:               "teacher",
			wantRecoveryAction: "request_expansion",
			wantAllowByok:      true,
			forbidByokTerms:    false,
		},
		{
			role:               "admin",
			wantRecoveryAction: "manage_plan_or_byok",
			wantAllowByok:      true,
			forbidByokTerms:    false,
		},
	}

	for _, tc := range tests {
		t.Run(tc.role, func(t *testing.T) {
			qp := &stubQuotaProvider{
				policy: &repository.AIQuotaPolicy{
					SchoolID:        "sch_role_test",
					Role:            tc.role,
					DailyTokenLimit: 1000,
					RPMLimit:        30,
					MaxConcurrent:   4,
					Enabled:         true,
				},
				dailyUsed: 1500,
			}
			gov := NewAIGovernor(AIGovernanceConfig{
				QuotaProvider: qp,
				Now:           func() time.Time { return fixedNow },
			})

			r := gin.New()
			r.POST("/api/ai/chat", func(c *gin.Context) {
				c.Set("auth_user", &auth.AuthUser{
					ID:       "usr_" + tc.role,
					SchoolID: "sch_role_test",
					Role:     tc.role,
				})
				c.Next()
			}, gov.Middleware("ai.chat"), func(c *gin.Context) {
				c.JSON(http.StatusOK, gin.H{"ok": true})
			})

			req := httptest.NewRequest(http.MethodPost, "/api/ai/chat", strings.NewReader(`{"messages":[{"role":"user","content":"hi"}]}`))
			req.Header.Set("Content-Type", "application/json")
			w := httptest.NewRecorder()
			r.ServeHTTP(w, req)

			if w.Code != http.StatusTooManyRequests {
				t.Fatalf("role=%s: expected 429, got %d body=%s", tc.role, w.Code, w.Body.String())
			}

			var env struct {
				Error struct {
					Code           string `json:"code"`
					Message        string `json:"message"`
					Role           string `json:"role"`
					RecoveryAction string `json:"recoveryAction"`
					AllowByok      bool   `json:"allowByok"`
					ResetAt        string `json:"resetAt"`
				} `json:"error"`
			}
			if err := json.Unmarshal(w.Body.Bytes(), &env); err != nil {
				t.Fatalf("unmarshal 429 body: %v body=%s", err, w.Body.String())
			}

			if env.Error.Code != "AI_DAILY_QUOTA_EXCEEDED" {
				t.Fatalf("expected AI_DAILY_QUOTA_EXCEEDED, got %q", env.Error.Code)
			}
			if env.Error.Role != tc.role {
				t.Fatalf("expected role=%q, got %q", tc.role, env.Error.Role)
			}
			if env.Error.RecoveryAction != tc.wantRecoveryAction {
				t.Fatalf("role=%s: expected recoveryAction=%q, got %q", tc.role, tc.wantRecoveryAction, env.Error.RecoveryAction)
			}
			if env.Error.AllowByok != tc.wantAllowByok {
				t.Fatalf("role=%s: expected allowByok=%v, got %v", tc.role, tc.wantAllowByok, env.Error.AllowByok)
			}
			if env.Error.ResetAt != "2026-12-28T00:00:00Z" {
				t.Fatalf("expected resetAt=2026-12-28T00:00:00Z, got %q", env.Error.ResetAt)
			}
			if tc.forbidByokTerms {
				upper := strings.ToUpper(env.Error.Message)
				if strings.Contains(upper, "BYOK") || strings.Contains(upper, "API KEY") || strings.Contains(env.Error.Message, "密钥") {
					t.Fatalf("role=%s message must not contain BYOK/API Key terms, got %q", tc.role, env.Error.Message)
				}
			}
		})
	}
}
