package service

import (
	"context"
	"fmt"
	"log/slog"
	"regexp"
	"strings"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/storage"
)

var (
	isoDateRegex = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}$`)

	validAttendanceStatuses = map[string]struct{}{
		"present": {},
		"late":    {},
		"absent":  {},
		"excused": {},
	}

	validLeaveStatuses = map[string]struct{}{
		"pending":   {},
		"approved":  {},
		"rejected":  {},
		"cancelled": {},
	}

	validLeaveDurationSlots = map[string]struct{}{
		"full_day":  {},
		"morning":   {},
		"afternoon": {},
	}
)

// NormalizeLeaveDurationSlot returns a validated duration slot, defaulting empty to "full_day".
func NormalizeLeaveDurationSlot(raw string) (string, bool) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "full_day", true
	}
	_, ok := validLeaveDurationSlots[trimmed]
	return trimmed, ok
}

// LeaveRequestsOverlap reports whether two leave requests (YYYY-MM-DD ranges + duration slots)
// conflict with each other.
//   - Disjoint date ranges never overlap.
//   - Overlapping date ranges always conflict if either is "full_day" or spans multiple days,
//     or if both single-day requests share the same half-day slot ("morning" vs "morning").
//   - Opposite half-day slots on the same day ("morning" vs "afternoon") do NOT overlap.
func LeaveRequestsOverlap(startA, endA, slotA, startB, endB, slotB string) bool {
	if startA > endB || startB > endA {
		return false
	}
	if slotA == "" {
		slotA = "full_day"
	}
	if slotB == "" {
		slotB = "full_day"
	}
	if slotA == "full_day" || slotB == "full_day" {
		return true
	}
	// If either spans multiple days, conservatively treat as overlapping on shared dates
	if startA != endA || startB != endB {
		return true
	}
	return slotA == slotB
}

// attendanceTimetableLookup 抽象考勤保存时所需的课表节次与单日调代课查询能力，便于单元测试解耦。
type attendanceTimetableLookup interface {
	FindSlotByID(ctx context.Context, slotID string) (*repository.TimetableSlot, error)
	ListDateOverridesByRange(ctx context.Context, schoolID, classID, fromDate, toDate string) ([]repository.TimetableDateOverride, error)
}

// AttendanceService handles class attendance queries/bulk upserts, teacher leave reviews
// (with automatic attendance excused sync), and parent leave requests.
type AttendanceService struct {
	attRepo          *repository.AttendanceRepository
	classRepo        *repository.ClassRepository
	authRepo         *repository.AuthRepository
	ttRepo           *repository.TimetableRepository
	auditSvc         *AuditService
	attachmentFinder attachmentBindingFinder
	now              func() time.Time
}

func (s *AttendanceService) attachmentBindingFinder() attachmentBindingFinder {
	if s != nil && s.attachmentFinder != nil {
		return s.attachmentFinder
	}
	if s != nil && s.attRepo != nil && s.attRepo.Pool() != nil {
		return repository.NewStorageAuthRepository(s.attRepo.Pool())
	}
	return nil
}

func NewAttendanceService(
	attRepo *repository.AttendanceRepository,
	classRepo *repository.ClassRepository,
	authRepo *repository.AuthRepository,
) *AttendanceService {
	return &AttendanceService{
		attRepo:   attRepo,
		classRepo: classRepo,
		authRepo:  authRepo,
		now:       func() time.Time { return time.Now().UTC() },
	}
}

func (s *AttendanceService) SetTimetableRepository(ttRepo *repository.TimetableRepository) {
	s.ttRepo = ttRepo
}

type AttendanceQueryOptions struct {
	Date            string
	FromDate        string
	ToDate          string
	TimetableSlotID *string
	Limit           int
	Offset          int
}

type ClassAttendanceResponse struct {
	ClassID              string                           `json:"classId"`
	Date                 string                           `json:"date,omitempty"`
	Students             []repository.ClassStudentSummary `json:"students"`
	Records              []repository.AttendanceItem      `json:"records"`
	NotifiedParentsCount *int                             `json:"notifiedParentsCount,omitempty"`
}

type BulkAttendanceEntry struct {
	StudentUserID string `json:"studentUserId"`
	Status        string `json:"status"`
	NoteZh        string `json:"noteZh"`
	NoteEn        string `json:"noteEn"`
}

type ReviewLeaveRequestInput struct {
	Decision   string `json:"decision"`
	ReviewNote string `json:"reviewNote"`
}

type ReviewLeaveRequestResponse struct {
	LeaveRequest           *repository.LeaveRequest `json:"leaveRequest"`
	SyncedAttendanceDays   int                      `json:"syncedAttendanceDays"`
	OverwrittenPresentDays int                      `json:"overwrittenPresentDays"`
}

type CreateLeaveRequestInput struct {
	ClassID        string  `json:"classId"`
	LeaveType      string  `json:"leaveType"`
	DurationSlot   string  `json:"durationSlot"`
	StartDate      string  `json:"startDate"`
	EndDate        string  `json:"endDate"`
	Reason         string  `json:"reason"`
	AttachmentKey  *string `json:"attachmentKey"`
	AttachmentName *string `json:"attachmentName"`
}

func (s *AttendanceService) ensureTeacherOwnsClass(ctx context.Context, user *auth.AuthUser, classID string) error {
	owns, err := s.classRepo.IsTeacherOfClass(ctx, user, classID)
	if err != nil {
		return err
	}
	if !owns {
		return apierror.Forbidden("FORBIDDEN", "You do not manage this class")
	}
	return nil
}

// ensureTeacherCanAccessAttendance 允许原班教师/管理员以及当日有效代课教师读取或提交考勤。
// 当身份为临时当日代课教师（ClassRoleSubstitute）且指定了 targetDate 时，强制校验 targetDate 必须为学校当日且存在有效代课记录。
func (s *AttendanceService) ensureTeacherCanAccessAttendance(ctx context.Context, user *auth.AuthUser, classID, targetDate string) (string, error) {
	role, err := s.classRepo.GetUserClassRole(ctx, user, classID)
	if err != nil {
		return "", err
	}
	if !repository.CanClassRolePerform(role, repository.ClassActionAttendance) {
		return "", apierror.Forbidden("FORBIDDEN", "You do not manage this class")
	}
	if role == repository.ClassRoleSubstitute && strings.TrimSpace(targetDate) != "" {
		today, err := s.classRepo.GetSchoolTodayDate(ctx, user.SchoolID)
		if err != nil {
			return "", err
		}
		if strings.TrimSpace(targetDate) != today {
			return "", apierror.Forbidden("FORBIDDEN", "Substitute teachers can only access attendance on their assigned substitute date")
		}
		hasSub, err := s.classRepo.HasSubstituteOverrideOnDate(ctx, user.SchoolID, user.ID, classID, today)
		if err != nil {
			return "", err
		}
		if !hasSub {
			return "", apierror.Forbidden("FORBIDDEN", "Substitute access has expired or been revoked")
		}
	}
	return role, nil
}

func (s *AttendanceService) ensureParentLinkedToChild(ctx context.Context, parent *auth.AuthUser, studentID string) (*auth.AuthUser, error) {
	linked, err := s.authRepo.IsParentLinkedToStudent(ctx, parent.ID, studentID)
	if err != nil {
		return nil, err
	}
	if !linked {
		return nil, apierror.Forbidden("FORBIDDEN", "You are not linked to this student")
	}
	student, err := s.authRepo.FindUserByID(ctx, studentID)
	if err != nil {
		return nil, err
	}
	if student == nil {
		return nil, apierror.NotFound("STUDENT_NOT_FOUND", "Linked student not found")
	}
	return student, nil
}

func (s *AttendanceService) GetClassAttendance(ctx context.Context, user *auth.AuthUser, classID string, opts AttendanceQueryOptions) (*ClassAttendanceResponse, error) {
	role, err := s.ensureTeacherCanAccessAttendance(ctx, user, classID, opts.Date)
	if err != nil {
		return nil, err
	}
	students, err := s.classRepo.ListClassStudents(ctx, classID)
	if err != nil {
		return nil, err
	}
	if role == repository.ClassRoleSubstitute {
		sanitized := make([]repository.ClassStudentSummary, len(students))
		for i, st := range students {
			sanitized[i] = repository.ClassStudentSummary{
				StudentID:     st.StudentID,
				DisplayName:   st.DisplayName,
				DisplayNameEn: st.DisplayNameEn,
				StudentNo:     st.StudentNo,
				Status:        st.Status,
				EnrolledAt:    st.EnrolledAt,
			}
		}
		students = sanitized
	}

	fromDate := ""
	toDate := ""
	if opts.Date == "" {
		if isoDateRegex.MatchString(opts.FromDate) {
			fromDate = opts.FromDate
		}
		if isoDateRegex.MatchString(opts.ToDate) {
			toDate = opts.ToDate
		}
	}

	limit := opts.Limit
	if limit <= 0 {
		if opts.Date != "" {
			limit = 500
		} else {
			limit = 200
		}
	}
	if limit > 500 {
		limit = 500
	}
	offset := max(opts.Offset, 0)

	records, err := s.attRepo.ListAttendanceRecords(ctx, classID, opts.Date, fromDate, toDate, limit, offset, opts.TimetableSlotID)
	if err != nil {
		return nil, err
	}

	return &ClassAttendanceResponse{
		ClassID:  classID,
		Date:     opts.Date,
		Students: students,
		Records:  records,
	}, nil
}

func (s *AttendanceService) BulkUpsertAttendance(
	ctx context.Context,
	user *auth.AuthUser,
	classID, recordDate string,
	entries []BulkAttendanceEntry,
	notifyGuardiansOnAnomaly bool,
) (*ClassAttendanceResponse, error) {
	return s.BulkUpsertAttendanceForSlot(ctx, user, classID, recordDate, "", "", entries, notifyGuardiansOnAnomaly)
}

// attendanceNotificationCopy 保存异常考勤家校消息与学生/家长双语站内通知文案。
type attendanceNotificationCopy struct {
	HomeSchoolSubject string
	HomeSchoolBody    string
	StudentTitleZh    string
	StudentTitleEn    string
	StudentBodyZh     string
	StudentBodyEn     string
	ParentTitleZh     string
	ParentTitleEn     string
	ParentBodyZh      string
	ParentBodyEn      string
}

// formatAttendanceNotificationCopy 构建包含可选节次标签的双语异常考勤通知文案。
func formatAttendanceNotificationCopy(
	recordDate, periodLabel, status, studentNameZh, studentNameEn, className, noteZh, noteEn string,
) attendanceNotificationCopy {
	labelZh, labelEn := "迟到", "Late"
	if status == "absent" {
		labelZh, labelEn = "缺勤", "Absent"
	}
	trimmedPeriod := strings.TrimSpace(periodLabel)
	trimmedNoteZh := strings.TrimSpace(noteZh)
	trimmedNoteEn := strings.TrimSpace(noteEn)
	if trimmedNoteEn == "" {
		trimmedNoteEn = trimmedNoteZh
	}
	stuNameEn := strings.TrimSpace(studentNameEn)
	if stuNameEn == "" {
		stuNameEn = studentNameZh
	}

	noteSuffixZh := ""
	if trimmedNoteZh != "" {
		noteSuffixZh = fmt.Sprintf("（备注：%s）", trimmedNoteZh)
	}
	notePartZh := ""
	if trimmedNoteZh != "" {
		notePartZh = "：" + trimmedNoteZh
	}
	notePartEn := ""
	if trimmedNoteEn != "" {
		notePartEn = ": " + trimmedNoteEn
	}

	if trimmedPeriod != "" {
		stuBodyZh := fmt.Sprintf("%s %s 考勤记录为%s。", recordDate, trimmedPeriod, labelZh)
		if trimmedNoteZh != "" {
			stuBodyZh = fmt.Sprintf("%s：%s", trimmedPeriod, trimmedNoteZh)
		}
		stuBodyEn := fmt.Sprintf("Attendance on %s (%s) was marked as %s.", recordDate, trimmedPeriod, labelEn)
		if trimmedNoteEn != "" {
			stuBodyEn = fmt.Sprintf("%s: %s", trimmedPeriod, trimmedNoteEn)
		}
		return attendanceNotificationCopy{
			HomeSchoolSubject: fmt.Sprintf("考勤提醒 / Attendance Alert (%s · %s)", recordDate, trimmedPeriod),
			HomeSchoolBody: fmt.Sprintf("%s 于 %s（%s）在 %s 考勤记录为「%s / %s」%s。如有特殊情况请及时联系班主任。",
				studentNameZh, recordDate, trimmedPeriod, className, labelZh, labelEn, noteSuffixZh),
			StudentTitleZh: fmt.Sprintf("考勤异常提醒（%s · %s）：%s", recordDate, trimmedPeriod, labelZh),
			StudentTitleEn: fmt.Sprintf("Attendance Alert (%s · %s): %s", recordDate, trimmedPeriod, labelEn),
			StudentBodyZh:  stuBodyZh,
			StudentBodyEn:  stuBodyEn,
			ParentTitleZh:  fmt.Sprintf("出勤核实提醒：%s（%s · %s）", studentNameZh, trimmedPeriod, labelZh),
			ParentTitleEn:  fmt.Sprintf("Attendance Check-in: %s (%s · %s)", stuNameEn, trimmedPeriod, labelEn),
			ParentBodyZh:   fmt.Sprintf("温馨提醒：%s %s 考勤暂记为「%s」%s。如孩子已请假或有特殊情况，请点击进入考勤页面一键补交请假说明，或联系班主任核实。", recordDate, trimmedPeriod, labelZh, notePartZh),
			ParentBodyEn:   fmt.Sprintf("Gentle check-in: attendance on %s (%s) was noted as %s%s. If your child is on leave or has a special circumstance, tap to submit a leave note or contact the homeroom teacher.", recordDate, trimmedPeriod, labelEn, notePartEn),
		}
	}

	stuBodyZh := trimmedNoteZh
	if stuBodyZh == "" {
		stuBodyZh = fmt.Sprintf("%s 考勤记录为%s。", recordDate, labelZh)
	}
	stuBodyEn := trimmedNoteEn
	if stuBodyEn == "" {
		stuBodyEn = fmt.Sprintf("Attendance on %s was marked as %s.", recordDate, labelEn)
	}
	return attendanceNotificationCopy{
		HomeSchoolSubject: fmt.Sprintf("考勤提醒 / Attendance Alert (%s)", recordDate),
		HomeSchoolBody: fmt.Sprintf("%s 于 %s 在 %s 考勤记录为「%s / %s」%s。如有特殊情况请及时联系班主任。",
			studentNameZh, recordDate, className, labelZh, labelEn, noteSuffixZh),
		StudentTitleZh: fmt.Sprintf("考勤异常提醒（%s）：%s", recordDate, labelZh),
		StudentTitleEn: fmt.Sprintf("Attendance Alert (%s): %s", recordDate, labelEn),
		StudentBodyZh:  stuBodyZh,
		StudentBodyEn:  stuBodyEn,
		ParentTitleZh:  fmt.Sprintf("出勤核实提醒：%s（%s）", studentNameZh, labelZh),
		ParentTitleEn:  fmt.Sprintf("Attendance Check-in: %s (%s)", stuNameEn, labelEn),
		ParentBodyZh:   fmt.Sprintf("温馨提醒：%s 考勤暂记为「%s」%s。如孩子已请假或有特殊情况，请点击进入考勤页面一键补交请假说明，或联系班主任核实。", recordDate, labelZh, notePartZh),
		ParentBodyEn:   fmt.Sprintf("Gentle check-in: attendance on %s was noted as %s%s. If your child is on leave or has a special circumstance, tap to submit a leave note or contact the homeroom teacher.", recordDate, labelEn, notePartEn),
	}
}

// validateAttendanceTimetableSlot 校验非空节次 ID 归属目标班级、匹配当日星期且未被停课覆盖，并返回解析后的节次标签。
func validateAttendanceTimetableSlot(
	ctx context.Context,
	ttRepo attendanceTimetableLookup,
	classID, recordDate, slotID, periodLabel string,
) (string, error) {
	resolvedPeriodLabel := strings.TrimSpace(periodLabel)
	if slotID == "" || ttRepo == nil {
		return resolvedPeriodLabel, nil
	}
	slot, err := ttRepo.FindSlotByID(ctx, slotID)
	if err != nil {
		return "", err
	}
	if slot == nil {
		return "", apierror.BadRequest("INVALID_TIMETABLE_SLOT", "Timetable slot not found")
	}
	if slot.ClassID != classID {
		return "", apierror.BadRequest("INVALID_TIMETABLE_SLOT", "Timetable slot does not belong to this class")
	}
	recordDow, okDate := isoDateToDayOfWeek(recordDate)
	if !okDate {
		return "", apierror.BadRequest("INVALID_DATE", "recordDate must be in YYYY-MM-DD format")
	}
	if slot.DayOfWeek != recordDow {
		return "", apierror.BadRequest(
			"INVALID_TIMETABLE_SLOT",
			fmt.Sprintf("Timetable slot day (%s) does not match recordDate (%s)", slot.DayOfWeek, recordDow),
		)
	}

	// 检查当日是否存在针对该节次的临时调代课或停课覆盖
	var matchedOverride *repository.TimetableDateOverride
	if overrides, ovErr := ttRepo.ListDateOverridesByRange(ctx, "", classID, recordDate, recordDate); ovErr == nil {
		for i := range overrides {
			ov := overrides[i]
			if ov.BaseSlotID != nil && strings.TrimSpace(*ov.BaseSlotID) == slotID {
				matchedOverride = &ov
				break
			}
		}
	}
	if matchedOverride != nil && matchedOverride.OverrideType == "cancelled" {
		return "", apierror.BadRequest("TIMETABLE_SLOT_CANCELLED", "Cannot record attendance for a cancelled timetable slot")
	}

	if resolvedPeriodLabel == "" {
		if matchedOverride != nil {
			if lbl := strings.TrimSpace(matchedOverride.PeriodLabel); lbl != "" {
				resolvedPeriodLabel = lbl
			} else if subj := strings.TrimSpace(matchedOverride.Subject); subj != "" {
				resolvedPeriodLabel = subj
			}
		}
		if resolvedPeriodLabel == "" {
			if strings.TrimSpace(slot.PeriodLabel) != "" {
				resolvedPeriodLabel = strings.TrimSpace(slot.PeriodLabel)
			} else {
				resolvedPeriodLabel = strings.TrimSpace(slot.Subject)
			}
		}
	}
	return resolvedPeriodLabel, nil
}

func (s *AttendanceService) BulkUpsertAttendanceForSlot(
	ctx context.Context,
	user *auth.AuthUser,
	classID, recordDate, timetableSlotID, periodLabel string,
	entries []BulkAttendanceEntry,
	notifyGuardiansOnAnomaly bool,
) (*ClassAttendanceResponse, error) {
	if _, err := s.ensureTeacherCanAccessAttendance(ctx, user, classID, recordDate); err != nil {
		return nil, err
	}
	if !isoDateRegex.MatchString(recordDate) {
		return nil, apierror.BadRequest("INVALID_DATE", "recordDate must be in YYYY-MM-DD format")
	}
	if len(entries) == 0 {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "records must be a non-empty array")
	}

	slotID := strings.TrimSpace(timetableSlotID)
	var ttLookup attendanceTimetableLookup
	if s.ttRepo != nil {
		ttLookup = s.ttRepo
	}
	resolvedPeriodLabel, err := validateAttendanceTimetableSlot(ctx, ttLookup, classID, recordDate, slotID, periodLabel)
	if err != nil {
		return nil, err
	}

	enrolledStudents, err := s.classRepo.ListClassStudents(ctx, classID)
	if err != nil {
		return nil, err
	}
	enrolledByID := make(map[string]repository.ClassStudentSummary, len(enrolledStudents))
	for _, st := range enrolledStudents {
		enrolledByID[st.StudentID] = st
	}

	// All-or-nothing pre-validation before writing
	upsertRows := make([]repository.AttendanceUpsertRow, 0, len(entries))
	for _, entry := range entries {
		if entry.StudentUserID == "" {
			return nil, apierror.BadRequest("STUDENT_NOT_IN_CLASS", fmt.Sprintf("Student %q is not enrolled in this class", entry.StudentUserID))
		}
		if _, ok := enrolledByID[entry.StudentUserID]; !ok {
			return nil, apierror.BadRequest("STUDENT_NOT_IN_CLASS", fmt.Sprintf("Student %q is not enrolled in this class", entry.StudentUserID))
		}
		if _, ok := validAttendanceStatuses[entry.Status]; !ok {
			return nil, apierror.BadRequest("INVALID_STATUS", fmt.Sprintf("Invalid attendance status: %s", entry.Status))
		}
		noteZh := strings.TrimSpace(entry.NoteZh)
		noteEn := strings.TrimSpace(entry.NoteEn)
		if noteEn == "" {
			noteEn = noteZh
		}
		upsertRows = append(upsertRows, repository.AttendanceUpsertRow{
			ID:              auth.NewID("att", 10),
			StudentUserID:   entry.StudentUserID,
			TimetableSlotID: slotID,
			PeriodLabel:     resolvedPeriodLabel,
			Status:          entry.Status,
			NoteZh:          noteZh,
			NoteEn:          noteEn,
		})
	}

	if err := s.attRepo.BulkUpsertAttendance(ctx, classID, user.ID, recordDate, upsertRows); err != nil {
		return nil, err
	}

	// Deduplicate entries by StudentUserID keeping the last entry (matching BulkUpsertAttendance last-write-wins semantics).
	effectiveEntries := make([]BulkAttendanceEntry, 0, len(entries))
	entryIdxByStudent := make(map[string]int, len(entries))
	for _, entry := range entries {
		if idx, exists := entryIdxByStudent[entry.StudentUserID]; exists {
			effectiveEntries[idx] = entry
		} else {
			entryIdxByStudent[entry.StudentUserID] = len(effectiveEntries)
			effectiveEntries = append(effectiveEntries, entry)
		}
	}

	anomalyEntries := make([]BulkAttendanceEntry, 0)
	anomalyStudentIDs := make([]string, 0)
	for _, entry := range effectiveEntries {
		if entry.Status == "absent" || entry.Status == "late" {
			anomalyEntries = append(anomalyEntries, entry)
			anomalyStudentIDs = append(anomalyStudentIDs, entry.StudentUserID)
		}
	}

	var parentsByStudent map[string][]string
	if len(anomalyStudentIDs) > 0 {
		parentsByStudent, _ = s.attRepo.ListLinkedParentIDsByStudents(ctx, anomalyStudentIDs)
	}

	notifiedParentsCount := 0
	now := s.now()
	if notifyGuardiansOnAnomaly && len(anomalyEntries) > 0 {
		className, _ := s.attRepo.GetClassName(ctx, classID)
		msgs := make([]repository.HomeSchoolMessageInsert, 0, len(anomalyEntries))
		for _, entry := range anomalyEntries {
			student := enrolledByID[entry.StudentUserID]
			parentIDs := parentsByStudent[entry.StudentUserID]
			if len(parentIDs) == 0 {
				continue
			}
			msgCopy := formatAttendanceNotificationCopy(
				recordDate,
				resolvedPeriodLabel,
				entry.Status,
				student.DisplayName,
				student.DisplayNameEn,
				className,
				entry.NoteZh,
				entry.NoteEn,
			)
			for _, pid := range parentIDs {
				msgs = append(msgs, repository.HomeSchoolMessageInsert{
					ID:              auth.NewID("msg", 12),
					SchoolID:        user.SchoolID,
					ClassID:         classID,
					SenderUserID:    user.ID,
					RecipientUserID: pid,
					StudentUserID:   entry.StudentUserID,
					Subject:         msgCopy.HomeSchoolSubject,
					Body:            msgCopy.HomeSchoolBody,
					CreatedAt:       now,
				})
			}
		}
		if len(msgs) > 0 {
			if inserted, err := s.attRepo.BulkInsertHomeSchoolMessages(ctx, msgs); err == nil {
				notifiedParentsCount = inserted
			}
		}
	}

	// Non-blocking notification dispatch for absent / late students and their linked parents
	if len(anomalyEntries) > 0 {
		notifs := make([]repository.NotificationInput, 0, len(anomalyEntries)*2)
		for _, entry := range anomalyEntries {
			stu := enrolledByID[entry.StudentUserID]
			stuSev, parentSev := "info", "warning"
			if entry.Status == "absent" {
				// 缺勤面向家长保持 warning 级别，遵守免打扰静默窗口（不穿透为 urgent）
				stuSev, parentSev = "warning", "warning"
			}
			notifCopy := formatAttendanceNotificationCopy(
				recordDate,
				resolvedPeriodLabel,
				entry.Status,
				stu.DisplayName,
				stu.DisplayNameEn,
				"",
				entry.NoteZh,
				entry.NoteEn,
			)
			cid := classID
			notifs = append(notifs, repository.NotificationInput{
				SchoolID:       user.SchoolID,
				UserID:         entry.StudentUserID,
				Role:           "student",
				Category:       "attendance",
				Severity:       stuSev,
				Title:          notifCopy.StudentTitleZh,
				TitleEn:        notifCopy.StudentTitleEn,
				Body:           notifCopy.StudentBodyZh,
				BodyEn:         notifCopy.StudentBodyEn,
				TargetView:     "overview",
				TargetEntityID: &cid,
			})

			parentIDs := parentsByStudent[entry.StudentUserID]
			sid := entry.StudentUserID
			for _, pid := range parentIDs {
				notifs = append(notifs, repository.NotificationInput{
					SchoolID:       user.SchoolID,
					UserID:         pid,
					Role:           "parent",
					Category:       "attendance",
					Severity:       parentSev,
					Title:          notifCopy.ParentTitleZh,
					TitleEn:        notifCopy.ParentTitleEn,
					Body:           notifCopy.ParentBodyZh,
					BodyEn:         notifCopy.ParentBodyEn,
					TargetView:     "attendance",
					TargetEntityID: &cid,
					ChildStudentID: &sid,
				})
			}
		}
		repository.DispatchNotifications(ctx, s.attRepo.Pool(), notifs)
	}

	res, err := s.GetClassAttendance(ctx, user, classID, AttendanceQueryOptions{
		Date:            recordDate,
		TimetableSlotID: &slotID,
	})
	if err != nil {
		return nil, err
	}
	res.NotifiedParentsCount = &notifiedParentsCount
	return res, nil
}

// -------------------- Leave Requests (Teacher Review) --------------------

func (s *AttendanceService) ListClassLeaveRequests(ctx context.Context, user *auth.AuthUser, classID, statusFilter string) ([]repository.LeaveRequest, error) {
	if err := s.ensureTeacherOwnsClass(ctx, user, classID); err != nil {
		return nil, err
	}
	validStatus := ""
	if _, ok := validLeaveStatuses[statusFilter]; ok {
		validStatus = statusFilter
	}
	return s.attRepo.ListClassLeaveRequests(ctx, classID, validStatus)
}

func (s *AttendanceService) ReviewClassLeaveRequest(
	ctx context.Context,
	user *auth.AuthUser,
	classID, requestID string,
	input ReviewLeaveRequestInput,
) (*ReviewLeaveRequestResponse, error) {
	if err := s.ensureTeacherOwnsClass(ctx, user, classID); err != nil {
		return nil, err
	}
	if input.Decision != "approved" && input.Decision != "rejected" {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "decision must be 'approved' or 'rejected'")
	}

	existing, err := s.attRepo.FindClassLeaveRequest(ctx, classID, requestID)
	if err != nil {
		return nil, err
	}
	if existing == nil {
		return nil, apierror.NotFound("NOT_FOUND", "Leave request not found in this class")
	}
	if existing.Status != "pending" {
		return nil, apierror.Conflict("LEAVE_ALREADY_REVIEWED", fmt.Sprintf("Leave request has already been processed (status: %s)", existing.Status))
	}

	reviewNote := strings.TrimSpace(input.ReviewNote)
	if len([]rune(reviewNote)) > 500 {
		reviewNote = string([]rune(reviewNote)[:500])
	}

	var syncDates []string
	var slotsByDate map[string][]repository.LeaveSyncSlot
	if input.Decision == "approved" {
		syncDates = enumerateISODateRange(existing.StartDate, existing.EndDate)
		slotsByDate = s.resolveLeaveSyncSlots(ctx, existing.ClassID, existing.DurationSlot, syncDates)
	}

	now := s.now()
	syncedDays, overwrittenDays, err := s.attRepo.ReviewLeaveRequestTx(ctx, existing, user, input.Decision, reviewNote, syncDates, slotsByDate, now)
	if err != nil {
		return nil, err
	}

	nowISO := repository.FormatISO(now)
	reviewerID := user.ID
	reviewerName := user.DisplayName
	reviewerNameEn := user.DisplayNameEn
	updated := *existing
	updated.Status = input.Decision
	updated.ReviewerID = &reviewerID
	updated.ReviewerName = &reviewerName
	updated.ReviewerNameEn = &reviewerNameEn
	updated.ReviewNote = reviewNote
	updated.ReviewedAt = &nowISO
	updated.UpdatedAt = nowISO

	// Non-blocking notification to parent
	statusZh := "已驳回"
	statusEn := "Rejected"
	sev := "warning"
	if updated.Status == "approved" {
		statusZh = "已批准"
		statusEn = "Approved"
		sev = "info"
	}
	noteSuffix := ""
	noteSuffixEn := ""
	if updated.ReviewNote != "" {
		noteSuffix = fmt.Sprintf("（%s）", updated.ReviewNote)
		noteSuffixEn = fmt.Sprintf(" (%s)", updated.ReviewNote)
	}
	stuNameEn := updated.StudentNameEn
	if strings.TrimSpace(stuNameEn) == "" {
		stuNameEn = updated.StudentName
	}
	lrID := updated.ID
	sid := updated.StudentID
	repository.DispatchNotifications(ctx, s.attRepo.Pool(), []repository.NotificationInput{
		{
			SchoolID:       user.SchoolID,
			UserID:         updated.ParentID,
			Role:           "parent",
			Category:       "attendance",
			Severity:       sev,
			Title:          fmt.Sprintf("请假审批结果：%s %s", updated.StudentName, statusZh),
			TitleEn:        fmt.Sprintf("Leave Request %s: %s", statusEn, stuNameEn),
			Body:           fmt.Sprintf("%s 至 %s 请假申请%s%s。", updated.StartDate, updated.EndDate, statusZh, noteSuffix),
			BodyEn:         fmt.Sprintf("Leave request (%s to %s) was %s%s.", updated.StartDate, updated.EndDate, strings.ToLower(statusEn), noteSuffixEn),
			TargetView:     "attendance",
			TargetEntityID: &lrID,
			ChildStudentID: &sid,
		},
	})

	return &ReviewLeaveRequestResponse{
		LeaveRequest:           &updated,
		SyncedAttendanceDays:   syncedDays,
		OverwrittenPresentDays: overwrittenDays,
	}, nil
}

// -------------------- Leave Requests (Parent) --------------------

func (s *AttendanceService) ListParentLeaveRequests(ctx context.Context, parent *auth.AuthUser, studentID string) ([]repository.LeaveRequest, error) {
	if _, err := s.ensureParentLinkedToChild(ctx, parent, studentID); err != nil {
		return nil, err
	}
	return s.attRepo.ListParentLeaveRequests(ctx, parent.ID, studentID)
}

func (s *AttendanceService) CreateParentLeaveRequest(
	ctx context.Context,
	parent *auth.AuthUser,
	studentID string,
	input CreateLeaveRequestInput,
) (*repository.LeaveRequest, error) {
	student, err := s.ensureParentLinkedToChild(ctx, parent, studentID)
	if err != nil {
		return nil, err
	}

	if input.LeaveType != "sick" && input.LeaveType != "personal" {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "leaveType must be 'sick' or 'personal'")
	}
	durationSlot, okSlot := NormalizeLeaveDurationSlot(input.DurationSlot)
	if !okSlot {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "durationSlot must be 'full_day', 'morning', or 'afternoon'")
	}
	if !isoDateRegex.MatchString(input.StartDate) || !isoDateRegex.MatchString(input.EndDate) {
		return nil, apierror.BadRequest("INVALID_DATE", "startDate and endDate must be YYYY-MM-DD")
	}
	startTime, err1 := time.Parse("2006-01-02", input.StartDate)
	endTime, err2 := time.Parse("2006-01-02", input.EndDate)
	if err1 != nil || err2 != nil || startTime.After(endTime) {
		return nil, apierror.BadRequest("INVALID_DATE_RANGE", "startDate must be on or before endDate")
	}
	if durationSlot != "full_day" && input.StartDate != input.EndDate {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "Half-day leave requests (morning/afternoon) must be for a single day")
	}
	daySpan := int(endTime.Sub(startTime).Hours()/24) + 1
	if daySpan > 30 {
		return nil, apierror.BadRequest("INVALID_DATE_RANGE", "A single leave request cannot exceed 30 days")
	}

	// Check for overlapping pending/approved leave requests for the same student
	existingActive, err := s.attRepo.ListActiveStudentLeaveRequests(ctx, studentID)
	if err != nil {
		return nil, err
	}
	for _, w := range existingActive {
		if LeaveRequestsOverlap(input.StartDate, input.EndDate, durationSlot, w.StartDate, w.EndDate, w.DurationSlot) {
			return nil, apierror.Conflict(
				"LEAVE_OVERLAP",
				fmt.Sprintf("Leave request overlaps with an existing %s leave (%s to %s)", w.Status, w.StartDate, w.EndDate),
			)
		}
	}

	reason := strings.TrimSpace(input.Reason)
	if reason == "" || len([]rune(reason)) > 1000 {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "Leave reason is required and must be at most 1000 characters")
	}

	var attachmentKey *string
	var attachmentName *string
	if input.AttachmentKey != nil {
		trimmed := strings.TrimSpace(*input.AttachmentKey)
		if trimmed != "" {
			validated, err := validateAttachmentKeyForWrite(ctx, trimmed, attachmentWritePolicy{
				User:              parent,
				AllowedCategories: []storage.Category{storage.CategoryLeaveAttachments},
				EntityType:        repository.AttachmentEntityLeaveRequest,
				Finder:            s.attachmentBindingFinder(),
			})
			if err != nil {
				return nil, err
			}
			attachmentKey = &validated
			if input.AttachmentName != nil {
				trimmedName := strings.TrimSpace(*input.AttachmentName)
				if trimmedName != "" {
					attachmentName = &trimmedName
				}
			}
		}
	}

	enrolledClasses, err := s.attRepo.ListStudentEnrolledClasses(ctx, studentID)
	if err != nil {
		return nil, err
	}

	var resolvedClass *repository.StudentEnrolledClass
	reqClassID := strings.TrimSpace(input.ClassID)
	if reqClassID != "" {
		for i := range enrolledClasses {
			if enrolledClasses[i].ClassID == reqClassID {
				resolvedClass = &enrolledClasses[i]
				break
			}
		}
	} else if len(enrolledClasses) > 0 {
		resolvedClass = &enrolledClasses[0]
	}

	if resolvedClass == nil && reqClassID == "" {
		fallback, err := s.attRepo.FindStudentFallbackClass(ctx, studentID)
		if err != nil {
			return nil, err
		}
		resolvedClass = fallback
	}

	if resolvedClass == nil {
		return nil, apierror.BadRequest("STUDENT_NOT_IN_CLASS", "Student is not enrolled in the specified class")
	}

	lr, err := s.attRepo.CreateLeaveRequest(
		ctx,
		auth.NewID("lv", 12),
		student.SchoolID,
		resolvedClass.ClassID,
		studentID,
		parent.ID,
		input.LeaveType,
		durationSlot,
		input.StartDate,
		input.EndDate,
		reason,
		attachmentKey,
		attachmentName,
		s.now(),
	)
	if err != nil {
		return nil, err
	}

	// 非阻塞派发待审批通知给班级全部协作者（班主任、任课教师、助教与存量课程教师）
	teacherIDs, tErr := s.attRepo.ListClassTeacherIDsInSchool(ctx, student.SchoolID, lr.ClassID)
	if tErr != nil {
		slog.Default().LogAttrs(ctx, slog.LevelWarn, "attendance_list_class_teachers_failed",
			slog.String("leave_id", lr.ID),
			slog.String("class_id", lr.ClassID),
			slog.String("error", tErr.Error()),
		)
	} else if len(teacherIDs) > 0 {
		notifs := BuildParentLeaveTeacherNotifications(parent.SchoolID, lr, teacherIDs)
		repository.DispatchNotifications(ctx, s.attRepo.Pool(), notifs)
	}

	return lr, nil
}

func (s *AttendanceService) CancelParentLeaveRequest(ctx context.Context, parent *auth.AuthUser, studentID, requestID string) (*repository.LeaveRequest, error) {
	if _, err := s.ensureParentLinkedToChild(ctx, parent, studentID); err != nil {
		return nil, err
	}

	existing, err := s.attRepo.FindLeaveRequestBasic(ctx, requestID)
	if err != nil {
		return nil, err
	}
	if existing == nil || existing.StudentID != studentID {
		return nil, apierror.NotFound("NOT_FOUND", "Leave request not found")
	}
	if existing.ParentID != parent.ID {
		return nil, apierror.Forbidden("FORBIDDEN", "You can only cancel your own leave requests")
	}
	if existing.Status != "pending" {
		return nil, apierror.Conflict("LEAVE_CANNOT_CANCEL", "Only pending leave requests can be cancelled")
	}

	return s.attRepo.CancelLeaveRequest(ctx, requestID, s.now())
}

// resolveLeaveSyncSlots maps each date in syncDates to the effective timetable slots matching durationSlot
// (split at 12:00 for morning vs afternoon). Dates without matching slots are omitted so ReviewLeaveRequestTx
// falls back to full-day timetable_slot_id = "".
func (s *AttendanceService) resolveLeaveSyncSlots(
	ctx context.Context,
	classID, durationSlot string,
	syncDates []string,
) map[string][]repository.LeaveSyncSlot {
	result := make(map[string][]repository.LeaveSyncSlot)
	if s.ttRepo == nil || len(syncDates) == 0 {
		return result
	}

	baseSlots, err := s.ttRepo.ListClassTimetable(ctx, classID)
	if err != nil {
		return result
	}
	overrides, err := s.ttRepo.ListDateOverridesByRange(ctx, "", classID, syncDates[0], syncDates[len(syncDates)-1])
	if err != nil {
		overrides = nil
	}

	overridesByDate := make(map[string][]repository.TimetableDateOverride)
	for _, ov := range overrides {
		overridesByDate[ov.OverrideDate] = append(overridesByDate[ov.OverrideDate], ov)
	}

	slotMatchesDuration := func(startTime string) bool {
		switch durationSlot {
		case "morning":
			mins := ParseTimeToMinutes(startTime)
			return mins >= 0 && mins < 12*60
		case "afternoon":
			mins := ParseTimeToMinutes(startTime)
			return mins >= 12*60
		default:
			return true
		}
	}

	for _, dateStr := range syncDates {
		dayOfWeek, ok := isoDateToDayOfWeek(dateStr)
		if !ok {
			continue
		}
		dayOverrides := overridesByDate[dateStr]
		overriddenBaseIDs := make(map[string]struct{}, len(dayOverrides))
		for _, ov := range dayOverrides {
			if ov.BaseSlotID != nil && *ov.BaseSlotID != "" {
				overriddenBaseIDs[*ov.BaseSlotID] = struct{}{}
			}
		}

		matched := make([]repository.LeaveSyncSlot, 0)
		for _, bs := range baseSlots {
			if bs.DayOfWeek != dayOfWeek {
				continue
			}
			if _, replaced := overriddenBaseIDs[bs.ID]; replaced {
				continue
			}
			if !slotMatchesDuration(bs.StartTime) {
				continue
			}
			label := strings.TrimSpace(bs.PeriodLabel)
			if label == "" {
				label = strings.TrimSpace(bs.Subject)
			}
			matched = append(matched, repository.LeaveSyncSlot{
				TimetableSlotID: bs.ID,
				PeriodLabel:     label,
			})
		}

		for _, ov := range dayOverrides {
			if ov.OverrideType == "cancelled" {
				continue
			}
			if !slotMatchesDuration(ov.StartTime) {
				continue
			}
			slotID := ov.ID
			if ov.BaseSlotID != nil && *ov.BaseSlotID != "" {
				slotID = *ov.BaseSlotID
			}
			label := strings.TrimSpace(ov.PeriodLabel)
			if label == "" {
				label = strings.TrimSpace(ov.Subject)
			}
			matched = append(matched, repository.LeaveSyncSlot{
				TimetableSlotID: slotID,
				PeriodLabel:     label,
			})
		}

		if len(matched) > 0 {
			result[dateStr] = matched
		}
	}

	return result
}

func enumerateISODateRange(startDate, endDate string) []string {
	start, err1 := time.Parse("2006-01-02", startDate)
	end, err2 := time.Parse("2006-01-02", endDate)
	if err1 != nil || err2 != nil || start.After(end) {
		return nil
	}
	var out []string
	for cursor := start; !cursor.After(end) && len(out) < 35; cursor = cursor.AddDate(0, 0, 1) {
		out = append(out, cursor.Format("2006-01-02"))
	}
	return out
}
