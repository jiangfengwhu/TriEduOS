package db

import (
	"context"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"time"
)

func TestPostgresMigrationsManifestAndOrder(t *testing.T) {
	pgDir := filepath.Join("..", "..", "migrations")
	sqliteDir := filepath.Join("..", "..", "..", "migrations")

	pgFiles, err := ListMigrationFiles(pgDir)
	if err != nil {
		t.Fatalf("ListMigrationFiles(%q): %v", pgDir, err)
	}
	sqliteFiles, err := ListMigrationFiles(sqliteDir)
	if err != nil {
		t.Fatalf("ListMigrationFiles(%q): %v", sqliteDir, err)
	}

	if len(pgFiles) < 26 {
		t.Fatalf("expected at least 26 PostgreSQL migration files, got %d", len(pgFiles))
	}
	if len(pgFiles) != len(sqliteFiles) {
		t.Fatalf("expected PostgreSQL migrations count (%d) to match root migrations count (%d)", len(pgFiles), len(sqliteFiles))
	}

	namePattern := regexp.MustCompile(`^[0-9]{4}_[a-z0-9_]+\.sql$`)
	for i, name := range pgFiles {
		if !namePattern.MatchString(name) {
			t.Fatalf("migration filename %q does not match NNNN_name.sql convention", name)
		}
		if name != sqliteFiles[i] {
			t.Fatalf("migration order/name mismatch at index %d: pg=%q sqlite=%q", i, name, sqliteFiles[i])
		}
		expectedPrefix := fmt.Sprintf("%04d_", i+1)
		if !strings.HasPrefix(name, expectedPrefix) {
			t.Fatalf("migration at index %d expected prefix %q, got %q", i, expectedPrefix, name)
		}

		content, err := os.ReadFile(filepath.Join(pgDir, name))
		if err != nil {
			t.Fatalf("read %s: %v", name, err)
		}
		if strings.TrimSpace(string(content)) == "" {
			t.Fatalf("migration %s must not be empty", name)
		}
	}
}

func TestPostgresMigrationsDialectStaticCheck(t *testing.T) {
	pgDir := filepath.Join("..", "..", "migrations")
	files, err := ListMigrationFiles(pgDir)
	if err != nil {
		t.Fatalf("ListMigrationFiles: %v", err)
	}

	forbiddenPatterns := []struct {
		name string
		re   *regexp.Regexp
	}{
		{"SQLite PRAGMA", regexp.MustCompile(`(?i)\bPRAGMA\s+`)},
		{"SQLite AUTOINCREMENT", regexp.MustCompile(`(?i)\bAUTOINCREMENT\b`)},
		{"SQLite INSERT OR IGNORE", regexp.MustCompile(`(?i)\bINSERT\s+OR\s+IGNORE\b`)},
		{"SQLite strftime()", regexp.MustCompile(`(?i)\bstrftime\s*\(`)},
		{"SQLite datetime('now')", regexp.MustCompile(`(?i)\bdatetime\s*\(\s*'now'\s*\)`)},
		{"Destructive DROP TABLE submissions", regexp.MustCompile(`(?i)\bDROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?submissions\b`)},
		{"Destructive DROP TABLE notifications", regexp.MustCompile(`(?i)\bDROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?notifications\b`)},
	}

	var sawUpdatedAtFunction bool
	var sawOnConflictDoNothing bool
	var sawTimestamptz bool

	for _, name := range files {
		raw, err := os.ReadFile(filepath.Join(pgDir, name))
		if err != nil {
			t.Fatalf("read %s: %v", name, err)
		}
		sqlText := string(raw)

		for _, rule := range forbiddenPatterns {
			if rule.re.MatchString(sqlText) {
				t.Errorf("migration %s contains forbidden SQLite/destructive construct (%s)", name, rule.name)
			}
		}

		if strings.Contains(sqlText, "CREATE OR REPLACE FUNCTION set_updated_at()") {
			sawUpdatedAtFunction = true
		}
		if strings.Contains(sqlText, "ON CONFLICT DO NOTHING") {
			sawOnConflictDoNothing = true
		}
		if strings.Contains(sqlText, "TIMESTAMPTZ") {
			sawTimestamptz = true
		}
	}

	if !sawUpdatedAtFunction {
		t.Errorf("expected PostgreSQL set_updated_at() trigger function in server/migrations")
	}
	if !sawOnConflictDoNothing {
		t.Errorf("expected ON CONFLICT DO NOTHING in PostgreSQL seed migrations")
	}
	if !sawTimestamptz {
		t.Errorf("expected TIMESTAMPTZ columns in PostgreSQL migrations")
	}
}

func resolveTestPostgresURL(t *testing.T) string {
	t.Helper()
	if envURL := strings.TrimSpace(os.Getenv("TEST_DATABASE_URL")); envURL != "" {
		return envURL
	}
	// Probe default local PostgreSQL only with a very short timeout; skip gracefully if absent.
	defaultURL := "postgres://postgres:postgres@127.0.0.1:5432/postgres?sslmode=disable"
	ctx, cancel := context.WithTimeout(context.Background(), 500*time.Millisecond)
	defer cancel()
	pool, err := OpenPostgres(ctx, defaultURL, PoolOptions{MaxConns: 1, MinConns: 0})
	if err != nil {
		t.Skipf("skipping live PostgreSQL integration test: TEST_DATABASE_URL is not set and local PostgreSQL is unavailable (%v)", err)
	}
	pool.Close()
	return defaultURL
}

func withSearchPath(baseURL, schema string) (string, error) {
	u, err := url.Parse(baseURL)
	if err != nil {
		return "", err
	}
	q := u.Query()
	q.Set("search_path", schema)
	u.RawQuery = q.Encode()
	return u.String(), nil
}

func TestRunAllPostgresMigrationsAndIdempotency(t *testing.T) {
	baseURL := resolveTestPostgresURL(t)
	ctx := context.Background()

	adminPool, err := OpenPostgres(ctx, baseURL, PoolOptions{MaxConns: 2, MinConns: 0})
	if err != nil {
		t.Fatalf("OpenPostgres admin: %v", err)
	}
	defer adminPool.Close()

	schemaName := fmt.Sprintf("test_mig_%d", time.Now().UTC().UnixNano())
	if _, err := adminPool.Exec(ctx, fmt.Sprintf(`CREATE SCHEMA "%s"`, schemaName)); err != nil {
		t.Fatalf("create isolated test schema %s: %v", schemaName, err)
	}
	t.Cleanup(func() {
		dropCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		_, _ = adminPool.Exec(dropCtx, fmt.Sprintf(`DROP SCHEMA IF EXISTS "%s" CASCADE`, schemaName))
	})

	scopedURL, err := withSearchPath(baseURL, schemaName)
	if err != nil {
		t.Fatalf("withSearchPath: %v", err)
	}

	pool, err := OpenPostgres(ctx, scopedURL, PoolOptions{MaxConns: 4, MinConns: 1})
	if err != nil {
		t.Fatalf("OpenPostgres scoped: %v", err)
	}
	defer pool.Close()

	migrationsDir := filepath.Join("..", "..", "migrations")

	// First run: apply all 26+ PostgreSQL migrations in exact order.
	firstRes, err := RunMigrations(ctx, pool, migrationsDir)
	if err != nil {
		t.Fatalf("first RunMigrations failed: %v", err)
	}
	if firstRes.Total < 26 {
		t.Fatalf("expected at least 26 migration files, got %d", firstRes.Total)
	}
	if len(firstRes.Applied) != firstRes.Total {
		t.Fatalf("expected all %d migrations applied on first run, got %d", firstRes.Total, len(firstRes.Applied))
	}
	if len(firstRes.Skipped) != 0 {
		t.Fatalf("expected 0 skipped migrations on first run, got %d", len(firstRes.Skipped))
	}
	if firstRes.Applied[0] != "0001_initial_schema.sql" {
		t.Fatalf("expected first migration to be 0001_initial_schema.sql, got %q", firstRes.Applied[0])
	}

	// Verify key tables exist in the isolated schema.
	requiredTables := []string{
		"schools",
		"users",
		"user_sessions",
		"submissions",
		"lesson_plans",
		"student_mistakes",
		"textbooks",
		"textbook_chapters",
		"notifications",
		"notification_preferences",
		"leave_requests",
		"textbook_documents",
		"agent_sessions",
		"agent_runs",
		"agent_pending_actions",
		"agent_audit_logs",
		"schema_migrations",
	}
	for _, table := range requiredTables {
		var exists bool
		err := pool.QueryRow(
			ctx,
			`SELECT EXISTS (
				SELECT 1 FROM information_schema.tables
				WHERE table_schema = $1 AND table_name = $2
			)`,
			schemaName,
			table,
		).Scan(&exists)
		if err != nil || !exists {
			t.Fatalf("expected table %q to exist in schema %q (exists=%v, err=%v)", table, schemaName, exists, err)
		}
	}

	// Verify demo seed data was inserted properly.
	var userCount, textbookCount int
	if err := pool.QueryRow(ctx, "SELECT COUNT(*) FROM users").Scan(&userCount); err != nil || userCount < 6 {
		t.Fatalf("expected at least 6 seeded users, got %d (err=%v)", userCount, err)
	}
	if err := pool.QueryRow(ctx, "SELECT COUNT(*) FROM textbooks").Scan(&textbookCount); err != nil || textbookCount < 30 {
		t.Fatalf("expected seeded regional textbooks, got %d (err=%v)", textbookCount, err)
	}

	// Verify 0013 CHECK constraint update ('returned' status allowed on submissions).
	if _, err := pool.Exec(ctx, "UPDATE submissions SET status = 'returned', revision_count = 1 WHERE id = 'sub_03'"); err != nil {
		t.Fatalf("expected submissions status='returned' to be accepted after 0013 migration: %v", err)
	}

	// Verify 0026 CHECK constraint update ('agent' category allowed on notifications).
	if _, err := pool.Exec(ctx, `
		INSERT INTO notifications (id, school_id, user_id, role, category, title)
		VALUES ('ntf_test_agent', 'sch_triedu_01', 'usr_teacher_01', 'teacher', 'agent', 'Agent Ready')
	`); err != nil {
		t.Fatalf("expected notifications category='agent' to be accepted after 0026 migration: %v", err)
	}

	// Verify second run is 100% idempotent.
	secondRes, err := RunMigrations(ctx, pool, migrationsDir)
	if err != nil {
		t.Fatalf("second RunMigrations failed: %v", err)
	}
	if len(secondRes.Applied) != 0 {
		t.Fatalf("expected 0 applied on idempotent re-run, got %d: %v", len(secondRes.Applied), secondRes.Applied)
	}
	if len(secondRes.Skipped) != firstRes.Total {
		t.Fatalf("expected %d skipped on re-run, got %d", firstRes.Total, len(secondRes.Skipped))
	}

	// Verify CheckHealth works with pgxpool.Pool.
	if err := CheckHealth(ctx, pool); err != nil {
		t.Fatalf("CheckHealth failed: %v", err)
	}
}
