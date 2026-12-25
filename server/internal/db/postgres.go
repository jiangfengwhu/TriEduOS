package db

import (
	"context"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

// PoolConfig configures the PostgreSQL 16 pgxpool connection pool.
type PoolConfig struct {
	URL               string
	MaxConns          int32
	MinConns          int32
	MaxConnLifetime   time.Duration
	MaxConnIdleTime   time.Duration
	HealthCheckPeriod time.Duration
	SearchPath        string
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
