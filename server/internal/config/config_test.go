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
	if cfg.DBMaxConnIdleTime != DefaultDBMaxConnIdleTime {
		t.Fatalf("expected default DBMaxConnIdleTime %v, got %v", DefaultDBMaxConnIdleTime, cfg.DBMaxConnIdleTime)
	}
	if cfg.DBHealthCheckPeriod != DefaultDBHealthCheckPeriod {
		t.Fatalf("expected default DBHealthCheckPeriod %v, got %v", DefaultDBHealthCheckPeriod, cfg.DBHealthCheckPeriod)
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
	if len(cfg.CORSAllowOrigins) == 0 || cfg.CORSAllowOrigins[0] != "https://eduos.297782.xyz" {
		t.Fatalf("expected default CORS origins to start with https://eduos.297782.xyz, got %#v", cfg.CORSAllowOrigins)
	}
}

func TestLoadEnvOverrides(t *testing.T) {
	t.Setenv("LISTEN_ADDR", "")
	t.Setenv("PORT", "9090")
	t.Setenv("APP_ENV", "production")
	t.Setenv("APP_DOMAIN", "eduos.297782.xyz")
	t.Setenv("DATABASE_URL", "postgres://prod:secret@127.0.0.1:5432/trieduos_prod?sslmode=disable")
	t.Setenv("DB_MAX_CONNS", "32")
	t.Setenv("DB_MIN_CONNS", "4")
	t.Setenv("DB_MAX_CONN_LIFETIME", "45m")
	t.Setenv("DB_MAX_CONN_IDLE_TIME", "10m")
	t.Setenv("DB_HEALTH_CHECK_PERIOD", "30s")
	t.Setenv("MIGRATIONS_DIR", "/opt/trieduos/migrations")
	t.Setenv("STORAGE_DIR", "/var/lib/trieduos/storage")
	t.Setenv("STATIC_DIR", "/opt/trieduos/dist/client")
	t.Setenv("JWT_SECRET", "super-secret-prod-key")
	t.Setenv("CORS_ALLOW_ORIGINS", "https://eduos.297782.xyz, https://admin.eduos.297782.xyz")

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
	if cfg.DBMaxConns != 32 || cfg.DBMinConns != 4 {
		t.Fatalf("unexpected pool conns: max=%d min=%d", cfg.DBMaxConns, cfg.DBMinConns)
	}
	if cfg.DBMaxConnLifetime != 45*time.Minute || cfg.DBMaxConnIdleTime != 10*time.Minute || cfg.DBHealthCheckPeriod != 30*time.Second {
		t.Fatalf("unexpected pool durations: life=%v idle=%v hc=%v", cfg.DBMaxConnLifetime, cfg.DBMaxConnIdleTime, cfg.DBHealthCheckPeriod)
	}
	if cfg.JWTSecret != "super-secret-prod-key" {
		t.Fatalf("unexpected JWTSecret: %q", cfg.JWTSecret)
	}
	if len(cfg.CORSAllowOrigins) != 2 || cfg.CORSAllowOrigins[0] != "https://eduos.297782.xyz" || cfg.CORSAllowOrigins[1] != "https://admin.eduos.297782.xyz" {
		t.Fatalf("unexpected CORSAllowOrigins: %#v", cfg.CORSAllowOrigins)
	}
}

func TestLoadProductionDefaultCORS(t *testing.T) {
	t.Setenv("APP_ENV", "production")
	t.Setenv("APP_DOMAIN", "")
	t.Setenv("CORS_ALLOW_ORIGINS", "")

	cfg := Load()
	if cfg.AppDomain != "eduos.297782.xyz" {
		t.Fatalf("expected default AppDomain eduos.297782.xyz, got %q", cfg.AppDomain)
	}
	if len(cfg.CORSAllowOrigins) != 1 || cfg.CORSAllowOrigins[0] != "https://eduos.297782.xyz" {
		t.Fatalf("expected production default CORSAllowOrigins [https://eduos.297782.xyz], got %#v", cfg.CORSAllowOrigins)
	}
}

func TestLoadPoolInvalidValuesFallback(t *testing.T) {
	t.Setenv("DB_MAX_CONNS", "not-a-number")
	t.Setenv("DB_MIN_CONNS", "999")
	t.Setenv("DB_MAX_CONN_LIFETIME", "-5m")
	t.Setenv("DB_MAX_CONN_IDLE_TIME", "invalid")

	cfg := Load()
	if cfg.DBMaxConns != DefaultDBMaxConns {
		t.Fatalf("expected fallback DBMaxConns %d, got %d", DefaultDBMaxConns, cfg.DBMaxConns)
	}
	// MinConns capped to MaxConns
	if cfg.DBMinConns != cfg.DBMaxConns {
		t.Fatalf("expected DBMinConns capped to %d, got %d", cfg.DBMaxConns, cfg.DBMinConns)
	}
	if cfg.DBMaxConnLifetime != DefaultDBMaxConnLifetime {
		t.Fatalf("expected fallback DBMaxConnLifetime %v, got %v", DefaultDBMaxConnLifetime, cfg.DBMaxConnLifetime)
	}
	if cfg.DBMaxConnIdleTime != DefaultDBMaxConnIdleTime {
		t.Fatalf("expected fallback DBMaxConnIdleTime %v, got %v", DefaultDBMaxConnIdleTime, cfg.DBMaxConnIdleTime)
	}
}

func TestLoadMailConfigDefaultsAndSMTP(t *testing.T) {
	t.Setenv("MAIL_PROVIDER", "")
	t.Setenv("MAIL_FROM", "")
	t.Setenv("MAIL_FROM_ADDRESS", "")
	t.Setenv("APP_BASE_URL", "")
	t.Setenv("APP_DOMAIN", "school.example.edu")
	t.Setenv("MAIL_TIMEOUT", "")

	cfg := Load()
	if cfg.Mail.IsConfigured() {
		t.Fatalf("expected unconfigured mail by default")
	}
	if cfg.ResetPasswordBaseURL() != "https://school.example.edu" {
		t.Fatalf("expected base URL fallback https://school.example.edu, got %q", cfg.ResetPasswordBaseURL())
	}
	if cfg.Mail.Timeout != DefaultMailTimeout {
		t.Fatalf("expected default Mail.Timeout %v, got %v", DefaultMailTimeout, cfg.Mail.Timeout)
	}

	t.Setenv("MAIL_PROVIDER", "SMTP")
	t.Setenv("MAIL_FROM", "noreply@school.example.edu")
	t.Setenv("MAIL_FROM_NAME", "Starlight School")
	t.Setenv("APP_BASE_URL", "https://portal.school.example.edu/")
	t.Setenv("SMTP_HOST", "smtp.school.example.edu")
	t.Setenv("SMTP_PORT", "465")
	t.Setenv("SMTP_USER", "mailer")
	t.Setenv("SMTP_PASS", "super-secret")
	t.Setenv("MAIL_TIMEOUT", "2s")

	smtpCfg := Load()
	if !smtpCfg.Mail.IsConfigured() {
		t.Fatalf("expected SMTP mail config to be configured")
	}
	if smtpCfg.Mail.Provider != "smtp" {
		t.Fatalf("expected normalized provider smtp, got %q", smtpCfg.Mail.Provider)
	}
	if smtpCfg.ResetPasswordBaseURL() != "https://portal.school.example.edu" {
		t.Fatalf("expected trimmed APP_BASE_URL, got %q", smtpCfg.ResetPasswordBaseURL())
	}
	if !smtpCfg.Mail.SMTPUseTLS || smtpCfg.Mail.SMTPStartTLS {
		t.Fatalf("expected port 465 to default to implicit TLS (useTLS=true, startTLS=false), got useTLS=%v startTLS=%v", smtpCfg.Mail.SMTPUseTLS, smtpCfg.Mail.SMTPStartTLS)
	}
	if smtpCfg.Mail.Timeout != MinMailTimeout {
		t.Fatalf("expected MAIL_TIMEOUT=2s to clamp to MinMailTimeout %v, got %v", MinMailTimeout, smtpCfg.Mail.Timeout)
	}
}

func TestLoadMailConfigResendAndTimeoutClamp(t *testing.T) {
	t.Setenv("MAIL_PROVIDER", "resend")
	t.Setenv("MAIL_FROM_ADDRESS", "no-reply@trieduos.edu")
	t.Setenv("RESEND_API_KEY", "re_test_123456")
	t.Setenv("RESEND_BASE_URL", "https://resend.local/api/")
	t.Setenv("MAIL_TIMEOUT", "30s")

	cfg := Load()
	if !cfg.Mail.IsConfigured() {
		t.Fatalf("expected Resend mail config to be configured")
	}
	if cfg.Mail.ResendBaseURL != "https://resend.local/api" {
		t.Fatalf("expected trimmed ResendBaseURL, got %q", cfg.Mail.ResendBaseURL)
	}
	if cfg.Mail.Timeout != MaxMailTimeout {
		t.Fatalf("expected MAIL_TIMEOUT=30s to clamp to MaxMailTimeout %v, got %v", MaxMailTimeout, cfg.Mail.Timeout)
	}

	// Missing API key -> not configured
	t.Setenv("RESEND_API_KEY", "")
	if Load().Mail.IsConfigured() {
		t.Fatalf("expected Resend without API key to be unconfigured")
	}
}

