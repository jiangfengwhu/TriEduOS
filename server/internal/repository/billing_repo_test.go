package repository

import (
	"context"
	"errors"
	"fmt"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/db"
	embeddedmigrations "github.com/jiangfengwhu/TriEduOS/server/migrations"
)

func TestFormatRFC3339(t *testing.T) {
	shanghai := time.FixedZone("Asia/Shanghai", 8*3600)
	newYork := time.FixedZone("America/New_York", -5*3600)

	cases := []struct {
		name string
		in   time.Time
		want string
	}{
		{
			name: "UTC truncates sub-second precision to RFC3339 seconds",
			in:   time.Date(2026, 5, 1, 8, 9, 10, 987654321, time.UTC),
			want: "2026-05-01T08:09:10Z",
		},
		{
			name: "Positive offset converts to UTC RFC3339",
			in:   time.Date(2026, 5, 1, 16, 9, 10, 500000000, shanghai),
			want: "2026-05-01T08:09:10Z",
		},
		{
			name: "Negative offset converts to UTC RFC3339",
			in:   time.Date(2026, 4, 30, 23, 30, 45, 123000000, newYork),
			want: "2026-05-01T04:30:45Z",
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := formatRFC3339(tc.in); got != tc.want {
				t.Fatalf("formatRFC3339(%v) = %q, want %q", tc.in, got, tc.want)
			}
		})
	}
}

func TestFormatOptionalRFC3339(t *testing.T) {
	if got := formatOptionalRFC3339(nil); got != nil {
		t.Fatalf("formatOptionalRFC3339(nil) = %v, want nil", *got)
	}

	utcTime := time.Date(2026, 6, 15, 12, 34, 56, 789000000, time.UTC)
	gotUTC := formatOptionalRFC3339(&utcTime)
	if gotUTC == nil || *gotUTC != "2026-06-15T12:34:56Z" {
		t.Fatalf("formatOptionalRFC3339(UTC) = %v, want %q", gotUTC, "2026-06-15T12:34:56Z")
	}

	shanghai := time.FixedZone("Asia/Shanghai", 8*3600)
	localTime := time.Date(2026, 6, 15, 20, 34, 56, 456000000, shanghai)
	gotLocal := formatOptionalRFC3339(&localTime)
	if gotLocal == nil || *gotLocal != "2026-06-15T12:34:56Z" {
		t.Fatalf("formatOptionalRFC3339(Shanghai) = %v, want %q", gotLocal, "2026-06-15T12:34:56Z")
	}
}

func TestScanBillingSchoolPlan(t *testing.T) {
	shanghai := time.FixedZone("Asia/Shanghai", 8*3600)

	t.Run("all 21 columns populated", func(t *testing.T) {
		trialEndsAt := time.Date(2026, 7, 1, 16, 0, 0, 500000000, shanghai)
		periodStart := time.Date(2026, 7, 1, 0, 0, 0, 123000000, time.UTC)
		periodEnd := time.Date(2027, 7, 1, 0, 0, 0, 456000000, time.UTC)
		scheduledTier := "campus_standard"
		scheduledSeats := 200
		scheduledCycle := "monthly"
		scheduledAt := time.Date(2026, 8, 2, 10, 11, 12, 999000000, shanghai)
		scheduledBy := "usr_admin_1"
		updatedBy := "usr_admin_2"
		createdAt := time.Date(2026, 1, 10, 9, 30, 0, 250000000, shanghai)
		updatedAt := time.Date(2026, 8, 2, 10, 15, 0, 750000000, time.UTC)

		got, err := scanBillingSchoolPlan(fakeRowScanner{
			values: []any{
				"sch_001",
				"campus_pro",
				"校园专业版",
				500,
				int64(1000000),
				&trialEndsAt,
				"active",
				"annual",
				&periodStart,
				&periodEnd,
				19900,
				"CNY",
				true,
				&scheduledTier,
				&scheduledSeats,
				&scheduledCycle,
				&scheduledAt,
				&scheduledBy,
				&updatedBy,
				createdAt,
				updatedAt,
			},
		})
		if err != nil {
			t.Fatalf("scanBillingSchoolPlan returned unexpected error: %v", err)
		}
		if got.SchoolID != "sch_001" ||
			got.PlanCode != "campus_pro" ||
			got.PlanName != "校园专业版" ||
			got.MaxSeats != 500 ||
			got.DefaultDailyTokenLimit != 1000000 ||
			got.Status != "active" ||
			got.BillingCycle != "annual" ||
			got.UnitPriceCents != 19900 ||
			got.Currency != "CNY" ||
			!got.CancelAtPeriodEnd {
			t.Fatalf("unexpected scalar fields: %+v", got)
		}
		if got.TrialEndsAt == nil || *got.TrialEndsAt != "2026-07-01T08:00:00Z" {
			t.Fatalf("TrialEndsAt = %v, want 2026-07-01T08:00:00Z", got.TrialEndsAt)
		}
		if got.CurrentPeriodStart == nil || *got.CurrentPeriodStart != "2026-07-01T00:00:00Z" {
			t.Fatalf("CurrentPeriodStart = %v, want 2026-07-01T00:00:00Z", got.CurrentPeriodStart)
		}
		if got.CurrentPeriodEnd == nil || *got.CurrentPeriodEnd != "2027-07-01T00:00:00Z" {
			t.Fatalf("CurrentPeriodEnd = %v, want 2027-07-01T00:00:00Z", got.CurrentPeriodEnd)
		}
		if got.ScheduledPlanTier == nil || *got.ScheduledPlanTier != "campus_standard" {
			t.Fatalf("ScheduledPlanTier = %v, want campus_standard", got.ScheduledPlanTier)
		}
		if got.ScheduledSeatLimit == nil || *got.ScheduledSeatLimit != 200 {
			t.Fatalf("ScheduledSeatLimit = %v, want 200", got.ScheduledSeatLimit)
		}
		if got.ScheduledBillingCycle == nil || *got.ScheduledBillingCycle != "monthly" {
			t.Fatalf("ScheduledBillingCycle = %v, want monthly", got.ScheduledBillingCycle)
		}
		if got.ScheduledChangeRequestedAt == nil || *got.ScheduledChangeRequestedAt != "2026-08-02T02:11:12Z" {
			t.Fatalf("ScheduledChangeRequestedAt = %v, want 2026-08-02T02:11:12Z", got.ScheduledChangeRequestedAt)
		}
		if got.ScheduledChangeRequestedBy == nil || *got.ScheduledChangeRequestedBy != "usr_admin_1" {
			t.Fatalf("ScheduledChangeRequestedBy = %v, want usr_admin_1", got.ScheduledChangeRequestedBy)
		}
		if got.UpdatedBy == nil || *got.UpdatedBy != "usr_admin_2" {
			t.Fatalf("UpdatedBy = %v, want usr_admin_2", got.UpdatedBy)
		}
		if got.CreatedAt != "2026-01-10T01:30:00Z" {
			t.Fatalf("CreatedAt = %q, want 2026-01-10T01:30:00Z", got.CreatedAt)
		}
		if got.UpdatedAt != "2026-08-02T10:15:00Z" {
			t.Fatalf("UpdatedAt = %q, want 2026-08-02T10:15:00Z", got.UpdatedAt)
		}
	})

	t.Run("nullable fields nil", func(t *testing.T) {
		createdAt := time.Date(2026, 2, 1, 0, 0, 0, 0, time.UTC)
		updatedAt := time.Date(2026, 2, 2, 0, 0, 0, 0, time.UTC)

		got, err := scanBillingSchoolPlan(fakeRowScanner{
			values: []any{
				"sch_free",
				"free",
				"校园免费版",
				60,
				int64(150000),
				nil,
				"active",
				"monthly",
				nil,
				nil,
				0,
				"CNY",
				false,
				nil,
				nil,
				nil,
				nil,
				nil,
				nil,
				createdAt,
				updatedAt,
			},
		})
		if err != nil {
			t.Fatalf("scanBillingSchoolPlan returned unexpected error: %v", err)
		}
		if got.TrialEndsAt != nil ||
			got.CurrentPeriodStart != nil ||
			got.CurrentPeriodEnd != nil ||
			got.ScheduledPlanTier != nil ||
			got.ScheduledSeatLimit != nil ||
			got.ScheduledBillingCycle != nil ||
			got.ScheduledChangeRequestedAt != nil ||
			got.ScheduledChangeRequestedBy != nil ||
			got.UpdatedBy != nil {
			t.Fatalf("expected all nullable fields to be nil, got %+v", got)
		}
		if got.CreatedAt != "2026-02-01T00:00:00Z" || got.UpdatedAt != "2026-02-02T00:00:00Z" {
			t.Fatalf("unexpected timestamps: createdAt=%q updatedAt=%q", got.CreatedAt, got.UpdatedAt)
		}
	})

	t.Run("scan error propagated", func(t *testing.T) {
		wantErr := errors.New("boom")
		if _, err := scanBillingSchoolPlan(fakeRowScanner{err: wantErr}); !errors.Is(err, wantErr) {
			t.Fatalf("scanBillingSchoolPlan err = %v, want %v", err, wantErr)
		}
	})
}

type fakeSeatPlanQuerier struct {
	row      pgx.Row
	lastSQL  string
	lastArgs []any
	called   bool
}

func (f *fakeSeatPlanQuerier) QueryRow(_ context.Context, sql string, args ...any) pgx.Row {
	f.called = true
	f.lastSQL = sql
	f.lastArgs = args
	return f.row
}

func TestQuerySchoolPlan(t *testing.T) {
	t.Run("empty schoolID returns nil without querying", func(t *testing.T) {
		q := &fakeSeatPlanQuerier{}
		got, err := querySchoolPlan(context.Background(), q, "   ")
		if err != nil || got != nil {
			t.Fatalf("querySchoolPlan empty = (%v, %v), want (nil, nil)", got, err)
		}
		if q.called {
			t.Fatalf("expected querier not to be called for empty schoolID")
		}
	})

	t.Run("ErrNoRows returns nil without error", func(t *testing.T) {
		q := &fakeSeatPlanQuerier{row: fakeRowScanner{err: pgx.ErrNoRows}}
		got, err := querySchoolPlan(context.Background(), q, "sch_missing")
		if err != nil || got != nil {
			t.Fatalf("querySchoolPlan ErrNoRows = (%v, %v), want (nil, nil)", got, err)
		}
		if !strings.Contains(q.lastSQL, billingSchoolPlanSelectColumns) {
			t.Fatalf("expected SQL to reuse billingSchoolPlanSelectColumns, got: %s", q.lastSQL)
		}
	})

	t.Run("query failure wraps with internal error message", func(t *testing.T) {
		q := &fakeSeatPlanQuerier{row: fakeRowScanner{err: errors.New("db down")}}
		_, err := querySchoolPlan(context.Background(), q, "sch_err")
		var apiErr *apierror.AppError
		if !errors.As(err, &apiErr) || apiErr.Message != "查询学校套餐配置失败" {
			t.Fatalf("unexpected error: %v", err)
		}
	})
}

func TestValidateScheduledPaidDowngrade(t *testing.T) {
	intPtr := func(v int) *int { return &v }
	strPtr := func(v string) *string { return &v }

	t.Run("allows strict tier downgrade with reduced or equal seats", func(t *testing.T) {
		seats, cycle, verr := ValidateScheduledPaidDowngrade("campus_pro", 1000, "monthly", "campus_standard", intPtr(500), nil)
		if verr != nil || seats != 500 || cycle != "monthly" {
			t.Fatalf("got seats=%d cycle=%q verr=%v, want 500 monthly nil", seats, cycle, verr)
		}
	})

	t.Run("allows same tier strict seat reduction", func(t *testing.T) {
		seats, cycle, verr := ValidateScheduledPaidDowngrade("campus_standard", 600, "monthly", "campus_standard", intPtr(300), strPtr("monthly"))
		if verr != nil || seats != 300 || cycle != "monthly" {
			t.Fatalf("got seats=%d cycle=%q verr=%v, want 300 monthly nil", seats, cycle, verr)
		}
	})

	t.Run("allows annual to monthly shortening on same tier and seats", func(t *testing.T) {
		seats, cycle, verr := ValidateScheduledPaidDowngrade("campus_standard", 300, "annual", "campus_standard", intPtr(300), strPtr("monthly"))
		if verr != nil || seats != 300 || cycle != "monthly" {
			t.Fatalf("got seats=%d cycle=%q verr=%v, want 300 monthly nil", seats, cycle, verr)
		}
	})

	t.Run("rejects seat expansion", func(t *testing.T) {
		_, _, verr := ValidateScheduledPaidDowngrade("campus_standard", 200, "monthly", "campus_standard", intPtr(5000), nil)
		if verr == nil || verr.Code != "SCHEDULED_SEAT_EXPANSION_FORBIDDEN" {
			t.Fatalf("expected SCHEDULED_SEAT_EXPANSION_FORBIDDEN, got %v", verr)
		}
	})

	t.Run("rejects monthly to annual cycle extension", func(t *testing.T) {
		_, _, verr := ValidateScheduledPaidDowngrade("campus_pro", 1000, "monthly", "campus_standard", intPtr(500), strPtr("annual"))
		if verr == nil || verr.Code != "SCHEDULED_CYCLE_EXTENSION_FORBIDDEN" {
			t.Fatalf("expected SCHEDULED_CYCLE_EXTENSION_FORBIDDEN, got %v", verr)
		}
	})

	t.Run("rejects same tier same seat free renewal", func(t *testing.T) {
		_, _, verr := ValidateScheduledPaidDowngrade("campus_standard", 300, "monthly", "campus_standard", intPtr(300), strPtr("monthly"))
		if verr == nil || verr.Code != "SCHEDULED_SAME_PLAN_RENEWAL_FORBIDDEN" {
			t.Fatalf("expected SCHEDULED_SAME_PLAN_RENEWAL_FORBIDDEN, got %v", verr)
		}
	})

	t.Run("rejects tier upgrade", func(t *testing.T) {
		_, _, verr := ValidateScheduledPaidDowngrade("campus_standard", 600, "monthly", "campus_pro", intPtr(500), nil)
		if verr == nil || verr.Code != "PLAN_UPGRADE_REQUIRES_CHECKOUT" {
			t.Fatalf("expected PLAN_UPGRADE_REQUIRES_CHECKOUT, got %v", verr)
		}
	})

	t.Run("rejects trial target", func(t *testing.T) {
		_, _, verr := ValidateScheduledPaidDowngrade("campus_standard", 300, "monthly", "trial", nil, nil)
		if verr == nil || verr.Code != "INVALID_PLAN_CODE" {
			t.Fatalf("expected INVALID_PLAN_CODE, got %v", verr)
		}
	})
}

func TestCalculateScheduledRenewalPricing(t *testing.T) {
	monthly, ok := CalculateScheduledRenewalPricing("campus_standard", "monthly", 400)
	if !ok || monthly.UnitPriceCents != 1200 || monthly.TotalCents != 400*1200 || monthly.DiscountCents != 0 || monthly.DailyTokenLimit != 1500000 {
		t.Fatalf("unexpected monthly pricing: ok=%v pricing=%+v", ok, monthly)
	}

	annual, ok := CalculateScheduledRenewalPricing("campus_pro", "annual", 2000)
	if !ok || annual.UnitPriceCents != 1920 || annual.SubtotalCents != 2400*2000*12 || annual.TotalCents != 1920*2000*12 || annual.DiscountCents != (2400-1920)*2000*12 || annual.DailyTokenLimit != 6000000 {
		t.Fatalf("unexpected annual pricing: ok=%v pricing=%+v", ok, annual)
	}

	if _, ok := CalculateScheduledRenewalPricing("campus_standard", "monthly", 50); ok {
		t.Fatalf("expected seats below minSeats to fail pricing calculation")
	}
}

func TestScheduledPlanSettlementAndSanitizePG16(t *testing.T) {
	dsn := strings.TrimSpace(os.Getenv("TEST_DATABASE_URL"))
	if dsn == "" {
		t.Skip("TEST_DATABASE_URL not set; skipping PostgreSQL 16 scheduled plan settlement test")
	}

	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()

	adminPool, err := db.OpenPostgres(ctx, db.PoolConfig{URL: dsn, MaxConns: 2, MinConns: 1})
	if err != nil {
		t.Fatalf("OpenPostgres(admin) failed: %v", err)
	}
	defer adminPool.Close()

	schemaName := fmt.Sprintf("test_sched_plan_%d", time.Now().UTC().UnixNano())
	if _, err := adminPool.Exec(ctx, fmt.Sprintf(`CREATE SCHEMA "%s"`, schemaName)); err != nil {
		t.Fatalf("create isolated schema %s: %v", schemaName, err)
	}
	t.Cleanup(func() {
		cleanupCtx, cleanupCancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cleanupCancel()
		_, _ = adminPool.Exec(cleanupCtx, fmt.Sprintf(`DROP SCHEMA IF EXISTS "%s" CASCADE`, schemaName))
	})

	pool, err := db.OpenPostgres(ctx, db.PoolConfig{
		URL:        dsn,
		MaxConns:   8,
		MinConns:   1,
		SearchPath: schemaName,
	})
	if err != nil {
		t.Fatalf("OpenPostgres(schema=%s) failed: %v", schemaName, err)
	}
	defer pool.Close()

	if _, err := db.RunMigrationsFS(ctx, pool, embeddedmigrations.FS); err != nil {
		t.Fatalf("RunMigrationsFS failed: %v", err)
	}

	repo := NewBillingRepository(pool)
	now := time.Now().UTC().Truncate(time.Second)
	pStart := now.AddDate(0, -1, 0)
	pEndDue := now.Add(-10 * time.Minute)
	pEndFuture := now.AddDate(0, 0, 15)

	// 创建 4 所测试学校
	for _, sid := range []string{"sch_sched_free", "sch_sched_down", "sch_sched_dirty_due", "sch_sched_dirty_future"} {
		if _, err := pool.Exec(ctx, `INSERT INTO schools (id, name, name_en, code) VALUES ($1, $2, $3, $4)`, sid, sid, sid, sid); err != nil {
			t.Fatalf("insert school %s: %v", sid, err)
		}
	}

	// 1. 预约降级 free（已到期）
	if _, err := pool.Exec(ctx,
		`INSERT INTO school_plans (school_id, plan_code, plan_name, max_seats, default_daily_token_limit, status, billing_cycle, current_period_start, current_period_end, unit_price_cents, cancel_at_period_end, scheduled_plan_tier)
		 VALUES ('sch_sched_free', 'campus_standard', '智慧校园标准版', 300, 1500000, 'active', 'monthly', $1, $2, 1200, TRUE, 'free')`,
		pStart, pEndDue,
	); err != nil {
		t.Fatalf("insert sch_sched_free: %v", err)
	}

	// 2. 合法付费降级（campus_pro 1000 年付 -> campus_standard 400 月付，已到期）
	if _, err := pool.Exec(ctx,
		`INSERT INTO school_plans (school_id, plan_code, plan_name, max_seats, default_daily_token_limit, status, billing_cycle, current_period_start, current_period_end, unit_price_cents, cancel_at_period_end, scheduled_plan_tier, scheduled_seat_limit, scheduled_billing_cycle)
		 VALUES ('sch_sched_down', 'campus_pro', '智慧校园旗舰版', 1000, 5000000, 'active', 'annual', $1, $2, 1920, TRUE, 'campus_standard', 400, 'monthly')`,
		pStart, pEndDue,
	); err != nil {
		t.Fatalf("insert sch_sched_down: %v", err)
	}

	// 3. 存量非法已到期预约（席位扩容至 50000 + 月转年）
	if _, err := pool.Exec(ctx,
		`INSERT INTO school_plans (school_id, plan_code, plan_name, max_seats, default_daily_token_limit, status, billing_cycle, current_period_start, current_period_end, unit_price_cents, cancel_at_period_end, scheduled_plan_tier, scheduled_seat_limit, scheduled_billing_cycle)
		 VALUES ('sch_sched_dirty_due', 'campus_pro', '智慧校园旗舰版', 300, 5000000, 'active', 'monthly', $1, $2, 2400, TRUE, 'campus_pro', 50000, 'annual')`,
		pStart, pEndDue,
	); err != nil {
		t.Fatalf("insert sch_sched_dirty_due: %v", err)
	}

	// 4. 存量非法未到期预约（同档位同席位续期）
	if _, err := pool.Exec(ctx,
		`INSERT INTO school_plans (school_id, plan_code, plan_name, max_seats, default_daily_token_limit, status, billing_cycle, current_period_start, current_period_end, unit_price_cents, cancel_at_period_end, scheduled_plan_tier, scheduled_seat_limit, scheduled_billing_cycle)
		 VALUES ('sch_sched_dirty_future', 'campus_standard', '智慧校园标准版', 500, 1500000, 'active', 'monthly', $1, $2, 1200, TRUE, 'campus_standard', 500, 'monthly')`,
		pStart, pEndFuture,
	); err != nil {
		t.Fatalf("insert sch_sched_dirty_future: %v", err)
	}

	// 执行到期结算
	applied, err := repo.ApplyDueScheduledPlanChanges(ctx, now)
	if err != nil {
		t.Fatalf("ApplyDueScheduledPlanChanges failed: %v", err)
	}
	if len(applied) != 3 {
		t.Fatalf("expected 3 due records processed, got %d: %+v", len(applied), applied)
	}

	bySchool := make(map[string]AppliedScheduledPlanChange, len(applied))
	for _, item := range applied {
		bySchool[item.SchoolID] = item
	}

	if got := bySchool["sch_sched_free"]; got.Outcome != "downgraded_to_free" || got.ToPlanCode != "free" || got.MaxSeats != 60 || got.RenewalOrderID != "" {
		t.Fatalf("unexpected sch_sched_free result: %+v", got)
	}
	if got := bySchool["sch_sched_dirty_due"]; got.Outcome != "invalid_schedule_rejected" || got.ToPlanCode != "free" || got.MaxSeats != 60 || got.RenewalOrderID != "" {
		t.Fatalf("unexpected sch_sched_dirty_due result: %+v", got)
	}
	downRes := bySchool["sch_sched_down"]
	if downRes.Outcome != "pending_renewal_order_created" || downRes.ToPlanCode != "free" || downRes.MaxSeats != 60 || downRes.RenewalOrderID == "" || downRes.RenewalTotalCents != 400*1200 {
		t.Fatalf("unexpected sch_sched_down result: %+v", downRes)
	}

	// 核验数据库内未付款 sch_sched_down 已回退免费版、未延长周期，且生成待付续费单
	planBeforePay, err := repo.GetSchoolPlanForBilling(ctx, "sch_sched_down")
	if err != nil || planBeforePay == nil || planBeforePay.PlanCode != "free" || planBeforePay.MaxSeats != 60 || planBeforePay.CurrentPeriodEnd != nil {
		t.Fatalf("expected sch_sched_down rolled back to free before payment, got %+v err=%v", planBeforePay, err)
	}
	order, err := repo.GetBillingOrder(ctx, "sch_sched_down", downRes.RenewalOrderID)
	if err != nil || order == nil || order.Status != "quote_issued" || order.PlanCode != "campus_standard" || order.SeatCount != 400 || order.TotalCents != 400*1200 {
		t.Fatalf("unexpected renewal order in DB: %+v err=%v", order, err)
	}

	// 核验支付完成后才激活新付费周期
	completed, err := repo.CompleteBillingOrderAndApplyPlan(ctx, CompleteBillingOrderInput{
		SchoolID:        "sch_sched_down",
		OrderID:         order.ID,
		ProviderTradeNo: "BANK-PG16-001",
		PaidAt:          now,
		PeriodStart:     now,
		PeriodEnd:       now.AddDate(0, 1, 0),
		VoucherNo:       "VCH-PG16-001",
	})
	if err != nil || completed.Plan == nil || completed.Plan.PlanCode != "campus_standard" || completed.Plan.MaxSeats != 400 || completed.Plan.CurrentPeriodEnd == nil {
		t.Fatalf("CompleteBillingOrderAndApplyPlan failed: err=%v res=%+v", err, completed)
	}

	// 执行存量非法预约清理，核验 sch_sched_dirty_future 非法预约被清除但当前付费周期权益不变
	sanitized, err := repo.SanitizeInvalidScheduledPlanChanges(ctx)
	if err != nil || len(sanitized) != 1 || sanitized[0].SchoolID != "sch_sched_dirty_future" {
		t.Fatalf("SanitizeInvalidScheduledPlanChanges failed: err=%v res=%+v", err, sanitized)
	}
	keptPlan, err := repo.GetSchoolPlanForBilling(ctx, "sch_sched_dirty_future")
	if err != nil || keptPlan == nil || keptPlan.PlanCode != "campus_standard" || keptPlan.MaxSeats != 500 || keptPlan.ScheduledPlanTier != nil || keptPlan.CurrentPeriodEnd == nil {
		t.Fatalf("expected sanitized school to retain active paid period, got %+v err=%v", keptPlan, err)
	}
}
