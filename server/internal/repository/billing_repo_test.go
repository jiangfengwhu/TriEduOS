package repository

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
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
