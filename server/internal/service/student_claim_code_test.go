package service

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

type fakeClaimCodeAuthStore struct {
	AuthStore
	mu              sync.Mutex
	users           map[string]*auth.AuthUser
	statuses        map[string]string
	claimCodes      map[string]*repository.StudentClaimCodeRecord
	emails          map[string]string
	sessionsCreated int
}

func newFakeClaimCodeAuthStore() *fakeClaimCodeAuthStore {
	return &fakeClaimCodeAuthStore{
		users:      make(map[string]*auth.AuthUser),
		statuses:   make(map[string]string),
		claimCodes: make(map[string]*repository.StudentClaimCodeRecord),
		emails:     make(map[string]string),
	}
}

func (f *fakeClaimCodeAuthStore) CreateSession(_ context.Context, _, _, _ string, _ time.Time) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.sessionsCreated++
	return nil
}

func (f *fakeClaimCodeAuthStore) ClaimUnclaimedStudentAccountWithCode(
	_ context.Context,
	userID, rawClaimCode, optionalEmail, preferredLocale string,
	_ auth.PasswordHashResult,
	now time.Time,
) (*auth.AuthUser, bool, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.statuses[userID] != "unclaimed" {
		return nil, false, repository.ErrClaimVerificationFailed
	}
	rec := f.claimCodes[userID]
	if rec == nil || rec.Status != "active" {
		return nil, false, repository.ErrClaimVerificationFailed
	}
	if !now.UTC().Before(rec.ExpiresAt.UTC()) {
		rec.Status = "revoked"
		rec.CodeCiphertext = ""
		return nil, false, repository.ErrClaimVerificationFailed
	}
	if !auth.VerifyStudentClaimCodeHash(rawClaimCode, rec.CodeHash) {
		rec.FailedAttempts++
		if rec.FailedAttempts >= rec.MaxAttempts {
			rec.Status = "locked"
			rec.CodeCiphertext = ""
			return nil, true, repository.ErrClaimVerificationFailed
		}
		return nil, false, repository.ErrClaimVerificationFailed
	}
	if optionalEmail != "" {
		if owner, exists := f.emails[strings.ToLower(optionalEmail)]; exists && owner != userID {
			return nil, false, repository.ErrClaimEmailAlreadyExists
		}
	}
	rec.Status = "used"
	rec.CodeCiphertext = ""
	f.statuses[userID] = "active"
	u := *f.users[userID]
	if optionalEmail != "" {
		u.Email = strings.ToLower(optionalEmail)
		f.emails[u.Email] = userID
	}
	u.PreferredLocale = preferredLocale
	f.users[userID] = &u
	return &u, false, nil
}

func (f *fakeClaimCodeAuthStore) ListActiveClaimCodesByStudents(
	_ context.Context,
	studentUserIDs []string,
	now time.Time,
) (map[string]*repository.StudentClaimCodeRecord, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	out := make(map[string]*repository.StudentClaimCodeRecord)
	for _, id := range studentUserIDs {
		rec := f.claimCodes[id]
		if rec != nil && rec.Status == "active" && now.UTC().Before(rec.ExpiresAt.UTC()) {
			cp := *rec
			out[id] = &cp
		}
	}
	return out, nil
}

func (f *fakeClaimCodeAuthStore) BatchUpsertStudentClaimCodes(
	_ context.Context,
	schoolID, _ string,
	items []repository.StudentClaimCodeCreateItem,
	_ time.Time,
) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	for _, it := range items {
		f.claimCodes[it.StudentUserID] = &repository.StudentClaimCodeRecord{
			ID:             it.ID,
			SchoolID:       schoolID,
			StudentUserID:  it.StudentUserID,
			CodeHash:       it.CodeHash,
			CodeCiphertext: it.CodeCiphertext,
			Status:         "active",
			FailedAttempts: 0,
			MaxAttempts:    it.MaxAttempts,
			ExpiresAt:      it.ExpiresAt,
		}
	}
	return nil
}

func (f *fakeClaimCodeAuthStore) RotateStudentClaimCode(
	_ context.Context,
	schoolID, _, studentUserID, _ string,
	item repository.StudentClaimCodeCreateItem,
	_ time.Time,
) (*repository.UnclaimedStudentRecord, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	u, ok := f.users[studentUserID]
	if !ok || u.SchoolID != schoolID {
		return nil, repository.ErrStudentNotInClass
	}
	if f.statuses[studentUserID] != "unclaimed" {
		return nil, repository.ErrStudentAlreadyClaimed
	}
	f.claimCodes[studentUserID] = &repository.StudentClaimCodeRecord{
		ID:             item.ID,
		SchoolID:       schoolID,
		StudentUserID:  studentUserID,
		CodeHash:       item.CodeHash,
		CodeCiphertext: item.CodeCiphertext,
		Status:         "active",
		FailedAttempts: 0,
		MaxAttempts:    item.MaxAttempts,
		ExpiresAt:      item.ExpiresAt,
	}
	return &repository.UnclaimedStudentRecord{
		UserID:        u.ID,
		SchoolID:      u.SchoolID,
		Email:         u.Email,
		DisplayName:   u.DisplayName,
		DisplayNameEn: u.DisplayNameEn,
		StudentNo:     "20260001",
		Status:        "unclaimed",
	}, nil
}

type fakeClaimClassStore struct {
	invites       map[string]*repository.ActiveInviteRecord
	schools       map[string]string
	students      map[string]*repository.UnclaimedStudentRecord
	classSummary  map[string]*repository.SchoolClassSummary
	roster        map[string][]repository.ClassStudentSummary
	teacherAccess map[string]bool
}

func (f *fakeClaimClassStore) IsTeacherOfStudent(_ context.Context, _ *auth.AuthUser, _ string) (bool, error) {
	return true, nil
}
func (f *fakeClaimClassStore) FindActiveInviteByCode(_ context.Context, upperCode string) (*repository.ActiveInviteRecord, error) {
	return f.invites[strings.ToUpper(upperCode)], nil
}
func (f *fakeClaimClassStore) FindSchoolIDByCode(_ context.Context, schoolCode string) (string, error) {
	return f.schools[strings.ToUpper(schoolCode)], nil
}
func (f *fakeClaimClassStore) FindUnclaimedStudentForClaim(_ context.Context, schoolID, classID, displayName, studentNo string) (*repository.UnclaimedStudentRecord, error) {
	key := schoolID + "|" + classID + "|" + strings.TrimSpace(displayName) + "|" + strings.TrimSpace(studentNo)
	if rec, ok := f.students[key]; ok {
		return rec, nil
	}
	keyNoClass := schoolID + "||" + strings.TrimSpace(displayName) + "|" + strings.TrimSpace(studentNo)
	return f.students[keyNoClass], nil
}
func (f *fakeClaimClassStore) IsTeacherOfClass(_ context.Context, user *auth.AuthUser, classID string) (bool, error) {
	if user == nil {
		return false, nil
	}
	return f.teacherAccess[user.ID+"|"+classID], nil
}
func (f *fakeClaimClassStore) ListClassStudents(_ context.Context, classID string) ([]repository.ClassStudentSummary, error) {
	return f.roster[classID], nil
}
func (f *fakeClaimClassStore) GetClassSummaryByID(_ context.Context, classID string) (*repository.SchoolClassSummary, error) {
	return f.classSummary[classID], nil
}

type recordingAuditStore struct {
	mu      sync.Mutex
	entries []repository.SecurityAuditLogInput
}

func (r *recordingAuditStore) Insert(_ context.Context, item repository.SecurityAuditLogInput) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.entries = append(r.entries, item)
	return nil
}

func (r *recordingAuditStore) InsertTx(_ context.Context, _ pgx.Tx, item repository.SecurityAuditLogInput) error {
	return r.Insert(context.Background(), item)
}

func (r *recordingAuditStore) List(_ context.Context, _ repository.SecurityAuditLogFilter) ([]repository.SecurityAuditLog, int64, error) {
	return nil, 0, nil
}

func TestStudentClaimCodeCryptoHelpers(t *testing.T) {
	seen := make(map[string]struct{}, 100)
	for i := 0; i < 100; i++ {
		code, err := auth.GenerateStudentClaimCode()
		if err != nil {
			t.Fatalf("GenerateStudentClaimCode failed: %v", err)
		}
		if len(code) != 9 || code[4] != '-' {
			t.Fatalf("expected XXXX-XXXX format, got %q", code)
		}
		norm := auth.NormalizeStudentClaimCode(code)
		if len(norm) != 8 {
			t.Fatalf("expected 8-char normalized code, got %q", norm)
		}
		if strings.ContainsAny(norm, "01ILO") {
			t.Fatalf("claim code %q contains ambiguous character", norm)
		}
		seen[norm] = struct{}{}
	}
	if len(seen) < 99 {
		t.Fatalf("expected unique high-entropy claim codes, got %d unique out of 100", len(seen))
	}

	code := "K7M9-P3R8"
	h := auth.HashStudentClaimCode(code)
	if !auth.VerifyStudentClaimCodeHash("k7m9 p3r8", h) {
		t.Fatalf("expected lowercase space-separated code to verify against hash")
	}
	if !auth.VerifyStudentClaimCodeHash("K7M9P3R8", h) {
		t.Fatalf("expected unhyphenated code to verify against hash")
	}
	if auth.VerifyStudentClaimCodeHash("K7M9-P3R9", h) {
		t.Fatalf("expected mismatched code to fail verification")
	}

	cipher := auth.NewClaimCodeCipher("test-jwt-secret-32-bytes-minimum!!")
	ct, err := cipher.Encrypt(code)
	if err != nil {
		t.Fatalf("Encrypt failed: %v", err)
	}
	if strings.Contains(ct, code) || strings.Contains(ct, "K7M9") {
		t.Fatalf("ciphertext must not contain plaintext")
	}
	plain, err := cipher.Decrypt(ct)
	if err != nil || plain != code {
		t.Fatalf("Decrypt failed: plain=%q err=%v", plain, err)
	}
}

func TestClaimStudentAccount_SixFailureScenariosUnifiedErrorAndLockout(t *testing.T) {
	ctx := context.Background()
	now := time.Date(2026, 12, 27, 10, 0, 0, 0, time.UTC)
	cipher := auth.NewClaimCodeCipher("unit-test-secret-material-1234567890")

	authStore := newFakeClaimCodeAuthStore()
	auditStore := &recordingAuditStore{}
	auditSvc := NewAuditService(auditStore)

	unclaimedUser := &auth.AuthUser{
		ID:            "usr_stu_unclaimed",
		SchoolID:      "sch_01",
		Email:         "unclaimed+usr_stu_unclaimed@placeholder.trieduos.local",
		DisplayName:   "林星辰",
		DisplayNameEn: "Xingchen Lin",
		Role:          "student",
	}
	activeUser := &auth.AuthUser{
		ID:            "usr_stu_active",
		SchoolID:      "sch_01",
		Email:         "active@trieduos.edu",
		DisplayName:   "已激活同学",
		DisplayNameEn: "Active Student",
		Role:          "student",
	}
	expiredUser := &auth.AuthUser{
		ID:            "usr_stu_expired",
		SchoolID:      "sch_01",
		Email:         "unclaimed+usr_stu_expired@placeholder.trieduos.local",
		DisplayName:   "过期同学",
		DisplayNameEn: "Expired Student",
		Role:          "student",
	}
	authStore.users[unclaimedUser.ID] = unclaimedUser
	authStore.statuses[unclaimedUser.ID] = "unclaimed"
	authStore.users[activeUser.ID] = activeUser
	authStore.statuses[activeUser.ID] = "active"
	authStore.users[expiredUser.ID] = expiredUser
	authStore.statuses[expiredUser.ID] = "unclaimed"

	validCode := "ABCD-EFGH"
	expiredCode := "WXYZ-2345"
	authStore.claimCodes[unclaimedUser.ID] = &repository.StudentClaimCodeRecord{
		ID:            "scc_1",
		SchoolID:      "sch_01",
		StudentUserID: unclaimedUser.ID,
		CodeHash:      auth.HashStudentClaimCode(validCode),
		Status:        "active",
		MaxAttempts:   5,
		ExpiresAt:     now.Add(24 * time.Hour),
	}
	authStore.claimCodes[expiredUser.ID] = &repository.StudentClaimCodeRecord{
		ID:            "scc_2",
		SchoolID:      "sch_01",
		StudentUserID: expiredUser.ID,
		CodeHash:      auth.HashStudentClaimCode(expiredCode),
		Status:        "active",
		MaxAttempts:   5,
		ExpiresAt:     now.Add(-1 * time.Hour),
	}

	classStore := &fakeClaimClassStore{
		invites: map[string]*repository.ActiveInviteRecord{
			"CLS-VALID1": {ID: "inv_1", ClassID: "cls_1", SchoolID: "sch_01"},
		},
		schools: map[string]string{
			"SCH-01": "sch_01",
		},
		students: map[string]*repository.UnclaimedStudentRecord{
			"sch_01|cls_1|林星辰|20260001": {
				UserID: unclaimedUser.ID, SchoolID: "sch_01", DisplayName: "林星辰", StudentNo: "20260001", Status: "unclaimed",
			},
			"sch_01|cls_1|已激活同学|20260002": {
				UserID: activeUser.ID, SchoolID: "sch_01", DisplayName: "已激活同学", StudentNo: "20260002", Status: "active",
			},
			"sch_01|cls_1|过期同学|20260003": {
				UserID: expiredUser.ID, SchoolID: "sch_01", DisplayName: "过期同学", StudentNo: "20260003", Status: "unclaimed",
			},
		},
	}

	svc := NewAuthServiceWithStores(authStore, classStore)
	svc.SetAuditService(auditSvc)
	svc.SetClaimCodeCipher(cipher)
	svc.SetClock(func() time.Time { return now })
	// Disable service rate limiter for this unit test to inspect all 6 failure cases + 5-attempt lockout
	svc.claimRateLimiter = nil

	assertUnifiedError := func(name string, err error) {
		t.Helper()
		if err == nil {
			t.Fatalf("%s: expected error, got nil", name)
		}
		var appErr *apierror.AppError
		if !errors.As(err, &appErr) {
			t.Fatalf("%s: expected *apierror.AppError, got %T (%v)", name, err, err)
		}
		if appErr.Status != http.StatusUnauthorized || appErr.Code != claimVerificationFailedCode {
			t.Fatalf("%s: expected 401 %s, got %d %s (%s)", name, claimVerificationFailedCode, appErr.Status, appErr.Code, appErr.Message)
		}
	}

	// 1. Invalid class invite code
	_, _, err := svc.ClaimStudentAccount(ctx, ClaimStudentAccountInput{
		JoinCode: "CLS-NOPE", DisplayName: "林星辰", StudentNo: "20260001", ClaimCode: validCode, Password: "Password123!",
	})
	assertUnifiedError("invalid joinCode", err)

	// 2. Invalid school code
	_, _, err = svc.ClaimStudentAccount(ctx, ClaimStudentAccountInput{
		SchoolCode: "SCH-NOPE", DisplayName: "林星辰", StudentNo: "20260001", ClaimCode: validCode, Password: "Password123!",
	})
	assertUnifiedError("invalid schoolCode", err)

	// 3. Non-existent student
	_, _, err = svc.ClaimStudentAccount(ctx, ClaimStudentAccountInput{
		JoinCode: "CLS-VALID1", DisplayName: "查无此人", StudentNo: "99999999", ClaimCode: validCode, Password: "Password123!",
	})
	assertUnifiedError("student not found", err)

	// 4. Already claimed/active student
	_, _, err = svc.ClaimStudentAccount(ctx, ClaimStudentAccountInput{
		JoinCode: "CLS-VALID1", DisplayName: "已激活同学", StudentNo: "20260002", ClaimCode: validCode, Password: "Password123!",
	})
	assertUnifiedError("already claimed", err)

	// 5. Missing claim code
	_, _, err = svc.ClaimStudentAccount(ctx, ClaimStudentAccountInput{
		JoinCode: "CLS-VALID1", DisplayName: "林星辰", StudentNo: "20260001", ClaimCode: "", Password: "Password123!",
	})
	assertUnifiedError("missing claimCode", err)

	// 6. Expired claim code
	_, _, err = svc.ClaimStudentAccount(ctx, ClaimStudentAccountInput{
		JoinCode: "CLS-VALID1", DisplayName: "过期同学", StudentNo: "20260003", ClaimCode: expiredCode, Password: "Password123!",
	})
	assertUnifiedError("expired claimCode", err)

	// 7. 5 consecutive wrong claim codes auto-lock the code and record audit log without plaintext
	for i := 0; i < 5; i++ {
		_, _, err = svc.ClaimStudentAccount(ctx, ClaimStudentAccountInput{
			JoinCode: "CLS-VALID1", DisplayName: "林星辰", StudentNo: "20260001", ClaimCode: "WRNG-CODE", Password: "Password123!",
		})
		assertUnifiedError("wrong claimCode attempt", err)
	}
	if authStore.claimCodes[unclaimedUser.ID].Status != "locked" {
		t.Fatalf("expected claim code to be locked after 5 failed attempts, got %q", authStore.claimCodes[unclaimedUser.ID].Status)
	}
	if authStore.statuses[unclaimedUser.ID] != "unclaimed" {
		t.Fatalf("expected student to remain unclaimed after failed attempts")
	}

	// Even providing the previously valid code now fails because it is locked!
	_, _, err = svc.ClaimStudentAccount(ctx, ClaimStudentAccountInput{
		JoinCode: "CLS-VALID1", DisplayName: "林星辰", StudentNo: "20260001", ClaimCode: validCode, Password: "Password123!",
	})
	assertUnifiedError("locked claimCode rejected even with old valid code", err)

	// Verify audit log recorded lockout without leaking plaintext claim code
	var foundLockAudit bool
	for _, entry := range auditStore.entries {
		raw, _ := json.Marshal(entry)
		if strings.Contains(string(raw), validCode) || strings.Contains(string(raw), "WRNG-CODE") {
			t.Fatalf("audit log leaked plaintext claim code: %s", string(raw))
		}
		if entry.Action == "auth.student_claim_code_locked" {
			foundLockAudit = true
		}
	}
	if !foundLockAudit {
		t.Fatalf("expected auth.student_claim_code_locked audit entry")
	}
}

func TestBatchIssueAndRotateStudentClaimCodes_AuthzAndAuditSanitization(t *testing.T) {
	ctx := context.Background()
	now := time.Date(2026, 12, 27, 10, 0, 0, 0, time.UTC)
	cipher := auth.NewClaimCodeCipher("unit-test-secret-material-1234567890")

	authStore := newFakeClaimCodeAuthStore()
	auditStore := &recordingAuditStore{}
	auditSvc := NewAuditService(auditStore)

	unclaimed1 := &auth.AuthUser{ID: "stu_1", SchoolID: "sch_01", DisplayName: "学生一", Role: "student"}
	unclaimed2 := &auth.AuthUser{ID: "stu_2", SchoolID: "sch_01", DisplayName: "学生二", Role: "student"}
	active3 := &auth.AuthUser{ID: "stu_3", SchoolID: "sch_01", DisplayName: "学生三", Role: "student"}
	authStore.users["stu_1"] = unclaimed1
	authStore.statuses["stu_1"] = "unclaimed"
	authStore.users["stu_2"] = unclaimed2
	authStore.statuses["stu_2"] = "unclaimed"
	authStore.users["stu_3"] = active3
	authStore.statuses["stu_3"] = "active"

	classStore := &fakeClaimClassStore{
		classSummary: map[string]*repository.SchoolClassSummary{
			"cls_1": {ID: "cls_1", ClassName: "初一(1)班"},
		},
		roster: map[string][]repository.ClassStudentSummary{
			"cls_1": {
				{StudentID: "stu_1", DisplayName: "学生一", StudentNo: "1001", Status: "unclaimed"},
				{StudentID: "stu_2", DisplayName: "学生二", StudentNo: "1002", Status: "unclaimed"},
				{StudentID: "stu_3", DisplayName: "学生三", StudentNo: "1003", Status: "active"},
			},
		},
		teacherAccess: map[string]bool{
			"tch_1|cls_1": true,
		},
	}

	svc := NewAuthServiceWithStores(authStore, classStore)
	svc.SetAuditService(auditSvc)
	svc.SetClaimCodeCipher(cipher)
	svc.SetClock(func() time.Time { return now })

	teacher := &auth.AuthUser{ID: "tch_1", SchoolID: "sch_01", Role: "teacher"}
	otherTeacher := &auth.AuthUser{ID: "tch_2", SchoolID: "sch_01", Role: "teacher"}
	studentActor := &auth.AuthUser{ID: "stu_3", SchoolID: "sch_01", Role: "student"}

	// Unauthorized actors are rejected
	if _, err := svc.BatchIssueClassClaimCodes(ctx, studentActor, "cls_1", false); err == nil {
		t.Fatalf("expected student to be forbidden from batch issuing claim codes")
	}
	if _, err := svc.BatchIssueClassClaimCodes(ctx, otherTeacher, "cls_1", false); err == nil {
		t.Fatalf("expected non-managing teacher to be forbidden from batch issuing claim codes")
	}

	// Batch issue backfills both unclaimed students and skips active student
	batchRes, err := svc.BatchIssueClassClaimCodes(ctx, teacher, "cls_1", false)
	if err != nil {
		t.Fatalf("BatchIssueClassClaimCodes failed: %v", err)
	}
	if batchRes.IssuedCount != 2 || batchRes.ReusedCount != 0 || len(batchRes.Items) != 2 {
		t.Fatalf("expected 2 issued / 0 reused, got %+v", batchRes)
	}
	if batchRes.Items[0].ClaimCode == batchRes.Items[1].ClaimCode {
		t.Fatalf("expected distinct claim codes per student")
	}
	oldCode1 := batchRes.Items[0].ClaimCode

	// Second call with regenerate=false reuses existing active codes
	batchRes2, err := svc.BatchIssueClassClaimCodes(ctx, teacher, "cls_1", false)
	if err != nil {
		t.Fatalf("second BatchIssueClassClaimCodes failed: %v", err)
	}
	if batchRes2.IssuedCount != 0 || batchRes2.ReusedCount != 2 {
		t.Fatalf("expected 0 issued / 2 reused, got %+v", batchRes2)
	}
	if batchRes2.Items[0].ClaimCode != oldCode1 {
		t.Fatalf("expected reused code %q, got %q", oldCode1, batchRes2.Items[0].ClaimCode)
	}

	// Rotating for an active student returns 409 STUDENT_ALREADY_CLAIMED
	_, err = svc.RotateStudentClaimCode(ctx, teacher, "cls_1", "stu_3")
	var appErr *apierror.AppError
	if !errors.As(err, &appErr) || appErr.Status != http.StatusConflict || appErr.Code != "STUDENT_ALREADY_CLAIMED" {
		t.Fatalf("expected 409 STUDENT_ALREADY_CLAIMED for active student rotation, got %v", err)
	}

	// Rotating for unclaimed student issues a brand-new code
	rotRes, err := svc.RotateStudentClaimCode(ctx, teacher, "cls_1", "stu_1")
	if err != nil {
		t.Fatalf("RotateStudentClaimCode failed: %v", err)
	}
	if rotRes.ClaimCode == "" || rotRes.ClaimCode == oldCode1 {
		t.Fatalf("expected new rotated code different from %q, got %q", oldCode1, rotRes.ClaimCode)
	}

	// Audit logs must never contain any plaintext claim codes
	for _, entry := range auditStore.entries {
		raw, _ := json.Marshal(entry)
		for _, secret := range []string{oldCode1, batchRes.Items[1].ClaimCode, rotRes.ClaimCode} {
			if strings.Contains(string(raw), secret) || strings.Contains(string(raw), auth.NormalizeStudentClaimCode(secret)) {
				t.Fatalf("audit log leaked plaintext claim code %q: %s", secret, string(raw))
			}
		}
	}
}
