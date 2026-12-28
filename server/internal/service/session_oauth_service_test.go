package service

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
	"github.com/jiangfengwhu/TriEduOS/server/internal/oauth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

type memoryAuditStore struct {
	mu      sync.Mutex
	records []repository.SecurityAuditLogInput
}

func (m *memoryAuditStore) Insert(_ context.Context, row repository.SecurityAuditLogInput) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.records = append(m.records, row)
	return nil
}

func (m *memoryAuditStore) InsertTx(ctx context.Context, _ pgx.Tx, row repository.SecurityAuditLogInput) error {
	return m.Insert(ctx, row)
}

func (m *memoryAuditStore) List(_ context.Context, _ repository.SecurityAuditLogFilter) ([]repository.SecurityAuditLog, int64, error) {
	return nil, 0, nil
}

func (m *memoryAuditStore) actions() []string {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := make([]string, 0, len(m.records))
	for _, r := range m.records {
		out = append(out, r.Action)
	}
	return out
}

type wave65AuthStore struct {
	*fakeAuthStore
	mu          sync.Mutex
	sessions    map[string]wave65Session
	identities  []repository.UserIdentityRow
	hasPassword map[string]bool
	creds       map[string]*auth.PasswordHashResult
	usersByID   map[string]*auth.AuthUser
	usersByMail map[string]*auth.AuthUser
}

type wave65Session struct {
	userID    string
	row       repository.SessionRow
	revokedAt *time.Time
}

func newWave65AuthStore() *wave65AuthStore {
	return &wave65AuthStore{
		fakeAuthStore: &fakeAuthStore{},
		sessions:      make(map[string]wave65Session),
		hasPassword:   make(map[string]bool),
		creds:         make(map[string]*auth.PasswordHashResult),
		usersByID:     make(map[string]*auth.AuthUser),
		usersByMail:   make(map[string]*auth.AuthUser),
	}
}

func (s *wave65AuthStore) addUser(u *auth.AuthUser, hasPwd bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.usersByID[u.ID] = u
	if u.Email != "" {
		s.usersByMail[u.Email] = u
	}
	s.hasPassword[u.ID] = hasPwd
}

func (s *wave65AuthStore) CreateSessionWithMeta(_ context.Context, id, userID, tokenHash string, expiresAt time.Time, meta auth.SessionMetadata, now time.Time) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	ts := now.UTC()
	s.sessions[id] = wave65Session{
		userID: userID,
		row: repository.SessionRow{
			ID:               id,
			TokenHash:        tokenHash,
			DeviceType:       meta.DeviceType,
			BrowserName:      meta.BrowserName,
			OSName:           meta.OSName,
			ClientIP:         meta.ClientIP,
			UserAgentSummary: meta.UserAgentSummary,
			LastActiveAt:     &ts,
			CreatedAt:        ts,
			ExpiresAt:        expiresAt.UTC(),
		},
	}
	return nil
}

func (s *wave65AuthStore) ListActiveSessions(_ context.Context, userID string, now time.Time) ([]repository.SessionRow, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	var out []repository.SessionRow
	for _, ses := range s.sessions {
		if ses.userID == userID && ses.revokedAt == nil && ses.row.ExpiresAt.After(now) {
			out = append(out, ses.row)
		}
	}
	return out, nil
}

func (s *wave65AuthStore) RevokeSessionByID(_ context.Context, userID, sessionID string, now time.Time) (*repository.SessionRow, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	ses, ok := s.sessions[sessionID]
	if !ok || ses.userID != userID || ses.revokedAt != nil {
		return nil, nil
	}
	ts := now.UTC()
	ses.revokedAt = &ts
	s.sessions[sessionID] = ses
	cp := ses.row
	return &cp, nil
}

func (s *wave65AuthStore) FindActiveUserByID(_ context.Context, userID string) (*auth.AuthUser, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.usersByID[userID], nil
}

func (s *wave65AuthStore) FindActiveUserByEmail(_ context.Context, lowerEmail string) (*auth.AuthUser, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.usersByMail[lowerEmail], nil
}

func (s *wave65AuthStore) FindUserIdentity(_ context.Context, provider, providerSubject string) (*repository.UserIdentityRow, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, item := range s.identities {
		if item.Provider == provider && item.ProviderSubject == providerSubject {
			cp := item
			return &cp, nil
		}
	}
	return nil, nil
}

func (s *wave65AuthStore) ListUserIdentities(_ context.Context, userID string) ([]repository.UserIdentityRow, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	var out []repository.UserIdentityRow
	for _, item := range s.identities {
		if item.UserID == userID {
			out = append(out, item)
		}
	}
	return out, nil
}

func (s *wave65AuthStore) CreateUserIdentity(_ context.Context, row repository.UserIdentityRow) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.identities = append(s.identities, row)
	return nil
}

func (s *wave65AuthStore) DeleteUserIdentity(_ context.Context, userID, provider string) (bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for i, item := range s.identities {
		if item.UserID == userID && item.Provider == provider {
			s.identities = append(s.identities[:i], s.identities[i+1:]...)
			return true, nil
		}
	}
	return false, nil
}

func (s *wave65AuthStore) HasPasswordCredential(_ context.Context, userID string) (bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.creds[userID] != nil {
		return true, nil
	}
	return s.hasPassword[userID], nil
}

func (s *wave65AuthStore) DeleteUserCredentials(_ context.Context, userID string) (bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	had := s.creds[userID] != nil || s.hasPassword[userID]
	delete(s.creds, userID)
	s.hasPassword[userID] = false
	return had, nil
}

func (s *wave65AuthStore) RevokeUserSessions(_ context.Context, userID, exceptTokenHash string, now time.Time) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	ts := now.UTC()
	for id, ses := range s.sessions {
		if ses.userID == userID && ses.revokedAt == nil && (exceptTokenHash == "" || ses.row.TokenHash != exceptTokenHash) {
			ses.revokedAt = &ts
			s.sessions[id] = ses
		}
	}
	return nil
}

func (s *wave65AuthStore) GetUserCredentials(_ context.Context, userID string) (*auth.PasswordHashResult, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	cred := s.creds[userID]
	if cred == nil {
		return nil, nil
	}
	cp := *cred
	return &cp, nil
}

func (s *wave65AuthStore) UpdatePasswordAndRevokeOthers(
	_ context.Context,
	userID string,
	cred auth.PasswordHashResult,
	keepTokenHash string,
	now time.Time,
) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	cp := cred
	s.creds[userID] = &cp
	s.hasPassword[userID] = true
	ts := now.UTC()
	for id, ses := range s.sessions {
		if ses.userID == userID && ses.revokedAt == nil && (keepTokenHash == "" || ses.row.TokenHash != keepTokenHash) {
			ses.revokedAt = &ts
			s.sessions[id] = ses
		}
	}
	return nil
}

func TestSessionMetadataAndSingleDeviceRevocation(t *testing.T) {
	store := newWave65AuthStore()
	auditStore := &memoryAuditStore{}
	auditSvc := NewAuditService(auditStore)

	teacher := &auth.AuthUser{
		ID: "usr_real_teacher", SchoolID: "sch_01", Email: "t@school.edu",
		DisplayName: "李老师", Role: "teacher",
	}
	otherTeacher := &auth.AuthUser{
		ID: "usr_other_teacher", SchoolID: "sch_01", Email: "o@school.edu",
		DisplayName: "王老师", Role: "teacher",
	}
	demoTeacher := &auth.AuthUser{
		ID: "usr_teacher_01", SchoolID: "sch_triedu_01", Email: "teacher@trieduos.local",
		DisplayName: "演示教师", Role: "teacher", IsDemo: true,
	}
	store.addUser(teacher, true)
	store.addUser(otherTeacher, true)
	store.addUser(demoTeacher, true)

	authSvc := NewAuthServiceWithStores(store, nil)
	authSvc.SetAuditService(auditSvc)

	// 1. Issue two sessions with distinct device metadata + 1 legacy session with empty metadata
	ctxPC := WithAuditRequestMeta(context.Background(), AuditRequestMeta{
		IPAddress: "192.168.10.25",
		UserAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0",
	})
	pcToken, err := authSvc.IssueSessionForUser(ctxPC, teacher.ID)
	if err != nil {
		t.Fatalf("IssueSessionForUser PC failed: %v", err)
	}

	ctxPhone := WithAuditRequestMeta(context.Background(), AuditRequestMeta{
		IPAddress: "10.0.5.88",
		UserAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1",
	})
	phoneToken, err := authSvc.IssueSessionForUser(ctxPhone, teacher.ID)
	if err != nil {
		t.Fatalf("IssueSessionForUser Phone failed: %v", err)
	}

	// Legacy session without metadata
	store.sessions["ses_legacy_001"] = wave65Session{
		userID: teacher.ID,
		row: repository.SessionRow{
			ID:        "ses_legacy_001",
			TokenHash: "legacy_hash",
			CreatedAt: time.Now().UTC().Add(-2 * time.Hour),
			ExpiresAt: time.Now().UTC().Add(24 * time.Hour),
		},
	}

	listRes, err := authSvc.ListActiveSessions(context.Background(), teacher, phoneToken)
	if err != nil {
		t.Fatalf("ListActiveSessions failed: %v", err)
	}
	if len(listRes.Sessions) != 3 {
		t.Fatalf("expected 3 active sessions, got %d", len(listRes.Sessions))
	}

	var pcSessionID, phoneSessionID string
	var legacyFound bool
	for _, s := range listRes.Sessions {
		switch s.ID {
		case "ses_legacy_001":
			legacyFound = true
			if s.DeviceLabel != "未知设备" || s.DeviceType != auth.DeviceTypeUnknown {
				t.Fatalf("expected legacy session graceful fallback, got label=%q type=%q", s.DeviceLabel, s.DeviceType)
			}
		default:
			if s.IsCurrent {
				phoneSessionID = s.ID
				if s.DeviceType != auth.DeviceTypeMobile || s.DeviceLabel != "Safari · iOS" || s.MaskedIP != "10.0.*.*" {
					t.Fatalf("unexpected phone session metadata: %+v", s)
				}
			} else if s.BrowserName == "Edge" {
				pcSessionID = s.ID
				if s.DeviceType != auth.DeviceTypeDesktop || s.DeviceLabel != "Edge · Windows" || s.MaskedIP != "192.168.*.*" {
					t.Fatalf("unexpected PC session metadata: %+v", s)
				}
			}
		}
	}
	if !legacyFound || pcSessionID == "" || phoneSessionID == "" {
		t.Fatalf("missing expected sessions: legacy=%v pc=%q phone=%q", legacyFound, pcSessionID, phoneSessionID)
	}
	_ = pcToken

	// 2. Cross-account revocation MUST fail with 404 SESSION_NOT_FOUND
	_, err = authSvc.RevokeSessionByID(context.Background(), otherTeacher, pcSessionID, "")
	if appErr, ok := errors.AsType[*apierror.AppError](err); !ok || appErr.Code != "SESSION_NOT_FOUND" {
		t.Fatalf("expected SESSION_NOT_FOUND for cross-account revoke, got %v", err)
	}

	// 3. Demo account revocation MUST fail with 403 DEMO_ACCOUNT_READONLY
	_, err = authSvc.RevokeSessionByID(context.Background(), demoTeacher, pcSessionID, "")
	if appErr, ok := errors.AsType[*apierror.AppError](err); !ok || appErr.Code != "DEMO_ACCOUNT_READONLY" {
		t.Fatalf("expected DEMO_ACCOUNT_READONLY for demo account, got %v", err)
	}

	// 4. Revoking non-current classroom PC session succeeds and writes security_audit_logs
	revRes, err := authSvc.RevokeSessionByID(context.Background(), teacher, pcSessionID, phoneToken)
	if err != nil {
		t.Fatalf("RevokeSessionByID(PC) failed: %v", err)
	}
	if revRes.IsCurrent || revRes.SessionID != pcSessionID {
		t.Fatalf("unexpected revoke result: %+v", revRes)
	}
	actions := auditStore.actions()
	if len(actions) != 1 || actions[0] != "auth.revoke_session" {
		t.Fatalf("expected auth.revoke_session audit log, got %v", actions)
	}

	// 5. Revoking current session returns IsCurrent=true
	curRev, err := authSvc.RevokeSessionByID(context.Background(), teacher, phoneSessionID, phoneToken)
	if err != nil {
		t.Fatalf("RevokeSessionByID(current) failed: %v", err)
	}
	if !curRev.IsCurrent {
		t.Fatalf("expected IsCurrent=true when revoking current session")
	}
}

func makeMockIDToken(claims map[string]any) string {
	h := base64.RawURLEncoding.EncodeToString([]byte(`{"alg":"RS256"}`))
	b, _ := json.Marshal(claims)
	return h + "." + base64.RawURLEncoding.EncodeToString(b) + ".sig"
}

func TestOAuthService_VerifiedAutoLink_UnverifiedReject_AndAntiLockout(t *testing.T) {
	store := newWave65AuthStore()
	auditStore := &memoryAuditStore{}
	auditSvc := NewAuditService(auditStore)

	teacher := &auth.AuthUser{
		ID: "usr_t_oauth", SchoolID: "sch_01", Email: "verified@school.edu",
		DisplayName: "陈老师", Role: "teacher",
	}
	ssoOnlyUser := &auth.AuthUser{
		ID: "usr_sso_only", SchoolID: "sch_01", Email: "ssoonly@school.edu",
		DisplayName: "纯免登用户", Role: "parent",
	}
	demoUser := &auth.AuthUser{
		ID: "usr_teacher_01", SchoolID: "sch_triedu_01", Email: "teacher@trieduos.local",
		DisplayName: "演示教师", Role: "teacher", IsDemo: true,
	}
	store.addUser(teacher, true)
	store.addUser(ssoOnlyUser, false)
	store.addUser(demoUser, true)

	var currentEmailVerified bool
	var currentSub string
	var currentEmail string
	var currentNonce string

	mockIdP := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/token":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"access_token": "mock-access",
				"id_token": makeMockIDToken(map[string]any{
					"sub":            currentSub,
					"email":          currentEmail,
					"email_verified": currentEmailVerified,
					"name":           "Mock User",
					"nonce":          currentNonce,
				}),
			})
		case "/userinfo":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"sub":            currentSub,
				"email":          currentEmail,
				"email_verified": currentEmailVerified,
				"name":           "Mock User",
			})
		default:
			http.NotFound(w, r)
		}
	}))
	defer mockIdP.Close()

	reg := oauth.NewRegistry(config.OAuthConfig{
		CallbackBaseURL: "https://eduos.example.com",
		Google: config.OAuthProviderConfig{
			ClientID:     "g-id",
			ClientSecret: "g-sec",
			AuthURL:      mockIdP.URL + "/auth",
			TokenURL:     mockIdP.URL + "/token",
			UserInfoURL:  mockIdP.URL + "/userinfo",
		},
	}, mockIdP.Client())

	stateStore := oauth.NewStateStore(5 * time.Minute)
	authSvc := NewAuthServiceWithStores(store, nil)
	authSvc.SetAuditService(auditSvc)
	oauthSvc := NewOAuthService(reg, stateStore, store, authSvc)
	oauthSvc.SetAuditService(auditSvc)

	// 1. Unverified email MUST NOT auto-link to existing account (anti-account-takeover guardrail)
	start1, err := oauthSvc.StartAuth(context.Background(), "google", oauth.ModeLogin, nil, "/")
	if err != nil {
		t.Fatalf("StartAuth failed: %v", err)
	}
	// Extract nonce from authURL query
	currentSub = "sub-attacker"
	currentEmail = "verified@school.edu"
	currentEmailVerified = false
	currentNonce = extractQueryParam(t, start1.AuthURL, "nonce")

	_, err = oauthSvc.HandleCallback(context.Background(), "google", "code-unverified", start1.State, start1.BindingToken, nil)
	if appErr, ok := errors.AsType[*apierror.AppError](err); !ok || appErr.Code != "OAUTH_ACCOUNT_NOT_LINKED" {
		t.Fatalf("expected OAUTH_ACCOUNT_NOT_LINKED for unverified email, got %v", err)
	}

	// 2. Replaying consumed state MUST fail with OAUTH_STATE_INVALID
	_, err = oauthSvc.HandleCallback(context.Background(), "google", "code-replay", start1.State, start1.BindingToken, nil)
	if appErr, ok := errors.AsType[*apierror.AppError](err); !ok || appErr.Code != "OAUTH_STATE_INVALID" {
		t.Fatalf("expected OAUTH_STATE_INVALID on state replay, got %v", err)
	}

	// 3. Verified email auto-links, revokes prior sessions, invalidates unverified local password, and issues new stateful session
	priorToken, err := authSvc.IssueSessionForUser(context.Background(), teacher.ID)
	if err != nil {
		t.Fatalf("IssueSessionForUser prior failed: %v", err)
	}
	start2, err := oauthSvc.StartAuth(context.Background(), "google", oauth.ModeLogin, nil, "/overview")
	if err != nil {
		t.Fatalf("StartAuth 2 failed: %v", err)
	}
	currentSub = "sub-verified-teacher"
	currentEmail = "verified@school.edu"
	currentEmailVerified = true
	currentNonce = extractQueryParam(t, start2.AuthURL, "nonce")

	cbCtx := WithAuditRequestMeta(context.Background(), AuditRequestMeta{
		IPAddress: "203.0.113.42",
		UserAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/131.0.0.0 Safari/537.36",
	})
	cbRes, err := oauthSvc.HandleCallback(cbCtx, "google", "code-verified", start2.State, start2.BindingToken, nil)
	if err != nil {
		t.Fatalf("HandleCallback verified failed: %v", err)
	}
	if cbRes.User == nil || cbRes.User.ID != teacher.ID || cbRes.Token == "" || !cbRes.AutoLinked {
		t.Fatalf("unexpected callback result: %+v", cbRes)
	}

	// Verify prior session was revoked and only the newly issued OAuth session remains active
	sessRes, _ := authSvc.ListActiveSessions(context.Background(), teacher, cbRes.Token)
	if len(sessRes.Sessions) != 1 || sessRes.Sessions[0].DeviceLabel != "Chrome · macOS" || !sessRes.Sessions[0].IsCurrent {
		t.Fatalf("expected only new OAuth session to remain active (prior token=%q revoked), got %+v", priorToken, sessRes.Sessions)
	}
	// Verify unverified local password was invalidated upon auto-link
	hasPwd, _ := store.HasPasswordCredential(context.Background(), teacher.ID)
	if hasPwd {
		t.Fatalf("expected auto-link to invalidate unverified local password credential")
	}
	// Verify audit log recorded auto-link cleanup flags
	auditStore.mu.Lock()
	if len(auditStore.records) == 0 {
		auditStore.mu.Unlock()
		t.Fatalf("expected audit record for auto-link login")
	}
	lastAudit := auditStore.records[len(auditStore.records)-1]
	auditStore.mu.Unlock()
	if lastAudit.Action != "auth.oauth_auto_link_login" ||
		lastAudit.AfterSnapshot["provider"] != "google" ||
		lastAudit.AfterSnapshot["priorLoginsRevoked"] != true ||
		lastAudit.AfterSnapshot["localAuthCleared"] != true {
		t.Fatalf("unexpected auto-link audit snapshot: action=%q snapshot=%+v", lastAudit.Action, lastAudit.AfterSnapshot)
	}

	// 4. Demo account cannot bind or unbind
	_, err = oauthSvc.StartAuth(context.Background(), "google", oauth.ModeBind, demoUser, "/")
	if appErr, ok := errors.AsType[*apierror.AppError](err); !ok || appErr.Code != "DEMO_ACCOUNT_READONLY" {
		t.Fatalf("expected DEMO_ACCOUNT_READONLY on demo bind, got %v", err)
	}
	err = oauthSvc.UnbindIdentity(context.Background(), demoUser, "google")
	if appErr, ok := errors.AsType[*apierror.AppError](err); !ok || appErr.Code != "DEMO_ACCOUNT_READONLY" {
		t.Fatalf("expected DEMO_ACCOUNT_READONLY on demo unbind, got %v", err)
	}

	// 5. Anti-lockout guardrail: SSO-only user with NO local password CANNOT unbind their last identity
	_ = store.CreateUserIdentity(context.Background(), repository.UserIdentityRow{
		ID: "uid_sso_1", UserID: ssoOnlyUser.ID, Provider: "google", ProviderSubject: "sub-sso-only",
		Email: ssoOnlyUser.Email, EmailVerified: true, DisplayName: ssoOnlyUser.DisplayName,
	})
	err = oauthSvc.UnbindIdentity(context.Background(), ssoOnlyUser, "google")
	if appErr, ok := errors.AsType[*apierror.AppError](err); !ok || appErr.Code != "CANNOT_UNBIND_LAST_LOGIN_METHOD" {
		t.Fatalf("expected CANNOT_UNBIND_LAST_LOGIN_METHOD, got %v", err)
	}

	// 6. After auto-link invalidated local password, teacher cannot unbind until setting a new local password
	err = oauthSvc.UnbindIdentity(context.Background(), teacher, "google")
	if appErr, ok := errors.AsType[*apierror.AppError](err); !ok || appErr.Code != "CANNOT_UNBIND_LAST_LOGIN_METHOD" {
		t.Fatalf("expected CANNOT_UNBIND_LAST_LOGIN_METHOD after auto-link password invalidation, got %v", err)
	}
	if err := authSvc.ChangePassword(context.Background(), teacher, "", "NewVerifiedPass!2026", cbRes.Token); err != nil {
		t.Fatalf("expected teacher to set new local password after auto-link, got %v", err)
	}
	if err := oauthSvc.UnbindIdentity(context.Background(), teacher, "google"); err != nil {
		t.Fatalf("expected teacher with newly set local password to unbind google, got %v", err)
	}
}

func TestOAuthService_CSRFBindingAndBindActorVerification(t *testing.T) {
	store := newWave65AuthStore()
	userA := &auth.AuthUser{
		ID: "usr_bind_a", SchoolID: "sch_01", Email: "a@school.edu",
		DisplayName: "用户A", Role: "student",
	}
	userB := &auth.AuthUser{
		ID: "usr_bind_b", SchoolID: "sch_01", Email: "b@school.edu",
		DisplayName: "用户B", Role: "student",
	}
	store.addUser(userA, true)
	store.addUser(userB, true)

	var currentNonce string
	exchangeCalls := 0
	mockIdP := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/token":
			exchangeCalls++
			_ = json.NewEncoder(w).Encode(map[string]any{
				"access_token": "mock-access",
				"id_token": makeMockIDToken(map[string]any{
					"sub":            "sub-bind-target",
					"email":          "a@school.edu",
					"email_verified": true,
					"name":           "用户A",
					"nonce":          currentNonce,
				}),
			})
		case "/userinfo":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"sub":            "sub-bind-target",
				"email":          "a@school.edu",
				"email_verified": true,
				"name":           "用户A",
			})
		default:
			http.NotFound(w, r)
		}
	}))
	defer mockIdP.Close()

	reg := oauth.NewRegistry(config.OAuthConfig{
		CallbackBaseURL: "https://eduos.example.com",
		Google: config.OAuthProviderConfig{
			ClientID:     "g-id",
			ClientSecret: "g-sec",
			AuthURL:      mockIdP.URL + "/auth",
			TokenURL:     mockIdP.URL + "/token",
			UserInfoURL:  mockIdP.URL + "/userinfo",
		},
	}, mockIdP.Client())

	authSvc := NewAuthServiceWithStores(store, nil)
	oauthSvc := NewOAuthService(reg, oauth.NewStateStore(5*time.Minute), store, authSvc)

	// 1. Missing or wrong binding token MUST fail before IdP token exchange
	startLogin, err := oauthSvc.StartAuth(context.Background(), "google", oauth.ModeLogin, nil, "/")
	if err != nil {
		t.Fatalf("StartAuth login failed: %v", err)
	}
	_, err = oauthSvc.HandleCallback(context.Background(), "google", "code-1", startLogin.State, "", nil)
	if appErr, ok := errors.AsType[*apierror.AppError](err); !ok || appErr.Code != "OAUTH_STATE_INVALID" {
		t.Fatalf("expected OAUTH_STATE_INVALID on missing binding token, got %v", err)
	}
	if exchangeCalls != 0 {
		t.Fatalf("expected IdP token exchange not to be called on CSRF mismatch, got %d calls", exchangeCalls)
	}

	// 2. Bind callback without authenticated user MUST fail and NOT create user_identities
	startBind1, err := oauthSvc.StartAuth(context.Background(), "google", oauth.ModeBind, userA, "/settings")
	if err != nil {
		t.Fatalf("StartAuth bind1 failed: %v", err)
	}
	currentNonce = extractQueryParam(t, startBind1.AuthURL, "nonce")
	_, err = oauthSvc.HandleCallback(context.Background(), "google", "code-2", startBind1.State, startBind1.BindingToken, nil)
	if appErr, ok := errors.AsType[*apierror.AppError](err); !ok || appErr.Code != "OAUTH_BIND_SESSION_REQUIRED" {
		t.Fatalf("expected OAUTH_BIND_SESSION_REQUIRED when unauthenticated, got %v", err)
	}

	// 3. Bind callback with mismatched logged-in user B MUST fail and NOT create user_identities
	startBind2, err := oauthSvc.StartAuth(context.Background(), "google", oauth.ModeBind, userA, "/settings")
	if err != nil {
		t.Fatalf("StartAuth bind2 failed: %v", err)
	}
	currentNonce = extractQueryParam(t, startBind2.AuthURL, "nonce")
	_, err = oauthSvc.HandleCallback(context.Background(), "google", "code-3", startBind2.State, startBind2.BindingToken, userB)
	if appErr, ok := errors.AsType[*apierror.AppError](err); !ok || appErr.Code != "OAUTH_BIND_USER_MISMATCH" {
		t.Fatalf("expected OAUTH_BIND_USER_MISMATCH when logged in as user B, got %v", err)
	}
	if exchangeCalls != 0 {
		t.Fatalf("expected IdP token exchange not to be called when bind actor mismatches, got %d calls", exchangeCalls)
	}
	if idents, _ := store.ListUserIdentities(context.Background(), userA.ID); len(idents) != 0 {
		t.Fatalf("expected no user_identities written for userA, got %+v", idents)
	}

	// 4. Bind callback with matching binding token AND matching current user A succeeds
	startBind3, err := oauthSvc.StartAuth(context.Background(), "google", oauth.ModeBind, userA, "/settings")
	if err != nil {
		t.Fatalf("StartAuth bind3 failed: %v", err)
	}
	currentNonce = extractQueryParam(t, startBind3.AuthURL, "nonce")
	res, err := oauthSvc.HandleCallback(context.Background(), "google", "code-4", startBind3.State, startBind3.BindingToken, userA)
	if err != nil {
		t.Fatalf("expected valid bind flow to succeed, got %v", err)
	}
	if !res.Bound || res.User == nil || res.User.ID != userA.ID {
		t.Fatalf("unexpected bind callback result: %+v", res)
	}
	if idents, _ := store.ListUserIdentities(context.Background(), userA.ID); len(idents) != 1 {
		t.Fatalf("expected 1 bound identity for userA, got %+v", idents)
	}
}

func TestChangePasswordPureOAuthSetupAndUnbindLoop(t *testing.T) {
	store := newWave65AuthStore()
	auditStore := &memoryAuditStore{}
	auditSvc := NewAuditService(auditStore)

	ssoUser := &auth.AuthUser{
		ID: "usr_pure_oauth_01", SchoolID: "sch_01", Email: "oauth.only@school.edu",
		DisplayName: "纯OAuth老师", Role: "teacher",
	}
	store.addUser(ssoUser, false)
	_ = store.CreateUserIdentity(context.Background(), repository.UserIdentityRow{
		ID: "uid_pure_google", UserID: ssoUser.ID, Provider: "google", ProviderSubject: "sub-pure-google",
		Email: ssoUser.Email, EmailVerified: true, DisplayName: ssoUser.DisplayName,
	})

	authSvc := NewAuthServiceWithStores(store, nil)
	authSvc.SetAuditService(auditSvc)
	reg := oauth.NewRegistry(config.OAuthConfig{}, http.DefaultClient)
	oauthSvc := NewOAuthService(reg, oauth.NewStateStore(5*time.Minute), store, authSvc)
	oauthSvc.SetAuditService(auditSvc)

	// Issue two sessions so we can verify other-session revocation on initial password setup
	curTok, err := authSvc.IssueSessionForUser(context.Background(), ssoUser.ID)
	if err != nil {
		t.Fatalf("IssueSessionForUser current failed: %v", err)
	}
	if _, err := authSvc.IssueSessionForUser(context.Background(), ssoUser.ID); err != nil {
		t.Fatalf("IssueSessionForUser other failed: %v", err)
	}

	// 1. Before setting local password, unbinding the last OAuth identity is blocked
	err = oauthSvc.UnbindIdentity(context.Background(), ssoUser, "google")
	if appErr, ok := errors.AsType[*apierror.AppError](err); !ok || appErr.Code != "CANNOT_UNBIND_LAST_LOGIN_METHOD" {
		t.Fatalf("expected CANNOT_UNBIND_LAST_LOGIN_METHOD before setting password, got %v", err)
	}

	// 2. Weak password (< 8 chars) is rejected even on initial setup
	err = authSvc.ChangePassword(context.Background(), ssoUser, "", "1234567", curTok)
	if appErr, ok := errors.AsType[*apierror.AppError](err); !ok || appErr.Code != "WEAK_PASSWORD" {
		t.Fatalf("expected WEAK_PASSWORD for 7-char password, got %v", err)
	}

	// 3. Pure OAuth user (GetUserCredentials == nil) CAN set initial local password with empty currentPassword
	if err := authSvc.ChangePassword(context.Background(), ssoUser, "", "InitialPass!2026", curTok); err != nil {
		t.Fatalf("expected initial local password setup to succeed, got %v", err)
	}

	// Verify other session was revoked and current session remains active
	sessRes, err := authSvc.ListActiveSessions(context.Background(), ssoUser, curTok)
	if err != nil {
		t.Fatalf("ListActiveSessions failed: %v", err)
	}
	if len(sessRes.Sessions) != 1 || !sessRes.Sessions[0].IsCurrent {
		t.Fatalf("expected only current session to remain active, got %+v", sessRes.Sessions)
	}

	// 4. Now pure OAuth user HAS local password and CAN unbind their last Google identity
	if err := oauthSvc.UnbindIdentity(context.Background(), ssoUser, "google"); err != nil {
		t.Fatalf("expected unbind to succeed after setting local password, got %v", err)
	}

	// 5. Subsequent password changes MUST strictly require and verify currentPassword
	err = authSvc.ChangePassword(context.Background(), ssoUser, "", "AnotherPass!2026", curTok)
	if appErr, ok := errors.AsType[*apierror.AppError](err); !ok || appErr.Code != "MISSING_CREDENTIALS" {
		t.Fatalf("expected MISSING_CREDENTIALS when local password already exists, got %v", err)
	}
	err = authSvc.ChangePassword(context.Background(), ssoUser, "WrongCurrentPass", "AnotherPass!2026", curTok)
	if appErr, ok := errors.AsType[*apierror.AppError](err); !ok || appErr.Code != "INVALID_CURRENT_PASSWORD" {
		t.Fatalf("expected INVALID_CURRENT_PASSWORD for wrong current password, got %v", err)
	}
	if err := authSvc.ChangePassword(context.Background(), ssoUser, "InitialPass!2026", "UpdatedPass!2026", curTok); err != nil {
		t.Fatalf("expected password update with valid current password to succeed, got %v", err)
	}

	// 6. Sandbox and demo users remain blocked from changing passwords
	sandboxTeacher := auth.SandboxUsersByRole["teacher"]
	err = authSvc.ChangePassword(context.Background(), &sandboxTeacher, "", "SandboxPass!2026", "")
	if appErr, ok := errors.AsType[*apierror.AppError](err); !ok || appErr.Code != "DEMO_ACCOUNT_RESTRICTED" {
		t.Fatalf("expected DEMO_ACCOUNT_RESTRICTED for sandbox user, got %v", err)
	}
}

func extractQueryParam(t *testing.T, rawURL, key string) string {
	t.Helper()
	req, err := http.NewRequest(http.MethodGet, rawURL, nil)
	if err != nil {
		t.Fatalf("invalid url %q: %v", rawURL, err)
	}
	return req.URL.Query().Get(key)
}
