package repository

import (
	"context"
	"encoding/json"
	"errors"
	"math"
	"strings"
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

// ============================================================================
// Parent Encouragements (Classroom Highlights & Assignment Sticker Loop)
// ============================================================================

type ParentEncouragement struct {
	ID            string `json:"id"`
	SchoolID      string `json:"schoolId"`
	StudentUserID string `json:"studentUserId"`
	ParentUserID  string `json:"parentUserId"`
	ParentName    string `json:"parentName"`
	ParentNameEn  string `json:"parentNameEn"`
	TargetType    string `json:"targetType"`   // behavior_log | assignment
	TargetID      string `json:"targetId"`
	ReactionType  string `json:"reactionType"` // flower | heart | clap
	Note          string `json:"note"`
	CreatedAt     string `json:"createdAt"`
	UpdatedAt     string `json:"updatedAt"`
}

type ParentEncouragementUpsert struct {
	ID            string
	SchoolID      string
	StudentUserID string
	ParentUserID  string
	TargetType    string
	TargetID      string
	ReactionType  string
	Note          string
}

type ParentEncouragementSummary struct {
	TotalCount  int                   `json:"totalCount"`
	FlowerCount int                   `json:"flowerCount"`
	HeartCount  int                   `json:"heartCount"`
	ClapCount   int                   `json:"clapCount"`
	MyReactions map[string]string     `json:"myReactions,omitempty"`
	MyNote      string                `json:"myNote,omitempty"`
	RecentNotes []ParentEncouragement `json:"recentNotes"`
}

// BuildEncouragementSummary aggregates encouragement rows for a single target.
func BuildEncouragementSummary(items []ParentEncouragement, viewerParentID string) ParentEncouragementSummary {
	summary := ParentEncouragementSummary{
		MyReactions: make(map[string]string),
		RecentNotes: make([]ParentEncouragement, 0),
	}
	for _, item := range items {
		summary.TotalCount++
		switch item.ReactionType {
		case "flower":
			summary.FlowerCount++
		case "heart":
			summary.HeartCount++
		case "clap":
			summary.ClapCount++
		}
		if viewerParentID != "" && item.ParentUserID == viewerParentID {
			summary.MyReactions[item.ReactionType] = item.ID
			if item.Note != "" && summary.MyNote == "" {
				summary.MyNote = item.Note
			}
		}
		if item.Note != "" && len(summary.RecentNotes) < 5 {
			summary.RecentNotes = append(summary.RecentNotes, item)
		}
	}
	if len(summary.MyReactions) == 0 {
		summary.MyReactions = nil
	}
	return summary
}

const parentEncouragementJoinSelect = `
SELECT e.id, e.school_id, e.student_user_id, e.parent_user_id,
       COALESCE(p.display_name, ''), COALESCE(p.display_name_en, ''),
       e.target_type, e.target_id, e.reaction_type, e.note, e.created_at, e.updated_at
FROM parent_encouragements e
LEFT JOIN users p ON p.id = e.parent_user_id`

func scanParentEncouragement(row pgx.Row) (*ParentEncouragement, error) {
	var (
		e         ParentEncouragement
		createdAt time.Time
		updatedAt time.Time
	)
	err := row.Scan(
		&e.ID, &e.SchoolID, &e.StudentUserID, &e.ParentUserID,
		&e.ParentName, &e.ParentNameEn,
		&e.TargetType, &e.TargetID, &e.ReactionType, &e.Note, &createdAt, &updatedAt,
	)
	if err != nil {
		return nil, err
	}
	e.CreatedAt = FormatISO(createdAt)
	e.UpdatedAt = FormatISO(updatedAt)
	return &e, nil
}

// UpsertParentEncouragement inserts or idempotently updates a parent's sticker/note on a target.
func (r *BehaviorRepository) UpsertParentEncouragement(
	ctx context.Context,
	in ParentEncouragementUpsert,
	now time.Time,
) (*ParentEncouragement, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	ts := now.UTC()
	var persistedID string
	err := r.pool.QueryRow(
		ctx,
		`INSERT INTO parent_encouragements (
			id, school_id, student_user_id, parent_user_id,
			target_type, target_id, reaction_type, note, created_at, updated_at
		) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9)
		ON CONFLICT (parent_user_id, target_type, target_id, reaction_type)
		DO UPDATE SET
			note = CASE WHEN EXCLUDED.note <> '' THEN EXCLUDED.note ELSE parent_encouragements.note END,
			updated_at = EXCLUDED.updated_at
		RETURNING id`,
		in.ID, in.SchoolID, in.StudentUserID, in.ParentUserID,
		in.TargetType, in.TargetID, in.ReactionType, in.Note, ts,
	).Scan(&persistedID)
	if err != nil {
		return nil, err
	}
	return r.FindParentEncouragementByID(ctx, persistedID)
}

func (r *BehaviorRepository) FindParentEncouragementByID(ctx context.Context, id string) (*ParentEncouragement, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	row := r.pool.QueryRow(ctx, parentEncouragementJoinSelect+` WHERE e.id = $1 LIMIT 1`, id)
	item, err := scanParentEncouragement(row)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return item, nil
}

func (r *BehaviorRepository) DeleteParentEncouragement(ctx context.Context, id, parentUserID, studentUserID string) (bool, error) {
	if err := RequirePool(r.pool); err != nil {
		return false, err
	}
	tag, err := r.pool.Exec(
		ctx,
		`DELETE FROM parent_encouragements WHERE id = $1 AND parent_user_id = $2 AND student_user_id = $3`,
		id, parentUserID, studentUserID,
	)
	if err != nil {
		return false, err
	}
	return tag.RowsAffected() > 0, nil
}

func (r *BehaviorRepository) ListEncouragementsForTarget(
	ctx context.Context,
	studentUserID, targetType, targetID string,
) ([]ParentEncouragement, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	rows, err := r.pool.Query(
		ctx,
		parentEncouragementJoinSelect+` WHERE e.student_user_id = $1 AND e.target_type = $2 AND e.target_id = $3 ORDER BY e.updated_at DESC, e.created_at DESC`,
		studentUserID, targetType, targetID,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	list := make([]ParentEncouragement, 0)
	for rows.Next() {
		item, err := scanParentEncouragement(rows)
		if err != nil {
			return nil, err
		}
		list = append(list, *item)
	}
	return list, rows.Err()
}

func (r *BehaviorRepository) ListStudentEncouragements(
	ctx context.Context,
	studentUserID string,
	limit int,
) ([]ParentEncouragement, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	if limit <= 0 || limit > 200 {
		limit = 60
	}
	rows, err := r.pool.Query(
		ctx,
		parentEncouragementJoinSelect+` WHERE e.student_user_id = $1 ORDER BY e.updated_at DESC, e.created_at DESC LIMIT $2`,
		studentUserID, limit,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	list := make([]ParentEncouragement, 0)
	for rows.Next() {
		item, err := scanParentEncouragement(rows)
		if err != nil {
			return nil, err
		}
		list = append(list, *item)
	}
	return list, rows.Err()
}

// ListPositiveStudentBehaviorLogs returns ONLY positive classroom praises for a single student.
func (r *BehaviorRepository) ListPositiveStudentBehaviorLogs(
	ctx context.Context,
	studentUserID string,
	limit int,
) ([]BehaviorLog, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	if limit <= 0 || limit > 100 {
		limit = 30
	}
	rows, err := r.pool.Query(
		ctx,
		behaviorLogJoinSelect+` WHERE l.student_user_id = $1 AND l.category = 'positive' ORDER BY l.created_at DESC LIMIT $2`,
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

// VerifyBehaviorLogTarget checks that a behavior log exists, belongs to the student, and is positive.
func (r *BehaviorRepository) VerifyBehaviorLogTarget(ctx context.Context, logID, studentUserID string) (bool, error) {
	if err := RequirePool(r.pool); err != nil {
		return false, err
	}
	var exists bool
	err := r.pool.QueryRow(
		ctx,
		`SELECT EXISTS (
			SELECT 1 FROM classroom_behavior_logs
			WHERE id = $1 AND student_user_id = $2 AND category = 'positive'
		)`,
		logID, studentUserID,
	).Scan(&exists)
	return exists, err
}

// VerifyAssignmentTarget checks that an assignment belongs to a class the student is enrolled in.
func (r *BehaviorRepository) VerifyAssignmentTarget(ctx context.Context, assignmentID, studentUserID string) (bool, error) {
	if err := RequirePool(r.pool); err != nil {
		return false, err
	}
	var exists bool
	err := r.pool.QueryRow(
		ctx,
		`SELECT EXISTS (
			SELECT 1 FROM assignments a
			JOIN class_enrollments ce ON ce.class_id = a.class_id
			WHERE a.id = $1 AND ce.student_user_id = $2 AND a.deleted_at IS NULL
		)`,
		assignmentID, studentUserID,
	).Scan(&exists)
	return exists, err
}

// ============================================================================
// Home-School Loopback Aggregations (Desensitized / Privacy-Preserving)
// ============================================================================

// BehaviorLogEncouragementStat stores desensitized parent encouragement counts for a single behavior log.
// Privacy guardrail: never includes private parent-to-child note text.
type BehaviorLogEncouragementStat struct {
	TargetID           string `json:"targetId"`
	EncouragementCount int    `json:"encouragementCount"`
	FlowerCount        int    `json:"flowerCount"`
	HeartCount         int    `json:"heartCount"`
	ClapCount          int    `json:"clapCount"`
	HasParentNote      bool   `json:"hasParentNote"`
}

// StudentEncouragement30DaySummary stores desensitized 30-day parent encouragement counts for a student.
type StudentEncouragement30DaySummary struct {
	TotalCount        int `json:"totalCount"`
	FlowerCount       int `json:"flowerCount"`
	HeartCount        int `json:"heartCount"`
	ClapCount         int `json:"clapCount"`
	NotedCount        int `json:"notedCount"`
	ActiveParentCount int `json:"activeParentCount"`
}

// ClassHomeSchoolLoopbackSummary stores desensitized class-level weekly companion checklist
// and classroom praise encouragement resonance metrics (no student rankings, no private notes).
type ClassHomeSchoolLoopbackSummary struct {
	EnrolledStudentCount          int      `json:"enrolledStudentCount"`
	WeeklyReportStudentCount      int      `json:"weeklyReportStudentCount"`
	ChecklistActiveStudentCount   int      `json:"checklistActiveStudentCount"`
	WeeklyChecklistParticipatePct float64  `json:"weeklyChecklistParticipationRate"`
	WeeklyChecklistAvgCompletePct float64  `json:"weeklyChecklistAvgCompletionRate"`
	RecentPositivePraiseCount     int      `json:"recentPositivePraiseCount"`
	EncouragedPraiseCount         int      `json:"encouragedPraiseCount"`
	PraiseEncouragementRatePct    float64  `json:"praiseEncouragementResponseRate"`
	TotalEncouragementCount       int      `json:"totalEncouragementCount"`
	TopResonantLabels             []string `json:"topResonantLabels"`
}

// ParseWeeklyChecklistProgress safely parses checklist_state_json and parent_tips_json
// and computes deduplicated completed count, total tips count, and completion rate (0-100).
func ParseWeeklyChecklistProgress(checklistJSON, tipsJSON string) (completedCount, totalCount int, completionRate float64) {
	var tips []string
	if trimmed := strings.TrimSpace(tipsJSON); trimmed != "" {
		if err := json.Unmarshal([]byte(trimmed), &tips); err == nil {
			for _, tip := range tips {
				if strings.TrimSpace(tip) != "" {
					totalCount++
				}
			}
		}
	}

	var checked []string
	if trimmed := strings.TrimSpace(checklistJSON); trimmed != "" {
		if err := json.Unmarshal([]byte(trimmed), &checked); err == nil {
			seen := make(map[string]struct{}, len(checked))
			for _, id := range checked {
				norm := strings.TrimSpace(id)
				if norm == "" {
					continue
				}
				if _, dup := seen[norm]; dup {
					continue
				}
				seen[norm] = struct{}{}
				completedCount++
			}
		}
	}

	if totalCount > 0 {
		if completedCount > totalCount {
			completedCount = totalCount
		}
		completionRate = math.Round((float64(completedCount)/float64(totalCount))*1000.0) / 10.0
	}
	return completedCount, totalCount, completionRate
}

// GetBehaviorLogEncouragementStats returns desensitized parent encouragement counts for the given behavior log IDs.
func (r *BehaviorRepository) GetBehaviorLogEncouragementStats(
	ctx context.Context,
	studentUserID string,
	logIDs []string,
) (map[string]BehaviorLogEncouragementStat, error) {
	result := make(map[string]BehaviorLogEncouragementStat)
	if len(logIDs) == 0 {
		return result, nil
	}
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}

	rows, err := r.pool.Query(
		ctx,
		`SELECT target_id,
		        COUNT(*)::int AS total_cnt,
		        COALESCE(COUNT(*) FILTER (WHERE reaction_type = 'flower'), 0)::int AS flower_cnt,
		        COALESCE(COUNT(*) FILTER (WHERE reaction_type = 'heart'), 0)::int AS heart_cnt,
		        COALESCE(COUNT(*) FILTER (WHERE reaction_type = 'clap'), 0)::int AS clap_cnt,
		        COALESCE(BOOL_OR(BTRIM(note) <> ''), FALSE) AS has_note
		 FROM parent_encouragements
		 WHERE student_user_id = $1
		   AND target_type = 'behavior_log'
		   AND target_id = ANY($2)
		 GROUP BY target_id`,
		studentUserID, logIDs,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	for rows.Next() {
		var stat BehaviorLogEncouragementStat
		if err := rows.Scan(
			&stat.TargetID,
			&stat.EncouragementCount,
			&stat.FlowerCount,
			&stat.HeartCount,
			&stat.ClapCount,
			&stat.HasParentNote,
		); err != nil {
			return nil, err
		}
		result[stat.TargetID] = stat
	}
	return result, rows.Err()
}

// GetStudentEncouragementSummary returns desensitized parent encouragement counts for a student since the given time.
func (r *BehaviorRepository) GetStudentEncouragementSummary(
	ctx context.Context,
	schoolID, studentUserID string,
	since time.Time,
) (*StudentEncouragement30DaySummary, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	summary := &StudentEncouragement30DaySummary{}
	err := r.pool.QueryRow(
		ctx,
		`SELECT COUNT(*)::int AS total_cnt,
		        COALESCE(COUNT(*) FILTER (WHERE reaction_type = 'flower'), 0)::int AS flower_cnt,
		        COALESCE(COUNT(*) FILTER (WHERE reaction_type = 'heart'), 0)::int AS heart_cnt,
		        COALESCE(COUNT(*) FILTER (WHERE reaction_type = 'clap'), 0)::int AS clap_cnt,
		        COALESCE(COUNT(*) FILTER (WHERE BTRIM(note) <> ''), 0)::int AS noted_cnt,
		        COALESCE(COUNT(DISTINCT parent_user_id), 0)::int AS active_parent_cnt
		 FROM parent_encouragements
		 WHERE school_id = $1
		   AND student_user_id = $2
		   AND created_at >= $3`,
		schoolID, studentUserID, since.UTC(),
	).Scan(
		&summary.TotalCount,
		&summary.FlowerCount,
		&summary.HeartCount,
		&summary.ClapCount,
		&summary.NotedCount,
		&summary.ActiveParentCount,
	)
	if err != nil {
		return nil, err
	}
	return summary, nil
}

// GetClassHomeSchoolLoopbackSummary aggregates desensitized class-level weekly companion checklist
// participation/completion rates and classroom praise encouragement response rates.
func (r *BehaviorRepository) GetClassHomeSchoolLoopbackSummary(
	ctx context.Context,
	schoolID, classID string,
	since time.Time,
) (*ClassHomeSchoolLoopbackSummary, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}

	out := &ClassHomeSchoolLoopbackSummary{
		TopResonantLabels: make([]string, 0),
	}

	// 1. Enrolled student count
	if err := r.pool.QueryRow(
		ctx,
		`SELECT COUNT(DISTINCT student_user_id)::int FROM class_enrollments WHERE class_id = $1`,
		classID,
	).Scan(&out.EnrolledStudentCount); err != nil {
		return nil, err
	}

	// 2. Latest weekly report per enrolled student within school (desensitized checklist aggregation)
	wrRows, err := r.pool.Query(
		ctx,
		`SELECT DISTINCT ON (pwr.student_user_id)
		        COALESCE(pwr.checklist_state_json, '[]'),
		        COALESCE(pwr.parent_tips_json, '[]')
		 FROM parent_weekly_reports pwr
		 JOIN class_enrollments ce ON ce.student_user_id = pwr.student_user_id
		 WHERE ce.class_id = $1
		   AND pwr.school_id = $2
		   AND pwr.created_at >= $3
		 ORDER BY pwr.student_user_id, pwr.created_at DESC`,
		classID, schoolID, since.UTC(),
	)
	if err != nil {
		return nil, err
	}
	var rateSum float64
	var rateDenom int
	for wrRows.Next() {
		var checklistJSON, tipsJSON string
		if scanErr := wrRows.Scan(&checklistJSON, &tipsJSON); scanErr != nil {
			wrRows.Close()
			return nil, scanErr
		}
		out.WeeklyReportStudentCount++
		completed, total, rate := ParseWeeklyChecklistProgress(checklistJSON, tipsJSON)
		if completed > 0 {
			out.ChecklistActiveStudentCount++
		}
		if total > 0 {
			rateSum += rate
			rateDenom++
		}
	}
	wrRows.Close()
	if err := wrRows.Err(); err != nil {
		return nil, err
	}

	if out.EnrolledStudentCount > 0 {
		out.WeeklyChecklistParticipatePct = math.Round((float64(out.ChecklistActiveStudentCount)/float64(out.EnrolledStudentCount))*1000.0) / 10.0
	}
	if rateDenom > 0 {
		out.WeeklyChecklistAvgCompletePct = math.Round((rateSum/float64(rateDenom))*10.0) / 10.0
	}

	// 3. Classroom positive praise encouragement response rate within window
	if err := r.pool.QueryRow(
		ctx,
		`SELECT COUNT(DISTINCT l.id)::int AS praise_cnt,
		        COUNT(DISTINCT CASE WHEN e.id IS NOT NULL THEN l.id END)::int AS encouraged_praise_cnt,
		        COUNT(e.id)::int AS total_enc_cnt
		 FROM classroom_behavior_logs l
		 LEFT JOIN parent_encouragements e
		   ON e.target_type = 'behavior_log'
		  AND e.target_id = l.id
		  AND e.school_id = l.school_id
		 WHERE l.class_id = $1
		   AND l.school_id = $2
		   AND l.category = 'positive'
		   AND l.created_at >= $3`,
		classID, schoolID, since.UTC(),
	).Scan(
		&out.RecentPositivePraiseCount,
		&out.EncouragedPraiseCount,
		&out.TotalEncouragementCount,
	); err != nil {
		return nil, err
	}

	if out.RecentPositivePraiseCount > 0 {
		out.PraiseEncouragementRatePct = math.Round((float64(out.EncouragedPraiseCount)/float64(out.RecentPositivePraiseCount))*1000.0) / 10.0
	}

	// 4. Top 3 resonant positive praise themes (aggregated label only, no student/parent PII)
	themeRows, err := r.pool.Query(
		ctx,
		`SELECT l.label_zh
		 FROM classroom_behavior_logs l
		 JOIN parent_encouragements e
		   ON e.target_type = 'behavior_log'
		  AND e.target_id = l.id
		  AND e.school_id = l.school_id
		 WHERE l.class_id = $1
		   AND l.school_id = $2
		   AND l.category = 'positive'
		   AND l.created_at >= $3
		   AND BTRIM(l.label_zh) <> ''
		 GROUP BY l.label_zh
		 ORDER BY COUNT(e.id) DESC, l.label_zh ASC
		 LIMIT 3`,
		classID, schoolID, since.UTC(),
	)
	if err == nil {
		for themeRows.Next() {
			var label string
			if themeRows.Scan(&label) == nil && strings.TrimSpace(label) != "" {
				out.TopResonantLabels = append(out.TopResonantLabels, strings.TrimSpace(label))
			}
		}
		themeRows.Close()
	}

	return out, nil
}

