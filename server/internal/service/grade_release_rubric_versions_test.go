package service

import (
	"encoding/json"
	"testing"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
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
