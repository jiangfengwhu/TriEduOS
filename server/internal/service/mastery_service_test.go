package service

import (
	"context"
	"encoding/json"
	"math"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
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

	// 2. Single CJK rune does not fuzzy-match in ResolveKnowledgeNodeIDWithContext
	if got, err := ResolveKnowledgeNodeIDWithContext(ctx, pool, KnowledgeNodeLookup{
		KnowledgePointName: "数",
		Subject:            "math",
	}); err != nil || got != "" {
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

func TestFoldBKTObservations_SequentialFoldingAndIdempotency(t *testing.T) {
	// Serial reference: 3 observations [true, false, true] on initial BKT state
	ref := CreateInitialBKTState()
	ref1 := UpdateBKTMastery(ref, true)
	ref2 := UpdateBKTMastery(ref1, false)
	ref3 := UpdateBKTMastery(ref2, true)

	// Pre-existing state for student 2
	existingS2 := UpdateBKTMastery(CreateInitialBKTState(), true)

	items := []preparedBatchObservation{
		{OrigIdx: 0, StudentID: "stu_1", SchoolID: "sch_1", NodeID: "kn_1", NodeName: "二次函数", DedupKey: "k1:kn_1", IsCorrect: true},
		// Intra-batch duplicate of k1:kn_1: must NOT advance BKT
		{OrigIdx: 1, StudentID: "stu_1", SchoolID: "sch_1", NodeID: "kn_1", NodeName: "二次函数", DedupKey: "k1:kn_1", IsIntraBatchDup: true, IsCorrect: true},
		{OrigIdx: 2, StudentID: "stu_1", SchoolID: "sch_1", NodeID: "kn_1", NodeName: "二次函数", DedupKey: "k2:kn_1", IsCorrect: false},
		// Observation without idempotency key: always effective
		{OrigIdx: 3, StudentID: "stu_1", SchoolID: "sch_1", NodeID: "kn_1", NodeName: "二次函数", DedupKey: "", IsCorrect: true},
		// Already-in-DB duplicate for stu_2 (not present in insertedDedupKeys): must NOT advance BKT
		{OrigIdx: 4, StudentID: "stu_2", SchoolID: "sch_1", NodeID: "kn_1", NodeName: "二次函数", DedupKey: "old:kn_1", IsCorrect: false},
	}

	insertedDedupKeys := map[string]struct{}{
		"k1:kn_1": {},
		"k2:kn_1": {},
	}
	stateMap := map[studentNodeKey]BKTState{
		{StudentID: "stu_2", NodeID: "kn_1"}: existingS2,
	}
	existsMap := map[studentNodeKey]bool{
		{StudentID: "stu_2", NodeID: "kn_1"}: true,
	}

	results, dirtySchool := foldBKTObservations(items, insertedDedupKeys, stateMap, existsMap, len(items))

	gotS1 := stateMap[studentNodeKey{StudentID: "stu_1", NodeID: "kn_1"}]
	if math.Abs(gotS1.PKnow-ref3.PKnow) > 1e-9 || gotS1.Attempts != 3 || gotS1.CorrectCount != 2 {
		t.Fatalf("folded state mismatch: got=%+v want=%+v", gotS1, ref3)
	}
	if results[0] == nil || results[0].NodeName != "二次函数" || results[0].Attempts != 1 {
		t.Fatalf("unexpected result[0]: %+v", results[0])
	}
	// Intra-batch dup returns snapshot at attempt 1 without advancing
	if results[1] == nil || results[1].Attempts != 1 || results[1].PKnowBefore != results[1].PKnow {
		t.Fatalf("expected intra-batch dup to return unchanged snapshot, got %+v", results[1])
	}
	if results[3] == nil || results[3].Attempts != 3 || math.Abs(results[3].PKnow-ref3.PKnow) > 1e-9 {
		t.Fatalf("expected result[3] to reflect 3rd transition, got %+v", results[3])
	}
	// stu_2 duplicate must not be marked dirty and must return existing snapshot
	if _, dirty := dirtySchool[studentNodeKey{StudentID: "stu_2", NodeID: "kn_1"}]; dirty {
		t.Fatalf("expected duplicate-only stu_2 not to be marked dirty")
	}
	if results[4] == nil || results[4].Attempts != existingS2.Attempts || results[4].PKnow != existingS2.PKnow {
		t.Fatalf("expected stu_2 duplicate to return existing snapshot, got %+v", results[4])
	}
}

func TestBuildFuzzyCandidateSubjectScope(t *testing.T) {
	scoped, lowerSubj, _, allCanonical := buildFuzzyCandidateSubjectScope([]string{"初中数学", "物理", "math"})
	if !scoped || !allCanonical {
		t.Fatalf("expected scoped=true, allCanonical=true; got scoped=%v allCanonical=%v", scoped, allCanonical)
	}
	joined := strings.Join(lowerSubj, ",")
	if !strings.Contains(joined, "math") || !strings.Contains(joined, "physics") {
		t.Fatalf("expected math and physics in lowerSubjects, got %v", lowerSubj)
	}

	// Empty hint disables narrowing so unscoped lookups can still match
	scoped2, _, _, _ := buildFuzzyCandidateSubjectScope([]string{"数学", ""})
	if scoped2 {
		t.Fatalf("expected empty subject hint in batch to disable narrowing")
	}

	// Non-canonical custom subject still narrows but sets allCanonical=false
	scoped3, _, rawSubj, allCanon3 := buildFuzzyCandidateSubjectScope([]string{"信息技术"})
	if !scoped3 || allCanon3 || len(rawSubj) != 1 || rawSubj[0] != "信息技术" {
		t.Fatalf("unexpected custom subject scope: scoped=%v allCanon=%v raw=%v", scoped3, allCanon3, rawSubj)
	}
}

func TestBuildReleasedGradeBKTObservations(t *testing.T) {
	ch := "ch_demo_1"
	tb := "tb_demo_1"
	teacher := &auth.AuthUser{ID: "tch_1", SchoolID: "sch_teacher"}
	items := []releasedSubmissionSideEffect{
		{
			SubmissionID:     "sub_1",
			StudentID:        "stu_1",
			StudentSchoolID:  "sch_1",
			TitleZh:          "作业一",
			CourseSubject:    "数学",
			KnowledgePtsJSON: `["一元二次方程","二次函数"]`,
			TextbookID:       &tb,
			ChapterID:        &ch,
			MaxScore:         100,
			RevisionCount:    0,
			Score:            85,
		},
		{
			SubmissionID:     "sub_2",
			StudentID:        "stu_2",
			StudentSchoolID:  "",
			TitleZh:          "力学综合",
			CourseSubject:    "物理",
			KnowledgePtsJSON: `[]`,
			MaxScore:         100,
			RevisionCount:    1,
			Score:            60,
		},
		{
			SubmissionID:     "sub_3",
			StudentID:        "stu_3",
			StudentSchoolID:  "sch_1",
			TitleZh:          "",
			CourseSubject:    "化学",
			KnowledgePtsJSON: `[]`,
			ChapterID:        &ch,
			MaxScore:         100,
			RevisionCount:    0,
			Score:            70,
		},
		{
			// Invalid MaxScore -> skipped
			SubmissionID: "sub_skip",
			StudentID:    "stu_4",
			MaxScore:     0,
		},
	}

	obs := buildReleasedGradeBKTObservations(teacher, items)
	if len(obs) != 4 {
		t.Fatalf("expected 4 aggregated observations across class, got %d: %+v", len(obs), obs)
	}
	if obs[0].StudentID != "stu_1" || obs[0].KnowledgePointName != "一元二次方程" || !obs[0].IsCorrect || obs[0].IdempotencyKey != "teacher_grade:sub_1:rev0" {
		t.Fatalf("unexpected obs[0]: %+v", obs[0])
	}
	if obs[1].StudentID != "stu_1" || obs[1].KnowledgePointName != "二次函数" || !obs[1].IsCorrect {
		t.Fatalf("unexpected obs[1]: %+v", obs[1])
	}
	if obs[2].StudentID != "stu_2" || obs[2].SchoolID != "sch_teacher" || obs[2].KnowledgePointName != "力学综合" || obs[2].IsCorrect || obs[2].IdempotencyKey != "teacher_grade:sub_2:rev1" {
		t.Fatalf("unexpected obs[2]: %+v", obs[2])
	}
	if obs[3].StudentID != "stu_3" || obs[3].ChapterID != ch || !obs[3].IsCorrect {
		t.Fatalf("unexpected obs[3]: %+v", obs[3])
	}
}

func TestBatchBKTWritebackAndIndexes_PG16(t *testing.T) {
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("TEST_DATABASE_URL not set; skipping PostgreSQL 16 batch BKT & index test")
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

	// 1. Verify 0060 indexes exist and are used by PostgreSQL planner (EXPLAIN)
	for _, idxName := range []string{
		"idx_knowledge_nodes_name_zh",
		"idx_knowledge_nodes_lower_name_en",
		"idx_knowledge_nodes_chapter_id",
	} {
		var exists bool
		if err := pool.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM pg_indexes WHERE indexname = $1)`, idxName).Scan(&exists); err != nil || !exists {
			t.Fatalf("expected index %s to exist (exists=%v, err=%v)", idxName, exists, err)
		}
	}

	explainChecks := []struct {
		name          string
		query         string
		arg           string
		expectedIndex string
	}{
		{
			name:          "name_zh exact match",
			query:         `EXPLAIN SELECT id, name_zh FROM knowledge_nodes WHERE name_zh = $1`,
			arg:           "一元一次方程",
			expectedIndex: "idx_knowledge_nodes_name_zh",
		},
		{
			name:          "LOWER(name_en) exact match",
			query:         `EXPLAIN SELECT id, name_zh FROM knowledge_nodes WHERE LOWER(name_en) = LOWER($1)`,
			arg:           "Linear Equations",
			expectedIndex: "idx_knowledge_nodes_lower_name_en",
		},
		{
			name:          "chapter_id fallback",
			query:         `EXPLAIN SELECT id, name_zh FROM knowledge_nodes WHERE chapter_id = $1`,
			arg:           "ch_pep_g9_m1_u22",
			expectedIndex: "idx_knowledge_nodes_chapter_id",
		},
	}
	for _, ec := range explainChecks {
		err := repository.WithTx(ctx, pool, func(tx pgx.Tx) error {
			if _, err := tx.Exec(ctx, `SET LOCAL enable_seqscan = off`); err != nil {
				return err
			}
			rows, err := tx.Query(ctx, ec.query, ec.arg)
			if err != nil {
				return err
			}
			defer rows.Close()
			var planLines []string
			for rows.Next() {
				var line string
				if rows.Scan(&line) == nil {
					planLines = append(planLines, line)
				}
			}
			plan := strings.Join(planLines, "\n")
			if !strings.Contains(plan, ec.expectedIndex) {
				t.Fatalf("EXPLAIN for %s did not use %s:\n%s", ec.name, ec.expectedIndex, plan)
			}
			return nil
		})
		if err != nil {
			t.Fatalf("EXPLAIN check %s failed: %v", ec.name, err)
		}
	}

	// 2. Prepare isolated test nodes (math & physics with distinct fuzzy labels) and students
	var schoolID, teacherID, classID, courseID string
	if err := pool.QueryRow(ctx, `SELECT id, school_id FROM users WHERE role = 'teacher' LIMIT 1`).Scan(&teacherID, &schoolID); err != nil {
		t.Fatalf("load teacher: %v", err)
	}
	if err := pool.QueryRow(ctx, `SELECT id FROM grades_classes WHERE school_id = $1 LIMIT 1`, schoolID).Scan(&classID); err != nil {
		t.Fatalf("load class: %v", err)
	}
	if err := pool.QueryRow(ctx, `SELECT id FROM subjects_courses WHERE school_id = $1 LIMIT 1`, schoolID).Scan(&courseID); err != nil {
		t.Fatalf("load course: %v", err)
	}

	sRows, err := pool.Query(ctx, `SELECT id FROM users WHERE role = 'student' AND school_id = $1 ORDER BY id ASC LIMIT 2`, schoolID)
	if err != nil {
		t.Fatalf("load students: %v", err)
	}
	var studentIDs []string
	for sRows.Next() {
		var sid string
		if sRows.Scan(&sid) == nil {
			studentIDs = append(studentIDs, sid)
		}
	}
	sRows.Close()
	if len(studentIDs) < 1 {
		t.Fatalf("expected at least 1 seeded student")
	}
	stu1 := studentIDs[0]

	suffix := auth.NewID("bt", 6)
	mathNodeID := "kn_test_batch_math_" + suffix
	phyNodeID := "kn_test_batch_phy_" + suffix
	mathNodeName := "批量测试二次函数_" + suffix
	phyNodeName := "批量测试牛顿定律_" + suffix

	_, err = pool.Exec(ctx,
		`INSERT INTO knowledge_nodes (id, subject_code, subject_zh, subject_en, name_zh, name_en, stage, grade_level, difficulty, description)
		 VALUES
		   ($1, 'math', '数学', 'Mathematics', $2, 'Batch Test Quadratic_' || $5, 'middle', 9, 'medium', 'test'),
		   ($3, 'physics', '物理', 'Physics', $4, 'Batch Test Newton_' || $5, 'middle', 9, 'medium', 'test')`,
		mathNodeID, mathNodeName, phyNodeID, phyNodeName, suffix,
	)
	if err != nil {
		t.Fatalf("insert test knowledge_nodes: %v", err)
	}
	defer func() {
		_, _ = pool.Exec(ctx, `DELETE FROM bkt_observation_idempotency WHERE node_id IN ($1, $2)`, mathNodeID, phyNodeID)
		_, _ = pool.Exec(ctx, `DELETE FROM student_knowledge_mastery WHERE node_id IN ($1, $2)`, mathNodeID, phyNodeID)
		_, _ = pool.Exec(ctx, `DELETE FROM knowledge_nodes WHERE id IN ($1, $2)`, mathNodeID, phyNodeID)
	}()

	// 3. Batch writeback: same (student, node) 3 non-dup observations [true, false, true] + 1 intra-batch dup + 1 fuzzy physics match
	batchKeyPrefix := "batch_test_" + suffix
	obs := []KnowledgeObservationInput{
		{StudentID: stu1, SchoolID: schoolID, KnowledgePointName: mathNodeName, Subject: "数学", IdempotencyKey: batchKeyPrefix + "_1", Source: "quiz_auto_grade", IsCorrect: true},
		// Intra-batch duplicate of _1 -> must be ignored
		{StudentID: stu1, SchoolID: schoolID, KnowledgePointName: mathNodeName, Subject: "数学", IdempotencyKey: batchKeyPrefix + "_1", Source: "quiz_auto_grade", IsCorrect: true},
		{StudentID: stu1, SchoolID: schoolID, KnowledgePointName: mathNodeName, Subject: "数学", IdempotencyKey: batchKeyPrefix + "_2", Source: "quiz_auto_grade", IsCorrect: false},
		{StudentID: stu1, SchoolID: schoolID, NodeID: mathNodeID, IdempotencyKey: batchKeyPrefix + "_3", Source: "quiz_auto_grade", IsCorrect: true},
		// Subject-scoped fuzzy match: strip suffix punctuation/whitespace -> matches phyNodeName in physics
		{StudentID: stu1, SchoolID: schoolID, KnowledgePointName: "批量测试牛顿定律 " + suffix, Subject: "物理", IdempotencyKey: batchKeyPrefix + "_phy", Source: "quiz_auto_grade", IsCorrect: true},
		// Cross-subject mismatch: physics label with math subject hint -> must NOT match phyNodeID
		{StudentID: stu1, SchoolID: schoolID, KnowledgePointName: phyNodeName, Subject: "math", IdempotencyKey: batchKeyPrefix + "_mismatch", Source: "quiz_auto_grade", IsCorrect: true},
	}

	results, err := RecordKnowledgeObservationsBatch(ctx, pool, obs)
	if err != nil {
		t.Fatalf("RecordKnowledgeObservationsBatch: %v", err)
	}
	if len(results) != len(obs) {
		t.Fatalf("expected %d results, got %d", len(obs), len(results))
	}
	if results[0] == nil || results[0].NodeID != mathNodeID || results[0].NodeName != mathNodeName {
		t.Fatalf("expected result[0] resolved with NodeName=%q, got %+v", mathNodeName, results[0])
	}
	if results[4] == nil || results[4].NodeID != phyNodeID || results[4].NodeName != phyNodeName {
		t.Fatalf("expected subject-scoped fuzzy match to resolve %s, got %+v", phyNodeID, results[4])
	}
	if results[5] != nil {
		t.Fatalf("expected cross-subject lookup not to match, got %+v", results[5])
	}

	// Compare DB state for (stu1, mathNodeID) against 3 serial UpdateBKTMastery transitions [true, false, true]
	expectedMath := UpdateBKTMastery(UpdateBKTMastery(UpdateBKTMastery(CreateInitialBKTState(), true), false), true)
	var dbPKnow float64
	var dbAttempts, dbCorrect int
	if err := pool.QueryRow(ctx,
		`SELECT p_know, attempts, correct_count FROM student_knowledge_mastery WHERE student_user_id = $1 AND node_id = $2`,
		stu1, mathNodeID,
	).Scan(&dbPKnow, &dbAttempts, &dbCorrect); err != nil {
		t.Fatalf("query math mastery: %v", err)
	}
	if math.Abs(dbPKnow-expectedMath.PKnow) > 1e-9 || dbAttempts != 3 || dbCorrect != 2 {
		t.Fatalf("DB math mastery mismatch: got (p=%.5f, att=%d, cor=%d), want (p=%.5f, att=%d, cor=%d)",
			dbPKnow, dbAttempts, dbCorrect, expectedMath.PKnow, expectedMath.Attempts, expectedMath.CorrectCount)
	}

	// 4. Cross-call idempotency: re-running same keys must NOT increment attempts
	replayRes, err := RecordKnowledgeObservationsBatch(ctx, pool, obs[:4])
	if err != nil {
		t.Fatalf("replay RecordKnowledgeObservationsBatch: %v", err)
	}
	var afterReplayAttempts int
	_ = pool.QueryRow(ctx,
		`SELECT attempts FROM student_knowledge_mastery WHERE student_user_id = $1 AND node_id = $2`,
		stu1, mathNodeID,
	).Scan(&afterReplayAttempts)
	if afterReplayAttempts != 3 {
		t.Fatalf("expected replay to keep attempts=3, got %d", afterReplayAttempts)
	}
	if replayRes[0] == nil || replayRes[0].Attempts != 3 {
		t.Fatalf("expected replay snapshot attempts=3, got %+v", replayRes[0])
	}

	// 5. Chunked batch writeback (chunkSize=2 across 3 observations)
	chunkObs := []KnowledgeObservationInput{
		{StudentID: stu1, SchoolID: schoolID, NodeID: phyNodeID, IdempotencyKey: batchKeyPrefix + "_c1", Source: "mistake_review", IsCorrect: true},
		{StudentID: stu1, SchoolID: schoolID, NodeID: phyNodeID, IdempotencyKey: batchKeyPrefix + "_c2", Source: "mistake_review", IsCorrect: false},
		{StudentID: stu1, SchoolID: schoolID, NodeID: phyNodeID, IdempotencyKey: batchKeyPrefix + "_c3", Source: "mistake_review", IsCorrect: true},
	}
	if _, err := recordKnowledgeObservationsBatchWithChunkSize(ctx, pool, chunkObs, 2); err != nil {
		t.Fatalf("chunked batch writeback failed: %v", err)
	}
	var phyAttempts int
	_ = pool.QueryRow(ctx,
		`SELECT attempts FROM student_knowledge_mastery WHERE student_user_id = $1 AND node_id = $2`,
		stu1, phyNodeID,
	).Scan(&phyAttempts)
	// 1 from earlier fuzzy match + 3 from chunked batch = 4
	if phyAttempts != 4 {
		t.Fatalf("expected phyAttempts=4 after chunked batch, got %d", phyAttempts)
	}

	// 6. Class-wide batch grade release side effects aggregation (dispatchReleasedGradeSideEffects)
	asgSvc := NewAssignmentService(repository.NewAssignmentRepository(pool), repository.NewClassRepository(pool), repository.NewCommunicationRepository(pool), nil)
	teacher := &auth.AuthUser{ID: teacherID, SchoolID: schoolID, Role: "teacher"}
	kpsJSON, _ := json.Marshal([]string{mathNodeName, phyNodeName})
	relItems := make([]releasedSubmissionSideEffect, 0, len(studentIDs))
	for i, sid := range studentIDs {
		relItems = append(relItems, releasedSubmissionSideEffect{
			SubmissionID:     "sub_rel_" + suffix + "_" + string(rune('a'+i)),
			AssignmentID:     "asg_rel_" + suffix,
			StudentID:        sid,
			StudentSchoolID:  schoolID,
			ClassID:          classID,
			CourseID:         courseID,
			TitleZh:          "批量放分测试作业",
			CourseSubject:    "",
			KnowledgePtsJSON: string(kpsJSON),
			MaxScore:         100,
			RevisionCount:    0,
			Score:            90,
		})
	}
	defer func() {
		_, _ = pool.Exec(ctx, `DELETE FROM bkt_observation_idempotency WHERE idempotency_key LIKE $1`, "teacher_grade:sub_rel_"+suffix+"%")
		_, _ = pool.Exec(ctx, `DELETE FROM notifications WHERE target_entity_id LIKE $1`, "sub_rel_"+suffix+"%")
	}()

	asgSvc.dispatchReleasedGradeSideEffects(ctx, teacher, relItems)
	// Re-dispatching the same release items must be idempotent
	asgSvc.dispatchReleasedGradeSideEffects(ctx, teacher, relItems)

	var afterRelMathAttempts int
	_ = pool.QueryRow(ctx,
		`SELECT attempts FROM student_knowledge_mastery WHERE student_user_id = $1 AND node_id = $2`,
		stu1, mathNodeID,
	).Scan(&afterRelMathAttempts)
	if afterRelMathAttempts != 4 {
		t.Fatalf("expected dispatchReleasedGradeSideEffects to increment stu1 math attempts once (3 -> 4), got %d", afterRelMathAttempts)
	}
}


