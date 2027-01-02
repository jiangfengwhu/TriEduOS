package router

import (
	"context"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
	"github.com/jiangfengwhu/TriEduOS/server/internal/handler"
	"github.com/jiangfengwhu/TriEduOS/server/internal/middleware"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/storage"
)

type govCoverageSessionStore struct {
	users map[string]*auth.AuthUser
}

func (s *govCoverageSessionStore) ResolveSession(_ context.Context, rawToken string) (*auth.AuthUser, error) {
	return s.users[rawToken], nil
}

type govCoverageMeteringStore struct {
	policy      *repository.AIQuotaPolicy
	dailyTokens int64
}

func (s *govCoverageMeteringStore) RecordUsageEvent(_ context.Context, _ ai.UsageEvent) error {
	return nil
}

func (s *govCoverageMeteringStore) QueryUsageReport(_ context.Context, _ repository.AIUsageFilter) (*repository.AIUsageReport, error) {
	return &repository.AIUsageReport{}, nil
}

func (s *govCoverageMeteringStore) ListQuotaPolicies(_ context.Context, _ string) ([]repository.AIQuotaPolicy, error) {
	return nil, nil
}

func (s *govCoverageMeteringStore) GetEffectiveQuotaPolicy(_ context.Context, schoolID, role string) (*repository.AIQuotaPolicy, error) {
	if s.policy == nil {
		return nil, nil
	}
	cp := *s.policy
	cp.SchoolID = schoolID
	if cp.Role == "" {
		cp.Role = role
	}
	return &cp, nil
}

func (s *govCoverageMeteringStore) UpsertQuotaPolicy(_ context.Context, _ repository.UpsertAIQuotaPolicyInput) (*repository.AIQuotaPolicy, error) {
	return nil, nil
}

func (s *govCoverageMeteringStore) DeleteQuotaPolicy(_ context.Context, _, _ string) error {
	return nil
}

func (s *govCoverageMeteringStore) GetDailyPlatformTokens(_ context.Context, _, _ string, _ time.Time) (int64, error) {
	return s.dailyTokens, nil
}

func materializeRoutePath(pattern string) string {
	parts := strings.Split(pattern, "/")
	for i, part := range parts {
		if strings.HasPrefix(part, ":") {
			parts[i] = "test-id-1"
		}
	}
	return strings.Join(parts, "/")
}

func TestAIRoutesGovernanceCoverage(t *testing.T) {
	tmpDir := t.TempDir()
	store, err := storage.NewLocalStorage(filepath.Join(tmpDir, "storage"))
	if err != nil {
		t.Fatalf("NewLocalStorage: %v", err)
	}

	sessionStore := &govCoverageSessionStore{
		users: map[string]*auth.AuthUser{
			"teacher-token": {ID: "usr-teacher-gov", SchoolID: "sch-gov-1", Role: "teacher"},
			"admin-token":   {ID: "usr-admin-gov", SchoolID: "sch-gov-1", Role: "admin"},
			"student-token": {ID: "usr-student-gov", SchoolID: "sch-gov-1", Role: "student"},
			"parent-token":  {ID: "usr-parent-gov", SchoolID: "sch-gov-1", Role: "parent"},
		},
	}
	authenticator := auth.NewAuthenticator("trieduos_session", sessionStore)
	meteringStore := &govCoverageMeteringStore{
		policy: &repository.AIQuotaPolicy{
			Role:            "*",
			DailyTokenLimit: 100,
			RPMLimit:        50,
			MaxConcurrent:   4,
			Enabled:         true,
		},
		dailyTokens: 500, // 超过日配额，所有挂载 AIGovernor 的路由必须在进入 handler 前返回 429 AI_DAILY_QUOTA_EXCEEDED
	}

	engine := New(Dependencies{
		Config: config.Config{
			AppEnv:    "test",
			AppDomain: "eduos.297782.xyz",
			StaticDir: filepath.Join(tmpDir, "static"),
			JWTSecret: "test-secret",
		},
		DBHealth:        stubDBHealth{err: nil},
		Storage:         store,
		Authenticator:   authenticator,
		AIMeteringStore: meteringStore,
	})

	// 所有已知必须挂载 AIGovernor 的 AI 路由及其调用角色 token
	requiredGovernedRoutes := map[string]string{
		"POST /api/classes/:classId/report-cards/:cardId/ai-draft":                    "teacher-token",
		"POST /api/school/ai-settings/test":                                           "admin-token",
		"POST /api/ai/test":                                                           "teacher-token",
		"POST /api/ai/chat":                                                           "teacher-token",
		"POST /api/ai/inline-polish":                                                  "teacher-token",
		"POST /api/ai/structured-draft":                                               "teacher-token",
		"POST /api/ai/assignments/parse-exam":                                         "teacher-token",
		"POST /api/teacher/lesson-plans/generate":                                     "teacher-token",
		"POST /api/teacher/assignments/generate":                                      "teacher-token",
		"POST /api/submissions/:submissionId/ai-grade":                                "teacher-token",
		"POST /api/student/mistakes/recognize-photo":                                  "student-token",
		"POST /api/student/mistakes/:id/practice":                                     "student-token",
		"POST /api/student/textbooks/:textbookId/chapters/:chapterId/practice":        "student-token",
		"POST /api/student/tutor/sessions/:id/messages":                               "student-token",
		"POST /api/student/tutor/sessions/:id/mastery-check":                          "student-token",
		"POST /api/student/tutor/sessions/:id/mastery-check/:practiceId/submit":       "student-token",
		"POST /api/student/practice/:sessionId/submit":                                "student-token",
		"POST /api/parent/children/:studentId/reports/generate":                       "parent-token",
		"POST /api/messages/:messageId/translate":                                     "teacher-token",
		"POST /api/documents/:id/ocr-page":                                            "teacher-token",
		"POST /api/assignments/:assignmentId/paper-scans":                             "teacher-token",
	}

	// 显式豁免的非 LLM 推理写接口（如配置/会话/提示词模板 CRUD、配额申请、计费订单等）
	nonLLMWriteAllowlist := map[string]bool{
		"POST /api/ai/sessions":                           true,
		"PUT /api/ai/sessions/:id":                        true,
		"POST /api/ai/prompt-templates":                   true,
		"PUT /api/ai/prompt-templates/:id":                true,
		"POST /api/ai/prompt-templates/:id/use":           true,
		"POST /api/ai/quota/requests":                     true,
		"PUT /api/ai/instructions/personal":               true,
		"PUT /api/ai/instructions/classes/:classId":       true,
		"POST /api/ai/family-packs/purchase":              true,
		"POST /api/ai/family-packs/notify-parent":         true,
		"POST /api/ai/family-packs/:id/confirm-sandbox":   true,
		"POST /api/ai/family-packs/:id/cancel":            true,
		"POST /api/ai/family-packs/:id/refund":            true,
		"PUT /api/admin/ai/quotas":                        true,
		"PUT /api/admin/ai/plan":                          true,
		"POST /api/admin/ai/plan/schedule-change":         true,
		"PUT /api/admin/ai/billing/invoice-profile":       true,
		"POST /api/admin/ai/billing/preview":              true,
		"POST /api/admin/ai/billing/po":                   true,
		"POST /api/admin/ai/billing/checkout":             true,
		"POST /api/admin/ai/billing/orders/:id/pay":       true,
		"POST /api/admin/ai/billing/orders/:id/proof":     true,
		"POST /api/admin/ai/billing/orders/:id/cancel":    true,
		"POST /api/admin/ai/billing/orders/:id/confirm":   true,
		"POST /api/admin/ai/billing/orders/:id/refund":    true,
	}

	registered := make(map[string]bool)
	for _, rt := range engine.Routes() {
		key := rt.Method + " " + rt.Path
		registered[key] = true

		// 防回归守卫：任何新增的含 /ai/、/ai-draft、/ai-grade 路径的写路由必须纳入治理清单或显式豁免
		if rt.Method == http.MethodPost || rt.Method == http.MethodPut {
			looksLikeAIRoute := strings.Contains(rt.Path, "/ai/") ||
				strings.Contains(rt.Path, "/ai-draft") ||
				strings.Contains(rt.Path, "/ai-grade") ||
				strings.Contains(rt.Path, "/ai-settings/test")
			if looksLikeAIRoute && requiredGovernedRoutes[key] == "" && !nonLLMWriteAllowlist[key] {
				t.Errorf("detected ungoverned AI-like route %q: add AIGovernor middleware and register it in TestAIRoutesGovernanceCoverage (or explicitly allowlist if non-LLM)", key)
			}
		}
	}

	for routeKey, token := range requiredGovernedRoutes {
		if !registered[routeKey] {
			t.Fatalf("expected AI route %q to be registered in router.New()", routeKey)
		}
		parts := strings.SplitN(routeKey, " ", 2)
		method, pattern := parts[0], parts[1]
		reqPath := materializeRoutePath(pattern)

		req := httptest.NewRequest(method, reqPath, strings.NewReader(`{}`))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Authorization", "Bearer "+token)
		w := httptest.NewRecorder()
		engine.ServeHTTP(w, req)

		if w.Code != http.StatusTooManyRequests || !strings.Contains(w.Body.String(), "AI_DAILY_QUOTA_EXCEEDED") {
			t.Errorf("route %s expected 429 AI_DAILY_QUOTA_EXCEEDED from AIGovernor, got status=%d body=%s", routeKey, w.Code, w.Body.String())
		}
	}
}

func TestTermReportCardAIDraft_GovernanceRateAndConcurrencyLimits(t *testing.T) {
	sessionStore := &govCoverageSessionStore{
		users: map[string]*auth.AuthUser{
			"teacher-token": {ID: "usr-teacher-limit", SchoolID: "sch-limit-1", Role: "teacher"},
		},
	}
	authenticator := auth.NewAuthenticator("trieduos_session", sessionStore)

	t.Run("rpm_limit_blocks_second_request", func(t *testing.T) {
		gov := middleware.NewAIGovernor(middleware.AIGovernanceConfig{
			QuotaProvider: &govCoverageMeteringStore{
				policy: &repository.AIQuotaPolicy{
					Role:            "*",
					DailyTokenLimit: 100000,
					RPMLimit:        1,
					MaxConcurrent:   4,
					Enabled:         true,
				},
				dailyTokens: 0,
			},
		})
		h := handler.NewTermReportCardHandler(nil, authenticator, false)
		h.SetGovernor(gov)

		e := gin.New()
		api := e.Group("/api")
		h.RegisterRoutes(api)

		// 第一次请求放行治理后因 svc=nil 会 panic，用 Recovery 捕获以仅验证治理放行计数
		eWithRec := gin.New()
		eWithRec.Use(gin.CustomRecovery(func(c *gin.Context, _ any) {
			c.Status(http.StatusInternalServerError)
		}))
		h.RegisterRoutes(eWithRec.Group("/api"))

		req1 := httptest.NewRequest(http.MethodPost, "/api/classes/cls-1/report-cards/card-1/ai-draft", strings.NewReader(`{}`))
		req1.Header.Set("Authorization", "Bearer teacher-token")
		w1 := httptest.NewRecorder()
		eWithRec.ServeHTTP(w1, req1)
		if w1.Code == http.StatusTooManyRequests {
			t.Fatalf("first request should pass RPM=1, got 429 body=%s", w1.Body.String())
		}

		req2 := httptest.NewRequest(http.MethodPost, "/api/classes/cls-1/report-cards/card-1/ai-draft", strings.NewReader(`{}`))
		req2.Header.Set("Authorization", "Bearer teacher-token")
		w2 := httptest.NewRecorder()
		eWithRec.ServeHTTP(w2, req2)
		if w2.Code != http.StatusTooManyRequests || !strings.Contains(w2.Body.String(), "AI_RPM_LIMITED") {
			t.Fatalf("second request expected 429 AI_RPM_LIMITED, got status=%d body=%s", w2.Code, w2.Body.String())
		}
	})

	t.Run("concurrency_limit_blocks_parallel_request", func(t *testing.T) {
		gov := middleware.NewAIGovernor(middleware.AIGovernanceConfig{
			QuotaProvider: &govCoverageMeteringStore{
				policy: &repository.AIQuotaPolicy{
					Role:            "*",
					DailyTokenLimit: 100000,
					RPMLimit:        50,
					MaxConcurrent:   1,
					Enabled:         true,
				},
				dailyTokens: 0,
			},
		})

		entered := make(chan struct{})
		release := make(chan struct{})
		e := gin.New()
		e.POST(
			"/api/classes/:classId/report-cards/:cardId/ai-draft",
			authenticator.RequireAuth("teacher", "admin"),
			gov.Middleware("teacher.report_card.ai_draft"),
			func(c *gin.Context) {
				close(entered)
				<-release
				c.JSON(http.StatusOK, gin.H{"ok": true})
			},
		)

		var wg sync.WaitGroup
		wg.Add(1)
		w1 := httptest.NewRecorder()
		go func() {
			defer wg.Done()
			req1 := httptest.NewRequest(http.MethodPost, "/api/classes/cls-1/report-cards/card-1/ai-draft", strings.NewReader(`{}`))
			req1.Header.Set("Authorization", "Bearer teacher-token")
			e.ServeHTTP(w1, req1)
		}()

		<-entered

		req2 := httptest.NewRequest(http.MethodPost, "/api/classes/cls-1/report-cards/card-1/ai-draft", strings.NewReader(`{}`))
		req2.Header.Set("Authorization", "Bearer teacher-token")
		w2 := httptest.NewRecorder()
		e.ServeHTTP(w2, req2)

		close(release)
		wg.Wait()

		if w1.Code != http.StatusOK {
			t.Fatalf("first request expected 200, got %d body=%s", w1.Code, w1.Body.String())
		}
		if w2.Code != http.StatusTooManyRequests || !strings.Contains(w2.Body.String(), "AI_CONCURRENCY_LIMIT") {
			t.Fatalf("concurrent request expected 429 AI_CONCURRENCY_LIMIT, got status=%d body=%s", w2.Code, w2.Body.String())
		}
	})
}
