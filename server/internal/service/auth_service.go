package service

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"regexp"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/mail"
	"github.com/jiangfengwhu/TriEduOS/server/internal/middleware"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

const (
	sessionTTL                  = auth.DefaultSessionTTL
	sessionAbsoluteMaxLifetime  = auth.DefaultSessionAbsoluteMaxLifetime
	parentLinkTTL               = 7 * 24 * time.Hour
	passwordResetTTL            = 30 * time.Minute
	resetRateWindow             = 15 * time.Minute
	resetRateMaxRequests        = 5
	loginRateWindow             = 15 * time.Minute
	loginRateMaxRequests        = 10
	registerRateWindow          = 15 * time.Minute
	registerRateMaxRequests     = 5
	claimRateWindow             = 15 * time.Minute
	claimRateMaxRequests        = 5
	resetConfirmRateWindow      = 15 * time.Minute
	resetConfirmRateMaxRequests = 5
	studentClaimCodeTTL         = 30 * 24 * time.Hour
	studentClaimCodeMaxAttempts = 5
	claimVerificationFailedCode = "CLAIM_VERIFICATION_FAILED"
	claimVerificationFailedMsg  = "Unable to claim student account. Please check your class/school code, name, student number, and personal claim code, or ask your teacher to reset it."
)

var (
	emailRegex = regexp.MustCompile(`^[^\s@]+@[^\s@]+\.[^\s@]+$`)
	phoneRegex = regexp.MustCompile(`^[+\d][\d\s\-()]{5,24}$`)
)

type AuthStore interface {
	EnsureDefaultSchool(ctx context.Context) (string, error)
	EmailExists(ctx context.Context, lowerEmail string) (bool, error)
	CreateUserWithCredentials(ctx context.Context, user auth.AuthUser, profileID string, cred auth.PasswordHashResult) error
	FindUserWithCredentialsByEmail(ctx context.Context, lowerEmail string) (*repository.UserWithCredentials, error)
	FindActiveUserByEmail(ctx context.Context, lowerEmail string) (*auth.AuthUser, error)
	FindActiveUserByID(ctx context.Context, userID string) (*auth.AuthUser, error)
	EnsureDemoUser(ctx context.Context, demoUser auth.AuthUser) (*auth.AuthUser, error)
	CreateSession(ctx context.Context, id, userID, tokenHash string, expiresAt time.Time) error
	RevokeSessionByHash(ctx context.Context, tokenHash string, now time.Time) error
	RevokeUserSessions(ctx context.Context, userID, exceptTokenHash string, now time.Time) error
	ListActiveSessions(ctx context.Context, userID string, now time.Time) ([]repository.SessionRow, error)
	UpdateUserProfile(ctx context.Context, userID, displayName, displayNameEn string, phone, avatarKey *string, now time.Time) error
	CreatePasswordResetToken(ctx context.Context, id, userID, tokenHash string, expiresAt time.Time) error
	ReplacePasswordResetToken(ctx context.Context, id, userID, tokenHash string, now, expiresAt time.Time) error
	FindPasswordResetToken(ctx context.Context, tokenHash string) (*repository.PasswordResetRow, error)
	CompletePasswordReset(ctx context.Context, resetID, userID string, cred auth.PasswordHashResult, now time.Time) error
	GetUserCredentials(ctx context.Context, userID string) (*auth.PasswordHashResult, error)
	UpdatePasswordAndRevokeOthers(ctx context.Context, userID string, cred auth.PasswordHashResult, keepTokenHash string, now time.Time) error
	CreateParentLinkCode(ctx context.Context, id, studentUserID, code, createdBy string, maxUses int, expiresAt time.Time) (*repository.ParentLinkCodeInfo, error)
	FindReusableParentLinkCode(ctx context.Context, studentUserID string, maxUses int, now time.Time) (*repository.ParentLinkCodeInfo, error)
	FindReusableParentLinkCodesByStudents(ctx context.Context, studentUserIDs []string, maxUses int, now time.Time) (map[string]*repository.ParentLinkCodeInfo, error)
	BatchCreateParentLinkCodes(ctx context.Context, items []repository.ParentLinkCodeCreateItem, createdBy string, maxUses int, expiresAt time.Time) ([]repository.ParentLinkCodeInfo, error)
	ListActiveParentLinkCodes(ctx context.Context, studentUserID string, now time.Time) ([]repository.ParentLinkCodeInfo, error)
	FindParentLinkCodeByCode(ctx context.Context, upperCode string) (*repository.ParentLinkCodeRecord, error)
	RedeemParentLinkCode(ctx context.Context, linkID, codeID, parentUserID, studentUserID, relationship string, now time.Time) error
	IsParentLinkedToStudent(ctx context.Context, parentUserID, studentUserID string) (bool, error)
	UpdateParentChildRelationship(ctx context.Context, parentUserID, studentUserID, relationship string) error
	UnlinkParentChild(ctx context.Context, parentUserID, studentUserID string) error
	ListLinkedChildren(ctx context.Context, parentUserID string) ([]repository.LinkedChildSummary, error)
}

type ClassAuthzStore interface {
	IsTeacherOfStudent(ctx context.Context, user *auth.AuthUser, studentID string) (bool, error)
}

type preInviteRedeemer interface {
	RedeemPreInvitesForStudent(ctx context.Context, studentUserID, lowerEmail string) ([]string, error)
}

type unclaimedEmailClaimStore interface {
	ClaimUnclaimedStudentByEmail(
		ctx context.Context,
		lowerEmail, displayName, displayNameEn, preferredLocale string,
		cred auth.PasswordHashResult,
		now time.Time,
	) (*auth.AuthUser, error)
}

type classPreInviteMaterializer interface {
	ListClassPreInvites(ctx context.Context, classID string) ([]repository.ClassStudentPreInvite, error)
	FindSchoolStudentsByEmails(ctx context.Context, schoolID string, lowerEmails []string) ([]repository.MatchedStudentRow, error)
	FindExistingEmails(ctx context.Context, lowerEmails []string) (map[string]struct{}, error)
	BatchEnrollStudents(ctx context.Context, classID string, studentIDs []string) error
	CreateUnclaimedStudentsAndEnroll(ctx context.Context, schoolID, classID string, items []repository.UnclaimedStudentImportRow) error
	CreateUnclaimedStudentsAndEnrollTx(ctx context.Context, tx pgx.Tx, schoolID, classID string, items []repository.UnclaimedStudentImportRow) error
	MarkClassPreInvitesRedeemed(ctx context.Context, classID string, studentByEmail map[string]string) error
}

type VaultSessionStore interface {
	ResolveVaultSessionsByHashes(ctx context.Context, tokenHashes []string) ([]repository.VaultSessionRow, error)
}

type sessionMetadataStore interface {
	CreateSessionWithMeta(ctx context.Context, id, userID, tokenHash string, expiresAt time.Time, meta auth.SessionMetadata, now time.Time) error
	RevokeSessionByID(ctx context.Context, userID, sessionID string, now time.Time) (*repository.SessionRow, error)
}

type sessionRefreshStore interface {
	FindSessionForRefresh(ctx context.Context, tokenHash string) (*repository.SessionRefreshRecord, error)
	ExtendSessionExpiry(ctx context.Context, sessionID string, newExpiresAt, now time.Time) (bool, error)
}

type SessionRefreshResult struct {
	User              auth.AuthUser `json:"user"`
	ExpiresAt         string        `json:"expiresAt"`
	AbsoluteExpiresAt string        `json:"absoluteExpiresAt"`
	Extended          bool          `json:"extended"`
	MaxAgeSeconds     int           `json:"-"`
}

type classRosterLookupStore interface {
	IsTeacherOfClass(ctx context.Context, user *auth.AuthUser, classID string) (bool, error)
	ListClassStudents(ctx context.Context, classID string) ([]repository.ClassStudentSummary, error)
	GetClassSummaryByID(ctx context.Context, classID string) (*repository.SchoolClassSummary, error)
}

type phoneAndClaimAuthStore interface {
	PhoneExists(ctx context.Context, normalizedPhone string) (bool, error)
	FindUserWithCredentialsByPhone(ctx context.Context, normalizedPhone string) (*repository.UserWithCredentials, error)
	ClaimUnclaimedStudentAccount(ctx context.Context, userID, optionalEmail, preferredLocale string, cred auth.PasswordHashResult, now time.Time) (*auth.AuthUser, error)
}

type studentClaimCodeAuthStore interface {
	ClaimUnclaimedStudentAccountWithCode(
		ctx context.Context,
		userID, rawClaimCode, optionalEmail, preferredLocale string,
		cred auth.PasswordHashResult,
		now time.Time,
	) (*auth.AuthUser, bool, error)
	ListActiveClaimCodesByStudents(
		ctx context.Context,
		studentUserIDs []string,
		now time.Time,
	) (map[string]*repository.StudentClaimCodeRecord, error)
	BatchUpsertStudentClaimCodes(
		ctx context.Context,
		schoolID, createdBy string,
		items []repository.StudentClaimCodeCreateItem,
		now time.Time,
	) error
	RotateStudentClaimCode(
		ctx context.Context,
		schoolID, classID, studentUserID, createdBy string,
		item repository.StudentClaimCodeCreateItem,
		now time.Time,
	) (*repository.UnclaimedStudentRecord, error)
}

type ClassStudentClaimCodeItem struct {
	StudentID      string `json:"studentId"`
	DisplayName    string `json:"displayName"`
	DisplayNameEn  string `json:"displayNameEn"`
	StudentNo      string `json:"studentNo,omitempty"`
	AccountStatus  string `json:"accountStatus"`
	ClaimCode      string `json:"claimCode"`
	ExpiresAt      string `json:"expiresAt"`
	FailedAttempts int    `json:"failedAttempts"`
	MaxAttempts    int    `json:"maxAttempts"`
	Status         string `json:"status"`
	Reused         bool   `json:"reused"`
}

type BatchClassClaimCodesResult struct {
	ClassID     string                      `json:"classId"`
	ClassName   string                      `json:"className"`
	ClassNameEn string                      `json:"classNameEn"`
	Items       []ClassStudentClaimCodeItem `json:"items"`
	IssuedCount int                         `json:"issuedCount"`
	ReusedCount int                         `json:"reusedCount"`
}

type RotatedStudentClaimCodeResult struct {
	StudentID     string `json:"studentId"`
	DisplayName   string `json:"displayName"`
	DisplayNameEn string `json:"displayNameEn"`
	StudentNo     string `json:"studentNo,omitempty"`
	ClaimCode     string `json:"claimCode"`
	ExpiresAt     string `json:"expiresAt"`
	MaxAttempts   int    `json:"maxAttempts"`
	Status        string `json:"status"`
}

type transactionalUserCreateStore interface {
	CreateUserWithCredentialsTx(
		ctx context.Context,
		tx pgx.Tx,
		user auth.AuthUser,
		profileID string,
		cred auth.PasswordHashResult,
	) error
}

type atomicParentPhoneRegisterStore interface {
	CreateParentUserAndRedeemLinkCode(
		ctx context.Context,
		user auth.AuthUser,
		profileID string,
		cred auth.PasswordHashResult,
		linkID, codeID, studentUserID, relationship string,
		now time.Time,
	) error
}

type transactionalAtomicParentPhoneRegisterStore interface {
	CreateParentUserAndRedeemLinkCodeTx(
		ctx context.Context,
		tx pgx.Tx,
		user auth.AuthUser,
		profileID string,
		cred auth.PasswordHashResult,
		linkID, codeID, studentUserID, relationship string,
		now time.Time,
	) error
}

type studentNoLoginAuthStore interface {
	FindStudentWithCredentialsByStudentNoInClass(ctx context.Context, upperClassCode, studentNo string) (*repository.UserWithCredentials, error)
	FindStudentWithCredentialsByStudentNoInSchool(ctx context.Context, upperSchoolCode, studentNo string) (*repository.UserWithCredentials, error)
	FindStudentsWithCredentialsByStudentNo(ctx context.Context, studentNo string, limit int) ([]repository.UserWithCredentials, error)
}

type studentClaimClassStore interface {
	FindActiveInviteByCode(ctx context.Context, upperCode string) (*repository.ActiveInviteRecord, error)
	FindSchoolIDByCode(ctx context.Context, schoolCode string) (string, error)
	FindUnclaimedStudentForClaim(ctx context.Context, schoolID, classID, displayName, studentNo string) (*repository.UnclaimedStudentRecord, error)
}

type BatchParentLinkItem struct {
	StudentID     string `json:"studentId"`
	DisplayName   string `json:"displayName"`
	DisplayNameEn string `json:"displayNameEn"`
	AccountStatus string `json:"accountStatus,omitempty"`
	Code          string `json:"code"`
	MaxUses       int    `json:"maxUses"`
	UseCount      int    `json:"useCount"`
	RemainingUses int    `json:"remainingUses"`
	ExpiresAt     string `json:"expiresAt"`
	Reused        bool   `json:"reused"`
}

type BatchParentLinksResult struct {
	ClassID     string                `json:"classId"`
	ClassName   string                `json:"className"`
	ClassNameEn string                `json:"classNameEn"`
	MaxUses     int                   `json:"maxUses"`
	Items       []BatchParentLinkItem `json:"items"`
}

// StudentPasswordResetAuditEntry records non-sensitive audit metadata whenever a teacher or admin
// issues a delegated password reset token for a student.
type StudentPasswordResetAuditEntry struct {
	ActorID         string
	ActorRole       string
	SchoolID        string
	TargetStudentID string
	IssuedAt        time.Time
	ExpiresAt       time.Time
}

// AuthService implements authentication, session lifecycle, profile management,
// password reset/change, and parent-child link management.
type AuthService struct {
	authRepo    AuthStore
	classRepo   ClassAuthzStore
	auditSvc    *AuditService
	seatGuard   *SchoolSeatGuardService
	claimCipher *auth.ClaimCodeCipher

	resetRateLimiter        *middleware.BoundedRateLimiter
	loginRateLimiter        *middleware.BoundedRateLimiter
	registerRateLimiter     *middleware.BoundedRateLimiter
	claimRateLimiter        *middleware.BoundedRateLimiter
	resetConfirmRateLimiter *middleware.BoundedRateLimiter
	now                     func() time.Time
	onResetAudit            func(entry StudentPasswordResetAuditEntry)
}

func (s *AuthService) SetAuditService(auditSvc *AuditService) {
	s.auditSvc = auditSvc
}

func (s *AuthService) SetClaimCodeCipher(cipher *auth.ClaimCodeCipher) {
	s.claimCipher = cipher
}

func (s *AuthService) SetSeatGuardService(guard *SchoolSeatGuardService) {
	if s != nil {
		s.seatGuard = guard
	}
}

// SetClock overrides the time source for AuthService and all internal rate limiters.
func (s *AuthService) SetClock(fn func() time.Time) {
	if s == nil || fn == nil {
		return
	}
	s.now = fn
	s.resetRateLimiter.SetClock(fn)
	s.loginRateLimiter.SetClock(fn)
	s.registerRateLimiter.SetClock(fn)
	s.claimRateLimiter.SetClock(fn)
	s.resetConfirmRateLimiter.SetClock(fn)
}

func NewAuthService(authRepo *repository.AuthRepository, classRepo *repository.ClassRepository) *AuthService {
	return NewAuthServiceWithStores(authRepo, classRepo)
}

func NewAuthServiceWithStores(authRepo AuthStore, classRepo ClassAuthzStore) *AuthService {
	nowFn := func() time.Time { return time.Now().UTC() }
	resetRL := middleware.NewBoundedRateLimiter(resetRateMaxRequests, resetRateWindow, middleware.DefaultMaxRateLimitEntries)
	resetRL.SetClock(nowFn)
	loginRL := middleware.NewBoundedRateLimiter(loginRateMaxRequests, loginRateWindow, middleware.DefaultMaxRateLimitEntries)
	loginRL.SetClock(nowFn)
	registerRL := middleware.NewBoundedRateLimiter(registerRateMaxRequests, registerRateWindow, middleware.DefaultMaxRateLimitEntries)
	registerRL.SetClock(nowFn)
	claimRL := middleware.NewBoundedRateLimiter(claimRateMaxRequests, claimRateWindow, middleware.DefaultMaxRateLimitEntries)
	claimRL.SetClock(nowFn)
	resetConfirmRL := middleware.NewBoundedRateLimiter(resetConfirmRateMaxRequests, resetConfirmRateWindow, middleware.DefaultMaxRateLimitEntries)
	resetConfirmRL.SetClock(nowFn)
	return &AuthService{
		authRepo:                authRepo,
		classRepo:               classRepo,
		resetRateLimiter:        resetRL,
		loginRateLimiter:        loginRL,
		registerRateLimiter:     registerRL,
		claimRateLimiter:        claimRL,
		resetConfirmRateLimiter: resetConfirmRL,
		now:                     nowFn,
	}
}

type RegisterInput struct {
	Email           string `json:"email"`
	Password        string `json:"password"`
	DisplayName     string `json:"displayName"`
	DisplayNameEn   string `json:"displayNameEn"`
	Role            string `json:"role"`
	PreferredLocale string `json:"preferredLocale"`
}

type LoginInput struct {
	Email      string `json:"email"`
	Phone      string `json:"phone,omitempty"`
	Identifier string `json:"identifier,omitempty"`
	StudentNo  string `json:"studentNo,omitempty"`
	ClassCode  string `json:"classCode,omitempty"`
	JoinCode   string `json:"joinCode,omitempty"`
	SchoolCode string `json:"schoolCode,omitempty"`
	Password   string `json:"password"`
}

type ClaimStudentAccountInput struct {
	JoinCode        string `json:"joinCode,omitempty"`
	SchoolCode      string `json:"schoolCode,omitempty"`
	DisplayName     string `json:"displayName"`
	StudentNo       string `json:"studentNo"`
	ClaimCode       string `json:"claimCode"`
	Password        string `json:"password"`
	Email           string `json:"email,omitempty"`
	PreferredLocale string `json:"preferredLocale,omitempty"`
}

type RegisterParentPhoneInput struct {
	Phone           string `json:"phone"`
	Password        string `json:"password"`
	DisplayName     string `json:"displayName"`
	DisplayNameEn   string `json:"displayNameEn,omitempty"`
	LinkCode        string `json:"linkCode"`
	Relationship    string `json:"relationship,omitempty"`
	PreferredLocale string `json:"preferredLocale,omitempty"`
}

type UpdateProfileInput struct {
	DisplayName   *string                 `json:"displayName"`
	DisplayNameEn *string                 `json:"displayNameEn"`
	Phone         apierror.OptionalString `json:"phone"`
	AvatarKey     apierror.OptionalString `json:"avatarKey"`
}

type UserSessionSummary struct {
	ID               string `json:"id"`
	DeviceType       string `json:"deviceType"`
	BrowserName      string `json:"browserName"`
	OSName           string `json:"osName"`
	DeviceLabel      string `json:"deviceLabel"`
	MaskedIP         string `json:"maskedIp"`
	UserAgentSummary string `json:"userAgentSummary,omitempty"`
	LastActiveAt     string `json:"lastActiveAt"`
	CreatedAt        string `json:"createdAt"`
	ExpiresAt        string `json:"expiresAt"`
	IsCurrent        bool   `json:"isCurrent"`
}

type RevokeSessionResult struct {
	SessionID string `json:"sessionId"`
	IsCurrent bool   `json:"isCurrent"`
}

type ActiveSessionsResponse struct {
	Sessions []UserSessionSummary `json:"sessions"`
	IsDemo   bool                 `json:"isDemo"`
}

type SavedAccountSummary struct {
	UserID        string `json:"userId"`
	Email         string `json:"email"`
	DisplayName   string `json:"displayName"`
	DisplayNameEn string `json:"displayNameEn"`
	Role          string `json:"role"`
	SchoolID      string `json:"schoolId"`
	SchoolName    string `json:"schoolName"`
	SchoolNameEn  string `json:"schoolNameEn"`
	AvatarKey     string `json:"avatarKey,omitempty"`
	IsDemo        bool   `json:"isDemo,omitempty"`
	IsCurrent     bool   `json:"isCurrent"`
	Status        string `json:"status"` // "active" | "expired"
	ExpiresAt     string `json:"expiresAt,omitempty"`
}

type SavedAccountsResponse struct {
	Accounts     []SavedAccountSummary `json:"accounts"`
	ActiveUserID string                `json:"activeUserId,omitempty"`
}

type PasswordResetRequestResult struct {
	Issued          bool
	Token           string
	Email           string
	DisplayName     string
	PreferredLocale string
	ExpiresAt       time.Time
}

type IssuedStudentResetToken struct {
	StudentID        string `json:"studentId"`
	DisplayName      string `json:"displayName"`
	DisplayNameEn    string `json:"displayNameEn"`
	Email            string `json:"email"`
	Token            string `json:"token"`
	ResetURL         string `json:"resetUrl"`
	IssuedAt         string `json:"issuedAt"`
	ExpiresAt        string `json:"expiresAt"`
	ExpiresInMinutes int    `json:"expiresInMinutes"`
}

func (s *AuthService) createSession(ctx context.Context, userID string) (string, error) {
	token, err := auth.GenerateSessionToken()
	if err != nil {
		return "", err
	}
	tokenHash := auth.HashSessionToken(token)
	id := auth.NewID("ses", 12)
	now := s.now()
	expiresAt := now.Add(sessionTTL)
	if metaStore, ok := s.authRepo.(sessionMetadataStore); ok {
		reqMeta := AuditRequestMetaFromContext(ctx)
		sessionMeta := auth.ParseSessionMetadata(reqMeta.UserAgent, reqMeta.IPAddress)
		if err := metaStore.CreateSessionWithMeta(ctx, id, userID, tokenHash, expiresAt, sessionMeta, now); err != nil {
			return "", err
		}
		return token, nil
	}
	if err := s.authRepo.CreateSession(ctx, id, userID, tokenHash, expiresAt); err != nil {
		return "", err
	}
	return token, nil
}

// IssueSessionForUser issues a new stateful PostgreSQL session with parsed device metadata
// for an already-authenticated user (e.g., OIDC/OAuth2 callback).
func (s *AuthService) IssueSessionForUser(ctx context.Context, userID string) (string, error) {
	return s.createSession(ctx, userID)
}

// RefreshSession performs controlled sliding expiry extension on an active, non-revoked
// PostgreSQL stateful session, strictly enforcing created_at + 30d absolute max lifetime.
func (s *AuthService) RefreshSession(ctx context.Context, rawToken string) (*SessionRefreshResult, error) {
	trimmed := strings.TrimSpace(rawToken)
	if trimmed == "" {
		return nil, apierror.Unauthorized("UNAUTHORIZED", "Authentication required")
	}
	if strings.HasPrefix(trimmed, auth.SandboxTokenPrefix) {
		return nil, apierror.Unauthorized("SANDBOX_SESSION_NON_REFRESHABLE", "Read-only sandbox sessions cannot be extended")
	}
	store, ok := s.authRepo.(sessionRefreshStore)
	if !ok {
		return nil, apierror.Internal("Session refresh store unavailable")
	}

	tokenHash := auth.HashSessionToken(trimmed)
	rec, err := store.FindSessionForRefresh(ctx, tokenHash)
	if err != nil {
		return nil, err
	}
	if rec == nil || rec.RevokedAt != nil || rec.UserStatus != "active" {
		return nil, apierror.Unauthorized("SESSION_REVOKED", "Session is invalid or has been revoked")
	}

	now := s.now().UTC()
	if !rec.ExpiresAt.After(now) {
		return nil, apierror.Unauthorized("SESSION_EXPIRED", "Session has expired. Please sign in again.")
	}

	absoluteExpiresAt := rec.CreatedAt.UTC().Add(sessionAbsoluteMaxLifetime)
	if !absoluteExpiresAt.After(now) {
		return nil, apierror.Unauthorized("SESSION_ABSOLUTE_EXPIRED", "Session has reached its maximum lifetime. Please sign in again.")
	}

	targetExpiresAt := now.Add(sessionTTL)
	if targetExpiresAt.After(absoluteExpiresAt) {
		targetExpiresAt = absoluteExpiresAt
	}

	effectiveExpiresAt := rec.ExpiresAt.UTC()
	extended := false
	if targetExpiresAt.After(effectiveExpiresAt) {
		effectiveExpiresAt = targetExpiresAt
		extended = true
	}

	updated, err := store.ExtendSessionExpiry(ctx, rec.SessionID, effectiveExpiresAt, now)
	if err != nil {
		return nil, err
	}
	if !updated {
		return nil, apierror.Unauthorized("SESSION_REVOKED", "Session is invalid or has been revoked")
	}

	maxAge := max(int(effectiveExpiresAt.Sub(now).Seconds()), 1)
	if maxAge > auth.SessionMaxAgeSeconds {
		maxAge = auth.SessionMaxAgeSeconds
	}

	return &SessionRefreshResult{
		User:              rec.User,
		ExpiresAt:         repository.FormatISO(effectiveExpiresAt),
		AbsoluteExpiresAt: repository.FormatISO(absoluteExpiresAt),
		Extended:          extended,
		MaxAgeSeconds:     maxAge,
	}, nil
}

func (s *AuthService) Register(ctx context.Context, input RegisterInput) (*auth.AuthUser, string, error) {
	email := strings.ToLower(strings.TrimSpace(input.Email))
	displayName := strings.TrimSpace(input.DisplayName)
	displayNameEn := strings.TrimSpace(input.DisplayNameEn)
	if displayNameEn == "" {
		displayNameEn = displayName
	}
	locale := "zh-CN"
	if input.PreferredLocale == "en" {
		locale = "en"
	}

	if email == "" || !emailRegex.MatchString(email) {
		return nil, "", apierror.BadRequest("INVALID_EMAIL", "Please provide a valid email address")
	}
	if s.registerRateLimiter != nil {
		if allowed, _ := s.registerRateLimiter.Allow("register:email:" + email); !allowed {
			return nil, "", apierror.TooManyRequests("RATE_LIMITED", "Too many registration attempts. Please try again later.")
		}
	}
	if len(input.Password) < 8 {
		return nil, "", apierror.BadRequest("WEAK_PASSWORD", "Password must be at least 8 characters long")
	}
	if displayName == "" {
		return nil, "", apierror.BadRequest("INVALID_NAME", "Display name is required")
	}
	if input.Role == "teacher" {
		return nil, "", apierror.Forbidden("TEACHER_REGISTRATION_DISABLED", "教师账号不支持公开自助注册，请联系学校管理员统一开通。")
	}
	if input.Role != "student" && input.Role != "parent" {
		return nil, "", apierror.BadRequest("INVALID_ROLE", "Role must be student or parent")
	}

	if input.Role == "student" {
		if emailClaimer, ok := s.authRepo.(unclaimedEmailClaimStore); ok {
			cred, err := auth.HashPassword(input.Password)
			if err != nil {
				return nil, "", err
			}
			claimedUser, err := emailClaimer.ClaimUnclaimedStudentByEmail(
				ctx, email, displayName, displayNameEn, locale, cred, s.now(),
			)
			if errors.Is(err, repository.ErrStudentAlreadyClaimed) {
				return nil, "", apierror.Conflict("EMAIL_EXISTS", "An account with this email already exists")
			}
			if err != nil {
				return nil, "", err
			}
			if claimedUser != nil {
				if redeemer, ok := s.classRepo.(preInviteRedeemer); ok {
					if _, redeemErr := redeemer.RedeemPreInvitesForStudent(ctx, claimedUser.ID, claimedUser.Email); redeemErr != nil {
						slog.Default().WarnContext(ctx, "redeem_pre_invites_on_register_failed",
							slog.String("student_id", claimedUser.ID),
							slog.String("error", redeemErr.Error()),
						)
					}
				}
				token, err := s.createSession(ctx, claimedUser.ID)
				if err != nil {
					return nil, "", err
				}
				return claimedUser, token, nil
			}
		}
	}

	exists, err := s.authRepo.EmailExists(ctx, email)
	if err != nil {
		return nil, "", err
	}
	if exists {
		return nil, "", apierror.Conflict("EMAIL_EXISTS", "An account with this email already exists")
	}

	schoolID, err := s.authRepo.EnsureDefaultSchool(ctx)
	if err != nil {
		return nil, "", err
	}

	cred, err := auth.HashPassword(input.Password)
	if err != nil {
		return nil, "", err
	}

	user := auth.AuthUser{
		ID:              auth.NewID("usr_"+input.Role, 8),
		SchoolID:        schoolID,
		Email:           email,
		DisplayName:     displayName,
		DisplayNameEn:   displayNameEn,
		Role:            input.Role,
		PreferredLocale: locale,
		IsDemo:          false,
	}
	profileID := auth.NewID("prf", 10)

	createUser := func(tx pgx.Tx) error {
		if tx != nil {
			if txStore, ok := s.authRepo.(transactionalUserCreateStore); ok {
				return txStore.CreateUserWithCredentialsTx(ctx, tx, user, profileID, cred)
			}
		}
		return s.authRepo.CreateUserWithCredentials(ctx, user, profileID, cred)
	}

	var createErr error
	if s.seatGuard != nil {
		createErr = s.seatGuard.WithSchoolSeatLockTx(ctx, schoolID, 1, createUser)
	} else {
		createErr = createUser(nil)
	}
	if createErr != nil {
		if isPgUniqueViolation(createErr) {
			return nil, "", apierror.Conflict("EMAIL_EXISTS", "An account with this email already exists")
		}
		return nil, "", createErr
	}

	if user.Role == "student" {
		if redeemer, ok := s.classRepo.(preInviteRedeemer); ok {
			if _, redeemErr := redeemer.RedeemPreInvitesForStudent(ctx, user.ID, user.Email); redeemErr != nil {
				slog.Default().WarnContext(ctx, "redeem_pre_invites_on_register_failed",
					slog.String("student_id", user.ID),
					slog.String("error", redeemErr.Error()),
				)
			}
		}
	}

	token, err := s.createSession(ctx, user.ID)
	if err != nil {
		return nil, "", err
	}
	return &user, token, nil
}

// MaskStudentNoForLog masks a student number for safe structured logging without exposing plaintext PII.
func MaskStudentNoForLog(raw string) string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return ""
	}
	runes := []rune(trimmed)
	if len(runes) <= 2 {
		return "**"
	}
	if len(runes) <= 4 {
		return string(runes[0]) + "***"
	}
	return string(runes[:2]) + "****" + string(runes[len(runes)-2:])
}

func (s *AuthService) lookupStudentCredentialsByStudentNo(
	ctx context.Context,
	studentNo, classCode, schoolCode string,
) (*repository.UserWithCredentials, error) {
	store, ok := s.authRepo.(studentNoLoginAuthStore)
	if !ok {
		return nil, nil
	}
	normalizedStudentNo := strings.TrimSpace(studentNo)
	if normalizedStudentNo == "" {
		return nil, nil
	}
	upperClassCode := strings.ToUpper(strings.TrimSpace(classCode))
	upperSchoolCode := strings.ToUpper(strings.TrimSpace(schoolCode))

	scope := "global"
	if upperClassCode != "" {
		scope = "class:" + upperClassCode
	} else if upperSchoolCode != "" {
		scope = "school:" + upperSchoolCode
	}
	if s.loginRateLimiter != nil {
		rateKey := "login:student_no:" + strings.ToLower(normalizedStudentNo)
		if allowed, _ := s.loginRateLimiter.Allow(rateKey); !allowed {
			slog.Default().WarnContext(ctx, "student_no_login_rate_limited",
				slog.String("scope", scope),
				slog.String("student_no_masked", MaskStudentNoForLog(normalizedStudentNo)),
			)
			return nil, apierror.TooManyRequests("RATE_LIMITED", "Too many login attempts. Please try again later.")
		}
	}

	if upperClassCode != "" {
		rec, err := store.FindStudentWithCredentialsByStudentNoInClass(ctx, upperClassCode, normalizedStudentNo)
		if err != nil {
			return nil, err
		}
		if rec != nil {
			return rec, nil
		}
		// Allow entering a school code into the optional class/school code box when schoolCode wasn't explicitly set.
		if upperSchoolCode == "" {
			return store.FindStudentWithCredentialsByStudentNoInSchool(ctx, upperClassCode, normalizedStudentNo)
		}
		return nil, nil
	}

	if upperSchoolCode != "" {
		return store.FindStudentWithCredentialsByStudentNoInSchool(ctx, upperSchoolCode, normalizedStudentNo)
	}

	matches, err := store.FindStudentsWithCredentialsByStudentNo(ctx, normalizedStudentNo, 2)
	if err != nil {
		return nil, err
	}
	if len(matches) == 0 {
		return nil, nil
	}
	if len(matches) > 1 {
		slog.Default().WarnContext(ctx, "student_no_login_ambiguous",
			slog.String("student_no_masked", MaskStudentNoForLog(normalizedStudentNo)),
			slog.Int("match_count", len(matches)),
		)
		return nil, apierror.Conflict(
			"AMBIGUOUS_STUDENT_NO",
			"Multiple schools share this student number. Please provide your class code or use schoolCode:studentNo format.",
		)
	}
	rec := matches[0]
	return &rec, nil
}

func (s *AuthService) Login(ctx context.Context, input LoginInput) (*auth.AuthUser, string, error) {
	classCode := strings.ToUpper(strings.TrimSpace(input.ClassCode))
	if classCode == "" {
		classCode = strings.ToUpper(strings.TrimSpace(input.JoinCode))
	}
	schoolCode := strings.ToUpper(strings.TrimSpace(input.SchoolCode))
	explicitStudentNo := strings.TrimSpace(input.StudentNo)

	rawIdentifier := strings.TrimSpace(input.Email)
	if rawIdentifier == "" {
		rawIdentifier = strings.TrimSpace(input.Phone)
	}
	if rawIdentifier == "" {
		rawIdentifier = strings.TrimSpace(input.Identifier)
	}
	if rawIdentifier == "" {
		rawIdentifier = explicitStudentNo
	}
	if rawIdentifier == "" || input.Password == "" {
		return nil, "", apierror.BadRequest("MISSING_CREDENTIALS", "Email/phone/student number and password are required")
	}

	var (
		rec *repository.UserWithCredentials
		err error
	)

	// Path 1: Explicit student number login (studentNo / classCode / schoolCode provided, or schoolCode:studentNo format).
	isSchoolPrefixedStudentNo := !strings.Contains(rawIdentifier, "@") && strings.Contains(rawIdentifier, ":")
	if explicitStudentNo != "" || classCode != "" || schoolCode != "" || isSchoolPrefixedStudentNo {
		studentNo := explicitStudentNo
		if studentNo == "" {
			studentNo = rawIdentifier
		}
		if isSchoolPrefixedStudentNo && schoolCode == "" {
			parts := strings.SplitN(studentNo, ":", 2)
			schoolCode = strings.ToUpper(strings.TrimSpace(parts[0]))
			studentNo = strings.TrimSpace(parts[1])
			if schoolCode == "" || studentNo == "" {
				return nil, "", apierror.Unauthorized("INVALID_CREDENTIALS", "Invalid student number or password")
			}
		}
		rec, err = s.lookupStudentCredentialsByStudentNo(ctx, studentNo, classCode, schoolCode)
		if err != nil {
			return nil, "", err
		}
	} else if strings.Contains(rawIdentifier, "@") {
		// Path 2: Standard email login.
		if s.loginRateLimiter != nil {
			if allowed, _ := s.loginRateLimiter.Allow("login:email:" + strings.ToLower(rawIdentifier)); !allowed {
				return nil, "", apierror.TooManyRequests("RATE_LIMITED", "Too many login attempts. Please try again later.")
			}
		}
		rec, err = s.authRepo.FindUserWithCredentialsByEmail(ctx, strings.ToLower(rawIdentifier))
		if err != nil {
			return nil, "", err
		}
	} else if phoneRegex.MatchString(rawIdentifier) {
		// Path 3: Phone login (11-digit mobile or general phone) with fallback to unique student number
		// so pure-numeric student numbers (e.g. 20250901) can also log in directly.
		if s.loginRateLimiter != nil {
			if allowed, _ := s.loginRateLimiter.Allow("login:phone:" + rawIdentifier); !allowed {
				return nil, "", apierror.TooManyRequests("RATE_LIMITED", "Too many login attempts. Please try again later.")
			}
		}
		if store, ok := s.authRepo.(phoneAndClaimAuthStore); ok {
			rec, err = store.FindUserWithCredentialsByPhone(ctx, rawIdentifier)
			if err != nil {
				return nil, "", err
			}
		}
		if rec == nil {
			rec, err = s.lookupStudentCredentialsByStudentNo(ctx, rawIdentifier, "", "")
			if err != nil {
				return nil, "", err
			}
		}
	} else {
		// Path 4: Non-email, non-phone identifier (e.g. alphanumeric student number like S20250901).
		rec, err = s.lookupStudentCredentialsByStudentNo(ctx, rawIdentifier, "", "")
		if err != nil {
			return nil, "", err
		}
	}

	if rec == nil || rec.Status != "active" {
		return nil, "", apierror.Unauthorized("INVALID_CREDENTIALS", "Invalid email or password")
	}

	if !auth.VerifyPassword(input.Password, rec.PasswordHash, rec.PasswordSalt, rec.Iterations) {
		return nil, "", apierror.Unauthorized("INVALID_CREDENTIALS", "Invalid email or password")
	}

	token, err := s.createSession(ctx, rec.User.ID)
	if err != nil {
		return nil, "", err
	}
	return &rec.User, token, nil
}

func claimVerificationFailedError() error {
	return apierror.Unauthorized(claimVerificationFailedCode, claimVerificationFailedMsg)
}

// ClaimStudentAccount lets a student claim an unclaimed placeholder account using
// (joinCode OR schoolCode) + displayName + studentNo + per-student one-time claimCode
// and set a login password.
// Existing class enrollments and parent_student_links are preserved because users.id does not change.
// All identity/code verification failures return a uniform 401 CLAIM_VERIFICATION_FAILED response
// with constant-work PBKDF2 hashing to prevent account status enumeration and timing side channels.
func (s *AuthService) ClaimStudentAccount(ctx context.Context, input ClaimStudentAccountInput) (*auth.AuthUser, string, error) {
	joinCode := strings.ToUpper(strings.TrimSpace(input.JoinCode))
	schoolCode := strings.ToUpper(strings.TrimSpace(input.SchoolCode))
	displayName := strings.TrimSpace(input.DisplayName)
	studentNo := strings.TrimSpace(input.StudentNo)
	claimCode := auth.NormalizeStudentClaimCode(input.ClaimCode)
	optionalEmail := strings.ToLower(strings.TrimSpace(input.Email))
	locale := "zh-CN"
	if input.PreferredLocale == "en" {
		locale = "en"
	}

	if len(input.Password) < 8 {
		return nil, "", apierror.BadRequest("WEAK_PASSWORD", "Password must be at least 8 characters long")
	}
	if optionalEmail != "" && !emailRegex.MatchString(optionalEmail) {
		return nil, "", apierror.BadRequest("INVALID_EMAIL", "Please provide a valid email address")
	}

	scopeKey := joinCode
	if scopeKey == "" {
		scopeKey = schoolCode
	}
	if s.claimRateLimiter != nil {
		if allowed, _ := s.claimRateLimiter.Allow("claim:" + scopeKey + ":" + strings.ToLower(studentNo)); !allowed {
			return nil, "", apierror.TooManyRequests("RATE_LIMITED", "Too many account claim attempts. Please try again later.")
		}
	}

	// Precompute PBKDF2 password hash before any lookup so invalid class/school/student/code
	// paths exhibit uniform latency and do not leak student existence via timing.
	cred, err := auth.HashPassword(input.Password)
	if err != nil {
		return nil, "", err
	}

	if (joinCode == "" && schoolCode == "") || displayName == "" || studentNo == "" || claimCode == "" {
		return nil, "", claimVerificationFailedError()
	}

	claimClassStore, ok := s.classRepo.(studentClaimClassStore)
	if !ok {
		return nil, "", apierror.Internal("Student claim class lookup unavailable")
	}
	claimCodeStore, ok := s.authRepo.(studentClaimCodeAuthStore)
	if !ok {
		return nil, "", apierror.Internal("Student claim verification store unavailable")
	}

	var (
		schoolID string
		classID  string
	)
	if joinCode != "" {
		inv, err := claimClassStore.FindActiveInviteByCode(ctx, joinCode)
		if err != nil {
			return nil, "", err
		}
		if inv == nil || inv.ClassArchived {
			return nil, "", claimVerificationFailedError()
		}
		schoolID = inv.SchoolID
		classID = inv.ClassID
	} else {
		var err error
		schoolID, err = claimClassStore.FindSchoolIDByCode(ctx, schoolCode)
		if err != nil {
			return nil, "", err
		}
		if schoolID == "" {
			return nil, "", claimVerificationFailedError()
		}
	}

	target, err := claimClassStore.FindUnclaimedStudentForClaim(ctx, schoolID, classID, displayName, studentNo)
	if err != nil {
		return nil, "", err
	}
	if target == nil || target.Status != "unclaimed" {
		return nil, "", claimVerificationFailedError()
	}

	claimedUser, lockedNow, err := claimCodeStore.ClaimUnclaimedStudentAccountWithCode(
		ctx,
		target.UserID,
		claimCode,
		optionalEmail,
		locale,
		cred,
		s.now(),
	)
	if lockedNow && s.auditSvc != nil {
		_ = s.auditSvc.Record(ctx, AuditRecordInput{
			SchoolID:     target.SchoolID,
			ActorID:      target.UserID,
			ActorRole:    "student",
			Action:       "auth.student_claim_code_locked",
			ResourceType: "student_claim_code",
			ResourceID:   target.UserID,
			AfterSnapshot: map[string]any{
				"studentNoMasked": MaskStudentNoForLog(studentNo),
				"classId":         classID,
				"maxAttempts":     studentClaimCodeMaxAttempts,
			},
		})
	}
	if err != nil {
		if errors.Is(err, repository.ErrClaimEmailAlreadyExists) {
			return nil, "", apierror.Conflict("EMAIL_EXISTS", "An account with this email already exists")
		}
		if errors.Is(err, repository.ErrClaimVerificationFailed) || errors.Is(err, repository.ErrStudentAlreadyClaimed) {
			return nil, "", claimVerificationFailedError()
		}
		return nil, "", err
	}

	token, err := s.createSession(ctx, claimedUser.ID)
	if err != nil {
		return nil, "", err
	}
	if s.auditSvc != nil {
		_ = s.auditSvc.Record(ctx, AuditRecordInput{
			SchoolID:     claimedUser.SchoolID,
			ActorID:      claimedUser.ID,
			ActorRole:    claimedUser.Role,
			Action:       "auth.student_account_claimed",
			ResourceType: "user_account",
			ResourceID:   claimedUser.ID,
			AfterSnapshot: map[string]any{
				"studentNoMasked": MaskStudentNoForLog(studentNo),
				"classId":         classID,
			},
		})
	}
	return claimedUser, token, nil
}

// BatchIssueClassClaimCodes returns (and issues/backfills) per-student one-time claim codes
// for all unclaimed students in a class managed by the teacher or same-school admin.
// Already-active students are skipped. Plaintext codes are never written to audit logs.
func (s *AuthService) BatchIssueClassClaimCodes(
	ctx context.Context,
	actor *auth.AuthUser,
	classID string,
	regenerate bool,
) (*BatchClassClaimCodesResult, error) {
	if actor == nil || (actor.Role != "teacher" && actor.Role != "admin") {
		return nil, apierror.Forbidden("FORBIDDEN", "Only teachers and school administrators can manage student claim codes")
	}
	rosterStore, ok := s.classRepo.(classRosterLookupStore)
	if !ok {
		return nil, apierror.Internal("Class roster lookup unavailable")
	}
	claimCodeStore, ok := s.authRepo.(studentClaimCodeAuthStore)
	if !ok {
		return nil, apierror.Internal("Student claim code store unavailable")
	}
	allowed, err := rosterStore.IsTeacherOfClass(ctx, actor, classID)
	if err != nil {
		return nil, err
	}
	if !allowed {
		return nil, apierror.Forbidden("FORBIDDEN", "You do not manage this class")
	}
	cls, err := rosterStore.GetClassSummaryByID(ctx, classID)
	if err != nil {
		return nil, err
	}
	if cls == nil {
		return nil, apierror.NotFound("CLASS_NOT_FOUND", "Class not found")
	}

	students, err := rosterStore.ListClassStudents(ctx, classID)
	if err != nil {
		return nil, err
	}

	unclaimed := make([]repository.ClassStudentSummary, 0, len(students))
	unclaimedIDs := make([]string, 0, len(students))
	for _, stu := range students {
		if stu.Status != "unclaimed" {
			continue
		}
		unclaimed = append(unclaimed, stu)
		unclaimedIDs = append(unclaimedIDs, stu.StudentID)
	}

	now := s.now()
	expiresAt := now.Add(studentClaimCodeTTL)
	expiresAtISO := expiresAt.UTC().Format(time.RFC3339)

	existingByStudent := make(map[string]*repository.StudentClaimCodeRecord)
	if !regenerate && len(unclaimedIDs) > 0 {
		existingByStudent, err = claimCodeStore.ListActiveClaimCodesByStudents(ctx, unclaimedIDs, now)
		if err != nil {
			return nil, err
		}
	}

	reusedPlaintext := make(map[string]string, len(unclaimed))
	toCreate := make([]repository.StudentClaimCodeCreateItem, 0, len(unclaimed))
	createdPlaintext := make(map[string]string, len(unclaimed))

	for _, stu := range unclaimed {
		if !regenerate {
			if rec := existingByStudent[stu.StudentID]; rec != nil && rec.Status == "active" && now.Before(rec.ExpiresAt) && rec.CodeCiphertext != "" && s.claimCipher != nil {
				if plain, decErr := s.claimCipher.Decrypt(rec.CodeCiphertext); decErr == nil && plain != "" {
					reusedPlaintext[stu.StudentID] = plain
					continue
				}
			}
		}

		plainCode, genErr := auth.GenerateStudentClaimCode()
		if genErr != nil {
			return nil, genErr
		}
		var ciphertext string
		if s.claimCipher != nil {
			ct, encErr := s.claimCipher.Encrypt(plainCode)
			if encErr != nil {
				return nil, encErr
			}
			ciphertext = ct
		}
		toCreate = append(toCreate, repository.StudentClaimCodeCreateItem{
			ID:             auth.NewID("scc", 10),
			StudentUserID:  stu.StudentID,
			CodeHash:       auth.HashStudentClaimCode(plainCode),
			CodeCiphertext: ciphertext,
			MaxAttempts:    studentClaimCodeMaxAttempts,
			ExpiresAt:      expiresAt,
		})
		createdPlaintext[stu.StudentID] = plainCode
	}

	if len(toCreate) > 0 {
		if err := claimCodeStore.BatchUpsertStudentClaimCodes(ctx, actor.SchoolID, actor.ID, toCreate, now); err != nil {
			return nil, err
		}
	}

	items := make([]ClassStudentClaimCodeItem, 0, len(unclaimed))
	reusedCount := 0
	issuedCount := 0
	for _, stu := range unclaimed {
		if plain, ok := reusedPlaintext[stu.StudentID]; ok {
			rec := existingByStudent[stu.StudentID]
			reusedCount++
			items = append(items, ClassStudentClaimCodeItem{
				StudentID:      stu.StudentID,
				DisplayName:    stu.DisplayName,
				DisplayNameEn:  stu.DisplayNameEn,
				StudentNo:      stu.StudentNo,
				AccountStatus:  stu.Status,
				ClaimCode:      plain,
				ExpiresAt:      rec.ExpiresAt.UTC().Format(time.RFC3339),
				FailedAttempts: rec.FailedAttempts,
				MaxAttempts:    rec.MaxAttempts,
				Status:         rec.Status,
				Reused:         true,
			})
			continue
		}
		if plain, ok := createdPlaintext[stu.StudentID]; ok {
			issuedCount++
			items = append(items, ClassStudentClaimCodeItem{
				StudentID:      stu.StudentID,
				DisplayName:    stu.DisplayName,
				DisplayNameEn:  stu.DisplayNameEn,
				StudentNo:      stu.StudentNo,
				AccountStatus:  stu.Status,
				ClaimCode:      plain,
				ExpiresAt:      expiresAtISO,
				FailedAttempts: 0,
				MaxAttempts:    studentClaimCodeMaxAttempts,
				Status:         "active",
				Reused:         false,
			})
		}
	}

	if s.auditSvc != nil && issuedCount > 0 {
		if err := s.auditSvc.Record(ctx, AuditRecordInput{
			SchoolID:     actor.SchoolID,
			ActorID:      actor.ID,
			ActorRole:    actor.Role,
			Action:       "auth.student_claim_codes_batch_issued",
			ResourceType: "class_claim_codes",
			ResourceID:   classID,
			AfterSnapshot: map[string]any{
				"classId":     classID,
				"issuedCount": issuedCount,
				"reusedCount": reusedCount,
				"regenerate":  regenerate,
			},
		}); err != nil {
			return nil, err
		}
	}

	return &BatchClassClaimCodesResult{
		ClassID:     cls.ID,
		ClassName:   cls.ClassName,
		ClassNameEn: cls.ClassNameEn,
		Items:       items,
		IssuedCount: issuedCount,
		ReusedCount: reusedCount,
	}, nil
}

// RotateStudentClaimCode revokes any active claim code for a single unclaimed student in the class
// and issues a fresh high-entropy one-time claim code. Already-active students are rejected with 409.
func (s *AuthService) RotateStudentClaimCode(
	ctx context.Context,
	actor *auth.AuthUser,
	classID, studentID string,
) (*RotatedStudentClaimCodeResult, error) {
	if actor == nil || (actor.Role != "teacher" && actor.Role != "admin") {
		return nil, apierror.Forbidden("FORBIDDEN", "Only teachers and school administrators can rotate student claim codes")
	}
	rosterStore, ok := s.classRepo.(classRosterLookupStore)
	if !ok {
		return nil, apierror.Internal("Class roster lookup unavailable")
	}
	claimCodeStore, ok := s.authRepo.(studentClaimCodeAuthStore)
	if !ok {
		return nil, apierror.Internal("Student claim code store unavailable")
	}
	allowed, err := rosterStore.IsTeacherOfClass(ctx, actor, classID)
	if err != nil {
		return nil, err
	}
	if !allowed {
		return nil, apierror.Forbidden("FORBIDDEN", "You do not manage this class")
	}
	cls, err := rosterStore.GetClassSummaryByID(ctx, classID)
	if err != nil {
		return nil, err
	}
	if cls == nil {
		return nil, apierror.NotFound("CLASS_NOT_FOUND", "Class not found")
	}

	plainCode, err := auth.GenerateStudentClaimCode()
	if err != nil {
		return nil, err
	}
	var ciphertext string
	if s.claimCipher != nil {
		ct, encErr := s.claimCipher.Encrypt(plainCode)
		if encErr != nil {
			return nil, encErr
		}
		ciphertext = ct
	}
	now := s.now()
	expiresAt := now.Add(studentClaimCodeTTL)
	item := repository.StudentClaimCodeCreateItem{
		ID:             auth.NewID("scc", 10),
		StudentUserID:  studentID,
		CodeHash:       auth.HashStudentClaimCode(plainCode),
		CodeCiphertext: ciphertext,
		MaxAttempts:    studentClaimCodeMaxAttempts,
		ExpiresAt:      expiresAt,
	}

	target, err := claimCodeStore.RotateStudentClaimCode(ctx, actor.SchoolID, classID, studentID, actor.ID, item, now)
	if err != nil {
		if errors.Is(err, repository.ErrStudentNotInClass) {
			return nil, apierror.NotFound("STUDENT_NOT_FOUND", "Student not found in this class")
		}
		if errors.Is(err, repository.ErrStudentAlreadyClaimed) {
			return nil, apierror.Conflict("STUDENT_ALREADY_CLAIMED", "Cannot issue a claim code for an already activated student account")
		}
		return nil, err
	}

	expiresAtISO := expiresAt.UTC().Format(time.RFC3339)
	if s.auditSvc != nil {
		if err := s.auditSvc.Record(ctx, AuditRecordInput{
			SchoolID:     actor.SchoolID,
			ActorID:      actor.ID,
			ActorRole:    actor.Role,
			Action:       "auth.student_claim_code_rotated",
			ResourceType: "student_claim_code",
			ResourceID:   studentID,
			AfterSnapshot: map[string]any{
				"classId":         classID,
				"studentId":       studentID,
				"studentNoMasked": MaskStudentNoForLog(target.StudentNo),
				"expiresAt":       expiresAtISO,
			},
		}); err != nil {
			return nil, err
		}
	}

	return &RotatedStudentClaimCodeResult{
		StudentID:     target.UserID,
		DisplayName:   target.DisplayName,
		DisplayNameEn: target.DisplayNameEn,
		StudentNo:     target.StudentNo,
		ClaimCode:     plainCode,
		ExpiresAt:     expiresAtISO,
		MaxAttempts:   studentClaimCodeMaxAttempts,
		Status:        "active",
	}, nil
}

// RegisterParentWithPhone lets a parent register using phone + password + displayName + linkCode
// without requiring an email address, and immediately binds the parent to the linked student
// (including unclaimed placeholder students).
func (s *AuthService) RegisterParentWithPhone(ctx context.Context, input RegisterParentPhoneInput) (*auth.AuthUser, string, *repository.LinkedChildSummary, error) {
	phone := strings.TrimSpace(input.Phone)
	displayName := strings.TrimSpace(input.DisplayName)
	displayNameEn := strings.TrimSpace(input.DisplayNameEn)
	if displayNameEn == "" {
		displayNameEn = displayName
	}
	code := strings.ToUpper(strings.TrimSpace(input.LinkCode))
	locale := "zh-CN"
	if input.PreferredLocale == "en" {
		locale = "en"
	}

	if phone == "" || !phoneRegex.MatchString(phone) {
		return nil, "", nil, apierror.BadRequest("INVALID_PHONE", "Please provide a valid phone number")
	}
	if s.registerRateLimiter != nil {
		if allowed, _ := s.registerRateLimiter.Allow("register:phone:" + phone); !allowed {
			return nil, "", nil, apierror.TooManyRequests("RATE_LIMITED", "Too many registration attempts. Please try again later.")
		}
	}
	if len(input.Password) < 8 {
		return nil, "", nil, apierror.BadRequest("WEAK_PASSWORD", "Password must be at least 8 characters long")
	}
	if displayName == "" {
		return nil, "", nil, apierror.BadRequest("INVALID_NAME", "Display name is required")
	}
	if code == "" {
		return nil, "", nil, apierror.BadRequest("INVALID_CODE", "Parent link code is required")
	}

	phoneStore, ok := s.authRepo.(phoneAndClaimAuthStore)
	if !ok {
		return nil, "", nil, apierror.Internal("Phone registration store unavailable")
	}

	phoneExists, err := phoneStore.PhoneExists(ctx, phone)
	if err != nil {
		return nil, "", nil, err
	}
	if phoneExists {
		return nil, "", nil, apierror.Conflict("PHONE_EXISTS", "An account with this phone number already exists")
	}

	rec, err := s.authRepo.FindParentLinkCodeByCode(ctx, code)
	if err != nil {
		return nil, "", nil, err
	}
	now := s.now()
	if rec == nil || strings.TrimSpace(rec.StudentSchoolID) == "" || !rec.ExpiresAt.After(now) {
		return nil, "", nil, apierror.New(http.StatusNotFound, "INVALID_LINK_CODE", "Link code is invalid, used, or expired")
	}
	if rec.IsUsed || rec.UseCount >= rec.MaxUses {
		if rec.MaxUses > 1 {
			return nil, "", nil, apierror.BadRequest("LINK_CODE_LIMIT_REACHED", "Parent link code usage limit has been reached")
		}
		return nil, "", nil, apierror.New(http.StatusNotFound, "INVALID_LINK_CODE", "Link code is invalid, used, or expired")
	}

	cred, err := auth.HashPassword(input.Password)
	if err != nil {
		return nil, "", nil, err
	}

	userID := auth.NewID("usr_parent", 8)
	placeholderEmail := "phone+" + userID + "@placeholder.trieduos.local"
	user := auth.AuthUser{
		ID:              userID,
		SchoolID:        rec.StudentSchoolID,
		Email:           placeholderEmail,
		Phone:           phone,
		DisplayName:     displayName,
		DisplayNameEn:   displayNameEn,
		Role:            "parent",
		PreferredLocale: locale,
		IsDemo:          false,
	}
	validRel := "guardian"
	if input.Relationship == "mother" || input.Relationship == "father" || input.Relationship == "guardian" {
		validRel = input.Relationship
	}

	profileID := auth.NewID("prf", 10)
	var linkedChild *repository.LinkedChildSummary
	if atomicStore, ok := s.authRepo.(atomicParentPhoneRegisterStore); ok {
		linkID := auth.NewID("psl", 10)
		createParent := func(tx pgx.Tx) error {
			if tx != nil {
				if txStore, ok := s.authRepo.(transactionalAtomicParentPhoneRegisterStore); ok {
					return txStore.CreateParentUserAndRedeemLinkCodeTx(
						ctx,
						tx,
						user,
						profileID,
						cred,
						linkID,
						rec.ID,
						rec.StudentUserID,
						validRel,
						now,
					)
				}
			}
			return atomicStore.CreateParentUserAndRedeemLinkCode(
				ctx,
				user,
				profileID,
				cred,
				linkID,
				rec.ID,
				rec.StudentUserID,
				validRel,
				now,
			)
		}

		var createErr error
		if s.seatGuard != nil {
			createErr = s.seatGuard.WithSchoolSeatLockTx(ctx, rec.StudentSchoolID, 1, createParent)
		} else {
			createErr = createParent(nil)
		}
		if createErr != nil {
			if isPgUniqueViolation(createErr) {
				return nil, "", nil, apierror.Conflict("PHONE_EXISTS", "An account with this phone number already exists")
			}
			if errors.Is(createErr, repository.ErrParentLinkCrossSchool) {
				return nil, "", nil, apierror.New(http.StatusNotFound, "INVALID_LINK_CODE", "Link code is invalid, used, or expired")
			}
			if errors.Is(createErr, repository.ErrParentLinkCodeLimitReached) {
				return nil, "", nil, apierror.BadRequest("LINK_CODE_LIMIT_REACHED", "Parent link code usage limit has been reached")
			}
			if errors.Is(createErr, repository.ErrParentLinkCodeAlreadyUsedOrExpired) {
				return nil, "", nil, apierror.New(http.StatusNotFound, "INVALID_LINK_CODE", "Link code is invalid, used, or expired")
			}
			return nil, "", nil, createErr
		}

		if s.auditSvc != nil {
			if err := s.auditSvc.Record(ctx, AuditRecordInput{
				SchoolID:     user.SchoolID,
				ActorID:      user.ID,
				ActorRole:    user.Role,
				Action:       "parent_link.bind",
				ResourceType: "parent_student_link",
				ResourceID:   user.ID + ":" + rec.StudentUserID,
				BeforeSnapshot: map[string]any{
					"parentUserId":  user.ID,
					"studentUserId": rec.StudentUserID,
					"linked":        false,
				},
				AfterSnapshot: map[string]any{
					"parentUserId":  user.ID,
					"studentUserId": rec.StudentUserID,
					"relationship":  validRel,
					"linked":        true,
					"linkedAt":      repository.FormatISO(now),
				},
			}); err != nil {
				return nil, "", nil, err
			}
		}

		children, err := s.authRepo.ListLinkedChildren(ctx, user.ID)
		if err != nil {
			return nil, "", nil, err
		}
		for i := range children {
			if children[i].StudentID == rec.StudentUserID {
				linkedChild = &children[i]
				break
			}
		}
		if linkedChild == nil {
			return nil, "", nil, apierror.NotFound("STUDENT_NOT_FOUND", "Linked student not found")
		}
	} else {
		createUser := func(tx pgx.Tx) error {
			if tx != nil {
				if txStore, ok := s.authRepo.(transactionalUserCreateStore); ok {
					return txStore.CreateUserWithCredentialsTx(ctx, tx, user, profileID, cred)
				}
			}
			return s.authRepo.CreateUserWithCredentials(ctx, user, profileID, cred)
		}

		var createErr error
		if s.seatGuard != nil {
			createErr = s.seatGuard.WithSchoolSeatLockTx(ctx, rec.StudentSchoolID, 1, createUser)
		} else {
			createErr = createUser(nil)
		}
		if createErr != nil {
			if isPgUniqueViolation(createErr) {
				return nil, "", nil, apierror.Conflict("PHONE_EXISTS", "An account with this phone number already exists")
			}
			return nil, "", nil, createErr
		}

		linkedChild, err = s.RedeemParentLinkCode(ctx, &user, code, validRel)
		if err != nil {
			return nil, "", nil, err
		}
	}

	token, err := s.createSession(ctx, user.ID)
	if err != nil {
		return nil, "", nil, err
	}
	return &user, token, linkedChild, nil
}

func (s *AuthService) LoginDemo(ctx context.Context, role string) (*auth.AuthUser, string, error) {
	demoUser, ok := auth.DemoUsersByRole[role]
	if !ok {
		return nil, "", apierror.BadRequest("INVALID_ROLE", "Role must be teacher, student, or parent")
	}

	user, err := s.authRepo.EnsureDemoUser(ctx, demoUser)
	if err != nil {
		return nil, "", err
	}

	token, err := s.createSession(ctx, user.ID)
	if err != nil {
		return nil, "", err
	}
	return user, token, nil
}

func (s *AuthService) RevokeSession(ctx context.Context, rawToken string) error {
	if strings.TrimSpace(rawToken) == "" {
		return nil
	}
	return s.authRepo.RevokeSessionByHash(ctx, auth.HashSessionToken(rawToken), s.now())
}

func (s *AuthService) RevokeSessionsByTokens(ctx context.Context, rawTokens []string) error {
	now := s.now()
	seen := make(map[string]struct{}, len(rawTokens))
	for _, raw := range rawTokens {
		trimmed := strings.TrimSpace(raw)
		if trimmed == "" {
			continue
		}
		hash := auth.HashSessionToken(trimmed)
		if _, dup := seen[hash]; dup {
			continue
		}
		seen[hash] = struct{}{}
		if err := s.authRepo.RevokeSessionByHash(ctx, hash, now); err != nil {
			return err
		}
	}
	return nil
}

func (s *AuthService) resolveVaultRowsByHash(ctx context.Context, entries []auth.VaultEntry) (map[string]repository.VaultSessionRow, error) {
	result := make(map[string]repository.VaultSessionRow, len(entries))
	if len(entries) == 0 {
		return result, nil
	}
	store, ok := s.authRepo.(VaultSessionStore)
	if !ok {
		return result, nil
	}
	hashes := make([]string, 0, len(entries))
	seen := make(map[string]struct{}, len(entries))
	for _, entry := range entries {
		tok := strings.TrimSpace(entry.Token)
		if tok == "" {
			continue
		}
		h := auth.HashSessionToken(tok)
		if _, dup := seen[h]; dup {
			continue
		}
		seen[h] = struct{}{}
		hashes = append(hashes, h)
	}
	if len(hashes) == 0 {
		return result, nil
	}
	rows, err := store.ResolveVaultSessionsByHashes(ctx, hashes)
	if err != nil {
		return nil, err
	}
	for _, row := range rows {
		result[row.TokenHash] = row
	}
	return result, nil
}

func isVaultRowActive(row repository.VaultSessionRow, now time.Time) bool {
	return row.RevokedAt == nil && row.ExpiresAt.After(now) && row.UserStatus == "active"
}

func toSavedAccountSummary(row repository.VaultSessionRow, activeHash string, now time.Time) SavedAccountSummary {
	active := isVaultRowActive(row, now)
	status := "expired"
	if active {
		status = "active"
	}
	isCurrent := active && activeHash != "" && row.TokenHash == activeHash
	return SavedAccountSummary{
		UserID:        row.User.ID,
		Email:         row.User.Email,
		DisplayName:   row.User.DisplayName,
		DisplayNameEn: row.User.DisplayNameEn,
		Role:          row.User.Role,
		SchoolID:      row.User.SchoolID,
		SchoolName:    row.SchoolName,
		SchoolNameEn:  row.SchoolNameEn,
		AvatarKey:     row.User.AvatarKey,
		IsDemo:        row.User.IsDemo,
		IsCurrent:     isCurrent,
		Status:        status,
		ExpiresAt:     repository.FormatISO(row.ExpiresAt),
	}
}

func (s *AuthService) ListSavedAccounts(
	ctx context.Context,
	entries []auth.VaultEntry,
	activeToken string,
) (*SavedAccountsResponse, error) {
	now := s.now()
	activeHash := ""
	if strings.TrimSpace(activeToken) != "" {
		activeHash = auth.HashSessionToken(strings.TrimSpace(activeToken))
	}

	rowsByHash, err := s.resolveVaultRowsByHash(ctx, entries)
	if err != nil {
		return nil, err
	}

	currentAccounts := make([]SavedAccountSummary, 0, 1)
	otherAccounts := make([]SavedAccountSummary, 0, len(entries))
	seenUsers := make(map[string]struct{}, len(entries))
	activeUserID := ""

	for _, entry := range entries {
		h := auth.HashSessionToken(strings.TrimSpace(entry.Token))
		row, ok := rowsByHash[h]
		if !ok {
			continue
		}
		if _, dup := seenUsers[row.User.ID]; dup {
			continue
		}
		seenUsers[row.User.ID] = struct{}{}
		summary := toSavedAccountSummary(row, activeHash, now)
		if summary.IsCurrent {
			activeUserID = summary.UserID
			currentAccounts = append(currentAccounts, summary)
		} else {
			otherAccounts = append(otherAccounts, summary)
		}
	}

	accounts := make([]SavedAccountSummary, 0, len(currentAccounts)+len(otherAccounts))
	accounts = append(accounts, currentAccounts...)
	accounts = append(accounts, otherAccounts...)

	return &SavedAccountsResponse{
		Accounts:     accounts,
		ActiveUserID: activeUserID,
	}, nil
}

func (s *AuthService) ResolveSwitchAccount(
	ctx context.Context,
	entries []auth.VaultEntry,
	targetUserID string,
) (*auth.AuthUser, string, error) {
	uid := strings.TrimSpace(targetUserID)
	if uid == "" {
		return nil, "", apierror.BadRequest("VALIDATION_ERROR", "Target userId is required")
	}
	entry, found := auth.FindVaultEntry(entries, uid)
	if !found {
		return nil, "", apierror.NotFound("ACCOUNT_NOT_FOUND", "Target account is not saved in this browser")
	}

	rowsByHash, err := s.resolveVaultRowsByHash(ctx, []auth.VaultEntry{*entry})
	if err != nil {
		return nil, "", err
	}
	h := auth.HashSessionToken(entry.Token)
	row, ok := rowsByHash[h]
	if !ok {
		return nil, "", apierror.Unauthorized("ACCOUNT_SESSION_EXPIRED", "Target account session has expired. Please sign in again.")
	}

	now := s.now()
	if !isVaultRowActive(row, now) {
		return nil, "", apierror.WithDetails(
			http.StatusUnauthorized,
			"ACCOUNT_SESSION_EXPIRED",
			"Target account session has expired or was revoked. Please sign in again.",
			map[string]any{
				"userId":        row.User.ID,
				"email":         row.User.Email,
				"displayName":   row.User.DisplayName,
				"displayNameEn": row.User.DisplayNameEn,
				"role":          row.User.Role,
				"schoolId":      row.User.SchoolID,
				"schoolName":    row.SchoolName,
				"schoolNameEn":  row.SchoolNameEn,
				"isDemo":        row.User.IsDemo,
			},
		)
	}

	user := row.User
	return &user, entry.Token, nil
}

func (s *AuthService) ResolveFirstActiveAccount(
	ctx context.Context,
	entries []auth.VaultEntry,
) (*auth.AuthUser, string, error) {
	if len(entries) == 0 {
		return nil, "", nil
	}
	rowsByHash, err := s.resolveVaultRowsByHash(ctx, entries)
	if err != nil {
		return nil, "", err
	}
	now := s.now()
	for _, entry := range entries {
		h := auth.HashSessionToken(strings.TrimSpace(entry.Token))
		row, ok := rowsByHash[h]
		if !ok {
			continue
		}
		if isVaultRowActive(row, now) {
			u := row.User
			return &u, entry.Token, nil
		}
	}
	return nil, "", nil
}

func (s *AuthService) UpdateUserProfile(ctx context.Context, user *auth.AuthUser, input UpdateProfileInput) (*auth.AuthUser, error) {
	if user.IsDemo || auth.IsDemoUserID(user.ID) {
		return nil, apierror.Forbidden("DEMO_ACCOUNT_READONLY", "Demo accounts are read-only and cannot modify profile settings")
	}

	nextDisplayName := user.DisplayName
	if input.DisplayName != nil {
		nextDisplayName = strings.TrimSpace(*input.DisplayName)
	}
	if nextDisplayName == "" || len([]rune(nextDisplayName)) > 80 {
		return nil, apierror.BadRequest("INVALID_NAME", "Display name must be between 1 and 80 characters")
	}

	nextDisplayNameEn := user.DisplayNameEn
	if input.DisplayNameEn != nil {
		trimmed := strings.TrimSpace(*input.DisplayNameEn)
		if trimmed == "" {
			nextDisplayNameEn = nextDisplayName
		} else {
			nextDisplayNameEn = trimmed
		}
	}
	if len([]rune(nextDisplayNameEn)) > 80 {
		return nil, apierror.BadRequest("INVALID_NAME", "English display name must be at most 80 characters")
	}

	var nextPhonePtr *string
	if user.Phone != "" {
		p := user.Phone
		nextPhonePtr = &p
	}
	if input.Phone.Set {
		if input.Phone.Null {
			nextPhonePtr = nil
		} else {
			trimmed := strings.TrimSpace(input.Phone.Value)
			if trimmed != "" && !phoneRegex.MatchString(trimmed) {
				return nil, apierror.BadRequest("VALIDATION_ERROR", "Phone number must be 6-25 valid digits or phone characters")
			}
			if trimmed == "" {
				nextPhonePtr = nil
			} else {
				nextPhonePtr = &trimmed
			}
		}
	}

	var nextAvatarPtr *string
	if user.AvatarKey != "" {
		a := user.AvatarKey
		nextAvatarPtr = &a
	}
	if input.AvatarKey.Set {
		if input.AvatarKey.Null {
			nextAvatarPtr = nil
		} else {
			trimmed := strings.TrimSpace(input.AvatarKey.Value)
			expectedPrefix := "schools/" + user.SchoolID + "/avatars/"
			if trimmed != "" && (!strings.HasPrefix(trimmed, expectedPrefix) || strings.Contains(trimmed, "..")) {
				return nil, apierror.BadRequest("VALIDATION_ERROR", "Avatar key must reference an uploaded avatar in your school")
			}
			if trimmed == "" {
				nextAvatarPtr = nil
			} else {
				nextAvatarPtr = &trimmed
			}
		}
	}

	if err := s.authRepo.UpdateUserProfile(ctx, user.ID, nextDisplayName, nextDisplayNameEn, nextPhonePtr, nextAvatarPtr, s.now()); err != nil {
		return nil, err
	}

	updated := *user
	updated.DisplayName = nextDisplayName
	updated.DisplayNameEn = nextDisplayNameEn
	if nextPhonePtr != nil {
		updated.Phone = *nextPhonePtr
	} else {
		updated.Phone = ""
	}
	if nextAvatarPtr != nil {
		updated.AvatarKey = *nextAvatarPtr
	} else {
		updated.AvatarKey = ""
	}
	return &updated, nil
}

func (s *AuthService) ListActiveSessions(ctx context.Context, user *auth.AuthUser, currentToken string) (*ActiveSessionsResponse, error) {
	rows, err := s.authRepo.ListActiveSessions(ctx, user.ID, s.now())
	if err != nil {
		return nil, err
	}
	currentHash := ""
	if currentToken != "" {
		currentHash = auth.HashSessionToken(currentToken)
	}
	sessions := make([]UserSessionSummary, 0, len(rows))
	for _, r := range rows {
		lastActive := r.CreatedAt
		if r.LastActiveAt != nil && !r.LastActiveAt.IsZero() {
			lastActive = *r.LastActiveAt
		}
		sessions = append(sessions, UserSessionSummary{
			ID:               r.ID,
			DeviceType:       auth.NormalizeDeviceType(r.DeviceType),
			BrowserName:      strings.TrimSpace(r.BrowserName),
			OSName:           strings.TrimSpace(r.OSName),
			DeviceLabel:      auth.FormatDeviceLabel(r.BrowserName, r.OSName),
			MaskedIP:         auth.MaskClientIP(r.ClientIP),
			UserAgentSummary: strings.TrimSpace(r.UserAgentSummary),
			LastActiveAt:     repository.FormatISO(lastActive),
			CreatedAt:        repository.FormatISO(r.CreatedAt),
			ExpiresAt:        repository.FormatISO(r.ExpiresAt),
			IsCurrent:        currentHash != "" && r.TokenHash == currentHash,
		})
	}
	return &ActiveSessionsResponse{
		Sessions: sessions,
		IsDemo:   user.IsDemo || auth.IsDemoUserID(user.ID),
	}, nil
}

func (s *AuthService) RevokeSessionByID(ctx context.Context, user *auth.AuthUser, sessionID, currentToken string) (*RevokeSessionResult, error) {
	if user == nil {
		return nil, apierror.Unauthorized("UNAUTHORIZED", "Authentication required")
	}
	if user.IsDemo || auth.IsDemoUserID(user.ID) || user.IsSandbox {
		return nil, apierror.Forbidden("DEMO_ACCOUNT_READONLY", "Demo accounts are read-only and cannot revoke shared demo sessions")
	}
	trimmedID := strings.TrimSpace(sessionID)
	if trimmedID == "" {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "sessionId is required")
	}
	metaStore, ok := s.authRepo.(sessionMetadataStore)
	if !ok {
		return nil, apierror.Internal("Session revocation store is not available")
	}
	now := s.now()
	revoked, err := metaStore.RevokeSessionByID(ctx, user.ID, trimmedID, now)
	if err != nil {
		return nil, err
	}
	if revoked == nil {
		return nil, apierror.NotFound("SESSION_NOT_FOUND", "Session not found or already revoked")
	}
	isCurrent := currentToken != "" && revoked.TokenHash == auth.HashSessionToken(currentToken)
	if s.auditSvc != nil {
		if err := s.auditSvc.Record(ctx, AuditRecordInput{
			SchoolID:     user.SchoolID,
			ActorID:      user.ID,
			ActorRole:    user.Role,
			Action:       "auth.revoke_session",
			ResourceType: "user_session",
			ResourceID:   revoked.ID,
			BeforeSnapshot: map[string]any{
				"sessionId":   revoked.ID,
				"deviceType":  auth.NormalizeDeviceType(revoked.DeviceType),
				"browserName": revoked.BrowserName,
				"osName":      revoked.OSName,
				"maskedIp":    auth.MaskClientIP(revoked.ClientIP),
			},
			AfterSnapshot: map[string]any{
				"sessionId": revoked.ID,
				"isCurrent": isCurrent,
				"revokedAt": repository.FormatISO(now),
			},
		}); err != nil {
			return nil, err
		}
	}
	return &RevokeSessionResult{
		SessionID: revoked.ID,
		IsCurrent: isCurrent,
	}, nil
}

func (s *AuthService) RevokeAllUserSessions(ctx context.Context, user *auth.AuthUser, keepCurrent bool, currentToken string) error {
	if user.IsDemo || auth.IsDemoUserID(user.ID) {
		return apierror.Forbidden("DEMO_ACCOUNT_READONLY", "Demo accounts are read-only and cannot revoke shared demo sessions")
	}
	exceptHash := ""
	if keepCurrent && currentToken != "" {
		exceptHash = auth.HashSessionToken(currentToken)
	}
	now := s.now()
	if err := s.authRepo.RevokeUserSessions(ctx, user.ID, exceptHash, now); err != nil {
		return err
	}
	if s.auditSvc != nil {
		if err := s.auditSvc.Record(ctx, AuditRecordInput{
			SchoolID:     user.SchoolID,
			ActorID:      user.ID,
			ActorRole:    user.Role,
			Action:       "auth.revoke_all_sessions",
			ResourceType: "user_account",
			ResourceID:   user.ID,
			BeforeSnapshot: map[string]any{
				"userId": user.ID,
				"role":   user.Role,
			},
			AfterSnapshot: map[string]any{
				"keepCurrent": keepCurrent,
				"revokedAt":   repository.FormatISO(now),
			},
		}); err != nil {
			return err
		}
	}
	return nil
}

// RecordAccountSwitch persists a sanitized security audit entry when switching between saved accounts.
// When fromUser is nil (e.g. expired active cookie while vault holds a valid target account),
// targetUser is used as the fallback actor.
func (s *AuthService) RecordAccountSwitch(ctx context.Context, fromUser, targetUser *auth.AuthUser) error {
	if s == nil || s.auditSvc == nil || targetUser == nil {
		return nil
	}
	actor := fromUser
	if actor == nil || strings.TrimSpace(actor.ID) == "" {
		actor = targetUser
	}
	schoolID := strings.TrimSpace(actor.SchoolID)
	if schoolID == "" {
		schoolID = strings.TrimSpace(targetUser.SchoolID)
	}
	fromUserID := ""
	fromRole := ""
	if fromUser != nil {
		fromUserID = fromUser.ID
		fromRole = fromUser.Role
	}
	return s.auditSvc.Record(ctx, AuditRecordInput{
		SchoolID:     schoolID,
		ActorID:      actor.ID,
		ActorRole:    actor.Role,
		Action:       "auth.switch_account",
		ResourceType: "user_account",
		ResourceID:   targetUser.ID,
		BeforeSnapshot: map[string]any{
			"fromUserId": fromUserID,
			"fromRole":   fromRole,
		},
		AfterSnapshot: map[string]any{
			"fromUserId": fromUserID,
			"fromRole":   fromRole,
			"toUserId":   targetUser.ID,
			"toRole":     targetUser.Role,
			"switchedAt": repository.FormatISO(s.now()),
		},
	})
}

func (s *AuthService) checkAndRecordResetRateLimit(key string) bool {
	if s.resetRateLimiter == nil {
		return true
	}
	allowed, _ := s.resetRateLimiter.Allow(key)
	return allowed
}

func (s *AuthService) RequestPasswordReset(ctx context.Context, rawEmail, clientIP string) (*PasswordResetRequestResult, error) {
	email := strings.ToLower(strings.TrimSpace(rawEmail))
	if email == "" || !emailRegex.MatchString(email) {
		return nil, apierror.BadRequest("INVALID_EMAIL", "Please provide a valid email address")
	}

	emailAllowed := s.checkAndRecordResetRateLimit("email:" + email)
	ipAllowed := true
	if strings.TrimSpace(clientIP) != "" {
		ipAllowed = s.checkAndRecordResetRateLimit("ip:" + strings.TrimSpace(clientIP))
	}
	if !emailAllowed || !ipAllowed {
		return nil, apierror.TooManyRequests("RATE_LIMITED", "Too many password reset requests. Please try again later.")
	}

	target, err := s.authRepo.FindActiveUserByEmail(ctx, email)
	if err != nil {
		return nil, err
	}
	// Anti-enumeration: silently succeed without issuing token for unknown or demo accounts.
	if target == nil || auth.IsDemoUserID(target.ID) {
		return &PasswordResetRequestResult{Issued: false}, nil
	}

	token, err := auth.GenerateSessionToken()
	if err != nil {
		return nil, err
	}
	tokenHash := auth.HashSessionToken(token)
	expiresAt := s.now().Add(passwordResetTTL)
	if err := s.authRepo.CreatePasswordResetToken(ctx, auth.NewID("rst", 12), target.ID, tokenHash, expiresAt); err != nil {
		return nil, err
	}

	if s.auditSvc != nil {
		if err := s.auditSvc.Record(ctx, AuditRecordInput{
			SchoolID:     target.SchoolID,
			ActorID:      target.ID,
			ActorRole:    target.Role,
			Action:       "auth.forgot_password",
			ResourceType: "user_account",
			ResourceID:   target.ID,
			BeforeSnapshot: map[string]any{
				"userId": target.ID,
				"role":   target.Role,
			},
			AfterSnapshot: map[string]any{
				"resetRequested": true,
				"expiresAt":      repository.FormatISO(expiresAt),
			},
			IPAddress: strings.TrimSpace(clientIP),
		}); err != nil {
			return nil, err
		}
	}

	return &PasswordResetRequestResult{
		Issued:          true,
		Token:           token,
		Email:           target.Email,
		DisplayName:     target.DisplayName,
		PreferredLocale: target.PreferredLocale,
		ExpiresAt:       expiresAt,
	}, nil
}

// IssueStudentPasswordResetToken allows a homeroom teacher (for their own class students)
// or a school admin (for students in the same school) to issue a single-use password reset token.
// Previously unused reset tokens for the student are atomically invalidated.
func (s *AuthService) IssueStudentPasswordResetToken(
	ctx context.Context,
	actor *auth.AuthUser,
	rawStudentID string,
	appBaseURL string,
) (*IssuedStudentResetToken, error) {
	if actor == nil || (actor.Role != "teacher" && actor.Role != "admin") {
		return nil, apierror.Forbidden("FORBIDDEN", "Only teachers and school administrators can issue student password reset tokens")
	}

	studentID := strings.TrimSpace(rawStudentID)
	if studentID == "" {
		return nil, apierror.BadRequest("MISSING_STUDENT_ID", "studentId is required")
	}
	if auth.IsDemoUserID(studentID) {
		return nil, apierror.Forbidden("DEMO_ACCOUNT_RESTRICTED", "Demo accounts cannot reset passwords")
	}

	target, err := s.authRepo.FindActiveUserByID(ctx, studentID)
	if err != nil {
		return nil, err
	}
	if target == nil {
		return nil, apierror.NotFound("STUDENT_NOT_FOUND", "Student account not found")
	}
	if target.IsDemo || auth.IsDemoUserID(target.ID) {
		return nil, apierror.Forbidden("DEMO_ACCOUNT_RESTRICTED", "Demo accounts cannot reset passwords")
	}
	if target.Role != "student" {
		return nil, apierror.Forbidden("FORBIDDEN", "Delegated password reset is only allowed for student accounts")
	}
	if actor.SchoolID != "" && target.SchoolID != "" && target.SchoolID != actor.SchoolID {
		return nil, apierror.Forbidden("FORBIDDEN", "You can only reset passwords for students in your school")
	}
	if actor.Role == "teacher" {
		allowed, err := s.classRepo.IsTeacherOfStudent(ctx, actor, target.ID)
		if err != nil {
			return nil, err
		}
		if !allowed {
			return nil, apierror.Forbidden("FORBIDDEN", "You can only issue password reset tokens for students in your classes")
		}
	}

	if !s.checkAndRecordResetRateLimit("admin-reset:student:" + target.ID) {
		return nil, apierror.TooManyRequests("RATE_LIMITED", "Too many password reset tokens issued for this student. Please try again later.")
	}

	token, err := auth.GenerateSessionToken()
	if err != nil {
		return nil, err
	}
	now := s.now()
	expiresAt := now.Add(passwordResetTTL)
	tokenHash := auth.HashSessionToken(token)

	if err := s.authRepo.ReplacePasswordResetToken(ctx, auth.NewID("rst", 12), target.ID, tokenHash, now, expiresAt); err != nil {
		return nil, err
	}

	auditEntry := StudentPasswordResetAuditEntry{
		ActorID:         actor.ID,
		ActorRole:       actor.Role,
		SchoolID:        actor.SchoolID,
		TargetStudentID: target.ID,
		IssuedAt:        now,
		ExpiresAt:       expiresAt,
	}
	slog.Default().LogAttrs(ctx, slog.LevelInfo, "student_password_reset_token_issued",
		slog.String("actor_id", auditEntry.ActorID),
		slog.String("actor_role", auditEntry.ActorRole),
		slog.String("school_id", auditEntry.SchoolID),
		slog.String("target_student_id", auditEntry.TargetStudentID),
		slog.String("issued_at", repository.FormatISO(auditEntry.IssuedAt)),
		slog.String("expires_at", repository.FormatISO(auditEntry.ExpiresAt)),
	)
	if s.auditSvc != nil {
		auditSchoolID := actor.SchoolID
		if auditSchoolID == "" {
			auditSchoolID = target.SchoolID
		}
		if err := s.auditSvc.Record(ctx, AuditRecordInput{
			SchoolID:     auditSchoolID,
			ActorID:      actor.ID,
			ActorRole:    actor.Role,
			Action:       "auth.issue_student_password_reset_token",
			ResourceType: "user_account",
			ResourceID:   target.ID,
			BeforeSnapshot: map[string]any{
				"targetStudentId": target.ID,
				"targetRole":      target.Role,
			},
			AfterSnapshot: map[string]any{
				"targetStudentId":  target.ID,
				"issuedAt":         repository.FormatISO(now),
				"expiresAt":        repository.FormatISO(expiresAt),
				"expiresInMinutes": int(passwordResetTTL / time.Minute),
			},
		}); err != nil {
			return nil, err
		}
	}
	if s.onResetAudit != nil {
		s.onResetAudit(auditEntry)
	}

	return &IssuedStudentResetToken{
		StudentID:        target.ID,
		DisplayName:      target.DisplayName,
		DisplayNameEn:    target.DisplayNameEn,
		Email:            target.Email,
		Token:            token,
		ResetURL:         mail.BuildResetURL(appBaseURL, token),
		IssuedAt:         repository.FormatISO(now),
		ExpiresAt:        repository.FormatISO(expiresAt),
		ExpiresInMinutes: int(passwordResetTTL / time.Minute),
	}, nil
}

func (s *AuthService) ResetPassword(ctx context.Context, rawToken, newPassword string) error {
	token := strings.TrimSpace(rawToken)
	if token == "" {
		return apierror.BadRequest("INVALID_RESET_TOKEN", "Reset token is required")
	}
	if len(newPassword) < 8 {
		return apierror.BadRequest("WEAK_PASSWORD", "Password must be at least 8 characters long")
	}

	tokenHash := auth.HashSessionToken(token)
	if s.resetConfirmRateLimiter != nil {
		if allowed, _ := s.resetConfirmRateLimiter.Allow("reset-password:token:" + tokenHash); !allowed {
			return apierror.TooManyRequests("RATE_LIMITED", "Too many password reset attempts. Please try again later.")
		}
	}
	row, err := s.authRepo.FindPasswordResetToken(ctx, tokenHash)
	if err != nil {
		return err
	}
	if row == nil || row.UsedAt != nil {
		return apierror.BadRequest("INVALID_RESET_TOKEN", "Invalid or already used reset token")
	}
	now := s.now()
	if !row.ExpiresAt.After(now) {
		return apierror.Gone("EXPIRED_RESET_TOKEN", "Password reset token has expired")
	}
	if auth.IsDemoUserID(row.UserID) {
		return apierror.Forbidden("DEMO_ACCOUNT_RESTRICTED", "Demo accounts cannot reset passwords")
	}

	targetUser, _ := s.authRepo.FindActiveUserByID(ctx, row.UserID)

	cred, err := auth.HashPassword(newPassword)
	if err != nil {
		return err
	}
	if err := s.authRepo.CompletePasswordReset(ctx, row.ID, row.UserID, cred, now); err != nil {
		if errors.Is(err, repository.ErrResetTokenAlreadyUsedOrExpired) {
			return apierror.BadRequest("INVALID_RESET_TOKEN", "Invalid, expired, or already used reset token")
		}
		return err
	}

	if s.auditSvc != nil {
		schoolID := ""
		actorRole := ""
		if targetUser != nil {
			schoolID = targetUser.SchoolID
			actorRole = targetUser.Role
		}
		if err := s.auditSvc.Record(ctx, AuditRecordInput{
			SchoolID:     schoolID,
			ActorID:      row.UserID,
			ActorRole:    actorRole,
			Action:       "auth.password_reset",
			ResourceType: "user_account",
			ResourceID:   row.UserID,
			BeforeSnapshot: map[string]any{
				"userId": row.UserID,
			},
			AfterSnapshot: map[string]any{
				"passwordReset":   true,
				"sessionsRevoked": true,
				"resetAt":         repository.FormatISO(now),
			},
		}); err != nil {
			return err
		}
	}
	return nil
}

func (s *AuthService) ChangePassword(ctx context.Context, user *auth.AuthUser, currentPassword, newPassword, currentToken string) error {
	if user.IsDemo || user.IsSandbox || auth.IsDemoUserID(user.ID) {
		return apierror.Forbidden("DEMO_ACCOUNT_RESTRICTED", "Demo accounts cannot change passwords")
	}

	cred, err := s.authRepo.GetUserCredentials(ctx, user.ID)
	if err != nil {
		return err
	}
	if cred != nil && currentPassword == "" {
		return apierror.BadRequest("MISSING_CREDENTIALS", "Current password is required")
	}
	if len(newPassword) < 8 {
		return apierror.BadRequest("WEAK_PASSWORD", "Password must be at least 8 characters long")
	}
	if cred != nil && !auth.VerifyPassword(currentPassword, cred.Hash, cred.Salt, cred.Iterations) {
		return apierror.BadRequest("INVALID_CURRENT_PASSWORD", "Current password is incorrect")
	}

	nextCred, err := auth.HashPassword(newPassword)
	if err != nil {
		return err
	}
	keepHash := ""
	if currentToken != "" {
		keepHash = auth.HashSessionToken(currentToken)
	}
	now := s.now()
	if err := s.authRepo.UpdatePasswordAndRevokeOthers(ctx, user.ID, nextCred, keepHash, now); err != nil {
		return err
	}
	if s.auditSvc != nil {
		if err := s.auditSvc.Record(ctx, AuditRecordInput{
			SchoolID:     user.SchoolID,
			ActorID:      user.ID,
			ActorRole:    user.Role,
			Action:       "auth.password_change",
			ResourceType: "user_account",
			ResourceID:   user.ID,
			BeforeSnapshot: map[string]any{
				"userId":           user.ID,
				"role":             user.Role,
				"hadLocalPassword": cred != nil,
			},
			AfterSnapshot: map[string]any{
				"passwordChanged":      true,
				"initialPasswordSet":   cred == nil,
				"otherSessionsRevoked": true,
				"changedAt":            repository.FormatISO(now),
			},
		}); err != nil {
			return err
		}
	}
	return nil
}

// -------------------- Parent-Student Link Codes & Children --------------------

func (s *AuthService) CreateParentLinkCode(ctx context.Context, actor *auth.AuthUser, requestedStudentID string, maxUses ...int) (*repository.ParentLinkCodeInfo, error) {
	var targetStudentID string
	switch actor.Role {
	case "student":
		if requestedStudentID != "" && requestedStudentID != actor.ID {
			return nil, apierror.Forbidden("FORBIDDEN", "Students can only generate parent link codes for themselves")
		}
		targetStudentID = actor.ID
	case "teacher", "admin":
		if strings.TrimSpace(requestedStudentID) == "" {
			return nil, apierror.BadRequest("MISSING_STUDENT_ID", "studentId is required")
		}
		allowed, err := s.classRepo.IsTeacherOfStudent(ctx, actor, requestedStudentID)
		if err != nil {
			return nil, err
		}
		if !allowed {
			return nil, apierror.Forbidden("FORBIDDEN", "You can only generate parent link codes for students in your classes")
		}
		targetStudentID = requestedStudentID
	default:
		return nil, apierror.Forbidden("FORBIDDEN", "Parents cannot generate link codes")
	}

	limit := 1
	if len(maxUses) > 0 && maxUses[0] > 0 {
		limit = min(maxUses[0], 4)
	}

	code, err := auth.GenerateShareCode("LNK", 6)
	if err != nil {
		return nil, err
	}
	created, err := s.authRepo.CreateParentLinkCode(ctx, auth.NewID("plc", 10), targetStudentID, code, actor.ID, limit, s.now().Add(parentLinkTTL))
	if err != nil {
		return nil, err
	}
	if s.auditSvc != nil && actor != nil && created != nil {
		if err := s.auditSvc.Record(ctx, AuditRecordInput{
			SchoolID:     actor.SchoolID,
			ActorID:      actor.ID,
			ActorRole:    actor.Role,
			Action:       "parent_link.create_code",
			ResourceType: "parent_link_code",
			ResourceID:   created.ID,
			AfterSnapshot: map[string]any{
				"studentUserId": targetStudentID,
				"maxUses":       created.MaxUses,
				"expiresAt":     created.ExpiresAt,
			},
		}); err != nil {
			return nil, err
		}
	}
	return created, nil
}

// materializePendingClassPreInvites backfills historical pending class_student_pre_invites rows
// into unclaimed placeholder student accounts + class_enrollments so BatchGenerateClassParentLinks
// never silently skips legacy email-only pre-invited students.
func (s *AuthService) materializePendingClassPreInvites(
	ctx context.Context,
	actor *auth.AuthUser,
	classID string,
) error {
	mat, ok := s.classRepo.(classPreInviteMaterializer)
	if !ok {
		return nil
	}
	pending, err := mat.ListClassPreInvites(ctx, classID)
	if err != nil {
		return err
	}
	if len(pending) == 0 {
		return nil
	}

	type pendingRow struct {
		email       string
		displayName string
	}
	seen := make(map[string]struct{}, len(pending))
	rows := make([]pendingRow, 0, len(pending))
	emails := make([]string, 0, len(pending))
	for _, p := range pending {
		em := strings.ToLower(strings.TrimSpace(p.Email))
		if em == "" {
			continue
		}
		if _, dup := seen[em]; dup {
			continue
		}
		seen[em] = struct{}{}
		emails = append(emails, em)
		rows = append(rows, pendingRow{
			email:       em,
			displayName: strings.TrimSpace(p.DisplayName),
		})
	}
	if len(rows) == 0 {
		return nil
	}

	matchedStudents, err := mat.FindSchoolStudentsByEmails(ctx, actor.SchoolID, emails)
	if err != nil {
		return err
	}
	byEmail := make(map[string]repository.MatchedStudentRow, len(matchedStudents))
	for _, m := range matchedStudents {
		byEmail[strings.ToLower(strings.TrimSpace(m.Email))] = m
	}

	toEnrollIDs := make([]string, 0)
	redeemedByEmail := make(map[string]string, len(rows))
	unregistered := make([]pendingRow, 0)
	unregisteredEmails := make([]string, 0)
	for _, r := range rows {
		if matched, ok := byEmail[r.email]; ok {
			toEnrollIDs = append(toEnrollIDs, matched.ID)
			redeemedByEmail[r.email] = matched.ID
			continue
		}
		unregistered = append(unregistered, r)
		unregisteredEmails = append(unregisteredEmails, r.email)
	}

	unclaimedToCreate := make([]repository.UnclaimedStudentImportRow, 0, len(unregistered))
	if len(unregistered) > 0 {
		existingGlobal, err := mat.FindExistingEmails(ctx, unregisteredEmails)
		if err != nil {
			return err
		}
		now := s.now()
		for _, r := range unregistered {
			if _, conflict := existingGlobal[r.email]; conflict {
				continue
			}
			displayName := r.displayName
			if displayName == "" {
				if at := strings.Index(r.email, "@"); at > 0 {
					displayName = r.email[:at]
				} else {
					displayName = r.email
				}
			}
			userID := auth.NewID("usr_student", 8)
			claimCode, err := auth.GenerateStudentClaimCode()
			if err != nil {
				return err
			}
			claimCodeHash := auth.HashStudentClaimCode(claimCode)
			var claimCodeCiphertext string
			if s.claimCipher != nil {
				ct, encErr := s.claimCipher.Encrypt(claimCode)
				if encErr != nil {
					return encErr
				}
				claimCodeCiphertext = ct
			}
			unclaimedToCreate = append(unclaimedToCreate, repository.UnclaimedStudentImportRow{
				UserID:               userID,
				ProfileID:            auth.NewID("prf", 10),
				EnrollmentID:         auth.NewID("enr", 10),
				Email:                r.email,
				DisplayName:          displayName,
				DisplayNameEn:        displayName,
				ClaimCodeID:          auth.NewID("scc", 10),
				ClaimCodeHash:        claimCodeHash,
				ClaimCodeCiphertext:  claimCodeCiphertext,
				ClaimCodeExpiresAt:   now.Add(studentClaimCodeTTL),
				ClaimCodeMaxAttempts: studentClaimCodeMaxAttempts,
				ClaimCodeCreatedBy:   actor.ID,
			})
			redeemedByEmail[r.email] = userID
		}
	}

	if len(unclaimedToCreate) > 0 {
		if s.seatGuard != nil {
			if err := s.seatGuard.WithSchoolSeatLockTx(ctx, actor.SchoolID, len(unclaimedToCreate), func(tx pgx.Tx) error {
				if tx != nil {
					return mat.CreateUnclaimedStudentsAndEnrollTx(ctx, tx, actor.SchoolID, classID, unclaimedToCreate)
				}
				return mat.CreateUnclaimedStudentsAndEnroll(ctx, actor.SchoolID, classID, unclaimedToCreate)
			}); err != nil {
				return err
			}
		} else if err := mat.CreateUnclaimedStudentsAndEnroll(ctx, actor.SchoolID, classID, unclaimedToCreate); err != nil {
			return err
		}
	}

	if len(toEnrollIDs) > 0 {
		if err := mat.BatchEnrollStudents(ctx, classID, toEnrollIDs); err != nil {
			return err
		}
	}

	if len(redeemedByEmail) > 0 {
		if err := mat.MarkClassPreInvitesRedeemed(ctx, classID, redeemedByEmail); err != nil {
			return err
		}
	}

	return nil
}

func (s *AuthService) BatchGenerateClassParentLinks(
	ctx context.Context,
	actor *auth.AuthUser,
	classID string,
	maxUses int,
) (*BatchParentLinksResult, error) {
	if actor == nil || (actor.Role != "teacher" && actor.Role != "admin") {
		return nil, apierror.Forbidden("FORBIDDEN", "Only teachers and school administrators can batch generate parent link codes")
	}
	rosterStore, ok := s.classRepo.(classRosterLookupStore)
	if !ok {
		return nil, apierror.Internal("Class roster lookup unavailable")
	}
	allowed, err := rosterStore.IsTeacherOfClass(ctx, actor, classID)
	if err != nil {
		return nil, err
	}
	if !allowed {
		return nil, apierror.Forbidden("FORBIDDEN", "You do not manage this class")
	}
	if maxUses < 1 {
		maxUses = 1
	}
	if maxUses > 4 {
		maxUses = 4
	}

	cls, err := rosterStore.GetClassSummaryByID(ctx, classID)
	if err != nil {
		return nil, err
	}
	if cls == nil {
		return nil, apierror.NotFound("CLASS_NOT_FOUND", "Class not found")
	}

	if err := s.materializePendingClassPreInvites(ctx, actor, classID); err != nil {
		return nil, err
	}

	students, err := rosterStore.ListClassStudents(ctx, classID)
	if err != nil {
		return nil, err
	}

	now := s.now()
	expiresAt := now.Add(parentLinkTTL)
	items := make([]BatchParentLinkItem, 0, len(students))
	createdCount := 0
	reusedCount := 0

	if len(students) > 0 {
		studentIDs := make([]string, 0, len(students))
		for _, stu := range students {
			studentIDs = append(studentIDs, stu.StudentID)
		}

		reusableByStudent, err := s.authRepo.FindReusableParentLinkCodesByStudents(ctx, studentIDs, maxUses, now)
		if err != nil {
			return nil, err
		}

		missingStudentIDs := make([]string, 0, len(students))
		queuedMissing := make(map[string]struct{}, len(students))
		for _, stu := range students {
			if existing := reusableByStudent[stu.StudentID]; existing != nil {
				continue
			}
			if _, ok := queuedMissing[stu.StudentID]; !ok {
				queuedMissing[stu.StudentID] = struct{}{}
				missingStudentIDs = append(missingStudentIDs, stu.StudentID)
			}
		}

		createdByStudent := make(map[string]*repository.ParentLinkCodeInfo, len(missingStudentIDs))
		if len(missingStudentIDs) > 0 {
			const maxUniqueCollisionRetries = 2
			var createdRows []repository.ParentLinkCodeInfo
			for attempt := 0; attempt <= maxUniqueCollisionRetries; attempt++ {
				toCreate := make([]repository.ParentLinkCodeCreateItem, 0, len(missingStudentIDs))
				usedCodes := make(map[string]struct{}, len(missingStudentIDs))
				for _, sid := range missingStudentIDs {
					var code string
					for {
						c, genErr := auth.GenerateShareCode("LNK", 6)
						if genErr != nil {
							return nil, genErr
						}
						if _, dup := usedCodes[c]; !dup {
							usedCodes[c] = struct{}{}
							code = c
							break
						}
					}
					toCreate = append(toCreate, repository.ParentLinkCodeCreateItem{
						ID:            auth.NewID("plc", 10),
						StudentUserID: sid,
						Code:          code,
					})
				}

				createdRows, err = s.authRepo.BatchCreateParentLinkCodes(ctx, toCreate, actor.ID, maxUses, expiresAt)
				if err == nil {
					break
				}
				if isPgUniqueViolation(err) && attempt < maxUniqueCollisionRetries {
					continue
				}
				return nil, err
			}
			for i := range createdRows {
				row := createdRows[i]
				createdByStudent[row.StudentUserID] = &row
			}
		}

		for _, stu := range students {
			if existing := reusableByStudent[stu.StudentID]; existing != nil {
				reusedCount++
				items = append(items, BatchParentLinkItem{
					StudentID:     stu.StudentID,
					DisplayName:   stu.DisplayName,
					DisplayNameEn: stu.DisplayNameEn,
					AccountStatus: stu.Status,
					Code:          existing.Code,
					MaxUses:       existing.MaxUses,
					UseCount:      existing.UseCount,
					RemainingUses: existing.RemainingUses,
					ExpiresAt:     existing.ExpiresAt,
					Reused:        true,
				})
				continue
			}

			created := createdByStudent[stu.StudentID]
			if created == nil {
				return nil, apierror.Internal("Failed to create parent link code for student")
			}
			createdCount++
			items = append(items, BatchParentLinkItem{
				StudentID:     stu.StudentID,
				DisplayName:   stu.DisplayName,
				DisplayNameEn: stu.DisplayNameEn,
				AccountStatus: stu.Status,
				Code:          created.Code,
				MaxUses:       created.MaxUses,
				UseCount:      created.UseCount,
				RemainingUses: created.RemainingUses,
				ExpiresAt:     created.ExpiresAt,
				Reused:        false,
			})
		}
	}

	if s.auditSvc != nil && actor != nil {
		if err := s.auditSvc.Record(ctx, AuditRecordInput{
			SchoolID:     actor.SchoolID,
			ActorID:      actor.ID,
			ActorRole:    actor.Role,
			Action:       "parent_link.batch_generate",
			ResourceType: "class_parent_links",
			ResourceID:   cls.ID,
			AfterSnapshot: map[string]any{
				"classId":      cls.ID,
				"className":    cls.ClassName,
				"maxUses":      maxUses,
				"totalCount":   len(items),
				"createdCount": createdCount,
				"reusedCount":  reusedCount,
			},
		}); err != nil {
			return nil, err
		}
	}

	return &BatchParentLinksResult{
		ClassID:     cls.ID,
		ClassName:   cls.ClassName,
		ClassNameEn: cls.ClassNameEn,
		MaxUses:     maxUses,
		Items:       items,
	}, nil
}

func isPgUniqueViolation(err error) bool {
	pgErr, ok := errors.AsType[*pgconn.PgError](err)
	return ok && pgErr.Code == "23505"
}

func (s *AuthService) ListParentLinkCodes(ctx context.Context, actor *auth.AuthUser, requestedStudentID string) ([]repository.ParentLinkCodeInfo, error) {
	var targetStudentID string
	switch actor.Role {
	case "student":
		if requestedStudentID != "" && requestedStudentID != actor.ID {
			return nil, apierror.Forbidden("FORBIDDEN", "Cannot view another student's link codes")
		}
		targetStudentID = actor.ID
	case "teacher", "admin":
		if strings.TrimSpace(requestedStudentID) == "" {
			return nil, apierror.BadRequest("MISSING_STUDENT_ID", "studentId is required")
		}
		allowed, err := s.classRepo.IsTeacherOfStudent(ctx, actor, requestedStudentID)
		if err != nil {
			return nil, err
		}
		if !allowed {
			return nil, apierror.Forbidden("FORBIDDEN", "Not authorized for this student")
		}
		targetStudentID = requestedStudentID
	default:
		return nil, apierror.Forbidden("FORBIDDEN", "Not authorized")
	}

	return s.authRepo.ListActiveParentLinkCodes(ctx, targetStudentID, s.now())
}

func (s *AuthService) RedeemParentLinkCode(ctx context.Context, parent *auth.AuthUser, rawCode, relationship string) (*repository.LinkedChildSummary, error) {
	code := strings.ToUpper(strings.TrimSpace(rawCode))
	if code == "" {
		return nil, apierror.BadRequest("INVALID_CODE", "Parent link code is required")
	}
	if parent == nil || strings.TrimSpace(parent.SchoolID) == "" {
		return nil, apierror.New(http.StatusNotFound, "INVALID_LINK_CODE", "Link code is invalid, used, or expired")
	}
	validRel := "guardian"
	if relationship == "mother" || relationship == "father" || relationship == "guardian" {
		validRel = relationship
	}

	rec, err := s.authRepo.FindParentLinkCodeByCode(ctx, code)
	if err != nil {
		return nil, err
	}
	now := s.now()
	if rec == nil || strings.TrimSpace(rec.StudentSchoolID) == "" || rec.StudentSchoolID != parent.SchoolID || !rec.ExpiresAt.After(now) {
		return nil, apierror.New(http.StatusNotFound, "INVALID_LINK_CODE", "Link code is invalid, used, or expired")
	}

	alreadyLinked, err := s.authRepo.IsParentLinkedToStudent(ctx, parent.ID, rec.StudentUserID)
	if err != nil {
		return nil, err
	}
	if !alreadyLinked && (rec.IsUsed || rec.UseCount >= rec.MaxUses) {
		if rec.MaxUses > 1 {
			return nil, apierror.BadRequest("LINK_CODE_LIMIT_REACHED", "Parent link code usage limit has been reached")
		}
		return nil, apierror.New(http.StatusNotFound, "INVALID_LINK_CODE", "Link code is invalid, used, or expired")
	}

	if err := s.authRepo.RedeemParentLinkCode(ctx, auth.NewID("psl", 10), rec.ID, parent.ID, rec.StudentUserID, validRel, now); err != nil {
		if errors.Is(err, repository.ErrParentLinkCrossSchool) {
			return nil, apierror.New(http.StatusNotFound, "INVALID_LINK_CODE", "Link code is invalid, used, or expired")
		}
		if errors.Is(err, repository.ErrParentLinkCodeLimitReached) {
			return nil, apierror.BadRequest("LINK_CODE_LIMIT_REACHED", "Parent link code usage limit has been reached")
		}
		if errors.Is(err, repository.ErrParentLinkCodeAlreadyUsedOrExpired) {
			return nil, apierror.New(http.StatusNotFound, "INVALID_LINK_CODE", "Link code is invalid, used, or expired")
		}
		return nil, err
	}

	if s.auditSvc != nil {
		if err := s.auditSvc.Record(ctx, AuditRecordInput{
			SchoolID:     parent.SchoolID,
			ActorID:      parent.ID,
			ActorRole:    parent.Role,
			Action:       "parent_link.bind",
			ResourceType: "parent_student_link",
			ResourceID:   parent.ID + ":" + rec.StudentUserID,
			BeforeSnapshot: map[string]any{
				"parentUserId":  parent.ID,
				"studentUserId": rec.StudentUserID,
				"linked":        false,
			},
			AfterSnapshot: map[string]any{
				"parentUserId":  parent.ID,
				"studentUserId": rec.StudentUserID,
				"relationship":  validRel,
				"linked":        true,
				"linkedAt":      repository.FormatISO(now),
			},
		}); err != nil {
			return nil, err
		}
	}

	children, err := s.authRepo.ListLinkedChildren(ctx, parent.ID)
	if err != nil {
		return nil, err
	}
	for i := range children {
		if children[i].StudentID == rec.StudentUserID {
			return &children[i], nil
		}
	}
	return nil, apierror.NotFound("STUDENT_NOT_FOUND", "Linked student not found")
}

func (s *AuthService) ListLinkedChildren(ctx context.Context, parent *auth.AuthUser) ([]repository.LinkedChildSummary, error) {
	return s.authRepo.ListLinkedChildren(ctx, parent.ID)
}

func (s *AuthService) UpdateParentChildRelationship(ctx context.Context, parent *auth.AuthUser, studentID, relationship string) error {
	if parent.Role != "parent" {
		return apierror.Forbidden("FORBIDDEN", "Only parents can update child relationships")
	}
	if relationship != "mother" && relationship != "father" && relationship != "guardian" {
		return apierror.BadRequest("VALIDATION_ERROR", "Relationship must be mother, father, or guardian")
	}
	linked, err := s.authRepo.IsParentLinkedToStudent(ctx, parent.ID, studentID)
	if err != nil {
		return err
	}
	if !linked {
		return apierror.Forbidden("FORBIDDEN", "You are not linked to this student")
	}
	prevRel := ""
	if children, listErr := s.authRepo.ListLinkedChildren(ctx, parent.ID); listErr == nil {
		for _, ch := range children {
			if ch.StudentID == studentID {
				prevRel = ch.Relationship
				break
			}
		}
	}
	if err := s.authRepo.UpdateParentChildRelationship(ctx, parent.ID, studentID, relationship); err != nil {
		return err
	}
	if s.auditSvc != nil {
		if err := s.auditSvc.Record(ctx, AuditRecordInput{
			SchoolID:     parent.SchoolID,
			ActorID:      parent.ID,
			ActorRole:    parent.Role,
			Action:       "parent_link.update_relationship",
			ResourceType: "parent_student_link",
			ResourceID:   parent.ID + ":" + studentID,
			BeforeSnapshot: map[string]any{
				"parentUserId":  parent.ID,
				"studentUserId": studentID,
				"relationship":  prevRel,
				"linked":        true,
			},
			AfterSnapshot: map[string]any{
				"parentUserId":  parent.ID,
				"studentUserId": studentID,
				"relationship":  relationship,
				"linked":        true,
			},
		}); err != nil {
			return err
		}
	}
	return nil
}

func (s *AuthService) UnlinkParentChild(ctx context.Context, parent *auth.AuthUser, studentID string) error {
	if parent.Role != "parent" {
		return apierror.Forbidden("FORBIDDEN", "Only parents can unlink a child")
	}
	linked, err := s.authRepo.IsParentLinkedToStudent(ctx, parent.ID, studentID)
	if err != nil {
		return err
	}
	if !linked {
		return apierror.Forbidden("FORBIDDEN", "You are not linked to this student")
	}
	prevRel := ""
	if children, listErr := s.authRepo.ListLinkedChildren(ctx, parent.ID); listErr == nil {
		for _, ch := range children {
			if ch.StudentID == studentID {
				prevRel = ch.Relationship
				break
			}
		}
	}
	if err := s.authRepo.UnlinkParentChild(ctx, parent.ID, studentID); err != nil {
		return err
	}
	if s.auditSvc != nil {
		if err := s.auditSvc.Record(ctx, AuditRecordInput{
			SchoolID:     parent.SchoolID,
			ActorID:      parent.ID,
			ActorRole:    parent.Role,
			Action:       "parent_link.unlink",
			ResourceType: "parent_student_link",
			ResourceID:   parent.ID + ":" + studentID,
			BeforeSnapshot: map[string]any{
				"parentUserId":  parent.ID,
				"studentUserId": studentID,
				"relationship":  prevRel,
				"linked":        true,
			},
			AfterSnapshot: map[string]any{
				"parentUserId":  parent.ID,
				"studentUserId": studentID,
				"linked":        false,
			},
		}); err != nil {
			return err
		}
	}
	return nil
}
