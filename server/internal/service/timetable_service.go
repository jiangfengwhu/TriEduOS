package service

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"log/slog"
	"slices"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/observability"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/textutil"
)

type timetableOverrideParentLookup interface {
	ListLinkedParentIDsByStudents(ctx context.Context, studentIDs []string) (map[string][]string, error)
}

type timetableOverrideClassStudentLookup interface {
	ListClassStudents(ctx context.Context, classID string) ([]repository.ClassStudentSummary, error)
}

type timetableOverrideRepo interface {
	FindSlotByID(ctx context.Context, slotID string) (*repository.TimetableSlot, error)
	ListSchoolDaySlots(ctx context.Context, schoolID, dayOfWeek string) ([]repository.TimetableSlot, error)
	ListSchoolDateOverrides(ctx context.Context, schoolID, overrideDate string) ([]repository.TimetableDateOverride, error)
	ValidateSchoolLessonPlan(ctx context.Context, in repository.LessonPlanOverrideValidationInput) (bool, error)
	CreateDateOverride(ctx context.Context, in repository.TimetableDateOverrideInsert, now time.Time) (*repository.TimetableDateOverride, error)
	DeleteDateOverride(ctx context.Context, overrideID string) error
	RespondDateOverrideHandover(ctx context.Context, schoolID, overrideID, status string, now time.Time) (*repository.TimetableDateOverride, error)
	SubmitDateOverrideFeedback(ctx context.Context, schoolID, overrideID, progress, homework, notes string, now time.Time) (*repository.TimetableDateOverride, error)
	ListSchoolAdminUserIDs(ctx context.Context, schoolID string) ([]string, error)
	SwapDateOverridesTx(
		ctx context.Context,
		schoolID, dateA, dateB, dayOfWeekA, dayOfWeekB string,
		now time.Time,
		buildFn func(
			baseA, baseB []repository.TimetableSlot,
			overridesA, overridesB []repository.TimetableDateOverride,
		) (repository.TimetableDateOverrideInsert, repository.TimetableDateOverrideInsert, []string, error),
	) (*repository.TimetableDateOverride, *repository.TimetableDateOverride, error)
	ListSchoolTeachers(ctx context.Context, schoolID string) ([]repository.SchoolTeacherOption, error)
	ListSchoolTeacherSubjects(ctx context.Context, schoolID string) (map[string][]string, error)
	FindDateOverrideByID(ctx context.Context, overrideID string) (*repository.TimetableDateOverride, error)
	FindLessonPlanForHandover(ctx context.Context, q repository.HandoverLessonPlanQuery) (*repository.LessonPlanItem, bool, error)
	ListClassDateLeavesForHandover(ctx context.Context, classID, dateStr string) (map[string]repository.HandoverStudentLeaveInfo, error)
	ListClassRecentAssignmentsForHandover(ctx context.Context, schoolID, classID string, totalStudents, limit int) ([]repository.HandoverAssignmentRow, error)
	ListValidSchoolTeacherIDs(ctx context.Context, schoolID string, teacherIDs []string) ([]string, error)
	ListSchoolClassIDs(ctx context.Context, schoolID string, classIDs []string) ([]string, error)
	ListOwnedClassIDs(ctx context.Context, teacherID string, classIDs []string) ([]string, error)
	Pool() *pgxpool.Pool
}

type timetableHandoverClassAccess interface {
	ListTeacherClassRoles(ctx context.Context, user *auth.AuthUser, classIDs []string) (map[string]string, error)
	GetSchoolTodayDate(ctx context.Context, schoolID string) (string, error)
	IsTeacherOfClass(ctx context.Context, user *auth.AuthUser, classID string) (bool, error)
	ListClassStudents(ctx context.Context, classID string) ([]repository.ClassStudentSummary, error)
}

type timetableOverrideNotificationDispatcher func(ctx context.Context, pool *pgxpool.Pool, items []repository.NotificationInput) error

// TimetableService manages class and school weekly timetables with 3D conflict detection.
type TimetableService struct {
	ttRepo           *repository.TimetableRepository
	overrideRepo     timetableOverrideRepo
	classRepo        *repository.ClassRepository
	classAccess      timetableHandoverClassAccess
	attRepo          timetableOverrideParentLookup
	studentLookup    timetableOverrideClassStudentLookup
	auditSvc         *AuditService
	notifyDispatcher timetableOverrideNotificationDispatcher
	asyncNotify      bool
	now              func() time.Time
}

func NewTimetableService(ttRepo *repository.TimetableRepository, classRepo *repository.ClassRepository) *TimetableService {
	var stuLookup timetableOverrideClassStudentLookup
	var clsAccess timetableHandoverClassAccess
	if classRepo != nil {
		stuLookup = classRepo
		clsAccess = classRepo
	}
	var ovRepo timetableOverrideRepo
	if ttRepo != nil {
		ovRepo = ttRepo
	}
	return &TimetableService{
		ttRepo:        ttRepo,
		overrideRepo:  ovRepo,
		classRepo:     classRepo,
		classAccess:   clsAccess,
		studentLookup: stuLookup,
		notifyDispatcher: func(ctx context.Context, pool *pgxpool.Pool, items []repository.NotificationInput) error {
			repository.DispatchNotifications(ctx, pool, items)
			return nil
		},
		asyncNotify: true,
		now:         func() time.Time { return time.Now().UTC() },
	}
}

func (s *TimetableService) getOverrideRepo() timetableOverrideRepo {
	if s != nil && s.overrideRepo != nil {
		return s.overrideRepo
	}
	if s != nil && s.ttRepo != nil {
		return s.ttRepo
	}
	return nil
}

func (s *TimetableService) getClassAccess() timetableHandoverClassAccess {
	if s != nil && s.classAccess != nil {
		return s.classAccess
	}
	if s != nil && s.classRepo != nil {
		return s.classRepo
	}
	return nil
}

func (s *TimetableService) SetAttendanceRepository(attRepo *repository.AttendanceRepository) {
	if attRepo == nil {
		s.attRepo = nil
		return
	}
	s.attRepo = attRepo
}

// SetAuditService attaches the school-scoped security audit service.
func (s *TimetableService) SetAuditService(auditSvc *AuditService) {
	if s == nil {
		return
	}
	s.auditSvc = auditSvc
}

func timetableDateOverrideAuditSnapshot(ov *repository.TimetableDateOverride, baseTeacherID string) map[string]any {
	if ov == nil {
		return nil
	}
	snap := map[string]any{
		"overrideId":      ov.ID,
		"classId":         ov.ClassID,
		"overrideDate":    ov.OverrideDate,
		"overrideType":    ov.OverrideType,
		"teacherUserId":   ov.TeacherUserID,
		"periodLabel":     ov.PeriodLabel,
		"startTime":       ov.StartTime,
		"endTime":         ov.EndTime,
		"subject":         ov.Subject,
		"room":            ov.Room,
		"hasHandoverNote": strings.TrimSpace(ov.HandoverNote) != "",
	}
	if strings.TrimSpace(ov.ClassName) != "" {
		snap["className"] = strings.TrimSpace(ov.ClassName)
	}
	if strings.TrimSpace(ov.TeacherName) != "" {
		snap["teacherName"] = strings.TrimSpace(ov.TeacherName)
	}
	if ov.BaseSlotID != nil && strings.TrimSpace(*ov.BaseSlotID) != "" {
		snap["baseSlotId"] = strings.TrimSpace(*ov.BaseSlotID)
	}
	if strings.TrimSpace(baseTeacherID) != "" {
		snap["baseSlotTeacherId"] = strings.TrimSpace(baseTeacherID)
	}
	if strings.TrimSpace(ov.Reason) != "" {
		snap["reason"] = textutil.TruncateRunes(strings.TrimSpace(ov.Reason), 200)
	}
	if ov.LessonPlanID != nil && strings.TrimSpace(*ov.LessonPlanID) != "" {
		snap["lessonPlanId"] = strings.TrimSpace(*ov.LessonPlanID)
	}
	if strings.TrimSpace(ov.CreatedBy) != "" {
		snap["createdBy"] = strings.TrimSpace(ov.CreatedBy)
	}
	return snap
}

type SchoolTimetableFilters struct {
	ClassID       string
	TeacherUserID string
	TeacherName   string
	Room          string
}

// ExtractSchoolTimetableFacets extracts deduplicated, lexicographically sorted
// teacher labels and room names from school timetable slots.
// Both returned slices are always non-nil so JSON marshals as [] rather than null.
func ExtractSchoolTimetableFacets(slots []repository.TimetableSlot) (teachers []string, rooms []string) {
	teacherSet := make(map[string]struct{})
	roomSet := make(map[string]struct{})

	for _, slot := range slots {
		teacher := strings.TrimSpace(slot.TeacherName)
		if teacher == "" {
			teacher = strings.TrimSpace(slot.TeacherUserID)
		}
		if teacher != "" {
			teacherSet[teacher] = struct{}{}
		}
		if room := strings.TrimSpace(slot.Room); room != "" {
			roomSet[room] = struct{}{}
		}
	}

	teachers = make([]string, 0, len(teacherSet))
	for teacher := range teacherSet {
		teachers = append(teachers, teacher)
	}
	slices.Sort(teachers)

	rooms = make([]string, 0, len(roomSet))
	for room := range roomSet {
		rooms = append(rooms, room)
	}
	slices.Sort(rooms)

	return teachers, rooms
}

type CreateTimetableSlotInput struct {
	TeacherUserID string `json:"teacherUserId"`
	DayOfWeek     string `json:"dayOfWeek"`
	PeriodLabel   string `json:"periodLabel"`
	StartTime     string `json:"startTime"`
	EndTime       string `json:"endTime"`
	Subject       string `json:"subject"`
	Room          string `json:"room"`
	Note          string `json:"note"`
}

type UpdateTimetableSlotInput struct {
	TeacherUserID *string `json:"teacherUserId"`
	DayOfWeek     *string `json:"dayOfWeek"`
	PeriodLabel   *string `json:"periodLabel"`
	StartTime     *string `json:"startTime"`
	EndTime       *string `json:"endTime"`
	Subject       *string `json:"subject"`
	Room          *string `json:"room"`
	Note          *string `json:"note"`
}

type BulkTimetableSlotItem struct {
	ID            string `json:"id"`
	ClassID       string `json:"classId"`
	TeacherUserID string `json:"teacherUserId"`
	DayOfWeek     string `json:"dayOfWeek"`
	PeriodLabel   string `json:"periodLabel"`
	StartTime     string `json:"startTime"`
	EndTime       string `json:"endTime"`
	Subject       string `json:"subject"`
	Room          string `json:"room"`
	Note          string `json:"note"`
}

type TimetableBulkSaveInput struct {
	ReplaceClassIDs []string                `json:"replaceClassIds"`
	Slots           []BulkTimetableSlotItem `json:"slots"`
}

type TimetableBulkSaveResponse struct {
	SavedCount int                        `json:"savedCount"`
	Slots      []repository.TimetableSlot `json:"slots"`
}

func sortTimetableSlots(slots []repository.TimetableSlot) {
	slices.SortStableFunc(slots, func(a, b repository.TimetableSlot) int {
		if c := cmp.Compare(DayOrder(a.DayOfWeek), DayOrder(b.DayOfWeek)); c != 0 {
			return c
		}
		return cmp.Compare(a.StartTime, b.StartTime)
	})
}

func toSlotLike(s repository.TimetableSlot) TimetableSlotLike {
	return TimetableSlotLike{
		ID:            s.ID,
		ClassID:       s.ClassID,
		ClassName:     s.ClassName,
		TeacherUserID: s.TeacherUserID,
		TeacherName:   s.TeacherName,
		DayOfWeek:     s.DayOfWeek,
		StartTime:     s.StartTime,
		EndTime:       s.EndTime,
		Subject:       s.Subject,
		Room:          s.Room,
	}
}

func (s *TimetableService) ensureTeacherOwnsClass(ctx context.Context, user *auth.AuthUser, classID string) error {
	return s.ensureTeacherOwnsClasses(ctx, user, []string{classID})
}

func (s *TimetableService) ensureTeacherOwnsClasses(ctx context.Context, user *auth.AuthUser, classIDs []string) error {
	if len(classIDs) == 0 {
		return nil
	}
	if user == nil || strings.TrimSpace(user.SchoolID) == "" {
		return apierror.Forbidden("FORBIDDEN", "You do not manage this class")
	}
	uniqueIDs := textutil.DedupeTrimmedStrings(classIDs)
	if len(uniqueIDs) == 0 {
		return nil
	}
	if user.Role != "admin" && user.Role != "teacher" {
		return apierror.Forbidden("FORBIDDEN", "You do not manage this class")
	}

	// 优先使用统一班级角色批量查询与分级权限矩阵校验；若测试中未注入 classRepo 则回退到仓储查询。
	if clsAccess := s.getClassAccess(); clsAccess != nil {
		roles, err := clsAccess.ListTeacherClassRoles(ctx, user, uniqueIDs)
		if err != nil {
			return err
		}
		for _, cid := range uniqueIDs {
			role, ok := roles[cid]
			if !ok || role == "" {
				return apierror.Forbidden("FORBIDDEN", "You do not manage this class")
			}
			if !repository.CanClassRolePerform(role, repository.ClassActionTimetableWrite) {
				return apierror.Forbidden("FORBIDDEN", "Your class role does not have permission to edit this class timetable")
			}
		}
		return nil
	}

	ovRepo := s.getOverrideRepo()
	if user.Role == "admin" {
		schoolClassIDs, err := ovRepo.ListSchoolClassIDs(ctx, user.SchoolID, uniqueIDs)
		if err != nil {
			return err
		}
		if len(schoolClassIDs) != len(uniqueIDs) {
			return apierror.Forbidden("FORBIDDEN", "You do not manage this class")
		}
		return nil
	}
	ownedIDs, err := ovRepo.ListOwnedClassIDs(ctx, user.ID, uniqueIDs)
	if err != nil {
		return err
	}
	if len(ownedIDs) != len(uniqueIDs) {
		return apierror.Forbidden("FORBIDDEN", "You do not manage this class")
	}
	return nil
}

func (s *TimetableService) ensureValidSchoolTeachers(ctx context.Context, user *auth.AuthUser, teacherUserIDs []string) error {
	uniqueIDs := textutil.DedupeTrimmedStrings(teacherUserIDs)
	if len(uniqueIDs) == 0 {
		return nil
	}
	if user == nil || strings.TrimSpace(user.SchoolID) == "" {
		return apierror.Forbidden("FORBIDDEN", "Selected teacher does not belong to your school or is not a teacher/admin")
	}
	validIDs, err := s.getOverrideRepo().ListValidSchoolTeacherIDs(ctx, user.SchoolID, uniqueIDs)
	if err != nil {
		return err
	}
	if len(validIDs) != len(uniqueIDs) {
		return apierror.Forbidden("FORBIDDEN", "Selected teacher does not belong to your school or is not a teacher/admin")
	}
	return nil
}

func (s *TimetableService) ListClassTimetable(ctx context.Context, user *auth.AuthUser, classID string) ([]repository.TimetableSlot, error) {
	allowed, err := s.classRepo.CanReadClass(ctx, user, classID)
	if err != nil {
		return nil, err
	}
	if !allowed {
		return nil, apierror.Forbidden("FORBIDDEN", "Not authorized to view this class timetable")
	}
	slots, err := s.ttRepo.ListClassTimetable(ctx, classID)
	if err != nil {
		return nil, err
	}
	sortTimetableSlots(slots)
	return slots, nil
}

func (s *TimetableService) ListSchoolTimetable(ctx context.Context, user *auth.AuthUser, filters SchoolTimetableFilters) ([]repository.TimetableSlot, error) {
	if user.Role != "teacher" && user.Role != "admin" {
		return nil, apierror.Forbidden("FORBIDDEN", "Only teachers and admins can view school timetable")
	}
	slots, err := s.ttRepo.ListSchoolTimetable(
		ctx,
		user.SchoolID,
		strings.TrimSpace(filters.ClassID),
		strings.TrimSpace(filters.TeacherUserID),
		strings.TrimSpace(filters.TeacherName),
		strings.TrimSpace(filters.Room),
	)
	if err != nil {
		return nil, err
	}
	sortTimetableSlots(slots)
	return slots, nil
}

func (s *TimetableService) CreateTimetableSlot(ctx context.Context, user *auth.AuthUser, classID string, input CreateTimetableSlotInput) (*repository.TimetableSlot, error) {
	if err := s.ensureTeacherOwnsClass(ctx, user, classID); err != nil {
		return nil, err
	}
	if !IsValidDayOfWeek(input.DayOfWeek) {
		return nil, apierror.BadRequest("INVALID_DAY", "dayOfWeek must be Mon..Sun")
	}
	startTime := strings.TrimSpace(input.StartTime)
	endTime := strings.TrimSpace(input.EndTime)
	subject := strings.TrimSpace(input.Subject)
	if startTime == "" || endTime == "" || subject == "" {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "startTime, endTime, and subject are required")
	}
	if startTime >= endTime {
		return nil, apierror.BadRequest("INVALID_TIME_RANGE", "endTime must be later than startTime")
	}

	teacherUserID := strings.TrimSpace(input.TeacherUserID)
	if teacherUserID == "" {
		teacherUserID = user.ID
	}
	if err := s.ensureValidSchoolTeachers(ctx, user, []string{teacherUserID}); err != nil {
		return nil, err
	}
	room := strings.TrimSpace(input.Room)

	sameDayRows, err := s.ttRepo.ListSchoolDaySlots(ctx, user.SchoolID, input.DayOfWeek)
	if err != nil {
		return nil, err
	}
	sameDayLike := make([]TimetableSlotLike, 0, len(sameDayRows))
	for _, r := range sameDayRows {
		sameDayLike = append(sameDayLike, toSlotLike(r))
	}

	conflicts := DetectTimetableSlotConflicts(TimetableSlotLike{
		ClassID:       classID,
		TeacherUserID: teacherUserID,
		DayOfWeek:     input.DayOfWeek,
		StartTime:     startTime,
		EndTime:       endTime,
		Subject:       subject,
		Room:          room,
	}, sameDayLike, "")
	if len(conflicts) > 0 {
		return nil, apierror.WithDetails(409, "TIMETABLE_CONFLICT", conflicts[0].Message, map[string]any{
			"conflicts": conflicts,
		})
	}

	return s.ttRepo.CreateSlot(ctx, repository.TimetableSlotInsert{
		ID:            auth.NewID("tt", 10),
		SchoolID:      user.SchoolID,
		ClassID:       classID,
		TeacherUserID: teacherUserID,
		DayOfWeek:     input.DayOfWeek,
		PeriodLabel:   strings.TrimSpace(input.PeriodLabel),
		StartTime:     startTime,
		EndTime:       endTime,
		Subject:       subject,
		Room:          room,
		Note:          strings.TrimSpace(input.Note),
	}, s.now())
}

func (s *TimetableService) UpdateTimetableSlot(ctx context.Context, user *auth.AuthUser, slotID string, input UpdateTimetableSlotInput) (*repository.TimetableSlot, error) {
	existing, err := s.ttRepo.FindSlotByID(ctx, slotID)
	if err != nil {
		return nil, err
	}
	if existing == nil {
		return nil, apierror.NotFound("NOT_FOUND", "Timetable slot not found")
	}
	if err := s.ensureTeacherOwnsClass(ctx, user, existing.ClassID); err != nil {
		return nil, err
	}

	dayOfWeek := existing.DayOfWeek
	if input.DayOfWeek != nil {
		dayOfWeek = *input.DayOfWeek
	}
	if !IsValidDayOfWeek(dayOfWeek) {
		return nil, apierror.BadRequest("INVALID_DAY", "dayOfWeek must be Mon..Sun")
	}

	subject := existing.Subject
	if input.Subject != nil {
		subject = strings.TrimSpace(*input.Subject)
	}
	startTime := existing.StartTime
	if input.StartTime != nil {
		startTime = strings.TrimSpace(*input.StartTime)
	}
	endTime := existing.EndTime
	if input.EndTime != nil {
		endTime = strings.TrimSpace(*input.EndTime)
	}
	room := existing.Room
	if input.Room != nil {
		room = strings.TrimSpace(*input.Room)
	}
	teacherUserID := existing.TeacherUserID
	if input.TeacherUserID != nil && strings.TrimSpace(*input.TeacherUserID) != "" {
		teacherUserID = strings.TrimSpace(*input.TeacherUserID)
	}
	if err := s.ensureValidSchoolTeachers(ctx, user, []string{teacherUserID}); err != nil {
		return nil, err
	}
	periodLabel := existing.PeriodLabel
	if input.PeriodLabel != nil {
		periodLabel = strings.TrimSpace(*input.PeriodLabel)
	}
	note := existing.Note
	if input.Note != nil {
		note = strings.TrimSpace(*input.Note)
	}

	if subject == "" || startTime == "" || endTime == "" {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "subject, startTime, and endTime cannot be empty")
	}
	if startTime >= endTime {
		return nil, apierror.BadRequest("INVALID_TIME_RANGE", "endTime must be later than startTime")
	}

	sameDayRows, err := s.ttRepo.ListSchoolDaySlots(ctx, user.SchoolID, dayOfWeek)
	if err != nil {
		return nil, err
	}
	sameDayLike := make([]TimetableSlotLike, 0, len(sameDayRows))
	for _, r := range sameDayRows {
		sameDayLike = append(sameDayLike, toSlotLike(r))
	}

	conflicts := DetectTimetableSlotConflicts(TimetableSlotLike{
		ID:            slotID,
		ClassID:       existing.ClassID,
		TeacherUserID: teacherUserID,
		DayOfWeek:     dayOfWeek,
		StartTime:     startTime,
		EndTime:       endTime,
		Subject:       subject,
		Room:          room,
	}, sameDayLike, slotID)
	if len(conflicts) > 0 {
		return nil, apierror.WithDetails(409, "TIMETABLE_CONFLICT", conflicts[0].Message, map[string]any{
			"conflicts": conflicts,
		})
	}

	return s.ttRepo.UpdateSlot(ctx, slotID, teacherUserID, dayOfWeek, periodLabel, startTime, endTime, subject, room, note, s.now())
}

func (s *TimetableService) DeleteTimetableSlot(ctx context.Context, user *auth.AuthUser, slotID string) error {
	existing, err := s.ttRepo.FindSlotByID(ctx, slotID)
	if err != nil {
		return err
	}
	if existing == nil {
		return apierror.NotFound("NOT_FOUND", "Timetable slot not found")
	}
	if err := s.ensureTeacherOwnsClass(ctx, user, existing.ClassID); err != nil {
		return err
	}
	return s.ttRepo.DeleteSlot(ctx, slotID)
}

func (s *TimetableService) BulkSaveTimetableSlots(ctx context.Context, user *auth.AuthUser, input TimetableBulkSaveInput) (*TimetableBulkSaveResponse, error) {
	if len(input.Slots) == 0 {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "slots must be a non-empty array")
	}
	if len(input.Slots) > 600 {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "Too many timetable slots in a single batch")
	}

	replaceSet := make(map[string]struct{}, len(input.ReplaceClassIDs))
	replaceList := make([]string, 0, len(input.ReplaceClassIDs))
	affectedSet := make(map[string]struct{})
	for _, rawCID := range input.ReplaceClassIDs {
		cid := strings.TrimSpace(rawCID)
		if cid == "" {
			continue
		}
		if _, exists := replaceSet[cid]; !exists {
			replaceSet[cid] = struct{}{}
			replaceList = append(replaceList, cid)
			affectedSet[cid] = struct{}{}
		}
	}

	incomingLike := make([]TimetableSlotLike, 0, len(input.Slots))
	inserts := make([]repository.TimetableSlotInsert, 0, len(input.Slots))
	teacherIDs := make([]string, 0, len(input.Slots))

	for _, item := range input.Slots {
		classID := strings.TrimSpace(item.ClassID)
		subject := strings.TrimSpace(item.Subject)
		startTime := strings.TrimSpace(item.StartTime)
		endTime := strings.TrimSpace(item.EndTime)
		if classID == "" || subject == "" || startTime == "" || endTime == "" {
			return nil, apierror.BadRequest("VALIDATION_ERROR", "Each slot requires classId, subject, startTime, and endTime")
		}
		if !IsValidDayOfWeek(item.DayOfWeek) {
			return nil, apierror.BadRequest("INVALID_DAY", fmt.Sprintf("Invalid dayOfWeek: %s", item.DayOfWeek))
		}
		if startTime >= endTime {
			return nil, apierror.BadRequest("INVALID_TIME_RANGE", "endTime must be later than startTime")
		}

		teacherUserID := strings.TrimSpace(item.TeacherUserID)
		if teacherUserID == "" {
			teacherUserID = user.ID
		}
		teacherIDs = append(teacherIDs, teacherUserID)
		room := strings.TrimSpace(item.Room)
		affectedSet[classID] = struct{}{}

		incomingLike = append(incomingLike, TimetableSlotLike{
			ID:            item.ID,
			ClassID:       classID,
			TeacherUserID: teacherUserID,
			DayOfWeek:     item.DayOfWeek,
			StartTime:     startTime,
			EndTime:       endTime,
			Subject:       subject,
			Room:          room,
		})
		inserts = append(inserts, repository.TimetableSlotInsert{
			ID:            auth.NewID("tt", 10),
			SchoolID:      user.SchoolID,
			ClassID:       classID,
			TeacherUserID: teacherUserID,
			DayOfWeek:     item.DayOfWeek,
			PeriodLabel:   strings.TrimSpace(item.PeriodLabel),
			StartTime:     startTime,
			EndTime:       endTime,
			Subject:       subject,
			Room:          room,
			Note:          strings.TrimSpace(item.Note),
		})
	}

	affectedClassIDs := make([]string, 0, len(affectedSet))
	for cid := range affectedSet {
		affectedClassIDs = append(affectedClassIDs, cid)
	}
	if err := s.ensureTeacherOwnsClasses(ctx, user, affectedClassIDs); err != nil {
		return nil, err
	}
	if err := s.ensureValidSchoolTeachers(ctx, user, teacherIDs); err != nil {
		return nil, err
	}

	existingAll, err := s.ListSchoolTimetable(ctx, user, SchoolTimetableFilters{})
	if err != nil {
		return nil, err
	}
	untouchedLike := make([]TimetableSlotLike, 0, len(existingAll))
	for _, slot := range existingAll {
		if _, replaced := replaceSet[slot.ClassID]; !replaced {
			untouchedLike = append(untouchedLike, toSlotLike(slot))
		}
	}

	conflicts := DetectBatchTimetableConflicts(incomingLike, untouchedLike)
	if len(conflicts) > 0 {
		return nil, apierror.WithDetails(409, "TIMETABLE_CONFLICT", conflicts[0].Message, map[string]any{
			"conflicts": conflicts,
		})
	}

	insertedIDs, err := s.ttRepo.BulkReplaceAndInsert(ctx, user.SchoolID, replaceList, inserts, s.now())
	if err != nil {
		return nil, err
	}

	savedSlots, err := s.ttRepo.ListSlotsByIDs(ctx, user.SchoolID, insertedIDs)
	if err != nil {
		return nil, err
	}
	sortTimetableSlots(savedSlots)

	return &TimetableBulkSaveResponse{
		SavedCount: len(insertedIDs),
		Slots:      savedSlots,
	}, nil
}

type CopyTimetableDayInput struct {
	SourceDay     string   `json:"sourceDay"`
	TargetDays    []string `json:"targetDays"`
	ReplaceTarget bool     `json:"replaceTarget"`
}

type CopyTimetableDayResponse struct {
	SourceDay   string                     `json:"sourceDay"`
	TargetDays  []string                   `json:"targetDays"`
	CopiedCount int                        `json:"copiedCount"`
	Slots       []repository.TimetableSlot `json:"slots"`
}

type SwapTimetableSlotsInput struct {
	SlotAID string `json:"slotAId"`
	SlotBID string `json:"slotBId"`
}

type SwapTimetableSlotsResponse struct {
	Swapped bool                      `json:"swapped"`
	SlotA   *repository.TimetableSlot `json:"slotA"`
	SlotB   *repository.TimetableSlot `json:"slotB"`
}

// CopyTimetableDay copies all timetable slots of a class from sourceDay to one or more
// targetDays within a single database transaction, rejecting with 409 TIMETABLE_CONFLICT
// if any class, teacher, or room conflict occurs.
func (s *TimetableService) CopyTimetableDay(
	ctx context.Context,
	user *auth.AuthUser,
	classID string,
	input CopyTimetableDayInput,
) (*CopyTimetableDayResponse, error) {
	if err := s.ensureTeacherOwnsClass(ctx, user, classID); err != nil {
		return nil, err
	}
	sourceDay := strings.TrimSpace(input.SourceDay)
	if !IsValidDayOfWeek(sourceDay) {
		return nil, apierror.BadRequest("INVALID_DAY", "sourceDay must be Mon..Sun")
	}
	targetSet := make(map[string]struct{}, len(input.TargetDays))
	targetDays := make([]string, 0, len(input.TargetDays))
	for _, rawDay := range input.TargetDays {
		d := strings.TrimSpace(rawDay)
		if !IsValidDayOfWeek(d) {
			return nil, apierror.BadRequest("INVALID_DAY", fmt.Sprintf("Invalid targetDay: %s", rawDay))
		}
		if d == sourceDay {
			continue
		}
		if _, dup := targetSet[d]; !dup {
			targetSet[d] = struct{}{}
			targetDays = append(targetDays, d)
		}
	}
	if len(targetDays) == 0 {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "At least one valid target day different from sourceDay is required")
	}

	copiedSlots, err := s.ttRepo.CopyClassDaySlotsTx(
		ctx,
		user.SchoolID,
		classID,
		sourceDay,
		targetDays,
		input.ReplaceTarget,
		s.now(),
		func(sourceSlots []repository.TimetableSlot, allSchoolSlots []repository.TimetableSlot) ([]repository.TimetableSlotInsert, error) {
			if len(sourceSlots) == 0 {
				return nil, apierror.BadRequest("EMPTY_SOURCE_DAY", "No timetable slots found on sourceDay to copy")
			}

			incomingLike := make([]TimetableSlotLike, 0, len(sourceSlots)*len(targetDays))
			inserts := make([]repository.TimetableSlotInsert, 0, len(sourceSlots)*len(targetDays))
			for _, targetDay := range targetDays {
				for _, src := range sourceSlots {
					newID := auth.NewID("tt", 10)
					incomingLike = append(incomingLike, TimetableSlotLike{
						ID:            newID,
						ClassID:       src.ClassID,
						ClassName:     src.ClassName,
						TeacherUserID: src.TeacherUserID,
						TeacherName:   src.TeacherName,
						DayOfWeek:     targetDay,
						StartTime:     src.StartTime,
						EndTime:       src.EndTime,
						Subject:       src.Subject,
						Room:          src.Room,
					})
					inserts = append(inserts, repository.TimetableSlotInsert{
						ID:            newID,
						SchoolID:      user.SchoolID,
						ClassID:       src.ClassID,
						TeacherUserID: src.TeacherUserID,
						DayOfWeek:     targetDay,
						PeriodLabel:   src.PeriodLabel,
						StartTime:     src.StartTime,
						EndTime:       src.EndTime,
						Subject:       src.Subject,
						Room:          src.Room,
						Note:          src.Note,
					})
				}
			}

			untouchedLike := make([]TimetableSlotLike, 0, len(allSchoolSlots))
			for _, existing := range allSchoolSlots {
				if input.ReplaceTarget && existing.ClassID == classID {
					if _, replaced := targetSet[existing.DayOfWeek]; replaced {
						continue
					}
				}
				untouchedLike = append(untouchedLike, toSlotLike(existing))
			}

			conflicts := DetectBatchTimetableConflicts(incomingLike, untouchedLike)
			if len(conflicts) > 0 {
				return nil, apierror.WithDetails(409, "TIMETABLE_CONFLICT", conflicts[0].Message, map[string]any{
					"conflicts": conflicts,
				})
			}
			return inserts, nil
		},
	)
	if err != nil {
		return nil, err
	}
	sortTimetableSlots(copiedSlots)
	return &CopyTimetableDayResponse{
		SourceDay:   sourceDay,
		TargetDays:  targetDays,
		CopiedCount: len(copiedSlots),
		Slots:       copiedSlots,
	}, nil
}

// SwapTimetableSlots atomically exchanges the day/time position of two timetable slots
// inside a single database transaction after verifying zero 3D teacher/room/class conflicts.
func (s *TimetableService) SwapTimetableSlots(
	ctx context.Context,
	user *auth.AuthUser,
	input SwapTimetableSlotsInput,
) (*SwapTimetableSlotsResponse, error) {
	slotAID := strings.TrimSpace(input.SlotAID)
	slotBID := strings.TrimSpace(input.SlotBID)
	if slotAID == "" || slotBID == "" {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "slotAId and slotBId are required")
	}
	if slotAID == slotBID {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "Cannot swap a timetable slot with itself")
	}

	// Pre-check ownership of both slots before entering the DB transaction.
	preA, err := s.ttRepo.FindSlotByID(ctx, slotAID)
	if err != nil {
		return nil, err
	}
	preB, err := s.ttRepo.FindSlotByID(ctx, slotBID)
	if err != nil {
		return nil, err
	}
	if preA == nil || preB == nil || preA.SchoolID != user.SchoolID || preB.SchoolID != user.SchoolID {
		return nil, apierror.NotFound("NOT_FOUND", "One or both timetable slots were not found")
	}
	if err := s.ensureTeacherOwnsClasses(ctx, user, []string{preA.ClassID, preB.ClassID}); err != nil {
		return nil, err
	}

	outA, outB, err := s.ttRepo.SwapTimetableSlotsTx(
		ctx,
		user.SchoolID,
		slotAID,
		slotBID,
		s.now(),
		func(slotA, slotB repository.TimetableSlot, otherSlots []repository.TimetableSlot) error {
			swappedA := TimetableSlotLike{
				ID:            slotA.ID,
				ClassID:       slotA.ClassID,
				ClassName:     slotA.ClassName,
				TeacherUserID: slotA.TeacherUserID,
				TeacherName:   slotA.TeacherName,
				DayOfWeek:     slotB.DayOfWeek,
				StartTime:     slotB.StartTime,
				EndTime:       slotB.EndTime,
				Subject:       slotA.Subject,
				Room:          slotA.Room,
			}
			swappedB := TimetableSlotLike{
				ID:            slotB.ID,
				ClassID:       slotB.ClassID,
				ClassName:     slotB.ClassName,
				TeacherUserID: slotB.TeacherUserID,
				TeacherName:   slotB.TeacherName,
				DayOfWeek:     slotA.DayOfWeek,
				StartTime:     slotA.StartTime,
				EndTime:       slotA.EndTime,
				Subject:       slotB.Subject,
				Room:          slotB.Room,
			}
			untouched := make([]TimetableSlotLike, 0, len(otherSlots))
			for _, o := range otherSlots {
				untouched = append(untouched, toSlotLike(o))
			}
			conflicts := DetectBatchTimetableConflicts([]TimetableSlotLike{swappedA, swappedB}, untouched)
			if len(conflicts) > 0 {
				return apierror.WithDetails(409, "TIMETABLE_CONFLICT", conflicts[0].Message, map[string]any{
					"conflicts": conflicts,
				})
			}
			return nil
		},
	)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, apierror.NotFound("NOT_FOUND", "One or both timetable slots were not found")
		}
		return nil, err
	}

	return &SwapTimetableSlotsResponse{
		Swapped: true,
		SlotA:   outA,
		SlotB:   outB,
	}, nil
}

// -------------------- School Teachers & Temporary Date Overrides --------------------

func (s *TimetableService) ListSchoolTeachers(ctx context.Context, user *auth.AuthUser) ([]repository.SchoolTeacherOption, error) {
	if user == nil || (user.Role != "teacher" && user.Role != "admin") {
		return nil, apierror.Forbidden("FORBIDDEN", "Only teachers and admins can list school teachers")
	}
	return s.ttRepo.ListSchoolTeachers(ctx, user.SchoolID)
}

type CreateTimetableDateOverrideInput struct {
	BaseSlotID    string `json:"baseSlotId"`
	OverrideDate  string `json:"overrideDate"`
	OverrideType  string `json:"overrideType"` // substitute | reschedule | cancelled
	TeacherUserID string `json:"teacherUserId"`
	PeriodLabel   string `json:"periodLabel"`
	StartTime     string `json:"startTime"`
	EndTime       string `json:"endTime"`
	Subject       string `json:"subject"`
	Room          string `json:"room"`
	Reason        string `json:"reason"`
	LessonPlanID  string `json:"lessonPlanId"`
	HandoverNote  string `json:"handoverNote"`
}

func isoDateToDayOfWeek(dateStr string) (string, bool) {
	parsed, err := time.Parse("2006-01-02", dateStr)
	if err != nil {
		return "", false
	}
	switch parsed.Weekday() {
	case time.Monday:
		return "Mon", true
	case time.Tuesday:
		return "Tue", true
	case time.Wednesday:
		return "Wed", true
	case time.Thursday:
		return "Thu", true
	case time.Friday:
		return "Fri", true
	case time.Saturday:
		return "Sat", true
	case time.Sunday:
		return "Sun", true
	default:
		return "", false
	}
}

func (s *TimetableService) ListClassTimetableOverrides(
	ctx context.Context,
	user *auth.AuthUser,
	classID, fromDate, toDate string,
) ([]repository.TimetableDateOverride, error) {
	allowed, err := s.classRepo.CanReadClass(ctx, user, classID)
	if err != nil {
		return nil, err
	}
	if !allowed {
		return nil, apierror.Forbidden("FORBIDDEN", "Not authorized to view this class timetable overrides")
	}
	return s.ttRepo.ListDateOverridesByRange(ctx, "", classID, strings.TrimSpace(fromDate), strings.TrimSpace(toDate))
}

func (s *TimetableService) ListSchoolTimetableOverrides(
	ctx context.Context,
	user *auth.AuthUser,
	classID, fromDate, toDate string,
) ([]repository.TimetableDateOverride, error) {
	if user == nil || (user.Role != "teacher" && user.Role != "admin") {
		return nil, apierror.Forbidden("FORBIDDEN", "Only teachers and admins can view school timetable overrides")
	}
	return s.ttRepo.ListDateOverridesByRange(ctx, user.SchoolID, strings.TrimSpace(classID), strings.TrimSpace(fromDate), strings.TrimSpace(toDate))
}

func (s *TimetableService) CreateTimetableDateOverride(
	ctx context.Context,
	user *auth.AuthUser,
	classID string,
	input CreateTimetableDateOverrideInput,
) (*repository.TimetableDateOverride, error) {
	if err := s.ensureTeacherOwnsClass(ctx, user, classID); err != nil {
		return nil, err
	}
	overrideDate := strings.TrimSpace(input.OverrideDate)
	dayOfWeek, okDate := isoDateToDayOfWeek(overrideDate)
	if !okDate {
		return nil, apierror.BadRequest("INVALID_DATE", "overrideDate must be in YYYY-MM-DD format")
	}

	overrideType := strings.TrimSpace(input.OverrideType)
	if overrideType != "substitute" && overrideType != "reschedule" && overrideType != "cancelled" {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "overrideType must be 'substitute', 'reschedule', or 'cancelled'")
	}

	var baseSlot *repository.TimetableSlot
	var baseSlotIDPtr *string
	ovRepo := s.getOverrideRepo()
	if trimmedBase := strings.TrimSpace(input.BaseSlotID); trimmedBase != "" {
		found, err := ovRepo.FindSlotByID(ctx, trimmedBase)
		if err != nil {
			return nil, err
		}
		if found == nil || found.ClassID != classID || found.SchoolID != user.SchoolID {
			return nil, apierror.NotFound("NOT_FOUND", "Base timetable slot not found in this class")
		}
		baseSlot = found
		baseSlotIDPtr = &trimmedBase
	}

	startTime := strings.TrimSpace(input.StartTime)
	endTime := strings.TrimSpace(input.EndTime)
	subject := strings.TrimSpace(input.Subject)
	room := strings.TrimSpace(input.Room)
	periodLabel := strings.TrimSpace(input.PeriodLabel)
	teacherUserID := strings.TrimSpace(input.TeacherUserID)

	if baseSlot != nil {
		if startTime == "" {
			startTime = baseSlot.StartTime
		}
		if endTime == "" {
			endTime = baseSlot.EndTime
		}
		if subject == "" {
			subject = baseSlot.Subject
		}
		if room == "" {
			room = baseSlot.Room
		}
		if periodLabel == "" {
			periodLabel = baseSlot.PeriodLabel
		}
		if teacherUserID == "" {
			teacherUserID = baseSlot.TeacherUserID
		}
	}

	if overrideType != "cancelled" {
		if startTime == "" || endTime == "" || subject == "" {
			return nil, apierror.BadRequest("VALIDATION_ERROR", "startTime, endTime, and subject are required for substitute/reschedule overrides")
		}
		if startTime >= endTime {
			return nil, apierror.BadRequest("INVALID_TIME_RANGE", "endTime must be later than startTime")
		}
		if teacherUserID == "" {
			teacherUserID = user.ID
		}
	}

	if teacherUserID != "" {
		if err := s.ensureValidSchoolTeachers(ctx, user, []string{teacherUserID}); err != nil {
			return nil, err
		}
	}

	if overrideType != "cancelled" {
		// Build effective school schedule on overrideDate:
		// 1) Base weekly slots for that dayOfWeek, excluding any base slot already overridden/cancelled on overrideDate
		//    and excluding the base slot currently being overridden.
		// 2) All existing non-cancelled overrides on overrideDate.
		baseSlots, err := ovRepo.ListSchoolDaySlots(ctx, user.SchoolID, dayOfWeek)
		if err != nil {
			return nil, err
		}
		existingOverrides, err := ovRepo.ListSchoolDateOverrides(ctx, user.SchoolID, overrideDate)
		if err != nil {
			return nil, err
		}

		overriddenBaseIDs := make(map[string]struct{}, len(existingOverrides)+1)
		if baseSlotIDPtr != nil {
			overriddenBaseIDs[*baseSlotIDPtr] = struct{}{}
		}
		for _, ov := range existingOverrides {
			if ov.BaseSlotID != nil && *ov.BaseSlotID != "" {
				overriddenBaseIDs[*ov.BaseSlotID] = struct{}{}
			}
		}

		effectiveSlots := make([]TimetableSlotLike, 0, len(baseSlots)+len(existingOverrides))
		for _, bs := range baseSlots {
			if _, replaced := overriddenBaseIDs[bs.ID]; replaced {
				continue
			}
			effectiveSlots = append(effectiveSlots, toSlotLike(bs))
		}
		for _, ov := range existingOverrides {
			if ov.OverrideType == "cancelled" {
				continue
			}
			// If this existing override targets the exact same baseSlotID, ignore it as replaced
			if baseSlotIDPtr != nil && ov.BaseSlotID != nil && *ov.BaseSlotID == *baseSlotIDPtr {
				continue
			}
			effectiveSlots = append(effectiveSlots, TimetableSlotLike{
				ID:            ov.ID,
				ClassID:       ov.ClassID,
				ClassName:     ov.ClassName,
				TeacherUserID: ov.TeacherUserID,
				TeacherName:   ov.TeacherName,
				DayOfWeek:     dayOfWeek,
				StartTime:     ov.StartTime,
				EndTime:       ov.EndTime,
				Subject:       ov.Subject,
				Room:          ov.Room,
			})
		}

		conflicts := DetectTimetableSlotConflicts(TimetableSlotLike{
			ClassID:       classID,
			TeacherUserID: teacherUserID,
			DayOfWeek:     dayOfWeek,
			StartTime:     startTime,
			EndTime:       endTime,
			Subject:       subject,
			Room:          room,
		}, effectiveSlots, "")
		if len(conflicts) > 0 {
			return nil, apierror.WithDetails(409, "TIMETABLE_CONFLICT", conflicts[0].Message, map[string]any{
				"conflicts": conflicts,
			})
		}
	}

	baseTeacherID := ""
	if baseSlot != nil {
		baseTeacherID = strings.TrimSpace(baseSlot.TeacherUserID)
	}

	var lessonPlanPtr *string
	if trimmedLP := strings.TrimSpace(input.LessonPlanID); trimmedLP != "" {
		validLP, err := ovRepo.ValidateSchoolLessonPlan(ctx, repository.LessonPlanOverrideValidationInput{
			SchoolID:          user.SchoolID,
			ClassID:           classID,
			LessonPlanID:      trimmedLP,
			ActorUserID:       user.ID,
			ActorRole:         user.Role,
			BaseSlotTeacherID: baseTeacherID,
		})
		if err != nil {
			return nil, err
		}
		if !validLP {
			return nil, apierror.Forbidden("FORBIDDEN", "Selected lesson plan is not available for this timetable override")
		}
		lessonPlanPtr = &trimmedLP
	}
	handoverNote := strings.TrimSpace(input.HandoverNote)
	if len([]rune(handoverNote)) > 500 {
		handoverNote = string([]rune(handoverNote)[:500])
	}

	var teacherPtr *string
	if teacherUserID != "" {
		teacherPtr = &teacherUserID
	}

	created, err := ovRepo.CreateDateOverride(ctx, repository.TimetableDateOverrideInsert{
		ID:            auth.NewID("tov", 10),
		SchoolID:      user.SchoolID,
		ClassID:       classID,
		BaseSlotID:    baseSlotIDPtr,
		OverrideDate:  overrideDate,
		OverrideType:  overrideType,
		TeacherUserID: teacherPtr,
		PeriodLabel:   periodLabel,
		StartTime:     startTime,
		EndTime:       endTime,
		Subject:       subject,
		Room:          room,
		Reason:        strings.TrimSpace(input.Reason),
		LessonPlanID:  lessonPlanPtr,
		HandoverNote:  handoverNote,
		CreatedBy:     user.ID,
	}, s.now())
	if err != nil {
		return nil, err
	}
	if s.auditSvc != nil && created != nil {
		if auditErr := s.auditSvc.Record(ctx, AuditRecordInput{
			SchoolID:      user.SchoolID,
			ActorID:       user.ID,
			ActorRole:     user.Role,
			Action:        "timetable.override.create",
			ResourceType:  "timetable_date_override",
			ResourceID:    created.ID,
			AfterSnapshot: timetableDateOverrideAuditSnapshot(created, baseTeacherID),
		}); auditErr != nil {
			return nil, auditErr
		}
	}
	s.dispatchTimetableOverrideNotifications(ctx, user.SchoolID, user.ID, baseTeacherID, created, false)
	return created, nil
}

// SwapDateOverrideSide identifies one course slot participating in a single-day or cross-day atomic override swap.
type SwapDateOverrideSide struct {
	ClassID      string `json:"classId"`
	OverrideDate string `json:"overrideDate"`
	BaseSlotID   string `json:"baseSlotId"`
	OverrideID   string `json:"overrideId,omitempty"`
}

// SwapTimetableDateOverridesInput defines the payload for POST /api/timetable/overrides/swap.
type SwapTimetableDateOverridesInput struct {
	SlotA  SwapDateOverrideSide `json:"slotA"`
	SlotB  SwapDateOverrideSide `json:"slotB"`
	Reason string               `json:"reason"`
}

// SwapTimetableDateOverridesResponse returns the paired reschedule override records committed atomically.
type SwapTimetableDateOverridesResponse struct {
	OverrideA *repository.TimetableDateOverride `json:"overrideA"`
	OverrideB *repository.TimetableDateOverride `json:"overrideB"`
	Swapped   bool                              `json:"swapped"`
}

type resolvedSwapParticipant struct {
	ClassID       string
	BaseSlotID    *string
	OverrideID    string
	OverrideDate  string
	DayOfWeek     string
	TeacherUserID string
	TeacherName   string
	ClassName     string
	PeriodLabel   string
	StartTime     string
	EndTime       string
	Subject       string
	Room          string
}

func resolveSwapParticipant(
	side SwapDateOverrideSide,
	dayOfWeek string,
	baseSlots []repository.TimetableSlot,
	overrides []repository.TimetableDateOverride,
) (*resolvedSwapParticipant, error) {
	baseID := strings.TrimSpace(side.BaseSlotID)
	overrideID := strings.TrimSpace(side.OverrideID)

	var matchedOverride *repository.TimetableDateOverride
	for i := range overrides {
		ov := &overrides[i]
		if ov.OverrideType == "cancelled" {
			continue
		}
		if overrideID != "" && ov.ID == overrideID {
			matchedOverride = ov
			break
		}
		if baseID != "" && ov.BaseSlotID != nil && strings.TrimSpace(*ov.BaseSlotID) == baseID {
			matchedOverride = ov
			break
		}
	}

	var matchedBase *repository.TimetableSlot
	if baseID != "" {
		for i := range baseSlots {
			if baseSlots[i].ID == baseID {
				matchedBase = &baseSlots[i]
				break
			}
		}
	}

	if matchedOverride != nil {
		if side.ClassID != "" && matchedOverride.ClassID != side.ClassID {
			return nil, apierror.BadRequest("VALIDATION_ERROR", "Override does not belong to the specified class")
		}
		var basePtr *string
		if matchedOverride.BaseSlotID != nil && strings.TrimSpace(*matchedOverride.BaseSlotID) != "" {
			v := strings.TrimSpace(*matchedOverride.BaseSlotID)
			basePtr = &v
		} else if baseID != "" {
			v := baseID
			basePtr = &v
		}
		return &resolvedSwapParticipant{
			ClassID:       matchedOverride.ClassID,
			BaseSlotID:    basePtr,
			OverrideID:    matchedOverride.ID,
			OverrideDate:  side.OverrideDate,
			DayOfWeek:     dayOfWeek,
			TeacherUserID: strings.TrimSpace(matchedOverride.TeacherUserID),
			TeacherName:   matchedOverride.TeacherName,
			ClassName:     matchedOverride.ClassName,
			PeriodLabel:   matchedOverride.PeriodLabel,
			StartTime:     matchedOverride.StartTime,
			EndTime:       matchedOverride.EndTime,
			Subject:       matchedOverride.Subject,
			Room:          matchedOverride.Room,
		}, nil
	}

	if matchedBase == nil {
		return nil, apierror.NotFound("NOT_FOUND", "Target timetable slot was not found for the selected date")
	}
	if side.ClassID != "" && matchedBase.ClassID != side.ClassID {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "Base timetable slot does not belong to the specified class")
	}
	baseCopy := matchedBase.ID
	return &resolvedSwapParticipant{
		ClassID:       matchedBase.ClassID,
		BaseSlotID:    &baseCopy,
		OverrideDate:  side.OverrideDate,
		DayOfWeek:     dayOfWeek,
		TeacherUserID: strings.TrimSpace(matchedBase.TeacherUserID),
		TeacherName:   matchedBase.TeacherName,
		ClassName:     matchedBase.ClassName,
		PeriodLabel:   matchedBase.PeriodLabel,
		StartTime:     matchedBase.StartTime,
		EndTime:       matchedBase.EndTime,
		Subject:       matchedBase.Subject,
		Room:          matchedBase.Room,
	}, nil
}

func buildUntouchedDaySchedule(
	dayOfWeek string,
	baseSlots []repository.TimetableSlot,
	overrides []repository.TimetableDateOverride,
	excludedBaseIDs map[string]struct{},
	excludedOverrideIDs map[string]struct{},
) []TimetableSlotLike {
	overriddenBaseIDs := make(map[string]struct{}, len(overrides)+len(excludedBaseIDs))
	for id := range excludedBaseIDs {
		overriddenBaseIDs[id] = struct{}{}
	}
	for _, ov := range overrides {
		if ov.BaseSlotID != nil && strings.TrimSpace(*ov.BaseSlotID) != "" {
			overriddenBaseIDs[strings.TrimSpace(*ov.BaseSlotID)] = struct{}{}
		}
	}

	effective := make([]TimetableSlotLike, 0, len(baseSlots)+len(overrides))
	for _, bs := range baseSlots {
		if _, skip := overriddenBaseIDs[bs.ID]; skip {
			continue
		}
		effective = append(effective, toSlotLike(bs))
	}
	for _, ov := range overrides {
		if ov.OverrideType == "cancelled" {
			continue
		}
		if _, skip := excludedOverrideIDs[ov.ID]; skip {
			continue
		}
		if ov.BaseSlotID != nil {
			if _, skip := excludedBaseIDs[strings.TrimSpace(*ov.BaseSlotID)]; skip {
				continue
			}
		}
		effective = append(effective, TimetableSlotLike{
			ID:            ov.ID,
			ClassID:       ov.ClassID,
			ClassName:     ov.ClassName,
			TeacherUserID: ov.TeacherUserID,
			TeacherName:   ov.TeacherName,
			DayOfWeek:     dayOfWeek,
			StartTime:     ov.StartTime,
			EndTime:       ov.EndTime,
			Subject:       ov.Subject,
			Room:          ov.Room,
		})
	}
	return effective
}

// SwapTimetableDateOverrides atomically swaps two scheduled lessons (same-day or cross-day)
// inside a single database transaction by excluding both original slots from the effective
// school schedule, verifying zero 3D teacher/class/room conflicts, and writing paired
// reschedule date overrides without mutating the weekly base timetable.
func (s *TimetableService) SwapTimetableDateOverrides(
	ctx context.Context,
	user *auth.AuthUser,
	input SwapTimetableDateOverridesInput,
) (*SwapTimetableDateOverridesResponse, error) {
	if user == nil || (user.Role != "teacher" && user.Role != "admin") || strings.TrimSpace(user.SchoolID) == "" {
		return nil, apierror.Forbidden("FORBIDDEN", "Only teachers and admins can swap timetable overrides")
	}

	dateA := strings.TrimSpace(input.SlotA.OverrideDate)
	dateB := strings.TrimSpace(input.SlotB.OverrideDate)
	dayOfWeekA, okA := isoDateToDayOfWeek(dateA)
	dayOfWeekB, okB := isoDateToDayOfWeek(dateB)
	if !okA || !okB {
		return nil, apierror.BadRequest("INVALID_DATE", "slotA.overrideDate and slotB.overrideDate must use YYYY-MM-DD format")
	}

	input.SlotA.ClassID = strings.TrimSpace(input.SlotA.ClassID)
	input.SlotB.ClassID = strings.TrimSpace(input.SlotB.ClassID)
	input.SlotA.BaseSlotID = strings.TrimSpace(input.SlotA.BaseSlotID)
	input.SlotB.BaseSlotID = strings.TrimSpace(input.SlotB.BaseSlotID)
	input.SlotA.OverrideID = strings.TrimSpace(input.SlotA.OverrideID)
	input.SlotB.OverrideID = strings.TrimSpace(input.SlotB.OverrideID)

	if (input.SlotA.BaseSlotID == "" && input.SlotA.OverrideID == "") ||
		(input.SlotB.BaseSlotID == "" && input.SlotB.OverrideID == "") {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "Both slotA and slotB must specify baseSlotId or overrideId")
	}
	if dateA == dateB &&
		((input.SlotA.BaseSlotID != "" && input.SlotA.BaseSlotID == input.SlotB.BaseSlotID) ||
			(input.SlotA.OverrideID != "" && input.SlotA.OverrideID == input.SlotB.OverrideID)) {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "Cannot swap a timetable slot with itself")
	}

	ovRepo := s.getOverrideRepo()
	classIDsToCheck := make([]string, 0, 2)
	if input.SlotA.ClassID != "" {
		classIDsToCheck = append(classIDsToCheck, input.SlotA.ClassID)
	}
	if input.SlotB.ClassID != "" && input.SlotB.ClassID != input.SlotA.ClassID {
		classIDsToCheck = append(classIDsToCheck, input.SlotB.ClassID)
	}
	if len(classIDsToCheck) > 0 {
		if err := s.ensureTeacherOwnsClasses(ctx, user, classIDsToCheck); err != nil {
			return nil, err
		}
	}

	reason := strings.TrimSpace(input.Reason)
	if reason == "" {
		reason = "双师互换调课"
	}

	var resolvedA, resolvedB *resolvedSwapParticipant
	outA, outB, err := ovRepo.SwapDateOverridesTx(
		ctx,
		user.SchoolID,
		dateA,
		dateB,
		dayOfWeekA,
		dayOfWeekB,
		s.now(),
		func(
			baseA, baseB []repository.TimetableSlot,
			overridesA, overridesB []repository.TimetableDateOverride,
		) (repository.TimetableDateOverrideInsert, repository.TimetableDateOverrideInsert, []string, error) {
			var resErr error
			resolvedA, resErr = resolveSwapParticipant(input.SlotA, dayOfWeekA, baseA, overridesA)
			if resErr != nil {
				return repository.TimetableDateOverrideInsert{}, repository.TimetableDateOverrideInsert{}, nil, resErr
			}
			resolvedB, resErr = resolveSwapParticipant(input.SlotB, dayOfWeekB, baseB, overridesB)
			if resErr != nil {
				return repository.TimetableDateOverrideInsert{}, repository.TimetableDateOverrideInsert{}, nil, resErr
			}

			// Guard ownership if classIds were not explicitly provided in request body.
			if input.SlotA.ClassID == "" || input.SlotB.ClassID == "" {
				checkIDs := []string{resolvedA.ClassID}
				if resolvedB.ClassID != resolvedA.ClassID {
					checkIDs = append(checkIDs, resolvedB.ClassID)
				}
				if ownErr := s.ensureTeacherOwnsClasses(ctx, user, checkIDs); ownErr != nil {
					return repository.TimetableDateOverrideInsert{}, repository.TimetableDateOverrideInsert{}, nil, ownErr
				}
			}

			// Target schedule positions after atomic swap:
			// A's course (class/subject/teacher/room) moves to B's date & time slot.
			// B's course (class/subject/teacher/room) moves to A's date & time slot.
			swappedA := TimetableSlotLike{
				ID:            "swap_a",
				ClassID:       resolvedA.ClassID,
				ClassName:     resolvedA.ClassName,
				TeacherUserID: resolvedA.TeacherUserID,
				TeacherName:   resolvedA.TeacherName,
				DayOfWeek:     dayOfWeekB,
				StartTime:     resolvedB.StartTime,
				EndTime:       resolvedB.EndTime,
				Subject:       resolvedA.Subject,
				Room:          resolvedA.Room,
			}
			swappedB := TimetableSlotLike{
				ID:            "swap_b",
				ClassID:       resolvedB.ClassID,
				ClassName:     resolvedB.ClassName,
				TeacherUserID: resolvedB.TeacherUserID,
				TeacherName:   resolvedB.TeacherName,
				DayOfWeek:     dayOfWeekA,
				StartTime:     resolvedA.StartTime,
				EndTime:       resolvedA.EndTime,
				Subject:       resolvedB.Subject,
				Room:          resolvedB.Room,
			}

			replaceIDs := make([]string, 0, 2)
			if resolvedA.OverrideID != "" {
				replaceIDs = append(replaceIDs, resolvedA.OverrideID)
			}
			if resolvedB.OverrideID != "" && resolvedB.OverrideID != resolvedA.OverrideID {
				replaceIDs = append(replaceIDs, resolvedB.OverrideID)
			}

			var conflicts []TimetableConflict
			if dateA == dateB {
				exBase := make(map[string]struct{}, 2)
				if resolvedA.BaseSlotID != nil {
					exBase[*resolvedA.BaseSlotID] = struct{}{}
				}
				if resolvedB.BaseSlotID != nil {
					exBase[*resolvedB.BaseSlotID] = struct{}{}
				}
				exOv := make(map[string]struct{}, 2)
				for _, rid := range replaceIDs {
					exOv[rid] = struct{}{}
				}
				untouched := buildUntouchedDaySchedule(dayOfWeekA, baseA, overridesA, exBase, exOv)
				conflicts = DetectBatchTimetableConflicts([]TimetableSlotLike{swappedA, swappedB}, untouched)
			} else {
				exBaseA := make(map[string]struct{}, 1)
				if resolvedA.BaseSlotID != nil {
					exBaseA[*resolvedA.BaseSlotID] = struct{}{}
				}
				exOvA := make(map[string]struct{}, 1)
				if resolvedA.OverrideID != "" {
					exOvA[resolvedA.OverrideID] = struct{}{}
				}
				untouchedA := buildUntouchedDaySchedule(dayOfWeekA, baseA, overridesA, exBaseA, exOvA)
				conflictsA := DetectTimetableSlotConflicts(swappedB, untouchedA, "")

				exBaseB := make(map[string]struct{}, 1)
				if resolvedB.BaseSlotID != nil {
					exBaseB[*resolvedB.BaseSlotID] = struct{}{}
				}
				exOvB := make(map[string]struct{}, 1)
				if resolvedB.OverrideID != "" {
					exOvB[resolvedB.OverrideID] = struct{}{}
				}
				untouchedB := buildUntouchedDaySchedule(dayOfWeekB, baseB, overridesB, exBaseB, exOvB)
				conflictsB := DetectTimetableSlotConflicts(swappedA, untouchedB, "")

				conflicts = append(conflictsA, conflictsB...)
			}

			if len(conflicts) > 0 {
				return repository.TimetableDateOverrideInsert{}, repository.TimetableDateOverrideInsert{}, nil, apierror.WithDetails(
					409,
					"TIMETABLE_CONFLICT",
					conflicts[0].Message,
					map[string]any{"conflicts": conflicts},
				)
			}

			var teacherAPtr, teacherBPtr *string
			if resolvedA.TeacherUserID != "" {
				t := resolvedA.TeacherUserID
				teacherAPtr = &t
			}
			if resolvedB.TeacherUserID != "" {
				t := resolvedB.TeacherUserID
				teacherBPtr = &t
			}

			// When swapping two courses on the same day/class, baseSlotId anchors the slot being replaced on that date.
			insertA := repository.TimetableDateOverrideInsert{
				ID:            auth.NewID("tov", 10),
				SchoolID:      user.SchoolID,
				ClassID:       resolvedA.ClassID,
				BaseSlotID:    resolvedB.BaseSlotID,
				OverrideDate:  dateB,
				OverrideType:  "reschedule",
				TeacherUserID: teacherAPtr,
				PeriodLabel:   resolvedB.PeriodLabel,
				StartTime:     resolvedB.StartTime,
				EndTime:       resolvedB.EndTime,
				Subject:       resolvedA.Subject,
				Room:          resolvedA.Room,
				Reason:        reason,
				CreatedBy:     user.ID,
			}
			insertB := repository.TimetableDateOverrideInsert{
				ID:            auth.NewID("tov", 10),
				SchoolID:      user.SchoolID,
				ClassID:       resolvedB.ClassID,
				BaseSlotID:    resolvedA.BaseSlotID,
				OverrideDate:  dateA,
				OverrideType:  "reschedule",
				TeacherUserID: teacherBPtr,
				PeriodLabel:   resolvedA.PeriodLabel,
				StartTime:     resolvedA.StartTime,
				EndTime:       resolvedA.EndTime,
				Subject:       resolvedB.Subject,
				Room:          resolvedB.Room,
				Reason:        reason,
				CreatedBy:     user.ID,
			}
			return insertA, insertB, replaceIDs, nil
		},
	)
	if err != nil {
		return nil, err
	}

	if s.auditSvc != nil && outA != nil && outB != nil {
		_ = s.auditSvc.Record(ctx, AuditRecordInput{
			SchoolID:     user.SchoolID,
			ActorID:      user.ID,
			ActorRole:    user.Role,
			Action:       "timetable.override.swap",
			ResourceType: "timetable_date_override",
			ResourceID:   outA.ID,
			AfterSnapshot: map[string]any{
				"overrideAId": outA.ID,
				"overrideBId": outB.ID,
				"dateA":       dateA,
				"dateB":       dateB,
				"reason":      reason,
			},
		})
	}

	baseTeacherA := ""
	baseTeacherB := ""
	if resolvedA != nil {
		baseTeacherA = resolvedA.TeacherUserID
	}
	if resolvedB != nil {
		baseTeacherB = resolvedB.TeacherUserID
	}
	s.dispatchTimetableOverrideNotifications(ctx, user.SchoolID, user.ID, baseTeacherB, outA, false)
	s.dispatchTimetableOverrideNotifications(ctx, user.SchoolID, user.ID, baseTeacherA, outB, false)

	return &SwapTimetableDateOverridesResponse{
		OverrideA: outA,
		OverrideB: outB,
		Swapped:   true,
	}, nil
}

func (s *TimetableService) DeleteTimetableDateOverride(ctx context.Context, user *auth.AuthUser, overrideID string) error {
	ovRepo := s.getOverrideRepo()
	existing, err := ovRepo.FindDateOverrideByID(ctx, overrideID)
	if err != nil {
		return err
	}
	if existing == nil {
		return apierror.NotFound("NOT_FOUND", "Timetable override not found")
	}
	if err := s.ensureTeacherOwnsClass(ctx, user, existing.ClassID); err != nil {
		return err
	}
	baseTeacherID := ""
	if existing.BaseSlotID != nil && strings.TrimSpace(*existing.BaseSlotID) != "" {
		if baseSlot, slotErr := ovRepo.FindSlotByID(ctx, strings.TrimSpace(*existing.BaseSlotID)); slotErr == nil && baseSlot != nil {
			baseTeacherID = strings.TrimSpace(baseSlot.TeacherUserID)
		}
	}
	beforeSnap := timetableDateOverrideAuditSnapshot(existing, baseTeacherID)
	if err := ovRepo.DeleteDateOverride(ctx, overrideID); err != nil {
		return err
	}
	if s.auditSvc != nil {
		schoolID := strings.TrimSpace(user.SchoolID)
		if schoolID == "" {
			schoolID = strings.TrimSpace(existing.SchoolID)
		}
		if auditErr := s.auditSvc.Record(ctx, AuditRecordInput{
			SchoolID:       schoolID,
			ActorID:        user.ID,
			ActorRole:      user.Role,
			Action:         "timetable.override.delete",
			ResourceType:   "timetable_date_override",
			ResourceID:     existing.ID,
			BeforeSnapshot: beforeSnap,
			AfterSnapshot: map[string]any{
				"deleted":      true,
				"overrideId":   existing.ID,
				"classId":      existing.ClassID,
				"overrideType": existing.OverrideType,
			},
		}); auditErr != nil {
			return auditErr
		}
	}
	s.dispatchTimetableOverrideNotifications(ctx, user.SchoolID, user.ID, baseTeacherID, existing, true)
	return nil
}

// TimetableOverrideNotificationInput encapsulates all context needed to construct
// deduplicated bilingual in-app notifications for teachers, students, and parents.
type TimetableOverrideNotificationInput struct {
	SchoolID          string
	Override          *repository.TimetableDateOverride
	BaseSlotTeacherID string
	ActorUserID       string
	Students          []repository.ClassStudentSummary
	ParentsByStudent  map[string][]string
	IsReverted        bool
}

// BuildTimetableOverrideNotificationsWithActors 构建覆盖代课教师、原任课教师、本班学生与已绑定家长的
// 中英双语站内通知，自动按接收人 UserID 去重并跳过操作人本人。
func BuildTimetableOverrideNotificationsWithActors(
	in TimetableOverrideNotificationInput,
) []repository.NotificationInput {
	ov := in.Override
	if ov == nil {
		return nil
	}

	periodPart := strings.TrimSpace(ov.PeriodLabel)
	subject := strings.TrimSpace(ov.Subject)
	classNameZh := strings.TrimSpace(ov.ClassName)
	classNameEn := strings.TrimSpace(ov.ClassNameEn)
	if classNameEn == "" {
		classNameEn = classNameZh
	}
	timeRange := ""
	if strings.TrimSpace(ov.StartTime) != "" && strings.TrimSpace(ov.EndTime) != "" {
		timeRange = fmt.Sprintf("%s-%s", strings.TrimSpace(ov.StartTime), strings.TrimSpace(ov.EndTime))
	}
	datePeriodZh := ov.OverrideDate
	datePeriodEn := ov.OverrideDate
	if periodPart != "" {
		datePeriodZh = fmt.Sprintf("%s %s", ov.OverrideDate, periodPart)
		datePeriodEn = fmt.Sprintf("%s (%s)", ov.OverrideDate, periodPart)
	}

	var typeZh, typeEn string
	severity := "info"
	switch ov.OverrideType {
	case "cancelled":
		typeZh, typeEn = "临时停课", "Class Cancelled"
		severity = "warning"
	case "reschedule":
		typeZh, typeEn = "临时调课", "Class Rescheduled"
	default:
		typeZh, typeEn = "临时代课", "Substitute Teacher"
	}

	teacherZh := strings.TrimSpace(ov.TeacherName)
	teacherEn := strings.TrimSpace(ov.TeacherNameEn)
	if teacherEn == "" {
		teacherEn = teacherZh
	}
	room := strings.TrimSpace(ov.Room)
	reason := strings.TrimSpace(ov.Reason)

	buildDetail := func(prefixZh, prefixEn string) (string, string) {
		if in.IsReverted {
			zh := fmt.Sprintf("%s%s「%s」的临时课表变更已取消，恢复原定课表安排。", prefixZh, datePeriodZh, subject)
			en := fmt.Sprintf("%sThe temporary schedule change for %s on %s has been cancelled; the regular timetable is restored.", prefixEn, subject, datePeriodEn)
			return zh, en
		}
		if ov.OverrideType == "cancelled" {
			zh := fmt.Sprintf("%s%s 的「%s」已临时停课。", prefixZh, datePeriodZh, subject)
			en := fmt.Sprintf("%s%s on %s has been cancelled.", prefixEn, subject, datePeriodEn)
			if reason != "" {
				zh += fmt.Sprintf(" 原因：%s。", reason)
				en += fmt.Sprintf(" Reason: %s.", reason)
			}
			return zh, en
		}
		var extrasZh, extrasEn []string
		if timeRange != "" {
			extrasZh = append(extrasZh, "时间 "+timeRange)
			extrasEn = append(extrasEn, "Time "+timeRange)
		}
		if teacherZh != "" {
			extrasZh = append(extrasZh, "任课教师 "+teacherZh)
			extrasEn = append(extrasEn, "Teacher "+teacherEn)
		}
		if room != "" {
			extrasZh = append(extrasZh, "教室 "+room)
			extrasEn = append(extrasEn, "Room "+room)
		}
		if reason != "" {
			extrasZh = append(extrasZh, "说明："+reason)
			extrasEn = append(extrasEn, "Note: "+reason)
		}
		zh := fmt.Sprintf("%s%s 已调整为「%s」（%s）", prefixZh, datePeriodZh, subject, typeZh)
		if len(extrasZh) > 0 {
			zh += "，" + strings.Join(extrasZh, "，")
		}
		zh += "。"
		en := fmt.Sprintf("%s%s updated to %s (%s)", prefixEn, datePeriodEn, subject, typeEn)
		if len(extrasEn) > 0 {
			en += " — " + strings.Join(extrasEn, ", ")
		}
		en += "."
		return zh, en
	}

	actorID := strings.TrimSpace(in.ActorUserID)
	seenUsers := make(map[string]struct{}, len(in.Students)*2+2)
	markRecipient := func(userID string) bool {
		uid := strings.TrimSpace(userID)
		if uid == "" || (actorID != "" && uid == actorID) {
			return false
		}
		if _, exists := seenUsers[uid]; exists {
			return false
		}
		seenUsers[uid] = struct{}{}
		return true
	}

	cid := ov.ClassID
	notifs := make([]repository.NotificationInput, 0, len(in.Students)*2+2)

	// 1. Affected teachers: substitute/assigned teacher & original base slot teacher (deduplicated, skip actor)
	teacherCandidates := make([]struct {
		userID       string
		isSubstitute bool
	}, 0, 2)
	ovTeacherID := strings.TrimSpace(ov.TeacherUserID)
	baseTeacherID := strings.TrimSpace(in.BaseSlotTeacherID)
	if ovTeacherID != "" {
		teacherCandidates = append(teacherCandidates, struct {
			userID       string
			isSubstitute bool
		}{
			userID:       ovTeacherID,
			isSubstitute: ov.OverrideType == "substitute" && baseTeacherID != "" && ovTeacherID != baseTeacherID,
		})
	}
	if baseTeacherID != "" && baseTeacherID != ovTeacherID {
		teacherCandidates = append(teacherCandidates, struct {
			userID       string
			isSubstitute bool
		}{
			userID:       baseTeacherID,
			isSubstitute: false,
		})
	}

	classPrefixZh := ""
	classPrefixEn := ""
	if classNameZh != "" {
		classPrefixZh = classNameZh + " "
	}
	if classNameEn != "" {
		classPrefixEn = classNameEn + " "
	}

	for _, tc := range teacherCandidates {
		if !markRecipient(tc.userID) {
			continue
		}
		tTitleZh := fmt.Sprintf("调代课通知（%s）：%s", datePeriodZh, typeZh)
		tTitleEn := fmt.Sprintf("Timetable Change (%s): %s", datePeriodEn, typeEn)
		if in.IsReverted {
			tTitleZh = fmt.Sprintf("调代课已取消，恢复原课表（%s）", datePeriodZh)
			tTitleEn = fmt.Sprintf("Timetable Change Cancelled — Restored (%s)", datePeriodEn)
		} else if tc.isSubstitute {
			tTitleZh = fmt.Sprintf("代课安排提醒（%s）：%s", datePeriodZh, subject)
			tTitleEn = fmt.Sprintf("Substitute Assignment (%s): %s", datePeriodEn, subject)
		}
		tBodyZh, tBodyEn := buildDetail(classPrefixZh, classPrefixEn)
		entityID := cid
		if tc.isSubstitute && !in.IsReverted {
			if note := strings.TrimSpace(ov.HandoverNote); note != "" {
				tBodyZh += fmt.Sprintf(" 交接备注：%s。", note)
				tBodyEn += fmt.Sprintf(" Handover note: %s.", note)
			}
			tBodyZh += " 点击可直达教学交接包（教案、花名册与近14天班级高频错题）。"
			tBodyEn += " Tap to open the teaching handover pack (lesson plan, roster, and 14-day frequent mistakes)."
			if strings.TrimSpace(ov.ID) != "" {
				entityID = fmt.Sprintf("handover:%s:%s", strings.TrimSpace(ov.ID), cid)
			}
		}
		targetEntity := entityID
		notifs = append(notifs, repository.NotificationInput{
			SchoolID:       in.SchoolID,
			UserID:         tc.userID,
			Role:           "teacher",
			Category:       "attendance",
			Severity:       severity,
			Title:          tTitleZh,
			TitleEn:        tTitleEn,
			Body:           tBodyZh,
			BodyEn:         tBodyEn,
			TargetView:     "classes:timetable",
			TargetEntityID: &targetEntity,
		})
	}

	// 2. Enrolled students & linked parents (deduplicated, skip actor)
	for _, stu := range in.Students {
		stuNameEn := strings.TrimSpace(stu.DisplayNameEn)
		if stuNameEn == "" {
			stuNameEn = stu.DisplayName
		}

		if markRecipient(stu.StudentID) {
			stuTitleZh := fmt.Sprintf("课表变更提醒（%s）：%s", datePeriodZh, typeZh)
			stuTitleEn := fmt.Sprintf("Timetable Update (%s): %s", datePeriodEn, typeEn)
			if in.IsReverted {
				stuTitleZh = fmt.Sprintf("课表恢复原安排（%s）", datePeriodZh)
				stuTitleEn = fmt.Sprintf("Timetable Restored (%s)", datePeriodEn)
			}
			stuBodyZh, stuBodyEn := buildDetail("", "")
			notifs = append(notifs, repository.NotificationInput{
				SchoolID:       in.SchoolID,
				UserID:         stu.StudentID,
				Role:           "student",
				Category:       "attendance",
				Severity:       severity,
				Title:          stuTitleZh,
				TitleEn:        stuTitleEn,
				Body:           stuBodyZh,
				BodyEn:         stuBodyEn,
				TargetView:     "overview",
				TargetEntityID: &cid,
			})
		}

		parentIDs := in.ParentsByStudent[stu.StudentID]
		if len(parentIDs) == 0 {
			continue
		}
		pTitleZh := fmt.Sprintf("孩子课表变更：%s（%s · %s）", stu.DisplayName, datePeriodZh, typeZh)
		pTitleEn := fmt.Sprintf("Schedule Update for %s (%s · %s)", stuNameEn, datePeriodEn, typeEn)
		if in.IsReverted {
			pTitleZh = fmt.Sprintf("孩子课表恢复原安排：%s（%s）", stu.DisplayName, datePeriodZh)
			pTitleEn = fmt.Sprintf("Schedule Restored for %s (%s)", stuNameEn, datePeriodEn)
		}
		pBodyZh, pBodyEn := buildDetail(stu.DisplayName+" ", stuNameEn+": ")
		sid := stu.StudentID
		for _, pid := range parentIDs {
			if !markRecipient(pid) {
				continue
			}
			notifs = append(notifs, repository.NotificationInput{
				SchoolID:       in.SchoolID,
				UserID:         pid,
				Role:           "parent",
				Category:       "attendance",
				Severity:       severity,
				Title:          pTitleZh,
				TitleEn:        pTitleEn,
				Body:           pBodyZh,
				BodyEn:         pBodyEn,
				TargetView:     "attendance",
				TargetEntityID: &cid,
				ChildStudentID: &sid,
			})
		}
	}
	return notifs
}

func (s *TimetableService) dispatchTimetableOverrideNotifications(
	ctx context.Context,
	schoolID string,
	actorUserID string,
	baseSlotTeacherID string,
	ov *repository.TimetableDateOverride,
	isReverted bool,
) {
	if s == nil || ov == nil {
		return
	}
	ovCopy := *ov
	if ov.BaseSlotID != nil {
		idCopy := *ov.BaseSlotID
		ovCopy.BaseSlotID = &idCopy
	}

	run := func(runCtx context.Context) {
		defer func() {
			if r := recover(); r != nil {
				observability.RecordRecoveredPanic(
					runCtx,
					"timetable_override_notifications",
					observability.DefaultErrorRecorder(),
					r,
					slog.String("override_id", ovCopy.ID),
				)
			}
		}()

		var pool *pgxpool.Pool
		if s.ttRepo != nil {
			pool = s.ttRepo.Pool()
		}

		var students []repository.ClassStudentSummary
		if s.studentLookup != nil {
			listed, err := s.studentLookup.ListClassStudents(runCtx, ovCopy.ClassID)
			if err != nil {
				slog.Default().LogAttrs(runCtx, slog.LevelWarn, "timetable_override_students_lookup_failed",
					slog.String("class_id", ovCopy.ClassID),
					slog.String("override_id", ovCopy.ID),
					slog.String("error", err.Error()),
				)
			} else {
				students = listed
			}
		}

		parentsByStudent := make(map[string][]string, len(students))
		if len(students) > 0 {
			studentIDs := make([]string, 0, len(students))
			for _, stu := range students {
				studentIDs = append(studentIDs, stu.StudentID)
			}
			if s.attRepo != nil {
				linked, pErr := s.attRepo.ListLinkedParentIDsByStudents(runCtx, studentIDs)
				if pErr != nil {
					slog.Default().LogAttrs(runCtx, slog.LevelWarn, "timetable_override_parents_lookup_failed",
						slog.String("class_id", ovCopy.ClassID),
						slog.String("override_id", ovCopy.ID),
						slog.String("error", pErr.Error()),
					)
				} else if linked != nil {
					parentsByStudent = linked
				}
			} else if pool != nil {
				rows, qErr := pool.Query(
					runCtx,
					`SELECT student_user_id, parent_user_id FROM parent_student_links WHERE student_user_id = ANY($1)`,
					studentIDs,
				)
				if qErr != nil {
					slog.Default().LogAttrs(runCtx, slog.LevelWarn, "timetable_override_parents_fallback_query_failed",
						slog.String("class_id", ovCopy.ClassID),
						slog.String("override_id", ovCopy.ID),
						slog.String("error", qErr.Error()),
					)
				} else {
					for rows.Next() {
						var sid, pid string
						if rows.Scan(&sid, &pid) == nil {
							parentsByStudent[sid] = append(parentsByStudent[sid], pid)
						}
					}
					rows.Close()
				}
			}
		}

		notifs := BuildTimetableOverrideNotificationsWithActors(TimetableOverrideNotificationInput{
			SchoolID:          schoolID,
			Override:          &ovCopy,
			BaseSlotTeacherID: baseSlotTeacherID,
			ActorUserID:       actorUserID,
			Students:          students,
			ParentsByStudent:  parentsByStudent,
			IsReverted:        isReverted,
		})
		if len(notifs) == 0 || s.notifyDispatcher == nil {
			return
		}
		if err := s.notifyDispatcher(runCtx, pool, notifs); err != nil {
			slog.Default().LogAttrs(runCtx, slog.LevelWarn, "timetable_override_notifications_dispatch_failed",
				slog.String("override_id", ovCopy.ID),
				slog.Int("count", len(notifs)),
				slog.String("error", err.Error()),
			)
		}
	}

	if !s.asyncNotify {
		run(ctx)
		return
	}

	bgCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 10*time.Second)
	observability.SafeGo(bgCtx, "timetable_override_notifications", observability.ErrorRecorderFunc(func(recCtx context.Context, rec observability.ServerErrorRecord) {
		if r := observability.DefaultErrorRecorder(); r != nil {
			r.RecordBackendError(recCtx, rec)
		}
	}), func() {
		defer cancel()
		run(bgCtx)
	})
}
