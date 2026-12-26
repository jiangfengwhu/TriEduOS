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
	var guardErr *GuardError
	if errors.As(dbErr, &guardErr) && guardErr.Status == http.StatusForbidden {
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
}
