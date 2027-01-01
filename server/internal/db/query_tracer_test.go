package db_test

import (
	"bytes"
	"context"
	"encoding/json"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jiangfengwhu/TriEduOS/server/internal/db"
	"github.com/jiangfengwhu/TriEduOS/server/internal/observability"
)

type dbSyncBuffer struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (b *dbSyncBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.Write(p)
}

func (b *dbSyncBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.String()
}

func parseDBJSONLogs(raw string) []map[string]any {
	var out []map[string]any
	for line := range strings.SplitSeq(raw, "\n") {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		var m map[string]any
		if json.Unmarshal([]byte(line), &m) == nil {
			out = append(out, m)
		}
	}
	return out
}

func TestSlowQueryTracer_LogsSlowAndFailedQueriesWithoutBoundArgs(t *testing.T) {
	logBuf := &dbSyncBuffer{}
	observability.InitLogger("production", "info", logBuf)

	tracer := db.NewSlowQueryTracer(15*time.Millisecond, observability.RedactString)

	// 1. Fast successful query should not emit a warning log.
	fastCtx := observability.WithRequestID(context.Background(), "req-sql-fast-1")
	fastCtx = tracer.TraceQueryStart(fastCtx, nil, pgx.TraceQueryStartData{
		SQL:  "SELECT id FROM users WHERE id = $1",
		Args: []any{"usr_fast_1"},
	})
	tracer.TraceQueryEnd(fastCtx, nil, pgx.TraceQueryEndData{})
	if strings.TrimSpace(logBuf.String()) != "" {
		t.Fatalf("expected no log for fast successful query, got:\n%s", logBuf.String())
	}

	// 2. Slow query emits redacted WARN log with request_id/trace_id and never logs Args.
	secretArg := "13812345678-bound-secret-student"
	secretInline := "sk-live-secret-999999999999"
	slowCtx := observability.WithRequestID(context.Background(), "req-sql-slow-1")
	slowCtx = tracer.TraceQueryStart(slowCtx, nil, pgx.TraceQueryStartData{
		SQL:  "SELECT *\n  FROM users\n  WHERE email = 'teacher@school.edu.cn' AND api_key = '" + secretInline + "' AND id = $1",
		Args: []any{secretArg},
	})
	time.Sleep(25 * time.Millisecond)
	tracer.TraceQueryEnd(slowCtx, nil, pgx.TraceQueryEndData{})

	// 3. Failed query emits WARN log with error_type, request_id/trace_id, and never logs Args.
	errCtx := observability.WithRequestID(context.Background(), "req-sql-err-1")
	errCtx = tracer.TraceQueryStart(errCtx, nil, pgx.TraceQueryStartData{
		SQL:  "UPDATE submissions SET score = $1 WHERE id = $2",
		Args: []any{98, "sensitive-arg-value-xyz"},
	})
	tracer.TraceQueryEnd(errCtx, nil, pgx.TraceQueryEndData{
		Err: &pgconn.PgError{
			Code:    "40P01",
			Message: "deadlock detected for alice@demo.com",
		},
	})

	raw := logBuf.String()
	for _, forbidden := range []string{secretArg, secretInline, "teacher@school.edu.cn", "sensitive-arg-value-xyz", "alice@demo.com"} {
		if strings.Contains(raw, forbidden) {
			t.Fatalf("SlowQueryTracer leaked sensitive value %q in logs:\n%s", forbidden, raw)
		}
	}

	entries := parseDBJSONLogs(raw)
	if len(entries) != 2 {
		t.Fatalf("expected 2 warning log entries (1 slow, 1 error), got %d:\n%s", len(entries), raw)
	}

	slowEntry := entries[0]
	if slowEntry["msg"] != "pg_slow_query" || slowEntry["level"] != "WARN" {
		t.Fatalf("unexpected slow query log entry: %+v", slowEntry)
	}
	if slowEntry["request_id"] != "req-sql-slow-1" || slowEntry["trace_id"] != "req-sql-slow-1" {
		t.Fatalf("expected request_id/trace_id on slow query log, got: %+v", slowEntry)
	}
	if slowEntry["slow_query"] != true {
		t.Fatalf("expected slow_query=true, got: %+v", slowEntry)
	}

	errEntry := entries[1]
	if errEntry["msg"] != "pg_query_error" || errEntry["level"] != "WARN" {
		t.Fatalf("unexpected failed query log entry: %+v", errEntry)
	}
	if errEntry["request_id"] != "req-sql-err-1" || errEntry["trace_id"] != "req-sql-err-1" {
		t.Fatalf("expected request_id/trace_id on failed query log, got: %+v", errEntry)
	}
	if errEntry["error_type"] != "pg_40P01" {
		t.Fatalf("expected error_type=pg_40P01, got: %+v", errEntry)
	}
}

func TestSlowQueryTracer_BuiltinRedactsBasicAuthAndClaimCode(t *testing.T) {
	logBuf := &dbSyncBuffer{}
	observability.InitLogger("production", "info", logBuf)

	// Explicitly omit external sanitizer to exercise built-in redactSQLText in postgres.go.
	tracer := db.NewSlowQueryTracer(10 * time.Millisecond)

	errCtx := observability.WithRequestID(context.Background(), "req-sql-redact-basic-claim")
	errCtx = tracer.TraceQueryStart(errCtx, nil, pgx.TraceQueryStartData{
		SQL: "SELECT id FROM roster_claims WHERE claim_code = 'CLM-SQL-111' AND claim-code='CLM-SQL-222' AND claimcode=CLM-SQL-333",
	})
	tracer.TraceQueryEnd(errCtx, nil, pgx.TraceQueryEndData{
		Err: &pgconn.PgError{
			Code:    "28P01",
			Message: "upstream auth failed: Authorization: Basic dXNlcjpwYXNz claim_code=CLM-ERR-999 claim-code:CLM-ERR-888 claimcode=CLM-ERR-777",
		},
	})

	raw := logBuf.String()
	for _, forbidden := range []string{
		"dXNlcjpwYXNz",
		"CLM-SQL-111",
		"CLM-SQL-222",
		"CLM-SQL-333",
		"CLM-ERR-999",
		"CLM-ERR-888",
		"CLM-ERR-777",
	} {
		if strings.Contains(raw, forbidden) {
			t.Fatalf("built-in SlowQueryTracer leaked sensitive value %q in logs:\n%s", forbidden, raw)
		}
	}

	entries := parseDBJSONLogs(raw)
	if len(entries) != 1 {
		t.Fatalf("expected 1 pg_query_error log entry, got %d:\n%s", len(entries), raw)
	}
	if entries[0]["msg"] != "pg_query_error" || entries[0]["request_id"] != "req-sql-redact-basic-claim" {
		t.Fatalf("unexpected log entry: %+v", entries[0])
	}
}
