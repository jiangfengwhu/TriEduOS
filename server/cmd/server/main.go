package main

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"reflect"
	"syscall"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/agent"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
	"github.com/jiangfengwhu/TriEduOS/server/internal/db"
	"github.com/jiangfengwhu/TriEduOS/server/internal/mail"
	"github.com/jiangfengwhu/TriEduOS/server/internal/middleware"
	"github.com/jiangfengwhu/TriEduOS/server/internal/observability"
	"github.com/jiangfengwhu/TriEduOS/server/internal/router"
	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
	"github.com/jiangfengwhu/TriEduOS/server/internal/storage"
)

func main() {
	cfg := config.Load()
	logger := observability.InitLogger(cfg.AppEnv, cfg.LogLevel, os.Stdout)

	if err := cfg.ValidateProductionSecurity(); err != nil {
		logger.Error("production security configuration validation failed; refusing to start",
			slog.String("error", err.Error()),
		)
		os.Exit(1)
	}

	mailer := mail.NewMailer(cfg.Mail)
	if !mailer.IsConfigured() {
		if cfg.IsProduction() {
			logger.Warn("mail service is not configured in production; self-service password reset will return 503 MAIL_SERVICE_UNCONFIGURED")
		} else {
			logger.Info("mail service is not configured; self-service password reset will return 503 MAIL_SERVICE_UNCONFIGURED until MAIL_PROVIDER is set")
		}
	} else {
		logger.Info("mail gateway ready",
			slog.String("provider", mailer.Provider()),
			slog.String("base_url", cfg.ResetPasswordBaseURL()),
			slog.String("timeout", cfg.Mail.Timeout.String()),
		)
	}

	initCtx, initCancel := context.WithTimeout(context.Background(), 15*time.Second)
	pool, err := db.OpenPostgres(initCtx, db.PoolConfig{
		URL:               cfg.DatabaseURL,
		MaxConns:          cfg.DBMaxConns,
		MinConns:          cfg.DBMinConns,
		MaxConnLifetime:   cfg.DBMaxConnLifetime,
		MaxConnIdleTime:   cfg.DBMaxConnIdleTime,
		HealthCheckPeriod: cfg.DBHealthCheckPeriod,
		SQLSanitizer:      observability.RedactString,
	})
	initCancel()
	if err != nil {
		logger.Error("failed to connect to PostgreSQL", slog.String("error", err.Error()))
		os.Exit(1)
	}
	defer pool.Close()

	migCtx, migCancel := context.WithTimeout(context.Background(), 60*time.Second)
	migRes, migSource, err := db.RunMigrationsWithEmbeddedFallback(migCtx, pool, cfg.MigrationsDir)
	migCancel()
	if err != nil {
		logger.Error("failed to run PostgreSQL migrations",
			slog.String("source", migSource),
			slog.String("error", err.Error()),
		)
		os.Exit(1)
	}
	logger.Info("postgresql migrations ready",
		slog.String("source", migSource),
		slog.Int("total", migRes.Total),
		slog.Int("applied", len(migRes.Applied)),
		slog.Int("skipped", len(migRes.Skipped)),
	)

	localStore, err := storage.NewLocalStorage(cfg.StorageDir)
	if err != nil {
		logger.Error("failed to initialize local storage",
			slog.String("storage_dir", cfg.StorageDir),
			slog.String("error", err.Error()),
		)
		os.Exit(1)
	}

	sessionStore := auth.NewPostgresSessionStore(pool)
	authenticator := auth.NewAuthenticator(cfg.SessionCookieName, sessionStore)

	var agentRuntime *agent.RuntimeService
	var obsService *service.ObservabilityService
	var aiMeteringService *service.AIMeteringService
	var assignmentService *service.AssignmentService
	var parentConferenceService *service.ParentConferenceService
	var communicationService *service.CommunicationService
	var recycleBinService *service.RecycleBinService
	var paperScanService *service.PaperScanService
	var voiceTranscriptionService *service.VoiceTranscriptionService
	var staffService *service.StaffService
	var weeklyReportScheduler *service.WeeklyReportSchedulerService
	var billingService *service.BillingService
	var governanceStore *middleware.PostgresGovernanceStore
	engine := router.New(router.Dependencies{
		Config:        cfg,
		DB:            pool,
		Storage:       localStore,
		Authenticator: authenticator,
		Mailer:        mailer,
		OnAgentRuntimeReady: func(rt *agent.RuntimeService) {
			agentRuntime = rt
		},
		OnObservabilityReady: func(obs *service.ObservabilityService) {
			obsService = obs
		},
		OnAIMeteringReady: func(metering *service.AIMeteringService) {
			aiMeteringService = metering
		},
		OnGovernanceStoreReady: func(gs *middleware.PostgresGovernanceStore) {
			governanceStore = gs
		},
		OnAssignmentReady: func(asg *service.AssignmentService) {
			assignmentService = asg
		},
		OnParentConferenceReady: func(pc *service.ParentConferenceService) {
			parentConferenceService = pc
		},
		OnCommunicationReady: func(cs *service.CommunicationService) {
			communicationService = cs
		},
		OnRecycleBinReady: func(rb *service.RecycleBinService) {
			recycleBinService = rb
		},
		OnPaperScanReady: func(ps *service.PaperScanService) {
			paperScanService = ps
		},
		OnVoiceTranscriptionReady: func(vt *service.VoiceTranscriptionService) {
			voiceTranscriptionService = vt
		},
		OnStaffReady: func(st *service.StaffService) {
			staffService = st
		},
		OnWeeklyReportSchedulerReady: func(wrs *service.WeeklyReportSchedulerService) {
			weeklyReportScheduler = wrs
		},
		OnBillingReady: func(bs *service.BillingService) {
			billingService = bs
		},
	})

	srv := &http.Server{
		Addr:              cfg.ListenAddr,
		Handler:           engine,
		ReadHeaderTimeout: 15 * time.Second,
	}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	if obsService != nil {
		obsService.StartCleanupLoop(ctx, cfg.ObsCleanupInterval)
		logger.Info("observability TTL cleanup scheduler started",
			slog.String("interval", cfg.ObsCleanupInterval.String()),
			slog.Int("event_retention_days", cfg.ObsEventRetentionDays),
			slog.Int("group_retention_days", cfg.ObsGroupRetentionDays),
		)
	}
	if assignmentService != nil {
		assignmentService.StartAutoRemindLoop(ctx, cfg.AssignmentAutoRemindInterval)
		logger.Info("assignment auto-reminder scheduler started",
			slog.String("interval", cfg.AssignmentAutoRemindInterval.String()),
		)
	}
	if parentConferenceService != nil {
		parentConferenceService.StartReminderLoop(ctx, 2*time.Minute)
		logger.Info("parent conference pre-meeting reminder scheduler started",
			slog.String("interval", (2*time.Minute).String()),
		)
	}
	if communicationService != nil {
		communicationService.StartScheduledAnnouncementPublishLoop(ctx, time.Minute)
		logger.Info("scheduled announcement publish loop started",
			slog.String("interval", time.Minute.String()),
		)
		communicationService.StartScheduledMessageDispatchLoop(ctx, 30*time.Second)
		logger.Info("scheduled home-school message dispatch loop started",
			slog.String("interval", (30*time.Second).String()),
		)
	}
	if recycleBinService != nil {
		recycleBinService.StartCleanupLoop(ctx, 6*time.Hour)
		logger.Info("recycle bin 30-day TTL cleanup scheduler started",
			slog.Int("retention_days", recycleBinService.RetentionDays()),
		)
	}
	if paperScanService != nil {
		paperScanService.StartRecoveryLoop(ctx, 2*time.Minute, 10*time.Minute)
		logger.Info("paper scan stale processing batch recovery scheduler started")
	}
	if agentRuntime != nil {
		agentRuntime.StartWorkflowSchedulerLoop(ctx, cfg.AgentWorkflowScanInterval)
		logger.Info("agent scheduled workflow cron loop started",
			slog.String("interval", cfg.AgentWorkflowScanInterval.String()),
		)
	}
	if governanceStore != nil {
		governanceStore.StartCleanupLoop(ctx, 0, 0)
		logger.Info("ai governance expired state cleanup scheduler started")
	}
	if weeklyReportScheduler != nil {
		weeklyReportScheduler.StartLoop(ctx, 1*time.Hour)
		logger.Info("parent weekly report background scheduler started",
			slog.String("interval", (1*time.Hour).String()),
		)
	}
	if billingService != nil {
		billingService.StartScheduledPlanSettlementLoop(ctx, 5*time.Minute)
		gwMeta := billingService.GatewayMeta()
		logger.Info("billing scheduled plan settlement loop started",
			slog.String("interval", (5*time.Minute).String()),
			slog.String("payment_provider", gwMeta.Provider),
			slog.Bool("online_checkout_enabled", gwMeta.OnlineCheckoutEnabled),
			slog.Bool("payment_sandbox", gwMeta.IsSandbox),
		)
	}

	go func() {
		logger.Info("TriEduOS Go+Gin server listening",
			slog.String("listen_addr", cfg.ListenAddr),
			slog.String("env", cfg.AppEnv),
			slog.String("static_dir", cfg.StaticDir),
			slog.String("storage_dir", localStore.BaseDir()),
		)
		if serveErr := srv.ListenAndServe(); serveErr != nil && !errors.Is(serveErr, http.ErrServerClosed) {
			logger.Error("http server error", slog.String("error", serveErr.Error()))
			os.Exit(1)
		}
	}()

	<-ctx.Done()
	logger.Info("shutting down TriEduOS server gracefully...")

	if governanceStore != nil {
		govCtx, govCancel := context.WithTimeout(context.Background(), 3*time.Second)
		if err := governanceStore.Shutdown(govCtx); err != nil {
			logger.Error("ai governance store graceful shutdown failed", slog.String("error", err.Error()))
		}
		govCancel()
	}
	if paperScanService != nil {
		psCtx, psCancel := context.WithTimeout(context.Background(), 5*time.Second)
		if err := paperScanService.Shutdown(psCtx); err != nil {
			logger.Error("paper scan service graceful shutdown failed", slog.String("error", err.Error()))
		}
		psCancel()
	}
	if voiceTranscriptionService != nil {
		vtCtx, vtCancel := context.WithTimeout(context.Background(), 5*time.Second)
		if err := voiceTranscriptionService.Shutdown(vtCtx); err != nil {
			logger.Error("voice transcription service graceful shutdown failed", slog.String("error", err.Error()))
		}
		vtCancel()
	}
	if parentConferenceService != nil {
		pcCtx, pcCancel := context.WithTimeout(context.Background(), 3*time.Second)
		if err := parentConferenceService.Shutdown(pcCtx); err != nil {
			logger.Error("parent conference service graceful shutdown failed", slog.String("error", err.Error()))
		}
		pcCancel()
	}
	if recycleBinService != nil {
		rbCtx, rbCancel := context.WithTimeout(context.Background(), 3*time.Second)
		if err := recycleBinService.Shutdown(rbCtx); err != nil {
			logger.Error("recycle bin service graceful shutdown failed", slog.String("error", err.Error()))
		}
		rbCancel()
	}
	if weeklyReportScheduler != nil {
		wrsCtx, wrsCancel := context.WithTimeout(context.Background(), 5*time.Second)
		if err := weeklyReportScheduler.Shutdown(wrsCtx); err != nil {
			logger.Error("weekly report scheduler graceful shutdown failed", slog.String("error", err.Error()))
		}
		wrsCancel()
	}
	if billingService != nil {
		bsCtx, bsCancel := context.WithTimeout(context.Background(), 5*time.Second)
		if err := billingService.Shutdown(bsCtx); err != nil {
			logger.Error("billing service graceful shutdown failed", slog.String("error", err.Error()))
		}
		bsCancel()
	}
	runGracefulShutdown(logger, 10*time.Second, 3*time.Second, srv, agentRuntime, aiMeteringService, assignmentService, staffService, obsService)
}

type shutdownable interface {
	Shutdown(ctx context.Context) error
}

func isNilShutdownable(s shutdownable) bool {
	if s == nil {
		return true
	}
	v := reflect.ValueOf(s)
	return v.Kind() == reflect.Pointer && v.IsNil()
}

func runGracefulShutdown(
	logger *slog.Logger,
	businessTimeout time.Duration,
	obsTimeout time.Duration,
	httpSrv shutdownable,
	agentRuntime shutdownable,
	aiMeteringService shutdownable,
	assignmentService shutdownable,
	staffService shutdownable,
	obsService shutdownable,
) {
	if logger == nil {
		logger = slog.Default()
	}
	if businessTimeout <= 0 {
		businessTimeout = 10 * time.Second
	}
	if obsTimeout <= 0 {
		obsTimeout = 3 * time.Second
	}

	shutdownCtx, cancel := context.WithTimeout(context.Background(), businessTimeout)
	defer cancel()

	steps := []struct {
		name string
		svc  shutdownable
	}{
		{name: "http server", svc: httpSrv},
		{name: "agent runtime", svc: agentRuntime},
		{name: "ai metering service", svc: aiMeteringService},
		{name: "assignment service", svc: assignmentService},
		{name: "staff service", svc: staffService},
	}
	for _, step := range steps {
		if isNilShutdownable(step.svc) {
			continue
		}
		if err := step.svc.Shutdown(shutdownCtx); err != nil {
			logger.Error(step.name+" graceful shutdown failed", slog.String("error", err.Error()))
		}
	}

	// Shut down ObservabilityService last with an independent timeout so trailing errors
	// emitted while draining HTTP requests and background workers can still flush to PostgreSQL.
	if !isNilShutdownable(obsService) {
		obsCtx, obsCancel := context.WithTimeout(context.Background(), obsTimeout)
		defer obsCancel()
		if err := obsService.Shutdown(obsCtx); err != nil {
			logger.Error("observability service graceful shutdown failed", slog.String("error", err.Error()))
		}
	}
}
