package config

import (
	"os"
	"strconv"
	"strings"
	"time"
)

const (
	DefaultListenAddr          = ":8787"
	DefaultAppEnv              = "development"
	DefaultAppDomain           = "297782.xyz"
	DefaultDatabaseURL         = "postgres://trieduos:trieduos@127.0.0.1:5432/trieduos?sslmode=disable"
	DefaultDBMaxConns          = int32(20)
	DefaultDBMinConns          = int32(2)
	DefaultDBMaxConnLifetime   = 30 * time.Minute
	DefaultDBMaxConnIdleTime   = 5 * time.Minute
	DefaultDBHealthCheckPeriod = 1 * time.Minute
	DefaultMigrationsDir       = "server/migrations"
	DefaultStorageDir          = "data/storage"
	DefaultStaticDir           = "dist/client"
	DefaultJWTSecret           = "trieduos-dev-jwt-secret-change-in-production"
	DefaultSessionCookieName   = "trieduos_session"
)

// Config holds runtime configuration for the Go + Gin TriEduOS server.
type Config struct {
	ListenAddr          string
	AppEnv              string
	AppDomain           string
	DatabaseURL         string
	DBMaxConns          int32
	DBMinConns          int32
	DBMaxConnLifetime   time.Duration
	DBMaxConnIdleTime   time.Duration
	DBHealthCheckPeriod time.Duration
	MigrationsDir       string
	StorageDir          string
	StaticDir           string
	JWTSecret           string
	SessionCookieName   string
	CORSAllowOrigins    []string
}

// Load reads configuration from environment variables with sensible defaults.
func Load() Config {
	listenAddr := firstNonEmpty(os.Getenv("LISTEN_ADDR"), formatPort(os.Getenv("PORT")), DefaultListenAddr)
	appEnv := firstNonEmpty(os.Getenv("APP_ENV"), DefaultAppEnv)
	appDomain := firstNonEmpty(os.Getenv("APP_DOMAIN"), DefaultAppDomain)
	databaseURL := firstNonEmpty(os.Getenv("DATABASE_URL"), DefaultDatabaseURL)
	dbMaxConns := parsePositiveInt32(os.Getenv("DB_MAX_CONNS"), DefaultDBMaxConns)
	dbMinConns := parseNonNegativeInt32(os.Getenv("DB_MIN_CONNS"), DefaultDBMinConns)
	if dbMinConns > dbMaxConns {
		dbMinConns = dbMaxConns
	}
	dbMaxConnLifetime := parsePositiveDuration(os.Getenv("DB_MAX_CONN_LIFETIME"), DefaultDBMaxConnLifetime)
	dbMaxConnIdleTime := parsePositiveDuration(os.Getenv("DB_MAX_CONN_IDLE_TIME"), DefaultDBMaxConnIdleTime)
	dbHealthCheckPeriod := parsePositiveDuration(os.Getenv("DB_HEALTH_CHECK_PERIOD"), DefaultDBHealthCheckPeriod)
	migrationsDir := firstNonEmpty(os.Getenv("MIGRATIONS_DIR"), DefaultMigrationsDir)
	storageDir := firstNonEmpty(os.Getenv("STORAGE_DIR"), DefaultStorageDir)
	staticDir := firstNonEmpty(os.Getenv("STATIC_DIR"), DefaultStaticDir)
	jwtSecret := firstNonEmpty(os.Getenv("JWT_SECRET"), os.Getenv("SESSION_SECRET"), DefaultJWTSecret)
	sessionCookieName := firstNonEmpty(os.Getenv("SESSION_COOKIE_NAME"), DefaultSessionCookieName)

	corsOrigins := parseCSV(os.Getenv("CORS_ALLOW_ORIGINS"))
	if len(corsOrigins) == 0 {
		corsOrigins = defaultCORSOrigins(appDomain, appEnv)
	}

	return Config{
		ListenAddr:          listenAddr,
		AppEnv:              appEnv,
		AppDomain:           appDomain,
		DatabaseURL:         databaseURL,
		DBMaxConns:          dbMaxConns,
		DBMinConns:          dbMinConns,
		DBMaxConnLifetime:   dbMaxConnLifetime,
		DBMaxConnIdleTime:   dbMaxConnIdleTime,
		DBHealthCheckPeriod: dbHealthCheckPeriod,
		MigrationsDir:       migrationsDir,
		StorageDir:          storageDir,
		StaticDir:           staticDir,
		JWTSecret:           jwtSecret,
		SessionCookieName:   sessionCookieName,
		CORSAllowOrigins:    corsOrigins,
	}
}

// IsProduction returns true when APP_ENV is set to "production".
func (c Config) IsProduction() bool {
	return strings.EqualFold(strings.TrimSpace(c.AppEnv), "production")
}

func firstNonEmpty(values ...string) string {
	for _, v := range values {
		if trimmed := strings.TrimSpace(v); trimmed != "" {
			return trimmed
		}
	}
	return ""
}

func formatPort(port string) string {
	trimmed := strings.TrimSpace(port)
	if trimmed == "" {
		return ""
	}
	if strings.HasPrefix(trimmed, ":") {
		return trimmed
	}
	return ":" + trimmed
}

func parsePositiveInt32(raw string, fallback int32) int32 {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return fallback
	}
	v, err := strconv.ParseInt(trimmed, 10, 32)
	if err != nil || v <= 0 {
		return fallback
	}
	return int32(v)
}

func parseNonNegativeInt32(raw string, fallback int32) int32 {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return fallback
	}
	v, err := strconv.ParseInt(trimmed, 10, 32)
	if err != nil || v < 0 {
		return fallback
	}
	return int32(v)
}

func parsePositiveDuration(raw string, fallback time.Duration) time.Duration {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return fallback
	}
	d, err := time.ParseDuration(trimmed)
	if err != nil || d <= 0 {
		return fallback
	}
	return d
}

func parseCSV(raw string) []string {
	if strings.TrimSpace(raw) == "" {
		return nil
	}
	parts := strings.Split(raw, ",")
	out := make([]string, 0, len(parts))
	for _, p := range parts {
		if trimmed := strings.TrimSpace(p); trimmed != "" {
			out = append(out, trimmed)
		}
	}
	return out
}

func defaultCORSOrigins(domain, appEnv string) []string {
	origins := []string{
		"https://" + domain,
		"https://www." + domain,
	}
	if !strings.EqualFold(strings.TrimSpace(appEnv), "production") {
		origins = append(origins,
			"http://localhost:5173",
			"http://127.0.0.1:5173",
			"http://localhost:8787",
			"http://127.0.0.1:8787",
		)
	}
	return origins
}
