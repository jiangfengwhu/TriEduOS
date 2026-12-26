package repository

import (
	"context"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
)

// BehaviorRepository handles PostgreSQL persistence for classroom_behavior_rules and classroom_behavior_logs.
type BehaviorRepository struct {
	pool *pgxpool.Pool
}

func NewBehaviorRepository(pool *pgxpool.Pool) *BehaviorRepository {
	return &BehaviorRepository{pool: pool}
}

func (r *BehaviorRepository) Pool() *pgxpool.Pool {
	return r.pool
}

type BehaviorRule struct {
	ID           string  `json:"id"`
	SchoolID     string  `json:"schoolId"`
	ClassID      *string `json:"classId,omitempty"`
	LabelZh      string  `json:"labelZh"`
	LabelEn      string  `json:"labelEn"`
	Category     string  `json:"category"` // positive | needs_work
	DefaultDelta int     `json:"defaultDelta"`
	Icon         string  `json:"icon"`
	IsActive     bool    `json:"isActive"`
	CreatedBy    *string `json:"createdBy,omitempty"`
	CreatedAt    string  `json:"createdAt"`
	UpdatedAt    string  `json:"updatedAt"`
}

type BehaviorRuleInsert struct {
	ID           string
	SchoolID     string
	ClassID      *string
	LabelZh      string
	LabelEn      string
	Category     string
	DefaultDelta int
	Icon         string
	CreatedBy    *string
}

type BehaviorLog struct {
	ID              string  `json:"id"`
	SchoolID        string  `json:"schoolId"`
	ClassID         string  `json:"classId"`
	ClassName       string  `json:"className,omitempty"`
	ClassNameEn     string  `json:"classNameEn,omitempty"`
	StudentUserID   string  `json:"studentUserId"`
	StudentName     string  `json:"studentName"`
	StudentNameEn   string  `json:"studentNameEn"`
	TeacherUserID   string  `json:"teacherUserId"`
	TeacherName     string  `json:"teacherName"`
	TeacherNameEn   string  `json:"teacherNameEn"`
	TimetableSlotID string  `json:"timetableSlotId"`
	RuleID          *string `json:"ruleId,omitempty"`
	LabelZh         string  `json:"labelZh"`
	LabelEn         string  `json:"labelEn"`
	Category        string  `json:"category"`
	Delta           int     `json:"delta"`
	Comment         string  `json:"comment"`
	CreatedAt       string  `json:"createdAt"`
}

type BehaviorLogInsert struct {
	ID              string
	SchoolID        string
	ClassID         string
	StudentUserID   string
	TeacherUserID   string
	TimetableSlotID string
	RuleID          *string
	LabelZh         string
	LabelEn         string
	Category        string
	Delta           int
	Comment         string
}

type StudentBehaviorTotal struct {
	StudentUserID  string `json:"studentUserId"`
	StudentName    string `json:"studentName"`
	StudentNameEn  string `json:"studentNameEn"`
	TotalPoints    int    `json:"totalPoints"`
	PositiveCount  int    `json:"positiveCount"`
	NeedsWorkCount int    `json:"needsWorkCount"`
}

// EnsureDefaultRules seeds default bilingual rules for a school if it has no active rules yet.
func (r *BehaviorRepository) EnsureDefaultRules(ctx context.Context, schoolID string) error {
	if err := RequirePool(r.pool); err != nil {
		return err
	}
	var count int
	if err := r.pool.QueryRow(
		ctx,
		`SELECT COUNT(*) FROM classroom_behavior_rules WHERE school_id = $1 AND is_active = TRUE`,
		schoolID,
	).Scan(&count); err != nil {
		return err
	}
	if count > 0 {
		return nil
	}

	defaults := []struct {
		labelZh  string
		labelEn  string
		category string
		delta    int
		icon     string
	}{
		{"积极发言", "Active Participation", "positive", 1, "sparkles"},
		{"小组协作", "Great Teamwork", "positive", 2, "users"},
		{"专注听讲", "Focused Listening", "positive", 1, "star"},
		{"主动助人", "Helping Peers", "positive", 1, "heart"},
		{"需要专注", "Needs Focus", "needs_work", -1, "alert"},
	}

	now := time.Now().UTC()
	for _, d := range defaults {
		_, _ = r.pool.Exec(
			ctx,
			`INSERT INTO classroom_behavior_rules (
				id, school_id, class_id, label_zh, label_en, category, default_delta, icon, is_active, created_at, updated_at
			) VALUES ($1, $2, NULL, $3, $4, $5, $6, $7, TRUE, $8, $8)
			ON CONFLICT (id) DO NOTHING`,
			auth.NewID("cbr", 10), schoolID, d.labelZh, d.labelEn, d.category, d.delta, d.icon, now,
		)
	}
	return nil
}

func (r *BehaviorRepository) ListRules(ctx context.Context, schoolID, classID string) ([]BehaviorRule, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	rows, err := r.pool.Query(
		ctx,
		`SELECT id, school_id, class_id, label_zh, label_en, category, default_delta, icon, is_active, created_by, created_at, updated_at
		 FROM classroom_behavior_rules
		 WHERE school_id = $1 AND is_active = TRUE AND (class_id IS NULL OR class_id = $2)
		 ORDER BY CASE WHEN category = 'positive' THEN 0 ELSE 1 END, created_at ASC`,
		schoolID, classID,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	rules := make([]BehaviorRule, 0)
	for rows.Next() {
		var (
			rule      BehaviorRule
			createdAt time.Time
			updatedAt time.Time
		)
		if err := rows.Scan(
			&rule.ID, &rule.SchoolID, &rule.ClassID, &rule.LabelZh, &rule.LabelEn,
			&rule.Category, &rule.DefaultDelta, &rule.Icon, &rule.IsActive, &rule.CreatedBy,
			&createdAt, &updatedAt,
		); err != nil {
			return nil, err
		}
		rule.CreatedAt = FormatISO(createdAt)
		rule.UpdatedAt = FormatISO(updatedAt)
		rules = append(rules, rule)
	}
	return rules, rows.Err()
}

func (r *BehaviorRepository) FindRuleByID(ctx context.Context, ruleID string) (*BehaviorRule, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	var (
		rule      BehaviorRule
		createdAt time.Time
		updatedAt time.Time
	)
	err := r.pool.QueryRow(
		ctx,
		`SELECT id, school_id, class_id, label_zh, label_en, category, default_delta, icon, is_active, created_by, created_at, updated_at
		 FROM classroom_behavior_rules
		 WHERE id = $1 LIMIT 1`,
		ruleID,
	).Scan(
		&rule.ID, &rule.SchoolID, &rule.ClassID, &rule.LabelZh, &rule.LabelEn,
		&rule.Category, &rule.DefaultDelta, &rule.Icon, &rule.IsActive, &rule.CreatedBy,
		&createdAt, &updatedAt,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	rule.CreatedAt = FormatISO(createdAt)
	rule.UpdatedAt = FormatISO(updatedAt)
	return &rule, nil
}

func (r *BehaviorRepository) CreateRule(ctx context.Context, in BehaviorRuleInsert, now time.Time) (*BehaviorRule, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	_, err := r.pool.Exec(
		ctx,
		`INSERT INTO classroom_behavior_rules (
			id, school_id, class_id, label_zh, label_en, category, default_delta, icon, is_active, created_by, created_at, updated_at
		) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, TRUE, $9, $10, $10)`,
		in.ID, in.SchoolID, in.ClassID, in.LabelZh, in.LabelEn, in.Category, in.DefaultDelta, in.Icon, in.CreatedBy, now.UTC(),
	)
	if err != nil {
		return nil, err
	}
	return r.FindRuleByID(ctx, in.ID)
}

func (r *BehaviorRepository) DeleteRule(ctx context.Context, ruleID string) error {
	if err := RequirePool(r.pool); err != nil {
		return err
	}
	_, err := r.pool.Exec(ctx, `UPDATE classroom_behavior_rules SET is_active = FALSE, updated_at = NOW() WHERE id = $1`, ruleID)
	return err
}

func (r *BehaviorRepository) BulkInsertLogs(ctx context.Context, entries []BehaviorLogInsert, now time.Time) ([]BehaviorLog, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	if len(entries) == 0 {
		return make([]BehaviorLog, 0), nil
	}

	ts := now.UTC()
	insertedIDs := make([]string, 0, len(entries))
	if err := WithTx(ctx, r.pool, func(tx pgx.Tx) error {
		for _, e := range entries {
			id := e.ID
			if id == "" {
				id = auth.NewID("cbl", 12)
			}
			insertedIDs = append(insertedIDs, id)
			if _, err := tx.Exec(
				ctx,
				`INSERT INTO classroom_behavior_logs (
					id, school_id, class_id, student_user_id, teacher_user_id, timetable_slot_id,
					rule_id, label_zh, label_en, category, delta, comment, created_at
				) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
				id, e.SchoolID, e.ClassID, e.StudentUserID, e.TeacherUserID, e.TimetableSlotID,
				e.RuleID, e.LabelZh, e.LabelEn, e.Category, e.Delta, e.Comment, ts,
			); err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		return nil, err
	}

	return r.listLogsByIDs(ctx, insertedIDs)
}

const behaviorLogJoinSelect = `
SELECT l.id, l.school_id, l.class_id,
       COALESCE(gc.class_name, ''), COALESCE(gc.class_name_en, ''),
       l.student_user_id, COALESCE(s.display_name, ''), COALESCE(s.display_name_en, ''),
       l.teacher_user_id, COALESCE(t.display_name, ''), COALESCE(t.display_name_en, ''),
       COALESCE(l.timetable_slot_id, ''), l.rule_id, l.label_zh, l.label_en, l.category, l.delta, l.comment, l.created_at
FROM classroom_behavior_logs l
LEFT JOIN grades_classes gc ON gc.id = l.class_id
LEFT JOIN users s ON s.id = l.student_user_id
LEFT JOIN users t ON t.id = l.teacher_user_id`

func scanBehaviorLog(row pgx.Row) (*BehaviorLog, error) {
	var (
		l         BehaviorLog
		createdAt time.Time
	)
	err := row.Scan(
		&l.ID, &l.SchoolID, &l.ClassID,
		&l.ClassName, &l.ClassNameEn,
		&l.StudentUserID, &l.StudentName, &l.StudentNameEn,
		&l.TeacherUserID, &l.TeacherName, &l.TeacherNameEn,
		&l.TimetableSlotID, &l.RuleID, &l.LabelZh, &l.LabelEn, &l.Category, &l.Delta, &l.Comment, &createdAt,
	)
	if err != nil {
		return nil, err
	}
	l.CreatedAt = FormatISO(createdAt)
	return &l, nil
}

func (r *BehaviorRepository) listLogsByIDs(ctx context.Context, ids []string) ([]BehaviorLog, error) {
	rows, err := r.pool.Query(ctx, behaviorLogJoinSelect+` WHERE l.id = ANY($1) ORDER BY l.created_at DESC`, ids)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	list := make([]BehaviorLog, 0, len(ids))
	for rows.Next() {
		item, err := scanBehaviorLog(rows)
		if err != nil {
			return nil, err
		}
		list = append(list, *item)
	}
	return list, rows.Err()
}

func (r *BehaviorRepository) ListClassBehaviorLogs(ctx context.Context, classID string, limit int) ([]BehaviorLog, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	rows, err := r.pool.Query(
		ctx,
		behaviorLogJoinSelect+` WHERE l.class_id = $1 ORDER BY l.created_at DESC LIMIT $2`,
		classID, limit,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	list := make([]BehaviorLog, 0)
	for rows.Next() {
		item, err := scanBehaviorLog(rows)
		if err != nil {
			return nil, err
		}
		list = append(list, *item)
	}
	return list, rows.Err()
}

func (r *BehaviorRepository) ListClassStudentTotals(ctx context.Context, classID string) ([]StudentBehaviorTotal, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	rows, err := r.pool.Query(
		ctx,
		`SELECT ce.student_user_id, u.display_name, COALESCE(u.display_name_en, ''),
		        COALESCE(SUM(l.delta), 0)::int AS total_points,
		        COALESCE(COUNT(*) FILTER (WHERE l.category = 'positive'), 0)::int AS positive_count,
		        COALESCE(COUNT(*) FILTER (WHERE l.category = 'needs_work'), 0)::int AS needs_work_count
		 FROM class_enrollments ce
		 JOIN users u ON u.id = ce.student_user_id
		 LEFT JOIN classroom_behavior_logs l ON l.class_id = ce.class_id AND l.student_user_id = ce.student_user_id
		 WHERE ce.class_id = $1
		 GROUP BY ce.student_user_id, u.display_name, u.display_name_en
		 ORDER BY total_points DESC, u.display_name ASC`,
		classID,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	totals := make([]StudentBehaviorTotal, 0)
	for rows.Next() {
		var t StudentBehaviorTotal
		if err := rows.Scan(
			&t.StudentUserID, &t.StudentName, &t.StudentNameEn,
			&t.TotalPoints, &t.PositiveCount, &t.NeedsWorkCount,
		); err != nil {
			return nil, err
		}
		totals = append(totals, t)
	}
	return totals, rows.Err()
}

func (r *BehaviorRepository) ListStudentBehaviorLogs(ctx context.Context, studentUserID string, limit int) ([]BehaviorLog, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	if limit <= 0 || limit > 100 {
		limit = 30
	}
	rows, err := r.pool.Query(
		ctx,
		behaviorLogJoinSelect+` WHERE l.student_user_id = $1 ORDER BY l.created_at DESC LIMIT $2`,
		studentUserID, limit,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	list := make([]BehaviorLog, 0)
	for rows.Next() {
		item, err := scanBehaviorLog(rows)
		if err != nil {
			return nil, err
		}
		list = append(list, *item)
	}
	return list, rows.Err()
}

type StudentClassBehaviorProfile struct {
	TotalPoints    int           `json:"totalPoints"`
	PositiveCount  int           `json:"positiveCount"`
	NeedsWorkCount int           `json:"needsWorkCount"`
	RecentLogs     []BehaviorLog `json:"recentLogs"`
}

func (r *BehaviorRepository) GetStudentClassBehaviorProfile(
	ctx context.Context,
	classID, studentUserID string,
	limit int,
) (*StudentClassBehaviorProfile, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	if limit <= 0 || limit > 50 {
		limit = 10
	}

	profile := &StudentClassBehaviorProfile{
		RecentLogs: make([]BehaviorLog, 0),
	}

	if err := r.pool.QueryRow(
		ctx,
		`SELECT COALESCE(SUM(delta), 0)::int AS total_points,
		        COALESCE(COUNT(*) FILTER (WHERE category = 'positive'), 0)::int AS positive_count,
		        COALESCE(COUNT(*) FILTER (WHERE category = 'needs_work'), 0)::int AS needs_work_count
		 FROM classroom_behavior_logs
		 WHERE class_id = $1 AND student_user_id = $2`,
		classID, studentUserID,
	).Scan(&profile.TotalPoints, &profile.PositiveCount, &profile.NeedsWorkCount); err != nil {
		return nil, err
	}

	rows, err := r.pool.Query(
		ctx,
		behaviorLogJoinSelect+` WHERE l.class_id = $1 AND l.student_user_id = $2 ORDER BY l.created_at DESC LIMIT $3`,
		classID, studentUserID, limit,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	for rows.Next() {
		item, err := scanBehaviorLog(rows)
		if err != nil {
			return nil, err
		}
		profile.RecentLogs = append(profile.RecentLogs, *item)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}

	return profile, nil
}
