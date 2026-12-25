package config

import (
	"testing"
	"time"
)

func TestLoadDefaults(t *testing.T) {
	t.Setenv("LISTEN_ADDR", "")
	t.Setenv("PORT", "")
	t.Setenv("APP_ENV", "")
	t.Setenv("APP_DOMAIN", "")
	t.Setenv("DATABASE_URL", "")
	t.Setenv("POSTGRES_URL", "")
	t.Setenv("DB_MAX_CONNS", "")
	t.Setenv("DB_MIN_CONNS", "")
	t.Setenv("DB_MAX_CONN_LIFETIME", "")
	t.Setenv("DB_MAX_CONN_IDLE_TIME", "")
	t.Setenv("DB_HEALTH_CHECK_PERIOD", "")
	t.Setenv("MIGRATIONS_DIR", "")
	t.Setenv("STORAGE_DIR", "")
	t.Setenv("STATIC_DIR", "")
	t.Setenv("JWT_SECRET", "")
	t.Setenv("SESSION_SECRET", "")
	t.Setenv("SESSION_COOKIE_NAME", "")
	t.Setenv("CORS_ALLOW_ORIGINS", "")

	cfg := Load()

	if cfg.ListenAddr != DefaultListenAddr {
		t.Fatalf("expected default ListenAddr %q, got %q", DefaultListenAddr, cfg.ListenAddr)
	}
	if cfg.AppEnv != DefaultAppEnv {
		t.Fatalf("expected default AppEnv %q, got %q", DefaultAppEnv, cfg.AppEnv)
	}
	if cfg.AppDomain != DefaultAppDomain {
		t.Fatalf("expected default AppDomain %q, got %q", DefaultAppDomain, cfg.AppDomain)
	}
	if cfg.DatabaseURL != DefaultDatabaseURL {
		t.Fatalf("expected default DatabaseURL %q, got %q", DefaultDatabaseURL, cfg.DatabaseURL)
	}
	if cfg.DBMaxConns != DefaultDBMaxConns {
		t.Fatalf("expected default DBMaxConns %d, got %d", DefaultDBMaxConns, cfg.DBMaxConns)
	}
	if cfg.DBMinConns != DefaultDBMinConns {
		t.Fatalf("expected default DBMinConns %d, got %d", DefaultDBMinConns, cfg.DBMinConns)
	}
	if cfg.DBMaxConnLifetime != DefaultDBMaxConnLifetime {
		t.Fatalf("expected default DBMaxConnLifetime %v, got %v", DefaultDBMaxConnLifetime, cfg.DBMaxConnLifetime)
	}
	if cfg.MigrationsDir != DefaultMigrationsDir {
		t.Fatalf("expected default MigrationsDir %q, got %q", DefaultMigrationsDir, cfg.MigrationsDir)
	}
	if cfg.StorageDir != DefaultStorageDir {
		t.Fatalf("expected default StorageDir %q, got %q", DefaultStorageDir, cfg.StorageDir)
	}
	if cfg.StaticDir != DefaultStaticDir {
		t.Fatalf("expected default StaticDir %q, got %q", DefaultStaticDir, cfg.StaticDir)
	}
	if cfg.SessionCookieName != DefaultSessionCookieName {
		t.Fatalf("expected default SessionCookieName %q, got %q", DefaultSessionCookieName, cfg.SessionCookieName)
	}
	if cfg.IsProduction() {
		t.Fatalf("expected IsProduction() to be false by default")
	}
	if len(cfg.CORSAllowOrigins) == 0 {
		t.Fatalf("expected default CORS origins to be populated")
	}
}

func TestLoadEnvOverrides(t *testing.T) {
	t.Setenv("LISTEN_ADDR", "")
	t.Setenv("PORT", "9090")
	t.Setenv("APP_ENV", "production")
	t.Setenv("APP_DOMAIN", "297782.xyz")
	t.Setenv("DATABASE_URL", "postgres://prod:secret@127.0.0.1:5432/trieduos_prod?sslmode=disable")
	t.Setenv("DB_MAX_CONNS", "30")
	t.Setenv("DB_MIN_CONNS", "5")
	t.Setenv("DB_MAX_CONN_LIFETIME", "45m")
	t.Setenv("DB_MAX_CONN_IDLE_TIME", "10m")
	t.Setenv("MIGRATIONS_DIR", "/opt/trieduos/migrations")
	t.Setenv("STORAGE_DIR", "/var/lib/trieduos/storage")
	t.Setenv("STATIC_DIR", "/opt/trieduos/dist/client")
	t.Setenv("JWT_SECRET", "super-secret-prod-key")
	t.Setenv("CORS_ALLOW_ORIGINS", "https://297782.xyz, https://www.297782.xyz")

	cfg := Load()

	if cfg.ListenAddr != ":9090" {
		t.Fatalf("expected ListenAddr :9090 from PORT, got %q", cfg.ListenAddr)
	}
	if !cfg.IsProduction() {
		t.Fatalf("expected IsProduction() to be true")
	}
	if cfg.DatabaseURL != "postgres://prod:secret@127.0.0.1:5432/trieduos_prod?sslmode=disable" {
		t.Fatalf("unexpected DatabaseURL: %q", cfg.DatabaseURL)
	}
	if cfg.DBMaxConns != 30 || cfg.DBMinConns != 5 {
		t.Fatalf("unexpected pool bounds: max=%d min=%d", cfg.DBMaxConns, cfg.DBMinConns)
	}
	if cfg.DBMaxConnLifetime != 45*time.Minute || cfg.DBMaxConnIdleTime != 10*time.Minute {
		t.Fatalf("unexpected pool durations: lifetime=%v idle=%v", cfg.DBMaxConnLifetime, cfg.DBMaxConnIdleTime)
	}
	if cfg.JWTSecret != "super-secret-prod-key" {
		t.Fatalf("unexpected JWTSecret: %q", cfg.JWTSecret)
	}
	if len(cfg.CORSAllowOrigins) != 2 || cfg.CORSAllowOrigins[0] != "https://297782.xyz" || cfg.CORSAllowOrigins[1] != "https://www.297782.xyz" {
		t.Fatalf("unexpected CORSAllowOrigins: %#v", cfg.CORSAllowOrigins)
	}
}
