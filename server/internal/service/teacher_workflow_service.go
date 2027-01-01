package service

import (
	"cmp"
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"math"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/observability"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

type studentClassBehaviorProvider interface {
	GetStudentClassBehaviorProfile(ctx context.Context, classID, studentUserID string, limit int) (*repository.StudentClassBehaviorProfile, error)
}

type behaviorLogEncouragementStatsProvider interface {
	GetBehaviorLogEncouragementStats(ctx context.Context, studentUserID string, logIDs []string) (map[string]repository.BehaviorLogEncouragementStat, error)
}

type studentLatestWeeklyChecklistRow struct {
	WeekStart     string
	WeekEnd       string
	ChecklistJSON string
	ParentTipsJSON string
}

type studentHomeSchoolLoopbackProvider interface {
	GetLatestStudentWeeklyChecklist(ctx context.Context, schoolID, studentID string) (*studentLatestWeeklyChecklistRow, error)
	GetStudentEncouragementSummary(ctx context.Context, schoolID, studentID string, since time.Time) (*repository.StudentEncouragement30DaySummary, error)
}

type TeacherWorkflowService struct {
	repo             *repository.TeacherWorkflowRepository
	asgRepo          *repository.AssignmentRepository
	classRepo        *repository.ClassRepository
	textbookSvc      *TextbookService
	behaviorRepo     studentClassBehaviorProvider
	profile360Source studentProfile360DataSource
	errorRecorderMu  sync.RWMutex
	errorRecorder    observability.ErrorRecorder
}

// SetErrorRecorder attaches an optional observability.ErrorRecorder for concurrent aggregation panic tracking.
func (s *TeacherWorkflowService) SetErrorRecorder(r observability.ErrorRecorder) {
	if s == nil {
		return
	}
	s.errorRecorderMu.Lock()
	s.errorRecorder = r
	s.errorRecorderMu.Unlock()
}

func (s *TeacherWorkflowService) getErrorRecorder() observability.ErrorRecorder {
	if s != nil {
		s.errorRecorderMu.RLock()
		rec := s.errorRecorder
		s.errorRecorderMu.RUnlock()
		if rec != nil {
			return rec
		}
	}
	return observability.DefaultErrorRecorder()
}

func NewTeacherWorkflowService(
	repo *repository.TeacherWorkflowRepository,
	asgRepo *repository.AssignmentRepository,
	classRepo *repository.ClassRepository,
	textbookSvc *TextbookService,
) *TeacherWorkflowService {
	return &TeacherWorkflowService{
		repo:        repo,
		asgRepo:     asgRepo,
		classRepo:   classRepo,
		textbookSvc: textbookSvc,
	}
}

func (s *TeacherWorkflowService) SetBehaviorRepository(behaviorRepo *repository.BehaviorRepository) {
	if behaviorRepo == nil {
		s.behaviorRepo = nil
		return
	}
	s.behaviorRepo = behaviorRepo
}

func emptyStudentProfile360Behavior() map[string]any {
	return map[string]any{
		"totalPoints":    0,
		"positiveCount":  0,
		"needsWorkCount": 0,
		"recentLogs":     make([]map[string]any, 0),
	}
}

// AggregateStudentProfile360Behavior aggregates classroom behavior points & recent logs
// for a student within a class, degrading gracefully to an empty summary on query error.
func AggregateStudentProfile360Behavior(
	ctx context.Context,
	provider studentClassBehaviorProvider,
	classID, studentID string,
) map[string]any {
	empty := emptyStudentProfile360Behavior()
	if provider == nil {
		return empty
	}
	profile, err := provider.GetStudentClassBehaviorProfile(ctx, classID, studentID, 10)
	if err != nil {
		slog.Default().LogAttrs(ctx, slog.LevelWarn, "student_profile360_behavior_lookup_failed",
			slog.String("class_id", classID),
			slog.String("student_id", studentID),
			slog.String("error", err.Error()),
		)
		return empty
	}
	if profile == nil {
		return empty
	}
	positiveLogIDs := make([]string, 0, len(profile.RecentLogs))
	for _, item := range profile.RecentLogs {
		if item.Category == "positive" && strings.TrimSpace(item.ID) != "" {
			positiveLogIDs = append(positiveLogIDs, item.ID)
		}
	}

	var encouragementStats map[string]repository.BehaviorLogEncouragementStat
	if statsProvider, ok := provider.(behaviorLogEncouragementStatsProvider); ok && len(positiveLogIDs) > 0 {
		stats, statsErr := statsProvider.GetBehaviorLogEncouragementStats(ctx, studentID, positiveLogIDs)
		if statsErr != nil {
			slog.Default().LogAttrs(ctx, slog.LevelWarn, "student_profile360_encouragement_stats_failed",
				slog.String("class_id", classID),
				slog.String("student_id", studentID),
				slog.String("error", statsErr.Error()),
			)
		} else {
			encouragementStats = stats
		}
	}

	recentLogs := make([]map[string]any, 0, len(profile.RecentLogs))
	for _, item := range profile.RecentLogs {
		stat := encouragementStats[item.ID]
		recentLogs = append(recentLogs, map[string]any{
			"id":                 item.ID,
			"labelZh":            item.LabelZh,
			"labelEn":            item.LabelEn,
			"category":           item.Category,
			"delta":              item.Delta,
			"comment":            item.Comment,
			"teacherName":        item.TeacherName,
			"teacherNameEn":      item.TeacherNameEn,
			"createdAt":          item.CreatedAt,
			"encouragementCount": stat.EncouragementCount,
			"flowerCount":        stat.FlowerCount,
			"heartCount":         stat.HeartCount,
			"clapCount":          stat.ClapCount,
			"hasParentNote":      stat.HasParentNote,
		})
	}
	return map[string]any{
		"totalPoints":    profile.TotalPoints,
		"positiveCount":  profile.PositiveCount,
		"needsWorkCount": profile.NeedsWorkCount,
		"recentLogs":     recentLogs,
	}
}

func emptyStudentHomeSchoolLoopback(hasLinkedParent bool) map[string]any {
	return map[string]any{
		"hasLinkedParent": hasLinkedParent,
		"weeklyChecklist": map[string]any{
			"hasWeeklyReport": false,
			"weekStart":       "",
			"weekEnd":         "",
			"completedCount":  0,
			"totalCount":      0,
			"completionRate":  0.0,
		},
		"recentEncouragements": map[string]any{
			"windowDays":        30,
			"totalCount":        0,
			"flowerCount":       0,
			"heartCount":        0,
			"clapCount":         0,
			"notedCount":        0,
			"activeParentCount": 0,
		},
	}
}

// AggregateStudentHomeSchoolLoopback aggregates desensitized weekly companion checklist progress
// and 30-day parent encouragement resonance for a student's 360 profile, degrading gracefully on error.
// Privacy guardrail: never returns raw parent-to-child private notes.
func AggregateStudentHomeSchoolLoopback(
	ctx context.Context,
	provider studentHomeSchoolLoopbackProvider,
	schoolID, studentID string,
	hasLinkedParent bool,
	now time.Time,
) map[string]any {
	base := emptyStudentHomeSchoolLoopback(hasLinkedParent)
	weeklyChecklist := base["weeklyChecklist"].(map[string]any)
	recentEncouragements := base["recentEncouragements"].(map[string]any)
	if provider == nil {
		return base
	}

	if row, err := provider.GetLatestStudentWeeklyChecklist(ctx, schoolID, studentID); err != nil {
		slog.Default().LogAttrs(ctx, slog.LevelWarn, "student_profile360_weekly_checklist_failed",
			slog.String("school_id", schoolID),
			slog.String("student_id", studentID),
			slog.String("error", err.Error()),
		)
	} else if row != nil {
		completed, total, rate := repository.ParseWeeklyChecklistProgress(row.ChecklistJSON, row.ParentTipsJSON)
		weeklyChecklist["hasWeeklyReport"] = true
		weeklyChecklist["weekStart"] = row.WeekStart
		weeklyChecklist["weekEnd"] = row.WeekEnd
		weeklyChecklist["completedCount"] = completed
		weeklyChecklist["totalCount"] = total
		weeklyChecklist["completionRate"] = rate
	}

	since := now.UTC().AddDate(0, 0, -30)
	if encSummary, err := provider.GetStudentEncouragementSummary(ctx, schoolID, studentID, since); err != nil {
		slog.Default().LogAttrs(ctx, slog.LevelWarn, "student_profile360_encouragement_summary_failed",
			slog.String("school_id", schoolID),
			slog.String("student_id", studentID),
			slog.String("error", err.Error()),
		)
	} else if encSummary != nil {
		recentEncouragements["totalCount"] = encSummary.TotalCount
		recentEncouragements["flowerCount"] = encSummary.FlowerCount
		recentEncouragements["heartCount"] = encSummary.HeartCount
		recentEncouragements["clapCount"] = encSummary.ClapCount
		recentEncouragements["notedCount"] = encSummary.NotedCount
		recentEncouragements["activeParentCount"] = encSummary.ActiveParentCount
	}

	return map[string]any{
		"hasLinkedParent":      hasLinkedParent,
		"weeklyChecklist":      weeklyChecklist,
		"recentEncouragements": recentEncouragements,
	}
}

type teacherWorkflowLoopbackAdapter struct {
	svc *TeacherWorkflowService
}

func (a *teacherWorkflowLoopbackAdapter) GetLatestStudentWeeklyChecklist(
	ctx context.Context,
	schoolID, studentID string,
) (*studentLatestWeeklyChecklistRow, error) {
	if a.svc == nil || a.svc.repo == nil || a.svc.repo.Pool() == nil {
		return nil, nil
	}
	var row studentLatestWeeklyChecklistRow
	err := a.svc.repo.Pool().QueryRow(
		ctx,
		`SELECT COALESCE(week_start, ''), COALESCE(week_end, ''),
		        COALESCE(checklist_state_json, '[]'), COALESCE(parent_tips_json, '[]')
		 FROM parent_weekly_reports
		 WHERE school_id = $1 AND student_user_id = $2
		 ORDER BY created_at DESC
		 LIMIT 1`,
		schoolID, studentID,
	).Scan(&row.WeekStart, &row.WeekEnd, &row.ChecklistJSON, &row.ParentTipsJSON)
	if err != nil {
		if strings.Contains(err.Error(), "no rows") {
			return nil, nil
		}
		return nil, err
	}
	return &row, nil
}

func (a *teacherWorkflowLoopbackAdapter) GetStudentEncouragementSummary(
	ctx context.Context,
	schoolID, studentID string,
	since time.Time,
) (*repository.StudentEncouragement30DaySummary, error) {
	if a.svc == nil {
		return nil, nil
	}
	if repo, ok := a.svc.behaviorRepo.(*repository.BehaviorRepository); ok && repo != nil {
		return repo.GetStudentEncouragementSummary(ctx, schoolID, studentID, since)
	}
	if a.svc.repo == nil || a.svc.repo.Pool() == nil {
		return nil, nil
	}
	return repository.NewBehaviorRepository(a.svc.repo.Pool()).GetStudentEncouragementSummary(ctx, schoolID, studentID, since)
}

// ==================== Permission Helpers (exported for unit tests) ====================

// CanReadSchoolQuestion verifies strict school_id isolation for reading a school question.
func CanReadSchoolQuestion(user *auth.AuthUser, questionSchoolID string) bool {
	if user == nil {
		return false
	}
	if user.Role != "teacher" && user.Role != "admin" {
		return false
	}
	return user.SchoolID != "" && user.SchoolID == questionSchoolID
}

// CanModifySchoolQuestion verifies same-school + (creator OR admin) permission.
func CanModifySchoolQuestion(user *auth.AuthUser, questionSchoolID, creatorUserID string) bool {
	if !CanReadSchoolQuestion(user, questionSchoolID) {
		return false
	}
	return user.Role == "admin" || user.ID == creatorUserID
}

// CanManageCommentTemplate verifies strict personal teacher isolation.
func CanManageCommentTemplate(user *auth.AuthUser, ownerTeacherID string) bool {
	if user == nil || (user.Role != "teacher" && user.Role != "admin") {
		return false
	}
	return user.ID != "" && user.ID == ownerTeacherID
}

// ==================== School Question Bank ====================

type SchoolQuestionInput struct {
	SubjectCode        string   `json:"subjectCode"`
	GradeLevel         *int     `json:"gradeLevel"`
	QuestionType       string   `json:"questionType"`
	Difficulty         string   `json:"difficulty"`
	Prompt             string   `json:"prompt"`
	Options            []string `json:"options"`
	AnswerKey          string   `json:"answerKey"`
	Explanation        string   `json:"explanation"`
	KnowledgePoints    []string `json:"knowledgePoints"`
	SourceAssignmentID *string  `json:"sourceAssignmentId"`
}

func normalizeQuestionType(raw string) string {
	switch strings.TrimSpace(raw) {
	case "multiple-choice", "single_choice", "multiple_choice", "true_false", "short-answer", "problem-solving":
		return strings.TrimSpace(raw)
	default:
		return "short-answer"
	}
}

func normalizeDifficulty(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "easy", "medium", "hard":
		return strings.ToLower(strings.TrimSpace(raw))
	default:
		return "medium"
	}
}

func (s *TeacherWorkflowService) ListSchoolQuestions(ctx context.Context, user *auth.AuthUser, f repository.SchoolQuestionFilter) ([]repository.SchoolQuestionItem, error) {
	if user != nil && user.IsSandbox {
		if strings.TrimSpace(user.SchoolID) != auth.SandboxSchoolID {
			return nil, apierror.Forbidden("SANDBOX_TENANT_FORBIDDEN", "Sandbox session cannot access non-sandbox school resources")
		}
		return []repository.SchoolQuestionItem{}, nil
	}
	return s.repo.ListSchoolQuestions(ctx, user.SchoolID, f)
}

func (s *TeacherWorkflowService) CreateSchoolQuestion(ctx context.Context, user *auth.AuthUser, in SchoolQuestionInput) (*repository.SchoolQuestionItem, error) {
	prompt := strings.TrimSpace(in.Prompt)
	if prompt == "" {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "prompt is required")
	}
	subj := strings.TrimSpace(in.SubjectCode)
	if subj == "" {
		subj = "general"
	}
	qType := normalizeQuestionType(in.QuestionType)
	diff := normalizeDifficulty(in.Difficulty)
	opts := in.Options
	if opts == nil {
		opts = make([]string, 0)
	}
	kps := in.KnowledgePoints
	if kps == nil {
		kps = make([]string, 0)
	}
	optJSON, _ := json.Marshal(opts)
	kpJSON, _ := json.Marshal(kps)

	id := auth.NewID("sq", 10)
	now := time.Now().UTC()
	_, err := s.repo.Pool().Exec(
		ctx,
		`INSERT INTO school_questions (
		   id, school_id, creator_user_id, subject_code, grade_level, question_type, difficulty,
		   prompt, options_json, answer_key, explanation, knowledge_points_json,
		   source_assignment_id, usage_count, created_at, updated_at
		 ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, 0, $14, $14)`,
		id, user.SchoolID, user.ID, subj, in.GradeLevel, qType, diff,
		prompt, string(optJSON), strings.TrimSpace(in.AnswerKey), strings.TrimSpace(in.Explanation),
		string(kpJSON), in.SourceAssignmentID, now,
	)
	if err != nil {
		return nil, apierror.Internal("Failed to create school question")
	}
	return s.repo.GetSchoolQuestionByID(ctx, id)
}

func (s *TeacherWorkflowService) UpdateSchoolQuestion(ctx context.Context, user *auth.AuthUser, id string, in SchoolQuestionInput) (*repository.SchoolQuestionItem, error) {
	existing, err := s.repo.GetSchoolQuestionByID(ctx, id)
	if err != nil {
		return nil, err
	}
	if !CanModifySchoolQuestion(user, existing.SchoolID, existing.CreatorUserID) {
		return nil, apierror.Forbidden("FORBIDDEN", "Not authorized to update this school question")
	}

	prompt := existing.Prompt
	if strings.TrimSpace(in.Prompt) != "" {
		prompt = strings.TrimSpace(in.Prompt)
	}
	subj := existing.SubjectCode
	if strings.TrimSpace(in.SubjectCode) != "" {
		subj = strings.TrimSpace(in.SubjectCode)
	}
	grade := existing.GradeLevel
	if in.GradeLevel != nil {
		grade = in.GradeLevel
	}
	qType := existing.QuestionType
	if strings.TrimSpace(in.QuestionType) != "" {
		qType = normalizeQuestionType(in.QuestionType)
	}
	diff := existing.Difficulty
	if strings.TrimSpace(in.Difficulty) != "" {
		diff = normalizeDifficulty(in.Difficulty)
	}
	opts := existing.Options
	if in.Options != nil {
		opts = in.Options
	}
	kps := existing.KnowledgePoints
	if in.KnowledgePoints != nil {
		kps = in.KnowledgePoints
	}
	ansKey := existing.AnswerKey
	if in.AnswerKey != "" {
		ansKey = strings.TrimSpace(in.AnswerKey)
	}
	expl := existing.Explanation
	if in.Explanation != "" {
		expl = strings.TrimSpace(in.Explanation)
	}
	optJSON, _ := json.Marshal(opts)
	kpJSON, _ := json.Marshal(kps)

	_, err = s.repo.Pool().Exec(
		ctx,
		`UPDATE school_questions SET
		   subject_code = $1, grade_level = $2, question_type = $3, difficulty = $4,
		   prompt = $5, options_json = $6, answer_key = $7, explanation = $8,
		   knowledge_points_json = $9, updated_at = NOW()
		 WHERE id = $10`,
		subj, grade, qType, diff, prompt, string(optJSON), ansKey, expl, string(kpJSON), id,
	)
	if err != nil {
		return nil, apierror.Internal("Failed to update school question")
	}
	return s.repo.GetSchoolQuestionByID(ctx, id)
}

func (s *TeacherWorkflowService) DeleteSchoolQuestion(ctx context.Context, user *auth.AuthUser, id string) error {
	existing, err := s.repo.GetSchoolQuestionByID(ctx, id)
	if err != nil {
		return err
	}
	if !CanModifySchoolQuestion(user, existing.SchoolID, existing.CreatorUserID) {
		return apierror.Forbidden("FORBIDDEN", "Not authorized to delete this school question")
	}
	_, err = s.repo.Pool().Exec(ctx, `DELETE FROM school_questions WHERE id = $1`, id)
	if err != nil {
		return apierror.Internal("Failed to delete school question")
	}
	return nil
}

type CollectFromAssignmentInput struct {
	AssignmentID    string               `json:"assignmentId"`
	SubjectCode     string               `json:"subjectCode"`
	Difficulty      string               `json:"difficulty"`
	GradeLevel      *int                 `json:"gradeLevel"`
	KnowledgePoints []string             `json:"knowledgePoints"`
	Questions       []AssignmentQuestion `json:"questions"`
}

func (s *TeacherWorkflowService) CollectQuestionsFromAssignment(ctx context.Context, user *auth.AuthUser, in CollectFromAssignmentInput) ([]repository.SchoolQuestionItem, error) {
	var questions []AssignmentQuestion
	var kps []string
	var sourceAsgID *string

	if strings.TrimSpace(in.AssignmentID) != "" {
		rec, err := s.asgRepo.GetAssignmentByID(ctx, strings.TrimSpace(in.AssignmentID))
		if err != nil {
			return nil, err
		}
		owns, err := s.classRepo.IsTeacherOfClass(ctx, user, rec.ClassID)
		if err != nil || !owns {
			return nil, apierror.Forbidden("FORBIDDEN", "You do not manage this assignment")
		}
		id := rec.ID
		sourceAsgID = &id
		_ = json.Unmarshal([]byte(rec.QuestionsJSON), &questions)
		_ = json.Unmarshal([]byte(rec.KnowledgePtsJSON), &kps)
	}
	if len(in.Questions) > 0 {
		questions = in.Questions
	}
	if len(in.KnowledgePoints) > 0 {
		kps = in.KnowledgePoints
	}
	if len(questions) == 0 {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "No questions provided to collect")
	}

	created := make([]repository.SchoolQuestionItem, 0, len(questions))
	for _, q := range questions {
		if strings.TrimSpace(q.Prompt) == "" {
			continue
		}
		item, err := s.CreateSchoolQuestion(ctx, user, SchoolQuestionInput{
			SubjectCode:        in.SubjectCode,
			GradeLevel:         in.GradeLevel,
			QuestionType:       q.Type,
			Difficulty:         in.Difficulty,
			Prompt:             q.Prompt,
			Options:            q.Options,
			AnswerKey:          q.AnswerKey,
			KnowledgePoints:    kps,
			SourceAssignmentID: sourceAsgID,
		})
		if err == nil && item != nil {
			created = append(created, *item)
		}
	}
	return created, nil
}

// ==================== Teacher Personal Quick Comment Templates ====================

type CommentTemplateInput struct {
	Category string `json:"category"`
	Content  string `json:"content"`
	IsPinned *bool  `json:"isPinned"`
}

func (s *TeacherWorkflowService) ListCommentTemplates(ctx context.Context, user *auth.AuthUser) ([]repository.TeacherCommentTemplateItem, error) {
	return s.repo.ListCommentTemplates(ctx, user.ID)
}

func (s *TeacherWorkflowService) CreateCommentTemplate(ctx context.Context, user *auth.AuthUser, in CommentTemplateInput) (*repository.TeacherCommentTemplateItem, error) {
	content := strings.TrimSpace(in.Content)
	if content == "" {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "content is required")
	}
	cat := strings.TrimSpace(in.Category)
	if cat == "" {
		cat = "general"
	}
	pinned := 0
	if in.IsPinned != nil && *in.IsPinned {
		pinned = 1
	}
	id := auth.NewID("cmt", 10)
	now := time.Now().UTC()
	_, err := s.repo.Pool().Exec(
		ctx,
		`INSERT INTO teacher_comment_templates (id, teacher_user_id, school_id, category, content, is_pinned, usage_count, created_at, updated_at)
		 VALUES ($1, $2, $3, $4, $5, $6, 0, $7, $7)`,
		id, user.ID, user.SchoolID, cat, content, pinned, now,
	)
	if err != nil {
		return nil, apierror.Internal("Failed to create comment template")
	}
	return s.repo.GetCommentTemplateByID(ctx, id)
}

func (s *TeacherWorkflowService) UpdateCommentTemplate(ctx context.Context, user *auth.AuthUser, id string, in CommentTemplateInput) (*repository.TeacherCommentTemplateItem, error) {
	existing, err := s.repo.GetCommentTemplateByID(ctx, id)
	if err != nil {
		return nil, err
	}
	if !CanManageCommentTemplate(user, existing.TeacherUserID) {
		return nil, apierror.Forbidden("FORBIDDEN", "Not authorized to modify this comment template")
	}
	content := existing.Content
	if strings.TrimSpace(in.Content) != "" {
		content = strings.TrimSpace(in.Content)
	}
	cat := existing.Category
	if strings.TrimSpace(in.Category) != "" {
		cat = strings.TrimSpace(in.Category)
	}
	pinned := 0
	if existing.IsPinned {
		pinned = 1
	}
	if in.IsPinned != nil {
		if *in.IsPinned {
			pinned = 1
		} else {
			pinned = 0
		}
	}
	_, err = s.repo.Pool().Exec(
		ctx,
		`UPDATE teacher_comment_templates SET category = $1, content = $2, is_pinned = $3, updated_at = NOW() WHERE id = $4`,
		cat, content, pinned, id,
	)
	if err != nil {
		return nil, apierror.Internal("Failed to update comment template")
	}
	return s.repo.GetCommentTemplateByID(ctx, id)
}

func (s *TeacherWorkflowService) DeleteCommentTemplate(ctx context.Context, user *auth.AuthUser, id string) error {
	existing, err := s.repo.GetCommentTemplateByID(ctx, id)
	if err != nil {
		return err
	}
	if !CanManageCommentTemplate(user, existing.TeacherUserID) {
		return apierror.Forbidden("FORBIDDEN", "Not authorized to delete this comment template")
	}
	_, err = s.repo.Pool().Exec(ctx, `DELETE FROM teacher_comment_templates WHERE id = $1`, id)
	if err != nil {
		return apierror.Internal("Failed to delete comment template")
	}
	return nil
}

// ==================== Class Gradebook Weights ====================

type UpdateGradebookWeightsInput struct {
	Weights               map[string]float64 `json:"weights"`
	MissingCategoryPolicy string             `json:"missingCategoryPolicy"`
	DropLowestRules       map[string]int     `json:"dropLowestRules"`
}

func (s *TeacherWorkflowService) GetClassGradebookWeights(ctx context.Context, user *auth.AuthUser, classID string) (*repository.ClassGradebookWeightRecord, error) {
	owns, err := s.classRepo.IsTeacherOfClass(ctx, user, classID)
	if err != nil || !owns {
		return nil, apierror.Forbidden("FORBIDDEN", "You do not manage this class")
	}
	return s.repo.GetClassGradebookWeights(ctx, classID)
}

func (s *TeacherWorkflowService) UpdateClassGradebookWeights(ctx context.Context, user *auth.AuthUser, classID string, in UpdateGradebookWeightsInput) (*repository.ClassGradebookWeightRecord, error) {
	owns, err := s.classRepo.IsTeacherOfClass(ctx, user, classID)
	if err != nil || !owns {
		return nil, apierror.Forbidden("FORBIDDEN", "You do not manage this class")
	}
	policy := strings.TrimSpace(in.MissingCategoryPolicy)
	if policy == "" {
		policy = "normalize"
	}
	if err := ValidateGradebookWeights(in.Weights, policy); err != nil {
		return nil, apierror.BadRequest("VALIDATION_ERROR", err.Error())
	}
	if err := ValidateDropLowestRules(in.DropLowestRules); err != nil {
		return nil, apierror.BadRequest("VALIDATION_ERROR", err.Error())
	}
	cleanDropRules := make(map[string]int, len(in.DropLowestRules))
	for k, v := range in.DropLowestRules {
		if v > 0 {
			cleanDropRules[k] = v
		}
	}
	return s.repo.UpsertClassGradebookWeights(ctx, classID, user.SchoolID, user.ID, in.Weights, policy, cleanDropRules)
}

// ==================== Assignment Per-Question Analytics ====================

type OptionDistributionItem struct {
	Option       string  `json:"option"`
	Count        int     `json:"count"`
	Percent      float64 `json:"percent"`
	IsCorrect    bool    `json:"isCorrect"`
	IsDistractor bool    `json:"isDistractor"`
}

type QuestionAnalyticsItem struct {
	QuestionID              string                   `json:"questionId"`
	Index                   int                      `json:"index"`
	Prompt                  string                   `json:"prompt"`
	Type                    string                   `json:"type"`
	MaxPoints               float64                  `json:"maxPoints"`
	AnsweredCount           int                      `json:"answeredCount"`
	TotalSubmissions        int                      `json:"totalSubmissions"`
	AverageScore            *float64                 `json:"averageScore"`
	ScoreRate               *float64                 `json:"scoreRate"`
	CorrectRate             *float64                 `json:"correctRate,omitempty"`
	LowScoreRate            float64                  `json:"lowScoreRate"`
	AnswerKey               string                   `json:"answerKey,omitempty"`
	OptionDistribution      []OptionDistributionItem `json:"optionDistribution,omitempty"`
	MostConfusingDistractor *string                  `json:"mostConfusingDistractor,omitempty"`
	SubjectiveErrorSummary  []string                 `json:"subjectiveErrorSummary,omitempty"`
}

type SubmissionAnalyticsInput struct {
	StudentName        string
	Status             string
	Score              *float64
	AnswersJSON        string
	QuestionScoresJSON string
	AIFeedbackJSON     string
}

// AnalyzeAssignmentQuestions fault-tolerantly aggregates per-question score rates,
// objective option distributions with most confusing distractor, and subjective error summaries.
func AnalyzeAssignmentQuestions(questionsJSON string, submissions []SubmissionAnalyticsInput) []QuestionAnalyticsItem {
	var questions []AssignmentQuestion
	if strings.TrimSpace(questionsJSON) != "" {
		_ = json.Unmarshal([]byte(questionsJSON), &questions)
	}
	if len(questions) == 0 {
		return make([]QuestionAnalyticsItem, 0)
	}

	type parsedSub struct {
		answers        map[string]string
		questionScores map[string]QuestionScoreItem
		knowledgeGaps  []string
		weaknesses     []string
	}
	parsedSubs := make([]parsedSub, 0, len(submissions))
	for _, sub := range submissions {
		ps := parsedSub{
			answers:        make(map[string]string),
			questionScores: make(map[string]QuestionScoreItem),
		}
		if strings.TrimSpace(sub.AnswersJSON) != "" {
			var rawAns []map[string]any
			if json.Unmarshal([]byte(sub.AnswersJSON), &rawAns) == nil {
				for _, a := range rawAns {
					qid, _ := a["questionId"].(string)
					ans, _ := a["answer"].(string)
					if qid != "" {
						ps.answers[qid] = strings.TrimSpace(ans)
					}
				}
			} else {
				var mapAns map[string]string
				if json.Unmarshal([]byte(sub.AnswersJSON), &mapAns) == nil {
					for qid, ans := range mapAns {
						if qid != "" {
							ps.answers[qid] = strings.TrimSpace(ans)
						}
					}
				}
			}
		}
		if strings.TrimSpace(sub.QuestionScoresJSON) != "" {
			var qScores []QuestionScoreItem
			if json.Unmarshal([]byte(sub.QuestionScoresJSON), &qScores) == nil {
				for _, qs := range qScores {
					if qs.QuestionID != "" {
						ps.questionScores[qs.QuestionID] = qs
					}
				}
			}
		}
		if strings.TrimSpace(sub.AIFeedbackJSON) != "" {
			var aiFB struct {
				KnowledgeGaps []string `json:"knowledgeGaps"`
				Weaknesses    []string `json:"weaknesses"`
			}
			if json.Unmarshal([]byte(sub.AIFeedbackJSON), &aiFB) == nil {
				ps.knowledgeGaps = aiFB.KnowledgeGaps
				ps.weaknesses = aiFB.Weaknesses
			}
		}
		parsedSubs = append(parsedSubs, ps)
	}

	totalSubs := len(parsedSubs)
	items := make([]QuestionAnalyticsItem, 0, len(questions))

	for idx, q := range questions {
		maxPts := float64(q.Points)
		if maxPts <= 0 {
			maxPts = 10
		}
		isObj := IsObjectiveQuestionType(q.Type)
		answeredCnt := 0
		scoredCnt := 0
		scoreSum := 0.0
		correctCnt := 0
		lowScoreCnt := 0
		optCounts := make(map[string]int)
		subjectiveErrSet := make(map[string]struct{})

		for _, ps := range parsedSubs {
			ans := ps.answers[q.ID]
			if ans != "" {
				answeredCnt++
				if isObj {
					key := canonicalizeObjectiveOption(ans, q.Options, q.AllowMultiple)
					if key == "" {
						key = strings.TrimSpace(ans)
					}
					optCounts[key]++
				}
			}

			if qs, ok := ps.questionScores[q.ID]; ok {
				scoredCnt++
				scoreSum += qs.Score
				if maxPts > 0 && (qs.Score/maxPts) < 0.6 {
					lowScoreCnt++
					if qs.Comment != "" {
						subjectiveErrSet[qs.Comment] = struct{}{}
					}
					for _, g := range ps.knowledgeGaps {
						if t := strings.TrimSpace(g); t != "" {
							subjectiveErrSet[t] = struct{}{}
						}
					}
				}
				if qs.IsCorrect != nil && *qs.IsCorrect {
					correctCnt++
				} else if isObj && strings.TrimSpace(q.AnswerKey) != "" && GradeObjectiveAssignmentQuestion(ans, q) {
					correctCnt++
				}
			} else if isObj && strings.TrimSpace(q.AnswerKey) != "" && ans != "" {
				scoredCnt++
				if GradeObjectiveAssignmentQuestion(ans, q) {
					scoreSum += maxPts
					correctCnt++
				} else {
					lowScoreCnt++
				}
			} else if !isObj && ans != "" {
				for _, g := range ps.knowledgeGaps {
					if t := strings.TrimSpace(g); t != "" {
						subjectiveErrSet[t] = struct{}{}
					}
				}
			}
		}

		var avgScore, scoreRate, correctRate *float64
		if scoredCnt > 0 {
			avg := round2(scoreSum / float64(scoredCnt))
			avgScore = &avg
			rate := round2((avg / maxPts) * 100.0)
			scoreRate = &rate
			if isObj {
				cr := round2((float64(correctCnt) / float64(scoredCnt)) * 100.0)
				correctRate = &cr
			}
		}
		lowRate := 0.0
		if scoredCnt > 0 {
			lowRate = round2((float64(lowScoreCnt) / float64(scoredCnt)) * 100.0)
		}

		var optDist []OptionDistributionItem
		var mostConfusing *string
		if isObj {
			// Build option buckets from q.Options + any extra observed keys
			seenOpt := make(map[string]struct{})
			optLabels := make([]string, 0, len(q.Options))
			for i, o := range q.Options {
				letter := extractOptionLetter(o)
				if letter == "" {
					letter = string(rune('A' + i))
				}
				seenOpt[letter] = struct{}{}
				optLabels = append(optLabels, letter)
			}
			for k := range optCounts {
				if _, ok := seenOpt[k]; !ok {
					seenOpt[k] = struct{}{}
					optLabels = append(optLabels, k)
				}
			}
			slices.Sort(optLabels)
			canonicalAnswerKey := canonicalizeObjectiveOption(q.AnswerKey, q.Options, q.AllowMultiple)
			maxWrongCnt := 0
			mostWrongOpt := ""
			for _, label := range optLabels {
				cnt := optCounts[label]
				pct := 0.0
				if answeredCnt > 0 {
					pct = round2((float64(cnt) / float64(answeredCnt)) * 100.0)
				}
				isCorr := isObjectiveOptionLabelCorrect(label, q, canonicalAnswerKey)
				if !isCorr && cnt > maxWrongCnt {
					maxWrongCnt = cnt
					mostWrongOpt = label
				}
				optDist = append(optDist, OptionDistributionItem{
					Option:    label,
					Count:     cnt,
					Percent:   pct,
					IsCorrect: isCorr,
				})
			}
			if mostWrongOpt != "" && maxWrongCnt > 0 {
				v := mostWrongOpt
				mostConfusing = &v
				for i := range optDist {
					if !optDist[i].IsCorrect && optDist[i].Option == mostWrongOpt {
						optDist[i].IsDistractor = true
					}
				}
			}
		}

		var subjErrs []string
		if !isObj && len(subjectiveErrSet) > 0 {
			for k := range subjectiveErrSet {
				subjErrs = append(subjErrs, k)
			}
			slices.Sort(subjErrs)
			if len(subjErrs) > 6 {
				subjErrs = subjErrs[:6]
			}
		}

		items = append(items, QuestionAnalyticsItem{
			QuestionID:              q.ID,
			Index:                   idx + 1,
			Prompt:                  q.Prompt,
			Type:                    q.Type,
			MaxPoints:               maxPts,
			AnsweredCount:           answeredCnt,
			TotalSubmissions:        totalSubs,
			AverageScore:            avgScore,
			ScoreRate:               scoreRate,
			CorrectRate:             correctRate,
			LowScoreRate:            lowRate,
			AnswerKey:               q.AnswerKey,
			OptionDistribution:      optDist,
			MostConfusingDistractor: mostConfusing,
			SubjectiveErrorSummary:  subjErrs,
		})
	}

	// Sort by scoreRate ascending (lowest score rate first; nil at end)
	slices.SortStableFunc(items, func(a, b QuestionAnalyticsItem) int {
		if a.ScoreRate == nil && b.ScoreRate == nil {
			return cmp.Compare(a.Index, b.Index)
		}
		if a.ScoreRate == nil {
			return 1
		}
		if b.ScoreRate == nil {
			return -1
		}
		if math.Abs(*a.ScoreRate-*b.ScoreRate) < 0.01 {
			return cmp.Compare(a.Index, b.Index)
		}
		return cmp.Compare(*a.ScoreRate, *b.ScoreRate)
	})

	return items
}

// canonicalizeObjectiveOption maps an objective answer or answerKey (whether option letter like "A"
// or full/body option text like "(3, 5)，开口向下") onto its canonical option letter when matching q.Options.
func canonicalizeObjectiveOption(raw string, options []string, allowMultiple bool) string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return ""
	}
	if allowMultiple {
		return trimmed
	}

	rawFullNorm := normalizeAnswerForCheck(trimmed)
	rawBodyNorm := normalizeAnswerForCheck(stripOptionPrefix(trimmed))
	knownLetters := make(map[string]struct{}, len(options))

	for i, opt := range options {
		letter := extractOptionLetter(opt)
		if letter == "" {
			letter = string(rune('A' + i))
		}
		knownLetters[letter] = struct{}{}
		optFullNorm := normalizeAnswerForCheck(opt)
		optBodyNorm := normalizeAnswerForCheck(stripOptionPrefix(opt))
		if (rawFullNorm != "" && rawFullNorm == optFullNorm) ||
			(rawBodyNorm != "" && optBodyNorm != "" && rawBodyNorm == optBodyNorm) {
			return letter
		}
	}

	if letter := extractOptionLetter(trimmed); letter != "" {
		if len(knownLetters) == 0 {
			return letter
		}
		if _, ok := knownLetters[letter]; ok {
			return letter
		}
	}
	return trimmed
}

func isObjectiveOptionLabelCorrect(label string, q AssignmentQuestion, canonicalAnswerKey string) bool {
	if strings.TrimSpace(q.AnswerKey) == "" {
		return false
	}
	if GradeObjectiveAssignmentQuestion(label, q) {
		return true
	}
	if canonicalAnswerKey != "" && strings.EqualFold(strings.TrimSpace(label), canonicalAnswerKey) {
		return true
	}
	labelNorm := normalizeAnswerForCheck(label)
	keyNorm := normalizeAnswerForCheck(q.AnswerKey)
	if labelNorm != "" && labelNorm == keyNorm {
		return true
	}
	labelBody := normalizeAnswerForCheck(stripOptionPrefix(label))
	keyBody := normalizeAnswerForCheck(stripOptionPrefix(q.AnswerKey))
	return labelBody != "" && keyBody != "" && labelBody == keyBody
}

func (s *TeacherWorkflowService) GetAssignmentQuestionAnalytics(ctx context.Context, user *auth.AuthUser, assignmentID string) (map[string]any, error) {
	rec, err := s.asgRepo.GetAssignmentByID(ctx, assignmentID)
	if err != nil {
		return nil, err
	}
	owns, err := s.classRepo.IsTeacherOfClass(ctx, user, rec.ClassID)
	if err != nil || !owns {
		return nil, apierror.Forbidden("FORBIDDEN", "You do not manage this assignment")
	}

	rows, err := s.repo.Pool().Query(
		ctx,
		`SELECT u.display_name, s.status, s.score,
		        COALESCE(s.answers_json, '[]'),
		        COALESCE(s.question_scores_json, '[]'),
		        COALESCE(s.ai_feedback_json, '')
		 FROM submissions s
		 JOIN users u ON u.id = s.student_user_id
		 WHERE s.assignment_id = $1 AND s.status IN ('submitted', 'graded', 'late')`,
		assignmentID,
	)
	if err != nil {
		return nil, apierror.Internal("Failed to load submissions for question analytics")
	}
	defer rows.Close()

	subs := make([]SubmissionAnalyticsInput, 0)
	for rows.Next() {
		var in SubmissionAnalyticsInput
		if rows.Scan(&in.StudentName, &in.Status, &in.Score, &in.AnswersJSON, &in.QuestionScoresJSON, &in.AIFeedbackJSON) == nil {
			subs = append(subs, in)
		}
	}

	items := AnalyzeAssignmentQuestions(rec.QuestionsJSON, subs)
	var kps []string
	_ = json.Unmarshal([]byte(rec.KnowledgePtsJSON), &kps)
	if kps == nil {
		kps = make([]string, 0)
	}

	return map[string]any{
		"assignmentId":     rec.ID,
		"classId":          rec.ClassID,
		"titleZh":          rec.TitleZh,
		"titleEn":          rec.TitleEn,
		"assignmentType":   rec.AssignmentType,
		"maxScore":         rec.MaxScore,
		"totalSubmissions": len(subs),
		"knowledgePoints":  kps,
		"textbookId":       rec.TextbookID,
		"chapterId":        rec.ChapterID,
		"questions":        items,
	}, nil
}

// ==================== Student 360 Profile (Teacher/Admin Only) ====================

const (
	studentProfile360FanoutLimit = 5

	studentProfile360RecentScoresQuery = `WITH recent_assignments AS (
		SELECT a.id, a.title_zh, a.title_en, a.assignment_type, a.max_score, a.due_at
		FROM assignments a
		WHERE a.class_id = $1 AND a.deleted_at IS NULL AND a.status != 'draft'
		  AND (a.target_student_ids_json = '[]' OR a.target_student_ids_json::jsonb ? $2)
		ORDER BY a.due_at DESC
		LIMIT 10
	),
	class_avg_scores AS (
		SELECT s2.assignment_id, AVG(s2.score) AS class_avg
		FROM submissions s2
		WHERE s2.assignment_id IN (SELECT id FROM recent_assignments)
		  AND s2.score IS NOT NULL
		  AND COALESCE(s2.grade_release_status, 'released') = 'released'
		GROUP BY s2.assignment_id
	)
	SELECT ra.id, ra.title_zh, ra.title_en, ra.assignment_type, ra.max_score, ra.due_at,
	       s.score, s.status, cas.class_avg
	FROM recent_assignments ra
	LEFT JOIN submissions s ON s.assignment_id = ra.id AND s.student_user_id = $2
	LEFT JOIN class_avg_scores cas ON cas.assignment_id = ra.id
	ORDER BY ra.due_at DESC`
)

type studentProfile360BasicInfo struct {
	DisplayName   string
	DisplayNameEn string
	Email         string
}

type studentProfile360ClassInfo struct {
	ClassName    string
	ClassNameEn  string
	ClassSubject string
}

type studentProfile360RecentScoreRow struct {
	AssignmentID   string
	TitleZh        string
	TitleEn        string
	AssignmentType string
	MaxScore       int
	DueAt          time.Time
	StudentScore   *float64
	Status         *string
	ClassAvg       *float64
}

type studentProfile360AttendanceRow struct {
	RecordDate string
	Status     string
	NoteZh     string
	NoteEn     string
}

type studentProfile360MistakeRow struct {
	ID             string
	Subject        string
	KnowledgePoint string
	QuestionText   string
	ErrorReason    string
	MasteryStatus  string
	ReviewCount    int
	CreatedAt      time.Time
}

type studentProfile360ParentRow struct {
	ParentID      string
	DisplayName   string
	DisplayNameEn string
	Email         string
	Relationship  string
}

type studentProfile360DataSource interface {
	IsTeacherOfClass(ctx context.Context, user *auth.AuthUser, classID string) (bool, error)
	IsStudentEnrolledInClass(ctx context.Context, classID, studentID string) (bool, error)
	GetStudentBasicInfo(ctx context.Context, studentID string) (*studentProfile360BasicInfo, error)
	GetClassInfo(ctx context.Context, classID string) (*studentProfile360ClassInfo, error)
	ListRecentScores(ctx context.Context, classID, studentID string) ([]studentProfile360RecentScoreRow, error)
	ListRecentAttendance(ctx context.Context, classID, studentID string) ([]studentProfile360AttendanceRow, error)
	ListActiveMistakes(ctx context.Context, studentID string) ([]studentProfile360MistakeRow, error)
	GetKnowledgeGraph(ctx context.Context, studentID string) (map[string]any, error)
	GetBehaviorSummary(ctx context.Context, classID, studentID string) map[string]any
	ListLinkedParents(ctx context.Context, studentID string) ([]studentProfile360ParentRow, error)
	GetHomeSchoolLoopback(ctx context.Context, schoolID, studentID string, hasLinkedParent bool, now time.Time) map[string]any
}

type defaultStudentProfile360DataSource struct {
	svc *TeacherWorkflowService
}

func (d *defaultStudentProfile360DataSource) IsTeacherOfClass(ctx context.Context, user *auth.AuthUser, classID string) (bool, error) {
	return d.svc.classRepo.IsTeacherOfClass(ctx, user, classID)
}

func (d *defaultStudentProfile360DataSource) IsStudentEnrolledInClass(ctx context.Context, classID, studentID string) (bool, error) {
	return d.svc.repo.IsStudentEnrolledInClass(ctx, classID, studentID)
}

func (d *defaultStudentProfile360DataSource) GetStudentBasicInfo(ctx context.Context, studentID string) (*studentProfile360BasicInfo, error) {
	var info studentProfile360BasicInfo
	if err := d.svc.repo.Pool().QueryRow(
		ctx,
		`SELECT display_name, display_name_en, email FROM users WHERE id = $1 LIMIT 1`,
		studentID,
	).Scan(&info.DisplayName, &info.DisplayNameEn, &info.Email); err != nil {
		return nil, err
	}
	return &info, nil
}

func (d *defaultStudentProfile360DataSource) GetClassInfo(ctx context.Context, classID string) (*studentProfile360ClassInfo, error) {
	var info studentProfile360ClassInfo
	if err := d.svc.repo.Pool().QueryRow(
		ctx,
		`SELECT class_name, class_name_en, COALESCE(subject, '') FROM grades_classes WHERE id = $1 LIMIT 1`,
		classID,
	).Scan(&info.ClassName, &info.ClassNameEn, &info.ClassSubject); err != nil {
		return nil, err
	}
	return &info, nil
}

func (d *defaultStudentProfile360DataSource) ListRecentScores(ctx context.Context, classID, studentID string) ([]studentProfile360RecentScoreRow, error) {
	sRows, err := d.svc.repo.Pool().Query(ctx, studentProfile360RecentScoresQuery, classID, studentID)
	if err != nil {
		return nil, err
	}
	defer sRows.Close()

	rows := make([]studentProfile360RecentScoreRow, 0, 10)
	for sRows.Next() {
		var r studentProfile360RecentScoreRow
		if sRows.Scan(&r.AssignmentID, &r.TitleZh, &r.TitleEn, &r.AssignmentType, &r.MaxScore, &r.DueAt, &r.StudentScore, &r.Status, &r.ClassAvg) == nil {
			rows = append(rows, r)
		}
	}
	return rows, nil
}

func (d *defaultStudentProfile360DataSource) ListRecentAttendance(ctx context.Context, classID, studentID string) ([]studentProfile360AttendanceRow, error) {
	attRows, err := d.svc.repo.Pool().Query(
		ctx,
		`SELECT record_date, status, note_zh, note_en
		 FROM attendance_records
		 WHERE class_id = $1 AND student_user_id = $2
		 ORDER BY record_date DESC
		 LIMIT 30`,
		classID, studentID,
	)
	if err != nil {
		return nil, err
	}
	defer attRows.Close()

	rows := make([]studentProfile360AttendanceRow, 0, 30)
	for attRows.Next() {
		var r studentProfile360AttendanceRow
		if attRows.Scan(&r.RecordDate, &r.Status, &r.NoteZh, &r.NoteEn) == nil {
			rows = append(rows, r)
		}
	}
	return rows, nil
}

func (d *defaultStudentProfile360DataSource) ListActiveMistakes(ctx context.Context, studentID string) ([]studentProfile360MistakeRow, error) {
	mRows, err := d.svc.repo.Pool().Query(
		ctx,
		`SELECT id, subject, knowledge_point, question_text, error_reason, mastery_status, review_count, created_at
		 FROM student_mistakes
		 WHERE student_user_id = $1 AND mastery_status IN ('unmastered', 'reviewing', 'new')
		 ORDER BY updated_at DESC
		 LIMIT 10`,
		studentID,
	)
	if err != nil {
		return nil, err
	}
	defer mRows.Close()

	rows := make([]studentProfile360MistakeRow, 0, 10)
	for mRows.Next() {
		var r studentProfile360MistakeRow
		if mRows.Scan(&r.ID, &r.Subject, &r.KnowledgePoint, &r.QuestionText, &r.ErrorReason, &r.MasteryStatus, &r.ReviewCount, &r.CreatedAt) == nil {
			rows = append(rows, r)
		}
	}
	return rows, nil
}

func (d *defaultStudentProfile360DataSource) GetKnowledgeGraph(ctx context.Context, studentID string) (map[string]any, error) {
	if d.svc.textbookSvc == nil {
		return nil, nil
	}
	return d.svc.textbookSvc.GetStudentKnowledgeGraphForStudent(ctx, studentID, "")
}

func (d *defaultStudentProfile360DataSource) GetBehaviorSummary(ctx context.Context, classID, studentID string) map[string]any {
	return AggregateStudentProfile360Behavior(ctx, d.svc.behaviorRepo, classID, studentID)
}

func (d *defaultStudentProfile360DataSource) ListLinkedParents(ctx context.Context, studentID string) ([]studentProfile360ParentRow, error) {
	pRows, err := d.svc.repo.Pool().Query(
		ctx,
		`SELECT u.id, u.display_name, u.display_name_en, u.email, COALESCE(psl.relationship, 'guardian')
		 FROM parent_student_links psl
		 JOIN users u ON u.id = psl.parent_user_id
		 WHERE psl.student_user_id = $1`,
		studentID,
	)
	if err != nil {
		return nil, err
	}
	defer pRows.Close()

	rows := make([]studentProfile360ParentRow, 0)
	for pRows.Next() {
		var r studentProfile360ParentRow
		if pRows.Scan(&r.ParentID, &r.DisplayName, &r.DisplayNameEn, &r.Email, &r.Relationship) == nil {
			rows = append(rows, r)
		}
	}
	return rows, nil
}

func (d *defaultStudentProfile360DataSource) GetHomeSchoolLoopback(
	ctx context.Context,
	schoolID, studentID string,
	hasLinkedParent bool,
	now time.Time,
) map[string]any {
	return AggregateStudentHomeSchoolLoopback(
		ctx,
		&teacherWorkflowLoopbackAdapter{svc: d.svc},
		schoolID,
		studentID,
		hasLinkedParent,
		now,
	)
}

func (s *TeacherWorkflowService) GetStudentProfile360(ctx context.Context, user *auth.AuthUser, classID, studentID string) (map[string]any, error) {
	// Pre-guards run synchronously in strict order to preserve 403/500/404 semantics.
	if user == nil || (user.Role != "teacher" && user.Role != "admin") {
		return nil, apierror.Forbidden("FORBIDDEN", "Only teachers and admins can view student 360 profiles")
	}
	src := s.profile360Source
	if src == nil {
		src = &defaultStudentProfile360DataSource{svc: s}
	}
	owns, err := src.IsTeacherOfClass(ctx, user, classID)
	if err != nil || !owns {
		return nil, apierror.Forbidden("FORBIDDEN", "You do not manage this class")
	}
	enrolled, err := src.IsStudentEnrolledInClass(ctx, classID, studentID)
	if err != nil {
		return nil, apierror.Internal("Failed to verify student enrollment")
	}
	if !enrolled {
		return nil, apierror.Forbidden("FORBIDDEN", "Student is not enrolled in this class")
	}

	stuInfo, err := src.GetStudentBasicInfo(ctx, studentID)
	if err != nil || stuInfo == nil {
		return nil, apierror.NotFound("NOT_FOUND", "Student not found")
	}

	// Pre-initialize each branch's output with its degraded default so partial failures,
	// context cancellation, or recovered panics never alter the response schema.
	var (
		className, classNameEn, classSubject string
		recentScores                         = make([]map[string]any, 0)
		attSummary                           = map[string]int{"present": 0, "late": 0, "absent": 0, "excused": 0, "total": 0}
		attRecent                            = make([]map[string]any, 0)
		mistakes                             = make([]map[string]any, 0)
		weakNodes                            = make([]map[string]any, 0)
		kgSummary                            any
		behaviorSummary                      = emptyStudentProfile360Behavior()
		linkedParents                        = make([]map[string]any, 0)
		homeSchoolLoopback                   = emptyStudentHomeSchoolLoopback(false)
	)

	// Bounded concurrent fan-out of 7 independent aggregation branches using stdlib primitives only.
	sem := make(chan struct{}, studentProfile360FanoutLimit)
	var wg sync.WaitGroup
	runBranch := func(name string, fn func()) {
		wg.Add(1)
		observability.SafeGo(ctx, "student_profile360_"+name, observability.ErrorRecorderFunc(func(errCtx context.Context, rec observability.ServerErrorRecord) {
			if r := s.getErrorRecorder(); r != nil {
				r.RecordBackendError(errCtx, rec)
			}
		}), func() {
			defer wg.Done()
			if ctx.Err() != nil {
				return
			}
			select {
			case sem <- struct{}{}:
				defer func() { <-sem }()
			case <-ctx.Done():
				return
			}
			defer func() {
				if r := recover(); r != nil {
					observability.RecordRecoveredPanic(
						ctx,
						"student_profile360_"+name,
						s.getErrorRecorder(),
						r,
						slog.String("branch", name),
						slog.String("class_id", classID),
						slog.String("student_id", studentID),
					)
				}
			}()
			fn()
		})
	}

	// Branch 1: Class basic info
	runBranch("class_info", func() {
		if info, err := src.GetClassInfo(ctx, classID); err == nil && info != nil {
			className = info.ClassName
			classNameEn = info.ClassNameEn
			classSubject = info.ClassSubject
		}
	})

	// Branch 2: Recent scores vs class average (last 10 published assignments via CTE + LEFT JOIN)
	runBranch("recent_scores", func() {
		rows, err := src.ListRecentScores(ctx, classID, studentID)
		if err != nil {
			return
		}
		localScores := make([]map[string]any, 0, len(rows))
		for _, r := range rows {
			statusStr := "pending"
			if r.Status != nil && *r.Status != "" {
				statusStr = *r.Status
			}
			var stuPct, clsPct *float64
			if r.StudentScore != nil && r.MaxScore > 0 {
				v := round2((*r.StudentScore / float64(r.MaxScore)) * 100.0)
				stuPct = &v
			}
			if r.ClassAvg != nil && r.MaxScore > 0 {
				v := round2((*r.ClassAvg / float64(r.MaxScore)) * 100.0)
				clsPct = &v
			}
			localScores = append(localScores, map[string]any{
				"assignmentId":    r.AssignmentID,
				"titleZh":         r.TitleZh,
				"titleEn":         r.TitleEn,
				"assignmentType":  r.AssignmentType,
				"maxScore":        r.MaxScore,
				"dueAt":           repository.FormatISO(r.DueAt),
				"status":          statusStr,
				"studentScore":    r.StudentScore,
				"studentPercent":  stuPct,
				"classAvgScore":   r.ClassAvg,
				"classAvgPercent": clsPct,
			})
		}
		recentScores = localScores
	})

	// Branch 3: Recent attendance summary (last 30 records in this class, top 8 in recent)
	runBranch("attendance", func() {
		rows, err := src.ListRecentAttendance(ctx, classID, studentID)
		if err != nil {
			return
		}
		localSummary := map[string]int{"present": 0, "late": 0, "absent": 0, "excused": 0, "total": 0}
		localRecent := make([]map[string]any, 0, min(len(rows), 8))
		for _, r := range rows {
			localSummary[r.Status]++
			localSummary["total"]++
			if len(localRecent) < 8 {
				localRecent = append(localRecent, map[string]any{
					"recordDate": r.RecordDate,
					"status":     r.Status,
					"noteZh":     r.NoteZh,
					"noteEn":     r.NoteEn,
				})
			}
		}
		attSummary = localSummary
		attRecent = localRecent
	})

	// Branch 4: Unmastered / reviewing mistakes
	runBranch("mistakes", func() {
		rows, err := src.ListActiveMistakes(ctx, studentID)
		if err != nil {
			return
		}
		localMistakes := make([]map[string]any, 0, len(rows))
		for _, r := range rows {
			localMistakes = append(localMistakes, map[string]any{
				"id":             r.ID,
				"subject":        r.Subject,
				"knowledgePoint": r.KnowledgePoint,
				"questionText":   r.QuestionText,
				"errorReason":    r.ErrorReason,
				"masteryStatus":  r.MasteryStatus,
				"reviewCount":    r.ReviewCount,
				"createdAt":      repository.FormatISO(r.CreatedAt),
			})
		}
		mistakes = localMistakes
	})

	// Branch 5: BKT Knowledge Graph weak nodes (reusing TextbookService)
	runBranch("knowledge_graph", func() {
		kg, err := src.GetKnowledgeGraph(ctx, studentID)
		if err != nil || kg == nil {
			return
		}
		localSummary := kg["summary"]
		localWeakNodes := make([]map[string]any, 0)
		if nodes, ok := kg["nodes"].([]repository.KnowledgeNodeRow); ok {
			weakPrereqs, _ := kg["weakPrerequisites"].(map[string][]string)
			for _, n := range nodes {
				if n.MasteryBand == "weak" || n.MasteryBand == "developing" {
					localWeakNodes = append(localWeakNodes, map[string]any{
						"id":                n.ID,
						"titleZh":           n.NameZh,
						"titleEn":           n.NameEn,
						"nameZh":            n.NameZh,
						"nameEn":            n.NameEn,
						"subjectCode":       n.SubjectCode,
						"pKnow":             round2(n.PKnow * 100.0),
						"masteryBand":       n.MasteryBand,
						"weakPrerequisites": weakPrereqs[n.ID],
					})
				}
			}
			slices.SortFunc(localWeakNodes, func(a, b map[string]any) int {
				return cmp.Compare(a["pKnow"].(float64), b["pKnow"].(float64))
			})
			if len(localWeakNodes) > 8 {
				localWeakNodes = localWeakNodes[:8]
			}
		}
		kgSummary = localSummary
		weakNodes = localWeakNodes
	})

	// Branch 6: Classroom behavior points summary & recent 10 logs (graceful local degradation)
	runBranch("behavior", func() {
		if res := src.GetBehaviorSummary(ctx, classID, studentID); res != nil {
			behaviorSummary = res
		}
	})

	// Branch 7: Linked parents + desensitized home-school loopback (dependent on len(linkedParents) > 0)
	runBranch("parents_and_loopback", func() {
		localParents := make([]map[string]any, 0)
		if rows, err := src.ListLinkedParents(ctx, studentID); err == nil {
			for _, r := range rows {
				localParents = append(localParents, map[string]any{
					"parentId":      r.ParentID,
					"displayName":   r.DisplayName,
					"displayNameEn": r.DisplayNameEn,
					"email":         r.Email,
					"relationship":  r.Relationship,
					"canMessage":    true,
				})
			}
		}
		linkedParents = localParents
		if res := src.GetHomeSchoolLoopback(ctx, user.SchoolID, studentID, len(localParents) > 0, time.Now().UTC()); res != nil {
			homeSchoolLoopback = res
		}
	})

	wg.Wait()

	return map[string]any{
		"classId":      classID,
		"className":    className,
		"classNameEn":  classNameEn,
		"classSubject": classSubject,
		"student": map[string]any{
			"studentId":     studentID,
			"displayName":   stuInfo.DisplayName,
			"displayNameEn": stuInfo.DisplayNameEn,
			"email":         stuInfo.Email,
		},
		"recentScores": recentScores,
		"attendance": map[string]any{
			"summary": attSummary,
			"recent":  attRecent,
		},
		"behavior":           behaviorSummary,
		"homeSchoolLoopback": homeSchoolLoopback,
		"mistakes":           mistakes,
		"knowledgeGraph": map[string]any{
			"summary":   kgSummary,
			"weakNodes": weakNodes,
		},
		"linkedParents":   linkedParents,
		"hasLinkedParent": len(linkedParents) > 0,
	}, nil
}

// Helper for unused fmt import safety
var _ = fmt.Sprintf

// ==================== 多档位量规模板库（个人 & 校本共享） ====================

// CanReadRubricTemplate 校验量规模板读取权限：
// - 仅同校教师或管理员可访问；
// - 个人模板（personal）仅创建者本人可读；
// - 校本共享模板（school）同校教师与管理员均可读。
func CanReadRubricTemplate(user *auth.AuthUser, templateSchoolID, creatorUserID, scope string) bool {
	if user == nil || (user.Role != "teacher" && user.Role != "admin") {
		return false
	}
	if user.SchoolID == "" || user.SchoolID != templateSchoolID {
		return false
	}
	if strings.EqualFold(strings.TrimSpace(scope), "school") {
		return true
	}
	return user.ID != "" && user.ID == creatorUserID
}

// CanModifyRubricTemplate 校验量规模板修改与删除权限：
// - 个人模板仅本人可编辑删除；
// - 校本共享模板仅创建者或同校管理员可修改删除。
func CanModifyRubricTemplate(user *auth.AuthUser, templateSchoolID, creatorUserID, scope string) bool {
	if !CanReadRubricTemplate(user, templateSchoolID, creatorUserID, scope) {
		return false
	}
	if strings.EqualFold(strings.TrimSpace(scope), "school") {
		return user.Role == "admin" || user.ID == creatorUserID
	}
	return user.ID == creatorUserID
}

func normalizeRubricTemplateScope(raw string) string {
	if strings.EqualFold(strings.TrimSpace(raw), "school") {
		return "school"
	}
	return "personal"
}

type RubricTemplateInput struct {
	Scope              string                  `json:"scope"` // "personal" | "school"
	SubjectCode        string                  `json:"subjectCode"`
	GradeLevel         *int                    `json:"gradeLevel"`
	Title              string                  `json:"title"`
	Description        string                  `json:"description"`
	Items              []repository.RubricItem `json:"items"`
	SourceAssignmentID *string                 `json:"sourceAssignmentId"`
}

type CollectRubricFromAssignmentInput struct {
	AssignmentID string `json:"assignmentId"`
	Title        string `json:"title"`
	Description  string `json:"description"`
	Scope        string `json:"scope"`
	SubjectCode  string `json:"subjectCode"`
	GradeLevel   *int   `json:"gradeLevel"`
}

func (s *TeacherWorkflowService) ListRubricTemplates(ctx context.Context, user *auth.AuthUser, f repository.RubricTemplateFilter) ([]repository.RubricTemplateItem, error) {
	if user == nil || (user.Role != "teacher" && user.Role != "admin") || user.SchoolID == "" {
		return nil, apierror.Forbidden("FORBIDDEN", "仅教师或学校管理员可访问量规模板库")
	}
	return s.repo.ListRubricTemplates(ctx, user.SchoolID, user.ID, f)
}

func (s *TeacherWorkflowService) CreateRubricTemplate(ctx context.Context, user *auth.AuthUser, in RubricTemplateInput) (*repository.RubricTemplateItem, error) {
	if user == nil || (user.Role != "teacher" && user.Role != "admin") || user.SchoolID == "" {
		return nil, apierror.Forbidden("FORBIDDEN", "仅教师或学校管理员可创建量规模板")
	}
	title := strings.TrimSpace(in.Title)
	if title == "" {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "量规模板标题不能为空")
	}
	if len(in.Items) == 0 {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "量规模板至少需要包含 1 个评分维度")
	}
	normItems, totalPoints, err := NormalizeRubricItems(in.Items)
	if err != nil {
		return nil, err
	}
	if in.GradeLevel != nil && (*in.GradeLevel < 1 || *in.GradeLevel > 12) {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "年级必须在 1-12 之间")
	}
	scope := normalizeRubricTemplateScope(in.Scope)
	subjectCode := strings.TrimSpace(in.SubjectCode)
	if subjectCode == "" {
		subjectCode = "general"
	}
	itemsJSON, _ := json.Marshal(normItems)
	id := auth.NewID("rub", 10)
	now := time.Now().UTC()
	_, err = s.repo.Pool().Exec(
		ctx,
		`INSERT INTO rubric_templates (
		   id, school_id, creator_user_id, scope, subject_code, grade_level,
		   title, description, items_json, total_points, source_assignment_id,
		   usage_count, created_at, updated_at
		 ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 0, $12, $12)`,
		id, user.SchoolID, user.ID, scope, subjectCode, in.GradeLevel,
		title, strings.TrimSpace(in.Description), string(itemsJSON), totalPoints, in.SourceAssignmentID,
		now,
	)
	if err != nil {
		return nil, apierror.Internal("创建量规模板失败")
	}
	return s.repo.GetRubricTemplateByID(ctx, id)
}

func (s *TeacherWorkflowService) UpdateRubricTemplate(ctx context.Context, user *auth.AuthUser, id string, in RubricTemplateInput) (*repository.RubricTemplateItem, error) {
	existing, err := s.repo.GetRubricTemplateByID(ctx, id)
	if err != nil {
		return nil, err
	}
	if !CanModifyRubricTemplate(user, existing.SchoolID, existing.CreatorUserID, existing.Scope) {
		return nil, apierror.Forbidden("FORBIDDEN", "您无权修改该量规模板")
	}
	title := strings.TrimSpace(in.Title)
	if title == "" {
		title = existing.Title
	}
	desc := strings.TrimSpace(in.Description)
	if in.Description == "" {
		desc = existing.Description
	}
	scope := existing.Scope
	if strings.TrimSpace(in.Scope) != "" {
		scope = normalizeRubricTemplateScope(in.Scope)
	}
	subjectCode := existing.SubjectCode
	if strings.TrimSpace(in.SubjectCode) != "" {
		subjectCode = strings.TrimSpace(in.SubjectCode)
	}
	gradeLevel := existing.GradeLevel
	if in.GradeLevel != nil {
		if *in.GradeLevel < 1 || *in.GradeLevel > 12 {
			return nil, apierror.BadRequest("VALIDATION_ERROR", "年级必须在 1-12 之间")
		}
		gradeLevel = in.GradeLevel
	}
	items := existing.Items
	totalPoints := existing.TotalPoints
	if in.Items != nil {
		if len(in.Items) == 0 {
			return nil, apierror.BadRequest("VALIDATION_ERROR", "量规模板至少需要包含 1 个评分维度")
		}
		normItems, calcTotal, normErr := NormalizeRubricItems(in.Items)
		if normErr != nil {
			return nil, normErr
		}
		items = normItems
		totalPoints = calcTotal
	}
	itemsJSON, _ := json.Marshal(items)
	now := time.Now().UTC()
	_, err = s.repo.Pool().Exec(
		ctx,
		`UPDATE rubric_templates
		 SET scope = $1, subject_code = $2, grade_level = $3,
		     title = $4, description = $5, items_json = $6, total_points = $7,
		     updated_at = $8
		 WHERE id = $9`,
		scope, subjectCode, gradeLevel, title, desc, string(itemsJSON), totalPoints, now, id,
	)
	if err != nil {
		return nil, apierror.Internal("更新量规模板失败")
	}
	return s.repo.GetRubricTemplateByID(ctx, id)
}

func (s *TeacherWorkflowService) DeleteRubricTemplate(ctx context.Context, user *auth.AuthUser, id string) error {
	existing, err := s.repo.GetRubricTemplateByID(ctx, id)
	if err != nil {
		return err
	}
	if !CanModifyRubricTemplate(user, existing.SchoolID, existing.CreatorUserID, existing.Scope) {
		return apierror.Forbidden("FORBIDDEN", "您无权删除该量规模板")
	}
	_, err = s.repo.Pool().Exec(ctx, `DELETE FROM rubric_templates WHERE id = $1`, id)
	if err != nil {
		return apierror.Internal("删除量规模板失败")
	}
	return nil
}

func (s *TeacherWorkflowService) CollectRubricFromAssignment(ctx context.Context, user *auth.AuthUser, in CollectRubricFromAssignmentInput) (*repository.RubricTemplateItem, error) {
	if user == nil || (user.Role != "teacher" && user.Role != "admin") || user.SchoolID == "" {
		return nil, apierror.Forbidden("FORBIDDEN", "仅教师或学校管理员可收藏量规模板")
	}
	asgID := strings.TrimSpace(in.AssignmentID)
	if asgID == "" {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "assignmentId 不能为空")
	}
	rec, err := s.asgRepo.GetAssignmentByID(ctx, asgID)
	if err != nil {
		return nil, err
	}
	owns, err := s.classRepo.IsTeacherOfClass(ctx, user, rec.ClassID)
	if err != nil || !owns {
		return nil, apierror.Forbidden("FORBIDDEN", "您无权收藏非本班作业的量规")
	}
	var rawItems []repository.RubricItem
	if err := json.Unmarshal([]byte(rec.RubricJSON), &rawItems); err != nil || len(rawItems) == 0 {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "该作业尚未配置评分量规，无法收藏为模板")
	}
	title := strings.TrimSpace(in.Title)
	if title == "" {
		title = strings.TrimSpace(rec.TitleZh) + " 量规模板"
	}
	return s.CreateRubricTemplate(ctx, user, RubricTemplateInput{
		Scope:              in.Scope,
		SubjectCode:        in.SubjectCode,
		GradeLevel:         in.GradeLevel,
		Title:              title,
		Description:        in.Description,
		Items:              rawItems,
		SourceAssignmentID: &asgID,
	})
}

// ==================== 家校沟通快捷回复模板库（个人 & 校本共享） ====================

// CanReadMessageTemplate 校验家校沟通模板读取权限与校级隔离：
// - 仅教师或学校管理员可读，且必须属于同一学校；
// - 个人模板（personal）仅创建者本人可读；
// - 校本共享模板（school）同校教师与管理员均可读。
func CanReadMessageTemplate(user *auth.AuthUser, templateSchoolID, creatorUserID, scope string) bool {
	if user == nil || (user.Role != "teacher" && user.Role != "admin") {
		return false
	}
	if strings.TrimSpace(user.SchoolID) == "" || user.SchoolID != templateSchoolID {
		return false
	}
	if strings.EqualFold(strings.TrimSpace(scope), "school") {
		return true
	}
	return strings.TrimSpace(user.ID) != "" && user.ID == creatorUserID
}

// CanCreateMessageTemplate 校验家校沟通模板创建权限：
// - 个人模板：同校教师或管理员均可创建；
// - 校本共享模板：仅学校管理员（admin）可创建维护。
func CanCreateMessageTemplate(user *auth.AuthUser, scope string) bool {
	if user == nil || (user.Role != "teacher" && user.Role != "admin") || strings.TrimSpace(user.SchoolID) == "" {
		return false
	}
	if strings.EqualFold(strings.TrimSpace(scope), "school") {
		return user.Role == "admin"
	}
	return true
}

// CanModifyMessageTemplate 校验家校沟通模板修改与删除权限：
// - 个人模板仅创建者本人可改删；
// - 校本共享模板仅同校管理员（admin）可改删。
func CanModifyMessageTemplate(user *auth.AuthUser, templateSchoolID, creatorUserID, scope string) bool {
	if !CanReadMessageTemplate(user, templateSchoolID, creatorUserID, scope) {
		return false
	}
	if strings.EqualFold(strings.TrimSpace(scope), "school") {
		return user.Role == "admin"
	}
	return user.ID == creatorUserID
}

func NormalizeMessageTemplateScope(raw string) string {
	if strings.EqualFold(strings.TrimSpace(raw), "school") {
		return "school"
	}
	return "personal"
}

func NormalizeMessageTemplateCategory(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "homework", "leave", "praise", "activity", "general":
		return strings.ToLower(strings.TrimSpace(raw))
	default:
		return "general"
	}
}

type MessageTemplateInput struct {
	Scope    string `json:"scope"` // "personal" | "school"
	Category string `json:"category"`
	Title    string `json:"title"`
	Content  string `json:"content"`
	IsPinned *bool  `json:"isPinned"`
}

func (s *TeacherWorkflowService) ListMessageTemplates(ctx context.Context, user *auth.AuthUser, f repository.TeacherMessageTemplateFilter) ([]repository.TeacherMessageTemplateItem, error) {
	if user == nil || (user.Role != "teacher" && user.Role != "admin") || strings.TrimSpace(user.SchoolID) == "" {
		return nil, apierror.Forbidden("FORBIDDEN", "仅教师或学校管理员可访问家校沟通模板库")
	}
	if user.IsSandbox {
		if strings.TrimSpace(user.SchoolID) != auth.SandboxSchoolID {
			return nil, apierror.Forbidden("SANDBOX_TENANT_FORBIDDEN", "Sandbox session cannot access non-sandbox school resources")
		}
		return []repository.TeacherMessageTemplateItem{}, nil
	}
	return s.repo.ListMessageTemplates(ctx, user.SchoolID, user.ID, f)
}

func (s *TeacherWorkflowService) CreateMessageTemplate(ctx context.Context, user *auth.AuthUser, in MessageTemplateInput) (*repository.TeacherMessageTemplateItem, error) {
	scope := NormalizeMessageTemplateScope(in.Scope)
	if !CanCreateMessageTemplate(user, scope) {
		if scope == "school" {
			return nil, apierror.Forbidden("FORBIDDEN", "仅学校管理员可创建校本共享家校沟通模板")
		}
		return nil, apierror.Forbidden("FORBIDDEN", "仅教师或学校管理员可创建家校沟通模板")
	}
	title := strings.TrimSpace(in.Title)
	if title == "" {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "模板标题不能为空")
	}
	if len([]rune(title)) > 80 {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "模板标题不能超过 80 个字符")
	}
	content := strings.TrimSpace(in.Content)
	if content == "" {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "模板正文不能为空")
	}
	if len([]rune(content)) > 2000 {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "模板正文不能超过 2000 个字符")
	}
	category := NormalizeMessageTemplateCategory(in.Category)
	pinnedInt := 0
	if in.IsPinned != nil && *in.IsPinned {
		pinnedInt = 1
	}

	id := auth.NewID("mtpl", 10)
	now := time.Now().UTC()
	_, err := s.repo.Pool().Exec(
		ctx,
		`INSERT INTO teacher_message_templates (
		   id, school_id, creator_user_id, scope, category, title, content,
		   is_pinned, usage_count, created_at, updated_at
		 ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 0, $9, $9)`,
		id, user.SchoolID, user.ID, scope, category, title, content, pinnedInt, now,
	)
	if err != nil {
		return nil, apierror.Internal("创建家校沟通模板失败")
	}
	return s.repo.GetMessageTemplateByID(ctx, id)
}

func (s *TeacherWorkflowService) UpdateMessageTemplate(ctx context.Context, user *auth.AuthUser, id string, in MessageTemplateInput) (*repository.TeacherMessageTemplateItem, error) {
	existing, err := s.repo.GetMessageTemplateByID(ctx, id)
	if err != nil {
		return nil, err
	}
	if !CanModifyMessageTemplate(user, existing.SchoolID, existing.CreatorUserID, existing.Scope) {
		return nil, apierror.Forbidden("FORBIDDEN", "您无权修改该家校沟通模板")
	}
	scope := existing.Scope
	if strings.TrimSpace(in.Scope) != "" {
		nextScope := NormalizeMessageTemplateScope(in.Scope)
		if nextScope == "school" && user.Role != "admin" {
			return nil, apierror.Forbidden("FORBIDDEN", "仅学校管理员可维护校本共享模板")
		}
		scope = nextScope
	}
	title := existing.Title
	if strings.TrimSpace(in.Title) != "" {
		title = strings.TrimSpace(in.Title)
	}
	if len([]rune(title)) > 80 {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "模板标题不能超过 80 个字符")
	}
	content := existing.Content
	if strings.TrimSpace(in.Content) != "" {
		content = strings.TrimSpace(in.Content)
	}
	if len([]rune(content)) > 2000 {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "模板正文不能超过 2000 个字符")
	}
	category := existing.Category
	if strings.TrimSpace(in.Category) != "" {
		category = NormalizeMessageTemplateCategory(in.Category)
	}
	pinnedInt := 0
	if existing.IsPinned {
		pinnedInt = 1
	}
	if in.IsPinned != nil {
		if *in.IsPinned {
			pinnedInt = 1
		} else {
			pinnedInt = 0
		}
	}
	now := time.Now().UTC()
	_, err = s.repo.Pool().Exec(
		ctx,
		`UPDATE teacher_message_templates
		 SET scope = $1, category = $2, title = $3, content = $4, is_pinned = $5, updated_at = $6
		 WHERE id = $7`,
		scope, category, title, content, pinnedInt, now, id,
	)
	if err != nil {
		return nil, apierror.Internal("更新家校沟通模板失败")
	}
	return s.repo.GetMessageTemplateByID(ctx, id)
}

func (s *TeacherWorkflowService) DeleteMessageTemplate(ctx context.Context, user *auth.AuthUser, id string) (*repository.TeacherMessageTemplateItem, error) {
	existing, err := s.repo.GetMessageTemplateByID(ctx, id)
	if err != nil {
		return nil, err
	}
	if !CanModifyMessageTemplate(user, existing.SchoolID, existing.CreatorUserID, existing.Scope) {
		return nil, apierror.Forbidden("FORBIDDEN", "您无权删除该家校沟通模板")
	}
	_, err = s.repo.Pool().Exec(ctx, `DELETE FROM teacher_message_templates WHERE id = $1`, id)
	if err != nil {
		return nil, apierror.Internal("删除家校沟通模板失败")
	}
	return existing, nil
}


