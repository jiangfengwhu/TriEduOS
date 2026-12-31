package router

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
	"github.com/jiangfengwhu/TriEduOS/server/internal/db"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
	"github.com/jiangfengwhu/TriEduOS/server/internal/storage"
)

type phase2AEnv struct {
	t          *testing.T
	engine     *gin.Engine
	pool       *pgxpool.Pool
	store      *storage.LocalStorage
	aiMetering *service.AIMeteringService
	resetMu    sync.Mutex
	resetToken map[string]string
}

func setupPhase2AEnv(t *testing.T) *phase2AEnv {
	t.Helper()
	return setupPhase2AEnvWithConfig(t, nil)
}

func setupPhase2AEnvWithConfig(t *testing.T, mutateCfg func(*config.Config)) *phase2AEnv {
	t.Helper()
	testDSN := strings.TrimSpace(os.Getenv("TEST_DATABASE_URL"))
	if testDSN == "" {
		t.Skip("TEST_DATABASE_URL is not set; skipping real PostgreSQL 16 Phase 2A integration tests")
	}

	gin.SetMode(gin.TestMode)
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()

	adminPool, err := db.OpenPostgres(ctx, db.PoolConfig{URL: testDSN, MaxConns: 2, MinConns: 1})
	if err != nil {
		t.Fatalf("OpenPostgres(admin) failed: %v", err)
	}
	t.Cleanup(func() { adminPool.Close() })

	schemaName := fmt.Sprintf("test_p2a_%d", time.Now().UTC().UnixNano())
	if _, err := adminPool.Exec(ctx, fmt.Sprintf(`CREATE SCHEMA "%s"`, schemaName)); err != nil {
		t.Fatalf("create isolated test schema %s: %v", schemaName, err)
	}
	t.Cleanup(func() {
		cleanupCtx, cleanupCancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cleanupCancel()
		_, _ = adminPool.Exec(cleanupCtx, fmt.Sprintf(`DROP SCHEMA IF EXISTS "%s" CASCADE`, schemaName))
	})

	pool, err := db.OpenPostgres(ctx, db.PoolConfig{
		URL:        testDSN,
		MaxConns:   8,
		MinConns:   1,
		SearchPath: schemaName,
	})
	if err != nil {
		t.Fatalf("OpenPostgres(isolated) failed: %v", err)
	}
	t.Cleanup(func() { pool.Close() })

	if _, err := db.RunMigrations(ctx, pool, filepath.Join("..", "..", "migrations")); err != nil {
		t.Fatalf("RunMigrations failed: %v", err)
	}

	store, err := storage.NewLocalStorage(t.TempDir())
	if err != nil {
		t.Fatalf("NewLocalStorage failed: %v", err)
	}

	env := &phase2AEnv{
		t:          t,
		pool:       pool,
		store:      store,
		resetToken: make(map[string]string),
	}

	cfg := config.Config{
		AppEnv:            "test",
		JWTSecret:         "test-jwt-secret",
		SessionCookieName: "trieduos_session",
		EnableDemoLogin:   true,
		CORSAllowOrigins:  []string{"*"},
		StaticDir:         t.TempDir(),
	}
	if mutateCfg != nil {
		mutateCfg(&cfg)
	}

	env.engine = New(Dependencies{
		Config:  cfg,
		DB:      pool,
		Storage: store,
		OnAIMeteringReady: func(m *service.AIMeteringService) {
			env.aiMetering = m
		},
		OnPasswordResetIssued: func(email, token string) {
			env.resetMu.Lock()
			defer env.resetMu.Unlock()
			env.resetToken[strings.ToLower(strings.TrimSpace(email))] = token
		},
	})

	// Register Shutdown AFTER pool.Close() so LIFO cleanup drains async AI metering
	// goroutines BEFORE closing the PostgreSQL pool and dropping the test schema.
	t.Cleanup(func() {
		if env.aiMetering != nil {
			shutCtx, shutCancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer shutCancel()
			_ = env.aiMetering.Shutdown(shutCtx)
		}
	})

	return env
}

func (e *phase2AEnv) flushAIMetering(t *testing.T) {
	t.Helper()
	if e == nil || e.aiMetering == nil {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := e.aiMetering.Flush(ctx); err != nil {
		t.Fatalf("flush AI metering failed: %v", err)
	}
}

func (e *phase2AEnv) doJSON(method, path string, body any, token string) *httptest.ResponseRecorder {
	e.t.Helper()
	var reader io.Reader
	if body != nil {
		raw, err := json.Marshal(body)
		if err != nil {
			e.t.Fatalf("marshal body: %v", err)
		}
		reader = bytes.NewReader(raw)
	}
	req := httptest.NewRequest(method, path, reader)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	rec := httptest.NewRecorder()
	e.engine.ServeHTTP(rec, req)
	return rec
}

func (e *phase2AEnv) doWithCookie(method, path string, body any, cookie *http.Cookie) *httptest.ResponseRecorder {
	e.t.Helper()
	var reader io.Reader
	if body != nil {
		raw, err := json.Marshal(body)
		if err != nil {
			e.t.Fatalf("marshal body: %v", err)
		}
		reader = bytes.NewReader(raw)
	}
	req := httptest.NewRequest(method, path, reader)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if cookie != nil {
		req.AddCookie(cookie)
	}
	rec := httptest.NewRecorder()
	e.engine.ServeHTTP(rec, req)
	return rec
}

func decodeJSONMap(t *testing.T, rec *httptest.ResponseRecorder) map[string]any {
	t.Helper()
	var out map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatalf("failed to decode JSON (status=%d, body=%q): %v", rec.Code, rec.Body.String(), err)
	}
	return out
}

func (e *phase2AEnv) seedUserWithCredentials(schoolID, email, password, displayName, displayNameEn, role, preferredLocale string) string {
	e.t.Helper()
	ctx := context.Background()
	authRepo := repository.NewAuthRepository(e.pool)
	if strings.TrimSpace(schoolID) == "" {
		defaultSchoolID, err := authRepo.EnsureDefaultSchool(ctx)
		if err != nil {
			e.t.Fatalf("EnsureDefaultSchool failed: %v", err)
		}
		schoolID = defaultSchoolID
	}
	if strings.TrimSpace(displayNameEn) == "" {
		displayNameEn = displayName
	}
	if strings.TrimSpace(preferredLocale) == "" {
		preferredLocale = "zh-CN"
	}
	cred, err := auth.HashPassword(password)
	if err != nil {
		e.t.Fatalf("hash password for %s failed: %v", email, err)
	}
	userID := auth.NewID("usr_"+role, 8)
	err = authRepo.CreateUserWithCredentials(ctx, auth.AuthUser{
		ID:              userID,
		SchoolID:        schoolID,
		Email:           strings.ToLower(strings.TrimSpace(email)),
		DisplayName:     displayName,
		DisplayNameEn:   displayNameEn,
		Role:            role,
		PreferredLocale: preferredLocale,
	}, auth.NewID("prf", 10), cred)
	if err != nil {
		e.t.Fatalf("seed user %s (%s) failed: %v", email, role, err)
	}
	return userID
}

func (e *phase2AEnv) registerUser(email, password, displayName, role string) (string, string, *http.Cookie) {
	e.t.Helper()
	var rec *httptest.ResponseRecorder
	if role == "teacher" || role == "admin" {
		// Public self-registration for teacher/admin accounts is disabled; seed directly in DB and log in.
		e.seedUserWithCredentials("", email, password, displayName, displayName, role, "zh-CN")
		rec = e.doJSON(http.MethodPost, "/api/auth/login", map[string]any{
			"email":    email,
			"password": password,
		}, "")
		if rec.Code != http.StatusOK {
			e.t.Fatalf("login seeded %s %s failed: status=%d body=%s", role, email, rec.Code, rec.Body.String())
		}
	} else {
		rec = e.doJSON(http.MethodPost, "/api/auth/register", map[string]any{
			"email":       email,
			"password":    password,
			"displayName": displayName,
			"role":        role,
		}, "")
		if rec.Code != http.StatusCreated {
			e.t.Fatalf("register %s failed: status=%d body=%s", email, rec.Code, rec.Body.String())
		}
	}
	data := decodeJSONMap(e.t, rec)
	token, _ := data["token"].(string)
	userMap, _ := data["user"].(map[string]any)
	userID, _ := userMap["id"].(string)
	var sessionCookie *http.Cookie
	for _, c := range rec.Result().Cookies() {
		if c.Name == "trieduos_session" {
			sessionCookie = c
		}
	}
	if token == "" || userID == "" || sessionCookie == nil {
		e.t.Fatalf("auth response missing token/user/cookie: %+v", data)
	}
	return userID, token, sessionCookie
}

func TestPhase2A_AuthAndParentChildFlow(t *testing.T) {
	env := setupPhase2AEnv(t)

	// 1. Seed teacher (public teacher self-registration is disabled -> 403), register student & parent
	teacherRegDisabled := env.doJSON(http.MethodPost, "/api/auth/register", map[string]any{
		"email":       "blocked-teacher@school.edu",
		"password":    "Pass1234!",
		"displayName": "禁止自注册教师",
		"role":        "teacher",
	}, "")
	if teacherRegDisabled.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for public teacher registration, got %d: %s", teacherRegDisabled.Code, teacherRegDisabled.Body.String())
	}

	teacherID, teacherToken, teacherCookie := env.registerUser("t1@school.edu", "Pass1234!", "张老师", "teacher")
	studentID, studentToken, _ := env.registerUser("s1@school.edu", "Pass1234!", "李小明", "student")
	_, parentToken, _ := env.registerUser("p1@school.edu", "Pass1234!", "李爸爸", "parent")

	// Duplicate email (allowed self-registration role) -> 409
	dupRec := env.doJSON(http.MethodPost, "/api/auth/register", map[string]any{
		"email":       "s1@school.edu",
		"password":    "Pass1234!",
		"displayName": "李小明2",
		"role":        "student",
	}, "")
	if dupRec.Code != http.StatusConflict {
		t.Fatalf("expected 409 for duplicate email, got %d: %s", dupRec.Code, dupRec.Body.String())
	}

	// 2. /api/auth/me via Cookie and via Bearer
	meCookie := env.doWithCookie(http.MethodGet, "/api/auth/me", nil, teacherCookie)
	if meCookie.Code != http.StatusOK {
		t.Fatalf("GET /api/auth/me via cookie failed: %d %s", meCookie.Code, meCookie.Body.String())
	}
	meBearer := env.doJSON(http.MethodGet, "/api/auth/me", nil, teacherToken)
	if meBearer.Code != http.StatusOK {
		t.Fatalf("GET /api/auth/me via bearer failed: %d %s", meBearer.Code, meBearer.Body.String())
	}

	// 3. Login with wrong password -> 401; correct password -> 200
	badLogin := env.doJSON(http.MethodPost, "/api/auth/login", map[string]any{
		"email":    "t1@school.edu",
		"password": "WrongPassword",
	}, "")
	if badLogin.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 for wrong password, got %d", badLogin.Code)
	}
	goodLogin := env.doJSON(http.MethodPost, "/api/auth/login", map[string]any{
		"email":    "t1@school.edu",
		"password": "Pass1234!",
	}, "")
	if goodLogin.Code != http.StatusOK {
		t.Fatalf("expected 200 for valid login, got %d: %s", goodLogin.Code, goodLogin.Body.String())
	}
	secondToken := decodeJSONMap(t, goodLogin)["token"].(string)

	// 4. Demo login + demo profile readonly 403
	demoRec := env.doJSON(http.MethodPost, "/api/auth/demo", map[string]any{"role": "teacher"}, "")
	if demoRec.Code != http.StatusOK {
		t.Fatalf("demo login failed: %d %s", demoRec.Code, demoRec.Body.String())
	}
	demoToken := decodeJSONMap(t, demoRec)["token"].(string)
	demoPatch := env.doJSON(http.MethodPatch, "/api/auth/profile", map[string]any{"displayName": "Hacker"}, demoToken)
	if demoPatch.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for demo profile update, got %d: %s", demoPatch.Code, demoPatch.Body.String())
	}

	// 5. Real user profile update + sessions list + revoke-all (keepCurrent=true)
	patchRec := env.doJSON(http.MethodPatch, "/api/auth/profile", map[string]any{
		"displayName":     "张梅老师",
		"preferredLocale": "en-US",
	}, teacherToken)
	if patchRec.Code != http.StatusOK {
		t.Fatalf("profile update failed: %d %s", patchRec.Code, patchRec.Body.String())
	}
	sessionsRec := env.doJSON(http.MethodGet, "/api/auth/sessions", nil, teacherToken)
	if sessionsRec.Code != http.StatusOK {
		t.Fatalf("list sessions failed: %d %s", sessionsRec.Code, sessionsRec.Body.String())
	}
	sessionsBody := decodeJSONMap(t, sessionsRec)
	sessionsList := sessionsBody["sessions"].([]any)
	if len(sessionsList) < 2 {
		t.Fatalf("expected at least 2 active sessions, got %d", len(sessionsList))
	}

	revokeRec := env.doJSON(http.MethodPost, "/api/auth/sessions/revoke-all", map[string]any{"keepCurrent": true}, teacherToken)
	if revokeRec.Code != http.StatusOK {
		t.Fatalf("revoke-all failed: %d %s", revokeRec.Code, revokeRec.Body.String())
	}
	// secondToken should now be unauthorized, while teacherToken remains valid
	if r := env.doJSON(http.MethodGet, "/api/auth/me", nil, secondToken); r.Code != http.StatusUnauthorized {
		t.Fatalf("expected revoked secondToken to return 401, got %d", r.Code)
	}
	if r := env.doJSON(http.MethodGet, "/api/auth/me", nil, teacherToken); r.Code != http.StatusOK {
		t.Fatalf("expected kept teacherToken to remain valid, got %d", r.Code)
	}

	// 6. Change password
	chgRec := env.doJSON(http.MethodPost, "/api/auth/change-password", map[string]any{
		"currentPassword": "Pass1234!",
		"newPassword":     "NewPass5678!",
	}, teacherToken)
	if chgRec.Code != http.StatusOK {
		t.Fatalf("change-password failed: %d %s", chgRec.Code, chgRec.Body.String())
	}
	reLogin := env.doJSON(http.MethodPost, "/api/auth/login", map[string]any{
		"email":    "t1@school.edu",
		"password": "NewPass5678!",
	}, "")
	if reLogin.Code != http.StatusOK {
		t.Fatalf("login with new password failed: %d %s", reLogin.Code, reLogin.Body.String())
	}

	// 7. Forgot password -> reset password -> reuse fails with 400
	forgotRec := env.doJSON(http.MethodPost, "/api/auth/forgot-password", map[string]any{"email": "t1@school.edu"}, "")
	if forgotRec.Code != http.StatusOK {
		t.Fatalf("forgot-password failed: %d %s", forgotRec.Code, forgotRec.Body.String())
	}
	env.resetMu.Lock()
	resetTok := env.resetToken["t1@school.edu"]
	env.resetMu.Unlock()
	if resetTok == "" {
		t.Fatalf("expected OnPasswordResetIssued hook to capture reset token")
	}

	resetRec := env.doJSON(http.MethodPost, "/api/auth/reset-password", map[string]any{
		"token":       resetTok,
		"newPassword": "ResetPass999!",
	}, "")
	if resetRec.Code != http.StatusOK {
		t.Fatalf("reset-password failed: %d %s", resetRec.Code, resetRec.Body.String())
	}
	// Reuse token -> 400
	reuseRec := env.doJSON(http.MethodPost, "/api/auth/reset-password", map[string]any{
		"token":       resetTok,
		"newPassword": "AnotherPass1!",
	}, "")
	if reuseRec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 on reset token reuse, got %d: %s", reuseRec.Code, reuseRec.Body.String())
	}

	// 8. Parent-child link flow: student generates code -> parent redeems -> list children -> update relationship -> unlink
	// Parent cannot create link code -> 403
	if r := env.doJSON(http.MethodPost, "/api/parent-links/codes", map[string]any{}, parentToken); r.Code != http.StatusForbidden {
		t.Fatalf("expected 403 when parent creates link code, got %d", r.Code)
	}
	codeRec := env.doJSON(http.MethodPost, "/api/parent-links/codes", map[string]any{
		"relationship":   "guardian",
		"expiresInHours": 24,
	}, studentToken)
	if codeRec.Code != http.StatusCreated {
		t.Fatalf("create parent link code failed: %d %s", codeRec.Code, codeRec.Body.String())
	}
	linkCode := decodeJSONMap(t, codeRec)["linkCode"].(map[string]any)["code"].(string)

	// Teacher can also list/create for student; test student list
	listCodesRec := env.doJSON(http.MethodGet, "/api/parent-links/codes", nil, studentToken)
	if listCodesRec.Code != http.StatusOK {
		t.Fatalf("list parent link codes failed: %d %s", listCodesRec.Code, listCodesRec.Body.String())
	}

	redeemRec := env.doJSON(http.MethodPost, "/api/parent-links/redeem", map[string]any{
		"code":         linkCode,
		"relationship": "father",
	}, parentToken)
	if redeemRec.Code != http.StatusOK {
		t.Fatalf("redeem parent link code failed: %d %s", redeemRec.Code, redeemRec.Body.String())
	}

	childrenRec := env.doJSON(http.MethodGet, "/api/parent/children", nil, parentToken)
	if childrenRec.Code != http.StatusOK {
		t.Fatalf("GET /api/parent/children failed: %d %s", childrenRec.Code, childrenRec.Body.String())
	}
	children := decodeJSONMap(t, childrenRec)["children"].([]any)
	if len(children) != 1 {
		t.Fatalf("expected 1 linked child, got %d", len(children))
	}

	updRelRec := env.doJSON(http.MethodPatch, "/api/parent/children/"+studentID, map[string]any{
		"relationship": "guardian",
	}, parentToken)
	if updRelRec.Code != http.StatusOK {
		t.Fatalf("PATCH /api/parent/children/:id failed: %d %s", updRelRec.Code, updRelRec.Body.String())
	}

	unlinkRec := env.doJSON(http.MethodDelete, "/api/parent/children/"+studentID, nil, parentToken)
	if unlinkRec.Code != http.StatusOK {
		t.Fatalf("DELETE /api/parent/children/:id failed: %d %s", unlinkRec.Code, unlinkRec.Body.String())
	}
	childrenAfter := decodeJSONMap(t, env.doJSON(http.MethodGet, "/api/parent/children", nil, parentToken))["children"].([]any)
	if len(childrenAfter) != 0 {
		t.Fatalf("expected 0 linked children after unlink, got %d", len(childrenAfter))
	}

	_ = teacherID
}

func TestPhase2A_ClassesAndRosterFlow(t *testing.T) {
	env := setupPhase2AEnv(t)

	_, teacherToken, _ := env.registerUser("cls_t1@school.edu", "Pass1234!", "陈老师", "teacher")
	student1ID, student1Token, _ := env.registerUser("cls_s1@school.edu", "Pass1234!", "学生甲", "student")
	student2ID, student2Token, _ := env.registerUser("cls_s2@school.edu", "Pass1234!", "学生乙", "student")
	_, student3Token, _ := env.registerUser("cls_s3@school.edu", "Pass1234!", "学生丙", "student")

	// 1. Create class -> returns class + inviteCode
	createRec := env.doJSON(http.MethodPost, "/api/classes", map[string]any{
		"gradeLevel": 10,
		"className":  "高一(1)班",
		"subject":    "数学",
	}, teacherToken)
	if createRec.Code != http.StatusCreated {
		t.Fatalf("POST /api/classes failed: %d %s", createRec.Code, createRec.Body.String())
	}
	createBody := decodeJSONMap(t, createRec)
	classID := createBody["class"].(map[string]any)["id"].(string)
	inviteCode := createBody["inviteCode"].(map[string]any)["code"].(string)

	// 2. Update invite code maxUses=2
	patchInvite := env.doJSON(http.MethodPatch, "/api/classes/"+classID+"/invite-code", map[string]any{
		"maxUses": 2,
	}, teacherToken)
	if patchInvite.Code != http.StatusOK {
		t.Fatalf("PATCH invite-code failed: %d %s", patchInvite.Code, patchInvite.Body.String())
	}

	// 3. Student 1 joins (uses=1); Student 1 joins again -> alreadyEnrolled=true; Student 3 joins (uses=2);
	// then update maxUses=2 is exhausted -> test limit with a 4th student
	join1 := env.doJSON(http.MethodPost, "/api/classes/join", map[string]any{"code": inviteCode}, student1Token)
	if join1.Code != http.StatusOK {
		t.Fatalf("student1 join failed: %d %s", join1.Code, join1.Body.String())
	}
	join1Again := env.doJSON(http.MethodPost, "/api/classes/join", map[string]any{"code": inviteCode}, student1Token)
	if join1Again.Code != http.StatusOK || decodeJSONMap(t, join1Again)["alreadyEnrolled"] != true {
		t.Fatalf("expected alreadyEnrolled=true, got %d %s", join1Again.Code, join1Again.Body.String())
	}
	// Tighten maxUses to 1 so student3 hits INVITE_LIMIT_REACHED
	if r := env.doJSON(http.MethodPatch, "/api/classes/"+classID+"/invite-code", map[string]any{"maxUses": 1}, teacherToken); r.Code != http.StatusOK {
		t.Fatalf("PATCH maxUses=1 failed: %d", r.Code)
	}
	join3 := env.doJSON(http.MethodPost, "/api/classes/join", map[string]any{"code": inviteCode}, student3Token)
	if join3.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 when maxUses reached, got %d %s", join3.Code, join3.Body.String())
	}

	// 4. Rotate invite code
	rotRec := env.doJSON(http.MethodPost, "/api/classes/"+classID+"/invite-code/rotate", map[string]any{}, teacherToken)
	if rotRec.Code != http.StatusOK {
		t.Fatalf("rotate invite-code failed: %d %s", rotRec.Code, rotRec.Body.String())
	}
	newCode := decodeJSONMap(t, rotRec)["inviteCode"].(map[string]any)["code"].(string)
	if newCode == inviteCode {
		t.Fatalf("expected rotated invite code to differ from old code")
	}

	// 5. Batch import emails (student1 already enrolled, student2 added, unknown email creates unclaimed placeholder student)
	batchRec := env.doJSON(http.MethodPost, "/api/classes/"+classID+"/students/import", map[string]any{
		"emails": []string{"cls_s1@school.edu", "cls_s2@school.edu", "nobody@school.edu"},
	}, teacherToken)
	if batchRec.Code != http.StatusOK {
		t.Fatalf("batch import failed: %d %s", batchRec.Code, batchRec.Body.String())
	}
	batchBody := decodeJSONMap(t, batchRec)
	if len(batchBody["added"].([]any)) != 2 || len(batchBody["unclaimedCreated"].([]any)) != 1 || len(batchBody["alreadyEnrolled"].([]any)) != 1 || len(batchBody["notFound"].([]any)) != 0 {
		t.Fatalf("unexpected batch import summary: %+v", batchBody)
	}

	// 6. List roster (student1 + student2 + unclaimed nobody@school.edu)
	rosterRec := env.doJSON(http.MethodGet, "/api/classes/"+classID+"/students", nil, teacherToken)
	if rosterRec.Code != http.StatusOK {
		t.Fatalf("GET students failed: %d %s", rosterRec.Code, rosterRec.Body.String())
	}
	if len(decodeJSONMap(t, rosterRec)["students"].([]any)) != 3 {
		t.Fatalf("expected 3 students in roster, got %s", rosterRec.Body.String())
	}

	// 7. Remove student2 and verify audit log persisted in PostgreSQL
	remRec := env.doJSON(http.MethodDelete, "/api/classes/"+classID+"/students/"+student2ID, nil, teacherToken)
	if remRec.Code != http.StatusOK {
		t.Fatalf("DELETE student failed: %d %s", remRec.Code, remRec.Body.String())
	}
	var auditCount int
	if err := env.pool.QueryRow(context.Background(), `SELECT COUNT(*) FROM class_roster_audit_logs WHERE class_id = $1`, classID).Scan(&auditCount); err != nil {
		t.Fatalf("query audit logs: %v", err)
	}
	if auditCount < 2 {
		t.Fatalf("expected at least 2 audit logs (batch_import + remove), got %d", auditCount)
	}

	// 8. Student 1 sees class in GET /api/classes; Student 2 does not
	s1Classes := decodeJSONMap(t, env.doJSON(http.MethodGet, "/api/classes", nil, student1Token))["classes"].([]any)
	s2Classes := decodeJSONMap(t, env.doJSON(http.MethodGet, "/api/classes", nil, student2Token))["classes"].([]any)
	if len(s1Classes) != 1 || len(s2Classes) != 0 {
		t.Fatalf("unexpected student class visibility: s1=%d s2=%d", len(s1Classes), len(s2Classes))
	}
	_ = student1ID
}

func (e *phase2AEnv) doMultipartUpload(category, filename, contentType string, content []byte, token string) *httptest.ResponseRecorder {
	return e.doMultipartUploadWithScope(category, "", filename, contentType, content, token)
}

func (e *phase2AEnv) doMultipartUploadWithScope(category, scopeID, filename, contentType string, content []byte, token string) *httptest.ResponseRecorder {
	e.t.Helper()
	var mpBuf bytes.Buffer
	writer := multipart.NewWriter(&mpBuf)
	_ = writer.WriteField("category", category)
	if scopeID != "" {
		_ = writer.WriteField("scopeId", scopeID)
	}
	h := make(map[string][]string)
	h["Content-Disposition"] = []string{fmt.Sprintf(`form-data; name="file"; filename="%s"`, filename)}
	h["Content-Type"] = []string{contentType}
	part, err := writer.CreatePart(h)
	if err != nil {
		e.t.Fatalf("CreatePart: %v", err)
	}
	_, _ = part.Write(content)
	_ = writer.Close()

	mpReq := httptest.NewRequest(http.MethodPost, "/api/storage/upload", &mpBuf)
	mpReq.Header.Set("Content-Type", writer.FormDataContentType())
	mpReq.Header.Set("Authorization", "Bearer "+token)
	mpRec := httptest.NewRecorder()
	e.engine.ServeHTTP(mpRec, mpReq)
	return mpRec
}

func TestPhase2A_StorageRBACAndUploadDownload(t *testing.T) {
	env := setupPhase2AEnv(t)

	_, teacherToken, _ := env.registerUser("st_t1@school.edu", "Pass1234!", "存储老师", "teacher")
	_, student1Token, _ := env.registerUser("st_s1@school.edu", "Pass1234!", "存储学生1", "student")
	_, student2Token, _ := env.registerUser("st_s2@school.edu", "Pass1234!", "存储学生2", "student")

	// 1. Student cannot upload to lesson-materials -> 403
	forbidRec := env.doJSON(http.MethodPost, "/api/storage/upload", map[string]any{
		"category":    "lesson-materials",
		"filename":    "notes.md",
		"contentType": "text/markdown",
		"content":     "# Notes",
	}, student1Token)
	if forbidRec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for student uploading lesson-materials, got %d: %s", forbidRec.Code, forbidRec.Body.String())
	}

	// 2. Non-image multipart upload to mistake-photos -> 400
	badImgRec := env.doMultipartUpload("mistake-photos", "not-image.txt", "text/plain", []byte("hello"), student1Token)
	if badImgRec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for non-image mistake-photos, got %d: %s", badImgRec.Code, badImgRec.Body.String())
	}

	// 3. Student 1 uploads mistake photo via multipart/form-data (must be a valid PNG for EXIF sanitization)
	img := image.NewRGBA(image.Rect(0, 0, 1, 1))
	img.Set(0, 0, color.RGBA{R: 255, G: 0, B: 0, A: 255})
	var pngBuf bytes.Buffer
	if err := png.Encode(&pngBuf, img); err != nil {
		t.Fatalf("encode test png: %v", err)
	}
	pngBytes := pngBuf.Bytes()
	up1 := env.doMultipartUpload("mistake-photos", "q1.png", "image/png", pngBytes, student1Token)
	if up1.Code != http.StatusCreated {
		t.Fatalf("student1 upload mistake-photos failed: %d %s", up1.Code, up1.Body.String())
	}
	objKey := decodeJSONMap(t, up1)["object"].(map[string]any)["key"].(string)

	// Student 1 can download inline with disposition=inline; Student 2 gets 403; Teacher gets 403
	dlSelf := env.doJSON(http.MethodGet, "/api/storage/download?key="+url.QueryEscape(objKey)+"&disposition=inline", nil, student1Token)
	if dlSelf.Code != http.StatusOK {
		t.Fatalf("student1 download failed: status=%d len=%d", dlSelf.Code, dlSelf.Body.Len())
	}
	decodedImg, err := png.Decode(bytes.NewReader(dlSelf.Body.Bytes()))
	if err != nil || decodedImg.Bounds().Dx() != 1 || decodedImg.Bounds().Dy() != 1 {
		t.Fatalf("student1 downloaded image is not a valid 1x1 PNG: err=%v len=%d", err, dlSelf.Body.Len())
	}
	if !strings.Contains(dlSelf.Header().Get("Content-Disposition"), "inline") {
		t.Fatalf("expected inline Content-Disposition for image with disposition=inline, got %q", dlSelf.Header().Get("Content-Disposition"))
	}
	dlOther := env.doJSON(http.MethodGet, "/api/storage/download?key="+url.QueryEscape(objKey), nil, student2Token)
	if dlOther.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for cross-student mistake-photo download, got %d", dlOther.Code)
	}
	dlTeacher := env.doJSON(http.MethodGet, "/api/storage/download?key="+url.QueryEscape(objKey), nil, teacherToken)
	if dlTeacher.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for non-owner teacher downloading mistake-photo, got %d", dlTeacher.Code)
	}

	// 4. Teacher uploads unscoped lesson-material via multipart/form-data (default-deny for unrelated students)
	mpRec := env.doMultipartUpload("lesson-materials", "syllabus.txt", "text/plain", []byte("Week 1: Limits and Derivatives"), teacherToken)
	if mpRec.Code != http.StatusCreated {
		t.Fatalf("multipart upload failed: %d %s", mpRec.Code, mpRec.Body.String())
	}
	lessonKey := decodeJSONMap(t, mpRec)["object"].(map[string]any)["key"].(string)
	dlUnscoped := env.doJSON(http.MethodGet, "/api/storage/download?key="+url.QueryEscape(lessonKey)+"&disposition=attachment", nil, student1Token)
	if dlUnscoped.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for unrelated student downloading unscoped lesson-material, got %d", dlUnscoped.Code)
	}

	// 4b. Teacher creates a class, enrolls student1, and uploads class-scoped lesson-material
	clsRec := env.doJSON(http.MethodPost, "/api/classes", map[string]any{
		"stage":        "middle",
		"gradeLevel":   8,
		"className":    "八年级存储测试班",
		"classNameEn":  "Grade 8 Storage Test",
		"subject":      "math",
		"academicYear": "2026-2027",
	}, teacherToken)
	if clsRec.Code != http.StatusCreated {
		t.Fatalf("create class failed: %d %s", clsRec.Code, clsRec.Body.String())
	}
	clsMap := decodeJSONMap(t, clsRec)["class"].(map[string]any)
	classID := clsMap["id"].(string)
	inviteCode := clsMap["inviteCode"].(string)
	joinRec := env.doJSON(http.MethodPost, "/api/classes/join", map[string]any{"code": inviteCode}, student1Token)
	if joinRec.Code != http.StatusOK {
		t.Fatalf("student1 join class failed: %d %s", joinRec.Code, joinRec.Body.String())
	}

	mpClassRec := env.doMultipartUploadWithScope("lesson-materials", classID, "syllabus-class.txt", "text/plain", []byte("Week 1: Limits and Derivatives"), teacherToken)
	if mpClassRec.Code != http.StatusCreated {
		t.Fatalf("class-scoped multipart upload failed: %d %s", mpClassRec.Code, mpClassRec.Body.String())
	}
	classLessonKey := decodeJSONMap(t, mpClassRec)["object"].(map[string]any)["key"].(string)
	dlLesson := env.doJSON(http.MethodGet, "/api/storage/download?key="+url.QueryEscape(classLessonKey)+"&disposition=attachment", nil, student1Token)
	if dlLesson.Code != http.StatusOK {
		t.Fatalf("enrolled student download class-scoped lesson-material failed: %d %s", dlLesson.Code, dlLesson.Body.String())
	}
	if !strings.Contains(dlLesson.Header().Get("Content-Disposition"), "attachment") {
		t.Fatalf("expected attachment Content-Disposition when disposition=attachment, got %q", dlLesson.Header().Get("Content-Disposition"))
	}
	dlNonMember := env.doJSON(http.MethodGet, "/api/storage/download?key="+url.QueryEscape(classLessonKey)+"&disposition=attachment", nil, student2Token)
	if dlNonMember.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for non-member student downloading class-scoped lesson-material, got %d", dlNonMember.Code)
	}

	// 5. Teacher uploads lesson-material via JSON
	jsonUp := env.doJSON(http.MethodPost, "/api/storage/upload", map[string]any{
		"category":    "lesson-materials",
		"filename":    "outline.md",
		"contentType": "text/markdown",
		"content":     "# Chapter 1",
	}, teacherToken)
	if jsonUp.Code != http.StatusCreated {
		t.Fatalf("JSON upload failed: %d %s", jsonUp.Code, jsonUp.Body.String())
	}
}

func TestPhase2A_TimetableAttendanceAndLeaveRequests(t *testing.T) {
	env := setupPhase2AEnv(t)

	teacherID, teacherToken, _ := env.registerUser("tt_t1@school.edu", "Pass1234!", "王老师", "teacher")
	studentID, studentToken, _ := env.registerUser("tt_s1@school.edu", "Pass1234!", "赵同学", "student")
	_, parentToken, _ := env.registerUser("tt_p1@school.edu", "Pass1234!", "赵家长", "parent")
	_, outsiderParentToken, _ := env.registerUser("tt_p2@school.edu", "Pass1234!", "外校家长", "parent")

	// Setup class, enroll student, link parent
	cls1 := decodeJSONMap(t, env.doJSON(http.MethodPost, "/api/classes", map[string]any{
		"gradeLevel": 11,
		"className":  "高二(1)班",
	}, teacherToken))["class"].(map[string]any)["id"].(string)
	cls2 := decodeJSONMap(t, env.doJSON(http.MethodPost, "/api/classes", map[string]any{
		"gradeLevel": 11,
		"className":  "高二(2)班",
	}, teacherToken))["class"].(map[string]any)["id"].(string)

	if r := env.doJSON(http.MethodPost, "/api/classes/"+cls1+"/students/import", map[string]any{
		"emails": []string{"tt_s1@school.edu"},
	}, teacherToken); r.Code != http.StatusOK {
		t.Fatalf("enroll student failed: %d %s", r.Code, r.Body.String())
	}

	linkCode := decodeJSONMap(t, env.doJSON(http.MethodPost, "/api/parent-links/codes", map[string]any{}, studentToken))["linkCode"].(map[string]any)["code"].(string)
	if r := env.doJSON(http.MethodPost, "/api/parent-links/redeem", map[string]any{"code": linkCode}, parentToken); r.Code != http.StatusOK {
		t.Fatalf("redeem parent link failed: %d %s", r.Code, r.Body.String())
	}

	// 1. Timetable create slot -> 201
	slot1Rec := env.doJSON(http.MethodPost, "/api/classes/"+cls1+"/timetable", map[string]any{
		"dayOfWeek":     "Mon",
		"startTime":     "08:00",
		"endTime":       "08:45",
		"subject":       "数学",
		"room":          "A-101",
		"teacherUserId": teacherID,
	}, teacherToken)
	if slot1Rec.Code != http.StatusCreated {
		t.Fatalf("create timetable slot failed: %d %s", slot1Rec.Code, slot1Rec.Body.String())
	}
	slot1ID := decodeJSONMap(t, slot1Rec)["slot"].(map[string]any)["id"].(string)

	// 2. 3D conflict on teacher & room in cls2 -> 409 TIMETABLE_CONFLICT
	conflictRec := env.doJSON(http.MethodPost, "/api/classes/"+cls2+"/timetable", map[string]any{
		"dayOfWeek":     "Mon",
		"startTime":     "08:15",
		"endTime":       "09:00",
		"subject":       "物理",
		"room":          "a-101",
		"teacherUserId": teacherID,
	}, teacherToken)
	if conflictRec.Code != http.StatusConflict {
		t.Fatalf("expected 409 on timetable 3D conflict, got %d %s", conflictRec.Code, conflictRec.Body.String())
	}

	// 3. Student and linked parent can read timetable; outsider parent gets 403
	if r := env.doJSON(http.MethodGet, "/api/classes/"+cls1+"/timetable", nil, studentToken); r.Code != http.StatusOK {
		t.Fatalf("student read timetable failed: %d", r.Code)
	}
	if r := env.doJSON(http.MethodGet, "/api/classes/"+cls1+"/timetable", nil, parentToken); r.Code != http.StatusOK {
		t.Fatalf("linked parent read timetable failed: %d", r.Code)
	}
	if r := env.doJSON(http.MethodGet, "/api/classes/"+cls1+"/timetable", nil, outsiderParentToken); r.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for outsider parent reading timetable, got %d", r.Code)
	}

	// 4. Bulk save with replaceClassIds + school timetable query + quota allocation
	bulkRec := env.doJSON(http.MethodPost, "/api/school/timetable/bulk", map[string]any{
		"replaceClassIds": []string{cls1},
		"slots": []map[string]any{
			{
				"classId":       cls1,
				"dayOfWeek":     "Tue",
				"startTime":     "09:00",
				"endTime":       "09:45",
				"subject":       "英语",
				"room":          "B-202",
				"teacherUserId": teacherID,
			},
		},
	}, teacherToken)
	if bulkRec.Code != http.StatusCreated {
		t.Fatalf("bulk timetable save failed: %d %s", bulkRec.Code, bulkRec.Body.String())
	}
	schoolTT := env.doJSON(http.MethodGet, "/api/school/timetable?teacherUserId="+teacherID, nil, teacherToken)
	if schoolTT.Code != http.StatusOK || len(decodeJSONMap(t, schoolTT)["slots"].([]any)) != 1 {
		t.Fatalf("unexpected school timetable response: %d %s", schoolTT.Code, schoolTT.Body.String())
	}
	quotaRec := env.doJSON(http.MethodPost, "/api/school/timetable/allocate-quotas", map[string]any{
		"teachers": []map[string]any{
			{"teacherId": teacherID, "maxWeeklyPeriods": 10, "preferredSubjects": []string{"数学"}},
		},
		"requirements": []map[string]any{
			{"classId": cls1, "subject": "数学", "weeklyPeriods": 4, "eligibleTeacherIds": []string{teacherID}},
		},
	}, teacherToken)
	if quotaRec.Code != http.StatusOK || decodeJSONMap(t, quotaRec)["feasible"] != true {
		t.Fatalf("quota allocation failed: %d %s", quotaRec.Code, quotaRec.Body.String())
	}
	_ = slot1ID

	// 5. Attendance bulk upsert (present on 2026-05-04, absent on 2026-05-05)
	attUp1 := env.doJSON(http.MethodPost, "/api/classes/"+cls1+"/attendance/bulk", map[string]any{
		"recordDate": "2026-05-04",
		"records": []map[string]any{
			{"studentUserId": studentID, "status": "present"},
		},
	}, teacherToken)
	if attUp1.Code != http.StatusOK {
		t.Fatalf("attendance upsert 1 failed: %d %s", attUp1.Code, attUp1.Body.String())
	}
	attUp2 := env.doJSON(http.MethodPost, "/api/classes/"+cls1+"/attendance/bulk", map[string]any{
		"recordDate": "2026-05-05",
		"records": []map[string]any{
			{"studentUserId": studentID, "status": "absent", "note": "未到校"},
		},
	}, teacherToken)
	if attUp2.Code != http.StatusOK {
		t.Fatalf("attendance upsert 2 failed: %d %s", attUp2.Code, attUp2.Body.String())
	}
	attGet := env.doJSON(http.MethodGet, "/api/classes/"+cls1+"/attendance?fromDate=2026-05-04&toDate=2026-05-05", nil, teacherToken)
	if attGet.Code != http.StatusOK || len(decodeJSONMap(t, attGet)["records"].([]any)) != 2 {
		t.Fatalf("attendance range query failed: %d %s", attGet.Code, attGet.Body.String())
	}

	// Verify guardian notification was created for absent anomaly
	var notifCount int
	if err := env.pool.QueryRow(context.Background(), `SELECT COUNT(*) FROM notifications WHERE category = 'attendance'`).Scan(&notifCount); err != nil {
		t.Fatalf("query notifications: %v", err)
	}
	if notifCount < 1 {
		t.Fatalf("expected attendance anomaly notification for guardian, got %d", notifCount)
	}

	// 6. Parent creates leave request covering 2026-05-04..2026-05-05 -> Teacher approves -> syncs excused & reports overwrittenPresentDays=1
	leaveCreate := env.doJSON(http.MethodPost, "/api/parent/children/"+studentID+"/leave-requests", map[string]any{
		"leaveType": "sick",
		"startDate": "2026-05-04",
		"endDate":   "2026-05-05",
		"reason":    "发烧就医",
	}, parentToken)
	if leaveCreate.Code != http.StatusCreated {
		t.Fatalf("create leave request failed: %d %s", leaveCreate.Code, leaveCreate.Body.String())
	}
	leaveID := decodeJSONMap(t, leaveCreate)["leaveRequest"].(map[string]any)["id"].(string)

	// Teacher approves leave request
	reviewRec := env.doJSON(http.MethodPatch, "/api/classes/"+cls1+"/leave-requests/"+leaveID+"/review", map[string]any{
		"decision":   "approved",
		"reviewNote": "同意请假，注意休息",
	}, teacherToken)
	if reviewRec.Code != http.StatusOK {
		t.Fatalf("review leave request failed: %d %s", reviewRec.Code, reviewRec.Body.String())
	}
	reviewBody := decodeJSONMap(t, reviewRec)
	if int(reviewBody["syncedAttendanceDays"].(float64)) != 2 {
		t.Fatalf("expected syncedAttendanceDays=2, got %+v", reviewBody)
	}
	if int(reviewBody["overwrittenPresentDays"].(float64)) != 1 {
		t.Fatalf("expected overwrittenPresentDays=1, got %+v", reviewBody)
	}

	// Duplicate review -> 409
	dupReview := env.doJSON(http.MethodPatch, "/api/classes/"+cls1+"/leave-requests/"+leaveID+"/review", map[string]any{
		"decision": "rejected",
	}, teacherToken)
	if dupReview.Code != http.StatusConflict {
		t.Fatalf("expected 409 on duplicate leave review, got %d", dupReview.Code)
	}

	// Parent cancel after review -> 409
	cancelAfter := env.doJSON(http.MethodPatch, "/api/parent/children/"+studentID+"/leave-requests/"+leaveID+"/cancel", map[string]any{}, parentToken)
	if cancelAfter.Code != http.StatusConflict {
		t.Fatalf("expected 409 when cancelling already-reviewed leave request, got %d", cancelAfter.Code)
	}

	// Verify attendance records are now excused for both days
	var excusedCount int
	if err := env.pool.QueryRow(context.Background(),
		`SELECT COUNT(*) FROM attendance_records WHERE class_id = $1 AND student_user_id = $2 AND status = 'excused'`,
		cls1, studentID,
	).Scan(&excusedCount); err != nil {
		t.Fatalf("query excused attendance: %v", err)
	}
	if excusedCount != 2 {
		t.Fatalf("expected 2 excused attendance records after leave approval, got %d", excusedCount)
	}
}
