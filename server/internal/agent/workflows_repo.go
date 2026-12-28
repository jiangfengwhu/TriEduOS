package agent

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/textutil"
)

type workflowRow struct {
	ID                  string
	SchoolID            string
	UserID              string
	Role                string
	StudentID           *string
	ClassID             *string
	Name                string
	TemplateType        string
	CronExpr            string
	Timezone            string
	CustomPrompt        string
	Enabled             bool
	NextRunAt           *time.Time
	LastRunAt           *time.Time
	LastRunStatus       *string
	LastRunID           *string
	LastSessionID       *string
	LastErrorMessage    *string
	ConsecutiveFailures int
	DisabledReason      *string
	DisabledAt          *time.Time
	CreatedAt           time.Time
	UpdatedAt           time.Time
}

type workflowRunRow struct {
	ID           string
	WorkflowID   string
	SchoolID     string
	UserID       string
	ScheduledFor time.Time
	TriggerType  string
	Status       string
	SessionID    *string
	RunID        *string
	ErrorCode    *string
	ErrorMessage *string
	CreatedAt    time.Time
	UpdatedAt    time.Time
}

func mapWorkflowRow(r workflowRow) WorkflowItem {
	return WorkflowItem{
		ID:                  r.ID,
		SchoolID:            r.SchoolID,
		UserID:              r.UserID,
		Role:                r.Role,
		StudentID:           r.StudentID,
		ClassID:             r.ClassID,
		Name:                r.Name,
		TemplateType:        WorkflowTemplateType(r.TemplateType),
		CronExpr:            r.CronExpr,
		Timezone:            r.Timezone,
		CustomPrompt:        r.CustomPrompt,
		Enabled:             r.Enabled,
		NextRunAt:           formatTimePtr(r.NextRunAt),
		LastRunAt:           formatTimePtr(r.LastRunAt),
		LastRunStatus:       r.LastRunStatus,
		LastRunID:           r.LastRunID,
		LastSessionID:       r.LastSessionID,
		LastErrorMessage:    r.LastErrorMessage,
		ConsecutiveFailures: r.ConsecutiveFailures,
		DisabledReason:      r.DisabledReason,
		DisabledAt:          formatTimePtr(r.DisabledAt),
		CreatedAt:           formatTime(r.CreatedAt),
		UpdatedAt:           formatTime(r.UpdatedAt),
	}
}

func mapWorkflowRunRow(r workflowRunRow) WorkflowRunItem {
	return WorkflowRunItem{
		ID:           r.ID,
		WorkflowID:   r.WorkflowID,
		SchoolID:     r.SchoolID,
		UserID:       r.UserID,
		ScheduledFor: formatTime(r.ScheduledFor),
		TriggerType:  r.TriggerType,
		Status:       r.Status,
		SessionID:    r.SessionID,
		RunID:        r.RunID,
		ErrorCode:    r.ErrorCode,
		ErrorMessage: r.ErrorMessage,
		CreatedAt:    formatTime(r.CreatedAt),
		UpdatedAt:    formatTime(r.UpdatedAt),
	}
}

const workflowSelectCols = `
	id, school_id, user_id, role, student_id, class_id, name, template_type,
	cron_expr, timezone, custom_prompt, enabled, next_run_at, last_run_at,
	last_run_status, last_run_id, last_session_id, last_error_message,
	consecutive_failures, disabled_reason, disabled_at,
	created_at, updated_at`

func scanWorkflowRow(scanner interface{ Scan(dest ...any) error }) (*workflowRow, error) {
	var r workflowRow
	if err := scanner.Scan(
		&r.ID, &r.SchoolID, &r.UserID, &r.Role, &r.StudentID, &r.ClassID, &r.Name, &r.TemplateType,
		&r.CronExpr, &r.Timezone, &r.CustomPrompt, &r.Enabled, &r.NextRunAt, &r.LastRunAt,
		&r.LastRunStatus, &r.LastRunID, &r.LastSessionID, &r.LastErrorMessage,
		&r.ConsecutiveFailures, &r.DisabledReason, &r.DisabledAt,
		&r.CreatedAt, &r.UpdatedAt,
	); err != nil {
		return nil, err
	}
	return &r, nil
}

func (r *runtimeRepo) insertWorkflow(ctx context.Context, wf workflowRow) (*workflowRow, error) {
	_, err := r.pool.Exec(ctx, `
		INSERT INTO agent_workflows (
			id, school_id, user_id, role, student_id, class_id, name, template_type,
			cron_expr, timezone, custom_prompt, enabled, next_run_at, created_at, updated_at
		) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
		wf.ID, wf.SchoolID, wf.UserID, wf.Role, wf.StudentID, wf.ClassID, wf.Name, wf.TemplateType,
		wf.CronExpr, wf.Timezone, wf.CustomPrompt, wf.Enabled, wf.NextRunAt, wf.CreatedAt, wf.UpdatedAt,
	)
	if err != nil {
		return nil, err
	}
	return r.getWorkflowByID(ctx, wf.ID)
}

func (r *runtimeRepo) getWorkflowByID(ctx context.Context, id string) (*workflowRow, error) {
	row, err := scanWorkflowRow(r.pool.QueryRow(ctx, `SELECT `+workflowSelectCols+` FROM agent_workflows WHERE id = $1 LIMIT 1`, id))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	return row, err
}

func (r *runtimeRepo) listWorkflows(ctx context.Context, schoolID, userID string, studentID *string) ([]workflowRow, error) {
	var (
		rows pgx.Rows
		err  error
	)
	if studentID != nil && strings.TrimSpace(*studentID) != "" {
		rows, err = r.pool.Query(ctx, `
			SELECT `+workflowSelectCols+`
			FROM agent_workflows
			WHERE school_id = $1 AND user_id = $2 AND (student_id = $3 OR student_id IS NULL)
			ORDER BY updated_at DESC`,
			schoolID, userID, strings.TrimSpace(*studentID),
		)
	} else {
		rows, err = r.pool.Query(ctx, `
			SELECT `+workflowSelectCols+`
			FROM agent_workflows
			WHERE school_id = $1 AND user_id = $2
			ORDER BY updated_at DESC`,
			schoolID, userID,
		)
	}
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]workflowRow, 0)
	for rows.Next() {
		item, err := scanWorkflowRow(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, *item)
	}
	return out, rows.Err()
}

func (r *runtimeRepo) countActiveWorkflows(ctx context.Context, schoolID, userID, excludeWorkflowID string) (int, int, error) {
	var userCount, schoolCount int
	err := r.pool.QueryRow(ctx, `
		SELECT
			COUNT(*) FILTER (WHERE user_id = $2),
			COUNT(*)
		FROM agent_workflows
		WHERE school_id = $1
		  AND enabled = TRUE
		  AND ($3 = '' OR id <> $3)`,
		schoolID, userID, strings.TrimSpace(excludeWorkflowID),
	).Scan(&userCount, &schoolCount)
	if err != nil {
		return 0, 0, err
	}
	return userCount, schoolCount, nil
}

func (r *runtimeRepo) updateWorkflow(
	ctx context.Context,
	id, name, cronExpr, timezone string,
	studentID, classID *string,
	customPrompt string,
	enabled bool,
	nextRunAt *time.Time,
	resetCircuitBreaker bool,
	now time.Time,
) (*workflowRow, error) {
	_, err := r.pool.Exec(ctx, `
		UPDATE agent_workflows
		SET name = $1,
		    cron_expr = $2,
		    timezone = $3,
		    student_id = $4,
		    class_id = $5,
		    custom_prompt = $6,
		    enabled = $7,
		    next_run_at = $8,
		    consecutive_failures = CASE WHEN $9 THEN 0 ELSE consecutive_failures END,
		    disabled_reason = CASE WHEN $9 THEN NULL ELSE disabled_reason END,
		    disabled_at = CASE WHEN $9 THEN NULL ELSE disabled_at END,
		    updated_at = $10
		WHERE id = $11`,
		name, cronExpr, timezone, studentID, classID, customPrompt, enabled, nextRunAt, resetCircuitBreaker, now, id,
	)
	if err != nil {
		return nil, err
	}
	return r.getWorkflowByID(ctx, id)
}

func (r *runtimeRepo) deleteWorkflow(ctx context.Context, id, schoolID, userID string) error {
	_, err := r.pool.Exec(ctx, `DELETE FROM agent_workflows WHERE id = $1 AND school_id = $2 AND user_id = $3`, id, schoolID, userID)
	return err
}

// listDueWorkflows scans enabled due workflows using cross-school fair round-robin ordering
// (ROW_NUMBER() partitioned by school_id) so no single school can monopolize a scan batch.
func (r *runtimeRepo) listDueWorkflows(ctx context.Context, now time.Time, limit int) ([]workflowRow, error) {
	if limit <= 0 || limit > 100 {
		limit = 20
	}
	rows, err := r.pool.Query(ctx, `
		WITH ranked_due AS (
			SELECT `+workflowSelectCols+`,
			       ROW_NUMBER() OVER (PARTITION BY school_id ORDER BY next_run_at ASC, id ASC) AS school_rank
			FROM agent_workflows
			WHERE enabled = TRUE AND next_run_at IS NOT NULL AND next_run_at <= $1
		)
		SELECT `+workflowSelectCols+`
		FROM ranked_due
		ORDER BY school_rank ASC, next_run_at ASC, id ASC
		LIMIT $2`,
		now.UTC(), limit,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]workflowRow, 0)
	for rows.Next() {
		item, err := scanWorkflowRow(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, *item)
	}
	return out, rows.Err()
}

// claimScheduledWorkflowRun atomically inserts an idempotent agent_workflow_runs row keyed by
// (workflow_id, scheduled_for) and advances agent_workflows.next_run_at in the same transaction.
// Returns (claimed=false, nil) if another instance already claimed this cycle.
func (r *runtimeRepo) claimScheduledWorkflowRun(
	ctx context.Context,
	wf workflowRow,
	wfRunID string,
	scheduledFor time.Time,
	nextRunAt time.Time,
	now time.Time,
) (bool, error) {
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return false, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	var insertedID string
	err = tx.QueryRow(ctx, `
		INSERT INTO agent_workflow_runs (
			id, workflow_id, school_id, user_id, scheduled_for, trigger_type, status, created_at, updated_at
		) VALUES ($1,$2,$3,$4,$5,'scheduled','queued',$6,$6)
		ON CONFLICT (workflow_id, scheduled_for) DO NOTHING
		RETURNING id`,
		wfRunID, wf.ID, wf.SchoolID, wf.UserID, scheduledFor.UTC(), now.UTC(),
	).Scan(&insertedID)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}

	if _, err := tx.Exec(ctx, `
		UPDATE agent_workflows
		SET next_run_at = $1, updated_at = $2
		WHERE id = $3`,
		nextRunAt.UTC(), now.UTC(), wf.ID,
	); err != nil {
		return false, err
	}

	if err := tx.Commit(ctx); err != nil {
		return false, err
	}
	return true, nil
}

func (r *runtimeRepo) insertManualWorkflowRun(ctx context.Context, run workflowRunRow) (*workflowRunRow, error) {
	_, err := r.pool.Exec(ctx, `
		INSERT INTO agent_workflow_runs (
			id, workflow_id, school_id, user_id, scheduled_for, trigger_type, status,
			session_id, run_id, error_code, error_message, created_at, updated_at
		) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
		run.ID, run.WorkflowID, run.SchoolID, run.UserID, run.ScheduledFor.UTC(), run.TriggerType,
		run.Status, run.SessionID, run.RunID, run.ErrorCode, run.ErrorMessage, run.CreatedAt.UTC(), run.UpdatedAt.UTC(),
	)
	if err != nil {
		return nil, err
	}
	return &run, nil
}

func (r *runtimeRepo) updateWorkflowRunRecord(
	ctx context.Context,
	wfRunID string,
	status string,
	sessionID, runID, errCode, errMsg *string,
) error {
	_, err := r.pool.Exec(ctx, `
		UPDATE agent_workflow_runs
		SET status = $1,
		    session_id = COALESCE($2, session_id),
		    run_id = COALESCE($3, run_id),
		    error_code = $4,
		    error_message = $5,
		    updated_at = NOW()
		WHERE id = $6`,
		status, sessionID, runID, errCode, errMsg, wfRunID,
	)
	return err
}

func (r *runtimeRepo) updateWorkflowLastRun(
	ctx context.Context,
	workflowID string,
	lastRunAt time.Time,
	status string,
	runID, sessionID, errMsg *string,
) error {
	_, err := r.pool.Exec(ctx, `
		UPDATE agent_workflows
		SET last_run_at = $1,
		    last_run_status = $2,
		    last_run_id = COALESCE($3, last_run_id),
		    last_session_id = COALESCE($4, last_session_id),
		    last_error_message = $5,
		    consecutive_failures = CASE WHEN $2 = 'completed' THEN 0 ELSE consecutive_failures END,
		    updated_at = NOW()
		WHERE id = $6`,
		lastRunAt.UTC(), status, runID, sessionID, errMsg, workflowID,
	)
	return err
}

// disableWorkflowWithReason sets enabled = FALSE, clears next_run_at, and records the
// auto-disable reason. Returns disabledNow = true only when the row transitioned from
// enabled = TRUE to FALSE so downstream notifications are emitted at most once.
func (r *runtimeRepo) disableWorkflowWithReason(ctx context.Context, workflowID, reason string, now time.Time) (bool, error) {
	var disabledID string
	err := r.pool.QueryRow(ctx, `
		UPDATE agent_workflows
		SET enabled = FALSE,
		    next_run_at = NULL,
		    disabled_reason = $1,
		    disabled_at = $2,
		    updated_at = $2
		WHERE id = $3 AND enabled = TRUE
		RETURNING id`,
		strings.TrimSpace(reason), now.UTC(), workflowID,
	).Scan(&disabledID)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	return true, nil
}

// recordWorkflowFailureAndMaybeDisable atomically increments consecutive_failures and,
// when the count reaches threshold, disables the workflow with disableReason.
// Returns disabledNow = true only on the transition from enabled = TRUE to FALSE.
func (r *runtimeRepo) recordWorkflowFailureAndMaybeDisable(
	ctx context.Context,
	workflowID string,
	threshold int,
	disableReason string,
	now time.Time,
) (bool, int, error) {
	if threshold <= 0 {
		threshold = DefaultWorkflowCircuitBreakerThreshold
	}
	var (
		consecutive int
		disabledNow bool
	)
	err := r.pool.QueryRow(ctx, `
		WITH prev AS (
			SELECT enabled FROM agent_workflows WHERE id = $4
		)
		UPDATE agent_workflows
		SET consecutive_failures = consecutive_failures + 1,
		    enabled = CASE WHEN consecutive_failures + 1 >= $1 THEN FALSE ELSE enabled END,
		    next_run_at = CASE WHEN consecutive_failures + 1 >= $1 THEN NULL ELSE next_run_at END,
		    disabled_reason = CASE WHEN consecutive_failures + 1 >= $1 AND (SELECT enabled FROM prev) THEN $2 ELSE disabled_reason END,
		    disabled_at = CASE WHEN consecutive_failures + 1 >= $1 AND (SELECT enabled FROM prev) THEN $3 ELSE disabled_at END,
		    updated_at = $3
		WHERE id = $4
		RETURNING consecutive_failures, ((SELECT enabled FROM prev) AND consecutive_failures >= $1)`,
		threshold, strings.TrimSpace(disableReason), now.UTC(), workflowID,
	).Scan(&consecutive, &disabledNow)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, 0, nil
	}
	if err != nil {
		return false, 0, err
	}
	return disabledNow, consecutive, nil
}

type workflowCircuitBreakerNotice struct {
	Workflow    workflowRow
	Consecutive int
	Reason      string
}

// syncWorkflowStatusByAgentRun updates any agent_workflow_runs & agent_workflows referencing runID.
// On completed runs it resets consecutive_failures to 0; on scheduled failed/timed_out runs it
// increments consecutive_failures and auto-disables the workflow once threshold is reached.
func (r *runtimeRepo) syncWorkflowStatusByAgentRun(
	ctx context.Context,
	runID, status string,
	errMsg *string,
	circuitBreakerThreshold int,
) (*workflowCircuitBreakerNotice, error) {
	if r == nil || r.pool == nil || strings.TrimSpace(runID) == "" {
		return nil, nil
	}
	var (
		workflowID  string
		triggerType string
	)
	err := r.pool.QueryRow(ctx, `
		UPDATE agent_workflow_runs
		SET status = $1,
		    error_message = COALESCE($2, error_message),
		    updated_at = NOW()
		WHERE run_id = $3
		RETURNING workflow_id, trigger_type`,
		status, errMsg, runID,
	).Scan(&workflowID, &triggerType)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if _, err = r.pool.Exec(ctx, `
		UPDATE agent_workflows
		SET last_run_status = $1,
		    last_error_message = $2,
		    consecutive_failures = CASE WHEN $1 = 'completed' THEN 0 ELSE consecutive_failures END,
		    updated_at = NOW()
		WHERE id = $3 AND last_run_id = $4`,
		status, errMsg, workflowID, runID,
	); err != nil {
		return nil, err
	}

	if triggerType == "scheduled" && (status == "failed" || status == "timed_out") {
		if circuitBreakerThreshold <= 0 {
			circuitBreakerThreshold = DefaultWorkflowCircuitBreakerThreshold
		}
		reason := "WORKFLOW_CIRCUIT_BREAKER_TRIPPED"
		if errMsg != nil && strings.TrimSpace(*errMsg) != "" {
			reason = fmt.Sprintf("连续失败 %d 次已自动停用：%s", circuitBreakerThreshold, textutil.TruncateRunes(strings.TrimSpace(*errMsg), 200))
		} else {
			reason = fmt.Sprintf("连续失败 %d 次已自动停用（最近状态：%s）", circuitBreakerThreshold, status)
		}
		disabledNow, consecutive, recErr := r.recordWorkflowFailureAndMaybeDisable(ctx, workflowID, circuitBreakerThreshold, reason, time.Now().UTC())
		if recErr != nil {
			return nil, recErr
		}
		if disabledNow {
			wf, getErr := r.getWorkflowByID(ctx, workflowID)
			if getErr == nil && wf != nil {
				return &workflowCircuitBreakerNotice{
					Workflow:    *wf,
					Consecutive: consecutive,
					Reason:      reason,
				}, nil
			}
		}
	}
	return nil, nil
}

func (r *runtimeRepo) listWorkflowRuns(ctx context.Context, workflowID string, limit int) ([]workflowRunRow, error) {
	if limit <= 0 || limit > 50 {
		limit = 20
	}
	rows, err := r.pool.Query(ctx, `
		SELECT id, workflow_id, school_id, user_id, scheduled_for, trigger_type, status,
		       session_id, run_id, error_code, error_message, created_at, updated_at
		FROM agent_workflow_runs
		WHERE workflow_id = $1
		ORDER BY created_at DESC
		LIMIT $2`,
		workflowID, limit,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]workflowRunRow, 0)
	for rows.Next() {
		var item workflowRunRow
		if err := rows.Scan(
			&item.ID, &item.WorkflowID, &item.SchoolID, &item.UserID, &item.ScheduledFor,
			&item.TriggerType, &item.Status, &item.SessionID, &item.RunID,
			&item.ErrorCode, &item.ErrorMessage, &item.CreatedAt, &item.UpdatedAt,
		); err != nil {
			return nil, err
		}
		out = append(out, item)
	}
	return out, rows.Err()
}

func (r *runtimeRepo) loadWorkflowOwnerUser(ctx context.Context, userID, schoolID string) (*auth.AuthUser, error) {
	var u auth.AuthUser
	err := r.pool.QueryRow(ctx, `
		SELECT u.id, u.school_id, u.email, u.display_name, u.role,
		       COALESCE(u.preferred_locale, 'zh-CN'),
		       COALESCE(s.is_demo, FALSE)
		FROM users u
		LEFT JOIN schools s ON s.id = u.school_id
		WHERE u.id = $1 AND u.school_id = $2 AND u.status = 'active'
		LIMIT 1`,
		userID, schoolID,
	).Scan(&u.ID, &u.SchoolID, &u.Email, &u.DisplayName, &u.Role, &u.PreferredLocale, &u.IsDemo)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if auth.IsDemoUserID(u.ID) || u.SchoolID == auth.SandboxSchoolID {
		u.IsDemo = true
	}
	return &u, nil
}

func (r *runtimeRepo) checkWorkflowClassStatus(ctx context.Context, schoolID, classID string) (exists bool, archived bool, err error) {
	err = r.pool.QueryRow(ctx, `
		SELECT archived_at IS NOT NULL
		FROM grades_classes
		WHERE id = $1 AND school_id = $2
		LIMIT 1`,
		classID, schoolID,
	).Scan(&archived)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, false, nil
	}
	if err != nil {
		return false, false, err
	}
	return true, archived, nil
}
