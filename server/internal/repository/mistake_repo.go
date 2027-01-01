package repository

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
)

type MistakeRepository struct {
	pool *pgxpool.Pool
}

func NewMistakeRepository(pool *pgxpool.Pool) *MistakeRepository {
	return &MistakeRepository{pool: pool}
}

func (r *MistakeRepository) Pool() *pgxpool.Pool {
	return r.pool
}

type MistakeRow struct {
	ID                string
	SchoolID          string
	StudentUserID     string
	ClassID           *string
	CourseID          *string
	AssignmentID      *string
	SubmissionID      *string
	Subject           string
	KnowledgePoint    string
	QuestionText      string
	StudentAnswer     string
	CorrectAnswer     string
	ErrorReason       string
	Difficulty        string
	MasteryStatus     string
	Notes             string
	SourceType        string
	PracticeCount     int
	LastPracticedAt   *time.Time
	TextbookID        *string
	ChapterID         *string
	SourcePage        *int
	TextbookTitle     *string
	TextbookTitleEn   *string
	ChapterTitle      *string
	ChapterTitleEn    *string
	ImageKey          *string
	DueAt             *time.Time
	FSRSState         int
	FSRSStability     float64
	FSRSDifficulty    float64
	FSRSReps          int
	FSRSLapses        int
	FSRSScheduledDays int
	FSRSLearningSteps int
	FSRSLastReviewAt  *time.Time
	CreatedAt         time.Time
	UpdatedAt         time.Time
}

const mistakeSelectCols = `
	m.id, m.school_id, m.student_user_id, m.class_id, m.course_id, m.assignment_id, m.submission_id,
	m.subject, m.knowledge_point, m.question_text, m.student_answer, m.correct_answer, m.error_reason,
	m.difficulty, m.mastery_status, m.notes, m.source_type, m.practice_count, m.last_practiced_at,
	m.textbook_id, m.chapter_id, m.source_page, tb.title_zh, tb.title_en, tc.title_zh, tc.title_en, m.image_key, m.due_at,
	m.fsrs_state, m.fsrs_stability, m.fsrs_difficulty, m.fsrs_reps, m.fsrs_lapses,
	m.fsrs_scheduled_days, m.fsrs_learning_steps, m.fsrs_last_review_at,
	m.created_at, m.updated_at
`

const mistakeFromJoin = `
	FROM student_mistakes m
	LEFT JOIN textbooks tb ON tb.id = m.textbook_id
	LEFT JOIN textbook_chapters tc ON tc.id = m.chapter_id
`

func scanMistakeRow(row pgx.Row) (*MistakeRow, error) {
	var m MistakeRow
	if err := row.Scan(
		&m.ID, &m.SchoolID, &m.StudentUserID, &m.ClassID, &m.CourseID, &m.AssignmentID, &m.SubmissionID,
		&m.Subject, &m.KnowledgePoint, &m.QuestionText, &m.StudentAnswer, &m.CorrectAnswer, &m.ErrorReason,
		&m.Difficulty, &m.MasteryStatus, &m.Notes, &m.SourceType, &m.PracticeCount, &m.LastPracticedAt,
		&m.TextbookID, &m.ChapterID, &m.SourcePage, &m.TextbookTitle, &m.TextbookTitleEn, &m.ChapterTitle, &m.ChapterTitleEn, &m.ImageKey, &m.DueAt,
		&m.FSRSState, &m.FSRSStability, &m.FSRSDifficulty, &m.FSRSReps, &m.FSRSLapses,
		&m.FSRSScheduledDays, &m.FSRSLearningSteps, &m.FSRSLastReviewAt,
		&m.CreatedAt, &m.UpdatedAt,
	); err != nil {
		return nil, err
	}
	return &m, nil
}

const (
	DefaultMistakePageLimit = 50
	MaxMistakePageLimit     = 200
)

type MistakeFilter struct {
	Subject       string
	MasteryStatus string
	Difficulty    string
	Q             string
	DueOnly       bool
	Limit         int
	Offset        int
	Cursor        string
}

type MistakePageResult struct {
	Items      []MistakeRow
	Total      int
	Limit      int
	Offset     int
	HasMore    bool
	NextCursor string
}

type mistakeCursorPayload struct {
	Mode      string `json:"m"`
	UpdatedAt string `json:"u,omitempty"`
	DueAt     string `json:"d,omitempty"`
	DueNull   bool   `json:"n,omitempty"`
	CreatedAt string `json:"c,omitempty"`
	ID        string `json:"i"`
}

func NormalizeMistakePagination(limit, offset int) (int, int) {
	if limit <= 0 {
		limit = DefaultMistakePageLimit
	}
	if limit > MaxMistakePageLimit {
		limit = MaxMistakePageLimit
	}
	if offset < 0 {
		offset = 0
	}
	return limit, offset
}

func EncodeMistakeCursor(row MistakeRow, dueOnly bool) string {
	p := mistakeCursorPayload{
		Mode: "default",
		ID:   row.ID,
	}
	if dueOnly {
		p.Mode = "due"
		p.CreatedAt = row.CreatedAt.UTC().Format(time.RFC3339Nano)
		if row.DueAt == nil {
			p.DueNull = true
		} else {
			p.DueAt = row.DueAt.UTC().Format(time.RFC3339Nano)
		}
	} else {
		p.UpdatedAt = row.UpdatedAt.UTC().Format(time.RFC3339Nano)
	}
	raw, _ := json.Marshal(p)
	return base64.RawURLEncoding.EncodeToString(raw)
}

func decodeMistakeCursor(raw string, dueOnly bool) (*mistakeCursorPayload, *time.Time, *time.Time, *time.Time, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return nil, nil, nil, nil, nil
	}
	decoded, err := base64.RawURLEncoding.DecodeString(trimmed)
	if err != nil {
		return nil, nil, nil, nil, apierror.BadRequest("INVALID_CURSOR", "Invalid pagination cursor")
	}
	var p mistakeCursorPayload
	if err := json.Unmarshal(decoded, &p); err != nil || strings.TrimSpace(p.ID) == "" {
		return nil, nil, nil, nil, apierror.BadRequest("INVALID_CURSOR", "Invalid pagination cursor")
	}
	expectedMode := "default"
	if dueOnly {
		expectedMode = "due"
	}
	if p.Mode != expectedMode {
		return nil, nil, nil, nil, apierror.BadRequest("INVALID_CURSOR", "Cursor does not match current query mode")
	}
	if dueOnly {
		createdAt, err := time.Parse(time.RFC3339Nano, p.CreatedAt)
		if err != nil {
			return nil, nil, nil, nil, apierror.BadRequest("INVALID_CURSOR", "Invalid pagination cursor timestamp")
		}
		cUTC := createdAt.UTC()
		if p.DueNull {
			return &p, nil, nil, &cUTC, nil
		}
		dueAt, err := time.Parse(time.RFC3339Nano, p.DueAt)
		if err != nil {
			return nil, nil, nil, nil, apierror.BadRequest("INVALID_CURSOR", "Invalid pagination cursor timestamp")
		}
		dUTC := dueAt.UTC()
		return &p, nil, &dUTC, &cUTC, nil
	}
	updatedAt, err := time.Parse(time.RFC3339Nano, p.UpdatedAt)
	if err != nil {
		return nil, nil, nil, nil, apierror.BadRequest("INVALID_CURSOR", "Invalid pagination cursor timestamp")
	}
	uUTC := updatedAt.UTC()
	return &p, &uUTC, nil, nil, nil
}

func buildStudentMistakeQuery(studentID string, f MistakeFilter) (string, []any, string) {
	conds := []string{"m.student_user_id = $1"}
	args := []any{studentID}
	idx := 2
	if f.Subject != "" {
		conds = append(conds, fmt.Sprintf("m.subject = $%d", idx))
		args = append(args, f.Subject)
		idx++
	}
	if f.MasteryStatus != "" {
		conds = append(conds, fmt.Sprintf("m.mastery_status = $%d", idx))
		args = append(args, f.MasteryStatus)
		idx++
	}
	if f.Difficulty != "" {
		conds = append(conds, fmt.Sprintf("m.difficulty = $%d", idx))
		args = append(args, f.Difficulty)
		idx++
	}
	if f.Q != "" {
		like := "%" + f.Q + "%"
		conds = append(conds, fmt.Sprintf("(m.knowledge_point ILIKE $%d OR m.question_text ILIKE $%d OR m.error_reason ILIKE $%d OR m.notes ILIKE $%d)", idx, idx, idx, idx))
		args = append(args, like)
		idx++
	}
	orderBy := "ORDER BY m.updated_at DESC"
	if f.DueOnly {
		conds = append(conds, "(m.due_at IS NULL OR m.due_at <= NOW())")
		if f.MasteryStatus == "" {
			conds = append(conds, "m.mastery_status != 'mastered'")
		}
		// 待复习队列按逾期最早与首次待复习优先调度
		orderBy = "ORDER BY m.due_at ASC NULLS FIRST, m.created_at ASC"
	}
	return strings.Join(conds, " AND "), args, orderBy
}

func (r *MistakeRepository) ListStudentMistakesPage(ctx context.Context, studentID string, f MistakeFilter) (*MistakePageResult, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	limit, offset := NormalizeMistakePagination(f.Limit, f.Offset)
	baseWhere, baseArgs, baseOrder := buildStudentMistakeQuery(studentID, f)

	var total int
	if err := r.pool.QueryRow(ctx, `SELECT COUNT(*) FROM student_mistakes m WHERE `+baseWhere, baseArgs...).Scan(&total); err != nil {
		return nil, apierror.Internal("Failed to count student mistakes")
	}

	pageWhere := baseWhere
	pageArgs := append([]any(nil), baseArgs...)
	nextIdx := len(pageArgs) + 1

	orderBy := baseOrder + ", m.id DESC"
	if f.DueOnly {
		orderBy = baseOrder + ", m.id ASC"
	}

	cursorStr := strings.TrimSpace(f.Cursor)
	if cursorStr != "" {
		cur, updatedAt, dueAt, createdAt, err := decodeMistakeCursor(cursorStr, f.DueOnly)
		if err != nil {
			return nil, err
		}
		if f.DueOnly {
			if cur.DueNull {
				pageWhere += fmt.Sprintf(
					" AND ((m.due_at IS NULL AND (m.created_at > $%d OR (m.created_at = $%d AND m.id > $%d))) OR m.due_at IS NOT NULL)",
					nextIdx, nextIdx, nextIdx+1,
				)
				pageArgs = append(pageArgs, *createdAt, cur.ID)
				nextIdx += 2
			} else {
				pageWhere += fmt.Sprintf(
					" AND (m.due_at > $%d OR (m.due_at = $%d AND (m.created_at > $%d OR (m.created_at = $%d AND m.id > $%d))))",
					nextIdx, nextIdx, nextIdx+1, nextIdx+1, nextIdx+2,
				)
				pageArgs = append(pageArgs, *dueAt, *createdAt, cur.ID)
				nextIdx += 3
			}
		} else {
			pageWhere += fmt.Sprintf(
				" AND (m.updated_at < $%d OR (m.updated_at = $%d AND m.id < $%d))",
				nextIdx, nextIdx, nextIdx+1,
			)
			pageArgs = append(pageArgs, *updatedAt, cur.ID)
			nextIdx += 2
		}
		offset = 0
	}

	query := `SELECT ` + mistakeSelectCols + mistakeFromJoin + ` WHERE ` + pageWhere + ` ` + orderBy + fmt.Sprintf(" LIMIT $%d", nextIdx)
	pageArgs = append(pageArgs, limit+1)
	nextIdx++
	if cursorStr == "" && offset > 0 {
		query += fmt.Sprintf(" OFFSET $%d", nextIdx)
		pageArgs = append(pageArgs, offset)
	}

	rows, err := r.pool.Query(ctx, query, pageArgs...)
	if err != nil {
		return nil, apierror.Internal("Failed to list student mistakes")
	}
	defer rows.Close()

	items := make([]MistakeRow, 0, limit+1)
	for rows.Next() {
		m, scanErr := scanMistakeRow(rows)
		if scanErr == nil {
			items = append(items, *m)
		}
	}

	hasMore := false
	if len(items) > limit {
		hasMore = true
		items = items[:limit]
	}
	nextCursor := ""
	if hasMore && len(items) > 0 {
		nextCursor = EncodeMistakeCursor(items[len(items)-1], f.DueOnly)
	}

	return &MistakePageResult{
		Items:      items,
		Total:      total,
		Limit:      limit,
		Offset:     offset,
		HasMore:    hasMore,
		NextCursor: nextCursor,
	}, nil
}

func (r *MistakeRepository) ListStudentMistakes(ctx context.Context, studentID string, f MistakeFilter) ([]MistakeRow, error) {
	page, err := r.ListStudentMistakesPage(ctx, studentID, f)
	if err != nil {
		return nil, err
	}
	return page.Items, nil
}

func (r *MistakeRepository) GetMistakeByID(ctx context.Context, id string) (*MistakeRow, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	m, err := scanMistakeRow(r.pool.QueryRow(ctx, `SELECT `+mistakeSelectCols+mistakeFromJoin+` WHERE m.id = $1 LIMIT 1`, id))
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, apierror.NotFound("NOT_FOUND", "Mistake entry not found")
		}
		return nil, apierror.Internal("Failed to load mistake entry")
	}
	return m, nil
}

// GetMistakeByIDForUpdateTx loads and row-locks a single student_mistakes record inside an active transaction.
func (r *MistakeRepository) GetMistakeByIDForUpdateTx(ctx context.Context, tx pgx.Tx, id string) (*MistakeRow, error) {
	var m MistakeRow
	err := tx.QueryRow(
		ctx,
		`SELECT
		   id, school_id, student_user_id, class_id, course_id, assignment_id, submission_id,
		   subject, knowledge_point, question_text, student_answer, correct_answer, error_reason,
		   difficulty, mastery_status, notes, source_type, practice_count, last_practiced_at,
		   textbook_id, chapter_id, source_page, image_key, due_at,
		   fsrs_state, fsrs_stability, fsrs_difficulty, fsrs_reps, fsrs_lapses,
		   fsrs_scheduled_days, fsrs_learning_steps, fsrs_last_review_at,
		   created_at, updated_at
		 FROM student_mistakes
		 WHERE id = $1
		 FOR UPDATE`,
		id,
	).Scan(
		&m.ID, &m.SchoolID, &m.StudentUserID, &m.ClassID, &m.CourseID, &m.AssignmentID, &m.SubmissionID,
		&m.Subject, &m.KnowledgePoint, &m.QuestionText, &m.StudentAnswer, &m.CorrectAnswer, &m.ErrorReason,
		&m.Difficulty, &m.MasteryStatus, &m.Notes, &m.SourceType, &m.PracticeCount, &m.LastPracticedAt,
		&m.TextbookID, &m.ChapterID, &m.SourcePage, &m.ImageKey, &m.DueAt,
		&m.FSRSState, &m.FSRSStability, &m.FSRSDifficulty, &m.FSRSReps, &m.FSRSLapses,
		&m.FSRSScheduledDays, &m.FSRSLearningSteps, &m.FSRSLastReviewAt,
		&m.CreatedAt, &m.UpdatedAt,
	)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, apierror.NotFound("NOT_FOUND", "Mistake entry not found")
		}
		return nil, apierror.Internal("Failed to lock mistake entry for update")
	}
	return &m, nil
}

// GetMistakesByIDs batch-loads mistake entries by IDs in a single query.
func (r *MistakeRepository) GetMistakesByIDs(ctx context.Context, ids []string) (map[string]MistakeRow, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	uniqueIDs := make([]string, 0, len(ids))
	seen := make(map[string]struct{}, len(ids))
	for _, raw := range ids {
		id := strings.TrimSpace(raw)
		if id == "" {
			continue
		}
		if _, dup := seen[id]; dup {
			continue
		}
		seen[id] = struct{}{}
		uniqueIDs = append(uniqueIDs, id)
	}
	out := make(map[string]MistakeRow, len(uniqueIDs))
	if len(uniqueIDs) == 0 {
		return out, nil
	}
	rows, err := r.pool.Query(ctx, `SELECT `+mistakeSelectCols+mistakeFromJoin+` WHERE m.id = ANY($1::text[])`, uniqueIDs)
	if err != nil {
		return nil, apierror.Internal("Failed to load mistake entries")
	}
	defer rows.Close()
	for rows.Next() {
		m, scanErr := scanMistakeRow(rows)
		if scanErr != nil {
			return nil, apierror.Internal("Failed to scan mistake entry")
		}
		out[m.ID] = *m
	}
	if err := rows.Err(); err != nil {
		return nil, apierror.Internal("Failed to iterate mistake entries")
	}
	return out, nil
}

// ==================== Review Logs & Stats ====================

type MistakeReviewLogRow struct {
	ID                   string
	MistakeID            string
	StudentUserID        string
	Rating               int
	ElapsedMs            *int
	Source               string
	ReviewedAt           time.Time
	PreviousSnapshotJSON *string
	BKTIdempotencyKey    *string
	BKTNodeID            *string
	BKTPKnowBefore       *float64
	BKTAttemptsBefore    *int
	BKTCorrectBefore     *int
}

type RatingDistribution struct {
	Again int `json:"again"`
	Hard  int `json:"hard"`
	Good  int `json:"good"`
	Easy  int `json:"easy"`
}

type MistakeReviewDayCount struct {
	Date  string `json:"date"`
	Count int    `json:"count"`
}

type MistakeReviewStats struct {
	ReviewedToday           int                     `json:"reviewedToday"`
	RatingDistributionToday RatingDistribution      `json:"ratingDistributionToday"`
	AvgElapsedMsToday       int                     `json:"avgElapsedMsToday"`
	StreakDays              int                     `json:"streakDays"`
	Last7Days               []MistakeReviewDayCount `json:"last7Days"`
}

func (r *MistakeRepository) CountStudentMistakes(ctx context.Context, studentID string) (int, error) {
	if err := RequirePool(r.pool); err != nil {
		return 0, err
	}
	var count int
	if err := r.pool.QueryRow(ctx, `SELECT COUNT(*) FROM student_mistakes WHERE student_user_id = $1`, studentID).Scan(&count); err != nil {
		return 0, apierror.Internal("Failed to count student mistakes")
	}
	return count, nil
}

// CountDueMistakes 精确统计学生当前待复习错题总数（与 DueOnly 查询条件保持一致）
func (r *MistakeRepository) CountDueMistakes(ctx context.Context, studentID string) (int, error) {
	if err := RequirePool(r.pool); err != nil {
		return 0, err
	}
	whereClause, args, _ := buildStudentMistakeQuery(studentID, MistakeFilter{DueOnly: true})
	var count int
	if err := r.pool.QueryRow(ctx, `SELECT COUNT(*) FROM student_mistakes m WHERE `+whereClause, args...).Scan(&count); err != nil {
		return 0, apierror.Internal("Failed to count due mistakes")
	}
	return count, nil
}

func (r *MistakeRepository) GetReviewLogByID(ctx context.Context, logID string) (*MistakeReviewLogRow, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	var row MistakeReviewLogRow
	err := r.pool.QueryRow(
		ctx,
		`SELECT id, mistake_id, student_user_id, rating, elapsed_ms, source, reviewed_at,
		        previous_snapshot_json, bkt_idempotency_key, bkt_node_id,
		        bkt_p_know_before, bkt_attempts_before, bkt_correct_before
		 FROM mistake_review_logs WHERE id = $1 LIMIT 1`,
		logID,
	).Scan(
		&row.ID, &row.MistakeID, &row.StudentUserID, &row.Rating, &row.ElapsedMs, &row.Source, &row.ReviewedAt,
		&row.PreviousSnapshotJSON, &row.BKTIdempotencyKey, &row.BKTNodeID,
		&row.BKTPKnowBefore, &row.BKTAttemptsBefore, &row.BKTCorrectBefore,
	)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, apierror.NotFound("NOT_FOUND", "Review log not found")
		}
		return nil, apierror.Internal("Failed to load review log")
	}
	return &row, nil
}

func (r *MistakeRepository) GetLatestReviewLogIDForMistake(ctx context.Context, mistakeID, studentID string) (string, error) {
	if err := RequirePool(r.pool); err != nil {
		return "", err
	}
	var latestID string
	err := r.pool.QueryRow(
		ctx,
		`SELECT id FROM mistake_review_logs
		 WHERE mistake_id = $1 AND student_user_id = $2
		 ORDER BY reviewed_at DESC, id DESC LIMIT 1`,
		mistakeID, studentID,
	).Scan(&latestID)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return "", nil
		}
		return "", apierror.Internal("Failed to load latest review log")
	}
	return latestID, nil
}

// ComputeReviewStreakDays computes consecutive review days ending today (or yesterday if today has 0)
// in now's location.
func ComputeReviewStreakDays(dayCounts map[string]int, now time.Time) int {
	loc := now.Location()
	if loc == nil {
		loc = time.UTC
	}
	today := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, loc)
	cursor := today
	if dayCounts[today.Format("2006-01-02")] <= 0 {
		yesterday := today.AddDate(0, 0, -1)
		if dayCounts[yesterday.Format("2006-01-02")] <= 0 {
			return 0
		}
		cursor = yesterday
	}
	streak := 0
	for dayCounts[cursor.Format("2006-01-02")] > 0 {
		streak++
		cursor = cursor.AddDate(0, 0, -1)
		if streak >= 365 {
			break
		}
	}
	return streak
}

// BuildLast7DaysSeries constructs an ordered 7-day slice ending on now's local date.
func BuildLast7DaysSeries(dayCounts map[string]int, now time.Time) []MistakeReviewDayCount {
	loc := now.Location()
	if loc == nil {
		loc = time.UTC
	}
	today := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, loc)
	series := make([]MistakeReviewDayCount, 0, 7)
	for offset := 6; offset >= 0; offset-- {
		d := today.AddDate(0, 0, -offset).Format("2006-01-02")
		series = append(series, MistakeReviewDayCount{
			Date:  d,
			Count: dayCounts[d],
		})
	}
	return series
}

func (r *MistakeRepository) GetReviewStats(ctx context.Context, studentID string, now time.Time, tz ...string) (MistakeReviewStats, error) {
	rawTZ := ""
	if len(tz) > 0 {
		rawTZ = tz[0]
	}
	tzName, loc := ResolveTimezone(rawTZ)
	nowLocal := now.In(loc)
	todayStart := time.Date(nowLocal.Year(), nowLocal.Month(), nowLocal.Day(), 0, 0, 0, 0, loc)
	stats := MistakeReviewStats{
		Last7Days: BuildLast7DaysSeries(map[string]int{}, nowLocal),
	}
	if err := RequirePool(r.pool); err != nil {
		return stats, err
	}

	// 1. Today's rating distribution & elapsed time average
	rowsToday, err := r.pool.Query(
		ctx,
		`SELECT rating, elapsed_ms FROM mistake_review_logs
		 WHERE student_user_id = $1 AND reviewed_at >= $2`,
		studentID, todayStart,
	)
	if err != nil {
		return stats, apierror.Internal("Failed to aggregate today's review stats")
	}
	defer rowsToday.Close()

	var elapsedSum int64
	var elapsedCount int64
	for rowsToday.Next() {
		var rating int
		var elapsedMs *int
		if rowsToday.Scan(&rating, &elapsedMs) == nil {
			stats.ReviewedToday++
			switch rating {
			case 1:
				stats.RatingDistributionToday.Again++
			case 2:
				stats.RatingDistributionToday.Hard++
			case 3:
				stats.RatingDistributionToday.Good++
			case 4:
				stats.RatingDistributionToday.Easy++
			}
			if elapsedMs != nil && *elapsedMs > 0 {
				elapsedSum += int64(*elapsedMs)
				elapsedCount++
			}
		}
	}
	if elapsedCount > 0 {
		stats.AvgElapsedMsToday = int(elapsedSum / elapsedCount)
	}

	// 2. Daily counts over recent 90 days for streak and 7-day trend (uses idx_mistake_review_logs_student)
	since := todayStart.AddDate(0, 0, -90)
	rowsDays, err := r.pool.Query(
		ctx,
		`SELECT to_char(date_trunc('day', reviewed_at AT TIME ZONE $3), 'YYYY-MM-DD') AS day_key, COUNT(*)
		 FROM mistake_review_logs
		 WHERE student_user_id = $1 AND reviewed_at >= $2
		 GROUP BY day_key`,
		studentID, since, tzName,
	)
	if err != nil {
		return stats, apierror.Internal("Failed to aggregate review streak stats")
	}
	defer rowsDays.Close()

	dayCounts := make(map[string]int)
	for rowsDays.Next() {
		var dayKey string
		var cnt int
		if rowsDays.Scan(&dayKey, &cnt) == nil {
			dayCounts[dayKey] = cnt
		}
	}
	stats.StreakDays = ComputeReviewStreakDays(dayCounts, nowLocal)
	stats.Last7Days = BuildLast7DaysSeries(dayCounts, nowLocal)
	return stats, nil
}

// ==================== Practice Sessions ====================

type PracticeSessionRow struct {
	ID             string
	SchoolID       string
	StudentUserID  string
	MistakeID      *string
	TutorSessionID *string
	TextbookID     *string
	ChapterID      *string
	Subject        string
	KnowledgePoint string
	Title          string
	QuestionsJSON  string
	AnswersJSON    string
	Score          *float64
	MaxScore       int
	Status         string
	AIProvider     *string
	AIModel        *string
	CreatedAt      time.Time
	CompletedAt    *time.Time
}

func (r *MistakeRepository) ListPracticeSessions(ctx context.Context, studentID, mistakeID string) ([]PracticeSessionRow, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	var (
		rows pgx.Rows
		err  error
	)
	base := `
		SELECT id, school_id, student_user_id, mistake_id, tutor_session_id, textbook_id, chapter_id,
		       subject, knowledge_point, title, questions_json, answers_json,
		       score, max_score, status, ai_provider, ai_model, created_at, completed_at
		FROM student_practice_sessions
	`
	if mistakeID != "" {
		rows, err = r.pool.Query(ctx, base+` WHERE student_user_id = $1 AND mistake_id = $2 ORDER BY created_at DESC LIMIT 50`, studentID, mistakeID)
	} else {
		rows, err = r.pool.Query(ctx, base+` WHERE student_user_id = $1 ORDER BY created_at DESC LIMIT 50`, studentID)
	}
	if err != nil {
		return nil, apierror.Internal("Failed to list practice sessions")
	}
	defer rows.Close()

	items := make([]PracticeSessionRow, 0)
	for rows.Next() {
		var p PracticeSessionRow
		if rows.Scan(
			&p.ID, &p.SchoolID, &p.StudentUserID, &p.MistakeID, &p.TutorSessionID, &p.TextbookID, &p.ChapterID,
			&p.Subject, &p.KnowledgePoint, &p.Title, &p.QuestionsJSON, &p.AnswersJSON,
			&p.Score, &p.MaxScore, &p.Status, &p.AIProvider, &p.AIModel, &p.CreatedAt, &p.CompletedAt,
		) == nil {
			items = append(items, p)
		}
	}
	return items, nil
}

func (r *MistakeRepository) GetPracticeSessionByID(ctx context.Context, sessionID string) (*PracticeSessionRow, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	var p PracticeSessionRow
	err := r.pool.QueryRow(
		ctx,
		`SELECT id, school_id, student_user_id, mistake_id, tutor_session_id, textbook_id, chapter_id,
		        subject, knowledge_point, title, questions_json, answers_json,
		        score, max_score, status, ai_provider, ai_model, created_at, completed_at
		 FROM student_practice_sessions WHERE id = $1 LIMIT 1`,
		sessionID,
	).Scan(
		&p.ID, &p.SchoolID, &p.StudentUserID, &p.MistakeID, &p.TutorSessionID, &p.TextbookID, &p.ChapterID,
		&p.Subject, &p.KnowledgePoint, &p.Title, &p.QuestionsJSON, &p.AnswersJSON,
		&p.Score, &p.MaxScore, &p.Status, &p.AIProvider, &p.AIModel, &p.CreatedAt, &p.CompletedAt,
	)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, apierror.NotFound("NOT_FOUND", "Practice session not found")
		}
		return nil, apierror.Internal("Failed to load practice session")
	}
	return &p, nil
}

func FormatPracticeSessionJSON(p PracticeSessionRow) map[string]any {
	var qs []map[string]any
	_ = json.Unmarshal([]byte(p.QuestionsJSON), &qs)
	if qs == nil {
		qs = make([]map[string]any, 0)
	}
	var ans []map[string]any
	_ = json.Unmarshal([]byte(p.AnswersJSON), &ans)
	if ans == nil {
		ans = make([]map[string]any, 0)
	}
	return map[string]any{
		"id":             p.ID,
		"schoolId":       p.SchoolID,
		"studentUserId":  p.StudentUserID,
		"mistakeId":      p.MistakeID,
		"tutorSessionId": p.TutorSessionID,
		"textbookId":     p.TextbookID,
		"chapterId":      p.ChapterID,
		"subject":        p.Subject,
		"knowledgePoint": p.KnowledgePoint,
		"title":          p.Title,
		"questions":      qs,
		"answers":        ans,
		"score":          p.Score,
		"maxScore":       p.MaxScore,
		"status":         p.Status,
		"aiProvider":     p.AIProvider,
		"aiModel":        p.AIModel,
		"createdAt":      FormatISO(p.CreatedAt),
		"completedAt":    FormatISOPtr(p.CompletedAt),
	}
}
