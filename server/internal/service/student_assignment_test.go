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

	// Unknown questionId: must return empty instead of falling back to whole-paper import
	unknownCands, unknownSkipped := SelectMistakeImportCandidates(questions, ansByQ, "q_nonexistent", "测验一", "written")
	if unknownSkipped != 0 || len(unknownCands) != 0 {
		t.Fatalf("expected 0 candidates for unknown questionId, got %+v (skipped=%d)", unknownCands, unknownSkipped)
	}
}

func TestBuildStudentAssignmentItem_SubjectiveGradesCommentsAndImportedMistakeCount(t *testing.T) {
	svc := &AssignmentService{}
	student := &auth.AuthUser{ID: "stu_1", Role: "student", SchoolID: "sch_1"}
	now := time.Date(2026, 6, 1, 10, 0, 0, 0, time.UTC)

	questions := []AssignmentQuestion{
		{
			ID:        "q1",
			Prompt:    "1 + 1 = ?",
			Points:    10,
			Type:      "multiple-choice",
			Options:   []string{"A. 1", "B. 2"},
			AnswerKey: "B",
		},
		{
			ID:        "q2",
			Prompt:    "推导二次函数顶点公式",
			Points:    20,
			Type:      "short-answer",
			AnswerKey: "配方法推导",
		},
		{
			ID:        "q3",
			Prompt:    "简述牛顿第二定律",
			Points:    15,
			Type:      "short-answer",
			AnswerKey: "F = ma",
		},
	}
	qsJSON, _ := json.Marshal(questions)
	answersJSON := `[{"questionId":"q1","answer":"B"},{"questionId":"q2","answer":"部分推导"},{"questionId":"q3","answer":"F=ma"}]`
	qScoresJSON := `[{"questionId":"q2","score":14.5,"maxPoints":20,"comment":"思路正确，配方法最后一步符号有误"},{"questionId":"q3","score":15,"maxPoints":15,"comment":"完整准确"}]`

	rec := repository.AssignmentRecord{
		ID:             "asg_subj",
		CourseID:       "crs_1",
		ClassID:        "cls_1",
		TeacherUserID:  "tch_1",
		TitleZh:        "综合测验",
		TitleEn:        "Mixed Quiz",
		QuestionsJSON:  string(qsJSON),
		RubricJSON:     "[]",
		DueAt:          now.Add(24 * time.Hour),
		MaxScore:       45,
		Status:         "published",
		AssignmentType: "quiz",
		CreatedAt:      now.Add(-2 * time.Hour),
	}

	// Ungraded submission MUST still omit questionGrades and strip answerKey even if question_scores_json exists
	ungradedItem := svc.BuildStudentAssignmentItem(StudentAssignmentRowParams{
		Assignment:           rec,
		Student:              student,
		ClassName:            "八年级1班",
		ClassNameEn:          "Grade 8 Class 1",
		SubmissionID:         strPtr("sub_subj"),
		SubmissionStatus:     strPtr("submitted"),
		AnswersJSON:          strPtr(answersJSON),
		QuestionScoresJSON:   strPtr(qScoresJSON),
		ImportedMistakeCount: 0,
		Now:                  now,
	})
	if _, hasGrades := ungradedItem["questionGrades"]; hasGrades {
		t.Fatalf("ungraded submission must not leak questionGrades")
	}
	if ungradedItem["importedMistakeCount"] != 0 {
		t.Fatalf("expected importedMistakeCount=0, got %v", ungradedItem["importedMistakeCount"])
	}

	// Graded submission MUST merge subjective scores & comments and expose importedMistakeCount
	gradedItem := svc.BuildStudentAssignmentItem(StudentAssignmentRowParams{
		Assignment:           rec,
		Student:              student,
		ClassName:            "八年级1班",
		ClassNameEn:          "Grade 8 Class 1",
		SubmissionID:         strPtr("sub_subj"),
		SubmissionStatus:     strPtr("graded"),
		AnswersJSON:          strPtr(answersJSON),
		QuestionScoresJSON:   strPtr(qScoresJSON),
		ImportedMistakeCount: 2,
		Now:                  now,
	})
	if gradedItem["importedMistakeCount"] != 2 {
		t.Fatalf("expected importedMistakeCount=2, got %v", gradedItem["importedMistakeCount"])
	}
	grades, ok := gradedItem["questionGrades"].([]QuestionGradeSummary)
	if !ok || len(grades) != 3 {
		t.Fatalf("expected 3 questionGrades, got %#v", gradedItem["questionGrades"])
	}
	if grades[1].EarnedPoints == nil || *grades[1].EarnedPoints != 14.5 {
		t.Fatalf("expected q2 earnedPoints=14.5, got %+v", grades[1])
	}
	if grades[1].Comment != "思路正确，配方法最后一步符号有误" {
		t.Fatalf("expected q2 comment preserved, got %q", grades[1].Comment)
	}
	if grades[2].EarnedPoints == nil || *grades[2].EarnedPoints != 15 || grades[2].Comment != "完整准确" {
		t.Fatalf("expected q3 full score 15 and comment, got %+v", grades[2])
	}
}

func TestSelectMistakeImportCandidates_SkipsFullScoreSubjectiveQuestions(t *testing.T) {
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
			Prompt:    "Subjective full score",
			Points:    20,
			Type:      "short-answer",
			AnswerKey: "Full answer",
		},
		{
			ID:        "q3",
			Prompt:    "Subjective partial score",
			Points:    20,
			Type:      "short-answer",
			AnswerKey: "Partial answer",
		},
	}
	ansByQ := map[string]string{
		"q1": "A",
		"q2": "Perfect essay",
		"q3": "Incomplete essay",
	}
	qScores := []QuestionScoreItem{
		{QuestionID: "q2", Score: 20, MaxPoints: 20, Comment: "满分"},
		{QuestionID: "q3", Score: 12.5, MaxPoints: 20, Comment: "缺少第二问"},
	}

	cands, skippedCorrect := SelectMistakeImportCandidates(questions, ansByQ, "", "期中测验", "", qScores)
	if skippedCorrect != 2 {
		t.Fatalf("expected skippedCorrect=2 (1 objective + 1 full-score subjective), got %d", skippedCorrect)
	}
	if len(cands) != 1 || cands[0].QuestionText != "Subjective partial score" {
		t.Fatalf("expected only partial-score subjective question imported, got %+v", cands)
	}

	// Manual single-question import of full-score subjective question still succeeds
	manualCands, manualSkipped := SelectMistakeImportCandidates(questions, ansByQ, "q2", "期中测验", "", qScores)
	if manualSkipped != 0 || len(manualCands) != 1 || manualCands[0].QuestionText != "Subjective full score" {
		t.Fatalf("expected manual single-question import to include q2, got %+v (skipped=%d)", manualCands, manualSkipped)
	}
}

func TestResolveSubmissionAnswers_QuizAnswersPrecedenceAndValidation(t *testing.T) {
	quiz := []map[string]any{
		{"questionId": "q1", "answer": "B"},
		{"questionId": "q2", "answer": "C"},
	}
	legacy := []map[string]any{
		{"questionId": "q1", "answer": "A"},
	}

	// quizAnswers takes precedence over legacy answers
	norm, byQ, err := ResolveSubmissionAnswers(quiz, legacy)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(norm) != 2 || byQ["q1"] != "B" || byQ["q2"] != "C" {
		t.Fatalf("expected quizAnswers precedence, got norm=%+v byQ=%+v", norm, byQ)
	}

	// Backward compatibility: legacy answers used when quizAnswers is empty
	normLegacy, byQLegacy, err := ResolveSubmissionAnswers(nil, legacy)
	if err != nil {
		t.Fatalf("unexpected error on legacy fallback: %v", err)
	}
	if len(normLegacy) != 1 || byQLegacy["q1"] != "A" {
		t.Fatalf("expected legacy answers fallback, got norm=%+v byQ=%+v", normLegacy, byQLegacy)
	}

	// Malformed payload without questionId returns validation error instead of silently grading 0
	malformed := []map[string]any{
		{"id": "q1", "value": "B"},
	}
	if _, _, err := ResolveSubmissionAnswers(malformed, nil); err == nil {
		t.Fatalf("expected validation error for malformed quizAnswers payload")
	}
}

func TestBuildStudentAssignmentItem_CourseNamesAndTopLevelEchoFields(t *testing.T) {
	svc := &AssignmentService{}
	student := &auth.AuthUser{ID: "stu_1", Role: "student", SchoolID: "sch_1"}
	now := time.Date(2026, 6, 1, 10, 0, 0, 0, time.UTC)

	rec := repository.AssignmentRecord{
		ID:             "asg_echo",
		CourseID:       "crs_math",
		ClassID:        "cls_1",
		TeacherUserID:  "tch_1",
		TitleZh:        "函数测验",
		TitleEn:        "Functions Quiz",
		QuestionsJSON:  "[]",
		RubricJSON:     "[]",
		DueAt:          now.Add(24 * time.Hour),
		MaxScore:       100,
		Status:         "published",
		AssignmentType: "quiz",
		CreatedAt:      now,
	}

	item := svc.BuildStudentAssignmentItem(StudentAssignmentRowParams{
		Assignment:       rec,
		Student:          student,
		ClassName:        "八年级1班",
		ClassNameEn:      "Grade 8 Class 1",
		CourseNameZh:     "初中数学",
		CourseNameEn:     "Middle School Math",
		SubmissionID:     strPtr("sub_echo"),
		SubmissionStatus: strPtr("submitted"),
		SubContent:       strPtr("我的解题过程"),
		SubAttachmentKey: strPtr("uploads/photo.jpg"),
		AnswersJSON:      strPtr(`[{"questionId":"q1","answer":"A"}]`),
		FlaggedJSON:      strPtr(`["q2","q3"]`),
		Now:              now,
	})

	if item["courseNameZh"] != "初中数学" || item["courseNameEn"] != "Middle School Math" {
		t.Fatalf("expected courseNameZh/En populated, got zh=%v en=%v", item["courseNameZh"], item["courseNameEn"])
	}
	if item["submissionContent"] != "我的解题过程" {
		t.Fatalf("expected top-level submissionContent, got %v", item["submissionContent"])
	}
	if att, ok := item["submissionAttachmentKey"].(*string); !ok || att == nil || *att != "uploads/photo.jpg" {
		t.Fatalf("expected top-level submissionAttachmentKey, got %v", item["submissionAttachmentKey"])
	}
	qa, ok := item["quizAnswers"].([]map[string]any)
	if !ok || len(qa) != 1 || qa[0]["questionId"] != "q1" {
		t.Fatalf("expected top-level quizAnswers, got %#v", item["quizAnswers"])
	}
	flagged, ok := item["flaggedQuestionIds"].([]string)
	if !ok || len(flagged) != 2 || flagged[0] != "q2" {
		t.Fatalf("expected top-level flaggedQuestionIds, got %#v", item["flaggedQuestionIds"])
	}
	if _, hasNested := item["submission"].(map[string]any); !hasNested {
		t.Fatalf("expected backward-compatible nested submission object")
	}
}

func TestComputeStudyStreak(t *testing.T) {
	now := time.Date(2026, 6, 10, 12, 0, 0, 0, time.UTC)

	// Empty activity -> 0 streak, not checked in
	streak, checked := ComputeStudyStreak(map[string]struct{}{}, now)
	if streak != 0 || checked {
		t.Fatalf("expected (0, false) for empty activity, got (%d, %v)", streak, checked)
	}

	// 3 consecutive days ending today
	datesToday := map[string]struct{}{
		"2026-06-10": {},
		"2026-06-09": {},
		"2026-06-08": {},
		"2026-06-05": {}, // older disconnected day must not be counted
	}
	streak, checked = ComputeStudyStreak(datesToday, now)
	if streak != 3 || !checked {
		t.Fatalf("expected (3, true), got (%d, %v)", streak, checked)
	}

	// 2 consecutive days ending yesterday (still active streak, not yet checked in today)
	datesYesterday := map[string]struct{}{
		"2026-06-09": {},
		"2026-06-08": {},
	}
	streak, checked = ComputeStudyStreak(datesYesterday, now)
	if streak != 2 || checked {
		t.Fatalf("expected (2, false), got (%d, %v)", streak, checked)
	}

	// Gap > 1 day (last activity 2 days ago) -> resets to 0
	datesBroken := map[string]struct{}{
		"2026-06-08": {},
		"2026-06-07": {},
	}
	streak, checked = ComputeStudyStreak(datesBroken, now)
	if streak != 0 || checked {
		t.Fatalf("expected (0, false) for broken streak, got (%d, %v)", streak, checked)
	}
}

func TestComputeDailyGoal(t *testing.T) {
	now := time.Date(2026, 6, 10, 14, 0, 0, 0, time.UTC)
	asgs := []map[string]any{
		// Historical completed assignment (3 days ago) -> MUST NOT count toward today's goal
		{"id": "a1", "submissionStatus": "graded", "submittedAt": strPtr("2026-06-07T09:00:00Z"), "dueAt": "2026-06-08T00:00:00Z"},
		// Submitted today -> counts as 1 completed today
		{"id": "a2", "submissionStatus": "submitted", "submittedAt": strPtr("2026-06-10T08:00:00Z"), "dueAt": "2026-06-10T23:00:00Z"},
		// Returned assignment -> counts as 1 remaining today
		{"id": "a3", "submissionStatus": "returned", "dueAt": "2026-06-09T00:00:00Z"},
		// Pending assignment due today -> counts as 1 remaining today
		{"id": "a4", "submissionStatus": "pending", "dueAt": "2026-06-10T20:00:00Z"},
		// Pending assignment due next week -> not due today
		{"id": "a5", "submissionStatus": "pending", "dueAt": "2026-06-20T20:00:00Z"},
	}

	goal := ComputeDailyGoal(asgs, 2, 1, now)
	if goal.CompletedAssignmentsToday != 1 || goal.ReviewedMistakesToday != 2 {
		t.Fatalf("unexpected today completions: %+v", goal)
	}
	if goal.ReturnedAssignments != 1 || goal.DueAssignmentsToday != 1 || goal.DueMistakesToday != 1 {
		t.Fatalf("unexpected today remaining: %+v", goal)
	}
	if goal.Completed != 3 || goal.Total != 6 {
		t.Fatalf("expected completed=3 total=6, got %+v", goal)
	}
}

func TestBuildStudentProgressPayload_FullContractAndReturnedStatus(t *testing.T) {
	s1 := 80.0
	s2 := 90.0
	g1 := "2026-06-01T10:00:00Z"
	g2 := "2026-06-05T10:00:00Z"
	asgs := []map[string]any{
		{
			"id": "asg_1", "courseId": "crs_math", "courseNameZh": "数学", "courseNameEn": "Math",
			"titleZh": "第一次测验", "titleEn": "Quiz 1", "maxScore": 100,
			"submissionStatus": "graded", "score": &s1, "gradedAt": &g1, "isOverdue": false,
		},
		{
			"id": "asg_2", "courseId": "crs_math", "courseNameZh": "数学", "courseNameEn": "Math",
			"titleZh": "第二次测验", "titleEn": "Quiz 2", "maxScore": 100,
			"submissionStatus": "graded", "score": &s2, "gradedAt": &g2, "isOverdue": false,
		},
		{
			"id": "asg_3", "courseId": "crs_phys", "courseNameZh": "物理", "courseNameEn": "Physics",
			"titleZh": "打回订正", "titleEn": "Returned HW", "maxScore": 100,
			"submissionStatus": "returned", "isOverdue": false,
		},
		{
			"id": "asg_4", "courseId": "crs_phys", "courseNameZh": "物理", "courseNameEn": "Physics",
			"titleZh": "待完成", "titleEn": "Pending HW", "maxScore": 100,
			"submissionStatus": "pending", "isOverdue": true,
		},
	}

	mistakes := StudentMistakeSummaryInput{
		Total:                     4,
		Unmastered:                1,
		Reviewing:                 1,
		Mastered:                  2,
		DueCount:                  2,
		PracticeSessionsCompleted: 3,
		BySubject: []StudentMistakeSubjectRow{
			{CourseID: strPtr("crs_math"), Subject: "数学", Total: 4, Mastered: 2},
		},
	}
	attendance := []repository.AttendanceItem{
		{ID: "att_1", Status: "present", RecordDate: "2026-06-05"},
		{ID: "att_2", Status: "late", RecordDate: "2026-06-04"},
		{ID: "att_3", Status: "absent", RecordDate: "2026-06-03"},
	}

	payload := BuildStudentProgressPayload(asgs, mistakes, attendance, []float64{70, 80, 90, 95})
	overview, ok := payload["overview"].(map[string]any)
	if !ok {
		t.Fatalf("missing overview in StudentProgressResponse")
	}
	if overview["totalAssignments"] != 4 || overview["completedAssignments"] != 2 || overview["pendingAssignments"] != 2 || overview["returnedAssignments"] != 1 {
		t.Fatalf("unexpected overview counts: %+v", overview)
	}
	if overview["completionRate"] != 50.0 {
		t.Fatalf("expected completionRate=50, got %v", overview["completionRate"])
	}
	if overview["returnedCount"] != 1 || overview["completedCount"] != 2 || overview["pendingCount"] != 2 {
		t.Fatalf("expected overview compatibility aliases, got %+v", overview)
	}
	if _, hasLegacy := payload["assignmentStats"].(map[string]any); !hasLegacy {
		t.Fatalf("expected backward-compatible assignmentStats")
	}
	if _, hasDist := payload["classAnonymousDistribution"].(*ScoreDistributionStats); !hasDist {
		t.Fatalf("expected classAnonymousDistribution")
	}
	attMap, ok := payload["attendance"].(map[string]any)
	if !ok || attMap["total"] != 3 || attMap["present"] != 1 || attMap["late"] != 1 || attMap["absent"] != 1 {
		t.Fatalf("unexpected attendance summary: %+v", attMap)
	}
}
