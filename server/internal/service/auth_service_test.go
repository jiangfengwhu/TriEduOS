package service

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/observability"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

type fakeAuthStore struct {
	AuthStore
	mu             sync.Mutex
	usersByID      map[string]*auth.AuthUser
	usersByEmail   map[string]*auth.AuthUser
	tokensByHash   map[string]*repository.PasswordResetRow
	credentials    map[string]auth.PasswordHashResult
	revokedUserIDs []string
}

func newFakeAuthStore(users ...*auth.AuthUser) *fakeAuthStore {
	s := &fakeAuthStore{
		usersByID:    make(map[string]*auth.AuthUser),
		usersByEmail: make(map[string]*auth.AuthUser),
		tokensByHash: make(map[string]*repository.PasswordResetRow),
		credentials:  make(map[string]auth.PasswordHashResult),
	}
	for _, u := range users {
		cp := *u
		cp.IsDemo = auth.IsDemoUserID(cp.ID)
		s.usersByID[cp.ID] = &cp
		s.usersByEmail[strings.ToLower(cp.Email)] = &cp
	}
	return s
}

func (f *fakeAuthStore) FindActiveUserByEmail(_ context.Context, lowerEmail string) (*auth.AuthUser, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	u, ok := f.usersByEmail[lowerEmail]
	if !ok {
		return nil, nil
	}
	cp := *u
	return &cp, nil
}

func (f *fakeAuthStore) FindActiveUserByID(_ context.Context, userID string) (*auth.AuthUser, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	u, ok := f.usersByID[userID]
	if !ok {
		return nil, nil
	}
	cp := *u
	return &cp, nil
}

func (f *fakeAuthStore) CreatePasswordResetToken(_ context.Context, id, userID, tokenHash string, expiresAt time.Time) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.tokensByHash[tokenHash] = &repository.PasswordResetRow{
		ID:        id,
		UserID:    userID,
		ExpiresAt: expiresAt,
	}
	return nil
}

func (f *fakeAuthStore) ReplacePasswordResetToken(_ context.Context, id, userID, tokenHash string, now, expiresAt time.Time) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	usedAt := now
	for _, row := range f.tokensByHash {
		if row.UserID == userID && row.UsedAt == nil {
			t := usedAt
			row.UsedAt = &t
		}
	}
	f.tokensByHash[tokenHash] = &repository.PasswordResetRow{
		ID:        id,
		UserID:    userID,
		ExpiresAt: expiresAt,
	}
	return nil
}

func (f *fakeAuthStore) FindPasswordResetToken(_ context.Context, tokenHash string) (*repository.PasswordResetRow, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	row, ok := f.tokensByHash[tokenHash]
	if !ok {
		return nil, nil
	}
	cp := *row
	return &cp, nil
}

func (f *fakeAuthStore) CompletePasswordReset(_ context.Context, resetID, userID string, cred auth.PasswordHashResult, now time.Time) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	for _, row := range f.tokensByHash {
		if row.ID == resetID {
			if row.UsedAt != nil || !row.ExpiresAt.After(now) {
				return repository.ErrResetTokenAlreadyUsedOrExpired
			}
			t := now
			row.UsedAt = &t
			f.credentials[userID] = cred
			f.revokedUserIDs = append(f.revokedUserIDs, userID)
			return nil
		}
	}
	return repository.ErrResetTokenAlreadyUsedOrExpired
}

type fakeClassAuthzStore struct {
	allowed map[string]bool // key: teacherID + ":" + studentID
}

func (f *fakeClassAuthzStore) IsTeacherOfStudent(_ context.Context, user *auth.AuthUser, studentID string) (bool, error) {
	if user == nil {
		return false, nil
	}
	if user.Role == "admin" {
		return true, nil
	}
	return f.allowed[user.ID+":"+studentID], nil
}

func assertAppError(t *testing.T, err error, wantStatus int, wantCode string) {
	t.Helper()
	if err == nil {
		t.Fatalf("expected error (%d %s), got nil", wantStatus, wantCode)
	}
	appErr, ok := errors.AsType[*apierror.AppError](err)
	if !ok {
		t.Fatalf("expected *apierror.AppError, got %T: %v", err, err)
	}
	if appErr.Status != wantStatus || appErr.Code != wantCode {
		t.Fatalf("expected (%d %s), got (%d %s: %s)", wantStatus, wantCode, appErr.Status, appErr.Code, appErr.Message)
	}
}

func TestRequestPasswordResetAntiEnumerationAndRateLimit(t *testing.T) {
	activeUser := &auth.AuthUser{
		ID:              "usr_stu_01",
		SchoolID:        "sch_01",
		Email:           "student@school.edu",
		DisplayName:     "陈同学",
		Role:            "student",
		PreferredLocale: "zh-CN",
	}
	demoStudentCopy := auth.DemoUsersByRole["student"]
	demoUser := &demoStudentCopy

	store := newFakeAuthStore(activeUser, demoUser)
	svc := NewAuthServiceWithStores(store, &fakeClassAuthzStore{})

	// Unknown email -> silently succeeds without issuing token
	res, err := svc.RequestPasswordReset(context.Background(), "unknown@school.edu", "10.0.0.1")
	if err != nil {
		t.Fatalf("unexpected error for unknown email: %v", err)
	}
	if res.Issued || res.Token != "" {
		t.Fatalf("expected Issued=false for unknown email")
	}

	// Demo account -> silently succeeds without issuing token
	res, err = svc.RequestPasswordReset(context.Background(), demoUser.Email, "10.0.0.2")
	if err != nil {
		t.Fatalf("unexpected error for demo email: %v", err)
	}
	if res.Issued || res.Token != "" {
		t.Fatalf("expected Issued=false for demo account")
	}

	// Active account -> issues token and hits 5/15min rate limit on 6th call
	for i := range 5 {
		r, reqErr := svc.RequestPasswordReset(context.Background(), "student@school.edu", "")
		if reqErr != nil {
			t.Fatalf("attempt %d failed unexpectedly: %v", i+1, reqErr)
		}
		if !r.Issued || r.Token == "" || r.PreferredLocale != "zh-CN" {
			t.Fatalf("attempt %d expected issued token with locale zh-CN", i+1)
		}
	}
	_, err = svc.RequestPasswordReset(context.Background(), "student@school.edu", "")
	assertAppError(t, err, http.StatusTooManyRequests, "RATE_LIMITED")
}

func TestIssueStudentPasswordResetTokenAuthzLifecycleAndAudit(t *testing.T) {
	teacherA := &auth.AuthUser{ID: "usr_teacher_a", SchoolID: "sch_1", Role: "teacher", DisplayName: "张老师"}
	teacherB := &auth.AuthUser{ID: "usr_teacher_b", SchoolID: "sch_1", Role: "teacher", DisplayName: "李老师"}
	adminSchool1 := &auth.AuthUser{ID: "usr_admin_1", SchoolID: "sch_1", Role: "admin", DisplayName: "教务主任"}
	adminSchool2 := &auth.AuthUser{ID: "usr_admin_2", SchoolID: "sch_2", Role: "admin", DisplayName: "他校管理员"}
	parent := &auth.AuthUser{ID: "usr_parent_1", SchoolID: "sch_1", Role: "parent", DisplayName: "家长"}
	student1 := &auth.AuthUser{
		ID:            "usr_stu_1",
		SchoolID:      "sch_1",
		Email:         "stu1@school.edu",
		DisplayName:   "张明",
		DisplayNameEn: "Ming Zhang",
		Role:          "student",
	}
	demoStudentCopy := auth.DemoUsersByRole["student"]
	demoStudent := &demoStudentCopy

	store := newFakeAuthStore(teacherA, teacherB, adminSchool1, adminSchool2, parent, student1, demoStudent)
	classAuthz := &fakeClassAuthzStore{
		allowed: map[string]bool{
			"usr_teacher_a:usr_stu_1": true,
		},
	}

	svc := NewAuthServiceWithStores(store, classAuthz)
	var audits []StudentPasswordResetAuditEntry
	svc.onResetAudit = func(entry StudentPasswordResetAuditEntry) {
		audits = append(audits, entry)
	}

	// 1. Cross-class teacher -> 403 FORBIDDEN
	_, err := svc.IssueStudentPasswordResetToken(context.Background(), teacherB, student1.ID, "https://eduos.example.com")
	assertAppError(t, err, http.StatusForbidden, "FORBIDDEN")

	// 2. Parent -> 403 FORBIDDEN
	_, err = svc.IssueStudentPasswordResetToken(context.Background(), parent, student1.ID, "https://eduos.example.com")
	assertAppError(t, err, http.StatusForbidden, "FORBIDDEN")

	// 3. Target is teacher (non-student) -> 403 FORBIDDEN
	_, err = svc.IssueStudentPasswordResetToken(context.Background(), adminSchool1, teacherA.ID, "https://eduos.example.com")
	assertAppError(t, err, http.StatusForbidden, "FORBIDDEN")

	// 4. Demo student -> 403 DEMO_ACCOUNT_RESTRICTED
	_, err = svc.IssueStudentPasswordResetToken(context.Background(), adminSchool1, demoStudent.ID, "https://eduos.example.com")
	assertAppError(t, err, http.StatusForbidden, "DEMO_ACCOUNT_RESTRICTED")

	// 5. Admin from another school -> 403 FORBIDDEN
	_, err = svc.IssueStudentPasswordResetToken(context.Background(), adminSchool2, student1.ID, "https://eduos.example.com")
	assertAppError(t, err, http.StatusForbidden, "FORBIDDEN")

	// 6. Homeroom teacher issues token #1
	first, err := svc.IssueStudentPasswordResetToken(context.Background(), teacherA, student1.ID, "https://eduos.example.com")
	if err != nil {
		t.Fatalf("expected teacherA to issue token, got %v", err)
	}
	if first.Token == "" || !strings.HasPrefix(first.ResetURL, "https://eduos.example.com/#resetToken=") || first.ExpiresInMinutes != 30 {
		t.Fatalf("unexpected first issued payload: %+v", first)
	}
	if len(audits) != 1 || audits[0].ActorID != teacherA.ID || audits[0].TargetStudentID != student1.ID {
		t.Fatalf("expected audit entry for first token, got %+v", audits)
	}

	// 7. Same-school admin issues token #2 -> invalidates token #1
	second, err := svc.IssueStudentPasswordResetToken(context.Background(), adminSchool1, student1.ID, "https://eduos.example.com")
	if err != nil {
		t.Fatalf("expected adminSchool1 to issue token, got %v", err)
	}
	if second.Token == first.Token {
		t.Fatalf("expected distinct reset tokens")
	}

	// Token #1 must now be invalid (invalidated when token #2 was issued)
	err = svc.ResetPassword(context.Background(), first.Token, "NewSecurePass123!")
	assertAppError(t, err, http.StatusBadRequest, "INVALID_RESET_TOKEN")

	// Token #2 succeeds, revokes sessions, and cannot be reused
	if err := svc.ResetPassword(context.Background(), second.Token, "NewSecurePass123!"); err != nil {
		t.Fatalf("expected second token to reset password, got %v", err)
	}
	if len(store.revokedUserIDs) != 1 || store.revokedUserIDs[0] != student1.ID {
		t.Fatalf("expected active sessions revoked for %s, got %+v", student1.ID, store.revokedUserIDs)
	}
	err = svc.ResetPassword(context.Background(), second.Token, "AnotherPass123!")
	assertAppError(t, err, http.StatusBadRequest, "INVALID_RESET_TOKEN")

	// 8. Per-student rate limit (2 already issued, 3 more allowed, 6th returns 429)
	for i := range 3 {
		if _, err := svc.IssueStudentPasswordResetToken(context.Background(), teacherA, student1.ID, "https://eduos.example.com"); err != nil {
			t.Fatalf("rate limit warmup %d failed: %v", i+1, err)
		}
	}
	_, err = svc.IssueStudentPasswordResetToken(context.Background(), teacherA, student1.ID, "https://eduos.example.com")
	assertAppError(t, err, http.StatusTooManyRequests, "RATE_LIMITED")
}

func TestResetPasswordConcurrentReplayAllowsOnlySingleSuccess(t *testing.T) {
	student := &auth.AuthUser{
		ID:          "usr_stu_replay",
		SchoolID:    "sch_1",
		Email:       "replay@school.edu",
		DisplayName: "重放测试",
		Role:        "student",
	}
	store := newFakeAuthStore(student)
	svc := NewAuthServiceWithStores(store, &fakeClassAuthzStore{})
	// Disable service-layer reset rate limiter so all 8 concurrent workers race against the atomic token replay guard.
	svc.resetConfirmRateLimiter = nil

	res, err := svc.RequestPasswordReset(context.Background(), student.Email, "10.0.0.1")
	if err != nil || !res.Issued || res.Token == "" {
		t.Fatalf("RequestPasswordReset failed: res=%+v err=%v", res, err)
	}

	const workers = 8
	results := make(chan error, workers)
	var wg sync.WaitGroup
	start := make(chan struct{})
	for range workers {
		wg.Go(func() {
			<-start
			results <- svc.ResetPassword(context.Background(), res.Token, "NewStrongPass#2026")
		})
	}
	close(start)
	wg.Wait()
	close(results)

	successes := 0
	failures := 0
	for rErr := range results {
		if rErr == nil {
			successes++
		} else {
			assertAppError(t, rErr, http.StatusBadRequest, "INVALID_RESET_TOKEN")
			failures++
		}
	}
	if successes != 1 || failures != workers-1 {
		t.Fatalf("expected exactly 1 success and %d failures under concurrent replay, got successes=%d failures=%d", workers-1, successes, failures)
	}
}

func (f *fakeAuthStore) EmailExists(_ context.Context, lowerEmail string) (bool, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	_, ok := f.usersByEmail[lowerEmail]
	return ok, nil
}

func (f *fakeAuthStore) EnsureDefaultSchool(_ context.Context) (string, error) {
	return "sch_default", nil
}

func (f *fakeAuthStore) CreateUserWithCredentials(_ context.Context, user auth.AuthUser, _ string, cred auth.PasswordHashResult) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	cp := user
	f.usersByID[cp.ID] = &cp
	f.usersByEmail[strings.ToLower(cp.Email)] = &cp
	f.credentials[cp.ID] = cred
	return nil
}

func (f *fakeAuthStore) CreateSession(_ context.Context, _, _, _ string, _ time.Time) error {
	return nil
}

func TestAuthService_RegisterBlocksPublicTeacherSelfRegistration(t *testing.T) {
	store := newFakeAuthStore()
	svc := NewAuthServiceWithStores(store, &fakeClassAuthzStore{})

	// 1. Public teacher self-registration must be rejected with 403 TEACHER_REGISTRATION_DISABLED
	_, _, err := svc.Register(context.Background(), RegisterInput{
		Email:       "external-teacher@example.com",
		Password:    "StrongPass123!",
		DisplayName: "外部教师",
		Role:        "teacher",
	})
	assertAppError(t, err, http.StatusForbidden, "TEACHER_REGISTRATION_DISABLED")

	// 2. Admin role must be rejected with 400 INVALID_ROLE
	_, _, err = svc.Register(context.Background(), RegisterInput{
		Email:       "external-admin@example.com",
		Password:    "StrongPass123!",
		DisplayName: "外部管理员",
		Role:        "admin",
	})
	assertAppError(t, err, http.StatusBadRequest, "INVALID_ROLE")

	// 3. Student and parent self-registration remain allowed
	for _, tc := range []struct {
		email string
		role  string
	}{
		{"new-student@example.com", "student"},
		{"new-parent@example.com", "parent"},
	} {
		user, token, regErr := svc.Register(context.Background(), RegisterInput{
			Email:       tc.email,
			Password:    "StrongPass123!",
			DisplayName: "新用户",
			Role:        tc.role,
		})
		if regErr != nil {
			t.Fatalf("expected %s self-registration to succeed, got %v", tc.role, regErr)
		}
		if user == nil || user.Role != tc.role || user.SchoolID != "sch_default" || token == "" {
			t.Fatalf("unexpected registered user/token for %s: user=%+v tokenEmpty=%v", tc.role, user, token == "")
		}
	}
}

func (f *fakeAuthStore) FindUserWithCredentialsByEmail(_ context.Context, lowerEmail string) (*repository.UserWithCredentials, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	u, ok := f.usersByEmail[lowerEmail]
	if !ok {
		return nil, nil
	}
	cred := f.credentials[u.ID]
	return &repository.UserWithCredentials{
		User:         *u,
		Status:       "active",
		PasswordHash: cred.Hash,
		PasswordSalt: cred.Salt,
		Iterations:   cred.Iterations,
	}, nil
}

func (f *fakeAuthStore) FindParentLinkCodeByCode(_ context.Context, upperCode string) (*repository.ParentLinkCodeRecord, error) {
	switch upperCode {
	case "LNK-SCHA":
		return &repository.ParentLinkCodeRecord{
			ID:              "plc_a",
			StudentUserID:   "usr_stu_a",
			StudentSchoolID: "sch_a",
			MaxUses:         2,
			UseCount:        0,
			ExpiresAt:       time.Now().UTC().Add(time.Hour),
		}, nil
	case "LNK-EMPTY":
		return &repository.ParentLinkCodeRecord{
			ID:              "plc_empty",
			StudentUserID:   "usr_stu_empty",
			StudentSchoolID: "",
			MaxUses:         2,
			UseCount:        0,
			ExpiresAt:       time.Now().UTC().Add(time.Hour),
		}, nil
	case "LNK-REPO-CROSS":
		return &repository.ParentLinkCodeRecord{
			ID:              "plc_repo_cross",
			StudentUserID:   "usr_stu_cross",
			StudentSchoolID: "sch_b",
			MaxUses:         2,
			UseCount:        0,
			ExpiresAt:       time.Now().UTC().Add(time.Hour),
		}, nil
	default:
		return nil, nil
	}
}

func (f *fakeAuthStore) IsParentLinkedToStudent(_ context.Context, _, _ string) (bool, error) {
	return false, nil
}

func (f *fakeAuthStore) RedeemParentLinkCode(_ context.Context, _, _, _, _, _ string, _ time.Time) error {
	return repository.ErrParentLinkCrossSchool
}

func TestAuthService_ServiceLayerTargetRateLimiters(t *testing.T) {
	now := time.Date(2026, 12, 26, 10, 0, 0, 0, time.UTC)
	store := newFakeAuthStore()
	svc := NewAuthServiceWithStores(store, &fakeClassAuthzStore{})
	svc.SetClock(func() time.Time { return now })

	// 1. Login: 10 attempts per 15 min per normalized email -> 11th returns 429 RATE_LIMITED
	for i := range loginRateMaxRequests {
		email := "target@school.edu"
		if i%2 == 1 {
			email = "  TARGET@School.Edu "
		}
		_, _, err := svc.Login(context.Background(), LoginInput{Email: email, Password: "WrongPassword123"})
		assertAppError(t, err, http.StatusUnauthorized, "INVALID_CREDENTIALS")
	}
	_, _, err := svc.Login(context.Background(), LoginInput{Email: "target@school.edu", Password: "WrongPassword123"})
	assertAppError(t, err, http.StatusTooManyRequests, "RATE_LIMITED")

	// 2. Register: 5 attempts per 15 min per normalized email -> 6th returns 429 RATE_LIMITED
	for i := range registerRateMaxRequests {
		_, _, regErr := svc.Register(context.Background(), RegisterInput{
			Email:       "flood-reg@school.edu",
			Password:    "short", // fails validation after rate limit check
			DisplayName: "Flood",
			Role:        "student",
		})
		if i == 0 {
			assertAppError(t, regErr, http.StatusBadRequest, "WEAK_PASSWORD")
		}
	}
	_, _, err = svc.Register(context.Background(), RegisterInput{
		Email:       "FLOOD-REG@school.edu",
		Password:    "StrongPass123!",
		DisplayName: "Flood",
		Role:        "student",
	})
	assertAppError(t, err, http.StatusTooManyRequests, "RATE_LIMITED")

	// 3. ResetPassword: 5 attempts per 15 min per token digest -> 6th returns 429 RATE_LIMITED
	for range resetConfirmRateMaxRequests {
		resetErr := svc.ResetPassword(context.Background(), "unknown-reset-token", "NewStrongPass123!")
		assertAppError(t, resetErr, http.StatusBadRequest, "INVALID_RESET_TOKEN")
	}
	err = svc.ResetPassword(context.Background(), "unknown-reset-token", "NewStrongPass123!")
	assertAppError(t, err, http.StatusTooManyRequests, "RATE_LIMITED")

	// Advancing clock past 15-minute window resets all service-layer limiters
	now = now.Add(16 * time.Minute)
	_, _, err = svc.Login(context.Background(), LoginInput{Email: "target@school.edu", Password: "WrongPassword123"})
	assertAppError(t, err, http.StatusUnauthorized, "INVALID_CREDENTIALS")
}

func TestAuthService_RedeemParentLinkCodeCrossSchoolAndEmptySchoolRejected(t *testing.T) {
	store := newFakeAuthStore()
	svc := NewAuthServiceWithStores(store, &fakeClassAuthzStore{})

	parentB := &auth.AuthUser{ID: "usr_parent_b", SchoolID: "sch_b", Role: "parent"}
	parentEmpty := &auth.AuthUser{ID: "usr_parent_empty", SchoolID: "", Role: "parent"}

	// Cross-school code -> 404 INVALID_LINK_CODE
	_, err := svc.RedeemParentLinkCode(context.Background(), parentB, "LNK-SCHA", "mother")
	assertAppError(t, err, http.StatusNotFound, "INVALID_LINK_CODE")

	// Empty student school -> 404 INVALID_LINK_CODE
	_, err = svc.RedeemParentLinkCode(context.Background(), parentB, "LNK-EMPTY", "mother")
	assertAppError(t, err, http.StatusNotFound, "INVALID_LINK_CODE")

	// Empty parent school -> 404 INVALID_LINK_CODE
	_, err = svc.RedeemParentLinkCode(context.Background(), parentEmpty, "LNK-SCHA", "mother")
	assertAppError(t, err, http.StatusNotFound, "INVALID_LINK_CODE")

	// Repository ErrParentLinkCrossSchool fallback -> 404 INVALID_LINK_CODE
	_, err = svc.RedeemParentLinkCode(context.Background(), parentB, "LNK-REPO-CROSS", "mother")
	assertAppError(t, err, http.StatusNotFound, "INVALID_LINK_CODE")
}

type registerTraceAuthStore struct {
	AuthStore
}

func (r *registerTraceAuthStore) EmailExists(_ context.Context, _ string) (bool, error) {
	return false, nil
}
func (r *registerTraceAuthStore) EnsureDefaultSchool(_ context.Context) (string, error) {
	return "sch_01", nil
}
func (r *registerTraceAuthStore) CreateUserWithCredentials(_ context.Context, _ auth.AuthUser, _ string, _ auth.PasswordHashResult) error {
	return nil
}
func (r *registerTraceAuthStore) CreateSession(_ context.Context, _, _, _ string, _ time.Time) error {
	return nil
}

type failingPreInviteClassStore struct {
	fakeClassAuthzStore
}

func (f *failingPreInviteClassStore) RedeemPreInvitesForStudent(_ context.Context, _, _ string) ([]string, error) {
	return nil, errors.New("pre-invite db unavailable")
}

func TestAuthService_RegisterLogsRequestIDOnPreInviteFailure(t *testing.T) {
	prevLogger := slog.Default()
	t.Cleanup(func() { slog.SetDefault(prevLogger) })

	var buf bytes.Buffer
	observability.InitLogger("production", "warn", &buf)

	svc := NewAuthServiceWithStores(&registerTraceAuthStore{}, &failingPreInviteClassStore{})
	ctx := observability.WithRequestID(context.Background(), "req-auth-reg-warn-001")

	user, token, err := svc.Register(ctx, RegisterInput{
		Email:       "newstudent@school.edu",
		Password:    "StrongPass123!",
		DisplayName: "新同学",
		Role:        "student",
	})
	if err != nil || user == nil || token == "" {
		t.Fatalf("expected Register to succeed despite pre-invite error, got user=%v token=%q err=%v", user, token, err)
	}

	line := strings.TrimSpace(buf.String())
	if !strings.Contains(line, "redeem_pre_invites_on_register_failed") {
		t.Fatalf("expected redeem_pre_invites_on_register_failed warn log, got: %s", line)
	}
	var parsed map[string]any
	if err := json.Unmarshal([]byte(line), &parsed); err != nil {
		t.Fatalf("invalid JSON log line: %v (raw=%s)", err, line)
	}
	if parsed["request_id"] != "req-auth-reg-warn-001" || parsed["trace_id"] != "req-auth-reg-warn-001" {
		t.Fatalf("expected request_id/trace_id propagated in register warn log, got %+v", parsed)
	}
}

type batchParentLinksAuthStore struct {
	AuthStore
	reusableByStudent    map[string]*repository.ParentLinkCodeInfo
	findCalls            int
	batchCreateCalls     int
	failUniqueViolations int
	createdBatches       [][]repository.ParentLinkCodeCreateItem
}

func (b *batchParentLinksAuthStore) FindReusableParentLinkCodesByStudents(
	_ context.Context,
	studentUserIDs []string,
	_ int,
	_ time.Time,
) (map[string]*repository.ParentLinkCodeInfo, error) {
	b.findCalls++
	out := make(map[string]*repository.ParentLinkCodeInfo)
	for _, sid := range studentUserIDs {
		if info, ok := b.reusableByStudent[sid]; ok && info != nil {
			cp := *info
			out[sid] = &cp
		}
	}
	return out, nil
}

func (b *batchParentLinksAuthStore) BatchCreateParentLinkCodes(
	_ context.Context,
	items []repository.ParentLinkCodeCreateItem,
	_ string,
	maxUses int,
	expiresAt time.Time,
) ([]repository.ParentLinkCodeInfo, error) {
	b.batchCreateCalls++
	cpItems := make([]repository.ParentLinkCodeCreateItem, len(items))
	copy(cpItems, items)
	b.createdBatches = append(b.createdBatches, cpItems)

	if b.failUniqueViolations > 0 {
		b.failUniqueViolations--
		return nil, &pgconn.PgError{Code: "23505", Message: "duplicate key value violates unique constraint"}
	}

	out := make([]repository.ParentLinkCodeInfo, 0, len(items))
	for _, item := range items {
		out = append(out, repository.ParentLinkCodeInfo{
			ID:            item.ID,
			StudentUserID: item.StudentUserID,
			Code:          item.Code,
			IsUsed:        false,
			MaxUses:       maxUses,
			UseCount:      0,
			RemainingUses: maxUses,
			ExpiresAt:     expiresAt.UTC().Format(time.RFC3339),
		})
	}
	return out, nil
}

type batchParentLinksClassStore struct {
	fakeClassAuthzStore
	allowedClass bool
	classSummary *repository.SchoolClassSummary
	students     []repository.ClassStudentSummary
}

func (c *batchParentLinksClassStore) IsTeacherOfClass(_ context.Context, _ *auth.AuthUser, _ string) (bool, error) {
	return c.allowedClass, nil
}

func (c *batchParentLinksClassStore) GetClassSummaryByID(_ context.Context, _ string) (*repository.SchoolClassSummary, error) {
	return c.classSummary, nil
}

func (c *batchParentLinksClassStore) ListClassStudents(_ context.Context, _ string) ([]repository.ClassStudentSummary, error) {
	return c.students, nil
}

func TestAuthService_BatchGenerateClassParentLinks(t *testing.T) {
	teacher := &auth.AuthUser{ID: "usr_teacher_01", SchoolID: "sch_01", Role: "teacher", DisplayName: "张老师"}
	cls := &repository.SchoolClassSummary{ID: "cls_8a", ClassName: "八年级1班", ClassNameEn: "Grade 8 Class 1"}

	t.Run("empty class skips batch lookup and create", func(t *testing.T) {
		authStore := &batchParentLinksAuthStore{}
		classStore := &batchParentLinksClassStore{
			allowedClass: true,
			classSummary: cls,
			students:     nil,
		}
		svc := NewAuthServiceWithStores(authStore, classStore)

		res, err := svc.BatchGenerateClassParentLinks(context.Background(), teacher, cls.ID, 2)
		if err != nil {
			t.Fatalf("BatchGenerateClassParentLinks(empty) failed: %v", err)
		}
		if len(res.Items) != 0 {
			t.Fatalf("expected 0 items, got %d", len(res.Items))
		}
		if authStore.findCalls != 0 || authStore.batchCreateCalls != 0 {
			t.Fatalf("expected 0 batch repo calls for empty class, got find=%d create=%d", authStore.findCalls, authStore.batchCreateCalls)
		}
	})

	t.Run("mixed reuse and create preserves exact student order", func(t *testing.T) {
		students := []repository.ClassStudentSummary{
			{StudentID: "stu_1", DisplayName: "学生1", DisplayNameEn: "Student 1", Status: "active"},
			{StudentID: "stu_2", DisplayName: "学生2", DisplayNameEn: "Student 2", Status: "active"},
			{StudentID: "stu_3", DisplayName: "学生3", DisplayNameEn: "Student 3", Status: "unclaimed"},
			{StudentID: "stu_4", DisplayName: "学生4", DisplayNameEn: "Student 4", Status: "active"},
			{StudentID: "stu_5", DisplayName: "学生5", DisplayNameEn: "Student 5", Status: "active"},
		}
		authStore := &batchParentLinksAuthStore{
			reusableByStudent: map[string]*repository.ParentLinkCodeInfo{
				"stu_2": {ID: "plc_r2", StudentUserID: "stu_2", Code: "LNK-REUSE2", MaxUses: 2, UseCount: 1, RemainingUses: 1, ExpiresAt: "2026-12-31T00:00:00Z"},
				"stu_4": {ID: "plc_r4", StudentUserID: "stu_4", Code: "LNK-REUSE4", MaxUses: 2, UseCount: 0, RemainingUses: 2, ExpiresAt: "2026-12-31T00:00:00Z"},
			},
		}
		classStore := &batchParentLinksClassStore{
			allowedClass: true,
			classSummary: cls,
			students:     students,
		}
		svc := NewAuthServiceWithStores(authStore, classStore)

		res, err := svc.BatchGenerateClassParentLinks(context.Background(), teacher, cls.ID, 2)
		if err != nil {
			t.Fatalf("BatchGenerateClassParentLinks(mixed) failed: %v", err)
		}
		if authStore.findCalls != 1 || authStore.batchCreateCalls != 1 {
			t.Fatalf("expected 1 find + 1 batch create, got find=%d create=%d", authStore.findCalls, authStore.batchCreateCalls)
		}
		if len(res.Items) != 5 {
			t.Fatalf("expected 5 items, got %d", len(res.Items))
		}
		seenCodes := make(map[string]struct{}, 5)
		for i, stu := range students {
			got := res.Items[i]
			if got.StudentID != stu.StudentID || got.DisplayName != stu.DisplayName || got.AccountStatus != stu.Status {
				t.Fatalf("item[%d] order/metadata mismatch: want %+v, got %+v", i, stu, got)
			}
			if got.Code == "" {
				t.Fatalf("item[%d] expected non-empty code", i)
			}
			if _, dup := seenCodes[got.Code]; dup {
				t.Fatalf("duplicate code %q in batch result", got.Code)
			}
			seenCodes[got.Code] = struct{}{}
		}
		if res.Items[0].Reused || !res.Items[1].Reused || res.Items[2].Reused || !res.Items[3].Reused || res.Items[4].Reused {
			t.Fatalf("unexpected Reused flags: %+v", res.Items)
		}
		if res.Items[1].Code != "LNK-REUSE2" || res.Items[3].Code != "LNK-REUSE4" {
			t.Fatalf("expected reused codes preserved, got %q and %q", res.Items[1].Code, res.Items[3].Code)
		}
	})

	t.Run("all reusable skips batch create", func(t *testing.T) {
		students := []repository.ClassStudentSummary{
			{StudentID: "stu_a", DisplayName: "学生A", Status: "active"},
		}
		authStore := &batchParentLinksAuthStore{
			reusableByStudent: map[string]*repository.ParentLinkCodeInfo{
				"stu_a": {ID: "plc_ra", StudentUserID: "stu_a", Code: "LNK-REUSEA", MaxUses: 3, UseCount: 0, RemainingUses: 3, ExpiresAt: "2026-12-31T00:00:00Z"},
			},
		}
		classStore := &batchParentLinksClassStore{
			allowedClass: true,
			classSummary: cls,
			students:     students,
		}
		svc := NewAuthServiceWithStores(authStore, classStore)

		res, err := svc.BatchGenerateClassParentLinks(context.Background(), teacher, cls.ID, 3)
		if err != nil {
			t.Fatalf("BatchGenerateClassParentLinks(all reusable) failed: %v", err)
		}
		if authStore.findCalls != 1 || authStore.batchCreateCalls != 0 {
			t.Fatalf("expected 1 find + 0 create calls, got find=%d create=%d", authStore.findCalls, authStore.batchCreateCalls)
		}
		if len(res.Items) != 1 || !res.Items[0].Reused || res.Items[0].Code != "LNK-REUSEA" {
			t.Fatalf("unexpected result: %+v", res.Items)
		}
	})

	t.Run("retries on SQLSTATE 23505 up to 2 times and fails after exhaustion", func(t *testing.T) {
		students := []repository.ClassStudentSummary{
			{StudentID: "stu_x", DisplayName: "学生X", Status: "active"},
			{StudentID: "stu_y", DisplayName: "学生Y", Status: "active"},
		}
		classStore := &batchParentLinksClassStore{
			allowedClass: true,
			classSummary: cls,
			students:     students,
		}

		// Succeeds on 3rd attempt (after 2 retries)
		authStoreOK := &batchParentLinksAuthStore{failUniqueViolations: 2}
		svcOK := NewAuthServiceWithStores(authStoreOK, classStore)
		res, err := svcOK.BatchGenerateClassParentLinks(context.Background(), teacher, cls.ID, 1)
		if err != nil {
			t.Fatalf("expected retry success after 2 unique violations, got err: %v", err)
		}
		if authStoreOK.batchCreateCalls != 3 || len(res.Items) != 2 {
			t.Fatalf("expected 3 create attempts and 2 items, got attempts=%d items=%d", authStoreOK.batchCreateCalls, len(res.Items))
		}

		// Exhausts retries on 3rd consecutive 23505
		authStoreFail := &batchParentLinksAuthStore{failUniqueViolations: 3}
		svcFail := NewAuthServiceWithStores(authStoreFail, classStore)
		if _, err := svcFail.BatchGenerateClassParentLinks(context.Background(), teacher, cls.ID, 1); err == nil {
			t.Fatalf("expected error when 23505 persists beyond 2 retries")
		}
		if authStoreFail.batchCreateCalls != 3 {
			t.Fatalf("expected exactly 3 create attempts before failing, got %d", authStoreFail.batchCreateCalls)
		}
	})
}

type studentNoRateLimitAuthStore struct {
	AuthStore
}

func (s *studentNoRateLimitAuthStore) FindStudentWithCredentialsByStudentNoInClass(_ context.Context, _, _ string) (*repository.UserWithCredentials, error) {
	return nil, nil
}
func (s *studentNoRateLimitAuthStore) FindStudentWithCredentialsByStudentNoInSchool(_ context.Context, _, _ string) (*repository.UserWithCredentials, error) {
	return nil, nil
}
func (s *studentNoRateLimitAuthStore) FindStudentsWithCredentialsByStudentNo(_ context.Context, _ string, _ int) ([]repository.UserWithCredentials, error) {
	return nil, nil
}

func TestAuthService_StudentNoLoginUnifiedRateLimitBucket(t *testing.T) {
	now := time.Date(2026, 12, 27, 10, 0, 0, 0, time.UTC)
	svc := NewAuthServiceWithStores(&studentNoRateLimitAuthStore{}, &fakeClassAuthzStore{})
	svc.SetClock(func() time.Time { return now })

	variants := []LoginInput{
		{StudentNo: "S20250901", Password: "WrongPassword123"},
		{StudentNo: "s20250901", SchoolCode: "SCH01", Password: "WrongPassword123"},
		{StudentNo: "S20250901", ClassCode: "CLS01", Password: "WrongPassword123"},
		{Identifier: "SCH02:S20250901", Password: "WrongPassword123"},
		{StudentNo: " S20250901 ", ClassCode: "CLS02", Password: "WrongPassword123"},
	}

	// Across all 10 allowed attempts alternating scope/format, all share one bucket
	for i := range loginRateMaxRequests {
		in := variants[i%len(variants)]
		_, _, err := svc.Login(context.Background(), in)
		assertAppError(t, err, http.StatusUnauthorized, "INVALID_CREDENTIALS")
	}

	// 11th attempt under a brand-new schoolCode/classCode must still be blocked with 429 RATE_LIMITED
	_, _, err := svc.Login(context.Background(), LoginInput{
		StudentNo:  "S20250901",
		SchoolCode: "SCH_NEW_99",
		Password:   "WrongPassword123",
	})
	assertAppError(t, err, http.StatusTooManyRequests, "RATE_LIMITED")
}

type atomicParentRegStore struct {
	AuthStore
	linkCode     *repository.ParentLinkCodeRecord
	atomicErr    error
	usersByPhone map[string]auth.AuthUser
	linkedChild  *repository.LinkedChildSummary
	atomicCalls  int
	legacyCalls  int
}

func (s *atomicParentRegStore) PhoneExists(_ context.Context, normalizedPhone string) (bool, error) {
	_, ok := s.usersByPhone[normalizedPhone]
	return ok, nil
}
func (s *atomicParentRegStore) FindUserWithCredentialsByPhone(_ context.Context, _ string) (*repository.UserWithCredentials, error) {
	return nil, nil
}
func (s *atomicParentRegStore) ClaimUnclaimedStudentAccount(_ context.Context, _, _, _ string, _ auth.PasswordHashResult, _ time.Time) (*auth.AuthUser, error) {
	return nil, nil
}
func (s *atomicParentRegStore) FindParentLinkCodeByCode(_ context.Context, _ string) (*repository.ParentLinkCodeRecord, error) {
	return s.linkCode, nil
}
func (s *atomicParentRegStore) CreateUserWithCredentials(_ context.Context, _ auth.AuthUser, _ string, _ auth.PasswordHashResult) error {
	s.legacyCalls++
	return nil
}
func (s *atomicParentRegStore) CreateParentUserAndRedeemLinkCode(
	_ context.Context,
	user auth.AuthUser,
	_ string,
	_ auth.PasswordHashResult,
	_, _, _, _ string,
	_ time.Time,
) error {
	s.atomicCalls++
	if s.atomicErr != nil {
		// Simulate transaction rollback: do not persist user into usersByPhone
		return s.atomicErr
	}
	s.usersByPhone[user.Phone] = user
	return nil
}
func (s *atomicParentRegStore) ListLinkedChildren(_ context.Context, _ string) ([]repository.LinkedChildSummary, error) {
	if s.linkedChild == nil {
		return nil, nil
	}
	return []repository.LinkedChildSummary{*s.linkedChild}, nil
}
func (s *atomicParentRegStore) CreateSession(_ context.Context, _, _, _ string, _ time.Time) error {
	return nil
}

func TestAuthService_RegisterParentWithPhoneAtomicRollbackAndErrors(t *testing.T) {
	now := time.Date(2026, 12, 27, 10, 0, 0, 0, time.UTC)
	validCode := &repository.ParentLinkCodeRecord{
		ID:              "plc_atomic_1",
		StudentUserID:   "usr_stu_01",
		StudentSchoolID: "sch_01",
		MaxUses:         2,
		UseCount:        0,
		IsUsed:          false,
		ExpiresAt:       now.Add(24 * time.Hour),
	}

	cases := []struct {
		name       string
		atomicErr  error
		wantStatus int
		wantCode   string
	}{
		{
			name:       "concurrent limit reached rolls back without orphan user",
			atomicErr:  repository.ErrParentLinkCodeLimitReached,
			wantStatus: http.StatusBadRequest,
			wantCode:   "LINK_CODE_LIMIT_REACHED",
		},
		{
			name:       "concurrent expired or used rolls back without orphan user",
			atomicErr:  repository.ErrParentLinkCodeAlreadyUsedOrExpired,
			wantStatus: http.StatusNotFound,
			wantCode:   "INVALID_LINK_CODE",
		},
		{
			name:       "cross-school mismatch rolls back without orphan user",
			atomicErr:  repository.ErrParentLinkCrossSchool,
			wantStatus: http.StatusNotFound,
			wantCode:   "INVALID_LINK_CODE",
		},
		{
			name:       "concurrent phone unique violation maps to 409 PHONE_EXISTS",
			atomicErr:  &pgconn.PgError{Code: "23505"},
			wantStatus: http.StatusConflict,
			wantCode:   "PHONE_EXISTS",
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			store := &atomicParentRegStore{
				linkCode:     validCode,
				atomicErr:    tc.atomicErr,
				usersByPhone: map[string]auth.AuthUser{},
			}
			svc := NewAuthServiceWithStores(store, &fakeClassAuthzStore{})
			svc.SetClock(func() time.Time { return now })

			_, _, _, err := svc.RegisterParentWithPhone(context.Background(), RegisterParentPhoneInput{
				Phone:        "13900139000",
				Password:     "StrongPass123!",
				DisplayName:  "测试家长",
				LinkCode:     "LNK-ATOMIC",
				Relationship: "mother",
			})
			assertAppError(t, err, tc.wantStatus, tc.wantCode)
			if store.atomicCalls != 1 || store.legacyCalls != 0 {
				t.Fatalf("expected 1 atomic call and 0 legacy calls, got atomic=%d legacy=%d", store.atomicCalls, store.legacyCalls)
			}
			if len(store.usersByPhone) != 0 {
				t.Fatalf("expected rolled-back transaction to leave 0 orphan users, got %d", len(store.usersByPhone))
			}
		})
	}

	t.Run("success persists parent and returns linked child and session token", func(t *testing.T) {
		store := &atomicParentRegStore{
			linkCode:     validCode,
			usersByPhone: map[string]auth.AuthUser{},
			linkedChild: &repository.LinkedChildSummary{
				StudentID:    "usr_stu_01",
				DisplayName:  "张宇涵",
				Relationship: "father",
			},
		}
		svc := NewAuthServiceWithStores(store, &fakeClassAuthzStore{})
		svc.SetClock(func() time.Time { return now })

		user, token, child, err := svc.RegisterParentWithPhone(context.Background(), RegisterParentPhoneInput{
			Phone:        "13900139001",
			Password:     "StrongPass123!",
			DisplayName:  "张伟家长",
			LinkCode:     "LNK-ATOMIC",
			Relationship: "father",
		})
		if err != nil {
			t.Fatalf("expected atomic registration success, got err: %v", err)
		}
		if user == nil || token == "" || child == nil || child.StudentID != "usr_stu_01" {
			t.Fatalf("unexpected registration result: user=%+v token=%q child=%+v", user, token, child)
		}
		if len(store.usersByPhone) != 1 {
			t.Fatalf("expected 1 persisted parent user, got %d", len(store.usersByPhone))
		}
	})
}

type preInviteMaterializeClassStore struct {
	batchParentLinksClassStore
	pendingPreInvites []repository.ClassStudentPreInvite
	matchedByEmail    []repository.MatchedStudentRow
	globalEmails      map[string]struct{}
	createdUnclaimed  []repository.UnclaimedStudentImportRow
	enrolledIDs       []string
	redeemedByEmail   map[string]string
}

func (s *preInviteMaterializeClassStore) ListClassPreInvites(_ context.Context, _ string) ([]repository.ClassStudentPreInvite, error) {
	return s.pendingPreInvites, nil
}

func (s *preInviteMaterializeClassStore) FindSchoolStudentsByEmails(_ context.Context, _ string, _ []string) ([]repository.MatchedStudentRow, error) {
	return s.matchedByEmail, nil
}

func (s *preInviteMaterializeClassStore) FindExistingEmails(_ context.Context, _ []string) (map[string]struct{}, error) {
	if s.globalEmails == nil {
		return map[string]struct{}{}, nil
	}
	return s.globalEmails, nil
}

func (s *preInviteMaterializeClassStore) BatchEnrollStudents(_ context.Context, _ string, studentIDs []string) error {
	s.enrolledIDs = append(s.enrolledIDs, studentIDs...)
	for _, id := range studentIDs {
		for _, m := range s.matchedByEmail {
			if m.ID == id {
				s.students = append(s.students, repository.ClassStudentSummary{
					StudentID:     m.ID,
					DisplayName:   m.DisplayName,
					DisplayNameEn: m.DisplayNameEn,
					Email:         m.Email,
					Status:        m.Status,
				})
			}
		}
	}
	return nil
}

func (s *preInviteMaterializeClassStore) CreateUnclaimedStudentsAndEnroll(_ context.Context, _, _ string, items []repository.UnclaimedStudentImportRow) error {
	s.createdUnclaimed = append(s.createdUnclaimed, items...)
	for _, it := range items {
		s.students = append(s.students, repository.ClassStudentSummary{
			StudentID:     it.UserID,
			DisplayName:   it.DisplayName,
			DisplayNameEn: it.DisplayNameEn,
			Email:         it.Email,
			Status:        "unclaimed",
		})
	}
	return nil
}

func (s *preInviteMaterializeClassStore) CreateUnclaimedStudentsAndEnrollTx(ctx context.Context, _ pgx.Tx, schoolID, classID string, items []repository.UnclaimedStudentImportRow) error {
	return s.CreateUnclaimedStudentsAndEnroll(ctx, schoolID, classID, items)
}

func (s *preInviteMaterializeClassStore) MarkClassPreInvitesRedeemed(_ context.Context, _ string, studentByEmail map[string]string) error {
	if s.redeemedByEmail == nil {
		s.redeemedByEmail = make(map[string]string)
	}
	for k, v := range studentByEmail {
		s.redeemedByEmail[k] = v
	}
	return nil
}

func TestAuthService_BatchGenerateClassParentLinks_MaterializesLegacyPreInvites(t *testing.T) {
	teacher := &auth.AuthUser{ID: "usr_teacher_01", SchoolID: "sch_01", Role: "teacher", DisplayName: "张老师"}
	cls := &repository.SchoolClassSummary{ID: "cls_8a", ClassName: "八年级1班", ClassNameEn: "Grade 8 Class 1"}

	authStore := &batchParentLinksAuthStore{}
	classStore := &preInviteMaterializeClassStore{
		batchParentLinksClassStore: batchParentLinksClassStore{
			allowedClass: true,
			classSummary: cls,
			students: []repository.ClassStudentSummary{
				{StudentID: "stu_existing", DisplayName: "老学生", Status: "active"},
			},
		},
		pendingPreInvites: []repository.ClassStudentPreInvite{
			{ID: "pre_1", SchoolID: "sch_01", ClassID: "cls_8a", Email: "newstudent@example.com", DisplayName: "预邀请新生", Status: "pending"},
			{ID: "pre_2", SchoolID: "sch_01", ClassID: "cls_8a", Email: "conflict@other-school.edu", DisplayName: "冲突邮箱", Status: "pending"},
		},
		globalEmails: map[string]struct{}{
			"conflict@other-school.edu": {},
		},
	}

	svc := NewAuthServiceWithStores(authStore, classStore)
	res, err := svc.BatchGenerateClassParentLinks(context.Background(), teacher, cls.ID, 2)
	if err != nil {
		t.Fatalf("BatchGenerateClassParentLinks failed: %v", err)
	}
	if len(classStore.createdUnclaimed) != 1 {
		t.Fatalf("expected 1 unclaimed student created from legacy pre-invites, got %d", len(classStore.createdUnclaimed))
	}
	created := classStore.createdUnclaimed[0]
	if created.Email != "newstudent@example.com" || created.DisplayName != "预邀请新生" {
		t.Fatalf("unexpected materialized student: %+v", created)
	}
	if classStore.redeemedByEmail["newstudent@example.com"] != created.UserID {
		t.Fatalf("expected pre-invite marked redeemed with %s, got %+v", created.UserID, classStore.redeemedByEmail)
	}
	if len(res.Items) != 2 {
		t.Fatalf("expected 2 parent link items (existing + materialized pre-invite), got %d", len(res.Items))
	}
	if res.Items[1].StudentID != created.UserID || res.Items[1].AccountStatus != "unclaimed" || res.Items[1].Code == "" {
		t.Fatalf("expected parent link code generated for materialized unclaimed student, got %+v", res.Items[1])
	}
}

type emailAutoClaimAuthStore struct {
	fakeAuthStore
	unclaimedByEmail  map[string]*auth.AuthUser
	activeEmails      map[string]bool
	sessionCreatedFor string
}

func (s *emailAutoClaimAuthStore) ClaimUnclaimedStudentByEmail(
	_ context.Context,
	lowerEmail, displayName, displayNameEn, preferredLocale string,
	_ auth.PasswordHashResult,
	_ time.Time,
) (*auth.AuthUser, error) {
	if s.activeEmails[lowerEmail] {
		return nil, repository.ErrStudentAlreadyClaimed
	}
	u, ok := s.unclaimedByEmail[lowerEmail]
	if !ok {
		return nil, nil
	}
	claimed := *u
	if displayName != "" {
		claimed.DisplayName = displayName
	}
	if displayNameEn != "" {
		claimed.DisplayNameEn = displayNameEn
	}
	claimed.PreferredLocale = preferredLocale
	delete(s.unclaimedByEmail, lowerEmail)
	if s.activeEmails == nil {
		s.activeEmails = map[string]bool{}
	}
	s.activeEmails[lowerEmail] = true
	return &claimed, nil
}

func (s *emailAutoClaimAuthStore) CreateSession(_ context.Context, _, userID, _ string, _ time.Time) error {
	s.sessionCreatedFor = userID
	return nil
}

func TestAuthService_Register_AutoClaimsUnclaimedEmailStudent(t *testing.T) {
	store := &emailAutoClaimAuthStore{
		unclaimedByEmail: map[string]*auth.AuthUser{
			"alice@school.edu": {
				ID:            "usr_student_pre123",
				SchoolID:      "sch_01",
				Email:         "alice@school.edu",
				DisplayName:   "alice",
				DisplayNameEn: "alice",
				Role:          "student",
			},
		},
		activeEmails: map[string]bool{
			"active@school.edu": true,
		},
	}
	svc := NewAuthServiceWithStores(store, &fakeClassAuthzStore{})

	user, token, err := svc.Register(context.Background(), RegisterInput{
		Email:       "Alice@School.edu",
		Password:    "StrongPass123!",
		DisplayName: "爱丽丝",
		Role:        "student",
	})
	if err != nil {
		t.Fatalf("Register auto-claim failed: %v", err)
	}
	if user.ID != "usr_student_pre123" || user.SchoolID != "sch_01" || user.DisplayName != "爱丽丝" {
		t.Fatalf("expected claimed placeholder identity preserved, got %+v", user)
	}
	if token == "" || store.sessionCreatedFor != "usr_student_pre123" {
		t.Fatalf("expected session created for claimed user, token=%q sessionFor=%q", token, store.sessionCreatedFor)
	}

	// Registering again with the now-active email must return 409 EMAIL_EXISTS
	_, _, err = svc.Register(context.Background(), RegisterInput{
		Email:       "alice@school.edu",
		Password:    "StrongPass123!",
		DisplayName: "重复注册",
		Role:        "student",
	})
	assertAppError(t, err, http.StatusConflict, "EMAIL_EXISTS")
}

type seatGuardedRegisterAuthStore struct {
	AuthStore
	mu               sync.Mutex
	defaultSchoolID  string
	seatStore        *stubSeatPlanStore
	usersByEmail     map[string]auth.AuthUser
	usersByPhone     map[string]auth.AuthUser
	unclaimedByEmail map[string]*auth.AuthUser
	linkCode         *repository.ParentLinkCodeRecord
	linkedChild      *repository.LinkedChildSummary
	createErr        error
	atomicErr        error
	createDelay      time.Duration
	createCalls      int
	atomicCalls      int
	sessionsCreated  int
}

func (s *seatGuardedRegisterAuthStore) EnsureDefaultSchool(_ context.Context) (string, error) {
	return s.defaultSchoolID, nil
}

func (s *seatGuardedRegisterAuthStore) EmailExists(_ context.Context, lowerEmail string) (bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	_, ok := s.usersByEmail[lowerEmail]
	return ok, nil
}

func (s *seatGuardedRegisterAuthStore) ClaimUnclaimedStudentByEmail(
	_ context.Context,
	lowerEmail, displayName, displayNameEn, preferredLocale string,
	_ auth.PasswordHashResult,
	_ time.Time,
) (*auth.AuthUser, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, active := s.usersByEmail[lowerEmail]; active {
		return nil, repository.ErrStudentAlreadyClaimed
	}
	u, ok := s.unclaimedByEmail[lowerEmail]
	if !ok {
		return nil, nil
	}
	claimed := *u
	if displayName != "" {
		claimed.DisplayName = displayName
	}
	if displayNameEn != "" {
		claimed.DisplayNameEn = displayNameEn
	}
	claimed.PreferredLocale = preferredLocale
	delete(s.unclaimedByEmail, lowerEmail)
	if s.usersByEmail == nil {
		s.usersByEmail = make(map[string]auth.AuthUser)
	}
	s.usersByEmail[lowerEmail] = claimed
	return &claimed, nil
}

func (s *seatGuardedRegisterAuthStore) CreateUserWithCredentials(
	_ context.Context,
	user auth.AuthUser,
	_ string,
	_ auth.PasswordHashResult,
) error {
	if s.createDelay > 0 {
		time.Sleep(s.createDelay)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.createCalls++
	if s.createErr != nil {
		return s.createErr
	}
	if s.usersByEmail == nil {
		s.usersByEmail = make(map[string]auth.AuthUser)
	}
	s.usersByEmail[strings.ToLower(user.Email)] = user
	if user.Phone != "" {
		if s.usersByPhone == nil {
			s.usersByPhone = make(map[string]auth.AuthUser)
		}
		s.usersByPhone[user.Phone] = user
	}
	if s.seatStore != nil {
		s.seatStore.mu.Lock()
		s.seatStore.seats[user.SchoolID]++
		s.seatStore.mu.Unlock()
	}
	return nil
}

func (s *seatGuardedRegisterAuthStore) PhoneExists(_ context.Context, normalizedPhone string) (bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	_, ok := s.usersByPhone[normalizedPhone]
	return ok, nil
}

func (s *seatGuardedRegisterAuthStore) FindUserWithCredentialsByPhone(_ context.Context, _ string) (*repository.UserWithCredentials, error) {
	return nil, nil
}

func (s *seatGuardedRegisterAuthStore) ClaimUnclaimedStudentAccount(_ context.Context, _, _, _ string, _ auth.PasswordHashResult, _ time.Time) (*auth.AuthUser, error) {
	return nil, nil
}

func (s *seatGuardedRegisterAuthStore) FindParentLinkCodeByCode(_ context.Context, _ string) (*repository.ParentLinkCodeRecord, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.linkCode == nil {
		return nil, nil
	}
	cp := *s.linkCode
	return &cp, nil
}

func (s *seatGuardedRegisterAuthStore) CreateParentUserAndRedeemLinkCode(
	_ context.Context,
	user auth.AuthUser,
	_ string,
	_ auth.PasswordHashResult,
	_, _, _, _ string,
	_ time.Time,
) error {
	if s.createDelay > 0 {
		time.Sleep(s.createDelay)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.atomicCalls++
	if s.atomicErr != nil {
		return s.atomicErr
	}
	if s.linkCode != nil {
		if s.linkCode.UseCount >= s.linkCode.MaxUses {
			return repository.ErrParentLinkCodeLimitReached
		}
		s.linkCode.UseCount++
		if s.linkCode.UseCount >= s.linkCode.MaxUses {
			s.linkCode.IsUsed = true
		}
	}
	if s.usersByPhone == nil {
		s.usersByPhone = make(map[string]auth.AuthUser)
	}
	s.usersByPhone[user.Phone] = user
	if s.seatStore != nil {
		s.seatStore.mu.Lock()
		s.seatStore.seats[user.SchoolID]++
		s.seatStore.mu.Unlock()
	}
	return nil
}

func (s *seatGuardedRegisterAuthStore) ListLinkedChildren(_ context.Context, _ string) ([]repository.LinkedChildSummary, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.linkedChild == nil {
		return nil, nil
	}
	return []repository.LinkedChildSummary{*s.linkedChild}, nil
}

func (s *seatGuardedRegisterAuthStore) CreateSession(_ context.Context, _, _, _ string, _ time.Time) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.sessionsCreated++
	return nil
}

type seatGuardedFallbackParentStore struct {
	AuthStore
	seatStore    *stubSeatPlanStore
	usersByPhone map[string]auth.AuthUser
	linkCode     *repository.ParentLinkCodeRecord
	linkedChild  *repository.LinkedChildSummary
	createCalls  int
	redeemCalls  int
}

func (s *seatGuardedFallbackParentStore) PhoneExists(_ context.Context, normalizedPhone string) (bool, error) {
	_, ok := s.usersByPhone[normalizedPhone]
	return ok, nil
}
func (s *seatGuardedFallbackParentStore) FindUserWithCredentialsByPhone(_ context.Context, _ string) (*repository.UserWithCredentials, error) {
	return nil, nil
}
func (s *seatGuardedFallbackParentStore) ClaimUnclaimedStudentAccount(_ context.Context, _, _, _ string, _ auth.PasswordHashResult, _ time.Time) (*auth.AuthUser, error) {
	return nil, nil
}
func (s *seatGuardedFallbackParentStore) FindParentLinkCodeByCode(_ context.Context, _ string) (*repository.ParentLinkCodeRecord, error) {
	if s.linkCode == nil {
		return nil, nil
	}
	cp := *s.linkCode
	return &cp, nil
}
func (s *seatGuardedFallbackParentStore) CreateUserWithCredentials(_ context.Context, user auth.AuthUser, _ string, _ auth.PasswordHashResult) error {
	s.createCalls++
	s.usersByPhone[user.Phone] = user
	if s.seatStore != nil {
		s.seatStore.mu.Lock()
		s.seatStore.seats[user.SchoolID]++
		s.seatStore.mu.Unlock()
	}
	return nil
}
func (s *seatGuardedFallbackParentStore) RedeemParentLinkCode(_ context.Context, _, _, _, _, _ string, _ time.Time) error {
	s.redeemCalls++
	if s.linkCode != nil {
		s.linkCode.UseCount++
	}
	return nil
}
func (s *seatGuardedFallbackParentStore) ListLinkedChildren(_ context.Context, _ string) ([]repository.LinkedChildSummary, error) {
	if s.linkedChild == nil {
		return nil, nil
	}
	return []repository.LinkedChildSummary{*s.linkedChild}, nil
}
func (s *seatGuardedFallbackParentStore) CreateSession(_ context.Context, _, _, _ string, _ time.Time) error {
	return nil
}

func TestAuthService_Register_SeatGuardEnforced(t *testing.T) {
	now := time.Date(2026, 12, 28, 12, 0, 0, 0, time.UTC)
	past := now.Add(-24 * time.Hour).Format(time.RFC3339)

	t.Run("blocks new registration at maxSeats and preserves unclaimed student claim", func(t *testing.T) {
		seatStore := &stubSeatPlanStore{
			plans: map[string]repository.SchoolPlan{
				"sch_full": {
					SchoolID: "sch_full",
					PlanCode: "campus_standard",
					PlanName: "智慧校园标准版",
					MaxSeats: 10,
					Status:   "active",
				},
			},
			seats: map[string]int64{
				"sch_full": 10,
			},
		}
		guard := NewSchoolSeatGuardService(seatStore)
		guard.SetClock(func() time.Time { return now })

		authStore := &seatGuardedRegisterAuthStore{
			defaultSchoolID: "sch_full",
			seatStore:       seatStore,
			usersByEmail:    map[string]auth.AuthUser{},
			unclaimedByEmail: map[string]*auth.AuthUser{
				"unclaimed@school.edu": {
					ID:            "usr_stu_unclaimed",
					SchoolID:      "sch_full",
					Email:         "unclaimed@school.edu",
					DisplayName:   "待认领学生",
					DisplayNameEn: "Unclaimed Student",
					Role:          "student",
				},
			},
		}
		svc := NewAuthServiceWithStores(authStore, &fakeClassAuthzStore{})
		svc.SetClock(func() time.Time { return now })
		svc.SetSeatGuardService(guard)

		// New student registration must be blocked with 409 SEAT_LIMIT_EXCEEDED
		_, _, err := svc.Register(context.Background(), RegisterInput{
			Email:       "newstudent@school.edu",
			Password:    "StrongPass123!",
			DisplayName: "新学生",
			Role:        "student",
		})
		assertAppError(t, err, http.StatusConflict, "SEAT_LIMIT_EXCEEDED")
		if authStore.createCalls != 0 || authStore.sessionsCreated != 0 {
			t.Fatalf("expected no user/session created when seat limit exceeded, createCalls=%d sessions=%d", authStore.createCalls, authStore.sessionsCreated)
		}

		// Claiming an existing unclaimed student does not add a new users row and must succeed
		claimed, token, err := svc.Register(context.Background(), RegisterInput{
			Email:       "unclaimed@school.edu",
			Password:    "StrongPass123!",
			DisplayName: "已认领学生",
			Role:        "student",
		})
		if err != nil {
			t.Fatalf("expected unclaimed student claim to succeed even at maxSeats, got %v", err)
		}
		if claimed.ID != "usr_stu_unclaimed" || token == "" {
			t.Fatalf("unexpected claimed result: user=%+v token=%q", claimed, token)
		}
		if seatStore.seats["sch_full"] != 10 {
			t.Fatalf("expected active seats to remain 10 after claiming existing student, got %d", seatStore.seats["sch_full"])
		}
	})

	t.Run("blocks registration when school plan is expired", func(t *testing.T) {
		seatStore := &stubSeatPlanStore{
			plans: map[string]repository.SchoolPlan{
				"sch_expired": {
					SchoolID:    "sch_expired",
					PlanCode:    "trial",
					PlanName:    "校园试用版",
					MaxSeats:    100,
					Status:      "trialing",
					TrialEndsAt: &past,
				},
			},
			seats: map[string]int64{
				"sch_expired": 5,
			},
		}
		guard := NewSchoolSeatGuardService(seatStore)
		guard.SetClock(func() time.Time { return now })

		authStore := &seatGuardedRegisterAuthStore{
			defaultSchoolID: "sch_expired",
			seatStore:       seatStore,
			usersByEmail:    map[string]auth.AuthUser{},
		}
		svc := NewAuthServiceWithStores(authStore, &fakeClassAuthzStore{})
		svc.SetClock(func() time.Time { return now })
		svc.SetSeatGuardService(guard)

		_, _, err := svc.Register(context.Background(), RegisterInput{
			Email:       "parent@school.edu",
			Password:    "StrongPass123!",
			DisplayName: "新家长",
			Role:        "parent",
		})
		assertAppError(t, err, http.StatusForbidden, "PLAN_EXPIRED")
		if authStore.createCalls != 0 {
			t.Fatalf("expected no user created on expired plan, got %d", authStore.createCalls)
		}
	})

	t.Run("preserves 409 EMAIL_EXISTS on concurrent unique violation inside seat lock", func(t *testing.T) {
		seatStore := &stubSeatPlanStore{
			plans: map[string]repository.SchoolPlan{
				"sch_ok": {
					SchoolID: "sch_ok",
					PlanCode: "campus_standard",
					PlanName: "智慧校园标准版",
					MaxSeats: 50,
					Status:   "active",
				},
			},
			seats: map[string]int64{
				"sch_ok": 1,
			},
		}
		guard := NewSchoolSeatGuardService(seatStore)
		guard.SetClock(func() time.Time { return now })

		authStore := &seatGuardedRegisterAuthStore{
			defaultSchoolID: "sch_ok",
			seatStore:       seatStore,
			usersByEmail:    map[string]auth.AuthUser{},
			createErr:       &pgconn.PgError{Code: "23505"},
		}
		svc := NewAuthServiceWithStores(authStore, &fakeClassAuthzStore{})
		svc.SetClock(func() time.Time { return now })
		svc.SetSeatGuardService(guard)

		_, _, err := svc.Register(context.Background(), RegisterInput{
			Email:       "race@school.edu",
			Password:    "StrongPass123!",
			DisplayName: "并发注册",
			Role:        "student",
		})
		assertAppError(t, err, http.StatusConflict, "EMAIL_EXISTS")
	})
}

func TestAuthService_Register_ConcurrentSeatGuardPreventsOversell(t *testing.T) {
	now := time.Date(2026, 12, 28, 12, 0, 0, 0, time.UTC)
	seatStore := &stubSeatPlanStore{
		plans: map[string]repository.SchoolPlan{
			"sch_race": {
				SchoolID: "sch_race",
				PlanCode: "campus_standard",
				PlanName: "智慧校园标准版",
				MaxSeats: 10,
				Status:   "active",
			},
		},
		seats: map[string]int64{
			"sch_race": 8,
		},
	}
	guard := NewSchoolSeatGuardService(seatStore)
	guard.SetClock(func() time.Time { return now })

	authStore := &seatGuardedRegisterAuthStore{
		defaultSchoolID: "sch_race",
		seatStore:       seatStore,
		usersByEmail:    map[string]auth.AuthUser{},
		createDelay:     5 * time.Millisecond,
	}
	svc := NewAuthServiceWithStores(authStore, &fakeClassAuthzStore{})
	svc.SetClock(func() time.Time { return now })
	svc.SetSeatGuardService(guard)

	var (
		succeeded    atomic.Int32
		seatRejected atomic.Int32
		otherErrs    atomic.Int32
		wg           sync.WaitGroup
	)
	for i := range 6 {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			_, _, err := svc.Register(context.Background(), RegisterInput{
				Email:       fmt.Sprintf("concurrent-%d@school.edu", idx),
				Password:    "StrongPass123!",
				DisplayName: fmt.Sprintf("并发学生%d", idx),
				Role:        "student",
			})
			if err == nil {
				succeeded.Add(1)
				return
			}
			appErr, ok := errors.AsType[*apierror.AppError](err)
			if ok && appErr.Status == http.StatusConflict && appErr.Code == "SEAT_LIMIT_EXCEEDED" {
				seatRejected.Add(1)
				return
			}
			otherErrs.Add(1)
		}(i)
	}
	wg.Wait()

	if succeeded.Load() != 2 || seatRejected.Load() != 4 || otherErrs.Load() != 0 {
		t.Fatalf("expected 2 succeeded, 4 SEAT_LIMIT_EXCEEDED, 0 other; got ok=%d seatRejected=%d other=%d",
			succeeded.Load(), seatRejected.Load(), otherErrs.Load())
	}
	if seatStore.seats["sch_race"] != 10 {
		t.Fatalf("expected final active seats 10, got %d", seatStore.seats["sch_race"])
	}
}

func TestAuthService_RegisterParentWithPhone_SeatGuardEnforcedAndPreservesLinkCode(t *testing.T) {
	now := time.Date(2026, 12, 28, 12, 0, 0, 0, time.UTC)
	past := now.Add(-24 * time.Hour).Format(time.RFC3339)

	newLinkCode := func(schoolID string) *repository.ParentLinkCodeRecord {
		return &repository.ParentLinkCodeRecord{
			ID:              "plc_seat_1",
			StudentUserID:   "usr_stu_01",
			StudentSchoolID: schoolID,
			MaxUses:         3,
			UseCount:        0,
			IsUsed:          false,
			ExpiresAt:       now.Add(24 * time.Hour),
		}
	}

	t.Run("blocks atomic parent registration at maxSeats without consuming link code", func(t *testing.T) {
		seatStore := &stubSeatPlanStore{
			plans: map[string]repository.SchoolPlan{
				"sch_full": {
					SchoolID: "sch_full",
					PlanCode: "campus_standard",
					PlanName: "智慧校园标准版",
					MaxSeats: 20,
					Status:   "active",
				},
			},
			seats: map[string]int64{
				"sch_full": 20,
			},
		}
		guard := NewSchoolSeatGuardService(seatStore)
		guard.SetClock(func() time.Time { return now })

		linkCode := newLinkCode("sch_full")
		authStore := &seatGuardedRegisterAuthStore{
			defaultSchoolID: "sch_full",
			seatStore:       seatStore,
			usersByPhone:    map[string]auth.AuthUser{},
			linkCode:        linkCode,
			linkedChild:     &repository.LinkedChildSummary{StudentID: "usr_stu_01", DisplayName: "张小明"},
		}
		svc := NewAuthServiceWithStores(authStore, &fakeClassAuthzStore{})
		svc.SetClock(func() time.Time { return now })
		svc.SetSeatGuardService(guard)

		_, _, _, err := svc.RegisterParentWithPhone(context.Background(), RegisterParentPhoneInput{
			Phone:        "13800138101",
			Password:     "StrongPass123!",
			DisplayName:  "张妈妈",
			LinkCode:     "LINK-SEAT-1",
			Relationship: "mother",
		})
		assertAppError(t, err, http.StatusConflict, "SEAT_LIMIT_EXCEEDED")
		if authStore.atomicCalls != 0 {
			t.Fatalf("expected atomic creation not invoked when seat limit exceeded, got %d", authStore.atomicCalls)
		}
		if linkCode.UseCount != 0 || linkCode.IsUsed {
			t.Fatalf("expected link code not consumed after seat limit rejection, got useCount=%d isUsed=%v", linkCode.UseCount, linkCode.IsUsed)
		}
		if len(authStore.usersByPhone) != 0 {
			t.Fatalf("expected no orphan parent persisted, got %+v", authStore.usersByPhone)
		}
	})

	t.Run("blocks atomic parent registration on expired plan without consuming link code", func(t *testing.T) {
		seatStore := &stubSeatPlanStore{
			plans: map[string]repository.SchoolPlan{
				"sch_expired": {
					SchoolID:    "sch_expired",
					PlanCode:    "trial",
					PlanName:    "校园试用版",
					MaxSeats:    100,
					Status:      "trialing",
					TrialEndsAt: &past,
				},
			},
			seats: map[string]int64{
				"sch_expired": 3,
			},
		}
		guard := NewSchoolSeatGuardService(seatStore)
		guard.SetClock(func() time.Time { return now })

		linkCode := newLinkCode("sch_expired")
		authStore := &seatGuardedRegisterAuthStore{
			defaultSchoolID: "sch_expired",
			seatStore:       seatStore,
			usersByPhone:    map[string]auth.AuthUser{},
			linkCode:        linkCode,
			linkedChild:     &repository.LinkedChildSummary{StudentID: "usr_stu_01", DisplayName: "张小明"},
		}
		svc := NewAuthServiceWithStores(authStore, &fakeClassAuthzStore{})
		svc.SetClock(func() time.Time { return now })
		svc.SetSeatGuardService(guard)

		_, _, _, err := svc.RegisterParentWithPhone(context.Background(), RegisterParentPhoneInput{
			Phone:        "13800138102",
			Password:     "StrongPass123!",
			DisplayName:  "张爸爸",
			LinkCode:     "LINK-SEAT-2",
			Relationship: "father",
		})
		assertAppError(t, err, http.StatusForbidden, "PLAN_EXPIRED")
		if authStore.atomicCalls != 0 || linkCode.UseCount != 0 {
			t.Fatalf("expected no creation or link code consumption on expired plan, calls=%d useCount=%d", authStore.atomicCalls, linkCode.UseCount)
		}
	})

	t.Run("preserves 409 PHONE_EXISTS on concurrent unique violation inside seat lock", func(t *testing.T) {
		seatStore := &stubSeatPlanStore{
			plans: map[string]repository.SchoolPlan{
				"sch_ok": {
					SchoolID: "sch_ok",
					PlanCode: "campus_standard",
					PlanName: "智慧校园标准版",
					MaxSeats: 50,
					Status:   "active",
				},
			},
			seats: map[string]int64{
				"sch_ok": 2,
			},
		}
		guard := NewSchoolSeatGuardService(seatStore)
		guard.SetClock(func() time.Time { return now })

		linkCode := newLinkCode("sch_ok")
		authStore := &seatGuardedRegisterAuthStore{
			defaultSchoolID: "sch_ok",
			seatStore:       seatStore,
			usersByPhone:    map[string]auth.AuthUser{},
			linkCode:        linkCode,
			atomicErr:       &pgconn.PgError{Code: "23505"},
		}
		svc := NewAuthServiceWithStores(authStore, &fakeClassAuthzStore{})
		svc.SetClock(func() time.Time { return now })
		svc.SetSeatGuardService(guard)

		_, _, _, err := svc.RegisterParentWithPhone(context.Background(), RegisterParentPhoneInput{
			Phone:        "13800138103",
			Password:     "StrongPass123!",
			DisplayName:  "并发家长",
			LinkCode:     "LINK-SEAT-3",
			Relationship: "guardian",
		})
		assertAppError(t, err, http.StatusConflict, "PHONE_EXISTS")
		if linkCode.UseCount != 0 {
			t.Fatalf("expected link code not consumed on phone conflict, got %d", linkCode.UseCount)
		}
	})

	t.Run("blocks non-atomic fallback parent registration at maxSeats without redeeming link code", func(t *testing.T) {
		seatStore := &stubSeatPlanStore{
			plans: map[string]repository.SchoolPlan{
				"sch_fallback_full": {
					SchoolID: "sch_fallback_full",
					PlanCode: "campus_standard",
					PlanName: "智慧校园标准版",
					MaxSeats: 5,
					Status:   "active",
				},
			},
			seats: map[string]int64{
				"sch_fallback_full": 5,
			},
		}
		guard := NewSchoolSeatGuardService(seatStore)
		guard.SetClock(func() time.Time { return now })

		linkCode := newLinkCode("sch_fallback_full")
		fallbackStore := &seatGuardedFallbackParentStore{
			seatStore:    seatStore,
			usersByPhone: map[string]auth.AuthUser{},
			linkCode:     linkCode,
			linkedChild:  &repository.LinkedChildSummary{StudentID: "usr_stu_01", DisplayName: "张小明"},
		}
		svc := NewAuthServiceWithStores(fallbackStore, &fakeClassAuthzStore{})
		svc.SetClock(func() time.Time { return now })
		svc.SetSeatGuardService(guard)

		_, _, _, err := svc.RegisterParentWithPhone(context.Background(), RegisterParentPhoneInput{
			Phone:        "13800138104",
			Password:     "StrongPass123!",
			DisplayName:  "回退分支家长",
			LinkCode:     "LINK-SEAT-4",
			Relationship: "mother",
		})
		assertAppError(t, err, http.StatusConflict, "SEAT_LIMIT_EXCEEDED")
		if fallbackStore.createCalls != 0 || fallbackStore.redeemCalls != 0 || linkCode.UseCount != 0 {
			t.Fatalf("expected fallback store not to create or redeem on seat limit, create=%d redeem=%d useCount=%d",
				fallbackStore.createCalls, fallbackStore.redeemCalls, linkCode.UseCount)
		}
	})
}

func TestAuthService_RegisterParentWithPhone_ConcurrentSeatGuardPreventsOversell(t *testing.T) {
	now := time.Date(2026, 12, 28, 12, 0, 0, 0, time.UTC)
	seatStore := &stubSeatPlanStore{
		plans: map[string]repository.SchoolPlan{
			"sch_parent_race": {
				SchoolID: "sch_parent_race",
				PlanCode: "campus_standard",
				PlanName: "智慧校园标准版",
				MaxSeats: 10,
				Status:   "active",
			},
		},
		seats: map[string]int64{
			"sch_parent_race": 9,
		},
	}
	guard := NewSchoolSeatGuardService(seatStore)
	guard.SetClock(func() time.Time { return now })

	linkCode := &repository.ParentLinkCodeRecord{
		ID:              "plc_race_1",
		StudentUserID:   "usr_stu_race",
		StudentSchoolID: "sch_parent_race",
		MaxUses:         5,
		UseCount:        0,
		IsUsed:          false,
		ExpiresAt:       now.Add(24 * time.Hour),
	}
	authStore := &seatGuardedRegisterAuthStore{
		defaultSchoolID: "sch_parent_race",
		seatStore:       seatStore,
		usersByPhone:    map[string]auth.AuthUser{},
		linkCode:        linkCode,
		linkedChild:     &repository.LinkedChildSummary{StudentID: "usr_stu_race", DisplayName: "竞态学生"},
		createDelay:     5 * time.Millisecond,
	}
	svc := NewAuthServiceWithStores(authStore, &fakeClassAuthzStore{})
	svc.SetClock(func() time.Time { return now })
	svc.SetSeatGuardService(guard)

	var (
		succeeded    atomic.Int32
		seatRejected atomic.Int32
		otherErrs    atomic.Int32
		wg           sync.WaitGroup
	)
	for i := range 5 {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			_, _, _, err := svc.RegisterParentWithPhone(context.Background(), RegisterParentPhoneInput{
				Phone:        fmt.Sprintf("1390013900%d", idx),
				Password:     "StrongPass123!",
				DisplayName:  fmt.Sprintf("并发家长%d", idx),
				LinkCode:     "LINK-RACE-1",
				Relationship: "guardian",
			})
			if err == nil {
				succeeded.Add(1)
				return
			}
			appErr, ok := errors.AsType[*apierror.AppError](err)
			if ok && appErr.Status == http.StatusConflict && appErr.Code == "SEAT_LIMIT_EXCEEDED" {
				seatRejected.Add(1)
				return
			}
			otherErrs.Add(1)
		}(i)
	}
	wg.Wait()

	if succeeded.Load() != 1 || seatRejected.Load() != 4 || otherErrs.Load() != 0 {
		t.Fatalf("expected 1 succeeded, 4 SEAT_LIMIT_EXCEEDED, 0 other; got ok=%d seatRejected=%d other=%d",
			succeeded.Load(), seatRejected.Load(), otherErrs.Load())
	}
	if seatStore.seats["sch_parent_race"] != 10 {
		t.Fatalf("expected final active seats 10, got %d", seatStore.seats["sch_parent_race"])
	}
	if linkCode.UseCount != 1 {
		t.Fatalf("expected link code consumed strictly once (not by rejected attempts), got %d", linkCode.UseCount)
	}
}
