package service

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"reflect"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/storage"
)

func TestGetStudentHub_ConcurrentAndSingleAssignmentQuery(t *testing.T) {
	student := &auth.AuthUser{ID: "stu_hub_1", Role: "student", SchoolID: "sch_1"}
	now := time.Now().UTC()

	var (
		assignmentCalls atomic.Int32
		summaryCalls    atomic.Int32
		classCalls      atomic.Int32
		announceCalls   atomic.Int32
		mistakeCalls    atomic.Int32
	)

	// Barrier verifies that all 4 core independent subqueries enter concurrently.
	const coreParallelCount = 4
	var startedCount atomic.Int32
	allStarted := make(chan struct{})
	var closeOnce sync.Once
	waitBarrier := func(ctx context.Context) {
		if startedCount.Add(1) == coreParallelCount {
			closeOnce.Do(func() { close(allStarted) })
		}
		select {
		case <-allStarted:
		case <-time.After(2 * time.Second):
			t.Errorf("timed out waiting for GetStudentHub subqueries to run concurrently")
		case <-ctx.Done():
		}
	}

	questionsJSON, _ := json.Marshal([]AssignmentQuestion{
		{ID: "q1", Prompt: "1+1=?", Points: 10, Type: "multiple-choice", Options: []string{"A. 1", "B. 2"}, AnswerKey: "B"},
	})
	svc := &AssignmentService{}
	score88 := 88.0
	gradedAt := now.Add(-2 * time.Hour)
	subAt := now.Add(-3 * time.Hour)

	ungradedItem := svc.BuildStudentAssignmentItem(StudentAssignmentRowParams{
		Assignment: repository.AssignmentRecord{
			ID: "asg_ungraded", CourseID: "crs_math", ClassID: "cls_1", TeacherUserID: "tch_1",
			TitleZh: "未批改测验", TitleEn: "Ungraded Quiz",
			QuestionsJSON: string(questionsJSON), RubricJSON: "[]", KnowledgePtsJSON: "[]",
			DueAt: now.Add(24 * time.Hour), MaxScore: 100, Status: "published", AssignmentType: "quiz",
			CreatedAt: now.Add(-4 * time.Hour),
		},
		Student:          student,
		ClassName:        "八年级1班",
		ClassNameEn:      "Grade 8 Class 1",
		CourseNameZh:     "数学",
		CourseNameEn:     "Math",
		SubmissionID:     new("sub_u1"),
		SubmissionStatus: new("submitted"),
		SubmittedAt:      &subAt,
		Now:              now,
	})
	gradedItem := svc.BuildStudentAssignmentItem(StudentAssignmentRowParams{
		Assignment: repository.AssignmentRecord{
			ID: "asg_graded", CourseID: "crs_math", ClassID: "cls_1", TeacherUserID: "tch_1",
			TitleZh: "已批改测验", TitleEn: "Graded Quiz",
			QuestionsJSON: string(questionsJSON), RubricJSON: "[]", KnowledgePtsJSON: "[]",
			DueAt: now.Add(-24 * time.Hour), MaxScore: 100, Status: "published", AssignmentType: "quiz",
			CreatedAt: now.Add(-48 * time.Hour),
		},
		Student:          student,
		ClassName:        "八年级1班",
		ClassNameEn:      "Grade 8 Class 1",
		CourseNameZh:     "数学",
		CourseNameEn:     "Math",
		SubmissionID:     new("sub_g1"),
		SubmissionStatus: new("graded"),
		Score:            &score88,
		SubmittedAt:      &subAt,
		GradedAt:         &gradedAt,
		Now:              now,
	})

	svc.hubHooks = &studentHubHooks{
		listClasses: func(ctx context.Context, _ *auth.AuthUser) ([]repository.SchoolClassSummary, error) {
			classCalls.Add(1)
			waitBarrier(ctx)
			return []repository.SchoolClassSummary{{ID: "cls_1", ClassName: "八年级1班"}}, nil
		},
		listAssignments: func(ctx context.Context, _ *auth.AuthUser) ([]map[string]any, error) {
			assignmentCalls.Add(1)
			waitBarrier(ctx)
			return []map[string]any{ungradedItem, gradedItem}, nil
		},
		listAssignmentSummary: func(ctx context.Context, _ string) ([]studentAssignmentScoreSummary, error) {
			summaryCalls.Add(1)
			return nil, nil
		},
		listAnnouncements: func(ctx context.Context, _ *auth.AuthUser, _ string) ([]repository.AnnouncementItem, error) {
			announceCalls.Add(1)
			waitBarrier(ctx)
			return []repository.AnnouncementItem{{ID: "ann_1", TitleZh: "开学通知"}}, nil
		},
		queryMistakes: func(ctx context.Context, _ string) StudentMistakeSummaryInput {
			mistakeCalls.Add(1)
			waitBarrier(ctx)
			return StudentMistakeSummaryInput{
				Total: 5, Unmastered: 2, Reviewing: 1, Mastered: 2, DueCount: 2, PracticeSessionsCompleted: 1,
				BySubject: []StudentMistakeSubjectRow{{CourseID: new("crs_math"), Subject: "数学", Total: 5, Mastered: 2}},
			}
		},
		listTimetable: func(_ context.Context, classIDs []string) []repository.TimetableSlot {
			return []repository.TimetableSlot{{ID: "tt_1", ClassID: classIDs[0], Subject: "数学"}}
		},
		listMaterials: func(_ context.Context, classIDs []string) []map[string]any {
			return []map[string]any{{"id": "lp_1", "classId": classIDs[0]}}
		},
		listR2Materials: func(_ context.Context) []storage.ObjectSummary {
			return []storage.ObjectSummary{{Key: "notes/math.pdf"}}
		},
		queryAttendance: func(_ context.Context, _ string) []repository.AttendanceItem {
			return []repository.AttendanceItem{{ID: "att_1", Status: "present", RecordDate: now.Format("2006-01-02")}}
		},
		queryClassPercents: func(_ context.Context, _ []string) []float64 {
			return []float64{75, 88, 92}
		},
		queryActiveDates: func(_ context.Context, _ string, _ time.Time) map[string]struct{} {
			return map[string]struct{}{now.Format("2006-01-02"): {}}
		},
		queryReviewedToday: func(_ context.Context, _ string, _ time.Time) int {
			return 2
		},
	}

	hub, err := svc.GetStudentHub(context.Background(), student)
	if err != nil {
		t.Fatalf("GetStudentHub returned unexpected error: %v", err)
	}

	if got := assignmentCalls.Load(); got != 1 {
		t.Fatalf("expected ListStudentAssignments to be called exactly once, got %d", got)
	}
	if got := summaryCalls.Load(); got != 0 {
		t.Fatalf("expected GetStudentHub to reuse ListStudentAssignments without calling summary query, got %d", got)
	}
	if classCalls.Load() != 1 || announceCalls.Load() != 1 || mistakeCalls.Load() != 1 {
		t.Fatalf("unexpected subquery call counts: classes=%d anns=%d mistakes=%d",
			classCalls.Load(), announceCalls.Load(), mistakeCalls.Load())
	}

	// Verify StripAnswerKeysForStudent safety is preserved in GetStudentHub assignments payload
	asgs, ok := hub["assignments"].([]map[string]any)
	if !ok || len(asgs) != 2 {
		t.Fatalf("expected 2 assignments in hub, got %#v", hub["assignments"])
	}
	ungradedQs := asgs[0]["questions"].([]AssignmentQuestion)
	if len(ungradedQs) != 1 || ungradedQs[0].AnswerKey != "" {
		t.Fatalf("ungraded assignment leaked answerKey: %+v", ungradedQs)
	}
	gradedQs := asgs[1]["questions"].([]AssignmentQuestion)
	if len(gradedQs) != 1 || gradedQs[0].AnswerKey != "B" {
		t.Fatalf("graded assignment must preserve answerKey, got: %+v", gradedQs)
	}

	// Verify progress was computed from the single assignments fetch
	prog, ok := hub["progress"].(map[string]any)
	if !ok {
		t.Fatalf("expected progress map in hub response")
	}
	overview := prog["overview"].(map[string]any)
	if overview["totalAssignments"] != 2 || overview["completedAssignments"] != 2 || overview["gradedAssignments"] != 1 {
		t.Fatalf("unexpected progress overview: %+v", overview)
	}
	ms := hub["mistakesSummary"].(map[string]any)
	if ms["total"] != 5 || ms["totalCount"] != 5 || ms["dueCount"] != 2 {
		t.Fatalf("unexpected mistakesSummary: %+v", ms)
	}
}

func TestGetStudentHub_GracefulDegradationOnSubqueryErrors(t *testing.T) {
	student := &auth.AuthUser{ID: "stu_err", Role: "student", SchoolID: "sch_1"}
	svc := &AssignmentService{
		hubHooks: &studentHubHooks{
			listClasses: func(_ context.Context, _ *auth.AuthUser) ([]repository.SchoolClassSummary, error) {
				return nil, errors.New("db classes unavailable")
			},
			listAssignments: func(_ context.Context, _ *auth.AuthUser) ([]map[string]any, error) {
				return nil, errors.New("db assignments unavailable")
			},
			listAnnouncements: func(_ context.Context, _ *auth.AuthUser, _ string) ([]repository.AnnouncementItem, error) {
				return nil, errors.New("db announcements unavailable")
			},
			listR2Materials:    func(_ context.Context) []storage.ObjectSummary { return nil },
			queryMistakes:      func(_ context.Context, _ string) StudentMistakeSummaryInput { return StudentMistakeSummaryInput{} },
			queryAttendance:    func(_ context.Context, _ string) []repository.AttendanceItem { return nil },
			queryActiveDates:   func(_ context.Context, _ string, _ time.Time) map[string]struct{} { return nil },
			queryReviewedToday: func(_ context.Context, _ string, _ time.Time) int { return 0 },
		},
	}

	hub, err := svc.GetStudentHub(context.Background(), student)
	if err != nil {
		t.Fatalf("expected GetStudentHub to degrade gracefully, got error: %v", err)
	}
	if classes, ok := hub["enrolledClasses"].([]repository.SchoolClassSummary); !ok || classes == nil || len(classes) != 0 {
		t.Fatalf("expected non-nil empty enrolledClasses slice, got %#v", hub["enrolledClasses"])
	}
	if asgs, ok := hub["assignments"].([]map[string]any); !ok || asgs == nil || len(asgs) != 0 {
		t.Fatalf("expected non-nil empty assignments slice, got %#v", hub["assignments"])
	}
	if anns, ok := hub["announcements"].([]repository.AnnouncementItem); !ok || anns == nil || len(anns) != 0 {
		t.Fatalf("expected non-nil empty announcements slice, got %#v", hub["announcements"])
	}
	if tt, ok := hub["timetable"].([]repository.TimetableSlot); !ok || tt == nil || len(tt) != 0 {
		t.Fatalf("expected non-nil empty timetable slice, got %#v", hub["timetable"])
	}
	if _, ok := hub["progress"].(map[string]any); !ok {
		t.Fatalf("expected progress payload even when subqueries fail")
	}
}

func TestGetStudentProgress_LightweightProjectionEquivalence(t *testing.T) {
	student := &auth.AuthUser{ID: "stu_prog_1", Role: "student", SchoolID: "sch_1"}
	now := time.Date(2026, 6, 15, 12, 0, 0, 0, time.UTC)

	duePast := now.Add(-48 * time.Hour)
	dueFuture := now.Add(48 * time.Hour)
	g1 := now.Add(-72 * time.Hour)
	g2 := now.Add(-24 * time.Hour)
	g3 := now.Add(-12 * time.Hour)

	svc := &AssignmentService{}
	type testCaseRow struct {
		asgID, courseID, courseZh, courseEn, titleZh, titleEn string
		dueAt                                                 time.Time
		maxScore                                              int
		status                                                *string
		score                                                 *float64
		gradedAt                                              *time.Time
	}

	rows := []testCaseRow{
		// Graded normal score
		{"a1", "crs_math", "数学", "Math", "测验1", "Quiz 1", duePast, 100, new("graded"), new(85.5), &g1},
		// Graded zero score (MUST be included in score stats, NOT skipped)
		{"a2", "crs_math", "数学", "Math", "测验2", "Quiz 2", duePast, 50, new("graded"), new(0.0), &g2},
		// Graded with maxScore <= 0 (MUST be skipped to avoid division by zero)
		{"a3", "crs_math", "数学", "Math", "无满分测验", "Zero Max", duePast, 0, new("graded"), new(10.0), &g3},
		// Submitted without score (counts toward completed, skipped in score stats)
		{"a4", "crs_phys", "物理", "Physics", "实验报告", "Lab Report", dueFuture, 100, new("submitted"), nil, nil},
		// Late submission without score (counts toward completed)
		{"a5", "crs_phys", "物理", "Physics", "补交作业", "Late HW", duePast, 100, new("late"), nil, nil},
		// Returned assignment (counts toward returned & pending)
		{"a6", "crs_eng", "英语", "English", "作文订正", "Essay Rev", dueFuture, 100, new("returned"), nil, nil},
		// Pending overdue assignment (nil submission status -> "pending", isOverdue=true)
		{"a7", "crs_eng", "英语", "English", "逾期作业", "Overdue HW", duePast, 100, nil, nil, nil},
		// Pending non-overdue assignment
		{"a8", "", "", "", "综合实践", "General Project", dueFuture, 20, new("graded"), new(18.0), &g3},
	}

	fullAsgs := make([]map[string]any, 0, len(rows))
	lightSummaries := make([]studentAssignmentScoreSummary, 0, len(rows))
	for _, r := range rows {
		fullAsgs = append(fullAsgs, svc.BuildStudentAssignmentItem(StudentAssignmentRowParams{
			Assignment: repository.AssignmentRecord{
				ID: r.asgID, CourseID: r.courseID, ClassID: "cls_1", TeacherUserID: "tch_1",
				TitleZh: r.titleZh, TitleEn: r.titleEn,
				DescriptionZh:    "很长的作业描述内容",
				QuestionsJSON:    `[{"id":"q1","prompt":"题目","points":10,"type":"short-answer","answerKey":"secret"}]`,
				RubricJSON:       `[{"criterion":"准确性","maxPoints":10}]`,
				KnowledgePtsJSON: `["函数","方程"]`,
				DueAt:            r.dueAt, MaxScore: r.maxScore, Status: "published", AssignmentType: "homework",
				CreatedAt: now.Add(-96 * time.Hour),
			},
			Student:          student,
			ClassName:        "八年级1班",
			ClassNameEn:      "Grade 8 Class 1",
			CourseNameZh:     r.courseZh,
			CourseNameEn:     r.courseEn,
			SubmissionStatus: r.status,
			Score:            r.score,
			GradedAt:         r.gradedAt,
			Now:              now,
		}))

		st := "pending"
		if r.status != nil && *r.status != "" {
			st = *r.status
		}
		gradedAtStr := ""
		if gp := repository.FormatISOPtr(r.gradedAt); gp != nil {
			gradedAtStr = *gp
		}
		lightSummaries = append(lightSummaries, studentAssignmentScoreSummary{
			ID:               r.asgID,
			CourseID:         r.courseID,
			CourseNameZh:     r.courseZh,
			CourseNameEn:     r.courseEn,
			TitleZh:          r.titleZh,
			TitleEn:          r.titleEn,
			DueAtStr:         repository.FormatISO(r.dueAt),
			MaxScore:         r.maxScore,
			SubmissionStatus: st,
			Score:            r.score,
			GradedAtStr:      gradedAtStr,
			IsOverdue:        st == "pending" && r.dueAt.Before(now),
		})
	}

	mistakes := StudentMistakeSummaryInput{
		Total: 6, Unmastered: 2, Reviewing: 1, Mastered: 3, DueCount: 2, PracticeSessionsCompleted: 2,
		BySubject: []StudentMistakeSubjectRow{
			{CourseID: new("crs_math"), Subject: "数学", Total: 4, Mastered: 2},
			{CourseID: new("crs_chem"), Subject: "化学", Total: 2, Mastered: 1},
		},
	}
	attendance := []repository.AttendanceItem{
		{ID: "att_1", Status: "present", RecordDate: "2026-06-14"},
		{ID: "att_2", Status: "late", RecordDate: "2026-06-13"},
	}
	classPercents := []float64{60, 75, 85, 95}

	fromFull := BuildStudentProgressPayload(fullAsgs, mistakes, attendance, classPercents)
	fromLight := computeStudentProgressFromSummaries(lightSummaries, mistakes, attendance, classPercents)

	if !reflect.DeepEqual(fromFull, fromLight) {
		bFull, _ := json.MarshalIndent(fromFull, "", "  ")
		bLight, _ := json.MarshalIndent(fromLight, "", "  ")
		t.Fatalf("lightweight projection output differs from full assignment payload:\nFULL:\n%s\nLIGHT:\n%s", bFull, bLight)
	}

	// Spot-check key edge-case invariants
	overview := fromLight["overview"].(map[string]any)
	// Total=8, completed=6 (4 graded + 1 submitted + 1 late), graded=4, returned=1, pending=2 (returned + pending), overdue=1
	if overview["totalAssignments"] != 8 || overview["completedAssignments"] != 6 ||
		overview["gradedAssignments"] != 4 || overview["returnedAssignments"] != 1 ||
		overview["pendingAssignments"] != 2 || overview["overdueAssignments"] != 1 {
		t.Fatalf("unexpected overview counts: %+v", overview)
	}
	// Graded percents: a1=85.5, a2=0.0, a8=90.0 (a3 skipped due to maxScore=0) -> count=3
	asgStats := fromLight["assignmentStats"].(map[string]any)
	if asgStats["gradedCount"] != 3 {
		t.Fatalf("expected gradedCount=3 (0-score included, maxScore=0 skipped), got %v", asgStats["gradedCount"])
	}

	// Verify standalone GetStudentProgress calls listStudentAssignmentScoreSummaries and NEVER ListStudentAssignments
	var fullCalls, lightCalls atomic.Int32
	svc.hubHooks = &studentHubHooks{
		listAssignments: func(_ context.Context, _ *auth.AuthUser) ([]map[string]any, error) {
			fullCalls.Add(1)
			return fullAsgs, nil
		},
		listAssignmentSummary: func(_ context.Context, _ string) ([]studentAssignmentScoreSummary, error) {
			lightCalls.Add(1)
			return lightSummaries, nil
		},
		listClasses: func(_ context.Context, _ *auth.AuthUser) ([]repository.SchoolClassSummary, error) {
			return []repository.SchoolClassSummary{{ID: "cls_1"}}, nil
		},
		queryMistakes:      func(_ context.Context, _ string) StudentMistakeSummaryInput { return mistakes },
		queryAttendance:    func(_ context.Context, _ string) []repository.AttendanceItem { return attendance },
		queryClassPercents: func(_ context.Context, _ []string) []float64 { return classPercents },
	}

	standaloneRes, err := svc.GetStudentProgress(context.Background(), student)
	if err != nil {
		t.Fatalf("GetStudentProgress failed: %v", err)
	}
	if lightCalls.Load() != 1 || fullCalls.Load() != 0 {
		t.Fatalf("expected standalone GetStudentProgress to use lightweight summary query once (light=%d, full=%d)",
			lightCalls.Load(), fullCalls.Load())
	}
	if !reflect.DeepEqual(fromFull, standaloneRes) {
		t.Fatalf("standalone GetStudentProgress output does not match BuildStudentProgressPayload")
	}

	// Verify GetStudentProgress propagates primary summary query errors
	svc.hubHooks.listAssignmentSummary = func(_ context.Context, _ string) ([]studentAssignmentScoreSummary, error) {
		return nil, errors.New("summary query failed")
	}
	if _, err := svc.GetStudentProgress(context.Background(), student); err == nil {
		t.Fatalf("expected GetStudentProgress to return error when summary query fails")
	}
}

func TestListAssignmentSubmissions_FastPathAndSkipUnsubmittedDecoding(t *testing.T) {
	// 1. Pagination clamping checks
	cases := []struct {
		inLimit, inOffset     int
		wantLimit, wantOffset int
	}{
		{0, 0, defaultSubmissionListLimit, 0},
		{-10, -5, defaultSubmissionListLimit, 0},
		{50, 100, 50, 100},
		{9999, 20, maxSubmissionListLimit, 20},
	}
	for _, tc := range cases {
		gotL, gotO := normalizeSubmissionPagination(tc.inLimit, tc.inOffset)
		if gotL != tc.wantLimit || gotO != tc.wantOffset {
			t.Fatalf("normalizeSubmissionPagination(%d,%d) = (%d,%d), want (%d,%d)",
				tc.inLimit, tc.inOffset, gotL, gotO, tc.wantLimit, tc.wantOffset)
		}
	}

	// 2. Unsubmitted student (SubmissionID == nil) MUST skip JSON decoding even if raw JSON fields are populated
	unsub := buildAssignmentSubmissionItem(assignmentSubmissionRowParams{
		AssignmentID:       "asg_1",
		StudentID:          "stu_unsub",
		StudentName:        "张三",
		StudentNameEn:      "Zhang San",
		StudentEmail:       "zs@example.com",
		SubmissionID:       nil,
		AnswersJSON:        new(`[{"questionId":"q1","answer":"A"}]`),
		AIFeedbackJSON:     new(`{"summary":"should not decode"}`),
		RubricScoresJSON:   new(`{"r1":10}`),
		AutoObjSummaryJSON: new(`{"correct":1}`),
		QuestionScoresJSON: new(`[{"questionId":"q1","score":10}]`),
		FlaggedJSON:        new(`["q1"]`),
	})
	if unsub["id"] != "pending_stu_unsub" || unsub["status"] != "pending" {
		t.Fatalf("unexpected unsubmitted id/status: id=%v status=%v", unsub["id"], unsub["status"])
	}
	if ans, ok := unsub["answers"].([]map[string]any); !ok || len(ans) != 0 {
		t.Fatalf("expected empty answers for unsubmitted student, got %#v", unsub["answers"])
	}
	if flagged, ok := unsub["flaggedQuestionIds"].([]string); !ok || len(flagged) != 0 {
		t.Fatalf("expected empty flaggedQuestionIds for unsubmitted student, got %#v", unsub["flaggedQuestionIds"])
	}
	if unsub["aiFeedback"] != nil || unsub["rubricScores"] != nil || unsub["autoObjectiveSummary"] != nil {
		t.Fatalf("expected nil JSON objects for unsubmitted student, got ai=%v rub=%v auto=%v",
			unsub["aiFeedback"], unsub["rubricScores"], unsub["autoObjectiveSummary"])
	}
	if qs, ok := unsub["questionScores"].([]QuestionScoreItem); !ok || len(qs) != 0 {
		t.Fatalf("expected empty questionScores for unsubmitted student, got %#v", unsub["questionScores"])
	}

	// 3. Submitted student with trivial JSON ("", "[]", "{}", "null") takes fast path cleanly
	trivial := buildAssignmentSubmissionItem(assignmentSubmissionRowParams{
		AssignmentID:       "asg_1",
		StudentID:          "stu_triv",
		StudentName:        "李四",
		SubmissionID:       new("sub_triv"),
		Status:             new("submitted"),
		Content:            new("书面作业内容"),
		AnswersJSON:        new("[]"),
		AIFeedbackJSON:     new("{}"),
		RubricScoresJSON:   new(""),
		AutoObjSummaryJSON: new("null"),
		QuestionScoresJSON: new("[]"),
		FlaggedJSON:        new(" [] "),
	})
	if trivial["id"] != "sub_triv" || trivial["status"] != "submitted" || trivial["content"] != "书面作业内容" {
		t.Fatalf("unexpected trivial submission metadata: %+v", trivial)
	}
	if ans := trivial["answers"].([]map[string]any); len(ans) != 0 {
		t.Fatalf("expected empty answers for trivial JSON, got %#v", ans)
	}
	if trivial["aiFeedback"] != nil || trivial["rubricScores"] != nil || trivial["autoObjectiveSummary"] != nil {
		t.Fatalf("expected nil for trivial JSON values, got ai=%v rub=%v auto=%v",
			trivial["aiFeedback"], trivial["rubricScores"], trivial["autoObjectiveSummary"])
	}

	// 4. Submitted student with real JSON payloads decodes all fields accurately
	now := time.Date(2026, 6, 10, 9, 0, 0, 0, time.UTC)
	rev := 2
	realSub := buildAssignmentSubmissionItem(assignmentSubmissionRowParams{
		AssignmentID:       "asg_1",
		StudentID:          "stu_real",
		StudentName:        "王五",
		SubmissionID:       new("sub_real"),
		Status:             new("graded"),
		Score:              new(92.5),
		SubmittedAt:        &now,
		GradedAt:           &now,
		RevisionCount:      &rev,
		AnswersJSON:        new(`[{"questionId":"q1","answer":"B"}]`),
		AIFeedbackJSON:     new(`{"summary":"思路清晰"}`),
		RubricScoresJSON:   new(`{"clarity":10}`),
		AutoObjSummaryJSON: new(`{"total":1,"correct":1}`),
		QuestionScoresJSON: new(`[{"questionId":"q1","earned":10,"max":10}]`),
		FlaggedJSON:        new(`["q2"]`),
	})
	if ans := realSub["answers"].([]map[string]any); len(ans) != 1 || ans[0]["answer"] != "B" {
		t.Fatalf("expected decoded answers, got %#v", ans)
	}
	if aiFB, ok := realSub["aiFeedback"].(map[string]any); !ok || aiFB["summary"] != "思路清晰" {
		t.Fatalf("expected decoded aiFeedback, got %#v", realSub["aiFeedback"])
	}
	if rub, ok := realSub["rubricScores"].(map[string]any); !ok || rub["clarity"] != float64(10) {
		t.Fatalf("expected decoded rubricScores, got %#v", realSub["rubricScores"])
	}
	if autoObj, ok := realSub["autoObjectiveSummary"].(map[string]any); !ok || autoObj["correct"] != float64(1) {
		t.Fatalf("expected decoded autoObjectiveSummary, got %#v", realSub["autoObjectiveSummary"])
	}
	if qs := realSub["questionScores"].([]QuestionScoreItem); len(qs) != 1 || qs[0].QuestionID != "q1" {
		t.Fatalf("expected decoded questionScores, got %#v", qs)
	}
	if flagged := realSub["flaggedQuestionIds"].([]string); len(flagged) != 1 || flagged[0] != "q2" {
		t.Fatalf("expected decoded flaggedQuestionIds, got %#v", flagged)
	}
}

func makeBenchmarkSubmissionRows(n int) []assignmentSubmissionRowParams {
	rows := make([]assignmentSubmissionRowParams, n)
	now := time.Date(2026, 6, 10, 9, 0, 0, 0, time.UTC)
	for i := range n {
		uid := fmt.Sprintf("stu_%03d", i)
		p := assignmentSubmissionRowParams{
			AssignmentID:  "asg_bench",
			StudentID:     uid,
			StudentName:   fmt.Sprintf("学生%03d", i),
			StudentNameEn: fmt.Sprintf("Student %03d", i),
			StudentEmail:  fmt.Sprintf("stu%03d@example.com", i),
		}
		// Realistic class distribution: 40% unsubmitted, 40% submitted with default empty JSON, 20% full quiz JSON
		switch i % 5 {
		case 0, 1:
			// Unsubmitted (LEFT JOIN NULL)
		case 2, 3:
			// Submitted written homework with default '[]' / '{}'
			p.SubmissionID = new("sub_" + uid)
			p.Status = new("submitted")
			p.Content = new("这是我的作业作答内容")
			p.SubmittedAt = &now
			p.AnswersJSON = new("[]")
			p.FlaggedJSON = new("[]")
			p.AIFeedbackJSON = new("{}")
			p.RubricScoresJSON = new("{}")
			p.AutoObjSummaryJSON = new("{}")
			p.QuestionScoresJSON = new("[]")
		case 4:
			// Submitted quiz with real JSON payloads
			p.SubmissionID = new("sub_" + uid)
			p.Status = new("graded")
			p.Score = new(88.0)
			p.SubmittedAt = &now
			p.GradedAt = &now
			p.AnswersJSON = new(`[{"questionId":"q1","answer":"B"},{"questionId":"q2","answer":"C"}]`)
			p.FlaggedJSON = new(`["q2"]`)
			p.AIFeedbackJSON = new(`{"summary":"Good job"}`)
			p.RubricScoresJSON = new(`{"accuracy":9}`)
		}
		rows[i] = p
	}
	return rows
}

func legacyBuildAssignmentSubmissionItem(p assignmentSubmissionRowParams) map[string]any {
	st := "pending"
	if p.Status != nil && *p.Status != "" {
		st = *p.Status
	}
	answers := make([]map[string]any, 0)
	if p.AnswersJSON != nil && *p.AnswersJSON != "" {
		_ = json.Unmarshal([]byte(*p.AnswersJSON), &answers)
	}
	var aiFB any
	if p.AIFeedbackJSON != nil && *p.AIFeedbackJSON != "" {
		_ = json.Unmarshal([]byte(*p.AIFeedbackJSON), &aiFB)
	}
	var rubScores any
	if p.RubricScoresJSON != nil && *p.RubricScoresJSON != "" {
		_ = json.Unmarshal([]byte(*p.RubricScoresJSON), &rubScores)
	}
	var autoObjSummary any
	if p.AutoObjSummaryJSON != nil && *p.AutoObjSummaryJSON != "" {
		_ = json.Unmarshal([]byte(*p.AutoObjSummaryJSON), &autoObjSummary)
	}
	var questionScores []QuestionScoreItem
	if p.QuestionScoresJSON != nil && *p.QuestionScoresJSON != "" {
		_ = json.Unmarshal([]byte(*p.QuestionScoresJSON), &questionScores)
	}
	flagged := make([]string, 0)
	if p.FlaggedJSON != nil && *p.FlaggedJSON != "" {
		_ = json.Unmarshal([]byte(*p.FlaggedJSON), &flagged)
	}
	rc := 0
	if p.RevisionCount != nil {
		rc = *p.RevisionCount
	}
	cntStr := ""
	if p.Content != nil {
		cntStr = *p.Content
	}
	effectiveID := "pending_" + p.StudentID
	if p.SubmissionID != nil && *p.SubmissionID != "" {
		effectiveID = *p.SubmissionID
	}
	return map[string]any{
		"id": effectiveID, "assignmentId": p.AssignmentID, "studentId": p.StudentID, "studentUserId": p.StudentID,
		"studentName": p.StudentName, "studentNameEn": p.StudentNameEn, "studentEmail": p.StudentEmail,
		"content": cntStr, "attachmentKey": p.AttachmentKey, "answers": answers, "quizAnswers": answers,
		"score": p.Score, "feedback": p.Feedback, "aiSuggestedScore": p.AISuggestedScore,
		"aiFeedback": aiFB, "rubricScores": rubScores, "autoObjectiveScore": p.AutoObjectiveScore,
		"autoObjectiveSummary": autoObjSummary, "questionScores": questionScores, "status": st,
		"submittedAt": repository.FormatISOPtr(p.SubmittedAt), "gradedAt": repository.FormatISOPtr(p.GradedAt),
		"returnedAt": repository.FormatISOPtr(p.ReturnedAt), "returnReason": p.ReturnReason,
		"revisionCount": rc, "startedAt": repository.FormatISOPtr(p.StartedAt), "flaggedQuestionIds": flagged,
	}
}

func BenchmarkBuildAssignmentSubmissionItem_50Students(b *testing.B) {
	rows := makeBenchmarkSubmissionRows(50)
	b.Run("LegacyEagerUnmarshal", func(b *testing.B) {
		b.ReportAllocs()
		for i := 0; i < b.N; i++ {
			out := make([]map[string]any, 0, len(rows))
			for _, r := range rows {
				out = append(out, legacyBuildAssignmentSubmissionItem(r))
			}
			_ = out
		}
	})
	b.Run("OptimizedFastPath", func(b *testing.B) {
		b.ReportAllocs()
		for i := 0; i < b.N; i++ {
			out := make([]map[string]any, 0, len(rows))
			for _, r := range rows {
				out = append(out, buildAssignmentSubmissionItem(r))
			}
			_ = out
		}
	})
}

func BenchmarkBuildAssignmentSubmissionItem_200Students(b *testing.B) {
	rows := makeBenchmarkSubmissionRows(200)
	b.Run("LegacyEagerUnmarshal", func(b *testing.B) {
		b.ReportAllocs()
		for i := 0; i < b.N; i++ {
			out := make([]map[string]any, 0, len(rows))
			for _, r := range rows {
				out = append(out, legacyBuildAssignmentSubmissionItem(r))
			}
			_ = out
		}
	})
	b.Run("OptimizedFastPath", func(b *testing.B) {
		b.ReportAllocs()
		for i := 0; i < b.N; i++ {
			out := make([]map[string]any, 0, len(rows))
			for _, r := range rows {
				out = append(out, buildAssignmentSubmissionItem(r))
			}
			_ = out
		}
	})
}

func BenchmarkComputeStudentProgress_LightweightVsFullMap(b *testing.B) {
	svc := &AssignmentService{}
	student := &auth.AuthUser{ID: "stu_bench", Role: "student", SchoolID: "sch_1"}
	now := time.Date(2026, 6, 15, 12, 0, 0, 0, time.UTC)

	const n = 100
	fullParams := make([]StudentAssignmentRowParams, n)
	summaries := make([]studentAssignmentScoreSummary, n)
	qJSON := `[{"id":"q1","prompt":"计算函数导数","points":10,"type":"multiple-choice","options":["A","B","C","D"],"answerKey":"B"},{"id":"q2","prompt":"证明勾股定理","points":20,"type":"short-answer","answerKey":"参考证明步骤"}]`
	rubJSON := `[{"criterion":"步骤完整","maxPoints":10},{"criterion":"结论正确","maxPoints":20}]`
	kpJSON := `["导数","几何证明","函数单调性"]`
	ansJSON := `[{"questionId":"q1","answer":"B"},{"questionId":"q2","answer":"我的证明过程"}]`

	for i := range n {
		sc := float64(60 + (i % 41))
		gAt := now.Add(-time.Duration(i+1) * time.Hour)
		due := now.Add(-time.Duration(i) * time.Hour)
		fullParams[i] = StudentAssignmentRowParams{
			Assignment: repository.AssignmentRecord{
				ID: fmt.Sprintf("asg_%03d", i), CourseID: "crs_math", ClassID: "cls_1", TeacherUserID: "tch_1",
				TitleZh: fmt.Sprintf("作业%03d", i), TitleEn: fmt.Sprintf("HW %03d", i),
				QuestionsJSON: qJSON, RubricJSON: rubJSON, KnowledgePtsJSON: kpJSON,
				DueAt: due, MaxScore: 100, Status: "published", AssignmentType: "quiz", CreatedAt: due,
			},
			Student: student, CourseNameZh: "数学", CourseNameEn: "Math",
			SubmissionID: new(fmt.Sprintf("sub_%03d", i)), SubmissionStatus: new("graded"),
			Score: &sc, AnswersJSON: new(ansJSON), GradedAt: &gAt, Now: now,
		}
		summaries[i] = studentAssignmentScoreSummary{
			ID: fmt.Sprintf("asg_%03d", i), CourseID: "crs_math", CourseNameZh: "数学", CourseNameEn: "Math",
			TitleZh: fmt.Sprintf("作业%03d", i), TitleEn: fmt.Sprintf("HW %03d", i),
			DueAtStr: repository.FormatISO(due), MaxScore: 100, SubmissionStatus: "graded",
			Score: &sc, GradedAtStr: repository.FormatISO(gAt),
		}
	}

	mistakes := StudentMistakeSummaryInput{Total: 10, Mastered: 5, DueCount: 2}
	att := []repository.AttendanceItem{{ID: "att_1", Status: "present", RecordDate: "2026-06-14"}}
	classPcts := []float64{70, 80, 90}

	b.Run("LegacyFullBuildAndCompute", func(b *testing.B) {
		b.ReportAllocs()
		for i := 0; i < b.N; i++ {
			asgs := make([]map[string]any, 0, n)
			for _, p := range fullParams {
				asgs = append(asgs, svc.BuildStudentAssignmentItem(p))
			}
			_ = BuildStudentProgressPayload(asgs, mistakes, att, classPcts)
		}
	})
	b.Run("LightweightProjectionCompute", func(b *testing.B) {
		b.ReportAllocs()
		for i := 0; i < b.N; i++ {
			_ = computeStudentProgressFromSummaries(summaries, mistakes, att, classPcts)
		}
	})
}

func TestGetStudentHub_ScopedMaterialsIsolation(t *testing.T) {
	store, err := storage.NewLocalStorage(t.TempDir())
	if err != nil {
		t.Fatalf("NewLocalStorage: %v", err)
	}

	// Visible to studentA (sch_a, enrolled in cls_1)
	ownHomework := "schools/sch_a/homework/stu_a/1-my-hw.pdf"
	cls1Lesson := "schools/sch_a/lesson-materials/cls_1/1-math-slides.pdf"
	cls1Ann := "schools/sch_a/announcements/cls_1/1-class-notice.pdf"
	asgPrompt := "schools/sch_a/homework/tch_1/1-hw-prompt.pdf"

	// Must NEVER be visible to studentA
	otherStudentHomework := "schools/sch_a/homework/stu_b/2-other-hw.pdf"
	otherClassLesson := "schools/sch_a/lesson-materials/cls_2/2-other-slides.pdf"
	otherClassAnn := "schools/sch_a/announcements/cls_2/2-other-notice.pdf"
	ownMistakePhoto := "schools/sch_a/mistake-photos/stu_a/1-mistake.png"
	otherMistakePhoto := "schools/sch_a/mistake-photos/stu_b/2-mistake.png"
	leaveAttachment := "schools/sch_a/leave-attachments/par_a/1-leave.pdf"
	messageAttachment := "schools/sch_a/messages/tch_1/1-msg.pdf"
	avatarFile := "schools/sch_a/avatars/stu_a/1-avatar.png"
	otherSchoolHomework := "schools/sch_b/homework/stu_c/1-cross-school.pdf"
	otherSchoolLesson := "schools/sch_b/lesson-materials/cls_b1/1-cross-school.pdf"

	allKeys := []string{
		ownHomework, cls1Lesson, cls1Ann, asgPrompt,
		otherStudentHomework, otherClassLesson, otherClassAnn,
		ownMistakePhoto, otherMistakePhoto, leaveAttachment, messageAttachment, avatarFile,
		otherSchoolHomework, otherSchoolLesson,
	}
	for _, k := range allKeys {
		if _, err := store.Put(context.Background(), k, []byte("data"), "application/pdf", "doc.pdf"); err != nil {
			t.Fatalf("Put(%q): %v", k, err)
		}
	}

	studentA := &auth.AuthUser{ID: "stu_a", Role: "student", SchoolID: "sch_a"}
	svc := &AssignmentService{
		store: store,
		hubHooks: &studentHubHooks{
			listClasses: func(_ context.Context, _ *auth.AuthUser) ([]repository.SchoolClassSummary, error) {
				return []repository.SchoolClassSummary{{ID: "cls_1", ClassName: "八年级1班"}}, nil
			},
			listAssignments: func(_ context.Context, _ *auth.AuthUser) ([]map[string]any, error) {
				return []map[string]any{
					{
						"id":            "asg_1",
						"attachmentKey": asgPrompt,
						"submission": map[string]any{
							"attachmentKey": ownHomework,
						},
					},
				}, nil
			},
			listAnnouncements: func(_ context.Context, _ *auth.AuthUser, _ string) ([]repository.AnnouncementItem, error) {
				return []repository.AnnouncementItem{
					{ID: "ann_1", AttachmentKey: new(cls1Ann)},
				}, nil
			},
			listTimetable: func(_ context.Context, _ []string) []repository.TimetableSlot {
				return []repository.TimetableSlot{}
			},
			listMaterials: func(_ context.Context, _ []string) []map[string]any {
				return []map[string]any{
					{"id": "lp_1", "attachmentKeys": []string{cls1Lesson}},
				}
			},
			queryMistakes:      func(_ context.Context, _ string) StudentMistakeSummaryInput { return StudentMistakeSummaryInput{} },
			queryAttendance:    func(_ context.Context, _ string) []repository.AttendanceItem { return nil },
			queryClassPercents: func(_ context.Context, _ []string) []float64 { return nil },
			queryActiveDates:   func(_ context.Context, _ string, _ time.Time) map[string]struct{} { return nil },
			queryReviewedToday: func(_ context.Context, _ string, _ time.Time) int { return 0 },
		},
	}

	hub, err := svc.GetStudentHub(context.Background(), studentA)
	if err != nil {
		t.Fatalf("GetStudentHub failed: %v", err)
	}

	r2Materials, ok := hub["r2Materials"].([]storage.ObjectSummary)
	if !ok {
		t.Fatalf("expected r2Materials []storage.ObjectSummary, got %T", hub["r2Materials"])
	}

	gotSet := make(map[string]bool, len(r2Materials))
	for _, item := range r2Materials {
		gotSet[item.Key] = true
	}

	for _, want := range []string{ownHomework, cls1Lesson, cls1Ann, asgPrompt} {
		if !gotSet[want] {
			t.Errorf("expected visible material %q in GetStudentHub r2Materials, got %v", want, gotSet)
		}
	}
	for _, forbidden := range []string{
		otherStudentHomework, otherClassLesson, otherClassAnn,
		ownMistakePhoto, otherMistakePhoto, leaveAttachment, messageAttachment, avatarFile,
		otherSchoolHomework, otherSchoolLesson,
	} {
		if gotSet[forbidden] {
			t.Errorf("forbidden/leaked key %q appeared in GetStudentHub r2Materials", forbidden)
		}
	}
}

func TestAggregateVisibleMaterials_RoleAndTenantIsolation(t *testing.T) {
	store, err := storage.NewLocalStorage(t.TempDir())
	if err != nil {
		t.Fatalf("NewLocalStorage: %v", err)
	}

	childHomework := "schools/sch_a/homework/stu_a/1-child-hw.pdf"
	otherStudentHW := "schools/sch_a/homework/stu_b/2-other-hw.pdf"
	cls1Lesson := "schools/sch_a/lesson-materials/cls_1/1-slides.pdf"
	cls2Lesson := "schools/sch_a/lesson-materials/cls_2/2-slides.pdf"
	annCls1 := "schools/sch_a/announcements/cls_1/1-ann.pdf"
	sensitiveMsg := "schools/sch_a/messages/tch_1/1-msg.pdf"
	sensitiveLeave := "schools/sch_a/leave-attachments/par_a/1-leave.pdf"
	sensitiveMistake := "schools/sch_a/mistake-photos/stu_a/1-mistake.png"
	otherSchoolHW := "schools/sch_b/homework/stu_c/1-other-school.pdf"

	for _, k := range []string{
		childHomework, otherStudentHW, cls1Lesson, cls2Lesson, annCls1,
		sensitiveMsg, sensitiveLeave, sensitiveMistake, otherSchoolHW,
	} {
		if _, err := store.Put(context.Background(), k, []byte("data"), "application/pdf", "doc.pdf"); err != nil {
			t.Fatalf("Put(%q): %v", k, err)
		}
	}

	svc := &AssignmentService{store: store}

	// Parent of stu_a (cls_1) must only see stu_a homework and cls_1 lesson materials
	parentA := &auth.AuthUser{ID: "par_a", Role: "parent", SchoolID: "sch_a"}
	parentItems := svc.aggregateVisibleMaterials(context.Background(), parentA, "sch_a", []string{"cls_1"}, []string{"stu_a"}, nil)
	parentSet := make(map[string]bool, len(parentItems))
	for _, it := range parentItems {
		parentSet[it.Key] = true
	}
	if !parentSet[childHomework] || !parentSet[cls1Lesson] {
		t.Fatalf("parent missing expected child/class materials: %v", parentSet)
	}
	for _, forbidden := range []string{otherStudentHW, cls2Lesson, sensitiveMsg, sensitiveLeave, sensitiveMistake, otherSchoolHW} {
		if parentSet[forbidden] {
			t.Fatalf("parent received unauthorized key %q", forbidden)
		}
	}

	// Admin of sch_a sees sch_a homework/lesson-materials/announcements, never sch_b or sensitive categories
	adminA := &auth.AuthUser{ID: "adm_a", Role: "admin", SchoolID: "sch_a"}
	adminItems := svc.aggregateVisibleMaterials(context.Background(), adminA, "sch_a", nil, nil, nil)
	adminSet := make(map[string]bool, len(adminItems))
	for _, it := range adminItems {
		adminSet[it.Key] = true
	}
	for _, want := range []string{childHomework, otherStudentHW, cls1Lesson, cls2Lesson, annCls1} {
		if !adminSet[want] {
			t.Fatalf("admin missing expected school material %q", want)
		}
	}
	for _, forbidden := range []string{otherSchoolHW, sensitiveMsg, sensitiveLeave, sensitiveMistake} {
		if adminSet[forbidden] {
			t.Fatalf("admin received forbidden/sensitive key %q", forbidden)
		}
	}
}

type countingStorage struct {
	storage.Store
	openCalls         atomic.Int32
	headCalls         atomic.Int32
	listCalls         atomic.Int32
	listPrefixesCalls atomic.Int32
}

func (c *countingStorage) Open(ctx context.Context, key string) (io.ReadSeekCloser, *storage.ObjectSummary, error) {
	c.openCalls.Add(1)
	return c.Store.Open(ctx, key)
}

func (c *countingStorage) Head(ctx context.Context, key string) (*storage.ObjectSummary, error) {
	c.headCalls.Add(1)
	return c.Store.Head(ctx, key)
}

func (c *countingStorage) List(ctx context.Context, prefix string) ([]storage.ObjectSummary, error) {
	c.listCalls.Add(1)
	return c.Store.List(ctx, prefix)
}

func (c *countingStorage) ListPrefixes(ctx context.Context, prefixes []string) ([]storage.ObjectSummary, error) {
	c.listPrefixesCalls.Add(1)
	return c.Store.ListPrefixes(ctx, prefixes)
}

func TestAggregateVisibleMaterials_SortingDedupLimitAndCandidateHead(t *testing.T) {
	ctx := context.Background()
	rawStore, err := storage.NewLocalStorage(t.TempDir())
	if err != nil {
		t.Fatalf("NewLocalStorage: %v", err)
	}

	// Put 60 scoped files across 2 classes and 2 students (exceeding the 50-item cap).
	var duplicateInPrefix string
	for i := range 30 {
		hwKey := fmt.Sprintf("schools/sch_a/homework/stu_%d/%03d-hw.pdf", (i%2)+1, i)
		if _, err := rawStore.Put(ctx, hwKey, []byte("hw"), "application/pdf", "hw.pdf"); err != nil {
			t.Fatalf("Put(%q): %v", hwKey, err)
		}
		if i == 0 {
			duplicateInPrefix = hwKey
		}
		lmKey := fmt.Sprintf("schools/sch_a/lesson-materials/cls_%d/%03d-lm.pdf", (i%2)+1, i)
		if _, err := rawStore.Put(ctx, lmKey, []byte("lm"), "application/pdf", "lm.pdf"); err != nil {
			t.Fatalf("Put(%q): %v", lmKey, err)
		}
	}

	// Early announcement key sorts lexicographically before "homework/" and must enter Top-50 via Head.
	earlyAnnKey := "schools/sch_a/announcements/cls_1/000-early-ann.pdf"
	// Late lesson-materials key sorts after the 50th prefix item and should be pruned before Head.
	lateLessonKey := "schools/sch_a/lesson-materials/cls_9/999-late-doc.pdf"
	// Forbidden keys (other school & sensitive category) passed in extraKeys must be ignored.
	otherSchoolKey := "schools/sch_b/announcements/cls_1/000-other.pdf"
	sensitiveKey := "schools/sch_a/mistake-photos/stu_1/000-mistake.png"

	for _, k := range []string{earlyAnnKey, lateLessonKey, otherSchoolKey, sensitiveKey} {
		if _, err := rawStore.Put(ctx, k, []byte("extra"), "application/pdf", "extra.pdf"); err != nil {
			t.Fatalf("Put(%q): %v", k, err)
		}
	}

	spy := &countingStorage{Store: rawStore}
	svc := &AssignmentService{store: spy}
	teacher := &auth.AuthUser{ID: "tch_1", Role: "teacher", SchoolID: "sch_a"}

	items := svc.aggregateVisibleMaterials(
		ctx,
		teacher,
		"sch_a",
		[]string{"cls_1", "cls_2", "cls_1"}, // includes duplicate class ID
		[]string{"stu_1", "stu_2"},
		[]string{earlyAnnKey, earlyAnnKey, duplicateInPrefix, lateLessonKey, otherSchoolKey, sensitiveKey},
	)

	if len(items) != 50 {
		t.Fatalf("expected 50 aggregated materials, got %d", len(items))
	}
	if items[0].Key != earlyAnnKey {
		t.Fatalf("expected first item to be %q, got %q", earlyAnnKey, items[0].Key)
	}

	seen := make(map[string]struct{}, len(items))
	for i, it := range items {
		if _, dup := seen[it.Key]; dup {
			t.Fatalf("duplicate key %q in aggregated materials", it.Key)
		}
		seen[it.Key] = struct{}{}
		if i > 0 && items[i-1].Key >= it.Key {
			t.Fatalf("aggregated materials not sorted at index %d: %q >= %q", i, items[i-1].Key, it.Key)
		}
		if it.Key == otherSchoolKey || it.Key == sensitiveKey || it.Key == lateLessonKey {
			t.Fatalf("unexpected key %q in Top-50 result", it.Key)
		}
	}

	if got := spy.openCalls.Load(); got != 0 {
		t.Fatalf("expected 0 Open calls, got %d", got)
	}
	if got := spy.listCalls.Load(); got != 0 {
		t.Fatalf("expected 0 per-prefix List calls, got %d", got)
	}
	if got := spy.listPrefixesCalls.Load(); got != 1 {
		t.Fatalf("expected exactly 1 batch ListPrefixes call, got %d", got)
	}
	if got := spy.headCalls.Load(); got != 1 {
		t.Fatalf("expected exactly 1 Head call (only for %q), got %d", earlyAnnKey, got)
	}
}

func BenchmarkAggregateVisibleMaterials(b *testing.B) {
	ctx := context.Background()
	store, err := storage.NewLocalStorage(b.TempDir())
	if err != nil {
		b.Fatalf("NewLocalStorage: %v", err)
	}

	for i := range 1000 {
		school := fmt.Sprintf("sch_%02d", i%5)
		if i%2 == 0 {
			k := storage.BuildStorageKey(school, storage.CategoryLessonMaterials, fmt.Sprintf("cls_%02d", i%10), "slides.pdf", int64(1700000000000+i))
			if _, err := store.Put(ctx, k, []byte("pdf"), "application/pdf", "slides.pdf"); err != nil {
				b.Fatalf("Put: %v", err)
			}
		} else {
			k := storage.BuildStorageKey(school, storage.CategoryHomework, fmt.Sprintf("stu_%02d", i%20), "hw.pdf", int64(1700000000000+i))
			if _, err := store.Put(ctx, k, []byte("pdf"), "application/pdf", "hw.pdf"); err != nil {
				b.Fatalf("Put: %v", err)
			}
		}
	}
	annKey := "schools/sch_00/announcements/cls_00/1700000000000-ann.pdf"
	if _, err := store.Put(ctx, annKey, []byte("ann"), "application/pdf", "ann.pdf"); err != nil {
		b.Fatalf("Put ann: %v", err)
	}

	classIDs := []string{"cls_00", "cls_01", "cls_02", "cls_03", "cls_04"}
	studentIDs := make([]string, 20)
	for i := range 20 {
		studentIDs[i] = fmt.Sprintf("stu_%02d", i)
	}
	teacher := &auth.AuthUser{ID: "tch_bench", Role: "teacher", SchoolID: "sch_00"}
	svc := &AssignmentService{store: store}

	// Warm up cold index load.
	_ = svc.aggregateVisibleMaterials(ctx, teacher, "sch_00", classIDs, studentIDs, []string{annKey})

	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		res := svc.aggregateVisibleMaterials(ctx, teacher, "sch_00", classIDs, studentIDs, []string{annKey})
		if len(res) != 50 {
			b.Fatalf("expected 50 items, got %d", len(res))
		}
	}
}

func TestCloneAssignment_StatusDedupAndAtomicAuthorization(t *testing.T) {
	teacher := &auth.AuthUser{ID: "tch_clone_1", Role: "teacher", SchoolID: "sch_1"}
	baseDue := time.Date(2026, 5, 10, 13, 0, 0, 0, time.UTC)

	newFixture := func(managed map[string]bool) (*AssignmentService, *[]repository.AssignmentRecord) {
		inserted := make([]repository.AssignmentRecord, 0)
		store := map[string]repository.AssignmentRecord{
			"asg_src": {
				ID:                   "asg_src",
				CourseID:             "crs_src",
				ClassID:              "cls_src",
				TeacherUserID:        teacher.ID,
				TitleZh:              "二次函数综合练习",
				TitleEn:              "Quadratic Practice",
				DescriptionZh:        "请写出完整推导过程",
				DescriptionEn:        "Show full steps",
				DueAt:                baseDue,
				MaxScore:             100,
				Status:               "published",
				AssignmentType:       "homework",
				QuestionsJSON:        "[]",
				RubricJSON:           "[]",
				KnowledgePtsJSON:     "[]",
				TargetStudentIDsJSON: `["stu_1"]`,
				TargetGroupIDsJSON:   `["grp_1"]`,
				LatePolicy:           "allow",
				AnswerReleasePolicy:  "after_grading",
				GradeReleasePolicy:   "immediate",
				MultiSelectScoring:   "all_or_nothing",
				CreatedAt:            baseDue.Add(-24 * time.Hour),
			},
		}
		var mu sync.Mutex
		svc := &AssignmentService{
			cloneHooks: &cloneAssignmentHooks{
				getAssignmentByID: func(_ context.Context, id string) (*repository.AssignmentRecord, error) {
					mu.Lock()
					defer mu.Unlock()
					rec, ok := store[id]
					if !ok {
						return nil, errors.New("not found")
					}
					cp := rec
					return &cp, nil
				},
				isTeacherOfClass: func(_ context.Context, _ *auth.AuthUser, classID string) (bool, error) {
					return managed[classID], nil
				},
				ensureCourseForClass: func(_ context.Context, classID, _, _ string) (string, error) {
					return "crs_" + classID, nil
				},
				insertCloned: func(_ context.Context, newID, courseID, classID string, u *auth.AuthUser, rec *repository.AssignmentRecord, dueAt time.Time, publishAt *time.Time, status string) error {
					mu.Lock()
					defer mu.Unlock()
					cloned := *rec
					cloned.ID = newID
					cloned.CourseID = courseID
					cloned.ClassID = classID
					cloned.TeacherUserID = u.ID
					cloned.DueAt = dueAt
					cloned.PublishAt = publishAt
					cloned.Status = status
					cloned.TargetStudentIDsJSON = "[]"
					cloned.TargetGroupIDsJSON = "[]"
					store[newID] = cloned
					inserted = append(inserted, cloned)
					return nil
				},
			},
		}
		return svc, &inserted
	}

	t.Run("status=draft preserves draft status and clears targeting", func(t *testing.T) {
		svc, inserted := newFixture(map[string]bool{"cls_src": true, "cls_b": true})
		res, err := svc.CloneAssignment(context.Background(), teacher, "asg_src", []string{"cls_b"}, "", nil, "draft")
		if err != nil {
			t.Fatalf("CloneAssignment failed: %v", err)
		}
		if len(res) != 1 || len(*inserted) != 1 {
			t.Fatalf("expected 1 cloned assignment, got res=%d inserted=%d", len(res), len(*inserted))
		}
		if (*inserted)[0].Status != "draft" {
			t.Fatalf("expected inserted status=draft, got %q", (*inserted)[0].Status)
		}
		if res[0]["status"] != "draft" {
			t.Fatalf("expected response status=draft, got %v", res[0]["status"])
		}
		if (*inserted)[0].TargetStudentIDsJSON != "[]" || (*inserted)[0].TargetGroupIDsJSON != "[]" {
			t.Fatalf("expected cleared targeting, got students=%s groups=%s", (*inserted)[0].TargetStudentIDsJSON, (*inserted)[0].TargetGroupIDsJSON)
		}
	})

	t.Run("status=published and default/invalid status fallback to published", func(t *testing.T) {
		for _, tc := range []struct {
			name   string
			input  string
			expect string
		}{
			{name: "explicit published", input: "published", expect: "published"},
			{name: "explicit closed", input: "closed", expect: "closed"},
			{name: "empty fallback", input: "", expect: "published"},
			{name: "invalid fallback", input: "archived", expect: "published"},
		} {
			t.Run(tc.name, func(t *testing.T) {
				svc, inserted := newFixture(map[string]bool{"cls_src": true, "cls_b": true})
				res, err := svc.CloneAssignment(context.Background(), teacher, "asg_src", []string{"cls_b"}, "", nil, tc.input)
				if err != nil {
					t.Fatalf("CloneAssignment failed: %v", err)
				}
				if len(res) != 1 || (*inserted)[0].Status != tc.expect {
					t.Fatalf("expected status %q, got %q", tc.expect, (*inserted)[0].Status)
				}
			})
		}
	})

	t.Run("deduplicates targetClassIds and trims blanks", func(t *testing.T) {
		svc, inserted := newFixture(map[string]bool{"cls_src": true, "cls_b": true, "cls_c": true})
		res, err := svc.CloneAssignment(
			context.Background(),
			teacher,
			"asg_src",
			[]string{" cls_b ", "", "cls_c", "cls_b", "   ", "cls_c"},
			"2026-05-15T13:00:00Z",
			nil,
			"published",
		)
		if err != nil {
			t.Fatalf("CloneAssignment failed: %v", err)
		}
		if len(res) != 2 || len(*inserted) != 2 {
			t.Fatalf("expected 2 deduplicated inserts, got res=%d inserted=%d", len(res), len(*inserted))
		}
		if (*inserted)[0].ClassID != "cls_b" || (*inserted)[1].ClassID != "cls_c" {
			t.Fatalf("unexpected target class order: %q, %q", (*inserted)[0].ClassID, (*inserted)[1].ClassID)
		}
	})

	t.Run("rejects entire batch without partial writes if any target class is unauthorized", func(t *testing.T) {
		svc, inserted := newFixture(map[string]bool{"cls_src": true, "cls_b": true, "cls_forbidden": false})
		_, err := svc.CloneAssignment(
			context.Background(),
			teacher,
			"asg_src",
			[]string{"cls_b", "cls_forbidden"},
			"",
			nil,
			"draft",
		)
		if err == nil {
			t.Fatalf("expected forbidden error, got nil")
		}
		if len(*inserted) != 0 {
			t.Fatalf("expected 0 partial writes on forbidden target class, got %d", len(*inserted))
		}
	})

	t.Run("rejects blank-only targetClassIds", func(t *testing.T) {
		svc, inserted := newFixture(map[string]bool{"cls_src": true})
		_, err := svc.CloneAssignment(context.Background(), teacher, "asg_src", []string{"  ", ""}, "", nil, "draft")
		if err == nil {
			t.Fatalf("expected validation error for empty targetClassIds, got nil")
		}
		if len(*inserted) != 0 {
			t.Fatalf("expected 0 writes, got %d", len(*inserted))
		}
	})
}

func TestListClassAssignments_SubstituteDraftFilterAndAnswerStripping(t *testing.T) {
	t.Run("visibility filter excludes draft and scheduled unpublished assignments for substitute role", func(t *testing.T) {
		subFilter := assignmentListVisibilityFilterForRole("teacher", repository.ClassRoleSubstitute)
		if subFilter == "" {
			t.Fatalf("expected non-empty visibility filter for substitute class role")
		}
		for _, want := range []string{"a.status != 'draft'", "a.publish_at IS NULL OR a.publish_at <= NOW()"} {
			if !containsString(subFilter, want) {
				t.Errorf("substitute visibility filter missing %q: %s", want, subFilter)
			}
		}

		for _, tc := range []struct {
			userRole  string
			classRole string
			wantEmpty bool
		}{
			{"teacher", repository.ClassRoleHomeroom, true},
			{"teacher", repository.ClassRoleSubjectTeacher, true},
			{"teacher", repository.ClassRoleAssistant, true},
			{"admin", repository.ClassRoleAdmin, true},
			{"student", "", false},
			{"parent", "", false},
		} {
			got := assignmentListVisibilityFilterForRole(tc.userRole, tc.classRole)
			if tc.wantEmpty && got != "" {
				t.Errorf("expected empty filter for (%q, %q), got %q", tc.userRole, tc.classRole, got)
			}
			if !tc.wantEmpty && got == "" {
				t.Errorf("expected non-empty filter for (%q, %q)", tc.userRole, tc.classRole)
			}
		}
	})

	t.Run("strips answerKey and rubric for substitute teacher while preserving question prompts and due info", func(t *testing.T) {
		now := time.Date(2026, 12, 28, 10, 0, 0, 0, time.UTC)
		questionsJSON, _ := json.Marshal([]AssignmentQuestion{
			{
				ID:        "q1",
				Prompt:    "计算 2x + 3 = 7 的解",
				Points:    10,
				Type:      "short-answer",
				AnswerKey: "x = 2",
			},
			{
				ID:        "q2",
				Prompt:    "下列哪项是质数？",
				Points:    10,
				Type:      "multiple-choice",
				Options:   []string{"A. 4", "B. 7", "C. 9"},
				AnswerKey: "B",
			},
		})
		rubricJSON := `[{"criterion":"步骤完整","maxPoints":10,"description":"需写出移项与化简过程"}]`

		rec := repository.AssignmentRecord{
			ID:               "asg_pub_1",
			CourseID:         "crs_math",
			ClassID:          "cls_sub_1",
			TeacherUserID:    "tch_owner",
			TitleZh:          "一元一次方程课堂作业",
			TitleEn:          "Linear Equations Homework",
			DescriptionZh:    "完成课本第 32 页第 1-2 题",
			DueAt:            now.Add(24 * time.Hour),
			MaxScore:         20,
			Status:           "published",
			AssignmentType:   "homework",
			QuestionsJSON:    string(questionsJSON),
			RubricJSON:       rubricJSON,
			KnowledgePtsJSON: `["一元一次方程"]`,
			CreatedAt:        now.Add(-2 * time.Hour),
		}

		svc := &AssignmentService{}
		teacherUser := &auth.AuthUser{ID: "tch_sub", Role: "teacher", SchoolID: "sch_1"}

		// 代课角色：必须剥离 answerKey、answersReleased=false、rubric 为空，保留题目与截止信息
		subItem := svc.formatAssignmentForUserAndClassRoleAt(
			rec, teacherUser, repository.ClassRoleSubstitute, "", nil, now,
		)
		if subItem["titleZh"] != rec.TitleZh {
			t.Fatalf("expected titleZh %q, got %v", rec.TitleZh, subItem["titleZh"])
		}
		if subItem["answersReleased"] != false {
			t.Fatalf("expected answersReleased=false for substitute, got %v", subItem["answersReleased"])
		}
		subQs, ok := subItem["questions"].([]AssignmentQuestion)
		if !ok || len(subQs) != 2 {
			t.Fatalf("expected 2 questions for substitute, got %#v", subItem["questions"])
		}
		for _, q := range subQs {
			if q.AnswerKey != "" {
				t.Errorf("substitute assignment leaked answerKey for question %s: %q", q.ID, q.AnswerKey)
			}
			if q.Prompt == "" {
				t.Errorf("substitute assignment should preserve prompt for question %s", q.ID)
			}
		}
		subRubric, ok := subItem["rubric"].([]map[string]any)
		if !ok || len(subRubric) != 0 {
			t.Fatalf("expected empty rubric for substitute, got %#v", subItem["rubric"])
		}

		// 常规任课教师：保留完整 answerKey 与 rubric
		ownerItem := svc.formatAssignmentForUserAndClassRoleAt(
			rec, teacherUser, repository.ClassRoleHomeroom, "", nil, now,
		)
		if ownerItem["answersReleased"] != true {
			t.Fatalf("expected answersReleased=true for homeroom teacher, got %v", ownerItem["answersReleased"])
		}
		ownerQs := ownerItem["questions"].([]AssignmentQuestion)
		if ownerQs[0].AnswerKey != "x = 2" || ownerQs[1].AnswerKey != "B" {
			t.Fatalf("expected homeroom teacher to retain answerKeys, got %+v", ownerQs)
		}
		ownerRubric := ownerItem["rubric"].([]map[string]any)
		if len(ownerRubric) != 1 {
			t.Fatalf("expected homeroom teacher to retain rubric, got %#v", ownerRubric)
		}
	})
}

func containsString(s, substr string) bool {
	return len(substr) == 0 || (len(s) >= len(substr) && func() bool {
		for i := 0; i <= len(s)-len(substr); i++ {
			if s[i:i+len(substr)] == substr {
				return true
			}
		}
		return false
	}())
}

