package handler

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
)

type multiAccountMemoryStore struct {
	service.AuthStore
	mu          sync.Mutex
	usersByMail map[string]*repository.UserWithCredentials
	sessions    map[string]*repository.VaultSessionRow // keyed by tokenHash
}

func newMultiAccountMemoryStore() *multiAccountMemoryStore {
	return &multiAccountMemoryStore{
		usersByMail: make(map[string]*repository.UserWithCredentials),
		sessions:    make(map[string]*repository.VaultSessionRow),
	}
}

func (m *multiAccountMemoryStore) seedUser(user auth.AuthUser, password string) {
	cred, _ := auth.HashPassword(password)
	m.mu.Lock()
	defer m.mu.Unlock()
	m.usersByMail[user.Email] = &repository.UserWithCredentials{
		User:         user,
		Status:       "active",
		PasswordHash: cred.Hash,
		PasswordSalt: cred.Salt,
		Iterations:   cred.Iterations,
	}
}

func (m *multiAccountMemoryStore) FindUserWithCredentialsByEmail(_ context.Context, lowerEmail string) (*repository.UserWithCredentials, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	rec, ok := m.usersByMail[lowerEmail]
	if !ok {
		return nil, nil
	}
	cp := *rec
	return &cp, nil
}

func (m *multiAccountMemoryStore) CreateSession(_ context.Context, _ string, userID, tokenHash string, expiresAt time.Time) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	var user auth.AuthUser
	for _, rec := range m.usersByMail {
		if rec.User.ID == userID {
			user = rec.User
			break
		}
	}
	schoolName := "星辰实验学校"
	schoolNameEn := "Starlight School"
	if user.SchoolID == "sch_other_02" {
		schoolName = "明德中学"
		schoolNameEn = "Mingde High School"
	}
	m.sessions[tokenHash] = &repository.VaultSessionRow{
		User:         user,
		UserStatus:   "active",
		SchoolName:   schoolName,
		SchoolNameEn: schoolNameEn,
		TokenHash:    tokenHash,
		ExpiresAt:    expiresAt,
	}
	return nil
}

func (m *multiAccountMemoryStore) RevokeSessionByHash(_ context.Context, tokenHash string, now time.Time) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if row, ok := m.sessions[tokenHash]; ok {
		ts := now
		row.RevokedAt = &ts
	}
	return nil
}

func (m *multiAccountMemoryStore) ResolveVaultSessionsByHashes(_ context.Context, tokenHashes []string) ([]repository.VaultSessionRow, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := make([]repository.VaultSessionRow, 0, len(tokenHashes))
	for _, h := range tokenHashes {
		if row, ok := m.sessions[h]; ok {
			out = append(out, *row)
		}
	}
	return out, nil
}

func (m *multiAccountMemoryStore) ResolveSession(_ context.Context, rawToken string) (*auth.AuthUser, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	h := auth.HashSessionToken(rawToken)
	row, ok := m.sessions[h]
	if !ok || row.RevokedAt != nil || !row.ExpiresAt.After(time.Now().UTC()) || row.UserStatus != "active" {
		return nil, nil
	}
	cp := row.User
	return &cp, nil
}

func cookieJarUpdate(jar map[string]*http.Cookie, resp *httptest.ResponseRecorder) {
	for _, ck := range resp.Result().Cookies() {
		if ck.MaxAge < 0 || (ck.MaxAge == 0 && ck.Value == "") {
			delete(jar, ck.Name)
		} else {
			jar[ck.Name] = ck
		}
	}
}

func attachJar(req *http.Request, jar map[string]*http.Cookie) {
	for _, ck := range jar {
		req.AddCookie(ck)
	}
}

func TestMultiAccountFlow_AddSwitchExpiredRemoveAndLogoutAll(t *testing.T) {
	gin.SetMode(gin.TestMode)
	store := newMultiAccountMemoryStore()
	teacher := auth.AuthUser{
		ID:            "usr_teacher_a",
		SchoolID:      "sch_triedu_01",
		Email:         "teacher.a@trieduos.edu",
		DisplayName:   "王老师",
		DisplayNameEn: "Teacher Wang",
		Role:          "teacher",
	}
	parent := auth.AuthUser{
		ID:            "usr_parent_b",
		SchoolID:      "sch_other_02",
		Email:         "parent.b@other.edu",
		DisplayName:   "李家长",
		DisplayNameEn: "Parent Li",
		Role:          "parent",
	}
	store.seedUser(teacher, "Password123!")
	store.seedUser(parent, "Password456!")

	authSvc := service.NewAuthServiceWithStores(store, &handlerTestClassStore{})
	authenticator := auth.NewAuthenticator("test-secret", "trieduos_session", store)
	h := NewAuthHandler(authSvc, authenticator, false, nil, "https://eduos.example.com", nil)

	engine := gin.New()
	api := engine.Group("/api")
	h.RegisterRoutes(api)

	jar := make(map[string]*http.Cookie)

	doJSON := func(method, path string, payload any) *httptest.ResponseRecorder {
		var body []byte
		if payload != nil {
			body, _ = json.Marshal(payload)
		}
		req := httptest.NewRequest(method, path, bytes.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		attachJar(req, jar)
		rec := httptest.NewRecorder()
		engine.ServeHTTP(rec, req)
		cookieJarUpdate(jar, rec)
		return rec
	}

	// 1. Login as teacher
	rec := doJSON(http.MethodPost, "/api/auth/login", map[string]string{
		"email":    teacher.Email,
		"password": "Password123!",
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("teacher login failed: %d %s", rec.Code, rec.Body.String())
	}

	// 2. Add parent account (without destroying teacher session)
	rec = doJSON(http.MethodPost, "/api/auth/login", map[string]string{
		"email":    parent.Email,
		"password": "Password456!",
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("parent login failed: %d %s", rec.Code, rec.Body.String())
	}

	// 3. List saved accounts -> should contain both, parent active & current, teacher active
	rec = doJSON(http.MethodGet, "/api/auth/accounts", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("list accounts failed: %d %s", rec.Code, rec.Body.String())
	}
	var listResp service.SavedAccountsResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &listResp); err != nil {
		t.Fatalf("unmarshal accounts: %v", err)
	}
	if len(listResp.Accounts) != 2 {
		t.Fatalf("expected 2 saved accounts, got %d", len(listResp.Accounts))
	}
	if listResp.ActiveUserID != parent.ID || !listResp.Accounts[0].IsCurrent {
		t.Fatalf("expected parent to be current account, got %+v", listResp)
	}

	// 4. Switch back to teacher -> /api/auth/me must strictly return teacher's user_id, role, school_id
	rec = doJSON(http.MethodPost, "/api/auth/accounts/switch", map[string]string{"userId": teacher.ID})
	if rec.Code != http.StatusOK {
		t.Fatalf("switch to teacher failed: %d %s", rec.Code, rec.Body.String())
	}
	rec = doJSON(http.MethodGet, "/api/auth/me", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("/api/auth/me after switch failed: %d", rec.Code)
	}
	var meResp struct {
		User auth.AuthUser `json:"user"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &meResp)
	if meResp.User.ID != teacher.ID || meResp.User.Role != "teacher" || meResp.User.SchoolID != "sch_triedu_01" {
		t.Fatalf("unexpected /api/auth/me user after switch: %+v", meResp.User)
	}

	// 5. Simulate parent session revocation -> switching to parent must fail with 401 ACCOUNT_SESSION_EXPIRED
	//    and MUST NOT alter current active teacher session!
	vaultEntries := auth.DecodeAccountVault(jar[auth.DefaultAccountVaultCookieName].Value)
	parentEntry, _ := auth.FindVaultEntry(vaultEntries, parent.ID)
	_ = store.RevokeSessionByHash(context.Background(), auth.HashSessionToken(parentEntry.Token), time.Now().UTC())

	rec = doJSON(http.MethodPost, "/api/auth/accounts/switch", map[string]string{"userId": parent.ID})
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 when switching to revoked account, got %d %s", rec.Code, rec.Body.String())
	}
	var errResp struct {
		Error struct {
			Code  string `json:"code"`
			Email string `json:"email"`
		} `json:"error"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &errResp)
	if errResp.Error.Code != "ACCOUNT_SESSION_EXPIRED" || errResp.Error.Email != parent.Email {
		t.Fatalf("expected ACCOUNT_SESSION_EXPIRED with prefill email, got %+v", errResp)
	}
	// Verify teacher is STILL authenticated
	rec = doJSON(http.MethodGet, "/api/auth/me", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected teacher session to remain intact after failed switch, got %d", rec.Code)
	}

	// 6. Re-login parent, then logout parent with autoSwitch=true -> smoothly switches back to teacher
	rec = doJSON(http.MethodPost, "/api/auth/login", map[string]string{
		"email":    parent.Email,
		"password": "Password456!",
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("re-login parent failed: %d", rec.Code)
	}
	rec = doJSON(http.MethodPost, "/api/auth/logout", map[string]any{"autoSwitch": true})
	if rec.Code != http.StatusOK {
		t.Fatalf("logout autoSwitch failed: %d %s", rec.Code, rec.Body.String())
	}
	var logoutResp struct {
		OK       bool           `json:"ok"`
		NextUser *auth.AuthUser `json:"nextUser"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &logoutResp)
	if !logoutResp.OK || logoutResp.NextUser == nil || logoutResp.NextUser.ID != teacher.ID {
		t.Fatalf("expected autoSwitch to teacher, got %+v", logoutResp)
	}

	// 7. Re-add parent, then logout-all -> clears both cookies and revokes all sessions
	_ = doJSON(http.MethodPost, "/api/auth/login", map[string]string{
		"email":    parent.Email,
		"password": "Password456!",
	})
	rec = doJSON(http.MethodPost, "/api/auth/logout-all", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("logout-all failed: %d", rec.Code)
	}
	if _, hasSession := jar["trieduos_session"]; hasSession {
		t.Fatalf("expected trieduos_session cookie cleared after logout-all")
	}
	if _, hasVault := jar[auth.DefaultAccountVaultCookieName]; hasVault {
		t.Fatalf("expected trieduos_account_vault cookie cleared after logout-all")
	}
}
