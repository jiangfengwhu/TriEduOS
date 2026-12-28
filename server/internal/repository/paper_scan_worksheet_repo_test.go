package repository

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jiangfengwhu/TriEduOS/server/internal/db"
)

type sqlStatementCounter struct {
	mu      sync.Mutex
	enabled bool
	queries []string
}

func (c *sqlStatementCounter) ResetAndEnable() {
	c.mu.Lock()
	c.queries = nil
	c.enabled = true
	c.mu.Unlock()
}

func (c *sqlStatementCounter) DisableAndCount() (int, []string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.enabled = false
	out := append([]string(nil), c.queries...)
	return len(out), out
}

func (c *sqlStatementCounter) TraceQueryStart(ctx context.Context, _ *pgx.Conn, data pgx.TraceQueryStartData) context.Context {
	sqlTrim := strings.TrimSpace(data.SQL)
	upper := strings.ToUpper(sqlTrim)
	// Ignore transaction control commands (BEGIN / COMMIT / ROLLBACK).
	if upper == "BEGIN" || upper == "COMMIT" || upper == "ROLLBACK" ||
		strings.HasPrefix(upper, "BEGIN ") || strings.HasPrefix(upper, "COMMIT ") {
		return ctx
	}
	c.mu.Lock()
	if c.enabled {
		c.queries = append(c.queries, sqlTrim)
	}
	c.mu.Unlock()
	return ctx
}

func (c *sqlStatementCounter) TraceQueryEnd(context.Context, *pgx.Conn, pgx.TraceQueryEndData) {}

// TestPaperScanWorksheetRepository_UNNESTBatchSQLAndIdempotency verifies against real PostgreSQL 16:
// 1. 100-page CreatePaperScanBatchWithPages runs in constant SQL count (<= 5 statements in 1 tx).
// 2. 100-page UpdatePaperScanPages runs in constant SQL count (<= 5 statements in 1 tx).
// 3. 50-student 100-page ConfirmPaperScanBatchSubmissions runs in constant SQL count (<= 5 statements in 1 tx)
//    and preserves idempotency (graded submissions are not overwritten; pending -> submitted).
// 4. RecoverStaleProcessingBatches safely transitions stuck 'processing' batches to 'draft' + 'fallback_manual'.
func TestPaperScanWorksheetRepository_UNNESTBatchSQLAndIdempotency(t *testing.T) {
	testDSN := strings.TrimSpace(os.Getenv("TEST_DATABASE_URL"))
	if testDSN == "" {
		t.Skip("TEST_DATABASE_URL is not set; skipping PostgreSQL 16 UNNEST batch integration test")
	}

	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()

	adminPool, err := db.OpenPostgres(ctx, db.PoolConfig{URL: testDSN, MaxConns: 2, MinConns: 1})
	if err != nil {
		t.Fatalf("OpenPostgres(admin): %v", err)
	}
	defer adminPool.Close()

	schemaName := fmt.Sprintf("test_ps_unnest_%d", time.Now().UTC().UnixNano())
	if _, err := adminPool.Exec(ctx, fmt.Sprintf(`CREATE SCHEMA "%s"`, schemaName)); err != nil {
		t.Fatalf("create isolated schema: %v", err)
	}
	t.Cleanup(func() {
		cleanupCtx, cleanupCancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cleanupCancel()
		_, _ = adminPool.Exec(cleanupCtx, fmt.Sprintf(`DROP SCHEMA IF EXISTS "%s" CASCADE`, schemaName))
	})

	counter := &sqlStatementCounter{}
	pgCfg, err := pgxpool.ParseConfig(testDSN)
	if err != nil {
		t.Fatalf("ParseConfig: %v", err)
	}
	pgCfg.MaxConns = 4
	pgCfg.MinConns = 1
	pgCfg.ConnConfig.RuntimeParams["search_path"] = schemaName
	pgCfg.ConnConfig.Tracer = counter

	pool, err := pgxpool.NewWithConfig(ctx, pgCfg)
	if err != nil {
		t.Fatalf("pgxpool.NewWithConfig: %v", err)
	}
	defer pool.Close()

	migrationsDir := filepath.Join("..", "..", "migrations")
	if _, err := db.RunMigrations(ctx, pool, migrationsDir); err != nil {
		t.Fatalf("RunMigrations: %v", err)
	}

	var classID, assignmentID string
	if err := pool.QueryRow(ctx, `SELECT id FROM grades_classes LIMIT 1`).Scan(&classID); err != nil {
		t.Fatalf("query seeded class: %v", err)
	}
	if err := pool.QueryRow(ctx, `SELECT id FROM assignments LIMIT 1`).Scan(&assignmentID); err != nil {
		t.Fatalf("query seeded assignment: %v", err)
	}

	// Create 50 students for the 50-student / 100-page test.
	studentIDs := make([]string, 50)
	for i := 0; i < 50; i++ {
		sid := fmt.Sprintf("stu_unnest_%02d", i+1)
		studentIDs[i] = sid
		if _, err := pool.Exec(ctx, `
			INSERT INTO users (id, school_id, email, role, display_name, display_name_en, status)
			VALUES ($1, 'sch_triedu_01', $2, 'student', $3, $4, 'active')
		`, sid, fmt.Sprintf("stu.unnest.%02d@trieduos.local", i+1), fmt.Sprintf("学生%02d", i+1), fmt.Sprintf("Student %02d", i+1)); err != nil {
			t.Fatalf("insert student %s: %v", sid, err)
		}
	}

	// Pre-seed two existing submissions to verify archive idempotency:
	// - student 0 has a 'graded' submission (must NOT be downgraded to 'submitted').
	// - student 1 has a 'pending' submission (MUST transition to 'submitted').
	gradedSubID := "sub_existing_graded_01"
	pendingSubID := "sub_existing_pending_02"
	if _, err := pool.Exec(ctx, `
		INSERT INTO submissions (id, assignment_id, student_user_id, content, status, score, submitted_at)
		VALUES
			($1, $3, $4, 'old graded', 'graded', 88, NOW() - INTERVAL '1 day'),
			($2, $3, $5, 'old pending', 'pending', NULL, NULL)
	`, gradedSubID, pendingSubID, assignmentID, studentIDs[0], studentIDs[1]); err != nil {
		t.Fatalf("insert pre-existing submissions: %v", err)
	}

	repo := NewPaperScanWorksheetRepository(pool)

	// 1. CreatePaperScanBatchWithPages with 100 pages.
	batchID := "psb_unnest_100"
	pages := make([]PaperScanPageRecord, 100)
	for i := 0; i < 100; i++ {
		pages[i] = PaperScanPageRecord{
			ID:          fmt.Sprintf("psp_u_%03d", i+1),
			BatchID:     batchID,
			SchoolID:    "sch_triedu_01",
			PageIndex:   i,
			FileKey:     fmt.Sprintf("schools/sch_triedu_01/homework/page_%03d.jpg", i+1),
			Filename:    fmt.Sprintf("page_%03d.jpg", i+1),
			ContentType: "image/jpeg",
			MatchStatus: "unmatched",
			Candidates:  []PaperScanCandidate{},
		}
	}
	batch := PaperScanBatchRecord{
		ID:            batchID,
		SchoolID:      "sch_triedu_01",
		ClassID:       classID,
		AssignmentID:  assignmentID,
		TeacherUserID: "usr_teacher_01",
		Status:        "processing",
		TotalPages:    100,
		MatchedCount:  0,
		ArchivedCount: 0,
		OCRMode:       "vision",
	}

	counter.ResetAndEnable()
	if err := repo.CreatePaperScanBatchWithPages(ctx, batch, pages); err != nil {
		t.Fatalf("CreatePaperScanBatchWithPages(100): %v", err)
	}
	createCount, createSQLs := counter.DisableAndCount()
	if createCount > 5 {
		t.Fatalf("expected CreatePaperScanBatchWithPages(100) <= 5 SQL statements, got %d: %v", createCount, createSQLs)
	}

	loadedPages, err := repo.ListPaperScanPages(ctx, batchID)
	if err != nil || len(loadedPages) != 100 {
		t.Fatalf("expected 100 persisted pages, got %d (err=%v)", len(loadedPages), err)
	}

	// 2. UpdatePaperScanPages for all 100 pages (2 pages per student across 50 students).
	updates := make([]PaperScanPageUpdate, 100)
	for i := 0; i < 100; i++ {
		sid := studentIDs[i%50]
		updates[i] = PaperScanPageUpdate{
			PageID:           pages[i].ID,
			MatchedStudentID: &sid,
			MatchStatus:      "manual_assigned",
		}
	}

	counter.ResetAndEnable()
	if err := repo.UpdatePaperScanPages(ctx, batchID, updates); err != nil {
		t.Fatalf("UpdatePaperScanPages(100): %v", err)
	}
	updateCount, updateSQLs := counter.DisableAndCount()
	if updateCount > 5 {
		t.Fatalf("expected UpdatePaperScanPages(100) <= 5 SQL statements, got %d: %v", updateCount, updateSQLs)
	}

	updatedBatch, err := repo.GetPaperScanBatch(ctx, batchID)
	if err != nil || updatedBatch.MatchedCount != 100 {
		t.Fatalf("expected matchedCount=100 after bulk update, got %+v (err=%v)", updatedBatch, err)
	}

	// 3. ConfirmPaperScanBatchSubmissions for 50 students / 100 pages.
	loadedPages, err = repo.ListPaperScanPages(ctx, batchID)
	if err != nil {
		t.Fatalf("ListPaperScanPages: %v", err)
	}
	studentPages := make(map[string][]PaperScanPageRecord, 50)
	for _, pg := range loadedPages {
		if pg.MatchedStudentID != nil {
			studentPages[*pg.MatchedStudentID] = append(studentPages[*pg.MatchedStudentID], pg)
		}
	}

	counter.ResetAndEnable()
	archived, err := repo.ConfirmPaperScanBatchSubmissions(ctx, batchID, assignmentID, studentPages)
	if err != nil {
		t.Fatalf("ConfirmPaperScanBatchSubmissions(50 students, 100 pages): %v", err)
	}
	confirmCount, confirmSQLs := counter.DisableAndCount()
	if confirmCount > 5 {
		t.Fatalf("expected ConfirmPaperScanBatchSubmissions(50 students, 100 pages) <= 5 SQL statements, got %d: %v", confirmCount, confirmSQLs)
	}
	if len(archived) != 50 {
		t.Fatalf("expected 50 archived submissions, got %d", len(archived))
	}

	// Verify idempotency outcomes on graded vs pending vs newly created submissions.
	archivedByStudent := make(map[string]ArchivedPaperSubmission, len(archived))
	for _, a := range archived {
		archivedByStudent[a.StudentID] = a
	}
	if archivedByStudent[studentIDs[0]].SubmissionID != gradedSubID || archivedByStudent[studentIDs[0]].Created {
		t.Fatalf("expected student 0 to reuse graded submission %s with created=false, got %+v", gradedSubID, archivedByStudent[studentIDs[0]])
	}
	if archivedByStudent[studentIDs[1]].SubmissionID != pendingSubID || archivedByStudent[studentIDs[1]].Created {
		t.Fatalf("expected student 1 to reuse pending submission %s with created=false, got %+v", pendingSubID, archivedByStudent[studentIDs[1]])
	}
	if !archivedByStudent[studentIDs[2]].Created {
		t.Fatalf("expected student 2 submission to have created=true")
	}

	var status0, status1, status2 string
	if err := pool.QueryRow(ctx, `SELECT status FROM submissions WHERE id = $1`, gradedSubID).Scan(&status0); err != nil {
		t.Fatalf("query graded status: %v", err)
	}
	if status0 != "graded" {
		t.Fatalf("graded submission status must NOT be overwritten; got %q", status0)
	}
	if err := pool.QueryRow(ctx, `SELECT status FROM submissions WHERE id = $1`, pendingSubID).Scan(&status1); err != nil {
		t.Fatalf("query pending status: %v", err)
	}
	if status1 != "submitted" {
		t.Fatalf("pending submission status must transition to 'submitted'; got %q", status1)
	}
	if err := pool.QueryRow(ctx, `SELECT status FROM submissions WHERE id = $1`, archivedByStudent[studentIDs[2]].SubmissionID).Scan(&status2); err != nil {
		t.Fatalf("query new submission status: %v", err)
	}
	if status2 != "submitted" {
		t.Fatalf("new submission status must be 'submitted'; got %q", status2)
	}

	// Verify all 100 pages were linked to their student's submission.
	linkedPages, err := repo.ListPaperScanPages(ctx, batchID)
	if err != nil {
		t.Fatalf("ListPaperScanPages after confirm: %v", err)
	}
	for _, pg := range linkedPages {
		if pg.SubmissionID == nil || *pg.SubmissionID == "" {
			t.Fatalf("expected page %s to have submission_id linked", pg.ID)
		}
	}

	// 4. Verify RecoverStaleProcessingBatches converges only stale 'processing' batches.
	staleBatchID := "psb_stale_01"
	freshBatchID := "psb_fresh_02"
	if _, err := pool.Exec(ctx, `
		INSERT INTO paper_scan_batches (id, school_id, class_id, assignment_id, teacher_user_id, status, total_pages, matched_count, archived_count, ocr_mode, updated_at)
		VALUES
			($1, 'sch_triedu_01', $3, $4, 'usr_teacher_01', 'processing', 5, 0, 0, 'vision', NOW() - INTERVAL '30 minutes'),
			($2, 'sch_triedu_01', $3, $4, 'usr_teacher_01', 'processing', 5, 0, 0, 'vision', NOW())
	`, staleBatchID, freshBatchID, classID, assignmentID); err != nil {
		t.Fatalf("insert processing batches for recovery test: %v", err)
	}

	recovered, err := repo.RecoverStaleProcessingBatches(ctx, time.Now().UTC().Add(-10*time.Minute))
	if err != nil {
		t.Fatalf("RecoverStaleProcessingBatches: %v", err)
	}
	if recovered != 1 {
		t.Fatalf("expected 1 stale batch recovered, got %d", recovered)
	}
	staleRec, err := repo.GetPaperScanBatch(ctx, staleBatchID)
	if err != nil || staleRec.Status != "draft" || staleRec.OCRMode != "fallback_manual" {
		t.Fatalf("expected stale batch to be draft/fallback_manual, got %+v (err=%v)", staleRec, err)
	}
	freshRec, err := repo.GetPaperScanBatch(ctx, freshBatchID)
	if err != nil || freshRec.Status != "processing" {
		t.Fatalf("expected fresh batch to remain processing, got %+v (err=%v)", freshRec, err)
	}
}
