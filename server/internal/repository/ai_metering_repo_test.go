package repository

import (
	"context"
	"os"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/db"
)

func TestAIMeteringRepoCache_PolicyAndDailyTokensLifecycle(t *testing.T) {
	repo := NewAIRepository(nil)
	cache := repo.meteringCache()

	var clockMu sync.Mutex
	now := time.Date(2026, 12, 25, 15, 0, 0, 0, time.UTC)
	cache.now = func() time.Time {
		clockMu.Lock()
		defer clockMu.Unlock()
		return now
	}
	cache.policyTTL = 30 * time.Second
	cache.dailyTTL = 10 * time.Second

	// 1. Negative cache for policy
	cache.setPolicy("sch_1", "student", nil)
	p, hit := cache.getPolicy("sch_1", "student")
	if !hit || p != nil {
		t.Fatalf("expected negative cache hit with nil policy, got hit=%v p=%+v", hit, p)
	}

	// 2. Positive cache + defensive copy
	cache.setPolicy("sch_1", "student", &AIQuotaPolicy{
		ID:              "aiq_1",
		SchoolID:        "sch_1",
		Role:            "student",
		DailyTokenLimit: 5000,
		Enabled:         true,
	})
	p2, hit := cache.getPolicy("sch_1", "student")
	if !hit || p2 == nil || p2.DailyTokenLimit != 5000 {
		t.Fatalf("expected positive policy hit, got hit=%v p=%+v", hit, p2)
	}
	p2.DailyTokenLimit = 1
	p3, _ := cache.getPolicy("sch_1", "student")
	if p3.DailyTokenLimit != 5000 {
		t.Fatalf("expected defensive copy in policy cache, got %d", p3.DailyTokenLimit)
	}

	// 3. Invalidation clears all roles for that school
	cache.invalidateSchoolPolicies("sch_1")
	if _, hit := cache.getPolicy("sch_1", "student"); hit {
		t.Fatalf("expected policy cache invalidated for sch_1")
	}

	// 4. Daily tokens cache + atomic increment for both role and wildcard '*'
	day := "2026-12-25"
	cache.setDailyTokens("sch_1", "student", day, 1000)
	cache.setDailyTokens("sch_1", "*", day, 2500)
	cache.addDailyTokens("sch_1", "student", day, 350)

	roleTotal, hit1 := cache.getDailyTokens("sch_1", "student", day)
	allTotal, hit2 := cache.getDailyTokens("sch_1", "*", day)
	if !hit1 || roleTotal != 1350 || !hit2 || allTotal != 2850 {
		t.Fatalf("unexpected daily token totals after increment: role=%d(%v) all=%d(%v)", roleTotal, hit1, allTotal, hit2)
	}

	// 5. TTL expiry
	clockMu.Lock()
	now = now.Add(11 * time.Second)
	clockMu.Unlock()
	if _, hit := cache.getDailyTokens("sch_1", "student", day); hit {
		t.Fatalf("expected daily token cache expired after TTL")
	}

	// 6. Concurrent safety under -race
	var wg sync.WaitGroup
	for g := range 8 {
		wg.Add(1)
		go func(id int) {
			defer wg.Done()
			for i := range 30 {
				cache.setDailyTokens("sch_conc", "student", day, int64(i))
				cache.addDailyTokens("sch_conc", "student", day, 10)
				_, _ = cache.getDailyTokens("sch_conc", "student", day)
				if id == 0 && i%10 == 0 {
					cache.invalidateSchoolPolicies("sch_conc")
				} else {
					cache.setPolicy("sch_conc", "student", &AIQuotaPolicy{SchoolID: "sch_conc", Role: "student", DailyTokenLimit: 100})
					_, _ = cache.getPolicy("sch_conc", "student")
				}
			}
		}(g)
	}
	wg.Wait()
}

func TestAIRepository_QueryUsageReportSingleCTEAndMeteringCache_Postgres(t *testing.T) {
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("TEST_DATABASE_URL not set; skipping PostgreSQL integration test")
	}

	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()

	pool, err := pgxpool.New(ctx, dsn)
	if err != nil {
		t.Fatalf("pgxpool.New: %v", err)
	}
	defer pool.Close()

	if _, err := db.RunMigrations(ctx, pool, ""); err != nil {
		t.Fatalf("RunMigrations: %v", err)
	}

	schoolID := "sch_cte_test_" + ai.RandomHex(4)
	if _, err := pool.Exec(ctx, `INSERT INTO schools (id, name, name_en, code) VALUES ($1, $2, $3, $4)`, schoolID, "CTE Test School", "CTE Test School", schoolID); err != nil {
		t.Fatalf("insert test school: %v", err)
	}
	defer func() {
		_, _ = pool.Exec(context.Background(), `DELETE FROM ai_usage_logs WHERE school_id = $1`, schoolID)
		_, _ = pool.Exec(context.Background(), `DELETE FROM ai_quota_daily_usage WHERE school_id = $1`, schoolID)
		_, _ = pool.Exec(context.Background(), `DELETE FROM ai_quota_policies WHERE school_id = $1`, schoolID)
		_, _ = pool.Exec(context.Background(), `DELETE FROM schools WHERE id = $1`, schoolID)
	}()

	repo := NewAIRepository(pool)

	// 1. Empty report check
	emptyReport, err := repo.QueryUsageReport(ctx, AIUsageFilter{SchoolID: schoolID})
	if err != nil {
		t.Fatalf("QueryUsageReport(empty) failed: %v", err)
	}
	if emptyReport.Summary.TotalRequests != 0 || len(emptyReport.ByEndpoint) != 0 || len(emptyReport.DailyTrend) != 0 {
		t.Fatalf("expected empty report, got %+v", emptyReport)
	}

	// 2. Seed diverse usage events across 2 days, 2 roles, 2 key sources, 2 endpoints
	day1 := time.Date(2026, 12, 24, 10, 0, 0, 0, time.UTC)
	day2 := time.Date(2026, 12, 25, 10, 0, 0, 0, time.UTC)
	events := []ai.UsageEvent{
		{
			SchoolID: schoolID, Role: "student", Endpoint: "ai.chat",
			Provider: ai.ProviderOpenAI, Model: "gpt-4o-mini", KeySource: ai.KeySourcePlatform,
			PromptTokens: 100, CompletionTokens: 200, TotalTokens: 300,
			CachedTokens: 40, ReasoningTokens: 20, EstimatedCostMicros: 1200,
			TTFTMs: 120, LatencyMs: 400, Status: "success", CreatedAt: day1,
		},
		{
			SchoolID: schoolID, Role: "teacher", Endpoint: "agent.run",
			Provider: ai.ProviderOpenAI, Model: "gpt-4o", KeySource: ai.KeySourcePlatform,
			PromptTokens: 200, CompletionTokens: 300, TotalTokens: 500,
			CachedTokens: 60, CacheCreationTokens: 30, EstimatedCostMicros: 3800,
			TTFTMs: 200, LatencyMs: 800, Status: "fallback", UsedFallback: true, CreatedAt: day1,
		},
		{
			SchoolID: schoolID, Role: "student", Endpoint: "ai.chat",
			Provider: ai.ProviderGemini, Model: "gemini-2.5-flash", KeySource: ai.KeySourceBYOK,
			PromptTokens: 50, CompletionTokens: 150, TotalTokens: 200,
			ReasoningTokens: 50, EstimatedCostMicros: 500,
			TTFTMs: 0, LatencyMs: 1200, IsEstimated: true, Status: "error", ErrorCode: "UPSTREAM_500", CreatedAt: day2,
		},
	}
	for _, ev := range events {
		if err := repo.RecordUsageEvent(ctx, ev); err != nil {
			t.Fatalf("RecordUsageEvent failed: %v", err)
		}
	}

	report, err := repo.QueryUsageReport(ctx, AIUsageFilter{SchoolID: schoolID})
	if err != nil {
		t.Fatalf("QueryUsageReport(populated) failed: %v", err)
	}
	if report.Summary.TotalRequests != 3 ||
		report.Summary.SuccessCount != 1 ||
		report.Summary.FallbackCount != 1 ||
		report.Summary.ErrorCount != 1 ||
		report.Summary.TotalTokens != 1000 ||
		report.Summary.CachedTokens != 100 ||
		report.Summary.CacheCreationTokens != 30 ||
		report.Summary.ReasoningTokens != 70 ||
		report.Summary.PlatformTokens != 800 ||
		report.Summary.BYOKTokens != 200 ||
		report.Summary.EstimatedCostMicros != 5500 ||
		report.Summary.PlatformEstimatedCostMicros != 5000 ||
		report.Summary.BYOKEstimatedCostMicros != 500 ||
		report.Summary.EstimatedCount != 1 {
		t.Fatalf("unexpected summary: %+v", report.Summary)
	}
	if report.Summary.BYOKRatio != 0.2 {
		t.Fatalf("expected BYOKRatio=0.2, got %v", report.Summary.BYOKRatio)
	}
	if report.Summary.CachedTokenRatio != 0.1 || report.Summary.ReasoningTokenRatio != 0.07 {
		t.Fatalf("unexpected cache/reasoning ratios: cached=%v reasoning=%v", report.Summary.CachedTokenRatio, report.Summary.ReasoningTokenRatio)
	}
	if report.Summary.UnpricedRequests != 0 || len(report.Summary.UnpricedModels) != 0 {
		t.Fatalf("expected all 3 seeded models to be priced, got unpriced=%d models=%v", report.Summary.UnpricedRequests, report.Summary.UnpricedModels)
	}
	if report.Summary.AvgLatencyMs != 800 || report.Summary.P95LatencyMs <= 1000 {
		t.Fatalf("unexpected latency metrics: avg=%v p95=%v", report.Summary.AvgLatencyMs, report.Summary.P95LatencyMs)
	}
	if report.Summary.AvgTTFTMs != 160 || report.Summary.P95TTFTMs <= 180 {
		t.Fatalf("unexpected TTFT metrics: avg=%v p95=%v", report.Summary.AvgTTFTMs, report.Summary.P95TTFTMs)
	}
	if len(report.ByEndpoint) != 2 || len(report.ByModel) != 3 || len(report.ByRole) != 2 || len(report.ByKeySource) != 2 || len(report.DailyTrend) != 2 {
		t.Fatalf("unexpected breakdown lengths: ep=%d model=%d role=%d ks=%d daily=%d",
			len(report.ByEndpoint), len(report.ByModel), len(report.ByRole), len(report.ByKeySource), len(report.DailyTrend))
	}
	if report.ByModel[0].Model != "gpt-4o" || report.ByModel[0].EstimatedCostMicros != 3800 || !report.ByModel[0].PricingConfigured {
		t.Fatalf("expected ByModel ordered by estimatedCostMicros DESC with gpt-4o first, got %+v", report.ByModel)
	}
	if report.DailyTrend[0].Date != "2026-12-24" || report.DailyTrend[0].PlatformTokens != 800 || report.DailyTrend[0].EstimatedCostMicros != 5000 ||
		report.DailyTrend[1].Date != "2026-12-25" || report.DailyTrend[1].BYOKTokens != 200 || report.DailyTrend[1].BYOKEstimatedCostMicros != 500 {
		t.Fatalf("unexpected dailyTrend: %+v", report.DailyTrend)
	}

	// Verify unknown/custom model safely records 0 cost and surfaces in UnpricedModels
	if err := repo.RecordUsageEvent(ctx, ai.UsageEvent{
		SchoolID: schoolID, Role: "student", Endpoint: "ai.chat",
		Provider: ai.ProviderCustom, Model: "private-local-qwen", KeySource: ai.KeySourceBYOK,
		PromptTokens: 100, CompletionTokens: 100, TotalTokens: 200, LatencyMs: 150, Status: "success", CreatedAt: day2,
	}); err != nil {
		t.Fatalf("RecordUsageEvent(unpriced custom model) failed: %v", err)
	}
	reportWithUnpriced, err := repo.QueryUsageReport(ctx, AIUsageFilter{SchoolID: schoolID})
	if err != nil {
		t.Fatalf("QueryUsageReport(with unpriced) failed: %v", err)
	}
	if reportWithUnpriced.Summary.UnpricedRequests != 1 || len(reportWithUnpriced.Summary.UnpricedModels) != 1 ||
		reportWithUnpriced.Summary.UnpricedModels[0] != "custom/private-local-qwen" {
		t.Fatalf("expected unpriced model custom/private-local-qwen, got count=%d models=%v",
			reportWithUnpriced.Summary.UnpricedRequests, reportWithUnpriced.Summary.UnpricedModels)
	}

	// 3. Verify daily platform tokens cache + RecordUsageEvent atomic increment
	usedBefore, err := repo.GetDailyPlatformTokens(ctx, schoolID, "student", day1)
	if err != nil || usedBefore != 300 {
		t.Fatalf("expected 300 daily platform tokens for student on day1, got %d err=%v", usedBefore, err)
	}
	if err := repo.RecordUsageEvent(ctx, ai.UsageEvent{
		SchoolID: schoolID, Role: "student", Endpoint: "ai.chat",
		Provider: ai.ProviderOpenAI, Model: "gpt-4o-mini", KeySource: ai.KeySourcePlatform,
		TotalTokens: 250, LatencyMs: 100, Status: "success", CreatedAt: day1,
	}); err != nil {
		t.Fatalf("second RecordUsageEvent failed: %v", err)
	}
	usedAfter, err := repo.GetDailyPlatformTokens(ctx, schoolID, "student", day1)
	if err != nil || usedAfter != 550 {
		t.Fatalf("expected cached daily platform tokens atomically incremented to 550, got %d err=%v", usedAfter, err)
	}

	// 4. Verify quota policy cache + Upsert/Delete invalidation
	pNil, err := repo.GetEffectiveQuotaPolicy(ctx, schoolID, "student")
	if err != nil || pNil != nil {
		t.Fatalf("expected nil policy initially, got %+v err=%v", pNil, err)
	}
	if _, err := repo.UpsertQuotaPolicy(ctx, UpsertAIQuotaPolicyInput{
		SchoolID: schoolID, Role: "student", DailyTokenLimit: 12345, RPMLimit: 15, MaxConcurrent: 3, Enabled: true,
	}); err != nil {
		t.Fatalf("UpsertQuotaPolicy failed: %v", err)
	}
	pSaved, err := repo.GetEffectiveQuotaPolicy(ctx, schoolID, "student")
	if err != nil || pSaved == nil || pSaved.DailyTokenLimit != 12345 {
		t.Fatalf("expected updated policy after cache invalidation, got %+v err=%v", pSaved, err)
	}
	if err := repo.DeleteQuotaPolicy(ctx, schoolID, "student"); err != nil {
		t.Fatalf("DeleteQuotaPolicy failed: %v", err)
	}
	pDeleted, err := repo.GetEffectiveQuotaPolicy(ctx, schoolID, "student")
	if err != nil || pDeleted != nil {
		t.Fatalf("expected nil policy after DeleteQuotaPolicy invalidation, got %+v err=%v", pDeleted, err)
	}
}
