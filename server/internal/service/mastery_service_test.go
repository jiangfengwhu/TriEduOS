package service

import (
	"context"
	"encoding/json"
	"os"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/db"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

func TestUnifiedBKTThresholds(t *testing.T) {
	if MasteryThresholdMastered != 0.80 {
		t.Fatalf("expected MasteryThresholdMastered=0.80, got %v", MasteryThresholdMastered)
	}
	if MasteryThresholdDeveloping != 0.55 {
		t.Fatalf("expected MasteryThresholdDeveloping=0.55, got %v", MasteryThresholdDeveloping)
	}
	if WeakPrerequisiteThreshold != 0.60 {
		t.Fatalf("expected WeakPrerequisiteThreshold=0.60, got %v", WeakPrerequisiteThreshold)
	}

	cases := []struct {
		p    float64
		want string
	}{
		{0.95, "mastered"},
		{0.80, "mastered"},
		{0.799, "developing"},
		{0.55, "developing"},
		{0.549, "weak"},
		{0.20, "weak"},
	}
	for _, tc := range cases {
		if got := ClassifyMasteryBand(tc.p); got != tc.want {
			t.Errorf("ClassifyMasteryBand(%v) = %q, want %q", tc.p, got, tc.want)
		}
	}
}

func TestNormalizeAndExtractKnowledgePoints(t *testing.T) {
	if got := NormalizeKnowledgePointName(" 二次函数（顶点式） "); got != "二次函数(顶点式)" {
		t.Fatalf("unexpected normalized kp: %q", got)
	}
	if got := NormalizeKnowledgePointName("Linear Equations - Grade 8"); got != "linearequationsgrade8" {
		t.Fatalf("unexpected normalized english kp: %q", got)
	}

	tags := ExtractKnowledgePointsFromJSON(`["一元二次方程", " 一元二次方程 ", "勾股定理", ""]`)
	if len(tags) != 2 || tags[0] != "一元二次方程" || tags[1] != "勾股定理" {
		t.Fatalf("unexpected extracted tags: %v", tags)
	}
}

func TestGradeOERQuestionAnswer(t *testing.T) {
	opts := []string{"A. 2", "B. 4", "C. 6", "D. 8"}
	if !GradeOERQuestionAnswer("B", "B", opts, nil) {
		t.Fatalf("expected single choice B to match")
	}
	if GradeOERQuestionAnswer("A", "B", opts, nil) {
		t.Fatalf("expected single choice A to fail")
	}
	if !GradeOERQuestionAnswer("C, A", "A,C", opts, nil) {
		t.Fatalf("expected multi choice C,A to match A,C")
	}

	// Open-ended formula answer: server-side normalization & controlled numeric equivalence
	if !GradeOERQuestionAnswer("$x^2 + 1$", "x^2+1", nil, nil) {
		t.Fatalf("expected normalized formula match")
	}
	if !GradeOERQuestionAnswer(`\(0.5\)`, `\frac{1}{2}`, nil, nil) {
		t.Fatalf("expected server-side numeric fraction equivalence to pass")
	}
	if !GradeOERQuestionAnswer("1/2", "0.50", nil, nil) {
		t.Fatalf("expected server-side 1/2 == 0.50 to pass")
	}

	// Client-supplied symbolicMatched=true MUST be ignored by server
	symTrue := true
	if GradeOERQuestionAnswer("wrong_answer", "x^2+2x+1", nil, &symTrue) {
		t.Fatalf("expected wrong answer with symbolicMatched=true to fail")
	}
	if GradeOERQuestionAnswer("(x+1)^2", "x^2+2x+1", nil, &symTrue) {
		t.Fatalf("expected unverified symbolicMatched=true not to bypass server grading")
	}
	if GradeOERQuestionAnswer("", "x^2+2x+1", nil, &symTrue) {
		t.Fatalf("expected empty answer to fail even with symbolicMatched=true")
	}
}

func TestMatchKnowledgeNodeCandidate_SubjectFilterAndRuneGuard(t *testing.T) {
	candidates := []knowledgeNodeCandidate{
		{ID: "kn_math_func", SubjectCode: "math", SubjectZh: "数学", SubjectEn: "Mathematics", NameZh: "一次函数图像", NameEn: "Linear Function Graph"},
		{ID: "kn_phy_graph", SubjectCode: "physics", SubjectZh: "物理", SubjectEn: "Physics", NameZh: "一次函数图像", NameEn: "Linear Graph in Kinematics"},
		{ID: "kn_phy_force", SubjectCode: "physics", SubjectZh: "物理", SubjectEn: "Physics", NameZh: "力的合成与分解", NameEn: "Force Composition"},
		{ID: "kn_math_ratio", SubjectCode: "math", SubjectZh: "数学", SubjectEn: "Mathematics", NameZh: "有理数运算", NameEn: "Rational Operations"},
	}

	// Single CJK rune (3 UTF-8 bytes, 1 rune) MUST NOT trigger fuzzy match
	if got := matchKnowledgeNodeCandidate(candidates, "数", ""); got != "" {
		t.Fatalf("expected single CJK rune '数' not to fuzzy match, got %q", got)
	}
	if got := matchKnowledgeNodeCandidate(candidates, "力", "physics"); got != "" {
		t.Fatalf("expected single CJK rune '力' not to fuzzy match, got %q", got)
	}

	// Two-rune label can fuzzy match within subject
	if got := matchKnowledgeNodeCandidate(candidates, "有理", "数学"); got != "kn_math_ratio" {
		t.Fatalf("expected 2-rune '有理' in math to match kn_math_ratio, got %q", got)
	}

	// Same-name nodes across subjects must respect subject filter
	if got := matchKnowledgeNodeCandidate(candidates, "一次函数图像", "physics"); got != "kn_phy_graph" {
		t.Fatalf("expected physics subject to match kn_phy_graph, got %q", got)
	}
	if got := matchKnowledgeNodeCandidate(candidates, "一次函数图像", "初中数学"); got != "kn_math_func" {
		t.Fatalf("expected math subject to match kn_math_func, got %q", got)
	}
	// Subject mismatch must not leak across subjects
	if got := matchKnowledgeNodeCandidate(candidates, "力的合成与分解", "math"); got != "" {
		t.Fatalf("expected physics node not to match when subject is math, got %q", got)
	}
}

func TestPracticeSessionCorrectThresholdAlignedWithFSRS(t *testing.T) {
	if PracticeSessionCorrectThreshold != 0.75 {
		t.Fatalf("expected PracticeSessionCorrectThreshold=0.75, got %v", PracticeSessionCorrectThreshold)
	}
	if ScoreRatioToFSRSRating(0.75) < FSRSRatingGood {
		t.Fatalf("expected 0.75 ratio to map to FSRSRatingGood or higher")
	}
	if ScoreRatioToFSRSRating(0.74) >= FSRSRatingGood {
		t.Fatalf("expected 0.74 ratio to map below FSRSRatingGood")
	}
}

func TestBuildStudentKnowledgeMasterySummary(t *testing.T) {
	empty := BuildStudentKnowledgeMasterySummary(nil)
	if empty.TotalNodes != 0 || len(empty.Nodes) != 0 || len(empty.Subjects) != 0 {
		t.Fatalf("expected empty cold-start summary, got %+v", empty)
	}

	summary := BuildStudentKnowledgeMasterySummary([]StudentKnowledgeMasteryNode{
		{NodeID: "n1", SubjectCode: "math", SubjectZh: "数学", SubjectEn: "Math", NameZh: "一次函数", PKnow: 0.86, Attempts: 4, CorrectCount: 4},
		{NodeID: "n2", SubjectCode: "physics", SubjectZh: "物理", SubjectEn: "Physics", NameZh: "浮力", PKnow: 0.45, Attempts: 2, CorrectCount: 1},
		{NodeID: "n3", SubjectCode: "chemistry", SubjectZh: "化学", SubjectEn: "Chemistry", NameZh: "化合价", PKnow: 0.25, Attempts: 0, CorrectCount: 0},
	})
	if summary.TotalNodes != 2 || summary.MasteredCount != 1 || summary.WeakCount != 1 {
		t.Fatalf("unexpected counts in summary: %+v", summary)
	}
	if summary.Nodes[0].Status != "mastered" || summary.Nodes[1].Status != "in_progress" || summary.Nodes[2].Status != "upcoming" {
		t.Fatalf("unexpected node statuses: %+v", summary.Nodes)
	}
}

func TestMergeStudentTimetableOverrides(t *testing.T) {
	base := []repository.TimetableSlot{
		{ID: "slot_1", ClassID: "cls_1", DayOfWeek: "Mon", PeriodLabel: "第1节", StartTime: "08:00", EndTime: "08:45", Subject: "数学", Room: "B-101", TeacherUserID: "t1", TeacherName: "王老师"},
		{ID: "slot_2", ClassID: "cls_1", DayOfWeek: "Mon", PeriodLabel: "第2节", StartTime: "09:00", EndTime: "09:45", Subject: "物理", Room: "B-102", TeacherUserID: "t2", TeacherName: "李老师"},
		{ID: "slot_3", ClassID: "cls_1", DayOfWeek: "Mon", PeriodLabel: "第3节", StartTime: "10:00", EndTime: "10:45", Subject: "英语", Room: "B-103", TeacherUserID: "t3", TeacherName: "张老师"},
	}
	s1, s2, s3 := "slot_1", "slot_2", "slot_3"
	overrides := []repository.TimetableDateOverride{
		{ID: "ov_cancel", ClassID: "cls_1", BaseSlotID: &s1, OverrideDate: "2026-12-28", OverrideType: "cancelled", Reason: "校运动会停课"},
		{ID: "ov_sub", ClassID: "cls_1", BaseSlotID: &s2, OverrideDate: "2026-12-28", OverrideType: "substitute", TeacherUserID: "t9", TeacherName: "陈老师", TeacherNameEn: "Teacher Chen", Reason: "原任教师教研"},
		{ID: "ov_resched", ClassID: "cls_1", BaseSlotID: &s3, OverrideDate: "2026-12-28", OverrideType: "reschedule", Room: "实验楼 302", Reason: "听力教室维护"},
	}

	merged := MergeStudentTimetableOverrides(base, overrides, "Mon")
	if len(merged) != 3 {
		t.Fatalf("expected 3 merged slots, got %d", len(merged))
	}
	if !merged[0].IsCancelled || merged[0].OverrideType != "cancelled" || merged[0].OverrideReason != "校运动会停课" {
		t.Fatalf("expected slot_1 cancelled, got %+v", merged[0])
	}
	if merged[1].OverrideType != "substitute" || merged[1].TeacherName != "陈老师" || merged[1].OverrideTeacherName != "陈老师" {
		t.Fatalf("expected slot_2 substituted by 陈老师, got %+v", merged[1])
	}
	if merged[2].OverrideType != "reschedule" || merged[2].Room != "实验楼 302" || merged[2].OriginalRoom != "B-103" {
		t.Fatalf("expected slot_3 room rescheduled from B-103 to 实验楼 302, got %+v", merged[2])
	}
}

func TestShouldRecordQuizBKT_Idempotency(t *testing.T) {
	// First submission (no previous summary) -> true
	if !ShouldRecordQuizBKT("", nil) {
		t.Fatalf("expected first submit to record BKT")
	}
	// Already recorded -> false (idempotent)
	recorded := `{"earned":80,"possible":100,"bktRecorded":true}`
	if ShouldRecordQuizBKT("submitted", &recorded) {
		t.Fatalf("expected duplicate submit with bktRecorded=true to skip BKT")
	}
	// Returned by teacher -> allow re-recording
	if !ShouldRecordQuizBKT("returned", &recorded) {
		t.Fatalf("expected returned submission to allow BKT re-recording")
	}
	// Previous summary without bktRecorded -> true
	notRecorded := `{"earned":80,"possible":100}`
	if !ShouldRecordQuizBKT("submitted", &notRecorded) {
		t.Fatalf("expected summary without bktRecorded to record BKT")
	}
}

func TestBKTIntegrityAndStudentHubOverrides_PG16(t *testing.T) {
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("TEST_DATABASE_URL not set; skipping PostgreSQL 16 BKT integrity test")
	}
	ctx := context.Background()
	pool, err := pgxpool.New(ctx, dsn)
	if err != nil {
		t.Fatalf("connect db: %v", err)
	}
	defer pool.Close()

	if _, err := db.RunMigrations(ctx, pool, "../../migrations"); err != nil {
		t.Fatalf("run migrations: %v", err)
	}

	var schoolID, studentID, teacherID, classID string
	if err := pool.QueryRow(ctx, `SELECT id, school_id FROM users WHERE role = 'student' LIMIT 1`).Scan(&studentID, &schoolID); err != nil {
		t.Fatalf("load demo student: %v", err)
	}
	if err := pool.QueryRow(ctx, `SELECT id FROM users WHERE role = 'teacher' AND school_id = $1 LIMIT 1`, schoolID).Scan(&teacherID); err != nil {
		t.Fatalf("load demo teacher: %v", err)
	}
	if err := pool.QueryRow(ctx, `SELECT class_id FROM class_enrollments WHERE student_user_id = $1 LIMIT 1`, studentID).Scan(&classID); err != nil {
		t.Fatalf("load demo student class: %v", err)
	}

	student := &auth.AuthUser{ID: studentID, SchoolID: schoolID, Role: "student"}
	teacher := &auth.AuthUser{ID: teacherID, SchoolID: schoolID, Role: "teacher"}

	// 1. OER attempt with wrong answer + symbolicMatched: true -> isCorrect=false, correct_count unchanged
	var oerID, oerNodeID string
	if err := pool.QueryRow(ctx, `SELECT id, COALESCE(knowledge_node_id, '') FROM oer_questions WHERE knowledge_node_id IS NOT NULL LIMIT 1`).Scan(&oerID, &oerNodeID); err == nil && oerID != "" {
		var beforeCorrect int
		_ = pool.QueryRow(ctx, `SELECT correct_count FROM student_knowledge_mastery WHERE student_user_id = $1 AND node_id = $2`, studentID, oerNodeID).Scan(&beforeCorrect)
		tbSvc := NewTextbookService(repository.NewTextbookRepository(pool), repository.NewClassRepository(pool), nil)
		symTrue := true
		res, err := tbSvc.AttemptOERQuestion(ctx, student, oerID, AttemptOERQuestionInput{
			Answer:          "definitely_wrong_answer_xyz",
			SymbolicMatched: &symTrue,
		})
		if err != nil {
			t.Fatalf("AttemptOERQuestion: %v", err)
		}
		if res["isCorrect"] != false {
			t.Fatalf("expected isCorrect=false despite symbolicMatched=true, got %v", res["isCorrect"])
		}
		var afterCorrect int
		_ = pool.QueryRow(ctx, `SELECT correct_count FROM student_knowledge_mastery WHERE student_user_id = $1 AND node_id = $2`, studentID, oerNodeID).Scan(&afterCorrect)
		if afterCorrect != beforeCorrect {
			t.Fatalf("expected correct_count unchanged (%d), got %d", beforeCorrect, afterCorrect)
		}
	}

	// 2. Single CJK rune does not fuzzy-match in ResolveKnowledgeNodeID
	if got, err := ResolveKnowledgeNodeID(ctx, pool, "", "数", "math"); err != nil || got != "" {
		t.Fatalf("expected single CJK rune not to match, got id=%q err=%v", got, err)
	}

	// 3. Duplicate SubmitPracticeSession is idempotent and ratio=0.65 (< 0.75) counts as incorrect
	var nodeID, nodeName string
	if err := pool.QueryRow(ctx, `SELECT id, name_zh FROM knowledge_nodes WHERE subject_code = 'math' LIMIT 1`).Scan(&nodeID, &nodeName); err != nil {
		t.Fatalf("load math knowledge node: %v", err)
	}
	var beforeAttempts, beforeCorrect int
	_ = pool.QueryRow(ctx, `SELECT attempts, correct_count FROM student_knowledge_mastery WHERE student_user_id = $1 AND node_id = $2`, studentID, nodeID).Scan(&beforeAttempts, &beforeCorrect)

	mistakeSvc := NewMistakeService(repository.NewMistakeRepository(pool), nil)
	sessID := auth.NewID("prc", 10)
	// 2 questions: 13 pts + 7 pts = 20 pts; getting q1 right = 13/20 = 0.65 (< 0.75)
	qJSON := `[{"id":"q1","prompt":"p1","type":"single_choice","options":["A. 1","B. 2"],"referenceAnswer":"A","points":13},{"id":"q2","prompt":"p2","type":"single_choice","options":["A. 1","B. 2"],"referenceAnswer":"B","points":7}]`
	_, err = pool.Exec(ctx,
		`INSERT INTO student_practice_sessions (id, school_id, student_user_id, mistake_id, subject, knowledge_point, title, questions_json, answers_json, max_score, status, created_at)
		 VALUES ($1, $2, $3, NULL, '数学', $4, '阈值测试', $5, '[]', 100, 'in_progress', NOW())`,
		sessID, schoolID, studentID, nodeName, qJSON,
	)
	if err != nil {
		t.Fatalf("insert practice session: %v", err)
	}
	defer func() {
		_, _ = pool.Exec(ctx, `DELETE FROM student_practice_sessions WHERE id = $1`, sessID)
		_, _ = pool.Exec(ctx, `DELETE FROM bkt_observation_idempotency WHERE idempotency_key LIKE $1`, "practice_session:"+sessID+"%")
	}()

	var subIn SubmitPracticeInput
	_ = json.Unmarshal([]byte(`{"answers":[{"questionId":"q1","answer":"A"},{"questionId":"q2","answer":"A"}]}`), &subIn)
	if _, err := mistakeSvc.SubmitPracticeSession(ctx, student, sessID, subIn); err != nil {
		t.Fatalf("first SubmitPracticeSession: %v", err)
	}
	secondRes, err := mistakeSvc.SubmitPracticeSession(ctx, student, sessID, subIn)
	if err != nil {
		t.Fatalf("second SubmitPracticeSession: %v", err)
	}
	if secondRes["alreadyCompleted"] != true {
		t.Fatalf("expected second submit alreadyCompleted=true, got %v", secondRes["alreadyCompleted"])
	}
	var afterAttempts, afterCorrect int
	_ = pool.QueryRow(ctx, `SELECT attempts, correct_count FROM student_knowledge_mastery WHERE student_user_id = $1 AND node_id = $2`, studentID, nodeID).Scan(&afterAttempts, &afterCorrect)
	if afterAttempts != beforeAttempts+1 {
		t.Fatalf("expected attempts +1 (from %d to %d), got %d", beforeAttempts, beforeAttempts+1, afterAttempts)
	}
	if afterCorrect != beforeCorrect {
		t.Fatalf("expected ratio=0.65 (<0.75) not to increment correct_count (%d), got %d", beforeCorrect, afterCorrect)
	}

	// 4. Teacher saving GradeSubmission twice on the same submission only increments attempts once
	var courseID string
	_ = pool.QueryRow(ctx, `SELECT id FROM subjects_courses WHERE school_id = $1 LIMIT 1`, schoolID).Scan(&courseID)
	asgID := auth.NewID("asg", 10)
	subID := auth.NewID("sub", 10)
	kpsJSON, _ := json.Marshal([]string{nodeName})
	_, err = pool.Exec(ctx,
		`INSERT INTO assignments (id, class_id, course_id, teacher_user_id, title_zh, title_en, due_at, max_score, status, knowledge_points_json, created_at)
		 VALUES ($1, $2, $3, $4, '幂等批改测试', 'Idempotent Grade Test', NOW() + INTERVAL '1 day', 100, 'published', $5, NOW())`,
		asgID, classID, courseID, teacherID, string(kpsJSON),
	)
	if err != nil {
		t.Fatalf("insert assignment: %v", err)
	}
	_, err = pool.Exec(ctx,
		`INSERT INTO submissions (id, assignment_id, student_user_id, content, status, submitted_at)
		 VALUES ($1, $2, $3, 'student answer', 'submitted', NOW())`,
		subID, asgID, studentID,
	)
	if err != nil {
		t.Fatalf("insert submission: %v", err)
	}
	defer func() {
		_, _ = pool.Exec(ctx, `DELETE FROM bkt_observation_idempotency WHERE idempotency_key LIKE $1`, "teacher_grade:"+subID+"%")
		_, _ = pool.Exec(ctx, `DELETE FROM submissions WHERE id = $1`, subID)
		_, _ = pool.Exec(ctx, `DELETE FROM assignments WHERE id = $1`, asgID)
	}()

	asgSvc := NewAssignmentService(repository.NewAssignmentRepository(pool), repository.NewClassRepository(pool), repository.NewCommunicationRepository(pool), nil)
	score1 := 88.0
	fb1 := "第一次批改"
	if _, err := asgSvc.GradeSubmission(ctx, teacher, subID, GradeSubmissionInput{Score: &score1, Feedback: &fb1}); err != nil {
		t.Fatalf("first GradeSubmission: %v", err)
	}
	score2 := 90.0
	fb2 := "补充评语后再次保存"
	if _, err := asgSvc.GradeSubmission(ctx, teacher, subID, GradeSubmissionInput{Score: &score2, Feedback: &fb2}); err != nil {
		t.Fatalf("second GradeSubmission: %v", err)
	}
	var afterGradeAttempts int
	_ = pool.QueryRow(ctx, `SELECT attempts FROM student_knowledge_mastery WHERE student_user_id = $1 AND node_id = $2`, studentID, nodeID).Scan(&afterGradeAttempts)
	if afterGradeAttempts != afterAttempts+1 {
		t.Fatalf("expected teacher double-grade to increment attempts only once (from %d to %d), got %d", afterAttempts, afterAttempts+1, afterGradeAttempts)
	}

	// 5. GetStudentHub returns real knowledgeMastery & merged today timetable_date_overrides
	todayStr := time.Now().UTC().Format("2006-01-02")
	ovID := auth.NewID("tov", 10)
	_, err = pool.Exec(ctx,
		`INSERT INTO timetable_date_overrides (id, school_id, class_id, base_slot_id, override_date, override_type, teacher_user_id, period_label, start_time, end_time, subject, room, reason, created_by)
		 VALUES ($1, $2, $3, NULL, $4, 'reschedule', $5, '加课', '16:00', '16:45', '物理实验', '实验楼 201', '临时调课', $5)`,
		ovID, schoolID, classID, todayStr, teacherID,
	)
	if err != nil {
		t.Fatalf("insert timetable override: %v", err)
	}
	defer func() { _, _ = pool.Exec(ctx, `DELETE FROM timetable_date_overrides WHERE id = $1`, ovID) }()

	hub, err := asgSvc.GetStudentHub(ctx, student, "UTC")
	if err != nil {
		t.Fatalf("GetStudentHub: %v", err)
	}
	km, ok := hub["knowledgeMastery"].(StudentKnowledgeMasterySummary)
	if !ok || km.TotalNodes == 0 {
		t.Fatalf("expected non-empty knowledgeMastery in GetStudentHub, got %#v", hub["knowledgeMastery"])
	}
	tt, _ := hub["timetable"].([]repository.TimetableSlot)
	foundOv := false
	for _, slot := range tt {
		if slot.OverrideID == ovID && slot.OverrideType == "reschedule" && slot.Room == "实验楼 201" {
			foundOv = true
			break
		}
	}
	if !foundOv {
		t.Fatalf("expected GetStudentHub timetable to include today's override %s", ovID)
	}
}

func TestGrade9KnowledgeNodeResolutionAndAutoCreate_PG16(t *testing.T) {
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("TEST_DATABASE_URL not set; skipping PostgreSQL 16 Grade 9 BKT integration test")
	}
	ctx := context.Background()
	pool, err := pgxpool.New(ctx, dsn)
	if err != nil {
		t.Fatalf("connect db: %v", err)
	}
	defer pool.Close()

	if _, err := db.RunMigrations(ctx, pool, "../../migrations"); err != nil {
		t.Fatalf("run migrations: %v", err)
	}

	var schoolID, studentID string
	if err := pool.QueryRow(ctx, `SELECT id, school_id FROM users WHERE role = 'student' LIMIT 1`).Scan(&studentID, &schoolID); err != nil {
		t.Fatalf("load demo student: %v", err)
	}

	// 1. Seeded Grade 9 chapter (ch_pep_g9_m1_u22) must resolve to a valid knowledge_node and update mastery
	var g9ChapterID, g9TextbookID string
	if err := pool.QueryRow(ctx,
		`SELECT id, textbook_id FROM textbook_chapters WHERE textbook_id = 'tb_pep_g9_math_1' AND id = 'ch_pep_g9_m1_u22' LIMIT 1`,
	).Scan(&g9ChapterID, &g9TextbookID); err != nil {
		t.Fatalf("load seeded Grade 9 chapter: %v", err)
	}

	res, err := RecordKnowledgeObservation(ctx, pool, KnowledgeObservationInput{
		StudentID:          studentID,
		SchoolID:           schoolID,
		Subject:            "math",
		TextbookID:         g9TextbookID,
		ChapterID:          g9ChapterID,
		KnowledgePointName: "二次函数顶点式应用题（非精确命名兜底测试）",
		IsCorrect:          true,
		Source:             "mistake_review",
	})
	if err != nil {
		t.Fatalf("RecordKnowledgeObservation Grade 9 chapter: %v", err)
	}
	if res == nil || res.NodeID == "" {
		t.Fatalf("expected non-nil MasteryUpdateResult for Grade 9 chapter %s, got %+v", g9ChapterID, res)
	}
	if res.Attempts < 1 {
		t.Fatalf("expected attempts >= 1 after BKT update, got %+v", res)
	}

	// 2. Unmapped chapter without pre-existing knowledge_nodes row should idempotently auto-create 'kn_' || chapter_id
	tempChapterID := "ch_test_autocreate_" + auth.NewID("g9", 6)
	_, err = pool.Exec(ctx,
		`INSERT INTO textbook_chapters (id, textbook_id, parent_id, code, title_zh, title_en, node_type, sort_order)
		 VALUES ($1, $2, NULL, '测试章', '测试自动补建知识点', 'Auto-created KP Test', 'unit', 999)`,
		tempChapterID, g9TextbookID,
	)
	if err != nil {
		t.Fatalf("insert temp chapter: %v", err)
	}
	expectedAutoNodeID := "kn_" + tempChapterID
	defer func() {
		_, _ = pool.Exec(ctx, `DELETE FROM student_knowledge_mastery WHERE node_id = $1`, expectedAutoNodeID)
		_, _ = pool.Exec(ctx, `DELETE FROM knowledge_nodes WHERE id = $1`, expectedAutoNodeID)
		_, _ = pool.Exec(ctx, `DELETE FROM textbook_chapters WHERE id = $1`, tempChapterID)
	}()

	autoRes1, err := RecordKnowledgeObservation(ctx, pool, KnowledgeObservationInput{
		StudentID:          studentID,
		SchoolID:           schoolID,
		Subject:            "math",
		TextbookID:         g9TextbookID,
		ChapterID:          tempChapterID,
		KnowledgePointName: "完全未知的自定义错题标签",
		IsCorrect:          false,
		Source:             "mistake_create",
	})
	if err != nil {
		t.Fatalf("first auto-create RecordKnowledgeObservation: %v", err)
	}
	if autoRes1 == nil || autoRes1.NodeID != expectedAutoNodeID {
		t.Fatalf("expected auto-created node %s, got %+v", expectedAutoNodeID, autoRes1)
	}

	autoRes2, err := RecordKnowledgeObservation(ctx, pool, KnowledgeObservationInput{
		StudentID:          studentID,
		SchoolID:           schoolID,
		Subject:            "math",
		TextbookID:         g9TextbookID,
		ChapterID:          tempChapterID,
		KnowledgePointName: "完全未知的自定义错题标签",
		IsCorrect:          true,
		Source:             "mistake_review",
	})
	if err != nil {
		t.Fatalf("second idempotent RecordKnowledgeObservation: %v", err)
	}
	if autoRes2 == nil || autoRes2.NodeID != expectedAutoNodeID || autoRes2.Attempts != 2 {
		t.Fatalf("expected idempotent update on %s with attempts=2, got %+v", expectedAutoNodeID, autoRes2)
	}
}


