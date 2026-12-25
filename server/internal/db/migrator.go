package db

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"github.com/jackc/pgx/v5/pgxpool"
)

// migrationLockID is a fixed advisory lock key preventing concurrent migration races across instances.
const migrationLockID int64 = 7482910462819

const createMigrationsTableSQL = `
CREATE TABLE IF NOT EXISTS schema_migrations (
  version TEXT PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
`

// MigrationResult summarizes a migration run.
type MigrationResult struct {
	Applied []string
	Skipped []string
	Total   int
}

// ListMigrationFiles returns all *.sql filenames in migrationsDir sorted lexicographically.
func ListMigrationFiles(migrationsDir string) ([]string, error) {
	entries, err := os.ReadDir(migrationsDir)
	if err != nil {
		return nil, fmt.Errorf("read migrations directory %q: %w", migrationsDir, err)
	}

	var files []string
	for _, entry := range entries {
		if entry.IsDir() {
			continue
		}
		name := entry.Name()
		if strings.HasSuffix(strings.ToLower(name), ".sql") {
			files = append(files, name)
		}
	}
	sort.Strings(files)
	return files, nil
}

// RunMigrations scans migrationsDir for *.sql files, sorts them lexicographically by filename,
// and executes any unapplied migrations idempotently inside PostgreSQL transactions while
// tracking applied versions in schema_migrations.
func RunMigrations(ctx context.Context, pool *pgxpool.Pool, migrationsDir string) (*MigrationResult, error) {
	if pool == nil {
		return nil, fmt.Errorf("database pool is nil")
	}

	files, err := ListMigrationFiles(migrationsDir)
	if err != nil {
		return nil, err
	}

	conn, err := pool.Acquire(ctx)
	if err != nil {
		return nil, fmt.Errorf("acquire postgres connection for migrations: %w", err)
	}
	defer conn.Release()

	if _, err := conn.Exec(ctx, "SELECT pg_advisory_lock($1)", migrationLockID); err != nil {
		return nil, fmt.Errorf("acquire migration advisory lock: %w", err)
	}
	defer func() {
		_, _ = conn.Exec(context.Background(), "SELECT pg_advisory_unlock($1)", migrationLockID)
	}()

	if _, err := conn.Exec(ctx, createMigrationsTableSQL); err != nil {
		return nil, fmt.Errorf("create schema_migrations table: %w", err)
	}

	appliedSet, err := loadAppliedMigrations(ctx, conn)
	if err != nil {
		return nil, err
	}

	result := &MigrationResult{
		Total: len(files),
	}

	for _, name := range files {
		if appliedSet[name] {
			result.Skipped = append(result.Skipped, name)
			continue
		}

		fullPath := filepath.Join(migrationsDir, name)
		rawSQL, err := os.ReadFile(fullPath)
		if err != nil {
			return nil, fmt.Errorf("read migration %s: %w", name, err)
		}

		if err := applySingleMigration(ctx, conn, name, string(rawSQL)); err != nil {
			return nil, fmt.Errorf("apply migration %s: %w", name, err)
		}

		result.Applied = append(result.Applied, name)
	}

	return result, nil
}

func loadAppliedMigrations(ctx context.Context, conn *pgxpool.Conn) (map[string]bool, error) {
	rows, err := conn.Query(ctx, "SELECT version FROM schema_migrations")
	if err != nil {
		return nil, fmt.Errorf("query applied migrations: %w", err)
	}
	defer rows.Close()

	applied := make(map[string]bool)
	for rows.Next() {
		var version string
		if err := rows.Scan(&version); err != nil {
			return nil, fmt.Errorf("scan applied migration version: %w", err)
		}
		applied[version] = true
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate applied migrations: %w", err)
	}
	return applied, nil
}

func applySingleMigration(ctx context.Context, conn *pgxpool.Conn, version, sqlContent string) error {
	tx, err := conn.Begin(ctx)
	if err != nil {
		return fmt.Errorf("begin transaction: %w", err)
	}

	// Passing no query arguments uses PostgreSQL's simple query protocol, allowing
	// multi-statement migration scripts (DDL + functions + triggers + seed inserts) in one tx.
	if _, err := tx.Exec(ctx, sqlContent); err != nil {
		_ = tx.Rollback(ctx)
		return fmt.Errorf("execute sql: %w", err)
	}

	if _, err := tx.Exec(
		ctx,
		"INSERT INTO schema_migrations (version, applied_at) VALUES ($1, NOW())",
		version,
	); err != nil {
		_ = tx.Rollback(ctx)
		return fmt.Errorf("record schema_migrations entry: %w", err)
	}

	if err := tx.Commit(ctx); err != nil {
		return fmt.Errorf("commit transaction: %w", err)
	}

	return nil
}
