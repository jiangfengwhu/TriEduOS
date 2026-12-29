package repository

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
)

// TermReportCardRecord maps directly to term_report_cards joined with user/class display metadata.
type TermReportCardRecord struct {
	ID                         string          `json:"id"`
	SchoolID                   string          `json:"schoolId"`
	ClassID                    string          `json:"classId"`
	ClassName                  string          `json:"className"`
	ClassNameEn                string          `json:"classNameEn"`
	Subject                    string          `json:"subject"`
	SchoolName                 string          `json:"schoolName"`
	StudentUserID              string          `json:"studentId"`
	StudentName                string          `json:"studentName"`
	StudentNameEn              string          `json:"studentNameEn"`
	TermName                   string          `json:"termName"`
	TermType                   string          `json:"termType"`
	PeriodStart                *string         `json:"periodStart,omitempty"`
	PeriodEnd                  *string         `json:"periodEnd,omitempty"`
	Status                     string          `json:"status"`
	Snapshot                   json.RawMessage `json:"snapshot"`
	TeacherCommentZh           string          `json:"teacherCommentZh"`
	TeacherCommentEn           string          `json:"teacherCommentEn"`
	StrengthsZh                string          `json:"strengthsZh"`
	GrowthSuggestionsZh        string          `json:"growthSuggestionsZh"`
	CreatedByUserID            string          `json:"createdByUserId"`
	UpdatedByUserID            *string         `json:"updatedByUserId,omitempty"`
	PublishedByUserID          *string         `json:"publishedByUserId,omitempty"`
	PublishedByName            *string         `json:"publishedByName,omitempty"`
	PublishedAt                *string         `json:"publishedAt,omitempty"`
	RecalledAt                 *string         `json:"recalledAt,omitempty"`
	ParentAcknowledgedAt       *string         `json:"parentAcknowledgedAt,omitempty"`
	ParentAcknowledgedByUserID *string         `json:"parentAcknowledgedByUserId,omitempty"`
	ParentAcknowledgedByName   *string         `json:"parentAcknowledgedByName,omitempty"`
	CreatedAt                  string          `json:"createdAt"`
	UpdatedAt                  string          `json:"updatedAt"`
}

// UpsertTermReportCardDraft holds fields for batch-initializing or refreshing draft report cards.
type UpsertTermReportCardDraft struct {
	SchoolID        string
	ClassID         string
	StudentUserID   string
	TermName        string
	TermType        string
	PeriodStart     *string
	PeriodEnd       *string
	SnapshotJSON    []byte
	CreatedByUserID string
}

// ClassStudentAttendanceAggregate summarizes attendance records for one student in a class.
type ClassStudentAttendanceAggregate struct {
	Present int
	Late    int
	Absent  int
	Excused int
	Total   int
}

// ClassStudentBehaviorAggregate summarizes classroom behavior logs for one student in a class.
type ClassStudentBehaviorAggregate struct {
	PositiveCount     int
	NeedsSupportCount int
	TotalPoints       int
}

// TermReportCardRepository handles PostgreSQL persistence for term_report_cards.
type TermReportCardRepository struct {
	pool *pgxpool.Pool
}

// NewTermReportCardRepository constructs a TermReportCardRepository.
func NewTermReportCardRepository(pool *pgxpool.Pool) *TermReportCardRepository {
	return &TermReportCardRepository{pool: pool}
}

// Pool returns the underlying pgxpool.Pool.
func (r *TermReportCardRepository) Pool() *pgxpool.Pool {
	return r.pool
}

const termReportCardSelectColumns = `
	rc.id, rc.school_id, rc.class_id,
	COALESCE(gc.class_name, ''), COALESCE(gc.class_name_en, ''), COALESCE(gc.subject, ''),
	COALESCE(sc.name, ''),
	rc.student_user_id, COALESCE(stu.display_name, ''), COALESCE(stu.display_name_en, ''),
	rc.term_name, rc.term_type,
	CASE WHEN rc.period_start IS NOT NULL THEN TO_CHAR(rc.period_start, 'YYYY-MM-DD') ELSE NULL END,
	CASE WHEN rc.period_end IS NOT NULL THEN TO_CHAR(rc.period_end, 'YYYY-MM-DD') ELSE NULL END,
	rc.status, rc.snapshot_json,
	rc.teacher_comment_zh, rc.teacher_comment_en, rc.strengths_zh, rc.growth_suggestions_zh,
	rc.created_by_user_id, rc.updated_by_user_id, rc.published_by_user_id,
	pub.display_name,
	rc.published_at, rc.recalled_at,
	rc.parent_acknowledged_at, rc.parent_acknowledged_by_user_id, ack.display_name,
	rc.created_at, rc.updated_at
`

const termReportCardJoins = `
	FROM term_report_cards rc
	LEFT JOIN grades_classes gc ON gc.id = rc.class_id
	LEFT JOIN schools sc ON sc.id = rc.school_id
	LEFT JOIN users stu ON stu.id = rc.student_user_id
	LEFT JOIN users pub ON pub.id = rc.published_by_user_id
	LEFT JOIN users ack ON ack.id = rc.parent_acknowledged_by_user_id
`

func scanTermReportCardRow(row pgx.Row) (TermReportCardRecord, error) {
	var rec TermReportCardRecord
	var snapshotBytes []byte
	var publishedAt, recalledAt, parentAckAt *time.Time
	var createdAt, updatedAt time.Time
	err := row.Scan(
		&rec.ID, &rec.SchoolID, &rec.ClassID,
		&rec.ClassName, &rec.ClassNameEn, &rec.Subject,
		&rec.SchoolName,
		&rec.StudentUserID, &rec.StudentName, &rec.StudentNameEn,
		&rec.TermName, &rec.TermType,
		&rec.PeriodStart, &rec.PeriodEnd,
		&rec.Status, &snapshotBytes,
		&rec.TeacherCommentZh, &rec.TeacherCommentEn, &rec.StrengthsZh, &rec.GrowthSuggestionsZh,
		&rec.CreatedByUserID, &rec.UpdatedByUserID, &rec.PublishedByUserID,
		&rec.PublishedByName,
		&publishedAt, &recalledAt,
		&parentAckAt, &rec.ParentAcknowledgedByUserID, &rec.ParentAcknowledgedByName,
		&createdAt, &updatedAt,
	)
	if err != nil {
		return TermReportCardRecord{}, err
	}
	if len(snapshotBytes) == 0 {
		rec.Snapshot = json.RawMessage(`{}`)
	} else {
		rec.Snapshot = json.RawMessage(snapshotBytes)
	}
	rec.PublishedAt = FormatISOPtr(publishedAt)
	rec.RecalledAt = FormatISOPtr(recalledAt)
	rec.ParentAcknowledgedAt = FormatISOPtr(parentAckAt)
	rec.CreatedAt = FormatISO(createdAt)
	rec.UpdatedAt = FormatISO(updatedAt)
	return rec, nil
}

// ListByClass lists term report cards for a class, optionally filtered by termName.
func (r *TermReportCardRepository) ListByClass(ctx context.Context, schoolID, classID, termName string) ([]TermReportCardRecord, error) {
	if r == nil || r.pool == nil {
		return []TermReportCardRecord{}, nil
	}
	query := `SELECT ` + termReportCardSelectColumns + termReportCardJoins + `
		WHERE rc.school_id = $1 AND rc.class_id = $2`
	args := []any{schoolID, classID}
	if trimmed := strings.TrimSpace(termName); trimmed != "" {
		query += ` AND rc.term_name = $3`
		args = append(args, trimmed)
	}
	query += ` ORDER BY rc.updated_at DESC, COALESCE(stu.display_name, rc.student_user_id) ASC`

	rows, err := r.pool.Query(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]TermReportCardRecord, 0)
	for rows.Next() {
		rec, scanErr := scanTermReportCardRow(rows)
		if scanErr != nil {
			return nil, scanErr
		}
		out = append(out, rec)
	}
	return out, rows.Err()
}

// GetByID fetches a single term report card by ID.
func (r *TermReportCardRepository) GetByID(ctx context.Context, id string) (*TermReportCardRecord, error) {
	if r == nil || r.pool == nil {
		return nil, pgx.ErrNoRows
	}
	query := `SELECT ` + termReportCardSelectColumns + termReportCardJoins + ` WHERE rc.id = $1 LIMIT 1`
	rec, err := scanTermReportCardRow(r.pool.QueryRow(ctx, query, id))
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, nil
		}
		return nil, err
	}
	return &rec, nil
}

type termReportCardDraftKey struct {
	classID       string
	studentUserID string
	termName      string
}

// dedupeUpsertTermReportCardDrafts deduplicates drafts by the unique key
// (class_id, student_user_id, term_name), keeping the last draft for each key
// while preserving first-seen ordering so a single ON CONFLICT DO UPDATE statement
// never fails with "ON CONFLICT DO UPDATE command cannot affect row a second time".
func dedupeUpsertTermReportCardDrafts(drafts []UpsertTermReportCardDraft) []UpsertTermReportCardDraft {
	if len(drafts) <= 1 {
		return drafts
	}
	indexByKey := make(map[termReportCardDraftKey]int, len(drafts))
	deduped := make([]UpsertTermReportCardDraft, 0, len(drafts))
	for _, d := range drafts {
		key := termReportCardDraftKey{
			classID:       d.ClassID,
			studentUserID: d.StudentUserID,
			termName:      d.TermName,
		}
		if idx, exists := indexByKey[key]; exists {
			deduped[idx] = d
		} else {
			indexByKey[key] = len(deduped)
			deduped = append(deduped, d)
		}
	}
	return deduped
}

const upsertTermReportCardDraftBatchSQL = `INSERT INTO term_report_cards (
	id, school_id, class_id, student_user_id,
	term_name, term_type, period_start, period_end,
	status, snapshot_json, created_by_user_id, updated_by_user_id
)
SELECT
	u.id, u.school_id, u.class_id, u.student_user_id,
	u.term_name, u.term_type,
	NULLIF(u.period_start, '')::date,
	NULLIF(u.period_end, '')::date,
	'draft',
	u.snapshot_json::jsonb,
	u.created_by_user_id,
	u.created_by_user_id
FROM UNNEST(
	$1::text[],
	$2::text[],
	$3::text[],
	$4::text[],
	$5::text[],
	$6::text[],
	$7::text[],
	$8::text[],
	$9::text[],
	$10::text[]
) AS u(
	id, school_id, class_id, student_user_id,
	term_name, term_type, period_start, period_end,
	snapshot_json, created_by_user_id
)
ON CONFLICT (class_id, student_user_id, term_name) DO UPDATE
SET term_type = CASE WHEN term_report_cards.status = 'published' THEN term_report_cards.term_type ELSE EXCLUDED.term_type END,
    period_start = CASE WHEN term_report_cards.status = 'published' THEN term_report_cards.period_start ELSE EXCLUDED.period_start END,
    period_end = CASE WHEN term_report_cards.status = 'published' THEN term_report_cards.period_end ELSE EXCLUDED.period_end END,
    snapshot_json = CASE WHEN term_report_cards.status = 'published' THEN term_report_cards.snapshot_json ELSE EXCLUDED.snapshot_json END,
    updated_by_user_id = CASE WHEN term_report_cards.status = 'published' THEN term_report_cards.updated_by_user_id ELSE EXCLUDED.updated_by_user_id END,
    updated_at = CASE WHEN term_report_cards.status = 'published' THEN term_report_cards.updated_at ELSE NOW() END
RETURNING status`

// UpsertDraftBatch inserts or refreshes draft report cards in a single atomic UNNEST statement.
// Already-published report cards are NEVER overwritten so their frozen snapshots remain immutable.
func (r *TermReportCardRepository) UpsertDraftBatch(ctx context.Context, drafts []UpsertTermReportCardDraft) (int, int, error) {
	if r == nil || r.pool == nil || len(drafts) == 0 {
		return 0, 0, nil
	}

	uniqueDrafts := dedupeUpsertTermReportCardDrafts(drafts)
	n := len(uniqueDrafts)

	ids := make([]string, n)
	schoolIDs := make([]string, n)
	classIDs := make([]string, n)
	studentUserIDs := make([]string, n)
	termNames := make([]string, n)
	termTypes := make([]string, n)
	periodStarts := make([]*string, n)
	periodEnds := make([]*string, n)
	snapshotJSONs := make([]string, n)
	createdByUserIDs := make([]string, n)

	for i, d := range uniqueDrafts {
		ids[i] = auth.NewID("trc", 12)
		schoolIDs[i] = d.SchoolID
		classIDs[i] = d.ClassID
		studentUserIDs[i] = d.StudentUserID
		termNames[i] = d.TermName
		termTypes[i] = d.TermType
		if d.PeriodStart != nil {
			if trimmed := strings.TrimSpace(*d.PeriodStart); trimmed != "" {
				v := trimmed
				periodStarts[i] = &v
			}
		}
		if d.PeriodEnd != nil {
			if trimmed := strings.TrimSpace(*d.PeriodEnd); trimmed != "" {
				v := trimmed
				periodEnds[i] = &v
			}
		}
		if len(d.SnapshotJSON) > 0 {
			snapshotJSONs[i] = string(d.SnapshotJSON)
		} else {
			snapshotJSONs[i] = "{}"
		}
		createdByUserIDs[i] = d.CreatedByUserID
	}

	rows, err := r.pool.Query(
		ctx,
		upsertTermReportCardDraftBatchSQL,
		ids, schoolIDs, classIDs, studentUserIDs,
		termNames, termTypes, periodStarts, periodEnds,
		snapshotJSONs, createdByUserIDs,
	)
	if err != nil {
		return 0, 0, fmt.Errorf("upsert term report cards batch: %w", err)
	}
	defer rows.Close()

	createdOrUpdated := 0
	skippedPublished := 0
	for rows.Next() {
		var resultingStatus string
		if scanErr := rows.Scan(&resultingStatus); scanErr != nil {
			return 0, 0, fmt.Errorf("scan upserted term report card status: %w", scanErr)
		}
		if resultingStatus == "published" {
			skippedPublished++
		} else {
			createdOrUpdated++
		}
	}
	if err := rows.Err(); err != nil {
		return 0, 0, fmt.Errorf("iterate upserted term report cards: %w", err)
	}
	return createdOrUpdated, skippedPublished, nil
}

// UpdateComment updates editable teacher comments on a non-published report card.
func (r *TermReportCardRepository) UpdateComment(
	ctx context.Context,
	schoolID, classID, cardID string,
	commentZh, commentEn, strengthsZh, growthSuggestionsZh, updatedByUserID string,
) (*TermReportCardRecord, error) {
	if r == nil || r.pool == nil {
		return nil, pgx.ErrNoRows
	}
	tag, err := r.pool.Exec(
		ctx,
		`UPDATE term_report_cards
		 SET teacher_comment_zh = $1,
		     teacher_comment_en = $2,
		     strengths_zh = $3,
		     growth_suggestions_zh = $4,
		     updated_by_user_id = $5,
		     updated_at = NOW()
		 WHERE id = $6 AND school_id = $7 AND class_id = $8 AND status != 'published'`,
		commentZh, commentEn, strengthsZh, growthSuggestionsZh, updatedByUserID,
		cardID, schoolID, classID,
	)
	if err != nil {
		return nil, err
	}
	if tag.RowsAffected() == 0 {
		return nil, nil
	}
	return r.GetByID(ctx, cardID)
}

// PublishBatch transitions draft/recalled cards in a class to published and returns the newly published cards.
func (r *TermReportCardRepository) PublishBatch(
	ctx context.Context,
	schoolID, classID string,
	cardIDs []string,
	publishedByUserID string,
) ([]TermReportCardRecord, error) {
	if r == nil || r.pool == nil || len(cardIDs) == 0 {
		return []TermReportCardRecord{}, nil
	}
	rows, err := r.pool.Query(
		ctx,
		`UPDATE term_report_cards
		 SET status = 'published',
		     published_by_user_id = $1,
		     published_at = NOW(),
		     updated_by_user_id = $1,
		     updated_at = NOW()
		 WHERE school_id = $2 AND class_id = $3 AND id = ANY($4::text[]) AND status != 'published'
		 RETURNING id`,
		publishedByUserID, schoolID, classID, cardIDs,
	)
	if err != nil {
		return nil, err
	}
	publishedIDs := make([]string, 0, len(cardIDs))
	for rows.Next() {
		var id string
		if scanErr := rows.Scan(&id); scanErr == nil {
			publishedIDs = append(publishedIDs, id)
		}
	}
	rows.Close()
	if len(publishedIDs) == 0 {
		return []TermReportCardRecord{}, nil
	}

	q := `SELECT ` + termReportCardSelectColumns + termReportCardJoins + `
		WHERE rc.id = ANY($1::text[])
		ORDER BY COALESCE(stu.display_name, rc.student_user_id) ASC`
	recRows, err := r.pool.Query(ctx, q, publishedIDs)
	if err != nil {
		return nil, err
	}
	defer recRows.Close()

	out := make([]TermReportCardRecord, 0, len(publishedIDs))
	for recRows.Next() {
		rec, scanErr := scanTermReportCardRow(recRows)
		if scanErr != nil {
			return nil, scanErr
		}
		out = append(out, rec)
	}
	return out, recRows.Err()
}

// RecallCard transitions a published report card back to recalled for teacher revision.
func (r *TermReportCardRepository) RecallCard(
	ctx context.Context,
	schoolID, classID, cardID, actorUserID string,
) (*TermReportCardRecord, error) {
	if r == nil || r.pool == nil {
		return nil, pgx.ErrNoRows
	}
	tag, err := r.pool.Exec(
		ctx,
		`UPDATE term_report_cards
		 SET status = 'recalled',
		     recalled_at = NOW(),
		     updated_by_user_id = $1,
		     updated_at = NOW()
		 WHERE id = $2 AND school_id = $3 AND class_id = $4 AND status = 'published'`,
		actorUserID, cardID, schoolID, classID,
	)
	if err != nil {
		return nil, err
	}
	if tag.RowsAffected() == 0 {
		return nil, nil
	}
	return r.GetByID(ctx, cardID)
}

// ListPublishedForStudent returns only published report cards for a student in their school.
func (r *TermReportCardRepository) ListPublishedForStudent(ctx context.Context, schoolID, studentID string) ([]TermReportCardRecord, error) {
	if r == nil || r.pool == nil {
		return []TermReportCardRecord{}, nil
	}
	query := `SELECT ` + termReportCardSelectColumns + termReportCardJoins + `
		WHERE rc.school_id = $1 AND rc.student_user_id = $2 AND rc.status = 'published'
		ORDER BY COALESCE(rc.published_at, rc.updated_at) DESC, rc.term_name DESC`
	rows, err := r.pool.Query(ctx, query, schoolID, studentID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]TermReportCardRecord, 0)
	for rows.Next() {
		rec, scanErr := scanTermReportCardRow(rows)
		if scanErr != nil {
			return nil, scanErr
		}
		out = append(out, rec)
	}
	return out, rows.Err()
}

// AcknowledgeByParent records a parent's acknowledgement receipt on a published report card.
func (r *TermReportCardRepository) AcknowledgeByParent(
	ctx context.Context,
	schoolID, studentID, cardID, parentUserID string,
) (*TermReportCardRecord, error) {
	if r == nil || r.pool == nil {
		return nil, pgx.ErrNoRows
	}
	tag, err := r.pool.Exec(
		ctx,
		`UPDATE term_report_cards
		 SET parent_acknowledged_at = COALESCE(parent_acknowledged_at, NOW()),
		     parent_acknowledged_by_user_id = COALESCE(parent_acknowledged_by_user_id, $1),
		     updated_at = NOW()
		 WHERE id = $2 AND school_id = $3 AND student_user_id = $4 AND status = 'published'`,
		parentUserID, cardID, schoolID, studentID,
	)
	if err != nil {
		return nil, err
	}
	if tag.RowsAffected() == 0 {
		return nil, nil
	}
	return r.GetByID(ctx, cardID)
}

// IsParentLinkedToStudentInSchool checks parent_student_links with same-school isolation.
func (r *TermReportCardRepository) IsParentLinkedToStudentInSchool(ctx context.Context, schoolID, parentUserID, studentUserID string) (bool, error) {
	if r == nil || r.pool == nil {
		return false, nil
	}
	var ok bool
	err := r.pool.QueryRow(
		ctx,
		`SELECT EXISTS (
			SELECT 1
			FROM parent_student_links psl
			JOIN users stu ON stu.id = psl.student_user_id
			JOIN users par ON par.id = psl.parent_user_id
			WHERE psl.parent_user_id = $1
			  AND psl.student_user_id = $2
			  AND stu.school_id = $3
			  AND par.school_id = $3
		)`,
		parentUserID, studentUserID, schoolID,
	).Scan(&ok)
	return ok, err
}

// ListParentIDsByStudentIDs batch-loads linked parent user IDs for a list of students in a school.
func (r *TermReportCardRepository) ListParentIDsByStudentIDs(ctx context.Context, schoolID string, studentIDs []string) (map[string][]string, error) {
	result := make(map[string][]string, len(studentIDs))
	if r == nil || r.pool == nil || len(studentIDs) == 0 {
		return result, nil
	}
	rows, err := r.pool.Query(
		ctx,
		`SELECT psl.student_user_id, psl.parent_user_id
		 FROM parent_student_links psl
		 JOIN users par ON par.id = psl.parent_user_id
		 WHERE psl.student_user_id = ANY($1::text[]) AND par.school_id = $2`,
		studentIDs, schoolID,
	)
	if err != nil {
		return result, err
	}
	defer rows.Close()

	for rows.Next() {
		var stuID, parID string
		if scanErr := rows.Scan(&stuID, &parID); scanErr == nil {
			result[stuID] = append(result[stuID], parID)
		}
	}
	return result, rows.Err()
}

// BatchLoadClassAttendanceSummary aggregates attendance per student in a class (optional date window).
func (r *TermReportCardRepository) BatchLoadClassAttendanceSummary(
	ctx context.Context,
	classID string,
	studentIDs []string,
	periodStart, periodEnd *string,
) (map[string]ClassStudentAttendanceAggregate, error) {
	out := make(map[string]ClassStudentAttendanceAggregate, len(studentIDs))
	if r == nil || r.pool == nil || len(studentIDs) == 0 {
		return out, nil
	}
	query := `SELECT student_user_id, status, COUNT(*)
		FROM attendance_records
		WHERE class_id = $1 AND student_user_id = ANY($2::text[])`
	args := []any{classID, studentIDs}
	idx := 3
	if periodStart != nil && strings.TrimSpace(*periodStart) != "" {
		query += fmt.Sprintf(` AND record_date >= $%d`, idx)
		args = append(args, strings.TrimSpace(*periodStart))
		idx++
	}
	if periodEnd != nil && strings.TrimSpace(*periodEnd) != "" {
		query += fmt.Sprintf(` AND record_date <= $%d`, idx)
		args = append(args, strings.TrimSpace(*periodEnd))
	}
	query += ` GROUP BY student_user_id, status`

	rows, err := r.pool.Query(ctx, query, args...)
	if err != nil {
		return out, err
	}
	defer rows.Close()

	for rows.Next() {
		var stuID, status string
		var cnt int
		if scanErr := rows.Scan(&stuID, &status, &cnt); scanErr == nil {
			agg := out[stuID]
			switch status {
			case "present":
				agg.Present += cnt
			case "late":
				agg.Late += cnt
			case "absent":
				agg.Absent += cnt
			case "excused":
				agg.Excused += cnt
			}
			agg.Total += cnt
			out[stuID] = agg
		}
	}
	return out, rows.Err()
}

// BatchLoadClassBehaviorSummary aggregates classroom behavior logs per student in a class.
func (r *TermReportCardRepository) BatchLoadClassBehaviorSummary(
	ctx context.Context,
	classID string,
	studentIDs []string,
	periodStart, periodEnd *string,
) (map[string]ClassStudentBehaviorAggregate, error) {
	out := make(map[string]ClassStudentBehaviorAggregate, len(studentIDs))
	if r == nil || r.pool == nil || len(studentIDs) == 0 {
		return out, nil
	}
	query := `SELECT student_user_id, category, COUNT(*), COALESCE(SUM(delta), 0)
		FROM classroom_behavior_logs
		WHERE class_id = $1 AND student_user_id = ANY($2::text[])`
	args := []any{classID, studentIDs}
	idx := 3
	if periodStart != nil && strings.TrimSpace(*periodStart) != "" {
		query += fmt.Sprintf(` AND created_at >= $%d::date`, idx)
		args = append(args, strings.TrimSpace(*periodStart))
		idx++
	}
	if periodEnd != nil && strings.TrimSpace(*periodEnd) != "" {
		query += fmt.Sprintf(` AND created_at < ($%d::date + INTERVAL '1 day')`, idx)
		args = append(args, strings.TrimSpace(*periodEnd))
	}
	query += ` GROUP BY student_user_id, category`

	rows, err := r.pool.Query(ctx, query, args...)
	if err != nil {
		return out, err
	}
	defer rows.Close()

	for rows.Next() {
		var stuID, category string
		var cnt, pts int
		if scanErr := rows.Scan(&stuID, &category, &cnt, &pts); scanErr == nil {
			agg := out[stuID]
			if category == "positive" {
				agg.PositiveCount += cnt
			} else {
				agg.NeedsSupportCount += cnt
			}
			agg.TotalPoints += pts
			out[stuID] = agg
		}
	}
	return out, rows.Err()
}

// BatchLoadStudentWeakKnowledgePoints loads top unmastered mistake knowledge points per student.
func (r *TermReportCardRepository) BatchLoadStudentWeakKnowledgePoints(
	ctx context.Context,
	studentIDs []string,
) (map[string][]string, error) {
	out := make(map[string][]string, len(studentIDs))
	if r == nil || r.pool == nil || len(studentIDs) == 0 {
		return out, nil
	}
	rows, err := r.pool.Query(
		ctx,
		`SELECT student_user_id, knowledge_point, COUNT(*) AS cnt
		 FROM student_mistakes
		 WHERE student_user_id = ANY($1::text[])
		   AND mastery_status IN ('unmastered', 'reviewing', 'new')
		   AND COALESCE(TRIM(knowledge_point), '') != ''
		 GROUP BY student_user_id, knowledge_point
		 ORDER BY student_user_id ASC, cnt DESC`,
		studentIDs,
	)
	if err != nil {
		return out, err
	}
	defer rows.Close()

	for rows.Next() {
		var stuID, kp string
		var cnt int
		if scanErr := rows.Scan(&stuID, &kp, &cnt); scanErr == nil {
			if len(out[stuID]) < 5 {
				out[stuID] = append(out[stuID], strings.TrimSpace(kp))
			}
		}
	}
	return out, rows.Err()
}

// GetClassAndSchoolInfo loads class subject and school name for snapshot headers.
func (r *TermReportCardRepository) GetClassAndSchoolInfo(ctx context.Context, classID string) (schoolID, schoolName, className, classNameEn, subject string, err error) {
	if r == nil || r.pool == nil {
		return "", "", "", "", "", pgx.ErrNoRows
	}
	err = r.pool.QueryRow(
		ctx,
		`SELECT gc.school_id, COALESCE(sc.name, ''), gc.class_name, gc.class_name_en, COALESCE(gc.subject, '')
		 FROM grades_classes gc
		 LEFT JOIN schools sc ON sc.id = gc.school_id
		 WHERE gc.id = $1 LIMIT 1`,
		classID,
	).Scan(&schoolID, &schoolName, &className, &classNameEn, &subject)
	return
}
