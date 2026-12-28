package service

import (
	"context"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/db"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/storage"
)

func TestLessonPlanSharingAndPacingValidators(t *testing.T) {
	strPtr := func(s string) *string { return &s }
	intPtr := func(v int) *int { return &v }

	if vis, err := normalizeLessonPlanVisibility(nil, "private"); err != nil || vis != "private" {
		t.Fatalf("expected default private visibility, got %q err=%v", vis, err)
	}
	if vis, err := normalizeLessonPlanVisibility(strPtr("SCHOOL"), "private"); err != nil || vis != "school" {
		t.Fatalf("expected normalized school visibility, got %q err=%v", vis, err)
	}
	if _, err := normalizeLessonPlanVisibility(strPtr("public_world"), "private"); err == nil {
		t.Fatalf("expected invalid visibility to fail validation")
	}

	if st, err := normalizeLessonPlanPacingStatus(strPtr("taught"), "planned"); err != nil || st != "taught" {
		t.Fatalf("expected taught pacingStatus, got %q err=%v", st, err)
	}
	if _, err := normalizeLessonPlanPacingStatus(strPtr("archived"), "planned"); err == nil {
		t.Fatalf("expected invalid pacingStatus to fail validation")
	}

	if d, provided, err := parseOptionalDateOnly(strPtr("2026-09-14")); err != nil || !provided || d == nil || *d != "2026-09-14" {
		t.Fatalf("expected valid date 2026-09-14, got d=%v provided=%v err=%v", d, provided, err)
	}
	if d, provided, err := parseOptionalDateOnly(strPtr("")); err != nil || !provided || d != nil {
		t.Fatalf("expected empty date to clear value, got d=%v provided=%v err=%v", d, provided, err)
	}
	if _, _, err := parseOptionalDateOnly(strPtr("2026/09/14")); err == nil {
		t.Fatalf("expected invalid date format to fail validation")
	}

	if w, provided, err := normalizeOptionalPacingWeek(intPtr(12)); err != nil || !provided || w == nil || *w != 12 {
		t.Fatalf("expected week 12, got w=%v provided=%v err=%v", w, provided, err)
	}
	if w, provided, err := normalizeOptionalPacingWeek(intPtr(0)); err != nil || !provided || w != nil {
		t.Fatalf("expected 0 week to clear value, got w=%v provided=%v err=%v", w, provided, err)
	}
	if _, _, err := normalizeOptionalPacingWeek(intPtr(53)); err == nil {
		t.Fatalf("expected week 53 to fail validation")
	}
}

func TestLessonPlanSharingCloningPacingAndSearch(t *testing.T) {
	testDSN := strings.TrimSpace(os.Getenv("TEST_DATABASE_URL"))
	if testDSN == "" {
		t.Skip("TEST_DATABASE_URL is not set; skipping PostgreSQL 16 lesson plan sharing/pacing integration test")
	}

	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()

	pool, err := pgxpool.New(ctx, testDSN)
	if err != nil {
		t.Fatalf("connect test db: %v", err)
	}
	defer pool.Close()

	if _, err := db.RunMigrations(ctx, pool, filepath.Join("..", "..", "migrations")); err != nil {
		t.Fatalf("run migrations: %v", err)
	}

	sfx := auth.NewID("lpsp", 6)
	schoolA := "sch_a_" + sfx
	schoolB := "sch_b_" + sfx
	classA1 := "cls_a1_" + sfx
	classA2 := "cls_a2_" + sfx
	classB1 := "cls_b1_" + sfx

	teacherA1 := &auth.AuthUser{ID: "usr_ta1_" + sfx, SchoolID: schoolA, Role: "teacher", DisplayName: "张教研", DisplayNameEn: "Teacher A1", Email: "ta1_" + sfx + "@test.edu"}
	teacherA2 := &auth.AuthUser{ID: "usr_ta2_" + sfx, SchoolID: schoolA, Role: "teacher", DisplayName: "李协作", DisplayNameEn: "Teacher A2", Email: "ta2_" + sfx + "@test.edu"}
	teacherA3 := &auth.AuthUser{ID: "usr_ta3_" + sfx, SchoolID: schoolA, Role: "teacher", DisplayName: "王同校", DisplayNameEn: "Teacher A3", Email: "ta3_" + sfx + "@test.edu"}
	teacherB1 := &auth.AuthUser{ID: "usr_tb1_" + sfx, SchoolID: schoolB, Role: "teacher", DisplayName: "赵外校", DisplayNameEn: "Teacher B1", Email: "tb1_" + sfx + "@test.edu"}

	// Seed schools, users, classes, collaborator
	for _, sc := range []struct{ id, name, code string }{
		{schoolA, "实验中学A", "SCH-A-" + sfx},
		{schoolB, "实验中学B", "SCH-B-" + sfx},
	} {
		if _, err := pool.Exec(ctx, `INSERT INTO schools (id, name, name_en, code) VALUES ($1, $2, $2, $3)`, sc.id, sc.name, sc.code); err != nil {
			t.Fatalf("seed school %s: %v", sc.id, err)
		}
	}
	for _, u := range []*auth.AuthUser{teacherA1, teacherA2, teacherA3, teacherB1} {
		if _, err := pool.Exec(ctx,
			`INSERT INTO users (id, school_id, role, display_name, display_name_en, email, status) VALUES ($1, $2, $3, $4, $5, $6, 'active')`,
			u.ID, u.SchoolID, u.Role, u.DisplayName, u.DisplayNameEn, u.Email,
		); err != nil {
			t.Fatalf("seed user %s: %v", u.ID, err)
		}
	}
	for _, cl := range []struct{ id, school, teacher, name string }{
		{classA1, schoolA, teacherA1.ID, "初二1班"},
		{classA2, schoolA, teacherA3.ID, "初二2班"},
		{classB1, schoolB, teacherB1.ID, "外校初二1班"},
	} {
		if _, err := pool.Exec(ctx,
			`INSERT INTO grades_classes (id, school_id, stage, grade_level, class_name, class_name_en, homeroom_teacher_id, subject, academic_year) VALUES ($1, $2, 'middle', 8, $3, $3, $4, '数学', '2025-2026')`,
			cl.id, cl.school, cl.name, cl.teacher,
		); err != nil {
			t.Fatalf("seed class %s: %v", cl.id, err)
		}
	}
	// Add teacherA2 as collaborator on classA1
	if _, err := pool.Exec(ctx,
		`INSERT INTO class_teachers (id, class_id, teacher_user_id, role, subject_label, added_by) VALUES ($1, $2, $3, 'subject_teacher', '数学', $4)`,
		"ct_"+sfx, classA1, teacherA2.ID, teacherA1.ID,
	); err != nil {
		t.Fatalf("seed class_teachers: %v", err)
	}

	// Pick a seeded textbook + chapter for pacing verification
	var tbID, chID string
	if err := pool.QueryRow(ctx, `SELECT textbook_id, id FROM textbook_chapters WHERE node_type = 'section' LIMIT 1`).Scan(&tbID, &chID); err != nil {
		t.Fatalf("find seeded textbook chapter: %v", err)
	}

	asgRepo := repository.NewAssignmentRepository(pool)
	classRepo := repository.NewClassRepository(pool)
	commRepo := repository.NewCommunicationRepository(pool)
	searchRepo := repository.NewSearchRepository(pool)
	store, err := storage.NewLocalStorage(t.TempDir())
	if err != nil {
		t.Fatalf("init disk store: %v", err)
	}
	asgSvc := NewAssignmentService(asgRepo, classRepo, commRepo, store)

	strPtr := func(s string) *string { return &s }
	intPtr := func(v int) *int { return &v }
	uniqueTopic := "教研共享二次函数_" + sfx

	// 1. Teacher A1 creates a class-visible lesson plan with pacing metadata
	created, err := asgSvc.CreateLessonPlan(ctx, teacherA1, LessonPlanInput{
		ClassID:       &classA1,
		Stage:         "middle",
		GradeLevel:    8,
		Subject:       "数学",
		Topic:         uniqueTopic,
		Notes:         "核心推导步骤",
		TextbookID:    &tbID,
		ChapterID:     &chID,
		Visibility:    strPtr("class"),
		ScheduledDate: strPtr("2026-09-14"),
		PacingWeek:    intPtr(3),
		PacingStatus:  strPtr("ready"),
	})
	if err != nil {
		t.Fatalf("CreateLessonPlan failed: %v", err)
	}
	if created.Visibility != "class" || created.PacingStatus != "ready" || created.ScheduledDate == nil || *created.ScheduledDate != "2026-09-14" {
		t.Fatalf("unexpected created lesson plan sharing/pacing fields: %+v", created)
	}

	// 2. Class collaborator teacherA2 can see it in scope=class and global search
	classShared, err := asgSvc.ListLessonPlans(ctx, teacherA2, classA1, "class")
	if err != nil {
		t.Fatalf("ListLessonPlans(teacherA2, class) failed: %v", err)
	}
	foundInClass := false
	for _, item := range classShared {
		if item.ID == created.ID && item.TeacherName == teacherA1.DisplayName {
			foundInClass = true
		}
	}
	if !foundInClass {
		t.Fatalf("expected class collaborator teacherA2 to see class-shared plan %s", created.ID)
	}

	searchResA2, err := searchRepo.Search(ctx, teacherA2, repository.SearchParams{
		Query: uniqueTopic,
		Limit: 10,
		Types: []repository.SearchEntityType{repository.SearchEntityLessonPlan},
	})
	if err != nil {
		t.Fatalf("Search(teacherA2) failed: %v", err)
	}
	foundInSearchA2 := false
	for _, g := range searchResA2.Groups {
		for _, it := range g.Items {
			if it.EntityType == repository.SearchEntityLessonPlan && it.ID == created.ID {
				foundInSearchA2 = true
			}
		}
	}
	if !foundInSearchA2 {
		t.Fatalf("expected class collaborator teacherA2 to find class-shared plan in global search")
	}

	// 3. Teacher A2 clones it -> private copy owned by A2 with sourcePlanId = created.ID
	clonedByA2, err := asgSvc.CloneLessonPlan(ctx, teacherA2, created.ID, CloneLessonPlanInput{ClassID: &classA1})
	if err != nil {
		t.Fatalf("CloneLessonPlan(teacherA2) failed: %v", err)
	}
	if clonedByA2.TeacherUserID != teacherA2.ID || clonedByA2.Visibility != "private" || clonedByA2.SourcePlanID == nil || *clonedByA2.SourcePlanID != created.ID {
		t.Fatalf("unexpected cloned plan metadata: %+v", clonedByA2)
	}

	// 4. Teacher A2 CANNOT update or delete A1's original plan
	_, err = asgSvc.UpdateLessonPlan(ctx, teacherA2, created.ID, LessonPlanInput{Topic: "篡改标题"})
	assertAPIErrorStatus(t, err, http.StatusForbidden, "UpdateLessonPlan by non-owner collaborator")
	err = asgSvc.DeleteLessonPlan(ctx, teacherA2, created.ID)
	assertAPIErrorStatus(t, err, http.StatusForbidden, "DeleteLessonPlan by non-owner collaborator")

	// 5. Same-school non-collaborator teacherA3 cannot clone class-scoped plan yet
	_, err = asgSvc.CloneLessonPlan(ctx, teacherA3, created.ID, CloneLessonPlanInput{ClassID: &classA2})
	assertAPIErrorStatus(t, err, http.StatusForbidden, "CloneLessonPlan class-scoped by non-collaborator")

	// 6. Teacher A1 updates visibility to school -> teacherA3 can list, search, and clone; cross-school teacherB1 still forbidden
	updated, err := asgSvc.UpdateLessonPlan(ctx, teacherA1, created.ID, LessonPlanInput{
		Visibility:   strPtr("school"),
		PacingStatus: strPtr("taught"),
	})
	if err != nil {
		t.Fatalf("UpdateLessonPlan(school) failed: %v", err)
	}
	if updated.Visibility != "school" || updated.PacingStatus != "taught" {
		t.Fatalf("expected visibility=school & pacingStatus=taught, got %+v", updated)
	}

	schoolShared, err := asgSvc.ListLessonPlans(ctx, teacherA3, "", "school")
	if err != nil {
		t.Fatalf("ListLessonPlans(teacherA3, school) failed: %v", err)
	}
	foundInSchool := false
	for _, item := range schoolShared {
		if item.ID == created.ID {
			foundInSchool = true
		}
	}
	if !foundInSchool {
		t.Fatalf("expected same-school teacherA3 to discover school-shared plan")
	}

	clonedByA3, err := asgSvc.CloneLessonPlan(ctx, teacherA3, created.ID, CloneLessonPlanInput{ClassID: &classA2})
	if err != nil {
		t.Fatalf("CloneLessonPlan(teacherA3, school-shared) failed: %v", err)
	}
	if clonedByA3.TeacherUserID != teacherA3.ID || clonedByA3.SourcePlanID == nil || *clonedByA3.SourcePlanID != created.ID {
		t.Fatalf("unexpected clonedByA3: %+v", clonedByA3)
	}

	// Cross-school teacherB1 must NOT see or clone A1's school plan
	schoolSharedB, err := asgSvc.ListLessonPlans(ctx, teacherB1, "", "school")
	if err != nil {
		t.Fatalf("ListLessonPlans(teacherB1, school) failed: %v", err)
	}
	for _, item := range schoolSharedB {
		if item.ID == created.ID {
			t.Fatalf("cross-school tenant leak: teacherB1 saw schoolA plan %s", created.ID)
		}
	}
	_, err = asgSvc.CloneLessonPlan(ctx, teacherB1, created.ID, CloneLessonPlanInput{ClassID: &classB1})
	assertAPIErrorStatus(t, err, http.StatusForbidden, "CloneLessonPlan cross-school")

	// 7. Pacing aggregation returns scheduledDate, pacingWeek, pacingStatus, and lessonPlanCount
	pacingRes, err := asgSvc.GetLessonPlanPacing(ctx, teacherA1, classA1, tbID)
	if err != nil {
		t.Fatalf("GetLessonPlanPacing failed: %v", err)
	}
	matchedCh := false
	for _, ch := range pacingRes.Chapters {
		if ch.ChapterID == chID {
			matchedCh = true
			if ch.LessonPlanCount < 1 {
				t.Fatalf("expected lessonPlanCount >= 1 for chapter %s, got %d", chID, ch.LessonPlanCount)
			}
		}
	}
	if !matchedCh {
		t.Fatalf("expected chapter %s in pacing response", chID)
	}
}
