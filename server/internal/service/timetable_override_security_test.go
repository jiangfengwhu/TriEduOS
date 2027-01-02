package service

import (
	"context"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

type fakeTimetableLessonPlan struct {
	ID            string
	SchoolID      string
	ClassID       *string
	TeacherUserID string
	Subject       string
	Topic         string
	Deleted       bool
}

type fakeTimetableOverrideStore struct {
	slots         map[string]*repository.TimetableSlot
	overrides     map[string]*repository.TimetableDateOverride
	lessonPlans   map[string]*fakeTimetableLessonPlan
	schoolUsers   map[string]string // userID -> role (in sch_a)
	userSchool    map[string]string // userID -> schoolID
	teachers      []repository.SchoolTeacherOption
	teacherSubjs  map[string][]string
	created       []repository.TimetableDateOverrideInsert
	lastHandoverQ *repository.HandoverLessonPlanQuery
}

func (f *fakeTimetableOverrideStore) FindSlotByID(_ context.Context, slotID string) (*repository.TimetableSlot, error) {
	return f.slots[slotID], nil
}

func (f *fakeTimetableOverrideStore) ListSchoolDaySlots(_ context.Context, _ string, _ string) ([]repository.TimetableSlot, error) {
	return nil, nil
}

func (f *fakeTimetableOverrideStore) ListSchoolDateOverrides(_ context.Context, _ string, _ string) ([]repository.TimetableDateOverride, error) {
	return nil, nil
}

func (f *fakeTimetableOverrideStore) ValidateSchoolLessonPlan(_ context.Context, in repository.LessonPlanOverrideValidationInput) (bool, error) {
	lp := f.lessonPlans[in.LessonPlanID]
	if lp == nil || lp.Deleted || lp.SchoolID != in.SchoolID || strings.TrimSpace(lp.TeacherUserID) == "" {
		return false, nil
	}
	if lp.ClassID != nil && strings.TrimSpace(*lp.ClassID) != "" && *lp.ClassID != in.ClassID {
		return false, nil
	}
	if in.ActorRole == "admin" {
		if lp.ClassID != nil && *lp.ClassID == in.ClassID {
			return true, nil
		}
		if lp.TeacherUserID == in.ActorUserID {
			return true, nil
		}
		return in.BaseSlotTeacherID != "" && lp.TeacherUserID == in.BaseSlotTeacherID, nil
	}
	return lp.TeacherUserID == in.ActorUserID, nil
}

func (f *fakeTimetableOverrideStore) CreateDateOverride(_ context.Context, in repository.TimetableDateOverrideInsert, _ time.Time) (*repository.TimetableDateOverride, error) {
	f.created = append(f.created, in)
	teacherID := ""
	if in.TeacherUserID != nil {
		teacherID = *in.TeacherUserID
	}
	ov := &repository.TimetableDateOverride{
		ID:            in.ID,
		SchoolID:      in.SchoolID,
		ClassID:       in.ClassID,
		BaseSlotID:    in.BaseSlotID,
		OverrideDate:  in.OverrideDate,
		OverrideType:  in.OverrideType,
		TeacherUserID: teacherID,
		StartTime:     in.StartTime,
		EndTime:       in.EndTime,
		Subject:       in.Subject,
		LessonPlanID:  in.LessonPlanID,
		CreatedBy:     in.CreatedBy,
	}
	if f.overrides == nil {
		f.overrides = make(map[string]*repository.TimetableDateOverride)
	}
	f.overrides[ov.ID] = ov
	return ov, nil
}

func (f *fakeTimetableOverrideStore) DeleteDateOverride(_ context.Context, overrideID string) error {
	delete(f.overrides, overrideID)
	return nil
}

func (f *fakeTimetableOverrideStore) ListSchoolTeachers(_ context.Context, _ string) ([]repository.SchoolTeacherOption, error) {
	return f.teachers, nil
}

func (f *fakeTimetableOverrideStore) ListSchoolTeacherSubjects(_ context.Context, _ string) (map[string][]string, error) {
	return f.teacherSubjs, nil
}

func (f *fakeTimetableOverrideStore) FindDateOverrideByID(_ context.Context, overrideID string) (*repository.TimetableDateOverride, error) {
	return f.overrides[overrideID], nil
}

func (f *fakeTimetableOverrideStore) FindLessonPlanForHandover(_ context.Context, q repository.HandoverLessonPlanQuery) (*repository.LessonPlanItem, bool, error) {
	qCopy := q
	f.lastHandoverQ = &qCopy
	if strings.TrimSpace(q.SchoolID) == "" || strings.TrimSpace(q.ClassID) == "" || strings.TrimSpace(q.CreatedBy) == "" {
		return nil, false, nil
	}
	creatorIsAdmin := f.userSchool[q.CreatedBy] == q.SchoolID && f.schoolUsers[q.CreatedBy] == "admin"
	baseSlotTeacher := ""
	if q.BaseSlotID != nil {
		if bs := f.slots[*q.BaseSlotID]; bs != nil && bs.SchoolID == q.SchoolID && bs.ClassID == q.ClassID {
			baseSlotTeacher = bs.TeacherUserID
		}
	}
	if q.ExplicitLessonPlanID != nil && strings.TrimSpace(*q.ExplicitLessonPlanID) != "" {
		lp := f.lessonPlans[strings.TrimSpace(*q.ExplicitLessonPlanID)]
		if lp == nil || lp.Deleted || lp.SchoolID != q.SchoolID || strings.TrimSpace(lp.TeacherUserID) == "" {
			return nil, false, nil
		}
		if lp.ClassID != nil && strings.TrimSpace(*lp.ClassID) != "" && *lp.ClassID != q.ClassID {
			return nil, false, nil
		}
		allowed := lp.TeacherUserID == q.CreatedBy || (creatorIsAdmin && ((lp.ClassID != nil && *lp.ClassID == q.ClassID) || (baseSlotTeacher != "" && lp.TeacherUserID == baseSlotTeacher)))
		if !allowed {
			return nil, false, nil
		}
		return &repository.LessonPlanItem{ID: lp.ID, SchoolID: lp.SchoolID, ClassID: lp.ClassID, TeacherUserID: lp.TeacherUserID, Subject: lp.Subject, Topic: lp.Topic}, false, nil
	}
	return nil, false, nil
}

func (f *fakeTimetableOverrideStore) ListClassDateLeavesForHandover(_ context.Context, _, _ string) (map[string]repository.HandoverStudentLeaveInfo, error) {
	return map[string]repository.HandoverStudentLeaveInfo{}, nil
}

func (f *fakeTimetableOverrideStore) ListClassRecentAssignmentsForHandover(_ context.Context, _, _ string, _, _ int) ([]repository.HandoverAssignmentRow, error) {
	return []repository.HandoverAssignmentRow{}, nil
}

func (f *fakeTimetableOverrideStore) ListValidSchoolTeacherIDs(_ context.Context, schoolID string, teacherIDs []string) ([]string, error) {
	out := make([]string, 0, len(teacherIDs))
	for _, id := range teacherIDs {
		if f.userSchool[id] == schoolID {
			out = append(out, id)
		}
	}
	return out, nil
}

func (f *fakeTimetableOverrideStore) ListSchoolClassIDs(_ context.Context, _ string, classIDs []string) ([]string, error) {
	return classIDs, nil
}

func (f *fakeTimetableOverrideStore) ListOwnedClassIDs(_ context.Context, _ string, classIDs []string) ([]string, error) {
	return classIDs, nil
}

func (f *fakeTimetableOverrideStore) RespondDateOverrideHandover(_ context.Context, schoolID, overrideID, status string, now time.Time) (*repository.TimetableDateOverride, error) {
	ov := f.overrides[overrideID]
	if ov == nil || ov.SchoolID != schoolID || ov.OverrideType != "substitute" {
		return nil, nil
	}
	cp := *ov
	cp.HandoverStatus = status
	ts := repository.FormatISO(now.UTC())
	cp.HandoverRespondedAt = &ts
	f.overrides[overrideID] = &cp
	return &cp, nil
}

func (f *fakeTimetableOverrideStore) SubmitDateOverrideFeedback(_ context.Context, schoolID, overrideID, progress, homework, notes string, now time.Time) (*repository.TimetableDateOverride, error) {
	ov := f.overrides[overrideID]
	if ov == nil || ov.SchoolID != schoolID || ov.OverrideType != "substitute" {
		return nil, nil
	}
	cp := *ov
	cp.PostClassProgress = progress
	cp.PostClassHomework = homework
	cp.PostClassNotes = notes
	ts := repository.FormatISO(now.UTC())
	cp.FeedbackSubmittedAt = &ts
	f.overrides[overrideID] = &cp
	return &cp, nil
}

func (f *fakeTimetableOverrideStore) ListSchoolAdminUserIDs(_ context.Context, schoolID string) ([]string, error) {
	ids := make([]string, 0)
	for uid, role := range f.schoolUsers {
		if role == "admin" && f.userSchool[uid] == schoolID {
			ids = append(ids, uid)
		}
	}
	return ids, nil
}

func (f *fakeTimetableOverrideStore) SwapDateOverridesTx(
	_ context.Context,
	schoolID, dateA, dateB, dayOfWeekA, dayOfWeekB string,
	now time.Time,
	buildFn func(
		baseA, baseB []repository.TimetableSlot,
		overridesA, overridesB []repository.TimetableDateOverride,
	) (repository.TimetableDateOverrideInsert, repository.TimetableDateOverrideInsert, []string, error),
) (*repository.TimetableDateOverride, *repository.TimetableDateOverride, error) {
	loadBase := func(dow string) []repository.TimetableSlot {
		list := make([]repository.TimetableSlot, 0)
		for _, s := range f.slots {
			if s.SchoolID == schoolID && s.DayOfWeek == dow {
				list = append(list, *s)
			}
		}
		return list
	}
	loadOv := func(dt string) []repository.TimetableDateOverride {
		list := make([]repository.TimetableDateOverride, 0)
		for _, ov := range f.overrides {
			if ov.SchoolID == schoolID && ov.OverrideDate == dt {
				list = append(list, *ov)
			}
		}
		return list
	}

	inA, inB, replaceIDs, err := buildFn(loadBase(dayOfWeekA), loadBase(dayOfWeekB), loadOv(dateA), loadOv(dateB))
	if err != nil {
		return nil, nil, err
	}
	for _, rid := range replaceIDs {
		delete(f.overrides, rid)
	}
	toModel := func(in repository.TimetableDateOverrideInsert) *repository.TimetableDateOverride {
		tID := ""
		if in.TeacherUserID != nil {
			tID = *in.TeacherUserID
		}
		ov := &repository.TimetableDateOverride{
			ID:             in.ID,
			SchoolID:       in.SchoolID,
			ClassID:        in.ClassID,
			BaseSlotID:     in.BaseSlotID,
			OverrideDate:   in.OverrideDate,
			OverrideType:   in.OverrideType,
			TeacherUserID:  tID,
			PeriodLabel:    in.PeriodLabel,
			StartTime:      in.StartTime,
			EndTime:        in.EndTime,
			Subject:        in.Subject,
			Room:           in.Room,
			Reason:         in.Reason,
			HandoverStatus: "pending",
			CreatedBy:      in.CreatedBy,
			CreatedAt:      repository.FormatISO(now.UTC()),
			UpdatedAt:      repository.FormatISO(now.UTC()),
		}
		f.overrides[ov.ID] = ov
		return ov
	}
	return toModel(inA), toModel(inB), nil
}

func (f *fakeTimetableOverrideStore) Pool() *pgxpool.Pool { return nil }

type fakeTimetableClassAccess struct {
	today      string
	classRoles map[string]map[string]string // userID -> classID -> role
	students   []repository.ClassStudentSummary
}

func (a *fakeTimetableClassAccess) ListTeacherClassRoles(_ context.Context, user *auth.AuthUser, classIDs []string) (map[string]string, error) {
	out := make(map[string]string, len(classIDs))
	for _, cid := range classIDs {
		if user.Role == "admin" {
			out[cid] = "homeroom"
			continue
		}
		if r, ok := a.classRoles[user.ID][cid]; ok {
			out[cid] = r
		}
	}
	return out, nil
}

func (a *fakeTimetableClassAccess) GetSchoolTodayDate(_ context.Context, _ string) (string, error) {
	return a.today, nil
}

func (a *fakeTimetableClassAccess) IsTeacherOfClass(_ context.Context, user *auth.AuthUser, classID string) (bool, error) {
	if user.Role == "admin" {
		return true, nil
	}
	_, ok := a.classRoles[user.ID][classID]
	return ok, nil
}

func (a *fakeTimetableClassAccess) ListClassStudents(_ context.Context, _ string) ([]repository.ClassStudentSummary, error) {
	return a.students, nil
}

func TestTimetableService_CreateOverrideLessonPlanOwnershipValidation(t *testing.T) {
	cls1 := "cls_1"
	cls2 := "cls_2"

	store := &fakeTimetableOverrideStore{
		slots: map[string]*repository.TimetableSlot{
			"slot_a_cls1": {ID: "slot_a_cls1", SchoolID: "sch_a", ClassID: "cls_1", TeacherUserID: "tch_a", StartTime: "08:00", EndTime: "08:45", Subject: "数学"},
			"slot_b_schb": {ID: "slot_b_schb", SchoolID: "sch_b", ClassID: "cls_1", TeacherUserID: "tch_other_school", StartTime: "08:00", EndTime: "08:45", Subject: "物理"},
		},
		lessonPlans: map[string]*fakeTimetableLessonPlan{
			"lp_a_cls1":    {ID: "lp_a_cls1", SchoolID: "sch_a", ClassID: &cls1, TeacherUserID: "tch_a", Subject: "数学", Topic: "勾股定理"},
			"lp_a_general": {ID: "lp_a_general", SchoolID: "sch_a", ClassID: nil, TeacherUserID: "tch_a", Subject: "数学", Topic: "通用复习"},
			"lp_a_cls2":    {ID: "lp_a_cls2", SchoolID: "sch_a", ClassID: &cls2, TeacherUserID: "tch_a", Subject: "数学", Topic: "二班教案"},
			"lp_b_cls1":    {ID: "lp_b_cls1", SchoolID: "sch_a", ClassID: &cls1, TeacherUserID: "tch_b", Subject: "英语", Topic: "B老师私有教案"},
			"lp_sch_b":     {ID: "lp_sch_b", SchoolID: "sch_b", ClassID: &cls1, TeacherUserID: "tch_a", Subject: "数学", Topic: "他校教案"},
		},
		schoolUsers: map[string]string{
			"tch_a":   "teacher",
			"tch_b":   "teacher",
			"tch_sub": "teacher",
			"adm_a":   "admin",
		},
		userSchool: map[string]string{
			"tch_a":   "sch_a",
			"tch_b":   "sch_a",
			"tch_sub": "sch_a",
			"adm_a":   "sch_a",
		},
	}
	classAccess := &fakeTimetableClassAccess{
		today: "2026-12-28",
		classRoles: map[string]map[string]string{
			"tch_a": {"cls_1": "homeroom"},
			"tch_b": {"cls_1": "subject_teacher"},
		},
	}

	svc := NewTimetableService(nil, nil)
	svc.overrideRepo = store
	svc.classAccess = classAccess
	svc.notifyDispatcher = func(context.Context, *pgxpool.Pool, []repository.NotificationInput) error { return nil }
	svc.asyncNotify = false

	teacherA := &auth.AuthUser{ID: "tch_a", SchoolID: "sch_a", Role: "teacher"}
	adminA := &auth.AuthUser{ID: "adm_a", SchoolID: "sch_a", Role: "admin"}

	t.Run("blocks non-admin teacher from binding another teacher's private lesson plan", func(t *testing.T) {
		before := len(store.created)
		_, err := svc.CreateTimetableDateOverride(context.Background(), teacherA, "cls_1", CreateTimetableDateOverrideInput{
			BaseSlotID:    "slot_a_cls1",
			OverrideDate:  "2026-12-28",
			OverrideType:  "substitute",
			TeacherUserID: "tch_sub",
			LessonPlanID:  "lp_b_cls1",
		})
		appErr, ok := err.(*apierror.AppError)
		if !ok || appErr.Status != http.StatusForbidden {
			t.Fatalf("expected 403 Forbidden, got %#v", err)
		}
		if len(store.created) != before {
			t.Fatalf("override must not be persisted when lesson plan check fails")
		}
	})

	t.Run("blocks non-admin teacher from binding own cross-class lesson plan", func(t *testing.T) {
		_, err := svc.CreateTimetableDateOverride(context.Background(), teacherA, "cls_1", CreateTimetableDateOverrideInput{
			BaseSlotID:    "slot_a_cls1",
			OverrideDate:  "2026-12-28",
			OverrideType:  "substitute",
			TeacherUserID: "tch_sub",
			LessonPlanID:  "lp_a_cls2",
		})
		appErr, ok := err.(*apierror.AppError)
		if !ok || appErr.Status != http.StatusForbidden {
			t.Fatalf("expected 403 Forbidden for cross-class lesson plan, got %#v", err)
		}
	})

	t.Run("blocks cross-school lesson plan and cross-school baseSlotId", func(t *testing.T) {
		_, err := svc.CreateTimetableDateOverride(context.Background(), teacherA, "cls_1", CreateTimetableDateOverrideInput{
			BaseSlotID:    "slot_a_cls1",
			OverrideDate:  "2026-12-28",
			OverrideType:  "substitute",
			TeacherUserID: "tch_sub",
			LessonPlanID:  "lp_sch_b",
		})
		appErr, ok := err.(*apierror.AppError)
		if !ok || appErr.Status != http.StatusForbidden {
			t.Fatalf("expected 403 Forbidden for cross-school lesson plan, got %#v", err)
		}

		_, err = svc.CreateTimetableDateOverride(context.Background(), teacherA, "cls_1", CreateTimetableDateOverrideInput{
			BaseSlotID:    "slot_b_schb",
			OverrideDate:  "2026-12-28",
			OverrideType:  "substitute",
			TeacherUserID: "tch_sub",
		})
		appErr, ok = err.(*apierror.AppError)
		if !ok || appErr.Status != http.StatusNotFound {
			t.Fatalf("expected 404 NotFound for cross-school baseSlotId, got %#v", err)
		}
	})

	t.Run("allows non-admin teacher to bind own same-class and general lesson plans", func(t *testing.T) {
		for _, lpID := range []string{"lp_a_cls1", "lp_a_general"} {
			ov, err := svc.CreateTimetableDateOverride(context.Background(), teacherA, "cls_1", CreateTimetableDateOverrideInput{
				BaseSlotID:    "slot_a_cls1",
				OverrideDate:  "2026-12-28",
				OverrideType:  "substitute",
				TeacherUserID: "tch_sub",
				LessonPlanID:  lpID,
			})
			if err != nil {
				t.Fatalf("expected teacherA to bind %s, got %v", lpID, err)
			}
			if ov.LessonPlanID == nil || *ov.LessonPlanID != lpID {
				t.Fatalf("expected lessonPlanId=%s, got %+v", lpID, ov.LessonPlanID)
			}
		}
	})

	t.Run("school admin can bind target-class or base-slot-teacher lesson plan but not cross-class", func(t *testing.T) {
		if _, err := svc.CreateTimetableDateOverride(context.Background(), adminA, "cls_1", CreateTimetableDateOverrideInput{
			BaseSlotID:    "slot_a_cls1",
			OverrideDate:  "2026-12-28",
			OverrideType:  "substitute",
			TeacherUserID: "tch_sub",
			LessonPlanID:  "lp_a_general",
		}); err != nil {
			t.Fatalf("expected admin to bind base-slot teacher's general lesson plan, got %v", err)
		}

		if _, err := svc.CreateTimetableDateOverride(context.Background(), adminA, "cls_1", CreateTimetableDateOverrideInput{
			BaseSlotID:    "slot_a_cls1",
			OverrideDate:  "2026-12-28",
			OverrideType:  "substitute",
			TeacherUserID: "tch_sub",
			LessonPlanID:  "lp_a_cls2",
		}); err == nil {
			t.Fatalf("expected admin to be blocked from binding cross-class lesson plan")
		}
	})
}

func TestTimetableService_ListAvailableTeachers_BaseSlotTenantIsolation(t *testing.T) {
	store := &fakeTimetableOverrideStore{
		slots: map[string]*repository.TimetableSlot{
			"slot_sch_a": {ID: "slot_sch_a", SchoolID: "sch_a", ClassID: "cls_a1", TeacherUserID: "tch_a", StartTime: "09:00", EndTime: "09:45", Subject: "数学"},
			"slot_sch_b": {ID: "slot_sch_b", SchoolID: "sch_b", ClassID: "cls_b1", TeacherUserID: "tch_b", StartTime: "10:00", EndTime: "10:45", Subject: "机密物理"},
		},
		teachers: []repository.SchoolTeacherOption{
			{ID: "tch_sub", DisplayName: "王老师", Role: "teacher"},
		},
		teacherSubjs: map[string][]string{"tch_sub": {"数学"}},
	}

	svc := NewTimetableService(nil, nil)
	svc.overrideRepo = store

	teacherA := &auth.AuthUser{ID: "tch_a", SchoolID: "sch_a", Role: "teacher"}

	t.Run("rejects cross-school baseSlotId without leaking schedule or subject", func(t *testing.T) {
		resp, err := svc.ListAvailableTeachers(context.Background(), teacherA, AvailableTeachersQuery{
			Date:       "2026-12-28",
			BaseSlotID: "slot_sch_b",
		})
		if resp != nil {
			t.Fatalf("expected nil response on cross-school baseSlotId, got %+v", resp)
		}
		appErr, ok := err.(*apierror.AppError)
		if !ok || appErr.Status != http.StatusNotFound {
			t.Fatalf("expected 404 NotFound for cross-school baseSlotId, got %#v", err)
		}
	})

	t.Run("rejects non-existent baseSlotId with 404", func(t *testing.T) {
		resp, err := svc.ListAvailableTeachers(context.Background(), teacherA, AvailableTeachersQuery{
			Date:       "2026-12-28",
			BaseSlotID: "slot_missing",
		})
		if resp != nil {
			t.Fatalf("expected nil response on missing baseSlotId, got %+v", resp)
		}
		appErr, ok := err.(*apierror.AppError)
		if !ok || appErr.Status != http.StatusNotFound {
			t.Fatalf("expected 404 NotFound for missing baseSlotId, got %#v", err)
		}
	})

	t.Run("allows same-school baseSlotId and fills time and subject", func(t *testing.T) {
		resp, err := svc.ListAvailableTeachers(context.Background(), teacherA, AvailableTeachersQuery{
			Date:       "2026-12-28",
			BaseSlotID: "slot_sch_a",
		})
		if err != nil {
			t.Fatalf("expected same-school baseSlotId to succeed, got %v", err)
		}
		if resp.StartTime != "09:00" || resp.EndTime != "09:45" || resp.Subject != "数学" {
			t.Fatalf("unexpected slot backfill: %+v", resp)
		}
	})
}

func TestTimetableService_GetHandoverPack_RejectsAbnormalOverrideAndAllowsLegitimate(t *testing.T) {
	cls1 := "cls_1"
	lpOwnerB := "lp_b_private"
	lpOwnerA := "lp_a_own"
	baseSlot := "slot_a_cls1"

	store := &fakeTimetableOverrideStore{
		slots: map[string]*repository.TimetableSlot{
			baseSlot: {ID: baseSlot, SchoolID: "sch_a", ClassID: cls1, TeacherUserID: "tch_a", StartTime: "08:00", EndTime: "08:45", Subject: "数学"},
		},
		lessonPlans: map[string]*fakeTimetableLessonPlan{
			lpOwnerB: {ID: lpOwnerB, SchoolID: "sch_a", ClassID: &cls1, TeacherUserID: "tch_b", Subject: "数学", Topic: "B老师机密教案"},
			lpOwnerA: {ID: lpOwnerA, SchoolID: "sch_a", ClassID: &cls1, TeacherUserID: "tch_a", Subject: "数学", Topic: "A老师合法教案"},
		},
		overrides: map[string]*repository.TimetableDateOverride{
			"tov_abnormal": {
				ID:            "tov_abnormal",
				SchoolID:      "sch_a",
				ClassID:       cls1,
				BaseSlotID:    &baseSlot,
				OverrideDate:  "2026-12-28",
				OverrideType:  "substitute",
				TeacherUserID: "tch_sub",
				Subject:       "数学",
				LessonPlanID:  &lpOwnerB,
				CreatedBy:     "tch_a", // 非教案作者异常关联了 tch_b 的教案
			},
			"tov_legit": {
				ID:            "tov_legit",
				SchoolID:      "sch_a",
				ClassID:       cls1,
				BaseSlotID:    &baseSlot,
				OverrideDate:  "2026-12-28",
				OverrideType:  "substitute",
				TeacherUserID: "tch_sub",
				Subject:       "数学",
				LessonPlanID:  &lpOwnerA,
				CreatedBy:     "tch_a",
			},
			"tov_expired": {
				ID:            "tov_expired",
				SchoolID:      "sch_a",
				ClassID:       cls1,
				BaseSlotID:    &baseSlot,
				OverrideDate:  "2026-12-27",
				OverrideType:  "substitute",
				TeacherUserID: "tch_sub",
				Subject:       "数学",
				LessonPlanID:  &lpOwnerA,
				CreatedBy:     "tch_a",
			},
		},
		schoolUsers: map[string]string{"tch_a": "teacher", "tch_b": "teacher", "tch_sub": "teacher"},
		userSchool:  map[string]string{"tch_a": "sch_a", "tch_b": "sch_a", "tch_sub": "sch_a"},
	}

	classAccess := &fakeTimetableClassAccess{
		today:      "2026-12-28",
		classRoles: map[string]map[string]string{"tch_a": {cls1: "homeroom"}},
	}

	svc := NewTimetableService(nil, nil)
	svc.overrideRepo = store
	svc.classAccess = classAccess

	subTeacher := &auth.AuthUser{ID: "tch_sub", SchoolID: "sch_a", Role: "teacher"}

	// Abnormal DB override pointing to tch_b's private lesson plan must NOT return tch_b's lesson plan.
	packAbn, err := svc.GetTimetableOverrideHandoverPack(context.Background(), subTeacher, "tov_abnormal")
	if err != nil {
		t.Fatalf("GetTimetableOverrideHandoverPack(tov_abnormal) failed: %v", err)
	}
	if packAbn.LessonPlan != nil {
		t.Fatalf("expected nil lessonPlan for abnormal override, got %+v", packAbn.LessonPlan)
	}
	if store.lastHandoverQ == nil || store.lastHandoverQ.CreatedBy != "tch_a" {
		t.Fatalf("expected HandoverLessonPlanQuery to pass CreatedBy=tch_a, got %+v", store.lastHandoverQ)
	}

	// Legitimate override returns authorized lesson plan and CanAccessClassroomToday=true.
	packLegit, err := svc.GetTimetableOverrideHandoverPack(context.Background(), subTeacher, "tov_legit")
	if err != nil {
		t.Fatalf("GetTimetableOverrideHandoverPack(tov_legit) failed: %v", err)
	}
	if packLegit.LessonPlan == nil || packLegit.LessonPlan.ID != lpOwnerA || !packLegit.CanAccessClassroomToday {
		t.Fatalf("expected legitimate lesson plan and CanAccessClassroomToday=true, got %+v", packLegit)
	}

	// Expired override rejects substitute teacher.
	if _, err := svc.GetTimetableOverrideHandoverPack(context.Background(), subTeacher, "tov_expired"); err == nil {
		t.Fatalf("expected expired substitute override to be rejected")
	}
}

func TestTimetableHandoverClosure_RespondAndFeedback(t *testing.T) {
	cls1 := "cls_handover_1"
	baseSlotID := "slot_orig_1"
	store := &fakeTimetableOverrideStore{
		slots: map[string]*repository.TimetableSlot{
			baseSlotID: {
				ID:            baseSlotID,
				SchoolID:      "sch_a",
				ClassID:       cls1,
				TeacherUserID: "tch_orig",
				DayOfWeek:     "monday",
				StartTime:     "08:00",
				EndTime:       "08:45",
				Subject:       "语文",
			},
		},
		overrides: map[string]*repository.TimetableDateOverride{
			"tov_sub_1": {
				ID:             "tov_sub_1",
				SchoolID:       "sch_a",
				ClassID:        cls1,
				ClassName:      "高一(1)班",
				BaseSlotID:     &baseSlotID,
				OverrideDate:   "2026-12-28",
				OverrideType:   "substitute",
				TeacherUserID:  "tch_sub",
				PeriodLabel:    "第1节",
				StartTime:      "08:00",
				EndTime:        "08:45",
				Subject:        "语文",
				HandoverStatus: "pending",
				CreatedBy:      "tch_orig",
			},
		},
		schoolUsers: map[string]string{
			"tch_orig": "teacher",
			"tch_sub":  "teacher",
			"tch_other": "teacher",
			"adm_1":    "admin",
		},
		userSchool: map[string]string{
			"tch_orig":  "sch_a",
			"tch_sub":   "sch_a",
			"tch_other": "sch_a",
			"adm_1":     "sch_a",
		},
	}

	var dispatched []repository.NotificationInput
	svc := NewTimetableService(nil, nil)
	svc.overrideRepo = store
	svc.classAccess = &fakeTimetableClassAccess{
		today:      "2026-12-28",
		classRoles: map[string]map[string]string{"tch_orig": {cls1: "homeroom"}},
	}
	svc.notifyDispatcher = func(_ context.Context, _ *pgxpool.Pool, items []repository.NotificationInput) error {
		dispatched = append(dispatched, items...)
		return nil
	}

	subUser := &auth.AuthUser{ID: "tch_sub", SchoolID: "sch_a", Role: "teacher", DisplayName: "李代课"}
	otherUser := &auth.AuthUser{ID: "tch_other", SchoolID: "sch_a", Role: "teacher", DisplayName: "王无关"}

	// Non-assigned teacher cannot accept/decline or submit feedback.
	if _, err := svc.RespondTimetableOverrideHandover(context.Background(), otherUser, "tov_sub_1", RespondHandoverInput{Status: "accepted"}); err == nil {
		t.Fatalf("expected non-assigned teacher respond to fail")
	}
	if _, err := svc.SubmitTimetableOverrideFeedback(context.Background(), otherUser, "tov_sub_1", SubmitHandoverFeedbackInput{PostClassProgress: "第3课"}); err == nil {
		t.Fatalf("expected non-assigned teacher feedback to fail")
	}

	// Assigned substitute declines -> notifies original teacher AND school admin.
	declined, err := svc.RespondTimetableOverrideHandover(context.Background(), subUser, "tov_sub_1", RespondHandoverInput{
		Status:        "declined",
		DeclineReason: "临时外出教研",
	})
	if err != nil || declined.HandoverStatus != "declined" || declined.HandoverRespondedAt == nil {
		t.Fatalf("expected declined status with timestamp, got ov=%+v err=%v", declined, err)
	}
	var notifiedOrig, notifiedAdmin bool
	for _, n := range dispatched {
		if n.UserID == "tch_orig" {
			notifiedOrig = true
		}
		if n.UserID == "adm_1" {
			notifiedAdmin = true
		}
	}
	if !notifiedOrig || !notifiedAdmin {
		t.Fatalf("expected decline to notify both original teacher and admin, got %+v", dispatched)
	}

	// Feedback rejected while declined.
	if _, err := svc.SubmitTimetableOverrideFeedback(context.Background(), subUser, "tov_sub_1", SubmitHandoverFeedbackInput{PostClassProgress: "已完成"}); err == nil {
		t.Fatalf("expected feedback submission on declined handover to fail")
	}

	// Assigned substitute accepts, then submits post-class feedback -> notifies original teacher.
	dispatched = nil
	accepted, err := svc.RespondTimetableOverrideHandover(context.Background(), subUser, "tov_sub_1", RespondHandoverInput{Status: "accepted"})
	if err != nil || accepted.HandoverStatus != "accepted" {
		t.Fatalf("expected accepted status, got ov=%+v err=%v", accepted, err)
	}
	dispatched = nil
	fb, err := svc.SubmitTimetableOverrideFeedback(context.Background(), subUser, "tov_sub_1", SubmitHandoverFeedbackInput{
		PostClassProgress: "讲完《沁园春·长沙》前两段",
		PostClassHomework: "完成课后练习 1-3 题",
		PostClassNotes:    "课堂纪律良好，第三组互动积极",
	})
	if err != nil || fb.FeedbackSubmittedAt == nil || fb.PostClassProgress == "" {
		t.Fatalf("expected feedback persisted, got ov=%+v err=%v", fb, err)
	}
	if len(dispatched) != 1 || dispatched[0].UserID != "tch_orig" {
		t.Fatalf("expected feedback notification to original teacher, got %+v", dispatched)
	}
}

func TestSwapTimetableDateOverrides_AtomicAndConflictRollback(t *testing.T) {
	cls1 := "cls_swap_1"
	clsOther := "cls_swap_other"
	store := &fakeTimetableOverrideStore{
		slots: map[string]*repository.TimetableSlot{
			"slot_p2": {
				ID:            "slot_p2",
				SchoolID:      "sch_a",
				ClassID:       cls1,
				ClassName:     "高一(1)班",
				TeacherUserID: "tch_chinese",
				TeacherName:   "张语文",
				DayOfWeek:     "Wed",
				PeriodLabel:   "第2节",
				StartTime:     "09:00",
				EndTime:       "09:45",
				Subject:       "语文",
				Room:          "教学楼201",
			},
			"slot_p4": {
				ID:            "slot_p4",
				SchoolID:      "sch_a",
				ClassID:       cls1,
				ClassName:     "高一(1)班",
				TeacherUserID: "tch_math",
				TeacherName:   "李数学",
				DayOfWeek:     "Wed",
				PeriodLabel:   "第4节",
				StartTime:     "11:00",
				EndTime:       "11:45",
				Subject:       "数学",
				Room:          "教学楼201",
			},
		},
		overrides: map[string]*repository.TimetableDateOverride{},
		schoolUsers: map[string]string{
			"tch_chinese": "teacher",
			"tch_math":    "teacher",
		},
		userSchool: map[string]string{
			"tch_chinese": "sch_a",
			"tch_math":    "sch_a",
		},
	}

	svc := NewTimetableService(nil, nil)
	svc.overrideRepo = store
	svc.classAccess = &fakeTimetableClassAccess{
		today: "2026-12-30",
		classRoles: map[string]map[string]string{
			"tch_chinese": {cls1: "homeroom"},
		},
	}
	svc.notifyDispatcher = func(_ context.Context, _ *pgxpool.Pool, _ []repository.NotificationInput) error {
		return nil
	}

	actor := &auth.AuthUser{ID: "tch_chinese", SchoolID: "sch_a", Role: "teacher", DisplayName: "张语文"}

	// 1. Same-day dual-teacher atomic swap succeeds without self-slot 409 conflict.
	res, err := svc.SwapTimetableDateOverrides(context.Background(), actor, SwapTimetableDateOverridesInput{
		SlotA:  SwapDateOverrideSide{ClassID: cls1, OverrideDate: "2026-12-30", BaseSlotID: "slot_p2"},
		SlotB:  SwapDateOverrideSide{ClassID: cls1, OverrideDate: "2026-12-30", BaseSlotID: "slot_p4"},
		Reason: "教研活动互换",
	})
	if err != nil {
		t.Fatalf("expected same-day atomic swap to succeed, got err=%v", err)
	}
	if !res.Swapped || res.OverrideA == nil || res.OverrideB == nil {
		t.Fatalf("expected paired overrides returned, got %+v", res)
	}
	if res.OverrideA.Subject != "语文" || res.OverrideA.StartTime != "11:00" {
		t.Fatalf("expected Chinese moved to 11:00, got %+v", res.OverrideA)
	}
	if res.OverrideB.Subject != "数学" || res.OverrideB.StartTime != "09:00" {
		t.Fatalf("expected Math moved to 09:00, got %+v", res.OverrideB)
	}

	// 2. Third-party teacher conflict at target slot triggers 409 TIMETABLE_CONFLICT and rolls back cleanly.
	store.overrides = map[string]*repository.TimetableDateOverride{}
	store.slots["slot_conflict_3rd"] = &repository.TimetableSlot{
		ID:            "slot_conflict_3rd",
		SchoolID:      "sch_a",
		ClassID:       clsOther,
		ClassName:     "高一(2)班",
		TeacherUserID: "tch_chinese",
		TeacherName:   "张语文",
		DayOfWeek:     "Wed",
		PeriodLabel:   "第4节",
		StartTime:     "11:00",
		EndTime:       "11:45",
		Subject:       "语文",
		Room:          "教学楼202",
	}
	_, err = svc.SwapTimetableDateOverrides(context.Background(), actor, SwapTimetableDateOverridesInput{
		SlotA: SwapDateOverrideSide{ClassID: cls1, OverrideDate: "2026-12-30", BaseSlotID: "slot_p2"},
		SlotB: SwapDateOverrideSide{ClassID: cls1, OverrideDate: "2026-12-30", BaseSlotID: "slot_p4"},
	})
	if err == nil {
		t.Fatalf("expected 409 TIMETABLE_CONFLICT when third-party teacher conflict exists")
	}
	if len(store.overrides) != 0 {
		t.Fatalf("expected zero overrides written on conflict rollback, got %d", len(store.overrides))
	}
}

