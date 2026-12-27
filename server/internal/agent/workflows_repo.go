package agent

import (
	"context"
	"errors"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
)

type workflowRow struct {
	ID               string
	SchoolID         string
	UserID           string
	Role             string
	StudentID        *string
	ClassID          *string
	Name             string
	TemplateType     string
	CronExpr         string
	Timezone         string
	CustomPrompt     string
	Enabled          bool
	NextRunAt        *time.Time
	LastRunAt        *time.Time
	LastRunStatus    *string
	LastRunID        *string
	LastSessionID    *string
	LastErrorMessage *string
	CreatedAt        time.Time
	UpdatedAt        time.Time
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
		ID:               r.ID,
		SchoolID:         r.SchoolID,
		UserID:           r.UserID,
		Role:             r.Role,
		StudentID:        r.StudentID,
		ClassID:          r.ClassID,
		Name:             r.Name,
		TemplateType:     WorkflowTemplateType(r.TemplateType),
		CronExpr:         r.CronExpr,
		Timezone:         r.Timezone,
		CustomPrompt:     r.CustomPrompt,
		Enabled:          r.Enabled,
		NextRunAt:        formatTimePtr(r.NextRunAt),
		LastRunAt:        formatTimePtr(r.LastRunAt),
		LastRunStatus:    r.LastRunStatus,
		LastRunID:        r.LastRunID,
		LastSessionID:    r.LastSessionID,
		LastErrorMessage: r.LastErrorMessage,
		CreatedAt:        formatTime(r.CreatedAt),
		UpdatedAt:        formatTime(r.UpdatedAt),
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
	created_at, updated_at`

func scanWorkflowRow(scanner interface{ Scan(dest ...any) error }) (*workflowRow, error) {
	var r workflowRow
	if err := scanner.Scan(
		&r.ID, &r.SchoolID, &r.UserID, &r.Role, &r.StudentID, &r.ClassID, &r.Name, &r.TemplateType,
		&r.CronExpr, &r.Timezone, &r.CustomPrompt, &r.Enabled, &r.NextRunAt, &r.LastRunAt,
		&r.LastRunStatus, &r.LastRunID, &r.LastSessionID, &r.LastErrorMessage,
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

func (r *runtimeRepo) updateWorkflow(
	ctx context.Context,
	id, name, cronExpr, timezone string,
	studentID, classID *string,
	customPrompt string,
	enabled bool,
	nextRunAt *time.Time,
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
		    updated_at = $9
		WHERE id = $10`,
		name, cronExpr, timezone, studentID, classID, customPrompt, enabled, nextRunAt, now, id,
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

func (r *runtimeRepo) listDueWorkflows(ctx context.Context, now time.Time, limit int) ([]workflowRow, error) {
	if limit <= 0 || limit > 100 {
		limit = 20
	}
	rows, err := r.pool.Query(ctx, `
		SELECT `+workflowSelectCols+`
		FROM agent_workflows
		WHERE enabled = TRUE AND next_run_at IS NOT NULL AND next_run_at <= $1
		ORDER BY next_run_at ASC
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
		    updated_at = NOW()
		WHERE id = $6`,
		lastRunAt.UTC(), status, runID, sessionID, errMsg, workflowID,
	)
	return err
}

// syncWorkflowStatusByAgentRun updates any agent_workflow_runs & agent_workflows referencing runID.
func (r *runtimeRepo) syncWorkflowStatusByAgentRun(ctx context.Context, runID, status string, errMsg *string) error {
	if r == nil || r.pool == nil || strings.TrimSpace(runID) == "" {
		return nil
	}
	var workflowID string
	err := r.pool.QueryRow(ctx, `
		UPDATE agent_workflow_runs
		SET status = $1,
		    error_message = COALESCE($2, error_message),
		    updated_at = NOW()
		WHERE run_id = $3
		RETURNING workflow_id`,
		status, errMsg, runID,
	).Scan(&workflowID)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	_, err = r.pool.Exec(ctx, `
		UPDATE agent_workflows
		SET last_run_status = $1,
		    last_error_message = $2,
		    updated_at = NOW()
		WHERE id = $3 AND last_run_id = $4`,
		status, errMsg, workflowID, runID,
	)
	return err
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
		SELECT id, school_id, email, display_name, role, COALESCE(preferred_locale, 'zh-CN')
		FROM users
		WHERE id = $1 AND school_id = $2
		LIMIT 1`,
		userID, schoolID,
	).Scan(&u.ID, &u.SchoolID, &u.Email, &u.DisplayName, &u.Role, &u.PreferredLocale)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &u, nil
}
