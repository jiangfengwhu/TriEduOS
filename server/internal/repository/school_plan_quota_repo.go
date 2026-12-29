package repository

import (
	"context"
	"errors"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
)

// ==================== 轻量学校套餐与配额扩容申请模型 ====================

type SchoolPlan struct {
	SchoolID                   string  `json:"schoolId"`
	PlanCode                   string  `json:"planCode"` // "free" | "trial" | "campus_standard" | "campus_pro"
	PlanName                   string  `json:"planName"`
	MaxSeats                   int     `json:"maxSeats"`
	DefaultDailyTokenLimit     int64   `json:"defaultDailyTokenLimit"`
	TrialEndsAt                *string `json:"trialEndsAt,omitempty"`
	Status                     string  `json:"status"` // "active" | "trialing" | "expired" | "suspended"
	BillingCycle               string  `json:"billingCycle,omitempty"` // "monthly" | "annual"
	CurrentPeriodStart         *string `json:"currentPeriodStart,omitempty"`
	CurrentPeriodEnd           *string `json:"currentPeriodEnd,omitempty"`
	UnitPriceCents             int     `json:"unitPriceCents,omitempty"`
	Currency                   string  `json:"currency,omitempty"`
	CancelAtPeriodEnd          bool    `json:"cancelAtPeriodEnd,omitempty"`
	ScheduledPlanTier          *string `json:"scheduledPlanTier,omitempty"`
	ScheduledSeatLimit         *int    `json:"scheduledSeatLimit,omitempty"`
	ScheduledBillingCycle      *string `json:"scheduledBillingCycle,omitempty"`
	ScheduledChangeRequestedAt *string `json:"scheduledChangeRequestedAt,omitempty"`
	ScheduledChangeRequestedBy *string `json:"scheduledChangeRequestedBy,omitempty"`
	IsDefault                  bool    `json:"isDefault,omitempty"`
	UpdatedBy                  *string `json:"updatedBy,omitempty"`
	CreatedAt                  string  `json:"createdAt,omitempty"`
	UpdatedAt                  string  `json:"updatedAt,omitempty"`
}

type UpsertSchoolPlanInput struct {
	SchoolID               string
	PlanCode               string
	PlanName               string
	MaxSeats               int
	DefaultDailyTokenLimit int64
	TrialEndsAt            *time.Time
	Status                 string
	BillingCycle           string
	CurrentPeriodStart     *time.Time
	CurrentPeriodEnd       *time.Time
	UnitPriceCents         int
	Currency               string
	UpdatedBy              string
}

type QuotaExpansionRequest struct {
	ID                   string  `json:"id"`
	SchoolID             string  `json:"schoolId"`
	RequesterID          string  `json:"requesterId"`
	RequesterName        string  `json:"requesterName"`
	RequesterRole        string  `json:"requesterRole"`
	TargetRole           string  `json:"targetRole"`
	CurrentDailyLimit    int64   `json:"currentDailyLimit"`
	RequestedExtraTokens int64   `json:"requestedExtraTokens"`
	Reason               string  `json:"reason"`
	Status               string  `json:"status"` // "pending" | "approved" | "rejected"
	RequestDay           string  `json:"requestDay"`
	ApprovedDailyLimit   *int64  `json:"approvedDailyLimit,omitempty"`
	ReviewerID           *string `json:"reviewerId,omitempty"`
	ReviewerNote         string  `json:"reviewerNote,omitempty"`
	ReviewedAt           *string `json:"reviewedAt,omitempty"`
	CreatedAt            string  `json:"createdAt"`
	UpdatedAt            string  `json:"updatedAt"`
}

type CreateQuotaExpansionRequestInput struct {
	SchoolID             string
	RequesterID          string
	RequesterName        string
	RequesterRole        string
	TargetRole           string
	CurrentDailyLimit    int64
	RequestedExtraTokens int64
	Reason               string
	RequestDay           time.Time
}

type ReviewQuotaExpansionRequestInput struct {
	SchoolID           string
	RequestID          string
	Status             string // "approved" | "rejected"
	ApprovedDailyLimit *int64
	ReviewerID         string
	ReviewerNote       string
}

// ErrPendingQuotaRequestExists 表示同一用户在同 UTC 自然日内已存在待审批的扩容申请。
var ErrPendingQuotaRequestExists = errors.New("pending quota expansion request already exists for today")

// SchoolPlanQuotaStore 抽象学校轻量套餐与成员配额扩容申请的持久化能力。
// 独立于 AIMeteringStore，保持既有计量单测桩完全向后兼容。
type SchoolPlanQuotaStore interface {
	GetSchoolPlan(ctx context.Context, schoolID string) (*SchoolPlan, error)
	UpsertSchoolPlan(ctx context.Context, in UpsertSchoolPlanInput) (*SchoolPlan, error)
	CountSchoolActiveSeats(ctx context.Context, schoolID string) (int64, error)
	FindPendingQuotaExpansionRequestForDay(ctx context.Context, schoolID, requesterID string, day time.Time) (*QuotaExpansionRequest, error)
	CreateQuotaExpansionRequest(ctx context.Context, in CreateQuotaExpansionRequestInput) (*QuotaExpansionRequest, error)
	ListMyQuotaExpansionRequests(ctx context.Context, schoolID, requesterID string, limit int) ([]QuotaExpansionRequest, error)
	ListSchoolQuotaExpansionRequests(ctx context.Context, schoolID, status string, limit int) ([]QuotaExpansionRequest, error)
	GetQuotaExpansionRequest(ctx context.Context, schoolID, requestID string) (*QuotaExpansionRequest, error)
	ReviewQuotaExpansionRequest(ctx context.Context, in ReviewQuotaExpansionRequestInput) (*QuotaExpansionRequest, error)
	ListSchoolAdminUserIDs(ctx context.Context, schoolID string) ([]string, error)
	DispatchQuotaNotifications(ctx context.Context, items []NotificationInput)
}

var _ SchoolPlanQuotaStore = (*AIRepository)(nil)

type seatPlanQuerier interface {
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
}

func (r *AIRepository) GetSchoolPlan(ctx context.Context, schoolID string) (*SchoolPlan, error) {
	if r == nil || r.pool == nil {
		return nil, nil
	}
	return querySchoolPlan(ctx, r.pool, schoolID)
}

func (r *AIRepository) GetSchoolPlanTx(ctx context.Context, tx pgx.Tx, schoolID string) (*SchoolPlan, error) {
	if tx == nil {
		return r.GetSchoolPlan(ctx, schoolID)
	}
	return querySchoolPlan(ctx, tx, schoolID)
}

func querySchoolPlan(ctx context.Context, q seatPlanQuerier, schoolID string) (*SchoolPlan, error) {
	sid := strings.TrimSpace(schoolID)
	if sid == "" {
		return nil, nil
	}

	var p SchoolPlan
	var trialEndsAt, periodStart, periodEnd, scheduledAt *time.Time
	var createdAt, updatedAt time.Time
	err := q.QueryRow(ctx,
		`SELECT school_id, plan_code, plan_name, max_seats, default_daily_token_limit,
		        trial_ends_at, status, billing_cycle, current_period_start, current_period_end,
		        unit_price_cents, currency, cancel_at_period_end, scheduled_plan_tier,
		        scheduled_seat_limit, scheduled_billing_cycle, scheduled_change_requested_at,
		        scheduled_change_requested_by, updated_by, created_at, updated_at
		 FROM school_plans
		 WHERE school_id = $1`,
		sid,
	).Scan(
		&p.SchoolID, &p.PlanCode, &p.PlanName, &p.MaxSeats, &p.DefaultDailyTokenLimit,
		&trialEndsAt, &p.Status, &p.BillingCycle, &periodStart, &periodEnd,
		&p.UnitPriceCents, &p.Currency, &p.CancelAtPeriodEnd, &p.ScheduledPlanTier,
		&p.ScheduledSeatLimit, &p.ScheduledBillingCycle, &scheduledAt,
		&p.ScheduledChangeRequestedBy, &p.UpdatedBy, &createdAt, &updatedAt,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, apierror.Internal("查询学校套餐配置失败")
	}
	if trialEndsAt != nil {
		ts := trialEndsAt.UTC().Format(time.RFC3339)
		p.TrialEndsAt = &ts
	}
	if periodStart != nil {
		ts := periodStart.UTC().Format(time.RFC3339)
		p.CurrentPeriodStart = &ts
	}
	if periodEnd != nil {
		ts := periodEnd.UTC().Format(time.RFC3339)
		p.CurrentPeriodEnd = &ts
	}
	if scheduledAt != nil {
		ts := scheduledAt.UTC().Format(time.RFC3339)
		p.ScheduledChangeRequestedAt = &ts
	}
	p.CreatedAt = createdAt.UTC().Format(time.RFC3339)
	p.UpdatedAt = updatedAt.UTC().Format(time.RFC3339)
	return &p, nil
}

func (r *AIRepository) UpsertSchoolPlan(ctx context.Context, in UpsertSchoolPlanInput) (*SchoolPlan, error) {
	if r == nil || r.pool == nil {
		return nil, apierror.Internal("数据库未就绪，无法保存学校套餐配置")
	}
	sid := strings.TrimSpace(in.SchoolID)
	if sid == "" {
		return nil, apierror.BadRequest("INVALID_SCHOOL", "缺少有效的学校标识")
	}
	var updatedBy *string
	if ub := strings.TrimSpace(in.UpdatedBy); ub != "" {
		updatedBy = &ub
	}

	billingCycle := strings.TrimSpace(in.BillingCycle)
	if billingCycle != "annual" {
		billingCycle = "monthly"
	}
	currency := strings.TrimSpace(in.Currency)
	if currency == "" {
		currency = "CNY"
	}

	var p SchoolPlan
	var trialEndsAt, periodStart, periodEnd, scheduledAt *time.Time
	var createdAt, updatedAt time.Time
	err := r.pool.QueryRow(ctx,
		`INSERT INTO school_plans (
			school_id, plan_code, plan_name, max_seats, default_daily_token_limit,
			trial_ends_at, status, billing_cycle, current_period_start, current_period_end,
			unit_price_cents, currency, updated_by, created_at, updated_at
		) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, NOW(), NOW())
		ON CONFLICT (school_id) DO UPDATE SET
			plan_code = EXCLUDED.plan_code,
			plan_name = EXCLUDED.plan_name,
			max_seats = EXCLUDED.max_seats,
			default_daily_token_limit = EXCLUDED.default_daily_token_limit,
			trial_ends_at = EXCLUDED.trial_ends_at,
			status = EXCLUDED.status,
			billing_cycle = EXCLUDED.billing_cycle,
			current_period_start = COALESCE(EXCLUDED.current_period_start, school_plans.current_period_start),
			current_period_end = COALESCE(EXCLUDED.current_period_end, school_plans.current_period_end),
			unit_price_cents = EXCLUDED.unit_price_cents,
			currency = EXCLUDED.currency,
			updated_by = EXCLUDED.updated_by,
			updated_at = NOW()
		RETURNING school_id, plan_code, plan_name, max_seats, default_daily_token_limit,
		          trial_ends_at, status, billing_cycle, current_period_start, current_period_end,
		          unit_price_cents, currency, cancel_at_period_end, scheduled_plan_tier,
		          scheduled_seat_limit, scheduled_billing_cycle, scheduled_change_requested_at,
		          scheduled_change_requested_by, updated_by, created_at, updated_at`,
		sid,
		strings.TrimSpace(in.PlanCode),
		strings.TrimSpace(in.PlanName),
		in.MaxSeats,
		in.DefaultDailyTokenLimit,
		in.TrialEndsAt,
		strings.TrimSpace(in.Status),
		billingCycle,
		in.CurrentPeriodStart,
		in.CurrentPeriodEnd,
		in.UnitPriceCents,
		currency,
		updatedBy,
	).Scan(
		&p.SchoolID, &p.PlanCode, &p.PlanName, &p.MaxSeats, &p.DefaultDailyTokenLimit,
		&trialEndsAt, &p.Status, &p.BillingCycle, &periodStart, &periodEnd,
		&p.UnitPriceCents, &p.Currency, &p.CancelAtPeriodEnd, &p.ScheduledPlanTier,
		&p.ScheduledSeatLimit, &p.ScheduledBillingCycle, &scheduledAt,
		&p.ScheduledChangeRequestedBy, &p.UpdatedBy, &createdAt, &updatedAt,
	)
	if err != nil {
		return nil, apierror.Internal("保存学校套餐配置失败")
	}
	if trialEndsAt != nil {
		ts := trialEndsAt.UTC().Format(time.RFC3339)
		p.TrialEndsAt = &ts
	}
	if periodStart != nil {
		ts := periodStart.UTC().Format(time.RFC3339)
		p.CurrentPeriodStart = &ts
	}
	if periodEnd != nil {
		ts := periodEnd.UTC().Format(time.RFC3339)
		p.CurrentPeriodEnd = &ts
	}
	if scheduledAt != nil {
		ts := scheduledAt.UTC().Format(time.RFC3339)
		p.ScheduledChangeRequestedAt = &ts
	}
	p.CreatedAt = createdAt.UTC().Format(time.RFC3339)
	p.UpdatedAt = updatedAt.UTC().Format(time.RFC3339)
	return &p, nil
}

func (r *AIRepository) CountSchoolActiveSeats(ctx context.Context, schoolID string) (int64, error) {
	if r == nil || r.pool == nil {
		return 0, nil
	}
	return countSchoolActiveSeats(ctx, r.pool, schoolID)
}

func (r *AIRepository) CountSchoolActiveSeatsTx(ctx context.Context, tx pgx.Tx, schoolID string) (int64, error) {
	if tx == nil {
		return r.CountSchoolActiveSeats(ctx, schoolID)
	}
	return countSchoolActiveSeats(ctx, tx, schoolID)
}

func countSchoolActiveSeats(ctx context.Context, q seatPlanQuerier, schoolID string) (int64, error) {
	sid := strings.TrimSpace(schoolID)
	if sid == "" {
		return 0, nil
	}
	var count int64
	if err := q.QueryRow(ctx,
		`SELECT COUNT(*) FROM users WHERE school_id = $1`,
		sid,
	).Scan(&count); err != nil {
		return 0, apierror.Internal("统计学校活跃席位失败")
	}
	return count, nil
}

func scanQuotaExpansionRequest(row pgx.Row) (*QuotaExpansionRequest, error) {
	var item QuotaExpansionRequest
	var requestDay time.Time
	var reviewedAt *time.Time
	var createdAt, updatedAt time.Time
	err := row.Scan(
		&item.ID,
		&item.SchoolID,
		&item.RequesterID,
		&item.RequesterName,
		&item.RequesterRole,
		&item.TargetRole,
		&item.CurrentDailyLimit,
		&item.RequestedExtraTokens,
		&item.Reason,
		&item.Status,
		&requestDay,
		&item.ApprovedDailyLimit,
		&item.ReviewerID,
		&item.ReviewerNote,
		&reviewedAt,
		&createdAt,
		&updatedAt,
	)
	if err != nil {
		return nil, err
	}
	item.RequestDay = requestDay.UTC().Format("2006-01-02")
	if reviewedAt != nil {
		ts := reviewedAt.UTC().Format(time.RFC3339)
		item.ReviewedAt = &ts
	}
	item.CreatedAt = createdAt.UTC().Format(time.RFC3339)
	item.UpdatedAt = updatedAt.UTC().Format(time.RFC3339)
	return &item, nil
}

const quotaExpansionSelectColumns = `
	id, school_id, requester_id, requester_name, requester_role, target_role,
	current_daily_limit, requested_extra_tokens, reason, status, request_day,
	approved_daily_limit, reviewer_id, reviewer_note, reviewed_at, created_at, updated_at
`

func (r *AIRepository) FindPendingQuotaExpansionRequestForDay(
	ctx context.Context,
	schoolID, requesterID string,
	day time.Time,
) (*QuotaExpansionRequest, error) {
	if r == nil || r.pool == nil {
		return nil, nil
	}
	sid := strings.TrimSpace(schoolID)
	uid := strings.TrimSpace(requesterID)
	if sid == "" || uid == "" {
		return nil, nil
	}
	dayStr := day.UTC().Format("2006-01-02")
	item, err := scanQuotaExpansionRequest(r.pool.QueryRow(ctx,
		`SELECT `+quotaExpansionSelectColumns+`
		 FROM quota_expansion_requests
		 WHERE school_id = $1 AND requester_id = $2 AND request_day = $3::DATE AND status = 'pending'
		 ORDER BY created_at DESC
		 LIMIT 1`,
		sid, uid, dayStr,
	))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, apierror.Internal("查询待审批扩容申请失败")
	}
	return item, nil
}

func (r *AIRepository) CreateQuotaExpansionRequest(
	ctx context.Context,
	in CreateQuotaExpansionRequestInput,
) (*QuotaExpansionRequest, error) {
	if r == nil || r.pool == nil {
		return nil, apierror.Internal("数据库未就绪，无法提交扩容申请")
	}
	id := "qer_" + ai.RandomHex(6)
	dayStr := in.RequestDay.UTC().Format("2006-01-02")
	item, err := scanQuotaExpansionRequest(r.pool.QueryRow(ctx,
		`INSERT INTO quota_expansion_requests (
			id, school_id, requester_id, requester_name, requester_role, target_role,
			current_daily_limit, requested_extra_tokens, reason, status, request_day,
			created_at, updated_at
		) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'pending', $10::DATE, NOW(), NOW())
		RETURNING `+quotaExpansionSelectColumns,
		id,
		strings.TrimSpace(in.SchoolID),
		strings.TrimSpace(in.RequesterID),
		strings.TrimSpace(in.RequesterName),
		strings.TrimSpace(in.RequesterRole),
		strings.TrimSpace(in.TargetRole),
		in.CurrentDailyLimit,
		in.RequestedExtraTokens,
		strings.TrimSpace(in.Reason),
		dayStr,
	))
	if err != nil {
		if pgErr, ok := errors.AsType[*pgconn.PgError](err); ok && pgErr.Code == "23505" {
			return nil, ErrPendingQuotaRequestExists
		}
		return nil, apierror.Internal("创建扩容申请失败")
	}
	return item, nil
}

func (r *AIRepository) ListMyQuotaExpansionRequests(
	ctx context.Context,
	schoolID, requesterID string,
	limit int,
) ([]QuotaExpansionRequest, error) {
	if r == nil || r.pool == nil {
		return []QuotaExpansionRequest{}, nil
	}
	if limit <= 0 || limit > 100 {
		limit = 20
	}
	rows, err := r.pool.Query(ctx,
		`SELECT `+quotaExpansionSelectColumns+`
		 FROM quota_expansion_requests
		 WHERE school_id = $1 AND requester_id = $2
		 ORDER BY created_at DESC
		 LIMIT $3`,
		strings.TrimSpace(schoolID), strings.TrimSpace(requesterID), limit,
	)
	if err != nil {
		return nil, apierror.Internal("查询个人扩容申请记录失败")
	}
	defer rows.Close()

	res := make([]QuotaExpansionRequest, 0)
	for rows.Next() {
		item, err := scanQuotaExpansionRequest(rows)
		if err != nil {
			return nil, apierror.Internal("解析个人扩容申请记录失败")
		}
		res = append(res, *item)
	}
	return res, nil
}

func (r *AIRepository) ListSchoolQuotaExpansionRequests(
	ctx context.Context,
	schoolID, status string,
	limit int,
) ([]QuotaExpansionRequest, error) {
	if r == nil || r.pool == nil {
		return []QuotaExpansionRequest{}, nil
	}
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	sid := strings.TrimSpace(schoolID)
	st := strings.TrimSpace(status)

	var (
		rows pgx.Rows
		err  error
	)
	if st != "" && st != "all" {
		rows, err = r.pool.Query(ctx,
			`SELECT `+quotaExpansionSelectColumns+`
			 FROM quota_expansion_requests
			 WHERE school_id = $1 AND status = $2
			 ORDER BY created_at DESC
			 LIMIT $3`,
			sid, st, limit,
		)
	} else {
		rows, err = r.pool.Query(ctx,
			`SELECT `+quotaExpansionSelectColumns+`
			 FROM quota_expansion_requests
			 WHERE school_id = $1
			 ORDER BY CASE WHEN status = 'pending' THEN 0 ELSE 1 END, created_at DESC
			 LIMIT $2`,
			sid, limit,
		)
	}
	if err != nil {
		return nil, apierror.Internal("查询学校扩容申请列表失败")
	}
	defer rows.Close()

	res := make([]QuotaExpansionRequest, 0)
	for rows.Next() {
		item, err := scanQuotaExpansionRequest(rows)
		if err != nil {
			return nil, apierror.Internal("解析学校扩容申请列表失败")
		}
		res = append(res, *item)
	}
	return res, nil
}

func (r *AIRepository) GetQuotaExpansionRequest(
	ctx context.Context,
	schoolID, requestID string,
) (*QuotaExpansionRequest, error) {
	if r == nil || r.pool == nil {
		return nil, nil
	}
	item, err := scanQuotaExpansionRequest(r.pool.QueryRow(ctx,
		`SELECT `+quotaExpansionSelectColumns+`
		 FROM quota_expansion_requests
		 WHERE school_id = $1 AND id = $2`,
		strings.TrimSpace(schoolID), strings.TrimSpace(requestID),
	))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, apierror.Internal("查询扩容申请详情失败")
	}
	return item, nil
}

func (r *AIRepository) ReviewQuotaExpansionRequest(
	ctx context.Context,
	in ReviewQuotaExpansionRequestInput,
) (*QuotaExpansionRequest, error) {
	if r == nil || r.pool == nil {
		return nil, apierror.Internal("数据库未就绪，无法审批扩容申请")
	}
	var reviewerID *string
	if rid := strings.TrimSpace(in.ReviewerID); rid != "" {
		reviewerID = &rid
	}
	item, err := scanQuotaExpansionRequest(r.pool.QueryRow(ctx,
		`UPDATE quota_expansion_requests
		 SET status = $3,
		     approved_daily_limit = $4,
		     reviewer_id = $5,
		     reviewer_note = $6,
		     reviewed_at = NOW(),
		     updated_at = NOW()
		 WHERE school_id = $1 AND id = $2 AND status = 'pending'
		 RETURNING `+quotaExpansionSelectColumns,
		strings.TrimSpace(in.SchoolID),
		strings.TrimSpace(in.RequestID),
		strings.TrimSpace(in.Status),
		in.ApprovedDailyLimit,
		reviewerID,
		strings.TrimSpace(in.ReviewerNote),
	))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, apierror.Conflict("REQUEST_ALREADY_REVIEWED", "该扩容申请不存在或已被处理")
	}
	if err != nil {
		return nil, apierror.Internal("更新扩容申请审批状态失败")
	}
	return item, nil
}

func (r *AIRepository) ListSchoolAdminUserIDs(ctx context.Context, schoolID string) ([]string, error) {
	if r == nil || r.pool == nil {
		return nil, nil
	}
	rows, err := r.pool.Query(ctx,
		`SELECT id FROM users WHERE school_id = $1 AND role = 'admin'`,
		strings.TrimSpace(schoolID),
	)
	if err != nil {
		return nil, apierror.Internal("查询同校管理员失败")
	}
	defer rows.Close()

	ids := make([]string, 0)
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			continue
		}
		if strings.TrimSpace(id) != "" {
			ids = append(ids, id)
		}
	}
	return ids, nil
}

func (r *AIRepository) DispatchQuotaNotifications(ctx context.Context, items []NotificationInput) {
	if r == nil || r.pool == nil || len(items) == 0 {
		return
	}
	DispatchNotifications(ctx, r.pool, items)
}
