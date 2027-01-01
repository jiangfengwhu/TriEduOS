package config

import (
	"bytes"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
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

func TestValidateProductionSecurityAndFlags(t *testing.T) {
	// 1. Development allows default JWT secret and enables demo login by default
	t.Setenv("APP_ENV", "development")
	t.Setenv("GIN_MODE", "")
	t.Setenv("JWT_SECRET", "")
	t.Setenv("SESSION_SECRET", "")
	t.Setenv("ENABLE_DEMO_LOGIN", "")
	t.Setenv("TRUSTED_PROXIES", "")

	devCfg := Load()
	if err := devCfg.ValidateProductionSecurity(); err != nil {
		t.Fatalf("development should allow default secret, got: %v", err)
	}
	if !devCfg.EnableDemoLogin {
		t.Fatalf("expected EnableDemoLogin=true in development by default")
	}
	if len(devCfg.TrustedProxies) != 0 {
		t.Fatalf("expected empty TrustedProxies by default, got %#v", devCfg.TrustedProxies)
	}

	// 2. Production with default JWT_SECRET -> must fail
	t.Setenv("APP_ENV", "production")
	t.Setenv("JWT_SECRET", "")
	prodDefaultCfg := Load()
	if err := prodDefaultCfg.ValidateProductionSecurity(); err == nil {
		t.Fatalf("expected production with default JWT_SECRET to fail validation")
	}
	if prodDefaultCfg.EnableDemoLogin {
		t.Fatalf("expected EnableDemoLogin=false in production by default")
	}
	if !prodDefaultCfg.EnableSandboxTour {
		t.Fatalf("expected EnableSandboxTour=true in production by default")
	}

	// 2b. Production with explicit ENABLE_SANDBOX_TOUR=false -> disables sandbox tour
	t.Setenv("ENABLE_SANDBOX_TOUR", "false")
	prodDisabledSandboxCfg := Load()
	if prodDisabledSandboxCfg.EnableSandboxTour {
		t.Fatalf("expected ENABLE_SANDBOX_TOUR=false to disable sandbox tour in production")
	}
	t.Setenv("ENABLE_SANDBOX_TOUR", "")

	// 3. Production with short (<32 bytes) JWT_SECRET -> must fail
	t.Setenv("JWT_SECRET", "too-short-secret-123")
	if err := Load().ValidateProductionSecurity(); err == nil {
		t.Fatalf("expected production with <32 byte JWT_SECRET to fail validation")
	}

	// 4. GIN_MODE=release with default JWT_SECRET -> also treated as production and must fail
	t.Setenv("APP_ENV", "development")
	t.Setenv("GIN_MODE", "release")
	t.Setenv("JWT_SECRET", DefaultJWTSecret)
	releaseCfg := Load()
	if !releaseCfg.IsProduction() {
		t.Fatalf("expected GIN_MODE=release to report IsProduction()=true")
	}
	if err := releaseCfg.ValidateProductionSecurity(); err == nil {
		t.Fatalf("expected GIN_MODE=release with default JWT_SECRET to fail validation")
	}

	// 5. Production with strong >=32-byte JWT_SECRET, explicit ENABLE_DEMO_LOGIN=true, ENABLE_SANDBOX_TOUR=true, and TRUSTED_PROXIES
	t.Setenv("APP_ENV", "production")
	t.Setenv("GIN_MODE", "")
	t.Setenv("JWT_SECRET", "0123456789abcdef0123456789abcdef-strong-prod-secret")
	t.Setenv("ENABLE_DEMO_LOGIN", "true")
	t.Setenv("ENABLE_SANDBOX_TOUR", "true")
	t.Setenv("TRUSTED_PROXIES", "127.0.0.1/32, 10.0.0.0/8")

	prodValidCfg := Load()
	if err := prodValidCfg.ValidateProductionSecurity(); err != nil {
		t.Fatalf("expected strong production secret to pass validation, got: %v", err)
	}
	if !prodValidCfg.EnableDemoLogin {
		t.Fatalf("expected ENABLE_DEMO_LOGIN=true to enable demo login in production")
	}
	if !prodValidCfg.EnableSandboxTour {
		t.Fatalf("expected ENABLE_SANDBOX_TOUR=true to enable sandbox tour in production")
	}
	if len(prodValidCfg.TrustedProxies) != 2 || prodValidCfg.TrustedProxies[0] != "127.0.0.1/32" || prodValidCfg.TrustedProxies[1] != "10.0.0.0/8" {
		t.Fatalf("unexpected TrustedProxies: %#v", prodValidCfg.TrustedProxies)
	}
}

func TestLoadObservabilityAlertConfigAndEnvTemplate(t *testing.T) {
	// 1. Defaults
	for _, k := range []string{
		"OBS_ALERT_WEBHOOK_URL",
		"OBS_ALERT_WEBHOOK_SECRET",
		"OBS_ALERT_COOLDOWN",
		"OBS_ALERT_5XX_WINDOW",
		"OBS_ALERT_5XX_THRESHOLD",
		"OBS_ALERT_CLIENT_WINDOW",
		"OBS_ALERT_CLIENT_THRESHOLD",
		"OBS_ALERT_DROP_THRESHOLD",
		"OBS_ALERT_HTTP_TIMEOUT",
	} {
		t.Setenv(k, "")
	}
	defCfg := Load()
	if defCfg.ObsAlert.WebhookURL != "" || defCfg.ObsAlert.WebhookSecret != "" {
		t.Fatalf("expected empty default webhook url/secret, got %+v", defCfg.ObsAlert)
	}
	if defCfg.ObsAlert.Cooldown != DefaultObsAlertCooldown ||
		defCfg.ObsAlert.ServerErrorWindow != DefaultObsAlert5xxWindow ||
		defCfg.ObsAlert.ServerErrorThreshold != DefaultObsAlert5xxThreshold ||
		defCfg.ObsAlert.ClientErrorWindow != DefaultObsAlertClientWindow ||
		defCfg.ObsAlert.ClientErrorThreshold != DefaultObsAlertClientThreshold ||
		defCfg.ObsAlert.DropThreshold != DefaultObsAlertDropThreshold ||
		defCfg.ObsAlert.HTTPTimeout != DefaultObsAlertHTTPTimeout {
		t.Fatalf("unexpected default ObsAlert config: %+v", defCfg.ObsAlert)
	}

	// 2. Valid overrides
	t.Setenv("OBS_ALERT_WEBHOOK_URL", "https://hooks.example.com/alerts")
	t.Setenv("OBS_ALERT_WEBHOOK_SECRET", "s3cr3t-key")
	t.Setenv("OBS_ALERT_COOLDOWN", "20m")
	t.Setenv("OBS_ALERT_5XX_WINDOW", "10m")
	t.Setenv("OBS_ALERT_5XX_THRESHOLD", "35")
	t.Setenv("OBS_ALERT_CLIENT_WINDOW", "8m")
	t.Setenv("OBS_ALERT_CLIENT_THRESHOLD", "18")
	t.Setenv("OBS_ALERT_DROP_THRESHOLD", "25")
	t.Setenv("OBS_ALERT_HTTP_TIMEOUT", "12s")

	ovCfg := Load()
	if ovCfg.ObsAlert.WebhookURL != "https://hooks.example.com/alerts" ||
		ovCfg.ObsAlert.WebhookSecret != "s3cr3t-key" ||
		ovCfg.ObsAlert.Cooldown != 20*time.Minute ||
		ovCfg.ObsAlert.ServerErrorWindow != 10*time.Minute ||
		ovCfg.ObsAlert.ServerErrorThreshold != 35 ||
		ovCfg.ObsAlert.ClientErrorWindow != 8*time.Minute ||
		ovCfg.ObsAlert.ClientErrorThreshold != 18 ||
		ovCfg.ObsAlert.DropThreshold != 25 ||
		ovCfg.ObsAlert.HTTPTimeout != 12*time.Second {
		t.Fatalf("unexpected overridden ObsAlert config: %+v", ovCfg.ObsAlert)
	}

	// 3. Invalid duration/integer values must fall back to defaults and emit structured WARN logs
	var logBuf bytes.Buffer
	origLogger := slog.Default()
	slog.SetDefault(slog.New(slog.NewJSONHandler(&logBuf, &slog.HandlerOptions{Level: slog.LevelWarn})))
	t.Cleanup(func() { slog.SetDefault(origLogger) })

	t.Setenv("OBS_ALERT_COOLDOWN", "not-a-duration")
	t.Setenv("OBS_ALERT_5XX_WINDOW", "-5m")
	t.Setenv("OBS_ALERT_5XX_THRESHOLD", "zero")
	t.Setenv("OBS_ALERT_CLIENT_WINDOW", "0s")
	t.Setenv("OBS_ALERT_CLIENT_THRESHOLD", "-3")
	t.Setenv("OBS_ALERT_DROP_THRESHOLD", "invalid")
	t.Setenv("OBS_ALERT_HTTP_TIMEOUT", "-2s")

	badCfg := Load()
	if badCfg.ObsAlert.Cooldown != DefaultObsAlertCooldown ||
		badCfg.ObsAlert.ServerErrorWindow != DefaultObsAlert5xxWindow ||
		badCfg.ObsAlert.ServerErrorThreshold != DefaultObsAlert5xxThreshold ||
		badCfg.ObsAlert.ClientErrorWindow != DefaultObsAlertClientWindow ||
		badCfg.ObsAlert.ClientErrorThreshold != DefaultObsAlertClientThreshold ||
		badCfg.ObsAlert.DropThreshold != DefaultObsAlertDropThreshold ||
		badCfg.ObsAlert.HTTPTimeout != DefaultObsAlertHTTPTimeout {
		t.Fatalf("expected invalid ObsAlert values to fall back to defaults, got %+v", badCfg.ObsAlert)
	}
	logs := logBuf.String()
	for _, envKey := range []string{
		"OBS_ALERT_COOLDOWN",
		"OBS_ALERT_5XX_WINDOW",
		"OBS_ALERT_5XX_THRESHOLD",
		"OBS_ALERT_CLIENT_WINDOW",
		"OBS_ALERT_CLIENT_THRESHOLD",
		"OBS_ALERT_DROP_THRESHOLD",
		"OBS_ALERT_HTTP_TIMEOUT",
	} {
		if !strings.Contains(logs, envKey) {
			t.Fatalf("expected structured WARN log mentioning %s, got logs:\n%s", envKey, logs)
		}
	}

	// 4. Verify deploy/baremetal/trieduos.env.example documents all 10 observability keys
	envExamplePath := filepath.Join("..", "..", "..", "deploy", "baremetal", "trieduos.env.example")
	rawEnv, err := os.ReadFile(envExamplePath)
	if err != nil {
		t.Fatalf("read trieduos.env.example: %v", err)
	}
	envContent := string(rawEnv)
	for _, key := range []string{
		"OBS_CLEANUP_BATCH_SIZE=",
		"OBS_CLEANUP_BUDGET=",
		"OBS_ALERT_WEBHOOK_URL=",
		"OBS_ALERT_WEBHOOK_SECRET=",
		"OBS_ALERT_COOLDOWN=",
		"OBS_ALERT_5XX_WINDOW=",
		"OBS_ALERT_5XX_THRESHOLD=",
		"OBS_ALERT_CLIENT_WINDOW=",
		"OBS_ALERT_CLIENT_THRESHOLD=",
		"OBS_ALERT_DROP_THRESHOLD=",
	} {
		if !strings.Contains(envContent, key) {
			t.Fatalf("expected deploy/baremetal/trieduos.env.example to contain %s", key)
		}
	}
}

func TestLoadTrustedPreviewDomainsAndCSPFrameAllowlist(t *testing.T) {
	t.Setenv("TRUSTED_CONFERENCE_DOMAINS", "https://Meet.Campus.Edu.CN/room, *.zoom.us, http://evil.example, 127.0.0.1, localhost, *")
	t.Setenv("TRUSTED_CHECKOUT_DOMAINS", "checkout.stripe.com, pay.campus.edu.cn")
	t.Setenv("CSP_FRAME_SRC_DOMAINS", "docs.campus.edu.cn")
	t.Setenv("ALIPAY_GATEWAY_URL", "https://openapi.alipay.com/gateway.do")

	cfg := Load()
	if len(cfg.TrustedConferenceDomains) != 2 ||
		cfg.TrustedConferenceDomains[0] != "meet.campus.edu.cn" ||
		cfg.TrustedConferenceDomains[1] != "zoom.us" {
		t.Fatalf("unexpected TrustedConferenceDomains: %#v", cfg.TrustedConferenceDomains)
	}
	checkout := cfg.EffectiveTrustedCheckoutDomains()
	if len(checkout) != 3 || checkout[0] != "checkout.stripe.com" || checkout[1] != "pay.campus.edu.cn" || checkout[2] != "openapi.alipay.com" {
		t.Fatalf("unexpected EffectiveTrustedCheckoutDomains: %#v", checkout)
	}
	frameDomains := cfg.EffectiveCSPFrameDomains()
	for _, want := range []string{"meet.campus.edu.cn", "zoom.us", "checkout.stripe.com", "pay.campus.edu.cn", "openapi.alipay.com", "docs.campus.edu.cn"} {
		found := false
		for _, got := range frameDomains {
			if got == want {
				found = true
				break
			}
		}
		if !found {
			t.Fatalf("expected EffectiveCSPFrameDomains to include %q, got %#v", want, frameDomains)
		}
	}
}


