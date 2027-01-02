package config

import (
	"log/slog"
	"net"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"
)

const (
	DefaultListenAddr                    = ":8787"
	DefaultAppEnv                        = "development"
	DefaultAppDomain                     = "eduos.297782.xyz"
	DefaultDatabaseURL                   = "postgres://trieduos:trieduos@127.0.0.1:5432/trieduos?sslmode=disable"
	DefaultDBMaxConns                    = int32(20)
	DefaultDBMinConns                    = int32(2)
	DefaultDBMaxConnLifetime             = 30 * time.Minute
	DefaultDBMaxConnIdleTime             = 5 * time.Minute
	DefaultDBHealthCheckPeriod           = 1 * time.Minute
	DefaultMigrationsDir                 = "server/migrations"
	DefaultStorageDir                    = "data/storage"
	DefaultStaticDir                     = "dist/client"
	DefaultJWTSecret                     = "trieduos-dev-jwt-secret-change-in-production"
	MinProductionJWTSecretBytes          = 32
	DefaultSessionCookieName             = "trieduos_session"
	DefaultAIDefaultProvider             = "openai"
	DefaultOpenAIBaseURL                 = "https://api.openai.com/v1"
	DefaultOpenAIModel                   = "gpt-4o-mini"
	DefaultGeminiBaseURL                 = "https://generativelanguage.googleapis.com/v1beta"
	DefaultGeminiModel                   = "gemini-2.0-flash"
	DefaultAnthropicBaseURL              = "https://api.anthropic.com/v1"
	DefaultAnthropicModel                = "claude-3-5-sonnet-latest"
	DefaultCustomAIModel                 = "gpt-4o-mini"
	DefaultMailFromName                  = "TriEduOS"
	DefaultMailSMTPPort                  = 587
	DefaultMailResendBaseURL             = "https://api.resend.com"
	DefaultMailTimeout                   = 8 * time.Second
	MinMailTimeout                       = 5 * time.Second
	MaxMailTimeout                       = 10 * time.Second
	DefaultObsEventRetentionDays         = 30
	DefaultObsGroupRetentionDays         = 90
	DefaultObsCleanupInterval            = 6 * time.Hour
	DefaultObsCleanupBatchSize           = 500
	DefaultObsCleanupBudget              = 30 * time.Second
	DefaultObsAlertCooldown              = 15 * time.Minute
	DefaultObsAlert5xxWindow             = 5 * time.Minute
	DefaultObsAlert5xxThreshold          = 20
	DefaultObsAlertClientWindow          = 5 * time.Minute
	DefaultObsAlertClientThreshold       = 10
	DefaultObsAlertDropThreshold         = int64(10)
	DefaultObsAlertHTTPTimeout           = 5 * time.Second
	DefaultAssignmentAutoRemindInterval  = 1 * time.Minute
	DefaultAgentWorkflowScanInterval     = 30 * time.Second
	DefaultWeeklyReportWorkerConcurrency = 6
	DefaultWeeklyReportItemTimeout       = 18 * time.Second
	DefaultAIDemoDailyTokenLimit         = int64(20000)
	DefaultAIDemoRPMLimit                = 10
	DefaultAIDemoTPMLimit                = int64(8000)
	DefaultAIDemoMaxConcurrent           = 2
	DefaultVoiceTranscriptionModel       = "whisper-1"
	DefaultVoiceTranscriptionTimeout     = 25 * time.Second
	DefaultBillingStripeAPIBaseURL       = "https://api.stripe.com"
	DefaultBillingAlipayGatewayURL       = "https://openapi.alipay.com/gateway.do"
	DefaultBillingRefundWindowDays       = 7
	DefaultBillingWebhookTolerance       = 5 * time.Minute
)

// BillingConfig holds pluggable payment gateway and refund policy configuration.
type BillingConfig struct {
	Provider                     string
	AllowSandboxGateway          bool
	ReturnBaseURL                string
	WebhookSecret                string
	WebhookTolerance             time.Duration
	StripeSecretKey              string
	StripeWebhookSecret          string
	StripeAPIBaseURL             string
	AlipayAppID                  string
	AlipayPrivateKey             string
	AlipayPublicKey              string
	AlipayGatewayURL             string
	SchoolRefundWindowDays       int
	FamilyPackRefundWindowDays   int
	PlatformFinanceEmails        []string
	PlatformFinanceUserIDs       []string
	AllowSandboxCorporateConfirm bool
}

// VoiceTranscriptionConfig holds optional async speech-to-text transcription settings.
type VoiceTranscriptionConfig struct {
	Enabled        bool
	Endpoint       string
	APIKey         string
	Model          string
	ResponseFormat string
	Timeout        time.Duration
}

// IsConfigured reports whether async voice transcription is enabled and has an endpoint and API key.
func (v VoiceTranscriptionConfig) IsConfigured() bool {
	return v.Enabled && strings.TrimSpace(v.Endpoint) != "" && strings.TrimSpace(v.APIKey) != ""
}

// MailConfig holds pluggable outbound email gateway configuration (SMTP or Resend).
type MailConfig struct {
	Provider      string
	FromAddress   string
	FromName      string
	AppBaseURL    string
	Timeout       time.Duration
	SMTPHost      string
	SMTPPort      int
	SMTPUsername  string
	SMTPPassword  string
	SMTPStartTLS  bool
	SMTPUseTLS    bool
	ResendAPIKey  string
	ResendBaseURL string
}

// IsConfigured reports whether a supported mail provider has the required settings.
func (m MailConfig) IsConfigured() bool {
	if strings.TrimSpace(m.FromAddress) == "" {
		return false
	}
	switch strings.ToLower(strings.TrimSpace(m.Provider)) {
	case "smtp":
		return strings.TrimSpace(m.SMTPHost) != "" && m.SMTPPort > 0
	case "resend":
		return strings.TrimSpace(m.ResendAPIKey) != ""
	default:
		return false
	}
}

// AIConfig holds server-side default credentials and model settings for external AI providers.
type AIConfig struct {
	DefaultProvider       string
	SettingsEncryptionKey string
	OpenAIAPIKey          string
	OpenAIBaseURL         string
	OpenAIModel           string
	GeminiAPIKey          string
	GeminiBaseURL         string
	GeminiModel           string
	AnthropicAPIKey       string
	AnthropicBaseURL      string
	AnthropicModel        string
	CustomAIAPIKey        string
	CustomAIBaseURL       string
	CustomAIModel         string
	// 演示账号 AI 治理隔离配置（默认低配额，可选强制 Mock 降级）
	DemoForceMock       bool
	DemoDailyTokenLimit int64
	DemoRPMLimit        int
	DemoTPMLimit        int64
	DemoMaxConcurrent   int
}

// OAuthProviderConfig holds runtime settings for a single OIDC/OAuth2 provider.
type OAuthProviderConfig struct {
	ClientID     string
	ClientSecret string
	RedirectURL  string
	Tenant       string
	AuthURL      string
	TokenURL     string
	UserInfoURL  string
}

// IsConfigured reports whether the provider has both ClientID and ClientSecret set.
func (p OAuthProviderConfig) IsConfigured() bool {
	return strings.TrimSpace(p.ClientID) != "" && strings.TrimSpace(p.ClientSecret) != ""
}

// OAuthConfig holds configurable OIDC/OAuth2 SSO provider credentials.
type OAuthConfig struct {
	CallbackBaseURL string
	Google          OAuthProviderConfig
	Microsoft       OAuthProviderConfig
	WeChat          OAuthProviderConfig
	DingTalk        OAuthProviderConfig
}

// ObservabilityAlertConfig holds active Webhook alerting configuration for observability.
type ObservabilityAlertConfig struct {
	WebhookURL           string
	WebhookSecret        string
	Cooldown             time.Duration
	ServerErrorWindow    time.Duration
	ServerErrorThreshold int
	ClientErrorWindow    time.Duration
	ClientErrorThreshold int
	DropThreshold        int64
	HTTPTimeout          time.Duration
}

// Config holds runtime configuration for the Go + Gin TriEduOS server.
type Config struct {
	ListenAddr                    string
	AppEnv                        string
	GinMode                       string
	AppDomain                     string
	DatabaseURL                   string
	DBMaxConns                    int32
	DBMinConns                    int32
	DBMaxConnLifetime             time.Duration
	DBMaxConnIdleTime             time.Duration
	DBHealthCheckPeriod           time.Duration
	MigrationsDir                 string
	StorageDir                    string
	StaticDir                     string
	JWTSecret                     string
	SessionCookieName             string
	SchoolBootstrapToken          string
	EnableDemoLogin               bool
	EnableSandboxTour             bool
	TrustedProxies                []string
	CORSAllowOrigins              []string
	TrustedConferenceDomains      []string
	TrustedCheckoutDomains        []string
	CSPFrameSrcDomains            []string
	LogLevel                      string
	ObsEventRetentionDays         int
	ObsGroupRetentionDays         int
	ObsCleanupInterval            time.Duration
	ObsCleanupBatchSize           int
	ObsCleanupBudget              time.Duration
	ObsAllowSystemScope           bool
	ObsSystemAdminEmails          []string
	ObsSystemAdminUserIDs         []string
	ObsAlert                      ObservabilityAlertConfig
	AssignmentAutoRemindInterval  time.Duration
	AgentWorkflowScanInterval     time.Duration
	WeeklyReportWorkerConcurrency int
	WeeklyReportItemTimeout       time.Duration
	AI                            AIConfig
	VoiceTranscription            VoiceTranscriptionConfig
	Mail                          MailConfig
	OAuth                         OAuthConfig
	Billing                       BillingConfig
}

// Load reads configuration from environment variables with sensible defaults.
func Load() Config {
	listenAddr := firstNonEmpty(os.Getenv("LISTEN_ADDR"), formatPort(os.Getenv("PORT")), DefaultListenAddr)
	appEnv := firstNonEmpty(os.Getenv("APP_ENV"), DefaultAppEnv)
	ginMode := strings.TrimSpace(os.Getenv("GIN_MODE"))
	appDomain := firstNonEmpty(os.Getenv("APP_DOMAIN"), DefaultAppDomain)
	databaseURL := firstNonEmpty(os.Getenv("DATABASE_URL"), DefaultDatabaseURL)
	dbMaxConns := parsePositiveInt32(os.Getenv("DB_MAX_CONNS"), DefaultDBMaxConns)
	dbMinConns := min(parseNonNegativeInt32(os.Getenv("DB_MIN_CONNS"), DefaultDBMinConns), dbMaxConns)
	dbMaxConnLifetime := parsePositiveDuration(os.Getenv("DB_MAX_CONN_LIFETIME"), DefaultDBMaxConnLifetime)
	dbMaxConnIdleTime := parsePositiveDuration(os.Getenv("DB_MAX_CONN_IDLE_TIME"), DefaultDBMaxConnIdleTime)
	dbHealthCheckPeriod := parsePositiveDuration(os.Getenv("DB_HEALTH_CHECK_PERIOD"), DefaultDBHealthCheckPeriod)
	migrationsDir := firstNonEmpty(os.Getenv("MIGRATIONS_DIR"), DefaultMigrationsDir)
	storageDir := firstNonEmpty(os.Getenv("STORAGE_DIR"), DefaultStorageDir)
	staticDir := firstNonEmpty(os.Getenv("STATIC_DIR"), DefaultStaticDir)
	jwtSecret := firstNonEmpty(os.Getenv("JWT_SECRET"), os.Getenv("SESSION_SECRET"), DefaultJWTSecret)
	sessionCookieName := firstNonEmpty(os.Getenv("SESSION_COOKIE_NAME"), DefaultSessionCookieName)
	schoolBootstrapToken := strings.TrimSpace(os.Getenv("SCHOOL_BOOTSTRAP_TOKEN"))
	isProd := strings.EqualFold(strings.TrimSpace(appEnv), "production") || strings.EqualFold(ginMode, "release")
	enableDemoLogin := parseBool(os.Getenv("ENABLE_DEMO_LOGIN"), !isProd)
	enableSandboxTour := parseBool(os.Getenv("ENABLE_SANDBOX_TOUR"), true)
	trustedProxies := parseCSV(os.Getenv("TRUSTED_PROXIES"))

	corsOrigins := parseCSV(os.Getenv("CORS_ALLOW_ORIGINS"))
	if len(corsOrigins) == 0 {
		corsOrigins = defaultCORSOrigins(appDomain, appEnv)
	}
	trustedConferenceDomains := NormalizeTrustedDomains(parseCSV(os.Getenv("TRUSTED_CONFERENCE_DOMAINS")))
	if len(trustedConferenceDomains) == 0 {
		trustedConferenceDomains = DefaultTrustedConferenceDomains()
	}
	trustedCheckoutDomains := NormalizeTrustedDomains(parseCSV(os.Getenv("TRUSTED_CHECKOUT_DOMAINS")))
	if len(trustedCheckoutDomains) == 0 {
		trustedCheckoutDomains = DefaultTrustedCheckoutDomains()
	}
	cspFrameSrcDomains := NormalizeTrustedDomains(parseCSV(firstNonEmpty(
		os.Getenv("CSP_FRAME_SRC_DOMAINS"),
		os.Getenv("TRUSTED_PREVIEW_FRAME_DOMAINS"),
	)))

	aiCfg := AIConfig{
		DefaultProvider:       firstNonEmpty(os.Getenv("AI_DEFAULT_PROVIDER"), DefaultAIDefaultProvider),
		SettingsEncryptionKey: strings.TrimSpace(os.Getenv("AI_SETTINGS_ENCRYPTION_KEY")),
		OpenAIAPIKey:          strings.TrimSpace(os.Getenv("OPENAI_API_KEY")),
		OpenAIBaseURL:         firstNonEmpty(os.Getenv("OPENAI_BASE_URL"), DefaultOpenAIBaseURL),
		OpenAIModel:           firstNonEmpty(os.Getenv("OPENAI_MODEL"), DefaultOpenAIModel),
		GeminiAPIKey:          strings.TrimSpace(os.Getenv("GEMINI_API_KEY")),
		GeminiBaseURL:         firstNonEmpty(os.Getenv("GEMINI_BASE_URL"), DefaultGeminiBaseURL),
		GeminiModel:           firstNonEmpty(os.Getenv("GEMINI_MODEL"), DefaultGeminiModel),
		AnthropicAPIKey:       strings.TrimSpace(os.Getenv("ANTHROPIC_API_KEY")),
		AnthropicBaseURL:      firstNonEmpty(os.Getenv("ANTHROPIC_BASE_URL"), DefaultAnthropicBaseURL),
		AnthropicModel:        firstNonEmpty(os.Getenv("ANTHROPIC_MODEL"), DefaultAnthropicModel),
		CustomAIAPIKey:        strings.TrimSpace(os.Getenv("CUSTOM_AI_API_KEY")),
		CustomAIBaseURL:       strings.TrimSpace(os.Getenv("CUSTOM_AI_BASE_URL")),
		CustomAIModel:         firstNonEmpty(os.Getenv("CUSTOM_AI_MODEL"), DefaultCustomAIModel),
		DemoForceMock:         parseBool(os.Getenv("AI_DEMO_FORCE_MOCK"), false),
		DemoDailyTokenLimit:   parsePositiveInt64(os.Getenv("AI_DEMO_DAILY_TOKEN_LIMIT"), DefaultAIDemoDailyTokenLimit),
		DemoRPMLimit:          int(parsePositiveInt32(os.Getenv("AI_DEMO_RPM_LIMIT"), int32(DefaultAIDemoRPMLimit))),
		DemoTPMLimit:          parsePositiveInt64(os.Getenv("AI_DEMO_TPM_LIMIT"), DefaultAIDemoTPMLimit),
		DemoMaxConcurrent:     int(parsePositiveInt32(os.Getenv("AI_DEMO_MAX_CONCURRENT"), int32(DefaultAIDemoMaxConcurrent))),
	}

	mailProvider := strings.ToLower(strings.TrimSpace(os.Getenv("MAIL_PROVIDER")))
	mailFrom := firstNonEmpty(os.Getenv("MAIL_FROM"), os.Getenv("MAIL_FROM_ADDRESS"))
	mailFromName := firstNonEmpty(os.Getenv("MAIL_FROM_NAME"), DefaultMailFromName)
	appBaseURL := normalizeBaseURL(os.Getenv("APP_BASE_URL"), appDomain)
	mailTimeout := clampDuration(
		parsePositiveDuration(os.Getenv("MAIL_TIMEOUT"), DefaultMailTimeout),
		MinMailTimeout,
		MaxMailTimeout,
	)
	smtpPort := int(parsePositiveInt32(os.Getenv("SMTP_PORT"), int32(DefaultMailSMTPPort)))
	smtpUseTLS := parseBool(os.Getenv("SMTP_USE_TLS"), smtpPort == 465)
	smtpStartTLS := parseBool(os.Getenv("SMTP_STARTTLS"), !smtpUseTLS)

	mailCfg := MailConfig{
		Provider:      mailProvider,
		FromAddress:   mailFrom,
		FromName:      mailFromName,
		AppBaseURL:    appBaseURL,
		Timeout:       mailTimeout,
		SMTPHost:      strings.TrimSpace(os.Getenv("SMTP_HOST")),
		SMTPPort:      smtpPort,
		SMTPUsername:  firstNonEmpty(os.Getenv("SMTP_USER"), os.Getenv("SMTP_USERNAME")),
		SMTPPassword:  firstNonEmpty(os.Getenv("SMTP_PASS"), os.Getenv("SMTP_PASSWORD")),
		SMTPStartTLS:  smtpStartTLS,
		SMTPUseTLS:    smtpUseTLS,
		ResendAPIKey:  strings.TrimSpace(os.Getenv("RESEND_API_KEY")),
		ResendBaseURL: strings.TrimRight(firstNonEmpty(os.Getenv("RESEND_BASE_URL"), DefaultMailResendBaseURL), "/"),
	}

	oauthCallbackBaseURL := normalizeBaseURL(firstNonEmpty(os.Getenv("OAUTH_CALLBACK_BASE_URL"), os.Getenv("APP_BASE_URL")), appDomain)
	oauthCfg := OAuthConfig{
		CallbackBaseURL: oauthCallbackBaseURL,
		Google: OAuthProviderConfig{
			ClientID:     strings.TrimSpace(os.Getenv("OAUTH_GOOGLE_CLIENT_ID")),
			ClientSecret: strings.TrimSpace(os.Getenv("OAUTH_GOOGLE_CLIENT_SECRET")),
			RedirectURL:  strings.TrimSpace(os.Getenv("OAUTH_GOOGLE_REDIRECT_URL")),
			AuthURL:      strings.TrimSpace(os.Getenv("OAUTH_GOOGLE_AUTH_URL")),
			TokenURL:     strings.TrimSpace(os.Getenv("OAUTH_GOOGLE_TOKEN_URL")),
			UserInfoURL:  strings.TrimSpace(os.Getenv("OAUTH_GOOGLE_USERINFO_URL")),
		},
		Microsoft: OAuthProviderConfig{
			ClientID:     strings.TrimSpace(os.Getenv("OAUTH_MICROSOFT_CLIENT_ID")),
			ClientSecret: strings.TrimSpace(os.Getenv("OAUTH_MICROSOFT_CLIENT_SECRET")),
			RedirectURL:  strings.TrimSpace(os.Getenv("OAUTH_MICROSOFT_REDIRECT_URL")),
			Tenant:       firstNonEmpty(os.Getenv("OAUTH_MICROSOFT_TENANT"), "common"),
			AuthURL:      strings.TrimSpace(os.Getenv("OAUTH_MICROSOFT_AUTH_URL")),
			TokenURL:     strings.TrimSpace(os.Getenv("OAUTH_MICROSOFT_TOKEN_URL")),
			UserInfoURL:  strings.TrimSpace(os.Getenv("OAUTH_MICROSOFT_USERINFO_URL")),
		},
		WeChat: OAuthProviderConfig{
			ClientID:     firstNonEmpty(os.Getenv("OAUTH_WECHAT_APP_ID"), os.Getenv("OAUTH_WECHAT_CLIENT_ID")),
			ClientSecret: firstNonEmpty(os.Getenv("OAUTH_WECHAT_APP_SECRET"), os.Getenv("OAUTH_WECHAT_CLIENT_SECRET")),
			RedirectURL:  strings.TrimSpace(os.Getenv("OAUTH_WECHAT_REDIRECT_URL")),
			AuthURL:      strings.TrimSpace(os.Getenv("OAUTH_WECHAT_AUTH_URL")),
			TokenURL:     strings.TrimSpace(os.Getenv("OAUTH_WECHAT_TOKEN_URL")),
			UserInfoURL:  strings.TrimSpace(os.Getenv("OAUTH_WECHAT_USERINFO_URL")),
		},
		DingTalk: OAuthProviderConfig{
			ClientID:     firstNonEmpty(os.Getenv("OAUTH_DINGTALK_CLIENT_ID"), os.Getenv("OAUTH_DINGTALK_APP_KEY")),
			ClientSecret: firstNonEmpty(os.Getenv("OAUTH_DINGTALK_CLIENT_SECRET"), os.Getenv("OAUTH_DINGTALK_APP_SECRET")),
			RedirectURL:  strings.TrimSpace(os.Getenv("OAUTH_DINGTALK_REDIRECT_URL")),
			AuthURL:      strings.TrimSpace(os.Getenv("OAUTH_DINGTALK_AUTH_URL")),
			TokenURL:     strings.TrimSpace(os.Getenv("OAUTH_DINGTALK_TOKEN_URL")),
			UserInfoURL:  strings.TrimSpace(os.Getenv("OAUTH_DINGTALK_USERINFO_URL")),
		},
	}

	logLevel := strings.TrimSpace(os.Getenv("LOG_LEVEL"))
	obsEventRetentionDays := int(parsePositiveInt32(os.Getenv("OBS_EVENT_RETENTION_DAYS"), int32(DefaultObsEventRetentionDays)))
	obsGroupRetentionDays := int(parsePositiveInt32(os.Getenv("OBS_GROUP_RETENTION_DAYS"), int32(DefaultObsGroupRetentionDays)))
	obsCleanupInterval := parsePositiveDuration(os.Getenv("OBS_CLEANUP_INTERVAL"), DefaultObsCleanupInterval)
	obsCleanupBatchSize := int(parsePositiveInt32(os.Getenv("OBS_CLEANUP_BATCH_SIZE"), int32(DefaultObsCleanupBatchSize)))
	obsCleanupBudget := parsePositiveDuration(os.Getenv("OBS_CLEANUP_BUDGET"), DefaultObsCleanupBudget)
	obsAllowSystemScope := parseBool(os.Getenv("OBS_ALLOW_SYSTEM_SCOPE"), false)
	obsSystemAdminEmails := parseCSV(os.Getenv("OBS_SYSTEM_ADMIN_EMAILS"))
	obsSystemAdminUserIDs := parseCSV(os.Getenv("OBS_SYSTEM_ADMIN_USER_IDS"))
	obsAlertCfg := ObservabilityAlertConfig{
		WebhookURL:           strings.TrimSpace(os.Getenv("OBS_ALERT_WEBHOOK_URL")),
		WebhookSecret:        strings.TrimSpace(os.Getenv("OBS_ALERT_WEBHOOK_SECRET")),
		Cooldown:             parsePositiveDurationWithWarn("OBS_ALERT_COOLDOWN", os.Getenv("OBS_ALERT_COOLDOWN"), DefaultObsAlertCooldown),
		ServerErrorWindow:    parsePositiveDurationWithWarn("OBS_ALERT_5XX_WINDOW", os.Getenv("OBS_ALERT_5XX_WINDOW"), DefaultObsAlert5xxWindow),
		ServerErrorThreshold: parsePositiveIntWithWarn("OBS_ALERT_5XX_THRESHOLD", os.Getenv("OBS_ALERT_5XX_THRESHOLD"), DefaultObsAlert5xxThreshold),
		ClientErrorWindow:    parsePositiveDurationWithWarn("OBS_ALERT_CLIENT_WINDOW", os.Getenv("OBS_ALERT_CLIENT_WINDOW"), DefaultObsAlertClientWindow),
		ClientErrorThreshold: parsePositiveIntWithWarn("OBS_ALERT_CLIENT_THRESHOLD", os.Getenv("OBS_ALERT_CLIENT_THRESHOLD"), DefaultObsAlertClientThreshold),
		DropThreshold:        parsePositiveInt64WithWarn("OBS_ALERT_DROP_THRESHOLD", os.Getenv("OBS_ALERT_DROP_THRESHOLD"), DefaultObsAlertDropThreshold),
		HTTPTimeout:          parsePositiveDurationWithWarn("OBS_ALERT_HTTP_TIMEOUT", os.Getenv("OBS_ALERT_HTTP_TIMEOUT"), DefaultObsAlertHTTPTimeout),
	}
	assignmentAutoRemindInterval := parsePositiveDuration(os.Getenv("ASSIGNMENT_AUTO_REMIND_INTERVAL"), DefaultAssignmentAutoRemindInterval)
	agentWorkflowScanInterval := parsePositiveDuration(os.Getenv("AGENT_WORKFLOW_SCAN_INTERVAL"), DefaultAgentWorkflowScanInterval)
	weeklyReportWorkerConcurrency := parsePositiveIntWithWarn("WEEKLY_REPORT_WORKER_CONCURRENCY", os.Getenv("WEEKLY_REPORT_WORKER_CONCURRENCY"), DefaultWeeklyReportWorkerConcurrency)
	weeklyReportItemTimeout := parsePositiveDuration(os.Getenv("WEEKLY_REPORT_ITEM_TIMEOUT"), DefaultWeeklyReportItemTimeout)

	voiceEndpoint := strings.TrimSpace(os.Getenv("VOICE_TRANSCRIPTION_ENDPOINT"))
	voiceAPIKey := firstNonEmpty(os.Getenv("VOICE_TRANSCRIPTION_API_KEY"), aiCfg.OpenAIAPIKey)
	if voiceEndpoint == "" && voiceAPIKey != "" {
		voiceEndpoint = strings.TrimRight(aiCfg.OpenAIBaseURL, "/") + "/audio/transcriptions"
	}
	voiceCfg := VoiceTranscriptionConfig{
		Enabled:        parseBool(os.Getenv("VOICE_TRANSCRIPTION_ENABLED"), false),
		Endpoint:       voiceEndpoint,
		APIKey:         voiceAPIKey,
		Model:          firstNonEmpty(os.Getenv("VOICE_TRANSCRIPTION_MODEL"), DefaultVoiceTranscriptionModel),
		ResponseFormat: firstNonEmpty(os.Getenv("VOICE_TRANSCRIPTION_RESPONSE_FORMAT"), "verbose_json"),
		Timeout:        parsePositiveDuration(os.Getenv("VOICE_TRANSCRIPTION_TIMEOUT"), DefaultVoiceTranscriptionTimeout),
	}

	billingReturnBase := firstNonEmpty(os.Getenv("BILLING_RETURN_BASE_URL"), normalizeBaseURL(mailCfg.AppBaseURL, appDomain))
	billingCfg := BillingConfig{
		Provider:                     strings.ToLower(strings.TrimSpace(os.Getenv("BILLING_PAYMENT_PROVIDER"))),
		AllowSandboxGateway:          parseBool(os.Getenv("BILLING_ALLOW_SANDBOX_GATEWAY"), !isProd),
		ReturnBaseURL:                billingReturnBase,
		WebhookSecret:                strings.TrimSpace(os.Getenv("BILLING_WEBHOOK_SECRET")),
		WebhookTolerance:             parsePositiveDurationWithWarn("BILLING_WEBHOOK_TOLERANCE", os.Getenv("BILLING_WEBHOOK_TOLERANCE"), DefaultBillingWebhookTolerance),
		StripeSecretKey:              strings.TrimSpace(os.Getenv("STRIPE_SECRET_KEY")),
		StripeWebhookSecret:          strings.TrimSpace(os.Getenv("STRIPE_WEBHOOK_SECRET")),
		StripeAPIBaseURL:             firstNonEmpty(os.Getenv("STRIPE_API_BASE_URL"), DefaultBillingStripeAPIBaseURL),
		AlipayAppID:                  strings.TrimSpace(os.Getenv("ALIPAY_APP_ID")),
		AlipayPrivateKey:             strings.TrimSpace(os.Getenv("ALIPAY_PRIVATE_KEY")),
		AlipayPublicKey:              strings.TrimSpace(os.Getenv("ALIPAY_PUBLIC_KEY")),
		AlipayGatewayURL:             firstNonEmpty(os.Getenv("ALIPAY_GATEWAY_URL"), DefaultBillingAlipayGatewayURL),
		SchoolRefundWindowDays:       parsePositiveIntWithWarn("BILLING_SCHOOL_REFUND_WINDOW_DAYS", os.Getenv("BILLING_SCHOOL_REFUND_WINDOW_DAYS"), DefaultBillingRefundWindowDays),
		FamilyPackRefundWindowDays:   parsePositiveIntWithWarn("BILLING_FAMILY_PACK_REFUND_WINDOW_DAYS", os.Getenv("BILLING_FAMILY_PACK_REFUND_WINDOW_DAYS"), DefaultBillingRefundWindowDays),
		PlatformFinanceEmails:        parseCSV(os.Getenv("BILLING_PLATFORM_FINANCE_EMAILS")),
		PlatformFinanceUserIDs:       parseCSV(os.Getenv("BILLING_PLATFORM_FINANCE_USER_IDS")),
		AllowSandboxCorporateConfirm: !isProd && parseBool(os.Getenv("BILLING_ALLOW_SANDBOX_CORPORATE_CONFIRM"), false),
	}

	return Config{
		ListenAddr:                    listenAddr,
		AppEnv:                        appEnv,
		GinMode:                       ginMode,
		AppDomain:                     appDomain,
		DatabaseURL:                   databaseURL,
		DBMaxConns:                    dbMaxConns,
		DBMinConns:                    dbMinConns,
		DBMaxConnLifetime:             dbMaxConnLifetime,
		DBMaxConnIdleTime:             dbMaxConnIdleTime,
		DBHealthCheckPeriod:           dbHealthCheckPeriod,
		MigrationsDir:                 migrationsDir,
		StorageDir:                    storageDir,
		StaticDir:                     staticDir,
		JWTSecret:                     jwtSecret,
		SessionCookieName:             sessionCookieName,
		SchoolBootstrapToken:          schoolBootstrapToken,
		EnableDemoLogin:               enableDemoLogin,
		EnableSandboxTour:             enableSandboxTour,
		TrustedProxies:                trustedProxies,
		CORSAllowOrigins:              corsOrigins,
		TrustedConferenceDomains:      trustedConferenceDomains,
		TrustedCheckoutDomains:        trustedCheckoutDomains,
		CSPFrameSrcDomains:            cspFrameSrcDomains,
		LogLevel:                      logLevel,
		ObsEventRetentionDays:         obsEventRetentionDays,
		ObsGroupRetentionDays:         obsGroupRetentionDays,
		ObsCleanupInterval:            obsCleanupInterval,
		ObsCleanupBatchSize:           obsCleanupBatchSize,
		ObsCleanupBudget:              obsCleanupBudget,
		ObsAllowSystemScope:           obsAllowSystemScope,
		ObsSystemAdminEmails:          obsSystemAdminEmails,
		ObsSystemAdminUserIDs:         obsSystemAdminUserIDs,
		ObsAlert:                      obsAlertCfg,
		AssignmentAutoRemindInterval:  assignmentAutoRemindInterval,
		AgentWorkflowScanInterval:     agentWorkflowScanInterval,
		WeeklyReportWorkerConcurrency: weeklyReportWorkerConcurrency,
		WeeklyReportItemTimeout:       weeklyReportItemTimeout,
		AI:                            aiCfg,
		VoiceTranscription:            voiceCfg,
		Mail:                          mailCfg,
		OAuth:                         oauthCfg,
		Billing:                       billingCfg,
	}
}

// EffectiveTrustedProxies returns the configured trusted proxy CIDRs/IPs and whether
// TRUSTED_PROXIES was explicitly configured. When unset, it falls back to loopback proxies
// (127.0.0.1, ::1) so bare-metal Nginx reverse proxy headers remain effective.
func (c Config) EffectiveTrustedProxies() (proxies []string, explicit bool) {
	if len(c.TrustedProxies) > 0 {
		out := make([]string, len(c.TrustedProxies))
		copy(out, c.TrustedProxies)
		return out, true
	}
	return []string{"127.0.0.1", "::1"}, false
}

// DefaultTrustedConferenceDomains returns the built-in trusted HTTPS meeting service domains.
func DefaultTrustedConferenceDomains() []string {
	return []string{
		"meeting.tencent.com",
		"voovmeeting.com",
		"zoom.us",
		"zoom.com.cn",
		"teams.microsoft.com",
		"meet.google.com",
		"meeting.dingtalk.com",
		"vc.feishu.cn",
		"meetings.feishu.cn",
		"meeting.feishu.cn",
		"webex.com",
		"meet.jit.si",
		"classin.com",
		"eeo.cn",
	}
}

// DefaultTrustedCheckoutDomains returns the built-in trusted HTTPS payment gateway domains.
func DefaultTrustedCheckoutDomains() []string {
	return []string{
		"checkout.stripe.com",
		"pay.stripe.com",
		"billing.stripe.com",
		"openapi.alipay.com",
		"mapi.alipay.com",
		"excashier.alipay.com",
		"pay.weixin.qq.com",
		"wx.tenpay.com",
	}
}

// NormalizeTrustedDomains cleans, lowercases, deduplicates, and validates domain allowlist entries.
// Entries may be specified as bare domains ("zoom.us"), wildcard subdomains ("*.zoom.us"),
// or HTTPS URLs ("https://meeting.tencent.com"); insecure, IP, localhost, or wildcard-only values are dropped.
func NormalizeTrustedDomains(raw []string) []string {
	if len(raw) == 0 {
		return nil
	}
	seen := make(map[string]struct{}, len(raw))
	out := make([]string, 0, len(raw))
	for _, entry := range raw {
		d := normalizeSingleTrustedDomain(entry)
		if d == "" {
			continue
		}
		if _, exists := seen[d]; exists {
			continue
		}
		seen[d] = struct{}{}
		out = append(out, d)
	}
	return out
}

func normalizeSingleTrustedDomain(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	if strings.Contains(s, "://") {
		parsed, err := url.Parse(s)
		if err != nil || !strings.EqualFold(parsed.Scheme, "https") || parsed.User != nil {
			return ""
		}
		s = parsed.Hostname()
	} else {
		if idx := strings.IndexAny(s, "/?#"); idx >= 0 {
			s = s[:idx]
		}
		if host, _, err := net.SplitHostPort(s); err == nil {
			s = host
		}
	}
	s = strings.ToLower(strings.TrimSpace(s))
	s = strings.TrimPrefix(s, "*.")
	s = strings.TrimSuffix(s, ".")
	if s == "" || strings.Contains(s, "*") || !strings.Contains(s, ".") {
		return ""
	}
	if net.ParseIP(s) != nil {
		return ""
	}
	if s == "localhost" || strings.HasSuffix(s, ".localhost") || strings.HasSuffix(s, ".local") || strings.HasSuffix(s, ".internal") {
		return ""
	}
	for label := range strings.SplitSeq(s, ".") {
		if label == "" || strings.HasPrefix(label, "-") || strings.HasSuffix(label, "-") {
			return ""
		}
		for i := 0; i < len(label); i++ {
			ch := label[i]
			if !((ch >= 'a' && ch <= 'z') || (ch >= '0' && ch <= '9') || ch == '-') {
				return ""
			}
		}
	}
	return s
}

// EffectiveTrustedConferenceDomains returns the active trusted conference domain list.
func (c Config) EffectiveTrustedConferenceDomains() []string {
	if normalized := NormalizeTrustedDomains(c.TrustedConferenceDomains); len(normalized) > 0 {
		return normalized
	}
	return DefaultTrustedConferenceDomains()
}

// EffectiveTrustedCheckoutDomains returns the active trusted payment checkout domain list,
// automatically including any custom HTTPS Alipay gateway host if configured.
func (c Config) EffectiveTrustedCheckoutDomains() []string {
	base := NormalizeTrustedDomains(c.TrustedCheckoutDomains)
	if len(base) == 0 {
		base = DefaultTrustedCheckoutDomains()
	}
	if gw := strings.TrimSpace(c.Billing.AlipayGatewayURL); gw != "" {
		base = append(base, gw)
	}
	return NormalizeTrustedDomains(base)
}

// EffectiveCSPFrameDomains returns the merged trusted HTTPS domain allowlist used for CSP frame-src and child-src.
func (c Config) EffectiveCSPFrameDomains() []string {
	merged := make([]string, 0, len(c.TrustedConferenceDomains)+len(c.TrustedCheckoutDomains)+len(c.CSPFrameSrcDomains)+16)
	merged = append(merged, c.EffectiveTrustedConferenceDomains()...)
	merged = append(merged, c.EffectiveTrustedCheckoutDomains()...)
	merged = append(merged, c.CSPFrameSrcDomains...)
	return NormalizeTrustedDomains(merged)
}

// ResetPasswordBaseURL returns the normalized site base URL used for password reset links.
func (c Config) ResetPasswordBaseURL() string {
	return normalizeBaseURL(c.Mail.AppBaseURL, c.AppDomain)
}

// IsProduction returns true when APP_ENV is set to "production" or GIN_MODE is "release".
func (c Config) IsProduction() bool {
	return strings.EqualFold(strings.TrimSpace(c.AppEnv), "production") ||
		strings.EqualFold(strings.TrimSpace(c.GinMode), "release")
}

// ValidateProductionSecurity enforces fail-closed security invariants in production environments.
// In development/test environments, it returns nil to preserve local ergonomics.
func (c Config) ValidateProductionSecurity() error {
	if !c.IsProduction() {
		return nil
	}
	secret := strings.TrimSpace(c.JWTSecret)
	if secret == "" || secret == DefaultJWTSecret {
		return &SecurityConfigError{
			Field:   "JWT_SECRET",
			Message: "JWT_SECRET must be explicitly configured in production and must not use the default development value",
		}
	}
	if len(secret) < MinProductionJWTSecretBytes {
		return &SecurityConfigError{
			Field:   "JWT_SECRET",
			Message: "JWT_SECRET must be at least 32 bytes long in production",
		}
	}
	return nil
}

// SecurityConfigError describes a startup-blocking security misconfiguration.
type SecurityConfigError struct {
	Field   string
	Message string
}

func (e *SecurityConfigError) Error() string {
	return e.Field + ": " + e.Message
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

func parsePositiveInt64(raw string, fallback int64) int64 {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return fallback
	}
	v, err := strconv.ParseInt(trimmed, 10, 64)
	if err != nil || v <= 0 {
		return fallback
	}
	return v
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

func parsePositiveDurationWithWarn(envKey, raw string, fallback time.Duration) time.Duration {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return fallback
	}
	d, err := time.ParseDuration(trimmed)
	if err != nil || d <= 0 {
		slog.Warn("invalid duration environment variable; falling back to default",
			slog.String("env", envKey),
			slog.String("value", trimmed),
			slog.String("fallback", fallback.String()),
		)
		return fallback
	}
	return d
}

func parsePositiveIntWithWarn(envKey, raw string, fallback int) int {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return fallback
	}
	v, err := strconv.Atoi(trimmed)
	if err != nil || v <= 0 {
		slog.Warn("invalid integer environment variable; falling back to default",
			slog.String("env", envKey),
			slog.String("value", trimmed),
			slog.Int("fallback", fallback),
		)
		return fallback
	}
	return v
}

func parsePositiveInt64WithWarn(envKey, raw string, fallback int64) int64 {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return fallback
	}
	v, err := strconv.ParseInt(trimmed, 10, 64)
	if err != nil || v <= 0 {
		slog.Warn("invalid int64 environment variable; falling back to default",
			slog.String("env", envKey),
			slog.String("value", trimmed),
			slog.Int64("fallback", fallback),
		)
		return fallback
	}
	return v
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

func normalizeBaseURL(rawBaseURL, appDomain string) string {
	trimmed := strings.TrimSpace(rawBaseURL)
	if trimmed != "" {
		if !strings.HasPrefix(trimmed, "http://") && !strings.HasPrefix(trimmed, "https://") {
			trimmed = "https://" + trimmed
		}
		return strings.TrimRight(trimmed, "/")
	}
	domain := strings.TrimSpace(appDomain)
	if domain == "" {
		domain = DefaultAppDomain
	}
	if strings.HasPrefix(domain, "http://") || strings.HasPrefix(domain, "https://") {
		return strings.TrimRight(domain, "/")
	}
	return "https://" + strings.TrimRight(domain, "/")
}

func clampDuration(d, minD, maxD time.Duration) time.Duration {
	if d < minD {
		return minD
	}
	if d > maxD {
		return maxD
	}
	return d
}

func parseBool(raw string, fallback bool) bool {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return fallback
	}
	v, err := strconv.ParseBool(trimmed)
	if err != nil {
		return fallback
	}
	return v
}
