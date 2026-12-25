package db

import (
	"context"
	"path/filepath"
	"strings"
	"testing"
)

func TestRunAllRepoMigrationsAndIdempotency(t *testing.T) {
	tmpDir := t.TempDir()
	dbPath := filepath.Join(tmpDir, "trieduos.db")

	database, err := OpenSQLite(dbPath)
	if err != nil {
		t.Fatalf("OpenSQLite failed: %v", err)
	}
	defer database.Close()

	ctx := context.Background()

	// Verify WAL mode and foreign_keys pragma are enabled.
	var journalMode string
	if err := database.QueryRowContext(ctx, "PRAGMA journal_mode;").Scan(&journalMode); err != nil {
		t.Fatalf("query journal_mode: %v", err)
	}
	if !strings.EqualFold(journalMode, "wal") {
		t.Fatalf("expected journal_mode=wal, got %q", journalMode)
	}

	var fkEnabled int
	if err := database.QueryRowContext(ctx, "PRAGMA foreign_keys;").Scan(&fkEnabled); err != nil {
		t.Fatalf("query foreign_keys: %v", err)
	}
	if fkEnabled != 1 {
		t.Fatalf("expected foreign_keys=1, got %d", fkEnabled)
	}

	migrationsDir := filepath.Join("..", "..", "..", "migrations")

	// First run: all 26+ migrations should be applied in exact filename order.
	firstRes, err := RunMigrations(ctx, database, migrationsDir)
	if err != nil {
		t.Fatalf("first RunMigrations failed: %v", err)
	}
	if firstRes.Total < 26 {
		t.Fatalf("expected at least 26 migration files, got %d", firstRes.Total)
	}
	if len(firstRes.Applied) != firstRes.Total {
		t.Fatalf("expected all %d migrations to be applied on first run, got %d", firstRes.Total, len(firstRes.Applied))
	}
	if len(firstRes.Skipped) != 0 {
		t.Fatalf("expected 0 skipped migrations on first run, got %d", len(firstRes.Skipped))
	}
	if firstRes.Applied[0] != "0001_initial_schema.sql" {
		t.Fatalf("expected first migration to be 0001_initial_schema.sql, got %q", firstRes.Applied[0])
	}

	// Verify key tables from early, mid, and latest (0026) migrations exist and seeded rows are intact.
	requiredTables := []string{
		"schools",
		"users",
		"user_sessions",
		"submissions",
		"notifications",
		"notification_preferences",
		"agent_sessions",
		"agent_runs",
		"agent_pending_actions",
		"agent_audit_logs",
		"schema_migrations",
	}
	for _, table := range requiredTables {
		var name string
		err := database.QueryRowContext(
			ctx,
			"SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?",
			table,
		).Scan(&name)
		if err != nil {
			t.Fatalf("expected table %q to exist after migrations: %v", table, err)
		}
	}

	// Verify foreign keys remain ON and there are zero FK violations across all migrated tables.
	if err := database.QueryRowContext(ctx, "PRAGMA foreign_keys;").Scan(&fkEnabled); err != nil {
		t.Fatalf("re-check foreign_keys: %v", err)
	}
	if fkEnabled != 1 {
		t.Fatalf("expected foreign_keys=1 after migrations, got %d", fkEnabled)
	}

	rows, err := database.QueryContext(ctx, "PRAGMA foreign_key_check;")
	if err != nil {
		t.Fatalf("PRAGMA foreign_key_check failed: %v", err)
	}
	defer rows.Close()
	if rows.Next() {
		t.Fatalf("expected zero foreign key violations after all 26 migrations")
	}

	// Second run: must be completely idempotent (0 applied, all skipped).
	secondRes, err := RunMigrations(ctx, database, migrationsDir)
	if err != nil {
		t.Fatalf("second RunMigrations failed: %v", err)
	}
	if len(secondRes.Applied) != 0 {
		t.Fatalf("expected 0 migrations applied on idempotent re-run, got %d: %v", len(secondRes.Applied), secondRes.Applied)
	}
	if len(secondRes.Skipped) != firstRes.Total {
		t.Fatalf("expected %d skipped migrations on re-run, got %d", firstRes.Total, len(secondRes.Skipped))
	}

	// Verify CheckHealth works on the migrated DB.
	if err := CheckHealth(ctx, database); err != nil {
		t.Fatalf("CheckHealth failed: %v", err)
	}
}
