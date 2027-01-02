package service

import (
	"context"
	"crypto/md5"
	"encoding/hex"
	"encoding/json"
	"errors"
	"log/slog"
	"maps"
	"math"
	"slices"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

type MistakeService struct {
	repo               *repository.MistakeRepository
	aiRegistry         *ai.Registry
	examLockChecker    func(ctx context.Context, user *auth.AuthUser) error
	bktBatchInTxFunc   func(ctx context.Context, tx pgx.Tx, observations []KnowledgeObservationInput) ([]*MasteryUpdateResult, error)
	guardrailEventSink GuardrailEventSink
}

// SetGuardrailEventSink 注入主观题护栏事件持久化与危机告警回调（如 aiSvc.RecordGuardrailEvent）。
func (s *MistakeService) SetGuardrailEventSink(sink GuardrailEventSink) {
	if s == nil {
		return
	}
	s.guardrailEventSink = sink
}

// CheckExamAILock 校验学生是否处于活跃限时测验倒计时中；命中时返回 403 EXAM_IN_PROGRESS_AI_LOCKED。
func (s *MistakeService) CheckExamAILock(ctx context.Context, user *auth.AuthUser) error {
	if s == nil {
		return nil
	}
	if s.examLockChecker != nil {
		return s.examLockChecker(ctx, user)
	}
	var pool *pgxpool.Pool
	if s.repo != nil {
		pool = s.repo.Pool()
	}
	return CheckStudentActiveTimedQuizLock(ctx, pool, user)
}

func NewMistakeService(repo *repository.MistakeRepository, aiRegistry ...*ai.Registry) *MistakeService {
	var reg *ai.Registry
	if len(aiRegistry) > 0 {
		reg = aiRegistry[0]
	}
	return &MistakeService{repo: repo, aiRegistry: reg}
}

func formatMistakeItem(m repository.MistakeRow, now time.Time) map[string]any {
	cardIn := FSRSCardInput{
		DueAt:         m.DueAt,
		State:         m.FSRSState,
		Stability:     m.FSRSStability,
		Difficulty:    m.FSRSDifficulty,
		Reps:          m.FSRSReps,
		Lapses:        m.FSRSLapses,
		ScheduledDays: m.FSRSScheduledDays,
		LearningSteps: m.FSRSLearningSteps,
		LastReviewAt:  m.FSRSLastReviewAt,
	}
	retr := ComputeRetrievability(cardIn, now)
	schedulePreview := PreviewMistakeSchedule(cardIn, now)
	return map[string]any{
		"id":              m.ID,
		"schoolId":        m.SchoolID,
		"studentUserId":   m.StudentUserID,
		"classId":         m.ClassID,
		"courseId":        m.CourseID,
		"assignmentId":    m.AssignmentID,
		"submissionId":    m.SubmissionID,
		"subject":         m.Subject,
		"knowledgePoint":  m.KnowledgePoint,
		"questionText":    m.QuestionText,
		"studentAnswer":   m.StudentAnswer,
		"correctAnswer":   m.CorrectAnswer,
		"errorReason":     m.ErrorReason,
		"difficulty":      m.Difficulty,
		"masteryStatus":   m.MasteryStatus,
		"notes":           m.Notes,
		"sourceType":      m.SourceType,
		"practiceCount":   m.PracticeCount,
		"lastPracticedAt": repository.FormatISOPtr(m.LastPracticedAt),
		"textbookId":      m.TextbookID,
		"chapterId":       m.ChapterID,
		"sourcePage":      m.SourcePage,
		"textbookTitle":   m.TextbookTitle,
		"textbookTitleEn": m.TextbookTitleEn,
		"chapterTitle":    m.ChapterTitle,
		"chapterTitleEn":  m.ChapterTitleEn,
		"imageKey":        m.ImageKey,
		"dueAt":           repository.FormatISOPtr(m.DueAt),
		"schedulePreview": schedulePreview,
		"fsrs": MistakeFSRSState{
			DueAt:          repository.FormatISOPtr(m.DueAt),
			State:          m.FSRSState,
			Stability:      m.FSRSStability,
			Difficulty:     m.FSRSDifficulty,
			Reps:           m.FSRSReps,
			Lapses:         m.FSRSLapses,
			ScheduledDays:  m.FSRSScheduledDays,
			LearningSteps:  m.FSRSLearningSteps,
			LastReviewAt:   repository.FormatISOPtr(m.FSRSLastReviewAt),
			Retrievability: retr,
		},
		"createdAt": repository.FormatISO(m.CreatedAt),
		"updatedAt": repository.FormatISO(m.UpdatedAt),
	}
}

type MistakeListPage struct {
	Mistakes   []map[string]any `json:"mistakes"`
	Total      int              `json:"total"`
	HasMore    bool             `json:"hasMore"`
	NextCursor string           `json:"nextCursor"`
}

func (s *MistakeService) ListMistakesPage(ctx context.Context, student *auth.AuthUser, f repository.MistakeFilter) (*MistakeListPage, error) {
	page, err := s.repo.ListStudentMistakesPage(ctx, student.ID, f)
	if err != nil {
		return nil, err
	}
	now := time.Now().UTC()
	out := make([]map[string]any, 0, len(page.Items))
	for _, m := range page.Items {
		out = append(out, formatMistakeItem(m, now))
	}
	return &MistakeListPage{
		Mistakes:   out,
		Total:      page.Total,
		HasMore:    page.HasMore,
		NextCursor: page.NextCursor,
	}, nil
}

func selectDueMistakeQueue(rows []repository.MistakeRow, limit int, now time.Time) []map[string]any {
	queue := make([]map[string]any, 0, min(len(rows), limit))
	for _, m := range rows {
		if m.MasteryStatus == "mastered" {
			continue
		}
		if len(queue) >= limit {
			break
		}
		queue = append(queue, formatMistakeItem(m, now))
	}
	return queue
}

func (s *MistakeService) GetDueMistakes(ctx context.Context, student *auth.AuthUser, limit int, tz ...string) (map[string]any, error) {
	if limit <= 0 || limit > 100 {
		limit = 20
	}
	rows, err := s.repo.ListStudentMistakes(ctx, student.ID, repository.MistakeFilter{DueOnly: true, Limit: limit})
	if err != nil {
		return nil, err
	}
	totalDue, err := s.repo.CountDueMistakes(ctx, student.ID)
	if err != nil {
		return nil, err
	}
	now := time.Now().UTC()
	queue := selectDueMistakeQueue(rows, limit, now)

	totalCount, _ := s.repo.CountStudentMistakes(ctx, student.ID)
	stats, _ := s.repo.GetReviewStats(ctx, student.ID, now, tz...)

	return map[string]any{
		"items":         queue,
		"dueMistakes":   queue,
		"dueCount":      totalDue,
		"totalDue":      totalDue,
		"totalCount":    totalCount,
		"reviewedToday": stats.ReviewedToday,
		"stats":         stats,
	}, nil
}

func (s *MistakeService) GetReviewStats(ctx context.Context, student *auth.AuthUser, tz ...string) (repository.MistakeReviewStats, error) {
	return s.repo.GetReviewStats(ctx, student.ID, time.Now().UTC(), tz...)
}

type MistakeInput struct {
	ClassID        *string `json:"classId"`
	CourseID       *string `json:"courseId"`
	AssignmentID   *string `json:"assignmentId"`
	SubmissionID   *string `json:"submissionId"`
	Subject        string  `json:"subject"`
	KnowledgePoint string  `json:"knowledgePoint"`
	QuestionText   string  `json:"questionText"`
	StudentAnswer  string  `json:"studentAnswer"`
	CorrectAnswer  string  `json:"correctAnswer"`
	ErrorReason    string  `json:"errorReason"`
	Difficulty     string  `json:"difficulty"`
	MasteryStatus  string  `json:"masteryStatus"`
	Notes          string  `json:"notes"`
	TextbookID     *string `json:"textbookId"`
	ChapterID      *string `json:"chapterId"`
	SourcePage     *int    `json:"sourcePage"`
	ImageKey       *string `json:"imageKey"`
}

func (s *MistakeService) CreateMistake(ctx context.Context, student *auth.AuthUser, in MistakeInput) (map[string]any, error) {
	subj := strings.TrimSpace(in.Subject)
	kp := strings.TrimSpace(in.KnowledgePoint)
	qText := strings.TrimSpace(in.QuestionText)
	if subj == "" || kp == "" || qText == "" {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "subject, knowledgePoint, and questionText are required")
	}
	diff := in.Difficulty
	if diff != "easy" && diff != "medium" && diff != "hard" {
		diff = "medium"
	}
	mastery := in.MasteryStatus
	if mastery != "unmastered" && mastery != "reviewing" && mastery != "mastered" {
		mastery = "unmastered"
	}
	var sourcePage *int
	if in.SourcePage != nil && *in.SourcePage > 0 {
		p := *in.SourcePage
		sourcePage = &p
	}

	id := auth.NewID("mst", 10)
	now := time.Now().UTC()
	_, err := s.repo.Pool().Exec(
		ctx,
		`INSERT INTO student_mistakes (
		   id, school_id, student_user_id, class_id, course_id, assignment_id, submission_id,
		   subject, knowledge_point, question_text, student_answer, correct_answer, error_reason,
		   difficulty, mastery_status, notes, source_type, practice_count,
		   textbook_id, chapter_id, source_page, image_key, due_at, created_at, updated_at
		 ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, 'manual', 0, $17, $18, $19, $20, $21, $21, $21)`,
		id, student.SchoolID, student.ID, in.ClassID, in.CourseID, in.AssignmentID, in.SubmissionID,
		subj, kp, qText, strings.TrimSpace(in.StudentAnswer), strings.TrimSpace(in.CorrectAnswer),
		strings.TrimSpace(in.ErrorReason), diff, mastery, strings.TrimSpace(in.Notes),
		in.TextbookID, in.ChapterID, sourcePage, in.ImageKey, now,
	)
	if err != nil {
		return nil, apierror.Internal("Failed to create mistake entry")
	}
	// Non-blocking negative BKT observation when student logs a new mistake
	s.updateBKTForKnowledgePoint(ctx, student, "", kp, subj, derefStr(in.TextbookID), derefStr(in.ChapterID), false, "mistake_create:"+id)

	row, err := s.repo.GetMistakeByID(ctx, id)
	if err != nil {
		return nil, err
	}
	return formatMistakeItem(*row, now), nil
}

// NullableString distinguishes between an omitted JSON field and an explicit null or string value.
type NullableString struct {
	Set   bool
	Value *string
}

func (ns *NullableString) UnmarshalJSON(data []byte) error {
	ns.Set = true
	if string(data) == "null" {
		ns.Value = nil
		return nil
	}
	var s string
	if err := json.Unmarshal(data, &s); err != nil {
		return err
	}
	trimmed := strings.TrimSpace(s)
	if trimmed == "" {
		ns.Value = nil
		return nil
	}
	ns.Value = &trimmed
	return nil
}

// NullableInt distinguishes between an omitted JSON field and an explicit null/empty/non-positive or positive integer value.
type NullableInt struct {
	Set   bool
	Value *int
}

func (ni *NullableInt) UnmarshalJSON(data []byte) error {
	ni.Set = true
	trimmed := strings.TrimSpace(string(data))
	if trimmed == "null" || trimmed == `""` {
		ni.Value = nil
		return nil
	}
	var n int
	if err := json.Unmarshal(data, &n); err != nil {
		return err
	}
	if n <= 0 {
		ni.Value = nil
		return nil
	}
	ni.Value = &n
	return nil
}

// UpdateMistakeInput uses pointer/nullable fields so omitted fields preserve existing values
// while explicit empty strings or nulls clear optional text or unbind textbook/chapter links.
type UpdateMistakeInput struct {
	Subject        *string        `json:"subject"`
	KnowledgePoint *string        `json:"knowledgePoint"`
	QuestionText   *string        `json:"questionText"`
	StudentAnswer  *string        `json:"studentAnswer"`
	CorrectAnswer  *string        `json:"correctAnswer"`
	ErrorReason    *string        `json:"errorReason"`
	Difficulty     *string        `json:"difficulty"`
	MasteryStatus  *string        `json:"masteryStatus"`
	Notes          *string        `json:"notes"`
	TextbookID     NullableString `json:"textbookId"`
	ChapterID      NullableString `json:"chapterId"`
	SourcePage     NullableInt    `json:"sourcePage"`
	ImageKey       NullableString `json:"imageKey"`
}

type resolvedMistakeUpdate struct {
	Subject        string
	KnowledgePoint string
	QuestionText   string
	StudentAnswer  string
	CorrectAnswer  string
	ErrorReason    string
	Difficulty     string
	MasteryStatus  string
	Notes          string
	TextbookID     *string
	ChapterID      *string
	SourcePage     *int
	ImageKey       *string
}

func mergeMistakeUpdate(existing repository.MistakeRow, in UpdateMistakeInput) resolvedMistakeUpdate {
	out := resolvedMistakeUpdate{
		Subject:        existing.Subject,
		KnowledgePoint: existing.KnowledgePoint,
		QuestionText:   existing.QuestionText,
		StudentAnswer:  existing.StudentAnswer,
		CorrectAnswer:  existing.CorrectAnswer,
		ErrorReason:    existing.ErrorReason,
		Difficulty:     existing.Difficulty,
		MasteryStatus:  existing.MasteryStatus,
		Notes:          existing.Notes,
		TextbookID:     existing.TextbookID,
		ChapterID:      existing.ChapterID,
		SourcePage:     existing.SourcePage,
		ImageKey:       existing.ImageKey,
	}
	if in.Subject != nil && strings.TrimSpace(*in.Subject) != "" {
		out.Subject = strings.TrimSpace(*in.Subject)
	}
	if in.KnowledgePoint != nil && strings.TrimSpace(*in.KnowledgePoint) != "" {
		out.KnowledgePoint = strings.TrimSpace(*in.KnowledgePoint)
	}
	if in.QuestionText != nil && strings.TrimSpace(*in.QuestionText) != "" {
		out.QuestionText = strings.TrimSpace(*in.QuestionText)
	}
	if in.StudentAnswer != nil {
		out.StudentAnswer = strings.TrimSpace(*in.StudentAnswer)
	}
	if in.CorrectAnswer != nil {
		out.CorrectAnswer = strings.TrimSpace(*in.CorrectAnswer)
	}
	if in.ErrorReason != nil {
		out.ErrorReason = strings.TrimSpace(*in.ErrorReason)
	}
	if in.Difficulty != nil {
		d := strings.TrimSpace(*in.Difficulty)
		if d == "easy" || d == "medium" || d == "hard" {
			out.Difficulty = d
		}
	}
	if in.MasteryStatus != nil {
		ms := strings.TrimSpace(*in.MasteryStatus)
		if ms == "unmastered" || ms == "reviewing" || ms == "mastered" {
			out.MasteryStatus = ms
		}
	}
	if in.Notes != nil {
		out.Notes = strings.TrimSpace(*in.Notes)
	}
	if in.TextbookID.Set {
		out.TextbookID = in.TextbookID.Value
		// If textbook is explicitly cleared and chapterId/sourcePage weren't explicitly set, also clear stale links
		if out.TextbookID == nil {
			if !in.ChapterID.Set {
				out.ChapterID = nil
			}
			if !in.SourcePage.Set {
				out.SourcePage = nil
			}
		}
	}
	if in.ChapterID.Set {
		out.ChapterID = in.ChapterID.Value
	}
	if in.SourcePage.Set {
		out.SourcePage = in.SourcePage.Value
	}
	if in.ImageKey.Set {
		out.ImageKey = in.ImageKey.Value
	}
	return out
}

func (s *MistakeService) UpdateMistake(ctx context.Context, student *auth.AuthUser, mistakeID string, in UpdateMistakeInput) (map[string]any, error) {
	existing, err := s.repo.GetMistakeByID(ctx, mistakeID)
	if err != nil {
		return nil, err
	}
	if existing.StudentUserID != student.ID {
		return nil, apierror.Forbidden("FORBIDDEN", "Not authorized to update this mistake entry")
	}

	merged := mergeMistakeUpdate(*existing, in)

	_, err = s.repo.Pool().Exec(
		ctx,
		`UPDATE student_mistakes SET
		   subject = $1, knowledge_point = $2, question_text = $3, student_answer = $4,
		   correct_answer = $5, error_reason = $6, difficulty = $7, mastery_status = $8,
		   notes = $9, textbook_id = $10, chapter_id = $11, source_page = $12, image_key = $13, updated_at = NOW()
		 WHERE id = $14`,
		merged.Subject, merged.KnowledgePoint, merged.QuestionText, merged.StudentAnswer,
		merged.CorrectAnswer, merged.ErrorReason, merged.Difficulty, merged.MasteryStatus,
		merged.Notes, merged.TextbookID, merged.ChapterID, merged.SourcePage, merged.ImageKey, mistakeID,
	)
	if err != nil {
		return nil, apierror.Internal("Failed to update mistake entry")
	}
	updated, err := s.repo.GetMistakeByID(ctx, mistakeID)
	if err != nil {
		return nil, err
	}
	return formatMistakeItem(*updated, time.Now().UTC()), nil
}

func (s *MistakeService) DeleteMistake(ctx context.Context, student *auth.AuthUser, mistakeID string) error {
	existing, err := s.repo.GetMistakeByID(ctx, mistakeID)
	if err != nil {
		return err
	}
	if existing.StudentUserID != student.ID {
		return apierror.Forbidden("FORBIDDEN", "Not authorized to delete this mistake entry")
	}
	_, err = s.repo.Pool().Exec(ctx, `DELETE FROM student_mistakes WHERE id = $1`, mistakeID)
	if err != nil {
		return apierror.Internal("Failed to delete mistake entry")
	}
	return nil
}

const (
	maxReviewElapsedMs = 300_000
	undoReviewWindow   = 5 * time.Minute
)

func clampElapsedMs(raw *int) *int {
	if raw == nil {
		return nil
	}
	v := *raw
	if v <= 0 {
		return nil
	}
	if v > maxReviewElapsedMs {
		v = maxReviewElapsedMs
	}
	return &v
}

func parseOptionalISO(raw *string) *time.Time {
	if raw == nil {
		return nil
	}
	s := strings.TrimSpace(*raw)
	if s == "" {
		return nil
	}
	for _, layout := range []string{time.RFC3339Nano, time.RFC3339, "2006-01-02T15:04:05.000Z"} {
		if t, err := time.Parse(layout, s); err == nil {
			u := t.UTC()
			return &u
		}
	}
	return nil
}

type PreviousFSRSSnapshot struct {
	DueAt           *string `json:"dueAt"`
	State           int     `json:"state"`
	Stability       float64 `json:"stability"`
	Difficulty      float64 `json:"difficulty"`
	Reps            int     `json:"reps"`
	Lapses          int     `json:"lapses"`
	ScheduledDays   int     `json:"scheduledDays"`
	LearningSteps   int     `json:"learningSteps"`
	LastReviewAt    *string `json:"lastReviewAt"`
	MasteryStatus   string  `json:"masteryStatus"`
	PracticeCount   int     `json:"practiceCount"`
	LastPracticedAt *string `json:"lastPracticedAt"`
}

type UndoReviewInput struct {
	ReviewLogID      string               `json:"reviewLogId"`
	PreviousSnapshot PreviousFSRSSnapshot `json:"previousSnapshot"`
}

func ValidateUndoReviewWindow(reviewedAt, now time.Time) bool {
	if now.Before(reviewedAt) {
		return true
	}
	return now.Sub(reviewedAt) <= undoReviewWindow
}

func (s *MistakeService) ReviewMistakeForStudent(ctx context.Context, studentUserID, studentSchoolID, mistakeID string, rating int, elapsedMs *int, source string) (map[string]any, error) {
	syntheticStudent := &auth.AuthUser{
		ID:       studentUserID,
		SchoolID: studentSchoolID,
		Role:     "student",
	}
	return s.ReviewMistake(ctx, syntheticStudent, mistakeID, rating, elapsedMs, source)
}

type BatchReviewMistakeItem struct {
	MistakeID string
	Rating    int
	ElapsedMs *int
}

type BatchReviewMistakeOutcome struct {
	ReviewLogID      string
	MistakeID        string
	Rating           int
	MasteryStatus    string
	DueAfter         string
	ScheduledDays    int
	StateBefore      int
	StateAfter       int
	PreviousSnapshot PreviousFSRSSnapshot
}

func (s *MistakeService) runBKTBatchInTx(ctx context.Context, tx pgx.Tx, observations []KnowledgeObservationInput) ([]*MasteryUpdateResult, error) {
	if s.bktBatchInTxFunc != nil {
		return s.bktBatchInTxFunc(ctx, tx, observations)
	}
	return RecordKnowledgeObservationsBatchInTx(ctx, tx, observations)
}

// ReviewMistakesBatchForStudent reviews a batch of mistakes for a student in a single PostgreSQL transaction:
//  1. Pre-validates ratings and pre-fetches all unique mistakes in one query, verifying ownership.
//  2. Folds FSRS state sequentially in memory (including repeated mistakeIds in the same batch).
//  3. Locks student_mistakes in ascending id order and bulk-updates them via UNNEST.
//  4. Executes batch BKT mastery updates inside a SAVEPOINT (best-effort degradation on error).
//  5. Bulk-inserts mistake_review_logs via UNNEST with full FSRS and BKT undo snapshot columns.
//  6. Invokes optional txHook inside the same transaction for atomic caller state updates.
func (s *MistakeService) ReviewMistakesBatchForStudent(
	ctx context.Context,
	studentUserID, studentSchoolID string,
	items []BatchReviewMistakeItem,
	source string,
	txHook func(ctx context.Context, tx pgx.Tx) error,
) ([]BatchReviewMistakeOutcome, error) {
	if len(items) == 0 {
		return []BatchReviewMistakeOutcome{}, nil
	}
	if source != "practice" && source != "paper_worksheet" {
		source = "flashcard"
	}

	normalizedItems := make([]BatchReviewMistakeItem, len(items))
	uniqueIDs := make([]string, 0, len(items))
	seenIDs := make(map[string]struct{}, len(items))
	for i, item := range items {
		mid := strings.TrimSpace(item.MistakeID)
		if mid == "" || item.Rating < 1 || item.Rating > 4 {
			return nil, apierror.BadRequest("VALIDATION_ERROR", "rating must be 1 (Again), 2 (Hard), 3 (Good), or 4 (Easy)")
		}
		normalizedItems[i] = BatchReviewMistakeItem{
			MistakeID: mid,
			Rating:    item.Rating,
			ElapsedMs: clampElapsedMs(item.ElapsedMs),
		}
		if _, dup := seenIDs[mid]; !dup {
			seenIDs[mid] = struct{}{}
			uniqueIDs = append(uniqueIDs, mid)
		}
	}

	loaded, err := s.repo.GetMistakesByIDs(ctx, uniqueIDs)
	if err != nil {
		return nil, err
	}
	for _, mid := range uniqueIDs {
		row, ok := loaded[mid]
		if !ok {
			return nil, apierror.NotFound("NOT_FOUND", "Mistake entry not found")
		}
		if row.StudentUserID != studentUserID {
			return nil, apierror.Forbidden("FORBIDDEN", "Not authorized to review this mistake entry")
		}
	}

	type preparedReviewLog struct {
		logID        string
		mistakeID    string
		rating       int
		stateBefore  int
		stateAfter   int
		stability    float64
		difficulty   float64
		schedDays    int
		dueAfter     time.Time
		elapsedMs    *int
		prevSnapJSON string
	}

	now := time.Now().UTC()
	workingMistakes := make(map[string]repository.MistakeRow, len(loaded))
	maps.Copy(workingMistakes, loaded)
	practiceDeltas := make(map[string]int, len(uniqueIDs))
	preparedLogs := make([]preparedReviewLog, 0, len(normalizedItems))
	outcomes := make([]BatchReviewMistakeOutcome, 0, len(normalizedItems))
	bktInputs := make([]KnowledgeObservationInput, 0, len(normalizedItems))
	bktItemIndices := make([]int, 0, len(normalizedItems))

	for i, item := range normalizedItems {
		cur := workingMistakes[item.MistakeID]
		previousSnapshot := PreviousFSRSSnapshot{
			DueAt:           repository.FormatISOPtr(cur.DueAt),
			State:           cur.FSRSState,
			Stability:       cur.FSRSStability,
			Difficulty:      cur.FSRSDifficulty,
			Reps:            cur.FSRSReps,
			Lapses:          cur.FSRSLapses,
			ScheduledDays:   cur.FSRSScheduledDays,
			LearningSteps:   cur.FSRSLearningSteps,
			LastReviewAt:    repository.FormatISOPtr(cur.FSRSLastReviewAt),
			MasteryStatus:   cur.MasteryStatus,
			PracticeCount:   cur.PracticeCount,
			LastPracticedAt: repository.FormatISOPtr(cur.LastPracticedAt),
		}

		outcome := ReviewMistakeCard(FSRSCardInput{
			DueAt:         cur.DueAt,
			State:         cur.FSRSState,
			Stability:     cur.FSRSStability,
			Difficulty:    cur.FSRSDifficulty,
			Reps:          cur.FSRSReps,
			Lapses:        cur.FSRSLapses,
			ScheduledDays: cur.FSRSScheduledDays,
			LearningSteps: cur.FSRSLearningSteps,
			LastReviewAt:  cur.FSRSLastReviewAt,
		}, item.Rating, now)

		// Advance in-memory state so repeated mistakeId entries in the same batch chain cleanly.
		dueAt := outcome.DueAtTime
		lastReview := now
		cur.DueAt = &dueAt
		cur.FSRSState = outcome.FSRS.State
		cur.FSRSStability = outcome.FSRS.Stability
		cur.FSRSDifficulty = outcome.FSRS.Difficulty
		cur.FSRSReps = outcome.FSRS.Reps
		cur.FSRSLapses = outcome.FSRS.Lapses
		cur.FSRSScheduledDays = outcome.FSRS.ScheduledDays
		cur.FSRSLearningSteps = outcome.FSRS.LearningSteps
		cur.FSRSLastReviewAt = &lastReview
		cur.MasteryStatus = outcome.DerivedMasteryStatus
		cur.PracticeCount++
		cur.LastPracticedAt = &lastReview
		cur.UpdatedAt = now
		workingMistakes[item.MistakeID] = cur
		practiceDeltas[item.MistakeID]++

		prevSnapBytes, _ := json.Marshal(previousSnapshot)
		logID := auth.NewID("mrl", 10)
		preparedLogs = append(preparedLogs, preparedReviewLog{
			logID:        logID,
			mistakeID:    item.MistakeID,
			rating:       item.Rating,
			stateBefore:  outcome.StateBefore,
			stateAfter:   outcome.FSRS.State,
			stability:    outcome.FSRS.Stability,
			difficulty:   outcome.FSRS.Difficulty,
			schedDays:    outcome.FSRS.ScheduledDays,
			dueAfter:     outcome.DueAtTime,
			elapsedMs:    item.ElapsedMs,
			prevSnapJSON: string(prevSnapBytes),
		})

		outcomes = append(outcomes, BatchReviewMistakeOutcome{
			ReviewLogID:      logID,
			MistakeID:        item.MistakeID,
			Rating:           item.Rating,
			MasteryStatus:    outcome.DerivedMasteryStatus,
			DueAfter:         repository.FormatISO(outcome.DueAtTime),
			ScheduledDays:    outcome.FSRS.ScheduledDays,
			StateBefore:      outcome.StateBefore,
			StateAfter:       outcome.FSRS.State,
			PreviousSnapshot: previousSnapshot,
		})

		chapterID := derefStr(cur.ChapterID)
		if strings.TrimSpace(cur.KnowledgePoint) != "" || strings.TrimSpace(chapterID) != "" {
			bktInputs = append(bktInputs, KnowledgeObservationInput{
				StudentID:          studentUserID,
				SchoolID:           studentSchoolID,
				KnowledgePointName: cur.KnowledgePoint,
				Subject:            cur.Subject,
				TextbookID:         derefStr(cur.TextbookID),
				ChapterID:          chapterID,
				IdempotencyKey:     "mistake_review:" + logID,
				Source:             "mistake",
				IsCorrect:          item.Rating >= FSRSRatingGood,
			})
			bktItemIndices = append(bktItemIndices, i)
		}
	}

	// Sort unique mistake IDs ascending for deadlock-free locking and UNNEST updates.
	sortedMistakeIDs := append([]string(nil), uniqueIDs...)
	slices.Sort(sortedMistakeIDs)

	updDueAts := make([]time.Time, len(sortedMistakeIDs))
	updStates := make([]int, len(sortedMistakeIDs))
	updStabilities := make([]float64, len(sortedMistakeIDs))
	updDifficulties := make([]float64, len(sortedMistakeIDs))
	updReps := make([]int, len(sortedMistakeIDs))
	updLapses := make([]int, len(sortedMistakeIDs))
	updSchedDays := make([]int, len(sortedMistakeIDs))
	updLearnSteps := make([]int, len(sortedMistakeIDs))
	updMasteries := make([]string, len(sortedMistakeIDs))
	updPracticeDeltas := make([]int, len(sortedMistakeIDs))
	for i, id := range sortedMistakeIDs {
		m := workingMistakes[id]
		updDueAts[i] = *m.DueAt
		updStates[i] = m.FSRSState
		updStabilities[i] = m.FSRSStability
		updDifficulties[i] = m.FSRSDifficulty
		updReps[i] = m.FSRSReps
		updLapses[i] = m.FSRSLapses
		updSchedDays[i] = m.FSRSScheduledDays
		updLearnSteps[i] = m.FSRSLearningSteps
		updMasteries[i] = m.MasteryStatus
		updPracticeDeltas[i] = practiceDeltas[id]
	}

	if err := repository.WithTxInternal(
		ctx,
		s.repo.Pool(),
		"Failed to begin batch review transaction",
		"Failed to commit batch FSRS review",
		func(tx pgx.Tx) error {
			// 1. Acquire row locks on student_mistakes in deterministic ascending id order.
			lockRows, err := tx.Query(
				ctx,
				`SELECT id FROM student_mistakes WHERE id = ANY($1::text[]) ORDER BY id ASC FOR UPDATE`,
				sortedMistakeIDs,
			)
			if err != nil {
				return apierror.Internal("Failed to lock mistakes for batch review")
			}
			lockedCount := 0
			for lockRows.Next() {
				var lockedID string
				if scanErr := lockRows.Scan(&lockedID); scanErr != nil {
					lockRows.Close()
					return apierror.Internal("Failed to scan locked mistake ID")
				}
				lockedCount++
			}
			if err := lockRows.Err(); err != nil {
				lockRows.Close()
				return apierror.Internal("Failed to iterate locked mistake IDs")
			}
			lockRows.Close()
			if lockedCount != len(sortedMistakeIDs) {
				return apierror.NotFound("NOT_FOUND", "Mistake entry not found")
			}

			// 2. Bulk-update student_mistakes via single UNNEST statement.
			if _, err := tx.Exec(
				ctx,
				`UPDATE student_mistakes AS m
				 SET due_at = u.due_at,
				     fsrs_state = u.fsrs_state,
				     fsrs_stability = u.fsrs_stability,
				     fsrs_difficulty = u.fsrs_difficulty,
				     fsrs_reps = u.fsrs_reps,
				     fsrs_lapses = u.fsrs_lapses,
				     fsrs_scheduled_days = u.fsrs_scheduled_days,
				     fsrs_learning_steps = u.fsrs_learning_steps,
				     fsrs_last_review_at = $12::timestamptz,
				     mastery_status = u.mastery_status,
				     practice_count = m.practice_count + u.practice_delta,
				     last_practiced_at = $12::timestamptz,
				     updated_at = $12::timestamptz
				 FROM UNNEST(
				   $1::text[], $2::timestamptz[], $3::integer[], $4::double precision[], $5::double precision[],
				   $6::integer[], $7::integer[], $8::integer[], $9::integer[], $10::text[], $11::integer[]
				 ) AS u(
				   id, due_at, fsrs_state, fsrs_stability, fsrs_difficulty,
				   fsrs_reps, fsrs_lapses, fsrs_scheduled_days, fsrs_learning_steps, mastery_status, practice_delta
				 )
				 WHERE m.id = u.id`,
				sortedMistakeIDs, updDueAts, updStates, updStabilities, updDifficulties,
				updReps, updLapses, updSchedDays, updLearnSteps, updMasteries, updPracticeDeltas, now,
			); err != nil {
				return apierror.Internal("Failed to batch update FSRS state")
			}

			// 3. Best-effort batch BKT mastery update isolated by a PostgreSQL SAVEPOINT.
			var bktResults []*MasteryUpdateResult
			if len(bktInputs) > 0 {
				spTx, spErr := tx.Begin(ctx)
				if spErr != nil {
					slog.WarnContext(ctx, "failed to begin BKT savepoint for batch mistake review", "count", len(bktInputs), "error", spErr)
				} else {
					res, bktErr := s.runBKTBatchInTx(ctx, spTx, bktInputs)
					if bktErr != nil {
						slog.WarnContext(ctx, "bkt batch observation failed for mistake review; rolling back savepoint", "count", len(bktInputs), "error", bktErr)
						if rbErr := spTx.Rollback(ctx); rbErr != nil {
							return apierror.Internal("Failed to rollback BKT savepoint")
						}
					} else if commitErr := spTx.Commit(ctx); commitErr != nil {
						slog.WarnContext(ctx, "failed to release BKT savepoint for batch mistake review", "count", len(bktInputs), "error", commitErr)
						if rbErr := spTx.Rollback(ctx); rbErr != nil {
							return apierror.Internal("Failed to rollback BKT savepoint")
						}
					} else {
						bktResults = res
					}
				}
			}

			// 4. Bulk-insert mistake_review_logs with full FSRS and BKT undo snapshot columns in one UNNEST statement.
			nLogs := len(preparedLogs)
			logIDs := make([]string, nLogs)
			logMistakeIDs := make([]string, nLogs)
			logRatings := make([]int, nLogs)
			logStatesBefore := make([]int, nLogs)
			logStatesAfter := make([]int, nLogs)
			logStabilities := make([]float64, nLogs)
			logDifficulties := make([]float64, nLogs)
			logSchedDays := make([]int, nLogs)
			logDueAfters := make([]time.Time, nLogs)
			logElapsedMs := make([]*int, nLogs)
			logPrevSnaps := make([]string, nLogs)
			logBKTKeys := make([]*string, nLogs)
			logBKTNodes := make([]*string, nLogs)
			logBKTPKnows := make([]*float64, nLogs)
			logBKTAttempts := make([]*int, nLogs)
			logBKTCorrects := make([]*int, nLogs)

			for i, l := range preparedLogs {
				logIDs[i] = l.logID
				logMistakeIDs[i] = l.mistakeID
				logRatings[i] = l.rating
				logStatesBefore[i] = l.stateBefore
				logStatesAfter[i] = l.stateAfter
				logStabilities[i] = l.stability
				logDifficulties[i] = l.difficulty
				logSchedDays[i] = l.schedDays
				logDueAfters[i] = l.dueAfter
				logElapsedMs[i] = l.elapsedMs
				logPrevSnaps[i] = l.prevSnapJSON
			}
			for bktIdx, obs := range bktResults {
				if obs == nil || obs.Deduplicated || strings.TrimSpace(obs.DedupKey) == "" {
					continue
				}
				itemIdx := bktItemIndices[bktIdx]
				dedupKey := obs.DedupKey
				nodeID := obs.NodeID
				pKnowBefore := obs.PKnowBefore
				attemptsBefore := obs.AttemptsBefore
				correctBefore := obs.CorrectBefore
				logBKTKeys[itemIdx] = &dedupKey
				logBKTNodes[itemIdx] = &nodeID
				logBKTPKnows[itemIdx] = &pKnowBefore
				logBKTAttempts[itemIdx] = &attemptsBefore
				logBKTCorrects[itemIdx] = &correctBefore
			}

			if _, err := tx.Exec(
				ctx,
				`INSERT INTO mistake_review_logs (
				   id, mistake_id, student_user_id, school_id, rating,
				   state_before, state_after, stability_after, difficulty_after,
				   scheduled_days, due_after, elapsed_ms, source, reviewed_at,
				   previous_snapshot_json,
				   bkt_idempotency_key, bkt_node_id, bkt_p_know_before, bkt_attempts_before, bkt_correct_before
				 )
				 SELECT
				   u.id, u.mistake_id, $1, $2, u.rating,
				   u.state_before, u.state_after, u.stability_after, u.difficulty_after,
				   u.scheduled_days, u.due_after, u.elapsed_ms, $3, $4::timestamptz,
				   u.previous_snapshot_json,
				   u.bkt_idempotency_key, u.bkt_node_id, u.bkt_p_know_before, u.bkt_attempts_before, u.bkt_correct_before
				 FROM UNNEST(
				   $5::text[], $6::text[], $7::integer[],
				   $8::integer[], $9::integer[], $10::double precision[], $11::double precision[],
				   $12::integer[], $13::timestamptz[], $14::integer[],
				   $15::text[],
				   $16::text[], $17::text[], $18::double precision[], $19::integer[], $20::integer[]
				 ) AS u(
				   id, mistake_id, rating,
				   state_before, state_after, stability_after, difficulty_after,
				   scheduled_days, due_after, elapsed_ms,
				   previous_snapshot_json,
				   bkt_idempotency_key, bkt_node_id, bkt_p_know_before, bkt_attempts_before, bkt_correct_before
				 )`,
				studentUserID, studentSchoolID, source, now,
				logIDs, logMistakeIDs, logRatings,
				logStatesBefore, logStatesAfter, logStabilities, logDifficulties,
				logSchedDays, logDueAfters, logElapsedMs,
				logPrevSnaps,
				logBKTKeys, logBKTNodes, logBKTPKnows, logBKTAttempts, logBKTCorrects,
			); err != nil {
				return apierror.Internal("Failed to batch append mistake review logs")
			}

			// 5. Optional caller hook inside the same atomic transaction.
			if txHook != nil {
				if err := txHook(ctx, tx); err != nil {
					return err
				}
			}
			return nil
		},
	); err != nil {
		return nil, err
	}

	return outcomes, nil
}

func (s *MistakeService) ReviewMistake(ctx context.Context, student *auth.AuthUser, mistakeID string, rating int, elapsedMs *int, source string) (map[string]any, error) {
	if rating < 1 || rating > 4 {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "rating must be 1 (Again), 2 (Hard), 3 (Good), or 4 (Easy)")
	}
	if source != "practice" && source != "paper_worksheet" {
		source = "flashcard"
	}
	elapsedMs = clampElapsedMs(elapsedMs)

	var (
		existing         *repository.MistakeRow
		previousSnapshot PreviousFSRSSnapshot
		outcome          FSRSReviewOutcome
		now              time.Time
		logID            = auth.NewID("mrl", 10)
	)
	if err := repository.WithTxInternal(
		ctx,
		s.repo.Pool(),
		"Failed to begin review transaction",
		"Failed to commit FSRS review",
		func(tx pgx.Tx) error {
			locked, err := s.repo.GetMistakeByIDForUpdateTx(ctx, tx, mistakeID)
			if err != nil {
				return err
			}
			if locked.StudentUserID != student.ID {
				return apierror.Forbidden("FORBIDDEN", "Not authorized to review this mistake entry")
			}
			existing = locked

			previousSnapshot = PreviousFSRSSnapshot{
				DueAt:           repository.FormatISOPtr(locked.DueAt),
				State:           locked.FSRSState,
				Stability:       locked.FSRSStability,
				Difficulty:      locked.FSRSDifficulty,
				Reps:            locked.FSRSReps,
				Lapses:          locked.FSRSLapses,
				ScheduledDays:   locked.FSRSScheduledDays,
				LearningSteps:   locked.FSRSLearningSteps,
				LastReviewAt:    repository.FormatISOPtr(locked.FSRSLastReviewAt),
				MasteryStatus:   locked.MasteryStatus,
				PracticeCount:   locked.PracticeCount,
				LastPracticedAt: repository.FormatISOPtr(locked.LastPracticedAt),
			}

			now = time.Now().UTC()
			outcome = ReviewMistakeCard(FSRSCardInput{
				DueAt:         locked.DueAt,
				State:         locked.FSRSState,
				Stability:     locked.FSRSStability,
				Difficulty:    locked.FSRSDifficulty,
				Reps:          locked.FSRSReps,
				Lapses:        locked.FSRSLapses,
				ScheduledDays: locked.FSRSScheduledDays,
				LearningSteps: locked.FSRSLearningSteps,
				LastReviewAt:  locked.FSRSLastReviewAt,
			}, rating, now)

			prevSnapBytes, _ := json.Marshal(previousSnapshot)
			prevSnapJSON := string(prevSnapBytes)

			if _, err := tx.Exec(
				ctx,
				`UPDATE student_mistakes SET
				   due_at = $1, fsrs_state = $2, fsrs_stability = $3, fsrs_difficulty = $4,
				   fsrs_reps = $5, fsrs_lapses = $6, fsrs_scheduled_days = $7, fsrs_learning_steps = $8,
				   fsrs_last_review_at = $9, mastery_status = $10, practice_count = practice_count + 1,
				   last_practiced_at = $9, updated_at = $9
				 WHERE id = $11`,
				outcome.DueAtTime, outcome.FSRS.State, outcome.FSRS.Stability, outcome.FSRS.Difficulty,
				outcome.FSRS.Reps, outcome.FSRS.Lapses, outcome.FSRS.ScheduledDays, outcome.FSRS.LearningSteps,
				now, outcome.DerivedMasteryStatus, mistakeID,
			); err != nil {
				return apierror.Internal("Failed to update FSRS state")
			}

			if _, err := tx.Exec(
				ctx,
				`INSERT INTO mistake_review_logs (
				   id, mistake_id, student_user_id, school_id, rating,
				   state_before, state_after, stability_after, difficulty_after,
				   scheduled_days, due_after, elapsed_ms, source, reviewed_at,
				   previous_snapshot_json
				 ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
				logID, mistakeID, student.ID, student.SchoolID, rating,
				outcome.StateBefore, outcome.FSRS.State, outcome.FSRS.Stability, outcome.FSRS.Difficulty,
				outcome.FSRS.ScheduledDays, outcome.DueAtTime, elapsedMs, source, now,
				prevSnapJSON,
			); err != nil {
				return apierror.Internal("Failed to append mistake review log")
			}
			return nil
		},
	); err != nil {
		return nil, err
	}

	// Best-effort BKT mastery update with stable idempotency key and pre-change snapshot backfill for atomic undo.
	s.recordMistakeReviewBKT(ctx, student, logID, existing.KnowledgePoint, existing.Subject, derefStr(existing.TextbookID), derefStr(existing.ChapterID), rating >= FSRSRatingGood)

	updated, err := s.repo.GetMistakeByID(ctx, mistakeID)
	if err != nil {
		return nil, err
	}
	return map[string]any{
		"mistake": formatMistakeItem(*updated, now),
		"reviewLog": map[string]any{
			"id":            logID,
			"mistakeId":     mistakeID,
			"rating":        rating,
			"stateBefore":   outcome.StateBefore,
			"stateAfter":    outcome.FSRS.State,
			"scheduledDays": outcome.FSRS.ScheduledDays,
			"dueAfter":      repository.FormatISO(outcome.DueAtTime),
			"elapsedMs":     elapsedMs,
			"reviewedAt":    repository.FormatISO(now),
		},
		"previousSnapshot": previousSnapshot,
	}, nil
}

func (s *MistakeService) recordMistakeReviewBKT(
	ctx context.Context,
	student *auth.AuthUser,
	logID, kp, subject, textbookID, chapterID string,
	isCorrect bool,
) {
	if strings.TrimSpace(kp) == "" && strings.TrimSpace(chapterID) == "" {
		return
	}
	obs, err := RecordKnowledgeObservation(ctx, s.repo.Pool(), KnowledgeObservationInput{
		StudentID:          student.ID,
		SchoolID:           student.SchoolID,
		KnowledgePointName: kp,
		Subject:            subject,
		TextbookID:         textbookID,
		ChapterID:          chapterID,
		IdempotencyKey:     "mistake_review:" + logID,
		Source:             "mistake",
		IsCorrect:          isCorrect,
	})
	if err != nil {
		slog.WarnContext(ctx, "bkt observation failed for mistake review", "logId", logID, "error", err)
		return
	}
	if obs == nil || obs.Deduplicated || strings.TrimSpace(obs.DedupKey) == "" {
		return
	}
	if _, err := s.repo.Pool().Exec(
		ctx,
		`UPDATE mistake_review_logs
		 SET bkt_idempotency_key = $1,
		     bkt_node_id = $2,
		     bkt_p_know_before = $3,
		     bkt_attempts_before = $4,
		     bkt_correct_before = $5
		 WHERE id = $6`,
		obs.DedupKey, obs.NodeID, obs.PKnowBefore, obs.AttemptsBefore, obs.CorrectBefore, logID,
	); err != nil {
		slog.WarnContext(ctx, "failed to backfill BKT rollback snapshot on mistake_review_logs", "logId", logID, "error", err)
	}
}

func rollbackMistakeReviewBKTInTx(
	ctx context.Context,
	tx pgx.Tx,
	studentID string,
	logRow *repository.MistakeReviewLogRow,
	now time.Time,
) error {
	if logRow == nil || logRow.BKTIdempotencyKey == nil || logRow.BKTNodeID == nil {
		return nil
	}
	idempKey := strings.TrimSpace(*logRow.BKTIdempotencyKey)
	nodeID := strings.TrimSpace(*logRow.BKTNodeID)
	if idempKey == "" || nodeID == "" {
		return nil
	}

	var obsCreatedAt time.Time
	var obsIsCorrect bool
	err := tx.QueryRow(
		ctx,
		`SELECT created_at, is_correct
		 FROM bkt_observation_idempotency
		 WHERE idempotency_key = $1 AND student_user_id = $2
		 FOR UPDATE`,
		idempKey, studentID,
	).Scan(&obsCreatedAt, &obsIsCorrect)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		return apierror.Internal("Failed to load BKT observation idempotency record")
	}

	var hasNewerObs bool
	if err := tx.QueryRow(
		ctx,
		`SELECT EXISTS (
		   SELECT 1 FROM bkt_observation_idempotency
		   WHERE student_user_id = $1 AND node_id = $2
		     AND idempotency_key <> $3
		     AND created_at > $4
		 )`,
		studentID, nodeID, idempKey, obsCreatedAt,
	).Scan(&hasNewerObs); err != nil {
		return apierror.Internal("Failed to verify BKT observation order")
	}

	var curPKnow float64
	var curAttempts, curCorrect int
	masteryErr := tx.QueryRow(
		ctx,
		`SELECT p_know, attempts, correct_count
		 FROM student_knowledge_mastery
		 WHERE student_user_id = $1 AND node_id = $2
		 FOR UPDATE`,
		studentID, nodeID,
	).Scan(&curPKnow, &curAttempts, &curCorrect)
	if masteryErr != nil && !errors.Is(masteryErr, pgx.ErrNoRows) {
		return apierror.Internal("Failed to lock BKT mastery state")
	}

	if masteryErr == nil {
		expectedCorrectDelta := 0
		if obsIsCorrect {
			expectedCorrectDelta = 1
		}
		canExactRestore := !hasNewerObs &&
			logRow.BKTPKnowBefore != nil &&
			logRow.BKTAttemptsBefore != nil &&
			logRow.BKTCorrectBefore != nil &&
			curAttempts == *logRow.BKTAttemptsBefore+1 &&
			curCorrect == *logRow.BKTCorrectBefore+expectedCorrectDelta

		if canExactRestore {
			if _, err := tx.Exec(
				ctx,
				`UPDATE student_knowledge_mastery
				 SET p_know = $1, attempts = $2, correct_count = $3, updated_at = $4
				 WHERE student_user_id = $5 AND node_id = $6`,
				*logRow.BKTPKnowBefore, *logRow.BKTAttemptsBefore, *logRow.BKTCorrectBefore,
				now, studentID, nodeID,
			); err != nil {
				return apierror.Internal("Failed to restore BKT mastery snapshot")
			}
		} else {
			// A newer observation occurred after this review; decrement only this single count without overwriting newer p_know.
			newAttempts := max(curAttempts-1, 0)
			newCorrect := min(max(curCorrect-expectedCorrectDelta, 0), newAttempts)
			if _, err := tx.Exec(
				ctx,
				`UPDATE student_knowledge_mastery
				 SET attempts = $1, correct_count = $2, updated_at = $3
				 WHERE student_user_id = $4 AND node_id = $5`,
				newAttempts, newCorrect, now, studentID, nodeID,
			); err != nil {
				return apierror.Internal("Failed to adjust BKT mastery counters")
			}
		}
	}

	if _, err := tx.Exec(
		ctx,
		`DELETE FROM bkt_observation_idempotency
		 WHERE idempotency_key = $1 AND student_user_id = $2`,
		idempKey, studentID,
	); err != nil {
		return apierror.Internal("Failed to delete BKT observation idempotency record")
	}
	return nil
}

func (s *MistakeService) UndoReviewMistake(ctx context.Context, student *auth.AuthUser, mistakeID string, in UndoReviewInput) (map[string]any, error) {
	logID := strings.TrimSpace(in.ReviewLogID)
	if logID == "" {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "reviewLogId is required")
	}
	existing, err := s.repo.GetMistakeByID(ctx, mistakeID)
	if err != nil {
		return nil, err
	}
	if existing.StudentUserID != student.ID {
		return nil, apierror.Forbidden("FORBIDDEN", "Not authorized to undo this mistake review")
	}

	logRow, err := s.repo.GetReviewLogByID(ctx, logID)
	if err != nil {
		return nil, err
	}
	if logRow.StudentUserID != student.ID || logRow.MistakeID != mistakeID {
		return nil, apierror.Forbidden("FORBIDDEN", "Review log does not belong to this mistake")
	}
	if logRow.Source != "flashcard" {
		return nil, apierror.BadRequest("UNDO_NOT_ALLOWED", "Only flashcard reviews can be undone")
	}

	now := time.Now().UTC()
	if !ValidateUndoReviewWindow(logRow.ReviewedAt, now) {
		return nil, apierror.BadRequest("UNDO_WINDOW_EXPIRED", "Undo window (5 minutes) has expired")
	}

	// Never trust client-supplied in.PreviousSnapshot; always restore from server-persisted snapshot.
	if logRow.PreviousSnapshotJSON == nil || strings.TrimSpace(*logRow.PreviousSnapshotJSON) == "" {
		return nil, apierror.BadRequest("UNDO_SNAPSHOT_UNAVAILABLE", "Server-side undo snapshot is unavailable for this review log")
	}
	var snap PreviousFSRSSnapshot
	if err := json.Unmarshal([]byte(*logRow.PreviousSnapshotJSON), &snap); err != nil {
		return nil, apierror.BadRequest("UNDO_SNAPSHOT_UNAVAILABLE", "Server-side undo snapshot is invalid")
	}

	mastery := snap.MasteryStatus
	if mastery != "unmastered" && mastery != "reviewing" && mastery != "mastered" {
		mastery = existing.MasteryStatus
	}
	stateVal := snap.State
	if stateVal < FSRSStateNew || stateVal > FSRSStateRelearning {
		stateVal = FSRSStateNew
	}
	practiceCount := max(snap.PracticeCount, 0)

	if err := repository.WithTxInternal(
		ctx,
		s.repo.Pool(),
		"Failed to begin undo transaction",
		"Failed to commit review undo",
		func(tx pgx.Tx) error {
			// Lock the mistake row to serialize concurrent reviews/undos on the same mistake.
			var lockedID string
			if err := tx.QueryRow(
				ctx,
				`SELECT id FROM student_mistakes WHERE id = $1 AND student_user_id = $2 FOR UPDATE`,
				mistakeID, student.ID,
			).Scan(&lockedID); err != nil {
				if errors.Is(err, pgx.ErrNoRows) {
					return apierror.NotFound("NOT_FOUND", "Mistake entry not found")
				}
				return apierror.Internal("Failed to lock mistake entry")
			}

			var latestID string
			if err := tx.QueryRow(
				ctx,
				`SELECT id FROM mistake_review_logs
				 WHERE mistake_id = $1 AND student_user_id = $2
				 ORDER BY reviewed_at DESC, id DESC LIMIT 1`,
				mistakeID, student.ID,
			).Scan(&latestID); err != nil {
				if errors.Is(err, pgx.ErrNoRows) {
					return apierror.BadRequest("UNDO_STALE", "Review log was already undone")
				}
				return apierror.Internal("Failed to verify latest review log")
			}
			if latestID != logID {
				return apierror.BadRequest("UNDO_STALE", "Only the most recent review for this mistake can be undone")
			}

			delTag, err := tx.Exec(
				ctx,
				`DELETE FROM mistake_review_logs WHERE id = $1 AND student_user_id = $2`,
				logID, student.ID,
			)
			if err != nil {
				return apierror.Internal("Failed to delete review log")
			}
			if delTag.RowsAffected() == 0 {
				return apierror.BadRequest("UNDO_STALE", "Review log was already undone")
			}

			if _, err := tx.Exec(
				ctx,
				`UPDATE student_mistakes SET
				   due_at = $1, fsrs_state = $2, fsrs_stability = $3, fsrs_difficulty = $4,
				   fsrs_reps = $5, fsrs_lapses = $6, fsrs_scheduled_days = $7, fsrs_learning_steps = $8,
				   fsrs_last_review_at = $9, mastery_status = $10, practice_count = $11,
				   last_practiced_at = $12, updated_at = $13
				 WHERE id = $14 AND student_user_id = $15`,
				parseOptionalISO(snap.DueAt), stateVal, snap.Stability, snap.Difficulty,
				snap.Reps, snap.Lapses, snap.ScheduledDays, snap.LearningSteps,
				parseOptionalISO(snap.LastReviewAt), mastery, practiceCount,
				parseOptionalISO(snap.LastPracticedAt), now, mistakeID, student.ID,
			); err != nil {
				return apierror.Internal("Failed to restore FSRS state")
			}

			if err := rollbackMistakeReviewBKTInTx(ctx, tx, student.ID, logRow, now); err != nil {
				return err
			}
			return nil
		},
	); err != nil {
		return nil, err
	}

	restored, err := s.repo.GetMistakeByID(ctx, mistakeID)
	if err != nil {
		return nil, err
	}
	return map[string]any{
		"undone":  true,
		"mistake": formatMistakeItem(*restored, now),
	}, nil
}

func (s *MistakeService) updateBKTForKnowledgePoint(ctx context.Context, student *auth.AuthUser, nodeID, kp, subject, textbookID, chapterID string, isCorrect bool, idempotencyKey string) {
	if strings.TrimSpace(nodeID) == "" && strings.TrimSpace(kp) == "" && strings.TrimSpace(chapterID) == "" {
		return
	}
	RecordKnowledgeObservationsBestEffort(ctx, s.repo.Pool(), []KnowledgeObservationInput{{
		StudentID:          student.ID,
		SchoolID:           student.SchoolID,
		NodeID:             nodeID,
		KnowledgePointName: kp,
		Subject:            subject,
		TextbookID:         textbookID,
		ChapterID:          chapterID,
		IdempotencyKey:     strings.TrimSpace(idempotencyKey),
		Source:             "mistake",
		IsCorrect:          isCorrect,
	}}, "mistake")
}

type ImportMistakeFromSubmissionInput struct {
	SubmissionID    string `json:"submissionId"`
	AssignmentID    string `json:"assignmentId"`
	QuestionID      string `json:"questionId"`
	SplitByQuestion bool   `json:"splitByQuestion"`
	KnowledgePoint  string `json:"knowledgePoint"`
	ErrorReason     string `json:"errorReason"`
	Difficulty      string `json:"difficulty"`
}

const defaultSubmissionMistakeErrorReason = "作业/测验错题整理"

// AutoIngestMistakeItem describes a single mistake candidate to auto-ingest into student_mistakes.
type AutoIngestMistakeItem struct {
	ClassID        *string
	CourseID       *string
	AssignmentID   *string
	SubmissionID   *string
	TextbookID     *string
	ChapterID      *string
	SourceType     string // "manual" | "submission" | "oer" | "practice"
	Subject        string
	KnowledgePoint string
	QuestionText   string
	StudentAnswer  string
	CorrectAnswer  string
	ErrorReason    string
	Difficulty     string // "easy" | "medium" | "hard"
}

// AutoIngestMistakesInput is the unified batch payload for server-side mistake auto-ingestion.
type AutoIngestMistakesInput struct {
	StudentUserID string
	SchoolID      string
	Items         []AutoIngestMistakeItem
}

// AutoIngestMistakesResult summarizes how many mistakes were created, enriched, or deduplicated.
type AutoIngestMistakesResult struct {
	CreatedCount int
	UpdatedCount int
	SkippedCount int
	CreatedIDs   []string
}

// MistakeIngestor is the minimal interface injected into AssignmentService and TextbookService.
type MistakeIngestor interface {
	AutoIngestMistakes(ctx context.Context, in AutoIngestMistakesInput) (AutoIngestMistakesResult, error)
}

// BatchMistakeIngestor 为可选批量错题自动收录扩展接口，供批量放分等场景一次性完成全班查重与写回。
type BatchMistakeIngestor interface {
	MistakeIngestor
	AutoIngestMistakesBatch(ctx context.Context, inputs []AutoIngestMistakesInput) (AutoIngestMistakesResult, error)
}

// AutoIngestMistakesBestEffort invokes MistakeIngestor in a non-blocking, best-effort manner.
// Failures are logged as structured warnings and never block the primary transaction/request flow.
func AutoIngestMistakesBestEffort(ctx context.Context, ingestor MistakeIngestor, in AutoIngestMistakesInput, sourceTag string) {
	if ingestor == nil || len(in.Items) == 0 || strings.TrimSpace(in.StudentUserID) == "" {
		return
	}
	if _, err := ingestor.AutoIngestMistakes(ctx, in); err != nil {
		slog.WarnContext(
			ctx,
			"best-effort mistake auto-ingest failed",
			"source", sourceTag,
			"studentUserId", in.StudentUserID,
			"itemCount", len(in.Items),
			"error", err,
		)
	}
}

// AutoIngestMistakesBatchBestEffort 优先通过 BatchMistakeIngestor 批量自动收录错题；
// 当注入对象仅实现原 MistakeIngestor 接口时自动平滑回退为逐条调用，且异常仅记录告警日志不阻断主流程。
func AutoIngestMistakesBatchBestEffort(ctx context.Context, ingestor MistakeIngestor, inputs []AutoIngestMistakesInput, sourceTag string) {
	if ingestor == nil || len(inputs) == 0 {
		return
	}
	valid := make([]AutoIngestMistakesInput, 0, len(inputs))
	totalItems := 0
	for _, in := range inputs {
		if strings.TrimSpace(in.StudentUserID) == "" || len(in.Items) == 0 {
			continue
		}
		valid = append(valid, in)
		totalItems += len(in.Items)
	}
	if len(valid) == 0 {
		return
	}
	if batchIngestor, ok := ingestor.(BatchMistakeIngestor); ok {
		if _, err := batchIngestor.AutoIngestMistakesBatch(ctx, valid); err != nil {
			slog.WarnContext(
				ctx,
				"best-effort batch mistake auto-ingest failed",
				"source", sourceTag,
				"batchCount", len(valid),
				"itemCount", totalItems,
				"error", err,
			)
		}
		return
	}
	for _, in := range valid {
		AutoIngestMistakesBestEffort(ctx, ingestor, in, sourceTag)
	}
}

func normalizeMistakeSourceType(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "manual", "submission", "oer", "practice":
		return strings.ToLower(strings.TrimSpace(raw))
	default:
		return "manual"
	}
}

func normalizeMistakeDifficulty(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "easy", "medium", "hard":
		return strings.ToLower(strings.TrimSpace(raw))
	default:
		return "medium"
	}
}

func resolveSubmissionKnowledgePoint(explicit, knowledgePtsJSON, fallbackTitle string) string {
	if kp := strings.TrimSpace(explicit); kp != "" {
		return kp
	}
	for _, kp := range ExtractKnowledgePointsFromJSON(knowledgePtsJSON) {
		if trimmed := strings.TrimSpace(kp); trimmed != "" {
			return trimmed
		}
	}
	if title := strings.TrimSpace(fallbackTitle); title != "" {
		return title
	}
	return "综合"
}

func extractAIFeedbackErrorSummary(aiFeedbackJSON *string) string {
	if aiFeedbackJSON == nil {
		return ""
	}
	raw := strings.TrimSpace(*aiFeedbackJSON)
	if raw == "" || raw == "null" || raw == "{}" {
		return ""
	}
	var parsed struct {
		Weaknesses    []string `json:"weaknesses"`
		KnowledgeGaps []string `json:"knowledgeGaps"`
		Feedback      string   `json:"feedback"`
	}
	if err := json.Unmarshal([]byte(raw), &parsed); err != nil {
		return ""
	}
	var parts []string
	for _, w := range parsed.Weaknesses {
		if t := strings.TrimSpace(w); t != "" {
			parts = append(parts, t)
		}
	}
	if len(parts) == 0 {
		for _, g := range parsed.KnowledgeGaps {
			if t := strings.TrimSpace(g); t != "" {
				parts = append(parts, t)
			}
		}
	}
	if len(parts) > 0 {
		return strings.Join(parts, "；")
	}
	return strings.TrimSpace(parsed.Feedback)
}

func resolveSubmissionMistakeErrorReason(explicit, questionComment, teacherFeedback string, aiFeedbackJSON *string) string {
	if v := strings.TrimSpace(explicit); v != "" {
		return v
	}
	if v := strings.TrimSpace(questionComment); v != "" {
		return v
	}
	if v := strings.TrimSpace(teacherFeedback); v != "" {
		return v
	}
	if v := extractAIFeedbackErrorSummary(aiFeedbackJSON); v != "" {
		return v
	}
	return defaultSubmissionMistakeErrorReason
}

func shouldEnrichExistingMistakeErrorReason(existingReason, incomingReason string, existingFSRSReps int) bool {
	if existingFSRSReps > 0 {
		return false
	}
	inc := strings.TrimSpace(incomingReason)
	if inc == "" || inc == defaultSubmissionMistakeErrorReason {
		return false
	}
	cur := strings.TrimSpace(existingReason)
	return cur == "" || cur == defaultSubmissionMistakeErrorReason
}

const defaultMistakeAutoIngestBatchSize = 500

type preparedMistakeCandidate struct {
	batchKey      string
	schoolID      string
	studentID     string
	classID       *string
	courseID      *string
	assignmentID  *string
	submissionID  *string
	subIDTrimmed  string
	subject       string
	knowledgePt   string
	questionText  string
	studentAnswer string
	correctAnswer string
	errorReason   string
	difficulty    string
	sourceType    string
	textbookID    *string
	chapterID     *string
}

type existingMistakeSnapshot struct {
	id            string
	errorReason   string
	correctAnswer string
	fsrsReps      int
}

type mistakeEnrichUpdate struct {
	id            string
	errorReason   string
	correctAnswer string
}

// AutoIngestMistakes idempotently inserts wrong questions into student_mistakes with FSRS initial state
// and due_at = NOW(). Existing mistakes are deduplicated without ever overwriting student notes or
// existing FSRS review progress (fsrs_reps > 0).
func (s *MistakeService) AutoIngestMistakes(ctx context.Context, in AutoIngestMistakesInput) (AutoIngestMistakesResult, error) {
	return s.AutoIngestMistakesBatch(ctx, []AutoIngestMistakesInput{in})
}

// AutoIngestMistakesBatch 批量幂等自动收录多份学生错题：
// 先在内存中汇总并批内去重，再按 submission_id/source_type 批量预加载已存在错题，
// 最后通过 UNNEST 分别批量更新（仅限 fsrs_reps = 0 且不覆盖学生笔记）与批量插入新错题。
func (s *MistakeService) AutoIngestMistakesBatch(ctx context.Context, inputs []AutoIngestMistakesInput) (AutoIngestMistakesResult, error) {
	var res AutoIngestMistakesResult
	if s == nil || s.repo == nil || s.repo.Pool() == nil || len(inputs) == 0 {
		return res, nil
	}

	totalRawItems := 0
	for _, in := range inputs {
		totalRawItems += len(in.Items)
	}
	if totalRawItems == 0 {
		return res, nil
	}

	candidates := make([]preparedMistakeCandidate, 0, totalRawItems)
	seenInBatch := make(map[string]struct{}, totalRawItems)

	subStudentSet := make(map[string]struct{})
	subStudentIDs := make([]string, 0)
	subIDSet := make(map[string]struct{})
	subIDs := make([]string, 0)

	srcStudentSet := make(map[string]struct{})
	srcStudentIDs := make([]string, 0)
	srcTypeSet := make(map[string]struct{})
	srcTypes := make([]string, 0)

	for _, in := range inputs {
		studentID := strings.TrimSpace(in.StudentUserID)
		schoolID := strings.TrimSpace(in.SchoolID)
		if studentID == "" || schoolID == "" || len(in.Items) == 0 {
			continue
		}
		for _, item := range in.Items {
			qText := strings.TrimSpace(item.QuestionText)
			if qText == "" {
				continue
			}
			sourceType := normalizeMistakeSourceType(item.SourceType)
			subject := strings.TrimSpace(item.Subject)
			if subject == "" {
				subject = "综合"
			}
			kp := strings.TrimSpace(item.KnowledgePoint)
			if kp == "" {
				kp = subject
			}
			diff := normalizeMistakeDifficulty(item.Difficulty)
			studentAns := strings.TrimSpace(item.StudentAnswer)
			correctAns := strings.TrimSpace(item.CorrectAnswer)
			errReason := strings.TrimSpace(item.ErrorReason)

			subID := ""
			if item.SubmissionID != nil {
				subID = strings.TrimSpace(*item.SubmissionID)
			}

			var batchKey string
			if subID != "" {
				batchKey = "sub:" + studentID + "\x00" + subID + "\x00" + qText
			} else {
				batchKey = "src:" + studentID + "\x00" + sourceType + "\x00" + qText
			}
			if _, dup := seenInBatch[batchKey]; dup {
				res.SkippedCount++
				continue
			}
			seenInBatch[batchKey] = struct{}{}

			candidates = append(candidates, preparedMistakeCandidate{
				batchKey:      batchKey,
				schoolID:      schoolID,
				studentID:     studentID,
				classID:       item.ClassID,
				courseID:      item.CourseID,
				assignmentID:  item.AssignmentID,
				submissionID:  item.SubmissionID,
				subIDTrimmed:  subID,
				subject:       subject,
				knowledgePt:   kp,
				questionText:  qText,
				studentAnswer: studentAns,
				correctAnswer: correctAns,
				errorReason:   errReason,
				difficulty:    diff,
				sourceType:    sourceType,
				textbookID:    item.TextbookID,
				chapterID:     item.ChapterID,
			})

			if subID != "" {
				if _, ok := subStudentSet[studentID]; !ok {
					subStudentSet[studentID] = struct{}{}
					subStudentIDs = append(subStudentIDs, studentID)
				}
				if _, ok := subIDSet[subID]; !ok {
					subIDSet[subID] = struct{}{}
					subIDs = append(subIDs, subID)
				}
			} else {
				if _, ok := srcStudentSet[studentID]; !ok {
					srcStudentSet[studentID] = struct{}{}
					srcStudentIDs = append(srcStudentIDs, studentID)
				}
				if _, ok := srcTypeSet[sourceType]; !ok {
					srcTypeSet[sourceType] = struct{}{}
					srcTypes = append(srcTypes, sourceType)
				}
			}
		}
	}

	if len(candidates) == 0 {
		return res, nil
	}

	pool := s.repo.Pool()
	existingByKey := make(map[string]existingMistakeSnapshot, len(candidates))

	// 1. 批量预加载按 submission_id 去重的已有错题（命中部分索引 idx_student_mistakes_submission_dedupe）
	if len(subIDs) > 0 {
		rows, err := pool.Query(
			ctx,
			`SELECT id, student_user_id, submission_id, question_text, error_reason, correct_answer, fsrs_reps
			 FROM student_mistakes
			 WHERE student_user_id = ANY($1::text[])
			   AND submission_id IS NOT NULL
			   AND submission_id = ANY($2::text[])`,
			subStudentIDs, subIDs,
		)
		if err != nil {
			return res, err
		}
		for rows.Next() {
			var (
				snap  existingMistakeSnapshot
				stuID string
				subID string
				qText string
			)
			if scanErr := rows.Scan(&snap.id, &stuID, &subID, &qText, &snap.errorReason, &snap.correctAnswer, &snap.fsrsReps); scanErr != nil {
				rows.Close()
				return res, scanErr
			}
			key := "sub:" + stuID + "\x00" + subID + "\x00" + qText
			if _, exists := existingByKey[key]; !exists {
				existingByKey[key] = snap
			}
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return res, err
		}
		rows.Close()
	}

	// 2. 批量预加载按 source_type 去重的已有错题（非作业提交来源）
	if len(srcStudentIDs) > 0 {
		rows, err := pool.Query(
			ctx,
			`SELECT id, student_user_id, source_type, question_text, error_reason, correct_answer, fsrs_reps
			 FROM student_mistakes
			 WHERE student_user_id = ANY($1::text[])
			   AND source_type = ANY($2::text[])`,
			srcStudentIDs, srcTypes,
		)
		if err != nil {
			return res, err
		}
		for rows.Next() {
			var (
				snap       existingMistakeSnapshot
				stuID      string
				sourceType string
				qText      string
			)
			if scanErr := rows.Scan(&snap.id, &stuID, &sourceType, &qText, &snap.errorReason, &snap.correctAnswer, &snap.fsrsReps); scanErr != nil {
				rows.Close()
				return res, scanErr
			}
			key := "src:" + stuID + "\x00" + sourceType + "\x00" + qText
			if _, exists := existingByKey[key]; !exists {
				existingByKey[key] = snap
			}
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return res, err
		}
		rows.Close()
	}

	// 3. 内存中比对拆分为待补充更新列表与待新增列表，严格保留 notes 与 fsrs_reps > 0 保护规则
	toUpdate := make([]mistakeEnrichUpdate, 0)
	seenUpdateID := make(map[string]struct{})
	toInsert := make([]preparedMistakeCandidate, 0, len(candidates))
	insertIDs := make([]string, 0, len(candidates))

	for _, cand := range candidates {
		if existing, found := existingByKey[cand.batchKey]; found && existing.id != "" {
			enrichReason := shouldEnrichExistingMistakeErrorReason(existing.errorReason, cand.errorReason, existing.fsrsReps)
			enrichCorrect := existing.fsrsReps == 0 && strings.TrimSpace(existing.correctAnswer) == "" && cand.correctAnswer != ""
			if enrichReason || enrichCorrect {
				if _, dupID := seenUpdateID[existing.id]; dupID {
					res.SkippedCount++
					continue
				}
				seenUpdateID[existing.id] = struct{}{}
				nextReason := existing.errorReason
				if enrichReason {
					nextReason = cand.errorReason
				}
				nextCorrect := existing.correctAnswer
				if enrichCorrect {
					nextCorrect = cand.correctAnswer
				}
				toUpdate = append(toUpdate, mistakeEnrichUpdate{
					id:            existing.id,
					errorReason:   nextReason,
					correctAnswer: nextCorrect,
				})
				res.UpdatedCount++
			} else {
				res.SkippedCount++
			}
			continue
		}

		id := auth.NewID("mst", 10)
		toInsert = append(toInsert, cand)
		insertIDs = append(insertIDs, id)
	}

	now := time.Now().UTC()

	// 4. 分片批量更新待补充的既有错题（仅当 fsrs_reps = 0）
	for start := 0; start < len(toUpdate); start += defaultMistakeAutoIngestBatchSize {
		end := min(start+defaultMistakeAutoIngestBatchSize, len(toUpdate))
		chunk := toUpdate[start:end]
		n := len(chunk)
		ids := make([]string, n)
		reasons := make([]string, n)
		corrects := make([]string, n)
		for i, u := range chunk {
			ids[i] = u.id
			reasons[i] = u.errorReason
			corrects[i] = u.correctAnswer
		}
		if _, updErr := pool.Exec(
			ctx,
			`UPDATE student_mistakes AS sm
			 SET error_reason = v.error_reason,
			     correct_answer = v.correct_answer,
			     updated_at = $4::timestamptz
			 FROM UNNEST($1::text[], $2::text[], $3::text[]) AS v(id, error_reason, correct_answer)
			 WHERE sm.id = v.id
			   AND sm.fsrs_reps = 0`,
			ids, reasons, corrects, now,
		); updErr != nil {
			return res, updErr
		}
	}

	// 5. 分片批量插入新错题
	for start := 0; start < len(toInsert); start += defaultMistakeAutoIngestBatchSize {
		end := min(start+defaultMistakeAutoIngestBatchSize, len(toInsert))
		chunk := toInsert[start:end]
		chunkIDs := insertIDs[start:end]
		n := len(chunk)

		schoolIDs := make([]string, n)
		studentIDs := make([]string, n)
		classIDs := make([]*string, n)
		courseIDs := make([]*string, n)
		assignmentIDs := make([]*string, n)
		submissionIDs := make([]*string, n)
		subjects := make([]string, n)
		kps := make([]string, n)
		qTexts := make([]string, n)
		studentAnswers := make([]string, n)
		correctAnswers := make([]string, n)
		errorReasons := make([]string, n)
		difficulties := make([]string, n)
		sourceTypes := make([]string, n)
		textbookIDs := make([]*string, n)
		chapterIDs := make([]*string, n)

		for i, c := range chunk {
			schoolIDs[i] = c.schoolID
			studentIDs[i] = c.studentID
			classIDs[i] = c.classID
			courseIDs[i] = c.courseID
			assignmentIDs[i] = c.assignmentID
			submissionIDs[i] = c.submissionID
			subjects[i] = c.subject
			kps[i] = c.knowledgePt
			qTexts[i] = c.questionText
			studentAnswers[i] = c.studentAnswer
			correctAnswers[i] = c.correctAnswer
			errorReasons[i] = c.errorReason
			difficulties[i] = c.difficulty
			sourceTypes[i] = c.sourceType
			textbookIDs[i] = c.textbookID
			chapterIDs[i] = c.chapterID
		}

		if _, insErr := pool.Exec(
			ctx,
			`INSERT INTO student_mistakes (
			   id, school_id, student_user_id, class_id, course_id, assignment_id, submission_id,
			   subject, knowledge_point, question_text, student_answer, correct_answer, error_reason,
			   difficulty, mastery_status, notes, source_type, practice_count,
			   textbook_id, chapter_id, due_at,
			   fsrs_state, fsrs_stability, fsrs_difficulty, fsrs_reps, fsrs_lapses,
			   fsrs_scheduled_days, fsrs_learning_steps,
			   created_at, updated_at
			 )
			 SELECT
			   v.id, v.school_id, v.student_user_id, v.class_id, v.course_id, v.assignment_id, v.submission_id,
			   v.subject, v.knowledge_point, v.question_text, v.student_answer, v.correct_answer, v.error_reason,
			   v.difficulty, 'unmastered', '', v.source_type, 0,
			   v.textbook_id, v.chapter_id, $18::timestamptz,
			   0, 0, 0, 0, 0,
			   0, 0,
			   $18::timestamptz, $18::timestamptz
			 FROM UNNEST(
			   $1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::text[],
			   $8::text[], $9::text[], $10::text[], $11::text[], $12::text[], $13::text[],
			   $14::text[], $15::text[], $16::text[], $17::text[]
			 ) AS v(
			   id, school_id, student_user_id, class_id, course_id, assignment_id, submission_id,
			   subject, knowledge_point, question_text, student_answer, correct_answer, error_reason,
			   difficulty, source_type, textbook_id, chapter_id
			 )`,
			chunkIDs, schoolIDs, studentIDs, classIDs, courseIDs, assignmentIDs, submissionIDs,
			subjects, kps, qTexts, studentAnswers, correctAnswers, errorReasons,
			difficulties, sourceTypes, textbookIDs, chapterIDs, now,
		); insErr != nil {
			return res, insErr
		}
		res.CreatedCount += n
		res.CreatedIDs = append(res.CreatedIDs, chunkIDs...)
	}

	return res, nil
}

// MistakeImportCandidate represents one question or submission entry to be imported into the mistake notebook.
type MistakeImportCandidate struct {
	QuestionID    string
	QuestionText  string
	StudentAnswer string
	CorrectAnswer string
}

// SelectMistakeImportCandidates filters submission questions for mistake notebook import.
//   - When questionID is specified, imports that specific question (manual single-question import).
//   - When importing a whole paper with structured questions, skips correctly answered objective questions
//     and skips subjective questions where teacher-recorded score >= maxPoints.
//   - Only falls back to whole-submission import when the assignment has no structured questions.
//
// IsPaperScanArchiveLogContent returns true when content is a system-generated bulk paper scan
// archive log rather than actual typed student answer text, preventing mistake notebook pollution.
func IsPaperScanArchiveLogContent(content string) bool {
	trimmed := strings.TrimSpace(content)
	if trimmed == "" {
		return false
	}
	return strings.HasPrefix(trimmed, "【教师批量扫卷归档】")
}

// MistakeImportSelectOptions configures source-aware guardrails when selecting mistake candidates.
type MistakeImportSelectOptions struct {
	SubmissionSource         string
	ExplicitWrongQuestionIDs []string
}

// SelectMistakeImportCandidatesWithOptions enforces source and evidence guardrails so paper scan
// archive logs or unscored whole-paper question sets are never erroneously ingested into student_mistakes.
func SelectMistakeImportCandidatesWithOptions(
	questions []AssignmentQuestion,
	ansByQ map[string]string,
	questionID string,
	titleZh string,
	content string,
	questionScores []QuestionScoreItem,
	opts MistakeImportSelectOptions,
) (cands []MistakeImportCandidate, skippedCorrect int) {
	isPaperScan := strings.EqualFold(strings.TrimSpace(opts.SubmissionSource), "paper_scan") || IsPaperScanArchiveLogContent(content)

	// Guardrail 1: If teacher explicitly marked wrong question IDs, only ingest those whitelisted questions.
	if len(opts.ExplicitWrongQuestionIDs) > 0 && len(questions) > 0 {
		wanted := make(map[string]struct{}, len(opts.ExplicitWrongQuestionIDs))
		for _, id := range opts.ExplicitWrongQuestionIDs {
			if trimmed := strings.TrimSpace(id); trimmed != "" {
				wanted[trimmed] = struct{}{}
			}
		}
		if len(wanted) > 0 {
			cands = make([]MistakeImportCandidate, 0, len(wanted))
			for _, q := range questions {
				if _, ok := wanted[q.ID]; !ok {
					continue
				}
				cands = append(cands, MistakeImportCandidate{
					QuestionID:    q.ID,
					QuestionText:  q.Prompt,
					StudentAnswer: ansByQ[q.ID],
					CorrectAnswer: q.AnswerKey,
				})
			}
			return cands, 0
		}
	}

	// Guardrail 2: For paper_scan submissions, never pollute mistake notebook with archive logs
	// and never treat missing online answers_json as whole-paper wrong answers.
	if isPaperScan {
		if len(questions) == 0 {
			// Pure paper scan without structured questions: never ingest archive log text as a mistake.
			return nil, 0
		}
		// Only ingest structured questions that have explicit non-full per-question scores.
		scoreByQID := make(map[string]QuestionScoreItem, len(questionScores))
		for _, item := range questionScores {
			if id := strings.TrimSpace(item.QuestionID); id != "" {
				scoreByQID[id] = item
			}
		}
		if len(scoreByQID) == 0 {
			return nil, 0
		}
		cands = make([]MistakeImportCandidate, 0, len(scoreByQID))
		for _, q := range questions {
			recorded, ok := scoreByQID[q.ID]
			if !ok {
				continue
			}
			maxPts := recorded.MaxPoints
			if maxPts <= 0 {
				maxPts = float64(q.Points)
			}
			if maxPts > 0 && recorded.Score >= maxPts {
				skippedCorrect++
				continue
			}
			cands = append(cands, MistakeImportCandidate{
				QuestionID:    q.ID,
				QuestionText:  q.Prompt,
				StudentAnswer: ansByQ[q.ID],
				CorrectAnswer: q.AnswerKey,
			})
		}
		return cands, skippedCorrect
	}

	return SelectMistakeImportCandidates(questions, ansByQ, questionID, titleZh, content, questionScores)
}

func SelectMistakeImportCandidates(
	questions []AssignmentQuestion,
	ansByQ map[string]string,
	questionID string,
	titleZh string,
	content string,
	questionScores ...[]QuestionScoreItem,
) (cands []MistakeImportCandidate, skippedCorrect int) {
	qid := strings.TrimSpace(questionID)
	if qid != "" {
		for _, q := range questions {
			if q.ID == qid {
				return []MistakeImportCandidate{{
					QuestionID:    q.ID,
					QuestionText:  q.Prompt,
					StudentAnswer: ansByQ[q.ID],
					CorrectAnswer: q.AnswerKey,
				}}, 0
			}
		}
		return nil, 0
	}

	scoreByQID := make(map[string]QuestionScoreItem)
	for _, list := range questionScores {
		for _, item := range list {
			id := strings.TrimSpace(item.QuestionID)
			if id != "" {
				scoreByQID[id] = item
			}
		}
	}

	if len(questions) > 0 {
		cands = make([]MistakeImportCandidate, 0, len(questions))
		for _, q := range questions {
			sAns := ansByQ[q.ID]
			if IsObjectiveAssignmentQuestion(q) && GradeObjectiveAssignmentQuestion(sAns, q) {
				skippedCorrect++
				continue
			}
			if !IsObjectiveAssignmentQuestion(q) {
				if recorded, ok := scoreByQID[q.ID]; ok {
					maxPts := recorded.MaxPoints
					if maxPts <= 0 {
						maxPts = float64(q.Points)
					}
					if maxPts > 0 && recorded.Score >= maxPts {
						skippedCorrect++
						continue
					}
				}
			}
			cands = append(cands, MistakeImportCandidate{
				QuestionID:    q.ID,
				QuestionText:  q.Prompt,
				StudentAnswer: sAns,
				CorrectAnswer: q.AnswerKey,
			})
		}
		return cands, skippedCorrect
	}

	if IsPaperScanArchiveLogContent(content) {
		return nil, 0
	}

	return []MistakeImportCandidate{{
		QuestionText:  titleZh,
		StudentAnswer: content,
		CorrectAnswer: "",
	}}, 0
}

func dedupeMistakeImportCandidates(cands []MistakeImportCandidate) (unique []MistakeImportCandidate, hashes []string, texts []string, batchSkipped int) {
	seen := make(map[string]struct{}, len(cands))
	unique = make([]MistakeImportCandidate, 0, len(cands))
	hashes = make([]string, 0, len(cands))
	texts = make([]string, 0, len(cands))
	for _, c := range cands {
		if _, dup := seen[c.QuestionText]; dup {
			batchSkipped++
			continue
		}
		seen[c.QuestionText] = struct{}{}
		unique = append(unique, c)
		sum := md5.Sum([]byte(c.QuestionText))
		hashes = append(hashes, hex.EncodeToString(sum[:]))
		texts = append(texts, c.QuestionText)
	}
	return unique, hashes, texts, batchSkipped
}

func (s *MistakeService) ImportFromSubmission(ctx context.Context, student *auth.AuthUser, in ImportMistakeFromSubmissionInput) (map[string]any, error) {
	pool := s.repo.Pool()
	var (
		subID, asgID, classID, courseID, titleZh, content, ansJSON, qsJSON, knowledgePtsJSON string
		qScoresJSON                                                                          *string
		teacherFeedback                                                                      *string
		aiFeedbackJSON                                                                       *string
		subjectZh                                                                            *string
		tbID, chID                                                                           *string
		tbTitleZh, tbTitleEn, chTitleZh, chTitleEn                                           *string
	)
	var err error
	if strings.TrimSpace(in.SubmissionID) != "" {
		err = pool.QueryRow(
			ctx,
			`SELECT s.id, s.assignment_id, a.class_id, a.course_id, a.title_zh, s.content, s.answers_json,
			        a.questions_json, COALESCE(a.knowledge_points_json, '[]'),
			        s.question_scores_json, s.feedback, s.ai_feedback_json,
			        sc.name_zh, a.textbook_id, a.chapter_id,
			        tb.title_zh, tb.title_en, tc.title_zh, tc.title_en
			 FROM submissions s
			 JOIN assignments a ON a.id = s.assignment_id
			 LEFT JOIN subjects_courses sc ON sc.id = a.course_id
			 LEFT JOIN textbooks tb ON tb.id = a.textbook_id
			 LEFT JOIN textbook_chapters tc ON tc.id = a.chapter_id
			 WHERE s.id = $1 AND s.student_user_id = $2 AND a.deleted_at IS NULL LIMIT 1`,
			strings.TrimSpace(in.SubmissionID), student.ID,
		).Scan(
			&subID, &asgID, &classID, &courseID, &titleZh, &content, &ansJSON,
			&qsJSON, &knowledgePtsJSON, &qScoresJSON, &teacherFeedback, &aiFeedbackJSON,
			&subjectZh, &tbID, &chID, &tbTitleZh, &tbTitleEn, &chTitleZh, &chTitleEn,
		)
	} else if strings.TrimSpace(in.AssignmentID) != "" {
		err = pool.QueryRow(
			ctx,
			`SELECT s.id, s.assignment_id, a.class_id, a.course_id, a.title_zh, s.content, s.answers_json,
			        a.questions_json, COALESCE(a.knowledge_points_json, '[]'),
			        s.question_scores_json, s.feedback, s.ai_feedback_json,
			        sc.name_zh, a.textbook_id, a.chapter_id,
			        tb.title_zh, tb.title_en, tc.title_zh, tc.title_en
			 FROM submissions s
			 JOIN assignments a ON a.id = s.assignment_id
			 LEFT JOIN subjects_courses sc ON sc.id = a.course_id
			 LEFT JOIN textbooks tb ON tb.id = a.textbook_id
			 LEFT JOIN textbook_chapters tc ON tc.id = a.chapter_id
			 WHERE s.assignment_id = $1 AND s.student_user_id = $2 AND a.deleted_at IS NULL LIMIT 1`,
			strings.TrimSpace(in.AssignmentID), student.ID,
		).Scan(
			&subID, &asgID, &classID, &courseID, &titleZh, &content, &ansJSON,
			&qsJSON, &knowledgePtsJSON, &qScoresJSON, &teacherFeedback, &aiFeedbackJSON,
			&subjectZh, &tbID, &chID, &tbTitleZh, &tbTitleEn, &chTitleZh, &chTitleEn,
		)
	} else {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "submissionId or assignmentId is required")
	}
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, apierror.NotFound("NOT_FOUND", "Submission not found")
		}
		return nil, apierror.Internal("Failed to load submission")
	}

	subject := "综合"
	if subjectZh != nil && *subjectZh != "" {
		subject = *subjectZh
	}
	kpDefault := resolveSubmissionKnowledgePoint(in.KnowledgePoint, knowledgePtsJSON, titleZh)
	teacherFBText := ""
	if teacherFeedback != nil {
		teacherFBText = strings.TrimSpace(*teacherFeedback)
	}

	var questions []AssignmentQuestion
	_ = json.Unmarshal([]byte(qsJSON), &questions)
	var answers []map[string]any
	_ = json.Unmarshal([]byte(ansJSON), &answers)
	ansByQ := make(map[string]string)
	for _, a := range answers {
		if qid, ok := a["questionId"].(string); ok {
			ans, _ := a["answer"].(string)
			ansByQ[qid] = ans
		}
	}
	var qScores []QuestionScoreItem
	if qScoresJSON != nil && strings.TrimSpace(*qScoresJSON) != "" {
		_ = json.Unmarshal([]byte(*qScoresJSON), &qScores)
	}
	commentByQID := make(map[string]string, len(qScores))
	for _, item := range qScores {
		if qid := strings.TrimSpace(item.QuestionID); qid != "" && strings.TrimSpace(item.Comment) != "" {
			commentByQID[qid] = strings.TrimSpace(item.Comment)
		}
	}

	cands, skippedCorrect := SelectMistakeImportCandidates(questions, ansByQ, in.QuestionID, titleZh, content, qScores)
	if len(cands) == 0 {
		var primary map[string]any
		return map[string]any{
			"mistake":             primary,
			"mistakes":            make([]map[string]any, 0),
			"importedCount":       0,
			"createdCount":        0,
			"skippedCount":        0,
			"skippedCorrectCount": skippedCorrect,
			"alreadyImported":     false,
		}, nil
	}

	diff := normalizeMistakeDifficulty(in.Difficulty)
	uniqueCands, candidateHashes, candidateTexts, batchSkipped := dedupeMistakeImportCandidates(cands)

	now := time.Now().UTC()
	imported := make([]map[string]any, 0, len(uniqueCands))
	skipped := batchSkipped

	if err := repository.WithTxInternal(
		ctx,
		pool,
		"Failed to begin mistake import transaction",
		"Failed to commit mistake import",
		func(tx pgx.Tx) error {
			// 1. 批量去重查询（命中部分索引 idx_student_mistakes_submission_dedupe 并校验精确题干避免哈希碰撞）
			existingSet := make(map[string]struct{}, len(uniqueCands))
			dedupeRows, err := tx.Query(
				ctx,
				`SELECT question_text
				 FROM student_mistakes
				 WHERE student_user_id = $1
				   AND submission_id = $2
				   AND md5(question_text) = ANY($3::text[])
				   AND question_text = ANY($4::text[])`,
				student.ID, subID, candidateHashes, candidateTexts,
			)
			if err != nil {
				return apierror.Internal("Failed to check existing mistakes")
			}
			for dedupeRows.Next() {
				var qText string
				if scanErr := dedupeRows.Scan(&qText); scanErr != nil {
					dedupeRows.Close()
					return apierror.Internal("Failed to scan existing mistake")
				}
				existingSet[qText] = struct{}{}
			}
			if err := dedupeRows.Err(); err != nil {
				dedupeRows.Close()
				return apierror.Internal("Failed to iterate existing mistakes")
			}
			dedupeRows.Close()

			// 2. 过滤已存在题目并保持原始顺序
			toInsert := make([]MistakeImportCandidate, 0, len(uniqueCands))
			for _, c := range uniqueCands {
				if _, exists := existingSet[c.QuestionText]; exists {
					skipped++
					continue
				}
				toInsert = append(toInsert, c)
			}
			if len(toInsert) == 0 {
				return nil
			}

			// 3. 准备 UNNEST 批量插入参数
			n := len(toInsert)
			ids := make([]string, n)
			qTexts := make([]string, n)
			studentAnswers := make([]string, n)
			correctAnswers := make([]string, n)
			errorReasons := make([]string, n)
			for i, c := range toInsert {
				ids[i] = auth.NewID("mst", 10)
				qTexts[i] = c.QuestionText
				studentAnswers[i] = c.StudentAnswer
				correctAnswers[i] = c.CorrectAnswer
				errorReasons[i] = resolveSubmissionMistakeErrorReason(in.ErrorReason, commentByQID[c.QuestionID], teacherFBText, aiFeedbackJSON)
			}

			// 4. 单条 UNNEST 批量写入并 RETURNING 直接组装响应
			insRows, err := tx.Query(
				ctx,
				`INSERT INTO student_mistakes (
				   id, school_id, student_user_id, class_id, course_id, assignment_id, submission_id,
				   subject, knowledge_point, question_text, student_answer, correct_answer, error_reason,
				   difficulty, mastery_status, notes, source_type, practice_count,
				   textbook_id, chapter_id, due_at, created_at, updated_at
				 )
				 SELECT
				   v.id, $6::text, $7::text, $8::text, $9::text, $10::text, $11::text,
				   $12::text, $13::text, v.question_text, v.student_answer, v.correct_answer, v.error_reason,
				   $14::text, 'unmastered', '', 'submission', 0,
				   $15::text, $16::text, $17::timestamptz, $17::timestamptz, $17::timestamptz
				 FROM UNNEST(
				   $1::text[], $2::text[], $3::text[], $4::text[], $5::text[]
				 ) WITH ORDINALITY AS v(id, question_text, student_answer, correct_answer, error_reason, ord)
				 ORDER BY v.ord
				 RETURNING
				   id, school_id, student_user_id, class_id, course_id, assignment_id, submission_id,
				   subject, knowledge_point, question_text, student_answer, correct_answer, error_reason,
				   difficulty, mastery_status, notes, source_type, practice_count, last_practiced_at,
				   textbook_id, chapter_id, source_page, image_key, due_at,
				   fsrs_state, fsrs_stability, fsrs_difficulty, fsrs_reps, fsrs_lapses,
				   fsrs_scheduled_days, fsrs_learning_steps, fsrs_last_review_at,
				   created_at, updated_at`,
				ids, qTexts, studentAnswers, correctAnswers, errorReasons,
				student.SchoolID, student.ID, classID, courseID, asgID, subID,
				subject, kpDefault, diff, tbID, chID, now,
			)
			if err != nil {
				return apierror.Internal("Failed to batch insert mistakes")
			}
			for insRows.Next() {
				var row repository.MistakeRow
				if scanErr := insRows.Scan(
					&row.ID, &row.SchoolID, &row.StudentUserID, &row.ClassID, &row.CourseID, &row.AssignmentID, &row.SubmissionID,
					&row.Subject, &row.KnowledgePoint, &row.QuestionText, &row.StudentAnswer, &row.CorrectAnswer, &row.ErrorReason,
					&row.Difficulty, &row.MasteryStatus, &row.Notes, &row.SourceType, &row.PracticeCount, &row.LastPracticedAt,
					&row.TextbookID, &row.ChapterID, &row.SourcePage, &row.ImageKey, &row.DueAt,
					&row.FSRSState, &row.FSRSStability, &row.FSRSDifficulty, &row.FSRSReps, &row.FSRSLapses,
					&row.FSRSScheduledDays, &row.FSRSLearningSteps, &row.FSRSLastReviewAt,
					&row.CreatedAt, &row.UpdatedAt,
				); scanErr != nil {
					insRows.Close()
					return apierror.Internal("Failed to scan inserted mistake")
				}
				row.TextbookTitle = tbTitleZh
				row.TextbookTitleEn = tbTitleEn
				row.ChapterTitle = chTitleZh
				row.ChapterTitleEn = chTitleEn
				imported = append(imported, formatMistakeItem(row, now))
			}
			if err := insRows.Err(); err != nil {
				insRows.Close()
				return apierror.Internal("Failed to iterate inserted mistakes")
			}
			insRows.Close()
			return nil
		},
	); err != nil {
		return nil, err
	}

	var primary map[string]any
	if len(imported) > 0 {
		primary = imported[0]
	}
	alreadyImported := len(imported) == 0 && skipped > 0
	return map[string]any{
		"mistake":             primary,
		"mistakes":            imported,
		"importedCount":       len(imported),
		"createdCount":        len(imported),
		"skippedCount":        skipped,
		"skippedCorrectCount": skippedCorrect,
		"alreadyImported":     alreadyImported,
	}, nil
}

// ==================== Non-AI Practice Sessions ====================

func (s *MistakeService) ListPracticeSessions(ctx context.Context, student *auth.AuthUser, mistakeID string) ([]map[string]any, error) {
	rows, err := s.repo.ListPracticeSessions(ctx, student.ID, mistakeID)
	if err != nil {
		return nil, err
	}
	out := make([]map[string]any, 0, len(rows))
	for _, r := range rows {
		out = append(out, repository.FormatPracticeSessionJSON(r))
	}
	return out, nil
}

type SubmitPracticeInput struct {
	ai.RequestProviderConfig
	Answers []struct {
		QuestionID string `json:"questionId"`
		Answer     string `json:"answer"`
	} `json:"answers"`
}

func (s *MistakeService) SubmitPracticeSession(ctx context.Context, student *auth.AuthUser, sessionID string, in SubmitPracticeInput) (map[string]any, error) {
	if err := s.CheckExamAILock(ctx, student); err != nil {
		return nil, err
	}
	sess, err := s.repo.GetPracticeSessionByID(ctx, sessionID)
	if err != nil {
		return nil, err
	}
	if sess.StudentUserID != student.ID {
		return nil, apierror.Forbidden("FORBIDDEN", "Not authorized to submit this practice session")
	}
	if strings.EqualFold(strings.TrimSpace(sess.Status), "completed") {
		return map[string]any{
			"session":          repository.FormatPracticeSessionJSON(*sess),
			"alreadyCompleted": true,
		}, nil
	}

	var questions []PracticeQuestionItem
	_ = json.Unmarshal([]byte(sess.QuestionsJSON), &questions)
	ansByQ := make(map[string]string, len(in.Answers))
	for _, a := range in.Answers {
		ansByQ[a.QuestionID] = a.Answer
	}

	type wrongPracticeQuestion struct {
		question      PracticeQuestionItem
		studentAnswer string
		feedback      string
	}
	wrongQuestions := make([]wrongPracticeQuestion, 0)
	gradedAnswers := make([]map[string]any, 0, len(questions))
	totalEarned := 0
	totalPossible := 0
	anySafetyBlocked := false
	for _, q := range questions {
		pts := q.Points
		if pts <= 0 {
			pts = 10
		}
		totalPossible += pts
		studentAns := ansByQ[q.ID]
		var isCorrect bool
		var earned int
		var feedback string
		if q.Type == "single_choice" || q.Type == "multiple_choice" || q.Type == "multiple-choice" || q.Type == "true_false" {
			isCorrect = GradeMultipleChoiceAnswer(studentAns, q.ReferenceAnswer, q.Options)
			if isCorrect {
				earned = pts
				feedback = "回答正确！"
			} else {
				feedback = "参考答案：" + q.ReferenceAnswer
			}
		} else {
			graded := GradeSubjectiveAnswerSafely(ctx, SafeSubjectiveGradeInput{
				ProviderConfig:   in.RequestProviderConfig,
				Registry:         s.aiRegistry,
				Student:          student,
				SessionID:        derefStr(sess.TutorSessionID),
				Subject:          sess.Subject,
				Question:         q,
				StudentAnswer:    studentAns,
				MaxPoints:        pts,
				AuditDetail:      sessionID + ":" + q.ID,
				Endpoint:         "student.practice.subjective_grade",
				OnGuardrailEvent: s.guardrailEventSink,
			})
			isCorrect = graded.IsCorrect
			earned = graded.EarnedPoints
			feedback = graded.Feedback
			if graded.SafetyBlocked {
				anySafetyBlocked = true
			}
		}
		if !isCorrect {
			wrongQuestions = append(wrongQuestions, wrongPracticeQuestion{
				question:      q,
				studentAnswer: studentAns,
				feedback:      feedback,
			})
		}
		totalEarned += earned
		gradedAnswers = append(gradedAnswers, map[string]any{
			"questionId":    q.ID,
			"studentAnswer": studentAns,
			"answer":        studentAns,
			"isCorrect":     isCorrect,
			"earnedPoints":  earned,
			"maxPoints":     pts,
			"feedback":      feedback,
		})
	}

	score := 0.0
	ratio := 0.0
	if totalPossible > 0 {
		ratio = float64(totalEarned) / float64(totalPossible)
		score = math.Round(ratio*float64(sess.MaxScore)*100) / 100
	}

	ansJSON, _ := json.Marshal(gradedAnswers)
	now := time.Now().UTC()
	tag, err := s.repo.Pool().Exec(
		ctx,
		`UPDATE student_practice_sessions
		 SET answers_json = $1, score = $2, status = 'completed', completed_at = $3
		 WHERE id = $4 AND status <> 'completed'`,
		string(ansJSON), score, now, sessionID,
	)
	if err != nil {
		return nil, apierror.Internal("Failed to submit practice session")
	}
	if tag.RowsAffected() == 0 {
		existing, fetchErr := s.repo.GetPracticeSessionByID(ctx, sessionID)
		if fetchErr != nil {
			return nil, fetchErr
		}
		return map[string]any{
			"session":          repository.FormatPracticeSessionJSON(*existing),
			"alreadyCompleted": true,
		}, nil
	}

	// If linked to a mistake, automatically apply FSRS review based on score ratio.
	// Otherwise (e.g., textbook chapter targeted practice with mistakeId == nil), record BKT mastery directly.
	// Skip FSRS/BKT updates if any subjective answer triggered minor safety blocking.
	var updatedMistake map[string]any
	var masteryUpdate *MasteryUpdateResult
	if !anySafetyBlocked {
		if sess.MistakeID != nil && *sess.MistakeID != "" {
			rating := ScoreRatioToFSRSRating(ratio)
			if rev, revErr := s.ReviewMistake(ctx, student, *sess.MistakeID, rating, nil, "practice"); revErr == nil {
				if m, ok := rev["mistake"].(map[string]any); ok {
					updatedMistake = m
				}
			}
		} else {
			kp := strings.TrimSpace(sess.KnowledgePoint)
			if kp == "" && sess.ChapterID != nil && strings.TrimSpace(*sess.ChapterID) != "" {
				var chapterTitle string
				if s.repo.Pool().QueryRow(
					ctx,
					`SELECT title_zh FROM textbook_chapters WHERE id = $1 LIMIT 1`,
					strings.TrimSpace(*sess.ChapterID),
				).Scan(&chapterTitle) == nil {
					kp = strings.TrimSpace(chapterTitle)
				}
			}
			if kp != "" || (sess.ChapterID != nil && strings.TrimSpace(*sess.ChapterID) != "") {
				if obs, obsErr := RecordKnowledgeObservation(ctx, s.repo.Pool(), KnowledgeObservationInput{
					StudentID:          student.ID,
					SchoolID:           student.SchoolID,
					KnowledgePointName: kp,
					Subject:            sess.Subject,
					TextbookID:         derefStr(sess.TextbookID),
					ChapterID:          derefStr(sess.ChapterID),
					IdempotencyKey:     "practice_session:" + sessionID,
					Source:             "practice_session",
					IsCorrect:          ratio >= PracticeSessionCorrectThreshold,
				}); obsErr == nil && obs != nil {
					masteryUpdate = obs
				}
			}
			// Auto-ingest wrong practice questions when not already linked to an existing mistake.
			if len(wrongQuestions) > 0 {
				targetKP := kp
				if targetKP == "" {
					targetKP = strings.TrimSpace(sess.Title)
				}
				schoolID := strings.TrimSpace(sess.SchoolID)
				if schoolID == "" {
					schoolID = student.SchoolID
				}
				items := make([]AutoIngestMistakeItem, 0, len(wrongQuestions))
				for _, wq := range wrongQuestions {
					reason := strings.TrimSpace(wq.question.Explanation)
					if reason == "" {
						reason = strings.TrimSpace(wq.feedback)
					}
					if reason == "" {
						reason = "章节同步练答错"
					}
					items = append(items, AutoIngestMistakeItem{
						TextbookID:     sess.TextbookID,
						ChapterID:      sess.ChapterID,
						SourceType:     "practice",
						Subject:        sess.Subject,
						KnowledgePoint: targetKP,
						QuestionText:   wq.question.Prompt,
						StudentAnswer:  wq.studentAnswer,
						CorrectAnswer:  wq.question.ReferenceAnswer,
						ErrorReason:    reason,
						Difficulty:     "medium",
					})
				}
				AutoIngestMistakesBestEffort(ctx, s, AutoIngestMistakesInput{
					StudentUserID: student.ID,
					SchoolID:      schoolID,
					Items:         items,
				}, "practice_session")
			}
		}
	}

	updated, err := s.repo.GetPracticeSessionByID(ctx, sessionID)
	if err != nil {
		return nil, err
	}
	res := map[string]any{
		"session": repository.FormatPracticeSessionJSON(*updated),
	}
	if updatedMistake != nil {
		res["updatedMistake"] = updatedMistake
	}
	if masteryUpdate != nil {
		res["masteryUpdate"] = masteryUpdate
	}
	return res, nil
}
