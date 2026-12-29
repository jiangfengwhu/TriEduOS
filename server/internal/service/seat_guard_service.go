package service

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

const defaultSeatLockTimeout = 4 * time.Second

// SeatPlanStore 仅需读取学校套餐与统计活跃席位，兼容 AIRepository 与单测桩。
type SeatPlanStore interface {
	GetSchoolPlan(ctx context.Context, schoolID string) (*repository.SchoolPlan, error)
	CountSchoolActiveSeats(ctx context.Context, schoolID string) (int64, error)
}

// TransactionalSeatPlanStore 为支持 PostgreSQL 事务级咨询锁的存储提供可选扩展接口。
// 生产环境由 *repository.AIRepository 实现；无连接池的内存单测桩仅需实现 SeatPlanStore。
type TransactionalSeatPlanStore interface {
	SeatPlanStore
	Pool() *pgxpool.Pool
	GetSchoolPlanTx(ctx context.Context, tx pgx.Tx, schoolID string) (*repository.SchoolPlan, error)
	CountSchoolActiveSeatsTx(ctx context.Context, tx pgx.Tx, schoolID string) (int64, error)
}

var _ TransactionalSeatPlanStore = (*repository.AIRepository)(nil)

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

type fallbackLockEntry struct {
	ch      chan struct{}
	waiters int
}

// SchoolSeatGuardService 提供跨教师开通、教师 CSV 导入、学生加班与批量导入的统一席位与试用到期守卫。
// 生产环境基于 PostgreSQL 事务级咨询锁（pg_advisory_xact_lock）实现跨副本互斥，
// 在无连接池的内存单测桩场景下回退为可响应 ctx.Done() 与超时的内存通道锁。
type SchoolSeatGuardService struct {
	store       SeatPlanStore
	now         func() time.Time
	lockTimeout time.Duration

	// 仅在无连接池的内存测试桩回退模式下使用的按学校引用计数通道锁。
	fallbackMu    sync.Mutex
	fallbackLocks map[string]*fallbackLockEntry
}

func NewSchoolSeatGuardService(store SeatPlanStore) *SchoolSeatGuardService {
	return &SchoolSeatGuardService{
		store:       store,
		now:         func() time.Time { return time.Now().UTC() },
		lockTimeout: defaultSeatLockTimeout,
	}
}

func (s *SchoolSeatGuardService) SetClock(fn func() time.Time) {
	if s != nil && fn != nil {
		s.now = fn
	}
}

func (s *SchoolSeatGuardService) SetLockTimeout(d time.Duration) {
	if s != nil && d > 0 {
		s.lockTimeout = d
	}
}

func (s *SchoolSeatGuardService) effectiveLockTimeout() time.Duration {
	if s != nil && s.lockTimeout > 0 {
		return s.lockTimeout
	}
	return defaultSeatLockTimeout
}

func seatLockTimeoutError() error {
	return apierror.WithDetails(
		http.StatusServiceUnavailable,
		"SEAT_LOCK_TIMEOUT",
		"当前学校席位变更繁忙，请稍后重试。",
		map[string]any{
			"retryable": true,
		},
	)
}

func mapSeatLockExecError(ctx context.Context, err error) error {
	if err == nil {
		return nil
	}
	if ctxErr := ctx.Err(); ctxErr != nil {
		return ctxErr
	}
	if errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
		return err
	}
	if pgErr, ok := errors.AsType[*pgconn.PgError](err); ok && pgErr.Code == "55P03" {
		return seatLockTimeoutError()
	}
	return err
}

func (s *SchoolSeatGuardService) acquireFallbackLock(ctx context.Context, schoolID string) (func(), error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	sid := strings.TrimSpace(schoolID)

	s.fallbackMu.Lock()
	if s.fallbackLocks == nil {
		s.fallbackLocks = make(map[string]*fallbackLockEntry)
	}
	entry, ok := s.fallbackLocks[sid]
	if !ok {
		entry = &fallbackLockEntry{ch: make(chan struct{}, 1)}
		s.fallbackLocks[sid] = entry
	}
	entry.waiters++
	s.fallbackMu.Unlock()

	releaseWaiter := func() {
		s.fallbackMu.Lock()
		entry.waiters--
		if entry.waiters <= 0 && s.fallbackLocks[sid] == entry {
			delete(s.fallbackLocks, sid)
		}
		s.fallbackMu.Unlock()
	}

	timer := time.NewTimer(s.effectiveLockTimeout())
	defer timer.Stop()

	select {
	case entry.ch <- struct{}{}:
		var once sync.Once
		return func() {
			once.Do(func() {
				<-entry.ch
				releaseWaiter()
			})
		}, nil
	case <-ctx.Done():
		releaseWaiter()
		return nil, ctx.Err()
	case <-timer.C:
		releaseWaiter()
		return nil, seatLockTimeoutError()
	}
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

func (s *SchoolSeatGuardService) loadEffectivePlanTx(
	ctx context.Context,
	txStore TransactionalSeatPlanStore,
	tx pgx.Tx,
	schoolID string,
) (repository.SchoolPlan, error) {
	plan := DefaultSchoolPlan(schoolID)
	if txStore == nil {
		return plan, nil
	}
	stored, err := txStore.GetSchoolPlanTx(ctx, tx, schoolID)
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

func (s *SchoolSeatGuardService) buildSeatCapacityPreview(
	plan repository.SchoolPlan,
	activeSeats int64,
	requestedNewSeats int,
) *SeatCapacityPreview {
	if requestedNewSeats < 0 {
		requestedNewSeats = 0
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
	return preview
}

func validateSeatCapacityPreview(preview *SeatCapacityPreview, requestedNewSeats int) error {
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
	return s.buildSeatCapacityPreview(plan, activeSeats, requestedNewSeats), nil
}

// CheckPlanActive 无锁校验学校套餐是否处于有效状态（未过期、未暂停），
// 适用于不新增 users 席位的写入路径（如已注册学生邀请码加班、存量学生批量入班等）。
func (s *SchoolSeatGuardService) CheckPlanActive(ctx context.Context, schoolID string) error {
	if s == nil || s.store == nil || strings.TrimSpace(schoolID) == "" {
		return nil
	}
	sid := strings.TrimSpace(schoolID)
	plan, err := s.loadEffectivePlan(ctx, sid)
	if err != nil {
		return err
	}
	expired, _ := isPlanExpiredOrSuspended(plan, s.now().UTC())
	if !expired {
		return nil
	}
	activeSeats, _ := s.store.CountSchoolActiveSeats(ctx, sid)
	preview := s.buildSeatCapacityPreview(plan, activeSeats, 0)
	return validateSeatCapacityPreview(preview, 0)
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
	return validateSeatCapacityPreview(preview, requestedNewSeats)
}

// WithSchoolSeatLockTx 在 PostgreSQL 事务级咨询锁（pg_advisory_xact_lock）保护的同一事务内
// 完成学校套餐核验、活跃席位统计与新增用户写入，防止多副本并发超卖；
// 在无连接池的内存测试桩下自动回退为可响应 ctx.Done() 与超时的内存通道锁（传入 tx=nil）。
func (s *SchoolSeatGuardService) WithSchoolSeatLockTx(
	ctx context.Context,
	schoolID string,
	requestedNewSeats int,
	fn func(tx pgx.Tx) error,
) error {
	if s == nil || s.store == nil || strings.TrimSpace(schoolID) == "" {
		return fn(nil)
	}
	sid := strings.TrimSpace(schoolID)

	if txStore, ok := s.store.(TransactionalSeatPlanStore); ok && txStore.Pool() != nil {
		lockTimeoutMs := max(s.effectiveLockTimeout().Milliseconds(), int64(1))
		lockKey := "school_seat:" + sid
		return repository.WithTx(ctx, txStore.Pool(), func(tx pgx.Tx) error {
			if _, err := tx.Exec(ctx, fmt.Sprintf("SET LOCAL lock_timeout = '%dms'", lockTimeoutMs)); err != nil {
				return mapSeatLockExecError(ctx, err)
			}
			if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtext($1))`, lockKey); err != nil {
				return mapSeatLockExecError(ctx, err)
			}
			plan, err := s.loadEffectivePlanTx(ctx, txStore, tx, sid)
			if err != nil {
				return err
			}
			activeSeats, err := txStore.CountSchoolActiveSeatsTx(ctx, tx, sid)
			if err != nil {
				return err
			}
			preview := s.buildSeatCapacityPreview(plan, activeSeats, requestedNewSeats)
			if err := validateSeatCapacityPreview(preview, requestedNewSeats); err != nil {
				return err
			}
			return fn(tx)
		})
	}

	unlock, err := s.acquireFallbackLock(ctx, sid)
	if err != nil {
		return err
	}
	defer unlock()

	if err := s.CheckSeatAvailability(ctx, sid, requestedNewSeats); err != nil {
		return err
	}
	return fn(nil)
}

// WithSchoolSeatLock 在学校级席位锁保护下执行席位预检与写入，兼容不感知 pgx.Tx 的调用方与单测。
func (s *SchoolSeatGuardService) WithSchoolSeatLock(
	ctx context.Context,
	schoolID string,
	requestedNewSeats int,
	fn func() error,
) error {
	return s.WithSchoolSeatLockTx(ctx, schoolID, requestedNewSeats, func(_ pgx.Tx) error {
		return fn()
	})
}
