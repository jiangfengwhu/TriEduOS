package service

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

type stubAttendanceTimetableLookup struct {
	slots     map[string]*repository.TimetableSlot
	overrides []repository.TimetableDateOverride
}

func (s *stubAttendanceTimetableLookup) FindSlotByID(_ context.Context, slotID string) (*repository.TimetableSlot, error) {
	return s.slots[slotID], nil
}

func (s *stubAttendanceTimetableLookup) ListDateOverridesByRange(_ context.Context, _, classID, fromDate, toDate string) ([]repository.TimetableDateOverride, error) {
	var out []repository.TimetableDateOverride
	for _, ov := range s.overrides {
		if ov.ClassID == classID && ov.OverrideDate >= fromDate && ov.OverrideDate <= toDate {
			out = append(out, ov)
		}
	}
	return out, nil
}

func TestValidateAttendanceTimetableSlot(t *testing.T) {
	ctx := context.Background()
	slotMonID := "slot_mon_p2"
	slotOtherClassID := "slot_other_cls"
	slotCancelledID := "slot_mon_cancelled"

	lookup := &stubAttendanceTimetableLookup{
		slots: map[string]*repository.TimetableSlot{
			slotMonID: {
				ID:          slotMonID,
				ClassID:     "cls_a",
				DayOfWeek:   "Mon",
				PeriodLabel: "第2节",
				Subject:     "数学",
			},
			slotOtherClassID: {
				ID:          slotOtherClassID,
				ClassID:     "cls_b",
				DayOfWeek:   "Mon",
				PeriodLabel: "第1节",
				Subject:     "语文",
			},
			slotCancelledID: {
				ID:          slotCancelledID,
				ClassID:     "cls_a",
				DayOfWeek:   "Mon",
				PeriodLabel: "第3节",
				Subject:     "英语",
			},
		},
		overrides: []repository.TimetableDateOverride{
			{
				ID:           "ov_cancel_1",
				ClassID:      "cls_a",
				BaseSlotID:   &slotCancelledID,
				OverrideDate: "2026-06-08", // Monday
				OverrideType: "cancelled",
				PeriodLabel:  "第3节",
				Subject:      "英语",
			},
		},
	}

	t.Run("rejects missing slot with 400 INVALID_TIMETABLE_SLOT", func(t *testing.T) {
		_, err := validateAttendanceTimetableSlot(ctx, lookup, "cls_a", "2026-06-08", "slot_missing", "")
		apiErr, ok := errors.AsType[*apierror.AppError](err)
		if !ok || apiErr.Status != 400 || apiErr.Code != "INVALID_TIMETABLE_SLOT" {
			t.Fatalf("expected 400 INVALID_TIMETABLE_SLOT, got %v", err)
		}
	})

	t.Run("rejects cross-class slot with 400 INVALID_TIMETABLE_SLOT", func(t *testing.T) {
		_, err := validateAttendanceTimetableSlot(ctx, lookup, "cls_a", "2026-06-08", slotOtherClassID, "")
		apiErr, ok := errors.AsType[*apierror.AppError](err)
		if !ok || apiErr.Status != 400 || apiErr.Code != "INVALID_TIMETABLE_SLOT" {
			t.Fatalf("expected 400 INVALID_TIMETABLE_SLOT for cross-class slot, got %v", err)
		}
	})

	t.Run("rejects wrong weekday slot with 400 INVALID_TIMETABLE_SLOT", func(t *testing.T) {
		// 2026-06-09 is Tuesday, slotMonID is Monday
		_, err := validateAttendanceTimetableSlot(ctx, lookup, "cls_a", "2026-06-09", slotMonID, "")
		apiErr, ok := errors.AsType[*apierror.AppError](err)
		if !ok || apiErr.Status != 400 || apiErr.Code != "INVALID_TIMETABLE_SLOT" {
			t.Fatalf("expected 400 INVALID_TIMETABLE_SLOT for weekday mismatch, got %v", err)
		}
	})

	t.Run("rejects cancelled slot with 400 TIMETABLE_SLOT_CANCELLED", func(t *testing.T) {
		_, err := validateAttendanceTimetableSlot(ctx, lookup, "cls_a", "2026-06-08", slotCancelledID, "")
		apiErr, ok := errors.AsType[*apierror.AppError](err)
		if !ok || apiErr.Status != 400 || apiErr.Code != "TIMETABLE_SLOT_CANCELLED" {
			t.Fatalf("expected 400 TIMETABLE_SLOT_CANCELLED, got %v", err)
		}
	})

	t.Run("accepts valid slot and resolves period label", func(t *testing.T) {
		label, err := validateAttendanceTimetableSlot(ctx, lookup, "cls_a", "2026-06-08", slotMonID, "")
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if label != "第2节" {
			t.Fatalf("expected resolved period label 第2节, got %q", label)
		}
	})

	t.Run("allows empty slotID for full-day attendance", func(t *testing.T) {
		label, err := validateAttendanceTimetableSlot(ctx, lookup, "cls_a", "2026-06-09", "", "")
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if label != "" {
			t.Fatalf("expected empty period label, got %q", label)
		}
	})
}

func TestFormatAttendanceNotificationCopy_IncludesPeriodLabel(t *testing.T) {
	copyWithPeriod := formatAttendanceNotificationCopy(
		"2026-06-08",
		"第2节",
		"absent",
		"张宇涵",
		"Yuhan Zhang",
		"八年级一班",
		"未到校",
		"Not in class",
	)
	if !strings.Contains(copyWithPeriod.HomeSchoolSubject, "第2节") {
		t.Fatalf("expected home-school subject to include period label, got %q", copyWithPeriod.HomeSchoolSubject)
	}
	if !strings.Contains(copyWithPeriod.HomeSchoolBody, "第2节") {
		t.Fatalf("expected home-school body to include period label, got %q", copyWithPeriod.HomeSchoolBody)
	}
	if !strings.Contains(copyWithPeriod.StudentTitleZh, "第2节") || !strings.Contains(copyWithPeriod.StudentTitleEn, "第2节") {
		t.Fatalf("expected bilingual student titles to include period label, got zh=%q en=%q", copyWithPeriod.StudentTitleZh, copyWithPeriod.StudentTitleEn)
	}
	if !strings.Contains(copyWithPeriod.ParentTitleZh, "第2节") || !strings.Contains(copyWithPeriod.ParentTitleEn, "第2节") {
		t.Fatalf("expected bilingual parent titles to include period label, got zh=%q en=%q", copyWithPeriod.ParentTitleZh, copyWithPeriod.ParentTitleEn)
	}
	if !strings.Contains(copyWithPeriod.ParentBodyZh, "第2节") || !strings.Contains(copyWithPeriod.ParentBodyEn, "第2节") {
		t.Fatalf("expected bilingual parent bodies to include period label, got zh=%q en=%q", copyWithPeriod.ParentBodyZh, copyWithPeriod.ParentBodyEn)
	}
}

func TestBuildTimetableOverrideNotifications(t *testing.T) {
	students := []repository.ClassStudentSummary{
		{StudentID: "stu_1", DisplayName: "张宇涵", DisplayNameEn: "Yuhan Zhang"},
	}
	parentsByStudent := map[string][]string{
		"stu_1": {"par_1"},
	}
	ov := &repository.TimetableDateOverride{
		ID:            "tov_1",
		ClassID:       "cls_1",
		OverrideDate:  "2026-06-10",
		OverrideType:  "substitute",
		PeriodLabel:   "第2节",
		StartTime:     "08:55",
		EndTime:       "09:40",
		Subject:       "物理",
		TeacherName:   "王老师",
		TeacherNameEn: "Mr. Wang",
		Room:          "实验室201",
		Reason:        "跨科调课",
	}

	createdNotifs := BuildTimetableOverrideNotificationsWithActors(TimetableOverrideNotificationInput{
		SchoolID:         "sch_1",
		Override:         ov,
		Students:         students,
		ParentsByStudent: parentsByStudent,
		IsReverted:       false,
	})
	if len(createdNotifs) != 2 {
		t.Fatalf("expected 2 notifications (student + parent), got %d", len(createdNotifs))
	}
	stuNotif, parentNotif := createdNotifs[0], createdNotifs[1]
	if stuNotif.Role != "student" || stuNotif.TargetView != "overview" || stuNotif.Category != "attendance" {
		t.Fatalf("unexpected student notification metadata: %+v", stuNotif)
	}
	if !strings.Contains(stuNotif.Body, "物理") || !strings.Contains(stuNotif.BodyEn, "物理") {
		t.Fatalf("expected student notification body to mention subject, got zh=%q en=%q", stuNotif.Body, stuNotif.BodyEn)
	}
	if parentNotif.Role != "parent" || parentNotif.TargetView != "attendance" || parentNotif.ChildStudentID == nil || *parentNotif.ChildStudentID != "stu_1" {
		t.Fatalf("unexpected parent notification metadata: %+v", parentNotif)
	}
	if parentNotif.Title == "" || parentNotif.TitleEn == "" || parentNotif.Body == "" || parentNotif.BodyEn == "" {
		t.Fatalf("expected bilingual parent notification fields, got %+v", parentNotif)
	}

	revertedNotifs := BuildTimetableOverrideNotificationsWithActors(TimetableOverrideNotificationInput{
		SchoolID:         "sch_1",
		Override:         ov,
		Students:         students,
		ParentsByStudent: parentsByStudent,
		IsReverted:       true,
	})
	if len(revertedNotifs) != 2 {
		t.Fatalf("expected 2 reverted notifications, got %d", len(revertedNotifs))
	}
	if !strings.Contains(revertedNotifs[0].Title, "恢复原安排") || !strings.Contains(revertedNotifs[0].TitleEn, "Restored") {
		t.Fatalf("expected reverted titles, got zh=%q en=%q", revertedNotifs[0].Title, revertedNotifs[0].TitleEn)
	}
}
