package service

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/db"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

type recordedOERExec struct {
	sql  string
	args []any
}

type recordingOERTx struct {
	pgx.Tx
	calls   []recordedOERExec
	failAt  int
	failErr error
}

func (f *recordingOERTx) Exec(_ context.Context, sql string, arguments ...any) (pgconn.CommandTag, error) {
	if f.failAt > 0 && len(f.calls)+1 == f.failAt {
		return pgconn.CommandTag{}, f.failErr
	}
	argsCopy := make([]any, len(arguments))
	copy(argsCopy, arguments)
	f.calls = append(f.calls, recordedOERExec{sql: sql, args: argsCopy})
	return pgconn.NewCommandTag("INSERT"), nil
}

func makeSyntheticTalRecords(n int) []map[string]any {
	records := make([]map[string]any, n)
	for i := 0; i < n; i++ {
		records[i] = map[string]any{
			"problem":      fmt.Sprintf("已知方程 x + %d = %d，求 x 的值。", i, 2*i+1),
			"options":      []any{"A. 1", "B. 2", "C. 3", "D. 4"},
			"answer_value": "A",
			"difficulty":   "medium",
			"answer_analysis": []any{
				fmt.Sprintf("移项得 x = %d。", i+1),
			},
			"knowledge_point_routes": []any{"初中数学->一元一次方程"},
		}
	}
	return records
}

func TestPrepareOERQuestionRows(t *testing.T) {
	t.Run("EmptyAndNilRecords", func(t *testing.T) {
		rowsNil, err := prepareOERQuestionRows(nil, "math")
		if err != nil {
			t.Fatalf("unexpected error for nil records: %v", err)
		}
		if len(rowsNil) != 0 {
			t.Fatalf("expected 0 rows for nil records, got %d", len(rowsNil))
		}

		rowsEmpty, err := prepareOERQuestionRows([]map[string]any{}, "")
		if err != nil {
			t.Fatalf("unexpected error for empty records: %v", err)
		}
		if len(rowsEmpty) != 0 {
			t.Fatalf("expected 0 rows for empty records, got %d", len(rowsEmpty))
		}
	})

	t.Run("AllInvalidRecordsSkipped", func(t *testing.T) {
		records := []map[string]any{
			nil,
			{},
			{"problem": "   "},
			{"questionText": ""},
		}
		rows, err := prepareOERQuestionRows(records, "physics")
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if len(rows) != 0 {
			t.Fatalf("expected 0 rows when all records invalid, got %d", len(rows))
		}
	})

	t.Run("PreservesOriginalIndexAndNormalization", func(t *testing.T) {
		records := []map[string]any{
			{"problem": "First valid question", "locale": "en", "subjectCode": "physics"},
			nil,
			{"problem": "   "},
			{
				"problem":                "Fourth index question",
				"options":                []any{"A. 1", "B. 2"},
				"answer_value":           "B",
				"difficulty":             3.0,
				"explanation":            "Step-by-step",
				"knowledge_point_routes": []any{"Algebra->Linear"},
				"locale":                 "fr-FR",
			},
			{
				"qid":          "CUSTOM-99",
				"questionText": "Fifth index with custom qid",
			},
		}

		rows, err := prepareOERQuestionRows(records, "chemistry")
		if err != nil {
			t.Fatalf("prepareOERQuestionRows failed: %v", err)
		}
		if len(rows) != 3 {
			t.Fatalf("expected 3 valid rows, got %d", len(rows))
		}

		// Index 0 -> TAL-1, locale en, empty options/routes serialized as "[]"
		if rows[0].ExternalID != "TAL-1" {
			t.Fatalf("expected rows[0].ExternalID=TAL-1, got %q", rows[0].ExternalID)
		}
		if rows[0].SubjectCode != "physics" {
			t.Fatalf("expected rows[0].SubjectCode=physics, got %q", rows[0].SubjectCode)
		}
		if rows[0].Locale != "en" {
			t.Fatalf("expected rows[0].Locale=en, got %q", rows[0].Locale)
		}
		if rows[0].OptionsJSON != "[]" {
			t.Fatalf("expected empty options serialized as [], got %q", rows[0].OptionsJSON)
		}
		if rows[0].KnowledgePointRoutesJSON != "[]" {
			t.Fatalf("expected empty routes serialized as [], got %q", rows[0].KnowledgePointRoutesJSON)
		}

		// Index 3 -> TAL-4 (skips indices 1 and 2 while preserving original index)
		if rows[1].ExternalID != "TAL-4" {
			t.Fatalf("expected rows[1].ExternalID=TAL-4, got %q", rows[1].ExternalID)
		}
		if rows[1].Difficulty != "hard" {
			t.Fatalf("expected rows[1].Difficulty=hard, got %q", rows[1].Difficulty)
		}
		if rows[1].Locale != "zh-CN" {
			t.Fatalf("expected non-en locale normalized to zh-CN, got %q", rows[1].Locale)
		}
		if rows[1].OptionsJSON != `["A. 1","B. 2"]` {
			t.Fatalf("unexpected options JSON: %s", rows[1].OptionsJSON)
		}
		var decodedRoutes []string
		if err := json.Unmarshal([]byte(rows[1].KnowledgePointRoutesJSON), &decodedRoutes); err != nil {
			t.Fatalf("invalid routes JSON %q: %v", rows[1].KnowledgePointRoutesJSON, err)
		}
		if len(decodedRoutes) != 1 || decodedRoutes[0] != "Algebra->Linear" {
			t.Fatalf("unexpected decoded routes: %#v", decodedRoutes)
		}

		// Index 4 -> custom qid preserved
		if rows[2].ExternalID != "CUSTOM-99" {
			t.Fatalf("expected rows[2].ExternalID=CUSTOM-99, got %q", rows[2].ExternalID)
		}

		// Unique oerq_ IDs
		seen := make(map[string]struct{}, len(rows))
		for i, r := range rows {
			if !strings.HasPrefix(r.ID, "oerq_") {
				t.Fatalf("rows[%d].ID=%q missing oerq_ prefix", i, r.ID)
			}
			if _, dup := seen[r.ID]; dup {
				t.Fatalf("duplicate generated ID %q", r.ID)
			}
			seen[r.ID] = struct{}{}
		}
	})
}

func TestBuildOERQuestionInsertRow_DefaultsAndNilSlices(t *testing.T) {
	row, err := buildOERQuestionInsertRow(&NormalizedOERQuestion{
		ExternalID:           "TAL-10",
		SubjectCode:          "",
		Difficulty:           "easy",
		QuestionText:         "2 + 2 = ?",
		Options:              nil,
		AnswerKey:            "4",
		Explanation:          "basic addition",
		KnowledgePointRoutes: nil,
		Locale:               "ja-JP",
	}, "physics")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if row.SubjectCode != "physics" {
		t.Fatalf("expected fallback subject physics, got %q", row.SubjectCode)
	}
	if row.Locale != "zh-CN" {
		t.Fatalf("expected locale zh-CN, got %q", row.Locale)
	}
	if row.OptionsJSON != "[]" {
		t.Fatalf("expected nil options serialized as [], got %q", row.OptionsJSON)
	}
	if row.KnowledgePointRoutesJSON != "[]" {
		t.Fatalf("expected nil routes serialized as [], got %q", row.KnowledgePointRoutesJSON)
	}
}

func TestBulkInsertOERQuestions_BatchBoundaries(t *testing.T) {
	cases := []struct {
		name            string
		count           int
		expectedCalls   int
		expectedBatches []int
	}{
		{name: "Zero", count: 0, expectedCalls: 0, expectedBatches: nil},
		{name: "One", count: 1, expectedCalls: 1, expectedBatches: []int{1}},
		{name: "ExactBatch500", count: 500, expectedCalls: 1, expectedBatches: []int{500}},
		{name: "OverflowBatch501", count: 501, expectedCalls: 2, expectedBatches: []int{500, 1}},
		{name: "Scale5000", count: 5000, expectedCalls: 10, expectedBatches: []int{500, 500, 500, 500, 500, 500, 500, 500, 500, 500}},
	}

	now := time.Now().UTC()
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			rows, err := prepareOERQuestionRows(makeSyntheticTalRecords(tc.count), "math")
			if err != nil {
				t.Fatalf("prepareOERQuestionRows(%d): %v", tc.count, err)
			}
			tx := &recordingOERTx{}
			if err := bulkInsertOERQuestions(context.Background(), tx, "oer_testsrc01", rows, now); err != nil {
				t.Fatalf("bulkInsertOERQuestions(%d): %v", tc.count, err)
			}
			if len(tx.calls) != tc.expectedCalls {
				t.Fatalf("expected %d UNNEST exec calls for %d rows, got %d", tc.expectedCalls, tc.count, len(tx.calls))
			}

			totalInserted := 0
			for idx, call := range tx.calls {
				if !strings.Contains(call.sql, "INSERT INTO oer_questions") || !strings.Contains(call.sql, "FROM UNNEST(") {
					t.Fatalf("call %d missing expected UNNEST SQL: %s", idx, call.sql)
				}
				if len(call.args) != 12 {
					t.Fatalf("call %d expected 12 args (sourceID, now + 10 slices), got %d", idx, len(call.args))
				}
				if gotSrc, ok := call.args[0].(string); !ok || gotSrc != "oer_testsrc01" {
					t.Fatalf("call %d unexpected sourceID arg: %#v", idx, call.args[0])
				}
				ids, ok := call.args[2].([]string)
				if !ok {
					t.Fatalf("call %d arg[2] expected []string, got %T", idx, call.args[2])
				}
				if len(ids) != tc.expectedBatches[idx] {
					t.Fatalf("call %d expected batch size %d, got %d", idx, tc.expectedBatches[idx], len(ids))
				}
				// Verify all 10 column slices have matching length
				for argIdx := 2; argIdx < 12; argIdx++ {
					col, ok := call.args[argIdx].([]string)
					if !ok {
						t.Fatalf("call %d arg[%d] expected []string, got %T", idx, argIdx, call.args[argIdx])
					}
					if len(col) != len(ids) {
						t.Fatalf("call %d arg[%d] len=%d != batch len=%d", idx, argIdx, len(col), len(ids))
					}
				}
				totalInserted += len(ids)
			}
			if totalInserted != tc.count {
				t.Fatalf("expected total %d rows across batches, got %d", tc.count, totalInserted)
			}
		})
	}
}

func TestBulkInsertOERQuestions_BatchFailureStopsAndReturnsInternalError(t *testing.T) {
	rows, err := prepareOERQuestionRows(makeSyntheticTalRecords(1200), "math")
	if err != nil {
		t.Fatalf("prepareOERQuestionRows: %v", err)
	}
	tx := &recordingOERTx{
		failAt:  2,
		failErr: errors.New("simulated db failure on batch 2"),
	}
	err = bulkInsertOERQuestions(context.Background(), tx, "oer_fail01", rows, time.Now().UTC())
	if err == nil {
		t.Fatalf("expected error on batch 2 failure, got nil")
	}
	var apiErr *apierror.AppError
	if !errors.As(err, &apiErr) {
		t.Fatalf("expected *apierror.AppError, got %T: %v", err, err)
	}
	if apiErr.Status != http.StatusInternalServerError {
		t.Fatalf("expected HTTP 500, got %d", apiErr.Status)
	}
	if apiErr.Message != "Failed to insert OER question" {
		t.Fatalf("unexpected error message: %q", apiErr.Message)
	}
	// Batch 1 succeeded, batch 2 failed, batch 3 must not execute
	if len(tx.calls) != 1 {
		t.Fatalf("expected execution to stop after batch 1 (1 recorded call), got %d", len(tx.calls))
	}
}

func BenchmarkPrepareOERQuestionRows_5000(b *testing.B) {
	records := makeSyntheticTalRecords(5000)
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		rows, err := prepareOERQuestionRows(records, "math")
		if err != nil {
			b.Fatalf("prepareOERQuestionRows: %v", err)
		}
		if len(rows) != 5000 {
			b.Fatalf("expected 5000 rows, got %d", len(rows))
		}
	}
}

func TestImportOERSource_BatchedUNNEST_PG16(t *testing.T) {
	dsn := strings.TrimSpace(os.Getenv("TEST_DATABASE_URL"))
	if dsn == "" {
		t.Skip("TEST_DATABASE_URL not set; skipping PostgreSQL 16 OER batched import integration test")
	}

	ctx := context.Background()
	cfg, err := pgxpool.ParseConfig(dsn)
	if err != nil {
		t.Fatalf("parse pgx config: %v", err)
	}
	tracer := &sqlQueryTracer{}
	cfg.ConnConfig.Tracer = tracer
	pool, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		t.Fatalf("connect db: %v", err)
	}
	defer pool.Close()

	if _, err := db.RunMigrations(ctx, pool, "../../migrations"); err != nil {
		t.Fatalf("run migrations: %v", err)
	}

	var adminID, schoolID string
	if err := pool.QueryRow(ctx, `SELECT id, school_id FROM users LIMIT 1`).Scan(&adminID, &schoolID); err != nil {
		t.Fatalf("load demo user: %v", err)
	}
	adminUser := &auth.AuthUser{
		ID:       adminID,
		SchoolID: schoolID,
		Role:     "admin",
	}

	svc := NewTextbookService(repository.NewTextbookRepository(pool), repository.NewClassRepository(pool), nil)

	// 1. 1001 valid records + 2 invalid records -> 1 INSERT oer_sources + 3 UNNEST INSERT oer_questions (500+500+1), 0 UPDATE oer_sources.
	records := make([]map[string]any, 0, 1003)
	records = append(records, map[string]any{"problem": ""}) // invalid at index 0
	records = append(records, makeSyntheticTalRecords(1001)...)
	records = append(records, nil) // invalid at tail

	tracer.Reset()
	res, err := svc.ImportOERSource(ctx, adminUser, ImportOERSourceInput{
		Name:           "TAL-SCQ5K-Batch-PG16-Test",
		RepoURL:        "https://github.com/math-eval/TAL-SCQ5K",
		CodeLicense:    "MIT",
		ContentLicense: "MIT",
		SubjectCode:    "math",
		Format:         "tal_scq5k",
		Records:        records,
	})
	if err != nil {
		t.Fatalf("ImportOERSource(1001 valid): %v", err)
	}

	srcItem, ok := res["source"].(repository.OERSourceItem)
	if !ok {
		t.Fatalf("expected source repository.OERSourceItem, got %T", res["source"])
	}
	defer func() {
		_, _ = pool.Exec(ctx, `DELETE FROM oer_sources WHERE id = $1`, srcItem.ID)
	}()

	if gotCount, _ := res["importedCount"].(int); gotCount != 1001 {
		t.Fatalf("expected importedCount=1001, got %v", res["importedCount"])
	}
	if srcItem.ImportedCount != 1001 {
		t.Fatalf("expected source.ImportedCount=1001, got %d", srcItem.ImportedCount)
	}

	var sourceInserts, sourceUpdates, questionInserts int
	for _, q := range tracer.Snapshot() {
		if strings.Contains(q, "INSERT INTO oer_sources") {
			sourceInserts++
		}
		if strings.Contains(q, "UPDATE oer_sources") {
			sourceUpdates++
		}
		if strings.Contains(q, "INSERT INTO oer_questions") {
			questionInserts++
			if !strings.Contains(q, "UNNEST(") {
				t.Fatalf("expected UNNEST batch INSERT for oer_questions, got: %s", q)
			}
		}
	}
	if sourceInserts != 1 {
		t.Fatalf("expected 1 INSERT INTO oer_sources, got %d", sourceInserts)
	}
	if sourceUpdates != 0 {
		t.Fatalf("expected 0 UPDATE oer_sources, got %d", sourceUpdates)
	}
	if questionInserts != 3 {
		t.Fatalf("expected 3 UNNEST INSERT INTO oer_questions for 1001 rows, got %d", questionInserts)
	}

	var persistedCount int
	if err := pool.QueryRow(ctx, `SELECT COUNT(*) FROM oer_questions WHERE source_id = $1`, srcItem.ID).Scan(&persistedCount); err != nil {
		t.Fatalf("count persisted oer_questions: %v", err)
	}
	if persistedCount != 1001 {
		t.Fatalf("expected 1001 persisted oer_questions, got %d", persistedCount)
	}

	var storedImportedCount int
	if err := pool.QueryRow(ctx, `SELECT imported_count FROM oer_sources WHERE id = $1`, srcItem.ID).Scan(&storedImportedCount); err != nil {
		t.Fatalf("read oer_sources.imported_count: %v", err)
	}
	if storedImportedCount != 1001 {
		t.Fatalf("expected oer_sources.imported_count=1001, got %d", storedImportedCount)
	}

	// Verify first valid record preserved original index 1 -> TAL-2
	var firstExtID string
	if err := pool.QueryRow(ctx, `SELECT external_id FROM oer_questions WHERE source_id = $1 AND external_id = 'TAL-2' LIMIT 1`, srcItem.ID).Scan(&firstExtID); err != nil {
		t.Fatalf("expected TAL-2 external_id preserved after skipping index 0: %v", err)
	}

	// 2. Empty/all-invalid records -> 1 INSERT oer_sources with imported_count=0, 0 INSERT oer_questions.
	tracer.Reset()
	emptyRes, err := svc.ImportOERSource(ctx, adminUser, ImportOERSourceInput{
		Name:           "TAL-SCQ5K-Empty-PG16-Test",
		RepoURL:        "https://github.com/math-eval/TAL-SCQ5K",
		CodeLicense:    "MIT",
		ContentLicense: "MIT",
		SubjectCode:    "math",
		Records:        []map[string]any{nil, {"problem": "  "}},
	})
	if err != nil {
		t.Fatalf("ImportOERSource(all invalid): %v", err)
	}
	emptySrc := emptyRes["source"].(repository.OERSourceItem)
	defer func() {
		_, _ = pool.Exec(ctx, `DELETE FROM oer_sources WHERE id = $1`, emptySrc.ID)
	}()
	if emptySrc.ImportedCount != 0 {
		t.Fatalf("expected empty source ImportedCount=0, got %d", emptySrc.ImportedCount)
	}
	for _, q := range tracer.Snapshot() {
		if strings.Contains(q, "INSERT INTO oer_questions") || strings.Contains(q, "UPDATE oer_sources") {
			t.Fatalf("expected no oer_questions insert or oer_sources update for 0 valid records, got: %s", q)
		}
	}

	// 3. Rollback check: trigger CHECK constraint violation in batch 2 (difficulty invalid) via bulkInsertOERQuestions inside WithTxInternal.
	rollbackSourceID := auth.NewID("oer", 10)
	rollbackRows, err := prepareOERQuestionRows(makeSyntheticTalRecords(501), "math")
	if err != nil {
		t.Fatalf("prepareOERQuestionRows(501): %v", err)
	}
	rollbackRows[500].Difficulty = "invalid_difficulty_value"
	now := time.Now().UTC()
	txErr := repository.WithTxInternal(ctx, pool, "begin", "commit", func(tx pgx.Tx) error {
		if _, err := tx.Exec(
			ctx,
			`INSERT INTO oer_sources (id, name, repo_url, code_license, content_license, status, rejection_reason, imported_count, imported_by_user_id, created_at, updated_at)
			 VALUES ($1, 'Rollback-Test', '', 'MIT', 'MIT', 'approved', '', $2, $3, $4, $4)`,
			rollbackSourceID, len(rollbackRows), adminUser.ID, now,
		); err != nil {
			return err
		}
		return bulkInsertOERQuestions(ctx, tx, rollbackSourceID, rollbackRows, now)
	})
	if txErr == nil {
		_, _ = pool.Exec(ctx, `DELETE FROM oer_sources WHERE id = $1`, rollbackSourceID)
		t.Fatalf("expected rollback error on invalid difficulty in batch 2")
	}
	var rolledBackSources, rolledBackQuestions int
	_ = pool.QueryRow(ctx, `SELECT COUNT(*) FROM oer_sources WHERE id = $1`, rollbackSourceID).Scan(&rolledBackSources)
	_ = pool.QueryRow(ctx, `SELECT COUNT(*) FROM oer_questions WHERE source_id = $1`, rollbackSourceID).Scan(&rolledBackQuestions)
	if rolledBackSources != 0 || rolledBackQuestions != 0 {
		t.Fatalf("expected atomic rollback (0 sources, 0 questions), got sources=%d questions=%d", rolledBackSources, rolledBackQuestions)
	}
}
