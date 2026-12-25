package service

import (
	"fmt"
	"math"
	"strings"

	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

// NormalizedScoreItem represents a single graded assignment/quiz score with its maxScore.
type NormalizedScoreItem struct {
	Score    *float64
	MaxScore int
}

// ComputeNormalizedAverageScore computes the rounded percentage mean (0-100+) normalized by each
// assignment's maxScore (falling back to 100 when maxScore <= 0).
func ComputeNormalizedAverageScore(items []NormalizedScoreItem) *int {
	avg := ComputeNormalizedAverageScoreFloat(items)
	if avg == nil {
		return nil
	}
	v := int(math.Round(*avg))
	return &v
}

// ComputeNormalizedAverageScoreFloat computes the percentage mean rounded to 1 decimal place.
func ComputeNormalizedAverageScoreFloat(items []NormalizedScoreItem) *float64 {
	var pctSum float64
	graded := 0
	for _, it := range items {
		if it.Score == nil {
			continue
		}
		denom := float64(it.MaxScore)
		if denom <= 0 {
			denom = 100
		}
		pctSum += (*it.Score / denom) * 100.0
		graded++
	}
	if graded == 0 {
		return nil
	}
	avg := math.Round((pctSum/float64(graded))*10) / 10
	return &avg
}

// ParentAttendanceMetrics holds backward-compatible attendance summary fields plus
// explainable auxiliary breakdown fields for low-anxiety parent messaging.
type ParentAttendanceMetrics struct {
	Total          int
	Present        int
	Late           int
	Absent         int
	Excused        int
	Rate           int
	AbsenceCount   int
	ExcusedDays    int
	UnexcusedCount int
	EffectiveTotal int
}

// ComputeParentAttendanceMetrics calculates attendance rate excluding approved excused leaves
// from deductions so approved sick/personal leave never penalizes a student's attendance rate.
func ComputeParentAttendanceMetrics(present, late, absent, excused int) ParentAttendanceMetrics {
	total := present + late + absent + excused
	rate := 100
	if total > 0 {
		rate = int(math.Round(float64(present+excused) / float64(total) * 100.0))
	}
	effectiveTotal := total - excused
	if effectiveTotal < 0 {
		effectiveTotal = 0
	}
	return ParentAttendanceMetrics{
		Total:          total,
		Present:        present,
		Late:           late,
		Absent:         absent,
		Excused:        excused,
		Rate:           rate,
		AbsenceCount:   absent,
		ExcusedDays:    excused,
		UnexcusedCount: absent + late,
		EffectiveTotal: effectiveTotal,
	}
}

// ParentStudentPair maps a parent user to a linked child enrolled in a target class.
type ParentStudentPair struct {
	ParentID  string
	StudentID string
}

// BuildClassAnnouncementParentNotifications creates deduplicated parent notifications for a class
// announcement, always targeting the valid "attendance" view with an explicit ChildStudentID.
func BuildClassAnnouncementParentNotifications(
	schoolID, annID, titleZh, titleEn, snippetZh, snippetEn, severity string,
	pairs []ParentStudentPair,
) []repository.NotificationInput {
	if strings.TrimSpace(titleEn) == "" {
		titleEn = titleZh
	}
	if strings.TrimSpace(snippetEn) == "" {
		snippetEn = snippetZh
	}
	notifs := make([]repository.NotificationInput, 0, len(pairs))
	seen := make(map[string]struct{}, len(pairs))
	for _, p := range pairs {
		if p.ParentID == "" || p.StudentID == "" {
			continue
		}
		if _, exists := seen[p.ParentID]; exists {
			continue
		}
		seen[p.ParentID] = struct{}{}
		annCopy := annID
		sidCopy := p.StudentID
		notifs = append(notifs, repository.NotificationInput{
			SchoolID:       schoolID,
			UserID:         p.ParentID,
			Role:           "parent",
			Category:       "announcement",
			Severity:       severity,
			Title:          "班级公告：" + titleZh,
			TitleEn:        "Class Announcement: " + titleEn,
			Body:           snippetZh,
			BodyEn:         snippetEn,
			TargetView:     "attendance",
			TargetEntityID: &annCopy,
			ChildStudentID: &sidCopy,
		})
	}
	return notifs
}

// BuildParentLeaveTeacherNotifications builds teacher approval notifications for a newly submitted
// parent leave request (used by both REST and Agent create_parent_leave_request flows).
func BuildParentLeaveTeacherNotifications(
	schoolID string,
	lr *repository.LeaveRequest,
	teacherIDs []string,
) []repository.NotificationInput {
	if lr == nil || len(teacherIDs) == 0 {
		return nil
	}
	typeLabel := "事假"
	typeLabelEn := "Personal Leave"
	if lr.LeaveType == "sick" {
		typeLabel = "病假"
		typeLabelEn = "Sick Leave"
	}
	slotLabel := ""
	slotLabelEn := ""
	switch lr.DurationSlot {
	case "morning":
		slotLabel = "·上午"
		slotLabelEn = " (Morning)"
	case "afternoon":
		slotLabel = "·下午"
		slotLabelEn = " (Afternoon)"
	}
	studentNameEn := lr.StudentNameEn
	if strings.TrimSpace(studentNameEn) == "" {
		studentNameEn = lr.StudentName
	}
	reasonPreview := lr.Reason
	if runes := []rune(reasonPreview); len(runes) > 100 {
		reasonPreview = string(runes[:100])
	}
	seen := make(map[string]struct{}, len(teacherIDs))
	notifs := make([]repository.NotificationInput, 0, len(teacherIDs))
	for _, tid := range teacherIDs {
		if tid == "" {
			continue
		}
		if _, dup := seen[tid]; dup {
			continue
		}
		seen[tid] = struct{}{}
		lrID := lr.ID
		notifs = append(notifs, repository.NotificationInput{
			SchoolID:       schoolID,
			UserID:         tid,
			Role:           "teacher",
			Category:       "attendance",
			Severity:       "info",
			Title:          fmt.Sprintf("新请假申请：%s", lr.StudentName),
			TitleEn:        fmt.Sprintf("New Leave Request: %s", studentNameEn),
			Body:           fmt.Sprintf("%s 至 %s（%s%s）：%s", lr.StartDate, lr.EndDate, typeLabel, slotLabel, reasonPreview),
			BodyEn:         fmt.Sprintf("%s to %s (%s%s): %s", lr.StartDate, lr.EndDate, typeLabelEn, slotLabelEn, reasonPreview),
			TargetView:     "classes:attendance",
			TargetEntityID: &lrID,
		})
	}
	return notifs
}
