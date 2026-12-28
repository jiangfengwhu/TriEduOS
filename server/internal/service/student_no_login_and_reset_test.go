package service

import (
	"bytes"
	"context"
	"log/slog"
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

type fakeStudentNoAuthStore struct {
	*fakeAuthStore
	mu             sync.Mutex
	byPhone        map[string]*repository.UserWithCredentials
	byClassStudent map[string]*repository.UserWithCredentials // upperClassCode + ":" + studentNo
	bySchoolStu    map[string]*repository.UserWithCredentials // upperSchoolCode + ":" + studentNo
	byStudentNo    map[string][]repository.UserWithCredentials
	sessions       map[string]string // tokenHash -> userID
}

func newFakeStudentNoAuthStore() *fakeStudentNoAuthStore {
	return &fakeStudentNoAuthStore{
		fakeAuthStore:  newFakeAuthStore(),
		byPhone:        make(map[string]*repository.UserWithCredentials),
		byClassStudent: make(map[string]*repository.UserWithCredentials),
		bySchoolStu:    make(map[string]*repository.UserWithCredentials),
		byStudentNo:    make(map[string][]repository.UserWithCredentials),
		sessions:       make(map[string]string),
	}
}

func (f *fakeStudentNoAuthStore) CreateSession(_ context.Context, _, userID, tokenHash string, _ time.Time) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.sessions[tokenHash] = userID
	return nil
}

func (f *fakeStudentNoAuthStore) FindUserWithCredentialsByEmail(_ context.Context, lowerEmail string) (*repository.UserWithCredentials, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	u, ok := f.usersByEmail[lowerEmail]
	if !ok {
		return nil, nil
	}
	cred, ok := f.credentials[u.ID]
	if !ok {
		return nil, nil
	}
	return &repository.UserWithCredentials{
		User:         *u,
		Status:       "active",
		PasswordHash: cred.Hash,
		PasswordSalt: cred.Salt,
		Iterations:   cred.Iterations,
	}, nil
}

func (f *fakeStudentNoAuthStore) PhoneExists(_ context.Context, normalizedPhone string) (bool, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	_, ok := f.byPhone[normalizedPhone]
	return ok, nil
}

func (f *fakeStudentNoAuthStore) FindUserWithCredentialsByPhone(_ context.Context, normalizedPhone string) (*repository.UserWithCredentials, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	rec, ok := f.byPhone[normalizedPhone]
	if !ok {
		return nil, nil
	}
	cp := *rec
	return &cp, nil
}

func (f *fakeStudentNoAuthStore) ClaimUnclaimedStudentAccount(_ context.Context, _ string, _ string, _ string, _ auth.PasswordHashResult, _ time.Time) (*auth.AuthUser, error) {
	return nil, nil
}

func (f *fakeStudentNoAuthStore) FindStudentWithCredentialsByStudentNoInClass(_ context.Context, upperClassCode, studentNo string) (*repository.UserWithCredentials, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	rec, ok := f.byClassStudent[strings.ToUpper(strings.TrimSpace(upperClassCode))+":"+strings.TrimSpace(studentNo)]
	if !ok {
		return nil, nil
	}
	cp := *rec
	return &cp, nil
}

func (f *fakeStudentNoAuthStore) FindStudentWithCredentialsByStudentNoInSchool(_ context.Context, upperSchoolCode, studentNo string) (*repository.UserWithCredentials, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	rec, ok := f.bySchoolStu[strings.ToUpper(strings.TrimSpace(upperSchoolCode))+":"+strings.TrimSpace(studentNo)]
	if !ok {
		return nil, nil
	}
	cp := *rec
	return &cp, nil
}

func (f *fakeStudentNoAuthStore) FindStudentsWithCredentialsByStudentNo(_ context.Context, studentNo string, limit int) ([]repository.UserWithCredentials, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	list := f.byStudentNo[strings.TrimSpace(studentNo)]
	if limit > 0 && len(list) > limit {
		list = list[:limit]
	}
	out := make([]repository.UserWithCredentials, len(list))
	copy(out, list)
	return out, nil
}

func TestStudentNoLogin_ClassCode_SchoolCode_UniqueAndAmbiguous(t *testing.T) {
	store := newFakeStudentNoAuthStore()
	credA, err := auth.HashPassword("StudentPass123!")
	if err != nil {
		t.Fatalf("hash password: %v", err)
	}
	credB, err := auth.HashPassword("OtherSchoolPass123!")
	if err != nil {
		t.Fatalf("hash password: %v", err)
	}

	stuA := repository.UserWithCredentials{
		User: auth.AuthUser{
			ID:          "usr_stu_a",
			SchoolID:    "sch_alpha",
			Email:       "unclaimed+usr_stu_a@placeholder.trieduos.local",
			DisplayName: "林星辰",
			Role:        "student",
		},
		Status:       "active",
		PasswordHash: credA.Hash,
		PasswordSalt: credA.Salt,
		Iterations:   credA.Iterations,
	}
	stuB := repository.UserWithCredentials{
		User: auth.AuthUser{
			ID:          "usr_stu_b",
			SchoolID:    "sch_beta",
			Email:       "unclaimed+usr_stu_b@placeholder.trieduos.local",
			DisplayName: "周子墨",
			Role:        "student",
		},
		Status:       "active",
		PasswordHash: credB.Hash,
		PasswordSalt: credB.Salt,
		Iterations:   credB.Iterations,
	}

	// Shared student number across two schools: "20250901"
	store.byClassStudent["CLS-ALPHA1:20250901"] = &stuA
	store.bySchoolStu["ALPHA-K12:20250901"] = &stuA
	store.bySchoolStu["BETA-K12:20250901"] = &stuB
	store.byStudentNo["20250901"] = []repository.UserWithCredentials{stuA, stuB}

	// Globally unique student number: "20250999"
	store.byStudentNo["20250999"] = []repository.UserWithCredentials{stuA}

	// Existing 11-digit phone login remains unaffected
	phoneUser := repository.UserWithCredentials{
		User: auth.AuthUser{
			ID:          "usr_par_01",
			SchoolID:    "sch_alpha",
			Email:       "phone+usr_par_01@placeholder.trieduos.local",
			Phone:       "13800138000",
			DisplayName: "林家长",
			Role:        "parent",
		},
		Status:       "active",
		PasswordHash: credA.Hash,
		PasswordSalt: credA.Salt,
		Iterations:   credA.Iterations,
	}
	store.byPhone["13800138000"] = &phoneUser

	svc := NewAuthServiceWithStores(store, &fakeClassAuthzStore{})

	// 1. Class code + studentNo login succeeds
	u, tok, err := svc.Login(context.Background(), LoginInput{
		StudentNo: "20250901",
		ClassCode: "cls-alpha1",
		Password:  "StudentPass123!",
	})
	if err != nil || u == nil || u.ID != "usr_stu_a" || tok == "" {
		t.Fatalf("expected classCode+studentNo login success, got user=%v tok=%q err=%v", u, tok, err)
	}

	// 2. schoolCode:studentNo format succeeds
	u, tok, err = svc.Login(context.Background(), LoginInput{
		Identifier: "BETA-K12:20250901",
		Password:   "OtherSchoolPass123!",
	})
	if err != nil || u == nil || u.ID != "usr_stu_b" || tok == "" {
		t.Fatalf("expected schoolCode:studentNo login success, got user=%v tok=%q err=%v", u, tok, err)
	}

	// 3. Globally unique pure-numeric studentNo succeeds without class/school code
	u, tok, err = svc.Login(context.Background(), LoginInput{
		Identifier: "20250999",
		Password:   "StudentPass123!",
	})
	if err != nil || u == nil || u.ID != "usr_stu_a" || tok == "" {
		t.Fatalf("expected unique studentNo login success, got user=%v tok=%q err=%v", u, tok, err)
	}

	// 4. Multi-school duplicate studentNo without classCode/schoolCode returns 409 AMBIGUOUS_STUDENT_NO
	// and masks studentNo in logs.
	var logBuf bytes.Buffer
	prevLogger := slog.Default()
	slog.SetDefault(slog.New(slog.NewJSONHandler(&logBuf, nil)))
	defer slog.SetDefault(prevLogger)

	_, _, err = svc.Login(context.Background(), LoginInput{
		Identifier: "20250901",
		Password:   "StudentPass123!",
	})
	assertAppError(t, err, http.StatusConflict, "AMBIGUOUS_STUDENT_NO")
	if strings.Contains(logBuf.String(), "20250901") {
		t.Fatalf("expected studentNo to be masked in logs, got: %s", logBuf.String())
	}
	if !strings.Contains(logBuf.String(), "20****01") {
		t.Fatalf("expected masked studentNo 20****01 in logs, got: %s", logBuf.String())
	}

	// 5. Existing 11-digit phone login continues to work
	u, tok, err = svc.Login(context.Background(), LoginInput{
		Identifier: "13800138000",
		Password:   "StudentPass123!",
	})
	if err != nil || u == nil || u.ID != "usr_par_01" || tok == "" {
		t.Fatalf("expected 11-digit phone login success, got user=%v tok=%q err=%v", u, tok, err)
	}
}

func TestStudentNoLogin_DedicatedRateLimitAndRace(t *testing.T) {
	store := newFakeStudentNoAuthStore()
	cred, _ := auth.HashPassword("RightPassword123!")
	stu := repository.UserWithCredentials{
		User: auth.AuthUser{
			ID:          "usr_stu_rl",
			SchoolID:    "sch_alpha",
			DisplayName: "陈雨桐",
			Role:        "student",
		},
		Status:       "active",
		PasswordHash: cred.Hash,
		PasswordSalt: cred.Salt,
		Iterations:   cred.Iterations,
	}
	store.byClassStudent["CLS-RL01:S202501"] = &stu
	store.byClassStudent["CLS-RL02:S202501"] = &stu
	otherStu := stu
	otherStu.User.ID = "usr_stu_rl_02"
	store.byClassStudent["CLS-RL02:S202502"] = &otherStu

	svc := NewAuthServiceWithStores(store, &fakeClassAuthzStore{})

	// Exhaust loginRateMaxRequests (10) on CLS-RL01:S202501 concurrently to verify -race safety
	var wg sync.WaitGroup
	for i := 0; i < loginRateMaxRequests; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, _, _ = svc.Login(context.Background(), LoginInput{
				StudentNo: "S202501",
				ClassCode: "CLS-RL01",
				Password:  "WrongPass!",
			})
		}()
	}
	wg.Wait()

	// Next attempt on CLS-RL01:S202501 must be rate limited (429)
	_, _, err := svc.Login(context.Background(), LoginInput{
		StudentNo: "S202501",
		ClassCode: "CLS-RL01",
		Password:  "RightPassword123!",
	})
	assertAppError(t, err, http.StatusTooManyRequests, "RATE_LIMITED")

	// Unified bucket: switching classCode to CLS-RL02 for the same studentNo S202501 is STILL rate limited (429)
	_, _, err = svc.Login(context.Background(), LoginInput{
		StudentNo: "S202501",
		ClassCode: "CLS-RL02",
		Password:  "RightPassword123!",
	})
	assertAppError(t, err, http.StatusTooManyRequests, "RATE_LIMITED")

	// Independent student number: S202502 is NOT blocked by S202501 attempts
	u, tok, err := svc.Login(context.Background(), LoginInput{
		StudentNo: "S202502",
		ClassCode: "CLS-RL02",
		Password:  "RightPassword123!",
	})
	if err != nil || u == nil || tok == "" {
		t.Fatalf("expected distinct studentNo rate limit key to succeed, got err=%v", err)
	}
}

type fakeClassStudentPasswordStore struct {
	mu           sync.Mutex
	managed      map[string]bool // teacherID + ":" + classID
	students     map[string]*repository.ResetClassStudentPasswordResult
	savedCreds   map[string]auth.PasswordHashResult
	auditActions []string
}

func (f *fakeClassStudentPasswordStore) IsTeacherOfClass(_ context.Context, user *auth.AuthUser, classID string) (bool, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if user == nil {
		return false, nil
	}
	return f.managed[user.ID+":"+classID], nil
}

func (f *fakeClassStudentPasswordStore) ResetClassStudentPassword(
	_ context.Context,
	schoolID, classID, studentID string,
	cred auth.PasswordHashResult,
	_ time.Time,
) (*repository.ResetClassStudentPasswordResult, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	rec, ok := f.students[schoolID+":"+classID+":"+studentID]
	if !ok {
		return nil, repository.ErrStudentNotInClassOrSchool
	}
	f.savedCreds[studentID] = cred
	cp := *rec
	if cp.PreviousStatus == "unclaimed" {
		cp.AccountActivated = true
	}
	return &cp, nil
}

func (f *fakeClassStudentPasswordStore) InsertRosterAuditLog(_ context.Context, _, _, _ string, _ *string, action string, _ map[string]any) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.auditActions = append(f.auditActions, action)
}

func TestClassService_ResetClassStudentPassword_AuthzIsolationAndRace(t *testing.T) {
	pwStore := &fakeClassStudentPasswordStore{
		managed: map[string]bool{
			"usr_t_a:cls_a": true,
			"usr_t_b:cls_b": true,
		},
		students: map[string]*repository.ResetClassStudentPasswordResult{
			"sch_a:cls_a:usr_stu_1": {
				StudentID:      "usr_stu_1",
				DisplayName:    "林星辰",
				DisplayNameEn:  "Lin Xingchen",
				StudentNo:      "20250901",
				PreviousStatus: "unclaimed",
			},
		},
		savedCreds: make(map[string]auth.PasswordHashResult),
	}

	svc := NewClassService(nil)
	svc.SetStudentPasswordStore(pwStore)

	teacherA := &auth.AuthUser{ID: "usr_t_a", SchoolID: "sch_a", Role: "teacher"}
	teacherOtherClass := &auth.AuthUser{ID: "usr_t_b", SchoolID: "sch_a", Role: "teacher"}
	teacherOtherSchool := &auth.AuthUser{ID: "usr_t_a", SchoolID: "sch_other", Role: "teacher"}
	studentActor := &auth.AuthUser{ID: "usr_stu_1", SchoolID: "sch_a", Role: "student"}

	// 1. Student actor forbidden
	_, err := svc.ResetClassStudentPassword(context.Background(), studentActor, "cls_a", "usr_stu_1", ResetClassStudentPasswordInput{})
	assertAppError(t, err, http.StatusForbidden, "FORBIDDEN")

	// 2. Teacher not managing target class forbidden
	_, err = svc.ResetClassStudentPassword(context.Background(), teacherOtherClass, "cls_a", "usr_stu_1", ResetClassStudentPasswordInput{})
	assertAppError(t, err, http.StatusForbidden, "FORBIDDEN")

	// 3. Cross-school isolation: teacher with different schoolId cannot reset student in sch_a
	_, err = svc.ResetClassStudentPassword(context.Background(), teacherOtherSchool, "cls_a", "usr_stu_1", ResetClassStudentPasswordInput{})
	assertAppError(t, err, http.StatusNotFound, "STUDENT_NOT_IN_CLASS")

	// 4. Weak custom password rejected
	_, err = svc.ResetClassStudentPassword(context.Background(), teacherA, "cls_a", "usr_stu_1", ResetClassStudentPasswordInput{
		NewPassword: "short",
	})
	assertAppError(t, err, http.StatusBadRequest, "WEAK_PASSWORD")

	// 5. Auto-generated temporary password succeeds, activates unclaimed student, and hashes validly
	res, err := svc.ResetClassStudentPassword(context.Background(), teacherA, "cls_a", "usr_stu_1", ResetClassStudentPasswordInput{})
	if err != nil {
		t.Fatalf("expected reset success, got err=%v", err)
	}
	if len(res.TemporaryPassword) < 8 || !res.AccountActivated || res.StudentNo != "20250901" {
		t.Fatalf("unexpected reset response: %+v", res)
	}
	cred := pwStore.savedCreds["usr_stu_1"]
	if !auth.VerifyPassword(res.TemporaryPassword, cred.Hash, cred.Salt, cred.Iterations) {
		t.Fatalf("saved password hash did not verify against returned temporary password")
	}

	// 6. Concurrent resets are race-safe
	var wg sync.WaitGroup
	for i := 0; i < 4; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, _ = svc.ResetClassStudentPassword(context.Background(), teacherA, "cls_a", "usr_stu_1", ResetClassStudentPasswordInput{})
		}()
	}
	wg.Wait()
}
