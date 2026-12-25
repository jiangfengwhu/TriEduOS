package service

import (
	"testing"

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
	if notifs[0].TargetView != "attendance" {
		t.Fatalf("expected targetView='attendance', got %q", notifs[0].TargetView)
	}
	if notifs[0].TitleEn != "Class Announcement: Parent Meeting Notice" {
		t.Fatalf("expected English title, got %q", notifs[0].TitleEn)
	}
	if notifs[0].ChildStudentID == nil || *notifs[0].ChildStudentID != "usr_s1" {
		t.Fatalf("expected childStudentId='usr_s1', got %v", notifs[0].ChildStudentID)
	}
	if notifs[1].UserID != "usr_p2" || notifs[1].ChildStudentID == nil || *notifs[1].ChildStudentID != "usr_s3" {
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
