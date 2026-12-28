package middleware

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
	"github.com/jiangfengwhu/TriEduOS/server/internal/db"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

type demoStubSessionStore struct{}

func (demoStubSessionStore) ResolveSession(_ context.Context, token string) (*auth.AuthUser, error) {
	// token 格式: "demo:<id>:<school>:<role>" 或 "real:<id>:<school>:<role>"
	parts := strings.Split(token, ":")
	if len(parts) != 4 {
		return nil, nil
	}
	return &auth.AuthUser{
		ID:       parts[1],
		SchoolID: parts[2],
		Role:     parts[3],
		IsDemo:   parts[0] == "demo",
	}, nil
}

type noPolicyUsageProvider struct {
	dailyUsed int64
}

func (p *noPolicyUsageProvider) GetEffectiveQuotaPolicy(_ context.Context, _, _ string) (*repository.AIQuotaPolicy, error) {
	return nil, nil
}

func (p *noPolicyUsageProvider) GetDailyPlatformTokens(_ context.Context, _, _ string, _ time.Time) (int64, error) {
	return p.dailyUsed, nil
}

func TestAIGovernor_DemoAccountDefaultLowQuotaAndForceMock(t *testing.T) {
	gin.SetMode(gin.TestMode)
	authenticator := auth.NewAuthenticator(auth.DefaultSessionCookieName, demoStubSessionStore{})

	// 1. 学校无 ai_quota_policies 时，演示账号强制套用低配额策略并拦截超额请求
	govQuota := NewAIGovernor(AIGovernanceConfig{
		QuotaProvider:       &noPolicyUsageProvider{dailyUsed: 5000},
		DemoDailyTokenLimit: 5000,
		DemoRPMLimit:        5,
		DemoMaxConcurrent:   1,
	})
	rQuota := gin.New()
	rQuota.POST("/ai/chat", authenticator.RequireAuth(), govQuota.Middleware("ai.chat"), func(c *gin.Context) {
		c.JSON(http.StatusOK, gin.H{"ok": true})
	})

	reqDemo := httptest.NewRequest(http.MethodPost, "/ai/chat", bytes.NewBufferString(`{"message":"hi"}`))
	reqDemo.Header.Set("Content-Type", "application/json")
	reqDemo.Header.Set("Authorization", "Bearer demo:usr_demo_1:sch_demo:teacher")
	wDemo := httptest.NewRecorder()
	rQuota.ServeHTTP(wDemo, reqDemo)
	if wDemo.Code != http.StatusTooManyRequests || !strings.Contains(wDemo.Body.String(), "AI_DAILY_QUOTA_EXCEEDED") {
		t.Fatalf("expected demo user without school policy to be blocked by default demo quota, got %d %s", wDemo.Code, wDemo.Body.String())
	}

	// 普通非演示账号在无学校策略时不受演示默认配额拦截
	reqReal := httptest.NewRequest(http.MethodPost, "/ai/chat", bytes.NewBufferString(`{"message":"hi"}`))
	reqReal.Header.Set("Content-Type", "application/json")
	reqReal.Header.Set("Authorization", "Bearer real:usr_real_1:sch_demo:teacher")
	wReal := httptest.NewRecorder()
	rQuota.ServeHTTP(wReal, reqReal)
	if wReal.Code != http.StatusOK {
		t.Fatalf("expected non-demo user without school policy to pass, got %d %s", wReal.Code, wReal.Body.String())
	}

	// 2. 开启 DemoForceMock 时，演示账号被注入 ai.WithForceMock，ai.Registry 强制走 Mock 不消耗真实上游
	var upstreamCalls atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		upstreamCalls.Add(1)
		w.WriteHeader(http.StatusOK)
	}))
	defer upstream.Close()

	reg := ai.NewRegistry(config.AIConfig{
		DefaultProvider: "openai",
		OpenAIAPIKey:    "sk-real-platform-key",
		OpenAIBaseURL:   upstream.URL,
		OpenAIModel:     "gpt-4o-mini",
	}, upstream.Client())

	govMock := NewAIGovernor(AIGovernanceConfig{
		QuotaProvider: &noPolicyUsageProvider{dailyUsed: 999999},
		DemoForceMock: true,
	})
	rMock := gin.New()
	rMock.POST("/ai/chat", authenticator.RequireAuth(), govMock.Middleware("ai.chat"), func(c *gin.Context) {
		if !ai.IsForceMock(c.Request.Context()) {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "missing force mock flag"})
			return
		}
		resp, err := reg.Chat(c.Request.Context(), ai.ChatRequest{
			Provider: ai.ProviderOpenAI,
			Messages: []ai.Message{{Role: "user", Content: "请介绍一下牛顿第一定律"}},
		})
		if err != nil {
			c.JSON(http.StatusBadGateway, gin.H{"error": err.Error()})
			return
		}
		c.JSON(http.StatusOK, gin.H{"provider": resp.Provider})
	})

	reqForceMock := httptest.NewRequest(http.MethodPost, "/ai/chat", bytes.NewBufferString(`{}`))
	reqForceMock.Header.Set("Authorization", "Bearer demo:usr_demo_2:sch_demo:student")
	wForceMock := httptest.NewRecorder()
	rMock.ServeHTTP(wForceMock, reqForceMock)
	if wForceMock.Code != http.StatusOK {
		t.Fatalf("expected 200 for demo force-mock request, got %d body=%s", wForceMock.Code, wForceMock.Body.String())
	}
	var payload map[string]string
	_ = json.Unmarshal(wForceMock.Body.Bytes(), &payload)
	if payload["provider"] != string(ai.ProviderMock) {
		t.Fatalf("expected provider=mock when DemoForceMock=true, got %q", payload["provider"])
	}
	if upstreamCalls.Load() != 0 {
		t.Fatalf("expected 0 real upstream calls when DemoForceMock=true, got %d", upstreamCalls.Load())
	}
}

type blockingDailyProvider struct {
	started chan struct{}
	release chan struct{}
	tokens  int64
}

func (p *blockingDailyProvider) GetEffectiveQuotaPolicy(_ context.Context, schoolID, role string) (*repository.AIQuotaPolicy, error) {
	return &repository.AIQuotaPolicy{
		SchoolID:        schoolID,
		Role:            "*",
		DailyTokenLimit: 10000,
		Enabled:         true,
	}, nil
}

func (p *blockingDailyProvider) GetDailyPlatformTokens(_ context.Context, _, _ string, _ time.Time) (int64, error) {
	select {
	case p.started <- struct{}{}:
	default:
	}
	<-p.release
	return p.tokens, nil
}

func TestAIGovernor_GetDailyPlatformTokensDoesNotOverwriteConcurrentIncrement(t *testing.T) {
	now := time.Date(2026, 12, 27, 10, 0, 0, 0, time.UTC)
	provider := &blockingDailyProvider{
		started: make(chan struct{}, 1),
		release: make(chan struct{}),
		tokens:  1000,
	}
	gov := NewAIGovernor(AIGovernanceConfig{
		QuotaProvider:      provider,
		DailyUsageCacheTTL: 10 * time.Second,
		Now:                func() time.Time { return now },
	})

	var (
		got int64
		err error
		wg  sync.WaitGroup
	)
	wg.Add(1)
	go func() {
		defer wg.Done()
		got, err = gov.getDailyPlatformTokens(context.Background(), "sch_race", "*", now)
	}()

	<-provider.started
	// 查库期间并发累加 450 tokens
	gov.AddDailyPlatformTokens("sch_race", "teacher", now, 450)
	close(provider.release)
	wg.Wait()

	if err != nil {
		t.Fatalf("getDailyPlatformTokens failed: %v", err)
	}
	if got != 1450 {
		t.Fatalf("expected concurrent increment preserved (1000+450=1450), got %d", got)
	}
	// 再次读取缓存也应为 1450
	cached, err := gov.getDailyPlatformTokens(context.Background(), "sch_race", "*", now)
	if err != nil || cached != 1450 {
		t.Fatalf("expected cached tokens=1450, got %d (err=%v)", cached, err)
	}
}

func TestAIGovernor_ConcurrencyRejectedDoesNotConsumeRPMAndLeaseTTLExpires(t *testing.T) {
	gin.SetMode(gin.TestMode)
	authenticator := auth.NewAuthenticator(auth.DefaultSessionCookieName, demoStubSessionStore{})

	var curMu sync.Mutex
	curNow := time.Date(2026, 12, 27, 10, 0, 0, 0, time.UTC)
	nowFn := func() time.Time {
		curMu.Lock()
		defer curMu.Unlock()
		return curNow
	}
	advance := func(d time.Duration) {
		curMu.Lock()
		curNow = curNow.Add(d)
		curMu.Unlock()
	}

	gov := NewAIGovernor(AIGovernanceConfig{
		DefaultUserRPM:     2,
		DefaultUserConcurr: 1,
		LeaseTTL:           5 * time.Second,
		Now:                nowFn,
	})

	// 先由后台任务占满该用户的 1 个并发槽（模拟异步任务未主动释放）
	_, _, err := gov.AcquireBackgroundAdmission(context.Background(), "sch_ttl", "usr_ttl", "teacher", false)
	if err != nil {
		t.Fatalf("AcquireBackgroundAdmission failed: %v", err)
	}

	r := gin.New()
	r.POST("/ai/chat", authenticator.RequireAuth(), gov.Middleware("ai.chat"), func(c *gin.Context) {
		c.JSON(http.StatusOK, gin.H{"ok": true})
	})

	// 并发槽已满时连续触发 3 次被拒请求，均应返回 AI_CONCURRENCY_LIMITED 且不消耗 RPM
	for i := 0; i < 3; i++ {
		req := httptest.NewRequest(http.MethodPost, "/ai/chat", nil)
		req.Header.Set("Authorization", "Bearer real:usr_ttl:sch_ttl:teacher")
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		if w.Code != http.StatusTooManyRequests || !strings.Contains(w.Body.String(), "AI_CONCURRENCY_LIMITED") {
			t.Fatalf("attempt %d: expected AI_CONCURRENCY_LIMITED, got %d %s", i, w.Code, w.Body.String())
		}
	}

	// 推进时钟超过 LeaseTTL (5s)，过期租约应自动回收；此时剩余 RPM 为 1（后台占了 1，被拒请求未消耗 RPM）
	advance(6 * time.Second)
	reqOK := httptest.NewRequest(http.MethodPost, "/ai/chat", nil)
	reqOK.Header.Set("Authorization", "Bearer real:usr_ttl:sch_ttl:teacher")
	wOK := httptest.NewRecorder()
	r.ServeHTTP(wOK, reqOK)
	if wOK.Code != http.StatusOK {
		t.Fatalf("expected request to succeed after lease TTL expiry (and rejected requests not wasting RPM), got %d %s", wOK.Code, wOK.Body.String())
	}
}

func TestAIGovernor_SlidingWindowTPMEnforcement(t *testing.T) {
	gin.SetMode(gin.TestMode)
	authenticator := auth.NewAuthenticator(auth.DefaultSessionCookieName, demoStubSessionStore{})
	now := time.Date(2026, 12, 27, 10, 0, 0, 0, time.UTC)

	gov := NewAIGovernor(AIGovernanceConfig{
		DefaultUserRPM:   100,
		DefaultSchoolRPM: 100,
		DefaultUserTPM:   1000,
		DefaultSchoolTPM: 5000,
		Now:              func() time.Time { return now },
	})

	r := gin.New()
	r.POST("/ai/chat", authenticator.RequireAuth(), gov.Middleware("ai.chat"), func(c *gin.Context) {
		c.JSON(http.StatusOK, gin.H{"ok": true})
	})

	// 上报 1000 真实 Token 消耗，打满用户 TPM
	gov.RecordTPMUsage("sch_tpm", "usr_tpm", 1000, now)

	req := httptest.NewRequest(http.MethodPost, "/ai/chat", nil)
	req.Header.Set("Authorization", "Bearer real:usr_tpm:sch_tpm:teacher")
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	if w.Code != http.StatusTooManyRequests || !strings.Contains(w.Body.String(), "AI_TPM_LIMITED") {
		t.Fatalf("expected 429 AI_TPM_LIMITED after reaching user TPM, got %d %s", w.Code, w.Body.String())
	}
}

type failingGovernanceStore struct{}

func (failingGovernanceStore) AcquireAdmission(context.Context, AdmissionRequest) (AdmissionResult, error) {
	return AdmissionResult{}, errors.New("db unavailable")
}
func (failingGovernanceStore) AcquireConcurrencyLease(context.Context, string, int, string, int, time.Duration, time.Time) (string, string, string, error) {
	return "", "", "", errors.New("db unavailable")
}
func (failingGovernanceStore) ReleaseConcurrencyLease(context.Context, string) error { return nil }
func (failingGovernanceStore) ConsumeRateBudget(context.Context, string, int64, int64, time.Duration, time.Time) (bool, time.Duration, error) {
	return false, 0, errors.New("db unavailable")
}
func (failingGovernanceStore) AddRateUsage(context.Context, string, int64, time.Duration, time.Time) error {
	return errors.New("db unavailable")
}
func (failingGovernanceStore) AdjustRateUsage(context.Context, string, int64, time.Duration, time.Time) error {
	return errors.New("db unavailable")
}
func (failingGovernanceStore) ReserveDailyTokens(context.Context, string, string, time.Time, int64, int64, int64, time.Duration, time.Time) (string, bool, error) {
	return "", false, errors.New("db unavailable")
}
func (failingGovernanceStore) ReleaseDailyReservation(context.Context, string) error { return nil }
func (failingGovernanceStore) GetActiveDailyReservedTokens(context.Context, string, string, time.Time, time.Time) (int64, error) {
	return 0, errors.New("db unavailable")
}

func TestAIGovernor_StoreFailureDegradesForegroundAndFailClosesBackground(t *testing.T) {
	gin.SetMode(gin.TestMode)
	authenticator := auth.NewAuthenticator(auth.DefaultSessionCookieName, demoStubSessionStore{})

	gov := NewAIGovernor(AIGovernanceConfig{
		Store: failingGovernanceStore{},
	})

	// 前台请求应降级至本地兜底存储并正常放行，不导致全站不可用
	r := gin.New()
	r.POST("/ai/chat", authenticator.RequireAuth(), gov.Middleware("ai.chat"), func(c *gin.Context) {
		c.JSON(http.StatusOK, gin.H{"ok": true})
	})
	req := httptest.NewRequest(http.MethodPost, "/ai/chat", nil)
	req.Header.Set("Authorization", "Bearer real:usr_fb:sch_fb:teacher")
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("expected foreground request to degrade to local fallback store, got %d %s", w.Code, w.Body.String())
	}

	// 后台定时任务必须 fail-closed
	if _, _, err := gov.AcquireBackgroundAdmission(context.Background(), "sch_fb", "usr_fb", "teacher", false); err == nil {
		t.Fatalf("expected background admission to fail closed when shared store errors")
	}
}

func TestPostgresGovernanceStore_DualReplicaSharedState(t *testing.T) {
	testDSN := strings.TrimSpace(os.Getenv("TEST_DATABASE_URL"))
	if testDSN == "" {
		t.Skip("TEST_DATABASE_URL is not set; skipping PostgreSQL 16 dual-replica governance integration test")
	}

	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()

	adminPool, err := db.OpenPostgres(ctx, db.PoolConfig{URL: testDSN, MaxConns: 2, MinConns: 1})
	if err != nil {
		t.Fatalf("OpenPostgres(admin) failed: %v", err)
	}
	defer adminPool.Close()

	schemaName := fmt.Sprintf("test_gov_%d", time.Now().UTC().UnixNano())
	if _, err := adminPool.Exec(ctx, fmt.Sprintf(`CREATE SCHEMA "%s"`, schemaName)); err != nil {
		t.Fatalf("CREATE SCHEMA failed: %v", err)
	}
	t.Cleanup(func() {
		cCtx, cCancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cCancel()
		_, _ = adminPool.Exec(cCtx, fmt.Sprintf(`DROP SCHEMA IF EXISTS "%s" CASCADE`, schemaName))
	})

	pool, err := db.OpenPostgres(ctx, db.PoolConfig{URL: testDSN, MaxConns: 6, MinConns: 1, SearchPath: schemaName})
	if err != nil {
		t.Fatalf("OpenPostgres(schema) failed: %v", err)
	}
	defer pool.Close()

	migrationsDir := filepath.Join("..", "..", "migrations")
	if _, err := db.RunMigrations(ctx, pool, migrationsDir); err != nil {
		t.Fatalf("RunMigrations failed: %v", err)
	}

	var curMu sync.Mutex
	curNow := time.Date(2026, 12, 27, 12, 0, 0, 0, time.UTC)
	nowFn := func() time.Time {
		curMu.Lock()
		defer curMu.Unlock()
		return curNow
	}

	quotaProv := &stubQuotaProvider{
		policy: &repository.AIQuotaPolicy{
			SchoolID:        "sch_dual",
			Role:            "*",
			DailyTokenLimit: 5000,
			RPMLimit:        2,
			MaxConcurrent:   1,
			Enabled:         true,
		},
		dailyUsed: 2000,
	}

	storeA := NewPostgresGovernanceStore(pool)
	storeB := NewPostgresGovernanceStore(pool)

	govA := NewAIGovernor(AIGovernanceConfig{
		QuotaProvider:             quotaProv,
		Store:                     storeA,
		BackgroundEstimatedTokens: 3000,
		LeaseTTL:                  5 * time.Second,
		ReservationTTL:            10 * time.Second,
		Now:                       nowFn,
	})
	govB := NewAIGovernor(AIGovernanceConfig{
		QuotaProvider:             quotaProv,
		Store:                     storeB,
		BackgroundEstimatedTokens: 3000,
		LeaseTTL:                  5 * time.Second,
		ReservationTTL:            10 * time.Second,
		Now:                       nowFn,
	})

	// 1. 副本 A 后台任务预留 3000 tokens（2000+3000=5000 达上限）并占用 1 并发槽
	relA, _, err := govA.AcquireBackgroundAdmission(ctx, "sch_dual", "usr_dual_1", "teacher", false)
	if err != nil {
		t.Fatalf("Replica A AcquireBackgroundAdmission failed: %v", err)
	}

	// 2. 副本 B 同校另一用户的后台任务应被共享日配额预留拦截
	if _, _, err := govB.AcquireBackgroundAdmission(ctx, "sch_dual", "usr_dual_2", "teacher", false); err == nil {
		t.Fatalf("expected Replica B to be blocked by Replica A shared daily reservation")
	}

	// 3. 副本 A 释放后，副本 B 可获取；随后测试跨副本共享并发租约与 RPM
	relA()

	relB, _, err := govB.AcquireBackgroundAdmission(ctx, "sch_dual", "usr_dual_1", "teacher", false)
	if err != nil {
		t.Fatalf("Replica B AcquireBackgroundAdmission after release failed: %v", err)
	}
	defer relB()

	// 同用户在副本 A 与副本 B 合计已消耗 2/2 RPM；释放租约后第 3 次请求应命中跨副本共享 AI_RPM_LIMITED
	relB()
	quotaProv.dailyUsed = 0
	govA.InvalidateDailyPlatformTokens("sch_dual")
	govB.InvalidateDailyPlatformTokens("sch_dual")

	if _, _, err := govA.AcquireBackgroundAdmission(ctx, "sch_dual", "usr_dual_1", "teacher", false); err == nil || !strings.Contains(err.Error(), "AI_RPM_LIMITED") {
		t.Fatalf("expected Replica A 3rd call to hit shared AI_RPM_LIMITED, got %v", err)
	}
}

// ==================== 单事务原子准入与只读免锁回退防护测试 ====================

type spyGovernanceStore struct {
	inner                GovernanceStore
	acquireAdmissionCnt  atomic.Int32
	acquireLeaseCnt      atomic.Int32
	consumeRateBudgetCnt atomic.Int32
	releaseLeaseCnt      atomic.Int32
}

func (s *spyGovernanceStore) AcquireAdmission(ctx context.Context, req AdmissionRequest) (AdmissionResult, error) {
	s.acquireAdmissionCnt.Add(1)
	return s.inner.AcquireAdmission(ctx, req)
}

func (s *spyGovernanceStore) AcquireConcurrencyLease(ctx context.Context, userKey string, userLimit int, schoolID string, schoolLimit int, ttl time.Duration, now time.Time) (string, string, string, error) {
	s.acquireLeaseCnt.Add(1)
	return s.inner.AcquireConcurrencyLease(ctx, userKey, userLimit, schoolID, schoolLimit, ttl, now)
}

func (s *spyGovernanceStore) ReleaseConcurrencyLease(ctx context.Context, leaseID string) error {
	s.releaseLeaseCnt.Add(1)
	return s.inner.ReleaseConcurrencyLease(ctx, leaseID)
}

func (s *spyGovernanceStore) ConsumeRateBudget(ctx context.Context, scopeKey string, delta, limit int64, window time.Duration, now time.Time) (bool, time.Duration, error) {
	s.consumeRateBudgetCnt.Add(1)
	return s.inner.ConsumeRateBudget(ctx, scopeKey, delta, limit, window, now)
}

func (s *spyGovernanceStore) AddRateUsage(ctx context.Context, scopeKey string, delta int64, window time.Duration, now time.Time) error {
	return s.inner.AddRateUsage(ctx, scopeKey, delta, window, now)
}

func (s *spyGovernanceStore) AdjustRateUsage(ctx context.Context, scopeKey string, delta int64, window time.Duration, bucketTime time.Time) error {
	return s.inner.AdjustRateUsage(ctx, scopeKey, delta, window, bucketTime)
}

func (s *spyGovernanceStore) ReserveDailyTokens(ctx context.Context, schoolID, role string, date time.Time, usedTokens, dailyLimit, reserveTokens int64, ttl time.Duration, now time.Time) (string, bool, error) {
	return s.inner.ReserveDailyTokens(ctx, schoolID, role, date, usedTokens, dailyLimit, reserveTokens, ttl, now)
}

func (s *spyGovernanceStore) ReleaseDailyReservation(ctx context.Context, reservationID string) error {
	return s.inner.ReleaseDailyReservation(ctx, reservationID)
}

func (s *spyGovernanceStore) GetActiveDailyReservedTokens(ctx context.Context, schoolID, role string, date time.Time, now time.Time) (int64, error) {
	return s.inner.GetActiveDailyReservedTokens(ctx, schoolID, role, date, now)
}

func TestAIGovernor_SingleAcquireAdmissionCallRegressionGuard(t *testing.T) {
	gin.SetMode(gin.TestMode)
	authenticator := auth.NewAuthenticator(auth.DefaultSessionCookieName, demoStubSessionStore{})
	now := time.Date(2026, 12, 27, 12, 0, 0, 0, time.UTC)

	spy := &spyGovernanceStore{inner: NewMemoryGovernanceStore()}
	gov := NewAIGovernor(AIGovernanceConfig{
		Store:               spy,
		DefaultUserRPM:      10,
		DefaultSchoolRPM:    50,
		DefaultUserTPM:      10000,
		DefaultSchoolTPM:    50000,
		DefaultUserConcurr:  2,
		DefaultSchoolConcur: 10,
		Now:                 func() time.Time { return now },
	})

	r := gin.New()
	r.POST("/ai/chat", authenticator.RequireAuth(), gov.Middleware("ai.chat"), func(c *gin.Context) {
		c.JSON(http.StatusOK, gin.H{"ok": true})
	})

	req := httptest.NewRequest(http.MethodPost, "/ai/chat", bytes.NewBufferString(`{"message":"hello"}`))
	req.Header.Set("Authorization", "Bearer real:usr_spy_1:sch_spy:student")
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("expected 200 OK, got %d %s", w.Code, w.Body.String())
	}

	if got := spy.acquireAdmissionCnt.Load(); got != 1 {
		t.Fatalf("expected single HTTP admission to call AcquireAdmission exactly 1 time, got %d", got)
	}
	if got := spy.acquireLeaseCnt.Load(); got != 0 {
		t.Fatalf("regression: HTTP admission must not call AcquireConcurrencyLease separately, got %d", got)
	}
	if got := spy.consumeRateBudgetCnt.Load(); got != 0 {
		t.Fatalf("regression: HTTP admission must not call ConsumeRateBudget separately, got %d", got)
	}
	if got := spy.releaseLeaseCnt.Load(); got != 1 {
		t.Fatalf("expected concurrency lease released once after request, got %d", got)
	}

	// 后台准入同样必须走单次 AcquireAdmission
	rel, _, err := gov.AcquireBackgroundAdmission(context.Background(), "sch_spy", "usr_spy_2", "teacher", false)
	if err != nil {
		t.Fatalf("AcquireBackgroundAdmission failed: %v", err)
	}
	rel()
	if got := spy.acquireAdmissionCnt.Load(); got != 2 {
		t.Fatalf("expected AcquireBackgroundAdmission to call AcquireAdmission once (total 2), got %d", got)
	}
	if got := spy.acquireLeaseCnt.Load(); got != 0 || spy.consumeRateBudgetCnt.Load() != 0 {
		t.Fatalf("regression: background admission fell back to serial calls (lease=%d, rate=%d)", spy.acquireLeaseCnt.Load(), spy.consumeRateBudgetCnt.Load())
	}
}

func TestAcquireAdmission_AtomicRollbackAndReadOnlyLockKeys(t *testing.T) {
	now := time.Date(2026, 12, 27, 12, 0, 0, 0, time.UTC)

	// 1. 验证 buildAdmissionLockKeys 严禁对 delta <= 0 的只读检查项加咨询锁
	lockKeys := buildAdmissionLockKeys("user:u1", "sch_1", []AdmissionRateCheck{
		{ScopeKey: "rpm:user:u1", Delta: 1, Limit: 30},
		{ScopeKey: "rpm:school:sch_1", Delta: 1, Limit: 180},
		{ScopeKey: "tpm:user:u1", Delta: 0, Limit: 60000},
		{ScopeKey: "tpm:school:sch_1", Delta: 0, Limit: 300000},
	})
	wantLocks := []string{
		"gov_lease_school:sch_1",
		"gov_lease_user:user:u1",
		"gov_rate:rpm:school:sch_1",
		"gov_rate:rpm:user:u1",
	}
	if !slices.Equal(lockKeys, wantLocks) {
		t.Fatalf("unexpected lock keys: got %v, want %v", lockKeys, wantLocks)
	}

	// 2. 验证 SQL 常量在只读路径不含 pg_advisory_xact_lock 且热路径不含 DELETE
	if strings.Contains(strings.ToLower(sqlRateBudgetReadOnly), "pg_advisory_xact_lock") ||
		strings.Contains(strings.ToLower(sqlRateBudgetReadOnly), "delete") {
		t.Fatalf("sqlRateBudgetReadOnly must not contain advisory lock or DELETE")
	}
	if strings.Contains(strings.ToLower(sqlAcquireAdmissionCTE), "delete") ||
		strings.Contains(strings.ToLower(sqlRateBudgetConsumeCTE), "delete") ||
		strings.Contains(strings.ToLower(sqlAcquireConcurrencyLeaseCTE), "delete") {
		t.Fatalf("hot-path admission SQL must not execute DELETE")
	}

	// 3. 验证 MemoryGovernanceStore.AcquireAdmission 任一维度拒绝时整批回滚（不泄漏租约与 RPM）
	store := NewMemoryGovernanceStore()
	if err := store.AddRateUsage(context.Background(), "tpm:school:sch_rb", 5000, time.Minute, now); err != nil {
		t.Fatalf("AddRateUsage failed: %v", err)
	}
	res, err := store.AcquireAdmission(context.Background(), AdmissionRequest{
		UserKey:     "user:u_rb",
		UserLimit:   1,
		SchoolID:    "sch_rb",
		SchoolLimit: 2,
		LeaseTTL:    time.Minute,
		Now:         now,
		RateChecks: []AdmissionRateCheck{
			{ScopeKey: "rpm:user:u_rb", Delta: 1, Limit: 1, Window: time.Minute, RejectedCode: "AI_RPM_LIMITED", RejectedMessage: "rpm"},
			{ScopeKey: "tpm:school:sch_rb", Delta: 0, Limit: 5000, Window: time.Minute, RejectedCode: "AI_SCHOOL_TPM_LIMITED", RejectedMessage: "school tpm"},
		},
	})
	if err != nil {
		t.Fatalf("AcquireAdmission failed: %v", err)
	}
	if res.Allowed || res.RejectedCode != "AI_SCHOOL_TPM_LIMITED" {
		t.Fatalf("expected AI_SCHOOL_TPM_LIMITED rejection, got %+v", res)
	}

	// 拒绝后，用户并发槽与用户 RPM 均应保持未消耗，再次请求（放宽 TPM 上限）必须成功
	res2, err := store.AcquireAdmission(context.Background(), AdmissionRequest{
		UserKey:     "user:u_rb",
		UserLimit:   1,
		SchoolID:    "sch_rb",
		SchoolLimit: 2,
		LeaseTTL:    time.Minute,
		Now:         now,
		RateChecks: []AdmissionRateCheck{
			{ScopeKey: "rpm:user:u_rb", Delta: 1, Limit: 1, Window: time.Minute, RejectedCode: "AI_RPM_LIMITED", RejectedMessage: "rpm"},
			{ScopeKey: "tpm:school:sch_rb", Delta: 0, Limit: 6000, Window: time.Minute, RejectedCode: "AI_SCHOOL_TPM_LIMITED", RejectedMessage: "school tpm"},
		},
	})
	if err != nil || !res2.Allowed || res2.LeaseID == "" {
		t.Fatalf("expected rollback to preserve user lease and RPM so retry succeeds, got res=%+v err=%v", res2, err)
	}
}

type sqlTraceEvent struct {
	SQL  string
	Args []any
}

type sqlSpyTracer struct {
	mu     sync.Mutex
	events []sqlTraceEvent
}

func (s *sqlSpyTracer) Reset() {
	s.mu.Lock()
	s.events = nil
	s.mu.Unlock()
}

func (s *sqlSpyTracer) Snapshot() []sqlTraceEvent {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]sqlTraceEvent, len(s.events))
	copy(out, s.events)
	return out
}

func (s *sqlSpyTracer) TraceQueryStart(ctx context.Context, _ *pgx.Conn, data pgx.TraceQueryStartData) context.Context {
	s.mu.Lock()
	s.events = append(s.events, sqlTraceEvent{SQL: data.SQL, Args: data.Args})
	s.mu.Unlock()
	return ctx
}

func (s *sqlSpyTracer) TraceQueryEnd(context.Context, *pgx.Conn, pgx.TraceQueryEndData) {}

func openIsolatedGovernancePostgres(t testing.TB, maxConns int32, tracer pgx.QueryTracer) *pgxpool.Pool {
	t.Helper()
	testDSN := strings.TrimSpace(os.Getenv("TEST_DATABASE_URL"))
	if testDSN == "" {
		t.Skip("TEST_DATABASE_URL is not set; skipping PostgreSQL 16 governance test")
	}

	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()

	adminPool, err := db.OpenPostgres(ctx, db.PoolConfig{URL: testDSN, MaxConns: 2, MinConns: 1})
	if err != nil {
		t.Fatalf("OpenPostgres(admin) failed: %v", err)
	}
	t.Cleanup(func() { adminPool.Close() })

	schemaName := fmt.Sprintf("test_gov_opt_%d", time.Now().UTC().UnixNano())
	if _, err := adminPool.Exec(ctx, fmt.Sprintf(`CREATE SCHEMA "%s"`, schemaName)); err != nil {
		t.Fatalf("CREATE SCHEMA failed: %v", err)
	}
	t.Cleanup(func() {
		cCtx, cCancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cCancel()
		_, _ = adminPool.Exec(cCtx, fmt.Sprintf(`DROP SCHEMA IF EXISTS "%s" CASCADE`, schemaName))
	})

	poolCfg, err := pgxpool.ParseConfig(testDSN)
	if err != nil {
		t.Fatalf("pgxpool.ParseConfig failed: %v", err)
	}
	poolCfg.MaxConns = maxConns
	poolCfg.MinConns = 1
	if poolCfg.ConnConfig.RuntimeParams == nil {
		poolCfg.ConnConfig.RuntimeParams = make(map[string]string)
	}
	poolCfg.ConnConfig.RuntimeParams["search_path"] = fmt.Sprintf(`"%s", public`, schemaName)
	if tracer != nil {
		poolCfg.ConnConfig.Tracer = tracer
	}

	pool, err := pgxpool.NewWithConfig(ctx, poolCfg)
	if err != nil {
		t.Fatalf("pgxpool.NewWithConfig failed: %v", err)
	}
	t.Cleanup(func() { pool.Close() })

	migrationsDir := filepath.Join("..", "..", "migrations")
	if _, err := db.RunMigrations(ctx, pool, migrationsDir); err != nil {
		t.Fatalf("RunMigrations failed: %v", err)
	}
	return pool
}

func TestPostgresGovernanceStore_SingleTxAtomicAdmissionReadOnlyLockFreeAndCleanup(t *testing.T) {
	tracer := &sqlSpyTracer{}
	pool := openIsolatedGovernancePostgres(t, 10, tracer)
	store := NewPostgresGovernanceStore(pool)
	ctx := context.Background()
	now := time.Date(2026, 12, 27, 14, 0, 0, 0, time.UTC)

	// 1. 写入一条 TPM 用量，随后执行 delta == 0 只读预检：断言无事务、无咨询锁、无 DELETE、仅 1 次 SELECT
	if err := store.AddRateUsage(ctx, "tpm:school:sch_ro", 1200, time.Minute, now); err != nil {
		t.Fatalf("AddRateUsage failed: %v", err)
	}

	tracer.Reset()
	allowed, retryAfter, err := store.ConsumeRateBudget(ctx, "tpm:school:sch_ro", 0, 5000, time.Minute, now)
	if err != nil || !allowed || retryAfter != 0 {
		t.Fatalf("expected read-only ConsumeRateBudget allowed, got allowed=%v retry=%v err=%v", allowed, retryAfter, err)
	}
	roEvents := tracer.Snapshot()
	if len(roEvents) != 1 {
		t.Fatalf("expected exactly 1 SQL round-trip for delta==0 read-only check, got %d: %+v", len(roEvents), roEvents)
	}
	for _, ev := range roEvents {
		low := strings.ToLower(ev.SQL)
		if strings.Contains(low, "pg_advisory_xact_lock") || strings.Contains(low, "delete") || strings.Contains(low, "begin") {
			t.Fatalf("delta==0 read-only check must not lock, delete, or open tx, got SQL: %s", ev.SQL)
		}
	}

	// 验证达到上限时 delta == 0 正确拒绝
	allowedExceed, retryExceed, err := store.ConsumeRateBudget(ctx, "tpm:school:sch_ro", 0, 1200, time.Minute, now)
	if err != nil || allowedExceed || retryExceed < time.Second {
		t.Fatalf("expected delta==0 check to reject at limit, got allowed=%v retry=%v err=%v", allowedExceed, retryExceed, err)
	}

	// 2. 验证单次 AcquireAdmission 仅开启 1 个事务、SQL 往返 <= 5、零 DELETE、且不对 TPM(delta=0) 加咨询锁
	tracer.Reset()
	admRes, err := store.AcquireAdmission(ctx, AdmissionRequest{
		UserKey:     "user:u_tx1",
		UserLimit:   4,
		SchoolID:    "sch_ro",
		SchoolLimit: 24,
		LeaseTTL:    2 * time.Minute,
		Now:         now,
		RateChecks: []AdmissionRateCheck{
			{ScopeKey: "rpm:user:u_tx1", Delta: 1, Limit: 30, Window: time.Minute, RejectedCode: "AI_RPM_LIMITED", RejectedMessage: "user rpm"},
			{ScopeKey: "rpm:school:sch_ro", Delta: 1, Limit: 180, Window: time.Minute, RejectedCode: "AI_SCHOOL_RPM_LIMITED", RejectedMessage: "school rpm"},
			{ScopeKey: "tpm:user:u_tx1", Delta: 0, Limit: 60000, Window: time.Minute, RejectedCode: "AI_TPM_LIMITED", RejectedMessage: "user tpm"},
			{ScopeKey: "tpm:school:sch_ro", Delta: 0, Limit: 300000, Window: time.Minute, RejectedCode: "AI_SCHOOL_TPM_LIMITED", RejectedMessage: "school tpm"},
		},
	})
	if err != nil || !admRes.Allowed || admRes.LeaseID == "" {
		t.Fatalf("AcquireAdmission failed: res=%+v err=%v", admRes, err)
	}
	admEvents := tracer.Snapshot()
	if len(admEvents) > 5 {
		t.Fatalf("expected AcquireAdmission <= 5 SQL round-trips, got %d: %+v", len(admEvents), admEvents)
	}
	beginCnt := 0
	for _, ev := range admEvents {
		low := strings.ToLower(strings.TrimSpace(ev.SQL))
		if strings.HasPrefix(low, "begin") {
			beginCnt++
		}
		if strings.Contains(low, "delete") {
			t.Fatalf("AcquireAdmission hot path must not execute DELETE, got SQL: %s", ev.SQL)
		}
		if strings.Contains(low, "pg_advisory_xact_lock") {
			for _, arg := range ev.Args {
				if keys, ok := arg.([]string); ok {
					for _, k := range keys {
						if strings.Contains(k, "tpm:") {
							t.Fatalf("AcquireAdmission must not acquire advisory lock for read-only TPM key %q", k)
						}
					}
				}
			}
		}
	}
	if beginCnt != 1 {
		t.Fatalf("expected exactly 1 PostgreSQL transaction for AcquireAdmission, got %d", beginCnt)
	}
	if err := store.ReleaseConcurrencyLease(ctx, admRes.LeaseID); err != nil {
		t.Fatalf("ReleaseConcurrencyLease failed: %v", err)
	}

	// 3. 验证拒绝时整事务回滚（TPM 超限不写入租约与 RPM）
	if err := store.AddRateUsage(ctx, "tpm:user:u_rb_pg", 9999, time.Minute, now); err != nil {
		t.Fatalf("AddRateUsage failed: %v", err)
	}
	rejRes, err := store.AcquireAdmission(ctx, AdmissionRequest{
		UserKey:     "user:u_rb_pg",
		UserLimit:   1,
		SchoolID:    "sch_rb_pg",
		SchoolLimit: 2,
		LeaseTTL:    time.Minute,
		Now:         now,
		RateChecks: []AdmissionRateCheck{
			{ScopeKey: "rpm:user:u_rb_pg", Delta: 1, Limit: 1, Window: time.Minute, RejectedCode: "AI_RPM_LIMITED", RejectedMessage: "rpm"},
			{ScopeKey: "tpm:user:u_rb_pg", Delta: 0, Limit: 9999, Window: time.Minute, RejectedCode: "AI_TPM_LIMITED", RejectedMessage: "tpm"},
		},
	})
	if err != nil || rejRes.Allowed || rejRes.RejectedCode != "AI_TPM_LIMITED" {
		t.Fatalf("expected AI_TPM_LIMITED rejection, got res=%+v err=%v", rejRes, err)
	}
	// 放宽 TPM 后再次准入，验证之前被拒绝的请求未占用并发槽也未消耗 RPM
	okAfterRej, err := store.AcquireAdmission(ctx, AdmissionRequest{
		UserKey:     "user:u_rb_pg",
		UserLimit:   1,
		SchoolID:    "sch_rb_pg",
		SchoolLimit: 2,
		LeaseTTL:    time.Minute,
		Now:         now,
		RateChecks: []AdmissionRateCheck{
			{ScopeKey: "rpm:user:u_rb_pg", Delta: 1, Limit: 1, Window: time.Minute, RejectedCode: "AI_RPM_LIMITED", RejectedMessage: "rpm"},
			{ScopeKey: "tpm:user:u_rb_pg", Delta: 0, Limit: 20000, Window: time.Minute, RejectedCode: "AI_TPM_LIMITED", RejectedMessage: "tpm"},
		},
	})
	if err != nil || !okAfterRej.Allowed {
		t.Fatalf("expected rollback to keep lease and RPM intact, got res=%+v err=%v", okAfterRej, err)
	}
	_ = store.ReleaseConcurrencyLease(ctx, okAfterRej.LeaseID)

	// 4. 验证低频后台清理与 context 优雅退出
	past := now.Add(-10 * time.Minute)
	expiredRes, err := store.AcquireAdmission(ctx, AdmissionRequest{
		UserKey:     "user:u_exp",
		UserLimit:   2,
		SchoolID:    "sch_exp",
		SchoolLimit: 10,
		LeaseTTL:    time.Minute,
		Now:         past,
		RateChecks: []AdmissionRateCheck{
			{ScopeKey: "rpm:user:u_exp", Delta: 1, Limit: 10, Window: time.Minute, RejectedCode: "AI_RPM_LIMITED", RejectedMessage: "rpm"},
		},
	})
	if err != nil || !expiredRes.Allowed {
		t.Fatalf("AcquireAdmission(past) failed: res=%+v err=%v", expiredRes, err)
	}
	// 插入跨日过期预留行与未过期预留行，验证 CleanupExpired 跨 usage_date 清理且保留未过期行
	yesterday := now.Add(-24 * time.Hour)
	if _, ok, rErr := store.ReserveDailyTokens(ctx, "sch_exp", "*", yesterday, 0, 10000, 1000, time.Minute, past); rErr != nil || !ok {
		t.Fatalf("ReserveDailyTokens(yesterday expired) failed: ok=%v err=%v", ok, rErr)
	}
	if _, ok, rErr := store.ReserveDailyTokens(ctx, "sch_exp", "*", now, 0, 10000, 1000, 10*time.Minute, now); rErr != nil || !ok {
		t.Fatalf("ReserveDailyTokens(today active) failed: ok=%v err=%v", ok, rErr)
	}

	leasesDel, ratesDel, resDel, err := store.CleanupExpired(ctx, now, 100)
	if err != nil {
		t.Fatalf("CleanupExpired failed: %v", err)
	}
	if leasesDel < 2 || ratesDel < 1 || resDel < 1 {
		t.Fatalf("expected CleanupExpired to remove expired lease, rate, and daily reservation rows, got leases=%d rates=%d reservations=%d", leasesDel, ratesDel, resDel)
	}
	if activeRes, rErr := store.GetActiveDailyReservedTokens(ctx, "sch_exp", "*", now, now); rErr != nil || activeRes != 1000 {
		t.Fatalf("expected non-expired daily reservation to remain intact (1000), got %d err=%v", activeRes, rErr)
	}

	loopCtx, loopCancel := context.WithCancel(ctx)
	store.StartCleanupLoop(loopCtx, 20*time.Millisecond, 50)
	time.Sleep(50 * time.Millisecond)
	loopCancel()
	shutCtx, shutCancel := context.WithTimeout(ctx, time.Second)
	defer shutCancel()
	if err := store.Shutdown(shutCtx); err != nil {
		t.Fatalf("PostgresGovernanceStore.Shutdown failed: %v", err)
	}
}

func TestPostgresGovernanceStore_50ConcurrentSameSchoolNoPoolExhaustion(t *testing.T) {
	pool := openIsolatedGovernancePostgres(t, 12, nil)
	store := NewPostgresGovernanceStore(pool)
	ctx := context.Background()
	now := time.Date(2026, 12, 27, 15, 0, 0, 0, time.UTC)

	const workers = 50
	latencies := make([]time.Duration, workers)
	errs := make([]error, workers)
	var allowedCnt atomic.Int32

	startGate := make(chan struct{})
	var wg sync.WaitGroup
	for i := range workers {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			<-startGate
			t0 := time.Now()
			res, err := store.AcquireAdmission(ctx, AdmissionRequest{
				UserKey:     fmt.Sprintf("user:stu_%02d", idx),
				UserLimit:   4,
				SchoolID:    "sch_classroom_50",
				SchoolLimit: 60,
				LeaseTTL:    2 * time.Minute,
				Now:         now,
				RateChecks: []AdmissionRateCheck{
					{ScopeKey: fmt.Sprintf("rpm:user:stu_%02d", idx), Delta: 1, Limit: 30, Window: time.Minute, RejectedCode: "AI_RPM_LIMITED", RejectedMessage: "rpm"},
					{ScopeKey: "rpm:school:sch_classroom_50", Delta: 1, Limit: 180, Window: time.Minute, RejectedCode: "AI_SCHOOL_RPM_LIMITED", RejectedMessage: "school rpm"},
					{ScopeKey: fmt.Sprintf("tpm:user:stu_%02d", idx), Delta: 0, Limit: 60000, Window: time.Minute, RejectedCode: "AI_TPM_LIMITED", RejectedMessage: "tpm"},
					{ScopeKey: "tpm:school:sch_classroom_50", Delta: 0, Limit: 300000, Window: time.Minute, RejectedCode: "AI_SCHOOL_TPM_LIMITED", RejectedMessage: "school tpm"},
				},
			})
			latencies[idx] = time.Since(t0)
			errs[idx] = err
			if err == nil && res.Allowed {
				allowedCnt.Add(1)
				_ = store.ReleaseConcurrencyLease(ctx, res.LeaseID)
			}
		}(i)
	}
	close(startGate)
	wg.Wait()

	for i, err := range errs {
		if err != nil {
			t.Fatalf("worker %d hit error (pool exhaustion or query failure): %v", i, err)
		}
	}
	if allowedCnt.Load() != workers {
		t.Fatalf("expected all %d concurrent classroom requests admitted, got %d", workers, allowedCnt.Load())
	}

	slices.Sort(latencies)
	p50 := latencies[int(math.Floor(0.50*float64(len(latencies)-1)))]
	p95 := latencies[int(math.Floor(0.95*float64(len(latencies)-1)))]
	p99 := latencies[int(math.Floor(0.99*float64(len(latencies)-1)))]
	t.Logf("50-concurrent same-school PG16 AcquireAdmission latency: P50=%v P95=%v P99=%v", p50, p95, p99)
}

func BenchmarkAIGovernor_MiddlewareAdmission_Memory(b *testing.B) {
	gin.SetMode(gin.TestMode)
	authenticator := auth.NewAuthenticator(auth.DefaultSessionCookieName, demoStubSessionStore{})
	gov := NewAIGovernor(AIGovernanceConfig{
		DefaultUserRPM:      1_000_000,
		DefaultSchoolRPM:    1_000_000,
		DefaultUserTPM:      1_000_000_000,
		DefaultSchoolTPM:    1_000_000_000,
		DefaultUserConcurr:  1000,
		DefaultSchoolConcur: 1000,
	})
	r := gin.New()
	r.POST("/ai/chat", authenticator.RequireAuth(), gov.Middleware("ai.chat"), func(c *gin.Context) {
		c.Status(http.StatusOK)
	})

	b.ResetTimer()
	b.RunParallel(func(pb *testing.PB) {
		for pb.Next() {
			req := httptest.NewRequest(http.MethodPost, "/ai/chat", nil)
			req.Header.Set("Authorization", "Bearer real:usr_bench:sch_bench:student")
			w := httptest.NewRecorder()
			r.ServeHTTP(w, req)
			if w.Code != http.StatusOK {
				b.Fatalf("unexpected status %d", w.Code)
			}
		}
	})
}

func BenchmarkPostgresGovernanceStore_AcquireAdmission_50Concurrent(b *testing.B) {
	pool := openIsolatedGovernancePostgres(b, 16, nil)
	store := NewPostgresGovernanceStore(pool)
	ctx := context.Background()
	now := time.Date(2026, 12, 27, 16, 0, 0, 0, time.UTC)

	b.SetParallelism(50)
	b.ResetTimer()
	var seq atomic.Int64
	b.RunParallel(func(pb *testing.PB) {
		id := seq.Add(1)
		userKey := fmt.Sprintf("user:bench_%d", id)
		for pb.Next() {
			res, err := store.AcquireAdmission(ctx, AdmissionRequest{
				UserKey:     userKey,
				UserLimit:   100,
				SchoolID:    "sch_bench_50",
				SchoolLimit: 1000,
				LeaseTTL:    2 * time.Minute,
				Now:         now,
				RateChecks: []AdmissionRateCheck{
					{ScopeKey: "rpm:" + userKey, Delta: 1, Limit: 1_000_000, Window: time.Minute, RejectedCode: "AI_RPM_LIMITED", RejectedMessage: "rpm"},
					{ScopeKey: "rpm:school:sch_bench_50", Delta: 1, Limit: 1_000_000, Window: time.Minute, RejectedCode: "AI_SCHOOL_RPM_LIMITED", RejectedMessage: "school rpm"},
					{ScopeKey: "tpm:" + userKey, Delta: 0, Limit: 1_000_000_000, Window: time.Minute, RejectedCode: "AI_TPM_LIMITED", RejectedMessage: "tpm"},
					{ScopeKey: "tpm:school:sch_bench_50", Delta: 0, Limit: 1_000_000_000, Window: time.Minute, RejectedCode: "AI_SCHOOL_TPM_LIMITED", RejectedMessage: "school tpm"},
				},
			})
			if err != nil || !res.Allowed {
				b.Fatalf("AcquireAdmission failed: res=%+v err=%v", res, err)
			}
			_ = store.ReleaseConcurrencyLease(ctx, res.LeaseID)
		}
	})
}
