package db

import (
	"context"
	"fmt"
	"net/url"
	"os"
	"strings"
	"time"
)

// WithSearchPath returns a copy of rawDSN with PostgreSQL search_path set to schemaName.
// It supports both postgres:// / postgresql:// URLs and libpq keyword=value DSNs.
func WithSearchPath(rawDSN, schemaName string) (string, error) {
	trimmed := strings.TrimSpace(rawDSN)
	schema := strings.TrimSpace(schemaName)
	if trimmed == "" {
		return "", fmt.Errorf("DSN must not be empty")
	}
	if schema == "" {
		return trimmed, nil
	}

	if strings.HasPrefix(trimmed, "postgres://") || strings.HasPrefix(trimmed, "postgresql://") {
		parsed, err := url.Parse(trimmed)
		if err != nil {
			return "", fmt.Errorf("parse postgres DSN: %w", err)
		}
		q := parsed.Query()
		q.Set("search_path", schema)
		parsed.RawQuery = q.Encode()
		return parsed.String(), nil
	}

	fields := strings.Fields(trimmed)
	replaced := false
	for i, field := range fields {
		if strings.HasPrefix(field, "search_path=") {
			fields[i] = "search_path=" + schema
			replaced = true
			break
		}
	}
	if !replaced {
		fields = append(fields, "search_path="+schema)
	}
	return strings.Join(fields, " "), nil
}

// RunWithPackageTestSchema isolates a Go test package's default TEST_DATABASE_URL into a
// dedicated temporary PostgreSQL schema when TEST_DATABASE_URL is configured.
// Tests that explicitly create their own per-test schema and override SearchPath continue to
// work unchanged, while tests that connect directly to TEST_DATABASE_URL never collide with
// concurrently executing test packages on the shared public schema.
func RunWithPackageTestSchema(prefix string, run func() int) int {
	rawDSN := strings.TrimSpace(os.Getenv("TEST_DATABASE_URL"))
	if rawDSN == "" {
		return run()
	}

	safePrefix := sanitizeSchemaPrefix(prefix)
	schemaName := fmt.Sprintf("pkg_%s_%d_%d", safePrefix, os.Getpid(), time.Now().UTC().UnixNano())

	setupCtx, setupCancel := context.WithTimeout(context.Background(), 20*time.Second)
	adminPool, err := OpenPostgres(setupCtx, PoolConfig{
		URL:      rawDSN,
		MaxConns: 2,
		MinConns: 1,
	})
	if err != nil {
		setupCancel()
		fmt.Fprintf(os.Stderr, "RunWithPackageTestSchema(%s): OpenPostgres failed: %v\n", prefix, err)
		return 1
	}

	if _, err := adminPool.Exec(setupCtx, fmt.Sprintf(`CREATE SCHEMA "%s"`, schemaName)); err != nil {
		setupCancel()
		adminPool.Close()
		fmt.Fprintf(os.Stderr, "RunWithPackageTestSchema(%s): create schema %s failed: %v\n", prefix, schemaName, err)
		return 1
	}
	setupCancel()

	scopedDSN, err := WithSearchPath(rawDSN, schemaName)
	if err != nil {
		cleanupCtx, cleanupCancel := context.WithTimeout(context.Background(), 15*time.Second)
		_, _ = adminPool.Exec(cleanupCtx, fmt.Sprintf(`DROP SCHEMA IF EXISTS "%s" CASCADE`, schemaName))
		cleanupCancel()
		adminPool.Close()
		fmt.Fprintf(os.Stderr, "RunWithPackageTestSchema(%s): WithSearchPath failed: %v\n", prefix, err)
		return 1
	}

	_ = os.Setenv("TEST_DATABASE_URL", scopedDSN)
	exitCode := run()
	_ = os.Setenv("TEST_DATABASE_URL", rawDSN)

	cleanupCtx, cleanupCancel := context.WithTimeout(context.Background(), 30*time.Second)
	_, _ = adminPool.Exec(cleanupCtx, fmt.Sprintf(`DROP SCHEMA IF EXISTS "%s" CASCADE`, schemaName))
	cleanupCancel()
	adminPool.Close()

	return exitCode
}

func sanitizeSchemaPrefix(prefix string) string {
	var b strings.Builder
	for _, r := range strings.ToLower(strings.TrimSpace(prefix)) {
		if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') || r == '_' {
			b.WriteRune(r)
		}
	}
	if b.Len() == 0 {
		return "test"
	}
	return b.String()
}
