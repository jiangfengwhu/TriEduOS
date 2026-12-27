package middleware

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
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
	_, err := gov.AcquireBackgroundAdmission(context.Background(), "sch_ttl", "usr_ttl", "teacher")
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
	if _, err := gov.AcquireBackgroundAdmission(context.Background(), "sch_fb", "usr_fb", "teacher"); err == nil {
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
	relA, err := govA.AcquireBackgroundAdmission(ctx, "sch_dual", "usr_dual_1", "teacher")
	if err != nil {
		t.Fatalf("Replica A AcquireBackgroundAdmission failed: %v", err)
	}

	// 2. 副本 B 同校另一用户的后台任务应被共享日配额预留拦截
	if _, err := govB.AcquireBackgroundAdmission(ctx, "sch_dual", "usr_dual_2", "teacher"); err == nil {
		t.Fatalf("expected Replica B to be blocked by Replica A shared daily reservation")
	}

	// 3. 副本 A 释放后，副本 B 可获取；随后测试跨副本共享并发租约与 RPM
	relA()

	relB, err := govB.AcquireBackgroundAdmission(ctx, "sch_dual", "usr_dual_1", "teacher")
	if err != nil {
		t.Fatalf("Replica B AcquireBackgroundAdmission after release failed: %v", err)
	}
	defer relB()

	// 同用户在副本 A 与副本 B 合计已消耗 2/2 RPM；释放租约后第 3 次请求应命中跨副本共享 AI_RPM_LIMITED
	relB()
	quotaProv.dailyUsed = 0
	govA.InvalidateDailyPlatformTokens("sch_dual")
	govB.InvalidateDailyPlatformTokens("sch_dual")

	if _, err := govA.AcquireBackgroundAdmission(ctx, "sch_dual", "usr_dual_1", "teacher"); err == nil || !strings.Contains(err.Error(), "AI_RPM_LIMITED") {
		t.Fatalf("expected Replica A 3rd call to hit shared AI_RPM_LIMITED, got %v", err)
	}
}
