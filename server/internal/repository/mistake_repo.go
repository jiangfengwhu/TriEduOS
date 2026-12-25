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
	id, school_id, student_user_id, class_id, course_id, assignment_id, submission_id,
	subject, knowledge_point, question_text, student_answer, correct_answer, error_reason,
	difficulty, mastery_status, notes, source_type, practice_count, last_practiced_at,
	textbook_id, chapter_id, image_key, due_at,
	fsrs_state, fsrs_stability, fsrs_difficulty, fsrs_reps, fsrs_lapses,
	fsrs_scheduled_days, fsrs_learning_steps, fsrs_last_review_at,
	created_at, updated_at
`

func scanMistakeRow(row pgx.Row) (*MistakeRow, error) {
	var m MistakeRow
	if err := row.Scan(
		&m.ID, &m.SchoolID, &m.StudentUserID, &m.ClassID, &m.CourseID, &m.AssignmentID, &m.SubmissionID,
		&m.Subject, &m.KnowledgePoint, &m.QuestionText, &m.StudentAnswer, &m.CorrectAnswer, &m.ErrorReason,
		&m.Difficulty, &m.MasteryStatus, &m.Notes, &m.SourceType, &m.PracticeCount, &m.LastPracticedAt,
		&m.TextbookID, &m.ChapterID, &m.ImageKey, &m.DueAt,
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

func (r *MistakeRepository) ListStudentMistakes(ctx context.Context, studentID string, f MistakeFilter) ([]MistakeRow, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	conds := []string{"student_user_id = $1"}
	args := []any{studentID}
	idx := 2
	if f.Subject != "" {
		conds = append(conds, fmt.Sprintf("subject = $%d", idx))
		args = append(args, f.Subject)
		idx++
	}
	if f.MasteryStatus != "" {
		conds = append(conds, fmt.Sprintf("mastery_status = $%d", idx))
		args = append(args, f.MasteryStatus)
		idx++
	}
	if f.Difficulty != "" {
		conds = append(conds, fmt.Sprintf("difficulty = $%d", idx))
		args = append(args, f.Difficulty)
		idx++
	}
	if f.Q != "" {
		like := "%" + f.Q + "%"
		conds = append(conds, fmt.Sprintf("(knowledge_point ILIKE $%d OR question_text ILIKE $%d OR error_reason ILIKE $%d OR notes ILIKE $%d)", idx, idx, idx, idx))
		args = append(args, like)
		idx++
	}
	if f.DueOnly {
		conds = append(conds, "(due_at IS NULL OR due_at <= NOW())")
	}

	query := `SELECT ` + mistakeSelectCols + ` FROM student_mistakes WHERE ` + strings.Join(conds, " AND ") + ` ORDER BY updated_at DESC LIMIT 200`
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
	m, err := scanMistakeRow(r.pool.QueryRow(ctx, `SELECT `+mistakeSelectCols+` FROM student_mistakes WHERE id = $1 LIMIT 1`, id))
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, apierror.NotFound("NOT_FOUND", "Mistake entry not found")
		}
		return nil, apierror.Internal("Failed to load mistake entry")
	}
	return m, nil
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
