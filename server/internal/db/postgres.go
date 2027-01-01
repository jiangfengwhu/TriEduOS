package db

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

const (
	// DefaultSlowQueryThreshold is the default PostgreSQL query latency threshold above which
	// SlowQueryTracer emits a redacted warning log.
	DefaultSlowQueryThreshold = 500 * time.Millisecond
	defaultSlowQuerySQLBytes  = 512
	defaultSlowQueryErrBytes  = 1024
)

var (
	reSQLDSNCredentials = regexp.MustCompile(`([a-zA-Z][a-zA-Z0-9+.-]*://)([^/\s:@]*):([^/\s@]+)@`)
	reSQLBearerToken    = regexp.MustCompile(`(?i)\bBearer\s+[A-Za-z0-9\-._~+/]+=*`)
	reSQLBasicAuth      = regexp.MustCompile(`(?i)\b((?:proxy[-_])?authorization\s*[:=]\s*)Basic\s+[A-Za-z0-9\-._~+/]+=*`)
	reSQLJWT            = regexp.MustCompile(`\beyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\b`)
	reSQLAPIKey         = regexp.MustCompile(`\b(?:sk-[A-Za-z0-9_-]{12,}|re_[A-Za-z0-9_-]{12,}|AIza[0-9A-Za-z\-_]{20,})\b`)
	reSQLKVSecret       = regexp.MustCompile(`(?i)\b(api[_-]?key|access[_-]?token|refresh[_-]?token|reset[_-]?token|jwt|token|password|passwd|pwd|secret|authorization|cookie|claim[_-]?code)\s*([:=])\s*(?:'[^'\r\n]+'|[^\s&,;"'\]\)]+)`)
	reSQLEmail          = regexp.MustCompile(`[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}`)
	reSQLCNPhone        = regexp.MustCompile(`(^|[^0-9])(1[3-9]\d{9})($|[^0-9])`)
	reSQLCNIDCard       = regexp.MustCompile(`(^|[^0-9])([1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[0-9Xx])($|[^0-9])`)
)

// PoolConfig configures the PostgreSQL 16 pgxpool connection pool.
type PoolConfig struct {
	URL                string
	MaxConns           int32
	MinConns           int32
	MaxConnLifetime    time.Duration
	MaxConnIdleTime    time.Duration
	HealthCheckPeriod  time.Duration
	SearchPath         string
	SlowQueryThreshold time.Duration
	// SQLSanitizer optionally overrides the built-in SQL/error redaction and truncation function
	// (for example, passing observability.RedactString from cmd/server).
	SQLSanitizer func(raw string, maxBytes int) string
}

type queryTraceContextKey struct{}

type queryTraceState struct {
	startedAt time.Time
	sql       string
}

// SlowQueryTracer is a lightweight pgx.QueryTracer that emits context-aware slog warnings
// for queries exceeding threshold or failing with an error. Bound parameter values (Args)
// are never captured or logged, and SQL text is redacted and truncated before logging.
type SlowQueryTracer struct {
	threshold   time.Duration
	maxSQLBytes int
	sanitizer   func(raw string, maxBytes int) string
	now         func() time.Time
}

var _ pgx.QueryTracer = (*SlowQueryTracer)(nil)

// NewSlowQueryTracer creates a SlowQueryTracer with the given slow-query threshold.
// If threshold <= 0, DefaultSlowQueryThreshold is used.
func NewSlowQueryTracer(threshold time.Duration, sanitizer ...func(raw string, maxBytes int) string) *SlowQueryTracer {
	if threshold <= 0 {
		threshold = DefaultSlowQueryThreshold
	}
	var san func(raw string, maxBytes int) string
	if len(sanitizer) > 0 {
		san = sanitizer[0]
	}
	return &SlowQueryTracer{
		threshold:   threshold,
		maxSQLBytes: defaultSlowQuerySQLBytes,
		sanitizer:   san,
		now:         time.Now,
	}
}

func (t *SlowQueryTracer) currentTime() time.Time {
	if t != nil && t.now != nil {
		return t.now()
	}
	return time.Now()
}

func (t *SlowQueryTracer) sanitize(raw string, maxBytes int) string {
	if t != nil && t.sanitizer != nil {
		return t.sanitizer(raw, maxBytes)
	}
	return redactSQLText(raw, maxBytes)
}

func (t *SlowQueryTracer) TraceQueryStart(ctx context.Context, _ *pgx.Conn, data pgx.TraceQueryStartData) context.Context {
	if ctx == nil {
		ctx = context.Background()
	}
	// Intentionally ignore data.Args so bound parameter values (potential PII/secrets) are never stored or logged.
	return context.WithValue(ctx, queryTraceContextKey{}, queryTraceState{
		startedAt: t.currentTime(),
		sql:       data.SQL,
	})
}

func (t *SlowQueryTracer) TraceQueryEnd(ctx context.Context, _ *pgx.Conn, data pgx.TraceQueryEndData) {
	if t == nil {
		return
	}
	if ctx == nil {
		ctx = context.Background()
	}
	state, _ := ctx.Value(queryTraceContextKey{}).(queryTraceState)
	var elapsed time.Duration
	if !state.startedAt.IsZero() {
		elapsed = max(t.currentTime().Sub(state.startedAt), 0)
	}

	isSlow := t.threshold > 0 && elapsed >= t.threshold
	if data.Err == nil && !isSlow {
		return
	}

	maxBytes := t.maxSQLBytes
	if maxBytes <= 0 {
		maxBytes = defaultSlowQuerySQLBytes
	}
	safeSQL := t.sanitizeSQLSummary(state.sql, maxBytes)

	attrs := []any{
		slog.String("sql", safeSQL),
		slog.Int64("duration_ms", elapsed.Milliseconds()),
		slog.Int64("threshold_ms", t.threshold.Milliseconds()),
		slog.Bool("slow_query", isSlow),
	}
	msg := "pg_slow_query"
	if data.Err != nil {
		msg = "pg_query_error"
		attrs = append(attrs,
			slog.String("error_type", classifyQueryErrorType(data.Err)),
			slog.String("error", t.sanitize(data.Err.Error(), defaultSlowQueryErrBytes)),
		)
	}
	slog.WarnContext(ctx, msg, attrs...)
}

func (t *SlowQueryTracer) sanitizeSQLSummary(rawSQL string, maxBytes int) string {
	trimmed := strings.TrimSpace(rawSQL)
	if trimmed == "" {
		return ""
	}
	compact := strings.Join(strings.Fields(trimmed), " ")
	return t.sanitize(compact, maxBytes)
}

func redactSQLText(s string, maxBytes int) string {
	if s == "" {
		return ""
	}
	out := reSQLDSNCredentials.ReplaceAllString(s, "${1}[REDACTED]@")
	out = reSQLBearerToken.ReplaceAllString(out, "Bearer [REDACTED]")
	out = reSQLBasicAuth.ReplaceAllString(out, "${1}[REDACTED]")
	out = reSQLJWT.ReplaceAllString(out, "[REDACTED_JWT]")
	out = reSQLAPIKey.ReplaceAllString(out, "[REDACTED_KEY]")
	out = reSQLKVSecret.ReplaceAllString(out, "${1}${2}[REDACTED]")
	out = reSQLEmail.ReplaceAllString(out, "[REDACTED_EMAIL]")
	out = reSQLCNPhone.ReplaceAllString(out, "${1}[REDACTED_PHONE]${3}")
	out = reSQLCNIDCard.ReplaceAllString(out, "${1}[REDACTED_IDCARD]${3}")
	if maxBytes > 0 {
		out = truncateSQLUTF8(out, maxBytes)
	}
	return out
}

func truncateSQLUTF8(s string, maxBytes int) string {
	if maxBytes <= 0 || len(s) <= maxBytes {
		return s
	}
	suffix := "...[truncated]"
	if maxBytes <= len(suffix) {
		return s[:maxBytes]
	}
	limit := maxBytes - len(suffix)
	for limit > 0 && !utf8.RuneStart(s[limit]) {
		limit--
	}
	return s[:limit] + suffix
}

func classifyQueryErrorType(err error) string {
	if err == nil {
		return ""
	}
	if pgErr, ok := errors.AsType[*pgconn.PgError](err); ok && pgErr != nil {
		if strings.TrimSpace(pgErr.Code) != "" {
			return "pg_" + strings.TrimSpace(pgErr.Code)
		}
		return "pg_error"
	}
	if errors.Is(err, context.DeadlineExceeded) {
		return "context_deadline_exceeded"
	}
	if errors.Is(err, context.Canceled) {
		return "context_canceled"
	}
	return fmt.Sprintf("%T", err)
}

// HealthChecker abstracts database health checks so HTTP handlers can be unit-tested without Postgres.
type HealthChecker interface {
	CheckHealth(ctx context.Context) error
}

// PoolHealthChecker adapts a *pgxpool.Pool to HealthChecker.
type PoolHealthChecker struct {
	Pool *pgxpool.Pool
}

// CheckHealth pings PostgreSQL and executes SELECT 1.
func (p PoolHealthChecker) CheckHealth(ctx context.Context) error {
	return CheckHealth(ctx, p.Pool)
}

// OpenPostgres creates a configured pgxpool.Pool and verifies connectivity with Ping.
func OpenPostgres(ctx context.Context, cfg PoolConfig) (*pgxpool.Pool, error) {
	trimmedURL := strings.TrimSpace(cfg.URL)
	if trimmedURL == "" {
		return nil, fmt.Errorf("DATABASE_URL must not be empty")
	}

	poolCfg, err := pgxpool.ParseConfig(trimmedURL)
	if err != nil {
		return nil, fmt.Errorf("parse postgres DATABASE_URL: %w", err)
	}

	if cfg.MaxConns > 0 {
		poolCfg.MaxConns = cfg.MaxConns
	}
	if cfg.MinConns >= 0 {
		poolCfg.MinConns = cfg.MinConns
	}
	if poolCfg.MaxConns > 0 && poolCfg.MinConns > poolCfg.MaxConns {
		poolCfg.MinConns = poolCfg.MaxConns
	}
	if cfg.MaxConnLifetime > 0 {
		poolCfg.MaxConnLifetime = cfg.MaxConnLifetime
	}
	if cfg.MaxConnIdleTime > 0 {
		poolCfg.MaxConnIdleTime = cfg.MaxConnIdleTime
	}
	if cfg.HealthCheckPeriod > 0 {
		poolCfg.HealthCheckPeriod = cfg.HealthCheckPeriod
	}
	if sp := strings.TrimSpace(cfg.SearchPath); sp != "" {
		if poolCfg.ConnConfig.RuntimeParams == nil {
			poolCfg.ConnConfig.RuntimeParams = make(map[string]string)
		}
		poolCfg.ConnConfig.RuntimeParams["search_path"] = sp
	}
	poolCfg.ConnConfig.Tracer = NewSlowQueryTracer(cfg.SlowQueryThreshold, cfg.SQLSanitizer)

	if ctx == nil {
		ctx = context.Background()
	}

	pool, err := pgxpool.NewWithConfig(ctx, poolCfg)
	if err != nil {
		return nil, fmt.Errorf("create postgres connection pool: %w", err)
	}

	pingCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	if err := pool.Ping(pingCtx); err != nil {
		pool.Close()
		return nil, fmt.Errorf("ping postgres database: %w", err)
	}

	return pool, nil
}

// CheckHealth verifies the PostgreSQL pool is reachable and responds to SELECT 1.
func CheckHealth(ctx context.Context, pool *pgxpool.Pool) error {
	if pool == nil {
		return fmt.Errorf("postgres pool is nil")
	}
	if err := pool.Ping(ctx); err != nil {
		return err
	}
	var one int
	if err := pool.QueryRow(ctx, "SELECT 1").Scan(&one); err != nil {
		return err
	}
	if one != 1 {
		return fmt.Errorf("unexpected health check result: %d", one)
	}
	return nil
}
