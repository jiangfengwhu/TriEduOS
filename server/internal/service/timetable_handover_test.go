package service

import (
	"context"
	"net/http"
	"strings"
	"testing"

	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

func TestComputeAvailableTeachers_GroupingAndConflictDetection(t *testing.T) {
	teachers := []repository.SchoolTeacherOption{
		{ID: "t_busy", DisplayName: "陈忙碌", Email: "busy@school.local", Role: "teacher"},
		{ID: "t_math_heavy", DisplayName: "张数学重", Email: "math2@school.local", Role: "teacher"},
		{ID: "t_math_light", DisplayName: "李数学轻", Email: "math1@school.local", Role: "teacher"},
		{ID: "t_eng_free", DisplayName: "王英语空", Email: "eng@school.local", Role: "teacher"},
		{ID: "t_cancelled_free", DisplayName: "赵停课空", Email: "cancel@school.local", Role: "teacher"},
	}

	teacherSubjects := map[string][]string{
		"t_busy":           {"数学"},
		"t_math_heavy":     {"数学"},
		"t_math_light":     {"数学"},
		"t_eng_free":       {"英语"},
		"t_cancelled_free": {"语文"},
	}

	baseSlots := []repository.TimetableSlot{
		// t_busy 在 08:00-08:45 有基础课（冲突）
		{ID: "s_1", ClassID: "cls_2", ClassName: "八年级2班", TeacherUserID: "t_busy", DayOfWeek: "Mon", StartTime: "08:00", EndTime: "08:45", Subject: "数学", Room: "202"},
		// t_math_heavy 当天有 2 节不冲突的课
		{ID: "s_2", ClassID: "cls_3", ClassName: "八年级3班", TeacherUserID: "t_math_heavy", DayOfWeek: "Mon", StartTime: "08:55", EndTime: "09:40", Subject: "数学", Room: "203"},
		{ID: "s_3", ClassID: "cls_3", ClassName: "八年级3班", TeacherUserID: "t_math_heavy", DayOfWeek: "Mon", StartTime: "10:00", EndTime: "10:45", Subject: "数学", Room: "203"},
		// t_math_light 当天只有 1 节不冲突的课（应排在 t_math_heavy 前面）
		{ID: "s_4", ClassID: "cls_4", ClassName: "八年级4班", TeacherUserID: "t_math_light", DayOfWeek: "Mon", StartTime: "14:00", EndTime: "14:45", Subject: "数学", Room: "204"},
		// t_cancelled_free 原本 08:00-08:45 有课，但当日被停课覆盖，因此应为空闲
		{ID: "s_5", ClassID: "cls_5", ClassName: "八年级5班", TeacherUserID: "t_cancelled_free", DayOfWeek: "Mon", StartTime: "08:00", EndTime: "08:45", Subject: "语文", Room: "205"},
	}

	cancelledBaseID := "s_5"
	overrides := []repository.TimetableDateOverride{
		{
			ID:           "tov_cancel_1",
			ClassID:      "cls_5",
			BaseSlotID:   &cancelledBaseID,
			OverrideDate: "2026-12-28",
			OverrideType: "cancelled",
			StartTime:    "08:00",
			EndTime:      "08:45",
			Subject:      "语文",
		},
	}

	effective := BuildEffectiveDaySchedule("Mon", baseSlots, overrides, "")
	ranked := ComputeAvailableTeachers(teachers, teacherSubjects, effective, "08:00", "08:45", "数学")

	if len(ranked) != 5 {
		t.Fatalf("expected 5 teachers, got %d", len(ranked))
	}

	// 1-2: 空闲同科推荐（按当日节数升序：t_math_light(1) -> t_math_heavy(2)）
	if ranked[0].ID != "t_math_light" || ranked[0].RecommendationGroup != "recommended_same_subject" || !ranked[0].Available || !ranked[0].SameSubject {
		t.Fatalf("expected ranked[0] = t_math_light (recommended_same_subject), got %+v", ranked[0])
	}
	if ranked[1].ID != "t_math_heavy" || ranked[1].RecommendationGroup != "recommended_same_subject" || ranked[1].DailySlotCount != 2 {
		t.Fatalf("expected ranked[1] = t_math_heavy (dailySlotCount=2), got %+v", ranked[1])
	}

	// 3-4: 其他空闲教师（含因停课而空闲的 t_cancelled_free）
	if ranked[2].RecommendationGroup != "available_other" || ranked[3].RecommendationGroup != "available_other" {
		t.Fatalf("expected ranked[2..3] to be available_other, got %+v, %+v", ranked[2], ranked[3])
	}
	foundCancelledFree := ranked[2].ID == "t_cancelled_free" || ranked[3].ID == "t_cancelled_free"
	if !foundCancelledFree {
		t.Fatalf("expected t_cancelled_free to be available_other after cancelled override, got %+v", ranked)
	}

	// 5: 冲突教师排在最后并携带冲突班级详情
	last := ranked[4]
	if last.ID != "t_busy" || last.RecommendationGroup != "conflicted" || last.Available {
		t.Fatalf("expected ranked[4] = t_busy (conflicted), got %+v", last)
	}
	if len(last.Conflicts) != 1 || last.Conflicts[0].ClassName != "八年级2班" {
		t.Fatalf("expected conflict details with 八年级2班, got %+v", last.Conflicts)
	}
}

func TestBuildTimetableOverrideNotificationsWithActors_SubstituteHandoverDeepLink(t *testing.T) {
	ov := &repository.TimetableDateOverride{
		ID:            "tov_handover_99",
		ClassID:       "cls_8a",
		ClassName:     "八年级1班",
		ClassNameEn:   "Grade 8 Class 1",
		OverrideDate:  "2026-12-28",
		OverrideType:  "substitute",
		TeacherUserID: "usr_sub_99",
		TeacherName:   "刘老师",
		TeacherNameEn: "Ms. Liu",
		PeriodLabel:   "第2节",
		StartTime:     "08:55",
		EndTime:       "09:40",
		Subject:       "数学",
		Room:          "301",
		Reason:        "教研出差",
		HandoverNote:  "重点讲解例题3，注意关注后排小组练习进度",
	}

	notifs := BuildTimetableOverrideNotificationsWithActors(TimetableOverrideNotificationInput{
		SchoolID:          "sch_1",
		Override:          ov,
		BaseSlotTeacherID: "usr_orig_1",
		ActorUserID:       "usr_orig_1",
	})
	if len(notifs) != 1 {
		t.Fatalf("expected 1 notification for substitute teacher, got %d", len(notifs))
	}
	sub := notifs[0]
	if sub.TargetView != "classes:timetable" {
		t.Fatalf("expected TargetView=classes:timetable, got %q", sub.TargetView)
	}
	if sub.TargetEntityID == nil || *sub.TargetEntityID != "handover:tov_handover_99:cls_8a" {
		t.Fatalf("expected handover deep-link TargetEntityID, got %v", sub.TargetEntityID)
	}
	if !strings.Contains(sub.Body, "重点讲解例题3") || !strings.Contains(sub.Body, "教学交接包") {
		t.Fatalf("expected handover note & pack prompt in Zh body, got %q", sub.Body)
	}
	if !strings.Contains(sub.BodyEn, "handover pack") {
		t.Fatalf("expected handover pack prompt in En body, got %q", sub.BodyEn)
	}
}

type stubAvailableTeachersRepo struct {
	*fakeTimetableOverrideStore
	daySlots      []repository.TimetableSlot
	dateOverrides []repository.TimetableDateOverride
}

func (s *stubAvailableTeachersRepo) ListSchoolDaySlots(_ context.Context, _ string, _ string) ([]repository.TimetableSlot, error) {
	return s.daySlots, nil
}

func (s *stubAvailableTeachersRepo) ListSchoolDateOverrides(_ context.Context, _ string, _ string) ([]repository.TimetableDateOverride, error) {
	return s.dateOverrides, nil
}

func TestTimetableService_ListAvailableTeachers_WithStubRepo(t *testing.T) {
	ctx := context.Background()
	store := &stubAvailableTeachersRepo{
		fakeTimetableOverrideStore: &fakeTimetableOverrideStore{
			slots: map[string]*repository.TimetableSlot{
				"tt_gm_thu_3": {
					ID:            "tt_gm_thu_3",
					SchoolID:      "sch_demo",
					ClassID:       "cls_045b1c8c",
					TeacherUserID: "t_orig",
					DayOfWeek:     "Thu",
					PeriodLabel:   "第3节",
					StartTime:     "10:25",
					EndTime:       "11:10",
					Subject:       "物理",
					Room:          "Lab-302",
				},
			},
			teachers: []repository.SchoolTeacherOption{
				{ID: "t_phys_free", DisplayName: "陈物理", Email: "phys@school.local", Role: "teacher"},
				{ID: "t_math_free", DisplayName: "林数学", Email: "math@school.local", Role: "teacher"},
				{ID: "t_phys_busy", DisplayName: "周物理忙", Email: "phys2@school.local", Role: "teacher"},
			},
			teacherSubjs: map[string][]string{
				"t_phys_free": {"初二物理"},
				"t_math_free": {"数学"},
				"t_phys_busy": {"物理"},
			},
		},
		daySlots: []repository.TimetableSlot{
			{
				ID:            "tt_gm_thu_3",
				SchoolID:      "sch_demo",
				ClassID:       "cls_045b1c8c",
				ClassName:     "八年级1班",
				TeacherUserID: "t_orig",
				DayOfWeek:     "Thu",
				StartTime:     "10:25",
				EndTime:       "11:10",
				Subject:       "物理",
				Room:          "Lab-302",
			},
			{
				ID:            "tt_other_thu_3",
				SchoolID:      "sch_demo",
				ClassID:       "cls_other",
				ClassName:     "八年级2班",
				TeacherUserID: "t_phys_busy",
				DayOfWeek:     "Thu",
				StartTime:     "10:25",
				EndTime:       "11:10",
				Subject:       "物理",
				Room:          "Lab-301",
			},
		},
	}

	svc := &TimetableService{overrideRepo: store}
	teacher := &auth.AuthUser{
		ID:       "t_orig",
		Role:     "teacher",
		SchoolID: "sch_demo",
	}

	resp, err := svc.ListAvailableTeachers(ctx, teacher, AvailableTeachersQuery{
		Date:       "2026-12-31",
		StartTime:  "10:25",
		EndTime:    "11:10",
		Subject:    "物理",
		BaseSlotID: "tt_gm_thu_3",
		ClassID:    "cls_045b1c8c",
	})
	if err != nil {
		t.Fatalf("ListAvailableTeachers returned unexpected error: %v", err)
	}
	if resp.Date != "2026-12-31" || resp.DayOfWeek != "Thu" || resp.Subject != "物理" {
		t.Fatalf("unexpected response metadata: %+v", resp)
	}
	if len(resp.Teachers) != 3 {
		t.Fatalf("expected 3 teachers, got %d", len(resp.Teachers))
	}
	if resp.Teachers[0].ID != "t_phys_free" || resp.Teachers[0].RecommendationGroup != "recommended_same_subject" || !resp.Teachers[0].Available {
		t.Fatalf("expected t_phys_free first as recommended_same_subject, got %+v", resp.Teachers[0])
	}
	if resp.Teachers[1].ID != "t_math_free" || resp.Teachers[1].RecommendationGroup != "available_other" || !resp.Teachers[1].Available {
		t.Fatalf("expected t_math_free second as available_other, got %+v", resp.Teachers[1])
	}
	if resp.Teachers[2].ID != "t_phys_busy" || resp.Teachers[2].RecommendationGroup != "conflicted" || resp.Teachers[2].Available {
		t.Fatalf("expected t_phys_busy third as conflicted, got %+v", resp.Teachers[2])
	}

	t.Run("invalid date returns 400 INVALID_DATE", func(t *testing.T) {
		_, err := svc.ListAvailableTeachers(ctx, teacher, AvailableTeachersQuery{
			Date:      "not-a-date",
			StartTime: "10:25",
			EndTime:   "11:10",
		})
		apiErr, ok := err.(*apierror.AppError)
		if !ok || apiErr.Status != http.StatusBadRequest || apiErr.Code != "INVALID_DATE" {
			t.Fatalf("expected 400 INVALID_DATE, got %v", err)
		}
	})
}
