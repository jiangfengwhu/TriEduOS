package service

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/db"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

func TestGradebookSubmissionsQuery_SQLPushdownContract(t *testing.T) {
	q := gradebookSubmissionsQuery
	requiredTokens := []string{
		"has_rubric_scores",
		"knowledge_gaps",
		"pg_input_is_valid(ai_feedback_json, 'jsonb')",
		"jsonb_typeof",
	}
	for _, tok := range requiredTokens {
		if !strings.Contains(q, tok) {
			t.Fatalf("gradebookSubmissionsQuery missing expected SQL pushdown token %q", tok)
		}
	}
	// Ensure raw columns are never projected directly as standalone SELECT columns.
	if strings.Contains(q, ", rubric_scores_json,") || strings.Contains(q, ", ai_feedback_json,") {
		t.Fatalf("gradebookSubmissionsQuery must not project raw rubric_scores_json or ai_feedback_json columns")
	}
}

func TestGradebookSQLPushdown_EdgeCasesAndScalePostgresIntegration(t *testing.T) {
	testDSN := strings.TrimSpace(os.Getenv("TEST_DATABASE_URL"))
	if testDSN == "" {
		t.Skip("TEST_DATABASE_URL is not set; skipping PostgreSQL 16 gradebook SQL pushdown integration test")
	}

	ctx, cancel := context.WithTimeout(context.Background(), 120*time.Second)
	defer cancel()

	adminPool, err := db.OpenPostgres(ctx, db.PoolConfig{URL: testDSN, MaxConns: 2, MinConns: 1})
	if err != nil {
		t.Fatalf("OpenPostgres(admin) failed: %v", err)
	}
	defer adminPool.Close()

	schemaName := fmt.Sprintf("test_gb_pushdown_%d", time.Now().UTC().UnixNano())
	if _, err := adminPool.Exec(ctx, fmt.Sprintf(`CREATE SCHEMA "%s"`, schemaName)); err != nil {
		t.Fatalf("CREATE SCHEMA failed: %v", err)
	}
	t.Cleanup(func() {
		cctx, ccancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer ccancel()
		_, _ = adminPool.Exec(cctx, fmt.Sprintf(`DROP SCHEMA IF EXISTS "%s" CASCADE`, schemaName))
	})

	pool, err := db.OpenPostgres(ctx, db.PoolConfig{
		URL:        testDSN,
		MaxConns:   6,
		MinConns:   1,
		SearchPath: schemaName,
	})
	if err != nil {
		t.Fatalf("OpenPostgres(schema) failed: %v", err)
	}
	defer pool.Close()

	if _, err := db.RunMigrations(ctx, pool, filepath.Join("..", "..", "migrations")); err != nil {
		t.Fatalf("RunMigrations failed: %v", err)
	}

	schoolID := "sch_triedu_01"
	teacher := &auth.AuthUser{ID: "usr_teacher_01", SchoolID: schoolID, Role: "teacher", DisplayName: "张老师"}

	// Create an isolated test class with 45 students and 40 assignments (1,800 submissions).
	classID := "cls_gb_pushdown_01"
	if _, err := pool.Exec(ctx,
		`INSERT INTO grades_classes (id, school_id, stage, grade_level, class_name, class_name_en, academic_year, subject, homeroom_teacher_id)
		 VALUES ($1, $2, 'middle', 8, '八年级压测班', 'Grade 8 Perf', '2026-2027', '数学', $3)`,
		classID, schoolID, teacher.ID,
	); err != nil {
		t.Fatalf("seed class failed: %v", err)
	}
	if _, err := pool.Exec(ctx,
		`INSERT INTO class_teachers (id, class_id, teacher_user_id, role)
		 VALUES ('ct_gb_pd_01', $1, $2, 'homeroom') ON CONFLICT DO NOTHING`,
		classID, teacher.ID,
	); err != nil {
		t.Fatalf("seed class_teachers failed: %v", err)
	}

	var courseID string
	if err := pool.QueryRow(ctx, `SELECT id FROM subjects_courses LIMIT 1`).Scan(&courseID); err != nil {
		t.Fatalf("query course_id failed: %v", err)
	}

	const numStudents = 45
	const numAssignments = 40

	stuIDs := make([]string, numStudents)
	stuEmails := make([]string, numStudents)
	stuNamesZh := make([]string, numStudents)
	stuNamesEn := make([]string, numStudents)
	rpIDs := make([]string, numStudents)
	for i := range numStudents {
		id := fmt.Sprintf("stu_gb_pd_%02d", i)
		stuIDs[i] = id
		stuEmails[i] = fmt.Sprintf("%s@test.edu", id)
		stuNamesZh[i] = fmt.Sprintf("学生%02d", i)
		stuNamesEn[i] = fmt.Sprintf("Student %02d", i)
		rpIDs[i] = fmt.Sprintf("rp_%s", id)
	}
	if _, err := pool.Exec(ctx,
		`INSERT INTO users (id, school_id, email, display_name, display_name_en, role, status)
		 SELECT id, $5, email, nz, ne, 'student', 'active'
		 FROM UNNEST($1::text[], $2::text[], $3::text[], $4::text[]) AS t(id, email, nz, ne)`,
		stuIDs, stuEmails, stuNamesZh, stuNamesEn, schoolID,
	); err != nil {
		t.Fatalf("seed 45 students failed: %v", err)
	}
	if _, err := pool.Exec(ctx,
		`INSERT INTO role_profiles (id, user_id, role, class_id)
		 SELECT rp_id, uid, 'student', $3
		 FROM UNNEST($1::text[], $2::text[]) AS t(rp_id, uid)`,
		rpIDs, stuIDs, classID,
	); err != nil {
		t.Fatalf("seed role_profiles failed: %v", err)
	}
	if _, err := pool.Exec(ctx,
		`INSERT INTO class_enrollments (id, class_id, student_user_id)
		 SELECT 'ce_' || uid, $1, uid FROM UNNEST($2::text[]) AS t(uid)`,
		classID, stuIDs,
	); err != nil {
		t.Fatalf("seed class_enrollments failed: %v", err)
	}

	asgIDs := make([]string, numAssignments)
	asgTitlesZh := make([]string, numAssignments)
	asgTitlesEn := make([]string, numAssignments)
	for j := range numAssignments {
		asgIDs[j] = fmt.Sprintf("asg_gb_pd_%02d", j)
		asgTitlesZh[j] = fmt.Sprintf("数学作业 %02d", j)
		asgTitlesEn[j] = fmt.Sprintf("Math Homework %02d", j)
	}
	if _, err := pool.Exec(ctx,
		`INSERT INTO assignments (id, course_id, class_id, teacher_user_id, title_zh, title_en, assignment_type, max_score, due_at, status, publish_at)
		 SELECT id, $4, $5, $6, tz, te, 'homework', 100, NOW() + INTERVAL '7 days', 'published', NOW() - INTERVAL '1 day'
		 FROM UNNEST($1::text[], $2::text[], $3::text[]) AS t(id, tz, te)`,
		asgIDs, asgTitlesZh, asgTitlesEn, courseID, classID, teacher.ID,
	); err != nil {
		t.Fatalf("seed 40 assignments failed: %v", err)
	}

	// Build edge-case rubric_scores_json and ai_feedback_json values on assignment 0 for students 0..10,
	// plus realistic large JSON payloads across the remaining 45x40=1,800 submissions.
	largePadding := strings.Repeat("详细解题步骤与AI诊断评语内容，", 120) // ~5.4 KB per submission
	validRubric := `[{"criterion":"思路完整","score":20,"comment":"` + strings.Repeat("详细解题步骤与AI诊断评语内容，", 8) + `"}]`

	edgeRubrics := []*string{
		nil,                               // 0: NULL -> false
		strPtrLocal(""),                   // 1: empty string -> false
		strPtrLocal("   \t\n\r  "),        // 2: whitespace only -> false
		strPtrLocal("[]"),                 // 3: empty JSON array -> false
		strPtrLocal("  [] \n "),           // 4: padded empty JSON array -> false
		strPtrLocal(validRubric),          // 5: valid non-empty rubric -> true
		strPtrLocal(`[{"id":"r1"}]`),      // 6: valid non-empty rubric -> true
		strPtrLocal(` [ {"id":"r2"} ] `),  // 7: padded non-empty rubric -> true
		strPtrLocal("[]"),                 // 8: empty array -> false
		nil,                               // 9: NULL -> false
		strPtrLocal(validRubric),          // 10: valid -> true
	}
	expectedHasRub := []bool{false, false, false, false, false, true, true, true, false, false, true}

	edgeAIFeedbacks := []*string{
		nil,                                                                                                        // 0: NULL -> []
		strPtrLocal(""),                                                                                            // 1: empty string -> []
		strPtrLocal(`{"summary":"` + largePadding + `","knowledgeGaps":["二次函数配方法","配方法应用"]}`),             // 2: valid JSON with knowledgeGaps
		strPtrLocal(`{"summary":"good","knowledgeGaps":["一元二次方程",null,123,{"nested":true},"因式分解"]}`),       // 3: mixed array -> only strings extracted
		strPtrLocal(`{"summary":"no gaps key"}`),                                                                   // 4: missing knowledgeGaps -> []
		strPtrLocal(`{"summary":"non-array","knowledgeGaps":"not-an-array"}`),                                      // 5: string knowledgeGaps -> []
		strPtrLocal(`{"summary":"null gaps","knowledgeGaps":null}`),                                                // 6: null knowledgeGaps -> []
		strPtrLocal(`{"summary":"obj gaps","knowledgeGaps":{"a":1}}`),                                              // 7: object knowledgeGaps -> []
		strPtrLocal(`["root-is-array"]`),                                                                           // 8: non-object JSON root -> []
		strPtrLocal(`{broken json without closing brace`),                                                          // 9: malformed JSON -> [] (must NOT error!)
		strPtrLocal(`{"summary":"empty gaps","knowledgeGaps":[]}`),                                                 // 10: empty array -> []
	}

	totalSubs := numStudents * numAssignments
	subIDs := make([]string, 0, totalSubs)
	subAsgIDs := make([]string, 0, totalSubs)
	subStuIDs := make([]string, 0, totalSubs)
	subScores := make([]float64, 0, totalSubs)
	subRubrics := make([]*string, 0, totalSubs)
	subAIFBs := make([]*string, 0, totalSubs)

	bulkAIFB := fmt.Sprintf(`{"summary":"%s","knowledgeGaps":["函数图像性质"]}`, largePadding)
	for i, sid := range stuIDs {
		for j, aid := range asgIDs {
			subIDs = append(subIDs, fmt.Sprintf("sub_pd_%02d_%02d", i, j))
			subAsgIDs = append(subAsgIDs, aid)
			subStuIDs = append(subStuIDs, sid)
			subScores = append(subScores, float64(50+(i+j)%45))
			if j == 0 && i < len(edgeRubrics) {
				subRubrics = append(subRubrics, edgeRubrics[i])
				subAIFBs = append(subAIFBs, edgeAIFeedbacks[i])
			} else {
				subRubrics = append(subRubrics, strPtrLocal(validRubric))
				subAIFBs = append(subAIFBs, strPtrLocal(bulkAIFB))
			}
		}
	}

	if _, err := pool.Exec(ctx,
		`INSERT INTO submissions (
			id, assignment_id, student_user_id, status, score,
			rubric_scores_json, ai_feedback_json, grade_release_status, submitted_at
		)
		SELECT id, aid, sid, 'graded', score, rub, aifb, 'released', NOW() - INTERVAL '1 hour'
		FROM UNNEST($1::text[], $2::text[], $3::text[], $4::double precision[], $5::text[], $6::text[])
		  AS t(id, aid, sid, score, rub, aifb)`,
		subIDs, subAsgIDs, subStuIDs, subScores, subRubrics, subAIFBs,
	); err != nil {
		t.Fatalf("seed 1,800 submissions failed: %v", err)
	}

	asgRepo := repository.NewAssignmentRepository(pool)
	classRepo := repository.NewClassRepository(pool)
	commRepo := repository.NewCommunicationRepository(pool)
	asgSvc := NewAssignmentService(asgRepo, classRepo, commRepo, nil)

	gb, err := asgSvc.GetClassGradebook(ctx, teacher, classID)
	if err != nil {
		t.Fatalf("GetClassGradebook failed with edge-case & malformed JSON rows: %v", err)
	}

	studentRows, ok := gb["students"].([]map[string]any)
	if !ok || len(studentRows) != numStudents {
		t.Fatalf("expected %d student rows, got %d", numStudents, len(studentRows))
	}

	rowByStu := make(map[string]map[string]any, len(studentRows))
	for _, r := range studentRows {
		rowByStu[r["studentId"].(string)] = r
	}

	expectedEdgeGaps := [][]string{
		{},                       // 0: NULL
		{},                       // 1: empty string
		{"二次函数配方法", "配方法应用"}, // 2: valid JSON with knowledgeGaps
		{"一元二次方程", "因式分解"},       // 3: mixed array -> only strings extracted
		{},                       // 4: missing knowledgeGaps
		{},                       // 5: string knowledgeGaps
		{},                       // 6: null knowledgeGaps
		{},                       // 7: object knowledgeGaps
		{},                       // 8: non-object JSON root
		{},                       // 9: malformed JSON
		{},                       // 10: empty array
	}

	// Verify hasRubricScores and KnowledgeGaps for every edge case on assignment 0.
	for i, wantHasRub := range expectedHasRub {
		row := rowByStu[stuIDs[i]]
		scoresMap := row["scores"].(map[string]any)
		cell := scoresMap[asgIDs[0]].(gradebookCellData)
		if cell.HasRubricScores != wantHasRub {
			t.Fatalf("student %d (%s) assignment 0: expected HasRubricScores=%v, got %v", i, stuIDs[i], wantHasRub, cell.HasRubricScores)
		}
		wantGaps := expectedEdgeGaps[i]
		if len(cell.KnowledgeGaps) != len(wantGaps) {
			t.Fatalf("student %d (%s) assignment 0: expected KnowledgeGaps=%v, got %v", i, stuIDs[i], wantGaps, cell.KnowledgeGaps)
		}
		for k := range wantGaps {
			if cell.KnowledgeGaps[k] != wantGaps[k] {
				t.Fatalf("student %d (%s) assignment 0 gap[%d]: expected %q, got %q", i, stuIDs[i], k, wantGaps[k], cell.KnowledgeGaps[k])
			}
		}
	}

	// Verify extracted knowledgeGaps propagated into weakPoints for assignment 0,
	// while malformed / non-array / non-object JSON safely degraded to empty without error.
	weakPoints, ok := gb["weakPoints"].([]map[string]any)
	if !ok {
		t.Fatalf("expected weakPoints slice in gradebook response")
	}
	asg0GapSet := make(map[string]bool)
	foundAsg0WP := false
	for _, wp := range weakPoints {
		if wp["assignmentId"] == asgIDs[0] {
			foundAsg0WP = true
			if gaps, ok := wp["knowledgeGaps"].([]string); ok {
				for _, g := range gaps {
					asg0GapSet[g] = true
				}
			}
		}
	}
	if !foundAsg0WP {
		t.Fatalf("expected assignment %s to appear in weakPoints", asgIDs[0])
	}
	for _, expectedKP := range []string{"二次函数配方法", "配方法应用", "一元二次方程", "因式分解", "函数图像性质"} {
		if !asg0GapSet[expectedKP] {
			t.Fatalf("expected knowledge gap %q in assignment 0 weakPoints, got %+v", expectedKP, asg0GapSet)
		}
	}
	if asg0GapSet["not-an-array"] || asg0GapSet["root-is-array"] {
		t.Fatalf("non-array or non-object ai_feedback_json must not leak into weakPoints: %+v", asg0GapSet)
	}

	// Verify TermReportCardService.GenerateClassReportCards seamlessly reuses the optimized GetClassGradebook
	// and writes all 45 drafts via UNNEST batch upsert.
	trcRepo := repository.NewTermReportCardRepository(pool)
	trcSvc := NewTermReportCardService(trcRepo, classRepo, asgSvc, nil)
	genRes, err := trcSvc.GenerateClassReportCards(ctx, teacher, classID, GenerateTermReportCardsInput{
		TermName: "2026年秋季学期 · 压测验证",
		TermType: "final",
	})
	if err != nil {
		t.Fatalf("GenerateClassReportCards failed: %v", err)
	}
	if genRes["updatedCount"].(int) != numStudents || genRes["skippedPublished"].(int) != 0 {
		t.Fatalf("expected updatedCount=%d skippedPublished=0, got updated=%v skipped=%v",
			numStudents, genRes["updatedCount"], genRes["skippedPublished"])
	}
}

func strPtrLocal(s string) *string {
	return &s
}
