package db

import (
	"context"
	"database/sql"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"

	_ "modernc.org/sqlite"
)

// OpenSQLite opens a pure-Go SQLite database with WAL mode, foreign keys, and busy_timeout enabled.
func OpenSQLite(dbPath string) (*sql.DB, error) {
	trimmed := strings.TrimSpace(dbPath)
	if trimmed == "" {
		return nil, fmt.Errorf("sqlite path must not be empty")
	}

	isMemory := trimmed == ":memory:" || strings.HasPrefix(trimmed, "file::memory:")
	if !isMemory {
		dir := filepath.Dir(trimmed)
		if dir != "" && dir != "." {
			if err := os.MkdirAll(dir, 0o750); err != nil {
				return nil, fmt.Errorf("create sqlite parent directory %q: %w", dir, err)
			}
		}
	}

	dsn := buildSQLiteDSN(trimmed, isMemory)
	conn, err := sql.Open("sqlite", dsn)
	if err != nil {
		return nil, fmt.Errorf("open sqlite database: %w", err)
	}

	if isMemory {
		// Keep a single connection for in-memory SQLite so all queries share the same database instance.
		conn.SetMaxOpenConns(1)
		conn.SetMaxIdleConns(1)
	} else {
		conn.SetMaxOpenConns(4)
		conn.SetMaxIdleConns(4)
		conn.SetConnMaxLifetime(30 * time.Minute)
	}

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	if err := conn.PingContext(ctx); err != nil {
		_ = conn.Close()
		return nil, fmt.Errorf("ping sqlite database: %w", err)
	}

	// Explicitly verify and apply pragmas on the initial connection.
	if _, err := conn.ExecContext(ctx, `PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;`); err != nil {
		_ = conn.Close()
		return nil, fmt.Errorf("configure sqlite pragmas: %w", err)
	}
	if !isMemory {
		if _, err := conn.ExecContext(ctx, `PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;`); err != nil {
			_ = conn.Close()
			return nil, fmt.Errorf("enable sqlite WAL mode: %w", err)
		}
	}

	return conn, nil
}

func buildSQLiteDSN(dbPath string, isMemory bool) string {
	params := url.Values{}
	params.Add("_pragma", "foreign_keys(1)")
	params.Add("_pragma", "busy_timeout(5000)")
	if !isMemory {
		params.Add("_pragma", "journal_mode(WAL)")
		params.Add("_pragma", "synchronous(NORMAL)")
	}

	if strings.HasPrefix(dbPath, "file:") {
		sep := "?"
		if strings.Contains(dbPath, "?") {
			sep = "&"
		}
		return dbPath + sep + params.Encode()
	}
	if isMemory {
		return "file::memory:?" + params.Encode()
	}
	return "file:" + filepath.ToSlash(dbPath) + "?" + params.Encode()
}

// CheckHealth verifies the SQLite connection can execute a simple query.
func CheckHealth(ctx context.Context, db *sql.DB) error {
	if db == nil {
		return fmt.Errorf("database handle is nil")
	}
	if err := db.PingContext(ctx); err != nil {
		return err
	}
	var one int
	if err := db.QueryRowContext(ctx, "SELECT 1").Scan(&one); err != nil {
		return err
	}
	if one != 1 {
		return fmt.Errorf("unexpected health check result: %d", one)
	}
	return nil
}
