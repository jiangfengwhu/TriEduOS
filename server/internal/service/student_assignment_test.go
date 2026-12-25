package service

import (
	"encoding/json"
	"testing"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

func strPtr(v string) *string { return &v }

func TestBuildStudentAssignmentItem_AnswerKeyStrippingAndServerNow(t *testing.T) {
	svc := &AssignmentService{}
	student := &auth.AuthUser{ID: "stu_1", Role: "student", SchoolID: "sch_1"}
	now := time.Date(2026, 6, 1, 10, 0, 0, 0, time.UTC)

	questions := []AssignmentQuestion{
		{
			ID:        "q1",
			Prompt:    "2 + 2 = ?",
			Points:    10,
			Type:      "multiple-choice",
			Options:   []string{"A. 3", "B. 4", "C. 5"},
			AnswerKey: "B",
		},
		{
			ID:        "q2",
			Prompt:    "解释牛顿第一定律",
			Points:    20,
			Type:      "short-answer",
			AnswerKey: "惯性定律参考答案",
		},
	}
	qsJSON, _ := json.Marshal(questions)
	answersJSON := `[{"questionId":"q1","answer":"B"},{"questionId":"q2","answer":"物体保持静止或匀速直线运动"}]`

	rec := repository.AssignmentRecord{
		ID:            "asg_1",
		CourseID:      "crs_1",
		ClassID:       "cls_1",
		TeacherUserID: "tch_1",
		TitleZh:       "单元测试",
		TitleEn:       "Unit Quiz",
		QuestionsJSON: string(qsJSON),
		RubricJSON:    "[]",
		DueAt:         now.Add(24 * time.Hour),
		MaxScore:      30,
		Status:        "published",
		AssignmentType: "quiz",
		CreatedAt:     now.Add(-2 * time.Hour),
	}

	// Non-graded statuses MUST strip answerKey and omit questionGrades
	for _, status := range []string{"pending", "submitted", "late", "returned"} {
		item := svc.BuildStudentAssignmentItem(StudentAssignmentRowParams{
			Assignment:       rec,
			Student:          student,
			ClassName:        "八年级1班",
			ClassNameEn:      "Grade 8 Class 1",
			SubmissionID:     strPtr("sub_1"),
			SubmissionStatus: strPtr(status),
			AnswersJSON:      strPtr(answersJSON),
			Now:              now,
		})

		serverNow, ok := item["serverNow"].(string)
		if !ok || serverNow == "" {
			t.Fatalf("status=%s: expected non-empty serverNow, got %v", status, item["serverNow"])
		}
		if _, err := time.Parse(time.RFC3339, serverNow); err != nil {
			t.Fatalf("status=%s: serverNow is not valid RFC3339: %q (%v)", status, serverNow, err)
		}

		gotQs, ok := item["questions"].([]AssignmentQuestion)
		if !ok || len(gotQs) != 2 {
			t.Fatalf("status=%s: expected 2 questions, got %#v", status, item["questions"])
		}
		for _, q := range gotQs {
			if q.AnswerKey != "" {
				t.Fatalf("status=%s: leaked answerKey for question %s: %q", status, q.ID, q.AnswerKey)
			}
		}
		if _, hasGrades := item["questionGrades"]; hasGrades {
			t.Fatalf("status=%s: questionGrades must not be present before graded", status)
		}
	}

	// Graded status MUST preserve answerKey and include dynamic questionGrades
	gradedItem := svc.BuildStudentAssignmentItem(StudentAssignmentRowParams{
		Assignment:       rec,
		Student:          student,
		ClassName:        "八年级1班",
		ClassNameEn:      "Grade 8 Class 1",
		SubmissionID:     strPtr("sub_1"),
		SubmissionStatus: strPtr("graded"),
		AnswersJSON:      strPtr(answersJSON),
		Now:              now,
	})

	gotQs, ok := gradedItem["questions"].([]AssignmentQuestion)
	if !ok || len(gotQs) != 2 {
		t.Fatalf("graded: expected 2 questions, got %#v", gradedItem["questions"])
	}
	if gotQs[0].AnswerKey != "B" || gotQs[1].AnswerKey != "惯性定律参考答案" {
		t.Fatalf("graded: expected answerKeys preserved, got %#v", gotQs)
	}

	grades, ok := gradedItem["questionGrades"].([]QuestionGradeSummary)
	if !ok || len(grades) != 2 {
		t.Fatalf("graded: expected 2 questionGrades, got %#v", gradedItem["questionGrades"])
	}
	if !grades[0].IsObjective || grades[0].IsCorrect == nil || !*grades[0].IsCorrect {
		t.Fatalf("graded q1: expected objective & correct, got %+v", grades[0])
	}
	if grades[0].EarnedPoints == nil || *grades[0].EarnedPoints != 10 || grades[0].MaxPoints != 10 {
		t.Fatalf("graded q1: expected 10/10, got %+v", grades[0])
	}
	if grades[1].IsObjective || grades[1].IsCorrect != nil || grades[1].EarnedPoints != nil {
		t.Fatalf("graded q2: expected subjective without auto isCorrect/earnedPoints, got %+v", grades[1])
	}
}

func TestBuildQuestionGradeSummaries_MultiAndWrongObjective(t *testing.T) {
	questions := []AssignmentQuestion{
		{
			ID:            "q_single",
			Prompt:        "Single choice",
			Points:        5,
			Type:          "multiple-choice",
			Options:       []string{"A. 1", "B. 2"},
			AnswerKey:     "A",
		},
		{
			ID:            "q_multi",
			Prompt:        "Multi choice",
			Points:        10,
			Type:          "multiple-choice",
			AllowMultiple: true,
			Options:       []string{"A. x", "B. y", "C. z"},
			AnswerKey:     "A,C",
		},
		{
			ID:        "q_tf",
			Prompt:    "True/False",
			Points:    5,
			Type:      "true_false",
			AnswerKey: "true",
		},
	}
	answers := []map[string]any{
		{"questionId": "q_single", "answer": "B"},
		{"questionId": "q_multi", "answer": "C,A"},
		{"questionId": "q_tf", "answer": "正确"},
	}

	summaries := BuildQuestionGradeSummaries(questions, answers)
	if len(summaries) != 3 {
		t.Fatalf("expected 3 summaries, got %d", len(summaries))
	}
	if summaries[0].IsCorrect == nil || *summaries[0].IsCorrect || *summaries[0].EarnedPoints != 0 {
		t.Fatalf("expected q_single wrong with 0 points, got %+v", summaries[0])
	}
	if summaries[1].IsCorrect == nil || !*summaries[1].IsCorrect || *summaries[1].EarnedPoints != 10 {
		t.Fatalf("expected q_multi correct with 10 points, got %+v", summaries[1])
	}
	if summaries[2].IsCorrect == nil || !*summaries[2].IsCorrect || *summaries[2].EarnedPoints != 5 {
		t.Fatalf("expected q_tf correct with 5 points, got %+v", summaries[2])
	}
}

func TestSelectMistakeImportCandidates_FiltersCorrectObjectiveQuestions(t *testing.T) {
	questions := []AssignmentQuestion{
		{
			ID:        "q1",
			Prompt:    "Objective correct",
			Points:    10,
			Type:      "multiple-choice",
			Options:   []string{"A. 1", "B. 2"},
			AnswerKey: "A",
		},
		{
			ID:        "q2",
			Prompt:    "Objective wrong",
			Points:    10,
			Type:      "multiple-choice",
			Options:   []string{"A. 1", "B. 2"},
			AnswerKey: "B",
		},
		{
			ID:        "q3",
			Prompt:    "Subjective question",
			Points:    20,
			Type:      "short-answer",
			AnswerKey: "Some rubric reference",
		},
	}

	ansByQ := map[string]string{
		"q1": "A",
		"q2": "A",
		"q3": "My explanation",
	}

	// Whole-paper import: skips q1 (correct objective), keeps q2 (wrong objective) and q3 (subjective)
	cands, skippedCorrect := SelectMistakeImportCandidates(questions, ansByQ, "", "测验一", "written")
	if skippedCorrect != 1 {
		t.Fatalf("expected skippedCorrect=1, got %d", skippedCorrect)
	}
	if len(cands) != 2 {
		t.Fatalf("expected 2 candidates (q2 & q3), got %d: %+v", len(cands), cands)
	}
	if cands[0].QuestionText != "Objective wrong" || cands[1].QuestionText != "Subjective question" {
		t.Fatalf("unexpected candidates: %+v", cands)
	}

	// Single-question manual import: imports q1 even though it was answered correctly
	singleCands, singleSkipped := SelectMistakeImportCandidates(questions, ansByQ, "q1", "测验一", "written")
	if singleSkipped != 0 || len(singleCands) != 1 || singleCands[0].QuestionText != "Objective correct" {
		t.Fatalf("expected single-question manual import to include q1, got %+v (skipped=%d)", singleCands, singleSkipped)
	}

	// All-objective quiz with 100% correct answers: returns empty candidates (no fallback pollution)
	allObj := questions[:2]
	allCorrectAns := map[string]string{"q1": "A", "q2": "B"}
	emptyCands, allSkipped := SelectMistakeImportCandidates(allObj, allCorrectAns, "", "全客观测验", "")
	if len(emptyCands) != 0 || allSkipped != 2 {
		t.Fatalf("expected 0 candidates and skippedCorrect=2 for 100%% objective quiz, got len=%d skipped=%d", len(emptyCands), allSkipped)
	}

	// Written-only assignment (no structured questions): falls back to whole submission
	writtenCands, writtenSkipped := SelectMistakeImportCandidates(nil, nil, "", "作文作业", "我的作文内容")
	if writtenSkipped != 0 || len(writtenCands) != 1 || writtenCands[0].QuestionText != "作文作业" || writtenCands[0].StudentAnswer != "我的作文内容" {
		t.Fatalf("expected whole-submission fallback for written-only assignment, got %+v", writtenCands)
	}
}
