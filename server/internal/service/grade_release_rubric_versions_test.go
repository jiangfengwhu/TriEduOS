package service

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/db"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

func TestGradeReleasePolicyNormalizationAndDefaults(t *testing.T) {
	if got := NormalizeGradeReleasePolicy(""); got != GradeReleasePolicyImmediate {
		t.Fatalf("既有作业空放分策略应默认 immediate，实际为 %q", got)
	}
	if got := NormalizeGradeReleasePolicy("manual"); got != GradeReleasePolicyManual {
		t.Fatalf("期望 manual，实际为 %q", got)
	}
	if got := NormalizeGradeReleasePolicy("MANUAL"); got != GradeReleasePolicyManual {
		t.Fatalf("期望大小写不敏感解析为 manual，实际为 %q", got)
	}
	if _, err := ValidateAndNormalizeGradeReleasePolicy("invalid_mode"); err == nil {
		t.Fatalf("非法放分策略应返回校验错误")
	}
	if got, err := ValidateAndNormalizeGradeReleasePolicy(""); err != nil || got != GradeReleasePolicyImmediate {
		t.Fatalf("空策略校验应返回 immediate，实际 got=%q err=%v", got, err)
	}
}

func TestStudentAssignmentZeroLeakageBeforeGradeRelease(t *testing.T) {
	svc := &AssignmentService{}
	now := time.Now().UTC()
	student := &auth.AuthUser{ID: "stu_release_1", Role: "student", SchoolID: "sch_1"}
	questionsJSON, _ := json.Marshal([]AssignmentQuestion{
		{ID: "q1", Prompt: "2+2=?", Points: 10, Type: "multiple-choice", Options: []string{"A. 3", "B. 4"}, AnswerKey: "B"},
	})
	rubricJSON, _ := json.Marshal([]repository.RubricItem{
		{
			Criterion:   "论点与逻辑",
			MaxPoints:   50,
			Description: "论点明确",
			Levels: []repository.RubricLevel{
				{Label: "优秀", Points: 50, Description: "逻辑严密"},
				{Label: "良好", Points: 40, Description: "较清晰"},
			},
		},
	})
	draftScore := 88.5
	draftFeedback := "草稿评语：暂不公开，待全班校准后微调"
	rubricScoresJSON := `[{"criterion":"论点与逻辑","score":45,"maxPoints":50,"selectedLevelLabel":"优秀"}]`
	qScoresJSON := `[{"questionId":"q1","score":10,"maxPoints":10,"comment":"正确"}]`
	aiScore := 86.0
	aiFBJSON := `{"feedback":"AI草稿建议"}`
	subAt := now.Add(-2 * time.Hour)
	gradedAt := now.Add(-1 * time.Hour)
	draftStatus := GradeReleaseStatusDraft
	releasedStatus := GradeReleaseStatusReleased

	baseParams := StudentAssignmentRowParams{
		Assignment: repository.AssignmentRecord{
			ID:                  "asg_manual_1",
			CourseID:            "crs_1",
			ClassID:             "cls_1",
			TeacherUserID:       "tch_1",
			TitleZh:             "议论文写作",
			TitleEn:             "Essay",
			QuestionsJSON:       string(questionsJSON),
			RubricJSON:          string(rubricJSON),
			KnowledgePtsJSON:    "[]",
			DueAt:               now.Add(24 * time.Hour),
			MaxScore:            100,
			Status:              "published",
			AssignmentType:      "homework",
			AnswerReleasePolicy: AnswerReleaseImmediate,
			GradeReleasePolicy:  GradeReleasePolicyManual,
			CreatedAt:           now.Add(-4 * time.Hour),
		},
		Student:            student,
		ClassName:          "九年级1班",
		ClassNameEn:        "Grade 9 Class 1",
		CourseNameZh:       "语文",
		CourseNameEn:       "Chinese",
		SubmissionID:       new("sub_manual_1"),
		SubmissionStatus:   new("graded"),
		Score:              &draftScore,
		Feedback:           &draftFeedback,
		SubContent:         new("学生作答内容"),
		SubmittedAt:        &subAt,
		GradedAt:           &gradedAt,
		AISuggestedScore:   &aiScore,
		AIFeedbackJSON:     &aiFBJSON,
		RubricScoresJSON:   &rubricScoresJSON,
		QuestionScoresJSON: &qScoresJSON,
		GradeReleaseStatus: &draftStatus,
		Now:                now,
	}

	// 1. 未放分（draft）时，学生端严禁泄露分数、评语、量规分、AI建议与逐题批改结果
	draftPayload := svc.BuildStudentAssignmentItem(baseParams)
	if draftPayload["gradePendingRelease"] != true {
		t.Fatalf("未放分记录应标记 gradePendingRelease=true，实际为 %v", draftPayload["gradePendingRelease"])
	}
	if draftPayload["submissionStatus"] != "submitted" {
		t.Fatalf("未放分记录应对学生显示为 submitted 而非 graded，实际为 %v", draftPayload["submissionStatus"])
	}
	if sc, ok := draftPayload["score"].(*float64); !ok || sc != nil {
		t.Fatalf("未放分记录严禁泄露 score，实际为 %#v", draftPayload["score"])
	}
	if fb, ok := draftPayload["feedback"].(*string); !ok || fb != nil {
		t.Fatalf("未放分记录严禁泄露 feedback，实际为 %#v", draftPayload["feedback"])
	}
	if draftPayload["rubricScores"] != nil {
		t.Fatalf("未放分记录严禁泄露 rubricScores，实际为 %#v", draftPayload["rubricScores"])
	}
	if draftPayload["questionGrades"] != nil {
		t.Fatalf("未放分记录严禁泄露 questionGrades，实际为 %#v", draftPayload["questionGrades"])
	}
	if draftPayload["aiFeedback"] != nil {
		t.Fatalf("未放分记录严禁泄露 aiFeedback，实际为 %#v", draftPayload["aiFeedback"])
	}
	if subObj, ok := draftPayload["submission"].(map[string]any); ok {
		if sc, ok := subObj["score"].(*float64); !ok || sc != nil {
			t.Fatalf("嵌套 submission 严禁泄露草稿分，实际为 %#v", subObj["score"])
		}
		if fb, ok := subObj["feedback"].(*string); !ok || fb != nil {
			t.Fatalf("嵌套 submission 严禁泄露草稿评语，实际为 %#v", subObj["feedback"])
		}
	}

	// 2. 正式放分（released）后，学生端可见完整分数、评语、量规明细与逐题批改结果
	releasedParams := baseParams
	releasedParams.GradeReleaseStatus = &releasedStatus
	releasedParams.GradeReleasedAt = &now
	releasedPayload := svc.BuildStudentAssignmentItem(releasedParams)
	if releasedPayload["gradePendingRelease"] != false {
		t.Fatalf("已放分记录应标记 gradePendingRelease=false")
	}
	if releasedPayload["submissionStatus"] != "graded" {
		t.Fatalf("已放分记录应显示 graded，实际为 %v", releasedPayload["submissionStatus"])
	}
	if sc, ok := releasedPayload["score"].(*float64); !ok || sc == nil || *sc != draftScore {
		t.Fatalf("已放分记录应返回准确分数 %.1f，实际为 %#v", draftScore, releasedPayload["score"])
	}
	if fb, ok := releasedPayload["feedback"].(*string); !ok || fb == nil || *fb != draftFeedback {
		t.Fatalf("已放分记录应返回准确评语，实际为 %#v", releasedPayload["feedback"])
	}
	if releasedPayload["rubricScores"] == nil {
		t.Fatalf("已放分记录应返回 rubricScores 明细")
	}
}

func TestGradebookSummaryZeroLeakageForDraftGrades(t *testing.T) {
	students := []repository.ClassStudentSummary{
		{StudentID: "stu_1", DisplayName: "张小明"},
		{StudentID: "stu_2", DisplayName: "李小红"},
	}
	asgList := []gradebookAssignmentCol{
		{ID: "asg_1", TitleZh: "作文一", Type: "homework", MaxScore: 100, Status: "published"},
	}
	draftScore := 95.0
	releasedScore := 80.0
	draftFb := "未发布草稿评语"
	releasedFb := "已发布评语"

	subMatrix := map[string]map[string]gradebookCellData{
		"stu_1": {
			"asg_1": {
				SubmissionID:       "sub_1",
				Status:             "graded",
				Score:              &draftScore,
				Feedback:           &draftFb,
				GradeReleaseStatus: GradeReleaseStatusDraft,
				IsDraftGrade:       true,
			},
		},
		"stu_2": {
			"asg_1": {
				SubmissionID:       "sub_2",
				Status:             "graded",
				Score:              &releasedScore,
				Feedback:           &releasedFb,
				GradeReleaseStatus: GradeReleaseStatusReleased,
				IsDraftGrade:       false,
			},
		},
	}

	res := computeGradebookTargetedMatrixWithRules(students, asgList, subMatrix, false, nil, "normalize", nil)
	if asgList[0].GradedCount != 1 {
		t.Fatalf("成绩册已批改统计应仅计入已放分记录（1 份），实际为 %d", asgList[0].GradedCount)
	}
	if asgList[0].DraftGradedCount != 1 {
		t.Fatalf("成绩册待放分草稿计数应为 1，实际为 %d", asgList[0].DraftGradedCount)
	}
	if asgList[0].AverageScore == nil || *asgList[0].AverageScore != 80.0 {
		t.Fatalf("成绩册作业均分应仅计算已放分成绩 80.0，实际为 %#v", asgList[0].AverageScore)
	}
	// 检查 stu_1 单元格未泄露草稿分与草稿评语
	stu1Row := res.studentRows[0]
	if avgPtr, ok := stu1Row["averagePercent"].(*float64); !ok || avgPtr != nil {
		t.Fatalf("仅有未放分草稿分的学生，其成绩册均分应为 nil，实际为 %#v", stu1Row["averagePercent"])
	}
	cells := stu1Row["scores"].(map[string]any)
	cell1 := cells["asg_1"].(gradebookCellData)
	if cell1.Score != nil || cell1.Feedback != nil {
		t.Fatalf("成绩册未放分单元格严禁泄露草稿分与评语，实际 score=%v feedback=%v", cell1.Score, cell1.Feedback)
	}
	if !cell1.IsDraftGrade || cell1.GradeReleaseStatus != GradeReleaseStatusDraft {
		t.Fatalf("成绩册未放分单元格应保留 draft 标记")
	}
}

func TestSubmissionVersionMaskingForStudent(t *testing.T) {
	sc := 76.0
	fb := "内部草稿评语"
	gradAt := "2026-12-26T10:00:00Z"

	draftVer := SubmissionVersionItem{
		ID:                 "sver_1",
		VersionNumber:      1,
		SubmissionStatus:   "graded",
		Content:            "第一版作答",
		Score:              &sc,
		Feedback:           &fb,
		RubricScores:       []map[string]any{{"criterion": "内容", "score": 38}},
		QuestionScores:     []map[string]any{{"questionId": "q1", "score": 10}},
		GradeReleaseStatus: GradeReleaseStatusDraft,
		GradedAt:           &gradAt,
	}
	masked := MaskSubmissionVersionForStudent(draftVer)
	if masked.Score != nil || masked.Feedback != nil || masked.RubricScores != nil || masked.QuestionScores != nil || masked.GradedAt != nil {
		t.Fatalf("学生端未放分版本快照严禁泄露分数/评语/量规/逐题分")
	}
	if masked.SubmissionStatus != "submitted" {
		t.Fatalf("学生端未放分版本状态应脱敏为 submitted，实际为 %q", masked.SubmissionStatus)
	}
	if masked.Content != "第一版作答" {
		t.Fatalf("学生本人历史作答内容应保持完整")
	}

	releasedVer := draftVer
	releasedVer.GradeReleaseStatus = GradeReleaseStatusReleased
	unmasked := MaskSubmissionVersionForStudent(releasedVer)
	if unmasked.Score == nil || *unmasked.Score != sc || unmasked.Feedback == nil || *unmasked.Feedback != fb {
		t.Fatalf("已放分历史版本应对学生正常展示分数与评语")
	}
}

func TestNormalizeRubricItems_MultiLevelAndLegacyBackwardCompatibility(t *testing.T) {
	// 1. 旧版扁平三字段量规向后兼容
	legacy := []repository.RubricItem{
		{Criterion: "解题步骤", MaxPoints: 40, Description: "过程完整规范"},
		{Criterion: "结果准确", MaxPoints: 60, Description: "最终答案正确"},
	}
	normLegacy, totalLegacy, err := NormalizeRubricItems(legacy)
	if err != nil {
		t.Fatalf("旧版扁平量规应通过校验，err=%v", err)
	}
	if totalLegacy != 100 || len(normLegacy) != 2 || len(normLegacy[0].Levels) != 0 {
		t.Fatalf("旧版扁平量规解析异常: total=%d items=%+v", totalLegacy, normLegacy)
	}

	// 2. 多档位量规自动规范化并推导满分
	multi := []repository.RubricItem{
		{
			Criterion:   "立意与结构",
			MaxPoints:   0, // 应自动取最高档位 50
			Description: "中心思想与篇章布局",
			Levels: []repository.RubricLevel{
				{Label: "优秀", Points: 50, Description: "立意深刻，结构严谨"},
				{Label: "良好", Points: 40, Description: "立意明确，结构完整"},
				{Label: "合格", Points: 30, Description: "基本切题"},
				{Label: "待提高", Points: 15, Description: "偏题或结构混乱"},
			},
		},
		{
			Criterion:   "语言表达",
			MaxPoints:   50,
			Description: "文采与流畅度",
			Levels: []repository.RubricLevel{
				{Label: "优秀", Points: 50, Description: "文笔流畅生动"},
				{Label: "良好", Points: 38, Description: "表达通顺"},
			},
		},
	}
	normMulti, totalMulti, err := NormalizeRubricItems(multi)
	if err != nil {
		t.Fatalf("多档位量规应通过校验，err=%v", err)
	}
	if totalMulti != 100 || normMulti[0].MaxPoints != 50 || len(normMulti[0].Levels) != 4 {
		t.Fatalf("多档位量规规范化结果不符: total=%d item0=%+v", totalMulti, normMulti[0])
	}

	// 3. 非法输入校验
	if _, _, err := NormalizeRubricItems([]repository.RubricItem{{Criterion: "", MaxPoints: 10}}); err == nil {
		t.Fatalf("空维度名称应返回校验错误")
	}
	if _, _, err := NormalizeRubricItems([]repository.RubricItem{
		{Criterion: "维度", MaxPoints: 10, Levels: []repository.RubricLevel{{Label: "优秀", Points: -5}}},
	}); err == nil {
		t.Fatalf("负分档位应返回校验错误")
	}
}

func TestRubricTemplateLibraryTenantAndScopePermissions(t *testing.T) {
	teacherA := &auth.AuthUser{ID: "tch_a", SchoolID: "sch_01", Role: "teacher"}
	teacherA2 := &auth.AuthUser{ID: "tch_a2", SchoolID: "sch_01", Role: "teacher"}
	teacherB := &auth.AuthUser{ID: "tch_b", SchoolID: "sch_02", Role: "teacher"}
	adminA := &auth.AuthUser{ID: "adm_a", SchoolID: "sch_01", Role: "admin"}
	adminB := &auth.AuthUser{ID: "adm_b", SchoolID: "sch_02", Role: "admin"}
	studentA := &auth.AuthUser{ID: "stu_a", SchoolID: "sch_01", Role: "student"}

	// 个人模板：仅创建者本人可读、可修改
	if !CanReadRubricTemplate(teacherA, "sch_01", "tch_a", "personal") || !CanModifyRubricTemplate(teacherA, "sch_01", "tch_a", "personal") {
		t.Fatalf("创建者应可读写自己的个人量规模板")
	}
	if CanReadRubricTemplate(teacherA2, "sch_01", "tch_a", "personal") || CanModifyRubricTemplate(teacherA2, "sch_01", "tch_a", "personal") {
		t.Fatalf("同校其他教师不可读写他人个人量规模板")
	}
	if CanModifyRubricTemplate(adminA, "sch_01", "tch_a", "personal") {
		t.Fatalf("管理员不可编辑删除他人个人量规模板")
	}

	// 校本共享模板：同校教师可读，但仅创建者或同校管理员可修改删除
	if !CanReadRubricTemplate(teacherA2, "sch_01", "tch_a", "school") {
		t.Fatalf("同校其他教师应可读取校本共享量规模板")
	}
	if CanModifyRubricTemplate(teacherA2, "sch_01", "tch_a", "school") {
		t.Fatalf("非创建者的同校教师不可修改校本共享量规模板")
	}
	if !CanModifyRubricTemplate(teacherA, "sch_01", "tch_a", "school") || !CanModifyRubricTemplate(adminA, "sch_01", "tch_a", "school") {
		t.Fatalf("创建者或同校管理员应可修改校本共享量规模板")
	}

	// 跨校与学生角色严格拦截
	if CanReadRubricTemplate(teacherB, "sch_01", "tch_a", "school") || CanModifyRubricTemplate(adminB, "sch_01", "tch_a", "school") {
		t.Fatalf("跨校教师与跨校管理员严禁访问或修改本校量规模板")
	}
	if CanReadRubricTemplate(studentA, "sch_01", "tch_a", "school") {
		t.Fatalf("学生角色严禁访问量规模板库")
	}
}

func TestDecideGradeReleaseForWrite_DomainRules(t *testing.T) {
	now := time.Date(2026, 12, 26, 10, 0, 0, 0, time.UTC)

	// 1. manual + graded => draft, clear released_at/by, block notify
	dManual := DecideGradeReleaseForWrite(GradeReleasePolicyManual, "graded", "tch_1", now)
	if dManual.ReleaseStatus != GradeReleaseStatusDraft || dManual.ReleasedAt != nil || dManual.ReleasedBy != nil || dManual.AllowNotify {
		t.Fatalf("manual + graded 决策不符合预期: %+v", dManual)
	}

	// 2. immediate (or empty default) + graded => released, record timestamp/actor, allow notify
	dImm := DecideGradeReleaseForWrite("", "graded", "tch_1", now)
	if dImm.ReleaseStatus != GradeReleaseStatusReleased || dImm.ReleasedAt == nil || !dImm.ReleasedAt.Equal(now) || dImm.ReleasedBy == nil || *dImm.ReleasedBy != "tch_1" || !dImm.AllowNotify {
		t.Fatalf("immediate + graded 决策不符合预期: %+v", dImm)
	}

	// 3. excused / pending / submitted => released (DB check-safe), clear released_at/by, no notify
	for _, st := range []string{"excused", "pending", "submitted"} {
		dNonGraded := DecideGradeReleaseForWrite(GradeReleasePolicyManual, st, "tch_1", now)
		if dNonGraded.ReleaseStatus != GradeReleaseStatusReleased || dNonGraded.ReleasedAt != nil || dNonGraded.ReleasedBy != nil || dNonGraded.AllowNotify {
			t.Fatalf("非 graded 状态 %q 决策不符合预期: %+v", st, dNonGraded)
		}
	}
}

func TestManualGradeReleasePolicy_GradebookThreeChannelsAndStudentAnswerIsolation_PG(t *testing.T) {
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

	suffix := fmt.Sprintf("mgrp_%d", time.Now().UnixNano())
	schoolID := "sch_" + suffix
	teacherID := "usr_t_" + suffix
	parentID := "usr_p_" + suffix
	stu1ID := "usr_s1_" + suffix
	stu2ID := "usr_s2_" + suffix
	stu3ID := "usr_s3_" + suffix
	classID := "cls_" + suffix
	courseID := "crs_" + suffix
	asgID := "asg_" + suffix

	t.Cleanup(func() {
		cCtx, cCancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cCancel()
		_, _ = pool.Exec(cCtx, `DELETE FROM notifications WHERE user_id = ANY($1)`, []string{stu1ID, stu2ID, stu3ID, parentID})
		_, _ = pool.Exec(cCtx, `DELETE FROM submissions WHERE assignment_id = $1`, asgID)
		_, _ = pool.Exec(cCtx, `DELETE FROM assignments WHERE id = $1`, asgID)
		_, _ = pool.Exec(cCtx, `DELETE FROM subjects_courses WHERE id = $1`, courseID)
		_, _ = pool.Exec(cCtx, `DELETE FROM parent_student_links WHERE parent_user_id = $1`, parentID)
		_, _ = pool.Exec(cCtx, `DELETE FROM class_enrollments WHERE class_id = $1`, classID)
		_, _ = pool.Exec(cCtx, `DELETE FROM grades_classes WHERE id = $1`, classID)
		_, _ = pool.Exec(cCtx, `DELETE FROM users WHERE id = ANY($1)`, []string{teacherID, parentID, stu1ID, stu2ID, stu3ID})
		_, _ = pool.Exec(cCtx, `DELETE FROM schools WHERE id = $1`, schoolID)
	})

	if _, err := pool.Exec(ctx, `INSERT INTO schools (id, code, name, name_en) VALUES ($1, $2, '测试学校', 'Test School')`, schoolID, "code_"+suffix); err != nil {
		t.Fatalf("insert school: %v", err)
	}
	for _, u := range []struct{ id, role, name string }{
		{teacherID, "teacher", "王老师"},
		{parentID, "parent", "学生1家长"},
		{stu1ID, "student", "张一"},
		{stu2ID, "student", "李二"},
		{stu3ID, "student", "王三"},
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
		"psl_"+suffix, parentID, stu1ID,
	); err != nil {
		t.Fatalf("insert parent link: %v", err)
	}
	if _, err := pool.Exec(ctx,
		`INSERT INTO grades_classes (id, school_id, stage, grade_level, class_name, class_name_en, subject, academic_year, homeroom_teacher_id)
		 VALUES ($1, $2, 'middle', 8, '八年级一班', 'Grade 8 Class 1', '数学', '2025-2026', $3)`,
		classID, schoolID, teacherID,
	); err != nil {
		t.Fatalf("insert class: %v", err)
	}
	for idx, sid := range []string{stu1ID, stu2ID, stu3ID} {
		if _, err := pool.Exec(ctx,
			`INSERT INTO class_enrollments (id, class_id, student_user_id) VALUES ($1, $2, $3)`,
			fmt.Sprintf("ce_%d_%s", idx, suffix), classID, sid,
		); err != nil {
			t.Fatalf("insert enrollment %s: %v", sid, err)
		}
	}
	if _, err := pool.Exec(ctx,
		`INSERT INTO subjects_courses (id, school_id, class_id, teacher_user_id, code, name_zh, name_en, stage)
		 VALUES ($1, $2, $3, $4, $5, '数学', 'Math', 'middle')`,
		courseID, schoolID, classID, teacherID, "MATH_"+suffix,
	); err != nil {
		t.Fatalf("insert course: %v", err)
	}

	questionsJSON, _ := json.Marshal([]AssignmentQuestion{
		{
			ID:          "q1",
			Prompt:      "1 + 1 = ?",
			Points:      100,
			Type:        "multiple-choice",
			Options:   []string{"A. 1", "B. 2"},
			AnswerKey: "B",
		},
	})
	now := time.Now().UTC()
	if _, err := pool.Exec(ctx,
		`INSERT INTO assignments (id, course_id, class_id, teacher_user_id, title_zh, title_en, assignment_type, due_at, max_score, status, questions_json, answer_release_policy, grade_release_policy)
		 VALUES ($1, $2, $3, $4, '单元测试一', 'Unit Quiz 1', 'quiz', $5, 100, 'published', $6, 'immediate', 'manual')`,
		asgID, courseID, classID, teacherID, now.Add(24*time.Hour), string(questionsJSON),
	); err != nil {
		t.Fatalf("insert manual assignment: %v", err)
	}

	asgRepo := repository.NewAssignmentRepository(pool)
	classRepo := repository.NewClassRepository(pool)
	svc := NewAssignmentService(asgRepo, classRepo, nil, nil)

	teacher := &auth.AuthUser{ID: teacherID, SchoolID: schoolID, Role: "teacher"}
	stu1 := &auth.AuthUser{ID: stu1ID, SchoolID: schoolID, Role: "student"}

	// Channel 1: UpsertGradebookCell with notify=true -> MUST write draft and send 0 notifications
	s92 := 92.0
	fb := "草稿评语1"
	upsertRes, err := svc.UpsertGradebookCell(ctx, teacher, classID, asgID, stu1ID, UpsertGradebookCellInput{
		Score:    &s92,
		Status:   "graded",
		Feedback: &fb,
		Notify:   true,
	})
	if err != nil {
		t.Fatalf("UpsertGradebookCell failed: %v", err)
	}
	if upsertRes["gradeReleaseStatus"] != GradeReleaseStatusDraft {
		t.Fatalf("expected UpsertGradebookCell gradeReleaseStatus=draft, got %#v", upsertRes["gradeReleaseStatus"])
	}

	var notifCount int
	if err := pool.QueryRow(ctx, `SELECT COUNT(*) FROM notifications WHERE user_id = ANY($1) AND category = 'grade'`, []string{stu1ID, parentID}).Scan(&notifCount); err != nil {
		t.Fatalf("count notifications: %v", err)
	}
	if notifCount != 0 {
		t.Fatalf("manual 策略下 UpsertGradebookCell(notify=true) 严禁发送成绩通知，实际发送 %d 条", notifCount)
	}

	// Channel 2: CommitGradebookCSVImport for stu2 -> MUST write draft
	csvBody := fmt.Sprintf("studentEmail,单元测试一\n%s@test.edu,85\n", stu2ID)
	csvRes, err := svc.CommitGradebookCSVImport(ctx, teacher, classID, GradebookCSVImportInput{
		CSVContent: csvBody,
		Notify:     true,
	})
	if err != nil {
		t.Fatalf("CommitGradebookCSVImport failed: %v", err)
	}
	if csvRes["draftGradedCount"] != 1 || csvRes["gradeReleaseStatus"] != GradeReleaseStatusDraft {
		t.Fatalf("expected CSV import draftGradedCount=1 gradeReleaseStatus=draft, got %+v", csvRes)
	}

	// Channel 3: BatchGradeAssignmentColumn (fill_default) for remaining blank stu3 -> MUST write draft
	s78 := 78.0
	batchRes, err := svc.BatchGradeAssignmentColumn(ctx, teacher, classID, asgID, BatchGradeAssignmentInput{
		Mode:   BatchGradeModeFillDefault,
		Score:  &s78,
		Notify: true,
	})
	if err != nil {
		t.Fatalf("BatchGradeAssignmentColumn failed: %v", err)
	}
	if batchRes["updatedCount"] != 1 || batchRes["gradeReleaseStatus"] != GradeReleaseStatusDraft {
		t.Fatalf("expected BatchGradeAssignmentColumn updatedCount=1 gradeReleaseStatus=draft, got %+v", batchRes)
	}

	// Verify DB rows for all 3 students are draft with NULL released_at/by
	for _, sid := range []string{stu1ID, stu2ID, stu3ID} {
		var relSt string
		var relAt *time.Time
		var relBy *string
		if err := pool.QueryRow(ctx,
			`SELECT grade_release_status, grade_released_at, grade_released_by FROM submissions WHERE assignment_id = $1 AND student_user_id = $2`,
			asgID, sid,
		).Scan(&relSt, &relAt, &relBy); err != nil {
			t.Fatalf("query submission %s: %v", sid, err)
		}
		if relSt != GradeReleaseStatusDraft || relAt != nil || relBy != nil {
			t.Fatalf("student %s expected draft with nil released_at/by, got status=%q at=%v by=%v", sid, relSt, relAt, relBy)
		}
	}

	// Verify GetClassGradebook exposes gradeReleasePolicy="manual" and draftGradedCount=3
	gb, err := svc.GetClassGradebook(ctx, teacher, classID)
	if err != nil {
		t.Fatalf("GetClassGradebook failed: %v", err)
	}
	cols, ok := gb["assignments"].([]gradebookAssignmentCol)
	if !ok || len(cols) != 1 {
		t.Fatalf("unexpected gradebook assignments payload: %#v", gb["assignments"])
	}
	if cols[0].GradeReleasePolicy != GradeReleasePolicyManual || cols[0].DraftGradedCount != 3 {
		t.Fatalf("expected gradeReleasePolicy=manual draftGradedCount=3, got policy=%q draft=%d", cols[0].GradeReleasePolicy, cols[0].DraftGradedCount)
	}

	// Verify student ListClassAssignments & GetAssignmentDetail DO NOT reveal answers while draft
	listItems, err := svc.ListClassAssignments(ctx, stu1, classID)
	if err != nil || len(listItems) != 1 {
		t.Fatalf("ListClassAssignments failed: len=%d err=%v", len(listItems), err)
	}
	if listItems[0]["answersReleased"] != false {
		t.Fatalf("draft 状态下 ListAssignments answersReleased 应为 false，实际为 %#v", listItems[0]["answersReleased"])
	}
	if qs, ok := listItems[0]["questions"].([]AssignmentQuestion); ok && len(qs) > 0 {
		if qs[0].AnswerKey != "" {
			t.Fatalf("draft 状态下 ListAssignments 严禁泄露标准答案: %+v", qs[0])
		}
	}

	detailDraft, err := svc.GetAssignmentDetail(ctx, stu1, asgID)
	if err != nil {
		t.Fatalf("GetAssignmentDetail failed: %v", err)
	}
	if detailDraft["answersReleased"] != false {
		t.Fatalf("draft 状态下 GetAssignmentDetail answersReleased 应为 false，实际为 %#v", detailDraft["answersReleased"])
	}
	if qs, ok := detailDraft["questions"].([]AssignmentQuestion); ok && len(qs) > 0 {
		if qs[0].AnswerKey != "" {
			t.Fatalf("draft 状态下 GetAssignmentDetail 严禁泄露标准答案: %+v", qs[0])
		}
	}

	// Release grades via existing idempotent ReleaseAssignmentGrades
	relRes, err := svc.ReleaseAssignmentGrades(ctx, teacher, asgID)
	if err != nil {
		t.Fatalf("ReleaseAssignmentGrades failed: %v", err)
	}
	if relRes["releasedCount"] != 3 {
		t.Fatalf("expected releasedCount=3, got %+v", relRes)
	}

	// After release: gradebook draftGradedCount == 0, notifications dispatched, student answers unlocked
	gbAfter, err := svc.GetClassGradebook(ctx, teacher, classID)
	if err != nil {
		t.Fatalf("GetClassGradebook after release failed: %v", err)
	}
	colsAfter := gbAfter["assignments"].([]gradebookAssignmentCol)
	if colsAfter[0].DraftGradedCount != 0 || colsAfter[0].GradedCount != 3 {
		t.Fatalf("放分后期望 draftGradedCount=0 gradedCount=3, 实际 draft=%d graded=%d", colsAfter[0].DraftGradedCount, colsAfter[0].GradedCount)
	}

	if err := pool.QueryRow(ctx, `SELECT COUNT(*) FROM notifications WHERE user_id = ANY($1) AND category = 'grade'`, []string{stu1ID, parentID}).Scan(&notifCount); err != nil {
		t.Fatalf("count notifications after release: %v", err)
	}
	if notifCount < 2 {
		t.Fatalf("放分后应向学生与家长补发成绩通知（>=2 条），实际为 %d", notifCount)
	}

	detailReleased, err := svc.GetAssignmentDetail(ctx, stu1, asgID)
	if err != nil {
		t.Fatalf("GetAssignmentDetail after release failed: %v", err)
	}
	if detailReleased["answersReleased"] != true {
		t.Fatalf("放分后 GetAssignmentDetail answersReleased 应为 true，实际为 %#v", detailReleased["answersReleased"])
	}
	if qs, ok := detailReleased["questions"].([]AssignmentQuestion); !ok || len(qs) == 0 || qs[0].AnswerKey != "B" {
		t.Fatalf("放分后 GetAssignmentDetail 应正常返回标准答案: %+v", detailReleased["questions"])
	}
}

type gradeReleaseQueryTracer struct {
	mu   sync.Mutex
	sqls []string
}

func (tr *gradeReleaseQueryTracer) TraceQueryStart(ctx context.Context, _ *pgx.Conn, data pgx.TraceQueryStartData) context.Context {
	tr.mu.Lock()
	tr.sqls = append(tr.sqls, strings.TrimSpace(data.SQL))
	tr.mu.Unlock()
	return ctx
}

func (tr *gradeReleaseQueryTracer) TraceQueryEnd(_ context.Context, _ *pgx.Conn, _ pgx.TraceQueryEndData) {
}

func (tr *gradeReleaseQueryTracer) Reset() {
	tr.mu.Lock()
	tr.sqls = nil
	tr.mu.Unlock()
}

func (tr *gradeReleaseQueryTracer) Snapshot() []string {
	tr.mu.Lock()
	defer tr.mu.Unlock()
	out := make([]string, len(tr.sqls))
	copy(out, tr.sqls)
	return out
}

func TestDispatchReleasedGradeSideEffects_LegacyMistakeIngestorFallback(t *testing.T) {
	legacy := &legacyOnlyMistakeIngestor{}
	svc := &AssignmentService{mistakeIngestor: legacy}
	teacher := &auth.AuthUser{ID: "tch_fallback_1", SchoolID: "sch_1", Role: "teacher"}

	qsJSON, _ := json.Marshal([]AssignmentQuestion{
		{ID: "q1", Prompt: "2 + 3 = ?", Points: 50, Type: "single_choice", Options: []string{"A. 4", "B. 5"}, AnswerKey: "B"},
		{ID: "q2", Prompt: "3 + 4 = ?", Points: 50, Type: "single_choice", Options: []string{"A. 6", "B. 7"}, AnswerKey: "B"},
	})
	items := []releasedSubmissionSideEffect{
		{
			SubmissionID:     "sub_fb_1",
			AssignmentID:     "asg_fb_1",
			StudentID:        "stu_fb_1",
			StudentSchoolID:  "sch_1",
			ClassID:          "cls_1",
			CourseID:         "crs_1",
			TitleZh:          "回退测试作业",
			CourseSubject:    "数学",
			QuestionsJSON:    string(qsJSON),
			KnowledgePtsJSON: `["有理数加法"]`,
			MaxScore:         100,
			SubAnswersJSON:   `[{"questionId":"q1","answer":"A"},{"questionId":"q2","answer":"B"}]`,
			Score:            50,
			Feedback:         "计算粗心",
		},
		{
			SubmissionID:     "sub_fb_2",
			AssignmentID:     "asg_fb_1",
			StudentID:        "stu_fb_2",
			StudentSchoolID:  "sch_1",
			ClassID:          "cls_1",
			CourseID:         "crs_1",
			TitleZh:          "回退测试作业",
			CourseSubject:    "数学",
			QuestionsJSON:    string(qsJSON),
			KnowledgePtsJSON: `["有理数加法"]`,
			MaxScore:         100,
			SubAnswersJSON:   `[{"questionId":"q1","answer":"B"},{"questionId":"q2","answer":"A"}]`,
			Score:            50,
			Feedback:         "注意进位",
		},
	}

	stuNotifs, parentNotifs := svc.dispatchReleasedGradeSideEffects(context.Background(), teacher, items)
	if stuNotifs != 2 || parentNotifs != 0 {
		t.Fatalf("期望学生通知计数 2、家长通知计数 0，实际 student=%d parent=%d", stuNotifs, parentNotifs)
	}
	if len(legacy.calls) != 2 {
		t.Fatalf("仅实现 MistakeIngestor 时应平滑回退并调用 2 次，实际 %d 次", len(legacy.calls))
	}
	if len(legacy.calls[0].Items) != 1 || legacy.calls[0].Items[0].KnowledgePoint != "有理数加法" {
		t.Fatalf("回退调用应保留作业知识点与错题明细，实际 %+v", legacy.calls[0])
	}
}

func TestReleaseAssignmentGrades_BatchSideEffectsQueryBudgetAndIdempotency_PG16(t *testing.T) {
	testDSN := strings.TrimSpace(os.Getenv("TEST_DATABASE_URL"))
	if testDSN == "" {
		t.Skip("TEST_DATABASE_URL is not set; skipping PostgreSQL 16 batch grade release query-budget test")
	}

	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()

	adminPool, err := db.OpenPostgres(ctx, db.PoolConfig{URL: testDSN, MaxConns: 2, MinConns: 1})
	if err != nil {
		t.Fatalf("OpenPostgres(admin) failed: %v", err)
	}
	defer adminPool.Close()

	schemaName := fmt.Sprintf("test_release_batch_%d", time.Now().UTC().UnixNano())
	if _, err := adminPool.Exec(ctx, fmt.Sprintf(`CREATE SCHEMA "%s"`, schemaName)); err != nil {
		t.Fatalf("create isolated schema %s: %v", schemaName, err)
	}
	t.Cleanup(func() {
		cleanCtx, cleanCancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cleanCancel()
		_, _ = adminPool.Exec(cleanCtx, fmt.Sprintf(`DROP SCHEMA IF EXISTS "%s" CASCADE`, schemaName))
	})

	tracer := &gradeReleaseQueryTracer{}
	poolCfg, err := pgxpool.ParseConfig(testDSN)
	if err != nil {
		t.Fatalf("ParseConfig failed: %v", err)
	}
	poolCfg.MaxConns = 6
	poolCfg.MinConns = 1
	poolCfg.ConnConfig.Tracer = tracer
	if poolCfg.ConnConfig.RuntimeParams == nil {
		poolCfg.ConnConfig.RuntimeParams = make(map[string]string)
	}
	poolCfg.ConnConfig.RuntimeParams["search_path"] = fmt.Sprintf(`"%s", public`, schemaName)

	pool, err := pgxpool.NewWithConfig(ctx, poolCfg)
	if err != nil {
		t.Fatalf("pgxpool.NewWithConfig failed: %v", err)
	}
	t.Cleanup(func() { pool.Close() })

	if _, err := db.RunMigrations(ctx, pool, filepath.Join("..", "..", "migrations")); err != nil {
		t.Fatalf("RunMigrations failed: %v", err)
	}

	const (
		studentCount = 50
		kpCount      = 3
		mistakesEach = 3
	)
	schoolID := "sch_rel_batch_50"
	teacherID := "tch_rel_batch_50"
	classID := "cls_rel_batch_50"
	courseID := "crs_rel_batch_50"
	asgID := "asg_rel_batch_50"

	if _, err := pool.Exec(ctx, `INSERT INTO schools (id, name, name_en, code) VALUES ($1, '大班放分测试校', 'Batch Release School', 'BRS50')`, schoolID); err != nil {
		t.Fatalf("seed school: %v", err)
	}
	if _, err := pool.Exec(ctx, `
		INSERT INTO users (id, school_id, email, display_name, display_name_en, role)
		VALUES ($1, $2, 'tch_rel_batch_50@test.edu', '张老师', 'Teacher Zhang', 'teacher')
	`, teacherID, schoolID); err != nil {
		t.Fatalf("seed teacher: %v", err)
	}
	if _, err := pool.Exec(ctx, `
		INSERT INTO grades_classes (id, school_id, stage, grade_level, class_name, class_name_en, subject, academic_year, homeroom_teacher_id)
		VALUES ($1, $2, 'middle', 8, '八年级1班', 'Grade 8 Class 1', '数学', '2026-2027', $3)
	`, classID, schoolID, teacherID); err != nil {
		t.Fatalf("seed class: %v", err)
	}
	if _, err := pool.Exec(ctx, `
		INSERT INTO subjects_courses (id, school_id, class_id, teacher_user_id, code, name_zh, name_en, stage)
		VALUES ($1, $2, $3, $4, 'MATH8B', '数学', 'Math', 'middle')
	`, courseID, schoolID, classID, teacherID); err != nil {
		t.Fatalf("seed course: %v", err)
	}

	// 写入 3 个精确匹配的知识点节点
	kpNames := []string{"批量放分知识点甲", "批量放分知识点乙", "批量放分知识点丙"}
	kpNodeIDs := []string{"kn_rel_batch_1", "kn_rel_batch_2", "kn_rel_batch_3"}
	for i := range kpNames {
		if _, err := pool.Exec(ctx, `
			INSERT INTO knowledge_nodes (id, subject_code, subject_zh, subject_en, name_zh, name_en, stage, grade_level, difficulty)
			VALUES ($1, 'math', '数学', 'Math', $2, $3, 'middle', 8, 'medium')
		`, kpNodeIDs[i], kpNames[i], fmt.Sprintf("Batch Release KP %d", i+1)); err != nil {
			t.Fatalf("seed knowledge node %d: %v", i, err)
		}
	}

	// 写入 4 道题（1 道答对客观题 + 3 道答错题，确保每名学生产生 3 道错题）
	questions := []AssignmentQuestion{
		{ID: "q_ok", Prompt: "基础题：2 + 2 = ?", Points: 25, Type: "single_choice", Options: []string{"A. 3", "B. 4"}, AnswerKey: "B"},
		{ID: "q_w1", Prompt: "错题1：解方程 2x - 6 = 0", Points: 25, Type: "single_choice", Options: []string{"A. 2", "B. 3"}, AnswerKey: "B"},
		{ID: "q_w2", Prompt: "错题2：解方程 x^2 = 9 的正根", Points: 25, Type: "single_choice", Options: []string{"A. 2", "B. 3"}, AnswerKey: "B"},
		{ID: "q_w3", Prompt: "错题3：已知直角边 6 和 8 求斜边", Points: 25, Type: "single_choice", Options: []string{"A. 9", "B. 10"}, AnswerKey: "B"},
	}
	qsJSON, _ := json.Marshal(questions)
	kpJSON, _ := json.Marshal(kpNames)

	if _, err := pool.Exec(ctx, `
		INSERT INTO assignments (
			id, course_id, class_id, teacher_user_id, title_zh, title_en,
			description_zh, description_en, questions_json, rubric_json,
			knowledge_points_json, due_at, max_score, status, assignment_type, grade_release_policy
		) VALUES (
			$1, $2, $3, $4, '50人班级期中数学测试', '50-Student Midterm Math Quiz',
			'测试说明', 'Quiz Desc', $5, '[]',
			$6, NOW() + INTERVAL '2 days', 100, 'published', 'quiz', 'manual'
		)
	`, asgID, courseID, classID, teacherID, string(qsJSON), string(kpJSON)); err != nil {
		t.Fatalf("seed assignment: %v", err)
	}

	studentIDs := make([]string, studentCount)
	parentIDs := make([]string, studentCount)
	submissionIDs := make([]string, studentCount)
	wrongAnswersJSON := `[{"questionId":"q_ok","answer":"B"},{"questionId":"q_w1","answer":"A"},{"questionId":"q_w2","answer":"A"},{"questionId":"q_w3","answer":"A"}]`

	for i := range studentCount {
		stuID := fmt.Sprintf("stu_rel_batch_%02d", i+1)
		parID := fmt.Sprintf("par_rel_batch_%02d", i+1)
		subID := fmt.Sprintf("sub_rel_batch_%02d", i+1)
		studentIDs[i] = stuID
		parentIDs[i] = parID
		submissionIDs[i] = subID

		if _, err := pool.Exec(ctx, `
			INSERT INTO users (id, school_id, email, display_name, display_name_en, role)
			VALUES
				($1, $3, $4, $5, $6, 'student'),
				($2, $3, $7, $8, $9, 'parent')
		`, stuID, parID, schoolID,
			stuID+"@test.edu", fmt.Sprintf("学生%02d", i+1), fmt.Sprintf("Student %02d", i+1),
			parID+"@test.edu", fmt.Sprintf("家长%02d", i+1), fmt.Sprintf("Parent %02d", i+1),
		); err != nil {
			t.Fatalf("seed users %d: %v", i, err)
		}
		if _, err := pool.Exec(ctx, `
			INSERT INTO class_enrollments (id, class_id, student_user_id)
			VALUES ($1, $2, $3)
		`, fmt.Sprintf("enr_rel_batch_%02d", i+1), classID, stuID); err != nil {
			t.Fatalf("seed enrollment %d: %v", i, err)
		}
		if _, err := pool.Exec(ctx, `
			INSERT INTO parent_student_links (id, parent_user_id, student_user_id, relationship)
			VALUES ($1, $2, $3, 'mother')
		`, fmt.Sprintf("psl_rel_batch_%02d", i+1), parID, stuID); err != nil {
			t.Fatalf("seed parent link %d: %v", i, err)
		}
		if _, err := pool.Exec(ctx, `
			INSERT INTO submissions (
				id, assignment_id, student_user_id, content, answers_json,
				status, score, feedback, grade_release_status, revision_count
			) VALUES (
				$1, $2, $3, '学生作答内容', $4,
				'graded', 75, '计算步骤需更规范', 'draft', 1
			)
		`, subID, asgID, stuID, wrongAnswersJSON); err != nil {
			t.Fatalf("seed submission %d: %v", i, err)
		}
	}

	asgRepo := repository.NewAssignmentRepository(pool)
	classRepo := repository.NewClassRepository(pool)
	commRepo := repository.NewCommunicationRepository(pool)
	mistakeSvc := NewMistakeService(repository.NewMistakeRepository(pool))

	svc := NewAssignmentService(asgRepo, classRepo, commRepo, nil)
	svc.SetMistakeIngestor(mistakeSvc)
	teacher := &auth.AuthUser{ID: teacherID, SchoolID: schoolID, Role: "teacher"}

	// 执行全班批量放分并统计 SQL 次数
	tracer.Reset()
	relRes, err := svc.ReleaseAssignmentGrades(ctx, teacher, asgID)
	if err != nil {
		t.Fatalf("ReleaseAssignmentGrades failed: %v", err)
	}
	recordedSQLs := tracer.Snapshot()

	// 拆分主放分事务（含提交）与后置副作用 SQL（commit 之后的所有 SQL）
	sideEffectStart := -1
	for i, q := range recordedSQLs {
		if strings.EqualFold(strings.TrimSpace(q), "commit") {
			sideEffectStart = i + 1
			break
		}
	}
	if sideEffectStart < 0 || sideEffectStart >= len(recordedSQLs) {
		t.Fatalf("未能定位放分主事务 COMMIT，捕获 SQL 共 %d 条: %v", len(recordedSQLs), recordedSQLs)
	}
	sideEffectSQLs := recordedSQLs[sideEffectStart:]
	sideEffectNonTxControl := 0
	for _, q := range sideEffectSQLs {
		upper := strings.ToUpper(strings.TrimSpace(q))
		if upper == "BEGIN" || upper == "COMMIT" || upper == "ROLLBACK" {
			continue
		}
		sideEffectNonTxControl++
	}
	t.Logf("50人班级批量放分总 SQL=%d 次，后置副作用 SQL=%d 次（非事务控制 %d 次）",
		len(recordedSQLs), len(sideEffectSQLs), sideEffectNonTxControl)
	if len(sideEffectSQLs) > 15 {
		t.Fatalf("50人班级批量放分后置副作用总 SQL（含事务控制）超过 15 次：实际 %d 次（非事务控制 %d 次）\nSQLs:\n%s",
			len(sideEffectSQLs), sideEffectNonTxControl, strings.Join(sideEffectSQLs, "\n---\n"))
	}

	// 校验返回体统计字段
	if relRes["releasedCount"] != studentCount || relRes["notifiedStudents"] != studentCount || relRes["notifiedParents"] != studentCount {
		t.Fatalf("批量放分返回统计异常: %+v", relRes)
	}
	if relRes["idempotentNoop"] != false {
		t.Fatalf("首次放分 idempotentNoop 应为 false，实际 %+v", relRes)
	}

	// 校验 BKT、错题本、通知落库数量完全一致
	var idempCount, masteryCount, masteryAttemptsSum, mistakeCount, notifCount int
	if err := pool.QueryRow(ctx, `SELECT COUNT(*) FROM bkt_observation_idempotency WHERE school_id = $1`, schoolID).Scan(&idempCount); err != nil {
		t.Fatalf("count bkt_observation_idempotency: %v", err)
	}
	if idempCount != studentCount*kpCount {
		t.Fatalf("期望 bkt_observation_idempotency=%d，实际 %d", studentCount*kpCount, idempCount)
	}
	if err := pool.QueryRow(ctx, `SELECT COUNT(*), COALESCE(SUM(attempts), 0) FROM student_knowledge_mastery WHERE school_id = $1`, schoolID).Scan(&masteryCount, &masteryAttemptsSum); err != nil {
		t.Fatalf("count student_knowledge_mastery: %v", err)
	}
	if masteryCount != studentCount*kpCount || masteryAttemptsSum != studentCount*kpCount {
		t.Fatalf("期望 student_knowledge_mastery 行数=%d 且总 attempts=%d，实际 rows=%d attempts=%d",
			studentCount*kpCount, studentCount*kpCount, masteryCount, masteryAttemptsSum)
	}
	if err := pool.QueryRow(ctx, `SELECT COUNT(*) FROM student_mistakes WHERE assignment_id = $1`, asgID).Scan(&mistakeCount); err != nil {
		t.Fatalf("count student_mistakes: %v", err)
	}
	if mistakeCount != studentCount*mistakesEach {
		t.Fatalf("期望 student_mistakes=%d，实际 %d", studentCount*mistakesEach, mistakeCount)
	}
	if err := pool.QueryRow(ctx, `SELECT COUNT(*) FROM notifications WHERE school_id = $1 AND category = 'grade'`, schoolID).Scan(&notifCount); err != nil {
		t.Fatalf("count notifications: %v", err)
	}
	if notifCount != studentCount*2 {
		t.Fatalf("期望 notifications=%d（学生+家长），实际 %d", studentCount*2, notifCount)
	}

	// 为首名学生的首条错题写入手写笔记并设置 fsrs_reps=3，校验重复放分与直接重放副作用时的幂等与保护
	var guardedMistakeID string
	if err := pool.QueryRow(ctx, `
		SELECT id FROM student_mistakes
		WHERE student_user_id = $1 AND submission_id = $2
		ORDER BY question_text ASC LIMIT 1
	`, studentIDs[0], submissionIDs[0]).Scan(&guardedMistakeID); err != nil {
		t.Fatalf("query guarded mistake id: %v", err)
	}
	if _, err := pool.Exec(ctx, `
		UPDATE student_mistakes
		SET notes = '我的手写错题反思', fsrs_reps = 3, error_reason = ''
		WHERE id = $1
	`, guardedMistakeID); err != nil {
		t.Fatalf("protect mistake row: %v", err)
	}

	// 重复调用 ReleaseAssignmentGrades：严格幂等 noop
	relRes2, err := svc.ReleaseAssignmentGrades(ctx, teacher, asgID)
	if err != nil {
		t.Fatalf("second ReleaseAssignmentGrades failed: %v", err)
	}
	if relRes2["idempotentNoop"] != true || relRes2["releasedCount"] != 0 || relRes2["notifiedStudents"] != 0 || relRes2["notifiedParents"] != 0 {
		t.Fatalf("重复放分应为严格幂等 noop，实际 %+v", relRes2)
	}

	// 直接重放 dispatchReleasedGradeSideEffects（模拟极端重试场景），验证 BKT 与错题严格幂等、不覆盖已复习记录
	replayItems := make([]releasedSubmissionSideEffect, 0, studentCount)
	for i := range studentCount {
		replayItems = append(replayItems, releasedSubmissionSideEffect{
			SubmissionID:     submissionIDs[i],
			AssignmentID:     asgID,
			StudentID:        studentIDs[i],
			StudentSchoolID:  schoolID,
			ClassID:          classID,
			CourseID:         courseID,
			TitleZh:          "50人班级期中数学测试",
			CourseSubject:    "数学",
			QuestionsJSON:    string(qsJSON),
			KnowledgePtsJSON: string(kpJSON),
			MaxScore:         100,
			RevisionCount:    1,
			SubContent:       "学生作答内容",
			SubAnswersJSON:   wrongAnswersJSON,
			Score:            75,
			Feedback:         "重放时不应覆盖已复习错题",
		})
	}
	svc.dispatchReleasedGradeSideEffects(ctx, teacher, replayItems)

	var afterIdemp, afterMasteryAttempts, afterMistakeCount int
	if err := pool.QueryRow(ctx, `SELECT COUNT(*) FROM bkt_observation_idempotency WHERE school_id = $1`, schoolID).Scan(&afterIdemp); err != nil {
		t.Fatalf("recheck bkt_observation_idempotency: %v", err)
	}
	if err := pool.QueryRow(ctx, `SELECT COALESCE(SUM(attempts), 0) FROM student_knowledge_mastery WHERE school_id = $1`, schoolID).Scan(&afterMasteryAttempts); err != nil {
		t.Fatalf("recheck student_knowledge_mastery: %v", err)
	}
	if err := pool.QueryRow(ctx, `SELECT COUNT(*) FROM student_mistakes WHERE assignment_id = $1`, asgID).Scan(&afterMistakeCount); err != nil {
		t.Fatalf("recheck student_mistakes: %v", err)
	}
	if afterIdemp != studentCount*kpCount || afterMasteryAttempts != studentCount*kpCount || afterMistakeCount != studentCount*mistakesEach {
		t.Fatalf("重放副作用后应保持严格幂等：idemp=%d attempts=%d mistakes=%d", afterIdemp, afterMasteryAttempts, afterMistakeCount)
	}

	var notesAfter, reasonAfter string
	var repsAfter int
	if err := pool.QueryRow(ctx, `SELECT notes, error_reason, fsrs_reps FROM student_mistakes WHERE id = $1`, guardedMistakeID).Scan(&notesAfter, &reasonAfter, &repsAfter); err != nil {
		t.Fatalf("recheck guarded mistake: %v", err)
	}
	if notesAfter != "我的手写错题反思" || reasonAfter != "" || repsAfter != 3 {
		t.Fatalf("已复习错题记录与学生笔记不得被修改：notes=%q reason=%q reps=%d", notesAfter, reasonAfter, repsAfter)
	}
}
