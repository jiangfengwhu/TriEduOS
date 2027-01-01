package service

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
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
)

func TestMergeSingleQuestionScore_PartialMergeAndPreserveOthers(t *testing.T) {
	isCorrectTrue := true
	prev := []QuestionScoreItem{
		{
			QuestionID: "q1",
			Score:      20,
			MaxPoints:  20,
			AutoGraded: true,
			IsCorrect:  &isCorrectTrue,
			Comment:    "客观题自动判分正确",
		},
		{
			QuestionID: "q2",
			Score:      15,
			MaxPoints:  30,
			AutoGraded: false,
			Comment:    "已有评语",
		},
	}

	q2 := AssignmentQuestion{ID: "q2", Prompt: "计算题", Points: 30, Type: "short_answer"}
	q3 := AssignmentQuestion{ID: "q3", Prompt: "应用题", Points: 50, Type: "essay"}

	// 1. 更新 q2 分数但 comment 为 nil，应保留既有评语并完整保留 q1
	merged1 := MergeSingleQuestionScore(prev, q2, 24.5, nil)
	if len(merged1) != 2 {
		t.Fatalf("期望合并后为 2 题，实际 %d", len(merged1))
	}
	if merged1[0].QuestionID != "q1" || merged1[0].Score != 20 || !merged1[0].AutoGraded || merged1[0].Comment != "客观题自动判分正确" {
		t.Fatalf("q1 既有得分与客观题标记不应被改动: %+v", merged1[0])
	}
	if merged1[1].QuestionID != "q2" || merged1[1].Score != 24.5 || merged1[1].Comment != "已有评语" {
		t.Fatalf("q2 未传评语时应保留既有评语并更新分值: %+v", merged1[1])
	}

	// 2. 新增 q3 分数与单题评语，并验证总分重算
	c3 := "  推导完整，结果准确  "
	merged2 := MergeSingleQuestionScore(merged1, q3, 45, &c3)
	questions := []AssignmentQuestion{
		{ID: "q1", Points: 20},
		q2,
		q3,
	}
	total, norm, err := ValidateAndSummarizeQuestionScores(merged2, questions, nil, 100)
	if err != nil {
		t.Fatalf("期望汇总通过，实际 err=%v", err)
	}
	if total != 89.5 {
		t.Fatalf("期望总分 89.5，实际 %v", total)
	}
	if len(norm) != 3 || norm[2].Comment != "推导完整，结果准确" {
		t.Fatalf("期望 q3 评语规范化并保留三题，实际 %+v", norm)
	}
}

func TestValidateAndSummarizeQuestionScores_OutOfBounds(t *testing.T) {
	questions := []AssignmentQuestion{
		{ID: "q1", Points: 20},
		{ID: "q2", Points: 30},
	}

	if _, _, err := ValidateAndSummarizeQuestionScores([]QuestionScoreItem{
		{QuestionID: "q2", Score: 30.5, MaxPoints: 30},
	}, questions, nil, 50); err == nil {
		t.Fatalf("分值超过单题满分应返回校验错误")
	}

	if _, _, err := ValidateAndSummarizeQuestionScores([]QuestionScoreItem{
		{QuestionID: "q2", Score: -1, MaxPoints: 30},
	}, questions, nil, 50); err == nil {
		t.Fatalf("负分应返回校验错误")
	}

	if _, _, err := ValidateAndSummarizeQuestionScores([]QuestionScoreItem{
		{QuestionID: "q2", Score: math.NaN(), MaxPoints: 30},
	}, questions, nil, 50); err == nil {
		t.Fatalf("NaN 分值应返回校验错误")
	}
}

func TestResolveQuestionGradeStatusAndRelease_ManualDraftPreservation(t *testing.T) {
	now := time.Now().UTC()

	// 1. 手动放分模式下，仅批改部分题：状态保持 submitted，放分状态保持 draft
	st, gAt, rel, relAt, relBy := ResolveQuestionGradeStatusAndRelease(
		"submitted", "released", GradeReleasePolicyManual, false, false, now, "tch_1",
	)
	if st != "submitted" || gAt != nil || rel != GradeReleaseStatusDraft || relAt != nil || relBy != nil {
		t.Fatalf("部分批改+手动放分应保持 submitted/draft，实际 st=%s gAt=%v rel=%s", st, gAt, rel)
	}

	// 2. 手动放分模式下，全部题目批完：状态升级为 graded，但放分状态仍保持 draft
	st, gAt, rel, relAt, relBy = ResolveQuestionGradeStatusAndRelease(
		"submitted", "draft", GradeReleasePolicyManual, true, false, now, "tch_1",
	)
	if st != "graded" || gAt == nil || rel != GradeReleaseStatusDraft || relAt != nil || relBy != nil {
		t.Fatalf("全题批完+手动放分应为 graded/draft，实际 st=%s gAt=%v rel=%s", st, gAt, rel)
	}

	// 3. 即时放分模式下，仅批部分题且未显式 markAsGraded：状态保持 submitted，不提前放分
	st, gAt, rel, _, _ = ResolveQuestionGradeStatusAndRelease(
		"submitted", "draft", GradeReleasePolicyImmediate, false, false, now, "tch_1",
	)
	if st != "submitted" || gAt != nil || rel != GradeReleaseStatusDraft {
		t.Fatalf("即时放分但未批完全题应保持 submitted，实际 st=%s gAt=%v rel=%s", st, gAt, rel)
	}

	// 4. 即时放分模式下，显式 markAsGraded=true：状态升级为 graded 且 released
	st, gAt, rel, relAt, relBy = ResolveQuestionGradeStatusAndRelease(
		"submitted", "draft", GradeReleasePolicyImmediate, false, true, now, "tch_1",
	)
	if st != "graded" || gAt == nil || rel != GradeReleaseStatusReleased || relAt == nil || relBy == nil {
		t.Fatalf("即时放分+markAsGraded 应为 graded/released，实际 st=%s rel=%s", st, rel)
	}
}

func TestBatchGradeQuestionScores_Integration_PG(t *testing.T) {
	dsn := strings.TrimSpace(os.Getenv("TEST_DATABASE_URL"))
	if dsn == "" {
		t.Skip("TEST_DATABASE_URL not set; skipping PostgreSQL integration test")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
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

	suffix := fmt.Sprintf("bqg_%d", time.Now().UnixNano())
	schoolID := "sch_" + suffix
	ownerTeacherID := "usr_t1_" + suffix
	otherTeacherID := "usr_t2_" + suffix
	studentID := "usr_s1_" + suffix
	classID := "cls_" + suffix
	courseID := "crs_" + suffix
	asgID := "asg_" + suffix
	subID := "sub_" + suffix

	t.Cleanup(func() {
		cCtx, cCancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cCancel()
		_, _ = pool.Exec(cCtx, `DELETE FROM security_audit_logs WHERE resource_id = $1`, subID)
		_, _ = pool.Exec(cCtx, `DELETE FROM submissions WHERE id = $1`, subID)
		_, _ = pool.Exec(cCtx, `DELETE FROM assignments WHERE id = $1`, asgID)
		_, _ = pool.Exec(cCtx, `DELETE FROM subjects_courses WHERE id = $1`, courseID)
		_, _ = pool.Exec(cCtx, `DELETE FROM class_enrollments WHERE class_id = $1`, classID)
		_, _ = pool.Exec(cCtx, `DELETE FROM grades_classes WHERE id = $1`, classID)
		_, _ = pool.Exec(cCtx, `DELETE FROM users WHERE id = ANY($1)`, []string{ownerTeacherID, otherTeacherID, studentID})
		_, _ = pool.Exec(cCtx, `DELETE FROM schools WHERE id = $1`, schoolID)
	})

	if _, err := pool.Exec(ctx, `INSERT INTO schools (id, code, name, name_en) VALUES ($1, $2, '按题批改测试校', 'Test School')`, schoolID, "code_"+suffix); err != nil {
		t.Fatalf("insert school: %v", err)
	}
	for _, u := range []struct{ id, role, name string }{
		{ownerTeacherID, "teacher", "主讲张老师"},
		{otherTeacherID, "teacher", "外班李老师"},
		{studentID, "student", "测试学生甲"},
	} {
		if _, err := pool.Exec(ctx,
			`INSERT INTO users (id, school_id, email, display_name, display_name_en, role) VALUES ($1, $2, $3, $4, $4, $5)`,
			u.id, schoolID, u.id+"@test.edu", u.name, u.role,
		); err != nil {
			t.Fatalf("insert user %s: %v", u.id, err)
		}
	}
	if _, err := pool.Exec(ctx,
		`INSERT INTO grades_classes (id, school_id, stage, grade_level, class_name, class_name_en, subject, academic_year, homeroom_teacher_id)
		 VALUES ($1, $2, 'middle', 8, '八年级二班', 'Grade 8 Class 2', '数学', '2025-2026', $3)`,
		classID, schoolID, ownerTeacherID,
	); err != nil {
		t.Fatalf("insert class: %v", err)
	}
	if _, err := pool.Exec(ctx,
		`INSERT INTO class_enrollments (id, class_id, student_user_id) VALUES ($1, $2, $3)`,
		"ce_"+suffix, classID, studentID,
	); err != nil {
		t.Fatalf("insert enrollment: %v", err)
	}
	if _, err := pool.Exec(ctx,
		`INSERT INTO subjects_courses (id, school_id, class_id, teacher_user_id, code, name_zh, name_en, stage)
		 VALUES ($1, $2, $3, $4, $5, '数学', 'Math', 'middle')`,
		courseID, schoolID, classID, ownerTeacherID, "MATH_"+suffix,
	); err != nil {
		t.Fatalf("insert course: %v", err)
	}

	questionsJSON, _ := json.Marshal([]AssignmentQuestion{
		{ID: "q1", Prompt: "客观选择题", Points: 20, Type: "multiple-choice", AnswerKey: "B"},
		{ID: "q2", Prompt: "主观计算题", Points: 30, Type: "short_answer"},
		{ID: "q3", Prompt: "主观压轴题", Points: 50, Type: "essay"},
	})
	now := time.Now().UTC()
	if _, err := pool.Exec(ctx,
		`INSERT INTO assignments (id, course_id, class_id, teacher_user_id, title_zh, title_en, assignment_type, due_at, max_score, status, questions_json, answer_release_policy, grade_release_policy)
		 VALUES ($1, $2, $3, $4, '混合卷按题批改测试', 'Mixed Quiz', 'quiz', $5, 100, 'published', $6, 'immediate', 'manual')`,
		asgID, courseID, classID, ownerTeacherID, now.Add(24*time.Hour), string(questionsJSON),
	); err != nil {
		t.Fatalf("insert assignment: %v", err)
	}

	existingFeedback := "既有总评语不能被清空"
	existingVoiceKey := "homework/voice_keep_1.webm"
	existingAnnotations := `{"strokes":[{"color":"#dc2626","points":[[1,2],[3,4]]}]}`
	existingRubric := `[{"criterion":"步骤规范","score":18,"maxPoints":20}]`
	existingQScores := `[{"questionId":"q1","score":20,"maxPoints":20,"autoGraded":true,"isCorrect":true}]`

	if _, err := pool.Exec(ctx,
		`INSERT INTO submissions (
			id, assignment_id, student_user_id, content, status, score,
			feedback, voice_feedback_key, annotations_json, rubric_scores_json,
			question_scores_json, grade_release_status, submitted_at
		) VALUES ($1, $2, $3, '学生作答', 'submitted', 20, $4, $5, $6, $7, $8, 'draft', $9)`,
		subID, asgID, studentID,
		existingFeedback, existingVoiceKey, existingAnnotations, existingRubric,
		existingQScores, now.Add(-time.Hour),
	); err != nil {
		t.Fatalf("insert submission: %v", err)
	}

	asgRepo := repository.NewAssignmentRepository(pool)
	classRepo := repository.NewClassRepository(pool)
	auditSvc := NewAuditService(repository.NewAuditRepository(pool))
	svc := NewAssignmentService(asgRepo, classRepo, nil, nil)
	svc.SetAuditService(auditSvc)

	ownerTeacher := &auth.AuthUser{ID: ownerTeacherID, SchoolID: schoolID, Role: "teacher"}
	otherTeacher := &auth.AuthUser{ID: otherTeacherID, SchoolID: schoolID, Role: "teacher"}

	// 1. 跨班越权拦截（403）
	_, err = svc.BatchGradeQuestionScores(ctx, otherTeacher, asgID, "q2", BatchGradeQuestionScoresInput{
		Items: []BatchGradeQuestionScoreEntry{{SubmissionID: subID, Score: 25}},
	})
	var appErr *apierror.AppError
	if !errors.As(err, &appErr) || appErr.Status != http.StatusForbidden {
		t.Fatalf("外班教师应被 403 拦截，实际 err=%v", err)
	}

	// 2. 分值越界校验（超过 q2 满分 30）
	_, err = svc.BatchGradeQuestionScores(ctx, ownerTeacher, asgID, "q2", BatchGradeQuestionScoresInput{
		Items: []BatchGradeQuestionScoreEntry{{SubmissionID: subID, Score: 35}},
	})
	if !errors.As(err, &appErr) || appErr.Status != http.StatusBadRequest {
		t.Fatalf("超过单题满分应返回 400，实际 err=%v", err)
	}

	// 3. 批改 q2（25分 + 单题评语）：保留 q1 与既有总评语/语音/批注/量规，重算总分 45，保持 submitted 与 draft
	q2Comment := "第2题公式正确，细节微扣5分"
	res1, err := svc.BatchGradeQuestionScores(ctx, ownerTeacher, asgID, "q2", BatchGradeQuestionScoresInput{
		Items: []BatchGradeQuestionScoreEntry{{SubmissionID: subID, Score: 25, Comment: &q2Comment}},
	})
	if err != nil {
		t.Fatalf("批改 q2 失败: %v", err)
	}
	if res1["updatedCount"] != 1 {
		t.Fatalf("期望 updatedCount=1，实际 %v", res1["updatedCount"])
	}

	var (
		gotScore                                                             float64
		gotStatus, gotReleaseStatus                                          string
		gotFeedback, gotVoiceKey, gotAnnotations, gotRubric, gotQScoresJSON string
	)
	if err := pool.QueryRow(ctx,
		`SELECT score, status, grade_release_status,
		        COALESCE(feedback, ''), COALESCE(voice_feedback_key, ''),
		        COALESCE(annotations_json, ''), COALESCE(rubric_scores_json, ''),
		        COALESCE(question_scores_json, '[]')
		 FROM submissions WHERE id = $1`,
		subID,
	).Scan(&gotScore, &gotStatus, &gotReleaseStatus, &gotFeedback, &gotVoiceKey, &gotAnnotations, &gotRubric, &gotQScoresJSON); err != nil {
		t.Fatalf("query submission after q2: %v", err)
	}
	if gotScore != 45 {
		t.Fatalf("期望重算总分 45，实际 %v", gotScore)
	}
	if gotStatus != "submitted" {
		t.Fatalf("未批完 q3 时应保持 submitted，实际 %s", gotStatus)
	}
	if gotReleaseStatus != GradeReleaseStatusDraft {
		t.Fatalf("手动放分模式下应保持 draft，实际 %s", gotReleaseStatus)
	}
	if gotFeedback != existingFeedback || gotVoiceKey != existingVoiceKey || gotAnnotations != existingAnnotations || gotRubric != existingRubric {
		t.Fatalf("既有评语/语音/批注/量规不应被清空: fb=%q voice=%q ann=%q rub=%q", gotFeedback, gotVoiceKey, gotAnnotations, gotRubric)
	}

	// 4. 批改 q3（40分）：全部 3 题完成 -> status 变为 graded，score 重算为 85，但 manual 模式下仍保持 draft，且记录审计日志
	q3Comment := "压轴题思路清晰"
	_, err = svc.BatchGradeQuestionScores(ctx, ownerTeacher, asgID, "q3", BatchGradeQuestionScoresInput{
		Items: []BatchGradeQuestionScoreEntry{{SubmissionID: subID, Score: 40, Comment: &q3Comment}},
	})
	if err != nil {
		t.Fatalf("批改 q3 失败: %v", err)
	}
	if err := pool.QueryRow(ctx,
		`SELECT score, status, grade_release_status, COALESCE(question_scores_json, '[]')
		 FROM submissions WHERE id = $1`,
		subID,
	).Scan(&gotScore, &gotStatus, &gotReleaseStatus, &gotQScoresJSON); err != nil {
		t.Fatalf("query submission after q3: %v", err)
	}
	if gotScore != 85 || gotStatus != "graded" || gotReleaseStatus != GradeReleaseStatusDraft {
		t.Fatalf("全题批完后期望 score=85 status=graded release=draft，实际 score=%v status=%s release=%s", gotScore, gotStatus, gotReleaseStatus)
	}
	var finalQScores []QuestionScoreItem
	if err := json.Unmarshal([]byte(gotQScoresJSON), &finalQScores); err != nil || len(finalQScores) != 3 {
		t.Fatalf("期望完整保留 3 道题得分，实际 %s", gotQScoresJSON)
	}

	var auditCount int
	if err := pool.QueryRow(ctx,
		`SELECT COUNT(*) FROM security_audit_logs WHERE resource_id = $1 AND action = 'assignment.grade_submission'`,
		subID,
	).Scan(&auditCount); err != nil {
		t.Fatalf("query security_audit_logs: %v", err)
	}
	if auditCount < 2 {
		t.Fatalf("期望记录至少 2 条 assignment.grade_submission 审计日志，实际 %d", auditCount)
	}
}
