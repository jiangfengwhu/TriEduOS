package service

import (
	"context"
	"errors"
	"net/http"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

type stubSeatPlanStore struct {
	mu    sync.Mutex
	plans map[string]repository.SchoolPlan
	seats map[string]int64
}

func (s *stubSeatPlanStore) GetSchoolPlan(_ context.Context, schoolID string) (*repository.SchoolPlan, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	p, ok := s.plans[schoolID]
	if !ok {
		return nil, nil
	}
	cp := p
	return &cp, nil
}

func (s *stubSeatPlanStore) CountSchoolActiveSeats(_ context.Context, schoolID string) (int64, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.seats[schoolID], nil
}

func TestSchoolSeatGuard_SeatLimitAndTrialExpiry(t *testing.T) {
	now := time.Date(2026, 12, 28, 12, 0, 0, 0, time.UTC)
	past := now.Add(-24 * time.Hour).Format(time.RFC3339)
	future := now.Add(7 * 24 * time.Hour).Format(time.RFC3339)

	store := &stubSeatPlanStore{
		plans: map[string]repository.SchoolPlan{
			"sch_full": {
				SchoolID: "sch_full",
				PlanCode: "campus_standard",
				PlanName: "智慧校园标准版",
				MaxSeats: 100,
				Status:   "active",
			},
			"sch_trial_expired": {
				SchoolID:    "sch_trial_expired",
				PlanCode:    "trial",
				PlanName:    "校园试用版",
				MaxSeats:    200,
				Status:      "trialing",
				TrialEndsAt: &past,
			},
			"sch_trial_active": {
				SchoolID:    "sch_trial_active",
				PlanCode:    "trial",
				PlanName:    "校园试用版",
				MaxSeats:    100,
				Status:      "trialing",
				TrialEndsAt: &future,
			},
		},
		seats: map[string]int64{
			"sch_full":          100,
			"sch_trial_expired": 12,
			"sch_trial_active":  88,
		},
	}

	guard := NewSchoolSeatGuardService(store)
	guard.SetClock(func() time.Time { return now })

	// 1. 席位已满 -> 返回 409 SEAT_LIMIT_EXCEEDED 且附带结构化席位详情
	err := guard.CheckSeatAvailability(context.Background(), "sch_full", 3)
	appErr, ok := errors.AsType[*apierror.AppError](err)
	if !ok || appErr.Status != http.StatusConflict || appErr.Code != "SEAT_LIMIT_EXCEEDED" {
		t.Fatalf("expected 409 SEAT_LIMIT_EXCEEDED, got %v", err)
	}
	if appErr.Details["activeSeats"] != int64(100) || appErr.Details["maxSeats"] != 100 || appErr.Details["deficitSeats"] != int64(3) {
		t.Fatalf("unexpected seat limit details: %+v", appErr.Details)
	}

	// 2. 试用期已过 -> 返回 403 PLAN_EXPIRED
	err = guard.CheckSeatAvailability(context.Background(), "sch_trial_expired", 1)
	appErr, ok = errors.AsType[*apierror.AppError](err)
	if !ok || appErr.Status != http.StatusForbidden || appErr.Code != "PLAN_EXPIRED" {
		t.Fatalf("expected 403 PLAN_EXPIRED, got %v", err)
	}

	// 3. 活跃席位 >= 85% 时 dryRun 预览返回温和预警与剩余席位
	preview, err := guard.PreviewSeatCapacity(context.Background(), "sch_trial_active", 5)
	if err != nil {
		t.Fatalf("PreviewSeatCapacity failed: %v", err)
	}
	if !preview.NearLimitWarn || preview.WouldExceed || preview.RemainingSeats != 12 {
		t.Fatalf("unexpected preview: %+v", preview)
	}

	// 4. dryRun 预览超限时提前返回差额
	previewExceed, err := guard.PreviewSeatCapacity(context.Background(), "sch_trial_active", 20)
	if err != nil {
		t.Fatalf("PreviewSeatCapacity exceed failed: %v", err)
	}
	if !previewExceed.WouldExceed || previewExceed.DeficitSeats != 8 {
		t.Fatalf("expected wouldExceed=true deficit=8, got %+v", previewExceed)
	}
}

func TestSchoolSeatGuard_ConcurrentLockPreventsOversell(t *testing.T) {
	store := &stubSeatPlanStore{
		plans: map[string]repository.SchoolPlan{
			"sch_race": {
				SchoolID: "sch_race",
				PlanCode: "campus_standard",
				PlanName: "智慧校园标准版",
				MaxSeats: 10,
				Status:   "active",
			},
		},
		seats: map[string]int64{
			"sch_race": 7,
		},
	}
	guard := NewSchoolSeatGuardService(store)

	var succeeded atomic.Int32
	var rejected atomic.Int32
	var wg sync.WaitGroup
	for range 5 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			err := guard.WithSchoolSeatLock(context.Background(), "sch_race", 2, func() error {
				time.Sleep(5 * time.Millisecond)
				store.mu.Lock()
				store.seats["sch_race"] += 2
				store.mu.Unlock()
				return nil
			})
			if err == nil {
				succeeded.Add(1)
			} else {
				rejected.Add(1)
			}
		}()
	}
	wg.Wait()

	// 初始 7 席位，上限 10，每次请求 2 席位 -> 严格只有 1 次成功，4 次被拦截
	if succeeded.Load() != 1 || rejected.Load() != 4 {
		t.Fatalf("expected 1 success and 4 rejections, got succeeded=%d rejected=%d seats=%d", succeeded.Load(), rejected.Load(), store.seats["sch_race"])
	}
}
