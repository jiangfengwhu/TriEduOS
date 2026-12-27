package router

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
)

func TestMultiAccount_PostgresIntegration_TenantRoleIsolationAndRevocation(t *testing.T) {
	env := setupPhase2AEnv(t)
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()

	// Seed a second school tenant and a parent user belonging to that second school
	_, err := env.pool.Exec(ctx, `
		INSERT INTO schools (id, name, name_en, code, stage_range, timezone, default_locale)
		VALUES ('sch_mingde_02', '明德实验中学', 'Mingde Experimental School', 'MINGDE-02', 'middle', 'Asia/Shanghai', 'zh-CN')
		ON CONFLICT (id) DO NOTHING
	`)
	if err != nil {
		t.Fatalf("seed second school failed: %v", err)
	}

	jar := make(map[string]*http.Cookie)
	doJSON := func(method, path string, payload any) *httptest.ResponseRecorder {
		var body []byte
		if payload != nil {
			body, _ = json.Marshal(payload)
		}
		req := httptest.NewRequest(method, path, bytes.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		for _, ck := range jar {
			req.AddCookie(ck)
		}
		rec := httptest.NewRecorder()
		env.engine.ServeHTTP(rec, req)
		for _, ck := range rec.Result().Cookies() {
			if ck.MaxAge < 0 || (ck.MaxAge == 0 && ck.Value == "") {
				delete(jar, ck.Name)
			} else {
				jar[ck.Name] = ck
			}
		}
		return rec
	}

	// 1. Seed Teacher in default school (sch_triedu_01) and log in (public teacher registration is disabled)
	env.seedUserWithCredentials(auth.DefaultSchoolID, "multi.teacher@trieduos.edu", "TeacherPass123!", "陈老师", "Ms. Chen", "teacher", "zh-CN")
	rec := doJSON(http.MethodPost, "/api/auth/login", map[string]string{
		"email":    "multi.teacher@trieduos.edu",
		"password": "TeacherPass123!",
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("login teacher failed: %d %s", rec.Code, rec.Body.String())
	}
	var teacherReg struct {
		User auth.AuthUser `json:"user"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &teacherReg)

	// 2. Register Parent (then move to second school sch_mingde_02 in DB to verify cross-tenant switching)
	rec = doJSON(http.MethodPost, "/api/auth/register", map[string]string{
		"email":           "multi.parent@mingde.edu",
		"password":        "ParentPass123!",
		"displayName":     "周家长",
		"displayNameEn":   "Parent Zhou",
		"role":            "parent",
		"preferredLocale": "zh-CN",
	})
	if rec.Code != http.StatusCreated {
		t.Fatalf("register parent failed: %d %s", rec.Code, rec.Body.String())
	}
	var parentReg struct {
		User auth.AuthUser `json:"user"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &parentReg)

	if _, err := env.pool.Exec(ctx, `UPDATE users SET school_id = 'sch_mingde_02' WHERE id = $1`, parentReg.User.ID); err != nil {
		t.Fatalf("move parent to second school failed: %v", err)
	}

	// 3. List saved accounts -> should include both accounts with their respective school names
	rec = doJSON(http.MethodGet, "/api/auth/accounts", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /api/auth/accounts failed: %d %s", rec.Code, rec.Body.String())
	}
	var accountsResp service.SavedAccountsResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &accountsResp); err != nil {
		t.Fatalf("unmarshal accountsResp: %v", err)
	}
	if len(accountsResp.Accounts) != 2 {
		t.Fatalf("expected 2 saved accounts, got %d", len(accountsResp.Accounts))
	}
	if accountsResp.ActiveUserID != parentReg.User.ID {
		t.Fatalf("expected activeUserId=%s, got %s", parentReg.User.ID, accountsResp.ActiveUserID)
	}
	if accountsResp.Accounts[0].SchoolID != "sch_mingde_02" || accountsResp.Accounts[0].SchoolName != "明德实验中学" {
		t.Fatalf("expected parent account school metadata from sch_mingde_02, got %+v", accountsResp.Accounts[0])
	}

	// 4. Parent cannot access teacher-only endpoint (POST /api/classes) -> 403 FORBIDDEN
	rec = doJSON(http.MethodPost, "/api/classes", map[string]any{"className": "Forbidden Class", "gradeLevel": 8})
	if rec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for parent calling POST /api/classes, got %d %s", rec.Code, rec.Body.String())
	}

	// 5. Switch to Teacher -> /api/auth/me binds to teacher user_id, role, school_id; POST /api/classes succeeds
	rec = doJSON(http.MethodPost, "/api/auth/accounts/switch", map[string]string{"userId": teacherReg.User.ID})
	if rec.Code != http.StatusOK {
		t.Fatalf("switch to teacher failed: %d %s", rec.Code, rec.Body.String())
	}
	rec = doJSON(http.MethodGet, "/api/auth/me", nil)
	var meResp struct {
		User auth.AuthUser `json:"user"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &meResp)
	if meResp.User.ID != teacherReg.User.ID || meResp.User.Role != "teacher" || meResp.User.SchoolID != auth.DefaultSchoolID {
		t.Fatalf("unexpected /api/auth/me after switching to teacher: %+v", meResp.User)
	}
	rec = doJSON(http.MethodPost, "/api/classes", map[string]any{"className": "初二(9)班", "gradeLevel": 8})
	if rec.Code != http.StatusCreated {
		t.Fatalf("expected teacher POST /api/classes 201, got %d %s", rec.Code, rec.Body.String())
	}

	// 6. Revoke parent's sessions directly in DB (simulating password reset / server revocation)
	if _, err := env.pool.Exec(ctx, `UPDATE user_sessions SET revoked_at = NOW() WHERE user_id = $1`, parentReg.User.ID); err != nil {
		t.Fatalf("revoke parent sessions failed: %v", err)
	}
	// GET /api/auth/accounts should reflect parent as "expired" while teacher remains "active"
	rec = doJSON(http.MethodGet, "/api/auth/accounts", nil)
	_ = json.Unmarshal(rec.Body.Bytes(), &accountsResp)
	var foundExpiredParent bool
	for _, acc := range accountsResp.Accounts {
		if acc.UserID == parentReg.User.ID && acc.Status == "expired" && !acc.IsCurrent {
			foundExpiredParent = true
		}
	}
	if !foundExpiredParent {
		t.Fatalf("expected parent account to be marked expired, got %+v", accountsResp.Accounts)
	}

	// Attempting to switch to expired parent must return 401 ACCOUNT_SESSION_EXPIRED and keep teacher active
	rec = doJSON(http.MethodPost, "/api/auth/accounts/switch", map[string]string{"userId": parentReg.User.ID})
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 when switching to expired parent, got %d %s", rec.Code, rec.Body.String())
	}
	rec = doJSON(http.MethodGet, "/api/auth/me", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected teacher session to stay valid after expired switch attempt, got %d", rec.Code)
	}

	// 7. Remove expired parent from list
	rec = doJSON(http.MethodDelete, "/api/auth/accounts/"+parentReg.User.ID, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("DELETE /api/auth/accounts/:userId failed: %d %s", rec.Code, rec.Body.String())
	}
	rec = doJSON(http.MethodGet, "/api/auth/accounts", nil)
	_ = json.Unmarshal(rec.Body.Bytes(), &accountsResp)
	if len(accountsResp.Accounts) != 1 || accountsResp.Accounts[0].UserID != teacherReg.User.ID {
		t.Fatalf("expected only teacher remaining after remove, got %+v", accountsResp.Accounts)
	}

	// 8. Re-login parent, then logout-all -> both sessions revoked in DB and cookies cleared
	rec = doJSON(http.MethodPost, "/api/auth/login", map[string]string{
		"email":    "multi.parent@mingde.edu",
		"password": "ParentPass123!",
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("re-login parent failed: %d %s", rec.Code, rec.Body.String())
	}
	rec = doJSON(http.MethodPost, "/api/auth/logout-all", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("logout-all failed: %d %s", rec.Code, rec.Body.String())
	}
	rec = doJSON(http.MethodGet, "/api/auth/me", nil)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 on /api/auth/me after logout-all, got %d", rec.Code)
	}
	var activeCount int
	if err := env.pool.QueryRow(ctx, `SELECT COUNT(*) FROM user_sessions WHERE user_id IN ($1, $2) AND revoked_at IS NULL`, teacherReg.User.ID, parentReg.User.ID).Scan(&activeCount); err != nil {
		t.Fatalf("query active sessions failed: %v", err)
	}
	if activeCount != 0 {
		t.Fatalf("expected 0 active sessions in DB after logout-all, got %d", activeCount)
	}
}
