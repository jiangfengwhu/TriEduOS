package service

import (
	"context"
	"crypto/subtle"
	"encoding/csv"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"regexp"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/mail"
	"github.com/jiangfengwhu/TriEduOS/server/internal/observability"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

const (
	teacherActivationTokenTTL   = 72 * time.Hour
	teacherActivationTokenHours = 72
	maxCSVTeacherImportRows     = 200
	defaultBatchMailWorkers     = 8
	minBatchMailWorkers         = 1
	maxBatchMailWorkers         = 10
	defaultBatchMailQueueSize   = 1024
	defaultBatchMailTimeout     = 8 * time.Second
)

var schoolCodeRegex = regexp.MustCompile(`^[A-Z0-9][A-Z0-9_-]{1,31}$`)

// StaffStore abstracts persistence for StaffService.
type StaffStore interface {
	HasFormalSchool(ctx context.Context) (bool, error)
	GetSchoolByID(ctx context.Context, schoolID string) (*repository.SchoolRecord, error)
	SchoolCodeExists(ctx context.Context, upperCode string) (bool, error)
	EmailExists(ctx context.Context, lowerEmail string) (bool, error)
	FindExistingEmails(ctx context.Context, emails []string) (map[string]bool, error)
	BootstrapSchoolWithAdmin(
		ctx context.Context,
		school repository.SchoolRecord,
		adminUser auth.AuthUser,
		profileID string,
		cred auth.PasswordHashResult,
		now time.Time,
	) (*repository.SchoolRecord, *auth.AuthUser, error)
	ListSchoolStaff(ctx context.Context, schoolID string, filter repository.StaffListFilter) ([]repository.StaffMemberSummary, int, error)
	GetStaffMemberByID(ctx context.Context, schoolID, staffID string) (*repository.StaffMemberSummary, error)
	ProvisionTeacherWithInvite(ctx context.Context, rec repository.StaffProvisionRecord, now time.Time) (*repository.StaffMemberSummary, error)
	ProvisionTeachersBatchWithInvites(ctx context.Context, recs []repository.StaffProvisionRecord, now time.Time) error
	ReissueTeacherActivationToken(ctx context.Context, schoolID, staffID, invitedBy, tokenID, tokenHash string, expiresAt, now time.Time) (*repository.StaffMemberSummary, error)
	RevokeTeacherActivationTokens(ctx context.Context, schoolID, staffID string, now time.Time) (int64, error)
	FindTeacherActivationToken(ctx context.Context, tokenHash string) (*repository.TeacherActivationTokenRow, error)
	ActivateTeacherWithToken(ctx context.Context, tokenHash string, cred auth.PasswordHashResult, now time.Time) (*auth.AuthUser, error)
	GetTeacherHandoverPreview(ctx context.Context, schoolID, staffID string) (*repository.TeacherHandoverPreview, error)
	OffboardTeacherWithHandover(ctx context.Context, schoolID, staffID, targetStatus, successorID, actorID string, now time.Time) (*repository.OffboardHandoverResult, error)
	UpdateStaffRole(ctx context.Context, schoolID, staffID, newRole string, now time.Time) (string, *repository.StaffMemberSummary, error)
}

// transactionalStaffProvisionStore 为支持在外部席位守卫事务内原子写入教师账号的存储提供可选扩展接口。
type transactionalStaffProvisionStore interface {
	ProvisionTeacherWithInviteTx(ctx context.Context, tx pgx.Tx, rec repository.StaffProvisionRecord, now time.Time) error
	ProvisionTeachersBatchWithInvitesTx(ctx context.Context, tx pgx.Tx, recs []repository.StaffProvisionRecord, now time.Time) error
}

var _ transactionalStaffProvisionStore = (*repository.StaffRepository)(nil)

// StaffSessionCreator creates stateful sessions for newly bootstrapped admins and activated teachers.
type StaffSessionCreator interface {
	CreateSession(ctx context.Context, id, userID, tokenHash string, expiresAt time.Time) error
}

type batchMailProgress struct {
	baseCtx          context.Context
	schoolID         string
	total            int
	remaining        atomic.Int64
	succeeded        atomic.Int64
	failed           atomic.Int64
	mu               sync.Mutex
	failedRecipients []string
}

type batchMailTask struct {
	baseCtx   context.Context
	recipient string
	msg       mail.Message
	progress  *batchMailProgress
}

// StaffService orchestrates school onboarding, teacher provisioning, CSV import, activation,
// role changes, and atomic offboarding with class/course handover.
type StaffService struct {
	store              StaffStore
	sessions           StaffSessionCreator
	auditSvc           *AuditService
	seatGuard          *SchoolSeatGuardService
	mailer             mail.Mailer
	bootstrapToken     string
	isProduction       bool
	appBaseURL         string
	now                func() time.Time
	batchMailWorkers   int
	batchMailQueueSize int
	batchMailTimeout   time.Duration
	mailPoolMu         sync.Mutex
	mailQueue          chan batchMailTask
	mailClosed         bool
	mailWg             sync.WaitGroup
	recorderMu         sync.RWMutex
	errorRecorder      observability.ErrorRecorder
}

func NewStaffService(
	store StaffStore,
	sessions StaffSessionCreator,
	mailer mail.Mailer,
	bootstrapToken string,
	appBaseURL string,
) *StaffService {
	return &StaffService{
		store:              store,
		sessions:           sessions,
		mailer:             mailer,
		bootstrapToken:     strings.TrimSpace(bootstrapToken),
		appBaseURL:         strings.TrimRight(strings.TrimSpace(appBaseURL), "/"),
		now:                func() time.Time { return time.Now().UTC() },
		batchMailWorkers:   defaultBatchMailWorkers,
		batchMailQueueSize: defaultBatchMailQueueSize,
		batchMailTimeout:   defaultBatchMailTimeout,
	}
}

func (s *StaffService) SetAuditService(auditSvc *AuditService) {
	s.auditSvc = auditSvc
}

func (s *StaffService) SetSeatGuardService(guard *SchoolSeatGuardService) {
	if s != nil {
		s.seatGuard = guard
	}
}

func (s *StaffService) SetErrorRecorder(recorder observability.ErrorRecorder) {
	if s == nil {
		return
	}
	s.recorderMu.Lock()
	s.errorRecorder = recorder
	s.recorderMu.Unlock()
}

func (s *StaffService) getErrorRecorder() observability.ErrorRecorder {
	if s != nil {
		s.recorderMu.RLock()
		rec := s.errorRecorder
		s.recorderMu.RUnlock()
		if rec != nil {
			return rec
		}
	}
	return observability.DefaultErrorRecorder()
}

func (s *StaffService) SetProductionMode(isProd bool) {
	if s != nil {
		s.isProduction = isProd
	}
}

func (s *StaffService) SetClock(fn func() time.Time) {
	if s != nil && fn != nil {
		s.now = fn
	}
}

// SetBatchMailPoolConfig configures the bounded background mail worker pool used by CSV batch imports.
// Must be called before the first batch mail dispatch; worker count is clamped to [1, 10].
func (s *StaffService) SetBatchMailPoolConfig(workers, queueSize int, perMailTimeout time.Duration) {
	if s == nil {
		return
	}
	s.mailPoolMu.Lock()
	defer s.mailPoolMu.Unlock()
	if s.mailQueue != nil {
		return
	}
	if workers > 0 {
		if workers < minBatchMailWorkers {
			workers = minBatchMailWorkers
		}
		if workers > maxBatchMailWorkers {
			workers = maxBatchMailWorkers
		}
		s.batchMailWorkers = workers
	}
	if queueSize > 0 {
		s.batchMailQueueSize = queueSize
	}
	if perMailTimeout > 0 {
		s.batchMailTimeout = perMailTimeout
	}
}

// Shutdown stops accepting new background batch mail tasks and waits for in-flight
// and queued invitation emails to drain until ctx is canceled or expires.
func (s *StaffService) Shutdown(ctx context.Context) error {
	if s == nil {
		return nil
	}
	s.mailPoolMu.Lock()
	if !s.mailClosed {
		s.mailClosed = true
		if s.mailQueue != nil {
			close(s.mailQueue)
		}
	}
	s.mailPoolMu.Unlock()

	done := make(chan struct{})
	go func() {
		s.mailWg.Wait()
		close(done)
	}()

	select {
	case <-done:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

type SchoolOnboardingStatus struct {
	Initialized            bool `json:"initialized"`
	RequiresBootstrapToken bool `json:"requiresBootstrapToken"`
	BootstrapEnabled       bool `json:"bootstrapEnabled"`
	MailConfigured         bool `json:"mailConfigured"`
}

type BootstrapSchoolInput struct {
	SchoolName     string `json:"schoolName"`
	SchoolNameEn   string `json:"schoolNameEn"`
	SchoolCode     string `json:"schoolCode"`
	StageRange     string `json:"stageRange"`
	Timezone       string `json:"timezone"`
	DefaultLocale  string `json:"defaultLocale"`
	AdminName      string `json:"adminName"`
	AdminNameEn    string `json:"adminNameEn"`
	AdminEmail     string `json:"adminEmail"`
	AdminPassword  string `json:"adminPassword"`
	BootstrapToken string `json:"bootstrapToken,omitempty"`
}

type BootstrapSchoolResult struct {
	School *repository.SchoolRecord `json:"school"`
	User   *auth.AuthUser           `json:"user"`
}

type SchoolStaffSummary struct {
	Total       int `json:"total"`
	Active      int `json:"active"`
	Unclaimed   int `json:"unclaimed"`
	Deactivated int `json:"deactivated"`
	ActiveAdmin int `json:"activeAdmin"`
}

type StaffListResponse struct {
	Staff          []repository.StaffMemberSummary `json:"staff"`
	Total          int                             `json:"total"`
	Limit          int                             `json:"limit"`
	Offset         int                             `json:"offset"`
	MailConfigured bool                            `json:"mailConfigured"`
	Summary        *SchoolStaffSummary             `json:"summary,omitempty"`
}

type ProvisionTeacherInput struct {
	DisplayName     string   `json:"displayName"`
	DisplayNameEn   string   `json:"displayNameEn,omitempty"`
	Email           string   `json:"email"`
	Phone           string   `json:"phone,omitempty"`
	EmployeeNo      string   `json:"employeeNo,omitempty"`
	Subjects        []string `json:"subjects,omitempty"`
	PreferredLocale string   `json:"preferredLocale,omitempty"`
}

type InviteDeliveryInfo struct {
	ActivationURL  string `json:"activationUrl,omitempty"`
	ExpiresAt      string `json:"expiresAt"`
	ExpiresInHours int    `json:"expiresInHours"`
	MailConfigured bool   `json:"mailConfigured"`
	MailSent       bool   `json:"mailSent"`
	MailWarning    string `json:"mailWarning,omitempty"`
}

type ProvisionTeacherResult struct {
	Staff  *repository.StaffMemberSummary `json:"staff"`
	Invite InviteDeliveryInfo             `json:"invite"`
}

type CSVImportRowResult struct {
	RowNumber     int    `json:"rowNumber"`
	DisplayName   string `json:"displayName"`
	Email         string `json:"email"`
	EmployeeNo    string `json:"employeeNo,omitempty"`
	Status        string `json:"status"` // "valid" | "created" | "duplicate" | "invalid"
	Reason        string `json:"reason,omitempty"`
	StaffID       string `json:"staffId,omitempty"`
	ActivationURL string `json:"activationUrl,omitempty"`
	MailSent      bool   `json:"mailSent,omitempty"`
	MailQueued    bool   `json:"mailQueued,omitempty"`
}

type BatchImportTeachersResult struct {
	DryRun         bool                 `json:"dryRun"`
	TotalRows      int                  `json:"totalRows"`
	CreatedCount   int                  `json:"createdCount"`
	ValidCount     int                  `json:"validCount"`
	DuplicateCount int                  `json:"duplicateCount"`
	InvalidCount   int                  `json:"invalidCount"`
	MailConfigured bool                 `json:"mailConfigured"`
	MailQueued     bool                 `json:"mailQueued,omitempty"`
	SeatCheck      *SeatCapacityPreview `json:"seatCheck,omitempty"`
	Rows           []CSVImportRowResult `json:"rows"`
}

type TeacherActivationPreview struct {
	SchoolName    string `json:"schoolName"`
	SchoolNameEn  string `json:"schoolNameEn"`
	SchoolCode    string `json:"schoolCode"`
	DisplayName   string `json:"displayName"`
	DisplayNameEn string `json:"displayNameEn"`
	Email         string `json:"email"`
	ExpiresAt     string `json:"expiresAt"`
}

type CompleteTeacherActivationInput struct {
	Token    string `json:"token"`
	Password string `json:"password"`
}

type OffboardTeacherInput struct {
	Status      string `json:"status"` // "inactive" | "suspended"
	SuccessorID string `json:"successorId,omitempty"`
	Reason      string `json:"reason,omitempty"`
}

func (s *StaffService) isMailConfigured() bool {
	return s.mailer != nil && s.mailer.IsConfigured()
}

func (s *StaffService) resolveBaseURL(override string) string {
	if trimmed := strings.TrimRight(strings.TrimSpace(override), "/"); trimmed != "" {
		return trimmed
	}
	return s.appBaseURL
}

func (s *StaffService) createSession(ctx context.Context, userID string) (string, error) {
	token, err := auth.GenerateSessionToken()
	if err != nil {
		return "", err
	}
	tokenHash := auth.HashSessionToken(token)
	id := auth.NewID("ses", 12)
	now := s.now()
	expiresAt := now.Add(sessionTTL)
	if metaStore, ok := s.sessions.(sessionMetadataStore); ok {
		reqMeta := AuditRequestMetaFromContext(ctx)
		sessionMeta := auth.ParseSessionMetadata(reqMeta.UserAgent, reqMeta.IPAddress)
		if err := metaStore.CreateSessionWithMeta(ctx, id, userID, tokenHash, expiresAt, sessionMeta, now); err != nil {
			return "", err
		}
		return token, nil
	}
	if err := s.sessions.CreateSession(ctx, id, userID, tokenHash, expiresAt); err != nil {
		return "", err
	}
	return token, nil
}

func (s *StaffService) recordAudit(ctx context.Context, in AuditRecordInput) {
	if s.auditSvc == nil {
		return
	}
	if err := s.auditSvc.Record(ctx, in); err != nil {
		slog.WarnContext(ctx, "staff_audit_record_failed", slog.String("action", in.Action), slog.String("error", err.Error()))
	}
}

func (s *StaffService) GetOnboardingStatus(ctx context.Context) (*SchoolOnboardingStatus, error) {
	initialized, err := s.store.HasFormalSchool(ctx)
	if err != nil {
		return nil, apierror.Internal("Failed to check school onboarding status")
	}
	requiresToken := s.isProduction || s.bootstrapToken != ""
	bootstrapEnabled := !initialized && (!s.isProduction || s.bootstrapToken != "")
	return &SchoolOnboardingStatus{
		Initialized:            initialized,
		RequiresBootstrapToken: requiresToken,
		BootstrapEnabled:       bootstrapEnabled,
		MailConfigured:         s.isMailConfigured(),
	}, nil
}

func (s *StaffService) BootstrapSchool(ctx context.Context, input BootstrapSchoolInput) (*BootstrapSchoolResult, string, error) {
	initialized, err := s.store.HasFormalSchool(ctx)
	if err != nil {
		return nil, "", apierror.Internal("Failed to check school onboarding status")
	}
	if initialized {
		return nil, "", apierror.Forbidden("SCHOOL_ALREADY_INITIALIZED", "A formal school has already been initialized for this deployment")
	}

	if s.isProduction && s.bootstrapToken == "" {
		return nil, "", apierror.Forbidden(
			"BOOTSTRAP_TOKEN_REQUIRED",
			"Production school initialization requires SCHOOL_BOOTSTRAP_TOKEN to be configured on the server",
		)
	}

	if s.bootstrapToken != "" {
		provided := strings.TrimSpace(input.BootstrapToken)
		if len(provided) == 0 || subtle.ConstantTimeCompare([]byte(provided), []byte(s.bootstrapToken)) != 1 {
			return nil, "", apierror.Forbidden("INVALID_BOOTSTRAP_TOKEN", "Invalid deployment initialization token")
		}
	}

	schoolName := strings.TrimSpace(input.SchoolName)
	schoolNameEn := strings.TrimSpace(input.SchoolNameEn)
	if schoolName == "" {
		return nil, "", apierror.BadRequest("VALIDATION_ERROR", "School name is required")
	}
	if schoolNameEn == "" {
		schoolNameEn = schoolName
	}
	schoolCode := strings.ToUpper(strings.TrimSpace(input.SchoolCode))
	if !schoolCodeRegex.MatchString(schoolCode) {
		return nil, "", apierror.BadRequest("VALIDATION_ERROR", "School code must be 2-32 uppercase letters, digits, hyphens, or underscores")
	}
	stageRange := strings.ToLower(strings.TrimSpace(input.StageRange))
	if stageRange == "" {
		stageRange = "k12"
	}
	switch stageRange {
	case "elementary", "middle", "high", "k12":
	default:
		return nil, "", apierror.BadRequest("VALIDATION_ERROR", "Stage range must be elementary, middle, high, or k12")
	}

	tz := strings.TrimSpace(input.Timezone)
	if tz == "" {
		tz = "Asia/Shanghai"
	}
	if _, err := time.LoadLocation(tz); err != nil {
		return nil, "", apierror.BadRequest("VALIDATION_ERROR", "Invalid IANA timezone")
	}

	defaultLocale := strings.TrimSpace(input.DefaultLocale)
	if defaultLocale != "en" {
		defaultLocale = "zh-CN"
	}

	adminName := strings.TrimSpace(input.AdminName)
	adminNameEn := strings.TrimSpace(input.AdminNameEn)
	if adminName == "" {
		return nil, "", apierror.BadRequest("INVALID_NAME", "Administrator display name is required")
	}
	if adminNameEn == "" {
		adminNameEn = adminName
	}
	adminEmail := strings.ToLower(strings.TrimSpace(input.AdminEmail))
	if !emailRegex.MatchString(adminEmail) {
		return nil, "", apierror.BadRequest("INVALID_EMAIL", "Valid administrator email is required")
	}
	if len(input.AdminPassword) < 8 {
		return nil, "", apierror.BadRequest("WEAK_PASSWORD", "Administrator password must be at least 8 characters")
	}

	codeExists, err := s.store.SchoolCodeExists(ctx, schoolCode)
	if err != nil {
		return nil, "", apierror.Internal("Failed to check school code availability")
	}
	if codeExists {
		return nil, "", apierror.Conflict("SCHOOL_CODE_EXISTS", "School code is already in use")
	}
	emailExists, err := s.store.EmailExists(ctx, adminEmail)
	if err != nil {
		return nil, "", apierror.Internal("Failed to check administrator email")
	}
	if emailExists {
		return nil, "", apierror.Conflict("EMAIL_EXISTS", "Email is already registered")
	}

	cred, err := auth.HashPassword(input.AdminPassword)
	if err != nil {
		return nil, "", apierror.Internal("Failed to hash administrator password")
	}

	now := s.now()
	schoolID := auth.NewID("sch", 12)
	adminID := auth.NewID("usr", 12)
	profileID := auth.NewID("prf", 12)

	schoolRec := repository.SchoolRecord{
		ID:            schoolID,
		Name:          schoolName,
		NameEn:        schoolNameEn,
		Code:          schoolCode,
		StageRange:    stageRange,
		Timezone:      tz,
		DefaultLocale: defaultLocale,
	}
	adminUser := auth.AuthUser{
		ID:              adminID,
		SchoolID:        schoolID,
		Email:           adminEmail,
		DisplayName:     adminName,
		DisplayNameEn:   adminNameEn,
		Role:            "admin",
		PreferredLocale: defaultLocale,
	}

	createdSchool, createdAdmin, err := s.store.BootstrapSchoolWithAdmin(ctx, schoolRec, adminUser, profileID, cred, now)
	if err != nil {
		switch {
		case errors.Is(err, repository.ErrSchoolAlreadyInitialized):
			return nil, "", apierror.Forbidden("SCHOOL_ALREADY_INITIALIZED", "A formal school has already been initialized for this deployment")
		case errors.Is(err, repository.ErrSchoolCodeAlreadyExists):
			return nil, "", apierror.Conflict("SCHOOL_CODE_EXISTS", "School code is already in use")
		default:
			return nil, "", apierror.Internal("Failed to initialize school and administrator account")
		}
	}

	token, err := s.createSession(ctx, createdAdmin.ID)
	if err != nil {
		return nil, "", apierror.Internal("Failed to issue administrator session")
	}

	s.recordAudit(ctx, AuditRecordInput{
		SchoolID:     createdSchool.ID,
		ActorID:      createdAdmin.ID,
		ActorRole:    "admin",
		Action:       "school.bootstrap",
		ResourceType: "school",
		ResourceID:   createdSchool.ID,
		AfterSnapshot: map[string]any{
			"schoolName":    createdSchool.Name,
			"schoolCode":    createdSchool.Code,
			"stageRange":    createdSchool.StageRange,
			"timezone":      createdSchool.Timezone,
			"defaultLocale": createdSchool.DefaultLocale,
			"adminUserId":   createdAdmin.ID,
			"adminEmail":    createdAdmin.Email,
		},
	})

	return &BootstrapSchoolResult{
		School: createdSchool,
		User:   createdAdmin,
	}, token, nil
}

func requireSchoolAdmin(actor *auth.AuthUser) error {
	if actor == nil || actor.Role != "admin" || strings.TrimSpace(actor.SchoolID) == "" {
		return apierror.Forbidden("FORBIDDEN", "School administrator privileges required")
	}
	return nil
}

func (s *StaffService) ListStaff(
	ctx context.Context,
	actor *auth.AuthUser,
	filter repository.StaffListFilter,
) (*StaffListResponse, error) {
	if err := requireSchoolAdmin(actor); err != nil {
		return nil, err
	}
	if filter.Status != "" && filter.Status != "all" {
		switch filter.Status {
		case "active", "unclaimed", "inactive", "suspended":
		default:
			return nil, apierror.BadRequest("INVALID_STATUS", "Invalid staff status filter")
		}
	}
	if filter.Limit <= 0 || filter.Limit > 200 {
		filter.Limit = 50
	}
	if filter.Offset < 0 {
		filter.Offset = 0
	}
	items, total, err := s.store.ListSchoolStaff(ctx, actor.SchoolID, filter)
	if err != nil {
		return nil, apierror.Internal("Failed to list school staff")
	}
	summary := s.computeSchoolStaffSummary(ctx, actor.SchoolID, filter, items, total)
	return &StaffListResponse{
		Staff:          items,
		Total:          total,
		Limit:          filter.Limit,
		Offset:         filter.Offset,
		MailConfigured: s.isMailConfigured(),
		Summary:        summary,
	}, nil
}

func summarizeStaffItems(items []repository.StaffMemberSummary) *SchoolStaffSummary {
	summary := &SchoolStaffSummary{
		Total: len(items),
	}
	for _, m := range items {
		switch m.Status {
		case "active":
			summary.Active++
			if m.Role == "admin" {
				summary.ActiveAdmin++
			}
		case "unclaimed":
			summary.Unclaimed++
		default:
			summary.Deactivated++
		}
	}
	return summary
}

func (s *StaffService) computeSchoolStaffSummary(
	ctx context.Context,
	schoolID string,
	filter repository.StaffListFilter,
	items []repository.StaffMemberSummary,
	total int,
) *SchoolStaffSummary {
	isUnfiltered := strings.TrimSpace(filter.Query) == "" &&
		(filter.Status == "" || filter.Status == "all") &&
		(filter.Role == "" || filter.Role == "all")
	if isUnfiltered && filter.Offset == 0 && len(items) == total {
		return summarizeStaffItems(items)
	}

	const pageSize = 200
	const maxPages = 10
	all := make([]repository.StaffMemberSummary, 0, pageSize)
	for page := range maxPages {
		pageItems, pageTotal, err := s.store.ListSchoolStaff(ctx, schoolID, repository.StaffListFilter{
			Limit:  pageSize,
			Offset: page * pageSize,
		})
		if err != nil {
			return nil
		}
		all = append(all, pageItems...)
		if len(all) >= pageTotal || len(pageItems) < pageSize {
			break
		}
	}
	return summarizeStaffItems(all)
}

func (s *StaffService) deliverActivationInvite(
	ctx context.Context,
	school *repository.SchoolRecord,
	displayName, email, locale, rawToken, baseURL string,
	expiresAt time.Time,
) InviteDeliveryInfo {
	activationURL := mail.BuildTeacherActivationURL(s.resolveBaseURL(baseURL), rawToken)
	info := InviteDeliveryInfo{
		ActivationURL:  activationURL,
		ExpiresAt:      expiresAt.UTC().Format(time.RFC3339),
		ExpiresInHours: teacherActivationTokenHours,
		MailConfigured: s.isMailConfigured(),
	}
	if !s.isMailConfigured() {
		return info
	}
	schoolName := ""
	schoolNameEn := ""
	if school != nil {
		schoolName = school.Name
		schoolNameEn = school.NameEn
	}
	msg := mail.BuildTeacherActivationMessage(mail.TeacherActivationEmailParams{
		To:             email,
		DisplayName:    displayName,
		SchoolName:     schoolName,
		SchoolNameEn:   schoolNameEn,
		Token:          rawToken,
		ActivationURL:  activationURL,
		Locale:         locale,
		ExpiresInHours: teacherActivationTokenHours,
	})
	if err := s.mailer.Send(ctx, msg); err != nil {
		slog.WarnContext(ctx, "teacher_activation_mail_failed",
			slog.String("recipient", mail.MaskEmail(email)),
			slog.String("error", err.Error()),
		)
		info.MailSent = false
		info.MailWarning = "Activation email delivery failed; you can copy and share the one-time activation link directly."
		return info
	}
	info.MailSent = true
	return info
}

func (s *StaffService) ProvisionTeacher(
	ctx context.Context,
	actor *auth.AuthUser,
	input ProvisionTeacherInput,
	baseURL string,
) (*ProvisionTeacherResult, error) {
	if err := requireSchoolAdmin(actor); err != nil {
		return nil, err
	}
	displayName := strings.TrimSpace(input.DisplayName)
	if displayName == "" {
		return nil, apierror.BadRequest("INVALID_NAME", "Teacher display name is required")
	}
	displayNameEn := strings.TrimSpace(input.DisplayNameEn)
	if displayNameEn == "" {
		displayNameEn = displayName
	}
	email := strings.ToLower(strings.TrimSpace(input.Email))
	if !emailRegex.MatchString(email) {
		return nil, apierror.BadRequest("INVALID_EMAIL", "Valid email address is required")
	}
	phone := strings.TrimSpace(input.Phone)
	if phone != "" && !phoneRegex.MatchString(phone) {
		return nil, apierror.BadRequest("INVALID_PHONE", "Invalid phone number format")
	}
	locale := strings.TrimSpace(input.PreferredLocale)
	if locale != "en" {
		locale = "zh-CN"
	}

	exists, err := s.store.EmailExists(ctx, email)
	if err != nil {
		return nil, apierror.Internal("Failed to verify email uniqueness")
	}
	if exists {
		return nil, apierror.Conflict("EMAIL_EXISTS", "Email is already registered")
	}

	rawToken, err := auth.GenerateSessionToken()
	if err != nil {
		return nil, apierror.Internal("Failed to generate activation token")
	}
	now := s.now()
	expiresAt := now.Add(teacherActivationTokenTTL)

	rec := repository.StaffProvisionRecord{
		UserID:          auth.NewID("usr", 12),
		ProfileID:       auth.NewID("prf", 12),
		SchoolID:        actor.SchoolID,
		Email:           email,
		Phone:           phone,
		DisplayName:     displayName,
		DisplayNameEn:   displayNameEn,
		PreferredLocale: locale,
		EmployeeNo:      strings.TrimSpace(input.EmployeeNo),
		Subjects:        input.Subjects,
		TokenID:         auth.NewID("tat", 12),
		TokenHash:       auth.HashSessionToken(rawToken),
		InvitedBy:       actor.ID,
		ExpiresAt:       expiresAt,
	}

	var created *repository.StaffMemberSummary
	if s.seatGuard != nil {
		if err := s.seatGuard.WithSchoolSeatLockTx(ctx, actor.SchoolID, 1, func(tx pgx.Tx) error {
			if tx != nil {
				if txStore, ok := s.store.(transactionalStaffProvisionStore); ok {
					if pErr := txStore.ProvisionTeacherWithInviteTx(ctx, tx, rec, now); pErr != nil {
						return apierror.Internal("Failed to provision teacher account")
					}
					return nil
				}
			}
			var pErr error
			created, pErr = s.store.ProvisionTeacherWithInvite(ctx, rec, now)
			if pErr != nil {
				return apierror.Internal("Failed to provision teacher account")
			}
			return nil
		}); err != nil {
			return nil, err
		}
		if created == nil {
			var gErr error
			created, gErr = s.store.GetStaffMemberByID(ctx, actor.SchoolID, rec.UserID)
			if gErr != nil || created == nil {
				return nil, apierror.Internal("Failed to load provisioned teacher account")
			}
		}
	} else {
		var pErr error
		created, pErr = s.store.ProvisionTeacherWithInvite(ctx, rec, now)
		if pErr != nil {
			return nil, apierror.Internal("Failed to provision teacher account")
		}
	}

	school, _ := s.store.GetSchoolByID(ctx, actor.SchoolID)
	delivery := s.deliverActivationInvite(ctx, school, displayName, email, locale, rawToken, baseURL, expiresAt)

	s.recordAudit(ctx, AuditRecordInput{
		SchoolID:     actor.SchoolID,
		ActorID:      actor.ID,
		ActorRole:    actor.Role,
		Action:       "staff.provision",
		ResourceType: "user",
		ResourceID:   created.ID,
		AfterSnapshot: map[string]any{
			"displayName": created.DisplayName,
			"email":       created.Email,
			"employeeNo":  created.EmployeeNo,
			"status":      created.Status,
			"mailSent":    delivery.MailSent,
		},
	})

	return &ProvisionTeacherResult{
		Staff:  created,
		Invite: delivery,
	}, nil
}

func (s *StaffService) BatchImportTeachersCSV(
	ctx context.Context,
	actor *auth.AuthUser,
	csvText string,
	dryRun bool,
	baseURL string,
) (*BatchImportTeachersResult, error) {
	if err := requireSchoolAdmin(actor); err != nil {
		return nil, err
	}
	cleaned := strings.TrimPrefix(strings.TrimSpace(csvText), "\uFEFF")
	if cleaned == "" {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "CSV content cannot be empty")
	}

	reader := csv.NewReader(strings.NewReader(cleaned))
	reader.FieldsPerRecord = -1
	reader.TrimLeadingSpace = true

	var rawRows [][]string
	for {
		rec, err := reader.Read()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return nil, apierror.BadRequest("VALIDATION_ERROR", "Malformed CSV format: "+err.Error())
		}
		if isAllBlank(rec) {
			continue
		}
		rawRows = append(rawRows, rec)
	}
	if len(rawRows) < 2 {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "CSV must include a header row and at least one teacher record")
	}

	colIdx := mapTeacherCSVHeaders(rawRows[0])
	if colIdx.name < 0 || colIdx.email < 0 {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "CSV header must include name (姓名/displayName) and email (邮箱/email) columns")
	}

	dataRows := rawRows[1:]
	if len(dataRows) > maxCSVTeacherImportRows {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "At most 200 teachers can be imported per CSV batch")
	}

	type csvCandidate struct {
		rowIdx   int
		name     string
		nameEn   string
		email    string
		empNo    string
		phone    string
		subjects []string
	}

	seenEmails := make(map[string]int, len(dataRows))
	candidates := make([]csvCandidate, 0, len(dataRows))
	candidateEmails := make([]string, 0, len(dataRows))

	res := &BatchImportTeachersResult{
		DryRun:         dryRun,
		TotalRows:      len(dataRows),
		MailConfigured: s.isMailConfigured(),
		Rows:           make([]CSVImportRowResult, len(dataRows)),
	}

	// Pass 1: parse, validate format, and deduplicate within CSV before hitting the database.
	for i, cols := range dataRows {
		rowNum := i + 2
		name := csvCell(cols, colIdx.name)
		nameEn := csvCell(cols, colIdx.nameEn)
		if nameEn == "" {
			nameEn = name
		}
		email := strings.ToLower(csvCell(cols, colIdx.email))
		empNo := csvCell(cols, colIdx.employeeNo)
		phone := csvCell(cols, colIdx.phone)
		subjects := splitSubjectsCell(csvCell(cols, colIdx.subjects))

		rowRes := CSVImportRowResult{
			RowNumber:   rowNum,
			DisplayName: name,
			Email:       email,
			EmployeeNo:  empNo,
		}

		if name == "" {
			rowRes.Status = "invalid"
			rowRes.Reason = "MISSING_NAME"
			res.InvalidCount++
			res.Rows[i] = rowRes
			continue
		}
		if !emailRegex.MatchString(email) {
			rowRes.Status = "invalid"
			rowRes.Reason = "INVALID_EMAIL"
			res.InvalidCount++
			res.Rows[i] = rowRes
			continue
		}
		if phone != "" && !phoneRegex.MatchString(phone) {
			rowRes.Status = "invalid"
			rowRes.Reason = "INVALID_PHONE"
			res.InvalidCount++
			res.Rows[i] = rowRes
			continue
		}
		if _, dup := seenEmails[email]; dup {
			rowRes.Status = "duplicate"
			rowRes.Reason = "DUPLICATE_IN_CSV"
			res.DuplicateCount++
			res.Rows[i] = rowRes
			continue
		}
		seenEmails[email] = rowNum
		res.Rows[i] = rowRes
		candidates = append(candidates, csvCandidate{
			rowIdx:   i,
			name:     name,
			nameEn:   nameEn,
			email:    email,
			empNo:    empNo,
			phone:    phone,
			subjects: subjects,
		})
		candidateEmails = append(candidateEmails, email)
	}

	// Single batch query to check existing emails in the database (shared by dryRun and commit).
	var existingEmails map[string]bool
	if len(candidateEmails) > 0 {
		var err error
		existingEmails, err = s.store.FindExistingEmails(ctx, candidateEmails)
		if err != nil {
			return nil, apierror.Internal("Failed to check existing email during CSV import")
		}
	}

	if dryRun {
		for _, cand := range candidates {
			if existingEmails[cand.email] {
				res.Rows[cand.rowIdx].Status = "duplicate"
				res.Rows[cand.rowIdx].Reason = "EMAIL_EXISTS"
				res.DuplicateCount++
				continue
			}
			res.Rows[cand.rowIdx].Status = "valid"
			res.ValidCount++
		}
		if s.seatGuard != nil {
			if preview, pErr := s.seatGuard.PreviewSeatCapacity(ctx, actor.SchoolID, res.ValidCount); pErr == nil {
				res.SeatCheck = preview
			}
		}
		return res, nil
	}

	now := s.now()
	expiresAt := now.Add(teacherActivationTokenTTL)
	resolvedBaseURL := s.resolveBaseURL(baseURL)

	type provisionedItem struct {
		rowIdx        int
		userID        string
		displayName   string
		email         string
		locale        string
		rawToken      string
		activationURL string
	}

	var (
		school        *repository.SchoolRecord
		schoolLoaded  bool
		provisionRecs = make([]repository.StaffProvisionRecord, 0, len(candidates))
		provisioned   = make([]provisionedItem, 0, len(candidates))
	)

	for _, cand := range candidates {
		if existingEmails[cand.email] {
			res.Rows[cand.rowIdx].Status = "duplicate"
			res.Rows[cand.rowIdx].Reason = "EMAIL_EXISTS"
			res.DuplicateCount++
			continue
		}
		if !schoolLoaded {
			school, _ = s.store.GetSchoolByID(ctx, actor.SchoolID)
			schoolLoaded = true
		}
		rawToken, err := auth.GenerateSessionToken()
		if err != nil {
			return nil, apierror.Internal("Failed to generate activation token")
		}
		locale := "zh-CN"
		if school != nil && school.DefaultLocale == "en" {
			locale = "en"
		}
		userID := auth.NewID("usr", 12)
		activationURL := mail.BuildTeacherActivationURL(resolvedBaseURL, rawToken)

		provisionRecs = append(provisionRecs, repository.StaffProvisionRecord{
			UserID:          userID,
			ProfileID:       auth.NewID("prf", 12),
			SchoolID:        actor.SchoolID,
			Email:           cand.email,
			Phone:           cand.phone,
			DisplayName:     cand.name,
			DisplayNameEn:   cand.nameEn,
			PreferredLocale: locale,
			EmployeeNo:      cand.empNo,
			Subjects:        cand.subjects,
			TokenID:         auth.NewID("tat", 12),
			TokenHash:       auth.HashSessionToken(rawToken),
			InvitedBy:       actor.ID,
			ExpiresAt:       expiresAt,
		})
		provisioned = append(provisioned, provisionedItem{
			rowIdx:        cand.rowIdx,
			userID:        userID,
			displayName:   cand.name,
			email:         cand.email,
			locale:        locale,
			rawToken:      rawToken,
			activationURL: activationURL,
		})
	}

	// Persist all new teachers atomically in a single PostgreSQL transaction (no network I/O inside tx).
	if len(provisionRecs) > 0 {
		mapBatchErr := func(err error) error {
			if isBatchEmailConflictError(err) {
				return apierror.Conflict("EMAIL_EXISTS", "One or more teacher emails were concurrently registered; batch import was rolled back")
			}
			return apierror.Internal("Failed to batch provision teacher accounts")
		}
		if s.seatGuard != nil {
			if err := s.seatGuard.WithSchoolSeatLockTx(ctx, actor.SchoolID, len(provisionRecs), func(tx pgx.Tx) error {
				if tx != nil {
					if txStore, ok := s.store.(transactionalStaffProvisionStore); ok {
						if err := txStore.ProvisionTeachersBatchWithInvitesTx(ctx, tx, provisionRecs, now); err != nil {
							return mapBatchErr(err)
						}
						return nil
					}
				}
				if err := s.store.ProvisionTeachersBatchWithInvites(ctx, provisionRecs, now); err != nil {
					return mapBatchErr(err)
				}
				return nil
			}); err != nil {
				return nil, err
			}
		} else if err := s.store.ProvisionTeachersBatchWithInvites(ctx, provisionRecs, now); err != nil {
			return nil, mapBatchErr(err)
		}
		for _, item := range provisioned {
			res.Rows[item.rowIdx].Status = "created"
			res.Rows[item.rowIdx].StaffID = item.userID
			res.Rows[item.rowIdx].ActivationURL = item.activationURL
			res.CreatedCount++
			res.ValidCount++
		}
	}

	// Record audit log immediately after transaction commit.
	s.recordAudit(ctx, AuditRecordInput{
		SchoolID:     actor.SchoolID,
		ActorID:      actor.ID,
		ActorRole:    actor.Role,
		Action:       "staff.batch_import",
		ResourceType: "school",
		ResourceID:   actor.SchoolID,
		AfterSnapshot: map[string]any{
			"totalRows":      res.TotalRows,
			"createdCount":   res.CreatedCount,
			"duplicateCount": res.DuplicateCount,
			"invalidCount":   res.InvalidCount,
		},
	})

	// After commit and audit logging, dispatch activation emails to the bounded background pool.
	if s.isMailConfigured() && len(provisioned) > 0 {
		schoolName := ""
		schoolNameEn := ""
		if school != nil {
			schoolName = school.Name
			schoolNameEn = school.NameEn
		}
		type queuedItem struct {
			rowIdx    int
			recipient string
			msg       mail.Message
		}
		items := make([]queuedItem, len(provisioned))
		for i, item := range provisioned {
			items[i] = queuedItem{
				rowIdx:    item.rowIdx,
				recipient: item.email,
				msg: mail.BuildTeacherActivationMessage(mail.TeacherActivationEmailParams{
					To:             item.email,
					DisplayName:    item.displayName,
					SchoolName:     schoolName,
					SchoolNameEn:   schoolNameEn,
					Token:          item.rawToken,
					ActivationURL:  item.activationURL,
					Locale:         item.locale,
					ExpiresInHours: teacherActivationTokenHours,
				}),
			}
		}
		baseCtx := context.WithoutCancel(ctx)
		enqueued := s.enqueueBatchActivationMails(baseCtx, actor.SchoolID, len(items), func(idx int) (string, mail.Message) {
			return items[idx].recipient, items[idx].msg
		})
		for idx, ok := range enqueued {
			if ok {
				res.Rows[items[idx].rowIdx].MailQueued = true
				res.MailQueued = true
			}
		}
	}

	return res, nil
}

func isBatchEmailConflictError(err error) bool {
	if err == nil {
		return false
	}
	if errors.Is(err, repository.ErrBatchEmailConflict) {
		return true
	}
	pgErr, ok := errors.AsType[*pgconn.PgError](err)
	return ok && pgErr.Code == "23505"
}

func (s *StaffService) ensureBatchMailPoolLocked() {
	if s.mailQueue != nil {
		return
	}
	workers := s.batchMailWorkers
	if workers < minBatchMailWorkers {
		workers = defaultBatchMailWorkers
	}
	if workers > maxBatchMailWorkers {
		workers = maxBatchMailWorkers
	}
	queueSize := s.batchMailQueueSize
	if queueSize <= 0 {
		queueSize = defaultBatchMailQueueSize
	}
	queue := make(chan batchMailTask, queueSize)
	s.mailQueue = queue
	for range workers {
		s.mailWg.Add(1)
		observability.SafeGo(context.Background(), "staff_batch_mail_worker", observability.ErrorRecorderFunc(func(recCtx context.Context, rec observability.ServerErrorRecord) {
			if r := s.getErrorRecorder(); r != nil {
				r.RecordBackendError(recCtx, rec)
			}
		}), func() {
			s.runBatchMailWorker(queue)
		})
	}
}

func (s *StaffService) enqueueBatchActivationMails(
	baseCtx context.Context,
	schoolID string,
	count int,
	itemAt func(idx int) (recipient string, msg mail.Message),
) []bool {
	enqueued := make([]bool, count)
	if count == 0 {
		return enqueued
	}

	progress := &batchMailProgress{
		baseCtx:  baseCtx,
		schoolID: schoolID,
		total:    count,
	}
	progress.remaining.Store(int64(count))

	s.mailPoolMu.Lock()
	if s.mailClosed {
		s.mailPoolMu.Unlock()
		slog.WarnContext(baseCtx, "staff_batch_import_mail_skipped_shutting_down",
			slog.String("school_id", schoolID),
			slog.Int("skipped", count),
		)
		return enqueued
	}
	s.ensureBatchMailPoolLocked()
	queue := s.mailQueue

	dropped := 0
	for i := range count {
		recipient, msg := itemAt(i)
		task := batchMailTask{
			baseCtx:   baseCtx,
			recipient: recipient,
			msg:       msg,
			progress:  progress,
		}
		select {
		case queue <- task:
			enqueued[i] = true
		default:
			dropped++
			progress.recordResult(recipient, errors.New("batch mail queue is full"))
		}
	}
	s.mailPoolMu.Unlock()

	if dropped > 0 {
		slog.WarnContext(baseCtx, "staff_batch_import_mail_queue_full",
			slog.String("school_id", schoolID),
			slog.Int("total", count),
			slog.Int("dropped", dropped),
		)
	}
	return enqueued
}

func (s *StaffService) runBatchMailWorker(queue <-chan batchMailTask) {
	defer s.mailWg.Done()
	timeout := s.batchMailTimeout
	if timeout <= 0 {
		timeout = defaultBatchMailTimeout
	}
	for task := range queue {
		s.processBatchMailTask(task, timeout)
	}
}

func (s *StaffService) processBatchMailTask(task batchMailTask, timeout time.Duration) {
	var sendErr error
	defer func() {
		if r := recover(); r != nil {
			observability.RecordRecoveredPanic(task.baseCtx, "staff_batch_mail_task", s.getErrorRecorder(), r,
				slog.String("recipient", mail.MaskEmail(task.recipient)),
			)
			sendErr = errors.New("mailer panic")
		}
		if task.progress != nil {
			task.progress.recordResult(task.recipient, sendErr)
		}
	}()
	sendCtx, cancel := context.WithTimeout(task.baseCtx, timeout)
	defer cancel()
	sendErr = s.mailer.Send(sendCtx, task.msg)
}

func (p *batchMailProgress) recordResult(recipient string, err error) {
	if err != nil {
		p.failed.Add(1)
		p.mu.Lock()
		p.failedRecipients = append(p.failedRecipients, mail.MaskEmail(recipient))
		p.mu.Unlock()
	} else {
		p.succeeded.Add(1)
	}
	if p.remaining.Add(-1) == 0 {
		p.mu.Lock()
		failedRecipients := append([]string(nil), p.failedRecipients...)
		p.mu.Unlock()
		slog.InfoContext(p.baseCtx, "staff_batch_import_mail_completed",
			slog.String("school_id", p.schoolID),
			slog.Int("total", p.total),
			slog.Int64("succeeded", p.succeeded.Load()),
			slog.Int64("failed", p.failed.Load()),
			slog.Any("failed_recipients", failedRecipients),
		)
	}
}

func (s *StaffService) ReissueInvite(
	ctx context.Context,
	actor *auth.AuthUser,
	staffID string,
	baseURL string,
) (*ProvisionTeacherResult, error) {
	if err := requireSchoolAdmin(actor); err != nil {
		return nil, err
	}
	rawToken, err := auth.GenerateSessionToken()
	if err != nil {
		return nil, apierror.Internal("Failed to generate activation token")
	}
	now := s.now()
	expiresAt := now.Add(teacherActivationTokenTTL)
	updated, err := s.store.ReissueTeacherActivationToken(
		ctx,
		actor.SchoolID,
		strings.TrimSpace(staffID),
		actor.ID,
		auth.NewID("tat", 12),
		auth.HashSessionToken(rawToken),
		expiresAt,
		now,
	)
	if err != nil {
		switch {
		case errors.Is(err, repository.ErrStaffNotFound):
			return nil, apierror.NotFound("STAFF_NOT_FOUND", "Staff member not found in your school")
		case errors.Is(err, repository.ErrStaffAlreadyActive):
			return nil, apierror.Conflict("STAFF_ALREADY_ACTIVE", "Only unclaimed staff accounts can receive activation invites")
		default:
			return nil, apierror.Internal("Failed to reissue teacher activation token")
		}
	}

	school, _ := s.store.GetSchoolByID(ctx, actor.SchoolID)
	delivery := s.deliverActivationInvite(ctx, school, updated.DisplayName, updated.Email, updated.PreferredLocale, rawToken, baseURL, expiresAt)

	s.recordAudit(ctx, AuditRecordInput{
		SchoolID:     actor.SchoolID,
		ActorID:      actor.ID,
		ActorRole:    actor.Role,
		Action:       "staff.invite_reissued",
		ResourceType: "user",
		ResourceID:   updated.ID,
		AfterSnapshot: map[string]any{
			"email":     updated.Email,
			"expiresAt": delivery.ExpiresAt,
			"mailSent":  delivery.MailSent,
		},
	})

	return &ProvisionTeacherResult{
		Staff:  updated,
		Invite: delivery,
	}, nil
}

func (s *StaffService) RevokeInvite(ctx context.Context, actor *auth.AuthUser, staffID string) (int64, error) {
	if err := requireSchoolAdmin(actor); err != nil {
		return 0, err
	}
	revoked, err := s.store.RevokeTeacherActivationTokens(ctx, actor.SchoolID, strings.TrimSpace(staffID), s.now())
	if err != nil {
		if errors.Is(err, repository.ErrStaffNotFound) {
			return 0, apierror.NotFound("STAFF_NOT_FOUND", "Staff member not found in your school")
		}
		return 0, apierror.Internal("Failed to revoke activation tokens")
	}

	s.recordAudit(ctx, AuditRecordInput{
		SchoolID:     actor.SchoolID,
		ActorID:      actor.ID,
		ActorRole:    actor.Role,
		Action:       "staff.invite_revoked",
		ResourceType: "user",
		ResourceID:   strings.TrimSpace(staffID),
		AfterSnapshot: map[string]any{
			"revokedTokens": revoked,
		},
	})
	return revoked, nil
}

func (s *StaffService) InspectActivationToken(ctx context.Context, rawToken string) (*TeacherActivationPreview, error) {
	trimmed := strings.TrimSpace(rawToken)
	if trimmed == "" {
		return nil, apierror.BadRequest("INVALID_ACTIVATION_TOKEN", "Activation token is required")
	}
	row, err := s.store.FindTeacherActivationToken(ctx, auth.HashSessionToken(trimmed))
	if err != nil {
		return nil, apierror.Internal("Failed to verify activation token")
	}
	if row == nil || row.UsedAt != nil || row.RevokedAt != nil || row.UserStatus != "unclaimed" {
		return nil, apierror.BadRequest("INVALID_ACTIVATION_TOKEN", "Activation link is invalid or has already been used")
	}
	if !row.ExpiresAt.After(s.now()) {
		return nil, apierror.BadRequest("EXPIRED_ACTIVATION_TOKEN", "Activation link has expired. Please ask your school administrator to resend it")
	}
	return &TeacherActivationPreview{
		SchoolName:    row.SchoolName,
		SchoolNameEn:  row.SchoolNameEn,
		SchoolCode:    row.SchoolCode,
		DisplayName:   row.DisplayName,
		DisplayNameEn: row.DisplayNameEn,
		Email:         row.Email,
		ExpiresAt:     row.ExpiresAt.UTC().Format(time.RFC3339),
	}, nil
}

func (s *StaffService) ActivateTeacher(ctx context.Context, input CompleteTeacherActivationInput) (*auth.AuthUser, string, error) {
	rawToken := strings.TrimSpace(input.Token)
	if rawToken == "" {
		return nil, "", apierror.BadRequest("INVALID_ACTIVATION_TOKEN", "Activation token is required")
	}
	if len(input.Password) < 8 {
		return nil, "", apierror.BadRequest("WEAK_PASSWORD", "Password must be at least 8 characters")
	}
	cred, err := auth.HashPassword(input.Password)
	if err != nil {
		return nil, "", apierror.Internal("Failed to hash password")
	}

	user, err := s.store.ActivateTeacherWithToken(ctx, auth.HashSessionToken(rawToken), cred, s.now())
	if err != nil {
		switch {
		case errors.Is(err, repository.ErrActivationTokenExpired):
			return nil, "", apierror.BadRequest("EXPIRED_ACTIVATION_TOKEN", "Activation link has expired")
		case errors.Is(err, repository.ErrActivationTokenInvalid):
			return nil, "", apierror.BadRequest("INVALID_ACTIVATION_TOKEN", "Activation link is invalid or has already been used")
		default:
			return nil, "", apierror.Internal("Failed to activate teacher account")
		}
	}

	sessionToken, err := s.createSession(ctx, user.ID)
	if err != nil {
		return nil, "", apierror.Internal("Failed to create session after activation")
	}

	s.recordAudit(ctx, AuditRecordInput{
		SchoolID:     user.SchoolID,
		ActorID:      user.ID,
		ActorRole:    user.Role,
		Action:       "staff.activated",
		ResourceType: "user",
		ResourceID:   user.ID,
		BeforeSnapshot: map[string]any{
			"status": "unclaimed",
		},
		AfterSnapshot: map[string]any{
			"status": "active",
			"email":  user.Email,
		},
	})

	return user, sessionToken, nil
}

func (s *StaffService) GetHandoverPreview(
	ctx context.Context,
	actor *auth.AuthUser,
	staffID string,
) (*repository.TeacherHandoverPreview, error) {
	if err := requireSchoolAdmin(actor); err != nil {
		return nil, err
	}
	preview, err := s.store.GetTeacherHandoverPreview(ctx, actor.SchoolID, strings.TrimSpace(staffID))
	if err != nil {
		if errors.Is(err, repository.ErrStaffNotFound) {
			return nil, apierror.NotFound("STAFF_NOT_FOUND", "Staff member not found in your school")
		}
		return nil, apierror.Internal("Failed to load teacher handover preview")
	}
	return preview, nil
}

func (s *StaffService) OffboardTeacher(
	ctx context.Context,
	actor *auth.AuthUser,
	staffID string,
	input OffboardTeacherInput,
) (*repository.OffboardHandoverResult, error) {
	if err := requireSchoolAdmin(actor); err != nil {
		return nil, err
	}
	trimmedID := strings.TrimSpace(staffID)
	targetStatus := strings.ToLower(strings.TrimSpace(input.Status))
	if targetStatus == "" {
		targetStatus = "inactive"
	}
	if targetStatus != "inactive" && targetStatus != "suspended" {
		return nil, apierror.BadRequest("INVALID_STATUS", "Target status must be inactive or suspended")
	}

	before, err := s.store.GetStaffMemberByID(ctx, actor.SchoolID, trimmedID)
	if err != nil {
		return nil, apierror.Internal("Failed to look up staff member")
	}
	if before == nil {
		return nil, apierror.NotFound("STAFF_NOT_FOUND", "Staff member not found in your school")
	}

	res, err := s.store.OffboardTeacherWithHandover(
		ctx,
		actor.SchoolID,
		trimmedID,
		targetStatus,
		strings.TrimSpace(input.SuccessorID),
		actor.ID,
		s.now(),
	)
	if err != nil {
		switch {
		case errors.Is(err, repository.ErrStaffNotFound):
			return nil, apierror.NotFound("STAFF_NOT_FOUND", "Staff member not found in your school")
		case errors.Is(err, repository.ErrLastActiveAdminProtected):
			return nil, apierror.New(http.StatusConflict, "LAST_ACTIVE_ADMIN_PROTECTED", "Cannot deactivate the last active school administrator")
		case errors.Is(err, repository.ErrHandoverSuccessorRequired):
			return nil, apierror.BadRequest("HANDOVER_SUCCESSOR_REQUIRED", "This teacher still owns active courses or homeroom classes. Please select a same-school active successor teacher before deactivating.")
		case errors.Is(err, repository.ErrInvalidHandoverSuccessor):
			return nil, apierror.BadRequest("INVALID_HANDOVER_SUCCESSOR", "Successor must be a different active teacher or administrator in the same school")
		default:
			return nil, apierror.Internal("Failed to offboard teacher and transfer classes")
		}
	}

	s.recordAudit(ctx, AuditRecordInput{
		SchoolID:     actor.SchoolID,
		ActorID:      actor.ID,
		ActorRole:    actor.Role,
		Action:       "staff.offboard",
		ResourceType: "user",
		ResourceID:   trimmedID,
		BeforeSnapshot: map[string]any{
			"status":                 before.Status,
			"role":                   before.Role,
			"homeroomClassCount":     before.HomeroomClassCount,
			"collaboratorClassCount": before.CollaboratorClassCount,
			"courseCount":            before.CourseCount,
		},
		AfterSnapshot: map[string]any{
			"status":                     res.Status,
			"successorId":                res.SuccessorID,
			"revokedSessions":            res.RevokedSessions,
			"transferredHomeroomClasses": res.TransferredHomeroomClasses,
			"transferredCollaborations":  res.TransferredCollaborations,
			"transferredCourses":         res.TransferredCourses,
			"reason":                     strings.TrimSpace(input.Reason),
		},
	})

	return res, nil
}

func (s *StaffService) UpdateStaffRole(
	ctx context.Context,
	actor *auth.AuthUser,
	staffID string,
	newRole string,
) (*repository.StaffMemberSummary, error) {
	if err := requireSchoolAdmin(actor); err != nil {
		return nil, err
	}
	trimmedRole := strings.ToLower(strings.TrimSpace(newRole))
	if trimmedRole != "teacher" && trimmedRole != "admin" {
		return nil, apierror.BadRequest("INVALID_ROLE", "Staff role must be teacher or admin")
	}
	trimmedID := strings.TrimSpace(staffID)
	oldRole, updated, err := s.store.UpdateStaffRole(ctx, actor.SchoolID, trimmedID, trimmedRole, s.now())
	if err != nil {
		switch {
		case errors.Is(err, repository.ErrStaffNotFound):
			return nil, apierror.NotFound("STAFF_NOT_FOUND", "Staff member not found in your school")
		case errors.Is(err, repository.ErrLastActiveAdminProtected):
			return nil, apierror.New(http.StatusConflict, "LAST_ACTIVE_ADMIN_PROTECTED", "Cannot revoke administrator role from the last active school administrator")
		default:
			return nil, apierror.Internal("Failed to update staff role")
		}
	}

	s.recordAudit(ctx, AuditRecordInput{
		SchoolID:     actor.SchoolID,
		ActorID:      actor.ID,
		ActorRole:    actor.Role,
		Action:       "staff.role_updated",
		ResourceType: "user",
		ResourceID:   trimmedID,
		BeforeSnapshot: map[string]any{
			"role": oldRole,
		},
		AfterSnapshot: map[string]any{
			"role": updated.Role,
		},
	})

	return updated, nil
}

type teacherCSVColumns struct {
	name       int
	nameEn     int
	email      int
	employeeNo int
	phone      int
	subjects   int
}

func mapTeacherCSVHeaders(header []string) teacherCSVColumns {
	cols := teacherCSVColumns{
		name:       -1,
		nameEn:     -1,
		email:      -1,
		employeeNo: -1,
		phone:      -1,
		subjects:   -1,
	}
	for i, raw := range header {
		h := strings.ToLower(strings.TrimSpace(strings.TrimPrefix(raw, "\uFEFF")))
		switch h {
		case "姓名", "教师姓名", "name", "displayname", "display_name":
			cols.name = i
		case "英文名", "nameen", "displaynameen", "display_name_en":
			cols.nameEn = i
		case "邮箱", "电子邮箱", "email":
			cols.email = i
		case "工号", "教师工号", "employeeno", "employee_no", "staff_no":
			cols.employeeNo = i
		case "手机号", "电话", "phone", "mobile":
			cols.phone = i
		case "学科", "任教学科", "科目", "subjects", "subject":
			cols.subjects = i
		}
	}
	return cols
}

func csvCell(row []string, idx int) string {
	if idx < 0 || idx >= len(row) {
		return ""
	}
	return strings.TrimSpace(row[idx])
}

func isAllBlank(row []string) bool {
	for _, c := range row {
		if strings.TrimSpace(c) != "" {
			return false
		}
	}
	return true
}

func splitSubjectsCell(raw string) []string {
	if strings.TrimSpace(raw) == "" {
		return nil
	}
	replacer := strings.NewReplacer("，", ",", "、", ",", ";", ",", "；", ",", "|", ",")
	parts := strings.Split(replacer.Replace(raw), ",")
	out := make([]string, 0, len(parts))
	for _, p := range parts {
		if trimmed := strings.TrimSpace(p); trimmed != "" {
			out = append(out, trimmed)
		}
	}
	return out
}
