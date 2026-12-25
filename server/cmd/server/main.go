package main

import (
	"context"
	"errors"
	"log"
	"net/http"
	"os/signal"
	"syscall"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/agent"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
	"github.com/jiangfengwhu/TriEduOS/server/internal/db"
	"github.com/jiangfengwhu/TriEduOS/server/internal/mail"
	"github.com/jiangfengwhu/TriEduOS/server/internal/router"
	"github.com/jiangfengwhu/TriEduOS/server/internal/storage"
)

func main() {
	cfg := config.Load()

	if cfg.IsProduction() && cfg.JWTSecret == config.DefaultJWTSecret {
		log.Println("[WARN] JWT_SECRET is using the default development value in production; please set JWT_SECRET in your environment")
	}

	mailer := mail.NewMailer(cfg.Mail)
	if !mailer.IsConfigured() {
		if cfg.IsProduction() {
			log.Println("[WARN] Mail service is not configured in production (set MAIL_PROVIDER=smtp|resend and sender credentials); self-service password reset will return 503 MAIL_SERVICE_UNCONFIGURED")
		} else {
			log.Println("[INFO] Mail service is not configured; self-service password reset will return 503 MAIL_SERVICE_UNCONFIGURED until MAIL_PROVIDER is set")
		}
	} else {
		log.Printf("mail gateway ready (provider=%s, base_url=%s, timeout=%s)", mailer.Provider(), cfg.ResetPasswordBaseURL(), cfg.Mail.Timeout)
	}

	initCtx, initCancel := context.WithTimeout(context.Background(), 15*time.Second)
	pool, err := db.OpenPostgres(initCtx, db.PoolConfig{
		URL:               cfg.DatabaseURL,
		MaxConns:          cfg.DBMaxConns,
		MinConns:          cfg.DBMinConns,
		MaxConnLifetime:   cfg.DBMaxConnLifetime,
		MaxConnIdleTime:   cfg.DBMaxConnIdleTime,
		HealthCheckPeriod: cfg.DBHealthCheckPeriod,
	})
	initCancel()
	if err != nil {
		log.Fatalf("failed to connect to PostgreSQL: %v", err)
	}
	defer pool.Close()

	migCtx, migCancel := context.WithTimeout(context.Background(), 60*time.Second)
	migRes, migSource, err := db.RunMigrationsWithEmbeddedFallback(migCtx, pool, cfg.MigrationsDir)
	migCancel()
	if err != nil {
		log.Fatalf("failed to run PostgreSQL migrations from %s: %v", migSource, err)
	}
	log.Printf("postgresql migrations ready (source=%s): total=%d applied=%d skipped=%d", migSource, migRes.Total, len(migRes.Applied), len(migRes.Skipped))

	localStore, err := storage.NewLocalStorage(cfg.StorageDir)
	if err != nil {
		log.Fatalf("failed to initialize local storage (%s): %v", cfg.StorageDir, err)
	}

	sessionStore := auth.NewPostgresSessionStore(pool)
	authenticator := auth.NewAuthenticator(cfg.JWTSecret, cfg.SessionCookieName, sessionStore)

	var agentRuntime *agent.RuntimeService
	engine := router.New(router.Dependencies{
		Config:        cfg,
		DB:            pool,
		Storage:       localStore,
		Authenticator: authenticator,
		Mailer:        mailer,
		OnAgentRuntimeReady: func(rt *agent.RuntimeService) {
			agentRuntime = rt
		},
	})

	srv := &http.Server{
		Addr:              cfg.ListenAddr,
		Handler:           engine,
		ReadHeaderTimeout: 15 * time.Second,
	}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	go func() {
		log.Printf("TriEduOS Go+Gin server listening on %s (env=%s, static=%s, storage=%s)",
			cfg.ListenAddr, cfg.AppEnv, cfg.StaticDir, localStore.BaseDir())
		if serveErr := srv.ListenAndServe(); serveErr != nil && !errors.Is(serveErr, http.ErrServerClosed) {
			log.Fatalf("http server error: %v", serveErr)
		}
	}()

	<-ctx.Done()
	log.Println("shutting down TriEduOS server gracefully...")

	shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if err := srv.Shutdown(shutdownCtx); err != nil {
		log.Printf("graceful shutdown failed: %v", err)
	}
	if agentRuntime != nil {
		if err := agentRuntime.Shutdown(shutdownCtx); err != nil {
			log.Printf("agent runtime graceful shutdown failed: %v", err)
		}
	}
}
