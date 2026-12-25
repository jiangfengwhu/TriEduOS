package service

import (
	"context"
	"fmt"
	"regexp"
	"strings"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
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
)

// AttendanceService handles class attendance queries/bulk upserts, teacher leave reviews
// (with automatic attendance excused sync), and parent leave requests.
type AttendanceService struct {
	attRepo   *repository.AttendanceRepository
	classRepo *repository.ClassRepository
	authRepo  *repository.AuthRepository
	now       func() time.Time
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

type AttendanceQueryOptions struct {
	Date     string
	FromDate string
	ToDate   string
	Limit    int
	Offset   int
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
	if err := s.ensureTeacherOwnsClass(ctx, user, classID); err != nil {
		return nil, err
	}
	students, err := s.classRepo.ListClassStudents(ctx, classID)
	if err != nil {
		return nil, err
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
	offset := opts.Offset
	if offset < 0 {
		offset = 0
	}

	records, err := s.attRepo.ListAttendanceRecords(ctx, classID, opts.Date, fromDate, toDate, limit, offset)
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
	if err := s.ensureTeacherOwnsClass(ctx, user, classID); err != nil {
		return nil, err
	}
	if !isoDateRegex.MatchString(recordDate) {
		return nil, apierror.BadRequest("INVALID_DATE", "recordDate must be in YYYY-MM-DD format")
	}
	if len(entries) == 0 {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "records must be a non-empty array")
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
			ID:            auth.NewID("att", 10),
			StudentUserID: entry.StudentUserID,
			Status:        entry.Status,
			NoteZh:        noteZh,
			NoteEn:        noteEn,
		})
	}

	if err := s.attRepo.BulkUpsertAttendance(ctx, classID, user.ID, recordDate, upsertRows); err != nil {
		return nil, err
	}

	notifiedParentsCount := 0
	now := s.now()
	if notifyGuardiansOnAnomaly {
		className, _ := s.attRepo.GetClassName(ctx, classID)
		for _, entry := range entries {
			if entry.Status != "absent" && entry.Status != "late" {
				continue
			}
			student := enrolledByID[entry.StudentUserID]
			parentIDs, _ := s.attRepo.ListLinkedParentIDs(ctx, entry.StudentUserID)
			statusLabelZh, statusLabelEn := "迟到", "Late"
			if entry.Status == "absent" {
				statusLabelZh, statusLabelEn = "缺勤", "Absent"
			}
			noteSuffix := ""
			if trimmed := strings.TrimSpace(entry.NoteZh); trimmed != "" {
				noteSuffix = fmt.Sprintf("（备注：%s）", trimmed)
			}
			for _, pid := range parentIDs {
				if err := s.attRepo.InsertHomeSchoolMessage(
					ctx,
					user.SchoolID,
					classID,
					user.ID,
					pid,
					entry.StudentUserID,
					fmt.Sprintf("考勤提醒 / Attendance Alert (%s)", recordDate),
					fmt.Sprintf("%s 于 %s 在 %s 考勤记录为「%s / %s」%s。如有特殊情况请及时联系班主任。",
						student.DisplayName, recordDate, className, statusLabelZh, statusLabelEn, noteSuffix),
					now,
				); err == nil {
					notifiedParentsCount++
				}
			}
		}
	}

	// Non-blocking notification dispatch for absent / late students and their linked parents
	var notifs []repository.NotificationInput
	for _, entry := range entries {
		if entry.Status != "absent" && entry.Status != "late" {
			continue
		}
		stu := enrolledByID[entry.StudentUserID]
		label := "迟到"
		stuSev, parentSev := "info", "warning"
		if entry.Status == "absent" {
			label = "缺勤"
			stuSev, parentSev = "warning", "urgent"
		}
		bodyText := strings.TrimSpace(entry.NoteZh)
		if bodyText == "" {
			bodyText = fmt.Sprintf("%s 考勤记录为%s。", recordDate, label)
		}
		cid := classID
		notifs = append(notifs, repository.NotificationInput{
			SchoolID:       user.SchoolID,
			UserID:         entry.StudentUserID,
			Role:           "student",
			Category:       "attendance",
			Severity:       stuSev,
			Title:          fmt.Sprintf("考勤异常提醒（%s）：%s", recordDate, label),
			Body:           bodyText,
			TargetView:     "overview",
			TargetEntityID: &cid,
		})

		parentIDs, _ := s.attRepo.ListLinkedParentIDs(ctx, entry.StudentUserID)
		notePart := ""
		if trimmed := strings.TrimSpace(entry.NoteZh); trimmed != "" {
			notePart = "：" + trimmed
		}
		sid := entry.StudentUserID
		for _, pid := range parentIDs {
			notifs = append(notifs, repository.NotificationInput{
				SchoolID:       user.SchoolID,
				UserID:         pid,
				Role:           "parent",
				Category:       "attendance",
				Severity:       parentSev,
				Title:          fmt.Sprintf("孩子考勤异常：%s（%s）", stu.DisplayName, label),
				Body:           fmt.Sprintf("%s 考勤标记为「%s」%s。", recordDate, label, notePart),
				TargetView:     "attendance",
				TargetEntityID: &cid,
				ChildStudentID: &sid,
			})
		}
	}
	repository.DispatchNotifications(ctx, s.attRepo.Pool(), notifs)

	res, err := s.GetClassAttendance(ctx, user, classID, AttendanceQueryOptions{Date: recordDate})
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
	if input.Decision == "approved" {
		syncDates = enumerateISODateRange(existing.StartDate, existing.EndDate)
	}

	now := s.now()
	syncedDays, overwrittenDays, err := s.attRepo.ReviewLeaveRequestTx(ctx, existing, user, input.Decision, reviewNote, syncDates, now)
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
	sev := "warning"
	if updated.Status == "approved" {
		statusZh = "已批准"
		sev = "info"
	}
	noteSuffix := ""
	if updated.ReviewNote != "" {
		noteSuffix = fmt.Sprintf("（%s）", updated.ReviewNote)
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
			Body:           fmt.Sprintf("%s 至 %s 请假申请%s%s。", updated.StartDate, updated.EndDate, statusZh, noteSuffix),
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
	if !isoDateRegex.MatchString(input.StartDate) || !isoDateRegex.MatchString(input.EndDate) {
		return nil, apierror.BadRequest("INVALID_DATE", "startDate and endDate must be YYYY-MM-DD")
	}
	startTime, err1 := time.Parse("2006-01-02", input.StartDate)
	endTime, err2 := time.Parse("2006-01-02", input.EndDate)
	if err1 != nil || err2 != nil || startTime.After(endTime) {
		return nil, apierror.BadRequest("INVALID_DATE_RANGE", "startDate must be on or before endDate")
	}
	daySpan := int(endTime.Sub(startTime).Hours()/24) + 1
	if daySpan > 30 {
		return nil, apierror.BadRequest("INVALID_DATE_RANGE", "A single leave request cannot exceed 30 days")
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
			expectedPrefix := "schools/" + parent.SchoolID + "/leave-attachments/"
			if !strings.HasPrefix(trimmed, expectedPrefix) || strings.Contains(trimmed, "..") {
				return nil, apierror.BadRequest("VALIDATION_ERROR", "Invalid leave attachment key")
			}
			attachmentKey = &trimmed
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

	// Non-blocking notification to class homeroom / subject teachers
	teacherIDs, _ := s.attRepo.ListClassTeacherIDs(ctx, lr.ClassID)
	if len(teacherIDs) > 0 {
		typeLabel := "事假"
		if lr.LeaveType == "sick" {
			typeLabel = "病假"
		}
		reasonPreview := lr.Reason
		if len([]rune(reasonPreview)) > 100 {
			reasonPreview = string([]rune(reasonPreview)[:100])
		}
		lrID := lr.ID
		notifs := make([]repository.NotificationInput, 0, len(teacherIDs))
		for _, tid := range teacherIDs {
			notifs = append(notifs, repository.NotificationInput{
				SchoolID:       parent.SchoolID,
				UserID:         tid,
				Role:           "teacher",
				Category:       "attendance",
				Severity:       "info",
				Title:          fmt.Sprintf("新请假申请：%s", lr.StudentName),
				Body:           fmt.Sprintf("%s 至 %s（%s）：%s", lr.StartDate, lr.EndDate, typeLabel, reasonPreview),
				TargetView:     "attendance",
				TargetEntityID: &lrID,
			})
		}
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
