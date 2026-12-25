package db

import (
	"context"
	"database/sql"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"
)

const createMigrationsTableSQL = `
CREATE TABLE IF NOT EXISTS schema_migrations (
  version TEXT PRIMARY KEY,
  applied_at TEXT NOT NULL
);
`

var foreignKeysOffPattern = regexp.MustCompile(`(?i)PRAGMA\s+foreign_keys\s*=\s*(OFF|0)\b`)

// MigrationResult summarizes a migration run.
type MigrationResult struct {
	Applied []string
	Skipped []string
	Total   int
}

// RunMigrations scans migrationsDir for *.sql files, sorts them lexicographically by filename,
// and executes any unapplied migrations idempotently while recording them in schema_migrations.
func RunMigrations(ctx context.Context, database *sql.DB, migrationsDir string) (*MigrationResult, error) {
	if database == nil {
		return nil, fmt.Errorf("database handle is nil")
	}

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

	conn, err := database.Conn(ctx)
	if err != nil {
		return nil, fmt.Errorf("acquire sqlite connection for migrations: %w", err)
	}
	defer func() {
		_, _ = conn.ExecContext(context.Background(), "PRAGMA foreign_keys = ON;")
		_ = conn.Close()
	}()

	if _, err := conn.ExecContext(ctx, createMigrationsTableSQL); err != nil {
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

func loadAppliedMigrations(ctx context.Context, conn *sql.Conn) (map[string]bool, error) {
	rows, err := conn.QueryContext(ctx, "SELECT version FROM schema_migrations")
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

func applySingleMigration(ctx context.Context, conn *sql.Conn, version, sqlContent string) error {
	// SQLite ignores PRAGMA foreign_keys = OFF inside a transaction.
	// If a migration rebuilds a table with PRAGMA foreign_keys = OFF (e.g. 0013_submission_revision_state.sql),
	// toggle foreign keys outside the transaction and verify integrity after commit.
	disablesFK := foreignKeysOffPattern.MatchString(sqlContent)
	if disablesFK {
		if _, err := conn.ExecContext(ctx, "PRAGMA foreign_keys = OFF;"); err != nil {
			return fmt.Errorf("disable foreign keys before migration: %w", err)
		}
		defer func() {
			_, _ = conn.ExecContext(context.Background(), "PRAGMA foreign_keys = ON;")
		}()
	}

	tx, err := conn.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin transaction: %w", err)
	}

	if _, err := tx.ExecContext(ctx, sqlContent); err != nil {
		_ = tx.Rollback()
		return fmt.Errorf("execute sql: %w", err)
	}

	appliedAt := time.Now().UTC().Format("2006-01-02T15:04:05.000Z")
	if _, err := tx.ExecContext(
		ctx,
		"INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)",
		version,
		appliedAt,
	); err != nil {
		_ = tx.Rollback()
		return fmt.Errorf("record schema_migrations entry: %w", err)
	}

	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit transaction: %w", err)
	}

	if disablesFK {
		if _, err := conn.ExecContext(ctx, "PRAGMA foreign_keys = ON;"); err != nil {
			return fmt.Errorf("re-enable foreign keys after migration: %w", err)
		}
		if err := verifyForeignKeys(ctx, conn); err != nil {
			return err
		}
	}

	return nil
}

func verifyForeignKeys(ctx context.Context, conn *sql.Conn) error {
	rows, err := conn.QueryContext(ctx, "PRAGMA foreign_key_check;")
	if err != nil {
		return fmt.Errorf("foreign_key_check: %w", err)
	}
	defer rows.Close()

	if rows.Next() {
		var table, parent string
		var rowID, fkID sql.NullInt64
		if scanErr := rows.Scan(&table, &rowID, &parent, &fkID); scanErr != nil {
			return fmt.Errorf("foreign key violation detected after migration")
		}
		return fmt.Errorf("foreign key violation in table %q referencing %q (rowid=%d)", table, parent, rowID.Int64)
	}
	return rows.Err()
}
