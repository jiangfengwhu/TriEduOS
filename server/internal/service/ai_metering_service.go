package service

import (
	"context"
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
	store    repository.AIMeteringStore
	auditSvc *AuditService
	now      func() time.Time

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
	svc := &AIMeteringService{
		store:   store,
		now:     func() time.Time { return time.Now().UTC() },
		queue:   make(chan queuedUsageEvent, defaultMeteringQueueSize),
		flushCh: make(chan chan struct{}),
		stopCh:  make(chan struct{}),
		doneCh:  make(chan struct{}),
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
