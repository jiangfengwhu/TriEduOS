package agent

import (
	"context"
	"errors"
	"net/http"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/db"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

func TestGuardsNoLegacyBrokenTableReferences(t *testing.T) {
	raw, err := os.ReadFile("guards.go")
	if err != nil {
		t.Fatalf("读取 guards.go 失败: %v", err)
	}
	content := string(raw)
	if strings.Contains(content, "FROM courses") {
		t.Errorf("guards.go 不得再查询不存在的 courses 表")
	}
	if strings.Contains(content, "FROM timetable_slots") {
		t.Errorf("guards.go 不得再查询不存在的 timetable_slots 表")
	}
}

func TestAssertCanReadClass_DBUnavailableExplicitError(t *testing.T) {
	execCtx := &ToolExecutionContext{
		User:     &auth.AuthUser{ID: "t1", SchoolID: "sch_1", Role: "teacher"},
		Services: &ServiceBundle{Pool: nil},
	}
	err := AssertCanReadClass(context.Background(), execCtx, "cls_1")
	status, code, _ := ExtractErrorInfo(err)
	if status != http.StatusServiceUnavailable || code != "DB_UNAVAILABLE" {
		t.Fatalf("数据库连接池缺失时应显式返回 503 DB_UNAVAILABLE，实际 status=%d code=%s err=%v", status, code, err)
	}
}

func TestGuardsNilContextAndServiceDefensiveChecks(t *testing.T) {
	ctx := context.Background()

	t.Run("AssertClassInSchool_nil_execCtx", func(t *testing.T) {
		_, err := AssertClassInSchool(ctx, nil, "cls_1")
		status, code, _ := ExtractErrorInfo(err)
		if status != http.StatusServiceUnavailable || code != "DB_UNAVAILABLE" {
			t.Fatalf("expected 503 DB_UNAVAILABLE, got status=%d code=%s err=%v", status, code, err)
		}
	})

	t.Run("AssertTeacherOwnsClass_nil_execCtx", func(t *testing.T) {
		err := AssertTeacherOwnsClass(ctx, nil, "cls_1")
		status, code, _ := ExtractErrorInfo(err)
		if status != http.StatusUnauthorized || code != "UNAUTHORIZED" {
			t.Fatalf("expected 401 UNAUTHORIZED, got status=%d code=%s err=%v", status, code, err)
		}
	})

	t.Run("AssertTeacherOwnsClass_nil_services", func(t *testing.T) {
		err := AssertTeacherOwnsClass(ctx, &ToolExecutionContext{
			User: &auth.AuthUser{ID: "t1", SchoolID: "sch_1", Role: "teacher"},
		}, "cls_1")
		status, code, _ := ExtractErrorInfo(err)
		if status != http.StatusServiceUnavailable || code != "DB_UNAVAILABLE" {
			t.Fatalf("expected 503 DB_UNAVAILABLE, got status=%d code=%s err=%v", status, code, err)
		}
	})

	t.Run("AssertParentLinkedToChild_nil_execCtx", func(t *testing.T) {
		err := AssertParentLinkedToChild(ctx, nil, "stu_1")
		status, code, _ := ExtractErrorInfo(err)
		if status != http.StatusUnauthorized || code != "UNAUTHORIZED" {
			t.Fatalf("expected 401 UNAUTHORIZED, got status=%d code=%s err=%v", status, code, err)
		}
	})

	t.Run("AssertStudentTargetAccess_nil_execCtx", func(t *testing.T) {
		_, err := AssertStudentTargetAccess(ctx, nil, "stu_1")
		status, code, _ := ExtractErrorInfo(err)
		if status != http.StatusUnauthorized || code != "UNAUTHORIZED" {
			t.Fatalf("expected 401 UNAUTHORIZED, got status=%d code=%s err=%v", status, code, err)
		}
	})
}

func TestAgentGuardsCollaboratorAccess_PGIntegration(t *testing.T) {
	dsn := strings.TrimSpace(os.Getenv("TEST_DATABASE_URL"))
	if dsn == "" {
		t.Skip("未设置 TEST_DATABASE_URL，跳过 PostgreSQL 16 AI 守卫协作者集成测试")
	}

	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()

	pool, err := pgxpool.New(ctx, dsn)
	if err != nil {
		t.Fatalf("连接测试数据库失败: %v", err)
	}
	t.Cleanup(pool.Close)

	if _, err := db.RunMigrations(ctx, pool, ""); err != nil {
		t.Fatalf("执行数据库迁移失败: %v", err)
	}

	suffix := auth.NewID("w22g", 6)
	schoolA := "sch_ga_" + suffix
	schoolB := "sch_gb_" + suffix
	classA := "cls_ga_" + suffix

	homeroomID := "t_ghr_" + suffix
	subjectTeacherID := "t_gsub_" + suffix
	assistantID := "t_gast_" + suffix
	timetableTeacherID := "t_gtt_" + suffix
	otherTeacherID := "t_goth_" + suffix
	crossSchoolTeacherID := "t_gxb_" + suffix
	studentID := "stu_g_" + suffix

	mustExec := func(sql string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, sql, args...); err != nil {
			t.Fatalf("SQL 执行失败: %v\nSQL: %s", err, sql)
		}
	}

	mustExec(`INSERT INTO schools (id, name, name_en, code) VALUES ($1, $2, $3, $4)`, schoolA, "守卫测试学校A", "Guard Test School A", "SCH-GA-"+suffix)
	mustExec(`INSERT INTO schools (id, name, name_en, code) VALUES ($1, $2, $3, $4)`, schoolB, "守卫测试学校B", "Guard Test School B", "SCH-GB-"+suffix)

	t.Cleanup(func() {
		cleanCtx, cleanCancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cleanCancel()
		if _, err := pool.Exec(cleanCtx, `DELETE FROM schools WHERE id = ANY($1)`, []string{schoolA, schoolB}); err != nil {
			t.Logf("清理测试学校失败: %v", err)
		}
	})

	insertUser := func(id, schoolID, role, name string) {
		mustExec(
			`INSERT INTO users (id, school_id, email, role, display_name, display_name_en, status)
			 VALUES ($1, $2, $3, $4, $5, $5, 'active')`,
			id, schoolID, id+"@test.local", role, name,
		)
	}
	insertUser(homeroomID, schoolA, "teacher", "班主任_"+suffix)
	insertUser(subjectTeacherID, schoolA, "teacher", "物理协作者_"+suffix)
	insertUser(assistantID, schoolA, "teacher", "助教_"+suffix)
	insertUser(timetableTeacherID, schoolA, "teacher", "排课教师_"+suffix)
	insertUser(otherTeacherID, schoolA, "teacher", "非本班教师_"+suffix)
	insertUser(crossSchoolTeacherID, schoolB, "teacher", "外校教师_"+suffix)
	insertUser(studentID, schoolA, "student", "学生_"+suffix)

	mustExec(
		`INSERT INTO grades_classes (id, school_id, stage, grade_level, class_name, class_name_en, subject, academic_year, homeroom_teacher_id)
		 VALUES ($1, $2, 'high', 11, '高二1班', 'Grade 11 Class 1', '数学', '2025-2026', $3)`,
		classA, schoolA, homeroomID,
	)
	mustExec(
		`INSERT INTO class_teachers (id, class_id, teacher_user_id, role, subject_label, added_by)
		 VALUES ($1, $2, $3, 'subject_teacher', '物理', $4)`,
		"ct_gsub_"+suffix, classA, subjectTeacherID, homeroomID,
	)
	mustExec(
		`INSERT INTO class_teachers (id, class_id, teacher_user_id, role, subject_label, added_by)
		 VALUES ($1, $2, $3, 'assistant', '', $4)`,
		"ct_gast_"+suffix, classA, assistantID, homeroomID,
	)
	mustExec(
		`INSERT INTO class_timetable_slots (id, school_id, class_id, teacher_user_id, day_of_week, period_label, start_time, end_time, subject, room, note)
		 VALUES ($1, $2, $3, $4, 'Tue', '第2节', '09:00', '09:45', '体育', '操场', '')`,
		"tts_g_"+suffix, schoolA, classA, timetableTeacherID,
	)
	mustExec(`INSERT INTO class_enrollments (id, class_id, student_user_id) VALUES ($1, $2, $3)`, "enr_g_"+suffix, classA, studentID)

	bundle := &ServiceBundle{
		Pool:      pool,
		AuthRepo:  repository.NewAuthRepository(pool),
		ClassRepo: repository.NewClassRepository(pool),
	}
	mkCtx := func(id, schoolID string) *ToolExecutionContext {
		return &ToolExecutionContext{
			User:     &auth.AuthUser{ID: id, SchoolID: schoolID, Role: "teacher"},
			Services: bundle,
		}
	}

	// 1. AssertCanReadClass：班主任、学科教师、助教、排课教师均放行；非本班与跨校拦截 403
	for _, tc := range []struct {
		name string
		ctx  *ToolExecutionContext
	}{
		{"homeroom", mkCtx(homeroomID, schoolA)},
		{"subject_teacher", mkCtx(subjectTeacherID, schoolA)},
		{"assistant", mkCtx(assistantID, schoolA)},
		{"timetable_slot_teacher", mkCtx(timetableTeacherID, schoolA)},
	} {
		if err := AssertCanReadClass(ctx, tc.ctx, classA); err != nil {
			t.Errorf("AssertCanReadClass(%s) 应放行，实际返回错误: %v", tc.name, err)
		}
	}
	for _, tc := range []struct {
		name string
		ctx  *ToolExecutionContext
	}{
		{"other_teacher", mkCtx(otherTeacherID, schoolA)},
		{"cross_school_teacher", mkCtx(crossSchoolTeacherID, schoolB)},
	} {
		err := AssertCanReadClass(ctx, tc.ctx, classA)
		status, code, _ := ExtractErrorInfo(err)
		if status != http.StatusForbidden || code != "FORBIDDEN" {
			t.Errorf("AssertCanReadClass(%s) 应返回 403 FORBIDDEN，实际 status=%d code=%s err=%v", tc.name, status, code, err)
		}
	}

	// 2. AssertCanReadClass 数据库异常显式上报（取消上下文时不得静默吞错或误判 403）
	canceledCtx, cancelNow := context.WithCancel(ctx)
	cancelNow()
	dbErr := AssertCanReadClass(canceledCtx, mkCtx(subjectTeacherID, schoolA), classA)
	if dbErr == nil {
		t.Fatalf("上下文取消时 AssertCanReadClass 必须显式返回错误")
	}
	if guardErr, ok := errors.AsType[*GuardError](dbErr); ok && guardErr.Status == http.StatusForbidden {
		t.Fatalf("数据库异常不得被误吞为 403 FORBIDDEN，实际: %v", dbErr)
	}

	// 3. AssertStudentTargetAccess：班主任、学科教师、助教放行；非本班与跨校拦截 403
	for _, tc := range []struct {
		name string
		ctx  *ToolExecutionContext
	}{
		{"homeroom", mkCtx(homeroomID, schoolA)},
		{"subject_teacher", mkCtx(subjectTeacherID, schoolA)},
		{"assistant", mkCtx(assistantID, schoolA)},
	} {
		stu, err := AssertStudentTargetAccess(ctx, tc.ctx, studentID)
		if err != nil || stu == nil || stu.ID != studentID {
			t.Errorf("AssertStudentTargetAccess(%s) 应放行并返回学生 %s，实际 stu=%+v err=%v", tc.name, studentID, stu, err)
		}
	}
	for _, tc := range []struct {
		name string
		ctx  *ToolExecutionContext
	}{
		{"other_teacher", mkCtx(otherTeacherID, schoolA)},
		{"cross_school_teacher", mkCtx(crossSchoolTeacherID, schoolB)},
	} {
		_, err := AssertStudentTargetAccess(ctx, tc.ctx, studentID)
		status, code, _ := ExtractErrorInfo(err)
		if status != http.StatusForbidden || code != "FORBIDDEN" {
			t.Errorf("AssertStudentTargetAccess(%s) 应返回 403 FORBIDDEN，实际 status=%d code=%s err=%v", tc.name, status, code, err)
		}
	}

	// 4. AssertTeacherOwnsClass 在 Pool 可用但 ClassSvc 未注入时必须返回 503 SERVICE_UNAVAILABLE 而非 panic
	if err := AssertTeacherOwnsClass(ctx, mkCtx(homeroomID, schoolA), classA); err == nil {
		t.Fatalf("ClassSvc 为 nil 时 AssertTeacherOwnsClass 必须返回错误")
	} else {
		status, code, _ := ExtractErrorInfo(err)
		if status != http.StatusServiceUnavailable || code != "SERVICE_UNAVAILABLE" {
			t.Fatalf("ClassSvc 为 nil 时应返回 503 SERVICE_UNAVAILABLE，实际 status=%d code=%s err=%v", status, code, err)
		}
	}
}

func TestAssertCanAccessDocument_AccessPolicyAndErrorPropagation(t *testing.T) {
	ctx := context.Background()

	t.Run("nil_repo_returns_503", func(t *testing.T) {
		execCtx := &ToolExecutionContext{
			User:     &auth.AuthUser{ID: "u1", SchoolID: "sch_1", Role: "teacher"},
			Services: &ServiceBundle{},
		}
		err := AssertCanAccessDocument(ctx, execCtx, "doc_1")
		status, code, _ := ExtractErrorInfo(err)
		if status != http.StatusServiceUnavailable || code != "DB_UNAVAILABLE" {
			t.Fatalf("expected 503 DB_UNAVAILABLE, got status=%d code=%s err=%v", status, code, err)
		}
	})

	blankClass := "   \t "
	paddedClass := "  cls_a  "
	otherClass := "cls_b"
	neverCalled := func(context.Context, *ToolExecutionContext, string) error {
		t.Fatalf("checkClassRead should not be called for this case")
		return nil
	}

	schoolCourseware := &repository.TextbookDocumentItem{
		ID:         "doc_school_cw",
		SchoolID:   "sch_1",
		UploaderID: "t_uploader",
		ClassID:    nil,
		SourceType: "courseware",
	}
	blankClassCourseware := &repository.TextbookDocumentItem{
		ID:         "doc_blank_cw",
		SchoolID:   "sch_1",
		UploaderID: "t_uploader",
		ClassID:    &blankClass,
		SourceType: "courseware",
	}
	schoolTextbook := &repository.TextbookDocumentItem{
		ID:         "doc_school_tb",
		SchoolID:   "sch_1",
		UploaderID: "t_uploader",
		ClassID:    &blankClass,
		SourceType: "textbook",
	}
	classDoc := &repository.TextbookDocumentItem{
		ID:         "doc_cls_a",
		SchoolID:   "sch_1",
		UploaderID: "t_uploader",
		ClassID:    &paddedClass,
		SourceType: "courseware",
	}
	otherClassDoc := &repository.TextbookDocumentItem{
		ID:         "doc_cls_b",
		SchoolID:   "sch_1",
		UploaderID: "t_uploader",
		ClassID:    &otherClass,
		SourceType: "courseware",
	}

	for _, doc := range []*repository.TextbookDocumentItem{schoolCourseware, blankClassCourseware} {
		for _, role := range []string{"student", "parent", "guest"} {
			t.Run(doc.ID+"_denies_"+role, func(t *testing.T) {
				execCtx := &ToolExecutionContext{
					User: &auth.AuthUser{ID: "u_" + role, SchoolID: "sch_1", Role: role},
				}
				err := assertCanAccessDocumentRecord(ctx, execCtx, doc, doc.ID, neverCalled)
				status, code, _ := ExtractErrorInfo(err)
				if status != http.StatusForbidden || code != "FORBIDDEN" {
					t.Fatalf("expected 403 FORBIDDEN for %s on %s, got status=%d code=%s err=%v", role, doc.ID, status, code, err)
				}
			})
		}
		for _, tc := range []struct {
			name string
			user *auth.AuthUser
		}{
			{"teacher", &auth.AuthUser{ID: "t_other", SchoolID: "sch_1", Role: "teacher"}},
			{"admin", &auth.AuthUser{ID: "u_admin", SchoolID: "sch_1", Role: "admin"}},
			{"uploader_student", &auth.AuthUser{ID: "t_uploader", SchoolID: "sch_1", Role: "student"}},
		} {
			t.Run(doc.ID+"_allows_"+tc.name, func(t *testing.T) {
				execCtx := &ToolExecutionContext{User: tc.user}
				if err := assertCanAccessDocumentRecord(ctx, execCtx, doc, doc.ID, neverCalled); err != nil {
					t.Fatalf("expected allow for %s on %s, got err=%v", tc.name, doc.ID, err)
				}
			})
		}
	}

	for _, role := range []string{"student", "parent", "teacher", "admin"} {
		t.Run("school_textbook_blank_class_allows_"+role, func(t *testing.T) {
			execCtx := &ToolExecutionContext{
				User: &auth.AuthUser{ID: "u_" + role, SchoolID: "sch_1", Role: role},
			}
			if err := assertCanAccessDocumentRecord(ctx, execCtx, schoolTextbook, schoolTextbook.ID, neverCalled); err != nil {
				t.Fatalf("expected school textbook to allow %s, got err=%v", role, err)
			}
		})
	}

	t.Run("cross_school_denied_even_for_admin_or_uploader", func(t *testing.T) {
		for _, user := range []*auth.AuthUser{
			{ID: "u_other_admin", SchoolID: "sch_2", Role: "admin"},
			{ID: "t_uploader", SchoolID: "sch_2", Role: "teacher"},
		} {
			execCtx := &ToolExecutionContext{User: user}
			err := assertCanAccessDocumentRecord(ctx, execCtx, schoolCourseware, schoolCourseware.ID, neverCalled)
			status, code, _ := ExtractErrorInfo(err)
			if status != http.StatusForbidden || code != "FORBIDDEN" {
				t.Fatalf("expected 403 FORBIDDEN for cross-school user %+v, got status=%d code=%s err=%v", user, status, code, err)
			}
		}
	})

	t.Run("class_doc_trims_class_id_and_allows_authorized", func(t *testing.T) {
		var seenClassID string
		execCtx := &ToolExecutionContext{
			User: &auth.AuthUser{ID: "stu_1", SchoolID: "sch_1", Role: "student"},
		}
		err := assertCanAccessDocumentRecord(ctx, execCtx, classDoc, classDoc.ID, func(_ context.Context, _ *ToolExecutionContext, cid string) error {
			seenClassID = cid
			return nil
		})
		if err != nil {
			t.Fatalf("expected nil error, got %v", err)
		}
		if seenClassID != "cls_a" {
			t.Fatalf("expected trimmed classID 'cls_a', got %q", seenClassID)
		}
	})

	t.Run("class_doc_allows_admin_and_uploader_without_class_check", func(t *testing.T) {
		for _, user := range []*auth.AuthUser{
			{ID: "u_admin", SchoolID: "sch_1", Role: "admin"},
			{ID: "t_uploader", SchoolID: "sch_1", Role: "teacher"},
		} {
			execCtx := &ToolExecutionContext{User: user}
			if err := assertCanAccessDocumentRecord(ctx, execCtx, otherClassDoc, otherClassDoc.ID, neverCalled); err != nil {
				t.Fatalf("expected allow for %+v, got err=%v", user, err)
			}
		}
	})

	t.Run("class_doc_denies_cross_class_with_403", func(t *testing.T) {
		execCtx := &ToolExecutionContext{
			User: &auth.AuthUser{ID: "stu_1", SchoolID: "sch_1", Role: "student"},
		}
		err := assertCanAccessDocumentRecord(ctx, execCtx, otherClassDoc, otherClassDoc.ID, func(context.Context, *ToolExecutionContext, string) error {
			return NewGuardError(http.StatusForbidden, "FORBIDDEN", "Student is not enrolled in this class")
		})
		status, code, _ := ExtractErrorInfo(err)
		if status != http.StatusForbidden || code != "FORBIDDEN" {
			t.Fatalf("expected 403 FORBIDDEN, got status=%d code=%s err=%v", status, code, err)
		}
	})

	t.Run("class_doc_propagates_db_errors_without_swallowing", func(t *testing.T) {
		execCtx := &ToolExecutionContext{
			User: &auth.AuthUser{ID: "t_other", SchoolID: "sch_1", Role: "teacher"},
		}
		sentinelDBErr := errors.New("connection reset by peer")
		err := assertCanAccessDocumentRecord(ctx, execCtx, otherClassDoc, otherClassDoc.ID, func(context.Context, *ToolExecutionContext, string) error {
			return sentinelDBErr
		})
		if !errors.Is(err, sentinelDBErr) {
			t.Fatalf("expected DB error %v to propagate directly, got %v", sentinelDBErr, err)
		}

		unavailableErr := NewGuardError(http.StatusServiceUnavailable, "DB_UNAVAILABLE", "Database pool is not available")
		err2 := assertCanAccessDocumentRecord(ctx, execCtx, otherClassDoc, otherClassDoc.ID, func(context.Context, *ToolExecutionContext, string) error {
			return unavailableErr
		})
		status, code, _ := ExtractErrorInfo(err2)
		if status != http.StatusServiceUnavailable || code != "DB_UNAVAILABLE" {
			t.Fatalf("expected 503 DB_UNAVAILABLE to propagate, got status=%d code=%s err=%v", status, code, err2)
		}
	})
}

func TestAssertCanAccessDocument_PGIntegration(t *testing.T) {
	dsn := strings.TrimSpace(os.Getenv("TEST_DATABASE_URL"))
	if dsn == "" {
		t.Skip("未设置 TEST_DATABASE_URL，跳过 PostgreSQL 16 文档守卫集成测试")
	}

	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()

	pool, err := pgxpool.New(ctx, dsn)
	if err != nil {
		t.Fatalf("连接测试数据库失败: %v", err)
	}
	t.Cleanup(pool.Close)

	if _, err := db.RunMigrations(ctx, pool, ""); err != nil {
		t.Fatalf("执行数据库迁移失败: %v", err)
	}

	suffix := auth.NewID("docg", 6)
	schoolA := "sch_da_" + suffix
	schoolB := "sch_db_" + suffix
	classA := "cls_da_" + suffix
	classB := "cls_db_" + suffix

	adminID := "u_dadm_" + suffix
	teacherAssignedID := "t_da_" + suffix
	teacherUnassignedID := "t_du_" + suffix
	studentID := "stu_da_" + suffix
	parentID := "par_da_" + suffix
	crossSchoolTeacherID := "t_dxb_" + suffix

	docSchoolCW := "doc_scw_" + suffix
	docBlankCW := "doc_bcw_" + suffix
	docSchoolTB := "doc_stb_" + suffix
	docClassA := "doc_ca_" + suffix
	docClassB := "doc_cb_" + suffix
	docStuUploadedCW := "doc_sucw_" + suffix

	mustExec := func(sql string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, sql, args...); err != nil {
			t.Fatalf("SQL 执行失败: %v\nSQL: %s", err, sql)
		}
	}

	mustExec(`INSERT INTO schools (id, name, name_en, code) VALUES ($1, $2, $3, $4)`, schoolA, "文档守卫学校A", "Doc Guard School A", "SCH-DA-"+suffix)
	mustExec(`INSERT INTO schools (id, name, name_en, code) VALUES ($1, $2, $3, $4)`, schoolB, "文档守卫学校B", "Doc Guard School B", "SCH-DB-"+suffix)

	t.Cleanup(func() {
		cleanCtx, cleanCancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cleanCancel()
		_, _ = pool.Exec(cleanCtx, `DELETE FROM textbook_documents WHERE school_id = ANY($1)`, []string{schoolA, schoolB})
		_, _ = pool.Exec(cleanCtx, `DELETE FROM schools WHERE id = ANY($1)`, []string{schoolA, schoolB})
	})

	insertUser := func(id, schoolID, role, name string) {
		mustExec(
			`INSERT INTO users (id, school_id, email, role, display_name, display_name_en, status)
			 VALUES ($1, $2, $3, $4, $5, $5, 'active')`,
			id, schoolID, id+"@test.local", role, name,
		)
	}
	insertUser(adminID, schoolA, "admin", "管理员_"+suffix)
	insertUser(teacherAssignedID, schoolA, "teacher", "任课教师_"+suffix)
	insertUser(teacherUnassignedID, schoolA, "teacher", "非任课教师_"+suffix)
	insertUser(studentID, schoolA, "student", "学生_"+suffix)
	insertUser(parentID, schoolA, "parent", "家长_"+suffix)
	insertUser(crossSchoolTeacherID, schoolB, "teacher", "外校教师_"+suffix)

	mustExec(
		`INSERT INTO grades_classes (id, school_id, stage, grade_level, class_name, class_name_en, subject, academic_year, homeroom_teacher_id)
		 VALUES ($1, $2, 'middle', 8, '初二A班', 'Grade 8 A', '数学', '2025-2026', $3)`,
		classA, schoolA, teacherAssignedID,
	)
	mustExec(
		`INSERT INTO grades_classes (id, school_id, stage, grade_level, class_name, class_name_en, subject, academic_year, homeroom_teacher_id)
		 VALUES ($1, $2, 'middle', 8, '初二B班', 'Grade 8 B', '数学', '2025-2026', $3)`,
		classB, schoolA, adminID,
	)
	mustExec(`INSERT INTO class_enrollments (id, class_id, student_user_id) VALUES ($1, $2, $3)`, "enr_da_"+suffix, classA, studentID)
	mustExec(`INSERT INTO parent_student_links (id, parent_user_id, student_user_id, relationship, is_primary) VALUES ($1, $2, $3, 'father', 1)`, "psl_da_"+suffix, parentID, studentID)

	insertDoc := func(id, schoolID, uploaderID string, classID *string, sourceType string) {
		mustExec(
			`INSERT INTO textbook_documents (id, school_id, uploader_user_id, class_id, r2_key, filename, mime_type, source_type, summary_text)
			 VALUES ($1, $2, $3, $4, $5, $6, 'application/pdf', $7, 'summary')`,
			id, schoolID, uploaderID, classID, "schools/"+schoolID+"/textbook-docs/"+id+".pdf", id+".pdf", sourceType,
		)
	}
	blankClass := "   "
	insertDoc(docSchoolCW, schoolA, teacherAssignedID, nil, "courseware")
	insertDoc(docBlankCW, schoolA, teacherAssignedID, &blankClass, "courseware")
	insertDoc(docSchoolTB, schoolA, teacherAssignedID, nil, "textbook")
	insertDoc(docClassA, schoolA, teacherAssignedID, &classA, "courseware")
	insertDoc(docClassB, schoolA, adminID, &classB, "courseware")
	insertDoc(docStuUploadedCW, schoolA, studentID, nil, "courseware")

	bundle := &ServiceBundle{
		Pool:         pool,
		TextbookRepo: repository.NewTextbookRepository(pool),
	}
	mkCtx := func(id, schoolID, role string) *ToolExecutionContext {
		return &ToolExecutionContext{
			User:     &auth.AuthUser{ID: id, SchoolID: schoolID, Role: role},
			Services: bundle,
		}
	}

	assertAllowed := func(label string, execCtx *ToolExecutionContext, docID string) {
		t.Helper()
		if err := AssertCanAccessDocument(ctx, execCtx, docID); err != nil {
			t.Errorf("%s: expected allow on %s, got err=%v", label, docID, err)
		}
	}
	assertForbidden := func(label string, execCtx *ToolExecutionContext, docID string) {
		t.Helper()
		err := AssertCanAccessDocument(ctx, execCtx, docID)
		status, code, _ := ExtractErrorInfo(err)
		if status != http.StatusForbidden || code != "FORBIDDEN" {
			t.Errorf("%s: expected 403 FORBIDDEN on %s, got status=%d code=%s err=%v", label, docID, status, code, err)
		}
	}

	adminCtx := mkCtx(adminID, schoolA, "admin")
	assignedTeacherCtx := mkCtx(teacherAssignedID, schoolA, "teacher")
	unassignedTeacherCtx := mkCtx(teacherUnassignedID, schoolA, "teacher")
	studentCtx := mkCtx(studentID, schoolA, "student")
	parentCtx := mkCtx(parentID, schoolA, "parent")
	crossSchoolCtx := mkCtx(crossSchoolTeacherID, schoolB, "teacher")

	// 校级 courseware（NULL 及空白 class_id）：仅 teacher/admin/uploader 放行，student/parent 拦截 403
	for _, docID := range []string{docSchoolCW, docBlankCW} {
		assertAllowed("admin", adminCtx, docID)
		assertAllowed("assigned_teacher", assignedTeacherCtx, docID)
		assertAllowed("unassigned_teacher", unassignedTeacherCtx, docID)
		assertForbidden("student", studentCtx, docID)
		assertForbidden("parent", parentCtx, docID)
		assertForbidden("cross_school", crossSchoolCtx, docID)
	}
	// 上传者本人访问自己上传的校级 courseware 放行
	assertAllowed("student_uploader_self", studentCtx, docStuUploadedCW)
	assertForbidden("parent_other_uploader_cw", parentCtx, docStuUploadedCW)

	// 校级 textbook：本校所有角色放行，跨校拦截
	assertAllowed("student_school_tb", studentCtx, docSchoolTB)
	assertAllowed("parent_school_tb", parentCtx, docSchoolTB)
	assertForbidden("cross_school_tb", crossSchoolCtx, docSchoolTB)

	// 本班文档与跨班文档
	assertAllowed("student_own_class", studentCtx, docClassA)
	assertAllowed("parent_child_class", parentCtx, docClassA)
	assertForbidden("student_other_class", studentCtx, docClassB)
	assertForbidden("parent_other_class", parentCtx, docClassB)
	assertForbidden("unassigned_teacher_other_class", unassignedTeacherCtx, docClassB)
	assertAllowed("admin_other_class", adminCtx, docClassB)

	// 数据库异常透传：取消上下文时不得吞错或误判为 403
	canceledCtx, cancelNow := context.WithCancel(ctx)
	cancelNow()
	dbErr := AssertCanAccessDocument(canceledCtx, unassignedTeacherCtx, docClassB)
	if dbErr == nil {
		t.Fatalf("上下文取消时 AssertCanAccessDocument 必须返回错误")
	}
	if guardErr, ok := errors.AsType[*GuardError](dbErr); ok && guardErr.Status == http.StatusForbidden {
		t.Fatalf("数据库异常不得被误吞为 403 FORBIDDEN，实际: %v", dbErr)
	}
}
