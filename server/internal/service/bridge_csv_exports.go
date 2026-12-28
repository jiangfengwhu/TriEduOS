package service

import (
	"bytes"
	"context"
	"encoding/csv"
	"fmt"
	"strings"

	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

func sanitizeExportFilename(raw, fallback string) string {
	safe := strings.NewReplacer("/", "_", "\\", "_", "\"", "", "\r", "", "\n", "").Replace(strings.TrimSpace(raw))
	if safe == "" {
		return fallback
	}
	return safe
}

func attendanceStatusLabelZh(status string) string {
	switch strings.ToLower(strings.TrimSpace(status)) {
	case "present":
		return "出勤"
	case "late":
		return "迟到"
	case "absent":
		return "缺勤"
	case "excused":
		return "请假"
	default:
		return status
	}
}

func dayOfWeekLabelZh(day string) string {
	switch strings.ToLower(strings.TrimSpace(day)) {
	case "monday", "mon", "1":
		return "星期一"
	case "tuesday", "tue", "2":
		return "星期二"
	case "wednesday", "wed", "3":
		return "星期三"
	case "thursday", "thu", "4":
		return "星期四"
	case "friday", "fri", "5":
		return "星期五"
	case "saturday", "sat", "6":
		return "星期六"
	case "sunday", "sun", "7", "0":
		return "星期日"
	default:
		return day
	}
}

// SetAuditService attaches an optional AuditService to AttendanceService.
func (s *AttendanceService) SetAuditService(auditSvc *AuditService) {
	if s == nil {
		return
	}
	s.auditSvc = auditSvc
}

// SetAuditService attaches an optional AuditService to CommunicationService.
func (s *CommunicationService) SetAuditService(auditSvc *AuditService) {
	if s == nil {
		return
	}
	s.auditSvc = auditSvc
}

// BuildAttendanceCSV renders a UTF-8 BOM CSV with formula-injection protection for class attendance records.
func BuildAttendanceCSV(records []repository.AttendanceItem) ([]byte, error) {
	var buf bytes.Buffer
	buf.Write([]byte{0xEF, 0xBB, 0xBF})

	w := csv.NewWriter(&buf)
	header := []string{"日期", "学生姓名", "节次", "出勤状态", "备注"}
	if err := w.Write(header); err != nil {
		return nil, err
	}
	for _, r := range records {
		note := strings.TrimSpace(r.NoteZh)
		if note == "" {
			note = strings.TrimSpace(r.NoteEn)
		}
		period := strings.TrimSpace(r.PeriodLabel)
		if period == "" {
			period = "全天"
		}
		row := []string{
			SanitizeCSVCell(r.RecordDate),
			SanitizeCSVCell(r.StudentName),
			SanitizeCSVCell(period),
			SanitizeCSVCell(attendanceStatusLabelZh(r.Status)),
			SanitizeCSVCell(note),
		}
		if err := w.Write(row); err != nil {
			return nil, err
		}
	}
	w.Flush()
	if err := w.Error(); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

// ExportClassAttendanceCSV exports class attendance records as UTF-8 BOM CSV and writes an audit log entry.
func (s *AttendanceService) ExportClassAttendanceCSV(
	ctx context.Context,
	user *auth.AuthUser,
	classID string,
	opts AttendanceQueryOptions,
) (string, []byte, error) {
	if user == nil || (user.Role != "teacher" && user.Role != "admin") {
		return "", nil, apierror.Forbidden("FORBIDDEN", "Only teachers and administrators can export attendance")
	}
	opts.Limit = 2000
	opts.Offset = 0
	res, err := s.GetClassAttendance(ctx, user, classID, opts)
	if err != nil {
		return "", nil, err
	}

	data, err := BuildAttendanceCSV(res.Records)
	if err != nil {
		return "", nil, err
	}

	clsName := classID
	if s.classRepo != nil {
		if cls, clsErr := s.classRepo.GetClassSummaryByID(ctx, classID); clsErr == nil && cls != nil && strings.TrimSpace(cls.ClassName) != "" {
			clsName = cls.ClassName
		}
	}

	if s.auditSvc != nil {
		if err := s.auditSvc.Record(ctx, AuditRecordInput{
			SchoolID:     user.SchoolID,
			ActorID:      user.ID,
			ActorRole:    user.Role,
			Action:       "attendance.exported",
			ResourceType: "attendance",
			ResourceID:   classID,
			AfterSnapshot: map[string]any{
				"classId":     classID,
				"recordCount": len(res.Records),
				"date":        opts.Date,
				"fromDate":    opts.FromDate,
				"toDate":      opts.ToDate,
				"format":      "csv",
			},
		}); err != nil {
			return "", nil, err
		}
	}

	filename := fmt.Sprintf("%s-考勤明细.csv", sanitizeExportFilename(clsName, classID))
	return filename, data, nil
}

// BuildTimetableCSV renders a UTF-8 BOM CSV with formula-injection protection for class timetable slots.
func BuildTimetableCSV(slots []repository.TimetableSlot) ([]byte, error) {
	var buf bytes.Buffer
	buf.Write([]byte{0xEF, 0xBB, 0xBF})

	w := csv.NewWriter(&buf)
	header := []string{"星期", "节次", "开始时间", "结束时间", "科目", "任课教师", "教室", "备注"}
	if err := w.Write(header); err != nil {
		return nil, err
	}
	for _, sl := range slots {
		row := []string{
			SanitizeCSVCell(dayOfWeekLabelZh(sl.DayOfWeek)),
			SanitizeCSVCell(sl.PeriodLabel),
			SanitizeCSVCell(sl.StartTime),
			SanitizeCSVCell(sl.EndTime),
			SanitizeCSVCell(sl.Subject),
			SanitizeCSVCell(sl.TeacherName),
			SanitizeCSVCell(sl.Room),
			SanitizeCSVCell(sl.Note),
		}
		if err := w.Write(row); err != nil {
			return nil, err
		}
	}
	w.Flush()
	if err := w.Error(); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

// ExportClassTimetableCSV exports a class weekly timetable as UTF-8 BOM CSV and writes an audit log entry.
func (s *TimetableService) ExportClassTimetableCSV(
	ctx context.Context,
	user *auth.AuthUser,
	classID string,
) (string, []byte, error) {
	if user == nil || (user.Role != "teacher" && user.Role != "admin") {
		return "", nil, apierror.Forbidden("FORBIDDEN", "Only teachers and administrators can export timetables")
	}
	if s.classRepo != nil {
		owns, err := s.classRepo.IsTeacherOfClass(ctx, user, classID)
		if err != nil {
			return "", nil, err
		}
		if !owns {
			return "", nil, apierror.Forbidden("FORBIDDEN", "You do not manage this class")
		}
	}
	slots, err := s.ListClassTimetable(ctx, user, classID)
	if err != nil {
		return "", nil, err
	}

	data, err := BuildTimetableCSV(slots)
	if err != nil {
		return "", nil, err
	}

	clsName := classID
	if s.classRepo != nil {
		if cls, clsErr := s.classRepo.GetClassSummaryByID(ctx, classID); clsErr == nil && cls != nil && strings.TrimSpace(cls.ClassName) != "" {
			clsName = cls.ClassName
		}
	}

	if s.auditSvc != nil {
		if err := s.auditSvc.Record(ctx, AuditRecordInput{
			SchoolID:     user.SchoolID,
			ActorID:      user.ID,
			ActorRole:    user.Role,
			Action:       "timetable.exported",
			ResourceType: "timetable",
			ResourceID:   classID,
			AfterSnapshot: map[string]any{
				"classId":   classID,
				"slotCount": len(slots),
				"format":    "csv",
			},
		}); err != nil {
			return "", nil, err
		}
	}

	filename := fmt.Sprintf("%s-班级课表.csv", sanitizeExportFilename(clsName, classID))
	return filename, data, nil
}

// BuildAnnouncementReceiptsCSV renders a UTF-8 BOM CSV aggregating in-app and WeChat share-link receipts.
func BuildAnnouncementReceiptsCSV(receipts repository.AnnouncementReceiptsResponse) ([]byte, error) {
	var buf bytes.Buffer
	buf.Write([]byte{0xEF, 0xBB, 0xBF})

	w := csv.NewWriter(&buf)
	header := []string{"家长/回执人", "学生姓名", "回执状态", "回执来源", "确认时间", "备注"}
	if err := w.Write(header); err != nil {
		return nil, err
	}

	for _, item := range receipts.Acknowledged {
		ackAt := ""
		if item.AcknowledgedAt != nil {
			ackAt = *item.AcknowledgedAt
		}
		row := []string{
			SanitizeCSVCell(item.ParentName),
			SanitizeCSVCell(strings.Join(item.StudentNames, "、")),
			"已确认",
			"站内已读",
			SanitizeCSVCell(ackAt),
			"",
		}
		if err := w.Write(row); err != nil {
			return nil, err
		}
	}

	for _, pr := range receipts.PublicReceipts {
		row := []string{
			SanitizeCSVCell(pr.StudentName + "家长"),
			SanitizeCSVCell(pr.StudentName),
			"已确认",
			"微信链接回执",
			SanitizeCSVCell(pr.ConfirmedAt),
			SanitizeCSVCell(pr.SignerNote),
		}
		if err := w.Write(row); err != nil {
			return nil, err
		}
	}

	for _, item := range receipts.Unacknowledged {
		row := []string{
			SanitizeCSVCell(item.ParentName),
			SanitizeCSVCell(strings.Join(item.StudentNames, "、")),
			"未确认",
			"待回执",
			"",
			"",
		}
		if err := w.Write(row); err != nil {
			return nil, err
		}
	}

	w.Flush()
	if err := w.Error(); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

// ExportAnnouncementReceiptsCSV exports aggregated in-app and public share-link announcement receipts as UTF-8 BOM CSV.
func (s *CommunicationService) ExportAnnouncementReceiptsCSV(
	ctx context.Context,
	user *auth.AuthUser,
	annID string,
) (string, []byte, error) {
	rec, err := s.ensureCanManageAnnouncement(ctx, user, annID)
	if err != nil {
		return "", nil, err
	}
	receipts, err := s.repo.GetAnnouncementReceipts(ctx, rec)
	if err != nil {
		return "", nil, err
	}
	data, err := BuildAnnouncementReceiptsCSV(receipts)
	if err != nil {
		return "", nil, err
	}

	if s.auditSvc != nil {
		if err := s.auditSvc.Record(ctx, AuditRecordInput{
			SchoolID:     user.SchoolID,
			ActorID:      user.ID,
			ActorRole:    user.Role,
			Action:       "announcement_receipts.exported",
			ResourceType: "announcement",
			ResourceID:   annID,
			AfterSnapshot: map[string]any{
				"announcementId":     annID,
				"acknowledgedCount":  receipts.AcknowledgedCount,
				"publicReceiptCount": receipts.PublicReceiptCount,
				"unacknowledgedCnt":  receipts.UnacknowledgedCnt,
				"format":             "csv",
			},
		}); err != nil {
			return "", nil, err
		}
	}

	filename := fmt.Sprintf("%s-公告回执.csv", sanitizeExportFilename(rec.TitleZh, annID))
	return filename, data, nil
}
