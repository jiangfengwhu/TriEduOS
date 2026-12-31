package db

import (
	"context"
	"fmt"
	"io/fs"
	"os"
	"slices"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	embeddedmigrations "github.com/jiangfengwhu/TriEduOS/server/migrations"
)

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

// ListMigrationFiles returns all *.sql migration filenames in fsys sorted lexicographically.
func ListMigrationFiles(fsys fs.FS) ([]string, error) {
	if fsys == nil {
		return nil, fmt.Errorf("migrations filesystem is nil")
	}
	entries, err := fs.ReadDir(fsys, ".")
	if err != nil {
		return nil, fmt.Errorf("read migrations directory: %w", err)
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
	slices.Sort(files)
	return files, nil
}

// RunMigrations scans migrationsDir for *.sql files and applies unapplied migrations
// atomically in PostgreSQL. If migrationsDir is empty, embedded server/migrations/*.sql is used.
func RunMigrations(ctx context.Context, pool *pgxpool.Pool, migrationsDir string) (*MigrationResult, error) {
	trimmed := strings.TrimSpace(migrationsDir)
	if trimmed == "" {
		return RunMigrationsFS(ctx, pool, embeddedmigrations.FS)
	}
	info, err := os.Stat(trimmed)
	if err != nil {
		return nil, fmt.Errorf("read migrations directory %q: %w", trimmed, err)
	}
	if !info.IsDir() {
		return nil, fmt.Errorf("migrations path %q is not a directory", trimmed)
	}
	return RunMigrationsFS(ctx, pool, os.DirFS(trimmed))
}

// RunMigrationsWithEmbeddedFallback runs migrations from migrationsDir when it exists,
// or falls back to the embedded server/migrations/*.sql filesystem.
func RunMigrationsWithEmbeddedFallback(ctx context.Context, pool *pgxpool.Pool, migrationsDir string) (*MigrationResult, string, error) {
	trimmed := strings.TrimSpace(migrationsDir)
	if trimmed != "" {
		if info, err := os.Stat(trimmed); err == nil && info.IsDir() {
			res, runErr := RunMigrationsFS(ctx, pool, os.DirFS(trimmed))
			return res, trimmed, runErr
		}
	}
	res, runErr := RunMigrationsFS(ctx, pool, embeddedmigrations.FS)
	return res, "embedded:server/migrations", runErr
}

// RunMigrationsFS scans fsys for *.sql files, sorts them lexicographically by filename,
// and executes any unapplied migrations idempotently inside per-file PostgreSQL transactions.
func RunMigrationsFS(ctx context.Context, pool *pgxpool.Pool, fsys fs.FS) (*MigrationResult, error) {
	if pool == nil {
		return nil, fmt.Errorf("postgres pool is nil")
	}
	if ctx == nil {
		ctx = context.Background()
	}

	files, err := ListMigrationFiles(fsys)
	if err != nil {
		return nil, err
	}

	conn, err := pool.Acquire(ctx)
	if err != nil {
		return nil, fmt.Errorf("acquire postgres connection for migrations: %w", err)
	}
	defer conn.Release()

	// Serialize concurrent migration runners targeting the same database+schema (e.g. multi-replica
	// startup or parallel Go test packages), while allowing distinct isolated schemas to migrate
	// concurrently without blocking each other.
	var lockKey int64
	if err := conn.QueryRow(
		ctx,
		`SELECT hashtextextended('trieduos_migrations:' || current_database() || '.' || COALESCE(current_schema(), 'public'), 0)`,
	).Scan(&lockKey); err != nil {
		return nil, fmt.Errorf("compute migration advisory lock key: %w", err)
	}
	if _, err := conn.Exec(ctx, `SELECT pg_advisory_lock($1)`, lockKey); err != nil {
		return nil, fmt.Errorf("acquire migration advisory lock: %w", err)
	}
	defer func() {
		unlockCtx, unlockCancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
		defer unlockCancel()
		if _, unlockErr := conn.Exec(unlockCtx, `SELECT pg_advisory_unlock($1)`, lockKey); unlockErr != nil {
			// Ensure a connection that failed to unlock is discarded rather than returned to the pool holding the lock.
			_ = conn.Conn().Close(unlockCtx)
		}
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

		rawSQL, err := fs.ReadFile(fsys, name)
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
	tx, err := conn.BeginTx(ctx, pgx.TxOptions{})
	if err != nil {
		return fmt.Errorf("begin transaction: %w", err)
	}
	defer func() {
		_ = tx.Rollback(ctx)
	}()

	if strings.TrimSpace(sqlContent) != "" {
		if _, err := tx.Exec(ctx, sqlContent); err != nil {
			return fmt.Errorf("execute sql: %w", err)
		}
	}

	if _, err := tx.Exec(
		ctx,
		"INSERT INTO schema_migrations (version, applied_at) VALUES ($1, NOW()) ON CONFLICT (version) DO NOTHING",
		version,
	); err != nil {
		return fmt.Errorf("record schema_migrations entry: %w", err)
	}

	if err := tx.Commit(ctx); err != nil {
		return fmt.Errorf("commit transaction: %w", err)
	}

	return nil
}
