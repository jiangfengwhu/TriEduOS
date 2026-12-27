package service

import (
	"encoding/json"
	"fmt"
	"math"
	"strings"
	"time"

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
	effectiveTotal := max(total-excused, 0)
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

// ParentWorkspaceMetrics unifies parent overview, dashboard, and weekly report KPIs
// so normalized average score and excused-non-deducting attendance rate always match.
type ParentWorkspaceMetrics struct {
	AverageScore     *int
	AverageScoreInt  int
	Attendance       ParentAttendanceMetrics
	AttendanceRate   int
	AttendanceRateEn string
}

// ComputeParentWorkspaceMetrics computes the canonical parent KPIs using the shared
// percentage-normalized score average and excused-excluded attendance rate.
func ComputeParentWorkspaceMetrics(
	scoreItems []NormalizedScoreItem,
	present, late, absent, excused int,
) ParentWorkspaceMetrics {
	avg := ComputeNormalizedAverageScore(scoreItems)
	avgInt := 0
	if avg != nil {
		avgInt = *avg
	}
	att := ComputeParentAttendanceMetrics(present, late, absent, excused)
	return ParentWorkspaceMetrics{
		AverageScore:     avg,
		AverageScoreInt:  avgInt,
		Attendance:       att,
		AttendanceRate:   att.Rate,
		AttendanceRateEn: fmt.Sprintf("%d%%", att.Rate),
	}
}

// ParentAttendanceWindowCutoffDate returns the inclusive YYYY-MM-DD start date
// for the parent 30-calendar-day attendance window (today and the preceding 29 days).
func ParentAttendanceWindowCutoffDate(now time.Time) string {
	return now.UTC().AddDate(0, 0, -29).Format("2006-01-02")
}

// AssignmentLatePolicyMeta captures parent-visible late submission policy and targeting metadata.
type AssignmentLatePolicyMeta struct {
	LatePolicy        string
	LateWindowMinutes int
	LateDeductPercent int
	LateCutoffAt      *string
	IsTargeted        bool
}

// ComputeAssignmentLatePolicyMeta derives lateCutoffAt (only when latePolicy=="window" and
// lateWindowMinutes > 0) and isTargeted (true when target_student_ids_json specifies a non-empty list).
func ComputeAssignmentLatePolicyMeta(
	dueAt time.Time,
	latePolicy string,
	lateWindowMinutes int,
	lateDeductPercent int,
	targetStudentIDsJSON string,
) AssignmentLatePolicyMeta {
	policy := strings.TrimSpace(latePolicy)
	if policy == "" {
		policy = "allow"
	}
	var cutoff *string
	if policy == "window" && lateWindowMinutes > 0 && !dueAt.IsZero() {
		formatted := repository.FormatISO(dueAt.Add(time.Duration(lateWindowMinutes) * time.Minute))
		cutoff = &formatted
	}
	isTargeted := false
	trimmed := strings.TrimSpace(targetStudentIDsJSON)
	if trimmed != "" && trimmed != "[]" {
		var ids []string
		if json.Unmarshal([]byte(trimmed), &ids) == nil && len(ids) > 0 {
			isTargeted = true
		}
	}
	return AssignmentLatePolicyMeta{
		LatePolicy:        policy,
		LateWindowMinutes: lateWindowMinutes,
		LateDeductPercent: lateDeductPercent,
		LateCutoffAt:      cutoff,
		IsTargeted:        isTargeted,
	}
}

// ParentTimezoneContext 封装家长端请求携带的可选时区与客户端日期上下文。
// 缺失时向后兼容回退至 repository.DefaultSchoolTimezone。
type ParentTimezoneContext struct {
	Timezone   string // IANA 时区名，例如 "America/Los_Angeles"、"Asia/Shanghai"
	ClientDate string // 可选客户端本地日期（YYYY-MM-DD）
	TzOffset   *int   // 可选 JS Date.prototype.getTimezoneOffset() 分钟偏移（UTC - local，如 UTC-8 为 480，UTC+8 为 -480）
}

// ResolveParentTimezoneLocation 按优先级解析家长端目标时区：
// 1. 合法的 IANA Timezone
// 2. 合法的 TzOffset（-840..840 分钟）
// 3. 回退 repository.DefaultSchoolTimezone（Asia/Shanghai）
func ResolveParentTimezoneLocation(tzCtx ParentTimezoneContext) *time.Location {
	if tz := strings.TrimSpace(tzCtx.Timezone); tz != "" {
		if loc, err := time.LoadLocation(tz); err == nil {
			return loc
		}
	}
	if tzCtx.TzOffset != nil && *tzCtx.TzOffset >= -840 && *tzCtx.TzOffset <= 840 {
		return time.FixedZone("CLIENT", -(*tzCtx.TzOffset)*60)
	}
	if loc, err := time.LoadLocation(repository.DefaultSchoolTimezone); err == nil {
		return loc
	}
	return time.FixedZone("CST", 8*3600)
}

// ResolveParentTodayDateKey 返回服务端用于聚合的规范化 todayDateKey（YYYY-MM-DD）及目标时区。
// 若客户端显式提供合法且处于当前 UTC 日期 ±2 天合理窗口内的 clientDate，优先采用以确保与客户端日历日一致。
func ResolveParentTodayDateKey(now time.Time, tzCtx ParentTimezoneContext) (string, *time.Location) {
	loc := ResolveParentTimezoneLocation(tzCtx)
	nowUTC := now.UTC()
	if cd := strings.TrimSpace(tzCtx.ClientDate); len(cd) == 10 {
		if parsed, err := time.Parse("2006-01-02", cd); err == nil {
			utcDay := time.Date(nowUTC.Year(), nowUTC.Month(), nowUTC.Day(), 0, 0, 0, 0, time.UTC)
			diff := parsed.Sub(utcDay)
			if diff < 0 {
				diff = -diff
			}
			if diff <= 48*time.Hour {
				return cd, loc
			}
		}
	}
	return nowUTC.In(loc).Format("2006-01-02"), loc
}

// ResolveParentAttendanceTimelineTimestamp computes a deterministic ISO-8601 timestamp for a
// parent attendance timeline event without hardcoding T08:00:00.000Z.
// When an optional target *time.Location is provided, alignment is performed in that timezone
// so the resulting timestamp always falls on recordDate in the target timezone (eliminating
// cross-day drift across UTC-8 / UTC+0 / UTC+8). When omitted, it defaults to UTC for backward
// compatibility.
// Priority:
//  1. Real created_at when it falls on the same calendar date as recordDate in target loc
//  2. Matched timetable slot start_time (HH:MM) combined with recordDate in target loc
//  3. Midnight of recordDate in target loc when recordDate is valid YYYY-MM-DD
//  4. Real created_at when non-zero
//  5. Fallback recordDate + "T00:00:00.000Z" or current UTC time
func ResolveParentAttendanceTimelineTimestamp(recordDate, slotStartTime string, createdAt time.Time, locs ...*time.Location) string {
	loc := time.UTC
	if len(locs) > 0 && locs[0] != nil {
		loc = locs[0]
	}
	rd := strings.TrimSpace(recordDate)
	if !createdAt.IsZero() && createdAt.In(loc).Format("2006-01-02") == rd {
		return repository.FormatISO(createdAt)
	}
	st := strings.TrimSpace(slotStartTime)
	if len(st) == 5 && st[2] == ':' && rd != "" {
		if parsed, err := time.ParseInLocation("2006-01-02 15:04", rd+" "+st, loc); err == nil {
			return repository.FormatISO(parsed)
		}
		return rd + "T" + st + ":00.000Z"
	}
	if rd != "" {
		if parsedDate, err := time.ParseInLocation("2006-01-02", rd, loc); err == nil {
			return repository.FormatISO(parsedDate)
		}
	}
	if !createdAt.IsZero() {
		return repository.FormatISO(createdAt)
	}
	if rd != "" {
		return rd + "T00:00:00.000Z"
	}
	return repository.FormatISO(time.Now().UTC())
}

// BuildParentAttendanceTimelineText formats bilingual title and detail text for an attendance
// timeline event, appending periodLabel when present and smoothly falling back for full-day rows.
func BuildParentAttendanceTimelineText(
	recordDate, periodLabel, badgeZh, badgeEn, noteZh, noteEn string,
) (titleZh, titleEn, detailZh, detailEn string) {
	pl := strings.TrimSpace(periodLabel)
	if pl != "" {
		titleZh = fmt.Sprintf("考勤记录（%s）：%s", pl, badgeZh)
		titleEn = fmt.Sprintf("Attendance (%s): %s", pl, badgeEn)
	} else {
		titleZh = "考勤记录：" + badgeZh
		titleEn = "Attendance: " + badgeEn
	}
	detailZh = strings.TrimSpace(noteZh)
	if detailZh == "" {
		if pl != "" {
			detailZh = fmt.Sprintf("%s %s 考勤状态：%s", recordDate, pl, badgeZh)
		} else {
			detailZh = fmt.Sprintf("%s 考勤状态：%s", recordDate, badgeZh)
		}
	}
	detailEn = strings.TrimSpace(noteEn)
	if detailEn == "" {
		if pl != "" {
			detailEn = fmt.Sprintf("Attendance on %s (%s): %s", recordDate, pl, badgeEn)
		} else {
			detailEn = fmt.Sprintf("Attendance on %s: %s", recordDate, badgeEn)
		}
	}
	return titleZh, titleEn, detailZh, detailEn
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
