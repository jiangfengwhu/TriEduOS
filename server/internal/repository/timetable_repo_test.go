package repository

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
)

type fakeTimetableOverrideRow struct {
	values []any
	err    error
}

func (f fakeTimetableOverrideRow) Scan(dest ...any) error {
	if f.err != nil {
		return f.err
	}
	if len(dest) != len(f.values) {
		return fmt.Errorf("expected %d scan destinations, got %d", len(f.values), len(dest))
	}
	for i := range dest {
		dv := reflect.ValueOf(dest[i])
		if dv.Kind() != reflect.Pointer || dv.IsNil() {
			return fmt.Errorf("dest[%d] must be non-nil pointer", i)
		}
		if f.values[i] == nil {
			dv.Elem().Set(reflect.Zero(dv.Elem().Type()))
			continue
		}
		dv.Elem().Set(reflect.ValueOf(f.values[i]))
	}
	return nil
}

func TestTimetableRepository_ListDateOverridesByClasses_EmptyClassesFastReturn(t *testing.T) {
	ctx := context.Background()

	cases := []struct {
		name     string
		repo     *TimetableRepository
		classIDs []string
	}{
		{name: "nil pool with nil slice", repo: NewTimetableRepository(nil), classIDs: nil},
		{name: "nil pool with empty slice", repo: NewTimetableRepository(nil), classIDs: []string{}},
		{name: "nil receiver with empty slice", repo: nil, classIDs: []string{}},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			list, err := tc.repo.ListDateOverridesByClasses(ctx, tc.classIDs, "2026-04-01", "2026-04-15")
			if err != nil {
				t.Fatalf("expected nil error for empty classIDs, got %v", err)
			}
			if list == nil {
				t.Fatalf("expected non-nil empty slice, got nil")
			}
			if len(list) != 0 {
				t.Fatalf("expected 0 items, got %d", len(list))
			}
			raw, err := json.Marshal(list)
			if err != nil {
				t.Fatalf("json.Marshal failed: %v", err)
			}
			if string(raw) != "[]" {
				t.Fatalf("expected JSON [], got %s", string(raw))
			}
		})
	}
}

func TestTimetableRepository_ListDateOverridesByClasses_NilPoolError(t *testing.T) {
	ctx := context.Background()

	for _, repo := range []*TimetableRepository{nil, NewTimetableRepository(nil)} {
		list, err := repo.ListDateOverridesByClasses(ctx, []string{"cls_1"}, "2026-04-01", "2026-04-01")
		if err == nil {
			t.Fatalf("expected DB_UNAVAILABLE error for nil pool, got nil (list=%v)", list)
		}
		if apiErr, ok := errors.AsType[*apierror.AppError](err); !ok || apiErr.Code != "DB_UNAVAILABLE" {
			t.Fatalf("expected apierror DB_UNAVAILABLE, got %T: %v", err, err)
		}
	}
}

func TestBuildDateOverridesByClassesQuery(t *testing.T) {
	classIDs := []string{"cls_a", "cls_b"}
	wantOrder := "ORDER BY o.override_date ASC, o.start_time ASC, o.created_at ASC"

	t.Run("single day when fromDate equals toDate", func(t *testing.T) {
		sql, args := buildDateOverridesByClassesQuery(classIDs, " 2026-04-10 ", "2026-04-10")
		if !strings.HasPrefix(sql, timetableOverrideJoinSelect) {
			t.Fatalf("expected query to reuse timetableOverrideJoinSelect")
		}
		wantSuffix := " WHERE o.class_id = ANY($1) AND o.override_date = $2 " + wantOrder
		if !strings.HasSuffix(sql, wantSuffix) {
			t.Fatalf("unexpected SQL suffix:\ngot:  %s\nwant: %s", sql, wantSuffix)
		}
		if len(args) != 2 {
			t.Fatalf("expected 2 args, got %d: %#v", len(args), args)
		}
		if !reflect.DeepEqual(args[0], classIDs) || args[1] != "2026-04-10" {
			t.Fatalf("unexpected args: %#v", args)
		}
	})

	t.Run("date range when fromDate differs from toDate", func(t *testing.T) {
		sql, args := buildDateOverridesByClassesQuery(classIDs, "2026-04-03", "2026-04-24")
		wantSuffix := " WHERE o.class_id = ANY($1) AND o.override_date >= $2 AND o.override_date <= $3 " + wantOrder
		if !strings.HasSuffix(sql, wantSuffix) {
			t.Fatalf("unexpected SQL suffix:\ngot:  %s\nwant: %s", sql, wantSuffix)
		}
		if len(args) != 3 {
			t.Fatalf("expected 3 args, got %d: %#v", len(args), args)
		}
		if !reflect.DeepEqual(args[0], classIDs) || args[1] != "2026-04-03" || args[2] != "2026-04-24" {
			t.Fatalf("unexpected args: %#v", args)
		}
	})

	t.Run("only fromDate set", func(t *testing.T) {
		sql, args := buildDateOverridesByClassesQuery(classIDs, "2026-04-03", "")
		wantSuffix := " WHERE o.class_id = ANY($1) AND o.override_date >= $2 " + wantOrder
		if !strings.HasSuffix(sql, wantSuffix) {
			t.Fatalf("unexpected SQL suffix:\ngot:  %s\nwant: %s", sql, wantSuffix)
		}
		if len(args) != 2 || args[1] != "2026-04-03" {
			t.Fatalf("unexpected args: %#v", args)
		}
	})

	t.Run("only toDate set", func(t *testing.T) {
		sql, args := buildDateOverridesByClassesQuery(classIDs, "", "2026-04-24")
		wantSuffix := " WHERE o.class_id = ANY($1) AND o.override_date <= $2 " + wantOrder
		if !strings.HasSuffix(sql, wantSuffix) {
			t.Fatalf("unexpected SQL suffix:\ngot:  %s\nwant: %s", sql, wantSuffix)
		}
		if len(args) != 2 || args[1] != "2026-04-24" {
			t.Fatalf("unexpected args: %#v", args)
		}
	})

	t.Run("neither date set", func(t *testing.T) {
		sql, args := buildDateOverridesByClassesQuery(classIDs, "", "")
		wantSuffix := " WHERE o.class_id = ANY($1) " + wantOrder
		if !strings.HasSuffix(sql, wantSuffix) {
			t.Fatalf("unexpected SQL suffix:\ngot:  %s\nwant: %s", sql, wantSuffix)
		}
		if len(args) != 1 {
			t.Fatalf("expected 1 arg, got %d: %#v", len(args), args)
		}
	})
}

func TestScanTimetableDateOverride_FieldsAndISOFormatting(t *testing.T) {
	loc := time.FixedZone("CST", 8*3600)
	createdAt := time.Date(2026, 4, 10, 16, 30, 45, 123000000, loc)
	updatedAt := time.Date(2026, 4, 10, 17, 15, 0, 456000000, loc)
	baseSlotID := "slot_01"
	lessonPlanID := "lp_01"

	respondedAt := time.Date(2026, 4, 10, 18, 0, 0, 0, loc)
	feedbackAt := time.Date(2026, 4, 11, 9, 0, 0, 0, loc)
	row := fakeTimetableOverrideRow{
		values: []any{
			"tov_01", "sch_01", "cls_01",
			"初二(1)班", "Grade 8 Class 1",
			&baseSlotID, "2026-04-11", "substitute",
			"usr_t2", "王老师", "Ms. Wang",
			"第1节", "08:00", "08:45", "数学", "302", "教研代课",
			&lessonPlanID, "重点讲解例题 2",
			"accepted", &respondedAt,
			"已完成例题 2 讲解", "练习册 P18", "课堂纪律良好",
			&feedbackAt,
			"usr_admin", createdAt, updatedAt,
		},
	}

	got, err := scanTimetableDateOverride(row)
	if err != nil {
		t.Fatalf("scanTimetableDateOverride failed: %v", err)
	}
	if got.HandoverStatus != "accepted" || got.PostClassProgress != "已完成例题 2 讲解" || got.PostClassHomework != "练习册 P18" || got.PostClassNotes != "课堂纪律良好" {
		t.Fatalf("unexpected handover closure fields: %+v", got)
	}
	if got.HandoverRespondedAt == nil || got.FeedbackSubmittedAt == nil {
		t.Fatalf("expected handoverRespondedAt and feedbackSubmittedAt to be populated, got %+v", got)
	}
	if got.ID != "tov_01" || got.SchoolID != "sch_01" || got.ClassID != "cls_01" {
		t.Fatalf("unexpected identity fields: %+v", got)
	}
	if got.ClassName != "初二(1)班" || got.ClassNameEn != "Grade 8 Class 1" {
		t.Fatalf("unexpected class name fields: %+v", got)
	}
	if got.BaseSlotID == nil || *got.BaseSlotID != baseSlotID {
		t.Fatalf("unexpected baseSlotId: %v", got.BaseSlotID)
	}
	if got.LessonPlanID == nil || *got.LessonPlanID != lessonPlanID || got.HandoverNote != "重点讲解例题 2" {
		t.Fatalf("unexpected handover fields: lessonPlanId=%v handoverNote=%q", got.LessonPlanID, got.HandoverNote)
	}
	if got.OverrideDate != "2026-04-11" || got.OverrideType != "substitute" {
		t.Fatalf("unexpected override date/type: %+v", got)
	}
	if got.TeacherUserID != "usr_t2" || got.TeacherName != "王老师" || got.TeacherNameEn != "Ms. Wang" {
		t.Fatalf("unexpected teacher fields: %+v", got)
	}
	if got.PeriodLabel != "第1节" || got.StartTime != "08:00" || got.EndTime != "08:45" ||
		got.Subject != "数学" || got.Room != "302" || got.Reason != "教研代课" || got.CreatedBy != "usr_admin" {
		t.Fatalf("unexpected schedule fields: %+v", got)
	}
	if got.CreatedAt != "2026-04-10T08:30:45.123Z" {
		t.Fatalf("expected UTC ISO CreatedAt 2026-04-10T08:30:45.123Z, got %q", got.CreatedAt)
	}
	if got.UpdatedAt != "2026-04-10T09:15:00.456Z" {
		t.Fatalf("expected UTC ISO UpdatedAt 2026-04-10T09:15:00.456Z, got %q", got.UpdatedAt)
	}

	scanErr := errors.New("scan failure")
	if _, err := scanTimetableDateOverride(fakeTimetableOverrideRow{err: scanErr}); !errors.Is(err, scanErr) {
		t.Fatalf("expected scan error to propagate, got %v", err)
	}
}

func TestTimetableRepository_ListDateOverridesByClasses_PG(t *testing.T) {
	pool, _ := openTracedTestPool(t)
	ctx := context.Background()
	repo := NewTimetableRepository(pool)

	suffix := fmt.Sprintf("ttov_%d", time.Now().UnixNano())
	schoolID := "sch_" + suffix
	teacherID := "usr_t_" + suffix
	class1ID := "cls1_" + suffix
	class2ID := "cls2_" + suffix
	classOtherID := "cls3_" + suffix

	if _, err := pool.Exec(ctx,
		`INSERT INTO schools (id, code, name, name_en) VALUES ($1, $2, '测试学校', 'Test School')`,
		schoolID, "code_"+suffix,
	); err != nil {
		t.Fatalf("insert school: %v", err)
	}
	if _, err := pool.Exec(ctx,
		`INSERT INTO users (id, school_id, email, display_name, display_name_en, role)
		 VALUES ($1, $2, $3, '李老师', 'Mr. Li', 'teacher')`,
		teacherID, schoolID, teacherID+"@test.edu",
	); err != nil {
		t.Fatalf("insert user: %v", err)
	}
	for _, c := range []struct{ id, zh, en string }{
		{class1ID, "八年级一班", "Grade 8 Class 1"},
		{class2ID, "八年级二班", "Grade 8 Class 2"},
		{classOtherID, "八年级三班", "Grade 8 Class 3"},
	} {
		if _, err := pool.Exec(ctx,
			`INSERT INTO grades_classes (id, school_id, stage, grade_level, class_name, class_name_en, subject, academic_year, homeroom_teacher_id)
			 VALUES ($1, $2, 'middle', 8, $3, $4, '数学', '2025-2026', $5)`,
			c.id, schoolID, c.zh, c.en, teacherID,
		); err != nil {
			t.Fatalf("insert class %s: %v", c.id, err)
		}
	}

	t1 := time.Date(2026, 4, 1, 8, 0, 0, 100000000, time.UTC)
	t2 := time.Date(2026, 4, 1, 8, 5, 0, 200000000, time.UTC)

	seedRows := []struct {
		id, classID, date, start, end, subject string
		createdAt                              time.Time
	}{
		{"ov_day1_late_" + suffix, class1ID, "2026-04-10", "08:00", "08:45", "物理", t2},
		{"ov_day1_early_" + suffix, class2ID, "2026-04-10", "08:00", "08:45", "数学", t1},
		{"ov_day2_" + suffix, class1ID, "2026-04-12", "09:00", "09:45", "英语", t1},
		{"ov_out_of_range_" + suffix, class1ID, "2026-04-30", "10:00", "10:45", "化学", t1},
		{"ov_other_class_" + suffix, classOtherID, "2026-04-10", "08:00", "08:45", "历史", t1},
	}
	for _, r := range seedRows {
		if _, err := pool.Exec(ctx,
			`INSERT INTO timetable_date_overrides
			 (id, school_id, class_id, base_slot_id, override_date, override_type, teacher_user_id, period_label, start_time, end_time, subject, room, reason, created_by, created_at, updated_at)
			 VALUES ($1, $2, $3, NULL, $4, 'substitute', $5, '第1节', $6, $7, $8, '301', '调课', $5, $9, $9)`,
			r.id, schoolID, r.classID, r.date, teacherID, r.start, r.end, r.subject, r.createdAt,
		); err != nil {
			t.Fatalf("insert override %s: %v", r.id, err)
		}
	}

	// 1. Single-day query across two classes
	singleDay, err := repo.ListDateOverridesByClasses(ctx, []string{class1ID, class2ID}, "2026-04-10", "2026-04-10")
	if err != nil {
		t.Fatalf("ListDateOverridesByClasses single-day failed: %v", err)
	}
	if len(singleDay) != 2 {
		t.Fatalf("expected 2 single-day overrides, got %d: %+v", len(singleDay), singleDay)
	}
	if singleDay[0].ID != "ov_day1_early_"+suffix || singleDay[1].ID != "ov_day1_late_"+suffix {
		t.Fatalf("expected created_at ASC tie-breaking, got [%s, %s]", singleDay[0].ID, singleDay[1].ID)
	}
	if singleDay[0].ClassName != "八年级二班" || singleDay[0].TeacherName != "李老师" || singleDay[0].CreatedAt != FormatISO(t1) {
		t.Fatalf("unexpected joined/formatted fields: %+v", singleDay[0])
	}

	// 2. Date-range query across two classes
	rangeList, err := repo.ListDateOverridesByClasses(ctx, []string{class1ID, class2ID}, "2026-04-09", "2026-04-15")
	if err != nil {
		t.Fatalf("ListDateOverridesByClasses range failed: %v", err)
	}
	if len(rangeList) != 3 {
		t.Fatalf("expected 3 range overrides, got %d: %+v", len(rangeList), rangeList)
	}
	if rangeList[2].ID != "ov_day2_"+suffix {
		t.Fatalf("expected third item to be 2026-04-12 override, got %s", rangeList[2].ID)
	}
}

func TestTimetableRepository_LessonPlanValidationAndHandoverQueries(t *testing.T) {
	t.Run("ValidateSchoolLessonPlan fails closed on empty required fields", func(t *testing.T) {
		if _, _, ok := buildValidateSchoolLessonPlanQuery(LessonPlanOverrideValidationInput{
			SchoolID: "sch_1", ClassID: "cls_1", LessonPlanID: "lp_1", ActorUserID: "", ActorRole: "teacher",
		}); ok {
			t.Fatalf("expected fail-closed when ActorUserID is empty")
		}
		if _, _, ok := buildValidateSchoolLessonPlanQuery(LessonPlanOverrideValidationInput{
			SchoolID: "", ClassID: "cls_1", LessonPlanID: "lp_1", ActorUserID: "usr_1", ActorRole: "teacher",
		}); ok {
			t.Fatalf("expected fail-closed when SchoolID is empty")
		}
	})

	t.Run("ValidateSchoolLessonPlan teacher SQL enforces teacher_user_id and class_id consistency", func(t *testing.T) {
		sql, args, ok := buildValidateSchoolLessonPlanQuery(LessonPlanOverrideValidationInput{
			SchoolID: "sch_1", ClassID: "cls_1", LessonPlanID: "lp_1", ActorUserID: "tch_1", ActorRole: "teacher",
		})
		if !ok || len(args) != 4 {
			t.Fatalf("unexpected teacher query build: ok=%v args=%#v", ok, args)
		}
		for _, want := range []string{"deleted_at IS NULL", "teacher_user_id = $4", "class_id IS NULL OR BTRIM(class_id) = '' OR class_id = $3"} {
			if !strings.Contains(sql, want) {
				t.Fatalf("expected teacher SQL to contain %q, got:\n%s", want, sql)
			}
		}
	})

	t.Run("ValidateSchoolLessonPlan admin SQL enforces target class or base slot teacher", func(t *testing.T) {
		sql, args, ok := buildValidateSchoolLessonPlanQuery(LessonPlanOverrideValidationInput{
			SchoolID: "sch_1", ClassID: "cls_1", LessonPlanID: "lp_1", ActorUserID: "adm_1", ActorRole: "admin", BaseSlotTeacherID: "tch_orig",
		})
		if !ok || len(args) != 5 {
			t.Fatalf("unexpected admin query build: ok=%v args=%#v", ok, args)
		}
		for _, want := range []string{"class_id = $3", "$5 <> '' AND teacher_user_id = $5", "deleted_at IS NULL"} {
			if !strings.Contains(sql, want) {
				t.Fatalf("expected admin SQL to contain %q, got:\n%s", want, sql)
			}
		}
	})

	t.Run("Handover explicit and fallback queries enforce creator ownership and fail closed", func(t *testing.T) {
		lpID := "lp_1"
		bsID := "slot_1"
		if _, _, ok := buildHandoverExplicitLessonPlanQuery(HandoverLessonPlanQuery{
			SchoolID: "sch_1", ClassID: "cls_1", ExplicitLessonPlanID: &lpID, CreatedBy: "",
		}); ok {
			t.Fatalf("expected explicit handover query to fail closed when CreatedBy is empty")
		}

		expSQL, expArgs, ok := buildHandoverExplicitLessonPlanQuery(HandoverLessonPlanQuery{
			SchoolID: "sch_1", ClassID: "cls_1", ExplicitLessonPlanID: &lpID, BaseSlotID: &bsID, CreatedBy: "tch_1",
		})
		if !ok || len(expArgs) != 5 {
			t.Fatalf("unexpected explicit handover query: ok=%v args=%#v", ok, expArgs)
		}
		for _, want := range []string{"lp.school_id = $2", "lp.deleted_at IS NULL", "lp.teacher_user_id = $5", "creator.role = 'admin'", "lp.class_id = $3"} {
			if !strings.Contains(expSQL, want) {
				t.Fatalf("expected explicit handover SQL to contain %q, got:\n%s", want, expSQL)
			}
		}

		fbSQL, fbArgs, ok := buildHandoverFallbackLessonPlanQuery(HandoverLessonPlanQuery{
			SchoolID: "sch_1", ClassID: "cls_1", Subject: "数学", BaseSlotID: &bsID, CreatedBy: "tch_1",
		}, true)
		if !ok || len(fbArgs) != 5 {
			t.Fatalf("unexpected fallback handover query: ok=%v args=%#v", ok, fbArgs)
		}
		for _, want := range []string{"lp.class_id = $3", "LOWER(TRIM(lp.subject)) = LOWER($1)", "lp.teacher_user_id = $5", "creator.role = 'admin'"} {
			if !strings.Contains(fbSQL, want) {
				t.Fatalf("expected fallback handover SQL to contain %q, got:\n%s", want, fbSQL)
			}
		}
	})
}

func TestTimetableRepository_ListSchoolTeacherSubjects_QueryAndGuards(t *testing.T) {
	ctx := context.Background()

	t.Run("SQL queries subjects_courses.name_zh instead of nonexistent sc.subject", func(t *testing.T) {
		if strings.Contains(listSchoolTeacherSubjectsQuery, "sc.subject") {
			t.Fatalf("listSchoolTeacherSubjectsQuery must not reference nonexistent column sc.subject:\n%s", listSchoolTeacherSubjectsQuery)
		}
		for _, want := range []string{
			"FROM subjects_courses sc",
			"sc.name_zh",
			"sc.name_en",
			"FROM class_timetable_slots ts",
			"FROM class_teachers ct",
		} {
			if !strings.Contains(listSchoolTeacherSubjectsQuery, want) {
				t.Fatalf("expected listSchoolTeacherSubjectsQuery to contain %q, got:\n%s", want, listSchoolTeacherSubjectsQuery)
			}
		}
	})

	t.Run("empty schoolID returns empty map without hitting DB", func(t *testing.T) {
		repo := NewTimetableRepository(nil)
		got, err := repo.ListSchoolTeacherSubjects(ctx, "   ")
		if err != nil {
			t.Fatalf("expected nil error for empty schoolID, got %v", err)
		}
		if got == nil || len(got) != 0 {
			t.Fatalf("expected non-nil empty map, got %#v", got)
		}
	})

	t.Run("nil pool returns DB_UNAVAILABLE for non-empty schoolID", func(t *testing.T) {
		repo := NewTimetableRepository(nil)
		_, err := repo.ListSchoolTeacherSubjects(ctx, "sch_demo")
		if err == nil {
			t.Fatalf("expected DB_UNAVAILABLE error for nil pool")
		}
		if apiErr, ok := errors.AsType[*apierror.AppError](err); !ok || apiErr.Code != "DB_UNAVAILABLE" {
			t.Fatalf("expected DB_UNAVAILABLE, got %T: %v", err, err)
		}
	})
}
