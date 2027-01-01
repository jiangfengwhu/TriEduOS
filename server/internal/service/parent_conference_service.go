package service

import (
	"context"
	"fmt"
	"log/slog"
	"net"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
	"github.com/jiangfengwhu/TriEduOS/server/internal/observability"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

const (
	defaultConferenceRemindInterval = 2 * time.Minute
	defaultConferenceRemindBudget   = 30 * time.Second
	maxConferenceSlotsPerEvent      = 60
	conferenceRemindCooldown        = 5 * time.Minute
)

// GeneratedConferenceSlot 为预览或建档生成的连续时段项。
type GeneratedConferenceSlot struct {
	SlotIndex int       `json:"slotIndex"`
	StartAt   time.Time `json:"-"`
	EndAt     time.Time `json:"-"`
	StartISO  string    `json:"startAt"`
	EndISO    string    `json:"endAt"`
	StartTime string    `json:"startTime"`
	EndTime   string    `json:"endTime"`
	Capacity  int       `json:"capacity"`
}

// ConferenceSlotPreviewRequest 为教师端一键拆档与授课冲突预览请求。
type ConferenceSlotPreviewRequest struct {
	ClassID             string `json:"classId"`
	EventDate           string `json:"eventDate"`
	StartTime           string `json:"startTime"`
	EndTime             string `json:"endTime"`
	SlotDurationMinutes int    `json:"slotDurationMinutes"`
	SlotCapacity        int    `json:"slotCapacity"`
}

// ConferenceSlotPreviewResponse 为教师端一键拆档与授课冲突预览响应。
type ConferenceSlotPreviewResponse struct {
	EventDate string                    `json:"eventDate"`
	DayOfWeek string                    `json:"dayOfWeek"`
	Slots     []GeneratedConferenceSlot `json:"slots"`
	Conflicts []TimetableConflict       `json:"conflicts"`
}

// CreateConferenceEventRequest 为教师创建家长会/答疑活动请求。
type CreateConferenceEventRequest struct {
	ClassID             string  `json:"classId"`
	Title               string  `json:"title"`
	Description         string  `json:"description"`
	EventType           string  `json:"eventType"`
	EventDate           string  `json:"eventDate"`
	StartTime           string  `json:"startTime"`
	EndTime             string  `json:"endTime"`
	SlotDurationMinutes int     `json:"slotDurationMinutes"`
	SlotCapacity        int     `json:"slotCapacity"`
	Location            string  `json:"location"`
	MeetingLink         string  `json:"meetingLink"`
	ChangeDeadlineAt    *string `json:"changeDeadlineAt"`
	RemindBeforeMinutes int     `json:"remindBeforeMinutes"`
}

// UpdateConferenceEventRequest 为教师更新活动说明/状态请求。
type UpdateConferenceEventRequest struct {
	Title               *string `json:"title"`
	Description         *string `json:"description"`
	Location            *string `json:"location"`
	MeetingLink         *string `json:"meetingLink"`
	Status              *string `json:"status"`
	ChangeDeadlineAt    *string `json:"changeDeadlineAt"`
	RemindBeforeMinutes *int    `json:"remindBeforeMinutes"`
}

// ParentBookSlotRequest 为家长预约时段请求。
type ParentBookSlotRequest struct {
	SlotID    string `json:"slotId"`
	StudentID string `json:"studentId"`
	Note      string `json:"note"`
}

// ParentRescheduleBookingRequest 为家长原子改约请求。
type ParentRescheduleBookingRequest struct {
	NewSlotID string  `json:"newSlotId"`
	Note      *string `json:"note"`
}

// ConferenceReminderRunResult 汇总单次会前提醒扫描的执行统计。
type ConferenceReminderRunResult struct {
	ClaimedBookings int `json:"claimedBookings"`
	SentParentCount int `json:"sentParentCount"`
	SentTeacherCount int `json:"sentTeacherCount"`
}

type conferenceReminderClaimer interface {
	ClaimUpcomingReminders(ctx context.Context, now time.Time, limit int) ([]repository.UpcomingConferenceReminder, error)
}

type parentConferenceStore interface {
	GetSchoolTimezone(ctx context.Context, schoolID string) string
	CreateEventWithSlots(ctx context.Context, ev repository.ParentConferenceEventInsert, slots []repository.ParentConferenceSlotInsert) (*repository.ParentConferenceEvent, error)
	ListClassLinkedParentStudents(ctx context.Context, schoolID, classID string) ([]repository.ClassLinkedParentStudent, error)
	ListTeacherEvents(ctx context.Context, schoolID, teacherUserID, classID string, isAdmin bool) ([]repository.ParentConferenceEvent, error)
	GetEventByID(ctx context.Context, schoolID, eventID string) (*repository.ParentConferenceEvent, error)
	GetEventDetailForTeacher(ctx context.Context, schoolID, eventID string) (*repository.TeacherConferenceDetailResponse, error)
	UpdateEvent(ctx context.Context, schoolID, eventID string, patch repository.ParentConferenceEventUpdate) (*repository.ParentConferenceEvent, error)
	CancelSlot(ctx context.Context, schoolID, eventID, slotID, reason string) ([]repository.CancelledSlotBookingRecord, error)
	MarkEventLastReminded(ctx context.Context, schoolID, eventID string, now time.Time) error
	IsParentLinkedToStudent(ctx context.Context, schoolID, parentUserID, studentUserID string) (bool, error)
	IsParentLinkedToStudentInClass(ctx context.Context, schoolID, parentUserID, studentUserID, classID string) (bool, error)
	ListParentEventsForChild(ctx context.Context, schoolID, parentUserID, studentUserID string, now time.Time) ([]repository.ParentConferenceEventView, error)
	BookSlotAtomic(ctx context.Context, schoolID, eventID, slotID, studentUserID, parentUserID, note string, now time.Time) (*repository.ParentConferenceMyBooking, error)
	RescheduleBookingAtomic(ctx context.Context, schoolID, bookingID, newSlotID, parentUserID string, note *string, now time.Time) (*repository.ParentConferenceMyBooking, error)
	CancelBookingAtomic(ctx context.Context, schoolID, bookingID, parentUserID string, now time.Time) error
}

type parentConferenceClassAccess interface {
	IsTeacherOfClass(ctx context.Context, user *auth.AuthUser, classID string) (bool, error)
}

type conferenceNotificationDispatcher func(ctx context.Context, items []repository.NotificationInput)

// ParentConferenceService 编排家长会与教师答疑的发布、冲突预警、原子预约/改约、催约及会前自动提醒。
type ParentConferenceService struct {
	repo                  *repository.ParentConferenceRepository
	store                 parentConferenceStore
	classRepo             *repository.ClassRepository
	classAccess           parentConferenceClassAccess
	ttRepo                *repository.TimetableRepository
	auditSvc              *AuditService
	reminderClaimer       conferenceReminderClaimer
	dispatchNotifs        conferenceNotificationDispatcher
	nowFn                 func() time.Time
	trustedMeetingDomains []string
	errRecorderMu         sync.RWMutex
	errRecorder           observability.ErrorRecorder
	bgWg                  sync.WaitGroup
}

// NewParentConferenceService 构造家长会预约服务。
func NewParentConferenceService(
	repo *repository.ParentConferenceRepository,
	classRepo *repository.ClassRepository,
	ttRepo *repository.TimetableRepository,
) *ParentConferenceService {
	s := &ParentConferenceService{
		repo:                  repo,
		classRepo:             classRepo,
		ttRepo:                ttRepo,
		nowFn:                 func() time.Time { return time.Now().UTC() },
		trustedMeetingDomains: config.DefaultTrustedConferenceDomains(),
	}
	if repo != nil {
		s.store = repo
		s.reminderClaimer = repo
		s.dispatchNotifs = func(ctx context.Context, items []repository.NotificationInput) {
			repository.DispatchNotifications(ctx, repo.Pool(), items)
		}
	}
	if classRepo != nil {
		s.classAccess = classRepo
	}
	return s
}

// SetAuditService 挂载全局安全审计服务，用于记录家长会全链路写操作与越权拒绝事件。
func (s *ParentConferenceService) SetAuditService(svc *AuditService) {
	if s == nil {
		return
	}
	s.auditSvc = svc
}

func (s *ParentConferenceService) conferenceStore() parentConferenceStore {
	if s == nil {
		return nil
	}
	if s.store != nil {
		return s.store
	}
	if s.repo != nil {
		return s.repo
	}
	return nil
}

func (s *ParentConferenceService) classAccessChecker() parentConferenceClassAccess {
	if s == nil {
		return nil
	}
	if s.classAccess != nil {
		return s.classAccess
	}
	if s.classRepo != nil {
		return s.classRepo
	}
	return nil
}

func (s *ParentConferenceService) recordAudit(
	ctx context.Context,
	user *auth.AuthUser,
	action, resourceType, resourceID string,
	before, after map[string]any,
) {
	if s == nil || s.auditSvc == nil || user == nil {
		return
	}
	_ = s.auditSvc.Record(ctx, AuditRecordInput{
		SchoolID:       user.SchoolID,
		ActorID:        user.ID,
		ActorRole:      user.Role,
		Action:         action,
		ResourceType:   resourceType,
		ResourceID:     resourceID,
		BeforeSnapshot: before,
		AfterSnapshot:  after,
	})
}

func (s *ParentConferenceService) recordForbiddenAudit(
	ctx context.Context,
	user *auth.AuthUser,
	action, resourceType, resourceID string,
) {
	s.recordAudit(ctx, user, action, resourceType, resourceID, nil, map[string]any{
		"denied": true,
	})
}

// SetTrustedMeetingDomains 配置允许的受信任线上会议域名白名单。
func (s *ParentConferenceService) SetTrustedMeetingDomains(domains []string) {
	if s == nil {
		return
	}
	normalized := config.NormalizeTrustedDomains(domains)
	if len(normalized) > 0 {
		s.trustedMeetingDomains = normalized
	} else {
		s.trustedMeetingDomains = config.DefaultTrustedConferenceDomains()
	}
}

func (s *ParentConferenceService) effectiveTrustedMeetingDomains() []string {
	if s != nil && len(s.trustedMeetingDomains) > 0 {
		return s.trustedMeetingDomains
	}
	return config.DefaultTrustedConferenceDomains()
}

// ValidateMeetingLink 校验家长会线上会议链接：空值允许；非空值必须为合法 HTTPS、无凭据段、非 IP/内网主机且命中受信任会议域名白名单。
func ValidateMeetingLink(raw string, allowedDomains []string) (string, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "", nil
	}
	if strings.ContainsAny(trimmed, "\r\n\t ") {
		return "", apierror.BadRequest("INVALID_MEETING_LINK", "meetingLink must be a valid HTTPS URL without whitespace")
	}
	parsed, err := url.Parse(trimmed)
	if err != nil || parsed == nil {
		return "", apierror.BadRequest("INVALID_MEETING_LINK", "meetingLink must be a valid HTTPS URL")
	}
	if !strings.EqualFold(parsed.Scheme, "https") {
		return "", apierror.BadRequest("INVALID_MEETING_LINK", "meetingLink must use the https:// protocol")
	}
	if parsed.User != nil {
		return "", apierror.BadRequest("INVALID_MEETING_LINK", "meetingLink must not contain embedded credentials")
	}
	host := strings.ToLower(strings.TrimSuffix(strings.TrimSpace(parsed.Hostname()), "."))
	if host == "" {
		return "", apierror.BadRequest("INVALID_MEETING_LINK", "meetingLink must include a valid host")
	}
	if net.ParseIP(host) != nil {
		return "", apierror.BadRequest("INVALID_MEETING_LINK", "meetingLink must not use an IP address")
	}
	if host == "localhost" || strings.HasSuffix(host, ".localhost") || strings.HasSuffix(host, ".local") || strings.HasSuffix(host, ".internal") {
		return "", apierror.BadRequest("INVALID_MEETING_LINK", "meetingLink must not point to a local or internal host")
	}

	domains := config.NormalizeTrustedDomains(allowedDomains)
	if len(domains) == 0 {
		domains = config.DefaultTrustedConferenceDomains()
	}
	for _, allowed := range domains {
		if host == allowed || strings.HasSuffix(host, "."+allowed) {
			return trimmed, nil
		}
	}
	return "", apierror.BadRequest("INVALID_MEETING_LINK", "meetingLink domain is not in the trusted conference domain allowlist")
}

// SetErrorRecorder 挂载后端异常记录器，供后台提醒协程使用。
func (s *ParentConferenceService) SetErrorRecorder(r observability.ErrorRecorder) {
	if s == nil {
		return
	}
	s.errRecorderMu.Lock()
	s.errRecorder = r
	s.errRecorderMu.Unlock()
}

func (s *ParentConferenceService) getErrorRecorder() observability.ErrorRecorder {
	if s == nil {
		return nil
	}
	s.errRecorderMu.RLock()
	defer s.errRecorderMu.RUnlock()
	return s.errRecorder
}

func (s *ParentConferenceService) now() time.Time {
	if s != nil && s.nowFn != nil {
		return s.nowFn().UTC()
	}
	return time.Now().UTC()
}

// WeekdayCodeFromDate 将 YYYY-MM-DD 映射为课表星期编码（Mon..Sun）。
func WeekdayCodeFromDate(eventDate string) (string, error) {
	t, err := time.Parse("2006-01-02", strings.TrimSpace(eventDate))
	if err != nil {
		return "", apierror.BadRequest("INVALID_DATE", "Invalid event date format, expected YYYY-MM-DD")
	}
	switch t.Weekday() {
	case time.Monday:
		return "Mon", nil
	case time.Tuesday:
		return "Tue", nil
	case time.Wednesday:
		return "Wed", nil
	case time.Thursday:
		return "Thu", nil
	case time.Friday:
		return "Fri", nil
	case time.Saturday:
		return "Sat", nil
	default:
		return "Sun", nil
	}
}

// GenerateConferenceSlots 按起止时间与步长（10/15/20/30 分钟）自动拆分连续面谈时段。
func GenerateConferenceSlots(
	eventDate, startTime, endTime string,
	durationMinutes, capacity int,
	loc *time.Location,
) ([]GeneratedConferenceSlot, error) {
	dateStr := strings.TrimSpace(eventDate)
	baseDate, err := time.Parse("2006-01-02", dateStr)
	if err != nil {
		return nil, apierror.BadRequest("INVALID_DATE", "Invalid event date format, expected YYYY-MM-DD")
	}
	startMin := ParseTimeToMinutes(startTime)
	endMin := ParseTimeToMinutes(endTime)
	if startMin < 0 || endMin <= startMin {
		return nil, apierror.BadRequest("INVALID_TIME_RANGE", "End time must be after start time (HH:MM)")
	}
	switch durationMinutes {
	case 10, 15, 20, 30:
	default:
		return nil, apierror.BadRequest("VALIDATION_ERROR", "slotDurationMinutes must be one of 10, 15, 20, 30")
	}
	if capacity <= 0 {
		capacity = 1
	}
	if capacity > 20 {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "slotCapacity must be between 1 and 20")
	}
	if endMin-startMin < durationMinutes {
		return nil, apierror.BadRequest("INVALID_TIME_RANGE", "Time window is shorter than a single slot duration")
	}
	if loc == nil {
		_, loc = repository.ResolveTimezone(repository.DefaultTimezone)
	}

	slots := make([]GeneratedConferenceSlot, 0, (endMin-startMin)/durationMinutes)
	idx := 0
	for cur := startMin; cur+durationMinutes <= endMin; cur += durationMinutes {
		if idx >= maxConferenceSlotsPerEvent {
			return nil, apierror.BadRequest("VALIDATION_ERROR", fmt.Sprintf("Cannot generate more than %d slots per event", maxConferenceSlotsPerEvent))
		}
		next := cur + durationMinutes
		sStart := fmt.Sprintf("%02d:%02d", cur/60, cur%60)
		sEnd := fmt.Sprintf("%02d:%02d", next/60, next%60)
		startAt := time.Date(baseDate.Year(), baseDate.Month(), baseDate.Day(), cur/60, cur%60, 0, 0, loc).UTC()
		endAt := time.Date(baseDate.Year(), baseDate.Month(), baseDate.Day(), next/60, next%60, 0, 0, loc).UTC()
		slots = append(slots, GeneratedConferenceSlot{
			SlotIndex: idx,
			StartAt:   startAt,
			EndAt:     endAt,
			StartISO:  repository.FormatISO(startAt),
			EndISO:    repository.FormatISO(endAt),
			StartTime: sStart,
			EndTime:   sEnd,
			Capacity:  capacity,
		})
		idx++
	}
	if len(slots) == 0 {
		return nil, apierror.BadRequest("INVALID_TIME_RANGE", "No valid slots can be generated from the provided range")
	}
	return slots, nil
}

// DetectTeacherConferenceConflicts 复用 timetable_conflict.go 检测拟发布时段是否与教师授课课表重叠。
func DetectTeacherConferenceConflicts(
	eventDate string,
	slots []GeneratedConferenceSlot,
	teacherUserID, teacherName string,
	dayTimetableSlots []repository.TimetableSlot,
) []TimetableConflict {
	dayOfWeek, err := WeekdayCodeFromDate(eventDate)
	if err != nil || strings.TrimSpace(teacherUserID) == "" || len(slots) == 0 || len(dayTimetableSlots) == 0 {
		return make([]TimetableConflict, 0)
	}

	existing := make([]TimetableSlotLike, 0, len(dayTimetableSlots))
	for _, ts := range dayTimetableSlots {
		if ts.TeacherUserID != teacherUserID {
			continue
		}
		existing = append(existing, TimetableSlotLike{
			ID:            ts.ID,
			ClassID:       ts.ClassID,
			ClassName:     ts.ClassName,
			TeacherUserID: ts.TeacherUserID,
			TeacherName:   ts.TeacherName,
			DayOfWeek:     ts.DayOfWeek,
			StartTime:     ts.StartTime,
			EndTime:       ts.EndTime,
			Subject:       ts.Subject,
			Room:          ts.Room,
		})
	}
	if len(existing) == 0 {
		return make([]TimetableConflict, 0)
	}

	seen := make(map[string]struct{})
	conflicts := make([]TimetableConflict, 0)
	for _, sl := range slots {
		cand := TimetableSlotLike{
			ClassID:       "__conference_preview__",
			TeacherUserID: teacherUserID,
			TeacherName:   teacherName,
			DayOfWeek:     dayOfWeek,
			StartTime:     sl.StartTime,
			EndTime:       sl.EndTime,
		}
		found := DetectTimetableSlotConflicts(cand, existing, "")
		for _, c := range found {
			if c.Type != "teacher" {
				continue
			}
			key := c.ConflictingSlotID + "|" + c.StartTime + "|" + c.EndTime
			if _, dup := seen[key]; dup {
				continue
			}
			seen[key] = struct{}{}
			conflicts = append(conflicts, c)
		}
	}
	return conflicts
}

func (s *ParentConferenceService) ensureTeacherClassAccess(ctx context.Context, user *auth.AuthUser, classID string) error {
	if user == nil {
		return apierror.Unauthorized("UNAUTHORIZED", "Authentication required")
	}
	cleanClassID := strings.TrimSpace(classID)
	if cleanClassID == "" {
		return apierror.BadRequest("VALIDATION_ERROR", "classId is required")
	}
	checker := s.classAccessChecker()
	if checker == nil {
		return apierror.Internal("Class repository is not configured")
	}
	allowed, err := checker.IsTeacherOfClass(ctx, user, cleanClassID)
	if err != nil {
		return err
	}
	if !allowed {
		s.recordForbiddenAudit(ctx, user, "parent_conference.teacher_class_access_denied", "class", cleanClassID)
		return apierror.Forbidden("FORBIDDEN", "You do not have permission to manage conferences for this class")
	}
	return nil
}

// PreviewSlotsAndConflicts 教师端一键拆档预览并检测教师当日授课冲突。
func (s *ParentConferenceService) PreviewSlotsAndConflicts(
	ctx context.Context,
	user *auth.AuthUser,
	req ConferenceSlotPreviewRequest,
) (*ConferenceSlotPreviewResponse, error) {
	if err := s.ensureTeacherClassAccess(ctx, user, req.ClassID); err != nil {
		return nil, err
	}
	dayOfWeek, err := WeekdayCodeFromDate(req.EventDate)
	if err != nil {
		return nil, err
	}
	tz := s.conferenceStore().GetSchoolTimezone(ctx, user.SchoolID)
	_, loc := repository.ResolveTimezone(tz)

	slots, err := GenerateConferenceSlots(req.EventDate, req.StartTime, req.EndTime, req.SlotDurationMinutes, req.SlotCapacity, loc)
	if err != nil {
		return nil, err
	}

	conflicts := make([]TimetableConflict, 0)
	if s.ttRepo != nil && s.ttRepo.Pool() != nil {
		daySlots, err := s.ttRepo.ListSchoolDaySlots(ctx, user.SchoolID, dayOfWeek)
		if err == nil {
			conflicts = DetectTeacherConferenceConflicts(req.EventDate, slots, user.ID, user.DisplayName, daySlots)
		}
	}

	return &ConferenceSlotPreviewResponse{
		EventDate: strings.TrimSpace(req.EventDate),
		DayOfWeek: dayOfWeek,
		Slots:     slots,
		Conflicts: conflicts,
	}, nil
}

// CreateEvent 教师发布家长会/答疑活动、批量生成连续分档并向班级家长派发站内通知。
func (s *ParentConferenceService) CreateEvent(
	ctx context.Context,
	user *auth.AuthUser,
	req CreateConferenceEventRequest,
) (map[string]any, error) {
	if err := s.ensureTeacherClassAccess(ctx, user, req.ClassID); err != nil {
		return nil, err
	}
	title := strings.TrimSpace(req.Title)
	if title == "" {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "title is required")
	}
	eventType := strings.TrimSpace(req.EventType)
	if eventType == "" {
		eventType = "conference"
	}
	if eventType != "conference" && eventType != "office_hours" {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "eventType must be conference or office_hours")
	}
	remindBefore := req.RemindBeforeMinutes
	if remindBefore == 0 {
		remindBefore = 120
	}
	if remindBefore < 15 || remindBefore > 1440 {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "remindBeforeMinutes must be between 15 and 1440")
	}
	capacity := req.SlotCapacity
	if capacity <= 0 {
		capacity = 1
	}

	meetingLink, err := ValidateMeetingLink(req.MeetingLink, s.effectiveTrustedMeetingDomains())
	if err != nil {
		return nil, err
	}

	var changeDeadline *time.Time
	if req.ChangeDeadlineAt != nil && strings.TrimSpace(*req.ChangeDeadlineAt) != "" {
		parsed, err := time.Parse(time.RFC3339, strings.TrimSpace(*req.ChangeDeadlineAt))
		if err != nil {
			return nil, apierror.BadRequest("VALIDATION_ERROR", "changeDeadlineAt must be RFC3339 timestamp")
		}
		u := parsed.UTC()
		changeDeadline = &u
	}

	dayOfWeek, err := WeekdayCodeFromDate(req.EventDate)
	if err != nil {
		return nil, err
	}
	tz := s.conferenceStore().GetSchoolTimezone(ctx, user.SchoolID)
	_, loc := repository.ResolveTimezone(tz)

	genSlots, err := GenerateConferenceSlots(req.EventDate, req.StartTime, req.EndTime, req.SlotDurationMinutes, capacity, loc)
	if err != nil {
		return nil, err
	}

	conflicts := make([]TimetableConflict, 0)
	if s.ttRepo != nil && s.ttRepo.Pool() != nil {
		if daySlots, err := s.ttRepo.ListSchoolDaySlots(ctx, user.SchoolID, dayOfWeek); err == nil {
			conflicts = DetectTeacherConferenceConflicts(req.EventDate, genSlots, user.ID, user.DisplayName, daySlots)
		}
	}

	eventID := auth.NewID("pce", 10)
	slotInserts := make([]repository.ParentConferenceSlotInsert, 0, len(genSlots))
	for _, sl := range genSlots {
		slotInserts = append(slotInserts, repository.ParentConferenceSlotInsert{
			ID:        auth.NewID("pcs", 10),
			SlotIndex: sl.SlotIndex,
			StartAt:   sl.StartAt,
			EndAt:     sl.EndAt,
			StartTime: sl.StartTime,
			EndTime:   sl.EndTime,
			Capacity:  sl.Capacity,
		})
	}

	store := s.conferenceStore()
	ev, err := store.CreateEventWithSlots(ctx, repository.ParentConferenceEventInsert{
		ID:                  eventID,
		SchoolID:            user.SchoolID,
		ClassID:             req.ClassID,
		TeacherUserID:       user.ID,
		Title:               title,
		Description:         strings.TrimSpace(req.Description),
		EventType:           eventType,
		EventDate:           strings.TrimSpace(req.EventDate),
		StartTime:           strings.TrimSpace(req.StartTime),
		EndTime:             strings.TrimSpace(req.EndTime),
		SlotDurationMinutes: req.SlotDurationMinutes,
		SlotCapacity:        capacity,
		Location:            strings.TrimSpace(req.Location),
		MeetingLink:         meetingLink,
		ChangeDeadlineAt:    changeDeadline,
		RemindBeforeMinutes: remindBefore,
		CreatedByUserID:     user.ID,
	}, slotInserts)
	if err != nil {
		return nil, err
	}

	s.recordAudit(ctx, user, "parent_conference.event.create", "parent_conference_event", ev.ID, nil, map[string]any{
		"classId":             ev.ClassID,
		"title":               ev.Title,
		"eventType":           ev.EventType,
		"eventDate":           ev.EventDate,
		"startTime":           ev.StartTime,
		"endTime":             ev.EndTime,
		"slotDurationMinutes": ev.SlotDurationMinutes,
		"slotCapacity":        ev.SlotCapacity,
		"slotCount":           len(slotInserts),
		"location":            ev.Location,
		"meetingLink":         ev.MeetingLink,
		"remindBeforeMinutes": ev.RemindBeforeMinutes,
		"conflictCount":       len(conflicts),
	})

	// 向班级关联家长推送带子女绑定与直达预约入口的站内通知
	if pairs, err := store.ListClassLinkedParentStudents(ctx, user.SchoolID, req.ClassID); err == nil && len(pairs) > 0 && s.dispatchNotifs != nil {
		notifs := buildConferencePublishedNotifications(user.SchoolID, ev, len(slotInserts), pairs)
		s.dispatchNotifs(ctx, notifs)
	}

	return map[string]any{
		"event":     ev,
		"conflicts": conflicts,
	}, nil
}

// ListTeacherEvents 查询教师可管理的家长会与答疑活动列表。
func (s *ParentConferenceService) ListTeacherEvents(ctx context.Context, user *auth.AuthUser, classID string) ([]repository.ParentConferenceEvent, error) {
	if user == nil {
		return nil, apierror.Unauthorized("UNAUTHORIZED", "Authentication required")
	}
	if strings.TrimSpace(classID) != "" {
		if err := s.ensureTeacherClassAccess(ctx, user, classID); err != nil {
			return nil, err
		}
	}
	return s.conferenceStore().ListTeacherEvents(ctx, user.SchoolID, user.ID, strings.TrimSpace(classID), user.Role == "admin")
}

// GetTeacherEventDetail 查询单个活动的分档、已预约与未预约名单。
func (s *ParentConferenceService) GetTeacherEventDetail(ctx context.Context, user *auth.AuthUser, eventID string) (*repository.TeacherConferenceDetailResponse, error) {
	ev, err := s.ensureTeacherEventAccess(ctx, user, eventID)
	if err != nil {
		return nil, err
	}
	return s.conferenceStore().GetEventDetailForTeacher(ctx, user.SchoolID, ev.ID)
}

func (s *ParentConferenceService) ensureTeacherEventAccess(ctx context.Context, user *auth.AuthUser, eventID string) (*repository.ParentConferenceEvent, error) {
	if user == nil {
		return nil, apierror.Unauthorized("UNAUTHORIZED", "Authentication required")
	}
	ev, err := s.conferenceStore().GetEventByID(ctx, user.SchoolID, strings.TrimSpace(eventID))
	if err != nil {
		return nil, err
	}
	if ev == nil {
		return nil, apierror.NotFound("NOT_FOUND", "Conference event not found")
	}
	if user.Role != "admin" && ev.TeacherUserID != user.ID {
		checker := s.classAccessChecker()
		if checker == nil {
			return nil, apierror.Internal("Class repository is not configured")
		}
		allowed, err := checker.IsTeacherOfClass(ctx, user, ev.ClassID)
		if err != nil {
			return nil, err
		}
		if !allowed {
			s.recordForbiddenAudit(ctx, user, "parent_conference.teacher_event_access_denied", "parent_conference_event", ev.ID)
			return nil, apierror.Forbidden("FORBIDDEN", "You do not have permission to manage conferences for this class")
		}
	}
	return ev, nil
}

// UpdateEvent 教师编辑活动说明或关闭/重新开放预约。
func (s *ParentConferenceService) UpdateEvent(
	ctx context.Context,
	user *auth.AuthUser,
	eventID string,
	req UpdateConferenceEventRequest,
) (*repository.ParentConferenceEvent, error) {
	ev, err := s.ensureTeacherEventAccess(ctx, user, eventID)
	if err != nil {
		return nil, err
	}
	beforeSnapshot := map[string]any{
		"classId":             ev.ClassID,
		"title":               ev.Title,
		"description":         ev.Description,
		"location":            ev.Location,
		"meetingLink":         ev.MeetingLink,
		"status":              ev.Status,
		"changeDeadlineAt":    ev.ChangeDeadlineAt,
		"remindBeforeMinutes": ev.RemindBeforeMinutes,
	}
	var patch repository.ParentConferenceEventUpdate
	if req.Title != nil {
		t := strings.TrimSpace(*req.Title)
		if t == "" {
			return nil, apierror.BadRequest("VALIDATION_ERROR", "title cannot be empty")
		}
		patch.Title = &t
	}
	if req.Description != nil {
		d := strings.TrimSpace(*req.Description)
		patch.Description = &d
	}
	if req.Location != nil {
		l := strings.TrimSpace(*req.Location)
		patch.Location = &l
	}
	if req.MeetingLink != nil {
		m, err := ValidateMeetingLink(*req.MeetingLink, s.effectiveTrustedMeetingDomains())
		if err != nil {
			return nil, err
		}
		patch.MeetingLink = &m
	}
	if req.Status != nil {
		st := strings.TrimSpace(*req.Status)
		if st != "open" && st != "closed" && st != "cancelled" {
			return nil, apierror.BadRequest("INVALID_STATUS", "status must be open, closed, or cancelled")
		}
		patch.Status = &st
	}
	if req.RemindBeforeMinutes != nil {
		if *req.RemindBeforeMinutes < 15 || *req.RemindBeforeMinutes > 1440 {
			return nil, apierror.BadRequest("VALIDATION_ERROR", "remindBeforeMinutes must be between 15 and 1440")
		}
		patch.RemindBeforeMinutes = req.RemindBeforeMinutes
	}
	if req.ChangeDeadlineAt != nil {
		raw := strings.TrimSpace(*req.ChangeDeadlineAt)
		if raw == "" {
			var nilTime *time.Time
			patch.ChangeDeadlineAt = &nilTime
		} else {
			parsed, err := time.Parse(time.RFC3339, raw)
			if err != nil {
				return nil, apierror.BadRequest("VALIDATION_ERROR", "changeDeadlineAt must be RFC3339 timestamp")
			}
			u := parsed.UTC()
			ptr := &u
			patch.ChangeDeadlineAt = &ptr
		}
	}
	updated, err := s.conferenceStore().UpdateEvent(ctx, user.SchoolID, ev.ID, patch)
	if err != nil {
		return nil, err
	}
	if updated != nil {
		s.recordAudit(ctx, user, "parent_conference.event.update", "parent_conference_event", updated.ID, beforeSnapshot, map[string]any{
			"classId":             updated.ClassID,
			"title":               updated.Title,
			"description":         updated.Description,
			"location":            updated.Location,
			"meetingLink":         updated.MeetingLink,
			"status":              updated.Status,
			"changeDeadlineAt":    updated.ChangeDeadlineAt,
			"remindBeforeMinutes": updated.RemindBeforeMinutes,
		})
	}
	return updated, nil
}

// CancelSlot 教师取消单个时段，并自动向受影响的已预约家长发送改约通知。
func (s *ParentConferenceService) CancelSlot(
	ctx context.Context,
	user *auth.AuthUser,
	eventID, slotID, reason string,
) (map[string]any, error) {
	ev, err := s.ensureTeacherEventAccess(ctx, user, eventID)
	if err != nil {
		return nil, err
	}
	cleanSlotID := strings.TrimSpace(slotID)
	cleanReason := strings.TrimSpace(reason)
	affected, err := s.conferenceStore().CancelSlot(ctx, user.SchoolID, ev.ID, cleanSlotID, cleanReason)
	if err != nil {
		return nil, err
	}

	s.recordAudit(ctx, user, "parent_conference.slot.cancel", "parent_conference_slot", cleanSlotID, nil, map[string]any{
		"eventId":       ev.ID,
		"classId":       ev.ClassID,
		"slotId":        cleanSlotID,
		"reason":        cleanReason,
		"affectedCount": len(affected),
	})

	if len(affected) > 0 && s.dispatchNotifs != nil {
		notifs := buildConferenceSlotCancelledNotifications(user.SchoolID, ev, affected, cleanReason)
		s.dispatchNotifs(ctx, notifs)
	}

	return map[string]any{
		"eventId":       ev.ID,
		"slotId":        slotID,
		"affectedCount": len(affected),
	}, nil
}

// RemindUnbookedParents 一键催约尚未预约的关联家长（带 5 分钟冷却保护与站内通知派发）。
func (s *ParentConferenceService) RemindUnbookedParents(ctx context.Context, user *auth.AuthUser, eventID string) (map[string]any, error) {
	ev, err := s.ensureTeacherEventAccess(ctx, user, eventID)
	if err != nil {
		return nil, err
	}
	if ev.Status != "open" {
		return nil, apierror.New(409, "CONFERENCE_CLOSED", "Cannot remind parents for a closed or cancelled event")
	}

	now := s.now()
	if ev.LastRemindedAt != nil && strings.TrimSpace(*ev.LastRemindedAt) != "" {
		if lastAt, err := time.Parse(time.RFC3339Nano, *ev.LastRemindedAt); err == nil {
			elapsed := now.Sub(lastAt.UTC())
			if elapsed >= 0 && elapsed < conferenceRemindCooldown {
				retryAfter := int((conferenceRemindCooldown - elapsed).Seconds()) + 1
				return nil, apierror.WithDetails(
					429,
					"REMIND_COOLDOWN",
					fmt.Sprintf("Please wait %ds before reminding unbooked parents again", retryAfter),
					map[string]any{"retryAfterSeconds": retryAfter},
				)
			}
		}
	}

	store := s.conferenceStore()
	detail, err := store.GetEventDetailForTeacher(ctx, user.SchoolID, ev.ID)
	if err != nil || detail == nil {
		return nil, err
	}

	parentStudentMap := make(map[string]string)
	targetParentIDs := make([]string, 0)
	for _, stu := range detail.UnbookedStudents {
		for _, pid := range stu.ParentIDs {
			if _, exists := parentStudentMap[pid]; !exists {
				parentStudentMap[pid] = stu.StudentID
				targetParentIDs = append(targetParentIDs, pid)
			}
		}
	}

	if len(targetParentIDs) == 0 {
		return map[string]any{
			"eventId":           ev.ID,
			"remindedCount":     0,
			"remindedParentIds": make([]string, 0),
			"lastRemindedAt":    repository.FormatISO(now),
		}, nil
	}

	if err := store.MarkEventLastReminded(ctx, user.SchoolID, ev.ID, now); err != nil {
		return nil, err
	}

	s.recordAudit(ctx, user, "parent_conference.remind_unbooked", "parent_conference_event", ev.ID, nil, map[string]any{
		"eventId":           ev.ID,
		"classId":           ev.ClassID,
		"remindedCount":     len(targetParentIDs),
		"remindedParentIds": targetParentIDs,
		"lastRemindedAt":    repository.FormatISO(now),
	})

	if s.dispatchNotifs != nil {
		notifs := buildConferenceUnbookedReminderNotifications(user.SchoolID, ev, targetParentIDs, parentStudentMap)
		s.dispatchNotifs(ctx, notifs)
	}

	return map[string]any{
		"eventId":           ev.ID,
		"remindedCount":     len(targetParentIDs),
		"remindedParentIds": targetParentIDs,
		"lastRemindedAt":    repository.FormatISO(now),
	}, nil
}

// ==================== Parent Operations ====================

// ListParentEvents 查询家长名下指定孩子所在班级的开放预约活动（严格隐私隔离）。
func (s *ParentConferenceService) ListParentEvents(
	ctx context.Context,
	user *auth.AuthUser,
	studentID string,
) ([]repository.ParentConferenceEventView, error) {
	sid := strings.TrimSpace(studentID)
	if user == nil || user.Role != "parent" {
		s.recordForbiddenAudit(ctx, user, "parent_conference.parent_list_denied", "student", sid)
		return nil, apierror.Forbidden("FORBIDDEN", "Parent account required")
	}
	if sid == "" {
		return nil, apierror.BadRequest("MISSING_STUDENT_ID", "studentId is required")
	}
	store := s.conferenceStore()
	linked, err := store.IsParentLinkedToStudent(ctx, user.SchoolID, user.ID, sid)
	if err != nil {
		return nil, err
	}
	if !linked {
		s.recordForbiddenAudit(ctx, user, "parent_conference.parent_idor_denied", "student", sid)
		return nil, apierror.Forbidden("FORBIDDEN", "You are not linked to this student")
	}
	return store.ListParentEventsForChild(ctx, user.SchoolID, user.ID, sid, s.now())
}

// BookSlot 家长为绑定的孩子原子抢约指定时段。
func (s *ParentConferenceService) BookSlot(
	ctx context.Context,
	user *auth.AuthUser,
	eventID string,
	req ParentBookSlotRequest,
) (*repository.ParentConferenceMyBooking, error) {
	eid := strings.TrimSpace(eventID)
	if user == nil || user.Role != "parent" {
		s.recordForbiddenAudit(ctx, user, "parent_conference.booking_denied", "parent_conference_event", eid)
		return nil, apierror.Forbidden("FORBIDDEN", "Parent account required")
	}
	slotID := strings.TrimSpace(req.SlotID)
	studentID := strings.TrimSpace(req.StudentID)
	if eid == "" || slotID == "" || studentID == "" {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "eventId, slotId and studentId are required")
	}
	note := strings.TrimSpace(req.Note)
	if len([]rune(note)) > 300 {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "note must be at most 300 characters")
	}

	store := s.conferenceStore()
	ev, err := store.GetEventByID(ctx, user.SchoolID, eid)
	if err != nil {
		return nil, err
	}
	if ev == nil {
		return nil, apierror.NotFound("NOT_FOUND", "Conference event not found")
	}

	// 严格校验 parent_student_links 绑定关系 + 学生位于目标班级
	linkedInClass, err := store.IsParentLinkedToStudentInClass(ctx, user.SchoolID, user.ID, studentID, ev.ClassID)
	if err != nil {
		return nil, err
	}
	if !linkedInClass {
		s.recordForbiddenAudit(ctx, user, "parent_conference.booking_idor_denied", "parent_conference_event", eid)
		return nil, apierror.Forbidden("FORBIDDEN", "You are not linked to a student enrolled in this class")
	}

	booking, err := store.BookSlotAtomic(ctx, user.SchoolID, eid, slotID, studentID, user.ID, note, s.now())
	if err != nil {
		return nil, err
	}
	if booking != nil {
		s.recordAudit(ctx, user, "parent_conference.booking.create", "parent_conference_booking", booking.ID, nil, map[string]any{
			"eventId":   eid,
			"classId":   ev.ClassID,
			"slotId":    booking.SlotID,
			"studentId": booking.StudentID,
			"status":    booking.Status,
			"startTime": booking.StartTime,
			"endTime":   booking.EndTime,
		})
	}
	return booking, nil
}

// RescheduleBooking 家长在截止时间前将已约时段原子改约至新时段。
func (s *ParentConferenceService) RescheduleBooking(
	ctx context.Context,
	user *auth.AuthUser,
	bookingID string,
	req ParentRescheduleBookingRequest,
) (*repository.ParentConferenceMyBooking, error) {
	bid := strings.TrimSpace(bookingID)
	if user == nil || user.Role != "parent" {
		s.recordForbiddenAudit(ctx, user, "parent_conference.booking_reschedule_denied", "parent_conference_booking", bid)
		return nil, apierror.Forbidden("FORBIDDEN", "Parent account required")
	}
	if bid == "" {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "bookingId is required")
	}
	var notePtr *string
	if req.Note != nil {
		clean := strings.TrimSpace(*req.Note)
		if len([]rune(clean)) > 300 {
			return nil, apierror.BadRequest("VALIDATION_ERROR", "note must be at most 300 characters")
		}
		notePtr = &clean
	}
	newSlotID := strings.TrimSpace(req.NewSlotID)
	booking, err := s.conferenceStore().RescheduleBookingAtomic(ctx, user.SchoolID, bid, newSlotID, user.ID, notePtr, s.now())
	if err != nil {
		return nil, err
	}
	if booking != nil {
		s.recordAudit(ctx, user, "parent_conference.booking.reschedule", "parent_conference_booking", bid, nil, map[string]any{
			"eventId":   booking.EventID,
			"newSlotId": booking.SlotID,
			"studentId": booking.StudentID,
			"status":    booking.Status,
			"startTime": booking.StartTime,
			"endTime":   booking.EndTime,
		})
	}
	return booking, nil
}

// CancelBooking 家长在截止时间前取消已预约时段。
func (s *ParentConferenceService) CancelBooking(ctx context.Context, user *auth.AuthUser, bookingID string) error {
	bid := strings.TrimSpace(bookingID)
	if user == nil || user.Role != "parent" {
		s.recordForbiddenAudit(ctx, user, "parent_conference.booking_cancel_denied", "parent_conference_booking", bid)
		return apierror.Forbidden("FORBIDDEN", "Parent account required")
	}
	if bid == "" {
		return apierror.BadRequest("VALIDATION_ERROR", "bookingId is required")
	}
	if err := s.conferenceStore().CancelBookingAtomic(ctx, user.SchoolID, bid, user.ID, s.now()); err != nil {
		return err
	}
	s.recordAudit(ctx, user, "parent_conference.booking.cancel", "parent_conference_booking", bid, nil, map[string]any{
		"bookingId": bid,
		"status":    "cancelled",
	})
	return nil
}

// ==================== 会前自动提醒后台调度 ====================

// buildConferencePublishedNotifications 构建家长会发布开放预约时的家长站内通知（按关联子女绑定）。
func buildConferencePublishedNotifications(
	schoolID string,
	ev *repository.ParentConferenceEvent,
	slotCount int,
	pairs []repository.ClassLinkedParentStudent,
) []repository.NotificationInput {
	entityID := ev.ID
	notifs := make([]repository.NotificationInput, 0, len(pairs))
	for _, pair := range pairs {
		studentID := pair.StudentUserID
		notifs = append(notifs, repository.NotificationInput{
			SchoolID:       schoolID,
			UserID:         pair.ParentUserID,
			Role:           "parent",
			Category:       "conference",
			Severity:       "info",
			Title:          "家长会预约开放：" + ev.Title,
			TitleEn:        "Conference Booking Open: " + ev.Title,
			Body:           fmt.Sprintf("%s %s-%s 开放 %d 个面谈时段，请前往家校沟通 · 家长会预约页自助选档。", ev.EventDate, ev.StartTime, ev.EndTime, slotCount),
			BodyEn:         fmt.Sprintf("%d time slots are open on %s (%s-%s). Please book your preferred slot.", slotCount, ev.EventDate, ev.StartTime, ev.EndTime),
			TargetView:     "messages",
			TargetEntityID: &entityID,
			ChildStudentID: &studentID,
		})
	}
	return notifs
}

// buildConferenceSlotCancelledNotifications 构建教师取消面谈时段后发给受影响家长的改约通知。
func buildConferenceSlotCancelledNotifications(
	schoolID string,
	ev *repository.ParentConferenceEvent,
	affected []repository.CancelledSlotBookingRecord,
	cleanReason string,
) []repository.NotificationInput {
	entityID := ev.ID
	notifs := make([]repository.NotificationInput, 0, len(affected))
	for _, rec := range affected {
		studentID := rec.StudentUserID
		reasonSuffix := ""
		reasonSuffixEn := ""
		if cleanReason != "" {
			reasonSuffix = "（原因：" + cleanReason + "）"
			reasonSuffixEn = " (" + cleanReason + ")"
		}
		notifs = append(notifs, repository.NotificationInput{
			SchoolID:       schoolID,
			UserID:         rec.ParentUserID,
			Role:           "parent",
			Category:       "conference",
			Severity:       "warning",
			Title:          "面谈时段已取消，请重新选档：" + ev.Title,
			TitleEn:        "Conference Slot Cancelled: " + ev.Title,
			Body:           fmt.Sprintf("您预约的 %s %s-%s 时段已被老师取消%s，请尽快前往家校沟通 · 家长会预约页改选其他空档。", ev.EventDate, rec.StartTime, rec.EndTime, reasonSuffix),
			BodyEn:         fmt.Sprintf("Your %s %s-%s slot was cancelled by the teacher%s. Please choose another available slot.", ev.EventDate, rec.StartTime, rec.EndTime, reasonSuffixEn),
			TargetView:     "messages",
			TargetEntityID: &entityID,
			ChildStudentID: &studentID,
		})
	}
	return notifs
}

// buildConferenceUnbookedReminderNotifications 构建未预约家长催约站内通知。
func buildConferenceUnbookedReminderNotifications(
	schoolID string,
	ev *repository.ParentConferenceEvent,
	targetParentIDs []string,
	parentStudentMap map[string]string,
) []repository.NotificationInput {
	entityID := ev.ID
	notifs := make([]repository.NotificationInput, 0, len(targetParentIDs))
	for _, pid := range targetParentIDs {
		stuID := parentStudentMap[pid]
		notifs = append(notifs, repository.NotificationInput{
			SchoolID:       schoolID,
			UserID:         pid,
			Role:           "parent",
			Category:       "conference",
			Severity:       "info",
			Title:          "家长会预约提醒：" + ev.Title,
			TitleEn:        "Conference Booking Reminder: " + ev.Title,
			Body:           fmt.Sprintf("您尚未为孩子预约 %s（%s-%s）面谈时段，请尽快前往家校沟通 · 家长会预约页选档。", ev.EventDate, ev.StartTime, ev.EndTime),
			BodyEn:         fmt.Sprintf("Please book your conference slot for %s (%s-%s).", ev.EventDate, ev.StartTime, ev.EndTime),
			TargetView:     "messages",
			TargetEntityID: &entityID,
			ChildStudentID: &stuID,
		})
	}
	return notifs
}

// BuildPreMeetingNotifications 为认领到的临近预约构建家长端与教师端双语站内提醒。
func BuildPreMeetingNotifications(reminders []repository.UpcomingConferenceReminder) []repository.NotificationInput {
	notifs := make([]repository.NotificationInput, 0, len(reminders)*2)
	for _, rec := range reminders {
		entityID := rec.EventID
		studentID := rec.StudentUserID
		locInfo := ""
		locInfoEn := ""
		if strings.TrimSpace(rec.Location) != "" {
			locInfo = " · 地点：" + rec.Location
			locInfoEn = " · Location: " + rec.Location
		}
		// 1. 家长提醒
		notifs = append(notifs, repository.NotificationInput{
			SchoolID:       rec.SchoolID,
			UserID:         rec.ParentUserID,
			Role:           "parent",
			Category:       "conference",
			Severity:       "info",
			Title:          "面谈即将开始：" + rec.EventTitle,
			TitleEn:        "Upcoming Conference: " + rec.EventTitle,
			Body:           fmt.Sprintf("您与%s老师的家长会将于 %s %s-%s 开始%s，请前往家校沟通 · 家长会预约页查看详情并提前做好准备。", rec.TeacherName, rec.EventDate, rec.StartTime, rec.EndTime, locInfo),
			BodyEn:         fmt.Sprintf("Your conference with %s starts on %s at %s-%s%s.", rec.TeacherName, rec.EventDate, rec.StartTime, rec.EndTime, locInfoEn),
			TargetView:     "messages",
			TargetEntityID: &entityID,
			ChildStudentID: &studentID,
		})
		// 2. 教师提醒
		if strings.TrimSpace(rec.TeacherUserID) != "" {
			notifs = append(notifs, repository.NotificationInput{
				SchoolID:       rec.SchoolID,
				UserID:         rec.TeacherUserID,
				Role:           "teacher",
				Category:       "announcement",
				Severity:       "info",
				Title:          "面谈会前提醒：" + rec.EventTitle,
				TitleEn:        "Conference Reminder: " + rec.EventTitle,
				Body:           fmt.Sprintf("您与 %s 家长的面谈将于 %s %s-%s 开始%s。", rec.StudentName, rec.EventDate, rec.StartTime, rec.EndTime, locInfo),
				BodyEn:         fmt.Sprintf("Your conference with %s's parent starts on %s at %s-%s%s.", rec.StudentName, rec.EventDate, rec.StartTime, rec.EndTime, locInfoEn),
				TargetView:     "messages",
				TargetEntityID: &entityID,
				ChildStudentID: &studentID,
			})
		}
	}
	return notifs
}

// RunPreMeetingRemindOnce 执行一次会前自动提醒扫描与幂等派发。
func (s *ParentConferenceService) RunPreMeetingRemindOnce(ctx context.Context) (ConferenceReminderRunResult, error) {
	var res ConferenceReminderRunResult
	if s == nil || s.reminderClaimer == nil {
		return res, nil
	}
	now := s.now()
	claimed, err := s.reminderClaimer.ClaimUpcomingReminders(ctx, now, 100)
	if err != nil {
		return res, err
	}
	if len(claimed) == 0 {
		return res, nil
	}
	res.ClaimedBookings = len(claimed)
	notifs := BuildPreMeetingNotifications(claimed)
	for _, n := range notifs {
		if n.Role == "parent" {
			res.SentParentCount++
		} else if n.Role == "teacher" {
			res.SentTeacherCount++
		}
	}
	if s.dispatchNotifs != nil && len(notifs) > 0 {
		s.dispatchNotifs(ctx, notifs)
	}
	slog.InfoContext(ctx, "parent_conference_pre_meeting_reminders_sent",
		slog.Int("claimed_bookings", res.ClaimedBookings),
		slog.Int("sent_parents", res.SentParentCount),
		slog.Int("sent_teachers", res.SentTeacherCount),
	)
	return res, nil
}

// StartReminderLoop 启动家长会会前自动提醒后台轮询协程，并绑定 ctx 实现优雅停机。
func (s *ParentConferenceService) StartReminderLoop(ctx context.Context, interval time.Duration) {
	if s == nil || s.reminderClaimer == nil {
		return
	}
	if s.repo != nil && s.repo.Pool() == nil && s.reminderClaimer == s.repo {
		return
	}
	if interval <= 0 {
		interval = defaultConferenceRemindInterval
	}
	s.bgWg.Add(1)
	observability.SafeGo(ctx, "parent_conference_reminder_loop", observability.ErrorRecorderFunc(func(errCtx context.Context, rec observability.ServerErrorRecord) {
		if r := s.getErrorRecorder(); r != nil {
			r.RecordBackendError(errCtx, rec)
		}
	}), func() {
		defer s.bgWg.Done()
		ticker := time.NewTicker(interval)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				runCtx, cancel := context.WithTimeout(ctx, defaultConferenceRemindBudget)
				if _, err := s.RunPreMeetingRemindOnce(runCtx); err != nil && ctx.Err() == nil {
					slog.WarnContext(ctx, "parent_conference_reminder_tick_failed", slog.String("error", err.Error()))
				}
				cancel()
			}
		}
	})
}

// Shutdown 等待会前自动提醒后台协程优雅退出。
func (s *ParentConferenceService) Shutdown(ctx context.Context) error {
	if s == nil {
		return nil
	}
	done := make(chan struct{})
	go func() {
		s.bgWg.Wait()
		close(done)
	}()
	select {
	case <-done:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}
