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

type MistakeFilter struct {
	Subject       string
	MasteryStatus string
	Difficulty    string
	Q             string
	DueOnly       bool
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

func (r *MistakeRepository) ListStudentMistakes(ctx context.Context, studentID string, f MistakeFilter) ([]MistakeRow, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	whereClause, args, orderBy := buildStudentMistakeQuery(studentID, f)
	query := `SELECT ` + mistakeSelectCols + mistakeFromJoin + ` WHERE ` + whereClause + ` ` + orderBy + ` LIMIT 200`
	rows, err := r.pool.Query(ctx, query, args...)
	if err != nil {
		return nil, apierror.Internal("Failed to list student mistakes")
	}
	defer rows.Close()

	items := make([]MistakeRow, 0)
	for rows.Next() {
		m, err := scanMistakeRow(rows)
		if err == nil {
			items = append(items, *m)
		}
	}
	return items, nil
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

// ==================== Review Logs & Stats ====================

type MistakeReviewLogRow struct {
	ID            string
	MistakeID     string
	StudentUserID string
	Rating        int
	ElapsedMs     *int
	Source        string
	ReviewedAt    time.Time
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
		`SELECT id, mistake_id, student_user_id, rating, elapsed_ms, source, reviewed_at
		 FROM mistake_review_logs WHERE id = $1 LIMIT 1`,
		logID,
	).Scan(&row.ID, &row.MistakeID, &row.StudentUserID, &row.Rating, &row.ElapsedMs, &row.Source, &row.ReviewedAt)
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
		SELECT id, school_id, student_user_id, mistake_id, textbook_id, chapter_id,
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
			&p.ID, &p.SchoolID, &p.StudentUserID, &p.MistakeID, &p.TextbookID, &p.ChapterID,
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
		`SELECT id, school_id, student_user_id, mistake_id, textbook_id, chapter_id,
		        subject, knowledge_point, title, questions_json, answers_json,
		        score, max_score, status, ai_provider, ai_model, created_at, completed_at
		 FROM student_practice_sessions WHERE id = $1 LIMIT 1`,
		sessionID,
	).Scan(
		&p.ID, &p.SchoolID, &p.StudentUserID, &p.MistakeID, &p.TextbookID, &p.ChapterID,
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
