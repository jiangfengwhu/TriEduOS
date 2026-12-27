package repository

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/db"
)

func TestAssembleTutorContextWithBudget_PriorityAndStrictTruncation(t *testing.T) {
	sections := []TutorContextSection{
		{Priority: 1, MaxRunes: 120, Content: "核心会话：学科数学｜知识点二次函数顶点式"},
		{Priority: 2, MaxRunes: 120, Content: "实时工作台：当前页面教材阅读器｜聚焦实体第3章二次函数"},
		{Priority: 3, MaxRunes: 120, Content: "BKT薄弱先修：配方法（掌握度 32%）、因式分解（掌握度 41%）"},
		{Priority: 4, MaxRunes: 300, Content: "课件摘录：" + strings.Repeat("这是很长的校本课件与教材摘录内容，用于测试严格字符预算截断。", 40)},
	}

	budget := 180
	out := AssembleTutorContextWithBudget(sections, budget)
	if len([]rune(out)) > budget {
		t.Fatalf("expected assembled context <= %d runes, got %d runes: %q", budget, len([]rune(out)), out)
	}
	if !strings.Contains(out, "二次函数顶点式") {
		t.Fatalf("expected highest priority core section to be preserved, got: %q", out)
	}
	if !strings.Contains(out, "实时工作台") {
		t.Fatalf("expected live workspace section to be preserved, got: %q", out)
	}
	if !strings.Contains(out, "BKT薄弱先修") {
		t.Fatalf("expected BKT weak prerequisites section to be preserved, got: %q", out)
	}
	if !strings.HasSuffix(out, "…") {
		t.Fatalf("expected overflow courseware section to be truncated with ellipsis, got: %q", out)
	}
}

func TestResolveLocalizedTitle_PrefersEnglishAndFallsBackToChinese(t *testing.T) {
	if got := ResolveLocalizedTitle("en", "一次函数练习", "Linear Function Practice"); got != "Linear Function Practice" {
		t.Fatalf("expected title_en in en locale, got %q", got)
	}
	if got := ResolveLocalizedTitle("en", "一次函数练习", "   "); got != "一次函数练习" {
		t.Fatalf("expected fallback to title_zh when title_en is blank, got %q", got)
	}
	if got := ResolveLocalizedTitle("zh-CN", "一次函数练习", "Linear Function Practice"); got != "一次函数练习" {
		t.Fatalf("expected title_zh in zh-CN locale, got %q", got)
	}
	if got := ResolveLocalizedTitle("zh-CN", "", "Linear Function Practice"); got != "Linear Function Practice" {
		t.Fatalf("expected fallback to title_en when title_zh is empty, got %q", got)
	}
}

func TestFinalizeSubjectBreakdown_ComputesAverageAndFallbacks(t *testing.T) {
	order := []string{"数学", "英语"}
	byKey := map[string]*subjectMetricAcc{
		"数学": {
			subjectZh:            "数学",
			subjectEn:            "Math",
			completedAssignments: 2,
			totalAssignments:     2,
			gradedAssignments:    2,
			pctSum:               185.0,
			totalMistakes:        3,
			masteredMistakes:     2,
		},
		"英语": {
			subjectZh:            "英语",
			subjectEn:            "",
			completedAssignments: 1,
			totalAssignments:     2,
			gradedAssignments:    0,
		},
	}

	got := finalizeSubjectBreakdown(order, byKey)
	if len(got) != 2 {
		t.Fatalf("expected 2 subject metrics, got %d", len(got))
	}
	if got[0].SubjectEn != "Math" || got[0].AverageScore == nil || *got[0].AverageScore != 92.5 {
		t.Fatalf("unexpected math subject breakdown: %+v", got[0])
	}
	if got[0].MasteredMistakes != 2 || got[0].TotalMistakes != 3 {
		t.Fatalf("unexpected math mistake counts: %+v", got[0])
	}
	if got[1].SubjectEn != "英语" || got[1].AverageScore != nil {
		t.Fatalf("expected English fallback to subjectZh and nil avg score when ungraded, got %+v", got[1])
	}
}

func TestParentVisibleAssignmentFilterSQL_HasPublishAndSafeTargetPredicates(t *testing.T) {
	if !strings.Contains(parentVisibleAssignmentFilterSQL, "a.publish_at IS NULL OR a.publish_at <= NOW()") {
		t.Fatalf("expected publish_at filter in parentVisibleAssignmentFilterSQL: %q", parentVisibleAssignmentFilterSQL)
	}
	if !strings.Contains(parentVisibleAssignmentFilterSQL, "COALESCE(NULLIF(BTRIM(a.target_student_ids_json), ''), '[]')::jsonb ? $1") {
		t.Fatalf("expected safe COALESCE jsonb target filter in parentVisibleAssignmentFilterSQL: %q", parentVisibleAssignmentFilterSQL)
	}
}

func TestAIRepository_ParentAssignmentVisibilityIsolation_PG(t *testing.T) {
	dsn := strings.TrimSpace(os.Getenv("TEST_DATABASE_URL"))
	if dsn == "" {
		t.Skip("TEST_DATABASE_URL not set; skipping PostgreSQL integration test")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()

	pool, err := pgxpool.New(ctx, dsn)
	if err != nil {
		t.Fatalf("pgxpool.New: %v", err)
	}
	defer pool.Close()

	migDir := filepath.Join("..", "..", "migrations")
	if _, err := db.RunMigrations(ctx, pool, migDir); err != nil {
		t.Fatalf("RunMigrations: %v", err)
	}

	suffix := fmt.Sprintf("airepo_vis_%d", time.Now().UnixNano())
	schoolID := "sch_" + suffix
	teacherID := "usr_t_" + suffix
	parentID := "usr_p_" + suffix
	stuA := "usr_sa_" + suffix
	stuB := "usr_sb_" + suffix
	classID := "cls_" + suffix
	courseID := "crs_" + suffix
	asgAll := "asg_all_" + suffix
	asgTargetA := "asg_ta_" + suffix
	asgTargetB := "asg_tb_" + suffix
	asgFuture := "asg_fut_" + suffix
	subAll := "sub_all_" + suffix

	t.Cleanup(func() {
		cCtx, cCancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cCancel()
		_, _ = pool.Exec(cCtx, `DELETE FROM submissions WHERE id = $1`, subAll)
		_, _ = pool.Exec(cCtx, `DELETE FROM assignments WHERE id = ANY($1)`, []string{asgAll, asgTargetA, asgTargetB, asgFuture})
		_, _ = pool.Exec(cCtx, `DELETE FROM subjects_courses WHERE id = $1`, courseID)
		_, _ = pool.Exec(cCtx, `DELETE FROM parent_student_links WHERE parent_user_id = $1`, parentID)
		_, _ = pool.Exec(cCtx, `DELETE FROM class_enrollments WHERE class_id = $1`, classID)
		_, _ = pool.Exec(cCtx, `DELETE FROM grades_classes WHERE id = $1`, classID)
		_, _ = pool.Exec(cCtx, `DELETE FROM users WHERE id = ANY($1)`, []string{teacherID, parentID, stuA, stuB})
		_, _ = pool.Exec(cCtx, `DELETE FROM schools WHERE id = $1`, schoolID)
	})

	if _, err := pool.Exec(ctx, `INSERT INTO schools (id, code, name, name_en) VALUES ($1, $2, '测试学校', 'Test School')`, schoolID, "code_"+suffix); err != nil {
		t.Fatalf("insert school: %v", err)
	}
	for _, u := range []struct{ id, role, name string }{
		{teacherID, "teacher", "林老师"},
		{parentID, "parent", "张妈妈"},
		{stuA, "student", "张宇涵"},
		{stuB, "student", "李明"},
	} {
		if _, err := pool.Exec(ctx,
			`INSERT INTO users (id, school_id, email, display_name, display_name_en, role) VALUES ($1, $2, $3, $4, $4, $5)`,
			u.id, schoolID, u.id+"@test.edu", u.name, u.role,
		); err != nil {
			t.Fatalf("insert user %s: %v", u.id, err)
		}
	}
	if _, err := pool.Exec(ctx,
		`INSERT INTO parent_student_links (id, parent_user_id, student_user_id, relationship) VALUES ($1, $2, $3, 'mother')`,
		"psl_"+suffix, parentID, stuA,
	); err != nil {
		t.Fatalf("insert parent link: %v", err)
	}
	if _, err := pool.Exec(ctx,
		`INSERT INTO grades_classes (id, school_id, stage, grade_level, class_name, class_name_en, subject, academic_year, homeroom_teacher_id)
		 VALUES ($1, $2, 'middle', 8, '八年级测试班', 'Grade 8 Test', '数学', '2025-2026', $3)`,
		classID, schoolID, teacherID,
	); err != nil {
		t.Fatalf("insert class: %v", err)
	}
	if _, err := pool.Exec(ctx,
		`INSERT INTO class_enrollments (id, class_id, student_user_id) VALUES ($1, $2, $3), ($4, $2, $5)`,
		"ce_a_"+suffix, classID, stuA, "ce_b_"+suffix, stuB,
	); err != nil {
		t.Fatalf("insert enrollments: %v", err)
	}
	if _, err := pool.Exec(ctx,
		`INSERT INTO subjects_courses (id, school_id, class_id, teacher_user_id, code, name_zh, name_en, stage)
		 VALUES ($1, $2, $3, $4, $5, '数学', 'Math', 'middle')`,
		courseID, schoolID, classID, teacherID, "MATH_"+suffix,
	); err != nil {
		t.Fatalf("insert course: %v", err)
	}

	now := time.Now().UTC()
	dueNow := now.Add(2 * time.Hour)
	pastPub := now.Add(-1 * time.Hour)
	futurePub := now.Add(24 * time.Hour)

	insertAsg := func(id, title string, pubAt *time.Time, targetJSON string) {
		if _, err := pool.Exec(ctx,
			`INSERT INTO assignments (id, course_id, class_id, teacher_user_id, title_zh, title_en, assignment_type, due_at, max_score, status, publish_at, target_student_ids_json)
			 VALUES ($1, $2, $3, $4, $5, $5, 'homework', $6, 100, 'published', $7, $8)`,
			id, courseID, classID, teacherID, title, dueNow, pubAt, targetJSON,
		); err != nil {
			t.Fatalf("insert assignment %s: %v", id, err)
		}
	}

	// 1) Class-wide assignment (visible to stuA)
	insertAsg(asgAll, "全班基础练习", &pastPub, "[]")
	// 2) Targeted specifically to stuA (visible to stuA)
	insertAsg(asgTargetA, "宇涵专属提升", &pastPub, fmt.Sprintf(`[%q]`, stuA))
	// 3) Targeted exclusively to stuB (MUST NOT leak to stuA)
	insertAsg(asgTargetB, "李明专属拓展", &pastPub, fmt.Sprintf(`[%q]`, stuB))
	// 4) Scheduled future publish_at (MUST NOT leak to stuA)
	insertAsg(asgFuture, "明日定时发布作业", &futurePub, "[]")

	// stuA completed asgAll with 90/100
	if _, err := pool.Exec(ctx,
		`INSERT INTO submissions (id, assignment_id, student_user_id, content, status, score, submitted_at, graded_at)
		 VALUES ($1, $2, $3, 'done', 'graded', 90, $4, $4)`,
		subAll, asgAll, stuA, now,
	); err != nil {
		t.Fatalf("insert submission: %v", err)
	}

	repo := NewAIRepository(pool)
	parentUser := &auth.AuthUser{ID: parentID, SchoolID: schoolID, Role: "parent"}

	ctxSummary, err := repo.GetChildAIContextSummary(ctx, parentUser, stuA)
	if err != nil {
		t.Fatalf("GetChildAIContextSummary: %v", err)
	}
	if ctxSummary.TotalAssignments != 2 || ctxSummary.CompletedAssignments != 1 {
		t.Fatalf("GetChildAIContextSummary leaked invisible assignments: expected total=2 completed=1, got total=%d completed=%d",
			ctxSummary.TotalAssignments, ctxSummary.CompletedAssignments)
	}

	startDate := now.AddDate(0, 0, -2).Format("2006-01-02")
	endDate := now.AddDate(0, 0, 2).Format("2006-01-02")
	weekly, err := repo.AggregateWeeklyPeriodData(ctx, stuA, []string{classID}, startDate, endDate, "zh-CN")
	if err != nil {
		t.Fatalf("AggregateWeeklyPeriodData: %v", err)
	}
	if weekly.TotalAssignments != 2 || weekly.CompletedAssignments != 1 {
		t.Fatalf("AggregateWeeklyPeriodData leaked invisible assignments: expected total=2 completed=1, got total=%d completed=%d",
			weekly.TotalAssignments, weekly.CompletedAssignments)
	}
	if len(weekly.SubjectBreakdown) != 1 || weekly.SubjectBreakdown[0].TotalAssignments != 2 {
		t.Fatalf("unexpected SubjectBreakdown (leaked targeted/future assignment): %+v", weekly.SubjectBreakdown)
	}
}

func TestParentReleasedSubmissionGradePredicateSQL(t *testing.T) {
	if !strings.Contains(parentReleasedSubmissionGradePredicateSQL, "COALESCE(s.grade_release_status, 'released') = 'released'") {
		t.Fatalf("expected released grade predicate in parentReleasedSubmissionGradePredicateSQL, got %q", parentReleasedSubmissionGradePredicateSQL)
	}
}

func TestAIRepository_ParentDraftGradeAndFeedbackIsolation_PG(t *testing.T) {
	dsn := strings.TrimSpace(os.Getenv("TEST_DATABASE_URL"))
	if dsn == "" {
		t.Skip("TEST_DATABASE_URL not set; skipping PostgreSQL integration test")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()

	pool, err := pgxpool.New(ctx, dsn)
	if err != nil {
		t.Fatalf("pgxpool.New: %v", err)
	}
	defer pool.Close()

	migDir := filepath.Join("..", "..", "migrations")
	if _, err := db.RunMigrations(ctx, pool, migDir); err != nil {
		t.Fatalf("RunMigrations: %v", err)
	}

	suffix := fmt.Sprintf("airepo_draft_%d", time.Now().UnixNano())
	schoolID := "sch_" + suffix
	teacherID := "usr_t_" + suffix
	parentID := "usr_p_" + suffix
	stuID := "usr_s_" + suffix
	classID := "cls_" + suffix
	courseID := "crs_" + suffix
	asgReleased := "asg_rel_" + suffix
	asgDraft := "asg_dft_" + suffix
	asgReturned := "asg_ret_" + suffix
	subReleased := "sub_rel_" + suffix
	subDraft := "sub_dft_" + suffix
	subReturned := "sub_ret_" + suffix

	t.Cleanup(func() {
		cCtx, cCancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cCancel()
		_, _ = pool.Exec(cCtx, `DELETE FROM submissions WHERE id = ANY($1)`, []string{subReleased, subDraft, subReturned})
		_, _ = pool.Exec(cCtx, `DELETE FROM assignments WHERE id = ANY($1)`, []string{asgReleased, asgDraft, asgReturned})
		_, _ = pool.Exec(cCtx, `DELETE FROM subjects_courses WHERE id = $1`, courseID)
		_, _ = pool.Exec(cCtx, `DELETE FROM parent_student_links WHERE parent_user_id = $1`, parentID)
		_, _ = pool.Exec(cCtx, `DELETE FROM class_enrollments WHERE class_id = $1`, classID)
		_, _ = pool.Exec(cCtx, `DELETE FROM grades_classes WHERE id = $1`, classID)
		_, _ = pool.Exec(cCtx, `DELETE FROM users WHERE id = ANY($1)`, []string{teacherID, parentID, stuID})
		_, _ = pool.Exec(cCtx, `DELETE FROM schools WHERE id = $1`, schoolID)
	})

	if _, err := pool.Exec(ctx, `INSERT INTO schools (id, code, name, name_en) VALUES ($1, $2, '测试学校', 'Test School')`, schoolID, "code_"+suffix); err != nil {
		t.Fatalf("insert school: %v", err)
	}
	for _, u := range []struct{ id, role, name string }{
		{teacherID, "teacher", "陈老师"},
		{parentID, "parent", "李爸爸"},
		{stuID, "student", "李小萌"},
	} {
		if _, err := pool.Exec(ctx,
			`INSERT INTO users (id, school_id, email, display_name, display_name_en, role) VALUES ($1, $2, $3, $4, $4, $5)`,
			u.id, schoolID, u.id+"@test.edu", u.name, u.role,
		); err != nil {
			t.Fatalf("insert user %s: %v", u.id, err)
		}
	}
	if _, err := pool.Exec(ctx,
		`INSERT INTO parent_student_links (id, parent_user_id, student_user_id, relationship) VALUES ($1, $2, $3, 'father')`,
		"psl_"+suffix, parentID, stuID,
	); err != nil {
		t.Fatalf("insert parent link: %v", err)
	}
	if _, err := pool.Exec(ctx,
		`INSERT INTO grades_classes (id, school_id, stage, grade_level, class_name, class_name_en, subject, academic_year, homeroom_teacher_id)
		 VALUES ($1, $2, 'middle', 8, '八年级二班', 'Grade 8 Class 2', '数学', '2025-2026', $3)`,
		classID, schoolID, teacherID,
	); err != nil {
		t.Fatalf("insert class: %v", err)
	}
	if _, err := pool.Exec(ctx,
		`INSERT INTO class_enrollments (id, class_id, student_user_id) VALUES ($1, $2, $3)`,
		"ce_"+suffix, classID, stuID,
	); err != nil {
		t.Fatalf("insert enrollment: %v", err)
	}
	if _, err := pool.Exec(ctx,
		`INSERT INTO subjects_courses (id, school_id, class_id, teacher_user_id, code, name_zh, name_en, stage)
		 VALUES ($1, $2, $3, $4, $5, '数学', 'Math', 'middle')`,
		courseID, schoolID, classID, teacherID, "MATH_"+suffix,
	); err != nil {
		t.Fatalf("insert course: %v", err)
	}

	now := time.Now().UTC()
	dueNow := now.Add(2 * time.Hour)
	for _, a := range []struct{ id, title, policy string }{
		{asgReleased, "已放分作业", "immediate"},
		{asgDraft, "手动草稿作业", "manual"},
		{asgReturned, "退回订正作业", "manual"},
	} {
		if _, err := pool.Exec(ctx,
			`INSERT INTO assignments (id, course_id, class_id, teacher_user_id, title_zh, title_en, assignment_type, due_at, max_score, status, grade_release_policy)
			 VALUES ($1, $2, $3, $4, $5, $5, 'homework', $6, 100, 'published', $7)`,
			a.id, courseID, classID, teacherID, a.title, dueNow, a.policy,
		); err != nil {
			t.Fatalf("insert assignment %s: %v", a.id, err)
		}
	}

	// 1) Released graded submission: 80/100 + visible feedback
	if _, err := pool.Exec(ctx,
		`INSERT INTO submissions (id, assignment_id, student_user_id, content, status, score, feedback, grade_release_status, submitted_at, graded_at)
		 VALUES ($1, $2, $3, 'ok', 'graded', 80, '计算规范，继续保持', 'released', $4, $4)`,
		subReleased, asgReleased, stuID, now,
	); err != nil {
		t.Fatalf("insert released submission: %v", err)
	}
	// 2) Draft graded submission: 100/100 + secret draft feedback (MUST NOT leak)
	if _, err := pool.Exec(ctx,
		`INSERT INTO submissions (id, assignment_id, student_user_id, content, status, score, feedback, grade_release_status, submitted_at, graded_at)
		 VALUES ($1, $2, $3, 'draft', 'graded', 100, '机密草稿评语待复核', 'draft', $4, $4)`,
		subDraft, asgDraft, stuID, now,
	); err != nil {
		t.Fatalf("insert draft submission: %v", err)
	}
	// 3) Returned submission: feedback MUST remain visible for parent guidance
	if _, err := pool.Exec(ctx,
		`INSERT INTO submissions (id, assignment_id, student_user_id, content, status, score, feedback, grade_release_status, submitted_at)
		 VALUES ($1, $2, $3, 'revise', 'returned', NULL, '请补充第2题推导过程', 'draft', $4)`,
		subReturned, asgReturned, stuID, now,
	); err != nil {
		t.Fatalf("insert returned submission: %v", err)
	}

	repo := NewAIRepository(pool)
	parentUser := &auth.AuthUser{ID: parentID, SchoolID: schoolID, Role: "parent"}

	ctxSummary, err := repo.GetChildAIContextSummary(ctx, parentUser, stuID)
	if err != nil {
		t.Fatalf("GetChildAIContextSummary: %v", err)
	}
	if ctxSummary.TotalAssignments != 3 || ctxSummary.CompletedAssignments != 2 {
		t.Fatalf("expected total=3 completed=2, got total=%d completed=%d", ctxSummary.TotalAssignments, ctxSummary.CompletedAssignments)
	}
	if ctxSummary.AverageScore == nil || *ctxSummary.AverageScore != 80.0 {
		t.Fatalf("GetChildAIContextSummary leaked draft score: expected avg=80.0, got %v", ctxSummary.AverageScore)
	}

	startDate := now.AddDate(0, 0, -2).Format("2006-01-02")
	endDate := now.AddDate(0, 0, 2).Format("2006-01-02")
	weekly, err := repo.AggregateWeeklyPeriodData(ctx, stuID, []string{classID}, startDate, endDate, "zh-CN")
	if err != nil {
		t.Fatalf("AggregateWeeklyPeriodData: %v", err)
	}
	if weekly.TotalAssignments != 3 || weekly.CompletedAssignments != 2 || weekly.GradedAssignments != 1 {
		t.Fatalf("expected total=3 completed=2 graded=1, got total=%d completed=%d graded=%d",
			weekly.TotalAssignments, weekly.CompletedAssignments, weekly.GradedAssignments)
	}
	if weekly.AverageScore == nil || *weekly.AverageScore != 80.0 {
		t.Fatalf("AggregateWeeklyPeriodData leaked draft score: expected avg=80.0, got %v", weekly.AverageScore)
	}
	joinedNotes := strings.Join(weekly.RecentGradedNotes, " | ")
	if strings.Contains(joinedNotes, "机密草稿评语待复核") {
		t.Fatalf("AggregateWeeklyPeriodData leaked draft feedback into RecentGradedNotes: %q", joinedNotes)
	}
	if !strings.Contains(joinedNotes, "计算规范，继续保持") {
		t.Fatalf("expected released feedback in RecentGradedNotes, got %q", joinedNotes)
	}
	if !strings.Contains(joinedNotes, "请补充第2题推导过程") {
		t.Fatalf("expected returned-for-revision note to remain visible in RecentGradedNotes, got %q", joinedNotes)
	}
}
