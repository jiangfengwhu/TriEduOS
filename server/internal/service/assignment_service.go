package service

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"math"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/observability"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/storage"
	"github.com/jiangfengwhu/TriEduOS/server/internal/textutil"
)

type studentHubHooks struct {
	listClasses           func(ctx context.Context, user *auth.AuthUser) ([]repository.SchoolClassSummary, error)
	listAssignments       func(ctx context.Context, student *auth.AuthUser) ([]map[string]any, error)
	listAssignmentSummary func(ctx context.Context, studentID string) ([]studentAssignmentScoreSummary, error)
	listAnnouncements     func(ctx context.Context, user *auth.AuthUser, classID string) ([]repository.AnnouncementItem, error)
	listTimetable         func(ctx context.Context, classIDs []string) []repository.TimetableSlot
	listMaterials         func(ctx context.Context, classIDs []string) []map[string]any
	listR2Materials       func(ctx context.Context) []storage.ObjectSummary
	queryMistakes         func(ctx context.Context, studentID string) StudentMistakeSummaryInput
	queryAttendance       func(ctx context.Context, studentID string) []repository.AttendanceItem
	queryClassPercents    func(ctx context.Context, classIDs []string) []float64
	queryActiveDates      func(ctx context.Context, studentID string, since time.Time) map[string]struct{}
	queryReviewedToday    func(ctx context.Context, studentID string, todayStart time.Time) int
	queryKnowledgeMastery func(ctx context.Context, studentID string) StudentKnowledgeMasterySummary
}

type cloneAssignmentHooks struct {
	getAssignmentByID    func(ctx context.Context, id string) (*repository.AssignmentRecord, error)
	isTeacherOfClass     func(ctx context.Context, user *auth.AuthUser, classID string) (bool, error)
	ensureCourseForClass func(ctx context.Context, classID, teacherID, schoolID string) (string, error)
	insertCloned         func(ctx context.Context, newID, courseID, classID string, user *auth.AuthUser, rec *repository.AssignmentRecord, dueAt time.Time, publishAt *time.Time, status string) error
}

type AssignmentService struct {
	repo                  *repository.AssignmentRepository
	classRepo             *repository.ClassRepository
	commRepo              *repository.CommunicationRepository
	ttRepo                *repository.TimetableRepository
	store                 storage.Store
	auditSvc              *AuditService
	mistakeIngestor       MistakeIngestor
	voiceTranscriptionSvc *VoiceTranscriptionService
	attachmentFinder      attachmentBindingFinder
	hubHooks              *studentHubHooks
	cloneHooks            *cloneAssignmentHooks
	autoRemindTxRunner    func(ctx context.Context, fn func(tx repository.AutoRemindTx) error) error
	bgWg                  sync.WaitGroup
	recorderMu            sync.RWMutex
	errorRecorder         observability.ErrorRecorder
}

// SetVoiceTranscriptionService attaches an optional asynchronous voice transcription service.
func (s *AssignmentService) SetVoiceTranscriptionService(svc *VoiceTranscriptionService) {
	if s == nil {
		return
	}
	s.voiceTranscriptionSvc = svc
}

// SetTimetableRepository attaches an optional TimetableRepository for timetable override lookups.
func (s *AssignmentService) SetTimetableRepository(ttRepo *repository.TimetableRepository) {
	if s == nil {
		return
	}
	s.ttRepo = ttRepo
}

func (s *AssignmentService) timetableRepository() *repository.TimetableRepository {
	if s != nil && s.ttRepo != nil {
		return s.ttRepo
	}
	if s != nil && s.repo != nil && s.repo.Pool() != nil {
		return repository.NewTimetableRepository(s.repo.Pool())
	}
	return nil
}

// SetErrorRecorder attaches an optional observability.ErrorRecorder for background
// goroutine panic persistence.
func (s *AssignmentService) SetErrorRecorder(recorder observability.ErrorRecorder) {
	if s == nil {
		return
	}
	s.recorderMu.Lock()
	s.errorRecorder = recorder
	s.recorderMu.Unlock()
}

// SetMistakeIngestor attaches the unified mistake auto-ingest service.
func (s *AssignmentService) SetMistakeIngestor(ingestor MistakeIngestor) {
	if s == nil {
		return
	}
	s.mistakeIngestor = ingestor
}

func (s *AssignmentService) getErrorRecorder() observability.ErrorRecorder {
	if s != nil {
		s.recorderMu.RLock()
		rec := s.errorRecorder
		s.recorderMu.RUnlock()
		if rec != nil {
			return rec
		}
	}
	return observability.DefaultErrorRecorder()
}

func (s *AssignmentService) attachmentBindingFinder() attachmentBindingFinder {
	if s != nil && s.attachmentFinder != nil {
		return s.attachmentFinder
	}
	if s != nil && s.repo != nil && s.repo.Pool() != nil {
		return repository.NewStorageAuthRepository(s.repo.Pool())
	}
	return nil
}

func (s *AssignmentService) validateLessonPlanAttachmentKeys(
	ctx context.Context,
	user *auth.AuthUser,
	rawKeys []string,
	entityID string,
	existingKeys []string,
) ([]string, error) {
	if len(rawKeys) == 0 {
		return []string{}, nil
	}
	finder := s.attachmentBindingFinder()
	var classAuth classAuthChecker
	if s.classRepo != nil {
		classAuth = s.classRepo
	}
	validated := make([]string, 0, len(rawKeys))
	for _, raw := range rawKeys {
		trimmed := strings.TrimSpace(raw)
		if trimmed == "" {
			continue
		}
		key, err := validateAttachmentKeyForWrite(ctx, trimmed, attachmentWritePolicy{
			User:                      user,
			AllowedCategories:         []storage.Category{storage.CategoryLessonMaterials},
			EntityType:                repository.AttachmentEntityLessonPlan,
			EntityID:                  entityID,
			ExistingKeys:              existingKeys,
			AllowSameOwnerReuse:       true,
			AllowCrossEntitySameOwner: []repository.AttachmentEntityType{repository.AttachmentEntityTextbookDocument},
			AllowClassScopeMatch:      true,
			Finder:                    finder,
			ClassAuth:                 classAuth,
		})
		if err != nil {
			return nil, err
		}
		validated = append(validated, key)
	}
	return validated, nil
}

func (s *AssignmentService) SetAuditService(auditSvc *AuditService) {
	s.auditSvc = auditSvc
}

const (
	defaultSubmissionListLimit = 200
	maxSubmissionListLimit     = 500
)

func normalizeSubmissionPagination(limit, offset int) (int, int) {
	if limit <= 0 {
		limit = defaultSubmissionListLimit
	} else if limit > maxSubmissionListLimit {
		limit = maxSubmissionListLimit
	}
	if offset < 0 {
		offset = 0
	}
	return limit, offset
}

func isTrivialJSONArray(raw string) bool {
	s := strings.TrimSpace(raw)
	return s == "" || s == "[]" || s == "null"
}

func isTrivialJSONArrayPtr(raw *string) bool {
	if raw == nil {
		return true
	}
	return isTrivialJSONArray(*raw)
}

func isTrivialJSONValuePtr(raw *string) bool {
	if raw == nil {
		return true
	}
	s := strings.TrimSpace(*raw)
	return s == "" || s == "[]" || s == "{}" || s == "null"
}

func NewAssignmentService(
	repo *repository.AssignmentRepository,
	classRepo *repository.ClassRepository,
	commRepo *repository.CommunicationRepository,
	store storage.Store,
) *AssignmentService {
	return &AssignmentService{repo: repo, classRepo: classRepo, commRepo: commRepo, store: store}
}

func parseISOOrDefault(raw string, fallback time.Time) time.Time {
	s := strings.TrimSpace(raw)
	if s == "" {
		return fallback
	}
	for _, layout := range []string{time.RFC3339Nano, time.RFC3339, "2006-01-02T15:04:05", "2006-01-02"} {
		if t, err := time.Parse(layout, s); err == nil {
			return t.UTC()
		}
	}
	return fallback
}

func parseISOOptional(raw *string) *time.Time {
	if raw == nil || strings.TrimSpace(*raw) == "" {
		return nil
	}
	s := strings.TrimSpace(*raw)
	for _, layout := range []string{time.RFC3339Nano, time.RFC3339, "2006-01-02T15:04:05", "2006-01-02"} {
		if t, err := time.Parse(layout, s); err == nil {
			u := t.UTC()
			return &u
		}
	}
	return nil
}

// ==================== Lesson Plans ====================

type LessonPlanInput struct {
	ClassID                 *string                           `json:"classId"`
	Stage                   string                            `json:"stage"`
	GradeLevel              int                               `json:"gradeLevel"`
	Subject                 string                            `json:"subject"`
	Topic                   string                            `json:"topic"`
	DurationMinutes         int                               `json:"durationMinutes"`
	Objectives              []string                          `json:"objectives"`
	KeyPoints               []string                          `json:"keyPoints"`
	DifficultPoints         []string                          `json:"difficultPoints"`
	TeachingFlow            []map[string]any                  `json:"teachingFlow"`
	DifferentiatedExercises []map[string]any                  `json:"differentiatedExercises"`
	LayeredPlan             *repository.LessonPlanLayeredData `json:"layeredPlan"`
	AttachmentKeys          []string                          `json:"attachmentKeys"`
	Notes                   string                            `json:"notes"`
	TextbookID              *string                           `json:"textbookId"`
	ChapterID               *string                           `json:"chapterId"`
	AIProvider              *string                           `json:"aiProvider"`
	AIModel                 *string                           `json:"aiModel"`
	Visibility              *string                           `json:"visibility"`
	ScheduledDate           *string                           `json:"scheduledDate"`
	PacingWeek              *int                              `json:"pacingWeek"`
	PacingStatus            *string                           `json:"pacingStatus"`
}

type CloneLessonPlanInput struct {
	ClassID       *string `json:"classId"`
	Topic         *string `json:"topic"`
	ScheduledDate *string `json:"scheduledDate"`
	PacingWeek    *int    `json:"pacingWeek"`
}

func normalizeLessonPlanVisibility(raw *string, fallback string) (string, error) {
	if raw == nil {
		if fallback == "" {
			return "private", nil
		}
		return fallback, nil
	}
	v := strings.ToLower(strings.TrimSpace(*raw))
	if v == "" {
		if fallback == "" {
			return "private", nil
		}
		return fallback, nil
	}
	if v != "private" && v != "class" && v != "school" {
		return "", apierror.BadRequest("VALIDATION_ERROR", "visibility must be private, class, or school")
	}
	return v, nil
}

func normalizeLessonPlanPacingStatus(raw *string, fallback string) (string, error) {
	if raw == nil {
		if fallback == "" {
			return "planned", nil
		}
		return fallback, nil
	}
	v := strings.ToLower(strings.TrimSpace(*raw))
	if v == "" {
		if fallback == "" {
			return "planned", nil
		}
		return fallback, nil
	}
	if v != "planned" && v != "ready" && v != "taught" {
		return "", apierror.BadRequest("VALIDATION_ERROR", "pacingStatus must be planned, ready, or taught")
	}
	return v, nil
}

func parseOptionalDateOnly(raw *string) (*string, bool, error) {
	if raw == nil {
		return nil, false, nil
	}
	s := strings.TrimSpace(*raw)
	if s == "" {
		return nil, true, nil
	}
	if _, err := time.Parse("2006-01-02", s); err != nil {
		return nil, false, apierror.BadRequest("VALIDATION_ERROR", "scheduledDate must be YYYY-MM-DD")
	}
	return &s, true, nil
}

func normalizeOptionalPacingWeek(raw *int) (*int, bool, error) {
	if raw == nil {
		return nil, false, nil
	}
	if *raw <= 0 {
		return nil, true, nil
	}
	if *raw > 52 {
		return nil, false, apierror.BadRequest("VALIDATION_ERROR", "pacingWeek must be between 1 and 52")
	}
	w := *raw
	return &w, true, nil
}

func (s *AssignmentService) ListLessonPlans(ctx context.Context, user *auth.AuthUser, classID string, scope string) ([]repository.LessonPlanItem, error) {
	return s.repo.ListLessonPlans(ctx, user, classID, scope)
}

func (s *AssignmentService) CanViewLessonPlan(ctx context.Context, user *auth.AuthUser, lp *repository.LessonPlanItem) (bool, error) {
	if user == nil || lp == nil {
		return false, nil
	}
	if lp.SchoolID != user.SchoolID {
		return false, nil
	}
	if user.Role == "admin" || lp.TeacherUserID == user.ID {
		return true, nil
	}
	if lp.Visibility == "school" {
		return true, nil
	}
	if lp.Visibility == "class" && lp.ClassID != nil && strings.TrimSpace(*lp.ClassID) != "" {
		return s.classRepo.IsTeacherOfClass(ctx, user, *lp.ClassID)
	}
	return false, nil
}

func (s *AssignmentService) CreateLessonPlan(ctx context.Context, user *auth.AuthUser, in LessonPlanInput) (*repository.LessonPlanItem, error) {
	subj := strings.TrimSpace(in.Subject)
	topic := strings.TrimSpace(in.Topic)
	if subj == "" || topic == "" {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "subject and topic are required")
	}
	stage := in.Stage
	if stage != "elementary" && stage != "middle" && stage != "high" {
		stage = "middle"
	}
	grade := in.GradeLevel
	if grade < 1 || grade > 12 {
		grade = 8
	}
	dur := in.DurationMinutes
	if dur < 10 || dur > 240 {
		dur = 45
	}
	if in.ClassID != nil && *in.ClassID != "" {
		owns, err := s.classRepo.IsTeacherOfClass(ctx, user, *in.ClassID)
		if err != nil || !owns {
			return nil, apierror.Forbidden("FORBIDDEN", "You do not manage this class")
		}
	}

	visibility, err := normalizeLessonPlanVisibility(in.Visibility, "private")
	if err != nil {
		return nil, err
	}
	pacingStatus, err := normalizeLessonPlanPacingStatus(in.PacingStatus, "planned")
	if err != nil {
		return nil, err
	}
	scheduledDate, _, err := parseOptionalDateOnly(in.ScheduledDate)
	if err != nil {
		return nil, err
	}
	pacingWeek, _, err := normalizeOptionalPacingWeek(in.PacingWeek)
	if err != nil {
		return nil, err
	}

	validatedAttachmentKeys, err := s.validateLessonPlanAttachmentKeys(ctx, user, in.AttachmentKeys, "", nil)
	if err != nil {
		return nil, err
	}

	mustJSON := func(v any, def string) string {
		if v == nil {
			return def
		}
		b, err := json.Marshal(v)
		if err != nil || string(b) == "null" {
			return def
		}
		return string(b)
	}
	var layeredJSON *string
	if in.LayeredPlan != nil {
		if b, err := json.Marshal(in.LayeredPlan); err == nil && string(b) != "null" {
			s := string(b)
			layeredJSON = &s
		}
	}
	id := auth.NewID("lp", 10)
	now := time.Now().UTC()
	_, err = s.repo.Pool().Exec(
		ctx,
		`INSERT INTO lesson_plans (
		   id, school_id, class_id, teacher_user_id, stage, grade_level, subject, topic,
		   duration_minutes, objectives_json, key_points_json, difficult_points_json,
		   teaching_flow_json, differentiated_exercises_json, layered_plan_json, attachment_keys_json,
		   notes, textbook_id, chapter_id, ai_provider, ai_model,
		   visibility, scheduled_date, pacing_week, pacing_status,
		   created_at, updated_at
		 ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26, $26)`,
		id, user.SchoolID, in.ClassID, user.ID, stage, grade, subj, topic, dur,
		mustJSON(in.Objectives, "[]"), mustJSON(in.KeyPoints, "[]"), mustJSON(in.DifficultPoints, "[]"),
		mustJSON(in.TeachingFlow, "[]"), mustJSON(in.DifferentiatedExercises, "[]"), layeredJSON, mustJSON(validatedAttachmentKeys, "[]"),
		in.Notes, in.TextbookID, in.ChapterID, in.AIProvider, in.AIModel,
		visibility, scheduledDate, pacingWeek, pacingStatus, now,
	)
	if err != nil {
		return nil, apierror.Internal("Failed to create lesson plan")
	}
	return s.repo.GetLessonPlanByID(ctx, id)
}

func (s *AssignmentService) UpdateLessonPlan(ctx context.Context, user *auth.AuthUser, id string, in LessonPlanInput) (*repository.LessonPlanItem, error) {
	existing, err := s.repo.GetLessonPlanByID(ctx, id)
	if err != nil {
		return nil, err
	}
	if existing.SchoolID != user.SchoolID || (user.Role != "admin" && existing.TeacherUserID != user.ID) {
		return nil, apierror.Forbidden("FORBIDDEN", "Not authorized to update this lesson plan")
	}

	subj := existing.Subject
	if strings.TrimSpace(in.Subject) != "" {
		subj = strings.TrimSpace(in.Subject)
	}
	topic := existing.Topic
	if strings.TrimSpace(in.Topic) != "" {
		topic = strings.TrimSpace(in.Topic)
	}
	stage := existing.Stage
	if in.Stage == "elementary" || in.Stage == "middle" || in.Stage == "high" {
		stage = in.Stage
	}
	grade := existing.GradeLevel
	if in.GradeLevel >= 1 && in.GradeLevel <= 12 {
		grade = in.GradeLevel
	}
	dur := existing.DurationMinutes
	if in.DurationMinutes >= 10 && in.DurationMinutes <= 240 {
		dur = in.DurationMinutes
	}
	classID := existing.ClassID
	if in.ClassID != nil {
		targetClassID := strings.TrimSpace(*in.ClassID)
		if targetClassID == "" {
			classID = nil
		} else {
			owns, err := s.classRepo.IsTeacherOfClass(ctx, user, targetClassID)
			if err != nil || !owns {
				return nil, apierror.Forbidden("FORBIDDEN", "You do not manage this class")
			}
			classID = &targetClassID
		}
	}
	tbID := existing.TextbookID
	if in.TextbookID != nil {
		tbID = in.TextbookID
	}
	chID := existing.ChapterID
	if in.ChapterID != nil {
		chID = in.ChapterID
	}
	notes := existing.Notes
	if in.Notes != "" {
		notes = in.Notes
	}

	visibility, err := normalizeLessonPlanVisibility(in.Visibility, existing.Visibility)
	if err != nil {
		return nil, err
	}
	pacingStatus, err := normalizeLessonPlanPacingStatus(in.PacingStatus, existing.PacingStatus)
	if err != nil {
		return nil, err
	}
	scheduledDate := existing.ScheduledDate
	if parsedDate, provided, err := parseOptionalDateOnly(in.ScheduledDate); err != nil {
		return nil, err
	} else if provided {
		scheduledDate = parsedDate
	}
	pacingWeek := existing.PacingWeek
	if parsedWeek, provided, err := normalizeOptionalPacingWeek(in.PacingWeek); err != nil {
		return nil, err
	} else if provided {
		pacingWeek = parsedWeek
	}

	pickJSON := func(next any, cur any) string {
		if next != nil {
			b, err := json.Marshal(next)
			if err == nil && string(b) != "null" {
				return string(b)
			}
		}
		b, _ := json.Marshal(cur)
		return string(b)
	}

	var layeredJSON *string
	if in.LayeredPlan != nil {
		if b, err := json.Marshal(in.LayeredPlan); err == nil && string(b) != "null" {
			s := string(b)
			layeredJSON = &s
		}
	} else if existing.LayeredPlan != nil {
		if b, err := json.Marshal(existing.LayeredPlan); err == nil && string(b) != "null" {
			s := string(b)
			layeredJSON = &s
		}
	}

	var nextAttachmentKeys []string
	if in.AttachmentKeys != nil {
		validatedKeys, err := s.validateLessonPlanAttachmentKeys(ctx, user, in.AttachmentKeys, id, existing.AttachmentKeys)
		if err != nil {
			return nil, err
		}
		nextAttachmentKeys = validatedKeys
	}

	_, err = s.repo.Pool().Exec(
		ctx,
		`UPDATE lesson_plans SET
		   class_id = $1, stage = $2, grade_level = $3, subject = $4, topic = $5,
		   duration_minutes = $6, objectives_json = $7, key_points_json = $8, difficult_points_json = $9,
		   teaching_flow_json = $10, differentiated_exercises_json = $11, layered_plan_json = $12, attachment_keys_json = $13,
		   notes = $14, textbook_id = $15, chapter_id = $16,
		   visibility = $17, scheduled_date = $18, pacing_week = $19, pacing_status = $20,
		   updated_at = NOW()
		 WHERE id = $21`,
		classID, stage, grade, subj, topic, dur,
		pickJSON(in.Objectives, existing.Objectives),
		pickJSON(in.KeyPoints, existing.KeyPoints),
		pickJSON(in.DifficultPoints, existing.DifficultPoints),
		pickJSON(in.TeachingFlow, existing.TeachingFlow),
		pickJSON(in.DifferentiatedExercises, existing.DifferentiatedExercises),
		layeredJSON,
		pickJSON(nextAttachmentKeys, existing.AttachmentKeys),
		notes, tbID, chID,
		visibility, scheduledDate, pacingWeek, pacingStatus,
		id,
	)
	if err != nil {
		return nil, apierror.Internal("Failed to update lesson plan")
	}
	return s.repo.GetLessonPlanByID(ctx, id)
}

func (s *AssignmentService) CloneLessonPlan(ctx context.Context, user *auth.AuthUser, sourceID string, in CloneLessonPlanInput) (*repository.LessonPlanItem, error) {
	source, err := s.repo.GetLessonPlanByID(ctx, sourceID)
	if err != nil {
		return nil, err
	}
	canView, err := s.CanViewLessonPlan(ctx, user, source)
	if err != nil {
		return nil, apierror.Internal("Failed to verify lesson plan access")
	}
	if !canView {
		return nil, apierror.Forbidden("FORBIDDEN", "Not authorized to clone this lesson plan")
	}

	var targetClassID *string
	if in.ClassID != nil && strings.TrimSpace(*in.ClassID) != "" {
		cid := strings.TrimSpace(*in.ClassID)
		owns, err := s.classRepo.IsTeacherOfClass(ctx, user, cid)
		if err != nil || !owns {
			return nil, apierror.Forbidden("FORBIDDEN", "You do not manage the target class")
		}
		targetClassID = &cid
	}

	scheduledDate, _, err := parseOptionalDateOnly(in.ScheduledDate)
	if err != nil {
		return nil, err
	}
	pacingWeek, _, err := normalizeOptionalPacingWeek(in.PacingWeek)
	if err != nil {
		return nil, err
	}

	topic := source.Topic
	if in.Topic != nil && strings.TrimSpace(*in.Topic) != "" {
		topic = strings.TrimSpace(*in.Topic)
	}

	mustJSON := func(v any, def string) string {
		if v == nil {
			return def
		}
		b, err := json.Marshal(v)
		if err != nil || string(b) == "null" {
			return def
		}
		return string(b)
	}
	var layeredJSON *string
	if source.LayeredPlan != nil {
		if b, err := json.Marshal(source.LayeredPlan); err == nil && string(b) != "null" {
			str := string(b)
			layeredJSON = &str
		}
	}

	newID := auth.NewID("lp", 10)
	now := time.Now().UTC()
	_, err = s.repo.Pool().Exec(
		ctx,
		`INSERT INTO lesson_plans (
		   id, school_id, class_id, teacher_user_id, stage, grade_level, subject, topic,
		   duration_minutes, objectives_json, key_points_json, difficult_points_json,
		   teaching_flow_json, differentiated_exercises_json, layered_plan_json, attachment_keys_json,
		   notes, textbook_id, chapter_id, ai_provider, ai_model,
		   visibility, source_plan_id, scheduled_date, pacing_week, pacing_status,
		   created_at, updated_at
		 ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, '[]', $16, $17, $18, $19, $20, 'private', $21, $22, $23, 'planned', $24, $24)`,
		newID, user.SchoolID, targetClassID, user.ID, source.Stage, source.GradeLevel, source.Subject, topic, source.DurationMinutes,
		mustJSON(source.Objectives, "[]"), mustJSON(source.KeyPoints, "[]"), mustJSON(source.DifficultPoints, "[]"),
		mustJSON(source.TeachingFlow, "[]"), mustJSON(source.DifferentiatedExercises, "[]"), layeredJSON,
		source.Notes, source.TextbookID, source.ChapterID, source.AIProvider, source.AIModel,
		source.ID, scheduledDate, pacingWeek, now,
	)
	if err != nil {
		return nil, apierror.Internal("Failed to clone lesson plan")
	}
	return s.repo.GetLessonPlanByID(ctx, newID)
}

func (s *AssignmentService) GetLessonPlanPacing(ctx context.Context, user *auth.AuthUser, classID string, textbookID string) (*repository.LessonPlanPacingResult, error) {
	tbID := strings.TrimSpace(textbookID)
	if tbID == "" {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "textbookId is required")
	}
	cid := strings.TrimSpace(classID)
	if cid != "" && user.Role != "admin" {
		owns, err := s.classRepo.IsTeacherOfClass(ctx, user, cid)
		if err != nil || !owns {
			return nil, apierror.Forbidden("FORBIDDEN", "You do not manage this class")
		}
	}
	return s.repo.GetLessonPlanPacing(ctx, user.SchoolID, cid, tbID)
}

func (s *AssignmentService) DeleteLessonPlan(ctx context.Context, user *auth.AuthUser, id string) error {
	existing, err := s.repo.GetLessonPlanByID(ctx, id)
	if err != nil {
		return err
	}
	if existing.SchoolID != user.SchoolID || (user.Role != "admin" && existing.TeacherUserID != user.ID) {
		return apierror.Forbidden("FORBIDDEN", "Not authorized to delete this lesson plan")
	}

	return repository.WithTxInternal(
		ctx,
		s.repo.Pool(),
		"Failed to start transaction for lesson plan deletion",
		"Failed to commit lesson plan deletion",
		func(tx pgx.Tx) error {
			if _, err := tx.Exec(ctx, `UPDATE lesson_plans SET deleted_at = NOW(), deleted_by = $2 WHERE id = $1 AND deleted_at IS NULL`, id, user.ID); err != nil {
				return apierror.Internal("Failed to delete lesson plan")
			}

			if s.auditSvc != nil {
				if err := s.auditSvc.RecordTx(ctx, tx, AuditRecordInput{
					SchoolID:     user.SchoolID,
					ActorID:      user.ID,
					ActorRole:    user.Role,
					Action:       "lesson_plan.delete",
					ResourceType: "lesson_plan",
					ResourceID:   id,
					BeforeSnapshot: map[string]any{
						"id":            existing.ID,
						"schoolId":      existing.SchoolID,
						"teacherUserId": existing.TeacherUserID,
						"subject":       existing.Subject,
						"topic":         existing.Topic,
						"gradeLevel":    existing.GradeLevel,
					},
					AfterSnapshot: map[string]any{
						"deleted":     true,
						"softDeleted": true,
					},
				}); err != nil {
					return err
				}
			}

			return nil
		},
	)
}

// ==================== Assignments CRUD & Distribution ====================

func isTimedQuizQuestionsLocked(
	a repository.AssignmentRecord,
	user *auth.AuthUser,
	submissionStatus string,
	startedAt *time.Time,
) bool {
	if user == nil || user.Role != "student" {
		return false
	}
	if a.TimeLimitMinutes == nil || *a.TimeLimitMinutes <= 0 {
		return false
	}
	if startedAt != nil {
		return false
	}
	switch strings.ToLower(strings.TrimSpace(submissionStatus)) {
	case "submitted", "late", "graded":
		return false
	default:
		return true
	}
}

func (s *AssignmentService) formatAssignmentForUser(
	a repository.AssignmentRecord,
	user *auth.AuthUser,
	submissionStatus string,
) map[string]any {
	return s.formatAssignmentForUserAt(a, user, submissionStatus, nil, time.Now().UTC())
}

func (s *AssignmentService) formatAssignmentForUserWithAttempt(
	a repository.AssignmentRecord,
	user *auth.AuthUser,
	submissionStatus string,
	startedAt *time.Time,
) map[string]any {
	return s.formatAssignmentForUserAt(a, user, submissionStatus, startedAt, time.Now().UTC())
}

func assignmentListVisibilityFilterForRole(userRole, classRole string) string {
	if userRole == "student" || userRole == "parent" || classRole == repository.ClassRoleSubstitute {
		return ` AND a.status != 'draft' AND (a.publish_at IS NULL OR a.publish_at <= NOW())`
	}
	return ""
}

func (s *AssignmentService) formatAssignmentForUserAt(
	a repository.AssignmentRecord,
	user *auth.AuthUser,
	submissionStatus string,
	startedAt *time.Time,
	now time.Time,
) map[string]any {
	return s.formatAssignmentForUserAndClassRoleAt(a, user, "", submissionStatus, startedAt, now)
}

func (s *AssignmentService) formatAssignmentForUserAndClassRoleAt(
	a repository.AssignmentRecord,
	user *auth.AuthUser,
	classRole string,
	submissionStatus string,
	startedAt *time.Time,
	now time.Time,
) map[string]any {
	if now.IsZero() {
		now = time.Now().UTC()
	}
	questions := make([]AssignmentQuestion, 0)
	if !isTrivialJSONArray(a.QuestionsJSON) {
		_ = json.Unmarshal([]byte(a.QuestionsJSON), &questions)
		if questions == nil {
			questions = make([]AssignmentQuestion, 0)
		}
	}
	questionCount := len(questions)
	questionsLocked := isTimedQuizQuestionsLocked(a, user, submissionStatus, startedAt)

	answerReleasePolicy := NormalizeAnswerReleasePolicy(a.AnswerReleasePolicy)
	gradeReleasePolicy := NormalizeGradeReleasePolicy(a.GradeReleasePolicy)
	multiSelectScoring := NormalizeMultiSelectScoring(a.MultiSelectScoring)
	graceSec := a.TimeLimitGraceSeconds
	if graceSec < 0 {
		graceSec = DefaultTimeLimitGraceSeconds
	}
	isSubstituteReadOnly := classRole == repository.ClassRoleSubstitute
	answersReleased := true
	// CRITICAL: Enforce unstarted timed-quiz masking, delayed answer release & deterministic shuffling for students!
	if user != nil && user.Role == "student" {
		if questionsLocked {
			answersReleased = false
			questions = make([]AssignmentQuestion, 0)
		} else {
			answersReleased = CanRevealAnswersForStudent(a, submissionStatus, now)
			questions = StripAnswerKeysForStudent(questions, answersReleased)
			if a.ShuffleQuestions || a.ShuffleOptions {
				questions = ShuffleQuestionsForStudent(questions, a.ID, user.ID, a.ShuffleQuestions, a.ShuffleOptions)
			}
		}
	} else if isSubstituteReadOnly {
		// 代课教师只读查看已发布作业：剥离标准答案与未公开解析，防止敏感评分依据泄露。
		answersReleased = false
		questions = StripAnswerKeysForStudent(questions, false)
	}

	rubric := make([]map[string]any, 0)
	if !isSubstituteReadOnly && !isTrivialJSONArray(a.RubricJSON) {
		_ = json.Unmarshal([]byte(a.RubricJSON), &rubric)
		if rubric == nil {
			rubric = make([]map[string]any, 0)
		}
	}
	kps := make([]string, 0)
	if !isTrivialJSONArray(a.KnowledgePtsJSON) {
		_ = json.Unmarshal([]byte(a.KnowledgePtsJSON), &kps)
		if kps == nil {
			kps = make([]string, 0)
		}
	}
	isScheduled := a.PublishAt != nil && a.PublishAt.After(now)
	targetStudentIDs := parseTargetIDsJSON(a.TargetStudentIDsJSON)
	targetGroupIDs := parseTargetIDsJSON(a.TargetGroupIDsJSON)
	latePolicy := strings.TrimSpace(a.LatePolicy)
	if latePolicy == "" {
		latePolicy = "allow"
	}

	return map[string]any{
		"id":                      a.ID,
		"courseId":                a.CourseID,
		"classId":                 a.ClassID,
		"teacherUserId":           a.TeacherUserID,
		"titleZh":                 a.TitleZh,
		"titleEn":                 a.TitleEn,
		"descriptionZh":           a.DescriptionZh,
		"descriptionEn":           a.DescriptionEn,
		"attachmentKey":           a.AttachmentKey,
		"dueAt":                   repository.FormatISO(a.DueAt),
		"publishAt":               repository.FormatISOPtr(a.PublishAt),
		"isScheduled":             isScheduled,
		"maxScore":                a.MaxScore,
		"status":                  a.Status,
		"assignmentType":          a.AssignmentType,
		"questions":               questions,
		"questionCount":           questionCount,
		"questionsLocked":         questionsLocked,
		"rubric":                  rubric,
		"textbookId":              a.TextbookID,
		"chapterId":               a.ChapterID,
		"knowledgePoints":         kps,
		"timeLimitMinutes":        a.TimeLimitMinutes,
		"targetStudentIds":        targetStudentIDs,
		"targetGroupIds":          targetGroupIDs,
		"latePolicy":              latePolicy,
		"lateWindowMinutes":       a.LateWindowMinutes,
		"lateDeductPercent":       a.LateDeductPercent,
		"autoRemindBeforeMinutes": a.AutoRemindBeforeMinutes,
		"autoRemindedAt":          repository.FormatISOPtr(a.AutoRemindedAt),
		"answerReleasePolicy":     answerReleasePolicy,
		"answersReleasedAt":       repository.FormatISOPtr(a.AnswersReleasedAt),
		"answersReleased":         answersReleased,
		"gradeReleasePolicy":      gradeReleasePolicy,
		"gradesReleasedAt":        repository.FormatISOPtr(a.GradesReleasedAt),
		"shuffleQuestions":        a.ShuffleQuestions,
		"shuffleOptions":          a.ShuffleOptions,
		"timeLimitGraceSeconds":   graceSec,
		"multiSelectScoring":      multiSelectScoring,
		"allowComments":           a.AllowComments,
		"serverNow":               repository.FormatISO(now),
		"createdAt":               repository.FormatISO(a.CreatedAt),
	}
}

func (s *AssignmentService) ListClassAssignments(ctx context.Context, user *auth.AuthUser, classID string) ([]map[string]any, error) {
	classRole := ""
	if user != nil && user.Role == "teacher" {
		role, err := s.classRepo.GetUserClassRole(ctx, user, classID)
		if err != nil || !repository.CanClassRolePerform(role, repository.ClassActionAssignmentRead) {
			return nil, apierror.Forbidden("FORBIDDEN", "You do not have access to this class")
		}
		classRole = role
	} else {
		ok, err := s.classRepo.CanReadClass(ctx, user, classID)
		if err != nil || !ok {
			return nil, apierror.Forbidden("FORBIDDEN", "You do not have access to this class")
		}
		if user != nil && user.Role == "admin" {
			classRole = repository.ClassRoleAdmin
		}
	}

	visibilityFilter := assignmentListVisibilityFilterForRole(user.Role, classRole)
	query := fmt.Sprintf(`
		WITH scoped_assignments AS (
			SELECT a.id, a.course_id, a.class_id, a.teacher_user_id, a.title_zh, a.title_en, a.description_zh, a.description_en,
			       a.attachment_key, a.due_at, a.publish_at, a.max_score, a.status, a.assignment_type,
			       a.questions_json, a.rubric_json, a.textbook_id, a.chapter_id, a.knowledge_points_json,
			       a.time_limit_minutes,
			       a.target_student_ids_json, a.target_group_ids_json, a.late_policy,
			       a.late_window_minutes, a.late_deduct_percent, a.auto_remind_before_minutes, a.auto_reminded_at,
			       a.answer_release_policy, a.answers_released_at, a.shuffle_questions, a.shuffle_options,
			       a.time_limit_grace_seconds, a.multi_select_scoring,
			       COALESCE(a.grade_release_policy, 'immediate') AS grade_release_policy, a.grades_released_at,
			       COALESCE(a.allow_comments, TRUE) AS allow_comments,
			       a.created_at
			FROM assignments a
			WHERE a.class_id = $1 AND a.deleted_at IS NULL%s
			ORDER BY a.due_at DESC, a.created_at DESC
			LIMIT 100
		),
		sub_counts AS (
			SELECT sub.assignment_id,
			       COUNT(*) AS submitted_count,
			       COUNT(*) FILTER (WHERE sub.status = 'graded' AND COALESCE(sub.grade_release_status, 'released') = 'draft') AS draft_graded_count,
			       COUNT(*) FILTER (WHERE sub.status = 'graded' AND COALESCE(sub.grade_release_status, 'released') = 'released') AS released_graded_count
			FROM submissions sub
			JOIN scoped_assignments sa ON sa.id = sub.assignment_id
			WHERE sub.status IN ('submitted', 'graded', 'late')
			  AND (
			    sa.target_student_ids_json = '[]'
			    OR sa.target_student_ids_json::jsonb ? sub.student_user_id
			  )
			GROUP BY sub.assignment_id
		),
		enr_counts AS (
			SELECT ce.class_id, COUNT(DISTINCT ce.student_user_id) AS total_students
			FROM class_enrollments ce
			WHERE ce.class_id = $1
			GROUP BY ce.class_id
		)
		SELECT sa.id, sa.course_id, sa.class_id, sa.teacher_user_id, sa.title_zh, sa.title_en, sa.description_zh, sa.description_en,
		       sa.attachment_key, sa.due_at, sa.publish_at, sa.max_score, sa.status, sa.assignment_type,
		       sa.questions_json, sa.rubric_json, sa.textbook_id, sa.chapter_id, sa.knowledge_points_json,
		       sa.time_limit_minutes,
		       sa.target_student_ids_json, sa.target_group_ids_json, sa.late_policy,
		       sa.late_window_minutes, sa.late_deduct_percent, sa.auto_remind_before_minutes, sa.auto_reminded_at,
		       sa.answer_release_policy, sa.answers_released_at, sa.shuffle_questions, sa.shuffle_options,
		       sa.time_limit_grace_seconds, sa.multi_select_scoring,
		       sa.grade_release_policy, sa.grades_released_at,
		       sa.allow_comments,
		       sa.created_at,
		       COALESCE(sub_counts.submitted_count, 0) AS submitted_count,
		       COALESCE(sub_counts.draft_graded_count, 0) AS draft_graded_count,
		       COALESCE(sub_counts.released_graded_count, 0) AS released_graded_count,
		       COALESCE(enr_counts.total_students, 0) AS total_students,
		       sc.name_zh AS course_name_zh,
		       sc.name_en AS course_name_en,
		       tb.title_zh AS textbook_title,
		       tb.title_en AS textbook_title_en,
		       tc.title_zh AS chapter_title,
		       tc.title_en AS chapter_title_en
		FROM scoped_assignments sa
		LEFT JOIN sub_counts ON sub_counts.assignment_id = sa.id
		LEFT JOIN enr_counts ON enr_counts.class_id = sa.class_id
		LEFT JOIN subjects_courses sc ON sc.id = sa.course_id
		LEFT JOIN textbooks tb ON tb.id = sa.textbook_id
		LEFT JOIN textbook_chapters tc ON tc.id = sa.chapter_id
		ORDER BY sa.due_at DESC, sa.created_at DESC`, visibilityFilter)

	rows, err := s.repo.Pool().Query(ctx, query, classID)
	if err != nil {
		return nil, apierror.Internal("Failed to list class assignments")
	}
	type classAssignmentListRow struct {
		record              repository.AssignmentRecord
		submittedCount      int
		draftGradedCount    int
		releasedGradedCount int
		totalStudents       int
		courseNameZh        *string
		courseNameEn        *string
		textbookTitle       *string
		textbookTitleEn     *string
		chapterTitle        *string
		chapterTitleEn      *string
	}
	records := make([]classAssignmentListRow, 0)
	for rows.Next() {
		var row classAssignmentListRow
		a := &row.record
		if rows.Scan(
			&a.ID, &a.CourseID, &a.ClassID, &a.TeacherUserID, &a.TitleZh, &a.TitleEn,
			&a.DescriptionZh, &a.DescriptionEn, &a.AttachmentKey, &a.DueAt, &a.PublishAt,
			&a.MaxScore, &a.Status, &a.AssignmentType, &a.QuestionsJSON, &a.RubricJSON,
			&a.TextbookID, &a.ChapterID, &a.KnowledgePtsJSON, &a.TimeLimitMinutes,
			&a.TargetStudentIDsJSON, &a.TargetGroupIDsJSON, &a.LatePolicy,
			&a.LateWindowMinutes, &a.LateDeductPercent, &a.AutoRemindBeforeMinutes, &a.AutoRemindedAt,
			&a.AnswerReleasePolicy, &a.AnswersReleasedAt, &a.ShuffleQuestions, &a.ShuffleOptions,
			&a.TimeLimitGraceSeconds, &a.MultiSelectScoring,
			&a.GradeReleasePolicy, &a.GradesReleasedAt,
			&a.AllowComments,
			&a.CreatedAt,
			&row.submittedCount, &row.draftGradedCount, &row.releasedGradedCount, &row.totalStudents,
			&row.courseNameZh, &row.courseNameEn,
			&row.textbookTitle, &row.textbookTitleEn,
			&row.chapterTitle, &row.chapterTitleEn,
		) == nil {
			records = append(records, row)
		}
	}
	rows.Close()

	// Enforce targeting isolation for student and parent roles
	if user.Role == "student" {
		filtered := make([]classAssignmentListRow, 0, len(records))
		for _, r := range records {
			if isAssignmentVisibleToStudent(r.record.TargetStudentIDsJSON, user.ID) {
				filtered = append(filtered, r)
			}
		}
		records = filtered
	} else if user.Role == "parent" {
		childIDs, err := s.listParentLinkedStudentsInClass(ctx, user.ID, classID)
		if err != nil {
			return nil, apierror.Internal("Failed to resolve linked students")
		}
		filtered := make([]classAssignmentListRow, 0, len(records))
		for _, r := range records {
			if isAssignmentVisibleToAnyStudent(r.record.TargetStudentIDsJSON, childIDs) {
				filtered = append(filtered, r)
			}
		}
		records = filtered
	}

	// If student, fetch their submission statuses, attempt start times & grade release statuses for accurate masking & answerKey stripping
	subStatusByAsg := make(map[string]string)
	subStartedAtByAsg := make(map[string]*time.Time)
	if user.Role == "student" && len(records) > 0 {
		ids := make([]string, len(records))
		for i, r := range records {
			ids[i] = r.record.ID
		}
		sRows, err := s.repo.Pool().Query(
			ctx,
			`SELECT assignment_id, status, COALESCE(grade_release_status, 'released'), COALESCE(is_late, FALSE), started_at
			 FROM submissions
			 WHERE student_user_id = $1 AND assignment_id = ANY($2)`,
			user.ID, ids,
		)
		if err == nil {
			for sRows.Next() {
				var aid, st, relSt string
				var isLate bool
				var startedAt *time.Time
				if sRows.Scan(&aid, &st, &relSt, &isLate, &startedAt) == nil {
					effectiveSt, _ := EffectiveStatusForStudentOrParent(st, relSt, isLate)
					subStatusByAsg[aid] = effectiveSt
					subStartedAtByAsg[aid] = startedAt
				}
			}
			sRows.Close()
		}
	}

	out := make([]map[string]any, 0, len(records))
	now := time.Now().UTC()
	for _, rec := range records {
		startedAt := subStartedAtByAsg[rec.record.ID]
		item := s.formatAssignmentForUserAndClassRoleAt(rec.record, user, classRole, subStatusByAsg[rec.record.ID], startedAt, now)
		if user.Role == "student" {
			item["startedAt"] = repository.FormatISOPtr(startedAt)
		}
		totalStudents := rec.totalStudents
		if targets := parseTargetIDsJSON(rec.record.TargetStudentIDsJSON); len(targets) > 0 {
			totalStudents = len(targets)
		}
		item["submittedCount"] = rec.submittedCount
		item["totalStudents"] = totalStudents
		if (user.Role == "teacher" && classRole != repository.ClassRoleSubstitute) || user.Role == "admin" {
			item["draftGradedCount"] = rec.draftGradedCount
			item["releasedGradedCount"] = rec.releasedGradedCount
		}
		item["courseNameZh"] = rec.courseNameZh
		item["courseNameEn"] = rec.courseNameEn
		item["textbookTitle"] = rec.textbookTitle
		item["textbookTitleEn"] = rec.textbookTitleEn
		item["chapterTitle"] = rec.chapterTitle
		item["chapterTitleEn"] = rec.chapterTitleEn
		out = append(out, item)
	}
	return out, nil
}

type CreateAssignmentInput struct {
	CourseID                string               `json:"courseId"`
	TitleZh                 string               `json:"titleZh"`
	TitleEn                 string               `json:"titleEn"`
	DescriptionZh           string               `json:"descriptionZh"`
	DescriptionEn           string               `json:"descriptionEn"`
	AttachmentKey           *string              `json:"attachmentKey"`
	DueAt                   string               `json:"dueAt"`
	PublishAt               *string              `json:"publishAt"`
	MaxScore                int                  `json:"maxScore"`
	Status                  string               `json:"status"`
	AssignmentType          string               `json:"assignmentType"`
	Questions               []AssignmentQuestion `json:"questions"`
	Rubric                  []map[string]any     `json:"rubric"`
	TextbookID              *string              `json:"textbookId"`
	ChapterID               *string              `json:"chapterId"`
	KnowledgePoints         []string             `json:"knowledgePoints"`
	TimeLimitMinutes        *int                 `json:"timeLimitMinutes"`
	TargetClassIDs          []string             `json:"targetClassIds"`
	TargetScope             string               `json:"targetScope"`
	TargetStudentIDs        []string             `json:"targetStudentIds"`
	TargetGroupIDs          []string             `json:"targetGroupIds"`
	LatePolicy              string               `json:"latePolicy"`
	LateWindowMinutes       int                  `json:"lateWindowMinutes"`
	LateDeductPercent       int                  `json:"lateDeductPercent"`
	AutoRemindBeforeMinutes *int                 `json:"autoRemindBeforeMinutes"`
	AnswerReleasePolicy     string               `json:"answerReleasePolicy"`
	GradeReleasePolicy      string               `json:"gradeReleasePolicy"`
	ShuffleQuestions        *bool                `json:"shuffleQuestions"`
	ShuffleOptions          *bool                `json:"shuffleOptions"`
	TimeLimitGraceSeconds   *int                 `json:"timeLimitGraceSeconds"`
	MultiSelectScoring      string               `json:"multiSelectScoring"`
	AllowComments           *bool                `json:"allowComments"`
}

func (s *AssignmentService) CreateClassAssignment(ctx context.Context, user *auth.AuthUser, classID string, in CreateAssignmentInput) (map[string]any, []map[string]any, error) {
	titleZh := strings.TrimSpace(in.TitleZh)
	if titleZh == "" {
		return nil, nil, apierror.BadRequest("VALIDATION_ERROR", "titleZh is required")
	}
	titleEn := strings.TrimSpace(in.TitleEn)
	if titleEn == "" {
		titleEn = titleZh
	}
	descZh := strings.TrimSpace(in.DescriptionZh)
	descEn := strings.TrimSpace(in.DescriptionEn)
	if descEn == "" {
		descEn = descZh
	}
	dueAt := parseISOOrDefault(in.DueAt, time.Now().UTC().Add(72*time.Hour))
	publishAt := parseISOOptional(in.PublishAt)
	maxScore := in.MaxScore
	if maxScore <= 0 {
		maxScore = 100
	}
	status := in.Status
	if status != "draft" && status != "published" && status != "closed" {
		status = "published"
	}
	asgType := "homework"
	if IsValidAssessmentCategory(in.AssignmentType) {
		asgType = in.AssignmentType
	}
	latePolicy, lateWindowMin, lateDeductPct, err := validateAndNormalizeLatePolicy(
		in.LatePolicy, in.LateWindowMinutes, in.LateDeductPercent,
	)
	if err != nil {
		return nil, nil, err
	}
	autoRemindMin, err := normalizeAutoRemindBeforeMinutes(in.AutoRemindBeforeMinutes)
	if err != nil {
		return nil, nil, err
	}
	answerReleasePolicy, err := validateAndNormalizeAnswerReleasePolicy(in.AnswerReleasePolicy)
	if err != nil {
		return nil, nil, err
	}
	gradeReleasePolicy, err := ValidateAndNormalizeGradeReleasePolicy(in.GradeReleasePolicy)
	if err != nil {
		return nil, nil, err
	}
	multiSelectScoring, err := validateAndNormalizeMultiSelectScoring(in.MultiSelectScoring)
	if err != nil {
		return nil, nil, err
	}
	graceSec, err := validateAndNormalizeTimeLimitGraceSeconds(in.TimeLimitGraceSeconds, DefaultTimeLimitGraceSeconds)
	if err != nil {
		return nil, nil, err
	}
	shuffleQuestions := in.ShuffleQuestions != nil && *in.ShuffleQuestions
	shuffleOptions := in.ShuffleOptions != nil && *in.ShuffleOptions

	targetIDs := []string{classID}
	seen := map[string]struct{}{classID: {}}
	for _, tid := range in.TargetClassIDs {
		tid = strings.TrimSpace(tid)
		if tid != "" {
			if _, ok := seen[tid]; !ok {
				seen[tid] = struct{}{}
				targetIDs = append(targetIDs, tid)
			}
		}
	}

	classRoles, err := s.classRepo.ListTeacherClassRoles(ctx, user, targetIDs)
	if err != nil {
		return nil, nil, apierror.Forbidden("FORBIDDEN", "You do not manage class "+targetIDs[0])
	}
	for _, cid := range targetIDs {
		role := classRoles[cid]
		if role == "" || role == repository.ClassRoleSubstitute {
			return nil, nil, apierror.Forbidden("FORBIDDEN", "You do not manage class "+cid)
		}
	}

	primaryTargetStudents, primaryTargetGroups, err := s.resolveAssignmentTargetsForClass(
		ctx, classID, in.TargetScope, in.TargetGroupIDs, in.TargetStudentIDs,
	)
	if err != nil {
		return nil, nil, err
	}

	qsJSON, _ := json.Marshal(in.Questions)
	if string(qsJSON) == "null" {
		qsJSON = []byte("[]")
	}
	rubJSON, _ := json.Marshal(in.Rubric)
	if string(rubJSON) == "null" {
		rubJSON = []byte("[]")
	}
	kpJSON, _ := json.Marshal(in.KnowledgePoints)
	if string(kpJSON) == "null" {
		kpJSON = []byte("[]")
	}

	var validatedAttachmentKey *string
	if in.AttachmentKey != nil && strings.TrimSpace(*in.AttachmentKey) != "" {
		key, err := validateAttachmentKeyForWrite(ctx, *in.AttachmentKey, attachmentWritePolicy{
			User:                user,
			AllowedCategories:   []storage.Category{storage.CategoryHomework},
			EntityType:          repository.AttachmentEntityAssignment,
			AllowSameOwnerReuse: true,
			Finder:              s.attachmentBindingFinder(),
		})
		if err != nil {
			return nil, nil, err
		}
		validatedAttachmentKey = &key
	}

	if err := repository.RequirePool(s.repo.Pool()); err != nil {
		return nil, nil, err
	}

	tx, err := s.repo.Pool().Begin(ctx)
	if err != nil {
		return nil, nil, apierror.Internal("Failed to create assignment")
	}
	defer func() { _ = tx.Rollback(ctx) }()

	explicitCourseID := strings.TrimSpace(in.CourseID)
	var classesNeedingCourse []string
	if explicitCourseID == "" {
		classesNeedingCourse = targetIDs
	} else if len(targetIDs) > 1 {
		classesNeedingCourse = targetIDs[1:]
	}

	var ensuredCourses map[string]string
	if len(classesNeedingCourse) > 0 {
		ensuredCourses, err = s.repo.EnsureCoursesForClasses(ctx, tx, classesNeedingCourse, user.ID, user.SchoolID)
		if err != nil {
			return nil, nil, err
		}
	}

	primaryStuJSON, _ := json.Marshal(primaryTargetStudents)
	if string(primaryStuJSON) == "null" {
		primaryStuJSON = []byte("[]")
	}
	primaryGrpJSON, _ := json.Marshal(primaryTargetGroups)
	if string(primaryGrpJSON) == "null" {
		primaryGrpJSON = []byte("[]")
	}

	allowComments := true
	if in.AllowComments != nil {
		allowComments = *in.AllowComments
	}
	now := time.Now().UTC()

	insertRows := make([]repository.CreateAssignmentRow, 0, len(targetIDs))
	for i, cid := range targetIDs {
		courseID := explicitCourseID
		if courseID == "" || i > 0 {
			courseID = ensuredCourses[cid]
		}
		tStuJSON := "[]"
		tGrpJSON := "[]"
		if i == 0 {
			tStuJSON = string(primaryStuJSON)
			tGrpJSON = string(primaryGrpJSON)
		}
		insertRows = append(insertRows, repository.CreateAssignmentRow{
			ID:                      auth.NewID("asg", 10),
			CourseID:                courseID,
			ClassID:                 cid,
			TeacherUserID:           user.ID,
			TitleZh:                 titleZh,
			TitleEn:                 titleEn,
			DescriptionZh:           descZh,
			DescriptionEn:           descEn,
			AttachmentKey:           validatedAttachmentKey,
			DueAt:                   dueAt,
			PublishAt:               publishAt,
			MaxScore:                maxScore,
			Status:                  status,
			AssignmentType:          asgType,
			QuestionsJSON:           string(qsJSON),
			RubricJSON:              string(rubJSON),
			TextbookID:              in.TextbookID,
			ChapterID:               in.ChapterID,
			KnowledgePtsJSON:        string(kpJSON),
			TimeLimitMinutes:        in.TimeLimitMinutes,
			TargetStudentIDsJSON:    tStuJSON,
			TargetGroupIDsJSON:      tGrpJSON,
			LatePolicy:              latePolicy,
			LateWindowMinutes:       lateWindowMin,
			LateDeductPercent:       lateDeductPct,
			AutoRemindBeforeMinutes: autoRemindMin,
			AnswerReleasePolicy:     answerReleasePolicy,
			ShuffleQuestions:        shuffleQuestions,
			ShuffleOptions:          shuffleOptions,
			TimeLimitGraceSeconds:   graceSec,
			MultiSelectScoring:      multiSelectScoring,
			GradeReleasePolicy:      gradeReleasePolicy,
			AllowComments:           allowComments,
			CreatedAt:               now,
		})
	}

	insertedRecs, err := s.repo.BatchInsertAssignmentsTx(ctx, tx, insertRows)
	if err != nil {
		return nil, nil, err
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, nil, apierror.Internal("Failed to create assignment")
	}

	createdList := make([]map[string]any, 0, len(insertedRecs))
	for _, rec := range insertedRecs {
		createdList = append(createdList, s.formatAssignmentForUser(rec, user, ""))
	}

	// Notify target students (or whole class if untargeted) after commit when published immediately.
	if status == "published" && (publishAt == nil || !publishAt.After(now)) {
		s.notifyClassesNewAssignments(ctx, user, titleZh, insertedRecs, primaryTargetStudents)
	}

	return createdList[0], createdList, nil
}

func (s *AssignmentService) notifyClassesNewAssignments(
	ctx context.Context,
	teacher *auth.AuthUser,
	titleZh string,
	records []repository.AssignmentRecord,
	primaryTargetStudents []string,
) {
	if len(records) == 0 {
		return
	}
	untargetedClassIDs := make([]string, 0, len(records))
	for i, rec := range records {
		if i == 0 && len(primaryTargetStudents) > 0 {
			continue
		}
		untargetedClassIDs = append(untargetedClassIDs, rec.ClassID)
	}

	enrolledByClass := make(map[string][]string, len(untargetedClassIDs))
	if len(untargetedClassIDs) > 0 {
		rows, err := s.repo.Pool().Query(
			ctx,
			`SELECT class_id, student_user_id FROM class_enrollments WHERE class_id = ANY($1::text[])`,
			untargetedClassIDs,
		)
		if err == nil {
			for rows.Next() {
				var cid, sid string
				if rows.Scan(&cid, &sid) == nil {
					enrolledByClass[cid] = append(enrolledByClass[cid], sid)
				}
			}
			rows.Close()
		}
	}

	notifs := make([]repository.NotificationInput, 0)
	for i, rec := range records {
		var recipientIDs []string
		if i == 0 && len(primaryTargetStudents) > 0 {
			recipientIDs = primaryTargetStudents
		} else {
			recipientIDs = enrolledByClass[rec.ClassID]
		}
		for _, sid := range recipientIDs {
			aid := rec.ID
			notifs = append(notifs, repository.NotificationInput{
				SchoolID: teacher.SchoolID, UserID: sid, Role: "student",
				Category: "assignment", Severity: "info",
				Title: "新作业发布：" + titleZh, TitleEn: "New Assignment: " + titleZh,
				Body: "请及时查看并按时提交作业。", BodyEn: "Please review and submit your assignment on time.",
				TargetView: "assignments", TargetEntityID: &aid,
			})
		}
	}
	repository.DispatchNotifications(ctx, s.repo.Pool(), notifs)
}

func (s *AssignmentService) UpdateAssignment(ctx context.Context, user *auth.AuthUser, assignmentID string, in CreateAssignmentInput) (map[string]any, error) {
	rec, err := s.repo.GetAssignmentByID(ctx, assignmentID)
	if err != nil {
		return nil, err
	}
	owns, err := s.classRepo.IsTeacherOfClass(ctx, user, rec.ClassID)
	if err != nil || !owns {
		return nil, apierror.Forbidden("FORBIDDEN", "You do not manage this assignment")
	}

	titleZh := rec.TitleZh
	if strings.TrimSpace(in.TitleZh) != "" {
		titleZh = strings.TrimSpace(in.TitleZh)
	}
	titleEn := rec.TitleEn
	if strings.TrimSpace(in.TitleEn) != "" {
		titleEn = strings.TrimSpace(in.TitleEn)
	}
	descZh := rec.DescriptionZh
	if in.DescriptionZh != "" {
		descZh = strings.TrimSpace(in.DescriptionZh)
	}
	descEn := rec.DescriptionEn
	if in.DescriptionEn != "" {
		descEn = strings.TrimSpace(in.DescriptionEn)
	}
	dueAt := rec.DueAt
	if strings.TrimSpace(in.DueAt) != "" {
		dueAt = parseISOOrDefault(in.DueAt, rec.DueAt)
	}
	publishAt := rec.PublishAt
	if in.PublishAt != nil {
		publishAt = parseISOOptional(in.PublishAt)
	}
	maxScore := rec.MaxScore
	if in.MaxScore > 0 {
		maxScore = in.MaxScore
	}
	status := rec.Status
	if in.Status == "draft" || in.Status == "published" || in.Status == "closed" {
		status = in.Status
	}
	asgType := rec.AssignmentType
	if IsValidAssessmentCategory(in.AssignmentType) {
		asgType = in.AssignmentType
	}
	qsJSON := rec.QuestionsJSON
	if in.Questions != nil {
		b, _ := json.Marshal(in.Questions)
		qsJSON = string(b)
	}
	rubJSON := rec.RubricJSON
	if in.Rubric != nil {
		b, _ := json.Marshal(in.Rubric)
		rubJSON = string(b)
	}
	kpJSON := rec.KnowledgePtsJSON
	if in.KnowledgePoints != nil {
		b, _ := json.Marshal(in.KnowledgePoints)
		kpJSON = string(b)
	}
	attachKey := rec.AttachmentKey
	if in.AttachmentKey != nil {
		trimmed := strings.TrimSpace(*in.AttachmentKey)
		if trimmed == "" {
			attachKey = nil
		} else {
			validated, err := validateAttachmentKeyForWrite(ctx, trimmed, attachmentWritePolicy{
				User:                user,
				AllowedCategories:   []storage.Category{storage.CategoryHomework},
				EntityType:          repository.AttachmentEntityAssignment,
				EntityID:            assignmentID,
				ExistingKeys:        nonEmptyStringSlice(rec.AttachmentKey),
				AllowSameOwnerReuse: true,
				Finder:              s.attachmentBindingFinder(),
			})
			if err != nil {
				return nil, err
			}
			attachKey = &validated
		}
	}
	timeLimit := rec.TimeLimitMinutes
	if in.TimeLimitMinutes != nil {
		timeLimit = in.TimeLimitMinutes
	}
	targetStudentsJSON := rec.TargetStudentIDsJSON
	targetGroupsJSON := rec.TargetGroupIDsJSON
	if in.TargetStudentIDs != nil || in.TargetGroupIDs != nil || strings.TrimSpace(in.TargetScope) != "" {
		resolvedStudents, normGroups, err := s.resolveAssignmentTargetsForClass(
			ctx, rec.ClassID, in.TargetScope, in.TargetGroupIDs, in.TargetStudentIDs,
		)
		if err != nil {
			return nil, err
		}
		bStu, _ := json.Marshal(resolvedStudents)
		bGrp, _ := json.Marshal(normGroups)
		targetStudentsJSON = string(bStu)
		targetGroupsJSON = string(bGrp)
	}
	latePolicy := rec.LatePolicy
	lateWindowMin := rec.LateWindowMinutes
	lateDeductPct := rec.LateDeductPercent
	if strings.TrimSpace(in.LatePolicy) != "" {
		lp, lw, ld, err := validateAndNormalizeLatePolicy(in.LatePolicy, in.LateWindowMinutes, in.LateDeductPercent)
		if err != nil {
			return nil, err
		}
		latePolicy, lateWindowMin, lateDeductPct = lp, lw, ld
	}
	autoRemindMin := rec.AutoRemindBeforeMinutes
	resetAutoReminded := !dueAt.Equal(rec.DueAt)
	if in.AutoRemindBeforeMinutes != nil {
		normRemind, err := normalizeAutoRemindBeforeMinutes(in.AutoRemindBeforeMinutes)
		if err != nil {
			return nil, err
		}
		autoRemindMin = normRemind
		resetAutoReminded = true
	}
	autoRemindedAt := rec.AutoRemindedAt
	if resetAutoReminded {
		autoRemindedAt = nil
	}
	answerReleasePolicy := NormalizeAnswerReleasePolicy(rec.AnswerReleasePolicy)
	if strings.TrimSpace(in.AnswerReleasePolicy) != "" {
		arp, err := validateAndNormalizeAnswerReleasePolicy(in.AnswerReleasePolicy)
		if err != nil {
			return nil, err
		}
		answerReleasePolicy = arp
	}
	gradeReleasePolicy := NormalizeGradeReleasePolicy(rec.GradeReleasePolicy)
	if strings.TrimSpace(in.GradeReleasePolicy) != "" {
		grp, err := ValidateAndNormalizeGradeReleasePolicy(in.GradeReleasePolicy)
		if err != nil {
			return nil, err
		}
		gradeReleasePolicy = grp
	}
	multiSelectScoring := NormalizeMultiSelectScoring(rec.MultiSelectScoring)
	if strings.TrimSpace(in.MultiSelectScoring) != "" {
		mss, err := validateAndNormalizeMultiSelectScoring(in.MultiSelectScoring)
		if err != nil {
			return nil, err
		}
		multiSelectScoring = mss
	}
	graceSec, err := validateAndNormalizeTimeLimitGraceSeconds(in.TimeLimitGraceSeconds, rec.TimeLimitGraceSeconds)
	if err != nil {
		return nil, err
	}
	shuffleQuestions := rec.ShuffleQuestions
	if in.ShuffleQuestions != nil {
		shuffleQuestions = *in.ShuffleQuestions
	}
	shuffleOptions := rec.ShuffleOptions
	if in.ShuffleOptions != nil {
		shuffleOptions = *in.ShuffleOptions
	}
	allowComments := rec.AllowComments
	if in.AllowComments != nil {
		allowComments = *in.AllowComments
	}

	_, err = s.repo.Pool().Exec(
		ctx,
		`UPDATE assignments SET
		   title_zh = $1, title_en = $2, description_zh = $3, description_en = $4,
		   attachment_key = $5, due_at = $6, publish_at = $7, max_score = $8,
		   status = $9, assignment_type = $10, questions_json = $11, rubric_json = $12,
		   knowledge_points_json = $13, time_limit_minutes = $14,
		   target_student_ids_json = $15, target_group_ids_json = $16,
		   late_policy = $17, late_window_minutes = $18, late_deduct_percent = $19,
		   auto_remind_before_minutes = $20, auto_reminded_at = $21,
		   answer_release_policy = $22, shuffle_questions = $23, shuffle_options = $24,
		   time_limit_grace_seconds = $25, multi_select_scoring = $26, grade_release_policy = $27,
		   allow_comments = $28
		 WHERE id = $29`,
		titleZh, titleEn, descZh, descEn, attachKey, dueAt, publishAt, maxScore,
		status, asgType, qsJSON, rubJSON, kpJSON, timeLimit,
		targetStudentsJSON, targetGroupsJSON,
		latePolicy, lateWindowMin, lateDeductPct,
		autoRemindMin, autoRemindedAt,
		answerReleasePolicy, shuffleQuestions, shuffleOptions,
		graceSec, multiSelectScoring, gradeReleasePolicy, allowComments, assignmentID,
	)
	if err != nil {
		return nil, apierror.Internal("Failed to update assignment")
	}
	updated, err := s.repo.GetAssignmentByID(ctx, assignmentID)
	if err != nil {
		return nil, err
	}
	return s.formatAssignmentForUser(*updated, user, ""), nil
}

func (s *AssignmentService) DeleteAssignment(ctx context.Context, user *auth.AuthUser, assignmentID string) error {
	rec, err := s.repo.GetAssignmentByID(ctx, assignmentID)
	if err != nil {
		return err
	}
	owns, err := s.classRepo.IsTeacherOfClass(ctx, user, rec.ClassID)
	if err != nil || !owns {
		return apierror.Forbidden("FORBIDDEN", "You do not manage this assignment")
	}

	return repository.WithTxInternal(
		ctx,
		s.repo.Pool(),
		"Failed to start transaction for assignment deletion",
		"Failed to commit assignment deletion",
		func(tx pgx.Tx) error {
			if _, err := tx.Exec(ctx, `UPDATE assignments SET deleted_at = NOW(), deleted_by = $2 WHERE id = $1 AND deleted_at IS NULL`, assignmentID, user.ID); err != nil {
				return apierror.Internal("Failed to delete assignment")
			}

			if s.auditSvc != nil {
				if err := s.auditSvc.RecordTx(ctx, tx, AuditRecordInput{
					SchoolID:     user.SchoolID,
					ActorID:      user.ID,
					ActorRole:    user.Role,
					Action:       "assignment.delete",
					ResourceType: "assignment",
					ResourceID:   assignmentID,
					BeforeSnapshot: map[string]any{
						"id":             rec.ID,
						"classId":        rec.ClassID,
						"titleZh":        rec.TitleZh,
						"titleEn":        rec.TitleEn,
						"status":         rec.Status,
						"assignmentType": rec.AssignmentType,
						"maxScore":       rec.MaxScore,
					},
					AfterSnapshot: map[string]any{
						"deleted":     true,
						"softDeleted": true,
					},
				}); err != nil {
					return err
				}
			}

			return nil
		},
	)
}

func normalizeCloneAssignmentStatus(raw string) string {
	switch strings.TrimSpace(raw) {
	case "draft", "published", "closed":
		return strings.TrimSpace(raw)
	default:
		return "published"
	}
}

func (s *AssignmentService) CloneAssignment(ctx context.Context, user *auth.AuthUser, assignmentID string, targetClassIDs []string, dueAtStr string, publishAtStr *string, status string) ([]map[string]any, error) {
	getAssignmentByID := func(ctx context.Context, id string) (*repository.AssignmentRecord, error) {
		if s.cloneHooks != nil && s.cloneHooks.getAssignmentByID != nil {
			return s.cloneHooks.getAssignmentByID(ctx, id)
		}
		return s.repo.GetAssignmentByID(ctx, id)
	}
	isTeacherOfClass := func(ctx context.Context, u *auth.AuthUser, classID string) (bool, error) {
		if s.cloneHooks != nil && s.cloneHooks.isTeacherOfClass != nil {
			return s.cloneHooks.isTeacherOfClass(ctx, u, classID)
		}
		return s.classRepo.IsTeacherOfClass(ctx, u, classID)
	}
	ensureCourseForClass := func(ctx context.Context, classID, teacherID, schoolID string) (string, error) {
		if s.cloneHooks != nil && s.cloneHooks.ensureCourseForClass != nil {
			return s.cloneHooks.ensureCourseForClass(ctx, classID, teacherID, schoolID)
		}
		return s.repo.EnsureCourseForClass(ctx, classID, teacherID, schoolID)
	}
	insertCloned := func(ctx context.Context, newID, courseID, classID string, u *auth.AuthUser, rec *repository.AssignmentRecord, dueAt time.Time, publishAt *time.Time, normalizedStatus string) error {
		if s.cloneHooks != nil && s.cloneHooks.insertCloned != nil {
			return s.cloneHooks.insertCloned(ctx, newID, courseID, classID, u, rec, dueAt, publishAt, normalizedStatus)
		}
		_, err := s.repo.Pool().Exec(
			ctx,
			`INSERT INTO assignments (
			   id, course_id, class_id, teacher_user_id, title_zh, title_en, description_zh, description_en,
			   attachment_key, due_at, publish_at, max_score, status, assignment_type,
			   questions_json, rubric_json, textbook_id, chapter_id, knowledge_points_json,
			   time_limit_minutes,
			   target_student_ids_json, target_group_ids_json, late_policy,
			   late_window_minutes, late_deduct_percent, auto_remind_before_minutes,
			   answer_release_policy, shuffle_questions, shuffle_options,
			   time_limit_grace_seconds, multi_select_scoring, grade_release_policy,
			   created_at
			 ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, '[]', '[]', $21, $22, $23, $24, $25, $26, $27, $28, $29, $30, NOW())`,
			newID, courseID, classID, u.ID, rec.TitleZh, rec.TitleEn, rec.DescriptionZh, rec.DescriptionEn,
			rec.AttachmentKey, dueAt, publishAt, rec.MaxScore, normalizedStatus, rec.AssignmentType,
			rec.QuestionsJSON, rec.RubricJSON, rec.TextbookID, rec.ChapterID, rec.KnowledgePtsJSON,
			rec.TimeLimitMinutes, rec.LatePolicy, rec.LateWindowMinutes, rec.LateDeductPercent, rec.AutoRemindBeforeMinutes,
			NormalizeAnswerReleasePolicy(rec.AnswerReleasePolicy), rec.ShuffleQuestions, rec.ShuffleOptions,
			rec.TimeLimitGraceSeconds, NormalizeMultiSelectScoring(rec.MultiSelectScoring), NormalizeGradeReleasePolicy(rec.GradeReleasePolicy),
		)
		return err
	}

	rec, err := getAssignmentByID(ctx, assignmentID)
	if err != nil {
		return nil, err
	}
	owns, err := isTeacherOfClass(ctx, user, rec.ClassID)
	if err != nil || !owns {
		return nil, apierror.Forbidden("FORBIDDEN", "You do not manage the source assignment")
	}

	dedupTargetIDs := make([]string, 0, len(targetClassIDs))
	seenTargets := make(map[string]struct{}, len(targetClassIDs))
	for _, rawCID := range targetClassIDs {
		cid := strings.TrimSpace(rawCID)
		if cid == "" {
			continue
		}
		if _, dup := seenTargets[cid]; dup {
			continue
		}
		seenTargets[cid] = struct{}{}
		dedupTargetIDs = append(dedupTargetIDs, cid)
	}
	if len(dedupTargetIDs) == 0 {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "targetClassIds must contain at least one class")
	}

	for _, cid := range dedupTargetIDs {
		if ok, err := isTeacherOfClass(ctx, user, cid); err != nil || !ok {
			return nil, apierror.Forbidden("FORBIDDEN", "You do not manage target class "+cid)
		}
	}

	dueAt := rec.DueAt
	if strings.TrimSpace(dueAtStr) != "" {
		dueAt = parseISOOrDefault(dueAtStr, rec.DueAt)
	}
	publishAt := rec.PublishAt
	if publishAtStr != nil {
		publishAt = parseISOOptional(publishAtStr)
	}
	normalizedStatus := normalizeCloneAssignmentStatus(status)

	created := make([]map[string]any, 0, len(dedupTargetIDs))
	for _, cid := range dedupTargetIDs {
		courseID, err := ensureCourseForClass(ctx, cid, user.ID, user.SchoolID)
		if err != nil {
			return nil, err
		}
		newID := auth.NewID("asg", 10)
		if err := insertCloned(ctx, newID, courseID, cid, user, rec, dueAt, publishAt, normalizedStatus); err != nil {
			return nil, apierror.Internal("Failed to clone assignment")
		}
		cloned, _ := getAssignmentByID(ctx, newID)
		if cloned != nil {
			created = append(created, s.formatAssignmentForUser(*cloned, user, ""))
		}
	}
	return created, nil
}

func (s *AssignmentService) RemindMissingStudents(ctx context.Context, user *auth.AuthUser, assignmentID string, studentIDs []string) (map[string]any, error) {
	rec, err := s.repo.GetAssignmentByID(ctx, assignmentID)
	if err != nil {
		return nil, err
	}
	owns, err := s.classRepo.IsTeacherOfClass(ctx, user, rec.ClassID)
	if err != nil || !owns {
		return nil, apierror.Forbidden("FORBIDDEN", "You do not manage this assignment")
	}

	rows, err := s.repo.Pool().Query(
		ctx,
		`SELECT ce.student_user_id
		 FROM class_enrollments ce
		 LEFT JOIN submissions s ON s.assignment_id = $1 AND s.student_user_id = ce.student_user_id
		 WHERE ce.class_id = $2 AND (s.id IS NULL OR s.status IN ('pending', 'returned'))`,
		assignmentID, rec.ClassID,
	)
	if err != nil {
		return nil, apierror.Internal("Failed to find missing students")
	}
	targetSet := parseTargetStudentIDSet(rec.TargetStudentIDsJSON)
	missingSet := make(map[string]struct{})
	for rows.Next() {
		var sid string
		if rows.Scan(&sid) == nil && targetSet.Contains(sid) {
			missingSet[sid] = struct{}{}
		}
	}
	rows.Close()

	candidates := make([]string, 0, len(missingSet))
	if len(studentIDs) > 0 {
		for _, sid := range textutil.DedupeTrimmedStrings(studentIDs) {
			if _, ok := missingSet[sid]; ok {
				candidates = append(candidates, sid)
			}
		}
	} else {
		for sid := range missingSet {
			candidates = append(candidates, sid)
		}
	}

	// Deduplicate reminders sent to the same student for this assignment within the past 12 hours
	recentlyReminded := make(map[string]struct{})
	if len(candidates) > 0 {
		rRows, err := s.repo.Pool().Query(
			ctx,
			`SELECT DISTINCT user_id
			 FROM notifications
			 WHERE target_entity_id = $1
			   AND role = 'student'
			   AND category = 'assignment'
			   AND severity = 'warning'
			   AND user_id = ANY($2)
			   AND created_at >= NOW() - INTERVAL '12 hours'`,
			assignmentID, candidates,
		)
		if err == nil {
			for rRows.Next() {
				var uid string
				if rRows.Scan(&uid) == nil {
					recentlyReminded[uid] = struct{}{}
				}
			}
			rRows.Close()
		}
	}

	targets := make([]string, 0, len(candidates))
	alreadyRemindedCount := 0
	for _, sid := range candidates {
		if _, dup := recentlyReminded[sid]; dup {
			alreadyRemindedCount++
			continue
		}
		targets = append(targets, sid)
	}

	remindedStudents, remindedParents, skippedWithoutParent := s.dispatchAssignmentReminderNotifications(
		ctx, user.SchoolID, assignmentID, rec.TitleZh, rec.TitleEn, targets, false,
	)
	return map[string]any{
		"assignmentId":         assignmentID,
		"remindedStudents":     remindedStudents,
		"remindedParents":      remindedParents,
		"notifiedParents":      remindedParents,
		"alreadyRemindedCount": alreadyRemindedCount,
		"skippedWithoutParent": skippedWithoutParent,
		"remindedCount":        remindedStudents,
		"remindedStudentIds":   targets,
	}, nil
}

// ==================== Submissions, Start, Submit, Unsubmit, Grade, Return ====================

const (
	MaxSubmissionAnnotationsBytes = 512 * 1024
	MaxSubmissionAnnotationItems  = 500
	MaxSubmissionAttachments      = 20
)

func (s *AssignmentService) validateSubmissionAttachmentKeys(
	ctx context.Context,
	student *auth.AuthUser,
	existingSubID string,
	singleKey *string,
	keys []string,
) ([]string, *string, error) {
	candidates := make([]string, 0, len(keys)+1)
	seen := make(map[string]struct{}, len(keys)+1)
	addCandidate := func(raw string) {
		trimmed := strings.TrimSpace(raw)
		if trimmed == "" {
			return
		}
		if _, dup := seen[trimmed]; dup {
			return
		}
		seen[trimmed] = struct{}{}
		candidates = append(candidates, trimmed)
	}
	for _, k := range keys {
		addCandidate(k)
	}
	if len(candidates) == 0 && singleKey != nil {
		addCandidate(*singleKey)
	}
	if len(candidates) > MaxSubmissionAttachments {
		return nil, nil, apierror.BadRequest(
			"VALIDATION_ERROR",
			fmt.Sprintf("单次作业最多上传 %d 个附件", MaxSubmissionAttachments),
		)
	}
	validatedKeys := make([]string, 0, len(candidates))
	validatedSeen := make(map[string]struct{}, len(candidates))
	policy := attachmentWritePolicy{
		User:              student,
		AllowedCategories: []storage.Category{storage.CategoryHomework},
		EntityType:        repository.AttachmentEntitySubmission,
		EntityID:          existingSubID,
		Finder:            s.attachmentBindingFinder(),
	}
	for _, candidate := range candidates {
		validated, err := validateAttachmentKeyForWrite(ctx, candidate, policy)
		if err != nil {
			return nil, nil, err
		}
		if _, dup := validatedSeen[validated]; dup {
			continue
		}
		validatedSeen[validated] = struct{}{}
		validatedKeys = append(validatedKeys, validated)
	}
	var primaryKey *string
	if len(validatedKeys) > 0 {
		first := validatedKeys[0]
		primaryKey = &first
	}
	return validatedKeys, primaryKey, nil
}

func resolveSubmissionAttachmentKeys(singleKey *string, keysJSON *string) []string {
	seen := make(map[string]struct{})
	out := make([]string, 0)
	add := func(k string) {
		trimmed := strings.TrimSpace(k)
		if trimmed == "" {
			return
		}
		if _, dup := seen[trimmed]; dup {
			return
		}
		seen[trimmed] = struct{}{}
		out = append(out, trimmed)
	}
	if keysJSON != nil {
		raw := strings.TrimSpace(*keysJSON)
		if raw != "" && raw != "[]" {
			var parsed []string
			if json.Unmarshal([]byte(raw), &parsed) == nil {
				for _, k := range parsed {
					add(k)
				}
			}
		}
	}
	if len(out) == 0 && singleKey != nil {
		add(*singleKey)
	}
	return out
}

func validateAnnotationsJSON(raw string) (string, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "", nil
	}
	if len(trimmed) > MaxSubmissionAnnotationsBytes {
		return "", apierror.BadRequest("VALIDATION_ERROR", "红笔批注矢量数据超过 512KB 上限，请精简后保存")
	}
	var parsed any
	if err := json.Unmarshal([]byte(trimmed), &parsed); err != nil {
		return "", apierror.BadRequest("VALIDATION_ERROR", "红笔批注矢量数据格式不合法")
	}
	switch v := parsed.(type) {
	case map[string]any:
		if items, ok := v["items"].([]any); ok && len(items) > MaxSubmissionAnnotationItems {
			return "", apierror.BadRequest("VALIDATION_ERROR", fmt.Sprintf("红笔批注对象数量不能超过 %d 个", MaxSubmissionAnnotationItems))
		}
		if pages, ok := v["pages"].(map[string]any); ok {
			total := 0
			for _, pv := range pages {
				if pm, ok := pv.(map[string]any); ok {
					if items, ok := pm["items"].([]any); ok {
						total += len(items)
					}
				}
			}
			if total > MaxSubmissionAnnotationItems {
				return "", apierror.BadRequest("VALIDATION_ERROR", fmt.Sprintf("红笔批注对象总数不能超过 %d 个", MaxSubmissionAnnotationItems))
			}
		}
	case []any:
		if len(v) > MaxSubmissionAnnotationItems {
			return "", apierror.BadRequest("VALIDATION_ERROR", fmt.Sprintf("红笔批注对象数量不能超过 %d 个", MaxSubmissionAnnotationItems))
		}
	default:
		return "", apierror.BadRequest("VALIDATION_ERROR", "红笔批注矢量数据必须为 JSON 对象或数组")
	}
	return trimmed, nil
}

type assignmentSubmissionRowParams struct {
	AssignmentID             string
	StudentID                string
	StudentName              string
	StudentNameEn            string
	StudentEmail             string
	SubmissionID             *string
	Content                  *string
	AttachmentKey            *string
	AttachmentKeysJSON       *string
	AnnotatedAttachmentKey   *string
	AnnotationsJSON          *string
	AnswersJSON              *string
	Score                    *float64
	Feedback                 *string
	VoiceFeedbackKey         *string
	VoiceFeedbackMime        *string
	VoiceFeedbackDurationSec *int
	AISuggestedScore         *float64
	AIFeedbackJSON           *string
	RubricScoresJSON         *string
	AutoObjectiveScore       *float64
	AutoObjSummaryJSON       *string
	QuestionScoresJSON       *string
	Status                   *string
	SubmittedAt              *time.Time
	GradedAt                 *time.Time
	ReturnedAt               *time.Time
	ReturnReason             *string
	RevisionCount            *int
	StartedAt                *time.Time
	FlaggedJSON              *string
	IsLate                   *bool
	LatePenaltyApplied       *float64
	TimedOut                 *bool
	TimeLimitExceededSeconds *int
	TimeoutReason            *string
	GradeReleaseStatus       *string
	GradeReleasedAt          *time.Time
	VersionCount             int
	SubmissionSource         *string
	PaperScanBatchID         *string
}

func buildAssignmentSubmissionItem(p assignmentSubmissionRowParams) map[string]any {
	st := "pending"
	if p.Status != nil && *p.Status != "" {
		st = *p.Status
	}

	answers := make([]map[string]any, 0)
	flagged := make([]string, 0)
	var (
		aiFB           any
		rubScores      any
		autoObjSummary any
		questionScores []QuestionScoreItem
	)

	hasSubmission := p.SubmissionID != nil && *p.SubmissionID != ""
	if hasSubmission {
		if !isTrivialJSONArrayPtr(p.AnswersJSON) {
			_ = json.Unmarshal([]byte(*p.AnswersJSON), &answers)
			if answers == nil {
				answers = make([]map[string]any, 0)
			}
		}
		if !isTrivialJSONValuePtr(p.AIFeedbackJSON) {
			_ = json.Unmarshal([]byte(*p.AIFeedbackJSON), &aiFB)
		}
		if !isTrivialJSONValuePtr(p.RubricScoresJSON) {
			_ = json.Unmarshal([]byte(*p.RubricScoresJSON), &rubScores)
		}
		if !isTrivialJSONValuePtr(p.AutoObjSummaryJSON) {
			_ = json.Unmarshal([]byte(*p.AutoObjSummaryJSON), &autoObjSummary)
		}
		if !isTrivialJSONArrayPtr(p.QuestionScoresJSON) {
			_ = json.Unmarshal([]byte(*p.QuestionScoresJSON), &questionScores)
		}
		if !isTrivialJSONArrayPtr(p.FlaggedJSON) {
			_ = json.Unmarshal([]byte(*p.FlaggedJSON), &flagged)
			if flagged == nil {
				flagged = make([]string, 0)
			}
		}
	}

	rc := 0
	if p.RevisionCount != nil {
		rc = *p.RevisionCount
	}
	cntStr := ""
	if p.Content != nil {
		cntStr = *p.Content
	}
	effectiveID := "pending_" + p.StudentID
	if hasSubmission {
		effectiveID = *p.SubmissionID
	}

	isLate := false
	if p.IsLate != nil {
		isLate = *p.IsLate
	} else if st == "late" {
		isLate = true
	}
	latePenalty := 0.0
	if p.LatePenaltyApplied != nil {
		latePenalty = *p.LatePenaltyApplied
	}
	timedOut := p.TimedOut != nil && *p.TimedOut
	exceededSec := 0
	if p.TimeLimitExceededSeconds != nil {
		exceededSec = *p.TimeLimitExceededSeconds
	}

	subSource := derefStr(p.SubmissionSource)
	if subSource == "" {
		subSource = "online"
	}

	attachmentKeys := resolveSubmissionAttachmentKeys(p.AttachmentKey, p.AttachmentKeysJSON)

	return map[string]any{
		"id":                       effectiveID,
		"assignmentId":             p.AssignmentID,
		"studentId":                p.StudentID,
		"studentUserId":            p.StudentID,
		"studentName":              p.StudentName,
		"studentNameEn":            p.StudentNameEn,
		"studentEmail":             p.StudentEmail,
		"content":                  cntStr,
		"attachmentKey":            p.AttachmentKey,
		"attachmentKeys":           attachmentKeys,
		"annotatedAttachmentKey":   p.AnnotatedAttachmentKey,
		"annotationsJson":          p.AnnotationsJSON,
		"answers":                  answers,
		"quizAnswers":              answers,
		"score":                    p.Score,
		"feedback":                 p.Feedback,
		"voiceFeedbackKey":         p.VoiceFeedbackKey,
		"voiceFeedbackMime":        p.VoiceFeedbackMime,
		"voiceFeedbackDurationSec": p.VoiceFeedbackDurationSec,
		"aiSuggestedScore":         p.AISuggestedScore,
		"aiFeedback":               aiFB,
		"rubricScores":             rubScores,
		"autoObjectiveScore":       p.AutoObjectiveScore,
		"autoObjectiveSummary":     autoObjSummary,
		"questionScores":           questionScores,
		"status":                   st,
		"isLate":                   isLate,
		"latePenaltyApplied":       latePenalty,
		"timedOut":                 timedOut,
		"timeLimitExceededSeconds": exceededSec,
		"timeoutReason":            p.TimeoutReason,
		"submittedAt":              repository.FormatISOPtr(p.SubmittedAt),
		"gradedAt":                 repository.FormatISOPtr(p.GradedAt),
		"returnedAt":               repository.FormatISOPtr(p.ReturnedAt),
		"returnReason":             p.ReturnReason,
		"revisionCount":            rc,
		"startedAt":                repository.FormatISOPtr(p.StartedAt),
		"flaggedQuestionIds":       flagged,
		"gradeReleaseStatus":       NormalizeGradeReleaseStatus(derefStr(p.GradeReleaseStatus)),
		"gradeReleasedAt":          repository.FormatISOPtr(p.GradeReleasedAt),
		"versionCount":             p.VersionCount,
		"submissionSource":         subSource,
		"paperScanBatchId":         p.PaperScanBatchID,
	}
}

func (s *AssignmentService) ListAssignmentSubmissions(ctx context.Context, user *auth.AuthUser, assignmentID string) (map[string]any, error) {
	return s.ListAssignmentSubmissionsPaginated(ctx, user, assignmentID, defaultSubmissionListLimit, 0)
}

func (s *AssignmentService) ListAssignmentSubmissionsPaginated(
	ctx context.Context,
	user *auth.AuthUser,
	assignmentID string,
	limit, offset int,
) (map[string]any, error) {
	rec, err := s.repo.GetAssignmentByID(ctx, assignmentID)
	if err != nil {
		return nil, err
	}
	owns, err := s.classRepo.IsTeacherOfClass(ctx, user, rec.ClassID)
	if err != nil || !owns {
		return nil, apierror.Forbidden("FORBIDDEN", "You do not manage this assignment")
	}

	safeLimit, safeOffset := normalizeSubmissionPagination(limit, offset)

	targetStudentIDs := parseTargetIDsJSON(rec.TargetStudentIDsJSON)
	var (
		rows pgx.Rows
	)
	if len(targetStudentIDs) > 0 {
		rows, err = s.repo.Pool().Query(
			ctx,
			`SELECT u.id, u.display_name, u.display_name_en, u.email,
			        s.id, s.content, s.attachment_key, s.answers_json, s.score, s.feedback,
			        s.ai_suggested_score, s.ai_feedback_json, s.rubric_scores_json,
			        s.auto_objective_score, s.auto_objective_summary_json, s.question_scores_json,
			        s.status, s.submitted_at, s.graded_at, s.returned_at, s.return_reason,
			        s.revision_count, s.started_at, s.flagged_question_ids_json,
			        s.is_late, s.late_penalty_applied,
			        s.timed_out, s.time_limit_exceeded_seconds, s.timeout_reason,
			        COALESCE(s.grade_release_status, 'released'), s.grade_released_at,
			        COALESCE((SELECT COUNT(*)::int FROM submission_versions sv WHERE sv.submission_id = s.id), 0),
			        COALESCE(s.submission_source, 'online'), s.paper_scan_batch_id,
			        s.voice_feedback_key, s.voice_feedback_mime, s.voice_feedback_duration_sec,
			        COALESCE(s.attachment_keys_json, '[]'), s.annotated_attachment_key, s.annotations_json
			 FROM class_enrollments ce
			 JOIN users u ON u.id = ce.student_user_id
			 LEFT JOIN submissions s ON s.assignment_id = $1 AND s.student_user_id = u.id
			 WHERE ce.class_id = $2 AND ce.student_user_id = ANY($5)
			 ORDER BY u.display_name ASC, u.id ASC
			 LIMIT $3 OFFSET $4`,
			assignmentID, rec.ClassID, safeLimit, safeOffset, targetStudentIDs,
		)
	} else {
		rows, err = s.repo.Pool().Query(
			ctx,
			`SELECT u.id, u.display_name, u.display_name_en, u.email,
			        s.id, s.content, s.attachment_key, s.answers_json, s.score, s.feedback,
			        s.ai_suggested_score, s.ai_feedback_json, s.rubric_scores_json,
			        s.auto_objective_score, s.auto_objective_summary_json, s.question_scores_json,
			        s.status, s.submitted_at, s.graded_at, s.returned_at, s.return_reason,
			        s.revision_count, s.started_at, s.flagged_question_ids_json,
			        s.is_late, s.late_penalty_applied,
			        s.timed_out, s.time_limit_exceeded_seconds, s.timeout_reason,
			        COALESCE(s.grade_release_status, 'released'), s.grade_released_at,
			        COALESCE((SELECT COUNT(*)::int FROM submission_versions sv WHERE sv.submission_id = s.id), 0),
			        COALESCE(s.submission_source, 'online'), s.paper_scan_batch_id,
			        s.voice_feedback_key, s.voice_feedback_mime, s.voice_feedback_duration_sec,
			        COALESCE(s.attachment_keys_json, '[]'), s.annotated_attachment_key, s.annotations_json
			 FROM class_enrollments ce
			 JOIN users u ON u.id = ce.student_user_id
			 LEFT JOIN submissions s ON s.assignment_id = $1 AND s.student_user_id = u.id
			 WHERE ce.class_id = $2
			 ORDER BY u.display_name ASC, u.id ASC
			 LIMIT $3 OFFSET $4`,
			assignmentID, rec.ClassID, safeLimit, safeOffset,
		)
	}
	if err != nil {
		return nil, apierror.Internal("Failed to list submissions")
	}
	defer rows.Close()

	subs := make([]map[string]any, 0)
	draftGradedCount := 0
	releasedGradedCount := 0
	for rows.Next() {
		p := assignmentSubmissionRowParams{AssignmentID: assignmentID}
		if rows.Scan(
			&p.StudentID, &p.StudentName, &p.StudentNameEn, &p.StudentEmail,
			&p.SubmissionID, &p.Content, &p.AttachmentKey, &p.AnswersJSON, &p.Score, &p.Feedback,
			&p.AISuggestedScore, &p.AIFeedbackJSON, &p.RubricScoresJSON,
			&p.AutoObjectiveScore, &p.AutoObjSummaryJSON, &p.QuestionScoresJSON,
			&p.Status, &p.SubmittedAt, &p.GradedAt, &p.ReturnedAt, &p.ReturnReason,
			&p.RevisionCount, &p.StartedAt, &p.FlaggedJSON,
			&p.IsLate, &p.LatePenaltyApplied,
			&p.TimedOut, &p.TimeLimitExceededSeconds, &p.TimeoutReason,
			&p.GradeReleaseStatus, &p.GradeReleasedAt, &p.VersionCount,
			&p.SubmissionSource, &p.PaperScanBatchID,
			&p.VoiceFeedbackKey, &p.VoiceFeedbackMime, &p.VoiceFeedbackDurationSec,
			&p.AttachmentKeysJSON, &p.AnnotatedAttachmentKey, &p.AnnotationsJSON,
		) != nil {
			continue
		}
		if p.Status != nil && *p.Status == "graded" {
			if IsSubmissionGradeReleased(derefStr(p.GradeReleaseStatus)) {
				releasedGradedCount++
			} else {
				draftGradedCount++
			}
		}
		subs = append(subs, buildAssignmentSubmissionItem(p))
	}

	asgPayload := s.formatAssignmentForUser(*rec, user, "")
	asgPayload["draftGradedCount"] = draftGradedCount
	asgPayload["releasedGradedCount"] = releasedGradedCount

	return map[string]any{
		"assignment":          asgPayload,
		"submissions":         subs,
		"draftGradedCount":    draftGradedCount,
		"releasedGradedCount": releasedGradedCount,
	}, nil
}

func validateStartAttemptPolicy(rec repository.AssignmentRecord, now time.Time) error {
	if rec.Status == "closed" {
		return apierror.BadRequest("ASSIGNMENT_CLOSED", "This assignment is closed")
	}
	if rec.Status == "draft" || (rec.PublishAt != nil && rec.PublishAt.After(now)) {
		return apierror.Forbidden("FORBIDDEN", "This assignment is not yet published")
	}
	if _, lateErr := evaluateLateSubmissionPolicy(rec, now); lateErr != nil {
		return lateErr
	}
	return nil
}

func validateUnsubmitPolicy(rec repository.AssignmentRecord, submissionStatus string, startedAt *time.Time, now time.Time) error {
	if rec.Status == "closed" {
		return apierror.BadRequest("ASSIGNMENT_CLOSED", "Cannot unsubmit a closed assignment")
	}
	if submissionStatus == "graded" {
		return apierror.Conflict("ALREADY_GRADED", "Graded submissions cannot be unsubmitted")
	}
	if _, lateErr := evaluateLateSubmissionPolicy(rec, now); lateErr != nil {
		return lateErr
	}
	if rec.TimeLimitMinutes != nil && *rec.TimeLimitMinutes > 0 && startedAt != nil {
		expiresAt := startedAt.Add(time.Duration(*rec.TimeLimitMinutes) * time.Minute)
		if !now.Before(expiresAt) {
			return apierror.BadRequest("TIMED_QUIZ_EXPIRED", "Cannot unsubmit a timed quiz after its time limit has expired")
		}
	}
	return nil
}

func (s *AssignmentService) StartAssignmentAttempt(ctx context.Context, student *auth.AuthUser, assignmentID string) (map[string]any, error) {
	rec, err := s.repo.GetAssignmentByID(ctx, assignmentID)
	if err != nil {
		return nil, err
	}
	ok, err := s.classRepo.CanReadClass(ctx, student, rec.ClassID)
	if err != nil || !ok {
		return nil, apierror.Forbidden("FORBIDDEN", "You are not enrolled in this class")
	}
	if !isAssignmentVisibleToStudent(rec.TargetStudentIDsJSON, student.ID) {
		return nil, apierror.Forbidden("FORBIDDEN", "This assignment is not assigned to you")
	}

	now := time.Now().UTC()
	effDue := s.resolveStudentEffectiveDueDate(ctx, *rec, student.ID)
	if err := validateStartAttemptPolicyWithDue(*rec, effDue, now); err != nil {
		return nil, err
	}
	var (
		subID              string
		startedAt          time.Time
		status             string
		gradeReleaseStatus string
		isLate             bool
		flaggedJSON        *string
	)
	err = s.repo.Pool().QueryRow(
		ctx,
		`INSERT INTO submissions (id, assignment_id, student_user_id, content, status, started_at)
		 VALUES ($1, $2, $3, '', 'pending', $4)
		 ON CONFLICT (assignment_id, student_user_id) DO UPDATE SET
		   started_at = COALESCE(submissions.started_at, EXCLUDED.started_at)
		 RETURNING id, COALESCE(started_at, $4), status, COALESCE(grade_release_status, 'released'), COALESCE(is_late, FALSE), flagged_question_ids_json`,
		auth.NewID("sub", 10), assignmentID, student.ID, now,
	).Scan(&subID, &startedAt, &status, &gradeReleaseStatus, &isLate, &flaggedJSON)
	if err != nil {
		return nil, apierror.Internal("Failed to start assignment attempt")
	}

	flagged := make([]string, 0)
	if flaggedJSON != nil && *flaggedJSON != "" {
		_ = json.Unmarshal([]byte(*flaggedJSON), &flagged)
		if flagged == nil {
			flagged = make([]string, 0)
		}
	}

	var expiresAt *string
	if rec.TimeLimitMinutes != nil && *rec.TimeLimitMinutes > 0 {
		exp := repository.FormatISO(startedAt.Add(time.Duration(*rec.TimeLimitMinutes) * time.Minute))
		expiresAt = &exp
	}
	effectiveStatus, _ := EffectiveStatusForStudentOrParent(status, gradeReleaseStatus, isLate)
	unlockedPayload := s.formatAssignmentForUserAt(*rec, student, effectiveStatus, &startedAt, now)
	return map[string]any{
		"submissionId":       subID,
		"assignmentId":       assignmentID,
		"startedAt":          repository.FormatISO(startedAt),
		"deadlineAt":         expiresAt,
		"expiresAt":          expiresAt,
		"serverNow":          repository.FormatISO(now),
		"timeLimitMinutes":   rec.TimeLimitMinutes,
		"flaggedQuestionIds": flagged,
		"status":             status,
		"questions":          unlockedPayload["questions"],
		"questionCount":      unlockedPayload["questionCount"],
		"questionsLocked":    unlockedPayload["questionsLocked"],
	}, nil
}

// ResolveSubmissionAnswers merges quizAnswers (preferred) and legacy answers (fallback),
// returning normalized answer objects and a questionId -> answer lookup map.
// Returns an error if a non-empty answer payload contains unrecognized/malformed entries without questionId.
func ResolveSubmissionAnswers(quizAnswers, answers []map[string]any) ([]map[string]any, map[string]string, error) {
	raw := quizAnswers
	if len(raw) == 0 && len(answers) > 0 {
		raw = answers
	}
	ansByQID := make(map[string]string, len(raw))
	normalized := make([]map[string]any, 0, len(raw))
	for _, item := range raw {
		if item == nil {
			continue
		}
		qidRaw, hasQID := item["questionId"]
		qid, ok := qidRaw.(string)
		qid = strings.TrimSpace(qid)
		if !hasQID || !ok || qid == "" {
			return nil, nil, apierror.BadRequest("VALIDATION_ERROR", "Each quiz answer item must include a non-empty string questionId")
		}
		var ansStr string
		if rawAns, exists := item["answer"]; exists && rawAns != nil {
			switch v := rawAns.(type) {
			case string:
				ansStr = v
			case float64, bool:
				ansStr = fmt.Sprintf("%v", v)
			default:
				return nil, nil, apierror.BadRequest("VALIDATION_ERROR", "Quiz answer value must be a string")
			}
		}
		ansByQID[qid] = ansStr
		normalized = append(normalized, map[string]any{
			"questionId": qid,
			"answer":     ansStr,
		})
	}
	return normalized, ansByQID, nil
}

type SubmitAssignmentInput struct {
	Content            string           `json:"content"`
	AttachmentKey      *string          `json:"attachmentKey"`
	AttachmentKeys     []string         `json:"attachmentKeys"`
	Answers            []map[string]any `json:"answers"`
	QuizAnswers        []map[string]any `json:"quizAnswers"`
	FlaggedQuestionIDs []string         `json:"flaggedQuestionIds"`
}

func (s *AssignmentService) SubmitAssignment(ctx context.Context, student *auth.AuthUser, assignmentID string, in SubmitAssignmentInput) (map[string]any, error) {
	rec, err := s.repo.GetAssignmentByID(ctx, assignmentID)
	if err != nil {
		return nil, err
	}
	ok, err := s.classRepo.CanReadClass(ctx, student, rec.ClassID)
	if err != nil || !ok {
		return nil, apierror.Forbidden("FORBIDDEN", "You are not enrolled in this class")
	}
	if rec.Status == "closed" {
		return nil, apierror.BadRequest("ASSIGNMENT_CLOSED", "This assignment is closed")
	}
	if rec.Status == "draft" || (rec.PublishAt != nil && rec.PublishAt.After(time.Now().UTC())) {
		return nil, apierror.Forbidden("FORBIDDEN", "This assignment is not yet published")
	}
	if !isAssignmentVisibleToStudent(rec.TargetStudentIDsJSON, student.ID) {
		return nil, apierror.Forbidden("FORBIDDEN", "This assignment is not assigned to you")
	}

	now := time.Now().UTC()
	effDue := s.resolveStudentEffectiveDueDate(ctx, *rec, student.ID)
	isLate, lateErr := evaluateLateSubmissionPolicyForStudent(*rec, effDue, now)
	if lateErr != nil {
		return nil, lateErr
	}

	var existingSubID string
	var existingStatus string
	var existingRev int
	var existingAutoSummaryJSON *string
	var existingStartedAt *time.Time
	_ = s.repo.Pool().QueryRow(
		ctx,
		`SELECT id, status, revision_count, auto_objective_summary_json, started_at FROM submissions WHERE assignment_id = $1 AND student_user_id = $2 LIMIT 1`,
		assignmentID, student.ID,
	).Scan(&existingSubID, &existingStatus, &existingRev, &existingAutoSummaryJSON, &existingStartedAt)
	if existingStatus == "graded" {
		return nil, apierror.Conflict("ALREADY_GRADED", "Graded submissions cannot be modified unless returned by the teacher")
	}

	// Server-side UTC time-limit enforcement (prevents local clock tampering).
	timeLimitEval, timeLimitErr := EvaluateTimeLimitPolicy(*rec, existingStartedAt, now)
	if timeLimitErr != nil {
		return nil, timeLimitErr
	}
	if timeLimitEval.TimedOut {
		isLate = true
	}

	validatedAttachmentKeys, validatedAttachmentKey, err := s.validateSubmissionAttachmentKeys(
		ctx,
		student,
		existingSubID,
		in.AttachmentKey,
		in.AttachmentKeys,
	)
	if err != nil {
		return nil, err
	}

	// Parse assignment questions for objective auto-grading
	var questions []AssignmentQuestion
	_ = json.Unmarshal([]byte(rec.QuestionsJSON), &questions)

	rawAnswers, ansByQID, err := ResolveSubmissionAnswers(in.QuizAnswers, in.Answers)
	if err != nil {
		return nil, err
	}

	objectiveQuestionCount := 0
	for _, q := range questions {
		if IsObjectiveAssignmentQuestion(q) {
			objectiveQuestionCount++
		}
	}
	trimmedContent := strings.TrimSpace(in.Content)
	hasAttachment := len(validatedAttachmentKeys) > 0
	if objectiveQuestionCount > 0 && trimmedContent == "" && !hasAttachment && len(ansByQID) == 0 {
		slog.WarnContext(
			ctx,
			"student submitted objective assignment with empty payload",
			"assignmentId", assignmentID,
			"studentUserId", student.ID,
			"objectiveQuestionCount", objectiveQuestionCount,
		)
	}

	// Evaluate objective questions (retaining objective scores even for mixed assignments)
	evalRes := EvaluateObjectiveQuestionsWithPolicy(questions, ansByQID, rec.MaxScore, rec.MultiSelectScoring)

	nextStatus := "submitted"
	if isLate {
		nextStatus = "late"
	}
	var score *float64
	var gradedAt *time.Time
	var feedback *string
	latePenaltyApplied := 0.0
	gradeReleasePolicy := NormalizeGradeReleasePolicy(rec.GradeReleasePolicy)
	nextGradeReleaseStatus := GradeReleaseStatusReleased
	var nextGradeReleasedAt *time.Time
	if evalRes.ShouldAutoFinalize {
		if evalRes.FinalAutoScore != nil {
			adjusted, penalty := computeLatePenaltyForStudent(*evalRes.FinalAutoScore, *rec, isLate, effDue)
			score = &adjusted
			latePenaltyApplied = penalty
		} else {
			score = evalRes.FinalAutoScore
		}
		gradedAt = &now
		nextStatus = "graded"
		feedback = evalRes.FinalAutoFeedback
		if gradeReleasePolicy == GradeReleasePolicyManual {
			nextGradeReleaseStatus = GradeReleaseStatusDraft
			nextGradeReleasedAt = nil
		} else {
			nextGradeReleaseStatus = GradeReleaseStatusReleased
			nextGradeReleasedAt = &now
		}
	}

	shouldRecordBKT := evalRes.HasObjective && evalRes.AutoSummary != nil && ShouldRecordQuizBKT(existingStatus, existingAutoSummaryJSON) &&
		!(nextStatus == "graded" && nextGradeReleaseStatus == GradeReleaseStatusDraft)
	if evalRes.AutoSummary != nil && (shouldRecordBKT || !ShouldRecordQuizBKT(existingStatus, existingAutoSummaryJSON)) {
		evalRes.AutoSummary.BKTRecorded = true
	}

	var autoSummaryJSON *string
	if evalRes.AutoSummary != nil {
		if b, err := json.Marshal(evalRes.AutoSummary); err == nil {
			s := string(b)
			autoSummaryJSON = &s
		}
	}
	var qScoresJSON *string
	if len(evalRes.QuestionScores) > 0 {
		if b, err := json.Marshal(evalRes.QuestionScores); err == nil {
			s := string(b)
			qScoresJSON = &s
		}
	}

	ansJSON, _ := json.Marshal(rawAnswers)
	if string(ansJSON) == "null" {
		ansJSON = []byte("[]")
	}
	flagJSON, _ := json.Marshal(in.FlaggedQuestionIDs)
	if string(flagJSON) == "null" {
		flagJSON = []byte("[]")
	}

	var timeoutReasonPtr *string
	if timeLimitEval.TimeoutReason != "" {
		r := timeLimitEval.TimeoutReason
		timeoutReasonPtr = &r
	}

	var subID string
	if err := repository.WithTxInternal(
		ctx,
		s.repo.Pool(),
		"开启提交作业事务失败",
		"提交作业事务失败",
		func(tx pgx.Tx) error {
			// 若已有历史提交且非退回态（退回时 ReturnSubmission 已归档快照），在覆写当前提交行前自动归档不可变快照
			if existingSubID != "" && existingStatus != "pending" && existingStatus != "returned" {
				if _, archErr := archiveSubmissionVersionTx(ctx, tx, existingSubID, "resubmit", student.ID, nil, nil); archErr != nil {
					return apierror.Internal("归档历史提交版本失败")
				}
			}
			subAttachKeysJSON := "[]"
			if len(validatedAttachmentKeys) > 0 {
				if rawKeys, mErr := json.Marshal(validatedAttachmentKeys); mErr == nil {
					subAttachKeysJSON = string(rawKeys)
				}
			}
			return tx.QueryRow(
				ctx,
				`INSERT INTO submissions (
				   id, assignment_id, student_user_id, content, attachment_key, attachment_keys_json, answers_json,
				   flagged_question_ids_json, score, feedback,
				   auto_objective_score, auto_objective_summary_json, question_scores_json,
				   status, is_late, late_penalty_applied,
				   timed_out, time_limit_exceeded_seconds, timeout_reason,
				   draft_answers_json, draft_updated_at,
				   submitted_at, graded_at,
				   grade_release_status, grade_released_at, grade_released_by
				 ) VALUES ($1, $2, $3, $4, $5, $23, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, NULL, NULL, $19, $20, $21, $22, NULL)
				 ON CONFLICT (assignment_id, student_user_id) DO UPDATE SET
				   content = EXCLUDED.content,
				   attachment_key = EXCLUDED.attachment_key,
				   attachment_keys_json = EXCLUDED.attachment_keys_json,
				   annotated_attachment_key = NULL,
				   annotations_json = NULL,
				   answers_json = EXCLUDED.answers_json,
				   flagged_question_ids_json = EXCLUDED.flagged_question_ids_json,
				   score = EXCLUDED.score,
				   feedback = EXCLUDED.feedback,
				   auto_objective_score = EXCLUDED.auto_objective_score,
				   auto_objective_summary_json = EXCLUDED.auto_objective_summary_json,
				   question_scores_json = EXCLUDED.question_scores_json,
				   status = EXCLUDED.status,
				   is_late = EXCLUDED.is_late,
				   late_penalty_applied = EXCLUDED.late_penalty_applied,
				   timed_out = EXCLUDED.timed_out,
				   time_limit_exceeded_seconds = EXCLUDED.time_limit_exceeded_seconds,
				   timeout_reason = EXCLUDED.timeout_reason,
				   draft_answers_json = NULL,
				   draft_updated_at = NULL,
				   submitted_at = EXCLUDED.submitted_at,
				   graded_at = EXCLUDED.graded_at,
				   grade_release_status = EXCLUDED.grade_release_status,
				   grade_released_at = EXCLUDED.grade_released_at,
				   grade_released_by = NULL
				 RETURNING id`,
				auth.NewID("sub", 10), assignmentID, student.ID, strings.TrimSpace(in.Content),
				validatedAttachmentKey, string(ansJSON), string(flagJSON), score, feedback,
				evalRes.AutoObjectiveScore, autoSummaryJSON, qScoresJSON,
				nextStatus, isLate, latePenaltyApplied,
				timeLimitEval.TimedOut, timeLimitEval.ExceededSeconds, timeoutReasonPtr,
				now, gradedAt, nextGradeReleaseStatus, nextGradeReleasedAt, subAttachKeysJSON,
			).Scan(&subID)
		},
	); err != nil {
		return nil, err
	}

	// Resolve course subject once if needed for BKT write-back or mistake auto-ingest.
	var courseSubject string
	if (shouldRecordBKT && evalRes.AutoSummary != nil && evalRes.AutoSummary.Possible > 0) ||
		(evalRes.HasObjective && s.mistakeIngestor != nil) {
		if strings.TrimSpace(rec.CourseID) != "" {
			_ = s.repo.Pool().QueryRow(
				ctx,
				`SELECT COALESCE(NULLIF(name_zh, ''), name_en, '') FROM subjects_courses WHERE id = $1 LIMIT 1`,
				rec.CourseID,
			).Scan(&courseSubject)
		}
	}

	// Idempotent, non-blocking BKT mastery write-back for auto-graded objective questions
	if shouldRecordBKT && evalRes.AutoSummary != nil && evalRes.AutoSummary.Possible > 0 {
		passed := (evalRes.AutoSummary.Earned / evalRes.AutoSummary.Possible) >= 0.7
		kps := ExtractKnowledgePointsFromJSON(rec.KnowledgePtsJSON)
		if len(kps) == 0 && strings.TrimSpace(rec.TitleZh) != "" {
			kps = []string{strings.TrimSpace(rec.TitleZh)}
		}
		obs := make([]KnowledgeObservationInput, 0, max(len(kps), 1))
		for _, kp := range kps {
			obs = append(obs, KnowledgeObservationInput{
				StudentID:          student.ID,
				SchoolID:           student.SchoolID,
				KnowledgePointName: kp,
				Subject:            courseSubject,
				TextbookID:         derefStr(rec.TextbookID),
				ChapterID:          derefStr(rec.ChapterID),
				Source:             "quiz_auto_grade",
				IsCorrect:          passed,
			})
		}
		if len(obs) == 0 && rec.ChapterID != nil && strings.TrimSpace(*rec.ChapterID) != "" {
			obs = append(obs, KnowledgeObservationInput{
				StudentID:  student.ID,
				SchoolID:   student.SchoolID,
				Subject:    courseSubject,
				TextbookID: derefStr(rec.TextbookID),
				ChapterID:  derefStr(rec.ChapterID),
				Source:     "quiz_auto_grade",
				IsCorrect:  passed,
			})
		}
		RecordKnowledgeObservationsBestEffort(ctx, s.repo.Pool(), obs, "quiz_auto_grade")
	}

	// Idempotent, non-blocking mistake auto-ingest for wrong objective questions.
	if evalRes.HasObjective && s.mistakeIngestor != nil && !(nextStatus == "graded" && nextGradeReleaseStatus == GradeReleaseStatusDraft) {
		wrongItems := make([]AutoIngestMistakeItem, 0)
		kp := resolveSubmissionKnowledgePoint("", rec.KnowledgePtsJSON, rec.TitleZh)
		classID := rec.ClassID
		courseID := rec.CourseID
		asgID := assignmentID
		submissionID := subID
		for _, q := range questions {
			if !IsObjectiveAssignmentQuestion(q) {
				continue
			}
			sAns := ansByQID[q.ID]
			if GradeObjectiveAssignmentQuestion(sAns, q) {
				continue
			}
			wrongItems = append(wrongItems, AutoIngestMistakeItem{
				ClassID:        &classID,
				CourseID:       &courseID,
				AssignmentID:   &asgID,
				SubmissionID:   &submissionID,
				TextbookID:     rec.TextbookID,
				ChapterID:      rec.ChapterID,
				SourceType:     "submission",
				Subject:        courseSubject,
				KnowledgePoint: kp,
				QuestionText:   q.Prompt,
				StudentAnswer:  sAns,
				CorrectAnswer:  q.AnswerKey,
				ErrorReason:    "客观题自动批改答错",
				Difficulty:     "medium",
			})
		}
		if len(wrongItems) > 0 {
			AutoIngestMistakesBestEffort(ctx, s.mistakeIngestor, AutoIngestMistakesInput{
				StudentUserID: student.ID,
				SchoolID:      student.SchoolID,
				Items:         wrongItems,
			}, "submit_assignment")
		}
	}

	flaggedOut := in.FlaggedQuestionIDs
	if flaggedOut == nil {
		flaggedOut = make([]string, 0)
	}
	answersReleased := CanRevealAnswersForStudent(*rec, nextStatus, now)
	respStatus, gradePendingRelease := EffectiveStatusForStudentOrParent(nextStatus, nextGradeReleaseStatus, isLate)
	var responseScore any = score
	var responseFeedback any = feedback
	var responseGradedAt any = repository.FormatISOPtr(gradedAt)
	var responseAutoObjectiveScore any = evalRes.AutoObjectiveScore
	var responseAutoSummary any = evalRes.AutoSummary
	var responseQuestionScores any = evalRes.QuestionScores
	if gradePendingRelease {
		responseScore = nil
		responseFeedback = nil
		responseGradedAt = nil
		responseAutoObjectiveScore = nil
		responseAutoSummary = nil
		responseQuestionScores = nil
		answersReleased = false
	} else if !answersReleased {
		responseAutoSummary = nil
		responseQuestionScores = nil
	}
	return map[string]any{
		"id":                       subID,
		"assignmentId":             assignmentID,
		"studentId":                student.ID,
		"studentUserId":            student.ID,
		"content":                  trimmedContent,
		"attachmentKey":            validatedAttachmentKey,
		"attachmentKeys":           validatedAttachmentKeys,
		"answers":                  rawAnswers,
		"quizAnswers":              rawAnswers,
		"flaggedQuestionIds":       flaggedOut,
		"score":                    responseScore,
		"feedback":                 responseFeedback,
		"autoObjectiveScore":       responseAutoObjectiveScore,
		"autoObjectiveSummary":     responseAutoSummary,
		"questionScores":           responseQuestionScores,
		"answersReleased":          answersReleased,
		"status":                   respStatus,
		"gradeReleaseStatus":       nextGradeReleaseStatus,
		"gradePendingRelease":      gradePendingRelease,
		"isLate":                   isLate,
		"latePenaltyApplied":       latePenaltyApplied,
		"timedOut":                 timeLimitEval.TimedOut,
		"timeLimitExceededSeconds": timeLimitEval.ExceededSeconds,
		"timeoutReason":            timeoutReasonPtr,
		"submittedAt":              repository.FormatISO(now),
		"gradedAt":                 responseGradedAt,
		"revisionCount":            existingRev,
	}, nil
}

func (s *AssignmentService) UnsubmitAssignment(ctx context.Context, student *auth.AuthUser, assignmentID string) (map[string]any, error) {
	rec, err := s.repo.GetAssignmentByID(ctx, assignmentID)
	if err != nil {
		return nil, err
	}
	if !isAssignmentVisibleToStudent(rec.TargetStudentIDsJSON, student.ID) {
		return nil, apierror.Forbidden("FORBIDDEN", "This assignment is not assigned to you")
	}
	if rec.Status == "closed" {
		return nil, apierror.BadRequest("ASSIGNMENT_CLOSED", "Cannot unsubmit a closed assignment")
	}
	var (
		subID     string
		status    string
		startedAt *time.Time
	)
	err = s.repo.Pool().QueryRow(
		ctx,
		`SELECT id, status, started_at FROM submissions WHERE assignment_id = $1 AND student_user_id = $2 LIMIT 1`,
		assignmentID, student.ID,
	).Scan(&subID, &status, &startedAt)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, apierror.NotFound("NOT_FOUND", "Submission not found")
		}
		return nil, apierror.Internal("Failed to load submission")
	}
	now := time.Now().UTC()
	effDue := s.resolveStudentEffectiveDueDate(ctx, *rec, student.ID)
	if err := validateUnsubmitPolicyWithDue(*rec, effDue, status, startedAt, now); err != nil {
		return nil, err
	}
	_, err = s.repo.Pool().Exec(
		ctx,
		`UPDATE submissions SET status = 'pending', submitted_at = NULL WHERE id = $1`,
		subID,
	)
	if err != nil {
		return nil, apierror.Internal("Failed to unsubmit assignment")
	}
	return map[string]any{"id": subID, "assignmentId": assignmentID, "status": "pending"}, nil
}

const MaxVoiceFeedbackDurationSec = 180

type GradeSubmissionInput struct {
	Score                    *float64            `json:"score"`
	Feedback                 *string             `json:"feedback"`
	VoiceFeedbackKey         *string             `json:"voiceFeedbackKey"`
	VoiceFeedbackMime        *string             `json:"voiceFeedbackMime"`
	VoiceFeedbackDurationSec *int                `json:"voiceFeedbackDurationSec"`
	ClearVoiceFeedback       bool                `json:"clearVoiceFeedback"`
	AnnotatedAttachmentKey   *string             `json:"annotatedAttachmentKey"`
	AnnotationsJSON          *string             `json:"annotationsJson"`
	ClearAnnotation          bool                `json:"clearAnnotation"`
	SaveAnnotationOnly       bool                `json:"saveAnnotationOnly"`
	WrongQuestionIDs         []string            `json:"wrongQuestionIds"`
	RubricScores             []map[string]any    `json:"rubricScores"`
	QuestionScores           []QuestionScoreItem `json:"questionScores"`
}

func (s *AssignmentService) GradeSubmission(ctx context.Context, teacher *auth.AuthUser, submissionID string, in GradeSubmissionInput) (map[string]any, error) {
	var (
		assignmentID, studentID, classID, courseID, titleZh, questionsJSON, knowledgePtsJSON string
		studentSchoolID, courseSubject, subContent, subAnswersJSON, submissionSource         string
		maxScore, revisionCount                                                              int
		textbookID, chapterID                                                                *string
		prevScore                                                                            *float64
		prevFeedback                                                                         *string
		prevVoiceKey                                                                         *string
		prevVoiceMime                                                                        *string
		prevVoiceDuration                                                                    *int
		prevAnnotatedKey                                                                     *string
		prevAnnotationsJSON                                                                  *string
		prevAIFeedbackJSON                                                                   *string
		prevRubricJSON                                                                       *string
		prevQuestionScoresJSON                                                               *string
		prevStatus                                                                           string
		gradeReleasePolicy                                                                   string
		prevGradeReleaseStatus                                                               string
	)
	err := s.repo.Pool().QueryRow(
		ctx,
		`SELECT s.assignment_id, s.student_user_id, u.school_id, a.class_id, a.course_id, a.title_zh, a.max_score,
		        a.questions_json, COALESCE(a.knowledge_points_json, '[]'), a.textbook_id, a.chapter_id,
		        COALESCE(NULLIF(sc.name_zh, ''), sc.name_en, ''),
		        COALESCE(s.content, ''), COALESCE(s.answers_json, '[]'),
		        COALESCE(s.submission_source, 'online'),
		        COALESCE(s.revision_count, 0),
		        s.score, s.feedback, s.voice_feedback_key, s.voice_feedback_mime, s.voice_feedback_duration_sec,
		        s.annotated_attachment_key, s.annotations_json,
		        s.ai_feedback_json, s.rubric_scores_json, s.question_scores_json, s.status,
		        COALESCE(a.grade_release_policy, 'immediate'), COALESCE(s.grade_release_status, 'released')
		 FROM submissions s
		 JOIN assignments a ON a.id = s.assignment_id
		 JOIN users u ON u.id = s.student_user_id
		 LEFT JOIN subjects_courses sc ON sc.id = a.course_id
		 WHERE s.id = $1 AND a.deleted_at IS NULL LIMIT 1`,
		submissionID,
	).Scan(
		&assignmentID, &studentID, &studentSchoolID, &classID, &courseID, &titleZh, &maxScore,
		&questionsJSON, &knowledgePtsJSON, &textbookID, &chapterID,
		&courseSubject, &subContent, &subAnswersJSON, &submissionSource, &revisionCount,
		&prevScore, &prevFeedback, &prevVoiceKey, &prevVoiceMime, &prevVoiceDuration,
		&prevAnnotatedKey, &prevAnnotationsJSON,
		&prevAIFeedbackJSON, &prevRubricJSON, &prevQuestionScoresJSON, &prevStatus,
		&gradeReleasePolicy, &prevGradeReleaseStatus,
	)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, apierror.NotFound("NOT_FOUND", "Submission not found")
		}
		return nil, apierror.Internal("Failed to load submission")
	}
	owns, err := s.classRepo.IsTeacherOfClass(ctx, teacher, classID)
	if err != nil || !owns {
		return nil, apierror.Forbidden("FORBIDDEN", "You do not manage this class")
	}

	nextAnnotatedKey := prevAnnotatedKey
	nextAnnotationsJSON := prevAnnotationsJSON
	if in.ClearAnnotation {
		nextAnnotatedKey = nil
		nextAnnotationsJSON = nil
	} else {
		if in.AnnotatedAttachmentKey != nil {
			trimmedAnnKey := strings.TrimSpace(*in.AnnotatedAttachmentKey)
			if trimmedAnnKey == "" {
				nextAnnotatedKey = nil
			} else {
				validatedAnnKey, valAnnErr := validateAttachmentKeyForWrite(ctx, trimmedAnnKey, attachmentWritePolicy{
					User:              teacher,
					AllowedCategories: []storage.Category{storage.CategoryHomework},
					EntityType:        repository.AttachmentEntitySubmission,
					EntityID:          submissionID,
					ExistingKeys:      nonEmptyStringSlice(prevAnnotatedKey),
					Finder:            s.attachmentBindingFinder(),
				})
				if valAnnErr != nil {
					return nil, valAnnErr
				}
				nextAnnotatedKey = &validatedAnnKey
			}
		}
		if in.AnnotationsJSON != nil {
			validatedAnnJSON, valJSONErr := validateAnnotationsJSON(*in.AnnotationsJSON)
			if valJSONErr != nil {
				return nil, valJSONErr
			}
			if validatedAnnJSON == "" {
				nextAnnotationsJSON = nil
			} else {
				nextAnnotationsJSON = &validatedAnnJSON
			}
		}
	}

	// Allow teacher to save red-pen photo annotations independently before finalizing/publishing total score.
	if in.SaveAnnotationOnly {
		if _, err := s.repo.Pool().Exec(
			ctx,
			`UPDATE submissions
			 SET annotated_attachment_key = $1,
			     annotations_json = $2
			 WHERE id = $3`,
			nextAnnotatedKey, nextAnnotationsJSON, submissionID,
		); err != nil {
			return nil, apierror.Internal("Failed to save submission photo annotations")
		}
		return map[string]any{
			"id":                     submissionID,
			"assignmentId":           assignmentID,
			"studentId":              studentID,
			"studentUserId":          studentID,
			"annotatedAttachmentKey": nextAnnotatedKey,
			"annotationsJson":        nextAnnotationsJSON,
			"status":                 prevStatus,
			"gradeReleaseStatus":     NormalizeGradeReleaseStatus(prevGradeReleaseStatus),
		}, nil
	}

	var questions []AssignmentQuestion
	_ = json.Unmarshal([]byte(questionsJSON), &questions)

	finalScore, normQScores, valErr := ValidateAndSummarizeQuestionScores(in.QuestionScores, questions, in.Score, maxScore)
	if valErr != nil {
		return nil, apierror.BadRequest("VALIDATION_ERROR", valErr.Error())
	}

	var rubJSON *string
	if in.RubricScores != nil {
		b, _ := json.Marshal(in.RubricScores)
		str := string(b)
		rubJSON = &str
	}
	var qScoresJSON *string
	if in.QuestionScores != nil {
		b, _ := json.Marshal(normQScores)
		str := string(b)
		qScoresJSON = &str
	}
	var fbPtr *string
	fbText := ""
	if in.Feedback != nil {
		trimmed := strings.TrimSpace(*in.Feedback)
		fbPtr = &trimmed
		fbText = trimmed
	}

	nextVoiceKey := prevVoiceKey
	nextVoiceMime := prevVoiceMime
	nextVoiceDuration := prevVoiceDuration
	if in.ClearVoiceFeedback {
		nextVoiceKey = nil
		nextVoiceMime = nil
		nextVoiceDuration = nil
	} else if in.VoiceFeedbackKey != nil {
		trimmedKey := strings.TrimSpace(*in.VoiceFeedbackKey)
		if trimmedKey == "" {
			nextVoiceKey = nil
			nextVoiceMime = nil
			nextVoiceDuration = nil
		} else {
			validatedKey, valKeyErr := validateAttachmentKeyForWrite(ctx, trimmedKey, attachmentWritePolicy{
				User:              teacher,
				AllowedCategories: []storage.Category{storage.CategoryHomework},
				EntityType:        repository.AttachmentEntitySubmission,
				EntityID:          submissionID,
				ExistingKeys:      nonEmptyStringSlice(prevVoiceKey),
				Finder:            s.attachmentBindingFinder(),
			})
			if valKeyErr != nil {
				return nil, valKeyErr
			}
			nextVoiceKey = &validatedKey
			if in.VoiceFeedbackMime != nil {
				normMime := canonicalizeDeclaredAudioMIME(baseMIME(*in.VoiceFeedbackMime))
				if normMime != "" {
					if _, ok := audioMIMETypes[normMime]; !ok {
						return nil, apierror.BadRequest("UNSUPPORTED_MEDIA_TYPE", "Unsupported voice feedback audio MIME type")
					}
					nextVoiceMime = &normMime
				}
			}
			if in.VoiceFeedbackDurationSec != nil {
				dur := *in.VoiceFeedbackDurationSec
				if dur < 0 || dur > MaxVoiceFeedbackDurationSec {
					return nil, apierror.BadRequest("VALIDATION_ERROR", fmt.Sprintf("Voice feedback duration must be between 0 and %d seconds", MaxVoiceFeedbackDurationSec))
				}
				nextVoiceDuration = &dur
			}
		}
	}

	now := time.Now().UTC()
	nextReleaseStatus := GradeReleaseStatusReleased
	var nextReleasedAt *time.Time = &now
	var nextReleasedBy *string = &teacher.ID
	if NormalizeGradeReleasePolicy(gradeReleasePolicy) == GradeReleasePolicyManual {
		// 手动统一放分模式下，保存单份批改仅写入草稿分与草稿评语（除非该份提交此前已单独放分）
		if prevStatus != "graded" || NormalizeGradeReleaseStatus(prevGradeReleaseStatus) == GradeReleaseStatusDraft {
			nextReleaseStatus = GradeReleaseStatusDraft
			nextReleasedAt = nil
			nextReleasedBy = nil
		}
	}

	voiceChanged := nextVoiceKey != nil && (prevVoiceKey == nil || strings.TrimSpace(*prevVoiceKey) != strings.TrimSpace(*nextVoiceKey))
	voiceCleared := nextVoiceKey == nil && prevVoiceKey != nil
	resetVoiceTranscript := voiceChanged || voiceCleared

	if err := repository.WithTxInternal(
		ctx,
		s.repo.Pool(),
		"Failed to start transaction for grading submission",
		"Failed to commit submission grade",
		func(tx pgx.Tx) error {
			if _, err := tx.Exec(
				ctx,
				`UPDATE submissions
				 SET score = $1,
				     feedback = COALESCE($2, feedback),
				     rubric_scores_json = COALESCE($3, rubric_scores_json),
				     question_scores_json = COALESCE($4, question_scores_json),
				     voice_feedback_key = $5,
				     voice_feedback_mime = $6,
				     voice_feedback_duration_sec = $7,
				     annotated_attachment_key = $14,
				     annotations_json = $15,
				     voice_feedback_transcript = CASE WHEN $13 THEN NULL ELSE voice_feedback_transcript END,
				     voice_feedback_transcript_status = CASE WHEN $13 THEN 'none' ELSE voice_feedback_transcript_status END,
				     voice_feedback_transcript_error = CASE WHEN $13 THEN NULL ELSE voice_feedback_transcript_error END,
				     voice_feedback_transcribed_at = CASE WHEN $13 THEN NULL ELSE voice_feedback_transcribed_at END,
				     status = 'graded',
				     graded_at = $8,
				     grade_release_status = $9,
				     grade_released_at = $10,
				     grade_released_by = $11
				 WHERE id = $12`,
				finalScore, fbPtr, rubJSON, qScoresJSON,
				nextVoiceKey, nextVoiceMime, nextVoiceDuration,
				now, nextReleaseStatus, nextReleasedAt, nextReleasedBy, submissionID, resetVoiceTranscript,
				nextAnnotatedKey, nextAnnotationsJSON,
			); err != nil {
				return apierror.Internal("Failed to grade submission")
			}

			if s.auditSvc != nil {
				var prevRubric any
				if prevRubricJSON != nil && strings.TrimSpace(*prevRubricJSON) != "" {
					_ = json.Unmarshal([]byte(*prevRubricJSON), &prevRubric)
				}
				var prevQScores any
				if prevQuestionScoresJSON != nil && strings.TrimSpace(*prevQuestionScoresJSON) != "" {
					_ = json.Unmarshal([]byte(*prevQuestionScoresJSON), &prevQScores)
				}
				afterFeedback := prevFeedback
				if fbPtr != nil {
					afterFeedback = fbPtr
				}
				afterRubric := prevRubric
				if in.RubricScores != nil {
					afterRubric = in.RubricScores
				}
				afterQScores := prevQScores
				if in.QuestionScores != nil {
					afterQScores = normQScores
				}
				auditSchoolID := teacher.SchoolID
				if auditSchoolID == "" {
					auditSchoolID = studentSchoolID
				}
				if err := s.auditSvc.RecordTx(ctx, tx, AuditRecordInput{
					SchoolID:     auditSchoolID,
					ActorID:      teacher.ID,
					ActorRole:    teacher.Role,
					Action:       "assignment.grade_submission",
					ResourceType: "submission",
					ResourceID:   submissionID,
					BeforeSnapshot: map[string]any{
						"assignmentId":   assignmentID,
						"classId":        classID,
						"studentUserId":  studentID,
						"status":         prevStatus,
						"score":          prevScore,
						"feedback":       prevFeedback,
						"rubricScores":   prevRubric,
						"questionScores": prevQScores,
					},
					AfterSnapshot: map[string]any{
						"assignmentId":   assignmentID,
						"classId":        classID,
						"studentUserId":  studentID,
						"status":         "graded",
						"score":          finalScore,
						"feedback":       afterFeedback,
						"rubricScores":   afterRubric,
						"questionScores": afterQScores,
					},
				}); err != nil {
					return err
				}
			}

			return nil
		},
	); err != nil {
		return nil, err
	}

	// 异步触发语音评语转写（不阻塞批改提交，且自动执行未成年人安全护栏与 PII 脱敏）
	if s.voiceTranscriptionSvc != nil && voiceChanged && nextVoiceKey != nil {
		targetSchoolID := studentSchoolID
		if targetSchoolID == "" {
			targetSchoolID = teacher.SchoolID
		}
		s.voiceTranscriptionSvc.EnqueueSubmissionVoiceFeedback(
			ctx,
			teacher,
			submissionID,
			targetSchoolID,
			classID,
			studentID,
			*nextVoiceKey,
			derefStr(nextVoiceMime),
		)
	}

	// 仅当成绩正式放分（released）时，触发 BKT 写回、错题自动入库以及学生与家长成绩通知；
	// 手动放分模式下草稿分严禁发通知或提前写回 BKT。
	if nextReleaseStatus == GradeReleaseStatusReleased {
		// Idempotent, non-blocking BKT mastery write-back for the submitting student (never the grading teacher).
		// Keyed by submission + revision + resolved node so re-saving grades/comments never double-counts attempts.
		if maxScore > 0 && studentID != "" {
			targetSchoolID := studentSchoolID
			if targetSchoolID == "" {
				targetSchoolID = teacher.SchoolID
			}
			passed := (finalScore / float64(maxScore)) >= 0.7
			kps := ExtractKnowledgePointsFromJSON(knowledgePtsJSON)
			if len(kps) == 0 && strings.TrimSpace(titleZh) != "" {
				kps = []string{strings.TrimSpace(titleZh)}
			}
			idempBase := fmt.Sprintf("teacher_grade:%s:rev%d", submissionID, revisionCount)
			obs := make([]KnowledgeObservationInput, 0, max(len(kps), 1))
			for _, kp := range kps {
				obs = append(obs, KnowledgeObservationInput{
					StudentID:          studentID,
					SchoolID:           targetSchoolID,
					KnowledgePointName: kp,
					Subject:            courseSubject,
					TextbookID:         derefStr(textbookID),
					ChapterID:          derefStr(chapterID),
					IdempotencyKey:     idempBase,
					Source:             "teacher_grade",
					IsCorrect:          passed,
				})
			}
			if len(obs) == 0 && chapterID != nil && strings.TrimSpace(*chapterID) != "" {
				obs = append(obs, KnowledgeObservationInput{
					StudentID:      studentID,
					SchoolID:       targetSchoolID,
					Subject:        courseSubject,
					TextbookID:     derefStr(textbookID),
					ChapterID:      derefStr(chapterID),
					IdempotencyKey: idempBase,
					Source:         "teacher_grade",
					IsCorrect:      passed,
				})
			}
			RecordKnowledgeObservationsBestEffort(ctx, s.repo.Pool(), obs, "teacher_grade")
		}

		// Idempotent, non-blocking mistake auto-ingest for lost-point questions or low-score submissions.
		if s.mistakeIngestor != nil && studentID != "" {
			effectiveQScores := normQScores
			if in.QuestionScores == nil && prevQuestionScoresJSON != nil && strings.TrimSpace(*prevQuestionScoresJSON) != "" {
				_ = json.Unmarshal([]byte(*prevQuestionScoresJSON), &effectiveQScores)
			}
			effectiveFeedback := fbText
			if in.Feedback == nil && prevFeedback != nil {
				effectiveFeedback = strings.TrimSpace(*prevFeedback)
			}

			// Skip auto-ingest if full score was achieved and no per-question scores indicate lost points.
			skipFullScoreNoBreakdown := maxScore > 0 && finalScore >= float64(maxScore) && len(effectiveQScores) == 0
			if !skipFullScoreNoBreakdown {
				var answers []map[string]any
				_ = json.Unmarshal([]byte(subAnswersJSON), &answers)
				ansByQ := make(map[string]string, len(answers))
				for _, a := range answers {
					if qid, ok := a["questionId"].(string); ok {
						ans, _ := a["answer"].(string)
						ansByQ[qid] = ans
					}
				}
				commentByQID := make(map[string]string, len(effectiveQScores))
				for _, item := range effectiveQScores {
					if qid := strings.TrimSpace(item.QuestionID); qid != "" && strings.TrimSpace(item.Comment) != "" {
						commentByQID[qid] = strings.TrimSpace(item.Comment)
					}
				}

				cands, _ := SelectMistakeImportCandidatesWithOptions(
					questions,
					ansByQ,
					"",
					titleZh,
					subContent,
					effectiveQScores,
					MistakeImportSelectOptions{
						SubmissionSource:         submissionSource,
						ExplicitWrongQuestionIDs: in.WrongQuestionIDs,
					},
				)
				if len(cands) > 0 {
					targetSchoolID := studentSchoolID
					if targetSchoolID == "" {
						targetSchoolID = teacher.SchoolID
					}
					kp := resolveSubmissionKnowledgePoint("", knowledgePtsJSON, titleZh)
					cid := classID
					crsID := courseID
					asgID := assignmentID
					subIDCopy := submissionID
					items := make([]AutoIngestMistakeItem, 0, len(cands))
					for _, c := range cands {
						errReason := resolveSubmissionMistakeErrorReason("", commentByQID[c.QuestionID], effectiveFeedback, prevAIFeedbackJSON)
						items = append(items, AutoIngestMistakeItem{
							ClassID:        &cid,
							CourseID:       &crsID,
							AssignmentID:   &asgID,
							SubmissionID:   &subIDCopy,
							TextbookID:     textbookID,
							ChapterID:      chapterID,
							SourceType:     "submission",
							Subject:        courseSubject,
							KnowledgePoint: kp,
							QuestionText:   c.QuestionText,
							StudentAnswer:  c.StudentAnswer,
							CorrectAnswer:  c.CorrectAnswer,
							ErrorReason:    errReason,
							Difficulty:     "medium",
						})
					}
					AutoIngestMistakesBestEffort(ctx, s.mistakeIngestor, AutoIngestMistakesInput{
						StudentUserID: studentID,
						SchoolID:      targetSchoolID,
						Items:         items,
					}, "grade_submission")
				}
			}
		}

		// Notify student & linked parents
		// 计算折合百分制得分用于派发层成绩预警阈值判定（maxScore <= 0 时安全跳过，防止除零）
		normalizedScore := repository.ComputeNormalizedScorePercent(finalScore, maxScore)
		subID := submissionID
		sid := studentID
		notifs := []repository.NotificationInput{{
			SchoolID: teacher.SchoolID, UserID: studentID, Role: "student",
			Category: "grade", Severity: "info",
			Title:   fmt.Sprintf("作业已批改：%s（%.0f/%d 分）", titleZh, finalScore, maxScore),
			TitleEn: fmt.Sprintf("Assignment Graded: %s (%.0f/%d)", titleZh, finalScore, maxScore),
			Body:    fbText, BodyEn: fbText, TargetView: "assignments", TargetEntityID: &subID,
			NormalizedScore: normalizedScore,
		}}
		pRows, err := s.repo.Pool().Query(ctx, `SELECT parent_user_id FROM parent_student_links WHERE student_user_id = $1`, studentID)
		if err == nil {
			parentCopy := BuildParentLowAnxietyGradeNotification(ParentGradeNotificationInput{
				EventKind:       "graded",
				TitleZh:         titleZh,
				TitleEn:         titleZh,
				Score:           finalScore,
				MaxScore:        maxScore,
				Feedback:        fbText,
				KnowledgePoints: ExtractKnowledgePointsFromJSON(knowledgePtsJSON),
				Subject:         courseSubject,
			})
			for pRows.Next() {
				var pid string
				if pRows.Scan(&pid) == nil {
					notifs = append(notifs, repository.NotificationInput{
						SchoolID: teacher.SchoolID, UserID: pid, Role: "parent",
						Category: "grade", Severity: "info",
						Title:           parentCopy.TitleZh,
						TitleEn:         parentCopy.TitleEn,
						Body:            parentCopy.BodyZh,
						BodyEn:          parentCopy.BodyEn,
						TargetView:      "overview",
						TargetEntityID:  &subID,
						ChildStudentID:  &sid,
						NormalizedScore: normalizedScore,
					})
				}
			}
			pRows.Close()
		}
		repository.DispatchNotifications(ctx, s.repo.Pool(), notifs)
	}

	return map[string]any{
		"id":                       submissionID,
		"assignmentId":             assignmentID,
		"studentId":                studentID,
		"studentUserId":            studentID,
		"score":                    finalScore,
		"feedback":                 fbPtr,
		"voiceFeedbackKey":         nextVoiceKey,
		"voiceFeedbackMime":        nextVoiceMime,
		"voiceFeedbackDurationSec": nextVoiceDuration,
		"annotatedAttachmentKey":   nextAnnotatedKey,
		"annotationsJson":          nextAnnotationsJSON,
		"rubricScores":             in.RubricScores,
		"questionScores":           normQScores,
		"status":                   "graded",
		"gradeReleaseStatus":       nextReleaseStatus,
		"gradeReleasedAt":          repository.FormatISOPtr(nextReleasedAt),
		"gradedAt":                 repository.FormatISO(now),
	}, nil
}

type BatchGradeQuestionScoreEntry struct {
	SubmissionID string  `json:"submissionId"`
	Score        float64 `json:"score"`
	Comment      *string `json:"comment,omitempty"`
}

type BatchGradeQuestionScoresInput struct {
	Items        []BatchGradeQuestionScoreEntry `json:"items"`
	MarkAsGraded bool                           `json:"markAsGraded,omitempty"`
}

// MergeSingleQuestionScore merges a single question's score (and optional comment) into existing per-question scores
// without modifying or dropping any other question entries.
func MergeSingleQuestionScore(
	prev []QuestionScoreItem,
	question AssignmentQuestion,
	score float64,
	comment *string,
) []QuestionScoreItem {
	targetID := strings.TrimSpace(question.ID)
	merged := make([]QuestionScoreItem, 0, len(prev)+1)
	updated := false

	for _, item := range prev {
		qid := strings.TrimSpace(item.QuestionID)
		if qid == "" {
			continue
		}
		if qid == targetID {
			maxPts := item.MaxPoints
			if question.Points > 0 {
				maxPts = float64(question.Points)
			}
			nextComment := item.Comment
			if comment != nil {
				nextComment = strings.TrimSpace(*comment)
			}
			merged = append(merged, QuestionScoreItem{
				QuestionID: targetID,
				Score:      score,
				MaxPoints:  maxPts,
				AutoGraded: false,
				IsCorrect:  nil,
				Comment:    nextComment,
			})
			updated = true
			continue
		}
		merged = append(merged, item)
	}

	if !updated {
		maxPts := 0.0
		if question.Points > 0 {
			maxPts = float64(question.Points)
		}
		nextComment := ""
		if comment != nil {
			nextComment = strings.TrimSpace(*comment)
		}
		merged = append(merged, QuestionScoreItem{
			QuestionID: targetID,
			Score:      score,
			MaxPoints:  maxPts,
			AutoGraded: false,
			IsCorrect:  nil,
			Comment:    nextComment,
		})
	}

	return merged
}

// AreAllQuestionsScored returns true when every structured question in the assignment has a corresponding score entry.
func AreAllQuestionsScored(questions []AssignmentQuestion, scores []QuestionScoreItem) bool {
	if len(questions) == 0 {
		return false
	}
	scored := make(map[string]struct{}, len(scores))
	for _, item := range scores {
		if qid := strings.TrimSpace(item.QuestionID); qid != "" {
			scored[qid] = struct{}{}
		}
	}
	for _, q := range questions {
		if qid := strings.TrimSpace(q.ID); qid != "" {
			if _, ok := scored[qid]; !ok {
				return false
			}
		}
	}
	return true
}

// ResolveQuestionGradeStatusAndRelease computes the next submission status and grade release state
// following GradeSubmission's manual release policy rules.
func ResolveQuestionGradeStatusAndRelease(
	prevStatus string,
	prevGradeReleaseStatus string,
	gradeReleasePolicy string,
	allQuestionsGraded bool,
	markAsGraded bool,
	now time.Time,
	teacherID string,
) (nextStatus string, nextGradedAt *time.Time, nextReleaseStatus string, nextReleasedAt *time.Time, nextReleasedBy *string) {
	nextStatus = prevStatus
	if allQuestionsGraded || markAsGraded || prevStatus == "graded" {
		nextStatus = "graded"
		nextGradedAt = &now
	}

	if NormalizeGradeReleasePolicy(gradeReleasePolicy) == GradeReleasePolicyManual {
		if prevStatus != "graded" || NormalizeGradeReleaseStatus(prevGradeReleaseStatus) == GradeReleaseStatusDraft {
			return nextStatus, nextGradedAt, GradeReleaseStatusDraft, nil, nil
		}
		return nextStatus, nextGradedAt, GradeReleaseStatusReleased, &now, &teacherID
	}

	if nextStatus == "graded" {
		return nextStatus, nextGradedAt, GradeReleaseStatusReleased, &now, &teacherID
	}
	return nextStatus, nextGradedAt, NormalizeGradeReleaseStatus(prevGradeReleaseStatus), nil, nil
}

func (s *AssignmentService) BatchGradeQuestionScores(
	ctx context.Context,
	teacher *auth.AuthUser,
	assignmentID string,
	questionID string,
	in BatchGradeQuestionScoresInput,
) (map[string]any, error) {
	asgID := strings.TrimSpace(assignmentID)
	qID := strings.TrimSpace(questionID)
	if asgID == "" || qID == "" {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "assignmentId and questionId are required")
	}
	if len(in.Items) == 0 {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "items is required")
	}
	if len(in.Items) > 500 {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "at most 500 items per batch")
	}

	// Deduplicate by submissionId (last entry wins) and preserve deterministic lock ordering.
	entryBySubID := make(map[string]BatchGradeQuestionScoreEntry, len(in.Items))
	orderedSubIDs := make([]string, 0, len(in.Items))
	for _, raw := range in.Items {
		subID := strings.TrimSpace(raw.SubmissionID)
		if subID == "" {
			return nil, apierror.BadRequest("VALIDATION_ERROR", "submissionId is required in items")
		}
		if math.IsNaN(raw.Score) || math.IsInf(raw.Score, 0) || raw.Score < 0 {
			return nil, apierror.BadRequest("VALIDATION_ERROR", fmt.Sprintf("score for question %s must be non-negative", qID))
		}
		if _, exists := entryBySubID[subID]; !exists {
			orderedSubIDs = append(orderedSubIDs, subID)
		}
		raw.SubmissionID = subID
		entryBySubID[subID] = raw
	}

	var (
		classID, courseID, titleZh, questionsJSON string
		maxScore                                  int
		gradeReleasePolicy                        string
	)
	err := s.repo.Pool().QueryRow(
		ctx,
		`SELECT a.class_id, a.course_id, a.title_zh, a.max_score,
		        COALESCE(a.questions_json, '[]'),
		        COALESCE(a.grade_release_policy, 'immediate')
		 FROM assignments a
		 WHERE a.id = $1 AND a.deleted_at IS NULL LIMIT 1`,
		asgID,
	).Scan(&classID, &courseID, &titleZh, &maxScore, &questionsJSON, &gradeReleasePolicy)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, apierror.NotFound("NOT_FOUND", "Assignment not found")
		}
		return nil, apierror.Internal("Failed to load assignment")
	}

	owns, err := s.classRepo.IsTeacherOfClass(ctx, teacher, classID)
	if err != nil || !owns {
		return nil, apierror.Forbidden("FORBIDDEN", "You do not manage this class")
	}

	var questions []AssignmentQuestion
	_ = json.Unmarshal([]byte(questionsJSON), &questions)
	var targetQuestion *AssignmentQuestion
	for i := range questions {
		if strings.TrimSpace(questions[i].ID) == qID {
			targetQuestion = &questions[i]
			break
		}
	}
	if targetQuestion == nil {
		return nil, apierror.BadRequest("VALIDATION_ERROR", fmt.Sprintf("question %s not found in assignment", qID))
	}

	// Sort submission IDs for row-level locking to avoid deadlocks under concurrent requests.
	lockSubIDs := slices.Clone(orderedSubIDs)
	slices.Sort(lockSubIDs)

	now := time.Now().UTC()
	updatedBySubID := make(map[string]map[string]any, len(lockSubIDs))

	if err := repository.WithTxInternal(
		ctx,
		s.repo.Pool(),
		"Failed to start transaction for batch grading question scores",
		"Failed to commit batch question scores",
		func(tx pgx.Tx) error {
			for _, subID := range lockSubIDs {
				entry := entryBySubID[subID]

				var (
					studentID, studentSchoolID string
					prevScore                  *float64
					prevFeedback               *string
					prevRubricJSON             *string
					prevQuestionScoresJSON     *string
					prevStatus                 string
					prevGradeReleaseStatus     string
					prevGradedAt               *time.Time
					prevGradeReleasedAt        *time.Time
					prevGradeReleasedBy        *string
				)
				err := tx.QueryRow(
					ctx,
					`SELECT s.student_user_id, u.school_id,
					        s.score, s.feedback, s.rubric_scores_json, s.question_scores_json,
					        s.status, COALESCE(s.grade_release_status, 'released'),
					        s.graded_at, s.grade_released_at, s.grade_released_by
					 FROM submissions s
					 JOIN users u ON u.id = s.student_user_id
					 WHERE s.id = $1 AND s.assignment_id = $2
					 FOR UPDATE OF s`,
					subID, asgID,
				).Scan(
					&studentID, &studentSchoolID,
					&prevScore, &prevFeedback, &prevRubricJSON, &prevQuestionScoresJSON,
					&prevStatus, &prevGradeReleaseStatus,
					&prevGradedAt, &prevGradeReleasedAt, &prevGradeReleasedBy,
				)
				if err != nil {
					if errors.Is(err, pgx.ErrNoRows) {
						return apierror.NotFound("NOT_FOUND", fmt.Sprintf("Submission %s not found in assignment", subID))
					}
					return apierror.Internal("Failed to lock submission for question grading")
				}

				var prevQScores []QuestionScoreItem
				if prevQuestionScoresJSON != nil && strings.TrimSpace(*prevQuestionScoresJSON) != "" {
					_ = json.Unmarshal([]byte(*prevQuestionScoresJSON), &prevQScores)
				}

				mergedQScores := MergeSingleQuestionScore(prevQScores, *targetQuestion, entry.Score, entry.Comment)
				finalScore, normQScores, valErr := ValidateAndSummarizeQuestionScores(mergedQScores, questions, nil, maxScore)
				if valErr != nil {
					return apierror.BadRequest("VALIDATION_ERROR", valErr.Error())
				}

				qScoresBytes, err := json.Marshal(normQScores)
				if err != nil {
					return apierror.Internal("Failed to serialize question scores")
				}
				qScoresStr := string(qScoresBytes)

				allQuestionsGraded := AreAllQuestionsScored(questions, normQScores)
				nextStatus, nextGradedAt, nextReleaseStatus, nextReleasedAt, nextReleasedBy := ResolveQuestionGradeStatusAndRelease(
					prevStatus,
					prevGradeReleaseStatus,
					gradeReleasePolicy,
					allQuestionsGraded,
					in.MarkAsGraded,
					now,
					teacher.ID,
				)

				effectiveGradedAt := prevGradedAt
				if nextGradedAt != nil {
					effectiveGradedAt = nextGradedAt
				}
				effectiveReleasedAt := prevGradeReleasedAt
				effectiveReleasedBy := prevGradeReleasedBy
				if nextReleaseStatus == GradeReleaseStatusDraft {
					effectiveReleasedAt = nil
					effectiveReleasedBy = nil
				} else if nextReleasedAt != nil {
					effectiveReleasedAt = nextReleasedAt
					effectiveReleasedBy = nextReleasedBy
				}

				if _, err := tx.Exec(
					ctx,
					`UPDATE submissions
					 SET score = $1,
					     question_scores_json = $2,
					     status = $3,
					     graded_at = $4,
					     grade_release_status = $5,
					     grade_released_at = $6,
					     grade_released_by = $7
					 WHERE id = $8`,
					finalScore, qScoresStr, nextStatus, effectiveGradedAt,
					nextReleaseStatus, effectiveReleasedAt, effectiveReleasedBy, subID,
				); err != nil {
					return apierror.Internal("Failed to update question score for submission")
				}

				if s.auditSvc != nil {
					var prevRubric any
					if prevRubricJSON != nil && strings.TrimSpace(*prevRubricJSON) != "" {
						_ = json.Unmarshal([]byte(*prevRubricJSON), &prevRubric)
					}
					var prevQScoresAny any
					if prevQuestionScoresJSON != nil && strings.TrimSpace(*prevQuestionScoresJSON) != "" {
						_ = json.Unmarshal([]byte(*prevQuestionScoresJSON), &prevQScoresAny)
					}
					auditSchoolID := teacher.SchoolID
					if auditSchoolID == "" {
						auditSchoolID = studentSchoolID
					}
					if err := s.auditSvc.RecordTx(ctx, tx, AuditRecordInput{
						SchoolID:     auditSchoolID,
						ActorID:      teacher.ID,
						ActorRole:    teacher.Role,
						Action:       "assignment.grade_submission",
						ResourceType: "submission",
						ResourceID:   subID,
						BeforeSnapshot: map[string]any{
							"assignmentId":     asgID,
							"classId":          classID,
							"courseId":         courseID,
							"studentUserId":    studentID,
							"gradedQuestionId": qID,
							"status":           prevStatus,
							"score":            prevScore,
							"feedback":         prevFeedback,
							"rubricScores":     prevRubric,
							"questionScores":   prevQScoresAny,
						},
						AfterSnapshot: map[string]any{
							"assignmentId":     asgID,
							"classId":          classID,
							"courseId":         courseID,
							"studentUserId":    studentID,
							"gradedQuestionId": qID,
							"status":           nextStatus,
							"score":            finalScore,
							"feedback":         prevFeedback,
							"rubricScores":     prevRubric,
							"questionScores":   normQScores,
						},
					}); err != nil {
						return err
					}
				}

				updatedBySubID[subID] = map[string]any{
					"id":                 subID,
					"assignmentId":       asgID,
					"studentId":          studentID,
					"studentUserId":      studentID,
					"score":              finalScore,
					"status":             nextStatus,
					"gradedAt":           repository.FormatISOPtr(effectiveGradedAt),
					"gradeReleaseStatus": nextReleaseStatus,
					"gradeReleasedAt":    repository.FormatISOPtr(effectiveReleasedAt),
					"questionScores":     normQScores,
					"allQuestionsGraded": allQuestionsGraded,
				}
			}
			return nil
		},
	); err != nil {
		return nil, err
	}

	updatedList := make([]map[string]any, 0, len(orderedSubIDs))
	for _, subID := range orderedSubIDs {
		if item, ok := updatedBySubID[subID]; ok {
			updatedList = append(updatedList, item)
		}
	}

	return map[string]any{
		"assignmentId": asgID,
		"questionId":   qID,
		"titleZh":      titleZh,
		"updatedCount": len(updatedList),
		"submissions":  updatedList,
	}, nil
}

func (s *AssignmentService) ReturnSubmission(ctx context.Context, teacher *auth.AuthUser, submissionID, reason string) (map[string]any, error) {
	var assignmentID, studentID, classID, titleZh string
	err := s.repo.Pool().QueryRow(
		ctx,
		`SELECT s.assignment_id, s.student_user_id, a.class_id, a.title_zh
		 FROM submissions s
		 JOIN assignments a ON a.id = s.assignment_id
		 WHERE s.id = $1 AND a.deleted_at IS NULL LIMIT 1`,
		submissionID,
	).Scan(&assignmentID, &studentID, &classID, &titleZh)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, apierror.NotFound("NOT_FOUND", "Submission not found")
		}
		return nil, apierror.Internal("Failed to load submission")
	}
	owns, err := s.classRepo.IsTeacherOfClass(ctx, teacher, classID)
	if err != nil || !owns {
		return nil, apierror.Forbidden("FORBIDDEN", "You do not manage this class")
	}

	now := time.Now().UTC()
	trimmedReason := strings.TrimSpace(reason)
	var revCount int
	if err := repository.WithTxInternal(
		ctx,
		s.repo.Pool(),
		"开启退回订正事务失败",
		"提交退回订正事务失败",
		func(tx pgx.Tx) error {
			// 退回订正前，自动归档当前作答、附件、客观题答案、总分、评语、量规与逐题得分至不可变版本历史表
			if _, archErr := archiveSubmissionVersionTx(ctx, tx, submissionID, "return", teacher.ID, &trimmedReason, &now); archErr != nil {
				return apierror.Internal("归档退回前版本快照失败")
			}
			return tx.QueryRow(
				ctx,
				`UPDATE submissions
				 SET status = 'returned', returned_at = $1, return_reason = $2, revision_count = revision_count + 1,
				     grade_release_status = 'released', grade_released_at = NULL, grade_released_by = NULL
				 WHERE id = $3
				 RETURNING revision_count`,
				now, trimmedReason, submissionID,
			).Scan(&revCount)
		},
	); err != nil {
		return nil, err
	}

	subID := submissionID
	repository.DispatchNotifications(ctx, s.repo.Pool(), []repository.NotificationInput{{
		SchoolID: teacher.SchoolID, UserID: studentID, Role: "student",
		Category: "assignment", Severity: "warning",
		Title:   "作业退回订正：" + titleZh,
		TitleEn: "Assignment Returned for Revision: " + titleZh,
		Body:    strings.TrimSpace(reason), BodyEn: strings.TrimSpace(reason), TargetView: "assignments", TargetEntityID: &subID,
	}})

	return map[string]any{
		"id":            submissionID,
		"assignmentId":  assignmentID,
		"studentId":     studentID,
		"status":        "returned",
		"returnedAt":    repository.FormatISO(now),
		"returnReason":  strings.TrimSpace(reason),
		"revisionCount": revCount,
	}, nil
}

// ==================== Class Gradebook ====================

func classifyMasteryLevel(avg *float64) string {
	if avg == nil {
		return "no-data"
	}
	if *avg >= 90 {
		return "excellent"
	}
	if *avg >= 80 {
		return "proficient"
	}
	if *avg >= 60 {
		return "developing"
	}
	return "needs-support"
}

type gradebookAssignmentCol struct {
	ID                 string           `json:"id"`
	TitleZh            string           `json:"titleZh"`
	TitleEn            string           `json:"titleEn"`
	Type               string           `json:"assignmentType"`
	MaxScore           int              `json:"maxScore"`
	DueAt              string           `json:"dueAt"`
	Status             string           `json:"status"`
	GradeReleasePolicy string           `json:"gradeReleasePolicy"`
	DraftGradedCount   int              `json:"draftGradedCount"`
	TextbookID         *string          `json:"textbookId,omitempty"`
	ChapterID          *string          `json:"chapterId,omitempty"`
	AverageScore       *float64         `json:"averageScore"`
	GradedCount        int              `json:"gradedCount"`
	SubmittedCount     int              `json:"submittedCount"`
	ReturnedCount      int              `json:"returnedCount"`
	ExcusedCount       int              `json:"excusedCount"`
	ExtendedCount      int              `json:"extendedCount,omitempty"`
	TargetStudentCount int              `json:"targetStudentCount"`
	CompletionRate     float64          `json:"completionRate"`
	KnowledgePts       []string         `json:"-"`
	TargetSet          targetStudentSet `json:"-"`
}

type gradebookCellData struct {
	SubmissionID       string   `json:"submissionId"`
	Status             string   `json:"status"`
	Score              *float64 `json:"score"`
	Feedback           *string  `json:"feedback,omitempty"`
	GradeNote          *string  `json:"gradeNote,omitempty"`
	IsOfflineEntry     bool     `json:"isOfflineEntry,omitempty"`
	HasRubricScores    bool     `json:"hasRubricScores,omitempty"`
	GradeReleaseStatus string   `json:"gradeReleaseStatus,omitempty"`
	IsDraftGrade       bool     `json:"isDraftGrade,omitempty"`
	IsLate             bool     `json:"isLate,omitempty"`
	LatePenaltyApplied float64  `json:"latePenaltyApplied,omitempty"`
	SubmittedAt        *string  `json:"submittedAt,omitempty"`
	ReturnedAt         *string  `json:"returnedAt,omitempty"`
	RevisionCount      int      `json:"revisionCount,omitempty"`
	IsExtended         bool     `json:"isExtended,omitempty"`
	EffectiveDueAt     *string  `json:"effectiveDueAt,omitempty"`
	OriginalDueAt      *string  `json:"originalDueAt,omitempty"`
	ExtensionReason    *string  `json:"extensionReason,omitempty"`
	WaiveLatePenalty   *bool    `json:"waiveLatePenalty,omitempty"`
	IsOverdue          bool     `json:"isOverdue,omitempty"`
	KnowledgeGaps      []string `json:"-"`
}

type gradebookMatrixResult struct {
	studentRows        []map[string]any
	weakPoints         []map[string]any
	evalScoresForStats []float64
	effectiveScores    []*float64
	totalExpectedCells int
	totalSubmittedCell int
}

func computeGradebookTargetedMatrixWithRules(
	students []repository.ClassStudentSummary,
	asgList []gradebookAssignmentCol,
	subMatrix map[string]map[string]gradebookCellData,
	hasCustomWeights bool,
	weightsMap map[string]float64,
	missingPolicy string,
	dropLowestRules map[string]int,
) gradebookMatrixResult {
	return computeGradebookTargetedMatrixWithOverrides(
		students, asgList, subMatrix, nil, time.Now().UTC(),
		hasCustomWeights, weightsMap, missingPolicy, dropLowestRules,
	)
}

func computeGradebookTargetedMatrixWithOverrides(
	students []repository.ClassStudentSummary,
	asgList []gradebookAssignmentCol,
	subMatrix map[string]map[string]gradebookCellData,
	overrideMatrix map[string]map[string]repository.AssignmentDueOverrideRecord,
	now time.Time,
	hasCustomWeights bool,
	weightsMap map[string]float64,
	missingPolicy string,
	dropLowestRules map[string]int,
) gradebookMatrixResult {
	if now.IsZero() {
		now = time.Now().UTC()
	}
	totalExpectedCells := 0
	totalSubmittedCells := 0
	weakPoints := make([]map[string]any, 0)

	for i := range asgList {
		a := &asgList[i]
		scoreSum := 0.0
		gradedCnt := 0
		draftGradedCnt := 0
		subCnt := 0
		returnedCnt := 0
		excusedCnt := 0
		extendedCnt := 0
		targetCnt := 0
		below60Cnt := 0
		gapSet := make(map[string]struct{})
		for _, kp := range a.KnowledgePts {
			if t := strings.TrimSpace(kp); t != "" {
				gapSet[t] = struct{}{}
			}
		}
		for _, st := range students {
			if !a.TargetSet.Contains(st.StudentID) {
				continue
			}
			if overrideMatrix != nil {
				if _, hasOv := overrideMatrix[st.StudentID][a.ID]; hasOv {
					extendedCnt++
				}
			}
			c, hasSub := subMatrix[st.StudentID][a.ID]
			if hasSub && c.Status == "excused" {
				// Excused cells are excluded from both assignment completion and average denominators.
				excusedCnt++
				continue
			}
			targetCnt++
			if hasSub {
				if c.Status == "submitted" || c.Status == "graded" || c.Status == "late" || c.Status == "returned" {
					subCnt++
				}
				if c.Status == "returned" {
					returnedCnt++
				}
				if c.Status == "graded" && (c.IsDraftGrade || !IsSubmissionGradeReleased(c.GradeReleaseStatus)) {
					draftGradedCnt++
				}
				// 未放分草稿成绩严禁计入成绩册汇总统计
				if c.Score != nil && !c.IsDraftGrade && IsSubmissionGradeReleased(c.GradeReleaseStatus) {
					gradedCnt++
					scoreSum += *c.Score
					if a.MaxScore > 0 && (*c.Score/float64(a.MaxScore))*100.0 < 60.0 {
						below60Cnt++
					}
				}
				for _, g := range c.KnowledgeGaps {
					if t := strings.TrimSpace(g); t != "" {
						gapSet[t] = struct{}{}
					}
				}
			}
		}
		a.GradedCount = gradedCnt
		a.DraftGradedCount = draftGradedCnt
		a.SubmittedCount = subCnt
		a.ReturnedCount = returnedCnt
		a.ExcusedCount = excusedCnt
		a.ExtendedCount = extendedCnt
		a.TargetStudentCount = targetCnt
		totalExpectedCells += targetCnt
		totalSubmittedCells += subCnt
		if targetCnt > 0 {
			a.CompletionRate = round2((float64(subCnt) / float64(targetCnt)) * 100.0)
		}
		if gradedCnt > 0 {
			avgRaw := round2(scoreSum / float64(gradedCnt))
			a.AverageScore = &avgRaw
			if a.MaxScore > 0 {
				avgPct := round2((avgRaw / float64(a.MaxScore)) * 100.0)
				if avgPct < 75.0 || below60Cnt > 0 {
					gaps := make([]string, 0, len(gapSet))
					for g := range gapSet {
						gaps = append(gaps, g)
					}
					weakPoints = append(weakPoints, map[string]any{
						"assignmentId":        a.ID,
						"titleZh":             a.TitleZh,
						"titleEn":             a.TitleEn,
						"averagePercent":      avgPct,
						"belowThresholdCount": below60Cnt,
						"knowledgeGaps":       gaps,
						"textbookId":          a.TextbookID,
						"chapterId":           a.ChapterID,
					})
				}
			}
		}
	}

	studentRows := make([]map[string]any, 0, len(students))
	evalScoresForStats := make([]float64, 0, len(students))
	effectiveScores := make([]*float64, len(students))

	for idx, st := range students {
		cells := make(map[string]any)
		percents := make([]float64, 0)
		catPercents := make(map[string][]float64)
		assignedCount := 0
		submittedCount := 0
		returnedCount := 0
		gradedCount := 0
		excusedCount := 0
		for _, a := range asgList {
			if !a.TargetSet.Contains(st.StudentID) {
				cells[a.ID] = map[string]any{"status": "not_assigned", "score": nil}
				continue
			}
			var ovPtr *repository.AssignmentDueOverrideRecord
			if overrideMatrix != nil {
				if ov, hasOv := overrideMatrix[st.StudentID][a.ID]; hasOv {
					ovCopy := ov
					ovPtr = &ovCopy
				}
			}
			globalDueTime := parseISOOrDefault(a.DueAt, time.Time{})
			effDue := ResolveEffectiveDueDate(globalDueTime, ovPtr)
			effDueISO := repository.FormatISO(effDue.EffectiveDueAt)
			origDueISO := repository.FormatISO(effDue.OriginalDueAt)

			if c, ok := subMatrix[st.StudentID][a.ID]; ok {
				if effDue.IsExtended {
					reasonStr := effDue.Reason
					waiveBool := effDue.WaiveLatePenalty
					c.IsExtended = true
					c.EffectiveDueAt = &effDueISO
					c.OriginalDueAt = &origDueISO
					c.ExtensionReason = &reasonStr
					c.WaiveLatePenalty = &waiveBool
				}
				if c.Status == "pending" && !effDue.EffectiveDueAt.IsZero() && now.After(effDue.EffectiveDueAt) {
					c.IsOverdue = true
				}
				isDraft := c.IsDraftGrade || !IsSubmissionGradeReleased(c.GradeReleaseStatus)
				if isDraft {
					// 成绩册汇总单元格在未放分前隐藏草稿分与草稿评语，避免泄露
					maskedCell := c
					maskedCell.Score = nil
					maskedCell.Feedback = nil
					maskedCell.IsDraftGrade = true
					maskedCell.GradeReleaseStatus = GradeReleaseStatusDraft
					cells[a.ID] = maskedCell
				} else {
					cells[a.ID] = c
				}
				if c.Status == "excused" {
					// Excused cells are completely excluded from student completion & score denominators.
					excusedCount++
					continue
				}
				assignedCount++
				if c.Status == "submitted" || c.Status == "graded" || c.Status == "late" || c.Status == "returned" {
					submittedCount++
				}
				if c.Status == "returned" {
					returnedCount++
				}
				if c.Score != nil && !isDraft && a.MaxScore > 0 {
					gradedCount++
					pct := (*c.Score / float64(a.MaxScore)) * 100.0
					percents = append(percents, pct)
					catPercents[a.Type] = append(catPercents[a.Type], pct)
				}
			} else {
				assignedCount++
				pendingCell := map[string]any{
					"status": "pending",
					"score":  nil,
				}
				if !effDue.EffectiveDueAt.IsZero() && now.After(effDue.EffectiveDueAt) {
					pendingCell["isOverdue"] = true
				}
				if effDue.IsExtended {
					pendingCell["isExtended"] = true
					pendingCell["effectiveDueAt"] = effDueISO
					pendingCell["originalDueAt"] = origDueISO
					pendingCell["extensionReason"] = effDue.Reason
					pendingCell["waiveLatePenalty"] = effDue.WaiveLatePenalty
				}
				cells[a.ID] = pendingCell
			}
		}

		catAvgs := make(map[string]float64, len(catPercents))
		keptPercents := make([]float64, 0, len(percents))
		for cat, vals := range catPercents {
			if len(vals) == 0 {
				continue
			}
			dropN := 0
			if dropLowestRules != nil {
				dropN = dropLowestRules[cat]
			}
			avg, kept, _ := ComputeCategoryAverageWithDropLowest(vals, dropN)
			catAvgs[cat] = avg
			keptPercents = append(keptPercents, kept...)
		}

		var equalAvg *float64
		if len(keptPercents) > 0 {
			sum := 0.0
			for _, p := range keptPercents {
				sum += p
			}
			v := round2(sum / float64(len(keptPercents)))
			equalAvg = &v
		}
		var weightedAvg *float64
		var effectiveWeights map[string]float64
		if hasCustomWeights {
			weightedAvg, effectiveWeights = ComputeWeightedGrade(catAvgs, weightsMap, missingPolicy)
		} else {
			weightedAvg = equalAvg
		}
		primaryAvg := equalAvg
		if hasCustomWeights && weightedAvg != nil {
			primaryAvg = weightedAvg
		}
		effectiveScores[idx] = primaryAvg
		if primaryAvg != nil {
			evalScoresForStats = append(evalScoresForStats, *primaryAvg)
		}
		compRate := 0.0
		if assignedCount > 0 {
			compRate = round2((float64(submittedCount) / float64(assignedCount)) * 100.0)
		}
		trend := ComputeScoreTrendRegression(percents)
		studentRows = append(studentRows, map[string]any{
			"studentId":            st.StudentID,
			"studentNo":            st.StudentNo,
			"displayName":          st.DisplayName,
			"displayNameEn":        st.DisplayNameEn,
			"email":                st.Email,
			"scores":               cells,
			"averageScore":         primaryAvg,
			"equalAverageScore":    equalAvg,
			"weightedAverageScore": weightedAvg,
			"averagePercent":       primaryAvg,
			"categoryAverages":     catAvgs,
			"effectiveWeights":     effectiveWeights,
			"completionRate":       compRate,
			"gradedCount":          gradedCount,
			"excusedCount":         excusedCount,
			"totalAssignments":     assignedCount,
			"submittedCount":       submittedCount,
			"returnedCount":        returnedCount,
			"masteryLevel":         classifyMasteryLevel(primaryAvg),
			"trend":                trend,
		})
	}

	return gradebookMatrixResult{
		studentRows:        studentRows,
		weakPoints:         weakPoints,
		evalScoresForStats: evalScoresForStats,
		effectiveScores:    effectiveScores,
		totalExpectedCells: totalExpectedCells,
		totalSubmittedCell: totalSubmittedCells,
	}
}

// gradebookSubmissionsQuery pushes has_rubric_scores and knowledge_gaps extraction into PostgreSQL 16
// so GetClassGradebook never transfers raw rubric_scores_json or ai_feedback_json payloads over the wire
// and performs zero json.Unmarshal calls in Go.
const gradebookSubmissionsQuery = `SELECT id, assignment_id, student_user_id, status, score, feedback, grade_note,
       COALESCE(is_offline_entry, FALSE),
       (
         rubric_scores_json IS NOT NULL
         AND BTRIM(rubric_scores_json, E' \t\n\r\f\v') <> ''
         AND BTRIM(rubric_scores_json, E' \t\n\r\f\v') <> '[]'
       ) AS has_rubric_scores,
       CASE
         WHEN ai_feedback_json IS NULL OR NOT pg_input_is_valid(ai_feedback_json, 'jsonb')
           THEN ARRAY[]::text[]
         WHEN jsonb_typeof(ai_feedback_json::jsonb) = 'object'
          AND jsonb_typeof((ai_feedback_json::jsonb)->'knowledgeGaps') = 'array'
           THEN COALESCE(
             ARRAY(
               SELECT elem #>> '{}'
               FROM jsonb_array_elements((ai_feedback_json::jsonb)->'knowledgeGaps') AS elem
               WHERE jsonb_typeof(elem) = 'string'
             ),
             ARRAY[]::text[]
           )
         ELSE ARRAY[]::text[]
       END AS knowledge_gaps,
       COALESCE(grade_release_status, 'released'),
       COALESCE(is_late, FALSE), COALESCE(late_penalty_applied, 0),
       submitted_at, returned_at, COALESCE(revision_count, 0)
FROM submissions
WHERE assignment_id = ANY($1)`

func (s *AssignmentService) GetClassGradebook(ctx context.Context, user *auth.AuthUser, classID string) (map[string]any, error) {
	owns, err := s.classRepo.IsTeacherOfClass(ctx, user, classID)
	if err != nil || !owns {
		return nil, apierror.Forbidden("FORBIDDEN", "You do not manage this class")
	}

	var (
		className        string
		classNameEn      string
		hasCustomWeights bool
		weightsMap       map[string]float64
		dropLowestRules  = make(map[string]int)
		missingPolicy    = "normalize"
		weightsUpdatedAt *time.Time
		students         []repository.ClassStudentSummary
		asgList          = make([]gradebookAssignmentCol, 0)
		asgIDs           = make([]string, 0)
	)

	g, gctx := observability.SafeGroupWithContext(ctx, "assignment_class_gradebook")

	g.Go(func() error {
		var cname, cnameEn string
		if err := s.repo.Pool().QueryRow(
			gctx,
			`SELECT class_name, class_name_en FROM grades_classes WHERE id = $1 LIMIT 1`,
			classID,
		).Scan(&cname, &cnameEn); err == nil {
			className = cname
			classNameEn = cnameEn
		}
		return nil
	})

	g.Go(func() error {
		var weightsJSON string
		var localPolicy string
		var dropLowestJSON string
		var localUpdatedAt *time.Time
		if err := s.repo.Pool().QueryRow(
			gctx,
			`SELECT weights_json, missing_category_policy, COALESCE(drop_lowest_rules_json, '{}'), updated_at FROM class_gradebook_weights WHERE class_id = $1 LIMIT 1`,
			classID,
		).Scan(&weightsJSON, &localPolicy, &dropLowestJSON, &localUpdatedAt); err == nil && weightsJSON != "" {
			if localPolicy != "" {
				missingPolicy = localPolicy
			}
			weightsUpdatedAt = localUpdatedAt
			var parsed map[string]float64
			if json.Unmarshal([]byte(weightsJSON), &parsed) == nil && len(parsed) > 0 {
				weightsMap = parsed
				hasCustomWeights = true
			}
			var parsedDrop map[string]int
			if strings.TrimSpace(dropLowestJSON) != "" && json.Unmarshal([]byte(dropLowestJSON), &parsedDrop) == nil {
				dropLowestRules = parsedDrop
			}
		}
		return nil
	})

	g.Go(func() error {
		st, err := s.classRepo.ListClassStudents(gctx, classID)
		if err != nil {
			return err
		}
		students = st
		return nil
	})

	g.Go(func() error {
		aRows, err := s.repo.Pool().Query(
			gctx,
			`SELECT id, title_zh, title_en, assignment_type, max_score, due_at, status,
			        COALESCE(grade_release_policy, 'immediate'),
			        knowledge_points_json, target_student_ids_json, textbook_id, chapter_id
			 FROM assignments
			 WHERE class_id = $1 AND deleted_at IS NULL AND status != 'draft'
			   AND (publish_at IS NULL OR publish_at <= NOW())
			 ORDER BY due_at ASC`,
			classID,
		)
		if err != nil {
			return apierror.Internal("Failed to load class assignments for gradebook")
		}
		defer aRows.Close()
		localAsgs := make([]gradebookAssignmentCol, 0)
		localIDs := make([]string, 0)
		for aRows.Next() {
			var c gradebookAssignmentCol
			var due time.Time
			var kpJSON, targetStudentsJSON, releasePolicy string
			if aRows.Scan(&c.ID, &c.TitleZh, &c.TitleEn, &c.Type, &c.MaxScore, &due, &c.Status, &releasePolicy, &kpJSON, &targetStudentsJSON, &c.TextbookID, &c.ChapterID) == nil {
				c.GradeReleasePolicy = NormalizeGradeReleasePolicy(releasePolicy)
				c.DueAt = repository.FormatISO(due)
				_ = json.Unmarshal([]byte(kpJSON), &c.KnowledgePts)
				c.TargetSet = parseTargetStudentIDSet(targetStudentsJSON)
				localAsgs = append(localAsgs, c)
				localIDs = append(localIDs, c.ID)
			}
		}
		asgList = localAsgs
		asgIDs = localIDs
		return nil
	})

	if err := g.Wait(); err != nil {
		return nil, err
	}

	// All submissions for these assignments
	subMatrix := make(map[string]map[string]gradebookCellData) // studentId -> assignmentId -> cell
	if len(asgIDs) > 0 {
		sRows, err := s.repo.Pool().Query(ctx, gradebookSubmissionsQuery, asgIDs)
		if err == nil {
			for sRows.Next() {
				var sid, aid, uid, st, releaseSt string
				var sc *float64
				var fb, gradeNote *string
				var isOffline, hasRub, isLate bool
				var gaps []string
				var latePenalty float64
				var submittedAt, returnedAt *time.Time
				var revisionCount int
				if sRows.Scan(
					&sid, &aid, &uid, &st, &sc, &fb, &gradeNote,
					&isOffline, &hasRub, &gaps, &releaseSt,
					&isLate, &latePenalty, &submittedAt, &returnedAt, &revisionCount,
				) == nil {
					if subMatrix[uid] == nil {
						subMatrix[uid] = make(map[string]gradebookCellData)
					}
					normRel := NormalizeGradeReleaseStatus(releaseSt)
					isDraft := st == "graded" && !IsSubmissionGradeReleased(normRel)
					subMatrix[uid][aid] = gradebookCellData{
						SubmissionID:       sid,
						Status:             st,
						Score:              sc,
						Feedback:           fb,
						GradeNote:          gradeNote,
						IsOfflineEntry:     isOffline,
						HasRubricScores:    hasRub,
						GradeReleaseStatus: normRel,
						IsDraftGrade:       isDraft,
						IsLate:             isLate || st == "late",
						LatePenaltyApplied: latePenalty,
						SubmittedAt:        repository.FormatISOPtr(submittedAt),
						ReturnedAt:         repository.FormatISOPtr(returnedAt),
						RevisionCount:      revisionCount,
						KnowledgeGaps:      gaps,
					}
				}
			}
			sRows.Close()
		}
	}

	// Load per-student due overrides for all gradebook assignments in a single batch query
	overrideMatrix, _ := s.repo.ListAssignmentDueOverridesByAssignmentIDs(ctx, asgIDs)

	// Compute per-assignment stats, weak points, and per-student rows (respecting targeted assignments, excused exclusion, personal extensions & drop-lowest rules)
	totalStudents := len(students)
	totalAssignments := len(asgList)
	matrix := computeGradebookTargetedMatrixWithOverrides(students, asgList, subMatrix, overrideMatrix, time.Now().UTC(), hasCustomWeights, weightsMap, missingPolicy, dropLowestRules)
	totalExpectedCells := matrix.totalExpectedCells
	totalSubmittedCells := matrix.totalSubmittedCell
	weakPoints := matrix.weakPoints
	studentRows := matrix.studentRows
	evalScoresForStats := matrix.evalScoresForStats
	effectiveScores := matrix.effectiveScores

	dist := ComputeScoreDistribution(evalScoresForStats)
	clusters := ClusterStudentScores(evalScoresForStats, 3)

	// Attach Z-Score & outlier flags to each student row
	for idx, row := range studentRows {
		if effectiveScores[idx] != nil {
			z, isOutlier := ComputeStudentZScore(*effectiveScores[idx], dist)
			row["zScore"] = z
			row["isOutlier"] = isOutlier
		} else {
			row["zScore"] = nil
			row["isOutlier"] = false
		}
	}

	var classAvg *float64
	if dist != nil {
		v := dist.Mean
		classAvg = &v
	}
	overallCompletion := 0.0
	if totalExpectedCells > 0 {
		overallCompletion = round2((float64(totalSubmittedCells) / float64(totalExpectedCells)) * 100.0)
	}

	weightConfig := map[string]any{
		"configured":            hasCustomWeights,
		"weights":               weightsMap,
		"missingCategoryPolicy": missingPolicy,
		"dropLowestRules":       dropLowestRules,
		"updatedAt":             repository.FormatISOPtr(weightsUpdatedAt),
	}

	return map[string]any{
		"classId":               classID,
		"className":             className,
		"classNameEn":           classNameEn,
		"totalStudents":         totalStudents,
		"totalAssignments":      totalAssignments,
		"classAveragePercent":   classAvg,
		"overallCompletionRate": overallCompletion,
		"assignments":           asgList,
		"students":              studentRows,
		"weakPoints":            weakPoints,
		"statistics":            dist,
		"scoreClusters":         clusters,
		"distribution":          dist,
		"clusters":              clusters,
		"weightConfig":          weightConfig,
	}, nil
}

// ==================== Student Hub, Assignments, Progress & Workspace ====================

// StudentAssignmentRowParams holds scanned fields for building a student-facing assignment payload.
type StudentAssignmentRowParams struct {
	Assignment               repository.AssignmentRecord
	Student                  *auth.AuthUser
	ClassName                string
	ClassNameEn              string
	CourseNameZh             string
	CourseNameEn             string
	SubmissionID             *string
	SubmissionStatus         *string
	Score                    *float64
	Feedback                 *string
	VoiceFeedbackKey         *string
	VoiceFeedbackMime        *string
	VoiceFeedbackDurationSec *int
	SubContent               *string
	SubAttachmentKey         *string
	SubAttachmentKeysJSON    *string
	AnnotatedAttachmentKey   *string
	AnnotationsJSON          *string
	SubmissionSource         *string
	AnswersJSON              *string
	SubmittedAt              *time.Time
	GradedAt                 *time.Time
	ReturnedAt               *time.Time
	ReturnReason             *string
	RevisionCount            *int
	StartedAt                *time.Time
	FlaggedJSON              *string
	AISuggestedScore         *float64
	AIFeedbackJSON           *string
	RubricScoresJSON         *string
	QuestionScoresJSON       *string
	IsLate                   *bool
	LatePenaltyApplied       *float64
	DraftAnswersJSON         *string
	DraftUpdatedAt           *time.Time
	TimedOut                 *bool
	TimeLimitExceededSeconds *int
	TimeoutReason            *string
	GradeReleaseStatus       *string
	GradeReleasedAt          *time.Time
	DueOverride              *repository.AssignmentDueOverrideRecord
	VersionCount             int
	ImportedMistakeCount     int
	Now                      time.Time
}

// BuildStudentAssignmentItem serializes an assignment + student submission row into the student API payload,
// enforcing delayed answer release and attaching dynamic questionGrades only when answers are released.
func (s *AssignmentService) BuildStudentAssignmentItem(p StudentAssignmentRowParams) map[string]any {
	rawStatus := "pending"
	if p.SubmissionStatus != nil && *p.SubmissionStatus != "" {
		rawStatus = *p.SubmissionStatus
	}
	isLate := false
	if p.IsLate != nil {
		isLate = *p.IsLate
	} else if rawStatus == "late" {
		isLate = true
	}
	gradeReleaseStatus := NormalizeGradeReleaseStatus(derefStr(p.GradeReleaseStatus))
	st, gradePendingRelease := EffectiveStatusForStudentOrParent(rawStatus, gradeReleaseStatus, isLate)

	now := p.Now
	if now.IsZero() {
		now = time.Now().UTC()
	}

	item := s.formatAssignmentForUserAt(p.Assignment, p.Student, st, p.StartedAt, now)
	effDue := ResolveEffectiveDueDate(p.Assignment.DueAt, p.DueOverride)
	item["dueAt"] = repository.FormatISO(effDue.EffectiveDueAt)
	item["effectiveDueAt"] = repository.FormatISO(effDue.EffectiveDueAt)
	item["originalDueAt"] = repository.FormatISO(effDue.OriginalDueAt)
	item["isExtended"] = effDue.IsExtended
	if effDue.IsExtended {
		item["extensionReason"] = effDue.Reason
		item["waiveLatePenalty"] = effDue.WaiveLatePenalty
	}
	item["serverNow"] = repository.FormatISO(now)
	item["className"] = p.ClassName
	item["classNameEn"] = p.ClassNameEn
	item["courseNameZh"] = p.CourseNameZh
	item["courseNameEn"] = p.CourseNameEn
	item["submissionStatus"] = st
	item["submissionId"] = p.SubmissionID
	item["gradeReleaseStatus"] = gradeReleaseStatus
	item["gradeReleasedAt"] = repository.FormatISOPtr(p.GradeReleasedAt)
	item["gradePendingRelease"] = gradePendingRelease
	item["versionCount"] = p.VersionCount

	visibleScore := p.Score
	visibleFeedback := p.Feedback
	visibleVoiceKey := p.VoiceFeedbackKey
	visibleVoiceMime := p.VoiceFeedbackMime
	visibleVoiceDuration := p.VoiceFeedbackDurationSec
	visibleAnnotatedKey := p.AnnotatedAttachmentKey
	visibleAnnotationsJSON := p.AnnotationsJSON
	visibleGradedAt := p.GradedAt
	visibleAISuggested := p.AISuggestedScore
	visibleImportedMistakeCount := p.ImportedMistakeCount
	if gradePendingRelease {
		visibleScore = nil
		visibleFeedback = nil
		visibleVoiceKey = nil
		visibleVoiceMime = nil
		visibleVoiceDuration = nil
		visibleAnnotatedKey = nil
		visibleAnnotationsJSON = nil
		visibleGradedAt = nil
		visibleAISuggested = nil
		visibleImportedMistakeCount = 0
	}
	item["score"] = visibleScore
	item["feedback"] = visibleFeedback
	item["voiceFeedbackKey"] = visibleVoiceKey
	item["voiceFeedbackMime"] = visibleVoiceMime
	item["voiceFeedbackDurationSec"] = visibleVoiceDuration
	item["annotatedAttachmentKey"] = visibleAnnotatedKey
	item["annotationsJson"] = visibleAnnotationsJSON
	item["submittedAt"] = repository.FormatISOPtr(p.SubmittedAt)
	item["gradedAt"] = repository.FormatISOPtr(visibleGradedAt)
	item["returnedAt"] = repository.FormatISOPtr(p.ReturnedAt)
	item["returnReason"] = p.ReturnReason
	item["startedAt"] = repository.FormatISOPtr(p.StartedAt)
	item["aiSuggestedScore"] = visibleAISuggested
	item["isOverdue"] = st == "pending" && p.Assignment.DueAt.Before(now)
	item["importedMistakeCount"] = visibleImportedMistakeCount
	latePenalty := 0.0
	if p.LatePenaltyApplied != nil {
		latePenalty = *p.LatePenaltyApplied
	}
	item["isLate"] = isLate
	item["latePenaltyApplied"] = latePenalty
	timedOut := p.TimedOut != nil && *p.TimedOut
	exceededSec := 0
	if p.TimeLimitExceededSeconds != nil {
		exceededSec = *p.TimeLimitExceededSeconds
	}
	item["timedOut"] = timedOut
	item["timeLimitExceededSeconds"] = exceededSec
	item["timeoutReason"] = p.TimeoutReason
	item["cloudDraft"] = parseCloudDraftJSON(p.DraftAnswersJSON, p.DraftUpdatedAt)
	item["draftUpdatedAt"] = repository.FormatISOPtr(p.DraftUpdatedAt)

	subContentStr := ""
	if p.SubContent != nil {
		subContentStr = *p.SubContent
	}
	subAttachmentKeys := resolveSubmissionAttachmentKeys(p.SubAttachmentKey, p.SubAttachmentKeysJSON)
	subSource := derefStr(p.SubmissionSource)
	if subSource == "" {
		subSource = "online"
	}
	item["submissionContent"] = subContentStr
	item["submissionAttachmentKey"] = p.SubAttachmentKey
	item["submissionAttachmentKeys"] = subAttachmentKeys
	item["submissionSource"] = subSource

	answers := make([]map[string]any, 0)
	if !isTrivialJSONArrayPtr(p.AnswersJSON) {
		_ = json.Unmarshal([]byte(*p.AnswersJSON), &answers)
		if answers == nil {
			answers = make([]map[string]any, 0)
		}
	}
	item["quizAnswers"] = answers

	flagged := make([]string, 0)
	if !isTrivialJSONArrayPtr(p.FlaggedJSON) {
		_ = json.Unmarshal([]byte(*p.FlaggedJSON), &flagged)
		if flagged == nil {
			flagged = make([]string, 0)
		}
	}
	item["flaggedQuestionIds"] = flagged

	var aiFB any
	if !gradePendingRelease && !isTrivialJSONValuePtr(p.AIFeedbackJSON) {
		_ = json.Unmarshal([]byte(*p.AIFeedbackJSON), &aiFB)
	}
	item["aiFeedback"] = aiFB

	var rubScores any
	if !gradePendingRelease && !isTrivialJSONValuePtr(p.RubricScoresJSON) {
		_ = json.Unmarshal([]byte(*p.RubricScoresJSON), &rubScores)
	}
	if rubScores != nil {
		item["rubricScores"] = rubScores
	}

	if p.RevisionCount != nil {
		item["revisionCount"] = *p.RevisionCount
	} else {
		item["revisionCount"] = 0
	}

	answersReleased := !gradePendingRelease && CanRevealAnswersForStudent(p.Assignment, st, now)
	if st == "graded" && answersReleased {
		// Grade against canonical unshuffled questions so option keys always match.
		canonicalQuestions := make([]AssignmentQuestion, 0)
		if !isTrivialJSONArray(p.Assignment.QuestionsJSON) {
			_ = json.Unmarshal([]byte(p.Assignment.QuestionsJSON), &canonicalQuestions)
		}
		var qScores []QuestionScoreItem
		if !isTrivialJSONArrayPtr(p.QuestionScoresJSON) {
			_ = json.Unmarshal([]byte(*p.QuestionScoresJSON), &qScores)
		}
		item["questionGrades"] = BuildQuestionGradeSummariesWithPolicy(
			canonicalQuestions,
			answers,
			p.Assignment.MultiSelectScoring,
			qScores,
		)
	}

	if p.SubmissionID != nil {
		item["submission"] = map[string]any{
			"id": p.SubmissionID, "status": st, "score": visibleScore, "feedback": visibleFeedback,
			"voiceFeedbackKey": visibleVoiceKey, "voiceFeedbackMime": visibleVoiceMime, "voiceFeedbackDurationSec": visibleVoiceDuration,
			"annotatedAttachmentKey": visibleAnnotatedKey, "annotationsJson": visibleAnnotationsJSON,
			"content": p.SubContent, "attachmentKey": p.SubAttachmentKey, "attachmentKeys": subAttachmentKeys,
			"submissionSource": subSource, "answers": answers,
			"isLate": isLate, "latePenaltyApplied": latePenalty,
			"gradeReleaseStatus": gradeReleaseStatus, "gradePendingRelease": gradePendingRelease,
			"submittedAt": repository.FormatISOPtr(p.SubmittedAt), "gradedAt": repository.FormatISOPtr(visibleGradedAt),
		}
	}
	return item
}

func (s *AssignmentService) ListStudentAssignments(ctx context.Context, student *auth.AuthUser) ([]map[string]any, error) {
	rows, err := s.repo.Pool().Query(
		ctx,
		`SELECT a.id, a.course_id, a.class_id, a.teacher_user_id, a.title_zh, a.title_en,
		        a.description_zh, a.description_en, a.attachment_key, a.due_at, a.publish_at,
		        a.max_score, a.status, a.assignment_type, a.questions_json, a.rubric_json,
		        a.textbook_id, a.chapter_id, a.knowledge_points_json, a.time_limit_minutes,
		        a.target_student_ids_json, a.target_group_ids_json, a.late_policy,
		        a.late_window_minutes, a.late_deduct_percent, a.auto_remind_before_minutes, a.auto_reminded_at,
		        a.answer_release_policy, a.answers_released_at, a.shuffle_questions, a.shuffle_options,
		        a.time_limit_grace_seconds, a.multi_select_scoring,
		        COALESCE(a.grade_release_policy, 'immediate'), a.grades_released_at,
		        COALESCE(a.allow_comments, TRUE),
		        a.created_at,
		        gc.class_name, gc.class_name_en,
		        COALESCE(sc.name_zh, ''), COALESCE(sc.name_en, ''),
		        s.id, s.status, s.score, s.feedback, s.voice_feedback_key, s.voice_feedback_mime, s.voice_feedback_duration_sec,
		        s.content, s.attachment_key, COALESCE(s.attachment_keys_json, '[]'),
		        s.annotated_attachment_key, s.annotations_json, COALESCE(s.submission_source, 'online'),
		        s.answers_json, s.submitted_at, s.graded_at, s.returned_at, s.return_reason, s.revision_count, s.started_at,
		        s.flagged_question_ids_json, s.ai_suggested_score, s.ai_feedback_json, s.rubric_scores_json,
		        s.question_scores_json, s.is_late, s.late_penalty_applied,
		        s.draft_answers_json, s.draft_updated_at, s.timed_out, s.time_limit_exceeded_seconds, s.timeout_reason,
		        COALESCE(s.grade_release_status, 'released'), s.grade_released_at,
		        COALESCE((SELECT COUNT(*)::int FROM submission_versions sv WHERE sv.submission_id = s.id), 0),
		        COALESCE(sm.mistake_count, 0),
		        ado.extended_due_at, COALESCE(ado.waive_late_penalty, TRUE), COALESCE(ado.reason, '')
		 FROM class_enrollments ce
		 JOIN grades_classes gc ON gc.id = ce.class_id
		 JOIN assignments a ON a.class_id = ce.class_id
		 LEFT JOIN subjects_courses sc ON sc.id = a.course_id
		 LEFT JOIN submissions s ON s.assignment_id = a.id AND s.student_user_id = ce.student_user_id
		 LEFT JOIN assignment_due_overrides ado ON ado.assignment_id = a.id AND ado.student_user_id = ce.student_user_id
		 LEFT JOIN (
		   SELECT submission_id, COUNT(*)::int AS mistake_count
		   FROM student_mistakes
		   WHERE student_user_id = $1 AND submission_id IS NOT NULL
		   GROUP BY submission_id
		 ) sm ON sm.submission_id = s.id
		 WHERE ce.student_user_id = $1 AND a.deleted_at IS NULL AND a.status != 'draft'
		   AND (a.publish_at IS NULL OR a.publish_at <= NOW())
		   AND (a.target_student_ids_json = '[]' OR a.target_student_ids_json::jsonb ? $1)
		 ORDER BY COALESCE(ado.extended_due_at, a.due_at) ASC LIMIT 100`,
		student.ID,
	)
	if err != nil {
		return nil, apierror.Internal("Failed to list student assignments")
	}
	defer rows.Close()

	now := time.Now().UTC()
	out := make([]map[string]any, 0)
	for rows.Next() {
		var (
			a                                                                                    repository.AssignmentRecord
			cname, cnameEn, courseNameZh, courseNameEn                                           string
			subID, subStatus, fb, voiceKey, voiceMime, subContent, subAttKey, subAttKeysJSON, annAttKey, annJSON, subSource, ansJSON, retReason *string
			flaggedJSON, aiFBJSON, rubScoresJSON, qScoresJSON                                    *string
			draftAnswersJSON, timeoutReason, gradeReleaseStatus                                  *string
			score, aiScore, latePenalty                                                          *float64
			subAt, gradAt, retAt, startAt, draftUpdatedAt, gradeReleasedAt, extendedDueAt        *time.Time
			voiceDuration, revCount, exceededSec                                                 *int
			isLate, timedOut                                                                     *bool
			waiveLatePenalty                                                                     bool
			extensionReason                                                                      string
			versionCount, importedMistakeCount                                                   int
		)
		if rows.Scan(
			&a.ID, &a.CourseID, &a.ClassID, &a.TeacherUserID, &a.TitleZh, &a.TitleEn,
			&a.DescriptionZh, &a.DescriptionEn, &a.AttachmentKey, &a.DueAt, &a.PublishAt,
			&a.MaxScore, &a.Status, &a.AssignmentType, &a.QuestionsJSON, &a.RubricJSON,
			&a.TextbookID, &a.ChapterID, &a.KnowledgePtsJSON, &a.TimeLimitMinutes,
			&a.TargetStudentIDsJSON, &a.TargetGroupIDsJSON, &a.LatePolicy,
			&a.LateWindowMinutes, &a.LateDeductPercent, &a.AutoRemindBeforeMinutes, &a.AutoRemindedAt,
			&a.AnswerReleasePolicy, &a.AnswersReleasedAt, &a.ShuffleQuestions, &a.ShuffleOptions,
			&a.TimeLimitGraceSeconds, &a.MultiSelectScoring,
			&a.GradeReleasePolicy, &a.GradesReleasedAt,
			&a.AllowComments,
			&a.CreatedAt,
			&cname, &cnameEn, &courseNameZh, &courseNameEn,
			&subID, &subStatus, &score, &fb, &voiceKey, &voiceMime, &voiceDuration, &subContent, &subAttKey, &subAttKeysJSON, &annAttKey, &annJSON, &subSource,
			&ansJSON, &subAt, &gradAt, &retAt, &retReason, &revCount, &startAt,
			&flaggedJSON, &aiScore, &aiFBJSON, &rubScoresJSON,
			&qScoresJSON, &isLate, &latePenalty,
			&draftAnswersJSON, &draftUpdatedAt, &timedOut, &exceededSec, &timeoutReason,
			&gradeReleaseStatus, &gradeReleasedAt, &versionCount,
			&importedMistakeCount,
			&extendedDueAt, &waiveLatePenalty, &extensionReason,
		) != nil {
			continue
		}
		if !isAssignmentVisibleToStudent(a.TargetStudentIDsJSON, student.ID) {
			continue
		}
		var dueOverride *repository.AssignmentDueOverrideRecord
		if extendedDueAt != nil {
			dueOverride = &repository.AssignmentDueOverrideRecord{
				AssignmentID:     a.ID,
				StudentUserID:    student.ID,
				ExtendedDueAt:    *extendedDueAt,
				WaiveLatePenalty: waiveLatePenalty,
				Reason:           extensionReason,
			}
		}
		item := s.BuildStudentAssignmentItem(StudentAssignmentRowParams{
			Assignment:               a,
			Student:                  student,
			DueOverride:              dueOverride,
			ClassName:                cname,
			ClassNameEn:              cnameEn,
			CourseNameZh:             courseNameZh,
			CourseNameEn:             courseNameEn,
			SubmissionID:             subID,
			SubmissionStatus:         subStatus,
			Score:                    score,
			Feedback:                 fb,
			VoiceFeedbackKey:         voiceKey,
			VoiceFeedbackMime:        voiceMime,
			VoiceFeedbackDurationSec: voiceDuration,
			SubContent:               subContent,
			SubAttachmentKey:         subAttKey,
			SubAttachmentKeysJSON:    subAttKeysJSON,
			AnnotatedAttachmentKey:   annAttKey,
			AnnotationsJSON:          annJSON,
			SubmissionSource:         subSource,
			AnswersJSON:              ansJSON,
			SubmittedAt:              subAt,
			GradedAt:                 gradAt,
			ReturnedAt:               retAt,
			ReturnReason:             retReason,
			RevisionCount:            revCount,
			StartedAt:                startAt,
			FlaggedJSON:              flaggedJSON,
			AISuggestedScore:         aiScore,
			AIFeedbackJSON:           aiFBJSON,
			RubricScoresJSON:         rubScoresJSON,
			QuestionScoresJSON:       qScoresJSON,
			IsLate:                   isLate,
			LatePenaltyApplied:       latePenalty,
			DraftAnswersJSON:         draftAnswersJSON,
			DraftUpdatedAt:           draftUpdatedAt,
			TimedOut:                 timedOut,
			TimeLimitExceededSeconds: exceededSec,
			TimeoutReason:            timeoutReason,
			GradeReleaseStatus:       gradeReleaseStatus,
			GradeReleasedAt:          gradeReleasedAt,
			VersionCount:             versionCount,
			ImportedMistakeCount:     importedMistakeCount,
			Now:                      now,
		})
		out = append(out, item)
	}
	return out, nil
}

// StudentMistakeSubjectRow holds per-subject mistake counts for progress mastery aggregation.
type StudentMistakeSubjectRow struct {
	CourseID *string
	Subject  string
	Total    int
	Mastered int
}

// StudentMistakeSummaryInput holds aggregated mistake & practice counts for StudentProgressResponse.
type StudentMistakeSummaryInput struct {
	Total                     int
	Unmastered                int
	Reviewing                 int
	Mastered                  int
	DueCount                  int
	PracticeSessionsCompleted int
	BySubject                 []StudentMistakeSubjectRow
}

// ComputeStudyStreak calculates consecutive natural days of study ending today or yesterday
// in now's timezone location. Returns (0, false) if there is no activity today or yesterday.
func ComputeStudyStreak(activeDates map[string]struct{}, now time.Time) (int, bool) {
	if len(activeDates) == 0 {
		return 0, false
	}
	loc := now.Location()
	if loc == nil {
		loc = time.UTC
	}
	todayLocal := now.In(loc)
	todayKey := todayLocal.Format("2006-01-02")
	yesterdayKey := todayLocal.AddDate(0, 0, -1).Format("2006-01-02")

	_, checkedInToday := activeDates[todayKey]
	var cursor time.Time
	if checkedInToday {
		cursor = todayLocal
	} else if _, ok := activeDates[yesterdayKey]; ok {
		cursor = todayLocal.AddDate(0, 0, -1)
	} else {
		return 0, false
	}

	streak := 0
	for {
		key := cursor.Format("2006-01-02")
		if _, ok := activeDates[key]; !ok {
			break
		}
		streak++
		cursor = cursor.AddDate(0, 0, -1)
	}
	return streak, checkedInToday
}

// StudentDailyGoalSummary represents real same-day goal progress (auto-resets each day).
type StudentDailyGoalSummary struct {
	Completed                 int `json:"completed"`
	Total                     int `json:"total"`
	CompletedAssignmentsToday int `json:"completedAssignmentsToday"`
	ReviewedMistakesToday     int `json:"reviewedMistakesToday"`
	DueAssignmentsToday       int `json:"dueAssignmentsToday"`
	ReturnedAssignments       int `json:"returnedAssignments"`
	DueMistakesToday          int `json:"dueMistakesToday"`
}

// ComputeDailyGoal computes same-day completion progress in now's timezone location from today's submissions,
// today's mistake reviews, due-today/overdue pending assignments, returned assignments, and due mistakes.
func ComputeDailyGoal(
	assignments []map[string]any,
	reviewedMistakesToday int,
	dueMistakesNow int,
	now time.Time,
) StudentDailyGoalSummary {
	loc := now.Location()
	if loc == nil {
		loc = time.UTC
	}
	todayLocal := now.In(loc)
	todayPrefix := todayLocal.Format("2006-01-02")
	endOfToday := time.Date(todayLocal.Year(), todayLocal.Month(), todayLocal.Day(), 23, 59, 59, 999999999, loc)

	isSubmittedToday := func(raw string) bool {
		if raw == "" {
			return false
		}
		if ts := parseISOOrDefault(raw, time.Time{}); !ts.IsZero() {
			return ts.In(loc).Format("2006-01-02") == todayPrefix
		}
		return strings.HasPrefix(raw, todayPrefix)
	}

	completedAsgToday := 0
	dueAsgToday := 0
	returnedAsg := 0

	for _, a := range assignments {
		st, _ := a["submissionStatus"].(string)
		switch st {
		case "returned":
			returnedAsg++
		case "pending":
			if dueStr, ok := a["dueAt"].(string); ok && dueStr != "" {
				if dueTime := parseISOOrDefault(dueStr, time.Time{}); !dueTime.IsZero() && !dueTime.After(endOfToday) {
					dueAsgToday++
				}
			}
		case "submitted", "graded", "late":
			if subStr, ok := a["submittedAt"].(*string); ok && subStr != nil && isSubmittedToday(*subStr) {
				completedAsgToday++
			} else if subStrVal, ok := a["submittedAt"].(string); ok && isSubmittedToday(subStrVal) {
				completedAsgToday++
			}
		}
	}

	if reviewedMistakesToday < 0 {
		reviewedMistakesToday = 0
	}
	if dueMistakesNow < 0 {
		dueMistakesNow = 0
	}

	completed := completedAsgToday + reviewedMistakesToday
	remaining := dueAsgToday + returnedAsg + dueMistakesNow
	total := completed + remaining

	return StudentDailyGoalSummary{
		Completed:                 completed,
		Total:                     total,
		CompletedAssignmentsToday: completedAsgToday,
		ReviewedMistakesToday:     reviewedMistakesToday,
		DueAssignmentsToday:       dueAsgToday,
		ReturnedAssignments:       returnedAsg,
		DueMistakesToday:          dueMistakesNow,
	}
}

// studentAssignmentScoreSummary holds the minimal projection needed for student progress aggregation
// without scanning or unmarshaling large assignment/submission text or JSON columns.
type studentAssignmentScoreSummary struct {
	ID               string
	CourseID         string
	CourseNameZh     string
	CourseNameEn     string
	TitleZh          string
	TitleEn          string
	DueAtStr         string
	MaxScore         int
	SubmissionStatus string
	Score            *float64
	GradedAtStr      string
	IsOverdue        bool
}

func extractStudentAssignmentScoreSummaries(asgs []map[string]any) []studentAssignmentScoreSummary {
	summaries := make([]studentAssignmentScoreSummary, 0, len(asgs))
	for _, a := range asgs {
		st, _ := a["submissionStatus"].(string)
		isOverdue, _ := a["isOverdue"].(bool)
		courseID, _ := a["courseId"].(string)
		courseNameZh, _ := a["courseNameZh"].(string)
		courseNameEn, _ := a["courseNameEn"].(string)
		asgID, _ := a["id"].(string)
		titleZh, _ := a["titleZh"].(string)
		titleEn, _ := a["titleEn"].(string)
		maxScore, _ := a["maxScore"].(int)
		dueAtStr, _ := a["dueAt"].(string)
		var score *float64
		if sc, ok := a["score"].(*float64); ok {
			score = sc
		}
		gradedAtStr := ""
		if gPtr, ok := a["gradedAt"].(*string); ok && gPtr != nil {
			gradedAtStr = *gPtr
		} else if gStr, ok := a["gradedAt"].(string); ok {
			gradedAtStr = gStr
		}
		summaries = append(summaries, studentAssignmentScoreSummary{
			ID:               asgID,
			CourseID:         courseID,
			CourseNameZh:     courseNameZh,
			CourseNameEn:     courseNameEn,
			TitleZh:          titleZh,
			TitleEn:          titleEn,
			DueAtStr:         dueAtStr,
			MaxScore:         maxScore,
			SubmissionStatus: st,
			Score:            score,
			GradedAtStr:      gradedAtStr,
			IsOverdue:        isOverdue,
		})
	}
	return summaries
}

// BuildStudentProgressPayload builds the full StudentProgressResponse payload (with backward-compatible aliases).
func BuildStudentProgressPayload(
	asgs []map[string]any,
	mistakes StudentMistakeSummaryInput,
	attendanceRecords []repository.AttendanceItem,
	classScorePercents []float64,
) map[string]any {
	return computeStudentProgressFromSummaries(
		extractStudentAssignmentScoreSummaries(asgs),
		mistakes,
		attendanceRecords,
		classScorePercents,
	)
}

func computeStudentProgressFromAssignments(
	asgs []map[string]any,
	mistakes StudentMistakeSummaryInput,
	attendanceRecords []repository.AttendanceItem,
	classScorePercents []float64,
) map[string]any {
	return BuildStudentProgressPayload(asgs, mistakes, attendanceRecords, classScorePercents)
}

func computeStudentProgressFromSummaries(
	summaries []studentAssignmentScoreSummary,
	mistakes StudentMistakeSummaryInput,
	attendanceRecords []repository.AttendanceItem,
	classScorePercents []float64,
) map[string]any {
	totalAssignments := len(summaries)
	completedAssignments := 0
	gradedAssignments := 0
	pendingAssignments := 0
	returnedAssignments := 0
	overdueAssignments := 0

	type trendEntry struct {
		assignmentID string
		titleZh      string
		titleEn      string
		subject      string
		score        float64
		maxScore     int
		percent      float64
		gradedAt     string
		sortKey      string
	}
	trendEntries := make([]trendEntry, 0)

	type subjAgg struct {
		courseID         string
		subject          string
		subjectEn        string
		scoreSum         float64
		gradedCount      int
		mistakesTotal    int
		mistakesMastered int
	}
	subjByKey := make(map[string]*subjAgg)
	subjKeyByCourseID := make(map[string]string)

	ensureSubj := func(courseID, nameZh, nameEn string) *subjAgg {
		key := strings.TrimSpace(courseID)
		if key == "" {
			key = strings.TrimSpace(nameZh)
		}
		if key == "" {
			key = strings.TrimSpace(nameEn)
		}
		if key == "" {
			key = "综合"
		}
		if existing, ok := subjByKey[key]; ok {
			if existing.subject == "" && nameZh != "" {
				existing.subject = nameZh
			}
			if existing.subjectEn == "" && nameEn != "" {
				existing.subjectEn = nameEn
			}
			return existing
		}
		sName := strings.TrimSpace(nameZh)
		if sName == "" {
			sName = strings.TrimSpace(nameEn)
		}
		if sName == "" {
			sName = "综合"
		}
		sNameEn := strings.TrimSpace(nameEn)
		if sNameEn == "" {
			sNameEn = sName
		}
		agg := &subjAgg{
			courseID:  strings.TrimSpace(courseID),
			subject:   sName,
			subjectEn: sNameEn,
		}
		subjByKey[key] = agg
		if agg.courseID != "" {
			subjKeyByCourseID[agg.courseID] = key
		}
		return agg
	}

	for _, a := range summaries {
		switch a.SubmissionStatus {
		case "graded":
			completedAssignments++
			gradedAssignments++
		case "submitted", "late":
			completedAssignments++
		case "returned":
			returnedAssignments++
			pendingAssignments++
		default:
			pendingAssignments++
		}
		if a.IsOverdue {
			overdueAssignments++
		}

		if a.CourseID != "" || a.CourseNameZh != "" || a.CourseNameEn != "" {
			agg := ensureSubj(a.CourseID, a.CourseNameZh, a.CourseNameEn)
			if a.Score != nil && a.MaxScore > 0 {
				pct := round2((*a.Score / float64(a.MaxScore)) * 100.0)
				agg.scoreSum += pct
				agg.gradedCount++

				gradedAtStr := a.GradedAtStr
				if gradedAtStr == "" {
					gradedAtStr = a.DueAtStr
				}
				trendEntries = append(trendEntries, trendEntry{
					assignmentID: a.ID,
					titleZh:      a.TitleZh,
					titleEn:      a.TitleEn,
					subject:      agg.subject,
					score:        *a.Score,
					maxScore:     a.MaxScore,
					percent:      pct,
					gradedAt:     gradedAtStr,
					sortKey:      gradedAtStr,
				})
			}
		} else if a.Score != nil && a.MaxScore > 0 {
			pct := round2((*a.Score / float64(a.MaxScore)) * 100.0)
			gradedAtStr := a.GradedAtStr
			if gradedAtStr == "" {
				gradedAtStr = a.DueAtStr
			}
			trendEntries = append(trendEntries, trendEntry{
				assignmentID: a.ID,
				titleZh:      a.TitleZh,
				titleEn:      a.TitleEn,
				subject:      "综合",
				score:        *a.Score,
				maxScore:     a.MaxScore,
				percent:      pct,
				gradedAt:     gradedAtStr,
				sortKey:      gradedAtStr,
			})
		}
	}

	// Merge per-subject mistake counts
	for _, mr := range mistakes.BySubject {
		var agg *subjAgg
		if mr.CourseID != nil && *mr.CourseID != "" {
			if k, ok := subjKeyByCourseID[*mr.CourseID]; ok {
				agg = subjByKey[k]
			}
		}
		if agg == nil {
			// Try matching by subject name
			trimmed := strings.TrimSpace(mr.Subject)
			for _, candidate := range subjByKey {
				if trimmed != "" && (candidate.subject == trimmed || candidate.subjectEn == trimmed) {
					agg = candidate
					break
				}
			}
		}
		if agg == nil {
			cid := ""
			if mr.CourseID != nil {
				cid = *mr.CourseID
			}
			agg = ensureSubj(cid, mr.Subject, mr.Subject)
		}
		agg.mistakesTotal += mr.Total
		agg.mistakesMastered += mr.Mastered
	}

	slices.SortFunc(trendEntries, func(a, b trendEntry) int {
		if c := cmp.Compare(a.sortKey, b.sortKey); c != 0 {
			return c
		}
		return cmp.Compare(a.assignmentID, b.assignmentID)
	})

	scoreTrend := make([]map[string]any, 0, len(trendEntries))
	gradedPercents := make([]float64, 0, len(trendEntries))
	for _, te := range trendEntries {
		gradedPercents = append(gradedPercents, te.percent)
		scoreTrend = append(scoreTrend, map[string]any{
			"assignmentId": te.assignmentID,
			"titleZh":      te.titleZh,
			"titleEn":      te.titleEn,
			"subject":      te.subject,
			"score":        te.score,
			"maxScore":     te.maxScore,
			"percent":      te.percent,
			"gradedAt":     te.gradedAt,
		})
	}

	subjectKeys := make([]string, 0, len(subjByKey))
	for k := range subjByKey {
		subjectKeys = append(subjectKeys, k)
	}
	slices.Sort(subjectKeys)

	subjectMastery := make([]map[string]any, 0, len(subjectKeys))
	masterySum := 0.0
	for _, k := range subjectKeys {
		agg := subjByKey[k]
		var avgPct *float64
		if agg.gradedCount > 0 {
			v := round2(agg.scoreSum / float64(agg.gradedCount))
			avgPct = &v
		}
		var mistakeRate *float64
		if agg.mistakesTotal > 0 {
			v := round2((float64(agg.mistakesMastered) / float64(agg.mistakesTotal)) * 100.0)
			mistakeRate = &v
		}
		masteryPct := 0.0
		switch {
		case avgPct != nil && mistakeRate != nil:
			masteryPct = round2((*avgPct)*0.7 + (*mistakeRate)*0.3)
		case avgPct != nil:
			masteryPct = *avgPct
		case mistakeRate != nil:
			masteryPct = *mistakeRate
		}
		masterySum += masteryPct
		item := map[string]any{
			"subject":             agg.subject,
			"subjectEn":           agg.subjectEn,
			"gradedCount":         agg.gradedCount,
			"averageScorePercent": avgPct,
			"mistakesTotal":       agg.mistakesTotal,
			"mistakesMastered":    agg.mistakesMastered,
			"masteryPercent":      masteryPct,
		}
		if agg.courseID != "" {
			item["courseId"] = agg.courseID
		}
		subjectMastery = append(subjectMastery, item)
	}

	completionRate := 0.0
	if totalAssignments > 0 {
		completionRate = round2((float64(completedAssignments) / float64(totalAssignments)) * 100.0)
	}

	var averageScorePercent *float64
	if len(gradedPercents) > 0 {
		sum := 0.0
		for _, p := range gradedPercents {
			sum += p
		}
		v := round2(sum / float64(len(gradedPercents)))
		averageScorePercent = &v
	}

	mistakeMasteryRate := 0.0
	if mistakes.Total > 0 {
		mistakeMasteryRate = round2((float64(mistakes.Mastered) / float64(mistakes.Total)) * 100.0)
	}

	overallMasteryPercent := 0.0
	if len(subjectMastery) > 0 {
		overallMasteryPercent = round2(masterySum / float64(len(subjectMastery)))
	} else if averageScorePercent != nil {
		overallMasteryPercent = *averageScorePercent
	} else if mistakes.Total > 0 {
		overallMasteryPercent = mistakeMasteryRate
	}

	// Attendance summary
	attTotal := len(attendanceRecords)
	attPresent, attLate, attAbsent, attExcused := 0, 0, 0, 0
	for _, rec := range attendanceRecords {
		switch rec.Status {
		case "present":
			attPresent++
		case "late":
			attLate++
		case "absent":
			attAbsent++
		case "excused":
			attExcused++
		}
	}
	attRate := 100.0
	if attTotal > 0 {
		attRate = round2((float64(attPresent+attLate) / float64(attTotal)) * 100.0)
	}
	recentAtt := attendanceRecords
	if recentAtt == nil {
		recentAtt = make([]repository.AttendanceItem, 0)
	} else if len(recentAtt) > 10 {
		recentAtt = recentAtt[:10]
	}

	dist := ComputeScoreDistribution(gradedPercents)
	trendStats := ComputeScoreTrendRegression(gradedPercents)
	classDist := ComputeScoreDistribution(classScorePercents)

	return map[string]any{
		"overview": map[string]any{
			"totalAssignments":      totalAssignments,
			"completedAssignments":  completedAssignments,
			"completedCount":        completedAssignments,
			"gradedAssignments":     gradedAssignments,
			"pendingAssignments":    pendingAssignments,
			"pendingCount":          pendingAssignments,
			"returnedAssignments":   returnedAssignments,
			"returnedCount":         returnedAssignments,
			"overdueAssignments":    overdueAssignments,
			"completionRate":        completionRate,
			"averageScorePercent":   averageScorePercent,
			"avgScore":              averageScorePercent,
			"overallMasteryPercent": overallMasteryPercent,
		},
		"subjectMastery": subjectMastery,
		"scoreTrend":     scoreTrend,
		"mistakesSummary": map[string]any{
			"total":                     mistakes.Total,
			"unmastered":                mistakes.Unmastered,
			"reviewing":                 mistakes.Reviewing,
			"mastered":                  mistakes.Mastered,
			"dueCount":                  mistakes.DueCount,
			"masteryRate":               mistakeMasteryRate,
			"practiceSessionsCompleted": mistakes.PracticeSessionsCompleted,
		},
		"attendance": map[string]any{
			"total":          attTotal,
			"present":        attPresent,
			"late":           attLate,
			"absent":         attAbsent,
			"excused":        attExcused,
			"attendanceRate": attRate,
			"recent":         recentAtt,
		},
		"statistics":                 dist,
		"scoreTrendStats":            trendStats,
		"classAnonymousDistribution": classDist,
		// Backward-compatible legacy aliases
		"assignmentStats": map[string]any{
			"total":        totalAssignments,
			"completed":    completedAssignments,
			"pending":      pendingAssignments,
			"returned":     returnedAssignments,
			"gradedCount":  len(gradedPercents),
			"distribution": dist,
			"trend":        trendStats,
		},
		"mistakeStats": map[string]any{
			"total":    mistakes.Total,
			"mastered": mistakes.Mastered,
			"dueCount": mistakes.DueCount,
		},
	}
}

func (s *AssignmentService) listStudentAssignmentScoreSummaries(ctx context.Context, studentID string) ([]studentAssignmentScoreSummary, error) {
	if s.hubHooks != nil && s.hubHooks.listAssignmentSummary != nil {
		return s.hubHooks.listAssignmentSummary(ctx, studentID)
	}
	rows, err := s.repo.Pool().Query(
		ctx,
		`SELECT a.id, a.course_id,
		        COALESCE(sc.name_zh, ''), COALESCE(sc.name_en, ''),
		        a.title_zh, a.title_en, a.due_at, a.max_score,
		        s.status, s.score, s.graded_at, COALESCE(s.grade_release_status, 'released'), COALESCE(s.is_late, FALSE)
		 FROM class_enrollments ce
		 JOIN grades_classes gc ON gc.id = ce.class_id
		 JOIN assignments a ON a.class_id = ce.class_id
		 LEFT JOIN subjects_courses sc ON sc.id = a.course_id
		 LEFT JOIN submissions s ON s.assignment_id = a.id AND s.student_user_id = ce.student_user_id
		 WHERE ce.student_user_id = $1 AND a.deleted_at IS NULL AND a.status != 'draft'
		   AND (a.publish_at IS NULL OR a.publish_at <= NOW())
		   AND (a.target_student_ids_json = '[]' OR a.target_student_ids_json::jsonb ? $1)
		 ORDER BY a.due_at ASC LIMIT 100`,
		studentID,
	)
	if err != nil {
		return nil, apierror.Internal("Failed to list student assignment score summaries")
	}
	defer rows.Close()

	now := time.Now().UTC()
	out := make([]studentAssignmentScoreSummary, 0)
	for rows.Next() {
		var (
			rec        studentAssignmentScoreSummary
			dueAt      time.Time
			subStatus  *string
			gradedAt   *time.Time
			releaseSt  *string
			isLateFlag bool
		)
		if rows.Scan(
			&rec.ID, &rec.CourseID,
			&rec.CourseNameZh, &rec.CourseNameEn,
			&rec.TitleZh, &rec.TitleEn, &dueAt, &rec.MaxScore,
			&subStatus, &rec.Score, &gradedAt, &releaseSt, &isLateFlag,
		) != nil {
			continue
		}
		rawSt := "pending"
		if subStatus != nil && *subStatus != "" {
			rawSt = *subStatus
		}
		st, pendingRelease := EffectiveStatusForStudentOrParent(rawSt, derefStr(releaseSt), isLateFlag)
		if pendingRelease {
			rec.Score = nil
			gradedAt = nil
		}
		rec.SubmissionStatus = st
		rec.DueAtStr = repository.FormatISO(dueAt)
		if gPtr := repository.FormatISOPtr(gradedAt); gPtr != nil {
			rec.GradedAtStr = *gPtr
		}
		rec.IsOverdue = st == "pending" && dueAt.Before(now)
		out = append(out, rec)
	}
	return out, nil
}

func (s *AssignmentService) queryStudentMistakeSummary(ctx context.Context, studentID string) StudentMistakeSummaryInput {
	if s.hubHooks != nil && s.hubHooks.queryMistakes != nil {
		return s.hubHooks.queryMistakes(ctx, studentID)
	}
	var (
		out                       StudentMistakeSummaryInput
		practiceSessionsCompleted int
		bySubject                 []StudentMistakeSubjectRow
	)
	pool := s.repo.Pool()
	g := observability.NewSafeGroup(ctx, "assignment_class_overview")
	g.Go(func() error {
		_ = pool.QueryRow(
			ctx,
			`SELECT COUNT(*),
			        COUNT(*) FILTER (WHERE mastery_status = 'unmastered'),
			        COUNT(*) FILTER (WHERE mastery_status = 'reviewing'),
			        COUNT(*) FILTER (WHERE mastery_status = 'mastered'),
			        COUNT(*) FILTER (WHERE mastery_status != 'mastered' AND (due_at IS NULL OR due_at <= NOW()))
			 FROM student_mistakes WHERE student_user_id = $1`,
			studentID,
		).Scan(&out.Total, &out.Unmastered, &out.Reviewing, &out.Mastered, &out.DueCount)
		return nil
	})
	g.Go(func() error {
		_ = pool.QueryRow(
			ctx,
			`SELECT COUNT(*) FROM student_practice_sessions WHERE student_user_id = $1 AND status = 'completed'`,
			studentID,
		).Scan(&practiceSessionsCompleted)
		return nil
	})
	g.Go(func() error {
		if rows, err := pool.Query(
			ctx,
			`SELECT course_id, subject, COUNT(*), COUNT(*) FILTER (WHERE mastery_status = 'mastered')
			 FROM student_mistakes
			 WHERE student_user_id = $1
			 GROUP BY course_id, subject`,
			studentID,
		); err == nil {
			for rows.Next() {
				var r StudentMistakeSubjectRow
				if rows.Scan(&r.CourseID, &r.Subject, &r.Total, &r.Mastered) == nil {
					bySubject = append(bySubject, r)
				}
			}
			rows.Close()
		}
		return nil
	})
	_ = g.Wait()
	out.PracticeSessionsCompleted = practiceSessionsCompleted
	out.BySubject = bySubject
	return out
}

func (s *AssignmentService) queryStudentAttendanceRecords(ctx context.Context, studentID string) []repository.AttendanceItem {
	if s.hubHooks != nil && s.hubHooks.queryAttendance != nil {
		res := s.hubHooks.queryAttendance(ctx, studentID)
		if res == nil {
			return make([]repository.AttendanceItem, 0)
		}
		return res
	}
	attRecords := make([]repository.AttendanceItem, 0)
	if attRows, err := s.repo.Pool().Query(
		ctx,
		`SELECT ar.id, ar.class_id, ar.student_user_id, ar.record_date,
		        COALESCE(ar.timetable_slot_id, ''), COALESCE(ar.period_label, ''),
		        ar.status, ar.note_zh, ar.note_en,
		        u.display_name, u.display_name_en
		 FROM attendance_records ar
		 JOIN users u ON u.id = ar.student_user_id
		 WHERE ar.student_user_id = $1
		 ORDER BY ar.record_date DESC, ar.created_at DESC, ar.id DESC
		 LIMIT 100`,
		studentID,
	); err == nil {
		for attRows.Next() {
			var item repository.AttendanceItem
			if attRows.Scan(
				&item.ID, &item.ClassID, &item.StudentID, &item.RecordDate,
				&item.TimetableSlotID, &item.PeriodLabel,
				&item.Status, &item.NoteZh, &item.NoteEn, &item.StudentName, &item.StudentNameEn,
			) == nil {
				attRecords = append(attRecords, item)
			}
		}
		attRows.Close()
	}
	return attRecords
}

func (s *AssignmentService) queryClassBenchmarkPercents(ctx context.Context, classIDs []string) []float64 {
	if len(classIDs) == 0 {
		return make([]float64, 0)
	}
	if s.hubHooks != nil && s.hubHooks.queryClassPercents != nil {
		res := s.hubHooks.queryClassPercents(ctx, classIDs)
		if res == nil {
			return make([]float64, 0)
		}
		return res
	}
	classPercents := make([]float64, 0)
	if cRows, err := s.repo.Pool().Query(
		ctx,
		`SELECT (s.score / a.max_score) * 100.0
		 FROM submissions s
		 JOIN assignments a ON a.id = s.assignment_id
		 WHERE a.class_id = ANY($1)
		   AND a.deleted_at IS NULL
		   AND a.status != 'draft'
		   AND s.score IS NOT NULL
		   AND COALESCE(s.grade_release_status, 'released') = 'released'
		   AND a.max_score > 0
		 LIMIT 500`,
		classIDs,
	); err == nil {
		for cRows.Next() {
			var pct float64
			if cRows.Scan(&pct) == nil {
				classPercents = append(classPercents, round2(pct))
			}
		}
		cRows.Close()
	}
	return classPercents
}

// StudentKnowledgeMasteryNode represents a single observed BKT node for StudentHub.
type StudentKnowledgeMasteryNode struct {
	NodeID       string  `json:"nodeId"`
	SubjectCode  string  `json:"subjectCode"`
	SubjectZh    string  `json:"subjectZh"`
	SubjectEn    string  `json:"subjectEn"`
	NameZh       string  `json:"nameZh"`
	NameEn       string  `json:"nameEn"`
	PKnow        float64 `json:"pKnow"`
	MasteryBand  string  `json:"masteryBand"`
	Status       string  `json:"status"` // "mastered" | "in_progress" | "upcoming"
	Attempts     int     `json:"attempts"`
	CorrectCount int     `json:"correctCount"`
	LastEventAt  string  `json:"lastEventAt,omitempty"`
}

// StudentSubjectBKTSummary aggregates BKT mastery across observed nodes per subject.
type StudentSubjectBKTSummary struct {
	SubjectCode     string  `json:"subjectCode"`
	SubjectZh       string  `json:"subjectZh"`
	SubjectEn       string  `json:"subjectEn"`
	AveragePKnow    float64 `json:"averagePKnow"`
	MasteredCount   int     `json:"masteredCount"`
	InProgressCount int     `json:"inProgressCount"`
	ObservedNodes   int     `json:"observedNodes"`
	TotalAttempts   int     `json:"totalAttempts"`
	Status          string  `json:"status"` // "mastered" | "in_progress" | "upcoming"
}

// StudentKnowledgeMasterySummary is the real BKT aggregation returned by GetStudentHub.
type StudentKnowledgeMasterySummary struct {
	TotalNodes      int                           `json:"totalNodes"`
	MasteredCount   int                           `json:"masteredCount"`
	DevelopingCount int                           `json:"developingCount"`
	WeakCount       int                           `json:"weakCount"`
	AveragePKnow    float64                       `json:"averagePKnow"`
	Nodes           []StudentKnowledgeMasteryNode `json:"nodes"`
	Subjects        []StudentSubjectBKTSummary    `json:"subjects"`
}

// ClassifyNodeMasteryPathStatus maps BKT probability & attempt count to overview path status.
func ClassifyNodeMasteryPathStatus(pKnow float64, attempts int) string {
	if attempts <= 0 {
		return "upcoming"
	}
	if pKnow >= MasteryThresholdMastered {
		return "mastered"
	}
	return "in_progress"
}

// BuildStudentKnowledgeMasterySummary aggregates node-level BKT records into hub summary.
func BuildStudentKnowledgeMasterySummary(nodes []StudentKnowledgeMasteryNode) StudentKnowledgeMasterySummary {
	summary := StudentKnowledgeMasterySummary{
		Nodes:    make([]StudentKnowledgeMasteryNode, 0, len(nodes)),
		Subjects: make([]StudentSubjectBKTSummary, 0),
	}
	if len(nodes) == 0 {
		return summary
	}

	type subjAcc struct {
		item    StudentSubjectBKTSummary
		pSum    float64
		obsCnt  int
		allMast bool
	}
	subjMap := make(map[string]*subjAcc)
	var totalPKnow float64
	var observedTotal int

	for _, n := range nodes {
		n.MasteryBand = ClassifyMasteryBand(n.PKnow)
		n.Status = ClassifyNodeMasteryPathStatus(n.PKnow, n.Attempts)
		summary.Nodes = append(summary.Nodes, n)

		if n.Attempts > 0 {
			observedTotal++
			totalPKnow += n.PKnow
			switch n.MasteryBand {
			case "mastered":
				summary.MasteredCount++
			case "developing":
				summary.DevelopingCount++
			default:
				summary.WeakCount++
			}
		}

		key := strings.ToLower(strings.TrimSpace(n.SubjectCode))
		if key == "" {
			key = strings.TrimSpace(n.SubjectZh)
		}
		acc, ok := subjMap[key]
		if !ok {
			acc = &subjAcc{
				item: StudentSubjectBKTSummary{
					SubjectCode: n.SubjectCode,
					SubjectZh:   n.SubjectZh,
					SubjectEn:   n.SubjectEn,
				},
				allMast: true,
			}
			subjMap[key] = acc
		}
		if n.Attempts > 0 {
			acc.obsCnt++
			acc.pSum += n.PKnow
			acc.item.TotalAttempts += n.Attempts
			if n.Status == "mastered" {
				acc.item.MasteredCount++
			} else {
				acc.item.InProgressCount++
				acc.allMast = false
			}
		}
	}

	summary.TotalNodes = observedTotal
	if observedTotal > 0 {
		summary.AveragePKnow = math.Round((totalPKnow/float64(observedTotal))*1000) / 1000
	}

	for _, acc := range subjMap {
		acc.item.ObservedNodes = acc.obsCnt
		if acc.obsCnt == 0 {
			acc.item.Status = "upcoming"
		} else {
			acc.item.AveragePKnow = math.Round((acc.pSum/float64(acc.obsCnt))*1000) / 1000
			if acc.allMast && acc.item.AveragePKnow >= MasteryThresholdMastered {
				acc.item.Status = "mastered"
			} else {
				acc.item.Status = "in_progress"
			}
		}
		summary.Subjects = append(summary.Subjects, acc.item)
	}
	slices.SortFunc(summary.Subjects, func(a, b StudentSubjectBKTSummary) int {
		if a.AveragePKnow != b.AveragePKnow {
			return cmp.Compare(b.AveragePKnow, a.AveragePKnow)
		}
		return cmp.Compare(a.SubjectCode, b.SubjectCode)
	})
	return summary
}

func (s *AssignmentService) queryStudentKnowledgeMasterySummary(ctx context.Context, studentID string) StudentKnowledgeMasterySummary {
	if s.hubHooks != nil && s.hubHooks.queryKnowledgeMastery != nil {
		return s.hubHooks.queryKnowledgeMastery(ctx, studentID)
	}
	if s.repo == nil || s.repo.Pool() == nil || strings.TrimSpace(studentID) == "" {
		return BuildStudentKnowledgeMasterySummary(nil)
	}
	// Uses idx_student_knowledge_mastery_student (student_user_id, p_know)
	rows, err := s.repo.Pool().Query(
		ctx,
		`SELECT skm.node_id, kn.subject_code, kn.subject_zh, kn.subject_en,
		        kn.name_zh, kn.name_en, skm.p_know, skm.attempts, skm.correct_count, skm.last_event_at
		 FROM student_knowledge_mastery skm
		 JOIN knowledge_nodes kn ON kn.id = skm.node_id
		 WHERE skm.student_user_id = $1
		 ORDER BY skm.p_know DESC, skm.attempts DESC
		 LIMIT 100`,
		studentID,
	)
	if err != nil {
		return BuildStudentKnowledgeMasterySummary(nil)
	}
	defer rows.Close()

	nodes := make([]StudentKnowledgeMasteryNode, 0, 16)
	for rows.Next() {
		var (
			n           StudentKnowledgeMasteryNode
			lastEventAt *time.Time
		)
		if rows.Scan(
			&n.NodeID, &n.SubjectCode, &n.SubjectZh, &n.SubjectEn,
			&n.NameZh, &n.NameEn, &n.PKnow, &n.Attempts, &n.CorrectCount, &lastEventAt,
		) == nil {
			if lastEventAt != nil {
				n.LastEventAt = repository.FormatISO(*lastEventAt)
			}
			nodes = append(nodes, n)
		}
	}
	return BuildStudentKnowledgeMasterySummary(nodes)
}

func weekdayToDayOfWeek(wd time.Weekday) string {
	switch wd {
	case time.Monday:
		return "Mon"
	case time.Tuesday:
		return "Tue"
	case time.Wednesday:
		return "Wed"
	case time.Thursday:
		return "Thu"
	case time.Friday:
		return "Fri"
	case time.Saturday:
		return "Sat"
	default:
		return "Sun"
	}
}

// MergeStudentTimetableOverrides overlays single-date timetable_date_overrides (cancelled / reschedule / substitute)
// onto today's base class_timetable_slots, preserving non-today slots untouched.
func MergeStudentTimetableOverrides(slots []repository.TimetableSlot, overrides []repository.TimetableDateOverride, todayDow string) []repository.TimetableSlot {
	if len(overrides) == 0 {
		return slots
	}
	out := make([]repository.TimetableSlot, len(slots))
	copy(out, slots)

	indexByID := make(map[string]int, len(out))
	for i, s := range out {
		indexByID[s.ID] = i
	}

	extras := make([]repository.TimetableSlot, 0)
	for _, ov := range overrides {
		baseID := ""
		if ov.BaseSlotID != nil {
			baseID = strings.TrimSpace(*ov.BaseSlotID)
		}
		if baseID != "" {
			if idx, ok := indexByID[baseID]; ok {
				slot := out[idx]
				slot.OverrideID = ov.ID
				slot.OverrideType = ov.OverrideType
				slot.OverrideReason = ov.Reason
				slot.OverrideDate = ov.OverrideDate
				if ov.OverrideType == "cancelled" {
					slot.IsCancelled = true
				} else {
					if ov.Room != "" && ov.Room != slot.Room {
						slot.OriginalRoom = slot.Room
						slot.Room = ov.Room
					}
					if ov.Subject != "" && ov.Subject != slot.Subject {
						slot.OriginalSubject = slot.Subject
						slot.Subject = ov.Subject
					}
					if ov.PeriodLabel != "" {
						slot.PeriodLabel = ov.PeriodLabel
					}
					if ov.StartTime != "" {
						slot.StartTime = ov.StartTime
					}
					if ov.EndTime != "" {
						slot.EndTime = ov.EndTime
					}
					if ov.TeacherUserID != "" {
						slot.TeacherUserID = ov.TeacherUserID
					}
					if ov.TeacherName != "" {
						slot.TeacherName = ov.TeacherName
						slot.OverrideTeacherName = ov.TeacherName
					}
					if ov.TeacherNameEn != "" {
						slot.TeacherNameEn = ov.TeacherNameEn
						slot.OverrideTeacherNameEn = ov.TeacherNameEn
					}
				}
				out[idx] = slot
				continue
			}
		}

		// Unmatched override (e.g., extra rescheduled session added for today)
		extra := repository.TimetableSlot{
			ID:                    "override-" + ov.ID,
			ClassID:               ov.ClassID,
			ClassName:             ov.ClassName,
			ClassNameEn:           ov.ClassNameEn,
			TeacherUserID:         ov.TeacherUserID,
			TeacherName:           ov.TeacherName,
			TeacherNameEn:         ov.TeacherNameEn,
			DayOfWeek:             todayDow,
			PeriodLabel:           ov.PeriodLabel,
			StartTime:             ov.StartTime,
			EndTime:               ov.EndTime,
			Subject:               ov.Subject,
			Room:                  ov.Room,
			Note:                  ov.Reason,
			CreatedAt:             ov.CreatedAt,
			UpdatedAt:             ov.UpdatedAt,
			OverrideID:            ov.ID,
			OverrideType:          ov.OverrideType,
			OverrideReason:        ov.Reason,
			OverrideDate:          ov.OverrideDate,
			OverrideTeacherName:   ov.TeacherName,
			OverrideTeacherNameEn: ov.TeacherNameEn,
			IsCancelled:           ov.OverrideType == "cancelled",
		}
		extras = append(extras, extra)
	}

	if len(extras) > 0 {
		out = append(out, extras...)
	}
	slices.SortFunc(out, func(a, b repository.TimetableSlot) int {
		if a.StartTime != b.StartTime {
			return cmp.Compare(a.StartTime, b.StartTime)
		}
		return cmp.Compare(a.ID, b.ID)
	})
	return out
}

func (s *AssignmentService) queryStudentTimetableSlots(ctx context.Context, classIDs []string, localDate, todayDow string) []repository.TimetableSlot {
	if len(classIDs) == 0 {
		return make([]repository.TimetableSlot, 0)
	}
	if s.hubHooks != nil && s.hubHooks.listTimetable != nil {
		res := s.hubHooks.listTimetable(ctx, classIDs)
		if res == nil {
			return make([]repository.TimetableSlot, 0)
		}
		return res
	}
	timetable := make([]repository.TimetableSlot, 0)
	if ttRows, err := s.repo.Pool().Query(
		ctx,
		`SELECT ts.id, ts.class_id, ts.teacher_user_id, ts.day_of_week, ts.period_label,
		        ts.start_time, ts.end_time, ts.subject, ts.room, ts.note, ts.created_at, ts.updated_at,
		        COALESCE(gc.class_name, ''), COALESCE(gc.class_name_en, ''),
		        COALESCE(u.display_name, ''), COALESCE(u.display_name_en, '')
		 FROM class_timetable_slots ts
		 LEFT JOIN grades_classes gc ON gc.id = ts.class_id
		 LEFT JOIN users u ON u.id = ts.teacher_user_id
		 WHERE ts.class_id = ANY($1)
		 ORDER BY ts.start_time ASC
		 LIMIT 100`,
		classIDs,
	); err == nil {
		for ttRows.Next() {
			var (
				slot      repository.TimetableSlot
				createdAt time.Time
				updatedAt time.Time
			)
			if ttRows.Scan(
				&slot.ID, &slot.ClassID, &slot.TeacherUserID, &slot.DayOfWeek, &slot.PeriodLabel,
				&slot.StartTime, &slot.EndTime, &slot.Subject, &slot.Room, &slot.Note, &createdAt, &updatedAt,
				&slot.ClassName, &slot.ClassNameEn, &slot.TeacherName, &slot.TeacherNameEn,
			) == nil {
				slot.CreatedAt = repository.FormatISO(createdAt)
				slot.UpdatedAt = repository.FormatISO(updatedAt)
				timetable = append(timetable, slot)
			}
		}
		ttRows.Close()
	}

	// Merge today's temporary overrides using idx_timetable_overrides_class_date (class_id, override_date)
	if trimmedDate := strings.TrimSpace(localDate); trimmedDate != "" {
		overrides := make([]repository.TimetableDateOverride, 0)
		if ttRepo := s.timetableRepository(); ttRepo != nil {
			if loaded, err := ttRepo.ListDateOverridesByClasses(ctx, classIDs, trimmedDate, trimmedDate); err == nil && loaded != nil {
				overrides = loaded
			}
		}
		timetable = MergeStudentTimetableOverrides(timetable, overrides, todayDow)
	}
	return timetable
}

// queryStudentTimetableOverrides 查询学生所在班级当周及近期（-7d 至 +14d）的单日调代课覆盖记录。
func (s *AssignmentService) queryStudentTimetableOverrides(ctx context.Context, classIDs []string, nowLocal time.Time) []repository.TimetableDateOverride {
	overrides := make([]repository.TimetableDateOverride, 0)
	if len(classIDs) == 0 {
		return overrides
	}
	ttRepo := s.timetableRepository()
	if ttRepo == nil {
		return overrides
	}
	fromDate := nowLocal.AddDate(0, 0, -7).Format("2006-01-02")
	toDate := nowLocal.AddDate(0, 0, 14).Format("2006-01-02")
	loaded, err := ttRepo.ListDateOverridesByClasses(ctx, classIDs, fromDate, toDate)
	if err != nil || loaded == nil {
		return overrides
	}
	return loaded
}

func (s *AssignmentService) queryStudentLessonMaterials(ctx context.Context, classIDs []string) []map[string]any {
	if len(classIDs) == 0 {
		return make([]map[string]any, 0)
	}
	if s.hubHooks != nil && s.hubHooks.listMaterials != nil {
		res := s.hubHooks.listMaterials(ctx, classIDs)
		if res == nil {
			return make([]map[string]any, 0)
		}
		return res
	}
	materials := make([]map[string]any, 0)
	if lpRows, err := s.repo.Pool().Query(
		ctx,
		`SELECT lp.id, COALESCE(lp.class_id, ''), COALESCE(gc.class_name, ''), COALESCE(gc.class_name_en, ''),
		        COALESCE(u.display_name, ''), COALESCE(u.display_name_en, ''),
		        lp.stage, lp.grade_level, lp.subject, lp.topic, lp.duration_minutes,
		        lp.objectives_json, lp.key_points_json, lp.difficult_points_json,
		        lp.differentiated_exercises_json, lp.attachment_keys_json, lp.notes, lp.updated_at
		 FROM lesson_plans lp
		 LEFT JOIN grades_classes gc ON gc.id = lp.class_id
		 LEFT JOIN users u ON u.id = lp.teacher_user_id
		 WHERE lp.class_id = ANY($1) AND lp.deleted_at IS NULL
		 ORDER BY lp.updated_at DESC
		 LIMIT 30`,
		classIDs,
	); err == nil {
		for lpRows.Next() {
			var (
				id, cid, cname, cnameEn, tname, tnameEn  string
				stage, subj, topic, notes                string
				gradeLevel, duration                     int
				objJSON, kpJSON, dpJSON, exJSON, attJSON string
				updatedAt                                time.Time
			)
			if lpRows.Scan(
				&id, &cid, &cname, &cnameEn, &tname, &tnameEn,
				&stage, &gradeLevel, &subj, &topic, &duration,
				&objJSON, &kpJSON, &dpJSON, &exJSON, &attJSON, &notes, &updatedAt,
			) == nil {
				objectives := []string{}
				if !isTrivialJSONArray(objJSON) {
					_ = json.Unmarshal([]byte(objJSON), &objectives)
					if objectives == nil {
						objectives = []string{}
					}
				}
				keyPoints := []string{}
				if !isTrivialJSONArray(kpJSON) {
					_ = json.Unmarshal([]byte(kpJSON), &keyPoints)
					if keyPoints == nil {
						keyPoints = []string{}
					}
				}
				difficultPoints := []string{}
				if !isTrivialJSONArray(dpJSON) {
					_ = json.Unmarshal([]byte(dpJSON), &difficultPoints)
					if difficultPoints == nil {
						difficultPoints = []string{}
					}
				}
				exercises := []map[string]any{}
				if !isTrivialJSONArray(exJSON) {
					_ = json.Unmarshal([]byte(exJSON), &exercises)
					if exercises == nil {
						exercises = []map[string]any{}
					}
				}
				attachmentKeys := []string{}
				if !isTrivialJSONArray(attJSON) {
					_ = json.Unmarshal([]byte(attJSON), &attachmentKeys)
					if attachmentKeys == nil {
						attachmentKeys = []string{}
					}
				}
				materials = append(materials, map[string]any{
					"id":                      id,
					"classId":                 cid,
					"className":               cname,
					"classNameEn":             cnameEn,
					"teacherName":             tname,
					"teacherNameEn":           tnameEn,
					"stage":                   stage,
					"gradeLevel":              gradeLevel,
					"subject":                 subj,
					"topic":                   topic,
					"durationMinutes":         duration,
					"objectives":              objectives,
					"keyPoints":               keyPoints,
					"difficultPoints":         difficultPoints,
					"differentiatedExercises": exercises,
					"attachmentKeys":          attachmentKeys,
					"notes":                   notes,
					"updatedAt":               repository.FormatISO(updatedAt),
				})
			}
		}
		lpRows.Close()
	}
	return materials
}

func (s *AssignmentService) queryStudentActiveStudyDates(ctx context.Context, studentID string, since time.Time, tzName string) map[string]struct{} {
	if s.hubHooks != nil && s.hubHooks.queryActiveDates != nil {
		res := s.hubHooks.queryActiveDates(ctx, studentID, since)
		if res == nil {
			return make(map[string]struct{})
		}
		return res
	}
	tzName, _ = repository.ResolveTimezone(tzName)
	activeDateSet := make(map[string]struct{})
	if actRows, err := s.repo.Pool().Query(
		ctx,
		`SELECT DISTINCT TO_CHAR(ts AT TIME ZONE $3, 'YYYY-MM-DD') AS day_str
		 FROM (
		   SELECT submitted_at AS ts FROM submissions
		    WHERE student_user_id = $1 AND submitted_at IS NOT NULL AND submitted_at >= $2
		   UNION ALL
		   SELECT reviewed_at AS ts FROM mistake_review_logs
		    WHERE student_user_id = $1 AND reviewed_at >= $2
		   UNION ALL
		   SELECT COALESCE(completed_at, created_at) AS ts FROM student_practice_sessions
		    WHERE student_user_id = $1 AND COALESCE(completed_at, created_at) >= $2
		   UNION ALL
		   SELECT updated_at AS ts FROM student_chapter_progress
		    WHERE student_user_id = $1 AND status != 'not_started' AND updated_at >= $2
		 ) AS activity_events
		 ORDER BY day_str DESC
		 LIMIT 65`,
		studentID, since, tzName,
	); err == nil {
		for actRows.Next() {
			var dayStr string
			if actRows.Scan(&dayStr) == nil && dayStr != "" {
				activeDateSet[dayStr] = struct{}{}
			}
		}
		actRows.Close()
	}
	return activeDateSet
}

func (s *AssignmentService) queryStudentReviewedMistakesToday(ctx context.Context, studentID string, todayStartUTC time.Time) int {
	if s.hubHooks != nil && s.hubHooks.queryReviewedToday != nil {
		return s.hubHooks.queryReviewedToday(ctx, studentID, todayStartUTC)
	}
	reviewedMistakesToday := 0
	_ = s.repo.Pool().QueryRow(
		ctx,
		`SELECT COUNT(*) FROM mistake_review_logs WHERE student_user_id = $1 AND reviewed_at >= $2`,
		studentID, todayStartUTC,
	).Scan(&reviewedMistakesToday)
	return reviewedMistakesToday
}

func (s *AssignmentService) listClassesForHub(ctx context.Context, student *auth.AuthUser) ([]repository.SchoolClassSummary, error) {
	if s.hubHooks != nil && s.hubHooks.listClasses != nil {
		return s.hubHooks.listClasses(ctx, student)
	}
	return s.classRepo.ListClassesForUser(ctx, student)
}

func (s *AssignmentService) listAssignmentsForHub(ctx context.Context, student *auth.AuthUser) ([]map[string]any, error) {
	if s.hubHooks != nil && s.hubHooks.listAssignments != nil {
		return s.hubHooks.listAssignments(ctx, student)
	}
	return s.ListStudentAssignments(ctx, student)
}

func (s *AssignmentService) listAnnouncementsForHub(ctx context.Context, student *auth.AuthUser) ([]repository.AnnouncementItem, error) {
	if s.hubHooks != nil && s.hubHooks.listAnnouncements != nil {
		return s.hubHooks.listAnnouncements(ctx, student, "")
	}
	return s.commRepo.ListAnnouncements(ctx, student, "")
}

var visibleDashboardMaterialCategories = map[storage.Category]struct{}{
	storage.CategoryLessonMaterials: {},
	storage.CategoryHomework:        {},
	storage.CategoryAnnouncements:   {},
}

func (s *AssignmentService) queryVisibleMaterialKeysBatch(
	ctx context.Context,
	user *auth.AuthUser,
	schoolID string,
	scopedClassIDs []string,
	visibleStudentIDs []string,
) []string {
	if s.repo == nil || s.repo.Pool() == nil || user == nil || schoolID == "" {
		return nil
	}

	var (
		rows pgx.Rows
		err  error
	)
	switch user.Role {
	case "admin":
		rows, err = s.repo.Pool().Query(
			ctx,
			`SELECT attachment_keys_json, TRUE FROM lesson_plans
			  WHERE school_id = $1 AND attachment_keys_json IS NOT NULL AND attachment_keys_json != '[]'
			 UNION ALL
			 SELECT a.attachment_key, FALSE FROM assignments a
			  JOIN subjects_courses sc ON sc.id = a.course_id
			  WHERE sc.school_id = $1 AND a.attachment_key IS NOT NULL AND a.attachment_key != ''
			 UNION ALL
			 SELECT sub.attachment_key, FALSE FROM submissions sub
			  JOIN assignments a ON a.id = sub.assignment_id
			  JOIN subjects_courses sc ON sc.id = a.course_id
			  WHERE sc.school_id = $1 AND sub.attachment_key IS NOT NULL AND sub.attachment_key != ''
			 UNION ALL
			 SELECT attachment_key, FALSE FROM announcements
			  WHERE school_id = $1 AND attachment_key IS NOT NULL AND attachment_key != ''`,
			schoolID,
		)
	case "teacher":
		rows, err = s.repo.Pool().Query(
			ctx,
			`SELECT attachment_keys_json, TRUE FROM lesson_plans
			  WHERE school_id = $1 AND (teacher_user_id = $2 OR class_id = ANY($3))
			    AND attachment_keys_json IS NOT NULL AND attachment_keys_json != '[]'
			 UNION ALL
			 SELECT a.attachment_key, FALSE FROM assignments a
			  JOIN subjects_courses sc ON sc.id = a.course_id
			  WHERE sc.school_id = $1 AND (a.teacher_user_id = $2 OR a.class_id = ANY($3))
			    AND a.attachment_key IS NOT NULL AND a.attachment_key != ''
			 UNION ALL
			 SELECT sub.attachment_key, FALSE FROM submissions sub
			  JOIN assignments a ON a.id = sub.assignment_id
			  JOIN subjects_courses sc ON sc.id = a.course_id
			  WHERE sc.school_id = $1 AND (a.teacher_user_id = $2 OR a.class_id = ANY($3))
			    AND sub.attachment_key IS NOT NULL AND sub.attachment_key != ''
			 UNION ALL
			 SELECT attachment_key, FALSE FROM announcements
			  WHERE school_id = $1 AND (class_id IS NULL OR author_user_id = $2 OR class_id = ANY($3))
			    AND attachment_key IS NOT NULL AND attachment_key != ''`,
			schoolID, user.ID, scopedClassIDs,
		)
	case "student", "parent":
		audience := "students"
		if user.Role == "parent" {
			audience = "parents"
		}
		rows, err = s.repo.Pool().Query(
			ctx,
			`SELECT attachment_keys_json, TRUE FROM lesson_plans
			  WHERE school_id = $1 AND class_id = ANY($2)
			    AND attachment_keys_json IS NOT NULL AND attachment_keys_json != '[]'
			 UNION ALL
			 SELECT a.attachment_key, FALSE FROM assignments a
			  JOIN subjects_courses sc ON sc.id = a.course_id
			  WHERE sc.school_id = $1 AND a.class_id = ANY($2)
			    AND a.status != 'draft' AND (a.publish_at IS NULL OR a.publish_at <= NOW())
			    AND a.attachment_key IS NOT NULL AND a.attachment_key != ''
			 UNION ALL
			 SELECT sub.attachment_key, FALSE FROM submissions sub
			  JOIN assignments a ON a.id = sub.assignment_id
			  JOIN subjects_courses sc ON sc.id = a.course_id
			  WHERE sc.school_id = $1 AND sub.student_user_id = ANY($3)
			    AND sub.attachment_key IS NOT NULL AND sub.attachment_key != ''
			 UNION ALL
			 SELECT attachment_key, FALSE FROM announcements
			  WHERE school_id = $1 AND audience IN ('all', $4)
			    AND (class_id IS NULL OR class_id = ANY($2))
			    AND attachment_key IS NOT NULL AND attachment_key != ''`,
			schoolID, scopedClassIDs, visibleStudentIDs, audience,
		)
	default:
		return nil
	}
	if err != nil || rows == nil {
		return nil
	}
	defer rows.Close()

	keys := make([]string, 0)
	for rows.Next() {
		var (
			rawVal      string
			isJSONArray bool
		)
		if rows.Scan(&rawVal, &isJSONArray) != nil {
			continue
		}
		if isJSONArray {
			if isTrivialJSONArray(rawVal) {
				continue
			}
			var arr []string
			if json.Unmarshal([]byte(rawVal), &arr) == nil {
				keys = append(keys, arr...)
			}
		} else if trimmed := strings.TrimSpace(rawVal); trimmed != "" {
			keys = append(keys, trimmed)
		}
	}
	return keys
}

func (s *AssignmentService) aggregateVisibleMaterials(
	ctx context.Context,
	user *auth.AuthUser,
	schoolID string,
	scopedClassIDs []string,
	visibleStudentIDs []string,
	extraKeys []string,
) []storage.ObjectSummary {
	if s.store == nil || user == nil {
		return make([]storage.ObjectSummary, 0)
	}
	effectiveSchoolID := strings.TrimSpace(schoolID)
	if effectiveSchoolID == "" {
		effectiveSchoolID = strings.TrimSpace(user.SchoolID)
	}
	if effectiveSchoolID == "" {
		return make([]storage.ObjectSummary, 0)
	}

	classIDs := textutil.DedupeTrimmedStrings(scopedClassIDs)
	studentIDs := textutil.DedupeTrimmedStrings(visibleStudentIDs)
	schoolPrefix := storage.BuildSchoolPrefix(effectiveSchoolID)

	candidateKeys := make([]string, 0, len(extraKeys))
	candidateKeys = append(candidateKeys, extraKeys...)
	candidateKeys = append(candidateKeys, s.queryVisibleMaterialKeysBatch(ctx, user, effectiveSchoolID, classIDs, studentIDs)...)

	const maxVisibleMaterials = 50

	var prefixes []string
	if user.Role == "admin" {
		prefixes = []string{
			schoolPrefix + string(storage.CategoryLessonMaterials) + "/",
			schoolPrefix + string(storage.CategoryHomework) + "/",
			schoolPrefix + string(storage.CategoryAnnouncements) + "/",
		}
	} else {
		prefixes = make([]string, 0, len(classIDs)+len(studentIDs))
		for _, cid := range classIDs {
			prefixes = append(prefixes, schoolPrefix+string(storage.CategoryLessonMaterials)+"/"+cid+"/")
		}
		for _, sid := range studentIDs {
			prefixes = append(prefixes, schoolPrefix+string(storage.CategoryHomework)+"/"+sid+"/")
		}
	}

	byKey := make(map[string]storage.ObjectSummary, maxVisibleMaterials)
	addIfAllowed := func(summary storage.ObjectSummary) bool {
		parsed, ok := parseCanonicalStorageKey(summary.Key)
		if !ok || parsed.SchoolID != effectiveSchoolID {
			return false
		}
		if _, allowed := visibleDashboardMaterialCategories[parsed.Category]; !allowed {
			return false
		}
		byKey[summary.Key] = summary
		return true
	}

	var maxTop50Key string
	if len(prefixes) > 0 {
		if items, err := s.store.ListPrefixes(ctx, prefixes); err == nil {
			for _, item := range items {
				if addIfAllowed(item) && len(byKey) >= maxVisibleMaterials {
					maxTop50Key = item.Key
					break
				}
			}
		}
	}

	for _, rawKey := range textutil.DedupeTrimmedStrings(candidateKeys) {
		parsed, ok := parseCanonicalStorageKey(rawKey)
		if !ok || parsed.SchoolID != effectiveSchoolID {
			continue
		}
		if _, allowed := visibleDashboardMaterialCategories[parsed.Category]; !allowed {
			continue
		}
		if _, exists := byKey[rawKey]; exists {
			continue
		}
		if maxTop50Key != "" && rawKey >= maxTop50Key {
			continue
		}
		summary, err := s.store.Head(ctx, rawKey)
		if err != nil {
			continue
		}
		if summary != nil {
			addIfAllowed(*summary)
		}
	}

	result := make([]storage.ObjectSummary, 0, len(byKey))
	for _, item := range byKey {
		result = append(result, item)
	}
	slices.SortFunc(result, func(a, b storage.ObjectSummary) int {
		return cmp.Compare(a.Key, b.Key)
	})
	if len(result) > maxVisibleMaterials {
		result = result[:maxVisibleMaterials]
	}
	return result
}

func extractStudentHubMaterialKeys(
	materials []map[string]any,
	asgs []map[string]any,
	anns []repository.AnnouncementItem,
) []string {
	keys := make([]string, 0)
	for _, m := range materials {
		if attKeys, ok := m["attachmentKeys"].([]string); ok {
			keys = append(keys, attKeys...)
		}
	}
	for _, a := range asgs {
		if k, ok := a["attachmentKey"].(string); ok && k != "" {
			keys = append(keys, k)
		} else if kp, ok := a["attachmentKey"].(*string); ok && kp != nil && *kp != "" {
			keys = append(keys, *kp)
		}
		if sub, ok := a["submission"].(map[string]any); ok {
			if k, ok := sub["attachmentKey"].(string); ok && k != "" {
				keys = append(keys, k)
			} else if kp, ok := sub["attachmentKey"].(*string); ok && kp != nil && *kp != "" {
				keys = append(keys, *kp)
			}
		}
	}
	for _, an := range anns {
		if an.AttachmentKey != nil && *an.AttachmentKey != "" {
			keys = append(keys, *an.AttachmentKey)
		}
	}
	return keys
}

func (s *AssignmentService) listR2MaterialsForHub(
	ctx context.Context,
	student *auth.AuthUser,
	classIDs []string,
	extraKeys []string,
) []storage.ObjectSummary {
	if s.hubHooks != nil && s.hubHooks.listR2Materials != nil {
		res := s.hubHooks.listR2Materials(ctx)
		if res == nil {
			return make([]storage.ObjectSummary, 0)
		}
		return res
	}
	if student == nil {
		return make([]storage.ObjectSummary, 0)
	}
	return s.aggregateVisibleMaterials(ctx, student, student.SchoolID, classIDs, []string{student.ID}, extraKeys)
}

func (s *AssignmentService) GetStudentProgress(ctx context.Context, student *auth.AuthUser) (map[string]any, error) {
	var (
		summaries     []studentAssignmentScoreSummary
		mistakes      StudentMistakeSummaryInput
		attRecords    []repository.AttendanceItem
		classPercents []float64
	)

	g, gctx := observability.SafeGroupWithContext(ctx, "assignment_student_progress")
	g.Go(func() error {
		var err error
		summaries, err = s.listStudentAssignmentScoreSummaries(gctx, student.ID)
		return err
	})
	g.Go(func() error {
		classes, err := s.listClassesForHub(gctx, student)
		if err != nil || len(classes) == 0 {
			classPercents = make([]float64, 0)
			return nil
		}
		classIDs := make([]string, 0, len(classes))
		for _, c := range classes {
			classIDs = append(classIDs, c.ID)
		}
		classPercents = s.queryClassBenchmarkPercents(gctx, classIDs)
		return nil
	})
	g.Go(func() error {
		mistakes = s.queryStudentMistakeSummary(gctx, student.ID)
		return nil
	})
	g.Go(func() error {
		attRecords = s.queryStudentAttendanceRecords(gctx, student.ID)
		return nil
	})

	if err := g.Wait(); err != nil {
		return nil, err
	}
	return computeStudentProgressFromSummaries(summaries, mistakes, attRecords, classPercents), nil
}

func (s *AssignmentService) GetStudentHub(ctx context.Context, student *auth.AuthUser, tz ...string) (map[string]any, error) {
	rawTZ := ""
	if len(tz) > 0 {
		rawTZ = tz[0]
	}
	tzName, loc := repository.ResolveTimezone(rawTZ)
	nowLocal := time.Now().In(loc)
	todayDateLocal := nowLocal.Format("2006-01-02")
	todayDowLocal := weekdayToDayOfWeek(nowLocal.Weekday())
	todayStartLocal := time.Date(nowLocal.Year(), nowLocal.Month(), nowLocal.Day(), 0, 0, 0, 0, loc)
	since60d := todayStartLocal.AddDate(0, 0, -60)

	var (
		classes               = make([]repository.SchoolClassSummary, 0)
		asgs                  = make([]map[string]any, 0)
		anns                  = make([]repository.AnnouncementItem, 0)
		timetable             = make([]repository.TimetableSlot, 0)
		timetableOverrides    = make([]repository.TimetableDateOverride, 0)
		materials             = make([]map[string]any, 0)
		r2Materials           = make([]storage.ObjectSummary, 0)
		mistakes              StudentMistakeSummaryInput
		attRecords            = make([]repository.AttendanceItem, 0)
		classPercents         = make([]float64, 0)
		activeDateSet         = make(map[string]struct{})
		reviewedMistakesToday int
		knowledgeMastery      = BuildStudentKnowledgeMasterySummary(nil)
	)

	g := observability.NewSafeGroup(ctx, "assignment_student_hub")
	g.Go(func() error {
		if fetched, err := s.listClassesForHub(ctx, student); err == nil && fetched != nil {
			classes = fetched
		}
		if len(classes) == 0 {
			return nil
		}
		classIDs := make([]string, 0, len(classes))
		for _, c := range classes {
			classIDs = append(classIDs, c.ID)
		}
		classGroup := observability.NewSafeGroup(ctx, "assignment_student_hub_class")
		classGroup.Go(func() error {
			timetable = s.queryStudentTimetableSlots(ctx, classIDs, todayDateLocal, todayDowLocal)
			return nil
		})
		classGroup.Go(func() error {
			timetableOverrides = s.queryStudentTimetableOverrides(ctx, classIDs, nowLocal)
			return nil
		})
		classGroup.Go(func() error {
			materials = s.queryStudentLessonMaterials(ctx, classIDs)
			return nil
		})
		classGroup.Go(func() error {
			classPercents = s.queryClassBenchmarkPercents(ctx, classIDs)
			return nil
		})
		_ = classGroup.Wait()
		return nil
	})
	g.Go(func() error {
		if fetched, err := s.listAssignmentsForHub(ctx, student); err == nil && fetched != nil {
			asgs = fetched
		}
		return nil
	})
	g.Go(func() error {
		if fetched, err := s.listAnnouncementsForHub(ctx, student); err == nil && fetched != nil {
			anns = fetched
		}
		return nil
	})
	g.Go(func() error {
		mistakes = s.queryStudentMistakeSummary(ctx, student.ID)
		return nil
	})
	g.Go(func() error {
		attRecords = s.queryStudentAttendanceRecords(ctx, student.ID)
		return nil
	})
	g.Go(func() error {
		activeDateSet = s.queryStudentActiveStudyDates(ctx, student.ID, since60d, tzName)
		return nil
	})
	g.Go(func() error {
		reviewedMistakesToday = s.queryStudentReviewedMistakesToday(ctx, student.ID, todayStartLocal)
		return nil
	})
	g.Go(func() error {
		knowledgeMastery = s.queryStudentKnowledgeMasterySummary(ctx, student.ID)
		return nil
	})
	_ = g.Wait()

	hubClassIDs := make([]string, 0, len(classes))
	for _, c := range classes {
		hubClassIDs = append(hubClassIDs, c.ID)
	}
	r2Materials = s.listR2MaterialsForHub(ctx, student, hubClassIDs, extractStudentHubMaterialKeys(materials, asgs, anns))

	// Reuse the single ListStudentAssignments result to compute progress in memory.
	prog := computeStudentProgressFromAssignments(asgs, mistakes, attRecords, classPercents)
	mistakesSummary := map[string]any{
		"total":      0,
		"totalCount": 0,
		"unmastered": 0,
		"reviewing":  0,
		"mastered":   0,
		"dueCount":   0,
	}
	dueMistakesNow := 0
	if ms, ok := prog["mistakesSummary"].(map[string]any); ok {
		total, _ := ms["total"].(int)
		unmastered, _ := ms["unmastered"].(int)
		reviewing, _ := ms["reviewing"].(int)
		mastered, _ := ms["mastered"].(int)
		dueCount, _ := ms["dueCount"].(int)
		dueMistakesNow = dueCount
		mistakesSummary = map[string]any{
			"total":      total,
			"totalCount": total,
			"unmastered": unmastered,
			"reviewing":  reviewing,
			"mastered":   mastered,
			"dueCount":   dueCount,
		}
	}

	activeDates := make([]string, 0, len(activeDateSet))
	for d := range activeDateSet {
		activeDates = append(activeDates, d)
	}
	slices.SortFunc(activeDates, func(a, b string) int {
		return cmp.Compare(b, a)
	})

	streakDays, checkedInToday := ComputeStudyStreak(activeDateSet, nowLocal)
	dailyGoal := ComputeDailyGoal(asgs, reviewedMistakesToday, dueMistakesNow, nowLocal)

	return map[string]any{
		"enrolledClasses":    classes,
		"classes":            classes, // backward-compatible alias
		"assignments":        asgs,
		"timetable":          timetable,
		"timetableOverrides": timetableOverrides,
		"materials":          materials,
		"r2Materials":        r2Materials,
		"announcements":      anns,
		"mistakesSummary":    mistakesSummary,
		"knowledgeMastery":   knowledgeMastery,
		"progress":           prog,
		"dailyActivity": map[string]any{
			"streakDays":     streakDays,
			"checkedInToday": checkedInToday,
			"activeDates":    activeDates,
			"dailyGoal":      dailyGoal,
		},
	}, nil
}

type WorkspaceSchool struct {
	ID     string `json:"id"`
	Name   string `json:"name"`
	NameEn string `json:"nameEn"`
	Code   string `json:"code"`
}

type WorkspaceCurrentUser struct {
	ID            string `json:"id"`
	DisplayName   string `json:"displayName"`
	DisplayNameEn string `json:"displayNameEn"`
	Role          string `json:"role"`
	ClassID       string `json:"classId,omitempty"`
	ClassName     string `json:"className,omitempty"`
	ClassNameEn   string `json:"classNameEn,omitempty"`
}

type WorkspaceStats struct {
	PrimaryCount    int    `json:"primaryCount"`
	SecondaryCount  int    `json:"secondaryCount"`
	TertiaryValue   string `json:"tertiaryValue"`
	QuaternaryCount int    `json:"quaternaryCount"`
}

type WorkspaceCourseSchedule struct {
	Day  string `json:"day"`
	Time string `json:"time"`
	Room string `json:"room"`
}

type WorkspaceCourseItem struct {
	ID            string                    `json:"id"`
	ClassID       string                    `json:"classId"`
	Code          string                    `json:"code"`
	NameZh        string                    `json:"nameZh"`
	NameEn        string                    `json:"nameEn"`
	Stage         string                    `json:"stage"`
	TeacherName   string                    `json:"teacherName"`
	TeacherNameEn string                    `json:"teacherNameEn"`
	Schedule      []WorkspaceCourseSchedule `json:"schedule"`
}

type WorkspaceAssignmentItem struct {
	ID                       string   `json:"id"`
	CourseID                 string   `json:"courseId"`
	ClassID                  string   `json:"classId"`
	CourseNameZh             string   `json:"courseNameZh"`
	CourseNameEn             string   `json:"courseNameEn"`
	TitleZh                  string   `json:"titleZh"`
	TitleEn                  string   `json:"titleEn"`
	DescriptionZh            string   `json:"descriptionZh"`
	DescriptionEn            string   `json:"descriptionEn"`
	AssignmentType           string   `json:"assignmentType"`
	AttachmentKey            *string  `json:"attachmentKey"`
	DueAt                    string   `json:"dueAt"`
	EffectiveDueAt           string   `json:"effectiveDueAt,omitempty"`
	OriginalDueAt            string   `json:"originalDueAt,omitempty"`
	IsExtended               bool     `json:"isExtended,omitempty"`
	ExtensionReason          string   `json:"extensionReason,omitempty"`
	WaiveLatePenalty         *bool    `json:"waiveLatePenalty,omitempty"`
	PublishAt                *string  `json:"publishAt"`
	IsScheduled              bool     `json:"isScheduled"`
	MaxScore                 int      `json:"maxScore"`
	Status                   string   `json:"status"`
	SubmissionStatus         string   `json:"submissionStatus"`
	Score                    *float64 `json:"score"`
	Feedback                 *string  `json:"feedback"`
	VoiceFeedbackKey         *string  `json:"voiceFeedbackKey,omitempty"`
	VoiceFeedbackMime        *string  `json:"voiceFeedbackMime,omitempty"`
	VoiceFeedbackDurationSec *int     `json:"voiceFeedbackDurationSec,omitempty"`
	GradeReleaseStatus       string   `json:"gradeReleaseStatus,omitempty"`
	GradePendingRelease      bool     `json:"gradePendingRelease,omitempty"`
	SubmittedCount           int      `json:"submittedCount"`
	TotalStudents            int      `json:"totalStudents"`
}

type WorkspaceAnnouncementItem struct {
	ID             string  `json:"id"`
	ClassID        *string `json:"classId"`
	Audience       string  `json:"audience"`
	TitleZh        string  `json:"titleZh"`
	TitleEn        string  `json:"titleEn"`
	BodyZh         string  `json:"bodyZh"`
	BodyEn         string  `json:"bodyEn"`
	Priority       string  `json:"priority"`
	IsPinned       bool    `json:"isPinned"`
	AuthorID       string  `json:"authorId"`
	AuthorName     string  `json:"authorName"`
	AuthorNameEn   string  `json:"authorNameEn"`
	PublishedAt    string  `json:"publishedAt"`
	UpdatedAt      *string `json:"updatedAt"`
	LastRemindedAt *string `json:"lastRemindedAt"`
	AttachmentKey  *string `json:"attachmentKey"`
	AttachmentName *string `json:"attachmentName"`
	AttachmentMime *string `json:"attachmentMime"`
}

type WorkspaceMessageItem struct {
	ID              string `json:"id"`
	SenderID        string `json:"senderId"`
	SenderName      string `json:"senderName"`
	SenderNameEn    string `json:"senderNameEn"`
	SenderRole      string `json:"senderRole"`
	RecipientID     string `json:"recipientId"`
	RecipientName   string `json:"recipientName"`
	RecipientNameEn string `json:"recipientNameEn"`
	Subject         string `json:"subject"`
	Body            string `json:"body"`
	CreatedAt       string `json:"createdAt"`
}

type WorkspaceChildSummary struct {
	StudentID            string  `json:"studentId"`
	DisplayName          string  `json:"displayName"`
	DisplayNameEn        string  `json:"displayNameEn"`
	ClassName            string  `json:"className"`
	ClassNameEn          string  `json:"classNameEn"`
	AttendanceRate       float64 `json:"attendanceRate"`
	AverageScore         int     `json:"averageScore"`
	CompletedAssignments int     `json:"completedAssignments"`
	TotalAssignments     int     `json:"totalAssignments"`
}

type WorkspaceDashboardResponse struct {
	Role            string                           `json:"role"`
	DataSource      string                           `json:"dataSource"`
	School          WorkspaceSchool                  `json:"school"`
	CurrentUser     WorkspaceCurrentUser             `json:"currentUser"`
	DefaultClassID  string                           `json:"defaultClassId,omitempty"`
	Stats           WorkspaceStats                   `json:"stats"`
	Classes         []repository.SchoolClassSummary  `json:"classes"`
	Courses         []WorkspaceCourseItem            `json:"courses"`
	Assignments     []WorkspaceAssignmentItem        `json:"assignments"`
	Attendance      []repository.AttendanceItem      `json:"attendance"`
	Announcements   []WorkspaceAnnouncementItem      `json:"announcements"`
	Messages        []WorkspaceMessageItem           `json:"messages"`
	Materials       []storage.ObjectSummary          `json:"materials"`
	ParentLinkCodes *[]repository.ParentLinkCodeInfo `json:"parentLinkCodes,omitempty"`
	LinkedChildren  *[]repository.LinkedChildSummary `json:"linkedChildren,omitempty"`
	ChildSummary    *WorkspaceChildSummary           `json:"childSummary,omitempty"`
}

func isWorkspaceClassActive(c repository.SchoolClassSummary) bool {
	return c.ArchivedAt == nil || strings.TrimSpace(*c.ArchivedAt) == ""
}

// ResolveDefaultWorkspaceClassID deterministically resolves the authoritative default active class ID:
// 1) profileClassID present in visible unarchived classes with StudentCount > 0;
// 2) first visible unarchived class with StudentCount > 0;
// 3) profileClassID present in visible unarchived classes;
// 4) first visible unarchived class, falling back to classes[0].ID.
func ResolveDefaultWorkspaceClassID(classes []repository.SchoolClassSummary, profileClassID string) string {
	if len(classes) == 0 {
		return ""
	}
	profileClassID = strings.TrimSpace(profileClassID)

	if profileClassID != "" {
		for _, c := range classes {
			if c.ID == profileClassID && isWorkspaceClassActive(c) && c.StudentCount > 0 {
				return c.ID
			}
		}
	}

	for _, c := range classes {
		if isWorkspaceClassActive(c) && c.StudentCount > 0 {
			return c.ID
		}
	}

	if profileClassID != "" {
		for _, c := range classes {
			if c.ID == profileClassID && isWorkspaceClassActive(c) {
				return c.ID
			}
		}
	}

	for _, c := range classes {
		if isWorkspaceClassActive(c) {
			return c.ID
		}
	}

	return classes[0].ID
}

// SyncWorkspaceCurrentUserClass backfills currentUser.ClassName / ClassNameEn from defaultClassID
// when the user has no primary class name or their bound primary class is archived / not visible.
func SyncWorkspaceCurrentUserClass(
	currentUser *WorkspaceCurrentUser,
	classes []repository.SchoolClassSummary,
	defaultClassID string,
) {
	if currentUser == nil || len(classes) == 0 {
		return
	}
	var defaultClass *repository.SchoolClassSummary
	for i := range classes {
		if classes[i].ID == defaultClassID {
			defaultClass = &classes[i]
			break
		}
	}
	if defaultClass == nil {
		defaultClass = &classes[0]
	}

	primaryClassVisible := false
	if pid := strings.TrimSpace(currentUser.ClassID); pid != "" {
		for _, c := range classes {
			if c.ID == pid && isWorkspaceClassActive(c) {
				primaryClassVisible = true
				break
			}
		}
	}

	if currentUser.ClassName == "" || (strings.TrimSpace(currentUser.ClassID) != "" && !primaryClassVisible) {
		currentUser.ClassName = defaultClass.ClassName
		currentUser.ClassNameEn = defaultClass.ClassNameEn
	} else if currentUser.ClassNameEn == "" {
		currentUser.ClassNameEn = defaultClass.ClassNameEn
	}
}

func isSandboxTenantUser(user *auth.AuthUser) bool {
	return user != nil && user.IsSandbox && strings.TrimSpace(user.SchoolID) == auth.SandboxSchoolID
}

func buildSandboxWorkspaceDashboard(
	role string,
	user *auth.AuthUser,
	selectedStudentID string,
) (*WorkspaceDashboardResponse, error) {
	normalizedRole := strings.ToLower(strings.TrimSpace(role))
	if normalizedRole != "student" && normalizedRole != "parent" {
		normalizedRole = "teacher"
	}

	sandboxTeacher := auth.SandboxUsersByRole["teacher"]
	sandboxStudent := auth.SandboxUsersByRole["student"]
	sandboxParent := auth.SandboxUsersByRole["parent"]

	if normalizedRole == "parent" && selectedStudentID != "" && selectedStudentID != sandboxStudent.ID {
		return nil, apierror.Forbidden("FORBIDDEN", "You are not authorized to access this student's records")
	}

	actor := sandboxTeacher
	switch normalizedRole {
	case "student":
		actor = sandboxStudent
	case "parent":
		actor = sandboxParent
	}
	if user != nil {
		if strings.TrimSpace(user.ID) != "" {
			actor.ID = user.ID
		}
		if strings.TrimSpace(user.DisplayName) != "" {
			actor.DisplayName = user.DisplayName
		}
		if strings.TrimSpace(user.DisplayNameEn) != "" {
			actor.DisplayNameEn = user.DisplayNameEn
		}
	}

	school := WorkspaceSchool{
		ID:     auth.SandboxSchoolID,
		Name:   "TriEduOS 体验实验学校（沙盒）",
		NameEn: "TriEduOS Sandbox Academy",
		Code:   "SANDBOX",
	}

	primaryClass := repository.SchoolClassSummary{
		ID:                "cls_sandbox_g8_1",
		Stage:             "middle",
		GradeLevel:        8,
		ClassName:         "八年级(1)班",
		ClassNameEn:       "Grade 8 Class 1",
		Subject:           "数学",
		AcademicYear:      "2026-2027",
		HomeroomTeacherID: sandboxTeacher.ID,
		StudentCount:      36,
	}
	secondaryClass := repository.SchoolClassSummary{
		ID:                "cls_sandbox_g8_2",
		Stage:             "middle",
		GradeLevel:        8,
		ClassName:         "八年级(2)班",
		ClassNameEn:       "Grade 8 Class 2",
		Subject:           "数学",
		AcademicYear:      "2026-2027",
		HomeroomTeacherID: sandboxTeacher.ID,
		StudentCount:      34,
	}

	classes := []repository.SchoolClassSummary{primaryClass}
	if normalizedRole == "teacher" {
		classes = append(classes, secondaryClass)
	}

	currentUser := WorkspaceCurrentUser{
		ID:            actor.ID,
		DisplayName:   actor.DisplayName,
		DisplayNameEn: actor.DisplayNameEn,
		Role:          normalizedRole,
		ClassID:       primaryClass.ID,
		ClassName:     primaryClass.ClassName,
		ClassNameEn:   primaryClass.ClassNameEn,
	}
	defaultClassID := ResolveDefaultWorkspaceClassID(classes, currentUser.ClassID)
	SyncWorkspaceCurrentUserClass(&currentUser, classes, defaultClassID)

	courses := []WorkspaceCourseItem{
		{
			ID:            "crs_sandbox_math_801",
			ClassID:       primaryClass.ID,
			Code:          "MATH-801",
			NameZh:        "八年级数学（上）",
			NameEn:        "Grade 8 Mathematics",
			Stage:         "middle",
			TeacherName:   sandboxTeacher.DisplayName,
			TeacherNameEn: sandboxTeacher.DisplayNameEn,
			Schedule: []WorkspaceCourseSchedule{
				{Day: "Mon", Time: "08:30-09:15", Room: "教学楼 302"},
				{Day: "Wed", Time: "10:15-11:00", Room: "教学楼 302"},
			},
		},
		{
			ID:            "crs_sandbox_phys_801",
			ClassID:       primaryClass.ID,
			Code:          "PHYS-801",
			NameZh:        "八年级物理实验",
			NameEn:        "Grade 8 Physics Lab",
			Stage:         "middle",
			TeacherName:   sandboxTeacher.DisplayName,
			TeacherNameEn: sandboxTeacher.DisplayNameEn,
			Schedule: []WorkspaceCourseSchedule{
				{Day: "Tue", Time: "14:00-14:45", Room: "实验楼 204"},
				{Day: "Thu", Time: "15:00-15:45", Room: "实验楼 204"},
			},
		},
	}

	now := time.Now().UTC()
	score92 := 92.0
	feedback1 := "解题步骤清晰，辅助线构造准确，继续保持！"
	assignments := []WorkspaceAssignmentItem{
		{
			ID:                 "asg_sandbox_01",
			CourseID:           courses[0].ID,
			ClassID:            primaryClass.ID,
			CourseNameZh:       courses[0].NameZh,
			CourseNameEn:       courses[0].NameEn,
			TitleZh:            "全等三角形判定专题练习（沙盒示例）",
			TitleEn:            "Congruent Triangles Practice (Sandbox)",
			DescriptionZh:      "完成教材第 42 页第 1-5 题，重点写出已知条件与判定依据（SAS / ASA / SSS）。",
			DescriptionEn:      "Complete textbook p.42 exercises 1-5 with clear proof steps.",
			AssignmentType:     "homework",
			DueAt:              repository.FormatISO(now.Add(24 * time.Hour)),
			MaxScore:           100,
			Status:             "published",
			SubmissionStatus:   "graded",
			Score:              &score92,
			Feedback:           &feedback1,
			GradeReleaseStatus: "released",
			SubmittedCount:     32,
			TotalStudents:      primaryClass.StudentCount,
		},
		{
			ID:                 "asg_sandbox_02",
			CourseID:           courses[0].ID,
			ClassID:            primaryClass.ID,
			CourseNameZh:       courses[0].NameZh,
			CourseNameEn:       courses[0].NameEn,
			TitleZh:            "一次函数图像与性质随堂测（沙盒示例）",
			TitleEn:            "Linear Functions Quiz (Sandbox)",
			DescriptionZh:      "结合坐标纸绘制 y = 2x - 1 图像，并说明斜率与截距含义。",
			DescriptionEn:      "Plot y = 2x - 1 and explain slope and intercept.",
			AssignmentType:     "quiz",
			DueAt:              repository.FormatISO(now.Add(72 * time.Hour)),
			MaxScore:           100,
			Status:             "published",
			SubmissionStatus:   "pending",
			GradeReleaseStatus: "released",
			SubmittedCount:     18,
			TotalStudents:      primaryClass.StudentCount,
		},
	}

	attendance := []repository.AttendanceItem{
		{
			ID:            "att_sandbox_01",
			ClassID:       primaryClass.ID,
			StudentID:     sandboxStudent.ID,
			StudentName:   sandboxStudent.DisplayName,
			StudentNameEn: sandboxStudent.DisplayNameEn,
			RecordDate:    now.AddDate(0, 0, -4).Format("2006-01-02"),
			Status:        "present",
			NoteZh:        "按时出勤",
			NoteEn:        "On time",
		},
		{
			ID:            "att_sandbox_02",
			ClassID:       primaryClass.ID,
			StudentID:     sandboxStudent.ID,
			StudentName:   sandboxStudent.DisplayName,
			StudentNameEn: sandboxStudent.DisplayNameEn,
			RecordDate:    now.AddDate(0, 0, -3).Format("2006-01-02"),
			Status:        "present",
			NoteZh:        "课堂互动积极",
			NoteEn:        "Active in class",
		},
		{
			ID:            "att_sandbox_03",
			ClassID:       primaryClass.ID,
			StudentID:     sandboxStudent.ID,
			StudentName:   sandboxStudent.DisplayName,
			StudentNameEn: sandboxStudent.DisplayNameEn,
			RecordDate:    now.AddDate(0, 0, -2).Format("2006-01-02"),
			Status:        "present",
			NoteZh:        "按时出勤",
			NoteEn:        "On time",
		},
		{
			ID:            "att_sandbox_04",
			ClassID:       primaryClass.ID,
			StudentID:     sandboxStudent.ID,
			StudentName:   sandboxStudent.DisplayName,
			StudentNameEn: sandboxStudent.DisplayNameEn,
			RecordDate:    now.AddDate(0, 0, -1).Format("2006-01-02"),
			Status:        "present",
			NoteZh:        "按时出勤",
			NoteEn:        "On time",
		},
		{
			ID:            "att_sandbox_05",
			ClassID:       primaryClass.ID,
			StudentID:     sandboxStudent.ID,
			StudentName:   sandboxStudent.DisplayName,
			StudentNameEn: sandboxStudent.DisplayNameEn,
			RecordDate:    now.Format("2006-01-02"),
			Status:        "late",
			NoteZh:        "迟到 3 分钟（沙盒示例）",
			NoteEn:        "Arrived 3 min late (Sandbox)",
		},
	}

	classIDRef := primaryClass.ID
	announcements := []WorkspaceAnnouncementItem{
		{
			ID:           "ann_sandbox_01",
			ClassID:      &classIDRef,
			Audience:     "all",
			TitleZh:      "欢迎体验 TriEduOS 30 秒只读沙盒工作台",
			TitleEn:      "Welcome to TriEduOS 30s Read-Only Sandbox",
			BodyZh:       "当前展示的是隔离沙盒内存示例数据，您可以自由浏览班级、作业、课表与家校联动视图，所有写操作均受只读保护。",
			BodyEn:       "You are viewing isolated in-memory sandbox sample data. All write actions are safely blocked in read-only mode.",
			Priority:     "normal",
			IsPinned:     true,
			AuthorID:     sandboxTeacher.ID,
			AuthorName:   sandboxTeacher.DisplayName,
			AuthorNameEn: sandboxTeacher.DisplayNameEn,
			PublishedAt:  repository.FormatISO(now.Add(-2 * time.Hour)),
		},
	}

	messages := []WorkspaceMessageItem{
		{
			ID:              "msg_sandbox_01",
			SenderID:        sandboxTeacher.ID,
			SenderName:      sandboxTeacher.DisplayName,
			SenderNameEn:    sandboxTeacher.DisplayNameEn,
			SenderRole:      "teacher",
			RecipientID:     sandboxParent.ID,
			RecipientName:   sandboxParent.DisplayName,
			RecipientNameEn: sandboxParent.DisplayNameEn,
			Subject:         "本周几何专题学习反馈（沙盒示例）",
			Body:            "张宇涵同学本周课堂专注度很高，全等三角形证明题思路清晰，建议周末复习一次函数例题。",
			CreatedAt:       repository.FormatISO(now.Add(-4 * time.Hour)),
		},
	}

	var (
		scoreSum       float64
		scoredCount    int
		publishedCount int
		pendingCount   int
		completedCount int
	)
	for _, a := range assignments {
		if a.Score != nil {
			scoreSum += *a.Score
			scoredCount++
		}
		if a.Status == "published" {
			publishedCount++
		}
		if a.SubmissionStatus == "pending" || a.SubmissionStatus == "returned" {
			pendingCount++
		}
		if a.SubmissionStatus == "submitted" || a.SubmissionStatus == "graded" || a.SubmissionStatus == "late" {
			completedCount++
		}
	}
	avgScore := 0
	if scoredCount > 0 {
		avgScore = int(math.Round(scoreSum / float64(scoredCount)))
	}

	presentCount := 0
	for _, att := range attendance {
		if att.Status == "present" {
			presentCount++
		}
	}
	attendanceRate := 100.0
	if len(attendance) > 0 {
		attendanceRate = math.Round((float64(presentCount)/float64(len(attendance)))*1000) / 10
	}
	attendanceRateStr := fmt.Sprintf("%g%%", attendanceRate)

	var (
		stats              WorkspaceStats
		parentLinkCodesPtr *[]repository.ParentLinkCodeInfo
		linkedChildrenPtr  *[]repository.LinkedChildSummary
		childSummary       *WorkspaceChildSummary
	)

	switch normalizedRole {
	case "student":
		emptyCodes := make([]repository.ParentLinkCodeInfo, 0)
		parentLinkCodesPtr = &emptyCodes
		tertiary := "—"
		if avgScore > 0 {
			tertiary = fmt.Sprintf("%d", avgScore)
		}
		stats = WorkspaceStats{
			PrimaryCount:    len(courses),
			SecondaryCount:  pendingCount,
			TertiaryValue:   tertiary,
			QuaternaryCount: completedCount,
		}
	case "parent":
		parentScoreItems := make([]NormalizedScoreItem, 0, len(assignments))
		for _, a := range assignments {
			if a.Score != nil {
				scoreCopy := *a.Score
				parentScoreItems = append(parentScoreItems, NormalizedScoreItem{
					Score:    &scoreCopy,
					MaxScore: a.MaxScore,
				})
			}
		}
		pPresent, pLate, pAbsent, pExcused := 0, 0, 0, 0
		for _, att := range attendance {
			switch att.Status {
			case "present":
				pPresent++
			case "late":
				pLate++
			case "absent":
				pAbsent++
			case "excused":
				pExcused++
			}
		}
		parentMetrics := ComputeParentWorkspaceMetrics(parentScoreItems, pPresent, pLate, pAbsent, pExcused)
		child := repository.LinkedChildSummary{
			StudentID:            sandboxStudent.ID,
			DisplayName:          sandboxStudent.DisplayName,
			DisplayNameEn:        sandboxStudent.DisplayNameEn,
			Relationship:         "parent",
			ClassName:            primaryClass.ClassName,
			ClassNameEn:          primaryClass.ClassNameEn,
			AttendanceRate:       attendanceRate,
			AverageScore:         avgScore,
			CompletedAssignments: completedCount,
			TotalAssignments:     len(assignments),
		}
		children := []repository.LinkedChildSummary{child}
		linkedChildrenPtr = &children
		childSummary = &WorkspaceChildSummary{
			StudentID:            child.StudentID,
			DisplayName:          child.DisplayName,
			DisplayNameEn:        child.DisplayNameEn,
			ClassName:            child.ClassName,
			ClassNameEn:          child.ClassNameEn,
			AttendanceRate:       attendanceRate,
			AverageScore:         avgScore,
			CompletedAssignments: completedCount,
			TotalAssignments:     len(assignments),
		}
		stats = WorkspaceStats{
			PrimaryCount:    parentMetrics.AverageScoreInt,
			SecondaryCount:  completedCount,
			TertiaryValue:   parentMetrics.AttendanceRateEn,
			QuaternaryCount: len(messages),
		}
	default:
		stats = WorkspaceStats{
			PrimaryCount:    len(classes),
			SecondaryCount:  publishedCount,
			TertiaryValue:   attendanceRateStr,
			QuaternaryCount: len(announcements),
		}
	}

	return &WorkspaceDashboardResponse{
		Role:            normalizedRole,
		DataSource:      "seed-fallback",
		School:          school,
		CurrentUser:     currentUser,
		DefaultClassID:  defaultClassID,
		Stats:           stats,
		Classes:         classes,
		Courses:         courses,
		Assignments:     assignments,
		Attendance:      attendance,
		Announcements:   announcements,
		Messages:        messages,
		Materials:       make([]storage.ObjectSummary, 0),
		ParentLinkCodes: parentLinkCodesPtr,
		LinkedChildren:  linkedChildrenPtr,
		ChildSummary:    childSummary,
	}, nil
}

func (s *AssignmentService) GetWorkspaceDashboard(
	ctx context.Context,
	user *auth.AuthUser,
	role string,
	selectedStudentID string,
) (*WorkspaceDashboardResponse, error) {
	selectedStudentID = strings.TrimSpace(selectedStudentID)
	sandboxTenant := isSandboxTenantUser(user)
	if sandboxTenant && (s.repo == nil || s.repo.Pool() == nil) {
		return buildSandboxWorkspaceDashboard(role, user, selectedStudentID)
	}

	pool := s.repo.Pool()
	if err := repository.RequirePool(pool); err != nil {
		return nil, err
	}

	if sandboxTenant {
		var existingSchoolID string
		err := pool.QueryRow(
			ctx,
			`SELECT id FROM schools WHERE id = $1 LIMIT 1`,
			auth.SandboxSchoolID,
		).Scan(&existingSchoolID)
		if errors.Is(err, pgx.ErrNoRows) {
			return buildSandboxWorkspaceDashboard(role, user, selectedStudentID)
		}
		if err != nil {
			return nil, apierror.Internal("Failed to load school metadata")
		}
	}

	authRepo := repository.NewAuthRepository(pool)
	isUnrestricted := user.Role == "admin"

	// Parent authorization check when ?studentId= is explicitly provided
	if role == "parent" && selectedStudentID != "" && !isUnrestricted {
		linked, err := authRepo.IsParentLinkedToStudent(ctx, user.ID, selectedStudentID)
		if err != nil {
			return nil, apierror.Internal("Failed to verify parent-student relationship")
		}
		if !linked {
			return nil, apierror.Forbidden("FORBIDDEN", "You are not authorized to access this student's records")
		}
	}

	// Phase 1: Concurrently fetch school metadata, current user profile, and role-scoped classes/children
	school := WorkspaceSchool{}
	currentUser := WorkspaceCurrentUser{
		ID:            user.ID,
		DisplayName:   user.DisplayName,
		DisplayNameEn: user.DisplayNameEn,
		Role:          user.Role,
	}
	classes := make([]repository.SchoolClassSummary, 0)
	var parentLinkCodesPtr *[]repository.ParentLinkCodeInfo
	var linkedChildrenPtr *[]repository.LinkedChildSummary
	var activeChild *repository.LinkedChildSummary

	phase1, phase1Ctx := observability.SafeGroupWithContext(ctx, "assignment_workspace_phase1")
	phase1.SetLimit(4)

	// 1. School metadata
	phase1.Go(func() error {
		if strings.TrimSpace(user.SchoolID) == "" {
			return apierror.NotFound("SCHOOL_NOT_FOUND", "School not found")
		}
		var sVal WorkspaceSchool
		err := pool.QueryRow(
			phase1Ctx,
			`SELECT id, name, name_en, code FROM schools WHERE id = $1 LIMIT 1`,
			user.SchoolID,
		).Scan(&sVal.ID, &sVal.Name, &sVal.NameEn, &sVal.Code)
		if err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return apierror.NotFound("SCHOOL_NOT_FOUND", "School not found")
			}
			return apierror.Internal("Failed to load school metadata")
		}
		school = sVal
		return nil
	})

	// 2. Current user profile + primary class
	phase1.Go(func() error {
		cu := currentUser
		var userClassID, userClassName, userClassNameEn *string
		if err := pool.QueryRow(
			phase1Ctx,
			`SELECT u.id, u.display_name, u.display_name_en, u.role, rp.class_id, gc.class_name, gc.class_name_en
			 FROM users u
			 LEFT JOIN role_profiles rp ON rp.user_id = u.id
			 LEFT JOIN grades_classes gc ON gc.id = rp.class_id
			 WHERE u.id = $1
			 LIMIT 1`,
			user.ID,
		).Scan(
			&cu.ID, &cu.DisplayName, &cu.DisplayNameEn, &cu.Role,
			&userClassID, &userClassName, &userClassNameEn,
		); err == nil {
			if userClassID != nil {
				cu.ClassID = strings.TrimSpace(*userClassID)
			}
			if userClassName != nil {
				cu.ClassName = *userClassName
			}
			if userClassNameEn != nil {
				cu.ClassNameEn = *userClassNameEn
			}
		}
		currentUser = cu
		return nil
	})

	// 3. Role-scoped classes, parentLinkCodes, linkedChildren & activeChild
	switch role {
	case "student":
		phase1.Go(func() error {
			if cls, err := s.classRepo.ListClassesForUser(phase1Ctx, user); err == nil && cls != nil {
				classes = cls
			}
			return nil
		})
		phase1.Go(func() error {
			codes, err := authRepo.ListActiveParentLinkCodes(phase1Ctx, user.ID, time.Now().UTC())
			if err != nil || codes == nil {
				codes = make([]repository.ParentLinkCodeInfo, 0)
			}
			parentLinkCodesPtr = &codes
			return nil
		})

	case "parent":
		phase1.Go(func() error {
			children, err := authRepo.ListLinkedChildren(phase1Ctx, user.ID)
			if err != nil || children == nil {
				children = make([]repository.LinkedChildSummary, 0)
			}
			linkedChildrenPtr = &children

			var picked *repository.LinkedChildSummary
			if selectedStudentID != "" {
				for i := range children {
					if children[i].StudentID == selectedStudentID {
						picked = &children[i]
						break
					}
				}
			} else if len(children) > 0 {
				picked = &children[0]
			}
			activeChild = picked

			if picked != nil {
				cRows, err := pool.Query(
					phase1Ctx,
					`SELECT gc.id, gc.stage, gc.grade_level, gc.class_name, gc.class_name_en,
					        COALESCE(gc.subject, ''), gc.academic_year, COALESCE(gc.homeroom_teacher_id, ''),
					        (SELECT COUNT(DISTINCT ce2.student_user_id) FROM class_enrollments ce2 WHERE ce2.class_id = gc.id)
					 FROM class_enrollments ce
					 JOIN grades_classes gc ON gc.id = ce.class_id
					 WHERE ce.student_user_id = $1
					 ORDER BY gc.grade_level ASC`,
					picked.StudentID,
				)
				if err == nil {
					localClasses := make([]repository.SchoolClassSummary, 0)
					for cRows.Next() {
						var c repository.SchoolClassSummary
						if cRows.Scan(
							&c.ID, &c.Stage, &c.GradeLevel, &c.ClassName, &c.ClassNameEn,
							&c.Subject, &c.AcademicYear, &c.HomeroomTeacherID, &c.StudentCount,
						) == nil {
							localClasses = append(localClasses, c)
						}
					}
					cRows.Close()
					classes = localClasses
				}
			} else if isUnrestricted {
				if cls, err := s.classRepo.ListClassesForUser(phase1Ctx, user); err == nil && cls != nil {
					classes = cls
				}
			}
			return nil
		})

	default: // teacher or admin
		phase1.Go(func() error {
			if cls, err := s.classRepo.ListClassesForUser(phase1Ctx, user); err == nil && cls != nil {
				classes = cls
			}
			return nil
		})
	}

	if err := phase1.Wait(); err != nil {
		return nil, err
	}

	defaultClassID := ResolveDefaultWorkspaceClassID(classes, currentUser.ClassID)
	SyncWorkspaceCurrentUserClass(&currentUser, classes, defaultClassID)

	scopedClassIDs := make([]string, 0, len(classes))
	seenClass := make(map[string]struct{}, len(classes))
	for _, c := range classes {
		if _, ok := seenClass[c.ID]; !ok {
			seenClass[c.ID] = struct{}{}
			scopedClassIDs = append(scopedClassIDs, c.ID)
		}
	}
	hasScopedClasses := len(scopedClassIDs) > 0

	targetStudentID := ""
	switch role {
	case "student":
		targetStudentID = user.ID
	case "parent":
		if activeChild != nil {
			targetStudentID = activeChild.StudentID
		}
	}

	// Phase 2: Concurrently fan out courses, assignments, attendance, announcements, messages, and school-scoped materials
	courses := make([]WorkspaceCourseItem, 0)
	assignments := make([]WorkspaceAssignmentItem, 0)
	attendance := make([]repository.AttendanceItem, 0)
	announcements := make([]WorkspaceAnnouncementItem, 0)
	messages := make([]WorkspaceMessageItem, 0)
	materials := make([]storage.ObjectSummary, 0)

	phase2, phase2Ctx := observability.SafeGroupWithContext(ctx, "assignment_workspace_phase2")
	phase2.SetLimit(5)

	// 4. Courses (bounded with LIMIT 100)
	phase2.Go(func() error {
		var (
			cRows pgx.Rows
			cErr  error
		)
		baseCourseSQL := `
			SELECT sc.id, sc.class_id, sc.code, sc.name_zh, sc.name_en, sc.stage, sc.schedule_json,
			       u.display_name AS teacher_name, u.display_name_en AS teacher_name_en
			FROM subjects_courses sc
			JOIN users u ON u.id = sc.teacher_user_id
		`
		switch {
		case isUnrestricted:
			cRows, cErr = pool.Query(phase2Ctx, baseCourseSQL+` WHERE sc.school_id = $1 ORDER BY sc.id ASC LIMIT 100`, school.ID)
		case role == "teacher":
			if hasScopedClasses {
				cRows, cErr = pool.Query(
					phase2Ctx,
					baseCourseSQL+` WHERE sc.school_id = $1 AND (sc.teacher_user_id = $2 OR sc.class_id = ANY($3)) ORDER BY sc.id ASC LIMIT 100`,
					school.ID, user.ID, scopedClassIDs,
				)
			} else {
				cRows, cErr = pool.Query(
					phase2Ctx,
					baseCourseSQL+` WHERE sc.school_id = $1 AND sc.teacher_user_id = $2 ORDER BY sc.id ASC LIMIT 100`,
					school.ID, user.ID,
				)
			}
		case hasScopedClasses:
			cRows, cErr = pool.Query(
				phase2Ctx,
				baseCourseSQL+` WHERE sc.school_id = $1 AND sc.class_id = ANY($2) ORDER BY sc.id ASC LIMIT 100`,
				school.ID, scopedClassIDs,
			)
		}
		if cErr == nil && cRows != nil {
			localCourses := make([]WorkspaceCourseItem, 0)
			for cRows.Next() {
				var (
					item         WorkspaceCourseItem
					scheduleJSON string
				)
				if cRows.Scan(
					&item.ID, &item.ClassID, &item.Code, &item.NameZh, &item.NameEn,
					&item.Stage, &scheduleJSON, &item.TeacherName, &item.TeacherNameEn,
				) == nil {
					sched := make([]WorkspaceCourseSchedule, 0)
					if scheduleJSON != "" {
						_ = json.Unmarshal([]byte(scheduleJSON), &sched)
						if sched == nil {
							sched = make([]WorkspaceCourseSchedule, 0)
						}
					}
					item.Schedule = sched
					localCourses = append(localCourses, item)
				}
			}
			cRows.Close()
			courses = localCourses
		}
		return nil
	})

	// 5. Assignments (CTE bounded pre-aggregation matching historical TypeScript semantics)
	phase2.Go(func() error {
		buildAsgSQL := func(whereClause string, subParamIdx int) string {
			return fmt.Sprintf(`
				WITH scoped_assignments AS (
					SELECT a.id, a.course_id, a.class_id, a.title_zh, a.title_en,
					       a.description_zh, a.description_en, a.assignment_type,
					       a.attachment_key, a.due_at, a.publish_at, a.max_score, a.status,
					       a.target_student_ids_json,
					       sc.name_zh AS course_name_zh, sc.name_en AS course_name_en
					FROM assignments a
					JOIN subjects_courses sc ON sc.id = a.course_id
					WHERE a.deleted_at IS NULL AND %s
					ORDER BY a.due_at ASC
					LIMIT 100
				),
				sub_counts AS (
					SELECT sub.assignment_id, COUNT(*) AS submitted_count
					FROM submissions sub
					JOIN scoped_assignments sa ON sa.id = sub.assignment_id
					WHERE sub.status IN ('submitted', 'graded', 'late')
					  AND (
					    sa.target_student_ids_json = '[]'
					    OR sa.target_student_ids_json::jsonb ? sub.student_user_id
					  )
					GROUP BY sub.assignment_id
				),
				enr_counts AS (
					SELECT ce.class_id, COUNT(DISTINCT ce.student_user_id) AS enrolled_count
					FROM class_enrollments ce
					WHERE ce.class_id IN (SELECT DISTINCT class_id FROM scoped_assignments)
					GROUP BY ce.class_id
				)
				SELECT sa.id, sa.course_id, sa.class_id, sa.course_name_zh, sa.course_name_en,
				       sa.title_zh, sa.title_en, sa.description_zh, sa.description_en, sa.assignment_type,
				       sa.attachment_key, sa.due_at, sa.publish_at, sa.max_score, sa.status,
				       sa.target_student_ids_json,
				       s.status AS submission_status, s.score, s.feedback,
				       s.voice_feedback_key, s.voice_feedback_mime, s.voice_feedback_duration_sec,
				       COALESCE(s.grade_release_status, 'released') AS grade_release_status,
				       COALESCE(s.is_late, FALSE) AS is_late,
				       COALESCE(sub_counts.submitted_count, 0) AS submitted_count,
				       COALESCE(enr_counts.enrolled_count, 0) AS enrolled_count,
				       ado.extended_due_at, COALESCE(ado.waive_late_penalty, TRUE), COALESCE(ado.reason, '')
				FROM scoped_assignments sa
				LEFT JOIN submissions s ON s.assignment_id = sa.id AND s.student_user_id = $%d
				LEFT JOIN assignment_due_overrides ado ON ado.assignment_id = sa.id AND ado.student_user_id = $%d
				LEFT JOIN sub_counts ON sub_counts.assignment_id = sa.id
				LEFT JOIN enr_counts ON enr_counts.class_id = sa.class_id
				ORDER BY COALESCE(ado.extended_due_at, sa.due_at) ASC`, whereClause, subParamIdx, subParamIdx)
		}

		now := time.Now().UTC()
		var (
			aRows pgx.Rows
			aErr  error
		)
		switch {
		case isUnrestricted:
			aRows, aErr = pool.Query(phase2Ctx, buildAsgSQL("sc.school_id = $1", 2), school.ID, targetStudentID)
		case role == "teacher":
			if hasScopedClasses {
				aRows, aErr = pool.Query(
					phase2Ctx,
					buildAsgSQL("sc.school_id = $1 AND (a.teacher_user_id = $2 OR a.class_id = ANY($3))", 4),
					school.ID, user.ID, scopedClassIDs, targetStudentID,
				)
			} else {
				aRows, aErr = pool.Query(
					phase2Ctx,
					buildAsgSQL("sc.school_id = $1 AND a.teacher_user_id = $2", 3),
					school.ID, user.ID, targetStudentID,
				)
			}
		case hasScopedClasses:
			aRows, aErr = pool.Query(
				phase2Ctx,
				buildAsgSQL("a.class_id = ANY($1) AND a.status != 'draft' AND (a.publish_at IS NULL OR a.publish_at <= $2) AND (COALESCE(NULLIF(BTRIM(a.target_student_ids_json), ''), '[]') = '[]' OR COALESCE(NULLIF(BTRIM(a.target_student_ids_json), ''), '[]')::jsonb ? $3)", 3),
				scopedClassIDs, now, targetStudentID,
			)
		}
		if aErr == nil && aRows != nil {
			localAssignments := make([]WorkspaceAssignmentItem, 0)
			for aRows.Next() {
				var (
					item                 WorkspaceAssignmentItem
					dueAt                time.Time
					publishAt            *time.Time
					targetStudentIDsJSON string
					subStatus            *string
					gradeReleaseStatus   string
					isLateFlag           bool
					enrolledCount        int
					extendedDueAt        *time.Time
					waiveLatePenalty     bool
					extensionReason      string
				)
				if aRows.Scan(
					&item.ID, &item.CourseID, &item.ClassID, &item.CourseNameZh, &item.CourseNameEn,
					&item.TitleZh, &item.TitleEn, &item.DescriptionZh, &item.DescriptionEn, &item.AssignmentType,
					&item.AttachmentKey, &dueAt, &publishAt, &item.MaxScore, &item.Status,
					&targetStudentIDsJSON,
					&subStatus, &item.Score, &item.Feedback,
					&item.VoiceFeedbackKey, &item.VoiceFeedbackMime, &item.VoiceFeedbackDurationSec,
					&gradeReleaseStatus, &isLateFlag, &item.SubmittedCount, &enrolledCount,
					&extendedDueAt, &waiveLatePenalty, &extensionReason,
				) == nil {
					if role == "student" || role == "parent" {
						var ov *repository.AssignmentDueOverrideRecord
						if extendedDueAt != nil {
							ov = &repository.AssignmentDueOverrideRecord{
								ExtendedDueAt:    *extendedDueAt,
								WaiveLatePenalty: waiveLatePenalty,
								Reason:           extensionReason,
							}
						}
						effDue := ResolveEffectiveDueDate(dueAt, ov)
						item.DueAt = repository.FormatISO(effDue.EffectiveDueAt)
						item.EffectiveDueAt = repository.FormatISO(effDue.EffectiveDueAt)
						item.OriginalDueAt = repository.FormatISO(effDue.OriginalDueAt)
						item.IsExtended = effDue.IsExtended
						if effDue.IsExtended {
							item.ExtensionReason = effDue.Reason
							waiveCopy := effDue.WaiveLatePenalty
							item.WaiveLatePenalty = &waiveCopy
						}
					} else {
						item.DueAt = repository.FormatISO(dueAt)
					}
					item.PublishAt = repository.FormatISOPtr(publishAt)
					item.IsScheduled = item.Status == "published" && publishAt != nil && publishAt.After(now)
					rawSt := "pending"
					if subStatus != nil && *subStatus != "" {
						rawSt = *subStatus
					}
					item.GradeReleaseStatus = NormalizeGradeReleaseStatus(gradeReleaseStatus)
					if role == "student" || role == "parent" {
						effSt, pendingRelease := EffectiveStatusForStudentOrParent(rawSt, item.GradeReleaseStatus, isLateFlag)
						item.SubmissionStatus = effSt
						item.GradePendingRelease = pendingRelease
						if pendingRelease {
							item.Score = nil
							item.Feedback = nil
							item.VoiceFeedbackKey = nil
							item.VoiceFeedbackMime = nil
							item.VoiceFeedbackDurationSec = nil
						}
					} else {
						item.SubmissionStatus = rawSt
					}
					expectedTotal := enrolledCount
					if targets := parseTargetIDsJSON(targetStudentIDsJSON); len(targets) > 0 {
						expectedTotal = len(targets)
					}
					item.TotalStudents = max(expectedTotal, item.SubmittedCount)
					localAssignments = append(localAssignments, item)
				}
			}
			aRows.Close()
			assignments = localAssignments
		}
		return nil
	})

	// 6. Attendance (limit 30)
	phase2.Go(func() error {
		var (
			attRows pgx.Rows
			attErr  error
		)
		baseAttSQL := `
			SELECT ar.id, ar.class_id, ar.student_user_id, ar.record_date, ar.status, ar.note_zh, ar.note_en,
			       u.display_name AS student_name, u.display_name_en AS student_name_en
			FROM attendance_records ar
			JOIN users u ON u.id = ar.student_user_id
		`
		switch {
		case isUnrestricted:
			attRows, attErr = pool.Query(phase2Ctx, baseAttSQL+` WHERE u.school_id = $1 ORDER BY ar.record_date DESC LIMIT 30`, school.ID)
		case role == "teacher":
			if hasScopedClasses {
				attRows, attErr = pool.Query(phase2Ctx, baseAttSQL+` WHERE ar.class_id = ANY($1) ORDER BY ar.record_date DESC LIMIT 30`, scopedClassIDs)
			}
		case role == "parent" && targetStudentID != "":
			cutoffDate := ParentAttendanceWindowCutoffDate(time.Now().UTC())
			attRows, attErr = pool.Query(
				phase2Ctx,
				baseAttSQL+` WHERE ar.student_user_id = $1 AND ar.record_date >= $2 ORDER BY ar.record_date DESC, ar.created_at DESC, ar.id DESC LIMIT 500`,
				targetStudentID, cutoffDate,
			)
		case targetStudentID != "":
			attRows, attErr = pool.Query(phase2Ctx, baseAttSQL+` WHERE ar.student_user_id = $1 ORDER BY ar.record_date DESC LIMIT 30`, targetStudentID)
		}
		if attErr == nil && attRows != nil {
			localAtt := make([]repository.AttendanceItem, 0)
			for attRows.Next() {
				var item repository.AttendanceItem
				if attRows.Scan(
					&item.ID, &item.ClassID, &item.StudentID, &item.RecordDate, &item.Status,
					&item.NoteZh, &item.NoteEn, &item.StudentName, &item.StudentNameEn,
				) == nil {
					localAtt = append(localAtt, item)
				}
			}
			attRows.Close()
			attendance = localAtt
		}
		return nil
	})

	// 7. Announcements (limit 30)
	phase2.Go(func() error {
		conds := []string{"an.school_id = $1"}
		args := []any{school.ID}
		argIdx := 2
		if role == "student" {
			conds = append(conds, "an.audience IN ('all', 'students')")
		} else if role == "parent" {
			conds = append(conds, "an.audience IN ('all', 'parents')")
		}
		if !isUnrestricted {
			if hasScopedClasses {
				conds = append(conds, fmt.Sprintf("(an.class_id IS NULL OR an.class_id = ANY($%d))", argIdx))
				args = append(args, scopedClassIDs)
				argIdx++
			} else {
				conds = append(conds, "an.class_id IS NULL")
			}
		}
		annQuery := fmt.Sprintf(`
			SELECT an.id, an.class_id, an.author_user_id, an.audience, an.title_zh, an.title_en,
			       an.body_zh, an.body_en, an.priority, an.is_pinned, an.published_at,
			       an.attachment_key, an.attachment_name, an.attachment_mime, an.updated_at, an.last_reminded_at,
			       u.display_name AS author_name, u.display_name_en AS author_name_en
			FROM announcements an
			JOIN users u ON u.id = an.author_user_id
			WHERE an.deleted_at IS NULL AND %s
			ORDER BY an.is_pinned DESC, an.published_at DESC
			LIMIT 30`, strings.Join(conds, " AND "))
		if annRows, err := pool.Query(phase2Ctx, annQuery, args...); err == nil {
			localAnns := make([]WorkspaceAnnouncementItem, 0)
			for annRows.Next() {
				var (
					item           WorkspaceAnnouncementItem
					isPinnedInt    int
					publishedAt    time.Time
					updatedAt      *time.Time
					lastRemindedAt *time.Time
				)
				if annRows.Scan(
					&item.ID, &item.ClassID, &item.AuthorID, &item.Audience, &item.TitleZh, &item.TitleEn,
					&item.BodyZh, &item.BodyEn, &item.Priority, &isPinnedInt, &publishedAt,
					&item.AttachmentKey, &item.AttachmentName, &item.AttachmentMime, &updatedAt, &lastRemindedAt,
					&item.AuthorName, &item.AuthorNameEn,
				) == nil {
					item.IsPinned = isPinnedInt == 1
					item.PublishedAt = repository.FormatISO(publishedAt)
					item.UpdatedAt = repository.FormatISOPtr(updatedAt)
					item.LastRemindedAt = repository.FormatISOPtr(lastRemindedAt)
					localAnns = append(localAnns, item)
				}
			}
			annRows.Close()
			announcements = localAnns
		}
		return nil
	})

	// 8. Home-school messages (limit 20)
	phase2.Go(func() error {
		conds := []string{"m.school_id = $1"}
		args := []any{school.ID}
		argIdx := 2
		if !isUnrestricted {
			conds = append(conds, fmt.Sprintf("(m.sender_user_id = $%d OR m.recipient_user_id = $%d)", argIdx, argIdx))
			args = append(args, user.ID)
			argIdx++
			if role == "parent" && targetStudentID != "" {
				conds = append(conds, fmt.Sprintf("(m.student_user_id IS NULL OR m.student_user_id = $%d)", argIdx))
				args = append(args, targetStudentID)
				argIdx++
			}
		}
		conds = append(conds, "m.delivery_status = 'sent'")
		msgQuery := fmt.Sprintf(`
			SELECT m.id, m.sender_user_id, m.recipient_user_id, m.subject, m.body, m.created_at,
			       s.display_name AS sender_name, s.display_name_en AS sender_name_en, s.role AS sender_role,
			       r.display_name AS recipient_name, r.display_name_en AS recipient_name_en
			FROM home_school_messages m
			JOIN users s ON s.id = m.sender_user_id
			JOIN users r ON r.id = m.recipient_user_id
			WHERE %s
			ORDER BY m.created_at DESC
			LIMIT 20`, strings.Join(conds, " AND "))
		if msgRows, err := pool.Query(phase2Ctx, msgQuery, args...); err == nil {
			localMsgs := make([]WorkspaceMessageItem, 0)
			for msgRows.Next() {
				var (
					item      WorkspaceMessageItem
					createdAt time.Time
				)
				if msgRows.Scan(
					&item.ID, &item.SenderID, &item.RecipientID, &item.Subject, &item.Body, &createdAt,
					&item.SenderName, &item.SenderNameEn, &item.SenderRole,
					&item.RecipientName, &item.RecipientNameEn,
				) == nil {
					item.CreatedAt = repository.FormatISO(createdAt)
					localMsgs = append(localMsgs, item)
				}
			}
			msgRows.Close()
			messages = localMsgs
		}
		return nil
	})

	// 9. Materials from storage (strictly scoped by role, enrolled/taught classes, and parent-child bindings)
	if s.store != nil {
		visibleStudentIDs := make([]string, 0, 1)
		if targetStudentID != "" {
			visibleStudentIDs = append(visibleStudentIDs, targetStudentID)
		}
		phase2.Go(func() error {
			materials = s.aggregateVisibleMaterials(phase2Ctx, user, school.ID, scopedClassIDs, visibleStudentIDs, nil)
			return nil
		})
	}

	_ = phase2.Wait()

	// 10. Aggregate stats & parent childSummary
	var (
		scoreSum       float64
		scoredCount    int
		publishedCount int
		pendingCount   int
		completedCount int
	)
	for _, a := range assignments {
		if a.Score != nil {
			scoreSum += *a.Score
			scoredCount++
		}
		if a.Status == "published" {
			publishedCount++
		}
		if a.SubmissionStatus == "pending" || a.SubmissionStatus == "returned" {
			pendingCount++
		}
		if a.SubmissionStatus == "submitted" || a.SubmissionStatus == "graded" || a.SubmissionStatus == "late" {
			completedCount++
		}
	}
	avgScore := 0
	if scoredCount > 0 {
		avgScore = int(math.Round(scoreSum / float64(scoredCount)))
	}

	presentCount := 0
	for _, att := range attendance {
		if att.Status == "present" {
			presentCount++
		}
	}
	attendanceRate := 100.0
	if len(attendance) > 0 {
		attendanceRate = math.Round((float64(presentCount)/float64(len(attendance)))*1000) / 10
	}
	attendanceRateStr := fmt.Sprintf("%g%%", attendanceRate)

	var stats WorkspaceStats
	switch role {
	case "student":
		tertiary := "—"
		if avgScore > 0 {
			tertiary = fmt.Sprintf("%d", avgScore)
		}
		stats = WorkspaceStats{
			PrimaryCount:    len(courses),
			SecondaryCount:  pendingCount,
			TertiaryValue:   tertiary,
			QuaternaryCount: completedCount,
		}
	case "parent":
		if activeChild != nil {
			parentScoreItems := make([]NormalizedScoreItem, 0, len(assignments))
			for _, a := range assignments {
				if a.Score != nil {
					scoreCopy := *a.Score
					parentScoreItems = append(parentScoreItems, NormalizedScoreItem{
						Score:    &scoreCopy,
						MaxScore: a.MaxScore,
					})
				}
			}
			pPresent, pLate, pAbsent, pExcused := 0, 0, 0, 0
			for _, att := range attendance {
				switch att.Status {
				case "present":
					pPresent++
				case "late":
					pLate++
				case "absent":
					pAbsent++
				case "excused":
					pExcused++
				}
			}
			parentMetrics := ComputeParentWorkspaceMetrics(parentScoreItems, pPresent, pLate, pAbsent, pExcused)
			stats = WorkspaceStats{
				PrimaryCount:    parentMetrics.AverageScoreInt,
				SecondaryCount:  completedCount,
				TertiaryValue:   parentMetrics.AttendanceRateEn,
				QuaternaryCount: len(messages),
			}
		} else {
			stats = WorkspaceStats{
				PrimaryCount:    0,
				SecondaryCount:  0,
				TertiaryValue:   "—",
				QuaternaryCount: len(messages),
			}
		}
	default: // teacher / admin
		stats = WorkspaceStats{
			PrimaryCount:    len(classes),
			SecondaryCount:  publishedCount,
			TertiaryValue:   attendanceRateStr,
			QuaternaryCount: len(announcements),
		}
	}

	var childSummary *WorkspaceChildSummary
	if role == "parent" && activeChild != nil {
		childSummary = &WorkspaceChildSummary{
			StudentID:            activeChild.StudentID,
			DisplayName:          activeChild.DisplayName,
			DisplayNameEn:        activeChild.DisplayNameEn,
			ClassName:            activeChild.ClassName,
			ClassNameEn:          activeChild.ClassNameEn,
			AttendanceRate:       attendanceRate,
			AverageScore:         avgScore,
			CompletedAssignments: completedCount,
			TotalAssignments:     len(assignments),
		}
	}

	return &WorkspaceDashboardResponse{
		Role:            role,
		DataSource:      "postgres",
		School:          school,
		CurrentUser:     currentUser,
		DefaultClassID:  defaultClassID,
		Stats:           stats,
		Classes:         classes,
		Courses:         courses,
		Assignments:     assignments,
		Attendance:      attendance,
		Announcements:   announcements,
		Messages:        messages,
		Materials:       materials,
		ParentLinkCodes: parentLinkCodesPtr,
		LinkedChildren:  linkedChildrenPtr,
		ChildSummary:    childSummary,
	}, nil
}
