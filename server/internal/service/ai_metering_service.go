package service

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/observability"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

const (
	defaultMeteringQueueSize         = 512
	defaultMeteringWriteTimeout      = 3 * time.Second
	defaultMeteringErrorReportWindow = 30 * time.Second
)

type queuedUsageEvent struct {
	event     ai.UsageEvent
	requestID string
}

// AIMeteringService provides non-blocking async persistence for ai.UsageEvent records,
// school-isolated admin cost analytics, and school/role quota policy management.
type AIMeteringService struct {
	store     repository.AIMeteringStore
	planStore repository.SchoolPlanQuotaStore
	auditSvc  *AuditService
	now       func() time.Time

	queue   chan queuedUsageEvent
	flushCh chan chan struct{}
	stopCh  chan struct{}
	doneCh  chan struct{}
	closeMu sync.Mutex
	closed  bool

	cbMu                     sync.RWMutex
	onQuotaPolicyChanged     func(schoolID string)
	onPlatformTokensRecorded func(schoolID, role string, date time.Time, delta int64)
	onDailyUsageInvalidate   func(schoolID string)
	onTPMUsageRecorded       func(schoolID, userID string, tokens int64, ts time.Time)
	onFamilyPackDeduct       func(ctx context.Context, ev ai.UsageEvent, requestID string) error
	onFamilyPackRelease      func(ctx context.Context, reservationID string) error

	recorderMu    sync.RWMutex
	errorRecorder observability.ErrorRecorder

	droppedCount       atomic.Int64
	persistFailedCount atomic.Int64

	errorReportMu     sync.Mutex
	errorReportLast   map[string]time.Time
	errorReportWindow time.Duration
}

// DroppedCount returns the cumulative number of AI usage events dropped due to a full queue.
func (s *AIMeteringService) DroppedCount() int64 {
	if s == nil {
		return 0
	}
	return s.droppedCount.Load()
}

// PersistFailedCount returns the cumulative number of AI usage events that failed to persist.
func (s *AIMeteringService) PersistFailedCount() int64 {
	if s == nil {
		return 0
	}
	return s.persistFailedCount.Load()
}

func (s *AIMeteringService) shouldReportMeteringError(kind string) bool {
	if s == nil {
		return false
	}
	nowFn := s.now
	if nowFn == nil {
		nowFn = func() time.Time { return time.Now().UTC() }
	}
	now := nowFn()
	window := s.errorReportWindow
	if window <= 0 {
		window = defaultMeteringErrorReportWindow
	}

	s.errorReportMu.Lock()
	defer s.errorReportMu.Unlock()
	if s.errorReportLast == nil {
		s.errorReportLast = make(map[string]time.Time)
	}
	if last, ok := s.errorReportLast[kind]; ok && now.Sub(last) < window {
		return false
	}
	s.errorReportLast[kind] = now
	return true
}

// SetErrorRecorder attaches an optional observability.ErrorRecorder for background
// worker panic persistence.
func (s *AIMeteringService) SetErrorRecorder(recorder observability.ErrorRecorder) {
	if s == nil {
		return
	}
	s.recorderMu.Lock()
	s.errorRecorder = recorder
	s.recorderMu.Unlock()
}

func (s *AIMeteringService) getErrorRecorder() observability.ErrorRecorder {
	if s != nil {
		s.recorderMu.RLock()
		rec := s.errorRecorder
		s.recorderMu.RUnlock()
		if rec != nil {
			return rec
		}
	}
	return observability.DefaultErrorRecorder()
}

// SetPlanStore 注入学校套餐与配额扩容申请存储。
func (s *AIMeteringService) SetPlanStore(store repository.SchoolPlanQuotaStore) {
	if s == nil {
		return
	}
	s.planStore = store
}

// SetAuditService attaches an optional AuditService for recording quota policy changes.
func (s *AIMeteringService) SetAuditService(auditSvc *AuditService) {
	if s == nil {
		return
	}
	s.auditSvc = auditSvc
}

func quotaPolicyAuditSnapshot(policy *repository.AIQuotaPolicy) map[string]any {
	if policy == nil {
		return map[string]any{
			"configured": false,
		}
	}
	return map[string]any{
		"configured":    true,
		"role":          policy.Role,
		"dailyLimit":    policy.DailyTokenLimit,
		"rpmLimit":      policy.RPMLimit,
		"maxConcurrent": policy.MaxConcurrent,
		"enabled":       policy.Enabled,
	}
}

func (s *AIMeteringService) findQuotaPolicyBefore(ctx context.Context, schoolID, role string) *repository.AIQuotaPolicy {
	if s == nil || s.store == nil {
		return nil
	}
	policies, err := s.store.ListQuotaPolicies(ctx, schoolID)
	if err != nil {
		return nil
	}
	for i := range policies {
		if policies[i].Role == role {
			cp := policies[i]
			return &cp
		}
	}
	return nil
}

// SetGovernanceCallbacks wires real-time cache invalidation and incremental token callbacks
// from AIMeteringService to AIGovernor so policy edits and token usage take effect immediately.
func (s *AIMeteringService) SetGovernanceCallbacks(
	onPolicyChanged func(schoolID string),
	onPlatformTokens func(schoolID, role string, date time.Time, delta int64),
	onDailyUsageInvalidate func(schoolID string),
) {
	if s == nil {
		return
	}
	s.cbMu.Lock()
	s.onQuotaPolicyChanged = onPolicyChanged
	s.onPlatformTokensRecorded = onPlatformTokens
	s.onDailyUsageInvalidate = onDailyUsageInvalidate
	s.cbMu.Unlock()
}

// SetTPMUsageCallback 注册真实模型调用完成后的滑动窗口 TPM 计数回调。
func (s *AIMeteringService) SetTPMUsageCallback(fn func(schoolID, userID string, tokens int64, ts time.Time)) {
	if s == nil {
		return
	}
	s.cbMu.Lock()
	s.onTPMUsageRecorded = fn
	s.cbMu.Unlock()
}

// SetFamilyPackDeductCallback 注册家庭 AI 加量包超额放行后的真实 Token 扣减回调。
func (s *AIMeteringService) SetFamilyPackDeductCallback(fn func(ctx context.Context, ev ai.UsageEvent, requestID string) error) {
	if s == nil {
		return
	}
	s.cbMu.Lock()
	s.onFamilyPackDeduct = fn
	s.cbMu.Unlock()
}

// SetFamilyPackReleaseCallback 注册非平台通道或 0 Token 场景下的家庭 AI 加量包预占释放回调。
func (s *AIMeteringService) SetFamilyPackReleaseCallback(fn func(ctx context.Context, reservationID string) error) {
	if s == nil {
		return
	}
	s.cbMu.Lock()
	s.onFamilyPackRelease = fn
	s.cbMu.Unlock()
}

func (s *AIMeteringService) notifyTPMUsage(ev ai.UsageEvent) {
	if s == nil || ev.TotalTokens <= 0 || ev.KeySource == ai.KeySourceMock {
		return
	}
	s.cbMu.RLock()
	fn := s.onTPMUsageRecorded
	s.cbMu.RUnlock()
	if fn != nil {
		ts := ev.CreatedAt
		if ts.IsZero() {
			ts = s.now()
		}
		fn(ev.SchoolID, ev.UserID, int64(ev.TotalTokens), ts)
	}
}

func (s *AIMeteringService) notifyPolicyChanged(schoolID string) {
	if s == nil || strings.TrimSpace(schoolID) == "" {
		return
	}
	s.cbMu.RLock()
	fn := s.onQuotaPolicyChanged
	s.cbMu.RUnlock()
	if fn != nil {
		fn(schoolID)
	}
}

func (s *AIMeteringService) notifyPlatformTokens(ev ai.UsageEvent) {
	if s == nil || ev.KeySource != ai.KeySourcePlatform || ev.TotalTokens <= 0 || strings.TrimSpace(ev.SchoolID) == "" {
		return
	}
	s.cbMu.RLock()
	fn := s.onPlatformTokensRecorded
	s.cbMu.RUnlock()
	if fn != nil {
		ts := ev.CreatedAt
		if ts.IsZero() {
			ts = s.now()
		}
		fn(ev.SchoolID, ev.Role, ts, int64(ev.TotalTokens))
	}
}

func (s *AIMeteringService) notifyDailyUsageInvalidate(schoolID string) {
	if s == nil || strings.TrimSpace(schoolID) == "" {
		return
	}
	s.cbMu.RLock()
	fn := s.onDailyUsageInvalidate
	s.cbMu.RUnlock()
	if fn != nil {
		fn(schoolID)
	}
}

func NewAIMeteringService(store repository.AIMeteringStore) *AIMeteringService {
	var planStore repository.SchoolPlanQuotaStore
	if ps, ok := store.(repository.SchoolPlanQuotaStore); ok {
		planStore = ps
	}
	svc := &AIMeteringService{
		store:     store,
		planStore: planStore,
		now:       func() time.Time { return time.Now().UTC() },
		queue:     make(chan queuedUsageEvent, defaultMeteringQueueSize),
		flushCh:   make(chan chan struct{}),
		stopCh:    make(chan struct{}),
		doneCh:    make(chan struct{}),
	}
	observability.SafeGo(context.Background(), "ai_metering_worker", observability.ErrorRecorderFunc(func(ctx context.Context, rec observability.ServerErrorRecord) {
		if r := svc.getErrorRecorder(); r != nil {
			r.RecordBackendError(ctx, rec)
		}
	}), svc.worker)
	return svc
}

func (s *AIMeteringService) drainQueue() {
	for {
		select {
		case ev := <-s.queue:
			s.persistEvent(ev)
		default:
			return
		}
	}
}

func (s *AIMeteringService) worker() {
	defer close(s.doneCh)
	for {
		select {
		case ev, ok := <-s.queue:
			if !ok {
				return
			}
			s.persistEvent(ev)
		case ack := <-s.flushCh:
			s.drainQueue()
			close(ack)
		case <-s.stopCh:
			s.drainQueue()
			return
		}
	}
}

func (s *AIMeteringService) persistEvent(item queuedUsageEvent) {
	if s == nil || s.store == nil {
		return
	}
	ev := item.event
	ctx, cancel := context.WithTimeout(context.Background(), defaultMeteringWriteTimeout)
	defer cancel()
	ctx = observability.WithRequestID(ctx, item.requestID)
	if err := s.store.RecordUsageEvent(ctx, ev); err != nil {
		failedTotal := s.persistFailedCount.Add(1)
		slog.WarnContext(ctx, "ai_metering_persist_failed",
			slog.String("school_id", ev.SchoolID),
			slog.String("endpoint", ev.Endpoint),
			slog.String("provider", string(ev.Provider)),
			slog.Int64("persist_failed_count", failedTotal),
			slog.String("error", err.Error()),
		)
		if s.shouldReportMeteringError("persist_failed") {
			if rec := s.getErrorRecorder(); rec != nil {
				rec.RecordBackendError(ctx, observability.ServerErrorRecord{
					SchoolID:       ev.SchoolID,
					RequestID:      item.requestID,
					ErrorType:      "AIMeteringPersistFailed",
					Message:        observability.RedactString(err.Error(), observability.DefaultMaxMsgBytes),
					Route:          "background/ai_metering",
					Role:           "system",
					ReleaseVersion: observability.CurrentReleaseVersion(),
					Metadata: map[string]any{
						"endpoint":             ev.Endpoint,
						"provider":             string(ev.Provider),
						"persist_failed_count": failedTotal,
					},
				})
			}
		}
		if ev.KeySource == ai.KeySourcePlatform && ev.TotalTokens > 0 {
			s.notifyDailyUsageInvalidate(ev.SchoolID)
		}
	}

	if ev.FamilyPackBilled && ev.KeySource == ai.KeySourcePlatform && ev.TotalTokens > 0 {
		s.cbMu.RLock()
		deductFn := s.onFamilyPackDeduct
		s.cbMu.RUnlock()
		if deductFn != nil {
			if err := deductFn(ctx, ev, item.requestID); err != nil {
				slog.WarnContext(ctx, "ai_family_pack_deduct_failed",
					slog.String("school_id", ev.SchoolID),
					slog.String("user_id", ev.UserID),
					slog.String("role", ev.Role),
					slog.String("endpoint", ev.Endpoint),
					slog.String("request_id", item.requestID),
					slog.Int("total_tokens", ev.TotalTokens),
					slog.String("error", err.Error()),
				)
				if s.shouldReportMeteringError("family_pack_deduct_failed") {
					if rec := s.getErrorRecorder(); rec != nil {
						rec.RecordBackendError(ctx, observability.ServerErrorRecord{
							SchoolID:       ev.SchoolID,
							RequestID:      item.requestID,
							ErrorType:      "FamilyPackDeductFailed",
							Message:        observability.RedactString(err.Error(), observability.DefaultMaxMsgBytes),
							Route:          "background/ai_metering",
							Role:           "system",
							ReleaseVersion: observability.CurrentReleaseVersion(),
							Metadata: map[string]any{
								"user_id":      ev.UserID,
								"user_role":    ev.Role,
								"endpoint":     ev.Endpoint,
								"total_tokens": ev.TotalTokens,
							},
						})
					}
				}
			}
		}
	} else if resID := strings.TrimSpace(ev.FamilyPackReservationID); resID != "" {
		s.cbMu.RLock()
		releaseFn := s.onFamilyPackRelease
		s.cbMu.RUnlock()
		if releaseFn != nil {
			_ = releaseFn(ctx, resID)
		}
	}
}

// UsageHook returns an ai.UsageHook suitable for ai.Registry.SetUsageHook.
// It enqueues events asynchronously without ever blocking or failing the main AI response.
func (s *AIMeteringService) UsageHook() ai.UsageHook {
	return func(ctx context.Context, ev ai.UsageEvent) {
		if s == nil || s.store == nil {
			return
		}
		s.closeMu.Lock()
		closed := s.closed
		s.closeMu.Unlock()
		if closed {
			return
		}
		item := queuedUsageEvent{
			event:     ev,
			requestID: observability.RequestIDFromContext(ctx),
		}
		select {
		case s.queue <- item:
			s.notifyPlatformTokens(ev)
			s.notifyTPMUsage(ev)
		default:
			droppedTotal := s.droppedCount.Add(1)
			slog.WarnContext(ctx, "ai_metering_queue_full_dropped",
				slog.String("school_id", ev.SchoolID),
				slog.String("endpoint", ev.Endpoint),
				slog.String("provider", string(ev.Provider)),
				slog.Int64("dropped_count", droppedTotal),
			)
			if s.shouldReportMeteringError("queue_full") {
				if rec := s.getErrorRecorder(); rec != nil {
					rec.RecordBackendError(ctx, observability.ServerErrorRecord{
						SchoolID:       ev.SchoolID,
						RequestID:      item.requestID,
						ErrorType:      "AIMeteringQueueDropped",
						Message:        "AI metering queue full; usage event dropped",
						Route:          "background/ai_metering",
						Role:           "system",
						ReleaseVersion: observability.CurrentReleaseVersion(),
						Metadata: map[string]any{
							"endpoint":       ev.Endpoint,
							"provider":       string(ev.Provider),
							"dropped_count":  droppedTotal,
							"queue_capacity": cap(s.queue),
						},
					})
				}
			}
			if ev.KeySource == ai.KeySourcePlatform && ev.TotalTokens > 0 {
				s.notifyDailyUsageInvalidate(ev.SchoolID)
			}
		}
	}
}

// Flush waits until all currently queued metering events have been persisted,
// the worker exits, or ctx expires.
func (s *AIMeteringService) Flush(ctx context.Context) error {
	if s == nil || s.flushCh == nil {
		return nil
	}
	ack := make(chan struct{})
	select {
	case s.flushCh <- ack:
	case <-s.doneCh:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
	select {
	case <-ack:
		return nil
	case <-s.doneCh:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

// Shutdown drains queued metering events until ctx expires.
func (s *AIMeteringService) Shutdown(ctx context.Context) error {
	if s == nil {
		return nil
	}
	s.closeMu.Lock()
	if !s.closed {
		s.closed = true
		close(s.stopCh)
	}
	s.closeMu.Unlock()
	select {
	case <-s.doneCh:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

// Store exposes the underlying AIMeteringStore for quota governance middleware.
func (s *AIMeteringService) Store() repository.AIMeteringStore {
	if s == nil {
		return nil
	}
	return s.store
}

// ==================== Admin Analytics & Quota Policy APIs ====================

func validateAdminSchoolScope(admin *auth.AuthUser, requestedSchoolID string) (string, error) {
	if admin == nil || admin.Role != "admin" {
		return "", apierror.Forbidden("FORBIDDEN", "仅学校管理员可访问 AI 成本与配额管理接口")
	}
	adminSchoolID := strings.TrimSpace(admin.SchoolID)
	if adminSchoolID == "" {
		return "", apierror.Forbidden("FORBIDDEN", "管理员缺少所属学校范围，无法执行查询")
	}
	reqSchool := strings.TrimSpace(requestedSchoolID)
	if reqSchool != "" && reqSchool != adminSchoolID {
		return "", apierror.Forbidden("FORBIDDEN", "禁止跨校查询或修改其他学校的 AI 用量与配额策略")
	}
	return adminSchoolID, nil
}

func (s *AIMeteringService) QueryUsageReport(
	ctx context.Context,
	admin *auth.AuthUser,
	filter repository.AIUsageFilter,
) (*repository.AIUsageReport, error) {
	schoolID, err := validateAdminSchoolScope(admin, filter.SchoolID)
	if err != nil {
		return nil, err
	}
	if s == nil || s.store == nil {
		return nil, apierror.Internal("AI metering store is not configured")
	}
	if filter.From != nil && filter.To != nil && filter.From.After(*filter.To) {
		return nil, apierror.BadRequest("INVALID_TIME_RANGE", "开始时间不能晚于结束时间")
	}
	filter.SchoolID = schoolID
	return s.store.QueryUsageReport(ctx, filter)
}

type QuotaPoliciesResponse struct {
	SchoolID             string                     `json:"schoolId"`
	TodayPlatformTokens  int64                      `json:"todayPlatformTokens"`
	Policies             []repository.AIQuotaPolicy `json:"policies"`
}

func (s *AIMeteringService) ListQuotaPolicies(
	ctx context.Context,
	admin *auth.AuthUser,
	requestedSchoolID string,
) (*QuotaPoliciesResponse, error) {
	schoolID, err := validateAdminSchoolScope(admin, requestedSchoolID)
	if err != nil {
		return nil, err
	}
	if s == nil || s.store == nil {
		return nil, apierror.Internal("AI metering store is not configured")
	}
	policies, err := s.store.ListQuotaPolicies(ctx, schoolID)
	if err != nil {
		return nil, err
	}
	if policies == nil {
		policies = []repository.AIQuotaPolicy{}
	}
	todayTokens, err := s.store.GetDailyPlatformTokens(ctx, schoolID, "*", s.now())
	if err != nil {
		slog.WarnContext(ctx, "ai_quota_today_usage_lookup_failed", slog.String("school_id", schoolID), slog.String("error", err.Error()))
	}
	return &QuotaPoliciesResponse{
		SchoolID:            schoolID,
		TodayPlatformTokens: todayTokens,
		Policies:            policies,
	}, nil
}

type UpsertQuotaPolicyRequest struct {
	SchoolID        string `json:"schoolId,omitempty"`
	Role            string `json:"role"`
	DailyTokenLimit int64  `json:"dailyTokenLimit"`
	RPMLimit        int    `json:"rpmLimit"`
	MaxConcurrent   int    `json:"maxConcurrent"`
	Enabled         *bool  `json:"enabled,omitempty"`
}

func (s *AIMeteringService) UpsertQuotaPolicy(
	ctx context.Context,
	admin *auth.AuthUser,
	req UpsertQuotaPolicyRequest,
) (*repository.AIQuotaPolicy, error) {
	schoolID, err := validateAdminSchoolScope(admin, req.SchoolID)
	if err != nil {
		return nil, err
	}
	if s == nil || s.store == nil {
		return nil, apierror.Internal("AI metering store is not configured")
	}

	role := strings.TrimSpace(req.Role)
	if role == "" {
		role = "*"
	}
	switch role {
	case "*", "teacher", "student", "parent", "admin":
	default:
		return nil, apierror.BadRequest("INVALID_ROLE", "配额策略角色仅支持 *、teacher、student、parent、admin")
	}
	if req.DailyTokenLimit < 0 {
		return nil, apierror.BadRequest("INVALID_QUOTA", "每日 Token 配额上限不能为负数（0 表示不限制）")
	}
	rpmLimit := req.RPMLimit
	if rpmLimit == 0 {
		rpmLimit = 30
	}
	if rpmLimit < 1 || rpmLimit > 10000 {
		return nil, apierror.BadRequest("INVALID_QUOTA", "每分钟请求数（RPM）限制必须在 1 到 10000 之间")
	}
	maxConcurrent := req.MaxConcurrent
	if maxConcurrent == 0 {
		maxConcurrent = 4
	}
	if maxConcurrent < 1 || maxConcurrent > 500 {
		return nil, apierror.BadRequest("INVALID_QUOTA", "最大并发数必须在 1 到 500 之间")
	}
	enabled := true
	if req.Enabled != nil {
		enabled = *req.Enabled
	}

	var beforePolicy *repository.AIQuotaPolicy
	if s.auditSvc != nil {
		beforePolicy = s.findQuotaPolicyBefore(ctx, schoolID, role)
	}

	policy, err := s.store.UpsertQuotaPolicy(ctx, repository.UpsertAIQuotaPolicyInput{
		SchoolID:        schoolID,
		Role:            role,
		DailyTokenLimit: req.DailyTokenLimit,
		RPMLimit:        rpmLimit,
		MaxConcurrent:   maxConcurrent,
		Enabled:         enabled,
		UpdatedBy:       admin.ID,
	})
	if err != nil {
		return nil, err
	}
	s.notifyPolicyChanged(schoolID)
	if s.auditSvc != nil {
		if err := s.auditSvc.Record(ctx, AuditRecordInput{
			SchoolID:       schoolID,
			ActorID:        admin.ID,
			ActorRole:      admin.Role,
			Action:         "ai_quota.upsert",
			ResourceType:   "ai_quota_policy",
			ResourceID:     schoolID + ":" + role,
			BeforeSnapshot: quotaPolicyAuditSnapshot(beforePolicy),
			AfterSnapshot:  quotaPolicyAuditSnapshot(policy),
		}); err != nil {
			return nil, err
		}
	}
	return policy, nil
}

func (s *AIMeteringService) DeleteQuotaPolicy(
	ctx context.Context,
	admin *auth.AuthUser,
	requestedSchoolID, role string,
) error {
	schoolID, err := validateAdminSchoolScope(admin, requestedSchoolID)
	if err != nil {
		return err
	}
	if s == nil || s.store == nil {
		return apierror.Internal("AI metering store is not configured")
	}
	rl := strings.TrimSpace(role)
	switch rl {
	case "*", "teacher", "student", "parent", "admin":
	default:
		return apierror.BadRequest("INVALID_ROLE", "配额策略角色仅支持 *、teacher、student、parent、admin")
	}
	var beforePolicy *repository.AIQuotaPolicy
	if s.auditSvc != nil {
		beforePolicy = s.findQuotaPolicyBefore(ctx, schoolID, rl)
	}
	if err := s.store.DeleteQuotaPolicy(ctx, schoolID, rl); err != nil {
		return err
	}
	s.notifyPolicyChanged(schoolID)
	if s.auditSvc != nil {
		if err := s.auditSvc.Record(ctx, AuditRecordInput{
			SchoolID:       schoolID,
			ActorID:        admin.ID,
			ActorRole:      admin.Role,
			Action:         "ai_quota.delete",
			ResourceType:   "ai_quota_policy",
			ResourceID:     schoolID + ":" + rl,
			BeforeSnapshot: quotaPolicyAuditSnapshot(beforePolicy),
			AfterSnapshot: map[string]any{
				"deleted": true,
				"role":    rl,
			},
		}); err != nil {
			return err
		}
	}
	return nil
}

// ==================== 轻量学校套餐与成员扩容申请闭环 ====================

// SchoolPlanSummary 是向全校成员暴露的脱敏套餐摘要（用于 GET /api/ai/quota/me）。
type SchoolPlanSummary struct {
	PlanCode               string  `json:"planCode"`
	PlanName               string  `json:"planName"`
	Status                 string  `json:"status"`
	MaxSeats               int     `json:"maxSeats"`
	DefaultDailyTokenLimit int64   `json:"defaultDailyTokenLimit"`
	TrialEndsAt            *string `json:"trialEndsAt,omitempty"`
	IsDefault              bool    `json:"isDefault,omitempty"`
}

// SchoolPlanOverviewResponse 是管理员查看的本校套餐、席位与当日 AI 容量概览。
type SchoolPlanOverviewResponse struct {
	Plan                 repository.SchoolPlan `json:"plan"`
	ActiveSeats          int64                 `json:"activeSeats"`
	TodayPlatformTokens  int64                 `json:"todayPlatformTokens"`
	PendingRequestsCount int                   `json:"pendingRequestsCount"`
}

type UpsertSchoolPlanRequest struct {
	SchoolID               string  `json:"schoolId,omitempty"`
	PlanCode               string  `json:"planCode"`
	PlanName               string  `json:"planName,omitempty"`
	MaxSeats               int     `json:"maxSeats"`
	DefaultDailyTokenLimit int64   `json:"defaultDailyTokenLimit"`
	TrialEndsAt            *string `json:"trialEndsAt,omitempty"`
	Status                 string  `json:"status,omitempty"`
}

type SubmitQuotaExpansionRequestInput struct {
	TargetRole           string `json:"targetRole,omitempty"`
	RequestedExtraTokens int64  `json:"requestedExtraTokens,omitempty"`
	Reason               string `json:"reason,omitempty"`
}

type SubmitQuotaExpansionResponse struct {
	Request      repository.QuotaExpansionRequest `json:"request"`
	Deduplicated bool                             `json:"deduplicated"`
	NotifiedCount int                             `json:"notifiedCount"`
}

type ReviewQuotaExpansionRequestInput struct {
	SchoolID           string `json:"schoolId,omitempty"`
	Status             string `json:"status"` // "approved" | "rejected"
	ApplyQuotaUpdate   *bool  `json:"applyQuotaUpdate,omitempty"`
	NewDailyTokenLimit *int64 `json:"newDailyTokenLimit,omitempty"`
	ReviewerNote       string `json:"reviewerNote,omitempty"`
}

type ReviewQuotaExpansionResponse struct {
	Request       repository.QuotaExpansionRequest `json:"request"`
	UpdatedPolicy *repository.AIQuotaPolicy        `json:"updatedPolicy,omitempty"`
}

func defaultPlanSpec(planCode string) (name string, maxSeats int, dailyLimit int64, status string) {
	switch strings.TrimSpace(planCode) {
	case "free":
		return "校园免费版", 60, 150000, "active"
	case "campus_standard":
		return "智慧校园标准版", 600, 1500000, "active"
	case "campus_pro":
		return "智慧校园旗舰版", 2000, 5000000, "active"
	default:
		return "校园试用版", 200, 500000, "trialing"
	}
}

// DefaultSchoolPlan 为未显式配置 school_plans 的存量学校生成向后兼容的默认试用套餐视图。
func DefaultSchoolPlan(schoolID string) repository.SchoolPlan {
	name, seats, limit, status := defaultPlanSpec("trial")
	return repository.SchoolPlan{
		SchoolID:               strings.TrimSpace(schoolID),
		PlanCode:               "trial",
		PlanName:               name,
		MaxSeats:               seats,
		DefaultDailyTokenLimit: limit,
		Status:                 status,
		IsDefault:              true,
	}
}

func roleLabelZh(role string) string {
	switch strings.TrimSpace(role) {
	case "student":
		return "学生"
	case "parent":
		return "家长"
	case "teacher":
		return "教师"
	case "admin":
		return "管理员"
	default:
		return "全校"
	}
}

// GetMemberPlanAndPendingSummary 供 GET /api/ai/quota/me 附加当前学校套餐摘要及申请人当日待处理扩容申请。
func (s *AIMeteringService) GetMemberPlanAndPendingSummary(
	ctx context.Context,
	user *auth.AuthUser,
	now time.Time,
) (*SchoolPlanSummary, *repository.QuotaExpansionRequest) {
	if s == nil || user == nil || strings.TrimSpace(user.SchoolID) == "" {
		return nil, nil
	}
	schoolID := strings.TrimSpace(user.SchoolID)
	plan := DefaultSchoolPlan(schoolID)
	var pending *repository.QuotaExpansionRequest

	if s.planStore != nil {
		if stored, err := s.planStore.GetSchoolPlan(ctx, schoolID); err == nil && stored != nil {
			plan = *stored
		}
		if strings.TrimSpace(user.ID) != "" {
			if p, err := s.planStore.FindPendingQuotaExpansionRequestForDay(ctx, schoolID, user.ID, now); err == nil && p != nil {
				pending = p
			}
		}
	}

	summary := &SchoolPlanSummary{
		PlanCode:               plan.PlanCode,
		PlanName:               plan.PlanName,
		Status:                 plan.Status,
		MaxSeats:               plan.MaxSeats,
		DefaultDailyTokenLimit: plan.DefaultDailyTokenLimit,
		TrialEndsAt:            plan.TrialEndsAt,
		IsDefault:              plan.IsDefault,
	}
	return summary, pending
}

// GetSchoolPlanOverview 供学校管理员查询本校套餐、席位占用、当日平台 Token 消耗及待审批申请数。
func (s *AIMeteringService) GetSchoolPlanOverview(
	ctx context.Context,
	admin *auth.AuthUser,
	requestedSchoolID string,
) (*SchoolPlanOverviewResponse, error) {
	schoolID, err := validateAdminSchoolScope(admin, requestedSchoolID)
	if err != nil {
		return nil, err
	}
	if s == nil || s.store == nil {
		return nil, apierror.Internal("AI metering store is not configured")
	}

	plan := DefaultSchoolPlan(schoolID)
	var activeSeats int64
	var pendingCount int

	if s.planStore != nil {
		stored, err := s.planStore.GetSchoolPlan(ctx, schoolID)
		if err != nil {
			return nil, err
		}
		if stored != nil {
			plan = *stored
		}
		seats, err := s.planStore.CountSchoolActiveSeats(ctx, schoolID)
		if err != nil {
			slog.WarnContext(ctx, "ai_plan_active_seats_count_failed", slog.String("school_id", schoolID), slog.String("error", err.Error()))
		} else {
			activeSeats = seats
		}
		pendingList, err := s.planStore.ListSchoolQuotaExpansionRequests(ctx, schoolID, "pending", 200)
		if err != nil {
			slog.WarnContext(ctx, "ai_plan_pending_requests_count_failed", slog.String("school_id", schoolID), slog.String("error", err.Error()))
		} else {
			pendingCount = len(pendingList)
		}
	}

	todayTokens, err := s.store.GetDailyPlatformTokens(ctx, schoolID, "*", s.now())
	if err != nil {
		slog.WarnContext(ctx, "ai_plan_today_tokens_lookup_failed", slog.String("school_id", schoolID), slog.String("error", err.Error()))
	}

	return &SchoolPlanOverviewResponse{
		Plan:                 plan,
		ActiveSeats:          activeSeats,
		TodayPlatformTokens:  todayTokens,
		PendingRequestsCount: pendingCount,
	}, nil
}

func planTierRank(planCode string) int {
	switch strings.TrimSpace(planCode) {
	case "free":
		return 0
	case "trial":
		return 1
	case "campus_standard":
		return 2
	case "campus_pro":
		return 3
	default:
		return 0
	}
}

// UpsertSchoolPlan 仅允许学校管理员在已购套餐档位与席位上限内调整校内默认日配额，或主动降级至免费版；
// 禁止绕过结账流程直接提档、突破已购席位上限或私自激活已过期/暂停套餐。
func (s *AIMeteringService) UpsertSchoolPlan(
	ctx context.Context,
	admin *auth.AuthUser,
	req UpsertSchoolPlanRequest,
) (*repository.SchoolPlan, error) {
	schoolID, err := validateAdminSchoolScope(admin, req.SchoolID)
	if err != nil {
		return nil, err
	}
	if s == nil || s.planStore == nil {
		return nil, apierror.Internal("学校套餐存储未就绪")
	}

	currentPlan := DefaultSchoolPlan(schoolID)
	beforePlan, err := s.planStore.GetSchoolPlan(ctx, schoolID)
	if err != nil {
		return nil, err
	}
	if beforePlan != nil {
		currentPlan = *beforePlan
	}

	planCode := strings.TrimSpace(req.PlanCode)
	if planCode == "" {
		planCode = currentPlan.PlanCode
	}
	switch planCode {
	case "free", "trial", "campus_standard", "campus_pro":
	default:
		return nil, apierror.BadRequest("INVALID_PLAN_CODE", "套餐代码仅支持 free、trial、campus_standard、campus_pro")
	}

	// 严禁绕过结账提档或切换至付费档位
	if planTierRank(planCode) > planTierRank(currentPlan.PlanCode) {
		return nil, apierror.WithDetails(
			403,
			"PLAN_UPGRADE_REQUIRES_CHECKOUT",
			"升级至付费套餐或更高档位必须通过「套餐与账单中心」完成自助结账或对公采购流程，不能直接修改套餐档位。",
			map[string]any{
				"currentPlanCode":   currentPlan.PlanCode,
				"requestedPlanCode": planCode,
				"checkoutRequired":  true,
			},
		)
	}

	// 严禁在已过期或已暂停状态下通过直改接口恢复为生效中（仅允许主动降级至免费版）
	reqStatus := strings.TrimSpace(req.Status)
	if (currentPlan.Status == "expired" || currentPlan.Status == "suspended") && planCode != "free" {
		return nil, apierror.WithDetails(
			403,
			"PLAN_UPGRADE_REQUIRES_CHECKOUT",
			"当前学校套餐已过期或已暂停，请通过「套餐与账单中心」续费结账恢复服务，或选择降级至校园免费版。",
			map[string]any{
				"currentStatus":    currentPlan.Status,
				"checkoutRequired": true,
			},
		)
	}

	defName, defSeats, defLimit, defStatus := defaultPlanSpec(planCode)
	planName := strings.TrimSpace(req.PlanName)
	if planName == "" {
		if planCode == currentPlan.PlanCode && strings.TrimSpace(currentPlan.PlanName) != "" {
			planName = currentPlan.PlanName
		} else {
			planName = defName
		}
	}
	if len([]rune(planName)) > 64 {
		return nil, apierror.BadRequest("INVALID_PLAN", "套餐名称长度不能超过 64 个字符")
	}

	// 已购席位上限护栏：不能突破当前已购 maxSeats（降级到 free 时上限为 free 默认 60）
	allowedMaxSeats := currentPlan.MaxSeats
	if planCode == "free" {
		allowedMaxSeats = defSeats
	}
	maxSeats := req.MaxSeats
	if maxSeats == 0 {
		maxSeats = allowedMaxSeats
	}
	if maxSeats < 1 || maxSeats > 100000 {
		return nil, apierror.BadRequest("INVALID_PLAN", "最大席位数必须在 1 到 100000 之间")
	}
	if maxSeats > allowedMaxSeats {
		return nil, apierror.WithDetails(
			403,
			"PLAN_UPGRADE_REQUIRES_CHECKOUT",
			fmt.Sprintf("已购席位上限为 %d，超出部分请前往「套餐与账单中心」增购席位。", allowedMaxSeats),
			map[string]any{
				"currentMaxSeats":   allowedMaxSeats,
				"requestedMaxSeats": maxSeats,
				"checkoutRequired":  true,
			},
		)
	}

	dailyLimit := req.DefaultDailyTokenLimit
	if dailyLimit < 0 {
		return nil, apierror.BadRequest("INVALID_PLAN", "默认每日 Token 额度不能为负数")
	}
	if dailyLimit == 0 && req.MaxSeats == 0 {
		dailyLimit = defLimit
	}

	// 不允许管理员通过直改接口伪造状态或延长试用期
	status := currentPlan.Status
	if planCode == "free" {
		status = "active"
	} else if reqStatus != "" && reqStatus != currentPlan.Status {
		if reqStatus == "active" && currentPlan.Status != "active" {
			return nil, apierror.WithDetails(
				403,
				"PLAN_UPGRADE_REQUIRES_CHECKOUT",
				"不能直接将套餐状态修改为生效中，请通过账单结账或对公采购确认激活。",
				map[string]any{
					"currentStatus":    currentPlan.Status,
					"requestedStatus":  reqStatus,
					"checkoutRequired": true,
				},
			)
		}
		switch reqStatus {
		case "active", "trialing", "expired", "suspended":
			status = reqStatus
		default:
			return nil, apierror.BadRequest("INVALID_PLAN_STATUS", "套餐状态仅支持 active、trialing、expired、suspended")
		}
	}
	if status == "" {
		status = defStatus
	}

	var trialEndsAt *time.Time
	if currentPlan.TrialEndsAt != nil && strings.TrimSpace(*currentPlan.TrialEndsAt) != "" && planCode == "trial" {
		if t, parseErr := time.Parse(time.RFC3339, strings.TrimSpace(*currentPlan.TrialEndsAt)); parseErr == nil {
			u := t.UTC()
			trialEndsAt = &u
		}
	}

	updated, err := s.planStore.UpsertSchoolPlan(ctx, repository.UpsertSchoolPlanInput{
		SchoolID:               schoolID,
		PlanCode:               planCode,
		PlanName:               planName,
		MaxSeats:               maxSeats,
		DefaultDailyTokenLimit: dailyLimit,
		TrialEndsAt:            trialEndsAt,
		Status:                 status,
		BillingCycle:           currentPlan.BillingCycle,
		UnitPriceCents:         currentPlan.UnitPriceCents,
		Currency:               currentPlan.Currency,
		UpdatedBy:              admin.ID,
	})
	if err != nil {
		return nil, err
	}

	if s.auditSvc != nil {
		beforeSnap := map[string]any{"configured": false}
		if beforePlan != nil {
			beforeSnap = map[string]any{
				"configured":             true,
				"planCode":               beforePlan.PlanCode,
				"planName":               beforePlan.PlanName,
				"maxSeats":               beforePlan.MaxSeats,
				"defaultDailyTokenLimit": beforePlan.DefaultDailyTokenLimit,
				"status":                 beforePlan.Status,
			}
		}
		if err := s.auditSvc.Record(ctx, AuditRecordInput{
			SchoolID:       schoolID,
			ActorID:        admin.ID,
			ActorRole:      admin.Role,
			Action:         "ai_plan.upsert",
			ResourceType:   "school_plan",
			ResourceID:     schoolID,
			BeforeSnapshot: beforeSnap,
			AfterSnapshot: map[string]any{
				"configured":             true,
				"planCode":               updated.PlanCode,
				"planName":               updated.PlanName,
				"maxSeats":               updated.MaxSeats,
				"defaultDailyTokenLimit": updated.DefaultDailyTokenLimit,
				"status":                 updated.Status,
			},
		}); err != nil {
			return nil, err
		}
	}
	return updated, nil
}

// SubmitQuotaExpansionRequest 允许校内成员提交防刷幂等的 AI 配额扩容申请，并通知同校管理员。
func (s *AIMeteringService) SubmitQuotaExpansionRequest(
	ctx context.Context,
	user *auth.AuthUser,
	req SubmitQuotaExpansionRequestInput,
) (*SubmitQuotaExpansionResponse, error) {
	if user == nil || strings.TrimSpace(user.ID) == "" {
		return nil, apierror.Unauthorized("UNAUTHORIZED", "请先登录后再提交扩容申请")
	}
	schoolID := strings.TrimSpace(user.SchoolID)
	if schoolID == "" {
		return nil, apierror.Forbidden("FORBIDDEN", "当前账号未绑定所属学校，无法提交扩容申请")
	}
	if s == nil || s.planStore == nil {
		return nil, apierror.Internal("扩容申请存储未就绪")
	}

	now := s.now().UTC()
	if existing, err := s.planStore.FindPendingQuotaExpansionRequestForDay(ctx, schoolID, user.ID, now); err == nil && existing != nil {
		return &SubmitQuotaExpansionResponse{
			Request:       *existing,
			Deduplicated:  true,
			NotifiedCount: 0,
		}, nil
	}

	requesterRole := strings.TrimSpace(user.Role)
	switch requesterRole {
	case "teacher", "student", "parent", "admin":
	default:
		return nil, apierror.Forbidden("FORBIDDEN", "当前角色不支持提交 AI 扩容申请")
	}

	targetRole := strings.TrimSpace(req.TargetRole)
	if targetRole == "" {
		targetRole = requesterRole
	}
	// 非管理员仅可为自身角色或全校申请扩容
	if requesterRole != "admin" && targetRole != requesterRole && targetRole != "*" {
		targetRole = requesterRole
	}
	switch targetRole {
	case "*", "teacher", "student", "parent", "admin":
	default:
		return nil, apierror.BadRequest("INVALID_ROLE", "申请目标角色无效")
	}

	extraTokens := req.RequestedExtraTokens
	if extraTokens == 0 {
		extraTokens = 100000
	}
	if extraTokens < 1000 || extraTokens > 50000000 {
		return nil, apierror.BadRequest("INVALID_QUOTA", "期望新增额度必须在 1,000 到 50,000,000 Tokens 之间")
	}

	reason := strings.TrimSpace(req.Reason)
	if len([]rune(reason)) > 500 {
		return nil, apierror.BadRequest("INVALID_REASON", "申请说明不能超过 500 个字符")
	}
	if reason == "" {
		reason = fmt.Sprintf("%s角色今日平台 AI 额度紧张，申请临时扩容以保障正常学习与教学使用。", roleLabelZh(requesterRole))
	}

	var currentLimit int64
	if s.store != nil {
		if policy, err := s.store.GetEffectiveQuotaPolicy(ctx, schoolID, requesterRole); err == nil && policy != nil {
			currentLimit = policy.DailyTokenLimit
			if strings.TrimSpace(req.TargetRole) == "" && strings.TrimSpace(policy.Role) != "" {
				targetRole = strings.TrimSpace(policy.Role)
			}
		}
	}

	requesterName := strings.TrimSpace(user.DisplayName)
	if requesterName == "" {
		requesterName = strings.TrimSpace(user.Email)
	}
	if requesterName == "" {
		requesterName = user.ID
	}

	created, err := s.planStore.CreateQuotaExpansionRequest(ctx, repository.CreateQuotaExpansionRequestInput{
		SchoolID:             schoolID,
		RequesterID:          user.ID,
		RequesterName:        requesterName,
		RequesterRole:        requesterRole,
		TargetRole:           targetRole,
		CurrentDailyLimit:    currentLimit,
		RequestedExtraTokens: extraTokens,
		Reason:               reason,
		RequestDay:           now,
	})
	if err != nil {
		if errors.Is(err, repository.ErrPendingQuotaRequestExists) {
			if existing, findErr := s.planStore.FindPendingQuotaExpansionRequestForDay(ctx, schoolID, user.ID, now); findErr == nil && existing != nil {
				return &SubmitQuotaExpansionResponse{
					Request:       *existing,
					Deduplicated:  true,
					NotifiedCount: 0,
				}, nil
			}
		}
		return nil, err
	}

	// 通知同校管理员
	notifiedCount := 0
	adminIDs, adminErr := s.planStore.ListSchoolAdminUserIDs(ctx, schoolID)
	if adminErr == nil && len(adminIDs) > 0 {
		entityID := created.ID
		notifs := make([]repository.NotificationInput, 0, len(adminIDs))
		for _, adminID := range adminIDs {
			if adminID == user.ID {
				continue
			}
			notifs = append(notifs, repository.NotificationInput{
				SchoolID:       schoolID,
				UserID:         adminID,
				Role:           "admin",
				Category:       "agent",
				Severity:       "warning",
				Title:          fmt.Sprintf("成员申请 AI 配额扩容（%s）", roleLabelZh(requesterRole)),
				TitleEn:        fmt.Sprintf("AI Quota Expansion Request (%s)", requesterRole),
				Body:           fmt.Sprintf("%s（%s）申请增加 %d Tokens 每日额度：%s", requesterName, roleLabelZh(requesterRole), extraTokens, reason),
				BodyEn:         fmt.Sprintf("%s (%s) requested +%d daily tokens: %s", requesterName, requesterRole, extraTokens, reason),
				TargetView:     "system",
				TargetEntityID: &entityID,
			})
		}
		if len(notifs) > 0 {
			s.planStore.DispatchQuotaNotifications(ctx, notifs)
			notifiedCount = len(notifs)
		}
	}

	if s.auditSvc != nil {
		_ = s.auditSvc.Record(ctx, AuditRecordInput{
			SchoolID:     schoolID,
			ActorID:      user.ID,
			ActorRole:    requesterRole,
			Action:       "ai_quota_request.create",
			ResourceType: "quota_expansion_request",
			ResourceID:   created.ID,
			AfterSnapshot: map[string]any{
				"targetRole":           created.TargetRole,
				"currentDailyLimit":    created.CurrentDailyLimit,
				"requestedExtraTokens": created.RequestedExtraTokens,
				"notifiedAdmins":       notifiedCount,
			},
		})
	}

	return &SubmitQuotaExpansionResponse{
		Request:       *created,
		Deduplicated:  false,
		NotifiedCount: notifiedCount,
	}, nil
}

// ListMyQuotaExpansionRequests 查询当前用户提交的扩容申请历史（仅限本人同校记录）。
func (s *AIMeteringService) ListMyQuotaExpansionRequests(
	ctx context.Context,
	user *auth.AuthUser,
) ([]repository.QuotaExpansionRequest, error) {
	if user == nil || strings.TrimSpace(user.ID) == "" {
		return nil, apierror.Unauthorized("UNAUTHORIZED", "请先登录")
	}
	schoolID := strings.TrimSpace(user.SchoolID)
	if schoolID == "" {
		return []repository.QuotaExpansionRequest{}, nil
	}
	if s == nil || s.planStore == nil {
		return []repository.QuotaExpansionRequest{}, nil
	}
	items, err := s.planStore.ListMyQuotaExpansionRequests(ctx, schoolID, user.ID, 20)
	if err != nil {
		return nil, err
	}
	if items == nil {
		items = []repository.QuotaExpansionRequest{}
	}
	return items, nil
}

// ListSchoolQuotaExpansionRequests 供学校管理员查询本校扩容申请队列。
func (s *AIMeteringService) ListSchoolQuotaExpansionRequests(
	ctx context.Context,
	admin *auth.AuthUser,
	requestedSchoolID, status string,
) ([]repository.QuotaExpansionRequest, error) {
	schoolID, err := validateAdminSchoolScope(admin, requestedSchoolID)
	if err != nil {
		return nil, err
	}
	if s == nil || s.planStore == nil {
		return []repository.QuotaExpansionRequest{}, nil
	}
	st := strings.TrimSpace(status)
	switch st {
	case "", "all", "pending", "approved", "rejected":
	default:
		return nil, apierror.BadRequest("INVALID_STATUS", "申请状态仅支持 pending、approved、rejected 或 all")
	}
	items, err := s.planStore.ListSchoolQuotaExpansionRequests(ctx, schoolID, st, 100)
	if err != nil {
		return nil, err
	}
	if items == nil {
		items = []repository.QuotaExpansionRequest{}
	}
	return items, nil
}

// ReviewQuotaExpansionRequest 供学校管理员审批成员扩容申请；批准时自动更新 ai_quota_policies 并实时失效 AIGovernor 缓存。
func (s *AIMeteringService) ReviewQuotaExpansionRequest(
	ctx context.Context,
	admin *auth.AuthUser,
	requestID string,
	req ReviewQuotaExpansionRequestInput,
) (*ReviewQuotaExpansionResponse, error) {
	schoolID, err := validateAdminSchoolScope(admin, req.SchoolID)
	if err != nil {
		return nil, err
	}
	if s == nil || s.planStore == nil || s.store == nil {
		return nil, apierror.Internal("配额审批服务未就绪")
	}
	rid := strings.TrimSpace(requestID)
	if rid == "" {
		return nil, apierror.BadRequest("INVALID_REQUEST_ID", "缺少扩容申请 ID")
	}
	decision := strings.TrimSpace(req.Status)
	if decision != "approved" && decision != "rejected" {
		return nil, apierror.BadRequest("INVALID_STATUS", "审批结果仅支持 approved 或 rejected")
	}
	reviewerNote := strings.TrimSpace(req.ReviewerNote)
	if len([]rune(reviewerNote)) > 500 {
		return nil, apierror.BadRequest("INVALID_NOTE", "审批备注不能超过 500 个字符")
	}

	existing, err := s.planStore.GetQuotaExpansionRequest(ctx, schoolID, rid)
	if err != nil {
		return nil, err
	}
	if existing == nil {
		return nil, apierror.NotFound("NOT_FOUND", "未找到本校对应的扩容申请")
	}
	if existing.Status != "pending" {
		return nil, apierror.Conflict("REQUEST_ALREADY_REVIEWED", "该扩容申请已被处理")
	}

	applyUpdate := true
	if req.ApplyQuotaUpdate != nil {
		applyUpdate = *req.ApplyQuotaUpdate
	}

	var approvedLimit *int64
	var updatedPolicy *repository.AIQuotaPolicy
	if decision == "approved" && applyUpdate {
		targetRole := strings.TrimSpace(existing.TargetRole)
		if targetRole == "" {
			targetRole = existing.RequesterRole
		}
		if targetRole == "" {
			targetRole = "*"
		}
		existingPolicy := s.findQuotaPolicyBefore(ctx, schoolID, targetRole)
		rpmLimit := 30
		maxConcurrent := 4
		baseLimit := existing.CurrentDailyLimit
		if existingPolicy != nil {
			if existingPolicy.RPMLimit > 0 {
				rpmLimit = existingPolicy.RPMLimit
			}
			if existingPolicy.MaxConcurrent > 0 {
				maxConcurrent = existingPolicy.MaxConcurrent
			}
			if existingPolicy.DailyTokenLimit > baseLimit {
				baseLimit = existingPolicy.DailyTokenLimit
			}
		}
		newLimit := baseLimit + existing.RequestedExtraTokens
		if req.NewDailyTokenLimit != nil {
			if *req.NewDailyTokenLimit < 0 {
				return nil, apierror.BadRequest("INVALID_QUOTA", "调整后的每日 Token 上限不能为负数")
			}
			newLimit = *req.NewDailyTokenLimit
		}
		enabled := true
		policy, upsertErr := s.UpsertQuotaPolicy(ctx, admin, UpsertQuotaPolicyRequest{
			SchoolID:        schoolID,
			Role:            targetRole,
			DailyTokenLimit: newLimit,
			RPMLimit:        rpmLimit,
			MaxConcurrent:   maxConcurrent,
			Enabled:         &enabled,
		})
		if upsertErr != nil {
			return nil, upsertErr
		}
		updatedPolicy = policy
		approvedLimit = &newLimit
	} else if decision == "approved" && req.NewDailyTokenLimit != nil {
		if *req.NewDailyTokenLimit < 0 {
			return nil, apierror.BadRequest("INVALID_QUOTA", "调整后的每日 Token 上限不能为负数")
		}
		val := *req.NewDailyTokenLimit
		approvedLimit = &val
	}

	reviewed, err := s.planStore.ReviewQuotaExpansionRequest(ctx, repository.ReviewQuotaExpansionRequestInput{
		SchoolID:           schoolID,
		RequestID:          rid,
		Status:             decision,
		ApprovedDailyLimit: approvedLimit,
		ReviewerID:         admin.ID,
		ReviewerNote:       reviewerNote,
	})
	if err != nil {
		return nil, err
	}

	// 回执通知申请人
	if strings.TrimSpace(reviewed.RequesterID) != "" {
		entityID := reviewed.ID
		titleZh := "AI 配额扩容申请已批准"
		titleEn := "AI Quota Expansion Approved"
		bodyZh := "学校管理员已批准您的 AI 扩容申请，额度已实时生效，您可立即继续使用。"
		bodyEn := "Your school administrator approved your AI quota expansion request. The updated quota is active immediately."
		severity := "info"
		if approvedLimit != nil {
			bodyZh = fmt.Sprintf("学校管理员已批准您的 AI 扩容申请，%s每日配额已调整为 %d Tokens 并实时生效。", roleLabelZh(reviewed.TargetRole), *approvedLimit)
			bodyEn = fmt.Sprintf("Your AI quota expansion request was approved. Daily limit for %s is now %d tokens.", reviewed.TargetRole, *approvedLimit)
		}
		if decision == "rejected" {
			titleZh = "AI 配额扩容申请未通过"
			titleEn = "AI Quota Expansion Declined"
			bodyZh = "学校管理员暂未批准本次扩容申请，每日平台额度将于明日 00:00（UTC）自动重置。"
			bodyEn = "Your school administrator declined this expansion request. Daily platform quota resets at 00:00 UTC tomorrow."
			if reviewerNote != "" {
				bodyZh += " 备注：" + reviewerNote
				bodyEn += " Note: " + reviewerNote
			}
			severity = "warning"
		}
		s.planStore.DispatchQuotaNotifications(ctx, []repository.NotificationInput{
			{
				SchoolID:       schoolID,
				UserID:         reviewed.RequesterID,
				Role:           reviewed.RequesterRole,
				Category:       "agent",
				Severity:       severity,
				Title:          titleZh,
				TitleEn:        titleEn,
				Body:           bodyZh,
				BodyEn:         bodyEn,
				TargetView:     "overview",
				TargetEntityID: &entityID,
			},
		})
	}

	if s.auditSvc != nil {
		if err := s.auditSvc.Record(ctx, AuditRecordInput{
			SchoolID:     schoolID,
			ActorID:      admin.ID,
			ActorRole:    admin.Role,
			Action:       "ai_quota_request.review",
			ResourceType: "quota_expansion_request",
			ResourceID:   reviewed.ID,
			BeforeSnapshot: map[string]any{
				"status": existing.Status,
			},
			AfterSnapshot: map[string]any{
				"status":             reviewed.Status,
				"approvedDailyLimit": approvedLimit,
				"reviewerNote":       reviewerNote,
				"policyUpdated":      updatedPolicy != nil,
			},
		}); err != nil {
			return nil, err
		}
	}

	return &ReviewQuotaExpansionResponse{
		Request:       *reviewed,
		UpdatedPolicy: updatedPolicy,
	}, nil
}
