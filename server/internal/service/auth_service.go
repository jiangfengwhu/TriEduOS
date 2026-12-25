package service

import (
	"context"
	"net/http"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

const (
	sessionTTL             = 7 * 24 * time.Hour
	parentLinkTTL          = 7 * 24 * time.Hour
	passwordResetTTL       = 30 * time.Minute
	resetRateWindow        = 15 * time.Minute
	resetRateMaxRequests   = 5
)

var (
	emailRegex = regexp.MustCompile(`^[^\s@]+@[^\s@]+\.[^\s@]+$`)
	phoneRegex = regexp.MustCompile(`^[+\d][\d\s\-()]{5,24}$`)
)

// AuthService implements authentication, session lifecycle, profile management,
// password reset/change, and parent-child link management.
type AuthService struct {
	authRepo  *repository.AuthRepository
	classRepo *repository.ClassRepository

	mu              sync.Mutex
	resetRateLimits map[string][]time.Time
	now             func() time.Time
}

func NewAuthService(authRepo *repository.AuthRepository, classRepo *repository.ClassRepository) *AuthService {
	return &AuthService{
		authRepo:        authRepo,
		classRepo:       classRepo,
		resetRateLimits: make(map[string][]time.Time),
		now:             func() time.Time { return time.Now().UTC() },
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
	Email    string `json:"email"`
	Password string `json:"password"`
}

type UpdateProfileInput struct {
	DisplayName   *string                 `json:"displayName"`
	DisplayNameEn *string                 `json:"displayNameEn"`
	Phone         apierror.OptionalString `json:"phone"`
	AvatarKey     apierror.OptionalString `json:"avatarKey"`
}

type UserSessionSummary struct {
	ID        string `json:"id"`
	CreatedAt string `json:"createdAt"`
	ExpiresAt string `json:"expiresAt"`
	IsCurrent bool   `json:"isCurrent"`
}

type ActiveSessionsResponse struct {
	Sessions []UserSessionSummary `json:"sessions"`
	IsDemo   bool                 `json:"isDemo"`
}

type PasswordResetRequestResult struct {
	Issued      bool
	Token       string
	Email       string
	DisplayName string
}

func (s *AuthService) createSession(ctx context.Context, userID string) (string, error) {
	token, err := auth.GenerateSessionToken()
	if err != nil {
		return "", err
	}
	tokenHash := auth.HashSessionToken(token)
	id := auth.NewID("ses", 12)
	expiresAt := s.now().Add(sessionTTL)
	if err := s.authRepo.CreateSession(ctx, id, userID, tokenHash, expiresAt); err != nil {
		return "", err
	}
	return token, nil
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
	if len(input.Password) < 8 {
		return nil, "", apierror.BadRequest("WEAK_PASSWORD", "Password must be at least 8 characters long")
	}
	if displayName == "" {
		return nil, "", apierror.BadRequest("INVALID_NAME", "Display name is required")
	}
	if input.Role != "teacher" && input.Role != "student" && input.Role != "parent" {
		return nil, "", apierror.BadRequest("INVALID_ROLE", "Role must be teacher, student, or parent")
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

	if err := s.authRepo.CreateUserWithCredentials(ctx, user, profileID, cred); err != nil {
		return nil, "", err
	}

	token, err := s.createSession(ctx, user.ID)
	if err != nil {
		return nil, "", err
	}
	return &user, token, nil
}

func (s *AuthService) Login(ctx context.Context, input LoginInput) (*auth.AuthUser, string, error) {
	email := strings.ToLower(strings.TrimSpace(input.Email))
	if email == "" || input.Password == "" {
		return nil, "", apierror.BadRequest("MISSING_CREDENTIALS", "Email and password are required")
	}

	rec, err := s.authRepo.FindUserWithCredentialsByEmail(ctx, email)
	if err != nil {
		return nil, "", err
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
		sessions = append(sessions, UserSessionSummary{
			ID:        r.ID,
			CreatedAt: repository.FormatISO(r.CreatedAt),
			ExpiresAt: repository.FormatISO(r.ExpiresAt),
			IsCurrent: currentHash != "" && r.TokenHash == currentHash,
		})
	}
	return &ActiveSessionsResponse{
		Sessions: sessions,
		IsDemo:   user.IsDemo || auth.IsDemoUserID(user.ID),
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
	return s.authRepo.RevokeUserSessions(ctx, user.ID, exceptHash, s.now())
}

func (s *AuthService) checkAndRecordResetRateLimit(key string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()

	now := s.now()
	cutoff := now.Add(-resetRateWindow)
	prev := s.resetRateLimits[key]
	recent := prev[:0]
	for _, ts := range prev {
		if ts.After(cutoff) {
			recent = append(recent, ts)
		}
	}
	if len(recent) >= resetRateMaxRequests {
		s.resetRateLimits[key] = recent
		return false
	}
	recent = append(recent, now)
	s.resetRateLimits[key] = recent
	return true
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

	return &PasswordResetRequestResult{
		Issued:      true,
		Token:       token,
		Email:       target.Email,
		DisplayName: target.DisplayName,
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

	cred, err := auth.HashPassword(newPassword)
	if err != nil {
		return err
	}
	return s.authRepo.CompletePasswordReset(ctx, row.ID, row.UserID, cred, now)
}

func (s *AuthService) ChangePassword(ctx context.Context, user *auth.AuthUser, currentPassword, newPassword, currentToken string) error {
	if user.IsDemo || auth.IsDemoUserID(user.ID) {
		return apierror.Forbidden("DEMO_ACCOUNT_RESTRICTED", "Demo accounts cannot change passwords")
	}
	if currentPassword == "" {
		return apierror.BadRequest("MISSING_CREDENTIALS", "Current password is required")
	}
	if len(newPassword) < 8 {
		return apierror.BadRequest("WEAK_PASSWORD", "Password must be at least 8 characters long")
	}

	cred, err := s.authRepo.GetUserCredentials(ctx, user.ID)
	if err != nil {
		return err
	}
	if cred == nil || !auth.VerifyPassword(currentPassword, cred.Hash, cred.Salt, cred.Iterations) {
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
	return s.authRepo.UpdatePasswordAndRevokeOthers(ctx, user.ID, nextCred, keepHash, s.now())
}

// -------------------- Parent-Student Link Codes & Children --------------------

func (s *AuthService) CreateParentLinkCode(ctx context.Context, actor *auth.AuthUser, requestedStudentID string) (*repository.ParentLinkCodeInfo, error) {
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

	code, err := auth.GenerateShareCode("LNK", 6)
	if err != nil {
		return nil, err
	}
	return s.authRepo.CreateParentLinkCode(ctx, auth.NewID("plc", 10), targetStudentID, code, actor.ID, s.now().Add(parentLinkTTL))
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
	validRel := "guardian"
	if relationship == "mother" || relationship == "father" || relationship == "guardian" {
		validRel = relationship
	}

	rec, err := s.authRepo.FindParentLinkCodeByCode(ctx, code)
	if err != nil {
		return nil, err
	}
	now := s.now()
	if rec == nil || rec.IsUsed || !rec.ExpiresAt.After(now) {
		return nil, apierror.New(http.StatusNotFound, "INVALID_LINK_CODE", "Link code is invalid, used, or expired")
	}

	if err := s.authRepo.RedeemParentLinkCode(ctx, auth.NewID("psl", 10), rec.ID, parent.ID, rec.StudentUserID, validRel, now); err != nil {
		return nil, err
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
	return s.authRepo.UpdateParentChildRelationship(ctx, parent.ID, studentID, relationship)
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
	return s.authRepo.UnlinkParentChild(ctx, parent.ID, studentID)
}
