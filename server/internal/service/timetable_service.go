package service

import (
	"context"
	"fmt"
	"sort"
	"strings"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

// TimetableService manages class and school weekly timetables with 3D conflict detection.
type TimetableService struct {
	ttRepo    *repository.TimetableRepository
	classRepo *repository.ClassRepository
	now       func() time.Time
}

func NewTimetableService(ttRepo *repository.TimetableRepository, classRepo *repository.ClassRepository) *TimetableService {
	return &TimetableService{
		ttRepo:    ttRepo,
		classRepo: classRepo,
		now:       func() time.Time { return time.Now().UTC() },
	}
}

type SchoolTimetableFilters struct {
	ClassID       string
	TeacherUserID string
	Room          string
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
	sort.SliceStable(slots, func(i, j int) bool {
		di, dj := DayOrder(slots[i].DayOfWeek), DayOrder(slots[j].DayOfWeek)
		if di != dj {
			return di < dj
		}
		return slots[i].StartTime < slots[j].StartTime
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
	owns, err := s.classRepo.IsTeacherOfClass(ctx, user, classID)
	if err != nil {
		return err
	}
	if !owns {
		return apierror.Forbidden("FORBIDDEN", "You do not manage this class")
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

	for cid := range affectedSet {
		if err := s.ensureTeacherOwnsClass(ctx, user, cid); err != nil {
			return nil, err
		}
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

	refreshed, err := s.ListSchoolTimetable(ctx, user, SchoolTimetableFilters{})
	if err != nil {
		return nil, err
	}
	idSet := make(map[string]struct{}, len(insertedIDs))
	for _, id := range insertedIDs {
		idSet[id] = struct{}{}
	}
	savedSlots := make([]repository.TimetableSlot, 0, len(insertedIDs))
	for _, slot := range refreshed {
		if _, ok := idSet[slot.ID]; ok {
			savedSlots = append(savedSlots, slot)
		}
	}

	return &TimetableBulkSaveResponse{
		SavedCount: len(insertedIDs),
		Slots:      savedSlots,
	}, nil
}
