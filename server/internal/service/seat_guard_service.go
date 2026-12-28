package service

import (
	"context"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

// SeatPlanStore 仅需读取学校套餐与统计活跃席位，兼容 AIRepository 与单测桩。
type SeatPlanStore interface {
	GetSchoolPlan(ctx context.Context, schoolID string) (*repository.SchoolPlan, error)
	CountSchoolActiveSeats(ctx context.Context, schoolID string) (int64, error)
}

// SeatCapacityPreview 供批量导入 dryRun 预览席位占用、预警与差额。
type SeatCapacityPreview struct {
	PlanCode       string  `json:"planCode"`
	PlanName       string  `json:"planName"`
	PlanStatus     string  `json:"planStatus"`
	ActiveSeats    int64   `json:"activeSeats"`
	MaxSeats       int     `json:"maxSeats"`
	RemainingSeats int64   `json:"remainingSeats"`
	RequestedSeats int     `json:"requestedSeats"`
	DeficitSeats   int64   `json:"deficitSeats"`
	UtilizationPct int     `json:"utilizationPct"`
	NearLimitWarn  bool    `json:"nearLimitWarn"`
	WouldExceed    bool    `json:"wouldExceed"`
	PlanExpired    bool    `json:"planExpired"`
	TrialEndsAt    *string `json:"trialEndsAt,omitempty"`
	UpgradeHint    string  `json:"upgradeHint,omitempty"`
}

// SchoolSeatGuardService 提供跨教师开通、教师 CSV 导入、学生加班与批量导入的统一席位与试用到期守卫。
type SchoolSeatGuardService struct {
	store SeatPlanStore
	now   func() time.Time
	locks sync.Map // map[schoolID]*sync.Mutex，防止同校并发批量导入超卖
}

func NewSchoolSeatGuardService(store SeatPlanStore) *SchoolSeatGuardService {
	return &SchoolSeatGuardService{
		store: store,
		now:   func() time.Time { return time.Now().UTC() },
	}
}

func (s *SchoolSeatGuardService) SetClock(fn func() time.Time) {
	if s != nil && fn != nil {
		s.now = fn
	}
}

func (s *SchoolSeatGuardService) schoolMutex(schoolID string) *sync.Mutex {
	sid := strings.TrimSpace(schoolID)
	mu, _ := s.locks.LoadOrStore(sid, &sync.Mutex{})
	return mu.(*sync.Mutex)
}

func (s *SchoolSeatGuardService) loadEffectivePlan(ctx context.Context, schoolID string) (repository.SchoolPlan, error) {
	plan := DefaultSchoolPlan(schoolID)
	if s == nil || s.store == nil {
		return plan, nil
	}
	stored, err := s.store.GetSchoolPlan(ctx, schoolID)
	if err != nil {
		return plan, err
	}
	if stored != nil {
		plan = *stored
	}
	return plan, nil
}

func isPlanExpiredOrSuspended(plan repository.SchoolPlan, now time.Time) (bool, string) {
	status := strings.TrimSpace(plan.Status)
	if status == "expired" {
		return true, "当前学校套餐已过期，请前往「套餐与账单中心」续费或升级套餐后再新增师生席位。"
	}
	if status == "suspended" {
		return true, "当前学校套餐已暂停，请前往「套餐与账单中心」恢复或续费套餐后再新增师生席位。"
	}
	if status == "trialing" && plan.TrialEndsAt != nil && strings.TrimSpace(*plan.TrialEndsAt) != "" {
		if t, err := time.Parse(time.RFC3339, strings.TrimSpace(*plan.TrialEndsAt)); err == nil {
			if !t.After(now) {
				return true, "当前学校试用期已截止，存量师生可继续正常登录教学；如需新增师生账号，请前往「套餐与账单中心」升级正式套餐。"
			}
		}
	}
	if status == "active" && plan.CurrentPeriodEnd != nil && strings.TrimSpace(*plan.CurrentPeriodEnd) != "" {
		if t, err := time.Parse(time.RFC3339, strings.TrimSpace(*plan.CurrentPeriodEnd)); err == nil {
			if !t.After(now) {
				return true, "当前学校付费周期已到期，请前往「套餐与账单中心」续费后再新增师生席位。"
			}
		}
	}
	return false, ""
}

// PreviewSeatCapacity 返回指定学校新增 requestedNewSeats 个席位后的容量预览（不阻断，供 dryRun 使用）。
func (s *SchoolSeatGuardService) PreviewSeatCapacity(ctx context.Context, schoolID string, requestedNewSeats int) (*SeatCapacityPreview, error) {
	if s == nil || s.store == nil || strings.TrimSpace(schoolID) == "" {
		return nil, nil
	}
	if requestedNewSeats < 0 {
		requestedNewSeats = 0
	}
	sid := strings.TrimSpace(schoolID)
	plan, err := s.loadEffectivePlan(ctx, sid)
	if err != nil {
		return nil, err
	}
	activeSeats, err := s.store.CountSchoolActiveSeats(ctx, sid)
	if err != nil {
		return nil, err
	}

	now := s.now().UTC()
	expired, expiredHint := isPlanExpiredOrSuspended(plan, now)
	maxSeats := max(plan.MaxSeats, 1)
	remaining := max(int64(maxSeats)-activeSeats, 0)
	deficit := int64(0)
	if activeSeats+int64(requestedNewSeats) > int64(maxSeats) {
		deficit = activeSeats + int64(requestedNewSeats) - int64(maxSeats)
	}
	utilPct := int((activeSeats * 100) / int64(maxSeats))
	if utilPct > 100 {
		utilPct = 100
	}
	projectedPct := int(((activeSeats + int64(requestedNewSeats)) * 100) / int64(maxSeats))
	nearLimit := utilPct >= 85 || projectedPct >= 85

	preview := &SeatCapacityPreview{
		PlanCode:       plan.PlanCode,
		PlanName:       plan.PlanName,
		PlanStatus:     plan.Status,
		ActiveSeats:    activeSeats,
		MaxSeats:       maxSeats,
		RemainingSeats: remaining,
		RequestedSeats: requestedNewSeats,
		DeficitSeats:   deficit,
		UtilizationPct: utilPct,
		NearLimitWarn:  nearLimit,
		WouldExceed:    deficit > 0,
		PlanExpired:    expired,
		TrialEndsAt:    plan.TrialEndsAt,
	}
	if expired {
		preview.UpgradeHint = expiredHint
	} else if deficit > 0 {
		preview.UpgradeHint = fmt.Sprintf(
			"当前活跃席位 %d/%d（剩余 %d），本次需新增 %d 人，超出 %d 个席位，请前往「套餐与账单中心」增购席位。",
			activeSeats, maxSeats, remaining, requestedNewSeats, deficit,
		)
	} else if nearLimit {
		preview.UpgradeHint = fmt.Sprintf(
			"学校活跃席位占用率已达 %d%%（%d/%d），建议提前在「套餐与账单中心」规划席位扩容。",
			max(utilPct, min(projectedPct, 100)), activeSeats, maxSeats,
		)
	}
	return preview, nil
}

// CheckSeatAvailability 校验学校套餐有效期与席位上限，超限或到期时返回结构化 AppError。
func (s *SchoolSeatGuardService) CheckSeatAvailability(ctx context.Context, schoolID string, requestedNewSeats int) error {
	if s == nil || s.store == nil || strings.TrimSpace(schoolID) == "" {
		return nil
	}
	preview, err := s.PreviewSeatCapacity(ctx, schoolID, requestedNewSeats)
	if err != nil {
		return err
	}
	if preview == nil {
		return nil
	}
	if preview.PlanExpired {
		details := map[string]any{
			"planCode":       preview.PlanCode,
			"planName":       preview.PlanName,
			"planStatus":     preview.PlanStatus,
			"activeSeats":    preview.ActiveSeats,
			"maxSeats":       preview.MaxSeats,
			"remainingSeats": preview.RemainingSeats,
			"requestedSeats": preview.RequestedSeats,
			"upgradeHint":    preview.UpgradeHint,
			"upgradeRoute":   "/settings/billing",
		}
		if preview.TrialEndsAt != nil {
			details["trialEndsAt"] = *preview.TrialEndsAt
		}
		return apierror.WithDetails(http.StatusForbidden, "PLAN_EXPIRED", preview.UpgradeHint, details)
	}
	if requestedNewSeats > 0 && preview.WouldExceed {
		details := map[string]any{
			"planCode":       preview.PlanCode,
			"planName":       preview.PlanName,
			"planStatus":     preview.PlanStatus,
			"activeSeats":    preview.ActiveSeats,
			"maxSeats":       preview.MaxSeats,
			"remainingSeats": preview.RemainingSeats,
			"requestedSeats": preview.RequestedSeats,
			"deficitSeats":   preview.DeficitSeats,
			"utilizationPct": preview.UtilizationPct,
			"upgradeHint":    preview.UpgradeHint,
			"upgradeRoute":   "/settings/billing",
		}
		return apierror.WithDetails(http.StatusConflict, "SEAT_LIMIT_EXCEEDED", preview.UpgradeHint, details)
	}
	return nil
}

// WithSchoolSeatLock 在学校级互斥锁保护下执行席位预检与写入，防止并发批量导入导致席位超卖。
func (s *SchoolSeatGuardService) WithSchoolSeatLock(
	ctx context.Context,
	schoolID string,
	requestedNewSeats int,
	fn func() error,
) error {
	if s == nil || s.store == nil || strings.TrimSpace(schoolID) == "" {
		return fn()
	}
	mu := s.schoolMutex(schoolID)
	mu.Lock()
	defer mu.Unlock()

	if err := s.CheckSeatAvailability(ctx, schoolID, requestedNewSeats); err != nil {
		return err
	}
	return fn()
}
