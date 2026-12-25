package router

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
)

type sqlCaptureTracer struct {
	mu      sync.Mutex
	queries []string
}

func (tr *sqlCaptureTracer) TraceQueryStart(ctx context.Context, _ *pgx.Conn, data pgx.TraceQueryStartData) context.Context {
	tr.mu.Lock()
	tr.queries = append(tr.queries, data.SQL)
	tr.mu.Unlock()
	return ctx
}

func (tr *sqlCaptureTracer) TraceQueryEnd(_ context.Context, _ *pgx.Conn, _ pgx.TraceQueryEndData) {}

func (tr *sqlCaptureTracer) Snapshot() []string {
	tr.mu.Lock()
	defer tr.mu.Unlock()
	out := make([]string, len(tr.queries))
	copy(out, tr.queries)
	return out
}

func (tr *sqlCaptureTracer) Reset() {
	tr.mu.Lock()
	tr.queries = nil
	tr.mu.Unlock()
}

func TestListClassAssignments_CountsTextbookChapterAndRoleFiltering(t *testing.T) {
	env := setupPhase2AEnv(t)
	ctx := context.Background()

	teacherTok, _ := env.loginDemo(t, "teacher@triedu.cn", "TriEdu2026!")
	studentTok, _ := env.loginDemo(t, "student@triedu.cn", "TriEdu2026!")

	// Pick a seeded textbook & chapter so LEFT JOIN resolves non-null titles
	var tbID, tbTitleZh, tbTitleEn, chID, chTitleZh, chTitleEn string
	err := env.pool.QueryRow(ctx, `
		SELECT tb.id, tb.title_zh, tb.title_en, tc.id, tc.title_zh, tc.title_en
		FROM textbooks tb
		JOIN textbook_chapters tc ON tc.textbook_id = tb.id
		LIMIT 1
	`).Scan(&tbID, &tbTitleZh, &tbTitleEn, &chID, &chTitleZh, &chTitleEn)
	if err != nil {
		t.Fatalf("fetch seeded textbook & chapter: %v", err)
	}

	// Create 3 extra students enrolled in cls_mid_8a (on top of seeded students)
	extraStudents := []string{"stu_cnt_1", "stu_cnt_2", "stu_cnt_3", "stu_cnt_4"}
	for _, sid := range extraStudents {
		if _, err := env.pool.Exec(ctx, `
			INSERT INTO users (id, school_id, email, role, display_name, display_name_en)
			VALUES ($1, 'sch_triedu_01', $2, 'student', $3, $3)
			ON CONFLICT DO NOTHING
		`, sid, sid+"@triedu.cn", "学生"+sid); err != nil {
			t.Fatalf("insert student %s: %v", sid, err)
		}
		if _, err := env.pool.Exec(ctx, `
			INSERT INTO class_enrollments (id, class_id, student_user_id)
			VALUES ($1, 'cls_mid_8a', $2)
			ON CONFLICT DO NOTHING
		`, "enr_"+sid, sid); err != nil {
			t.Fatalf("enroll student %s: %v", sid, err)
		}
	}

	var expectedTotalStudents int
	if err := env.pool.QueryRow(ctx, `SELECT COUNT(DISTINCT student_user_id) FROM class_enrollments WHERE class_id = 'cls_mid_8a'`).Scan(&expectedTotalStudents); err != nil {
		t.Fatalf("count enrolled students: %v", err)
	}
	if expectedTotalStudents < 5 {
		t.Fatalf("expected at least 5 enrolled students in cls_mid_8a, got %d", expectedTotalStudents)
	}

	questionsJSON := `[{"id":"q1","prompt":"2+2=?","points":10,"type":"multiple-choice","options":["A. 3","B. 4"],"answerKey":"B"}]`

	// Seed 4 test assignments in cls_mid_8a:
	// 1. asg_cnt_mixed: linked textbook+chapter, mixed submission statuses (submitted, graded, late, pending, returned -> 3 counted)
	// 2. asg_cnt_zero: unlinked textbook+chapter (NULL), 0 submissions -> submittedCount=0, totalStudents=expectedTotalStudents
	// 3. asg_cnt_draft: draft -> visible to teacher, hidden from student
	// 4. asg_cnt_sched: future publish_at -> visible to teacher, hidden from student
	_, err = env.pool.Exec(ctx, `
		INSERT INTO assignments (
			id, course_id, class_id, teacher_user_id, title_zh, title_en,
			due_at, publish_at, max_score, status, assignment_type, questions_json, textbook_id, chapter_id
		) VALUES
		('asg_cnt_mixed', 'crs_math_8a', 'cls_mid_8a', 'usr_teacher_01', '混合提交作业', 'Mixed Submissions',
		 NOW() + INTERVAL '3 days', NULL, 100, 'published', 'quiz', $1, $2, $3),
		('asg_cnt_zero', 'crs_math_8a', 'cls_mid_8a', 'usr_teacher_01', '零提交作业', 'Zero Submissions',
		 NOW() + INTERVAL '4 days', NULL, 100, 'published', 'quiz', $1, NULL, NULL),
		('asg_cnt_draft', 'crs_math_8a', 'cls_mid_8a', 'usr_teacher_01', '草稿作业', 'Draft Assignment',
		 NOW() + INTERVAL '5 days', NULL, 100, 'draft', 'homework', $1, NULL, NULL),
		('asg_cnt_sched', 'crs_math_8a', 'cls_mid_8a', 'usr_teacher_01', '定时发布作业', 'Scheduled Assignment',
		 NOW() + INTERVAL '6 days', NOW() + INTERVAL '2 days', 100, 'published', 'homework', $1, NULL, NULL)
	`, questionsJSON, tbID, chID)
	if err != nil {
		t.Fatalf("insert test assignments: %v", err)
	}

	// Insert mixed-status submissions for asg_cnt_mixed:
	// usr_student_01 -> graded (counted, also allows answerKey for student)
	// stu_cnt_1 -> submitted (counted)
	// stu_cnt_2 -> late (counted)
	// stu_cnt_3 -> pending (NOT counted)
	// stu_cnt_4 -> returned (NOT counted)
	_, err = env.pool.Exec(ctx, `
		INSERT INTO submissions (id, assignment_id, student_user_id, content, status, score) VALUES
		('sub_cnt_1', 'asg_cnt_mixed', 'usr_student_01', 'ans', 'graded', 95),
		('sub_cnt_2', 'asg_cnt_mixed', 'stu_cnt_1', 'ans', 'submitted', NULL),
		('sub_cnt_3', 'asg_cnt_mixed', 'stu_cnt_2', 'ans', 'late', NULL),
		('sub_cnt_4', 'asg_cnt_mixed', 'stu_cnt_3', '', 'pending', NULL),
		('sub_cnt_5', 'asg_cnt_mixed', 'stu_cnt_4', 'ans', 'returned', NULL)
	`)
	if err != nil {
		t.Fatalf("insert mixed submissions: %v", err)
	}

	// Create an empty class (0 students, 0 submissions) to verify 0/0 integer response
	_, err = env.pool.Exec(ctx, `
		INSERT INTO grades_classes (id, school_id, stage, grade_level, class_name, class_name_en, subject, academic_year, homeroom_teacher_id)
		VALUES ('cls_empty_cnt', 'sch_triedu_01', 'middle', 8, '空测试班', 'Empty Class', 'math', '2025-2026', 'usr_teacher_01')
	`)
	if err != nil {
		t.Fatalf("insert empty class: %v", err)
	}
	_, err = env.pool.Exec(ctx, `
		INSERT INTO subjects_courses (id, school_id, class_id, teacher_user_id, name_zh, name_en, code, stage)
		VALUES ('crs_empty_cnt', 'sch_triedu_01', 'cls_empty_cnt', 'usr_teacher_01', '空班数学', 'Empty Math', 'MATH-E', 'middle')
	`)
	if err != nil {
		t.Fatalf("insert empty course: %v", err)
	}
	_, err = env.pool.Exec(ctx, `
		INSERT INTO assignments (id, course_id, class_id, teacher_user_id, title_zh, title_en, due_at, max_score, status)
		VALUES ('asg_empty_cnt', 'crs_empty_cnt', 'cls_empty_cnt', 'usr_teacher_01', '空班作业', 'Empty Class Homework', NOW() + INTERVAL '2 days', 100, 'published')
	`)
	if err != nil {
		t.Fatalf("insert empty class assignment: %v", err)
	}

	// 1. Teacher view of cls_mid_8a
	res := env.doJSON(http.MethodGet, "/api/classes/cls_mid_8a/assignments", nil, teacherTok)
	if res.Code != http.StatusOK {
		t.Fatalf("teacher list class assignments failed (%d): %s", res.Code, res.Body.String())
	}
	body := decodeBody(t, res.Body.Bytes())
	asgs, ok := body["assignments"].([]any)
	if !ok {
		t.Fatalf("expected assignments array, got %T", body["assignments"])
	}
	byID := make(map[string]map[string]any, len(asgs))
	for _, raw := range asgs {
		m := raw.(map[string]any)
		byID[m["id"].(string)] = m
	}

	// Verify mixed submission counts & textbook/chapter titles
	mixed, ok := byID["asg_cnt_mixed"]
	if !ok {
		t.Fatalf("missing asg_cnt_mixed in teacher response")
	}
	if int(mixed["submittedCount"].(float64)) != 3 {
		t.Errorf("asg_cnt_mixed submittedCount = %v, want 3 (submitted+graded+late only)", mixed["submittedCount"])
	}
	if int(mixed["totalStudents"].(float64)) != expectedTotalStudents {
		t.Errorf("asg_cnt_mixed totalStudents = %v, want %d", mixed["totalStudents"], expectedTotalStudents)
	}
	if mixed["textbookTitle"] != tbTitleZh || mixed["textbookTitleEn"] != tbTitleEn {
		t.Errorf("asg_cnt_mixed textbookTitle=(%v, %v), want (%q, %q)", mixed["textbookTitle"], mixed["textbookTitleEn"], tbTitleZh, tbTitleEn)
	}
	if mixed["chapterTitle"] != chTitleZh || mixed["chapterTitleEn"] != chTitleEn {
		t.Errorf("asg_cnt_mixed chapterTitle=(%v, %v), want (%q, %q)", mixed["chapterTitle"], mixed["chapterTitleEn"], chTitleZh, chTitleEn)
	}
	if mixed["courseNameZh"] == nil || mixed["courseNameZh"] == "" {
		t.Errorf("expected non-empty courseNameZh on asg_cnt_mixed, got %v", mixed["courseNameZh"])
	}
	if mixed["courseNameEn"] == nil || mixed["courseNameEn"] == "" {
		t.Errorf("expected non-empty courseNameEn on asg_cnt_mixed, got %v", mixed["courseNameEn"])
	}

	// Verify zero-submission & null textbook/chapter LEFT JOIN
	zeroAsg, ok := byID["asg_cnt_zero"]
	if !ok {
		t.Fatalf("missing asg_cnt_zero in teacher response")
	}
	if int(zeroAsg["submittedCount"].(float64)) != 0 {
		t.Errorf("asg_cnt_zero submittedCount = %v, want 0", zeroAsg["submittedCount"])
	}
	if int(zeroAsg["totalStudents"].(float64)) != expectedTotalStudents {
		t.Errorf("asg_cnt_zero totalStudents = %v, want %d", zeroAsg["totalStudents"], expectedTotalStudents)
	}
	for _, nullKey := range []string{"textbookTitle", "textbookTitleEn", "chapterTitle", "chapterTitleEn"} {
		if val, exists := zeroAsg[nullKey]; !exists || val != nil {
			t.Errorf("expected asg_cnt_zero[%q] to be present and null, got exists=%v val=%v", nullKey, exists, val)
		}
	}

	// Draft and scheduled assignments should be visible to teacher
	if _, ok := byID["asg_cnt_draft"]; !ok {
		t.Errorf("expected draft assignment to be visible to teacher")
	}
	if _, ok := byID["asg_cnt_sched"]; !ok {
		t.Errorf("expected scheduled assignment to be visible to teacher")
	}

	// 2. Empty class -> 0/0 integer response (never null)
	emptyRes := env.doJSON(http.MethodGet, "/api/classes/cls_empty_cnt/assignments", nil, teacherTok)
	if emptyRes.Code != http.StatusOK {
		t.Fatalf("empty class assignments failed (%d): %s", emptyRes.Code, emptyRes.Body.String())
	}
	emptyAsgs := decodeBody(t, emptyRes.Body.Bytes())["assignments"].([]any)
	if len(emptyAsgs) != 1 {
		t.Fatalf("expected 1 assignment in empty class, got %d", len(emptyAsgs))
	}
	em := emptyAsgs[0].(map[string]any)
	if _, ok := em["submittedCount"].(float64); !ok || int(em["submittedCount"].(float64)) != 0 {
		t.Errorf("empty class submittedCount = %T(%v), want int 0", em["submittedCount"], em["submittedCount"])
	}
	if _, ok := em["totalStudents"].(float64); !ok || int(em["totalStudents"].(float64)) != 0 {
		t.Errorf("empty class totalStudents = %T(%v), want int 0", em["totalStudents"], em["totalStudents"])
	}

	// 3. Student view: draft & future publish_at filtered out, answerKey stripped on ungraded, kept on graded
	stuRes := env.doJSON(http.MethodGet, "/api/classes/cls_mid_8a/assignments", nil, studentTok)
	if stuRes.Code != http.StatusOK {
		t.Fatalf("student list class assignments failed (%d): %s", stuRes.Code, stuRes.Body.String())
	}
	stuAsgs := decodeBody(t, stuRes.Body.Bytes())["assignments"].([]any)
	stuByID := make(map[string]map[string]any, len(stuAsgs))
	for _, raw := range stuAsgs {
		m := raw.(map[string]any)
		stuByID[m["id"].(string)] = m
	}
	if _, ok := stuByID["asg_cnt_draft"]; ok {
		t.Errorf("draft assignment leaked to student")
	}
	if _, ok := stuByID["asg_cnt_sched"]; ok {
		t.Errorf("future scheduled assignment leaked to student")
	}
	// asg_cnt_zero is ungraded for usr_student_01 -> answerKey must be stripped
	stuZeroQs := stuByID["asg_cnt_zero"]["questions"].([]any)
	q0 := stuZeroQs[0].(map[string]any)
	if ak, _ := q0["answerKey"].(string); ak != "" {
		t.Errorf("expected answerKey stripped on ungraded assignment for student, got %q", ak)
	}
	// asg_cnt_mixed is graded for usr_student_01 -> answerKey retained
	stuMixedQs := stuByID["asg_cnt_mixed"]["questions"].([]any)
	q1 := stuMixedQs[0].(map[string]any)
	if ak, _ := q1["answerKey"].(string); ak != "B" {
		t.Errorf("expected answerKey='B' on graded assignment for student, got %q", ak)
	}
}

func TestHubProgressConcurrencyAndKnowledgeGraphPushdown(t *testing.T) {
	env := setupPhase2AEnv(t)
	ctx := context.Background()

	// Build a traced pool against the same isolated schema to inspect executed SQL queries
	tracedCfg := env.pool.Config().Copy()
	tracer := &sqlCaptureTracer{}
	tracedCfg.ConnConfig.Tracer = tracer
	tracedCfg.MaxConns = 6
	tracedPool, err := pgxpool.NewWithConfig(ctx, tracedCfg)
	if err != nil {
		t.Fatalf("open traced pool: %v", err)
	}
	defer tracedPool.Close()

	authRepo := repository.NewAuthRepository(tracedPool)
	classRepo := repository.NewClassRepository(tracedPool)
	asgRepo := repository.NewAssignmentRepository(tracedPool)
	commRepo := repository.NewCommunicationRepository(tracedPool)
	tbRepo := repository.NewTextbookRepository(tracedPool)

	asgSvc := service.NewAssignmentService(asgRepo, classRepo, commRepo, nil)
	commSvc := service.NewCommunicationService(commRepo, classRepo, authRepo)

	teacher := &auth.AuthUser{ID: "usr_teacher_01", Role: "teacher", SchoolID: "sch_triedu_01", DisplayName: "张老师"}
	parent := &auth.AuthUser{ID: "usr_parent_01", Role: "parent", SchoolID: "sch_triedu_01", DisplayName: "王家长"}

	// 1. GetClassGradebook (errgroup parallel execution)
	gb, err := asgSvc.GetClassGradebook(ctx, teacher, "cls_mid_8a")
	if err != nil {
		t.Fatalf("GetClassGradebook failed: %v", err)
	}
	if gb["classId"] != "cls_mid_8a" {
		t.Errorf("gradebook classId = %v, want cls_mid_8a", gb["classId"])
	}
	if gb["students"] == nil || gb["assignments"] == nil {
		t.Errorf("expected non-nil students and assignments in gradebook")
	}

	// 2. GetChildHub: verify single parent_student_links query (eliminated duplicate) + valid payload
	tracer.Reset()
	hub, err := commSvc.GetChildHub(ctx, parent, "usr_student_01")
	if err != nil {
		t.Fatalf("GetChildHub failed: %v", err)
	}
	if hub["child"] == nil || hub["attendanceSummary"] == nil || hub["assignments"] == nil || hub["mistakesSummary"] == nil {
		t.Fatalf("GetChildHub missing expected sections: %+v", hub)
	}
	pslCount := 0
	for _, q := range tracer.Snapshot() {
		if strings.Contains(strings.ToLower(q), "parent_student_links") {
			pslCount++
		}
	}
	if pslCount != 1 {
		t.Errorf("expected exactly 1 parent_student_links query in GetChildHub, got %d", pslCount)
	}

	// GetChildHub: unlinked student -> 403 FORBIDDEN
	_, err = commSvc.GetChildHub(ctx, parent, "usr_student_unlinked_999")
	var apiErr *apierror.AppError
	if err == nil || !isAPIStatus(err, http.StatusForbidden, &apiErr) {
		t.Errorf("expected 403 FORBIDDEN for unlinked student in GetChildHub, got %v", err)
	}

	// GetChildHub: non-parent role -> 403 FORBIDDEN
	_, err = commSvc.GetChildHub(ctx, teacher, "usr_student_01")
	if err == nil || !isAPIStatus(err, http.StatusForbidden, &apiErr) {
		t.Errorf("expected 403 FORBIDDEN for non-parent role in GetChildHub, got %v", err)
	}

	// GetChildHub: student with NO enrolled classes still succeeds cleanly
	_, err = tracedPool.Exec(ctx, `
		INSERT INTO users (id, school_id, email, role, display_name, display_name_en)
		VALUES ('stu_noclass_01', 'sch_triedu_01', 'noclass@triedu.cn', 'student', '无班学生', 'NoClass Student')
		ON CONFLICT DO NOTHING
	`)
	if err != nil {
		t.Fatalf("insert no-class student: %v", err)
	}
	_, err = tracedPool.Exec(ctx, `
		INSERT INTO parent_student_links (id, parent_user_id, student_user_id, relationship)
		VALUES ('psl_noclass_01', 'usr_parent_01', 'stu_noclass_01', 'guardian')
		ON CONFLICT DO NOTHING
	`)
	if err != nil {
		t.Fatalf("link no-class student: %v", err)
	}
	noClassHub, err := commSvc.GetChildHub(ctx, parent, "stu_noclass_01")
	if err != nil {
		t.Fatalf("GetChildHub for no-class student failed: %v", err)
	}
	if raw, _ := json.Marshal(noClassHub["enrolledClasses"]); string(raw) != "[]" {
		t.Errorf("expected empty enrolledClasses for no-class student, got %s", string(raw))
	}

	// 3. GetStudentTextbookProgress (errgroup 4-way parallel + 404 for nonexistent textbook)
	var tbID string
	if err := tracedPool.QueryRow(ctx, `SELECT id FROM textbooks LIMIT 1`).Scan(&tbID); err != nil {
		t.Fatalf("fetch seeded textbook: %v", err)
	}
	prog, err := tbRepo.GetStudentTextbookProgress(ctx, "usr_student_01", tbID)
	if err != nil {
		t.Fatalf("GetStudentTextbookProgress failed: %v", err)
	}
	if prog["textbookId"] != tbID || prog["summary"] == nil || prog["chapters"] == nil {
		t.Errorf("unexpected GetStudentTextbookProgress payload: %+v", prog)
	}
	_, err = tbRepo.GetStudentTextbookProgress(ctx, "usr_student_01", "tb_does_not_exist_999")
	if err == nil || !isAPIStatus(err, http.StatusNotFound, &apiErr) {
		t.Errorf("expected 404 NOT_FOUND for nonexistent textbook, got %v", err)
	}

	// 4. ListParentThreads & ListTeacherThreads (errgroup + school_id predicate)
	now := time.Now().UTC()
	_, err = tracedPool.Exec(ctx, `
		INSERT INTO home_school_messages (id, school_id, student_user_id, sender_user_id, recipient_user_id, subject, body, created_at)
		VALUES ('msg_perf_1', 'sch_triedu_01', 'usr_student_01', 'usr_parent_01', 'usr_teacher_01', '询问作业', '请问今天作业截止时间？', $1)
		ON CONFLICT DO NOTHING
	`, now)
	if err != nil {
		t.Fatalf("insert test home_school_message: %v", err)
	}
	pThreads, err := commRepo.ListParentThreads(ctx, "usr_parent_01", "usr_student_01")
	if err != nil {
		t.Fatalf("ListParentThreads failed: %v", err)
	}
	if pThreads.ChildID != "usr_student_01" || len(pThreads.Teachers) == 0 {
		t.Errorf("unexpected ListParentThreads result: %+v", pThreads)
	}

	tracer.Reset()
	tThreads, err := commRepo.ListTeacherThreads(ctx, teacher, "")
	if err != nil {
		t.Fatalf("ListTeacherThreads failed: %v", err)
	}
	if len(tThreads.Contacts) == 0 {
		t.Errorf("expected non-empty teacher contacts")
	}
	foundSchoolIDPredicate := false
	for _, q := range tracer.Snapshot() {
		if strings.Contains(q, "WITH ranked AS") && strings.Contains(q, "school_id = $2") {
			foundSchoolIDPredicate = true
		}
	}
	if !foundSchoolIDPredicate {
		t.Errorf("expected ListTeacherThreads latest-message CTE to filter by school_id = $2")
	}

	// Class filter that matches nothing -> empty contacts
	emptyThreads, err := commRepo.ListTeacherThreads(ctx, teacher, "cls_nonexistent_filter")
	if err != nil {
		t.Fatalf("ListTeacherThreads with unmatched filter failed: %v", err)
	}
	if len(emptyThreads.Contacts) != 0 || emptyThreads.TotalUnread != 0 {
		t.Errorf("expected empty contacts for unmatched classFilter, got %+v", emptyThreads)
	}

	// 5. ListKnowledgeNodesAndEdges: SQL pushdown when subject != "" and full mode when subject == ""
	tracer.Reset()
	mathNodes, mathEdges, err := tbRepo.ListKnowledgeNodesAndEdges(ctx, "usr_student_01", "math")
	if err != nil {
		t.Fatalf("ListKnowledgeNodesAndEdges(math) failed: %v", err)
	}
	if len(mathNodes) == 0 {
		t.Fatalf("expected seeded math knowledge nodes")
	}
	mathNodeSet := make(map[string]struct{}, len(mathNodes))
	for _, n := range mathNodes {
		mathNodeSet[n.ID] = struct{}{}
	}
	for _, e := range mathEdges {
		if _, ok := mathNodeSet[e.SourceNodeID]; !ok {
			t.Errorf("edge %s source %s not in math node set", e.ID, e.SourceNodeID)
		}
		if _, ok := mathNodeSet[e.TargetNodeID]; !ok {
			t.Errorf("edge %s target %s not in math node set", e.ID, e.TargetNodeID)
		}
	}
	foundEdgePushdown := false
	for _, q := range tracer.Snapshot() {
		if strings.Contains(q, "FROM knowledge_edges") && strings.Contains(q, "source_node_id = ANY($1)") && strings.Contains(q, "target_node_id = ANY($1)") {
			foundEdgePushdown = true
		}
	}
	if !foundEdgePushdown {
		t.Errorf("expected ListKnowledgeNodesAndEdges(subject='math') to push down WHERE source_node_id = ANY($1) AND target_node_id = ANY($1)")
	}

	// Nonexistent subject should short-circuit and not query knowledge_edges at all
	tracer.Reset()
	noneNodes, noneEdges, err := tbRepo.ListKnowledgeNodesAndEdges(ctx, "usr_student_01", "nonexistent_subject_xyz")
	if err != nil {
		t.Fatalf("ListKnowledgeNodesAndEdges(nonexistent) failed: %v", err)
	}
	if len(noneNodes) != 0 || len(noneEdges) != 0 {
		t.Errorf("expected 0 nodes and 0 edges for nonexistent subject, got %d/%d", len(noneNodes), len(noneEdges))
	}
	for _, q := range tracer.Snapshot() {
		if strings.Contains(q, "FROM knowledge_edges") {
			t.Errorf("expected short-circuit without querying knowledge_edges when subject has 0 nodes")
		}
	}

	// Unfiltered mode (subject == "")
	allNodes, allEdges, err := tbRepo.ListKnowledgeNodesAndEdges(ctx, "usr_student_01", "")
	if err != nil {
		t.Fatalf("ListKnowledgeNodesAndEdges('') failed: %v", err)
	}
	if len(allNodes) < len(mathNodes) || len(allEdges) < len(mathEdges) {
		t.Errorf("expected unfiltered nodes/edges (%d/%d) >= math nodes/edges (%d/%d)", len(allNodes), len(allEdges), len(mathNodes), len(mathEdges))
	}
}

func isAPIStatus(err error, wantStatus int, target **apierror.AppError) bool {
	if ae, ok := err.(*apierror.AppError); ok {
		if target != nil {
			*target = ae
		}
		return ae.Status == wantStatus
	}
	return false
}
