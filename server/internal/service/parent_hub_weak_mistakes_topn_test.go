package service

import (
	"cmp"
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/db"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

func TestChildHubWeakMistakesTopNQuery_SQLContract(t *testing.T) {
	if maxWeakItemsPerSubject != 10 {
		t.Fatalf("expected maxWeakItemsPerSubject=10, got %d", maxWeakItemsPerSubject)
	}
	requiredTokens := []string{
		"WITH ranked_weak_mistakes AS",
		"ROW_NUMBER() OVER",
		"PARTITION BY subject",
		"ORDER BY updated_at DESC, created_at DESC, id DESC",
		"mastery_status IN ('unmastered', 'reviewing')",
		"WHERE rn <= $2",
		"ORDER BY subject ASC, rn ASC",
	}
	for _, tok := range requiredTokens {
		if !strings.Contains(childHubWeakMistakesTopNQuery, tok) {
			t.Fatalf("childHubWeakMistakesTopNQuery missing expected SQL token %q", tok)
		}
	}
}

type testChildHubMistakeWeakItem struct {
	ID             string `json:"id"`
	KnowledgePoint string `json:"knowledgePoint"`
	MasteryStatus  string `json:"masteryStatus"`
	ErrorReason    string `json:"errorReason"`
}

type testChildHubMistakeSubjectBreakdown struct {
	Subject    string                        `json:"subject"`
	Total      int                           `json:"total"`
	Mastered   int                           `json:"mastered"`
	Reviewing  int                           `json:"reviewing"`
	Unmastered int                           `json:"unmastered"`
	WeakItems  []testChildHubMistakeWeakItem `json:"weakItems"`
}

type testChildHubMistakesSummary struct {
	Total       int                                   `json:"total"`
	Mastered    int                                   `json:"mastered"`
	Reviewing   int                                   `json:"reviewing"`
	Unmastered  int                                   `json:"unmastered"`
	MasteryRate int                                   `json:"masteryRate"`
	BySubject   []testChildHubMistakeSubjectBreakdown `json:"bySubject"`
}

func decodeMistakesSummary(t *testing.T, hub map[string]any) testChildHubMistakesSummary {
	t.Helper()
	raw, err := json.Marshal(hub["mistakesSummary"])
	if err != nil {
		t.Fatalf("marshal mistakesSummary: %v", err)
	}
	var summary testChildHubMistakesSummary
	if err := json.Unmarshal(raw, &summary); err != nil {
		t.Fatalf("unmarshal mistakesSummary: %v", err)
	}
	return summary
}

func TestChildHubWeakMistakesTopN_PostgresIntegration(t *testing.T) {
	testDSN := strings.TrimSpace(os.Getenv("TEST_DATABASE_URL"))
	if testDSN == "" {
		t.Skip("TEST_DATABASE_URL is not set; skipping PostgreSQL 16 GetChildHub weak mistakes Top-N integration test")
	}

	ctx, cancel := context.WithTimeout(context.Background(), 120*time.Second)
	defer cancel()

	adminPool, err := db.OpenPostgres(ctx, db.PoolConfig{URL: testDSN, MaxConns: 2, MinConns: 1})
	if err != nil {
		t.Fatalf("OpenPostgres(admin) failed: %v", err)
	}
	defer adminPool.Close()

	schemaName := fmt.Sprintf("test_hub_weak_topn_%d", time.Now().UTC().UnixNano())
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
	parentID := "usr_parent_topn_01"
	if _, err := pool.Exec(ctx,
		`INSERT INTO users (id, school_id, email, display_name, display_name_en, role, status)
		 VALUES ($1, $2, 'parent_topn_01@test.edu', '测试家长', 'Test Parent', 'parent', 'active')`,
		parentID, schoolID,
	); err != nil {
		t.Fatalf("seed parent failed: %v", err)
	}
	parentUser := &auth.AuthUser{
		ID:       parentID,
		SchoolID: schoolID,
		Role:     "parent",
	}

	seedStudent := func(t *testing.T, studentID, name string) {
		t.Helper()
		if _, err := pool.Exec(ctx,
			`INSERT INTO users (id, school_id, email, display_name, display_name_en, role, status)
			 VALUES ($1, $2, $3, $4, $4, 'student', 'active')`,
			studentID, schoolID, studentID+"@test.edu", name,
		); err != nil {
			t.Fatalf("seed student %s: %v", studentID, err)
		}
		if _, err := pool.Exec(ctx,
			`INSERT INTO parent_student_links (id, parent_user_id, student_user_id, relationship)
			 VALUES ($1, $2, $3, 'mother')`,
			"psl_"+studentID, parentID, studentID,
		); err != nil {
			t.Fatalf("link parent to student %s: %v", studentID, err)
		}
	}

	commSvc := NewCommunicationService(repository.NewCommunicationRepository(pool), nil, nil)
	baseTime := time.Date(2026, 12, 1, 10, 0, 0, 0, time.UTC)

	t.Run("SingleSubjectTruncationAndFullCounts", func(t *testing.T) {
		studentID := "usr_stu_topn_single"
		seedStudent(t, studentID, "单科测试生")

		// Insert 15 weak mistakes (9 unmastered, 6 reviewing) with strictly increasing timestamps,
		// plus 5 mastered mistakes with even newer timestamps to ensure mastered rows are excluded.
		for i := 1; i <= 15; i++ {
			status := "unmastered"
			if i%5 == 0 || i%5 == 2 { // 2,5,7,10,12,15 => 6 reviewing, 9 unmastered
				status = "reviewing"
			}
			ts := baseTime.Add(time.Duration(i) * time.Minute)
			if _, err := pool.Exec(ctx,
				`INSERT INTO student_mistakes (
					id, school_id, student_user_id, subject, knowledge_point, question_text, error_reason, mastery_status, created_at, updated_at
				) VALUES ($1, $2, $3, '数学', $4, 'q', $5, $6, $7, $7)`,
				fmt.Sprintf("mst_single_%02d", i), schoolID, studentID,
				fmt.Sprintf("知识点-%02d", i), fmt.Sprintf("错因-%02d", i), status, ts,
			); err != nil {
				t.Fatalf("insert weak mistake %d: %v", i, err)
			}
		}
		for i := 1; i <= 5; i++ {
			ts := baseTime.Add(time.Duration(100+i) * time.Minute)
			if _, err := pool.Exec(ctx,
				`INSERT INTO student_mistakes (
					id, school_id, student_user_id, subject, knowledge_point, question_text, error_reason, mastery_status, created_at, updated_at
				) VALUES ($1, $2, $3, '数学', $4, 'q', '已掌握', 'mastered', $5, $5)`,
				fmt.Sprintf("mst_single_mastered_%02d", i), schoolID, studentID,
				fmt.Sprintf("已掌握知识点-%02d", i), ts,
			); err != nil {
				t.Fatalf("insert mastered mistake %d: %v", i, err)
			}
		}

		hub, err := commSvc.GetChildHub(ctx, parentUser, studentID)
		if err != nil {
			t.Fatalf("GetChildHub failed: %v", err)
		}
		summary := decodeMistakesSummary(t, hub)

		if summary.Total != 20 || summary.Mastered != 5 || summary.Reviewing != 6 || summary.Unmastered != 9 || summary.MasteryRate != 25 {
			t.Fatalf("unexpected overall summary: %+v", summary)
		}
		if len(summary.BySubject) != 1 {
			t.Fatalf("expected 1 subject breakdown, got %d", len(summary.BySubject))
		}
		mathSB := summary.BySubject[0]
		if mathSB.Subject != "数学" || mathSB.Total != 20 || mathSB.Mastered != 5 || mathSB.Reviewing != 6 || mathSB.Unmastered != 9 {
			t.Fatalf("unexpected 数学 breakdown: %+v", mathSB)
		}
		if len(mathSB.WeakItems) != maxWeakItemsPerSubject {
			t.Fatalf("expected %d weakItems, got %d", maxWeakItemsPerSubject, len(mathSB.WeakItems))
		}
		for idx, item := range mathSB.WeakItems {
			wantID := fmt.Sprintf("mst_single_%02d", 15-idx)
			if item.ID != wantID {
				t.Fatalf("weakItems[%d]: expected id=%s, got %s", idx, wantID, item.ID)
			}
			if item.MasteryStatus == "mastered" {
				t.Fatalf("mastered item %s must not appear in weakItems", item.ID)
			}
		}
	})

	t.Run("MultiSubjectIndependentTruncationAndOrdering", func(t *testing.T) {
		studentID := "usr_stu_topn_multi"
		seedStudent(t, studentID, "多科测试生")

		subjectSpecs := []struct {
			subject  string
			weak     int
			mastered int
		}{
			{"物理", 12, 2},
			{"数学", 14, 1},
			{"英语", 4, 3},
			{"历史", 0, 5},
		}
		for sIdx, spec := range subjectSpecs {
			for i := 1; i <= spec.weak; i++ {
				status := "unmastered"
				if i%2 == 0 {
					status = "reviewing"
				}
				ts := baseTime.Add(time.Duration(sIdx*100+i) * time.Minute)
				if _, err := pool.Exec(ctx,
					`INSERT INTO student_mistakes (
						id, school_id, student_user_id, subject, knowledge_point, question_text, error_reason, mastery_status, created_at, updated_at
					) VALUES ($1, $2, $3, $4, $5, 'q', 'reason', $6, $7, $7)`,
					fmt.Sprintf("mst_multi_%d_w_%02d", sIdx, i), schoolID, studentID, spec.subject,
					fmt.Sprintf("%s-kp-%02d", spec.subject, i), status, ts,
				); err != nil {
					t.Fatalf("insert multi weak %s #%d: %v", spec.subject, i, err)
				}
			}
			for i := 1; i <= spec.mastered; i++ {
				ts := baseTime.Add(time.Duration(1000+sIdx*100+i) * time.Minute)
				if _, err := pool.Exec(ctx,
					`INSERT INTO student_mistakes (
						id, school_id, student_user_id, subject, knowledge_point, question_text, error_reason, mastery_status, created_at, updated_at
					) VALUES ($1, $2, $3, $4, $5, 'q', 'done', 'mastered', $6, $6)`,
					fmt.Sprintf("mst_multi_%d_m_%02d", sIdx, i), schoolID, studentID, spec.subject,
					fmt.Sprintf("%s-mastered-%02d", spec.subject, i), ts,
				); err != nil {
					t.Fatalf("insert multi mastered %s #%d: %v", spec.subject, i, err)
				}
			}
		}

		hub, err := commSvc.GetChildHub(ctx, parentUser, studentID)
		if err != nil {
			t.Fatalf("GetChildHub failed: %v", err)
		}
		summary := decodeMistakesSummary(t, hub)

		// Total: (12+2)+(14+1)+(4+3)+(0+5) = 41; mastered = 11; weak = 30
		if summary.Total != 41 || summary.Mastered != 11 || summary.Reviewing+summary.Unmastered != 30 {
			t.Fatalf("unexpected multi-subject summary: %+v", summary)
		}
		if len(summary.BySubject) != 4 {
			t.Fatalf("expected 4 subjects, got %d", len(summary.BySubject))
		}

		expectedOrder := []string{"历史", "数学", "物理", "英语"}
		slices.SortFunc(expectedOrder, cmp.Compare)
		for i, wantSubj := range expectedOrder {
			if summary.BySubject[i].Subject != wantSubj {
				t.Fatalf("bySubject[%d]: expected subject %q, got %q", i, wantSubj, summary.BySubject[i].Subject)
			}
		}

		wantWeakLen := map[string]int{
			"历史": 0,
			"数学": 10,
			"物理": 10,
			"英语": 4,
		}
		for _, sb := range summary.BySubject {
			if len(sb.WeakItems) != wantWeakLen[sb.Subject] {
				t.Fatalf("subject %q: expected %d weakItems, got %d", sb.Subject, wantWeakLen[sb.Subject], len(sb.WeakItems))
			}
			for _, item := range sb.WeakItems {
				if item.MasteryStatus == "mastered" {
					t.Fatalf("subject %q: mastered item %s leaked into weakItems", sb.Subject, item.ID)
				}
			}
		}
	})

	t.Run("TieBreakerDeterministicOrderByIDDesc", func(t *testing.T) {
		studentID := "usr_stu_topn_tie"
		seedStudent(t, studentID, "并列时间测试生")

		sameTS := baseTime.Add(2 * time.Hour)
		for i := 1; i <= 13; i++ {
			if _, err := pool.Exec(ctx,
				`INSERT INTO student_mistakes (
					id, school_id, student_user_id, subject, knowledge_point, question_text, error_reason, mastery_status, created_at, updated_at
				) VALUES ($1, $2, $3, '化学', '氧化还原', 'q', '计算失误', 'unmastered', $4, $4)`,
				fmt.Sprintf("mst_tie_%02d", i), schoolID, studentID, sameTS,
			); err != nil {
				t.Fatalf("insert tie mistake %d: %v", i, err)
			}
		}

		hub1, err := commSvc.GetChildHub(ctx, parentUser, studentID)
		if err != nil {
			t.Fatalf("GetChildHub(1) failed: %v", err)
		}
		hub2, err := commSvc.GetChildHub(ctx, parentUser, studentID)
		if err != nil {
			t.Fatalf("GetChildHub(2) failed: %v", err)
		}

		s1 := decodeMistakesSummary(t, hub1)
		s2 := decodeMistakesSummary(t, hub2)
		if len(s1.BySubject) != 1 || len(s1.BySubject[0].WeakItems) != maxWeakItemsPerSubject {
			t.Fatalf("expected 1 subject with %d weakItems, got %+v", maxWeakItemsPerSubject, s1.BySubject)
		}
		for idx := range maxWeakItemsPerSubject {
			wantID := fmt.Sprintf("mst_tie_%02d", 13-idx)
			if s1.BySubject[0].WeakItems[idx].ID != wantID {
				t.Fatalf("run 1 weakItems[%d]: expected %s, got %s", idx, wantID, s1.BySubject[0].WeakItems[idx].ID)
			}
			if s2.BySubject[0].WeakItems[idx].ID != wantID {
				t.Fatalf("run 2 weakItems[%d]: expected %s, got %s", idx, wantID, s2.BySubject[0].WeakItems[idx].ID)
			}
		}
	})

	t.Run("EmptyMistakesSet", func(t *testing.T) {
		studentID := "usr_stu_topn_empty"
		seedStudent(t, studentID, "空错题测试生")

		hub, err := commSvc.GetChildHub(ctx, parentUser, studentID)
		if err != nil {
			t.Fatalf("GetChildHub failed: %v", err)
		}
		summary := decodeMistakesSummary(t, hub)
		if summary.Total != 0 || summary.Mastered != 0 || summary.Reviewing != 0 || summary.Unmastered != 0 || summary.MasteryRate != 100 {
			t.Fatalf("unexpected empty summary: %+v", summary)
		}
		if len(summary.BySubject) != 0 {
			t.Fatalf("expected 0 subjects for empty mistakes, got %d", len(summary.BySubject))
		}
	})

	t.Run("ExplainUsesPartialCompositeIndexAndBoundsRows", func(t *testing.T) {
		targetStudentID := "usr_stu_topn_explain_target"
		seedStudent(t, targetStudentID, "索引验证目标生")

		// Seed background rows across 20 other students (2,000 rows) + 450 rows for target student
		// (3 subjects x (30 weak + 120 mastered)) using bulk UNNEST so PostgreSQL 16 planner sees
		// realistic multi-student selectivity and historical mastered ratio.
		const bgStudents = 20
		bgIDs := make([]string, bgStudents)
		bgEmails := make([]string, bgStudents)
		bgNames := make([]string, bgStudents)
		for i := range bgStudents {
			sid := fmt.Sprintf("usr_stu_topn_bg_%02d", i)
			bgIDs[i] = sid
			bgEmails[i] = sid + "@test.edu"
			bgNames[i] = fmt.Sprintf("背景学生%02d", i)
		}
		if _, err := pool.Exec(ctx,
			`INSERT INTO users (id, school_id, email, display_name, display_name_en, role, status)
			 SELECT id, $4, email, name, name, 'student', 'active'
			 FROM UNNEST($1::text[], $2::text[], $3::text[]) AS t(id, email, name)`,
			bgIDs, bgEmails, bgNames, schoolID,
		); err != nil {
			t.Fatalf("seed bg students: %v", err)
		}

		subjects := []string{"数学", "物理", "英语"}
		reasonPadding := strings.Repeat("错因分析与历史订正记录详情，", 12)
		totalRows := bgStudents*100 + len(subjects)*150
		mIDs := make([]string, 0, totalRows)
		mStuIDs := make([]string, 0, totalRows)
		mSubjects := make([]string, 0, totalRows)
		mStatuses := make([]string, 0, totalRows)
		mTimes := make([]time.Time, 0, totalRows)

		for sIdx, sid := range bgIDs {
			for i := range 100 {
				status := "mastered"
				if i%5 == 0 {
					status = "unmastered"
				} else if i%5 == 1 {
					status = "reviewing"
				}
				mIDs = append(mIDs, fmt.Sprintf("mst_bg_%02d_%03d", sIdx, i))
				mStuIDs = append(mStuIDs, sid)
				mSubjects = append(mSubjects, subjects[i%len(subjects)])
				mStatuses = append(mStatuses, status)
				mTimes = append(mTimes, baseTime.Add(time.Duration(sIdx*100+i)*time.Minute))
			}
		}
		for subjIdx, subj := range subjects {
			for i := range 150 {
				status := "mastered"
				if i >= 120 {
					if i%2 == 0 {
						status = "reviewing"
					} else {
						status = "unmastered"
					}
				}
				mIDs = append(mIDs, fmt.Sprintf("mst_target_%d_%03d", subjIdx, i))
				mStuIDs = append(mStuIDs, targetStudentID)
				mSubjects = append(mSubjects, subj)
				mStatuses = append(mStatuses, status)
				mTimes = append(mTimes, baseTime.Add(time.Duration(subjIdx*200+i)*time.Minute))
			}
		}

		if _, err := pool.Exec(ctx,
			`INSERT INTO student_mistakes (
				id, school_id, student_user_id, subject, knowledge_point, question_text, error_reason, mastery_status, created_at, updated_at
			)
			SELECT id, $6, sid, subj, 'kp', 'q', $7, status, ts, ts
			FROM UNNEST($1::text[], $2::text[], $3::text[], $4::text[], $5::timestamptz[]) AS t(id, sid, subj, status, ts)`,
			mIDs, mStuIDs, mSubjects, mStatuses, mTimes, schoolID, reasonPadding,
		); err != nil {
			t.Fatalf("bulk seed mistakes: %v", err)
		}

		if _, err := pool.Exec(ctx, `ANALYZE student_mistakes`); err != nil {
			t.Fatalf("ANALYZE student_mistakes failed: %v", err)
		}

		// Verify actual returned row count is bounded to 3 subjects * 10 = 30 (out of 90 weak / 450 total).
		var returnedCount int
		if err := pool.QueryRow(ctx,
			`SELECT COUNT(*) FROM (`+childHubWeakMistakesTopNQuery+`) AS sub`,
			targetStudentID, maxWeakItemsPerSubject,
		).Scan(&returnedCount); err != nil {
			t.Fatalf("count Top-N rows failed: %v", err)
		}
		if returnedCount != len(subjects)*maxWeakItemsPerSubject {
			t.Fatalf("expected bounded row count %d, got %d", len(subjects)*maxWeakItemsPerSubject, returnedCount)
		}

		// Inspect EXPLAIN (ANALYZE, FORMAT TEXT) plan to confirm partial composite index usage and bounded output.
		rows, err := pool.Query(ctx, "EXPLAIN (ANALYZE, FORMAT TEXT) "+childHubWeakMistakesTopNQuery, targetStudentID, maxWeakItemsPerSubject)
		if err != nil {
			t.Fatalf("EXPLAIN ANALYZE failed: %v", err)
		}
		defer rows.Close()

		var planLines []string
		for rows.Next() {
			var line string
			if err := rows.Scan(&line); err != nil {
				t.Fatalf("scan explain line: %v", err)
			}
			planLines = append(planLines, line)
		}
		planText := strings.Join(planLines, "\n")
		t.Logf("EXPLAIN (ANALYZE, FORMAT TEXT) plan:\n%s", planText)

		if !strings.Contains(planText, "idx_student_mistakes_student_subject_weak_updated") {
			t.Fatalf("expected EXPLAIN plan to use index idx_student_mistakes_student_subject_weak_updated, got:\n%s", planText)
		}
		if !strings.Contains(planText, "WindowAgg") {
			t.Fatalf("expected EXPLAIN plan to contain WindowAgg node, got:\n%s", planText)
		}
	})
}
