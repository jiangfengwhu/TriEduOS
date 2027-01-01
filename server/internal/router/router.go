package router

import (
	"context"
	"log/slog"
	"net/http"
	"os"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jiangfengwhu/TriEduOS/server/internal/agent"
	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
	"github.com/jiangfengwhu/TriEduOS/server/internal/db"
	"github.com/jiangfengwhu/TriEduOS/server/internal/handler"
	"github.com/jiangfengwhu/TriEduOS/server/internal/mail"
	"github.com/jiangfengwhu/TriEduOS/server/internal/middleware"
	"github.com/jiangfengwhu/TriEduOS/server/internal/oauth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/observability"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
	"github.com/jiangfengwhu/TriEduOS/server/internal/storage"
)

// Dependencies groups the core services injected into the Gin router.
type Dependencies struct {
	Config                config.Config
	DB                    *pgxpool.Pool
	DBHealth              db.HealthChecker // Optional override for health check testing; defaults to DB pool.
	Storage               storage.Store
	Authenticator         *auth.Authenticator
	AIRegistry            *ai.Registry                   // Optional override for AI testing; defaults to Config.AI.
	AgentRuntime          *agent.RuntimeService          // Optional override for Agent runtime testing.
	AgentToolRegistry     *agent.ToolRegistry            // Optional override for Agent tool registry.
	OnAgentRuntimeReady   func(*agent.RuntimeService)       // Optional hook to capture RuntimeService for graceful shutdown.
	ObservabilityStore    repository.ObservabilityStore     // Optional override for observability store testing.
	OnObservabilityReady  func(*service.ObservabilityService) // Optional hook to capture ObservabilityService for TTL cleanup & graceful shutdown.
	AIMeteringStore       repository.AIMeteringStore        // Optional override for AI metering & quota store testing.
	OnAIMeteringReady      func(*service.AIMeteringService)        // Optional hook to capture AIMeteringService for graceful shutdown.
	OnGovernanceStoreReady func(*middleware.PostgresGovernanceStore) // Optional hook to capture PostgresGovernanceStore for background TTL cleanup & graceful shutdown.
	OnAssignmentReady         func(*service.AssignmentService)          // Optional hook to capture AssignmentService for background auto-reminders & graceful shutdown.
	OnParentConferenceReady   func(*service.ParentConferenceService)    // Optional hook to capture ParentConferenceService for pre-meeting reminders & graceful shutdown.
	OnCommunicationReady      func(*service.CommunicationService)       // Optional hook to capture CommunicationService for scheduled announcement publishing.
	OnRecycleBinReady         func(*service.RecycleBinService)          // Optional hook to capture RecycleBinService for 30-day TTL cleanup & graceful shutdown.
	OnPaperScanReady          func(*service.PaperScanService)          // Optional hook to capture PaperScanService for stale batch recovery & graceful shutdown.
	OnVoiceTranscriptionReady func(*service.VoiceTranscriptionService) // Optional hook to capture VoiceTranscriptionService for graceful shutdown.
	OnStaffReady              func(*service.StaffService)              // Optional hook to capture StaffService for batch mail graceful shutdown.
	OnWeeklyReportSchedulerReady func(*service.WeeklyReportSchedulerService) // Optional hook to capture WeeklyReportSchedulerService for background loop & graceful shutdown.
	OnBillingReady               func(*service.BillingService)               // Optional hook to capture BillingService for scheduled plan settlement loop & graceful shutdown.
	SchoolAISettingsStore repository.SchoolAISettingsStore  // Optional override for school AI settings testing.
	Mailer                mail.Mailer                       // Optional outbound email gateway; defaults to Config.Mail.
	OnPasswordResetIssued func(email, token string)         // Optional hook for email delivery or integration testing.
	BatchSendRateLimiter  *middleware.BoundedRateLimiter    // Optional override for teacher batch messaging rate limiter.
	SearchStore           repository.SearchStore            // Optional override for global search testing.
	FeedbackStore         repository.FeedbackStore          // Optional override for feedback store testing.
	IdempotencyStore      repository.IdempotencyStore       // Optional override for HTTP idempotency store testing.
}

func newServerErrorObserver(obsSvc *service.ObservabilityService) func(c *gin.Context, ev apierror.ServerErrorEvent) {
	return func(c *gin.Context, ev apierror.ServerErrorEvent) {
		role := "anonymous"
		schoolID := ""
		if user, ok := auth.CurrentUser(c); ok && user != nil {
			role = user.Role
			schoolID = strings.TrimSpace(user.SchoolID)
		}
		errMsg := ev.Message
		if ev.Err != nil {
			errMsg = ev.Err.Error()
		}
		ctx := context.Background()
		if c != nil && c.Request != nil {
			ctx = c.Request.Context()
		}
		obsSvc.RecordBackendError(ctx, observability.ServerErrorRecord{
			SchoolID:       schoolID,
			RequestID:      ev.RequestID,
			ErrorType:      ev.Code,
			Message:        errMsg,
			Route:          ev.Route,
			Role:           role,
			HTTPStatus:     ev.Status,
			ReleaseVersion: observability.CurrentReleaseVersion(),
			Metadata: map[string]any{
				"method": ev.Method,
			},
		})
	}
}

// New constructs and configures the Gin HTTP engine with core middleware,
// /api/health endpoint, Phase 2A/2B/3A business routes, observability routes, and SPA static hosting with history fallback.
func New(deps Dependencies) *gin.Engine {
	if deps.Config.IsProduction() {
		gin.SetMode(gin.ReleaseMode)
	}

	isProd := deps.Config.IsProduction()

	var obsStore repository.ObservabilityStore = deps.ObservabilityStore
	if obsStore == nil && deps.DB != nil {
		obsStore = repository.NewObservabilityRepository(deps.DB)
	}
	obsSvc := service.NewObservabilityService(obsStore, service.ObservabilityOptions{
		EventRetentionDays: deps.Config.ObsEventRetentionDays,
		GroupRetentionDays: deps.Config.ObsGroupRetentionDays,
		CleanupBatchSize:   deps.Config.ObsCleanupBatchSize,
		CleanupBudget:      deps.Config.ObsCleanupBudget,
		AlertConfig: &service.ObservabilityAlertConfig{
			WebhookURL:           deps.Config.ObsAlert.WebhookURL,
			WebhookSecret:        deps.Config.ObsAlert.WebhookSecret,
			Cooldown:             deps.Config.ObsAlert.Cooldown,
			ServerErrorWindow:    deps.Config.ObsAlert.ServerErrorWindow,
			ServerErrorThreshold: deps.Config.ObsAlert.ServerErrorThreshold,
			ClientErrorWindow:    deps.Config.ObsAlert.ClientErrorWindow,
			ClientErrorThreshold: deps.Config.ObsAlert.ClientErrorThreshold,
			DropThreshold:        deps.Config.ObsAlert.DropThreshold,
			HTTPTimeout:          deps.Config.ObsAlert.HTTPTimeout,
			Environment:          deps.Config.AppEnv,
		},
	})
	observability.SetDefaultErrorRecorder(obsSvc)
	if deps.OnObservabilityReady != nil {
		deps.OnObservabilityReady(obsSvc)
	}

	apierror.SetServerErrorObserver(newServerErrorObserver(obsSvc))

	engine := gin.New()
	trustedProxies, explicitProxies := deps.Config.EffectiveTrustedProxies()
	if !explicitProxies && isProd {
		slog.Warn("TRUSTED_PROXIES is not configured in production; falling back to loopback proxies (127.0.0.1, ::1)")
	}
	if err := engine.SetTrustedProxies(trustedProxies); err != nil {
		slog.Warn("TRUSTED_PROXIES contains invalid CIDR; falling back to loopback proxies (127.0.0.1, ::1)",
			slog.String("error", err.Error()),
		)
		_ = engine.SetTrustedProxies([]string{"127.0.0.1", "::1"})
	}
	engine.Use(
		observability.RequestIDMiddleware(),
		auditContextMiddleware(),
		observability.AccessLogMiddleware(),
		observability.RecoveryMiddleware(isProd, obsSvc),
		securityHeadersMiddleware(isProd, deps.Config.EffectiveCSPFrameDomains()...),
	)
	engine.Use(corsMiddleware(deps.Config.CORSAllowOrigins, isProd))

	if deps.Authenticator == nil {
		sessionStore := auth.NewPostgresSessionStore(deps.DB)
		deps.Authenticator = auth.NewAuthenticator(
			deps.Config.SessionCookieName,
			sessionStore,
		)
	}

	aiRegistry := deps.AIRegistry
	if aiRegistry == nil {
		aiRegistry = ai.NewRegistry(deps.Config.AI, nil)
	}
	aiRegistry.SetDemoForceMock(deps.Config.AI.DemoForceMock)

	dbHealth := deps.DBHealth
	if dbHealth == nil && deps.DB != nil {
		dbHealth = db.PoolHealthChecker{Pool: deps.DB}
	}

	// Phase 2A repositories, services, and handlers
	authRepo := repository.NewAuthRepository(deps.DB)
	classRepo := repository.NewClassRepository(deps.DB)
	attRepo := repository.NewAttendanceRepository(deps.DB)
	ttRepo := repository.NewTimetableRepository(deps.DB)
	behaviorRepo := repository.NewBehaviorRepository(deps.DB)
	storageAuthRepo := repository.NewStorageAuthRepository(deps.DB)

	// Phase 2B repositories
	commRepo := repository.NewCommunicationRepository(deps.DB)
	parentConferenceRepo := repository.NewParentConferenceRepository(deps.DB)
	classCommentRepo := repository.NewClassCommentRepository(deps.DB)
	textbookRepo := repository.NewTextbookRepository(deps.DB)
	asgRepo := repository.NewAssignmentRepository(deps.DB)
	mistakeRepo := repository.NewMistakeRepository(deps.DB)
	paperScanWorksheetRepo := repository.NewPaperScanWorksheetRepository(deps.DB)

	// Phase 3A repository
	aiRepo := repository.NewAIRepository(deps.DB)
	billingRepo := repository.NewBillingRepository(deps.DB)
	seatGuardSvc := service.NewSchoolSeatGuardService(aiRepo)
	paymentGateway := service.NewPaymentGatewayFromConfig(deps.Config.Billing, deps.Config.JWTSecret, isProd)
	billingSvc := service.NewBillingService(billingRepo, paymentGateway)
	billingSvc.SetRefundWindowDays(deps.Config.Billing.SchoolRefundWindowDays, deps.Config.Billing.FamilyPackRefundWindowDays)
	billingSvc.SetErrorRecorder(obsSvc)
	billingSvc.SetPlatformFinancePolicy(
		isProd,
		deps.Config.Billing.AllowSandboxCorporateConfirm,
		deps.Config.Billing.PlatformFinanceEmails,
		deps.Config.Billing.PlatformFinanceUserIDs,
	)
	if deps.Authenticator != nil {
		deps.Authenticator.SetPlatformFinanceAllowlist(
			deps.Config.Billing.PlatformFinanceEmails,
			deps.Config.Billing.PlatformFinanceUserIDs,
		)
	}
	if deps.OnBillingReady != nil {
		deps.OnBillingReady(billingSvc)
	}

	// Wave 1 teacher workflows repository
	twRepo := repository.NewTeacherWorkflowRepository(deps.DB)
	termReportCardRepo := repository.NewTermReportCardRepository(deps.DB)

	// Soft-delete recycle bin repository
	recycleBinRepo := repository.NewRecycleBinRepository(deps.DB)

	// Security audit repository & service
	auditRepo := repository.NewAuditRepository(deps.DB)
	auditSvc := service.NewAuditService(auditRepo)

	claimCodeCipher := auth.NewClaimCodeCipher(deps.Config.JWTSecret)
	authSvc := service.NewAuthService(authRepo, classRepo)
	authSvc.SetAuditService(auditSvc)
	authSvc.SetClaimCodeCipher(claimCodeCipher)
	authSvc.SetSeatGuardService(seatGuardSvc)
	classSvc := service.NewClassService(classRepo)
	classSvc.SetAuditService(auditSvc)
	classSvc.SetSeatGuardService(seatGuardSvc)
	classSvc.SetClaimCodeCipher(claimCodeCipher)
	attSvc := service.NewAttendanceService(attRepo, classRepo, authRepo)
	attSvc.SetTimetableRepository(ttRepo)
	attSvc.SetAuditService(auditSvc)
	ttSvc := service.NewTimetableService(ttRepo, classRepo)
	ttSvc.SetAuditService(auditSvc)
	ttSvc.SetAttendanceRepository(attRepo)
	behaviorSvc := service.NewBehaviorService(behaviorRepo, classRepo, attRepo, authRepo)
	storageSvc := service.NewStorageService(deps.Storage, storageAuthRepo, classRepo)

	// Phase 2B services
	voiceTranscriptionSvc := service.NewVoiceTranscriptionService(deps.Config.VoiceTranscription, deps.DB, deps.Storage)
	voiceTranscriptionSvc.SetErrorRecorder(obsSvc)
	if deps.OnVoiceTranscriptionReady != nil {
		deps.OnVoiceTranscriptionReady(voiceTranscriptionSvc)
	}
	commSvc := service.NewCommunicationService(commRepo, classRepo, authRepo)
	commSvc.SetTimetableRepository(ttRepo)
	commSvc.SetVoiceTranscriptionService(voiceTranscriptionSvc)
	commSvc.SetAuditService(auditSvc)
	commSvc.SetErrorRecorder(obsSvc)
	publicShareRepo := repository.NewPublicShareRepository(deps.DB)
	publicShareSvc := service.NewPublicShareService(publicShareRepo, classRepo, authRepo)
	publicShareSvc.SetAuditService(auditSvc)
	parentConferenceSvc := service.NewParentConferenceService(parentConferenceRepo, classRepo, ttRepo)
	parentConferenceSvc.SetTrustedMeetingDomains(deps.Config.EffectiveTrustedConferenceDomains())
	parentConferenceSvc.SetErrorRecorder(obsSvc)
	parentConferenceSvc.SetAuditService(auditSvc)
	if deps.OnParentConferenceReady != nil {
		deps.OnParentConferenceReady(parentConferenceSvc)
	}
	if deps.OnCommunicationReady != nil {
		deps.OnCommunicationReady(commSvc)
	}
	classCommentSvc := service.NewClassCommentService(classCommentRepo)
	classCommentSvc.SetAuditService(auditSvc)
	mistakeSvc := service.NewMistakeService(mistakeRepo, aiRegistry)
	paperScanSvc := service.NewPaperScanService(paperScanWorksheetRepo, asgRepo, classRepo, aiRegistry, deps.Storage)
	paperScanSvc.SetAuditService(auditSvc)
	paperScanSvc.SetStorageAuthRepository(storageAuthRepo)
	paperScanSvc.SetErrorRecorder(obsSvc)
	if deps.OnPaperScanReady != nil {
		deps.OnPaperScanReady(paperScanSvc)
	}
	printWorksheetSvc := service.NewPrintWorksheetService(paperScanWorksheetRepo, classRepo, mistakeSvc)
	textbookSvc := service.NewTextbookService(textbookRepo, classRepo, deps.Storage)
	textbookSvc.SetAuditService(auditSvc)
	textbookSvc.SetErrorRecorder(obsSvc)
	textbookSvc.SetMistakeIngestor(mistakeSvc)
	asgSvc := service.NewAssignmentService(asgRepo, classRepo, commRepo, deps.Storage)
	asgSvc.SetAuditService(auditSvc)
	asgSvc.SetErrorRecorder(obsSvc)
	asgSvc.SetMistakeIngestor(mistakeSvc)
	asgSvc.SetTimetableRepository(ttRepo)
	asgSvc.SetVoiceTranscriptionService(voiceTranscriptionSvc)
	if deps.OnAssignmentReady != nil {
		deps.OnAssignmentReady(asgSvc)
	}

	// Wave 1 teacher workflows service
	twSvc := service.NewTeacherWorkflowService(twRepo, asgRepo, classRepo, textbookSvc)
	twSvc.SetBehaviorRepository(behaviorRepo)
	twSvc.SetErrorRecorder(obsSvc)
	termReportCardSvc := service.NewTermReportCardService(termReportCardRepo, classRepo, asgSvc, aiRegistry)
	termReportCardSvc.SetAuditService(auditSvc)

	// Soft-delete recycle bin service
	recycleBinSvc := service.NewRecycleBinService(recycleBinRepo, classRepo)
	recycleBinSvc.SetAuditService(auditSvc)
	if deps.OnRecycleBinReady != nil {
		deps.OnRecycleBinReady(recycleBinSvc)
	}

	// Phase 3A AI service & unified metering/quota governance
	var schoolAIStore repository.SchoolAISettingsStore = deps.SchoolAISettingsStore
	if schoolAIStore == nil && deps.DB != nil {
		schoolAIStore = repository.NewSchoolAISettingsRepository(deps.DB)
	}
	aiSecretCipher := ai.NewSecretCipher(deps.Config.AI.SettingsEncryptionKey, deps.Config.JWTSecret)
	schoolAISvc := service.NewSchoolAISettingsService(schoolAIStore, aiSecretCipher, aiRegistry, isProd)
	schoolAISvc.SetAuditService(auditSvc)
	aiRegistry.SetSchoolConfigResolver(schoolAISvc.ResolveSchoolAIConfig)

	aiSvc := service.NewAIService(aiRegistry, aiRepo, classRepo, mistakeRepo, textbookSvc)
	aiSvc.SetStorage(deps.Storage)
	aiSvc.SetStorageDownloader(storageSvc)
	aiSvc.SetClassMistakesAnalyticsProvider(twSvc)
	mistakeSvc.SetGuardrailEventSink(aiSvc.RecordGuardrailEvent)
	var aiMeteringStore repository.AIMeteringStore = deps.AIMeteringStore
	if aiMeteringStore == nil {
		aiMeteringStore = aiRepo
	}
	aiMeteringSvc := service.NewAIMeteringService(aiMeteringStore)
	aiMeteringSvc.SetAuditService(auditSvc)
	aiMeteringSvc.SetErrorRecorder(obsSvc)
	billingSvc.SetAuditService(auditSvc)
	if !aiRegistry.HasUsageHook() {
		aiRegistry.SetUsageHook(aiMeteringSvc.UsageHook())
	}
	if deps.OnAIMeteringReady != nil {
		deps.OnAIMeteringReady(aiMeteringSvc)
	}
	var govStore middleware.GovernanceStore
	if deps.DB != nil {
		pgGovStore := middleware.NewPostgresGovernanceStore(deps.DB)
		pgGovStore.SetErrorRecorder(obsSvc)
		govStore = pgGovStore
		if deps.OnGovernanceStoreReady != nil {
			deps.OnGovernanceStoreReady(pgGovStore)
		}
	}
	var familyPackReserver func(ctx context.Context, schoolID, userID, role, requestID string, estimatedTokens int64, ttl time.Duration, now time.Time) (string, bool, error)
	if !strings.EqualFold(strings.TrimSpace(os.Getenv("AI_FAMILY_PACK_RESERVATION_ENABLED")), "false") {
		familyPackReserver = billingSvc.ReserveFamilyAIPackTokens
	}
	aiGovernor := middleware.NewAIGovernor(middleware.AIGovernanceConfig{
		QuotaProvider: aiMeteringStore,
		Store:         govStore,
		SchoolBYOKChecker: func(ctx context.Context, schoolID string) (bool, error) {
			cfg, err := schoolAISvc.ResolveSchoolAIConfig(ctx, schoolID)
			if err != nil {
				return false, err
			}
			return cfg != nil && strings.TrimSpace(cfg.APIKey) != "", nil
		},
		FamilyBonusChecker: func(ctx context.Context, schoolID, userID, role string, now time.Time) (int64, error) {
			rem, _, err := billingSvc.GetUserActiveFamilyPackSummary(ctx, schoolID, userID, role, now)
			return rem, err
		},
		FamilyPackReserver: familyPackReserver,
		FamilyPackReleaser: billingSvc.ReleaseFamilyAIPackReservation,
		ExamLockChecker: func(ctx context.Context, user *auth.AuthUser) error {
			return service.CheckStudentActiveTimedQuizLock(ctx, deps.DB, user)
		},
		DemoForceMock:       deps.Config.AI.DemoForceMock,
		DemoDailyTokenLimit: deps.Config.AI.DemoDailyTokenLimit,
		DemoRPMLimit:        deps.Config.AI.DemoRPMLimit,
		DemoTPMLimit:        deps.Config.AI.DemoTPMLimit,
		DemoMaxConcurrent:   deps.Config.AI.DemoMaxConcurrent,
		IsProd:              isProd,
	})
	aiMeteringSvc.SetGovernanceCallbacks(
		aiGovernor.InvalidateQuotaPolicy,
		aiGovernor.AddDailyPlatformTokens,
		aiGovernor.InvalidateDailyPlatformTokens,
	)
	aiMeteringSvc.SetTPMUsageCallback(aiGovernor.RecordTPMUsage)
	aiMeteringSvc.SetFamilyPackDeductCallback(func(ctx context.Context, ev ai.UsageEvent, requestID string) error {
		_, err := billingSvc.DeductFamilyAIPackTokens(ctx, repository.DeductFamilyAIPackInput{
			SchoolID:      ev.SchoolID,
			UserID:        ev.UserID,
			UserRole:      ev.Role,
			RequestID:     requestID,
			Endpoint:      ev.Endpoint,
			Tokens:        int64(ev.TotalTokens),
			ReservationID: ev.FamilyPackReservationID,
			Now:           ev.CreatedAt,
		})
		return err
	})
	aiMeteringSvc.SetFamilyPackReleaseCallback(billingSvc.ReleaseFamilyAIPackReservation)
	billingSvc.SetQuotaChangedCallback(aiGovernor.InvalidateQuotaPolicy)
	paperScanSvc.SetQuotaGovernor(aiGovernor)
	voiceTranscriptionSvc.SetAdmissionController(aiGovernor.AcquireBackgroundAdmission)
	voiceTranscriptionSvc.SetUsageHook(aiMeteringSvc.UsageHook())

	mailer := deps.Mailer
	if mailer == nil {
		mailer = mail.NewMailer(deps.Config.Mail)
	}
	authHandler := handler.NewAuthHandler(
		authSvc,
		deps.Authenticator,
		isProd,
		mailer,
		deps.Config.ResetPasswordBaseURL(),
		deps.OnPasswordResetIssued,
	)
	authHandler.SetDemoLoginEnabled(deps.Config.EnableDemoLogin)
	authHandler.SetSandboxTourEnabled(deps.Config.EnableSandboxTour)
	oauthRegistry := oauth.NewRegistry(deps.Config.OAuth, nil)
	oauthSvc := service.NewOAuthService(oauthRegistry, oauth.NewStateStore(0), authRepo, authSvc)
	oauthSvc.SetAuditService(auditSvc)
	authHandler.SetOAuthService(oauthSvc)
	staffRepo := repository.NewStaffRepository(deps.DB)
	staffSvc := service.NewStaffService(
		staffRepo,
		authRepo,
		mailer,
		deps.Config.SchoolBootstrapToken,
		deps.Config.ResetPasswordBaseURL(),
	)
	staffSvc.SetProductionMode(isProd)
	staffSvc.SetAuditService(auditSvc)
	staffSvc.SetSeatGuardService(seatGuardSvc)
	staffSvc.SetErrorRecorder(obsSvc)
	if deps.OnStaffReady != nil {
		deps.OnStaffReady(staffSvc)
	}
	staffHandler := handler.NewStaffHandler(staffSvc, deps.Authenticator, isProd)
	storageHandler := handler.NewStorageHandler(storageSvc, deps.Authenticator, isProd)
	classHandler := handler.NewClassHandler(classSvc, deps.Authenticator, isProd)
	attHandler := handler.NewAttendanceHandler(attSvc, deps.Authenticator, isProd)
	ttHandler := handler.NewTimetableHandler(ttSvc, deps.Authenticator, isProd)
	behaviorHandler := handler.NewBehaviorHandler(behaviorSvc, deps.Authenticator, isProd)

	// Phase 2B handlers
	var idempotencyStore repository.IdempotencyStore = deps.IdempotencyStore
	if idempotencyStore == nil {
		if deps.DB != nil {
			idempotencyStore = repository.NewPostgresIdempotencyStore(deps.DB)
		} else {
			idempotencyStore = repository.NewMemoryIdempotencyStore()
		}
	}
	idempotencyMW := middleware.IdempotencyMiddleware(idempotencyStore, middleware.DefaultIdempotencyTTL)

	commHandler := handler.NewCommunicationHandler(commSvc, deps.Authenticator, isProd)
	commSvc.SetMailer(mailer)
	commSvc.SetAppBaseURL(deps.Config.ResetPasswordBaseURL())
	commHandler.SetAuditService(auditSvc)
	commHandler.SetIdempotencyMiddleware(idempotencyMW)
	if deps.BatchSendRateLimiter != nil {
		commHandler.SetBatchSendRateLimiter(deps.BatchSendRateLimiter)
	}
	publicShareHandler := handler.NewPublicShareHandler(publicShareSvc, deps.Authenticator, isProd)
	parentConferenceHandler := handler.NewParentConferenceHandler(parentConferenceSvc, deps.Authenticator, isProd)
	if deps.BatchSendRateLimiter != nil {
		parentConferenceHandler.SetRemindRateLimiter(deps.BatchSendRateLimiter)
	}
	textbookHandler := handler.NewTextbookHandler(textbookSvc, deps.Authenticator, isProd)
	asgHandler := handler.NewAssignmentHandler(asgSvc, deps.Authenticator, isProd)
	asgHandler.SetIdempotencyMiddleware(idempotencyMW)
	mistakeHandler := handler.NewMistakeHandler(mistakeSvc, deps.Authenticator, isProd)
	mistakeHandler.SetGovernor(aiGovernor)
	mistakeHandler.SetIdempotencyMiddleware(idempotencyMW)
	paperScanWorksheetHandler := handler.NewPaperScanWorksheetHandler(paperScanSvc, printWorksheetSvc, deps.Authenticator, isProd)
	paperScanWorksheetHandler.SetGovernor(aiGovernor)

	// Wave 1 teacher workflows handler
	twHandler := handler.NewTeacherWorkflowHandler(twSvc, deps.Authenticator, isProd)
	twHandler.SetAuditService(auditSvc)
	termReportCardHandler := handler.NewTermReportCardHandler(termReportCardSvc, deps.Authenticator, isProd)
	termReportCardHandler.SetGovernor(aiGovernor)
	recycleBinHandler := handler.NewRecycleBinHandler(recycleBinSvc, deps.Authenticator, isProd)

	// Phase 3A AI handler
	aiCustomInstrRepo := repository.NewAICustomInstructionsRepository(deps.DB)
	aiCustomInstrSvc := service.NewAICustomInstructionsService(aiCustomInstrRepo)
	aiSvc.SetCustomInstructionsService(aiCustomInstrSvc)

	aiHandler := handler.NewAIHandler(aiSvc, deps.Authenticator, isProd)
	aiHandler.SetGovernor(aiGovernor)
	aiHandler.SetSchoolSettingsService(schoolAISvc)
	aiHandler.SetCustomInstructionsService(aiCustomInstrSvc)
	aiHandler.SetMeteringStore(aiMeteringStore)
	aiHandler.SetMeteringService(aiMeteringSvc)
	aiHandler.SetBillingService(billingSvc)
	aiHandler.SetErrorRecorder(obsSvc)
	aiAdminHandler := handler.NewAIAdminHandler(aiMeteringSvc, deps.Authenticator, isProd)
	aiAdminHandler.SetBillingService(billingSvc)

	// Phase 3B Agent runtime & handler
	agentRuntime := deps.AgentRuntime
	if agentRuntime == nil {
		bundle := &agent.ServiceBundle{
			Pool:                  deps.DB,
			AuthRepo:              authRepo,
			ClassRepo:             classRepo,
			CommRepo:              commRepo,
			TextbookRepo:          textbookRepo,
			AuthSvc:               authSvc,
			ClassSvc:              classSvc,
			AttendanceSvc:         attSvc,
			TimetableSvc:          ttSvc,
			BehaviorSvc:           behaviorSvc,
			CommSvc:               commSvc,
			TextbookSvc:           textbookSvc,
			AssignmentSvc:         asgSvc,
			MistakeSvc:            mistakeSvc,
			AIRepo:                aiRepo,
			AISvc:                 aiSvc,
			CustomInstructionsSvc: aiCustomInstrSvc,
			TeacherWorkflowSvc:    twSvc,
			RecycleBinSvc:         recycleBinSvc,
		}
		agentRuntime = agent.NewRuntimeService(aiRegistry, deps.AgentToolRegistry, bundle)
	}
	agentRuntime.SetErrorRecorder(obsSvc)
	agentRuntime.SetWorkflowQuotaChecker(aiGovernor.CheckBackgroundQuota)
	agentRuntime.SetWorkflowAdmissionController(aiGovernor.AcquireBackgroundAdmission)
	if deps.OnAgentRuntimeReady != nil {
		deps.OnAgentRuntimeReady(agentRuntime)
	}
	weeklyReportScheduler := service.NewWeeklyReportSchedulerService(deps.DB, aiSvc)
	if deps.Config.WeeklyReportWorkerConcurrency > 0 {
		weeklyReportScheduler.SetWorkerConcurrency(deps.Config.WeeklyReportWorkerConcurrency)
	}
	if deps.Config.WeeklyReportItemTimeout > 0 {
		weeklyReportScheduler.SetItemTimeout(deps.Config.WeeklyReportItemTimeout)
	}
	weeklyReportScheduler.SetErrorRecorder(obsSvc)
	weeklyReportScheduler.SetMailer(mailer)
	weeklyReportScheduler.SetAppBaseURL(deps.Config.ResetPasswordBaseURL())
	weeklyReportScheduler.SetQuotaChecker(func(ctx context.Context, user *auth.AuthUser, _ string) error {
		if user == nil {
			return nil
		}
		return aiGovernor.CheckBackgroundQuota(ctx, user.SchoolID, user.Role)
	})
	if deps.OnWeeklyReportSchedulerReady != nil {
		deps.OnWeeklyReportSchedulerReady(weeklyReportScheduler)
	}
	agentHandler := handler.NewAgentHandler(agentRuntime, deps.Authenticator, isProd)
	agentHandler.SetGovernor(aiGovernor)
	agentHandler.SetErrorRecorder(obsSvc)
	obsHandler := handler.NewObservabilityHandler(obsSvc, deps.Authenticator, isProd)
	obsHandler.SetSystemScopeAccess(
		deps.Config.ObsAllowSystemScope,
		deps.Config.ObsSystemAdminEmails,
		deps.Config.ObsSystemAdminUserIDs,
	)
	obsHandler.SetAuditService(auditSvc)
	var feedbackStore repository.FeedbackStore = deps.FeedbackStore
	if feedbackStore == nil {
		if deps.DB != nil {
			feedbackStore = repository.NewFeedbackRepository(deps.DB)
		} else {
			feedbackStore = repository.NewMemoryFeedbackStore()
		}
	}
	feedbackSvc := service.NewFeedbackService(feedbackStore)
	feedbackSvc.SetStorageService(storageSvc)
	feedbackSvc.SetNotificationPool(deps.DB)
	feedbackSvc.SetErrorRecorder(obsSvc)
	feedbackHandler := handler.NewFeedbackHandler(feedbackSvc, deps.Authenticator, isProd)
	feedbackHandler.SetAuditService(auditSvc)
	feedbackHandler.SetIdempotencyMiddleware(idempotencyMW)
	auditHandler := handler.NewAuditHandler(auditSvc, deps.Authenticator, isProd)

	var searchStore repository.SearchStore = deps.SearchStore
	if searchStore == nil {
		searchStore = repository.NewSearchRepository(deps.DB)
	}
	searchHandler := handler.NewSearchHandler(searchStore, deps.Authenticator, isProd)
	classCommentHandler := handler.NewClassCommentHandler(classCommentSvc, deps.Authenticator, isProd)

	trustedConferenceDomains := deps.Config.EffectiveTrustedConferenceDomains()
	trustedCheckoutDomains := deps.Config.EffectiveTrustedCheckoutDomains()

	api := engine.Group("/api")
	api.Use(middleware.SandboxReadOnlyMiddleware(deps.Authenticator))
	api.Use(documentDeleteAuditMiddleware(auditSvc))
	{
		api.GET("/health", healthHandler(deps.Config, dbHealth, deps.Storage))
		api.GET("/preview-policy", func(c *gin.Context) {
			c.Header("Cache-Control", "public, max-age=300")
			c.JSON(http.StatusOK, gin.H{
				"trustedConferenceDomains": trustedConferenceDomains,
				"trustedCheckoutDomains":   trustedCheckoutDomains,
			})
		})
		authHandler.RegisterRoutes(api)
		staffHandler.RegisterRoutes(api)
		storageHandler.RegisterRoutes(api)
		classHandler.RegisterRoutes(api)
		attHandler.RegisterRoutes(api)
		ttHandler.RegisterRoutes(api)
		behaviorHandler.RegisterRoutes(api)
		commHandler.RegisterRoutes(api)
		publicShareHandler.RegisterRoutes(api)
		parentConferenceHandler.RegisterRoutes(api)
		classCommentHandler.RegisterRoutes(api)
		textbookHandler.RegisterRoutes(api)
		asgHandler.RegisterRoutes(api)
		mistakeHandler.RegisterRoutes(api)
		paperScanWorksheetHandler.RegisterRoutes(api)
		twHandler.RegisterRoutes(api)
		termReportCardHandler.RegisterRoutes(api)
		recycleBinHandler.RegisterRoutes(api)
		aiHandler.RegisterRoutes(api)
		aiAdminHandler.RegisterRoutes(api)
		agentHandler.RegisterRoutes(api)
		obsHandler.RegisterRoutes(api)
		feedbackHandler.RegisterRoutes(api)
		auditHandler.RegisterRoutes(api)
		searchHandler.RegisterRoutes(api)
	}

	// Serve dist/client static files and fallback non-/api/* routes to index.html.
	engine.NoRoute(spaHandler(deps.Config.StaticDir))

	return engine
}

func auditContextMiddleware() gin.HandlerFunc {
	return func(c *gin.Context) {
		if c.Request != nil {
			meta := service.AuditRequestMeta{
				IPAddress: strings.TrimSpace(c.ClientIP()),
				UserAgent: strings.TrimSpace(c.Request.UserAgent()),
				RequestID: strings.TrimSpace(observability.RequestIDFromGin(c)),
			}
			c.Request = c.Request.WithContext(service.WithAuditRequestMeta(c.Request.Context(), meta))
		}
		c.Next()
	}
}

func documentDeleteAuditMiddleware(auditSvc *service.AuditService) gin.HandlerFunc {
	return func(c *gin.Context) {
		if auditSvc == nil || c.Request == nil || c.Request.Method != http.MethodDelete {
			c.Next()
			return
		}
		// Match DELETE /api/documents/:id (exclude nested /annotations/:annotationId).
		const prefix = "/api/documents/"
		path := c.Request.URL.Path
		if !strings.HasPrefix(path, prefix) {
			c.Next()
			return
		}
		docID := strings.TrimSpace(strings.TrimPrefix(path, prefix))
		if docID == "" || strings.Contains(docID, "/") {
			c.Next()
			return
		}

		ctx := c.Request.Context()
		beforeSnap := auditSvc.LoadDocumentSnapshot(ctx, docID)

		c.Next()

		status := c.Writer.Status()
		if status >= http.StatusOK && status < http.StatusMultipleChoices {
			if user, ok := auth.CurrentUser(c); ok && user != nil {
				if err := auditSvc.Record(ctx, service.AuditRecordInput{
					SchoolID:       user.SchoolID,
					ActorID:        user.ID,
					ActorRole:      user.Role,
					Action:         "document.delete",
					ResourceType:   "textbook_document",
					ResourceID:     docID,
					BeforeSnapshot: beforeSnap,
					AfterSnapshot:  map[string]any{"deleted": true},
				}); err != nil {
					slog.ErrorContext(ctx, "document_delete_audit_write_failed",
						slog.String("document_id", docID),
						slog.String("actor_id", user.ID),
						slog.String("error", err.Error()),
					)
				}
			}
		}
	}
}

func corsMiddleware(allowedOrigins []string, isProd bool) gin.HandlerFunc {
	allowAll := false
	originSet := make(map[string]struct{}, len(allowedOrigins))
	for _, o := range allowedOrigins {
		trimmed := strings.TrimSpace(o)
		if trimmed == "*" {
			if isProd {
				slog.Warn("CORS_ALLOW_ORIGINS contains wildcard '*' in production; ignoring wildcard and enforcing explicit allowlist")
				continue
			}
			allowAll = true
			continue
		}
		if trimmed != "" {
			originSet[trimmed] = struct{}{}
		}
	}

	return func(c *gin.Context) {
		origin := strings.TrimSpace(c.GetHeader("Origin"))
		if origin != "" {
			if _, allowed := originSet[origin]; allowed {
				c.Header("Access-Control-Allow-Origin", origin)
				c.Header("Vary", "Origin")
				c.Header("Access-Control-Allow-Credentials", "true")
				c.Header("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS")
				c.Header("Access-Control-Allow-Headers", "Authorization, Content-Type, Accept, X-Requested-With, X-Request-ID, Idempotency-Key")
				c.Header("Access-Control-Expose-Headers", "X-Request-ID, X-Idempotent-Replayed")
			} else if allowAll {
				// Never reflect arbitrary Origin or emit Access-Control-Allow-Credentials: true with wildcard '*'.
				c.Header("Access-Control-Allow-Origin", "*")
				c.Header("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS")
				c.Header("Access-Control-Allow-Headers", "Authorization, Content-Type, Accept, X-Requested-With, X-Request-ID, Idempotency-Key")
				c.Header("Access-Control-Expose-Headers", "X-Request-ID, X-Idempotent-Replayed")
			}
		}

		if c.Request.Method == http.MethodOptions {
			c.AbortWithStatus(http.StatusNoContent)
			return
		}
		c.Next()
	}
}
