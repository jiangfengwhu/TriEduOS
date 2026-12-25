package repository

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
)

type AIRepository struct {
	pool *pgxpool.Pool
}

func NewAIRepository(pool *pgxpool.Pool) *AIRepository {
	return &AIRepository{pool: pool}
}

func (r *AIRepository) Pool() *pgxpool.Pool { return r.pool }

// ==================== AI Usage Logging ====================

type RecordAIUsageInput struct {
	SessionID        string
	UserID           *string
	Role             string
	ProviderID       string
	Model            string
	Locale           string
	Title            string
	PromptTokens     int
	CompletionTokens int
	TotalTokens      int
	LatencyMs        int64
	UsedFallback     bool
}

func (r *AIRepository) RecordAIUsage(ctx context.Context, in RecordAIUsageInput) error {
	if r.pool == nil {
		return nil
	}
	now := time.Now().UTC()
	title := strings.TrimSpace(in.Title)
	if len([]rune(title)) > 80 {
		title = string([]rune(title)[:80])
	}
	if title == "" {
		title = "AI Session"
	}
	role := in.Role
	if role != "teacher" && role != "student" && role != "parent" && role != "admin" {
		role = "student"
	}
	locale := in.Locale
	if locale != "en" {
		locale = "zh-CN"
	}

	_, err := r.pool.Exec(ctx,
		`INSERT INTO ai_sessions (id, user_id, role, provider_id, model, title, locale, created_at, updated_at)
		 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
		 ON CONFLICT (id) DO UPDATE SET updated_at = EXCLUDED.updated_at`,
		in.SessionID, in.UserID, role, in.ProviderID, in.Model, title, locale, now, now,
	)
	if err != nil {
		return err
	}

	usedFb := 0
	status := "success"
	if in.UsedFallback {
		usedFb = 1
		status = "fallback"
	}
	logID := "ail_" + ai.RandomHex(5)
	_, err = r.pool.Exec(ctx,
		`INSERT INTO ai_usage_logs
		  (id, session_id, user_id, provider_id, model, prompt_tokens, completion_tokens, total_tokens, latency_ms, used_fallback, status, created_at)
		 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
		logID, in.SessionID, in.UserID, in.ProviderID, in.Model,
		in.PromptTokens, in.CompletionTokens, in.TotalTokens, in.LatencyMs, usedFb, status, now,
	)
	return err
}

// ==================== Textbook & Courseware Context ====================

func (r *AIRepository) GetTextbookChapterContext(ctx context.Context, textbookID, chapterID string) (*ai.TextbookContextSummary, error) {
	tbID := strings.TrimSpace(textbookID)
	chID := strings.TrimSpace(chapterID)
	if tbID == "" && chID == "" {
		return nil, nil
	}

	var chRow struct {
		ID                 string
		TextbookID         string
		Code               string
		TitleZh            string
		TitleEn            string
		LearningObjectives string
		KeyPointsJSON      string
	}
	hasChapter := false
	if chID != "" {
		err := r.pool.QueryRow(ctx,
			`SELECT id, textbook_id, code, title_zh, title_en, learning_objectives, key_points_json
			 FROM textbook_chapters WHERE id = $1 LIMIT 1`,
			chID,
		).Scan(&chRow.ID, &chRow.TextbookID, &chRow.Code, &chRow.TitleZh, &chRow.TitleEn, &chRow.LearningObjectives, &chRow.KeyPointsJSON)
		if err == nil {
			hasChapter = true
			if tbID == "" {
				tbID = chRow.TextbookID
			}
		} else if !errors.Is(err, pgx.ErrNoRows) {
			return nil, err
		}
	}

	if tbID == "" {
		return nil, nil
	}

	var out ai.TextbookContextSummary
	err := r.pool.QueryRow(ctx,
		`SELECT tb.id, cr.name_zh, tb.title_zh, tb.title_en, tb.edition_name, tb.publisher,
		        tb.school_system, tb.stage, tb.grade_level, tb.subject_code, tb.subject_zh, tb.subject_en
		 FROM textbooks tb
		 JOIN curriculum_regions cr ON cr.code = tb.region_code
		 WHERE tb.id = $1 LIMIT 1`,
		tbID,
	).Scan(
		&out.TextbookID, &out.RegionNameZh, &out.TitleZh, &out.TitleEn,
		&out.EditionName, &out.Publisher, &out.SchoolSystem, &out.Stage,
		&out.GradeLevel, &out.SubjectCode, &out.SubjectZh, &out.SubjectEn,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}

	if hasChapter {
		out.ChapterID = chRow.ID
		out.ChapterCode = chRow.Code
		out.ChapterTitleZh = chRow.TitleZh
		out.ChapterTitleEn = chRow.TitleEn
		out.LearningObjectives = chRow.LearningObjectives
		_ = json.Unmarshal([]byte(chRow.KeyPointsJSON), &out.KeyPoints)
	}
	return &out, nil
}

func (r *AIRepository) BuildCoursewareContext(
	ctx context.Context,
	schoolID string,
	attachmentKeys []string,
	textbookID, chapterID string,
	maxChars int,
) (string, error) {
	if maxChars <= 0 {
		maxChars = 6000
	}
	seenDoc := make(map[string]struct{})
	var docIDs []string
	var docNames = make(map[string]string)

	for _, key := range attachmentKeys {
		k := strings.TrimSpace(key)
		if k == "" {
			continue
		}
		var id, name string
		err := r.pool.QueryRow(ctx,
			`SELECT id, filename FROM textbook_documents WHERE r2_key = $1 AND school_id = $2 LIMIT 1`,
			k, schoolID,
		).Scan(&id, &name)
		if err == nil {
			if _, ok := seenDoc[id]; !ok {
				seenDoc[id] = struct{}{}
				docIDs = append(docIDs, id)
				docNames[id] = name
			}
		}
	}

	if textbookID != "" || chapterID != "" {
		rows, err := r.pool.Query(ctx,
			`SELECT id, filename FROM textbook_documents
			 WHERE school_id = $1 AND parse_status = 'ready'
			   AND (($2 <> '' AND chapter_id = $2) OR ($3 <> '' AND textbook_id = $3))
			 ORDER BY updated_at DESC LIMIT 3`,
			schoolID, chapterID, textbookID,
		)
		if err == nil {
			defer rows.Close()
			for rows.Next() {
				var id, name string
				if err := rows.Scan(&id, &name); err == nil {
					if _, ok := seenDoc[id]; !ok {
						seenDoc[id] = struct{}{}
						docIDs = append(docIDs, id)
						docNames[id] = name
					}
				}
			}
		}
	}

	if len(docIDs) == 0 {
		return "", nil
	}

	var sb strings.Builder
	for _, docID := range docIDs {
		rows, err := r.pool.Query(ctx,
			`SELECT page_number, heading, content, notes_text
			 FROM textbook_document_chunks
			 WHERE document_id = $1
			 ORDER BY chunk_index ASC LIMIT 12`,
			docID,
		)
		if err != nil {
			continue
		}
		sb.WriteString(fmt.Sprintf("[Document: %s]\n", docNames[docID]))
		for rows.Next() {
			var page int
			var heading, content, notes string
			if err := rows.Scan(&page, &heading, &content, &notes); err == nil {
				if heading != "" {
					sb.WriteString(fmt.Sprintf("## %s (p.%d)\n", heading, page))
				}
				if content != "" {
					sb.WriteString(content + "\n")
				}
				if notes != "" {
					sb.WriteString("Notes: " + notes + "\n")
				}
			}
			if sb.Len() >= maxChars {
				break
			}
		}
		rows.Close()
		if sb.Len() >= maxChars {
			break
		}
	}

	res := sb.String()
	if len([]rune(res)) > maxChars {
		res = string([]rune(res)[:maxChars])
	}
	return strings.TrimSpace(res), nil
}

// ==================== Submission AI Grading ====================

type SubmissionGradeContext struct {
	SubmissionID            string
	AssignmentID            string
	ClassID                 string
	AssignmentTitleZh       string
	AssignmentTitleEn       string
	AssignmentDescriptionZh string
	AssignmentDescriptionEn string
	MaxScore                int
	Rubric                  []ai.GeneratedAssignmentRubricItem
	StudentName             string
	StudentNameEn           string
	Content                 string
}

func (r *AIRepository) GetSubmissionGradeContext(ctx context.Context, submissionID string) (*SubmissionGradeContext, error) {
	var out SubmissionGradeContext
	var rubricJSON string
	err := r.pool.QueryRow(ctx,
		`SELECT s.id, s.assignment_id, a.class_id, a.title_zh, a.title_en,
		        a.description_zh, a.description_en, a.max_score, a.rubric_json,
		        u.display_name, u.display_name_en, s.content
		 FROM submissions s
		 JOIN assignments a ON a.id = s.assignment_id
		 JOIN users u ON u.id = s.student_user_id
		 WHERE s.id = $1 LIMIT 1`,
		submissionID,
	).Scan(
		&out.SubmissionID, &out.AssignmentID, &out.ClassID,
		&out.AssignmentTitleZh, &out.AssignmentTitleEn,
		&out.AssignmentDescriptionZh, &out.AssignmentDescriptionEn,
		&out.MaxScore, &rubricJSON,
		&out.StudentName, &out.StudentNameEn, &out.Content,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, apierror.NotFound("NOT_FOUND", "Submission not found")
	}
	if err != nil {
		return nil, err
	}
	_ = json.Unmarshal([]byte(rubricJSON), &out.Rubric)
	return &out, nil
}

func (r *AIRepository) SaveSubmissionAIGrade(ctx context.Context, submissionID string, suggestion ai.AIGradeSuggestion) error {
	raw, err := json.Marshal(suggestion)
	if err != nil {
		return err
	}
	_, err = r.pool.Exec(ctx,
		`UPDATE submissions
		 SET ai_suggested_score = $1, ai_feedback_json = $2
		 WHERE id = $3`,
		float64(suggestion.SuggestedScore), string(raw), submissionID,
	)
	return err
}

// ==================== Practice Session Creation ====================

type SavePracticeSessionInput struct {
	SchoolID       string
	StudentUserID  string
	MistakeID      *string
	TextbookID     *string
	ChapterID      *string
	Subject        string
	KnowledgePoint string
	Title          string
	Questions      []ai.PracticeQuestionItem
	AIProvider     string
	AIModel        string
}

func (r *AIRepository) SavePracticeSession(ctx context.Context, in SavePracticeSessionInput) (*PracticeSessionRow, error) {
	id := "prc_" + ai.RandomHex(5)
	now := time.Now().UTC()
	qJSON, _ := json.Marshal(in.Questions)

	_, err := r.pool.Exec(ctx,
		`INSERT INTO student_practice_sessions (
		   id, school_id, student_user_id, mistake_id, textbook_id, chapter_id,
		   subject, knowledge_point, title, questions_json, answers_json,
		   max_score, status, ai_provider, ai_model, created_at
		 ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, '[]', 100, 'in_progress', $11, $12, $13)`,
		id, in.SchoolID, in.StudentUserID, in.MistakeID, in.TextbookID, in.ChapterID,
		in.Subject, in.KnowledgePoint, in.Title, string(qJSON),
		in.AIProvider, in.AIModel, now,
	)
	if err != nil {
		return nil, err
	}

	if in.MistakeID != nil && *in.MistakeID != "" {
		_, _ = r.pool.Exec(ctx,
			`UPDATE student_mistakes
			 SET practice_count = practice_count + 1, last_practiced_at = $1, updated_at = $1
			 WHERE id = $2`,
			now, *in.MistakeID,
		)
	}

	var p PracticeSessionRow
	err = r.pool.QueryRow(ctx,
		`SELECT id, school_id, student_user_id, mistake_id, subject, knowledge_point, title,
		        questions_json, answers_json, score, max_score, status, ai_provider, ai_model,
		        created_at, completed_at
		 FROM student_practice_sessions WHERE id = $1 LIMIT 1`,
		id,
	).Scan(
		&p.ID, &p.SchoolID, &p.StudentUserID, &p.MistakeID, &p.Subject, &p.KnowledgePoint, &p.Title,
		&p.QuestionsJSON, &p.AnswersJSON, &p.Score, &p.MaxScore, &p.Status, &p.AIProvider, &p.AIModel,
		&p.CreatedAt, &p.CompletedAt,
	)
	if err != nil {
		return nil, err
	}
	return &p, nil
}

// ==================== Socratic Tutor Sessions ====================

type TutorSessionItem struct {
	ID                 string  `json:"id"`
	StudentUserID      string  `json:"studentUserId"`
	Title              string  `json:"title"`
	Subject            string  `json:"subject"`
	ClassID            *string `json:"classId"`
	AssignmentID       *string `json:"assignmentId"`
	MistakeID          *string `json:"mistakeId"`
	TextbookID         *string `json:"textbookId"`
	ChapterID          *string `json:"chapterId"`
	TextbookTitle      *string `json:"textbookTitle"`
	TextbookTitleEn    *string `json:"textbookTitleEn"`
	ChapterTitle       *string `json:"chapterTitle"`
	ChapterTitleEn     *string `json:"chapterTitleEn"`
	KnowledgePoint     string  `json:"knowledgePoint"`
	Locale             string  `json:"locale"`
	AIProvider         *string `json:"aiProvider"`
	AIModel            *string `json:"aiModel"`
	MessageCount       int     `json:"messageCount"`
	LastMessagePreview string  `json:"lastMessagePreview,omitempty"`
	CreatedAt          string  `json:"createdAt"`
	UpdatedAt          string  `json:"updatedAt"`
}

type TutorMessageItem struct {
	ID         string  `json:"id"`
	SessionID  string  `json:"sessionId"`
	Role       string  `json:"role"`
	Content    string  `json:"content"`
	HintLevel  int     `json:"hintLevel"`
	AIProvider *string `json:"aiProvider"`
	AIModel    *string `json:"aiModel"`
	CreatedAt  string  `json:"createdAt"`
}

type TutorSessionDetail struct {
	Session  TutorSessionItem   `json:"session"`
	Messages []TutorMessageItem `json:"messages"`
}

func scanTutorSession(row pgx.Row) (*TutorSessionItem, error) {
	var item TutorSessionItem
	var lastPreview *string
	var createdAt, updatedAt time.Time
	err := row.Scan(
		&item.ID, &item.StudentUserID, &item.Title, &item.Subject,
		&item.ClassID, &item.AssignmentID, &item.MistakeID,
		&item.TextbookID, &item.ChapterID,
		&item.TextbookTitle, &item.TextbookTitleEn,
		&item.ChapterTitle, &item.ChapterTitleEn,
		&item.KnowledgePoint, &item.Locale, &item.AIProvider, &item.AIModel,
		&item.MessageCount, &lastPreview,
		&createdAt, &updatedAt,
	)
	if err != nil {
		return nil, err
	}
	if lastPreview != nil {
		r := []rune(*lastPreview)
		if len(r) > 120 {
			item.LastMessagePreview = string(r[:120])
		} else {
			item.LastMessagePreview = *lastPreview
		}
	}
	item.CreatedAt = FormatISO(createdAt)
	item.UpdatedAt = FormatISO(updatedAt)
	return &item, nil
}

const tutorSessionSelectSQL = `
SELECT s.id, s.student_user_id, s.title, s.subject,
       s.class_id, s.assignment_id, s.mistake_id,
       s.textbook_id, s.chapter_id,
       tb.title_zh AS textbook_title, tb.title_en AS textbook_title_en,
       ch.title_zh AS chapter_title, ch.title_en AS chapter_title_en,
       s.knowledge_point, s.locale, s.ai_provider, s.ai_model,
       (SELECT COUNT(*) FROM student_tutor_messages m WHERE m.session_id = s.id) AS message_count,
       (SELECT m2.content FROM student_tutor_messages m2 WHERE m2.session_id = s.id ORDER BY m2.created_at DESC LIMIT 1) AS last_message_preview,
       s.created_at, s.updated_at
FROM student_tutor_sessions s
LEFT JOIN textbooks tb ON tb.id = s.textbook_id
LEFT JOIN textbook_chapters ch ON ch.id = s.chapter_id
`

func (r *AIRepository) ListTutorSessions(ctx context.Context, studentID string) ([]TutorSessionItem, error) {
	rows, err := r.pool.Query(ctx, tutorSessionSelectSQL+`WHERE s.student_user_id = $1 ORDER BY s.updated_at DESC LIMIT 50`, studentID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	list := make([]TutorSessionItem, 0)
	for rows.Next() {
		item, err := scanTutorSession(rows)
		if err != nil {
			return nil, err
		}
		list = append(list, *item)
	}
	return list, rows.Err()
}

type CreateTutorSessionRowInput struct {
	SchoolID       string
	StudentUserID  string
	Title          string
	Subject        string
	ClassID        *string
	AssignmentID   *string
	MistakeID      *string
	TextbookID     *string
	ChapterID      *string
	KnowledgePoint string
	Locale         string
}

func (r *AIRepository) CreateTutorSession(ctx context.Context, in CreateTutorSessionRowInput) (*TutorSessionDetail, error) {
	id := "tut_" + ai.RandomHex(5)
	now := time.Now().UTC()
	_, err := r.pool.Exec(ctx,
		`INSERT INTO student_tutor_sessions (
		   id, school_id, student_user_id, title, subject, class_id, assignment_id, mistake_id,
		   textbook_id, chapter_id, knowledge_point, locale, created_at, updated_at
		 ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
		id, in.SchoolID, in.StudentUserID, in.Title, in.Subject,
		in.ClassID, in.AssignmentID, in.MistakeID,
		in.TextbookID, in.ChapterID, in.KnowledgePoint, in.Locale, now, now,
	)
	if err != nil {
		return nil, err
	}
	return r.GetTutorSessionDetail(ctx, in.StudentUserID, id)
}

func (r *AIRepository) GetTutorSessionDetail(ctx context.Context, studentID, sessionID string) (*TutorSessionDetail, error) {
	sess, err := scanTutorSession(r.pool.QueryRow(ctx, tutorSessionSelectSQL+`WHERE s.id = $1 LIMIT 1`, sessionID))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, apierror.NotFound("NOT_FOUND", "Tutor session not found")
	}
	if err != nil {
		return nil, err
	}
	if sess.StudentUserID != studentID {
		return nil, apierror.Forbidden("FORBIDDEN", "You do not own this tutor session")
	}

	rows, err := r.pool.Query(ctx,
		`SELECT id, session_id, role, content, hint_level, ai_provider, ai_model, created_at
		 FROM student_tutor_messages
		 WHERE session_id = $1
		 ORDER BY created_at ASC, id ASC`,
		sessionID,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	msgs := make([]TutorMessageItem, 0)
	for rows.Next() {
		var m TutorMessageItem
		var createdAt time.Time
		if err := rows.Scan(&m.ID, &m.SessionID, &m.Role, &m.Content, &m.HintLevel, &m.AIProvider, &m.AIModel, &createdAt); err != nil {
			return nil, err
		}
		m.CreatedAt = FormatISO(createdAt)
		msgs = append(msgs, m)
	}
	return &TutorSessionDetail{Session: *sess, Messages: msgs}, rows.Err()
}

func (r *AIRepository) AppendTutorMessages(
	ctx context.Context,
	studentID, sessionID, userContent, assistantContent string,
	hintLevel int,
	aiProvider, aiModel string,
) (TutorSessionItem, TutorMessageItem, TutorMessageItem, error) {
	userMsgID := "tmsg_" + ai.RandomHex(5)
	assistantMsgID := "tmsg_" + ai.RandomHex(5)
	userTime := time.Now().UTC()
	assistantTime := userTime.Add(2 * time.Millisecond)

	_, err := r.pool.Exec(ctx,
		`INSERT INTO student_tutor_messages (id, session_id, role, content, hint_level, created_at)
		 VALUES ($1, $2, 'user', $3, 0, $4)`,
		userMsgID, sessionID, userContent, userTime,
	)
	if err != nil {
		return TutorSessionItem{}, TutorMessageItem{}, TutorMessageItem{}, err
	}

	_, err = r.pool.Exec(ctx,
		`INSERT INTO student_tutor_messages (id, session_id, role, content, hint_level, ai_provider, ai_model, created_at)
		 VALUES ($1, $2, 'assistant', $3, $4, $5, $6, $7)`,
		assistantMsgID, sessionID, assistantContent, hintLevel, aiProvider, aiModel, assistantTime,
	)
	if err != nil {
		return TutorSessionItem{}, TutorMessageItem{}, TutorMessageItem{}, err
	}

	_, err = r.pool.Exec(ctx,
		`UPDATE student_tutor_sessions SET ai_provider = $1, ai_model = $2, updated_at = $3 WHERE id = $4`,
		aiProvider, aiModel, assistantTime, sessionID,
	)
	if err != nil {
		return TutorSessionItem{}, TutorMessageItem{}, TutorMessageItem{}, err
	}

	detail, err := r.GetTutorSessionDetail(ctx, studentID, sessionID)
	if err != nil {
		return TutorSessionItem{}, TutorMessageItem{}, TutorMessageItem{}, err
	}

	var uMsg, aMsg TutorMessageItem
	for _, m := range detail.Messages {
		if m.ID == userMsgID {
			uMsg = m
		}
		if m.ID == assistantMsgID {
			aMsg = m
		}
	}
	return detail.Session, uMsg, aMsg, nil
}

func (r *AIRepository) DeleteTutorSession(ctx context.Context, studentID, sessionID string) error {
	if _, err := r.GetTutorSessionDetail(ctx, studentID, sessionID); err != nil {
		return err
	}
	_, err := r.pool.Exec(ctx, `DELETE FROM student_tutor_sessions WHERE id = $1`, sessionID)
	return err
}

func (r *AIRepository) BuildTutorContextSummary(ctx context.Context, studentID string, sess TutorSessionItem) string {
	var parts []string
	if sess.Subject != "" {
		parts = append(parts, "Subject: "+sess.Subject)
	}
	if sess.AssignmentID != nil && *sess.AssignmentID != "" {
		var titleZh, descZh string
		if err := r.pool.QueryRow(ctx, `SELECT title_zh, description_zh FROM assignments WHERE id = $1 LIMIT 1`, *sess.AssignmentID).Scan(&titleZh, &descZh); err == nil {
			parts = append(parts, fmt.Sprintf("Linked Assignment: %s — %s", titleZh, descZh))
		}
	}
	if sess.MistakeID != nil && *sess.MistakeID != "" {
		var kp, qText, stuAns, errReason string
		if err := r.pool.QueryRow(ctx,
			`SELECT knowledge_point, question_text, student_answer, error_reason
			 FROM student_mistakes WHERE id = $1 AND student_user_id = $2 LIMIT 1`,
			*sess.MistakeID, studentID,
		).Scan(&kp, &qText, &stuAns, &errReason); err == nil {
			parts = append(parts, fmt.Sprintf(`Linked Mistake (%s): Question="%s", Student's prior wrong answer="%s", Error reason="%s"`, kp, qText, stuAns, errReason))
		}
	}
	if (sess.TextbookID != nil && *sess.TextbookID != "") || (sess.ChapterID != nil && *sess.ChapterID != "") {
		tbID, chID := "", ""
		if sess.TextbookID != nil {
			tbID = *sess.TextbookID
		}
		if sess.ChapterID != nil {
			chID = *sess.ChapterID
		}
		if tbCtx, err := r.GetTextbookChapterContext(ctx, tbID, chID); err == nil && tbCtx != nil {
			parts = append(parts, fmt.Sprintf("Regional Textbook: %s %s (%s, %s, %s)", tbCtx.RegionNameZh, tbCtx.TitleZh, tbCtx.EditionName, tbCtx.Publisher, tbCtx.SchoolSystem))
			if tbCtx.ChapterTitleZh != "" {
				parts = append(parts, fmt.Sprintf("Textbook Chapter: %s %s", tbCtx.ChapterCode, tbCtx.ChapterTitleZh))
			}
			if tbCtx.LearningObjectives != "" {
				parts = append(parts, "Chapter Objectives: "+tbCtx.LearningObjectives)
			}
			if len(tbCtx.KeyPoints) > 0 {
				parts = append(parts, "Core Knowledge Points: "+strings.Join(tbCtx.KeyPoints, " / "))
			}
		}
	}
	if sess.KnowledgePoint != "" {
		parts = append(parts, "Focus Knowledge Point: "+sess.KnowledgePoint)
	}
	return strings.Join(parts, "\n")
}

// ==================== Parent AI Context & Weekly Report ====================

func (r *AIRepository) EnsureParentLinkedToChild(ctx context.Context, user *auth.AuthUser, studentID string) (schoolID, displayName, displayNameEn string, err error) {
	if user.Role == "admin" {
		err = r.pool.QueryRow(ctx, `SELECT school_id, display_name, display_name_en FROM users WHERE id = $1 LIMIT 1`, studentID).
			Scan(&schoolID, &displayName, &displayNameEn)
		if errors.Is(err, pgx.ErrNoRows) {
			return "", "", "", apierror.NotFound("NOT_FOUND", "Student not found")
		}
		return
	}
	err = r.pool.QueryRow(ctx,
		`SELECT u.school_id, u.display_name, u.display_name_en
		 FROM parent_student_links l
		 JOIN users u ON u.id = l.student_user_id
		 WHERE l.parent_user_id = $1 AND l.student_user_id = $2
		 LIMIT 1`,
		user.ID, studentID,
	).Scan(&schoolID, &displayName, &displayNameEn)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", "", "", apierror.Forbidden("FORBIDDEN", "Parent is not linked to this student")
	}
	return
}

func (r *AIRepository) GetChildAIContextSummary(ctx context.Context, user *auth.AuthUser, studentID string) (ai.ChildAIContextSummary, error) {
	_, name, nameEn, err := r.EnsureParentLinkedToChild(ctx, user, studentID)
	if err != nil {
		return ai.ChildAIContextSummary{}, err
	}

	out := ai.ChildAIContextSummary{
		DisplayName:    name,
		DisplayNameEn:  nameEn,
		AttendanceRate: 100,
	}

	rows, err := r.pool.Query(ctx,
		`SELECT gc.id, gc.class_name, gc.class_name_en
		 FROM class_enrollments ce
		 JOIN grades_classes gc ON gc.id = ce.class_id
		 WHERE ce.student_user_id = $1`,
		studentID,
	)
	var classIDs []string
	if err == nil {
		for rows.Next() {
			var cid, cn, cnEn string
			if err := rows.Scan(&cid, &cn, &cnEn); err == nil {
				classIDs = append(classIDs, cid)
				if out.ClassName == "" {
					out.ClassName = cn
					out.ClassNameEn = cnEn
				}
			}
		}
		rows.Close()
	}

	// Attendance
	attRows, err := r.pool.Query(ctx, `SELECT status FROM attendance_records WHERE student_user_id = $1 ORDER BY record_date DESC LIMIT 30`, studentID)
	if err == nil {
		total, present := 0, 0
		for attRows.Next() {
			var st string
			if err := attRows.Scan(&st); err == nil {
				total++
				if st == "present" || st == "excused" {
					present++
				}
			}
		}
		attRows.Close()
		if total > 0 {
			out.AttendanceRate = math.Round(float64(present) / float64(total) * 100)
		}
	}

	// Weak points
	mRows, err := r.pool.Query(ctx,
		`SELECT subject, knowledge_point FROM student_mistakes
		 WHERE student_user_id = $1 AND mastery_status != 'mastered'
		 ORDER BY updated_at DESC LIMIT 20`,
		studentID,
	)
	if err == nil {
		seen := make(map[string]struct{})
		for mRows.Next() {
			var subj, kp string
			if err := mRows.Scan(&subj, &kp); err == nil {
				label := fmt.Sprintf("%s：%s", subj, kp)
				if _, ok := seen[label]; !ok {
					seen[label] = struct{}{}
					out.WeakPoints = append(out.WeakPoints, label)
				}
			}
		}
		mRows.Close()
	}

	// Assignments
	if len(classIDs) > 0 {
		aRows, err := r.pool.Query(ctx,
			`SELECT COALESCE(s.status, 'pending'), s.score, a.max_score
			 FROM assignments a
			 LEFT JOIN submissions s ON s.assignment_id = a.id AND s.student_user_id = $1
			 WHERE a.class_id = ANY($2) AND a.status != 'draft'`,
			studentID, classIDs,
		)
		if err == nil {
			var pctSum float64
			graded := 0
			for aRows.Next() {
				var st string
				var sc *float64
				var maxScore int
				if err := aRows.Scan(&st, &sc, &maxScore); err == nil {
					out.TotalAssignments++
					if st == "submitted" || st == "graded" || st == "late" {
						out.CompletedAssignments++
					}
					if sc != nil {
						denom := float64(maxScore)
						if denom <= 0 {
							denom = 100
						}
						pctSum += (*sc / denom) * 100.0
						graded++
					}
				}
			}
			aRows.Close()
			if graded > 0 {
				avg := math.Round((pctSum/float64(graded))*10) / 10
				out.AverageScore = &avg
			}
		}
	}
	return out, nil
}

type PeriodAggregation struct {
	AttendanceRate         float64
	AttendanceRecordsCount int
	PresentCount           int
	LateCount              int
	AbsentCount            int
	ExcusedCount           int
	AverageScore           *float64
	CompletedAssignments   int
	TotalAssignments       int
	GradedAssignments      int
	TotalMistakes          int
	MasteredMistakes       int
	ReviewingMistakes      int
	UnmasteredMistakes     int
	RecentGradedNotes      []string
	WeakKnowledgePoints    []string
	AttendanceNotes        []string
}

func (r *AIRepository) AggregateWeeklyPeriodData(ctx context.Context, studentID string, classIDs []string, startDate, endDate string) (PeriodAggregation, error) {
	var agg PeriodAggregation
	startTS := startDate + "T00:00:00Z"
	endTS := endDate + "T23:59:59Z"

	// Attendance
	attRows, err := r.pool.Query(ctx,
		`SELECT status, note_zh FROM attendance_records
		 WHERE student_user_id = $1 AND record_date >= $2 AND record_date <= $3`,
		studentID, startDate, endDate,
	)
	if err == nil {
		for attRows.Next() {
			var st, note string
			if err := attRows.Scan(&st, &note); err == nil {
				agg.AttendanceRecordsCount++
				switch st {
				case "present":
					agg.PresentCount++
				case "late":
					agg.LateCount++
				case "absent":
					agg.AbsentCount++
				case "excused":
					agg.ExcusedCount++
				}
				if strings.TrimSpace(note) != "" {
					agg.AttendanceNotes = append(agg.AttendanceNotes, strings.TrimSpace(note))
				}
			}
		}
		attRows.Close()
		if agg.AttendanceRecordsCount > 0 {
			agg.AttendanceRate = math.Round(float64(agg.PresentCount+agg.ExcusedCount) / float64(agg.AttendanceRecordsCount) * 100)
		}
	}

	// Assignments
	if len(classIDs) > 0 {
		aRows, err := r.pool.Query(ctx,
			`SELECT a.title_zh, COALESCE(s.status, 'pending'), s.score, a.max_score, COALESCE(s.feedback, '')
			 FROM assignments a
			 LEFT JOIN submissions s ON s.assignment_id = a.id AND s.student_user_id = $1
			 WHERE a.class_id = ANY($2) AND a.status != 'draft'
			   AND ((a.due_at >= $3::timestamptz AND a.due_at <= $4::timestamptz)
			        OR (s.submitted_at >= $3::timestamptz AND s.submitted_at <= $4::timestamptz)
			        OR s.status = 'returned')`,
			studentID, classIDs, startTS, endTS,
		)
		if err == nil {
			var pctSum float64
			for aRows.Next() {
				var title, st, fb string
				var sc *float64
				var maxScore int
				if err := aRows.Scan(&title, &st, &sc, &maxScore, &fb); err == nil {
					agg.TotalAssignments++
					if st == "submitted" || st == "graded" || st == "late" {
						agg.CompletedAssignments++
					}
					if st == "returned" {
						note := strings.TrimSpace(fb)
						if note == "" {
							note = "已退回订正，建议在家核对并重新提交"
						}
						agg.RecentGradedNotes = append(agg.RecentGradedNotes, fmt.Sprintf("%s（待订正）: %s", title, note))
					}
					if sc != nil {
						agg.GradedAssignments++
						denom := float64(maxScore)
						if denom <= 0 {
							denom = 100
						}
						pctSum += (*sc / denom) * 100.0
						if st != "returned" && strings.TrimSpace(fb) != "" {
							agg.RecentGradedNotes = append(agg.RecentGradedNotes, fmt.Sprintf("%s: %s", title, strings.TrimSpace(fb)))
						}
					}
				}
			}
			aRows.Close()
			if agg.GradedAssignments > 0 {
				avg := math.Round((pctSum/float64(agg.GradedAssignments))*10) / 10
				agg.AverageScore = &avg
			}
		}
	}

	// Mistakes in period
	mRows, err := r.pool.Query(ctx,
		`SELECT subject, knowledge_point, mastery_status
		 FROM student_mistakes
		 WHERE student_user_id = $1 AND updated_at >= $2::timestamptz AND updated_at <= $3::timestamptz`,
		studentID, startTS, endTS,
	)
	if err == nil {
		for mRows.Next() {
			var subj, kp, st string
			if err := mRows.Scan(&subj, &kp, &st); err == nil {
				agg.TotalMistakes++
				switch st {
				case "mastered":
					agg.MasteredMistakes++
				case "reviewing":
					agg.ReviewingMistakes++
					agg.WeakKnowledgePoints = append(agg.WeakKnowledgePoints, fmt.Sprintf("%s：%s", subj, kp))
				default:
					agg.UnmasteredMistakes++
					agg.WeakKnowledgePoints = append(agg.WeakKnowledgePoints, fmt.Sprintf("%s：%s", subj, kp))
				}
			}
		}
		mRows.Close()
	}

	return agg, nil
}

func (r *AIRepository) GetCumulativeMistakeCounts(ctx context.Context, studentID string) (total, mastered int, err error) {
	err = r.pool.QueryRow(ctx,
		`SELECT COUNT(*), COALESCE(SUM(CASE WHEN mastery_status = 'mastered' THEN 1 ELSE 0 END), 0)
		 FROM student_mistakes WHERE student_user_id = $1`,
		studentID,
	).Scan(&total, &mastered)
	return
}

func (r *AIRepository) GetStudentEnrolledClasses(ctx context.Context, studentID string) ([]string, []string, error) {
	rows, err := r.pool.Query(ctx,
		`SELECT gc.id, gc.class_name
		 FROM class_enrollments ce
		 JOIN grades_classes gc ON gc.id = ce.class_id
		 WHERE ce.student_user_id = $1`,
		studentID,
	)
	if err != nil {
		return nil, nil, err
	}
	defer rows.Close()
	var ids, names []string
	for rows.Next() {
		var id, name string
		if err := rows.Scan(&id, &name); err == nil {
			ids = append(ids, id)
			names = append(names, name)
		}
	}
	return ids, names, rows.Err()
}

func (r *AIRepository) SaveParentWeeklyReport(
	ctx context.Context,
	schoolID, studentID, parentID, locale, weekStart, weekEnd string,
	metrics ai.ParentWeeklyReportMetrics,
	aiRes ai.ParentWeeklyReportAIResult,
) (ParentWeeklyReportItem, error) {
	id := "pwr_" + ai.RandomHex(6)
	now := time.Now().UTC()

	hlJSON, _ := json.Marshal(aiRes.Highlights)
	wpJSON, _ := json.Marshal(aiRes.WeakPoints)
	shJSON, _ := json.Marshal(aiRes.StudyHabits)
	ptJSON, _ := json.Marshal(aiRes.ParentTips)
	metJSON, _ := json.Marshal(metrics)
	usedFb := 0
	if aiRes.UsedFallback {
		usedFb = 1
	}

	_, err := r.pool.Exec(ctx,
		`INSERT INTO parent_weekly_reports (
		   id, school_id, student_user_id, parent_user_id, locale, week_start, week_end,
		   title, summary, highlights_json, weak_points_json, study_habits_json,
		   parent_tips_json, metrics_snapshot_json, ai_provider, ai_model, used_fallback, created_at
		 ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)`,
		id, schoolID, studentID, parentID, locale, weekStart, weekEnd,
		aiRes.Title, aiRes.Summary, string(hlJSON), string(wpJSON), string(shJSON),
		string(ptJSON), string(metJSON), string(aiRes.Provider), aiRes.Model, usedFb, now,
	)
	if err != nil {
		return ParentWeeklyReportItem{}, err
	}

	var metMap map[string]any
	_ = json.Unmarshal(metJSON, &metMap)
	prov := string(aiRes.Provider)
	model := aiRes.Model
	return ParentWeeklyReportItem{
		ID:              id,
		StudentUserID:   studentID,
		ParentUserID:    parentID,
		Locale:          locale,
		WeekStart:       weekStart,
		WeekEnd:         weekEnd,
		Title:           aiRes.Title,
		Summary:         aiRes.Summary,
		Highlights:      aiRes.Highlights,
		WeakPoints:      aiRes.WeakPoints,
		StudyHabits:     aiRes.StudyHabits,
		ParentTips:      aiRes.ParentTips,
		MetricsSnapshot: metMap,
		AIProvider:      &prov,
		AIModel:         &model,
		UsedFallback:    aiRes.UsedFallback,
		CreatedAt:       FormatISO(now),
	}, nil
}

// ==================== Message Translation ====================

type MessageTranslationRecord struct {
	ID               string
	SenderUserID     string
	RecipientUserID  string
	Body             string
	RecalledAt       *time.Time
	TranslationsJSON *string
}

func (r *AIRepository) GetMessageForTranslation(ctx context.Context, messageID string) (*MessageTranslationRecord, error) {
	var rec MessageTranslationRecord
	err := r.pool.QueryRow(ctx,
		`SELECT id, sender_user_id, recipient_user_id, body, recalled_at, translations_json
		 FROM home_school_messages WHERE id = $1 LIMIT 1`,
		messageID,
	).Scan(&rec.ID, &rec.SenderUserID, &rec.RecipientUserID, &rec.Body, &rec.RecalledAt, &rec.TranslationsJSON)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, apierror.NotFound("NOT_FOUND", "Message not found")
	}
	if err != nil {
		return nil, err
	}
	return &rec, nil
}

func (r *AIRepository) UpdateMessageTranslations(ctx context.Context, messageID string, translations map[string]string) error {
	raw, err := json.Marshal(translations)
	if err != nil {
		return err
	}
	_, err = r.pool.Exec(ctx, `UPDATE home_school_messages SET translations_json = $1 WHERE id = $2`, string(raw), messageID)
	return err
}

// ==================== Document OCR Page Persistence ====================

func (r *AIRepository) SaveOCRPageText(ctx context.Context, docID string, chapterID *string, pageNumber int, ocrText string) error {
	now := time.Now().UTC()
	var existingID string
	err := r.pool.QueryRow(ctx,
		`SELECT id FROM textbook_document_chunks WHERE document_id = $1 AND page_number = $2 LIMIT 1`,
		docID, pageNumber,
	).Scan(&existingID)

	if err == nil && existingID != "" {
		if _, err := r.pool.Exec(ctx,
			`UPDATE textbook_document_chunks SET content = $1, is_ocr = 1 WHERE id = $2`,
			ocrText, existingID,
		); err != nil {
			return err
		}
	} else {
		chunkID := "chk_" + ai.RandomHex(7)
		heading := fmt.Sprintf("第 %d 页（OCR 识别）", pageNumber)
		if _, err := r.pool.Exec(ctx,
			`INSERT INTO textbook_document_chunks (
			   id, document_id, chunk_index, page_number, chapter_id, heading, content, notes_text, is_ocr, created_at
			 ) VALUES ($1, $2, $3, $4, $5, $6, $7, '', 1, $8)`,
			chunkID, docID, pageNumber-1, pageNumber, chapterID, heading, ocrText, now,
		); err != nil {
			return err
		}
	}

	// Recompute total words, summary, and remaining scanned pages
	rows, err := r.pool.Query(ctx,
		`SELECT page_number, content, notes_text FROM textbook_document_chunks WHERE document_id = $1 ORDER BY page_number ASC`,
		docID,
	)
	if err != nil {
		return err
	}
	defer rows.Close()

	totalWords := 0
	var summaryParts []string
	maxPage := pageNumber
	for rows.Next() {
		var p int
		var content, notes string
		if err := rows.Scan(&p, &content, &notes); err == nil {
			if p > maxPage {
				maxPage = p
			}
			totalWords += len([]rune(strings.TrimSpace(content))) + len([]rune(strings.TrimSpace(notes)))
			if len(summaryParts) < 3 && strings.TrimSpace(content) != "" {
				rContent := []rune(strings.TrimSpace(content))
				if len(rContent) > 200 {
					rContent = rContent[:200]
				}
				summaryParts = append(summaryParts, string(rContent))
			}
		}
	}
	summary := strings.Join(summaryParts, "\n")
	if len([]rune(summary)) > 500 {
		summary = string([]rune(summary)[:500])
	}

	var prevScannedJSON string
	_ = r.pool.QueryRow(ctx, `SELECT scanned_pages_json FROM textbook_documents WHERE id = $1`, docID).Scan(&prevScannedJSON)
	var prevScanned []int
	_ = json.Unmarshal([]byte(prevScannedJSON), &prevScanned)
	remaining := make([]int, 0, len(prevScanned))
	for _, sp := range prevScanned {
		if sp != pageNumber {
			remaining = append(remaining, sp)
		}
	}
	remJSON, _ := json.Marshal(remaining)
	parseStatus := "ready"
	if len(remaining) > 0 {
		parseStatus = "needs_ocr"
	}

	_, err = r.pool.Exec(ctx,
		`UPDATE textbook_documents
		 SET word_count = $1, summary_text = $2, scanned_pages_json = $3,
		     page_count = GREATEST(page_count, $4), parse_status = $5, updated_at = $6
		 WHERE id = $7`,
		totalWords, summary, string(remJSON), maxPage, parseStatus, now, docID,
	)
	return err
}
