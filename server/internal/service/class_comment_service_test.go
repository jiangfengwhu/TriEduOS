package service

import (
	"context"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/db"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/textutil"
)

func TestValidateCommentBody(t *testing.T) {
	t.Run("拒绝纯空白内容", func(t *testing.T) {
		if _, err := ValidateCommentBody("   \n\t  "); err == nil {
			t.Fatalf("expected error for blank comment body")
		}
	})

	t.Run("接受首尾裁剪后的正常中文与符号", func(t *testing.T) {
		got, err := ValidateCommentBody("  老师请问第 3 题的单位需要换算成米吗？  ")
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if got != "老师请问第 3 题的单位需要换算成米吗？" {
			t.Fatalf("unexpected trimmed body: %q", got)
		}
	})

	t.Run("恰好 1000 个中文字符通过，1001 个字符被拒绝", func(t *testing.T) {
		exact := strings.Repeat("题", MaxClassCommentRunes)
		if got, err := ValidateCommentBody(exact); err != nil || len([]rune(got)) != MaxClassCommentRunes {
			t.Fatalf("expected 1000 runes to pass, got err=%v len=%d", err, len([]rune(got)))
		}
		over := strings.Repeat("题", MaxClassCommentRunes+1)
		if _, err := ValidateCommentBody(over); err == nil {
			t.Fatalf("expected 1001 runes to fail validation")
		}
	})
}

func TestCanDeleteClassComment(t *testing.T) {
	student := &auth.AuthUser{ID: "usr_stu_1", Role: "student"}
	otherStudent := &auth.AuthUser{ID: "usr_stu_2", Role: "student"}
	teacher := &auth.AuthUser{ID: "usr_tea_1", Role: "teacher"}

	if !CanDeleteClassComment(student, "usr_stu_1", false) {
		t.Fatalf("expected author to delete own comment")
	}
	if CanDeleteClassComment(otherStudent, "usr_stu_1", false) {
		t.Fatalf("expected other student not to delete someone else's comment")
	}
	if !CanDeleteClassComment(teacher, "usr_stu_1", true) {
		t.Fatalf("expected class manager teacher to delete student comment")
	}
	if CanDeleteClassComment(nil, "usr_stu_1", false) {
		t.Fatalf("expected nil user not to delete comment")
	}
}

func TestTruncateCommentPreview(t *testing.T) {
	short := textutil.TruncateRunesAppendEllipsis(strings.TrimSpace("短评语"), 10)
	if short != "短评语" {
		t.Fatalf("expected short string unchanged, got %q", short)
	}
	long := textutil.TruncateRunesAppendEllipsis(strings.TrimSpace(strings.Repeat("字", 80)), 60)
	if len([]rune(long)) != 61 || !strings.HasSuffix(long, "…") {
		t.Fatalf("expected 60 runes + ellipsis, got %q", long)
	}
}

func TestAnnouncementCommentTargetView(t *testing.T) {
	cases := []struct {
		role string
		want string
	}{
		{role: "parent", want: "timetable"},
		{role: "teacher", want: "messages"},
		{role: "admin", want: "messages"},
		{role: "student", want: "schedule"},
		{role: "", want: "schedule"},
	}
	for _, tc := range cases {
		if got := announcementCommentTargetView(tc.role); got != tc.want {
			t.Fatalf("announcementCommentTargetView(%q) = %q, want %q", tc.role, got, tc.want)
		}
	}
}

func TestResolveListCommentsOptions(t *testing.T) {
	def := resolveListCommentsOptions(nil)
	if def.Limit != 200 || def.Offset != 0 || def.Before != "" {
		t.Fatalf("unexpected default options: %+v", def)
	}
	custom := resolveListCommentsOptions([]repository.ListCommentsOptions{{Limit: 30, Offset: -5, Before: "  2026-12-27T10:00:00Z|cmt_1  "}})
	if custom.Limit != 30 || custom.Offset != 0 || custom.Before != "2026-12-27T10:00:00Z|cmt_1" {
		t.Fatalf("unexpected normalized custom options: %+v", custom)
	}
}

func assertForbiddenError(t *testing.T, err error, contextMsg string) {
	t.Helper()
	if err == nil {
		t.Fatalf("%s: expected 403 FORBIDDEN error, got nil", contextMsg)
	}
	var appErr *apierror.AppError
	if !errors.As(err, &appErr) {
		t.Fatalf("%s: expected *apierror.AppError, got %T (%v)", contextMsg, err, err)
	}
	if appErr.Status != http.StatusForbidden || appErr.Code != "FORBIDDEN" {
		t.Fatalf("%s: expected 403 FORBIDDEN, got status=%d code=%q msg=%q", contextMsg, appErr.Status, appErr.Code, appErr.Message)
	}
}

func TestValidateAssignmentCommentVisibility(t *testing.T) {
	now := time.Date(2026, 12, 28, 10, 0, 0, 0, time.UTC)
	past := now.Add(-10 * time.Minute)
	future := now.Add(2 * time.Hour)
	exact := now

	t.Run("学生视角校验草稿、定时发布时间与定向分发", func(t *testing.T) {
		draft := &repository.AssignmentCommentContext{Status: "draft", PublishAt: &past, TargetStudentIDsJSON: "[]"}
		assertForbiddenError(t, validateStudentAssignmentCommentVisibility(draft, "stu_a", true, now), "draft assignment for student")

		scheduled := &repository.AssignmentCommentContext{Status: "published", PublishAt: &future, TargetStudentIDsJSON: "[]"}
		assertForbiddenError(t, validateStudentAssignmentCommentVisibility(scheduled, "stu_a", true, now), "future scheduled assignment for student")

		publishedExact := &repository.AssignmentCommentContext{Status: "published", PublishAt: &exact, TargetStudentIDsJSON: "[]"}
		if err := validateStudentAssignmentCommentVisibility(publishedExact, "stu_a", true, now); err != nil {
			t.Fatalf("expected publish_at == now to be visible to enrolled student, got %v", err)
		}

		publishedNil := &repository.AssignmentCommentContext{Status: "published", PublishAt: nil, TargetStudentIDsJSON: "[]"}
		if err := validateStudentAssignmentCommentVisibility(publishedNil, "stu_a", true, now); err != nil {
			t.Fatalf("expected nil publish_at to be visible to enrolled student, got %v", err)
		}
		assertForbiddenError(t, validateStudentAssignmentCommentVisibility(publishedNil, "stu_a", false, now), "unenrolled student")

		targeted := &repository.AssignmentCommentContext{Status: "published", PublishAt: &past, TargetStudentIDsJSON: `["stu_a"]`}
		if err := validateStudentAssignmentCommentVisibility(targeted, "stu_a", true, now); err != nil {
			t.Fatalf("expected targeted student to pass, got %v", err)
		}
		assertForbiddenError(t, validateStudentAssignmentCommentVisibility(targeted, "stu_b", true, now), "non-targeted student")
	})

	t.Run("家长视角校验草稿、定时发布时间与子女定向分发", func(t *testing.T) {
		draft := &repository.AssignmentCommentContext{Status: "draft", PublishAt: &past, TargetStudentIDsJSON: "[]"}
		assertForbiddenError(t, validateParentAssignmentCommentVisibility(draft, []string{"stu_a"}, now), "draft assignment for parent")

		scheduled := &repository.AssignmentCommentContext{Status: "published", PublishAt: &future, TargetStudentIDsJSON: "[]"}
		assertForbiddenError(t, validateParentAssignmentCommentVisibility(scheduled, []string{"stu_a"}, now), "future scheduled assignment for parent")

		wholeClass := &repository.AssignmentCommentContext{Status: "published", PublishAt: nil, TargetStudentIDsJSON: "[]"}
		if err := validateParentAssignmentCommentVisibility(wholeClass, []string{"stu_a"}, now); err != nil {
			t.Fatalf("expected whole-class assignment visible to linked parent, got %v", err)
		}
		assertForbiddenError(t, validateParentAssignmentCommentVisibility(wholeClass, nil, now), "parent with no child in class")

		targeted := &repository.AssignmentCommentContext{Status: "published", PublishAt: &past, TargetStudentIDsJSON: `["stu_a"]`}
		assertForbiddenError(t, validateParentAssignmentCommentVisibility(targeted, []string{"stu_b"}, now), "parent of non-targeted student")
		if err := validateParentAssignmentCommentVisibility(targeted, []string{"stu_b", "stu_a"}, now); err != nil {
			t.Fatalf("expected multi-child parent with one targeted child to pass, got %v", err)
		}
	})
}

func TestClassCommentService_Postgres_AssignmentVisibilityAndTargeting(t *testing.T) {
	testDSN := strings.TrimSpace(os.Getenv("TEST_DATABASE_URL"))
	if testDSN == "" {
		t.Skip("TEST_DATABASE_URL is not set; skipping PostgreSQL 16 class comment visibility integration test")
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

	sfx := auth.NewID("cmv", 6)
	schoolID := "sch_cmv_" + sfx
	classID := "cls_cmv_" + sfx
	courseID := "crs_cmv_" + sfx

	admin := &auth.AuthUser{ID: "usr_cmv_adm_" + sfx, SchoolID: schoolID, Role: "admin", DisplayName: "校管", DisplayNameEn: "Admin", Email: "adm_" + sfx + "@test.edu"}
	teacher := &auth.AuthUser{ID: "usr_cmv_tea_" + sfx, SchoolID: schoolID, Role: "teacher", DisplayName: "教师", DisplayNameEn: "Teacher", Email: "tea_" + sfx + "@test.edu"}
	stuA := &auth.AuthUser{ID: "usr_cmv_sa_" + sfx, SchoolID: schoolID, Role: "student", DisplayName: "甲同学", DisplayNameEn: "Student A", Email: "sa_" + sfx + "@test.edu"}
	stuB := &auth.AuthUser{ID: "usr_cmv_sb_" + sfx, SchoolID: schoolID, Role: "student", DisplayName: "乙同学", DisplayNameEn: "Student B", Email: "sb_" + sfx + "@test.edu"}
	parB := &auth.AuthUser{ID: "usr_cmv_pb_" + sfx, SchoolID: schoolID, Role: "parent", DisplayName: "乙家长", DisplayNameEn: "Parent B", Email: "pb_" + sfx + "@test.edu"}
	parAB := &auth.AuthUser{ID: "usr_cmv_pab_" + sfx, SchoolID: schoolID, Role: "parent", DisplayName: "双子女家长", DisplayNameEn: "Parent AB", Email: "pab_" + sfx + "@test.edu"}

	asgDraft := "asg_cmv_draft_" + sfx
	asgFuture := "asg_cmv_future_" + sfx
	asgAll := "asg_cmv_all_" + sfx
	asgTargetA := "asg_cmv_tga_" + sfx

	mustExec := func(sql string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, sql, args...); err != nil {
			t.Fatalf("exec failed: %v\nSQL: %s", err, sql)
		}
	}

	mustExec(`INSERT INTO schools (id, name, name_en, code) VALUES ($1, '评论隔离测试校', 'CMV School', $2)`, schoolID, "SCH-CMV-"+sfx)
	for _, u := range []*auth.AuthUser{admin, teacher, stuA, stuB, parB, parAB} {
		mustExec(`INSERT INTO users (id, school_id, email, role, display_name, display_name_en) VALUES ($1, $2, $3, $4, $5, $6)`,
			u.ID, u.SchoolID, u.Email, u.Role, u.DisplayName, u.DisplayNameEn)
	}
	mustExec(`INSERT INTO grades_classes (id, school_id, stage, grade_level, class_name, class_name_en, subject, academic_year, homeroom_teacher_id)
		VALUES ($1, $2, 'middle', 8, '隔离测试班', 'CMV Class', '数学', '2025-2026', $3)`, classID, schoolID, teacher.ID)
	mustExec(`INSERT INTO class_enrollments (id, class_id, student_user_id) VALUES ($1, $2, $3), ($4, $2, $5)`,
		"enr_a_"+sfx, classID, stuA.ID, "enr_b_"+sfx, stuB.ID)
	mustExec(`INSERT INTO parent_student_links (id, parent_user_id, student_user_id, relationship, is_primary) VALUES
		($1, $2, $3, 'mother', 1),
		($4, $5, $6, 'father', 1),
		($7, $5, $3, 'father', 0)`,
		"psl_b_"+sfx, parB.ID, stuB.ID,
		"psl_aba_"+sfx, parAB.ID, stuA.ID,
		"psl_abb_"+sfx,
	)
	mustExec(`INSERT INTO subjects_courses (id, school_id, class_id, teacher_user_id, code, name_zh, name_en, stage)
		VALUES ($1, $2, $3, $4, $5, '数学', 'Math', 'middle')`, courseID, schoolID, classID, teacher.ID, "MATH-"+sfx)

	targetAJSON := `["` + stuA.ID + `"]`
	mustExec(`INSERT INTO assignments (id, course_id, class_id, teacher_user_id, title_zh, title_en, description_zh, description_en, status, publish_at, due_at, allow_comments, target_student_ids_json)
		VALUES
		($1, $5, $6, $7, '草稿作业', 'Draft', 'd', 'd', 'draft', NULL, NOW() + INTERVAL '2 days', TRUE, '[]'),
		($2, $5, $6, $7, '定时未发布作业', 'Future', 'd', 'd', 'published', NOW() + INTERVAL '2 hours', NOW() + INTERVAL '2 days', TRUE, '[]'),
		($3, $5, $6, $7, '全班已发布作业', 'All', 'd', 'd', 'published', NOW() - INTERVAL '1 hour', NOW() + INTERVAL '2 days', TRUE, '[]'),
		($4, $5, $6, $7, '仅甲同学定向作业', 'Target A', 'd', 'd', 'published', NULL, NOW() + INTERVAL '2 days', TRUE, $8)`,
		asgDraft, asgFuture, asgAll, asgTargetA, courseID, classID, teacher.ID, targetAJSON)

	svc := NewClassCommentService(repository.NewClassCommentRepository(pool))

	// 教师为四个作业各发一条评论，验证后续读取/拦截
	for _, aid := range []string{asgDraft, asgFuture, asgAll, asgTargetA} {
		if _, err := svc.CreateAssignmentComment(ctx, teacher, aid, CreateClassCommentInput{Body: "教师答疑提示_" + aid}); err != nil {
			t.Fatalf("teacher create comment for %s failed: %v", aid, err)
		}
	}

	// 1. 草稿与定时未发布作业：学生与家长均被拒绝，教师与校管可正常读取
	for _, aid := range []string{asgDraft, asgFuture} {
		for _, blocked := range []*auth.AuthUser{stuA, stuB, parB, parAB} {
			if _, err := svc.ListAssignmentComments(ctx, blocked, aid); err == nil {
				t.Fatalf("expected %s to be blocked from listing %s", blocked.Role, aid)
			} else {
				assertForbiddenError(t, err, blocked.Role+" list "+aid)
			}
		}
		if _, err := svc.CreateAssignmentComment(ctx, stuA, aid, CreateClassCommentInput{Body: "尝试越权评论"}); err == nil {
			t.Fatalf("expected student to be blocked from creating comment on %s", aid)
		} else {
			assertForbiddenError(t, err, "student create "+aid)
		}
		for _, staff := range []*auth.AuthUser{teacher, admin} {
			resp, err := svc.ListAssignmentComments(ctx, staff, aid)
			if err != nil || len(resp.Comments) != 1 {
				t.Fatalf("expected %s to read %s comments, got len=%d err=%v", staff.Role, aid, len(resp.Comments), err)
			}
		}
	}

	// 2. 全班已发布作业：学生可读写，家长只读
	if resp, err := svc.ListAssignmentComments(ctx, stuB, asgAll); err != nil || !resp.CanPost || len(resp.Comments) != 1 {
		t.Fatalf("expected stuB to access whole-class assignment comments, got canPost=%v len=%d err=%v", resp.CanPost, len(resp.Comments), err)
	}
	if resp, err := svc.ListAssignmentComments(ctx, parB, asgAll); err != nil || resp.CanPost || len(resp.Comments) != 1 {
		t.Fatalf("expected parB read-only access to whole-class assignment comments, got canPost=%v len=%d err=%v", resp.CanPost, len(resp.Comments), err)
	}

	// 3. 仅甲同学定向作业：甲同学与双子女家长可访问，乙同学与乙家长被 403 拦截
	if resp, err := svc.ListAssignmentComments(ctx, stuA, asgTargetA); err != nil || !resp.CanPost || len(resp.Comments) != 1 {
		t.Fatalf("expected targeted stuA to access comments, got canPost=%v len=%d err=%v", resp.CanPost, len(resp.Comments), err)
	}
	if resp, err := svc.ListAssignmentComments(ctx, parAB, asgTargetA); err != nil || resp.CanPost || len(resp.Comments) != 1 {
		t.Fatalf("expected multi-child parAB read-only access to targeted assignment, got canPost=%v len=%d err=%v", resp.CanPost, len(resp.Comments), err)
	}
	for _, blocked := range []*auth.AuthUser{stuB, parB} {
		if _, err := svc.ListAssignmentComments(ctx, blocked, asgTargetA); err == nil {
			t.Fatalf("expected %s (%s) to be blocked from targeted assignment", blocked.ID, blocked.Role)
		} else {
			assertForbiddenError(t, err, blocked.Role+" list targeted assignment")
		}
	}
	if _, err := svc.CreateAssignmentComment(ctx, stuB, asgTargetA, CreateClassCommentInput{Body: "非定向学生尝试提问"}); err == nil {
		t.Fatalf("expected non-targeted student to be blocked from creating comment")
	} else {
		assertForbiddenError(t, err, "non-targeted student create comment")
	}
}
