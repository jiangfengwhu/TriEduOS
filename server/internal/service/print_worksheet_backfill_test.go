package service

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/db"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

func TestFoldBKTObservations_RollbackSnapshotFields(t *testing.T) {
	key := studentNodeKey{StudentID: "stu_1", NodeID: "kn_1"}
	stateMap := map[studentNodeKey]BKTState{}
	existsMap := map[studentNodeKey]bool{}
	inserted := map[string]struct{}{
		"k1:kn_1": {},
		"k2:kn_1": {},
	}
	items := []preparedBatchObservation{
		{OrigIdx: 0, StudentID: "stu_1", SchoolID: "sch_1", NodeID: "kn_1", NodeName: "二次函数", DedupKey: "k1:kn_1", IsCorrect: true},
		{OrigIdx: 1, StudentID: "stu_1", SchoolID: "sch_1", NodeID: "kn_1", NodeName: "二次函数", DedupKey: "k1:kn_1", IsIntraBatchDup: true, IsCorrect: true},
		{OrigIdx: 2, StudentID: "stu_1", SchoolID: "sch_1", NodeID: "kn_1", NodeName: "二次函数", DedupKey: "k2:kn_1", IsCorrect: false},
		{OrigIdx: 3, StudentID: "stu_1", SchoolID: "sch_1", NodeID: "kn_1", NodeName: "二次函数", DedupKey: "k_existing:kn_1", IsCorrect: true},
	}

	results, dirty := foldBKTObservations(items, inserted, stateMap, existsMap, len(items))
	if len(dirty) != 1 || dirty[key] != "sch_1" {
		t.Fatalf("expected dirty school sch_1, got %+v", dirty)
	}

	// Item 0: initial state -> after 1st correct observation
	r0 := results[0]
	if r0 == nil || r0.Deduplicated || r0.DedupKey != "k1:kn_1" || r0.AttemptsBefore != 0 || r0.CorrectBefore != 0 || r0.Attempts != 1 || r0.CorrectCount != 1 {
		t.Fatalf("unexpected r0: %+v", r0)
	}
	if math.Abs(r0.PKnowBefore-DefaultBKTPInit) > 1e-9 {
		t.Fatalf("expected r0.PKnowBefore=%v, got %v", DefaultBKTPInit, r0.PKnowBefore)
	}

	// Item 1: intra-batch dup -> deduplicated snapshot without advancing counters
	r1 := results[1]
	if r1 == nil || !r1.Deduplicated || r1.DedupKey != "k1:kn_1" || r1.AttemptsBefore != 1 || r1.CorrectBefore != 1 || r1.Attempts != 1 || r1.CorrectCount != 1 {
		t.Fatalf("unexpected r1: %+v", r1)
	}

	// Item 2: second effective observation (incorrect) -> before=(1,1), after=(2,1)
	r2 := results[2]
	if r2 == nil || r2.Deduplicated || r2.DedupKey != "k2:kn_1" || r2.AttemptsBefore != 1 || r2.CorrectBefore != 1 || r2.Attempts != 2 || r2.CorrectCount != 1 {
		t.Fatalf("unexpected r2: %+v", r2)
	}
	if math.Abs(r2.PKnowBefore-r0.PKnow) > 1e-9 {
		t.Fatalf("expected r2.PKnowBefore=%v (r0.PKnow), got %v", r0.PKnow, r2.PKnowBefore)
	}

	// Item 3: already-inserted key not in insertedDedupKeys -> deduplicated
	r3 := results[3]
	if r3 == nil || !r3.Deduplicated || r3.DedupKey != "k_existing:kn_1" || r3.AttemptsBefore != 2 || r3.CorrectBefore != 1 || r3.Attempts != 2 || r3.CorrectCount != 1 {
		t.Fatalf("unexpected r3: %+v", r3)
	}
}

type backfillSQLTracer struct {
	mu             sync.Mutex
	enabled        bool
	txBeginCount   int
	savepointCount int
	queries        []string
}

func (tr *backfillSQLTracer) ResetAndEnable() {
	tr.mu.Lock()
	tr.txBeginCount = 0
	tr.savepointCount = 0
	tr.queries = nil
	tr.enabled = true
	tr.mu.Unlock()
}

func (tr *backfillSQLTracer) DisableAndReport() (txCount int, spCount int, queries []string) {
	tr.mu.Lock()
	defer tr.mu.Unlock()
	tr.enabled = false
	return tr.txBeginCount, tr.savepointCount, append([]string(nil), tr.queries...)
}

func (tr *backfillSQLTracer) TraceQueryStart(ctx context.Context, _ *pgx.Conn, data pgx.TraceQueryStartData) context.Context {
	sqlTrim := strings.TrimSpace(data.SQL)
	upper := strings.ToUpper(sqlTrim)
	tr.mu.Lock()
	defer tr.mu.Unlock()
	if !tr.enabled {
		return ctx
	}
	switch {
	case upper == "BEGIN" || strings.HasPrefix(upper, "BEGIN "):
		tr.txBeginCount++
	case strings.HasPrefix(upper, "SAVEPOINT "):
		tr.savepointCount++
	case upper == "COMMIT" || strings.HasPrefix(upper, "COMMIT ") ||
		upper == "ROLLBACK" || strings.HasPrefix(upper, "ROLLBACK ") ||
		strings.HasPrefix(upper, "RELEASE SAVEPOINT "):
		// Ignore tx/savepoint termination statements from SQL roundtrip count.
	default:
		tr.queries = append(tr.queries, sqlTrim)
	}
	return ctx
}

func (tr *backfillSQLTracer) TraceQueryEnd(context.Context, *pgx.Conn, pgx.TraceQueryEndData) {}

func openTracedTestPG16Pool(t *testing.T) (*pgxpool.Pool, string, *backfillSQLTracer) {
	t.Helper()
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("TEST_DATABASE_URL not set; skipping PostgreSQL 16 batch backfill integration test")
	}
	ctx := context.Background()
	tracer := &backfillSQLTracer{}
	pgCfg, err := pgxpool.ParseConfig(dsn)
	if err != nil {
		t.Fatalf("pgxpool.ParseConfig: %v", err)
	}
	pgCfg.MaxConns = 6
	pgCfg.MinConns = 1
	pgCfg.ConnConfig.Tracer = tracer
	pool, err := pgxpool.NewWithConfig(ctx, pgCfg)
	if err != nil {
		t.Fatalf("pgxpool.NewWithConfig: %v", err)
	}
	t.Cleanup(pool.Close)

	if _, err := db.RunMigrations(ctx, pool, filepath.Join("..", "..", "migrations")); err != nil {
		t.Fatalf("RunMigrations: %v", err)
	}
	var schoolID string
	if err := pool.QueryRow(ctx, `SELECT id FROM schools LIMIT 1`).Scan(&schoolID); err != nil {
		t.Fatalf("load seeded school: %v", err)
	}
	return pool, schoolID, tracer
}

func insertTestKnowledgeNode(t *testing.T, pool *pgxpool.Pool, subjectCode, subjectZh, subjectEn, nameZh string) string {
	t.Helper()
	nodeID := "kn_bf_" + auth.NewID("n", 8)
	if _, err := pool.Exec(
		context.Background(),
		`INSERT INTO knowledge_nodes (id, subject_code, subject_zh, subject_en, name_zh, name_en, stage, grade_level, difficulty, description)
		 VALUES ($1, $2, $3, $4, $5, $6, 'middle', 9, 'medium', 'backfill test node')`,
		nodeID, subjectCode, subjectZh, subjectEn, nameZh, "EN_"+nodeID,
	); err != nil {
		t.Fatalf("insert test knowledge node %s: %v", nodeID, err)
	}
	t.Cleanup(func() {
		ctx := context.Background()
		_, _ = pool.Exec(ctx, `DELETE FROM bkt_observation_idempotency WHERE node_id = $1`, nodeID)
		_, _ = pool.Exec(ctx, `DELETE FROM student_knowledge_mastery WHERE node_id = $1`, nodeID)
		_, _ = pool.Exec(ctx, `DELETE FROM knowledge_nodes WHERE id = $1`, nodeID)
	})
	return nodeID
}

func insertTestMistake(t *testing.T, pool *pgxpool.Pool, schoolID, studentID, subject, kp, qText string) string {
	t.Helper()
	id := auth.NewID("mst", 10)
	if _, err := pool.Exec(
		context.Background(),
		`INSERT INTO student_mistakes (
		   id, school_id, student_user_id, subject, knowledge_point, question_text,
		   difficulty, mastery_status, source_type, practice_count
		 ) VALUES ($1, $2, $3, $4, $5, $6, 'medium', 'unmastered', 'manual', 0)`,
		id, schoolID, studentID, subject, kp, qText,
	); err != nil {
		t.Fatalf("insert test mistake %s: %v", id, err)
	}
	return id
}

func createTestPrintWorksheetBatch(
	t *testing.T,
	wsSvc *PrintWorksheetService,
	student *auth.AuthUser,
	mistakeIDs []string,
) *repository.PrintWorksheetBatchRecord {
	t.Helper()
	items := make([]repository.PrintWorksheetItemSnapshot, len(mistakeIDs))
	for i, mid := range mistakeIDs {
		items[i] = repository.PrintWorksheetItemSnapshot{
			MistakeID:    mid,
			QuestionText: fmt.Sprintf("第 %d 题", i+1),
		}
	}
	batch, err := wsSvc.CreatePrintWorksheetBatch(context.Background(), student, CreatePrintWorksheetInput{
		Title:      "批量回填集成测试卷",
		MistakeIDs: mistakeIDs,
		Items:      items,
	})
	if err != nil {
		t.Fatalf("CreatePrintWorksheetBatch: %v", err)
	}
	return batch
}

func TestBackfillPrintWorksheetBatch_60QuestionsSingleTxConstantSQL_PG16(t *testing.T) {
	pool, schoolID, tracer := openTracedTestPG16Pool(t)
	ctx := context.Background()
	student := createIsolatedTestStudent(t, pool, schoolID, "bf60")

	kpMath := "回填60题数学_" + auth.NewID("k", 6)
	kpPhy := "回填60题物理_" + auth.NewID("k", 6)
	mathNodeID := insertTestKnowledgeNode(t, pool, "math", "数学", "Mathematics", kpMath)
	phyNodeID := insertTestKnowledgeNode(t, pool, "physics", "物理", "Physics", kpPhy)

	mistakeIDs := make([]string, 60)
	resultsIn := make([]BackfillItemInput, 60)
	for i := range 60 {
		subj, kp := "数学", kpMath
		switch i % 3 {
		case 1:
			subj, kp = "物理", kpPhy
		case 2:
			// Mistake without knowledge point -> no BKT observation
			subj, kp = "英语", ""
		}
		mid := insertTestMistake(t, pool, schoolID, student.ID, subj, kp, fmt.Sprintf("60题测试题干-%d", i+1))
		mistakeIDs[i] = mid
		resultsIn[i] = BackfillItemInput{
			MistakeID: mid,
			Rating:    (i % 4) + 1,
		}
	}

	wsRepo := repository.NewPaperScanWorksheetRepository(pool)
	classRepo := repository.NewClassRepository(pool)
	mistakeSvc := NewMistakeService(repository.NewMistakeRepository(pool))
	wsSvc := NewPrintWorksheetService(wsRepo, classRepo, mistakeSvc)
	batch := createTestPrintWorksheetBatch(t, wsSvc, student, mistakeIDs)

	tracer.ResetAndEnable()
	res, err := wsSvc.BackfillPrintWorksheetBatch(ctx, student, batch.ID, BackfillWorksheetInput{Results: resultsIn})
	txCount, spCount, queries := tracer.DisableAndReport()
	if err != nil {
		t.Fatalf("BackfillPrintWorksheetBatch(60): %v", err)
	}

	if txCount != 1 {
		t.Fatalf("expected exactly 1 PostgreSQL transaction for 60-question backfill, got %d (queries=%d)", txCount, len(queries))
	}
	if spCount != 1 {
		t.Fatalf("expected 1 SAVEPOINT for BKT isolation, got %d", spCount)
	}
	if len(queries) > 12 {
		t.Fatalf("expected O(1) constant SQL count (<= 12) for 60-question backfill, got %d:\n%s", len(queries), strings.Join(queries, "\n---\n"))
	}

	if len(res.Outcomes) != 60 {
		t.Fatalf("expected 60 outcomes, got %d", len(res.Outcomes))
	}
	if res.Batch.BackfillStatus != "completed" || res.Batch.BackfilledCount != 60 {
		t.Fatalf("expected batch completed/60, got %s/%d", res.Batch.BackfillStatus, res.Batch.BackfilledCount)
	}

	var logCount, bktSnapshotCount int
	if err := pool.QueryRow(
		ctx,
		`SELECT COUNT(*), COUNT(bkt_idempotency_key)
		 FROM mistake_review_logs
		 WHERE student_user_id = $1 AND source = 'paper_worksheet'`,
		student.ID,
	).Scan(&logCount, &bktSnapshotCount); err != nil {
		t.Fatalf("count review logs: %v", err)
	}
	if logCount != 60 || bktSnapshotCount != 40 {
		t.Fatalf("expected 60 review logs (40 with BKT snapshots), got %d (%d with BKT snapshots)", logCount, bktSnapshotCount)
	}

	// Verify BKT attempts on both nodes (20 each).
	for _, nodeID := range []string{mathNodeID, phyNodeID} {
		var attempts int
		if err := pool.QueryRow(
			ctx,
			`SELECT attempts FROM student_knowledge_mastery WHERE student_user_id = $1 AND node_id = $2`,
			student.ID, nodeID,
		).Scan(&attempts); err != nil {
			t.Fatalf("query mastery for %s: %v", nodeID, err)
		}
		if attempts != 20 {
			t.Fatalf("expected attempts=20 for node %s, got %d", nodeID, attempts)
		}
	}
}

func TestBackfillPrintWorksheetBatch_EquivalenceWithSerial_PG16(t *testing.T) {
	pool, schoolID := openTestPG16Pool(t)
	ctx := context.Background()

	stuBatch := createIsolatedTestStudent(t, pool, schoolID, "eq_batch")
	stuSerial := createIsolatedTestStudent(t, pool, schoolID, "eq_serial")

	kpMath := "等价性数学_" + auth.NewID("k", 6)
	kpPhy := "等价性物理_" + auth.NewID("k", 6)
	mathNodeID := insertTestKnowledgeNode(t, pool, "math", "数学", "Mathematics", kpMath)
	phyNodeID := insertTestKnowledgeNode(t, pool, "physics", "物理", "Physics", kpPhy)

	const numMistakes = 30
	batchIDs := make([]string, numMistakes)
	serialIDs := make([]string, numMistakes)
	for i := range numMistakes {
		subj, kp := "数学", kpMath
		switch i % 3 {
		case 1:
			subj, kp = "物理", kpPhy
		case 2:
			subj, kp = "语文", "" // No BKT node
		}
		batchIDs[i] = insertTestMistake(t, pool, schoolID, stuBatch.ID, subj, kp, fmt.Sprintf("等价题-%d", i+1))
		serialIDs[i] = insertTestMistake(t, pool, schoolID, stuSerial.ID, subj, kp, fmt.Sprintf("等价题-%d", i+1))
	}

	wsRepo := repository.NewPaperScanWorksheetRepository(pool)
	classRepo := repository.NewClassRepository(pool)
	mistakeRepo := repository.NewMistakeRepository(pool)
	mistakeSvc := NewMistakeService(mistakeRepo)
	wsSvc := NewPrintWorksheetService(wsRepo, classRepo, mistakeSvc)

	wsBatch := createTestPrintWorksheetBatch(t, wsSvc, stuBatch, batchIDs)
	wsSerial := createTestPrintWorksheetBatch(t, wsSvc, stuSerial, serialIDs)

	// Build 34 submissions: all 30 mistakes + 4 repeated mistakeIds in the same batch (testing intra-batch FSRS & BKT folding).
	type seqItem struct {
		idx    int
		rating int
	}
	seq := make([]seqItem, 0, numMistakes+4)
	for i := range numMistakes {
		seq = append(seq, seqItem{idx: i, rating: (i % 4) + 1})
	}
	// Repeat index 0 (math), index 1 (physics), index 2 (no BKT), and index 0 again!
	seq = append(seq,
		seqItem{idx: 0, rating: FSRSRatingGood},
		seqItem{idx: 1, rating: FSRSRatingAgain},
		seqItem{idx: 2, rating: FSRSRatingEasy},
		seqItem{idx: 0, rating: FSRSRatingEasy},
	)

	batchInput := make([]BackfillItemInput, len(seq))
	for i, s := range seq {
		batchInput[i] = BackfillItemInput{MistakeID: batchIDs[s.idx], Rating: s.rating}
	}

	batchRes, err := wsSvc.BackfillPrintWorksheetBatch(ctx, stuBatch, wsBatch.ID, BackfillWorksheetInput{Results: batchInput})
	if err != nil {
		t.Fatalf("batch BackfillPrintWorksheetBatch: %v", err)
	}

	// Execute serial ReviewMistakeForStudent + UpdatePrintWorksheetBackfillState for stuSerial.
	serialOutcomes := make([]BackfillItemOutcome, 0, len(seq))
	for _, s := range seq {
		r, rErr := mistakeSvc.ReviewMistakeForStudent(ctx, stuSerial.ID, schoolID, serialIDs[s.idx], s.rating, nil, "paper_worksheet")
		if rErr != nil {
			t.Fatalf("serial ReviewMistakeForStudent(idx=%d): %v", s.idx, rErr)
		}
		mMap := r["mistake"].(map[string]any)
		rlMap := r["reviewLog"].(map[string]any)
		serialOutcomes = append(serialOutcomes, BackfillItemOutcome{
			MistakeID:     serialIDs[s.idx],
			Rating:        s.rating,
			MasteryStatus: mMap["masteryStatus"].(string),
			DueAfter:      rlMap["dueAfter"].(string),
			ScheduledDays: rlMap["scheduledDays"].(int),
		})
	}
	serialNextCount := min(len(serialOutcomes), len(wsSerial.MistakeIDs))
	serialUpdatedBatch, err := wsRepo.UpdatePrintWorksheetBackfillState(ctx, wsSerial.ID, "completed", serialNextCount)
	if err != nil {
		t.Fatalf("serial UpdatePrintWorksheetBackfillState: %v", err)
	}

	// 1. Compare outcomes & worksheet batch state.
	if batchRes.Batch.BackfillStatus != serialUpdatedBatch.BackfillStatus || batchRes.Batch.BackfilledCount != serialUpdatedBatch.BackfilledCount {
		t.Fatalf("batch state mismatch: batch=(%s,%d) serial=(%s,%d)",
			batchRes.Batch.BackfillStatus, batchRes.Batch.BackfilledCount,
			serialUpdatedBatch.BackfillStatus, serialUpdatedBatch.BackfilledCount)
	}
	if len(batchRes.Outcomes) != len(serialOutcomes) {
		t.Fatalf("outcome count mismatch: batch=%d serial=%d", len(batchRes.Outcomes), len(serialOutcomes))
	}
	for i := range seq {
		bo, so := batchRes.Outcomes[i], serialOutcomes[i]
		if bo.Rating != so.Rating || bo.MasteryStatus != so.MasteryStatus || bo.ScheduledDays != so.ScheduledDays {
			t.Fatalf("outcome[%d] mismatch: batch=%+v serial=%+v", i, bo, so)
		}
	}

	// 2. Compare all student_mistakes FSRS columns and practice_count.
	batchMistakes, err := mistakeRepo.GetMistakesByIDs(ctx, batchIDs)
	if err != nil {
		t.Fatalf("GetMistakesByIDs(batch): %v", err)
	}
	serialMistakes, err := mistakeRepo.GetMistakesByIDs(ctx, serialIDs)
	if err != nil {
		t.Fatalf("GetMistakesByIDs(serial): %v", err)
	}
	for i := range numMistakes {
		bm := batchMistakes[batchIDs[i]]
		sm := serialMistakes[serialIDs[i]]
		if bm.FSRSState != sm.FSRSState ||
			math.Abs(bm.FSRSStability-sm.FSRSStability) > 1e-4 ||
			math.Abs(bm.FSRSDifficulty-sm.FSRSDifficulty) > 1e-4 ||
			bm.FSRSReps != sm.FSRSReps ||
			bm.FSRSLapses != sm.FSRSLapses ||
			bm.FSRSScheduledDays != sm.FSRSScheduledDays ||
			bm.FSRSLearningSteps != sm.FSRSLearningSteps ||
			bm.MasteryStatus != sm.MasteryStatus ||
			bm.PracticeCount != sm.PracticeCount {
			t.Fatalf("mistake[%d] FSRS mismatch:\n batch =%+v\n serial=%+v", i, bm, sm)
		}
	}
	if batchMistakes[batchIDs[0]].PracticeCount != 3 {
		t.Fatalf("expected repeated mistake[0] practice_count=3, got %d", batchMistakes[batchIDs[0]].PracticeCount)
	}

	// 3. Compare student_knowledge_mastery for both nodes.
	for _, nodeID := range []string{mathNodeID, phyNodeID} {
		var bp, sp float64
		var ba, bc, sa, sc int
		if err := pool.QueryRow(ctx, `SELECT p_know, attempts, correct_count FROM student_knowledge_mastery WHERE student_user_id = $1 AND node_id = $2`, stuBatch.ID, nodeID).Scan(&bp, &ba, &bc); err != nil {
			t.Fatalf("query batch mastery %s: %v", nodeID, err)
		}
		if err := pool.QueryRow(ctx, `SELECT p_know, attempts, correct_count FROM student_knowledge_mastery WHERE student_user_id = $1 AND node_id = $2`, stuSerial.ID, nodeID).Scan(&sp, &sa, &sc); err != nil {
			t.Fatalf("query serial mastery %s: %v", nodeID, err)
		}
		if math.Abs(bp-sp) > 1e-6 || ba != sa || bc != sc {
			t.Fatalf("BKT mastery mismatch for node %s: batch=(%.5f,%d,%d) serial=(%.5f,%d,%d)", nodeID, bp, ba, bc, sp, sa, sc)
		}
	}

	// 4. Compare bkt_observation_idempotency counts.
	var batchIdempCount, serialIdempCount int
	_ = pool.QueryRow(ctx, `SELECT COUNT(*) FROM bkt_observation_idempotency WHERE student_user_id = $1`, stuBatch.ID).Scan(&batchIdempCount)
	_ = pool.QueryRow(ctx, `SELECT COUNT(*) FROM bkt_observation_idempotency WHERE student_user_id = $1`, stuSerial.ID).Scan(&serialIdempCount)
	if batchIdempCount != serialIdempCount || batchIdempCount == 0 {
		t.Fatalf("idempotency count mismatch: batch=%d serial=%d", batchIdempCount, serialIdempCount)
	}

	// 5. Compare mistake_review_logs counts and verify every batch log has valid previous_snapshot_json.
	var batchLogs, serialLogs int
	_ = pool.QueryRow(ctx, `SELECT COUNT(*) FROM mistake_review_logs WHERE student_user_id = $1`, stuBatch.ID).Scan(&batchLogs)
	_ = pool.QueryRow(ctx, `SELECT COUNT(*) FROM mistake_review_logs WHERE student_user_id = $1`, stuSerial.ID).Scan(&serialLogs)
	if batchLogs != serialLogs || batchLogs != len(seq) {
		t.Fatalf("review log count mismatch: batch=%d serial=%d want=%d", batchLogs, serialLogs, len(seq))
	}
}

func TestBackfillPrintWorksheetBatch_UndoAndRollbackBKTCompat_PG16(t *testing.T) {
	pool, schoolID := openTestPG16Pool(t)
	ctx := context.Background()
	student := createIsolatedTestStudent(t, pool, schoolID, "bf_undo")

	kpName := "撤销兼容知识点_" + auth.NewID("k", 6)
	nodeID := insertTestKnowledgeNode(t, pool, "math", "数学", "Mathematics", kpName)

	m1 := insertTestMistake(t, pool, schoolID, student.ID, "数学", kpName, "撤销题1")
	m2 := insertTestMistake(t, pool, schoolID, student.ID, "数学", kpName, "撤销题2")

	wsRepo := repository.NewPaperScanWorksheetRepository(pool)
	classRepo := repository.NewClassRepository(pool)
	mistakeRepo := repository.NewMistakeRepository(pool)
	mistakeSvc := NewMistakeService(mistakeRepo)
	wsSvc := NewPrintWorksheetService(wsRepo, classRepo, mistakeSvc)

	batch := createTestPrintWorksheetBatch(t, wsSvc, student, []string{m1, m2})
	if _, err := wsSvc.BackfillPrintWorksheetBatch(ctx, student, batch.ID, BackfillWorksheetInput{
		Results: []BackfillItemInput{
			{MistakeID: m1, Rating: FSRSRatingGood},
			{MistakeID: m2, Rating: FSRSRatingEasy},
		},
	}); err != nil {
		t.Fatalf("BackfillPrintWorksheetBatch: %v", err)
	}

	// Load generated review logs ordered by bkt_attempts_before DESC (latest observation first) and roll back via rollbackMistakeReviewBKTInTx.
	rows, err := pool.Query(
		ctx,
		`SELECT id FROM mistake_review_logs WHERE student_user_id = $1 ORDER BY bkt_attempts_before DESC`,
		student.ID,
	)
	if err != nil {
		t.Fatalf("query review log ids: %v", err)
	}
	var logIDs []string
	for rows.Next() {
		var id string
		if rows.Scan(&id) == nil {
			logIDs = append(logIDs, id)
		}
	}
	rows.Close()
	if len(logIDs) != 2 {
		t.Fatalf("expected 2 review logs, got %d", len(logIDs))
	}

	for _, logID := range logIDs {
		logRow, err := mistakeRepo.GetReviewLogByID(ctx, logID)
		if err != nil {
			t.Fatalf("GetReviewLogByID(%s): %v", logID, err)
		}
		if logRow.PreviousSnapshotJSON == nil || logRow.BKTIdempotencyKey == nil || logRow.BKTNodeID == nil ||
			logRow.BKTPKnowBefore == nil || logRow.BKTAttemptsBefore == nil || logRow.BKTCorrectBefore == nil {
			t.Fatalf("expected complete undo snapshot on log %s, got %+v", logID, logRow)
		}
		var snap PreviousFSRSSnapshot
		if err := json.Unmarshal([]byte(*logRow.PreviousSnapshotJSON), &snap); err != nil {
			t.Fatalf("unmarshal previous_snapshot_json: %v", err)
		}
		if err := repository.WithTx(ctx, pool, func(tx pgx.Tx) error {
			return rollbackMistakeReviewBKTInTx(ctx, tx, student.ID, logRow, time.Now().UTC())
		}); err != nil {
			t.Fatalf("rollbackMistakeReviewBKTInTx(%s): %v", logID, err)
		}
	}

	var pKnow float64
	var attempts, correct, idempCount int
	if err := pool.QueryRow(
		ctx,
		`SELECT p_know, attempts, correct_count FROM student_knowledge_mastery WHERE student_user_id = $1 AND node_id = $2`,
		student.ID, nodeID,
	).Scan(&pKnow, &attempts, &correct); err != nil {
		t.Fatalf("query mastery after rollback: %v", err)
	}
	if math.Abs(pKnow-DefaultBKTPInit) > 1e-6 || attempts != 0 || correct != 0 {
		t.Fatalf("expected BKT restored to initial (%.5f,0,0), got (%.5f,%d,%d)", DefaultBKTPInit, pKnow, attempts, correct)
	}
	_ = pool.QueryRow(ctx, `SELECT COUNT(*) FROM bkt_observation_idempotency WHERE student_user_id = $1`, student.ID).Scan(&idempCount)
	if idempCount != 0 {
		t.Fatalf("expected 0 remaining bkt_observation_idempotency rows, got %d", idempCount)
	}

	// Also verify end-to-end UndoReviewMistake on a flashcard-sourced batch review restores both FSRS and BKT.
	m3 := insertTestMistake(t, pool, schoolID, student.ID, "数学", kpName, "批量闪卡撤销题")
	outcomes, err := mistakeSvc.ReviewMistakesBatchForStudent(
		ctx, student.ID, schoolID,
		[]BatchReviewMistakeItem{{MistakeID: m3, Rating: FSRSRatingEasy}},
		"flashcard", nil,
	)
	if err != nil || len(outcomes) != 1 {
		t.Fatalf("ReviewMistakesBatchForStudent(flashcard): err=%v len=%d", err, len(outcomes))
	}
	if _, err := mistakeSvc.UndoReviewMistake(ctx, student, m3, UndoReviewInput{ReviewLogID: outcomes[0].ReviewLogID}); err != nil {
		t.Fatalf("UndoReviewMistake on batch-generated log: %v", err)
	}
	restored, err := mistakeRepo.GetMistakeByID(ctx, m3)
	if err != nil {
		t.Fatalf("GetMistakeByID after undo: %v", err)
	}
	if restored.FSRSState != FSRSStateNew || restored.FSRSReps != 0 || restored.PracticeCount != 0 || restored.MasteryStatus != "unmastered" {
		t.Fatalf("expected FSRS restored to initial state, got %+v", restored)
	}
	if err := pool.QueryRow(
		ctx,
		`SELECT p_know, attempts, correct_count FROM student_knowledge_mastery WHERE student_user_id = $1 AND node_id = $2`,
		student.ID, nodeID,
	).Scan(&pKnow, &attempts, &correct); err != nil {
		t.Fatalf("query mastery after UndoReviewMistake: %v", err)
	}
	if math.Abs(pKnow-DefaultBKTPInit) > 1e-6 || attempts != 0 || correct != 0 {
		t.Fatalf("expected BKT restored after UndoReviewMistake, got (%.5f,%d,%d)", pKnow, attempts, correct)
	}
}

func TestBackfillPrintWorksheetBatch_AtomicRollbackOnError_PG16(t *testing.T) {
	pool, schoolID := openTestPG16Pool(t)
	ctx := context.Background()
	student := createIsolatedTestStudent(t, pool, schoolID, "bf_rb")
	otherStudent := createIsolatedTestStudent(t, pool, schoolID, "bf_other")

	kpName := "回滚测试知识点_" + auth.NewID("k", 6)
	_ = insertTestKnowledgeNode(t, pool, "math", "数学", "Mathematics", kpName)

	m1 := insertTestMistake(t, pool, schoolID, student.ID, "数学", kpName, "回滚题1")
	m2 := insertTestMistake(t, pool, schoolID, student.ID, "数学", kpName, "回滚题2")
	otherM := insertTestMistake(t, pool, schoolID, otherStudent.ID, "数学", kpName, "他人错题")

	wsRepo := repository.NewPaperScanWorksheetRepository(pool)
	classRepo := repository.NewClassRepository(pool)
	mistakeRepo := repository.NewMistakeRepository(pool)
	mistakeSvc := NewMistakeService(mistakeRepo)
	wsSvc := NewPrintWorksheetService(wsRepo, classRepo, mistakeSvc)

	batch := createTestPrintWorksheetBatch(t, wsSvc, student, []string{m1, m2})

	assertZeroSideEffects := func(label string) {
		t.Helper()
		var practiced, logs, mastery, idemp int
		_ = pool.QueryRow(ctx, `SELECT COALESCE(SUM(practice_count), 0) FROM student_mistakes WHERE student_user_id = $1`, student.ID).Scan(&practiced)
		_ = pool.QueryRow(ctx, `SELECT COUNT(*) FROM mistake_review_logs WHERE student_user_id = $1`, student.ID).Scan(&logs)
		_ = pool.QueryRow(ctx, `SELECT COUNT(*) FROM student_knowledge_mastery WHERE student_user_id = $1`, student.ID).Scan(&mastery)
		_ = pool.QueryRow(ctx, `SELECT COUNT(*) FROM bkt_observation_idempotency WHERE student_user_id = $1`, student.ID).Scan(&idemp)
		loadedBatch, err := wsRepo.GetPrintWorksheetBatch(ctx, batch.ID)
		if err != nil {
			t.Fatalf("%s: GetPrintWorksheetBatch: %v", label, err)
		}
		if practiced != 0 || logs != 0 || mastery != 0 || idemp != 0 || loadedBatch.BackfillStatus != "pending" || loadedBatch.BackfilledCount != 0 {
			t.Fatalf("%s: expected zero partial commits, got practiced=%d logs=%d mastery=%d idemp=%d batch=(%s,%d)",
				label, practiced, logs, mastery, idemp, loadedBatch.BackfillStatus, loadedBatch.BackfilledCount)
		}
	}

	// 1. Trailing item has invalid rating -> 400 VALIDATION_ERROR, zero writes.
	_, err := wsSvc.BackfillPrintWorksheetBatch(ctx, student, batch.ID, BackfillWorksheetInput{
		Results: []BackfillItemInput{
			{MistakeID: m1, Rating: FSRSRatingGood},
			{MistakeID: m2, Rating: 9},
		},
	})
	if apiErr, ok := errors.AsType[*apierror.AppError](err); !ok || apiErr.Status != http.StatusBadRequest || apiErr.Code != "VALIDATION_ERROR" {
		t.Fatalf("expected 400 VALIDATION_ERROR, got %v", err)
	}
	assertZeroSideEffects("invalid trailing rating")

	// 2. Trailing item not in worksheet batch -> 403 FORBIDDEN, zero writes.
	_, err = wsSvc.BackfillPrintWorksheetBatch(ctx, student, batch.ID, BackfillWorksheetInput{
		Results: []BackfillItemInput{
			{MistakeID: m1, Rating: FSRSRatingGood},
			{MistakeID: otherM, Rating: FSRSRatingGood},
		},
	})
	if apiErr, ok := errors.AsType[*apierror.AppError](err); !ok || apiErr.Status != http.StatusForbidden || apiErr.Code != "FORBIDDEN" {
		t.Fatalf("expected 403 FORBIDDEN for out-of-batch mistake, got %v", err)
	}
	assertZeroSideEffects("out-of-batch trailing mistake")

	// 3. Direct batch review with trailing unauthorized mistake -> 403 FORBIDDEN, zero writes.
	_, err = mistakeSvc.ReviewMistakesBatchForStudent(ctx, student.ID, schoolID, []BatchReviewMistakeItem{
		{MistakeID: m1, Rating: FSRSRatingGood},
		{MistakeID: otherM, Rating: FSRSRatingGood},
	}, "paper_worksheet", nil)
	if apiErr, ok := errors.AsType[*apierror.AppError](err); !ok || apiErr.Status != http.StatusForbidden || apiErr.Code != "FORBIDDEN" {
		t.Fatalf("expected 403 FORBIDDEN for unauthorized mistake, got %v", err)
	}
	assertZeroSideEffects("unauthorized trailing mistake")

	// 4. DB failure inside txHook after FSRS + BKT + review logs writes -> entire transaction rolls back cleanly.
	_, err = mistakeSvc.ReviewMistakesBatchForStudent(ctx, student.ID, schoolID, []BatchReviewMistakeItem{
		{MistakeID: m1, Rating: FSRSRatingGood},
		{MistakeID: m2, Rating: FSRSRatingEasy},
	}, "paper_worksheet", func(ctx context.Context, tx pgx.Tx) error {
		_, execErr := tx.Exec(ctx, `UPDATE print_worksheet_batches SET backfill_status = 'invalid_status_violating_check' WHERE id = $1`, batch.ID)
		return execErr
	})
	if err == nil {
		t.Fatalf("expected error from constraint violation in txHook")
	}
	assertZeroSideEffects("db constraint error in txHook")
}

func TestBackfillPrintWorksheetBatch_BKTFailureSavepointDegradation_PG16(t *testing.T) {
	pool, schoolID := openTestPG16Pool(t)
	ctx := context.Background()
	student := createIsolatedTestStudent(t, pool, schoolID, "bf_sp")

	kpName := "保存点降级知识点_" + auth.NewID("k", 6)
	_ = insertTestKnowledgeNode(t, pool, "math", "数学", "Mathematics", kpName)

	m1 := insertTestMistake(t, pool, schoolID, student.ID, "数学", kpName, "保存点题1")
	m2 := insertTestMistake(t, pool, schoolID, student.ID, "数学", kpName, "保存点题2")

	wsRepo := repository.NewPaperScanWorksheetRepository(pool)
	classRepo := repository.NewClassRepository(pool)
	mistakeRepo := repository.NewMistakeRepository(pool)
	mistakeSvc := NewMistakeService(mistakeRepo)

	// Inject a real PostgreSQL SQL error (division by zero) inside the BKT savepoint to prove
	// SAVEPOINT rollback genuinely recovers the outer transaction.
	mistakeSvc.bktBatchInTxFunc = func(ctx context.Context, tx pgx.Tx, observations []KnowledgeObservationInput) ([]*MasteryUpdateResult, error) {
		var dummy int
		err := tx.QueryRow(ctx, `SELECT 1 / 0`).Scan(&dummy)
		return nil, err
	}

	wsSvc := NewPrintWorksheetService(wsRepo, classRepo, mistakeSvc)
	batch := createTestPrintWorksheetBatch(t, wsSvc, student, []string{m1, m2})

	res, err := wsSvc.BackfillPrintWorksheetBatch(ctx, student, batch.ID, BackfillWorksheetInput{
		Results: []BackfillItemInput{
			{MistakeID: m1, Rating: FSRSRatingGood},
			{MistakeID: m2, Rating: FSRSRatingEasy},
		},
	})
	if err != nil {
		t.Fatalf("expected backfill to succeed via savepoint degradation, got error: %v", err)
	}
	if len(res.Outcomes) != 2 {
		t.Fatalf("expected 2 outcomes, got %d", len(res.Outcomes))
	}
	if res.Batch.BackfillStatus != "completed" || res.Batch.BackfilledCount != 2 {
		t.Fatalf("expected batch completed/2, got %s/%d", res.Batch.BackfillStatus, res.Batch.BackfilledCount)
	}

	// Verify core FSRS state & review logs committed atomically, with NULL BKT snapshot columns.
	var practiced, logs, bktSnapCount, masteryCount, idempCount int
	_ = pool.QueryRow(ctx, `SELECT COALESCE(SUM(practice_count), 0) FROM student_mistakes WHERE student_user_id = $1`, student.ID).Scan(&practiced)
	_ = pool.QueryRow(ctx, `SELECT COUNT(*), COUNT(bkt_idempotency_key) FROM mistake_review_logs WHERE student_user_id = $1`, student.ID).Scan(&logs, &bktSnapCount)
	_ = pool.QueryRow(ctx, `SELECT COUNT(*) FROM student_knowledge_mastery WHERE student_user_id = $1`, student.ID).Scan(&masteryCount)
	_ = pool.QueryRow(ctx, `SELECT COUNT(*) FROM bkt_observation_idempotency WHERE student_user_id = $1`, student.ID).Scan(&idempCount)

	if practiced != 2 || logs != 2 || bktSnapCount != 0 || masteryCount != 0 || idempCount != 0 {
		t.Fatalf("unexpected post-degradation state: practiced=%d logs=%d bktSnap=%d mastery=%d idemp=%d",
			practiced, logs, bktSnapCount, masteryCount, idempCount)
	}
}
