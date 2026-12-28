package service

import (
	"context"
	"errors"
	"strings"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/oauth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

// OAuthIdentityStore abstracts persistence for user_identities and credential/session lookups.
type OAuthIdentityStore interface {
	FindUserIdentity(ctx context.Context, provider, providerSubject string) (*repository.UserIdentityRow, error)
	ListUserIdentities(ctx context.Context, userID string) ([]repository.UserIdentityRow, error)
	CreateUserIdentity(ctx context.Context, row repository.UserIdentityRow) error
	DeleteUserIdentity(ctx context.Context, userID, provider string) (bool, error)
	HasPasswordCredential(ctx context.Context, userID string) (bool, error)
	DeleteUserCredentials(ctx context.Context, userID string) (bool, error)
	RevokeUserSessions(ctx context.Context, userID, exceptTokenHash string, now time.Time) error
	FindActiveUserByID(ctx context.Context, userID string) (*auth.AuthUser, error)
	FindActiveUserByEmail(ctx context.Context, lowerEmail string) (*auth.AuthUser, error)
}

// OAuthSessionIssuer issues a stateful PostgreSQL session with device metadata.
type OAuthSessionIssuer interface {
	IssueSessionForUser(ctx context.Context, userID string) (string, error)
}

type UserIdentitySummary struct {
	ID            string `json:"id"`
	Provider      string `json:"provider"`
	Email         string `json:"email,omitempty"`
	EmailVerified bool   `json:"emailVerified"`
	DisplayName   string `json:"displayName,omitempty"`
	CreatedAt     string `json:"createdAt"`
}

type UserIdentitiesResponse struct {
	Identities       []UserIdentitySummary      `json:"identities"`
	EnabledProviders []oauth.PublicProviderInfo `json:"enabledProviders"`
	HasLocalPassword bool                       `json:"hasLocalPassword"`
	IsDemo           bool                       `json:"isDemo"`
}

type OAuthStartResult struct {
	Provider           string `json:"provider"`
	AuthURL            string `json:"authUrl"`
	State              string `json:"-"`
	BindingToken       string `json:"-"`
	StateMaxAgeSeconds int    `json:"-"`
}

type OAuthCallbackResult struct {
	Mode       string         `json:"mode"`
	Provider   string         `json:"provider"`
	User       *auth.AuthUser `json:"user,omitempty"`
	Token      string         `json:"token,omitempty"`
	Bound      bool           `json:"bound,omitempty"`
	AutoLinked bool           `json:"autoLinked,omitempty"`
	ReturnTo   string         `json:"returnTo"`
}

// OAuthService orchestrates OIDC/OAuth2 SSO login, account binding, and unbinding guardrails.
type OAuthService struct {
	registry      *oauth.Registry
	stateStore    *oauth.StateStore
	identityStore OAuthIdentityStore
	sessionIssuer OAuthSessionIssuer
	auditSvc      *AuditService
	now           func() time.Time
}

func NewOAuthService(
	registry *oauth.Registry,
	stateStore *oauth.StateStore,
	identityStore OAuthIdentityStore,
	sessionIssuer OAuthSessionIssuer,
) *OAuthService {
	if stateStore == nil {
		stateStore = oauth.NewStateStore(0)
	}
	return &OAuthService{
		registry:      registry,
		stateStore:    stateStore,
		identityStore: identityStore,
		sessionIssuer: sessionIssuer,
		now:           func() time.Time { return time.Now().UTC() },
	}
}

func (s *OAuthService) SetAuditService(auditSvc *AuditService) {
	if s != nil {
		s.auditSvc = auditSvc
	}
}

func (s *OAuthService) ListEnabledProviders() []oauth.PublicProviderInfo {
	if s == nil || s.registry == nil {
		return []oauth.PublicProviderInfo{}
	}
	return s.registry.ListEnabled()
}

func (s *OAuthService) StartAuth(
	_ context.Context,
	providerID, mode string,
	user *auth.AuthUser,
	returnTo string,
) (*OAuthStartResult, error) {
	if s == nil || s.registry == nil {
		return nil, apierror.NotFound("OAUTH_PROVIDER_DISABLED", "未配置任何第三方免登提供商")
	}
	p, ok := s.registry.Get(providerID)
	if !ok {
		return nil, apierror.NotFound("OAUTH_PROVIDER_DISABLED", "该第三方免登提供商未启用或未配置")
	}

	bindUserID := ""
	normalizedMode := oauth.ModeLogin
	if strings.EqualFold(strings.TrimSpace(mode), oauth.ModeBind) {
		if user == nil {
			return nil, apierror.Unauthorized("UNAUTHORIZED", "请先登录后再绑定第三方账号")
		}
		if user.IsDemo || auth.IsDemoUserID(user.ID) || user.IsSandbox {
			return nil, apierror.Forbidden("DEMO_ACCOUNT_READONLY", "演示账号或沙盒账号为只读模式，禁止绑定第三方账号")
		}
		normalizedMode = oauth.ModeBind
		bindUserID = user.ID
	}

	issued, err := s.stateStore.Issue(p.ID(), normalizedMode, bindUserID, returnTo)
	if err != nil {
		return nil, apierror.Internal("无法生成安全的第三方授权状态")
	}
	redirectURL := p.RedirectURL(s.registry.CallbackBaseURL())
	authURL := p.BuildAuthURL(issued.Entry.State, issued.Entry.Nonce, issued.CodeChallenge, redirectURL)

	return &OAuthStartResult{
		Provider:           p.ID(),
		AuthURL:            authURL,
		State:              issued.Entry.State,
		BindingToken:       issued.BindingToken,
		StateMaxAgeSeconds: issued.MaxAgeSeconds,
	}, nil
}

func (s *OAuthService) HandleCallback(
	ctx context.Context,
	providerID, code, state, bindingToken string,
	currentUser *auth.AuthUser,
) (*OAuthCallbackResult, error) {
	if s == nil || s.registry == nil || s.identityStore == nil {
		return nil, apierror.NotFound("OAUTH_PROVIDER_DISABLED", "未配置第三方免登服务")
	}
	p, ok := s.registry.Get(providerID)
	if !ok {
		return nil, apierror.NotFound("OAUTH_PROVIDER_DISABLED", "该第三方免登提供商未启用或未配置")
	}
	if strings.TrimSpace(code) == "" {
		return nil, apierror.BadRequest("OAUTH_CODE_MISSING", "授权回调缺少授权码，请重新发起登录")
	}

	entry, err := s.stateStore.Consume(state, p.ID(), bindingToken)
	if err != nil {
		return nil, apierror.BadRequest("OAUTH_STATE_INVALID", "登录状态已失效或已被使用，请重新发起第三方登录")
	}

	if entry.Mode == oauth.ModeBind {
		if err := validateBindActor(entry, currentUser); err != nil {
			return nil, err
		}
	}

	redirectURL := p.RedirectURL(s.registry.CallbackBaseURL())
	extIdent, err := p.ExchangeAndFetchIdentity(ctx, strings.TrimSpace(code), entry.CodeVerifier, entry.Nonce, redirectURL)
	if err != nil {
		if errors.Is(err, oauth.ErrNonceMismatch) {
			return nil, apierror.Unauthorized("OAUTH_NONCE_MISMATCH", "身份令牌安全校验失败，请重新发起登录")
		}
		return nil, apierror.Unauthorized("OAUTH_EXCHANGE_FAILED", "第三方授权校验失败，请稍后重试")
	}

	now := s.now()

	if entry.Mode == oauth.ModeBind {
		return s.completeBindFlow(ctx, entry, currentUser, extIdent, now)
	}
	return s.completeLoginFlow(ctx, entry, extIdent, now)
}

func validateBindActor(entry *oauth.StateEntry, currentUser *auth.AuthUser) error {
	if entry == nil || strings.TrimSpace(entry.BindUserID) == "" || currentUser == nil || strings.TrimSpace(currentUser.ID) == "" {
		return apierror.Unauthorized("OAUTH_BIND_SESSION_REQUIRED", "当前登录状态已失效，请重新登录后再发起第三方账号绑定")
	}
	if currentUser.ID != entry.BindUserID {
		return apierror.Forbidden("OAUTH_BIND_USER_MISMATCH", "当前登录账号与发起绑定的账号不一致，请确认账号后重新发起绑定")
	}
	if currentUser.IsDemo || auth.IsDemoUserID(currentUser.ID) || currentUser.IsSandbox {
		return apierror.Forbidden("DEMO_ACCOUNT_READONLY", "演示账号或沙盒账号为只读模式，禁止绑定第三方账号")
	}
	return nil
}

func (s *OAuthService) completeBindFlow(
	ctx context.Context,
	entry *oauth.StateEntry,
	currentUser *auth.AuthUser,
	extIdent *oauth.ExternalIdentity,
	now time.Time,
) (*OAuthCallbackResult, error) {
	if err := validateBindActor(entry, currentUser); err != nil {
		return nil, err
	}
	user, err := s.identityStore.FindActiveUserByID(ctx, entry.BindUserID)
	if err != nil {
		return nil, err
	}
	if user == nil {
		return nil, apierror.Unauthorized("UNAUTHORIZED", "当前账号不存在或已被停用")
	}
	if user.IsDemo || auth.IsDemoUserID(user.ID) || user.IsSandbox {
		return nil, apierror.Forbidden("DEMO_ACCOUNT_READONLY", "演示账号或沙盒账号为只读模式，禁止绑定第三方账号")
	}

	existing, err := s.identityStore.FindUserIdentity(ctx, extIdent.Provider, extIdent.Subject)
	if err != nil {
		return nil, err
	}
	if existing != nil {
		if existing.UserID != user.ID {
			return nil, apierror.Conflict("OAUTH_IDENTITY_ALREADY_BOUND", "该第三方账号已绑定其他用户，请先解绑或使用对应账号登录")
		}
		return &OAuthCallbackResult{
			Mode:     oauth.ModeBind,
			Provider: extIdent.Provider,
			User:     user,
			Bound:    true,
			ReturnTo: entry.ReturnTo,
		}, nil
	}

	// Ensure user doesn't bind duplicate provider entry
	userIdents, err := s.identityStore.ListUserIdentities(ctx, user.ID)
	if err != nil {
		return nil, err
	}
	for _, item := range userIdents {
		if item.Provider == extIdent.Provider {
			return nil, apierror.Conflict("OAUTH_PROVIDER_ALREADY_BOUND", "您已绑定该类型的第三方账号，如需更换请先解绑")
		}
	}

	row := repository.UserIdentityRow{
		ID:              auth.NewID("uid", 12),
		UserID:          user.ID,
		Provider:        extIdent.Provider,
		ProviderSubject: extIdent.Subject,
		Email:           extIdent.Email,
		EmailVerified:   extIdent.EmailVerified,
		DisplayName:     extIdent.DisplayName,
		CreatedAt:       now,
		UpdatedAt:       now,
	}
	if err := s.identityStore.CreateUserIdentity(ctx, row); err != nil {
		return nil, err
	}
	if s.auditSvc != nil {
		if err := s.auditSvc.Record(ctx, AuditRecordInput{
			SchoolID:     user.SchoolID,
			ActorID:      user.ID,
			ActorRole:    user.Role,
			Action:       "auth.oauth_bind",
			ResourceType: "user_identity",
			ResourceID:   row.ID,
			AfterSnapshot: map[string]any{
				"provider":      extIdent.Provider,
				"emailVerified": extIdent.EmailVerified,
				"boundAt":       repository.FormatISO(now),
			},
		}); err != nil {
			return nil, err
		}
	}

	return &OAuthCallbackResult{
		Mode:     oauth.ModeBind,
		Provider: extIdent.Provider,
		User:     user,
		Bound:    true,
		ReturnTo: entry.ReturnTo,
	}, nil
}

func (s *OAuthService) completeLoginFlow(
	ctx context.Context,
	entry *oauth.StateEntry,
	extIdent *oauth.ExternalIdentity,
	now time.Time,
) (*OAuthCallbackResult, error) {
	existing, err := s.identityStore.FindUserIdentity(ctx, extIdent.Provider, extIdent.Subject)
	if err != nil {
		return nil, err
	}

	var targetUser *auth.AuthUser
	autoLinked := false
	sessionsRevoked := false
	localPasswordInvalidated := false

	if existing != nil {
		targetUser, err = s.identityStore.FindActiveUserByID(ctx, existing.UserID)
		if err != nil {
			return nil, err
		}
		if targetUser == nil {
			return nil, apierror.Forbidden("ACCOUNT_INACTIVE", "关联的站内账号已停用或不存在，请联系学校管理员")
		}
	} else {
		// Security guardrail: ONLY auto-link when provider explicitly asserts email_verified == true.
		if extIdent.EmailVerified && strings.TrimSpace(extIdent.Email) != "" {
			candidate, findErr := s.identityStore.FindActiveUserByEmail(ctx, strings.ToLower(strings.TrimSpace(extIdent.Email)))
			if findErr != nil {
				return nil, findErr
			}
			if candidate != nil && !candidate.IsDemo && !auth.IsDemoUserID(candidate.ID) && !candidate.IsSandbox {
				row := repository.UserIdentityRow{
					ID:              auth.NewID("uid", 12),
					UserID:          candidate.ID,
					Provider:        extIdent.Provider,
					ProviderSubject: extIdent.Subject,
					Email:           extIdent.Email,
					EmailVerified:   true,
					DisplayName:     extIdent.DisplayName,
					CreatedAt:       now,
					UpdatedAt:       now,
				}
				if err := s.identityStore.CreateUserIdentity(ctx, row); err != nil {
					return nil, err
				}
				// Revoke all existing sessions and invalidate any unverified local password before issuing the new session.
				if err := s.identityStore.RevokeUserSessions(ctx, candidate.ID, "", now); err != nil {
					return nil, err
				}
				sessionsRevoked = true
				passwordCleared, err := s.identityStore.DeleteUserCredentials(ctx, candidate.ID)
				if err != nil {
					return nil, err
				}
				localPasswordInvalidated = passwordCleared
				targetUser = candidate
				autoLinked = true
			}
		}
	}

	if targetUser == nil {
		return nil, apierror.NotFound(
			"OAUTH_ACCOUNT_NOT_LINKED",
			"未找到已绑定的站内账号。请先使用账号密码或学号登录，并在「账号安全与设备」中手动绑定该第三方账号。",
		)
	}
	if s.sessionIssuer == nil {
		return nil, apierror.Internal("会话签发服务未初始化")
	}

	token, err := s.sessionIssuer.IssueSessionForUser(ctx, targetUser.ID)
	if err != nil {
		return nil, err
	}

	if s.auditSvc != nil {
		action := "auth.oauth_login"
		afterSnapshot := map[string]any{
			"provider":   extIdent.Provider,
			"autoLinked": autoLinked,
			"loginAt":    repository.FormatISO(now),
		}
		if autoLinked {
			action = "auth.oauth_auto_link_login"
			afterSnapshot["priorLoginsRevoked"] = sessionsRevoked
			afterSnapshot["localAuthCleared"] = localPasswordInvalidated
		}
		if err := s.auditSvc.Record(ctx, AuditRecordInput{
			SchoolID:      targetUser.SchoolID,
			ActorID:       targetUser.ID,
			ActorRole:     targetUser.Role,
			Action:        action,
			ResourceType:  "user_account",
			ResourceID:    targetUser.ID,
			AfterSnapshot: afterSnapshot,
		}); err != nil {
			return nil, err
		}
	}

	return &OAuthCallbackResult{
		Mode:       oauth.ModeLogin,
		Provider:   extIdent.Provider,
		User:       targetUser,
		Token:      token,
		AutoLinked: autoLinked,
		ReturnTo:   entry.ReturnTo,
	}, nil
}

func (s *OAuthService) ListUserIdentities(ctx context.Context, user *auth.AuthUser) (*UserIdentitiesResponse, error) {
	if s == nil || s.identityStore == nil || user == nil {
		return &UserIdentitiesResponse{
			Identities:       []UserIdentitySummary{},
			EnabledProviders: s.ListEnabledProviders(),
		}, nil
	}
	rows, err := s.identityStore.ListUserIdentities(ctx, user.ID)
	if err != nil {
		return nil, err
	}
	hasPassword, err := s.identityStore.HasPasswordCredential(ctx, user.ID)
	if err != nil {
		return nil, err
	}
	items := make([]UserIdentitySummary, 0, len(rows))
	for _, r := range rows {
		items = append(items, UserIdentitySummary{
			ID:            r.ID,
			Provider:      r.Provider,
			Email:         r.Email,
			EmailVerified: r.EmailVerified,
			DisplayName:   r.DisplayName,
			CreatedAt:     repository.FormatISO(r.CreatedAt),
		})
	}
	return &UserIdentitiesResponse{
		Identities:       items,
		EnabledProviders: s.ListEnabledProviders(),
		HasLocalPassword: hasPassword,
		IsDemo:           user.IsDemo || auth.IsDemoUserID(user.ID) || user.IsSandbox,
	}, nil
}

func (s *OAuthService) UnbindIdentity(ctx context.Context, user *auth.AuthUser, providerID string) error {
	if user == nil {
		return apierror.Unauthorized("UNAUTHORIZED", "请先登录")
	}
	if user.IsDemo || auth.IsDemoUserID(user.ID) || user.IsSandbox {
		return apierror.Forbidden("DEMO_ACCOUNT_READONLY", "演示账号为只读模式，禁止解绑第三方账号")
	}
	normalizedProvider := strings.ToLower(strings.TrimSpace(providerID))
	if normalizedProvider == "" {
		return apierror.BadRequest("VALIDATION_ERROR", "缺少第三方提供商标识")
	}

	rows, err := s.identityStore.ListUserIdentities(ctx, user.ID)
	if err != nil {
		return err
	}
	found := false
	for _, r := range rows {
		if r.Provider == normalizedProvider {
			found = true
			break
		}
	}
	if !found {
		return apierror.NotFound("OAUTH_IDENTITY_NOT_FOUND", "当前账号未绑定该第三方登录方式")
	}

	// Anti-lockout guardrail: prevent unbinding the last third-party login method if no local password is set.
	if len(rows) <= 1 {
		hasPassword, err := s.identityStore.HasPasswordCredential(ctx, user.ID)
		if err != nil {
			return err
		}
		if !hasPassword {
			return apierror.Conflict(
				"CANNOT_UNBIND_LAST_LOGIN_METHOD",
				"请先设置本地登录密码，再解绑最后一个第三方登录方式，以免账号被锁死。",
			)
		}
	}

	deleted, err := s.identityStore.DeleteUserIdentity(ctx, user.ID, normalizedProvider)
	if err != nil {
		return err
	}
	if !deleted {
		return apierror.NotFound("OAUTH_IDENTITY_NOT_FOUND", "当前账号未绑定该第三方登录方式")
	}

	if s.auditSvc != nil {
		if err := s.auditSvc.Record(ctx, AuditRecordInput{
			SchoolID:     user.SchoolID,
			ActorID:      user.ID,
			ActorRole:    user.Role,
			Action:       "auth.oauth_unbind",
			ResourceType: "user_identity",
			ResourceID:   user.ID + ":" + normalizedProvider,
			AfterSnapshot: map[string]any{
				"provider":  normalizedProvider,
				"unboundAt": repository.FormatISO(s.now()),
			},
		}); err != nil {
			return err
		}
	}
	return nil
}
