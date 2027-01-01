package service

import (
	"strings"
	"testing"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

//go:fix inline
func floatPtr(v float64) *float64 { return new(v) }

func TestComputeNormalizedAverageScore(t *testing.T) {
	t.Run("normalizes mixed maxScore quizzes and exams into percentage mean", func(t *testing.T) {
		// 18/20 = 90%, 80/100 = 80% => normalized mean = 85% (not raw mean 49)
		avg := ComputeNormalizedAverageScore([]NormalizedScoreItem{
			{Score: new(float64(18)), MaxScore: 20},
			{Score: new(float64(80)), MaxScore: 100},
		})
		if avg == nil || *avg != 85 {
			t.Fatalf("expected normalized average 85, got %v", avg)
		}
	})

	t.Run("handles empty or ungraded items gracefully", func(t *testing.T) {
		avg := ComputeNormalizedAverageScore([]NormalizedScoreItem{
			{Score: nil, MaxScore: 100},
		})
		if avg != nil {
			t.Fatalf("expected nil average for ungraded items, got %v", *avg)
		}
	})

	t.Run("falls back to maxScore 100 when maxScore is non-positive", func(t *testing.T) {
		avg := ComputeNormalizedAverageScoreFloat([]NormalizedScoreItem{
			{Score: new(float64(92)), MaxScore: 0},
			{Score: new(float64(15)), MaxScore: 20},
		})
		// 92% and 75% => 83.5%
		if avg == nil || *avg != 83.5 {
			t.Fatalf("expected 83.5, got %v", avg)
		}
	})
}

func TestComputeParentAttendanceMetrics(t *testing.T) {
	t.Run("approved excused leave does not deduct from attendance rate", func(t *testing.T) {
		m := ComputeParentAttendanceMetrics(2, 0, 0, 1)
		if m.Rate != 100 {
			t.Fatalf("expected 100%% when only present + excused, got %d%%", m.Rate)
		}
		if m.AbsenceCount != 0 || m.ExcusedDays != 1 || m.EffectiveTotal != 2 {
			t.Fatalf("unexpected auxiliary metrics: %+v", m)
		}
	})

	t.Run("unexcused absence still lowers attendance rate objectively", func(t *testing.T) {
		m := ComputeParentAttendanceMetrics(2, 0, 1, 1)
		// (2 + 1) / 4 = 75%
		if m.Rate != 75 {
			t.Fatalf("expected 75%%, got %d%%", m.Rate)
		}
		if m.AbsenceCount != 1 || m.UnexcusedCount != 1 || m.ExcusedDays != 1 {
			t.Fatalf("unexpected auxiliary metrics: %+v", m)
		}
	})

	t.Run("zero records defaults to 100%", func(t *testing.T) {
		m := ComputeParentAttendanceMetrics(0, 0, 0, 0)
		if m.Rate != 100 || m.Total != 0 {
			t.Fatalf("expected 100%% and total=0, got %+v", m)
		}
	})
}

func TestBuildClassAnnouncementParentNotifications(t *testing.T) {
	notifs := BuildClassAnnouncementParentNotifications(
		"sch_demo",
		"ann_1",
		"家长会通知",
		"Parent Meeting Notice",
		"本周五下午召开家长会",
		"Parent meeting this Friday afternoon",
		"warning",
		[]ParentStudentPair{
			{ParentID: "usr_p1", StudentID: "usr_s1"},
			{ParentID: "usr_p1", StudentID: "usr_s2"}, // same parent, two children in same class -> deduplicated
			{ParentID: "usr_p2", StudentID: "usr_s3"},
		},
	)
	if len(notifs) != 2 {
		t.Fatalf("expected 2 deduplicated parent notifications, got %d", len(notifs))
	}
	if notifs[0].TargetView != "messages" {
		t.Fatalf("expected targetView='messages', got %q", notifs[0].TargetView)
	}
	if notifs[0].Category != "announcement" {
		t.Fatalf("expected category='announcement', got %q", notifs[0].Category)
	}
	if notifs[0].TargetEntityID == nil || *notifs[0].TargetEntityID != "ann_1" {
		t.Fatalf("expected targetEntityId='ann_1', got %v", notifs[0].TargetEntityID)
	}
	if notifs[0].TitleEn != "Class Announcement: Parent Meeting Notice" {
		t.Fatalf("expected English title, got %q", notifs[0].TitleEn)
	}
	if notifs[0].ChildStudentID == nil || *notifs[0].ChildStudentID != "usr_s1" {
		t.Fatalf("expected childStudentId='usr_s1', got %v", notifs[0].ChildStudentID)
	}
	if notifs[1].UserID != "usr_p2" || notifs[1].TargetView != "messages" || notifs[1].TargetEntityID == nil || *notifs[1].TargetEntityID != "ann_1" || notifs[1].ChildStudentID == nil || *notifs[1].ChildStudentID != "usr_s3" {
		t.Fatalf("unexpected second notification: %+v", notifs[1])
	}
}

func TestBuildParentLeaveTeacherNotifications(t *testing.T) {
	lr := &repository.LeaveRequest{
		ID:            "lv_123",
		ClassID:       "cls_8a",
		StudentID:     "usr_s1",
		StudentName:   "张宇涵",
		StudentNameEn: "Yuhan Zhang",
		LeaveType:     "sick",
		DurationSlot:  "morning",
		StartDate:     "2026-12-25",
		EndDate:       "2026-12-25",
		Reason:        "发烧在家休息",
	}
	notifs := BuildParentLeaveTeacherNotifications("sch_demo", lr, []string{"usr_t1", "usr_t2", "usr_t1"})
	if len(notifs) != 2 {
		t.Fatalf("expected 2 deduplicated teacher notifications, got %d", len(notifs))
	}
	for _, n := range notifs {
		if n.Role != "teacher" || n.Category != "attendance" || n.TargetView != "classes:attendance" {
			t.Fatalf("unexpected teacher notification metadata: %+v", n)
		}
		if n.TitleEn != "New Leave Request: Yuhan Zhang" {
			t.Fatalf("expected bilingual TitleEn, got %q", n.TitleEn)
		}
		if n.TargetEntityID == nil || *n.TargetEntityID != "lv_123" {
			t.Fatalf("expected targetEntityId='lv_123', got %v", n.TargetEntityID)
		}
	}
}

func TestComputeParentWorkspaceMetrics_NormalizedScoreAndExcusedAttendance(t *testing.T) {
	// Mixed maxScore: 18/20 (90%) + 80/100 (80%) => 85%
	// Attendance: 3 present, 0 late, 0 absent, 1 excused => 100% (excused does not penalize)
	m := ComputeParentWorkspaceMetrics(
		[]NormalizedScoreItem{
			{Score: new(float64(18)), MaxScore: 20},
			{Score: new(float64(80)), MaxScore: 100},
		},
		3, 0, 0, 1,
	)
	if m.AverageScore == nil || *m.AverageScore != 85 || m.AverageScoreInt != 85 {
		t.Fatalf("expected normalized avg 85, got %+v", m)
	}
	if m.AttendanceRate != 100 || m.AttendanceRateEn != "100%" {
		t.Fatalf("expected 100%% attendance rate with excused leave, got %+v", m)
	}
}

func TestParentAttendanceWindowCutoffDate(t *testing.T) {
	now := time.Date(2026, 6, 30, 14, 0, 0, 0, time.UTC)
	if got := ParentAttendanceWindowCutoffDate(now); got != "2026-06-01" {
		t.Fatalf("expected 2026-06-01 for 30 inclusive days ending 2026-06-30, got %q", got)
	}
}

func TestComputeAssignmentLatePolicyMeta(t *testing.T) {
	due := time.Date(2026, 6, 10, 10, 0, 0, 0, time.UTC)

	win := ComputeAssignmentLatePolicyMeta(due, "window", 90, 0, `["stu_1","stu_2"]`)
	if !win.IsTargeted || win.LatePolicy != "window" || win.LateCutoffAt == nil || !strings.HasPrefix(*win.LateCutoffAt, "2026-06-10T11:30:00") {
		t.Fatalf("unexpected window meta: %+v", win)
	}

	blk := ComputeAssignmentLatePolicyMeta(due, "block", 0, 0, `[]`)
	if blk.IsTargeted || blk.LatePolicy != "block" || blk.LateCutoffAt != nil {
		t.Fatalf("unexpected block meta: %+v", blk)
	}

	empty := ComputeAssignmentLatePolicyMeta(due, "", 0, 0, "")
	if empty.IsTargeted || empty.LatePolicy != "allow" || empty.LateCutoffAt != nil {
		t.Fatalf("unexpected default meta: %+v", empty)
	}
}

func TestResolveParentAttendanceTimelineTimestampAndText(t *testing.T) {
	createdSameDay := time.Date(2026, 6, 10, 9, 12, 30, 0, time.UTC)
	ts1 := ResolveParentAttendanceTimelineTimestamp("2026-06-10", "08:30", createdSameDay)
	if strings.HasSuffix(ts1, "T08:00:00.000Z") || !strings.Contains(ts1, "2026-06-10T09:12:30") {
		t.Fatalf("expected same-day created_at timestamp, got %q", ts1)
	}

	createdNextDay := time.Date(2026, 6, 11, 9, 0, 0, 0, time.UTC)
	ts2 := ResolveParentAttendanceTimelineTimestamp("2026-06-10", "14:15", createdNextDay)
	if ts2 != "2026-06-10T14:15:00.000Z" {
		t.Fatalf("expected slot start_time fallback for retroactive record, got %q", ts2)
	}

	tZh, tEn, dZh, dEn := BuildParentAttendanceTimelineText("2026-06-10", "第2节", "迟到", "Late", "", "")
	if tZh != "考勤记录（第2节）：迟到" || tEn != "Attendance (第2节): Late" {
		t.Fatalf("unexpected period titles: zh=%q en=%q", tZh, tEn)
	}
	if !strings.Contains(dZh, "第2节") || !strings.Contains(dEn, "第2节") {
		t.Fatalf("expected period label in details: zh=%q en=%q", dZh, dEn)
	}

	fZh, fEn, fdZh, fdEn := BuildParentAttendanceTimelineText("2026-06-10", "", "正常到校", "Present", "", "")
	if fZh != "考勤记录：正常到校" || fEn != "Attendance: Present" || strings.Contains(fdZh, "（）") || strings.Contains(fdEn, "()") {
		t.Fatalf("unexpected full-day fallback: %q | %q | %q | %q", fZh, fEn, fdZh, fdEn)
	}
}

func TestParentTimezoneAndCrossDayAttendanceAlignment(t *testing.T) {
	// 跨日边界时刻：2026-12-27T01:43:00Z
	// - UTC-8 (America/Los_Angeles): 2026-12-26 17:43
	// - UTC+0 (UTC):                 2026-12-27 01:43
	// - UTC+8 (Asia/Shanghai):       2026-12-27 09:43
	crossDayUTC := time.Date(2026, 12, 27, 1, 43, 0, 0, time.UTC)

	t.Run("按 IANA 时区与回退策略解析 todayDateKey（UTC-8 / UTC+0 / UTC+8）", func(t *testing.T) {
		keyLA, locLA := ResolveParentTodayDateKey(crossDayUTC, ParentTimezoneContext{Timezone: "America/Los_Angeles"})
		if keyLA != "2026-12-26" {
			t.Fatalf("UTC-8 期望 todayDateKey=2026-12-26，实际=%q", keyLA)
		}
		if locLA == nil {
			t.Fatal("UTC-8 location 不应为 nil")
		}

		keyUTC, _ := ResolveParentTodayDateKey(crossDayUTC, ParentTimezoneContext{Timezone: "UTC"})
		if keyUTC != "2026-12-27" {
			t.Fatalf("UTC+0 期望 todayDateKey=2026-12-27，实际=%q", keyUTC)
		}

		keySH, _ := ResolveParentTodayDateKey(crossDayUTC, ParentTimezoneContext{Timezone: "Asia/Shanghai"})
		if keySH != "2026-12-27" {
			t.Fatalf("UTC+8 期望 todayDateKey=2026-12-27，实际=%q", keySH)
		}

		// 未传参数时向后兼容回退 DefaultSchoolTimezone (Asia/Shanghai)
		keyDefault, _ := ResolveParentTodayDateKey(crossDayUTC, ParentTimezoneContext{})
		if keyDefault != "2026-12-27" {
			t.Fatalf("无参数回退默认学校时区期望 2026-12-27，实际=%q", keyDefault)
		}
	})

	t.Run("仅传 tzOffset 或合法 clientDate 时的解析与异常日期防护", func(t *testing.T) {
		offsetMinus8 := 480 // JS getTimezoneOffset() for UTC-8
		keyFromOffset, _ := ResolveParentTodayDateKey(crossDayUTC, ParentTimezoneContext{TzOffset: &offsetMinus8})
		if keyFromOffset != "2026-12-26" {
			t.Fatalf("tzOffset=480 (UTC-8) 期望 2026-12-26，实际=%q", keyFromOffset)
		}

		keyFromClientDate, _ := ResolveParentTodayDateKey(crossDayUTC, ParentTimezoneContext{ClientDate: "2026-12-26"})
		if keyFromClientDate != "2026-12-26" {
			t.Fatalf("合法窗口内 clientDate=2026-12-26 应优先采用，实际=%q", keyFromClientDate)
		}

		// 超出 ±2 天窗口的异常 clientDate 应被忽略并回退到时区计算
		keyStale, _ := ResolveParentTodayDateKey(crossDayUTC, ParentTimezoneContext{
			Timezone:   "UTC",
			ClientDate: "2020-01-01",
		})
		if keyStale != "2026-12-27" {
			t.Fatalf("异常过期 clientDate 应回退至时区计算 2026-12-27，实际=%q", keyStale)
		}
	})

	t.Run("ResolveParentAttendanceTimelineTimestamp 按目标时区与 recordDate 对齐消除跨日偏移", func(t *testing.T) {
		locLA, _ := time.LoadLocation("America/Los_Angeles")
		locSH, _ := time.LoadLocation("Asia/Shanghai")

		// 关键复现场景：数据库中有一条 recordDate=2026-12-27、createdAt=2026-12-27T01:43:00Z 的考勤记录
		// 在 UTC-8 下，createdAt 本地日期是 2026-12-26 != recordDate(2026-12-27)
		// 对齐后解析回 UTC-8 的日历日必须仍是 2026-12-27，防止误归入 UTC-8 的“今天 (2026-12-26)”
		tsLA := ResolveParentAttendanceTimelineTimestamp("2026-12-27", "", crossDayUTC, locLA)
		parsedLA, err := time.Parse(time.RFC3339, tsLA)
		if err != nil {
			t.Fatalf("parse tsLA %q: %v", tsLA, err)
		}
		if gotDate := parsedLA.In(locLA).Format("2006-01-02"); gotDate != "2026-12-27" {
			t.Fatalf("UTC-8 下对齐后的考勤时间戳本地日期应为 2026-12-27，实际=%q (raw=%q)", gotDate, tsLA)
		}

		// 带课节开始时间 08:30：在 UTC-8 下应映射到 2026-12-27 08:30-08:00 (2026-12-27T16:30:00.000Z)
		tsLASlot := ResolveParentAttendanceTimelineTimestamp("2026-12-27", "08:30", crossDayUTC, locLA)
		parsedLASlot, err := time.Parse(time.RFC3339, tsLASlot)
		if err != nil {
			t.Fatalf("parse tsLASlot %q: %v", tsLASlot, err)
		}
		if got := parsedLASlot.In(locLA).Format("2006-01-02 15:04"); got != "2026-12-27 08:30" {
			t.Fatalf("UTC-8 课节时间期望 2026-12-27 08:30，实际=%q (raw=%q)", got, tsLASlot)
		}

		// 在 UTC+8 下，crossDayUTC 本身就是 2026-12-27 09:43，应直接保留真实 createdAt
		tsSH := ResolveParentAttendanceTimelineTimestamp("2026-12-27", "08:30", crossDayUTC, locSH)
		if tsSH != "2026-12-27T01:43:00.000Z" {
			t.Fatalf("UTC+8 同日 createdAt 应直接保留，期望 2026-12-27T01:43:00.000Z，实际=%q", tsSH)
		}
	})
}
