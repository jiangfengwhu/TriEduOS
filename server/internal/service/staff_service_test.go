package service

import (
	"context"
	"errors"
	"fmt"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/mail"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

type fakeStaffMailer struct {
	configured bool
	mu         sync.Mutex
	sent       []mail.Message
	failNext   error
}

func (m *fakeStaffMailer) Provider() string   { return "mock" }
func (m *fakeStaffMailer) IsConfigured() bool { return m.configured }
func (m *fakeStaffMailer) Send(_ context.Context, msg mail.Message) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.failNext != nil {
		err := m.failNext
		m.failNext = nil
		return err
	}
	m.sent = append(m.sent, msg)
	return nil
}

type fakeStaffAuditStore struct {
	mu      sync.Mutex
	entries []repository.SecurityAuditLogInput
}

func (a *fakeStaffAuditStore) Insert(_ context.Context, in repository.SecurityAuditLogInput) error {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.entries = append(a.entries, in)
	return nil
}

func (a *fakeStaffAuditStore) InsertTx(_ context.Context, _ pgx.Tx, in repository.SecurityAuditLogInput) error {
	return a.Insert(context.Background(), in)
}

func (a *fakeStaffAuditStore) List(_ context.Context, _ repository.SecurityAuditLogFilter) ([]repository.SecurityAuditLog, int64, error) {
	return nil, 0, nil
}

type fakeStaffToken struct {
	id        string
	schoolID  string
	userID    string
	tokenHash string
	expiresAt time.Time
	usedAt    *time.Time
	revokedAt *time.Time
}

type fakeStaffUser struct {
	summary  repository.StaffMemberSummary
	cred     *auth.PasswordHashResult
	sessions int
}

type fakeStaffCourse struct {
	id        string
	schoolID  string
	classID   string
	teacherID string
	code      string
	nameZh    string
}

type fakeStaffClass struct {
	id       string
	schoolID string
	name     string
	homeroom string
	collabs  map[string]string // teacherID -> role
}

type fakeStaffStore struct {
	mu                      sync.Mutex
	schools                 map[string]*repository.SchoolRecord
	users                   map[string]*fakeStaffUser
	tokens                  map[string]*fakeStaffToken // tokenHash -> token
	courses                 map[string]*fakeStaffCourse
	classes                 map[string]*fakeStaffClass
	sessionCount            map[string]int
	emailExistsCalls        int
	findExistingEmailsCalls int
	provisionSingleCalls    int
	provisionBatchCalls     int
	getStaffByIDCalls       int
	batchProvisionErr       error
}

func newFakeStaffStore() *fakeStaffStore {
	return &fakeStaffStore{
		schools:      make(map[string]*repository.SchoolRecord),
		users:        make(map[string]*fakeStaffUser),
		tokens:       make(map[string]*fakeStaffToken),
		courses:      make(map[string]*fakeStaffCourse),
		classes:      make(map[string]*fakeStaffClass),
		sessionCount: make(map[string]int),
	}
}

func (f *fakeStaffStore) CreateSession(_ context.Context, _, userID, _ string, _ time.Time) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.sessionCount[userID]++
	if u, ok := f.users[userID]; ok {
		u.sessions++
	}
	return nil
}

func (f *fakeStaffStore) HasFormalSchool(_ context.Context) (bool, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	for _, s := range f.schools {
		if !s.IsDemo && s.ID != auth.DefaultSchoolID {
			return true, nil
		}
	}
	return false, nil
}

func (f *fakeStaffStore) GetSchoolByID(_ context.Context, schoolID string) (*repository.SchoolRecord, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	s, ok := f.schools[schoolID]
	if !ok {
		return nil, nil
	}
	cp := *s
	return &cp, nil
}

func (f *fakeStaffStore) SchoolCodeExists(_ context.Context, upperCode string) (bool, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	for _, s := range f.schools {
		if strings.EqualFold(s.Code, upperCode) {
			return true, nil
		}
	}
	return false, nil
}

func (f *fakeStaffStore) EmailExists(_ context.Context, lowerEmail string) (bool, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.emailExistsCalls++
	for _, u := range f.users {
		if strings.EqualFold(u.summary.Email, lowerEmail) {
			return true, nil
		}
	}
	return false, nil
}

func (f *fakeStaffStore) FindExistingEmails(_ context.Context, emails []string) (map[string]bool, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.findExistingEmailsCalls++
	want := make(map[string]struct{}, len(emails))
	for _, e := range emails {
		if norm := strings.ToLower(strings.TrimSpace(e)); norm != "" {
			want[norm] = struct{}{}
		}
	}
	existing := make(map[string]bool)
	for _, u := range f.users {
		norm := strings.ToLower(strings.TrimSpace(u.summary.Email))
		if _, ok := want[norm]; ok {
			existing[norm] = true
		}
	}
	return existing, nil
}

func (f *fakeStaffStore) BootstrapSchoolWithAdmin(
	_ context.Context,
	school repository.SchoolRecord,
	adminUser auth.AuthUser,
	_ string,
	cred auth.PasswordHashResult,
	now time.Time,
) (*repository.SchoolRecord, *auth.AuthUser, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	for _, s := range f.schools {
		if !s.IsDemo && s.ID != auth.DefaultSchoolID {
			return nil, nil, repository.ErrSchoolAlreadyInitialized
		}
		if strings.EqualFold(s.Code, school.Code) {
			return nil, nil, repository.ErrSchoolCodeAlreadyExists
		}
	}
	completed := now
	school.IsDemo = false
	school.OnboardingCompletedAt = &completed
	sc := school
	f.schools[school.ID] = &sc

	c := cred
	f.users[adminUser.ID] = &fakeStaffUser{
		summary: repository.StaffMemberSummary{
			ID:              adminUser.ID,
			SchoolID:        adminUser.SchoolID,
			Email:           adminUser.Email,
			DisplayName:     adminUser.DisplayName,
			DisplayNameEn:   adminUser.DisplayNameEn,
			Role:            "admin",
			Status:          "active",
			PreferredLocale: adminUser.PreferredLocale,
			Subjects:        []string{},
			ClaimedAt:       now.UTC().Format(time.RFC3339),
			CreatedAt:       now.UTC().Format(time.RFC3339),
		},
		cred: &c,
	}
	au := adminUser
	return &sc, &au, nil
}

func (f *fakeStaffStore) ListSchoolStaff(_ context.Context, schoolID string, filter repository.StaffListFilter) ([]repository.StaffMemberSummary, int, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	out := make([]repository.StaffMemberSummary, 0)
	for _, u := range f.users {
		if u.summary.SchoolID != schoolID {
			continue
		}
		if filter.Status != "" && filter.Status != "all" && u.summary.Status != filter.Status {
			continue
		}
		if filter.Role != "" && filter.Role != "all" && u.summary.Role != filter.Role {
			continue
		}
		if filter.Query != "" {
			q := strings.ToLower(filter.Query)
			if !strings.Contains(strings.ToLower(u.summary.DisplayName), q) &&
				!strings.Contains(strings.ToLower(u.summary.Email), q) &&
				!strings.Contains(strings.ToLower(u.summary.EmployeeNo), q) {
				continue
			}
		}
		out = append(out, f.decorateSummaryLocked(u))
	}
	return out, len(out), nil
}

func (f *fakeStaffStore) decorateSummaryLocked(u *fakeStaffUser) repository.StaffMemberSummary {
	cp := u.summary
	cp.HomeroomClassCount = 0
	cp.CollaboratorClassCount = 0
	cp.CourseCount = 0
	for _, c := range f.classes {
		if c.schoolID != cp.SchoolID {
			continue
		}
		if c.homeroom == cp.ID {
			cp.HomeroomClassCount++
		}
		if _, ok := c.collabs[cp.ID]; ok {
			cp.CollaboratorClassCount++
		}
	}
	for _, crs := range f.courses {
		if crs.schoolID == cp.SchoolID && crs.teacherID == cp.ID {
			cp.CourseCount++
		}
	}
	return cp
}

func (f *fakeStaffStore) GetStaffMemberByID(_ context.Context, schoolID, staffID string) (*repository.StaffMemberSummary, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.getStaffByIDCalls++
	u, ok := f.users[staffID]
	if !ok || u.summary.SchoolID != schoolID {
		return nil, nil
	}
	cp := f.decorateSummaryLocked(u)
	return &cp, nil
}

func (f *fakeStaffStore) ProvisionTeacherWithInvite(_ context.Context, rec repository.StaffProvisionRecord, now time.Time) (*repository.StaffMemberSummary, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.provisionSingleCalls++
	u := &fakeStaffUser{
		summary: repository.StaffMemberSummary{
			ID:               rec.UserID,
			SchoolID:         rec.SchoolID,
			Email:            rec.Email,
			Phone:            rec.Phone,
			DisplayName:      rec.DisplayName,
			DisplayNameEn:    rec.DisplayNameEn,
			Role:             "teacher",
			Status:           "unclaimed",
			PreferredLocale:  rec.PreferredLocale,
			EmployeeNo:       rec.EmployeeNo,
			Subjects:         rec.Subjects,
			CreatedAt:        now.UTC().Format(time.RFC3339),
			HasPendingInvite: true,
			InviteExpiresAt:  rec.ExpiresAt.UTC().Format(time.RFC3339),
		},
	}
	f.users[rec.UserID] = u
	f.tokens[rec.TokenHash] = &fakeStaffToken{
		id:        rec.TokenID,
		schoolID:  rec.SchoolID,
		userID:    rec.UserID,
		tokenHash: rec.TokenHash,
		expiresAt: rec.ExpiresAt,
	}
	cp := u.summary
	return &cp, nil
}

func (f *fakeStaffStore) ProvisionTeachersBatchWithInvites(_ context.Context, recs []repository.StaffProvisionRecord, now time.Time) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.provisionBatchCalls++
	if f.batchProvisionErr != nil {
		return f.batchProvisionErr
	}
	// Check email uniqueness atomically before mutating state (simulating single-tx rollback).
	existingEmails := make(map[string]struct{}, len(f.users))
	for _, u := range f.users {
		existingEmails[strings.ToLower(u.summary.Email)] = struct{}{}
	}
	batchSeen := make(map[string]struct{}, len(recs))
	for _, rec := range recs {
		norm := strings.ToLower(rec.Email)
		if _, exists := existingEmails[norm]; exists {
			return repository.ErrBatchEmailConflict
		}
		if _, dup := batchSeen[norm]; dup {
			return repository.ErrBatchEmailConflict
		}
		batchSeen[norm] = struct{}{}
	}
	for _, rec := range recs {
		f.users[rec.UserID] = &fakeStaffUser{
			summary: repository.StaffMemberSummary{
				ID:               rec.UserID,
				SchoolID:         rec.SchoolID,
				Email:            rec.Email,
				Phone:            rec.Phone,
				DisplayName:      rec.DisplayName,
				DisplayNameEn:    rec.DisplayNameEn,
				Role:             "teacher",
				Status:           "unclaimed",
				PreferredLocale:  rec.PreferredLocale,
				EmployeeNo:       rec.EmployeeNo,
				Subjects:         rec.Subjects,
				CreatedAt:        now.UTC().Format(time.RFC3339),
				HasPendingInvite: true,
				InviteExpiresAt:  rec.ExpiresAt.UTC().Format(time.RFC3339),
			},
		}
		f.tokens[rec.TokenHash] = &fakeStaffToken{
			id:        rec.TokenID,
			schoolID:  rec.SchoolID,
			userID:    rec.UserID,
			tokenHash: rec.TokenHash,
			expiresAt: rec.ExpiresAt,
		}
	}
	return nil
}

func (f *fakeStaffStore) ReissueTeacherActivationToken(_ context.Context, schoolID, staffID, _, tokenID, tokenHash string, expiresAt, now time.Time) (*repository.StaffMemberSummary, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	u, ok := f.users[staffID]
	if !ok || u.summary.SchoolID != schoolID {
		return nil, repository.ErrStaffNotFound
	}
	if u.summary.Status != "unclaimed" {
		return nil, repository.ErrStaffAlreadyActive
	}
	for _, tok := range f.tokens {
		if tok.userID == staffID && tok.usedAt == nil && tok.revokedAt == nil {
			t := now
			tok.revokedAt = &t
		}
	}
	f.tokens[tokenHash] = &fakeStaffToken{
		id:        tokenID,
		schoolID:  schoolID,
		userID:    staffID,
		tokenHash: tokenHash,
		expiresAt: expiresAt,
	}
	u.summary.HasPendingInvite = true
	u.summary.InviteExpiresAt = expiresAt.UTC().Format(time.RFC3339)
	cp := u.summary
	return &cp, nil
}

func (f *fakeStaffStore) RevokeTeacherActivationTokens(_ context.Context, schoolID, staffID string, now time.Time) (int64, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	u, ok := f.users[staffID]
	if !ok || u.summary.SchoolID != schoolID {
		return 0, repository.ErrStaffNotFound
	}
	var count int64
	for _, tok := range f.tokens {
		if tok.userID == staffID && tok.usedAt == nil && tok.revokedAt == nil {
			t := now
			tok.revokedAt = &t
			count++
		}
	}
	u.summary.HasPendingInvite = false
	u.summary.InviteExpiresAt = ""
	return count, nil
}

func (f *fakeStaffStore) FindTeacherActivationToken(_ context.Context, tokenHash string) (*repository.TeacherActivationTokenRow, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	tok, ok := f.tokens[tokenHash]
	if !ok {
		return nil, nil
	}
	u := f.users[tok.userID]
	sc := f.schools[tok.schoolID]
	row := &repository.TeacherActivationTokenRow{
		ID:            tok.id,
		SchoolID:      tok.schoolID,
		UserID:        tok.userID,
		DisplayName:   u.summary.DisplayName,
		DisplayNameEn: u.summary.DisplayNameEn,
		Email:         u.summary.Email,
		UserStatus:    u.summary.Status,
		ExpiresAt:     tok.expiresAt,
		UsedAt:        tok.usedAt,
		RevokedAt:     tok.revokedAt,
	}
	if sc != nil {
		row.SchoolName = sc.Name
		row.SchoolNameEn = sc.NameEn
		row.SchoolCode = sc.Code
	}
	return row, nil
}

func (f *fakeStaffStore) ActivateTeacherWithToken(_ context.Context, tokenHash string, cred auth.PasswordHashResult, now time.Time) (*auth.AuthUser, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	tok, ok := f.tokens[tokenHash]
	if !ok {
		return nil, repository.ErrActivationTokenInvalid
	}
	u := f.users[tok.userID]
	if tok.usedAt != nil || tok.revokedAt != nil || u == nil || u.summary.Status != "unclaimed" {
		return nil, repository.ErrActivationTokenInvalid
	}
	if !tok.expiresAt.After(now) {
		return nil, repository.ErrActivationTokenExpired
	}
	t := now
	tok.usedAt = &t
	c := cred
	u.cred = &c
	u.summary.Status = "active"
	u.summary.ClaimedAt = now.UTC().Format(time.RFC3339)
	u.summary.HasPendingInvite = false
	return &auth.AuthUser{
		ID:              u.summary.ID,
		SchoolID:        u.summary.SchoolID,
		Email:           u.summary.Email,
		DisplayName:     u.summary.DisplayName,
		DisplayNameEn:   u.summary.DisplayNameEn,
		Role:            u.summary.Role,
		PreferredLocale: u.summary.PreferredLocale,
	}, nil
}

func (f *fakeStaffStore) GetTeacherHandoverPreview(_ context.Context, schoolID, staffID string) (*repository.TeacherHandoverPreview, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	u, ok := f.users[staffID]
	if !ok || u.summary.SchoolID != schoolID {
		return nil, repository.ErrStaffNotFound
	}
	preview := &repository.TeacherHandoverPreview{
		Staff:               f.decorateSummaryLocked(u),
		HomeroomClasses:     []repository.HandoverClassItem{},
		CollaboratorClasses: []repository.HandoverClassItem{},
		Courses:             []repository.HandoverCourseItem{},
	}
	for _, c := range f.classes {
		if c.schoolID != schoolID {
			continue
		}
		if c.homeroom == staffID {
			preview.HomeroomClasses = append(preview.HomeroomClasses, repository.HandoverClassItem{
				ClassID:   c.id,
				ClassName: c.name,
				Role:      "homeroom",
			})
		}
		if r, ok := c.collabs[staffID]; ok {
			preview.CollaboratorClasses = append(preview.CollaboratorClasses, repository.HandoverClassItem{
				ClassID:   c.id,
				ClassName: c.name,
				Role:      r,
			})
		}
	}
	for _, crs := range f.courses {
		if crs.schoolID == schoolID && crs.teacherID == staffID {
			preview.Courses = append(preview.Courses, repository.HandoverCourseItem{
				CourseID: crs.id,
				ClassID:  crs.classID,
				Code:     crs.code,
				NameZh:   crs.nameZh,
			})
		}
	}
	preview.RequiresSuccessor = len(preview.Courses) > 0 || len(preview.HomeroomClasses) > 0
	return preview, nil
}

func (f *fakeStaffStore) OffboardTeacherWithHandover(_ context.Context, schoolID, staffID, targetStatus, successorID, _ string, _ time.Time) (*repository.OffboardHandoverResult, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	u, ok := f.users[staffID]
	if !ok || u.summary.SchoolID != schoolID {
		return nil, repository.ErrStaffNotFound
	}
	if u.summary.Role == "admin" && u.summary.Status == "active" {
		activeAdmins := 0
		for _, other := range f.users {
			if other.summary.SchoolID == schoolID && other.summary.Role == "admin" && other.summary.Status == "active" {
				activeAdmins++
			}
		}
		if activeAdmins <= 1 {
			return nil, repository.ErrLastActiveAdminProtected
		}
	}
	dec := f.decorateSummaryLocked(u)
	if (dec.CourseCount > 0 || dec.HomeroomClassCount > 0) && successorID == "" {
		return nil, repository.ErrHandoverSuccessorRequired
	}
	res := &repository.OffboardHandoverResult{
		StaffID:     staffID,
		Status:      targetStatus,
		SuccessorID: successorID,
	}
	if successorID != "" {
		succ, ok := f.users[successorID]
		if !ok || successorID == staffID || succ.summary.SchoolID != schoolID || succ.summary.Status != "active" {
			return nil, repository.ErrInvalidHandoverSuccessor
		}
		for _, crs := range f.courses {
			if crs.schoolID == schoolID && crs.teacherID == staffID {
				crs.teacherID = successorID
				res.TransferredCourses++
			}
		}
		for _, c := range f.classes {
			if c.schoolID != schoolID {
				continue
			}
			if c.homeroom == staffID {
				c.homeroom = successorID
				res.TransferredHomeroomClasses++
			}
			if role, exists := c.collabs[staffID]; exists {
				if c.collabs[successorID] != "homeroom" {
					c.collabs[successorID] = role
				}
				delete(c.collabs, staffID)
				res.TransferredCollaborations++
			}
		}
	}
	u.summary.Status = targetStatus
	res.RevokedSessions = int64(u.sessions)
	u.sessions = 0
	return res, nil
}

func (f *fakeStaffStore) UpdateStaffRole(_ context.Context, schoolID, staffID, newRole string, _ time.Time) (string, *repository.StaffMemberSummary, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	u, ok := f.users[staffID]
	if !ok || u.summary.SchoolID != schoolID {
		return "", nil, repository.ErrStaffNotFound
	}
	oldRole := u.summary.Role
	if oldRole == "admin" && newRole != "admin" && u.summary.Status == "active" {
		activeAdmins := 0
		for _, other := range f.users {
			if other.summary.SchoolID == schoolID && other.summary.Role == "admin" && other.summary.Status == "active" {
				activeAdmins++
			}
		}
		if activeAdmins <= 1 {
			return "", nil, repository.ErrLastActiveAdminProtected
		}
	}
	u.summary.Role = newRole
	cp := f.decorateSummaryLocked(u)
	return oldRole, &cp, nil
}

func extractTokenFromFragmentURL(t *testing.T, activationURL string) string {
	t.Helper()
	parsed, err := url.Parse(activationURL)
	if err != nil {
		t.Fatalf("parse activation URL %q: %v", activationURL, err)
	}
	if parsed.RawQuery != "" {
		t.Fatalf("expected token in URL fragment only, not query string: %s", activationURL)
	}
	fragParams, err := url.ParseQuery(parsed.Fragment)
	if err != nil {
		t.Fatalf("parse fragment %q: %v", parsed.Fragment, err)
	}
	tok := fragParams.Get("token")
	if tok == "" {
		t.Fatalf("expected #token=... in fragment, got %q", parsed.Fragment)
	}
	return tok
}

func assertStaffAPIErrorCode(t *testing.T, err error, wantCode string) {
	t.Helper()
	if err == nil {
		t.Fatalf("expected apierror %q, got nil", wantCode)
	}
	ae, ok := errors.AsType[*apierror.AppError](err)
	if !ok {
		t.Fatalf("expected *apierror.AppError(%q), got %T: %v", wantCode, err, err)
	}
	if ae.Code != wantCode {
		t.Fatalf("expected error code %q, got %q (msg=%q)", wantCode, ae.Code, ae.Message)
	}
}

func TestStaffService_SchoolBootstrapAndLockout(t *testing.T) {
	store := newFakeStaffStore()
	// Pre-seed demo school sch_triedu_01: system should still allow formal school bootstrap.
	store.schools[auth.DefaultSchoolID] = &repository.SchoolRecord{
		ID:     auth.DefaultSchoolID,
		Name:   "星辰实验学校",
		Code:   "STARLIGHT-K12",
		IsDemo: true,
	}
	auditStore := &fakeStaffAuditStore{}
	svc := NewStaffService(store, store, &fakeStaffMailer{}, "setup-secret-2026", "https://school.example.edu")
	svc.SetAuditService(NewAuditService(auditStore))

	status, err := svc.GetOnboardingStatus(context.Background())
	if err != nil {
		t.Fatalf("GetOnboardingStatus failed: %v", err)
	}
	if status.Initialized || !status.RequiresBootstrapToken {
		t.Fatalf("unexpected initial onboarding status: %+v", status)
	}

	// Wrong bootstrap token rejected.
	_, _, err = svc.BootstrapSchool(context.Background(), BootstrapSchoolInput{
		SchoolName:     "华中师大附中实验校",
		SchoolCode:     "HZSD-2026",
		AdminName:      "李校长",
		AdminEmail:     "principal@hzsd.edu.cn",
		AdminPassword:  "StrongPass123!",
		BootstrapToken: "wrong-token",
	})
	assertStaffAPIErrorCode(t, err, "INVALID_BOOTSTRAP_TOKEN")

	// Valid bootstrap succeeds and creates non-demo school + first admin.
	res, token, err := svc.BootstrapSchool(context.Background(), BootstrapSchoolInput{
		SchoolName:     "华中师大附中实验校",
		SchoolNameEn:   "HZSD Experimental School",
		SchoolCode:     "hzsd-2026",
		StageRange:     "k12",
		Timezone:       "Asia/Shanghai",
		DefaultLocale:  "zh-CN",
		AdminName:      "李校长",
		AdminEmail:     "Principal@HZSD.edu.cn",
		AdminPassword:  "StrongPass123!",
		BootstrapToken: "setup-secret-2026",
	})
	if err != nil {
		t.Fatalf("BootstrapSchool failed: %v", err)
	}
	if res.School.ID == auth.DefaultSchoolID || res.School.Code != "HZSD-2026" {
		t.Fatalf("unexpected bootstrapped school: %+v", res.School)
	}
	if res.User.Role != "admin" || res.User.SchoolID != res.School.ID || token == "" {
		t.Fatalf("unexpected bootstrapped admin or session token: user=%+v tokenEmpty=%v", res.User, token == "")
	}

	// Onboarding is now closed.
	statusAfter, err := svc.GetOnboardingStatus(context.Background())
	if err != nil {
		t.Fatalf("GetOnboardingStatus after bootstrap failed: %v", err)
	}
	if !statusAfter.Initialized {
		t.Fatalf("expected Initialized=true after bootstrap")
	}
	_, _, err = svc.BootstrapSchool(context.Background(), BootstrapSchoolInput{
		SchoolName:     "第二所学校",
		SchoolCode:     "SECOND-01",
		AdminName:      "王主任",
		AdminEmail:     "admin2@second.edu",
		AdminPassword:  "StrongPass123!",
		BootstrapToken: "setup-secret-2026",
	})
	assertStaffAPIErrorCode(t, err, "SCHOOL_ALREADY_INITIALIZED")

	if len(auditStore.entries) != 1 || auditStore.entries[0].Action != "school.bootstrap" {
		t.Fatalf("expected school.bootstrap audit log, got %+v", auditStore.entries)
	}
}

func TestStaffService_ProductionBootstrapRequiresTokenFailClosed(t *testing.T) {
	store := newFakeStaffStore()
	svc := NewStaffService(store, store, &fakeStaffMailer{}, "", "https://school.example.edu")
	svc.SetProductionMode(true)

	// 1. Production with empty SCHOOL_BOOTSTRAP_TOKEN: onboarding status reports token required & bootstrap disabled.
	status, err := svc.GetOnboardingStatus(context.Background())
	if err != nil {
		t.Fatalf("GetOnboardingStatus failed: %v", err)
	}
	if status.Initialized || !status.RequiresBootstrapToken || status.BootstrapEnabled {
		t.Fatalf("expected initialized=false requiresBootstrapToken=true bootstrapEnabled=false in prod without token, got %+v", status)
	}

	// 2. Submitting bootstrap in production without configured token must fail closed with 403 BOOTSTRAP_TOKEN_REQUIRED.
	_, _, err = svc.BootstrapSchool(context.Background(), BootstrapSchoolInput{
		SchoolName:    "公网匿名抢注学校",
		SchoolCode:    "ANON-2026",
		AdminName:     "匿名访客",
		AdminEmail:    "anon@attacker.example",
		AdminPassword: "StrongPass123!",
	})
	assertStaffAPIErrorCode(t, err, "BOOTSTRAP_TOKEN_REQUIRED")

	// 3. Production with configured token reports bootstrapEnabled=true and requires matching token.
	svcWithToken := NewStaffService(store, store, &fakeStaffMailer{}, "prod-secret-token-2026", "https://school.example.edu")
	svcWithToken.SetProductionMode(true)
	statusReady, err := svcWithToken.GetOnboardingStatus(context.Background())
	if err != nil {
		t.Fatalf("GetOnboardingStatus with token failed: %v", err)
	}
	if statusReady.Initialized || !statusReady.RequiresBootstrapToken || !statusReady.BootstrapEnabled {
		t.Fatalf("expected initialized=false requiresBootstrapToken=true bootstrapEnabled=true in prod with token, got %+v", statusReady)
	}

	_, _, err = svcWithToken.BootstrapSchool(context.Background(), BootstrapSchoolInput{
		SchoolName:     "星河实验中学",
		SchoolCode:     "XHSY-2026",
		AdminName:      "张校长",
		AdminEmail:     "principal@xhsy.edu.cn",
		AdminPassword:  "StrongPass123!",
		BootstrapToken: "wrong-token",
	})
	assertStaffAPIErrorCode(t, err, "INVALID_BOOTSTRAP_TOKEN")

	res, token, err := svcWithToken.BootstrapSchool(context.Background(), BootstrapSchoolInput{
		SchoolName:     "星河实验中学",
		SchoolCode:     "XHSY-2026",
		AdminName:      "张校长",
		AdminEmail:     "principal@xhsy.edu.cn",
		AdminPassword:  "StrongPass123!",
		BootstrapToken: "prod-secret-token-2026",
	})
	if err != nil {
		t.Fatalf("BootstrapSchool with valid production token failed: %v", err)
	}
	if res.School == nil || res.User == nil || token == "" {
		t.Fatalf("expected valid school/user/token after production bootstrap")
	}

	statusDone, err := svcWithToken.GetOnboardingStatus(context.Background())
	if err != nil {
		t.Fatalf("GetOnboardingStatus after bootstrap failed: %v", err)
	}
	if !statusDone.Initialized || statusDone.BootstrapEnabled {
		t.Fatalf("expected initialized=true bootstrapEnabled=false after bootstrap, got %+v", statusDone)
	}
}

func TestStaffService_ProvisionBatchCSVAndSingleUseActivation(t *testing.T) {
	store := newFakeStaffStore()
	mailer := &fakeStaffMailer{configured: true}
	auditStore := &fakeStaffAuditStore{}
	now := time.Date(2026, 9, 1, 8, 0, 0, 0, time.UTC)

	svc := NewStaffService(store, store, mailer, "", "https://campus.example.edu")
	svc.SetAuditService(NewAuditService(auditStore))
	svc.SetClock(func() time.Time { return now })

	boot, _, err := svc.BootstrapSchool(context.Background(), BootstrapSchoolInput{
		SchoolName:    "明德中学",
		SchoolCode:    "MINGDE",
		AdminName:     "周教务",
		AdminEmail:    "admin@mingde.edu",
		AdminPassword: "AdminPassword99!",
	})
	if err != nil {
		t.Fatalf("bootstrap failed: %v", err)
	}
	admin := boot.User

	// 1. Single teacher provision sends email with #token=...
	prov, err := svc.ProvisionTeacher(context.Background(), admin, ProvisionTeacherInput{
		DisplayName: "张敏",
		Email:       "zhang.min@mingde.edu",
		EmployeeNo:  "T1001",
		Subjects:    []string{"数学", "物理"},
	}, "")
	if err != nil {
		t.Fatalf("ProvisionTeacher failed: %v", err)
	}
	if prov.Staff.Status != "unclaimed" || !prov.Invite.MailSent {
		t.Fatalf("expected unclaimed teacher with mailSent=true, got %+v", prov)
	}
	if len(mailer.sent) != 1 || !strings.Contains(mailer.sent[0].TextBody, "#token=") {
		t.Fatalf("expected activation email with #token= fragment, got %+v", mailer.sent)
	}
	rawToken := extractTokenFromFragmentURL(t, prov.Invite.ActivationURL)

	// 2. Inspect & activate once; second use must fail.
	preview, err := svc.InspectActivationToken(context.Background(), rawToken)
	if err != nil {
		t.Fatalf("InspectActivationToken failed: %v", err)
	}
	if preview.SchoolName != "明德中学" || preview.DisplayName != "张敏" {
		t.Fatalf("unexpected activation preview: %+v", preview)
	}

	activatedUser, sessToken, err := svc.ActivateTeacher(context.Background(), CompleteTeacherActivationInput{
		Token:    rawToken,
		Password: "TeacherNewPass123!",
	})
	if err != nil {
		t.Fatalf("ActivateTeacher failed: %v", err)
	}
	if activatedUser.ID != prov.Staff.ID || sessToken == "" {
		t.Fatalf("unexpected activated user/session: %+v", activatedUser)
	}

	// Reusing the same token must fail!
	_, _, err = svc.ActivateTeacher(context.Background(), CompleteTeacherActivationInput{
		Token:    rawToken,
		Password: "AnotherPassword123!",
	})
	assertStaffAPIErrorCode(t, err, "INVALID_ACTIVATION_TOKEN")

	// 3. CSV batch import with dryRun & commit (valid, duplicate in DB, duplicate in CSV, invalid email).
	csvPayload := "\uFEFF姓名,邮箱,工号,学科\n" +
		"王芳,wang.fang@mingde.edu,T1002,语文;历史\n" +
		"张敏重复,zhang.min@mingde.edu,T1003,数学\n" +
		"王芳二次,wang.fang@mingde.edu,T1004,语文\n" +
		"错误邮箱,not-an-email,T1005,英语\n"

	dryRes, err := svc.BatchImportTeachersCSV(context.Background(), admin, csvPayload, true, "")
	if err != nil {
		t.Fatalf("dryRun CSV import failed: %v", err)
	}
	if dryRes.TotalRows != 4 || dryRes.ValidCount != 1 || dryRes.DuplicateCount != 2 || dryRes.InvalidCount != 1 || dryRes.CreatedCount != 0 {
		t.Fatalf("unexpected dryRun summary: %+v", dryRes)
	}

	// Commit with mailer disabled -> returns copyable activation URL.
	mailer.configured = false
	commitRes, err := svc.BatchImportTeachersCSV(context.Background(), admin, csvPayload, false, "")
	if err != nil {
		t.Fatalf("commit CSV import failed: %v", err)
	}
	if commitRes.CreatedCount != 1 || commitRes.DuplicateCount != 2 || commitRes.InvalidCount != 1 {
		t.Fatalf("unexpected commit summary: %+v", commitRes)
	}
	csvToken := extractTokenFromFragmentURL(t, commitRes.Rows[0].ActivationURL)

	// Expire after 72h+1m -> must fail with EXPIRED_ACTIVATION_TOKEN.
	svc.SetClock(func() time.Time { return now.Add(73 * time.Hour) })
	_, err = svc.InspectActivationToken(context.Background(), csvToken)
	assertStaffAPIErrorCode(t, err, "EXPIRED_ACTIVATION_TOKEN")
}

func TestStaffService_OffboardHandoverLastAdminAndTenantIsolation(t *testing.T) {
	store := newFakeStaffStore()
	auditStore := &fakeStaffAuditStore{}
	svc := NewStaffService(store, store, &fakeStaffMailer{}, "", "https://campus.example.edu")
	svc.SetAuditService(NewAuditService(auditStore))

	// School A & School B
	store.schools["sch_a"] = &repository.SchoolRecord{ID: "sch_a", Name: "A校", Code: "SCHA"}
	store.schools["sch_b"] = &repository.SchoolRecord{ID: "sch_b", Name: "B校", Code: "SCHB"}

	store.users["adm_a"] = &fakeStaffUser{
		summary:  repository.StaffMemberSummary{ID: "adm_a", SchoolID: "sch_a", Email: "adm@a.edu", DisplayName: "A校管理员", Role: "admin", Status: "active"},
		sessions: 1,
	}
	store.users["t_depart"] = &fakeStaffUser{
		summary:  repository.StaffMemberSummary{ID: "t_depart", SchoolID: "sch_a", Email: "depart@a.edu", DisplayName: "离职老师", Role: "teacher", Status: "active"},
		sessions: 3,
	}
	store.users["t_succ"] = &fakeStaffUser{
		summary:  repository.StaffMemberSummary{ID: "t_succ", SchoolID: "sch_a", Email: "succ@a.edu", DisplayName: "接任老师", Role: "teacher", Status: "active"},
		sessions: 1,
	}
	store.users["adm_b"] = &fakeStaffUser{
		summary: repository.StaffMemberSummary{ID: "adm_b", SchoolID: "sch_b", Email: "adm@b.edu", DisplayName: "B校管理员", Role: "admin", Status: "active"},
	}
	store.users["t_b"] = &fakeStaffUser{
		summary: repository.StaffMemberSummary{ID: "t_b", SchoolID: "sch_b", Email: "tb@b.edu", DisplayName: "B校老师", Role: "teacher", Status: "active"},
	}

	store.classes["cls_a1"] = &fakeStaffClass{
		id:       "cls_a1",
		schoolID: "sch_a",
		name:     "八年级1班",
		homeroom: "t_depart",
		collabs:  map[string]string{"t_depart": "homeroom"},
	}
	store.courses["crs_a1"] = &fakeStaffCourse{
		id:        "crs_a1",
		schoolID:  "sch_a",
		classID:   "cls_a1",
		teacherID: "t_depart",
		code:      "MATH-8",
		nameZh:    "八年级数学",
	}

	adminA := &auth.AuthUser{ID: "adm_a", SchoolID: "sch_a", Role: "admin"}
	adminB := &auth.AuthUser{ID: "adm_b", SchoolID: "sch_b", Role: "admin"}

	// Cross-school isolation: adminB cannot preview, offboard, or update role of School A staff.
	_, err := svc.GetHandoverPreview(context.Background(), adminB, "t_depart")
	assertStaffAPIErrorCode(t, err, "STAFF_NOT_FOUND")
	_, err = svc.OffboardTeacher(context.Background(), adminB, "t_depart", OffboardTeacherInput{Status: "inactive", SuccessorID: "t_b"})
	assertStaffAPIErrorCode(t, err, "STAFF_NOT_FOUND")
	_, err = svc.UpdateStaffRole(context.Background(), adminB, "t_depart", "admin")
	assertStaffAPIErrorCode(t, err, "STAFF_NOT_FOUND")

	// Last active admin protection: cannot demote or deactivate adm_a.
	_, err = svc.UpdateStaffRole(context.Background(), adminA, "adm_a", "teacher")
	assertStaffAPIErrorCode(t, err, "LAST_ACTIVE_ADMIN_PROTECTED")
	_, err = svc.OffboardTeacher(context.Background(), adminA, "adm_a", OffboardTeacherInput{Status: "inactive"})
	assertStaffAPIErrorCode(t, err, "LAST_ACTIVE_ADMIN_PROTECTED")

	// Offboarding teacher with courses/classes without successor must be blocked.
	_, err = svc.OffboardTeacher(context.Background(), adminA, "t_depart", OffboardTeacherInput{Status: "inactive"})
	assertStaffAPIErrorCode(t, err, "HANDOVER_SUCCESSOR_REQUIRED")

	// Cross-school successor must be rejected.
	_, err = svc.OffboardTeacher(context.Background(), adminA, "t_depart", OffboardTeacherInput{Status: "inactive", SuccessorID: "t_b"})
	assertStaffAPIErrorCode(t, err, "INVALID_HANDOVER_SUCCESSOR")

	// Valid handover succeeds atomically: status updated, sessions revoked, class & course transferred.
	res, err := svc.OffboardTeacher(context.Background(), adminA, "t_depart", OffboardTeacherInput{
		Status:      "inactive",
		SuccessorID: "t_succ",
		Reason:      "学期末调岗",
	})
	if err != nil {
		t.Fatalf("OffboardTeacher with valid successor failed: %v", err)
	}
	if res.Status != "inactive" || res.RevokedSessions != 3 || res.TransferredHomeroomClasses != 1 || res.TransferredCollaborations != 1 || res.TransferredCourses != 1 {
		t.Fatalf("unexpected offboard result: %+v", res)
	}
	if store.users["t_depart"].summary.Status != "inactive" || store.users["t_depart"].sessions != 0 {
		t.Fatalf("departing teacher was not deactivated/revoked properly")
	}
	if store.classes["cls_a1"].homeroom != "t_succ" || store.courses["crs_a1"].teacherID != "t_succ" {
		t.Fatalf("class/course ownership was not transferred to successor")
	}
	if store.classes["cls_a1"].collabs["t_succ"] != "homeroom" {
		t.Fatalf("expected successor to inherit homeroom collaboration role")
	}
	if _, stillExists := store.classes["cls_a1"].collabs["t_depart"]; stillExists {
		t.Fatalf("departing teacher should be removed from class_teachers")
	}

	// Verify audit log recorded staff.offboard.
	foundOffboardAudit := false
	for _, entry := range auditStore.entries {
		if entry.Action == "staff.offboard" && entry.ResourceID == "t_depart" {
			foundOffboardAudit = true
		}
	}
	if !foundOffboardAudit {
		t.Fatalf("expected staff.offboard audit log entry")
	}
}

func buildTeachersCSV(count int) string {
	var b strings.Builder
	b.WriteString("\uFEFF姓名,邮箱,工号,学科,手机号\n")
	for i := 1; i <= count; i++ {
		fmt.Fprintf(&b, "教师%03d,teacher%03d@mingde.edu,T%04d,数学;物理,1380013%04d\n", i, i, i, i)
	}
	return b.String()
}

type instrumentedStaffMailer struct {
	configured     bool
	delay          time.Duration
	sendErr        error
	active         atomic.Int64
	peakActive     atomic.Int64
	sentCount      atomic.Int64
	failedCount    atomic.Int64
	ctxCanceledErr atomic.Int64
}

func (m *instrumentedStaffMailer) Provider() string   { return "instrumented" }
func (m *instrumentedStaffMailer) IsConfigured() bool { return m.configured }
func (m *instrumentedStaffMailer) Send(ctx context.Context, _ mail.Message) error {
	cur := m.active.Add(1)
	defer m.active.Add(-1)
	for {
		peak := m.peakActive.Load()
		if cur <= peak || m.peakActive.CompareAndSwap(peak, cur) {
			break
		}
	}
	if m.delay > 0 {
		select {
		case <-time.After(m.delay):
		case <-ctx.Done():
			m.ctxCanceledErr.Add(1)
			m.failedCount.Add(1)
			return ctx.Err()
		}
	}
	if ctx.Err() != nil {
		m.ctxCanceledErr.Add(1)
		m.failedCount.Add(1)
		return ctx.Err()
	}
	if m.sendErr != nil {
		m.failedCount.Add(1)
		return m.sendErr
	}
	m.sentCount.Add(1)
	return nil
}

func TestStaffService_BatchImport200Rows_SingleQueryAndSingleTx(t *testing.T) {
	store := newFakeStaffStore()
	store.schools["sch_batch"] = &repository.SchoolRecord{ID: "sch_batch", Name: "明德中学", Code: "MINGDE"}
	admin := &auth.AuthUser{ID: "adm_1", SchoolID: "sch_batch", Role: "admin", Email: "admin@mingde.edu"}
	mailer := &fakeStaffMailer{configured: true}
	auditStore := &fakeStaffAuditStore{}

	svc := NewStaffService(store, store, mailer, "", "https://campus.example.edu")
	svc.SetAuditService(NewAuditService(auditStore))
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = svc.Shutdown(ctx)
	})

	csv200 := buildTeachersCSV(200)

	// 1. 200-row dryRun must execute exactly 1 batch email lookup and 0 per-row queries/writes.
	dryRes, err := svc.BatchImportTeachersCSV(context.Background(), admin, csv200, true, "")
	if err != nil {
		t.Fatalf("dryRun 200 rows failed: %v", err)
	}
	if dryRes.TotalRows != 200 || dryRes.ValidCount != 200 || dryRes.CreatedCount != 0 || dryRes.DuplicateCount != 0 || dryRes.InvalidCount != 0 {
		t.Fatalf("unexpected dryRun summary: %+v", dryRes)
	}
	if dryRes.MailQueued {
		t.Fatalf("expected MailQueued=false for dryRun")
	}
	if store.findExistingEmailsCalls != 1 || store.emailExistsCalls != 0 || store.provisionBatchCalls != 0 || store.provisionSingleCalls != 0 || store.getStaffByIDCalls != 0 {
		t.Fatalf("unexpected DB call counts for dryRun: findBatch=%d emailExists=%d batchProv=%d singleProv=%d getByID=%d",
			store.findExistingEmailsCalls, store.emailExistsCalls, store.provisionBatchCalls, store.provisionSingleCalls, store.getStaffByIDCalls)
	}

	// 2. 200-row formal import must execute 1 batch email lookup + 1 batch provision tx, 0 GetStaffMemberByID.
	commitRes, err := svc.BatchImportTeachersCSV(context.Background(), admin, csv200, false, "")
	if err != nil {
		t.Fatalf("commit 200 rows failed: %v", err)
	}
	if commitRes.TotalRows != 200 || commitRes.CreatedCount != 200 || commitRes.ValidCount != 200 || !commitRes.MailQueued {
		t.Fatalf("unexpected commit summary: total=%d created=%d valid=%d mailQueued=%v",
			commitRes.TotalRows, commitRes.CreatedCount, commitRes.ValidCount, commitRes.MailQueued)
	}
	if store.findExistingEmailsCalls != 2 || store.emailExistsCalls != 0 || store.provisionBatchCalls != 1 || store.provisionSingleCalls != 0 || store.getStaffByIDCalls != 0 {
		t.Fatalf("unexpected DB call counts after commit: findBatch=%d emailExists=%d batchProv=%d singleProv=%d getByID=%d",
			store.findExistingEmailsCalls, store.emailExistsCalls, store.provisionBatchCalls, store.provisionSingleCalls, store.getStaffByIDCalls)
	}
	for i, row := range commitRes.Rows {
		if row.Status != "created" || row.StaffID == "" || row.ActivationURL == "" || !row.MailQueued {
			t.Fatalf("row %d missing created fields: %+v", i, row)
		}
		_ = extractTokenFromFragmentURL(t, row.ActivationURL)
	}

	// Audit log recorded immediately.
	if len(auditStore.entries) != 1 || auditStore.entries[0].Action != "staff.batch_import" {
		t.Fatalf("expected 1 staff.batch_import audit log, got %+v", auditStore.entries)
	}

	// Drain worker pool and verify all 200 activation emails were delivered asynchronously.
	drainCtx, drainCancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer drainCancel()
	if err := svc.Shutdown(drainCtx); err != nil {
		t.Fatalf("Shutdown failed: %v", err)
	}
	mailer.mu.Lock()
	sentLen := len(mailer.sent)
	mailer.mu.Unlock()
	if sentLen != 200 {
		t.Fatalf("expected 200 async emails sent after Shutdown, got %d", sentLen)
	}
}

func TestStaffService_BatchImportAsyncMail_BoundedConcurrencyAndContextDetached(t *testing.T) {
	store := newFakeStaffStore()
	store.schools["sch_conc"] = &repository.SchoolRecord{ID: "sch_conc", Name: "博雅中学", Code: "BOYA"}
	admin := &auth.AuthUser{ID: "adm_1", SchoolID: "sch_conc", Role: "admin"}

	const maxWorkers = 6
	mailer := &instrumentedStaffMailer{
		configured: true,
		delay:      5 * time.Millisecond,
	}
	svc := NewStaffService(store, store, mailer, "", "https://campus.example.edu")
	svc.SetBatchMailPoolConfig(maxWorkers, 512, 5*time.Second)

	reqCtx, reqCancel := context.WithCancel(context.Background())
	res, err := svc.BatchImportTeachersCSV(reqCtx, admin, buildTeachersCSV(200), false, "")
	if err != nil {
		reqCancel()
		t.Fatalf("BatchImportTeachersCSV failed: %v", err)
	}
	// Immediately cancel HTTP request context to prove background workers use context.WithoutCancel.
	reqCancel()

	if res.CreatedCount != 200 || !res.MailQueued {
		t.Fatalf("unexpected result: created=%d mailQueued=%v", res.CreatedCount, res.MailQueued)
	}

	drainCtx, drainCancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer drainCancel()
	if err := svc.Shutdown(drainCtx); err != nil {
		t.Fatalf("Shutdown failed: %v", err)
	}

	if got := mailer.sentCount.Load(); got != 200 {
		t.Fatalf("expected all 200 emails delivered despite request ctx cancel, got %d (ctxCanceled=%d)", got, mailer.ctxCanceledErr.Load())
	}
	if peak := mailer.peakActive.Load(); peak > maxWorkers || peak < 1 {
		t.Fatalf("expected peak concurrent Mailer.Send in [1, %d], got %d", maxWorkers, peak)
	}
}

func TestStaffService_BatchImportAsyncMail_SlowAndFailingMailerDoesNotBlock(t *testing.T) {
	store := newFakeStaffStore()
	store.schools["sch_slow"] = &repository.SchoolRecord{ID: "sch_slow", Name: "启明中学", Code: "QIMING"}
	admin := &auth.AuthUser{ID: "adm_1", SchoolID: "sch_slow", Role: "admin"}

	mailer := &instrumentedStaffMailer{
		configured: true,
		delay:      2 * time.Second,
		sendErr:    context.DeadlineExceeded,
	}
	svc := NewStaffService(store, store, mailer, "", "https://campus.example.edu")
	svc.SetBatchMailPoolConfig(5, 256, 50*time.Millisecond)

	start := time.Now()
	res, err := svc.BatchImportTeachersCSV(context.Background(), admin, buildTeachersCSV(200), false, "")
	elapsed := time.Since(start)
	if err != nil {
		t.Fatalf("BatchImportTeachersCSV failed: %v", err)
	}
	if elapsed >= 2*time.Second {
		t.Fatalf("expected non-blocking return well under 2s, took %v", elapsed)
	}
	if res.CreatedCount != 200 || !res.MailQueued {
		t.Fatalf("expected 200 created with mailQueued=true, got created=%d mailQueued=%v", res.CreatedCount, res.MailQueued)
	}
	for i, row := range res.Rows {
		if row.ActivationURL == "" || row.StaffID == "" {
			t.Fatalf("row %d missing activationUrl/staffId: %+v", i, row)
		}
	}

	// Shutdown with a tight timeout should return context.DeadlineExceeded without hanging.
	shortCtx, shortCancel := context.WithTimeout(context.Background(), 20*time.Millisecond)
	defer shortCancel()
	if err := svc.Shutdown(shortCtx); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("expected Shutdown to respect short context deadline, got %v", err)
	}
}

func TestStaffService_BatchImport_ConcurrentEmailConflictAtomicRollback(t *testing.T) {
	cases := []struct {
		name string
		err  error
	}{
		{name: "ErrBatchEmailConflict", err: repository.ErrBatchEmailConflict},
		{name: "PgError23505", err: &pgconn.PgError{Code: "23505", Message: "duplicate key value violates unique constraint \"users_email_key\""}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			store := newFakeStaffStore()
			store.schools["sch_conflict"] = &repository.SchoolRecord{ID: "sch_conflict", Name: "立德中学", Code: "LIDE"}
			store.batchProvisionErr = tc.err
			mailer := &fakeStaffMailer{configured: true}
			admin := &auth.AuthUser{ID: "adm_1", SchoolID: "sch_conflict", Role: "admin"}

			svc := NewStaffService(store, store, mailer, "", "https://campus.example.edu")
			_, err := svc.BatchImportTeachersCSV(context.Background(), admin, buildTeachersCSV(10), false, "")
			assertStaffAPIErrorCode(t, err, "EMAIL_EXISTS")
			if len(store.users) != 0 {
				t.Fatalf("expected atomic rollback with 0 persisted users, got %d", len(store.users))
			}
			if len(mailer.sent) != 0 {
				t.Fatalf("expected 0 emails dispatched on failed batch tx, got %d", len(mailer.sent))
			}
		})
	}
}

func TestStaffService_BatchImport_ValidationAndMaxLimitRegressions(t *testing.T) {
	store := newFakeStaffStore()
	store.schools["sch_reg"] = &repository.SchoolRecord{ID: "sch_reg", Name: "求实中学", Code: "QIUSHI"}
	store.users["u_exist"] = &fakeStaffUser{
		summary: repository.StaffMemberSummary{ID: "u_exist", SchoolID: "sch_reg", Email: "existing@qiushi.edu", Role: "teacher", Status: "active"},
	}
	admin := &auth.AuthUser{ID: "adm_1", SchoolID: "sch_reg", Role: "admin"}
	svc := NewStaffService(store, store, &fakeStaffMailer{configured: false}, "", "https://campus.example.edu")

	// >200 rows rejected
	_, err := svc.BatchImportTeachersCSV(context.Background(), admin, buildTeachersCSV(201), false, "")
	assertStaffAPIErrorCode(t, err, "VALIDATION_ERROR")

	// Mixed valid, missing name, invalid email, invalid phone, duplicate in CSV, existing in DB.
	mixedCSV := "姓名,邮箱,手机号\n" +
		",missing@qiushi.edu,13800138000\n" +
		"坏邮箱,not-email,13800138001\n" +
		"坏手机,badphone@qiushi.edu,abc\n" +
		"已有老师,EXISTING@qiushi.edu,13800138002\n" +
		"正常老师,ok@qiushi.edu,13800138003\n" +
		"重复老师,OK@qiushi.edu,13800138004\n"

	res, err := svc.BatchImportTeachersCSV(context.Background(), admin, mixedCSV, false, "")
	if err != nil {
		t.Fatalf("mixed CSV import failed: %v", err)
	}
	if res.TotalRows != 6 || res.InvalidCount != 3 || res.DuplicateCount != 2 || res.CreatedCount != 1 || res.MailQueued {
		t.Fatalf("unexpected mixed import summary: %+v", res)
	}
	wantReasons := []string{"MISSING_NAME", "INVALID_EMAIL", "INVALID_PHONE", "EMAIL_EXISTS", "", "DUPLICATE_IN_CSV"}
	for i, want := range wantReasons {
		if res.Rows[i].Reason != want {
			t.Fatalf("row %d reason = %q, want %q (row=%+v)", i, res.Rows[i].Reason, want, res.Rows[i])
		}
	}
}

func TestStaffService_ListStaff_SchoolWideSummaryDecoupledFromFilters(t *testing.T) {
	store := newFakeStaffStore()
	store.schools["sch_sum"] = &repository.SchoolRecord{ID: "sch_sum", Name: "明德中学", Code: "MINGDE"}
	store.users["adm_1"] = &fakeStaffUser{
		summary: repository.StaffMemberSummary{ID: "adm_1", SchoolID: "sch_sum", DisplayName: "王校长", Email: "wang@mingde.edu", Role: "admin", Status: "active"},
	}
	store.users["tea_1"] = &fakeStaffUser{
		summary: repository.StaffMemberSummary{ID: "tea_1", SchoolID: "sch_sum", DisplayName: "张老师", Email: "zhang@mingde.edu", Role: "teacher", Status: "active"},
	}
	store.users["tea_2"] = &fakeStaffUser{
		summary: repository.StaffMemberSummary{ID: "tea_2", SchoolID: "sch_sum", DisplayName: "李老师", Email: "li@mingde.edu", Role: "teacher", Status: "unclaimed"},
	}
	store.users["tea_3"] = &fakeStaffUser{
		summary: repository.StaffMemberSummary{ID: "tea_3", SchoolID: "sch_sum", DisplayName: "赵老师", Email: "zhao@mingde.edu", Role: "teacher", Status: "inactive"},
	}

	admin := &auth.AuthUser{ID: "adm_1", SchoolID: "sch_sum", Role: "admin"}
	svc := NewStaffService(store, store, &fakeStaffMailer{configured: false}, "", "https://campus.example.edu")

	// Searching for a single teacher returns 1 filtered row, while Summary still reflects all 4 school staff.
	filtered, err := svc.ListStaff(context.Background(), admin, repository.StaffListFilter{
		Query:  "张老师",
		Status: "active",
		Limit:  50,
	})
	if err != nil {
		t.Fatalf("ListStaff filtered failed: %v", err)
	}
	if len(filtered.Staff) != 1 || filtered.Staff[0].ID != "tea_1" {
		t.Fatalf("expected 1 filtered staff tea_1, got %+v", filtered.Staff)
	}
	if filtered.Summary == nil {
		t.Fatalf("expected non-nil school-wide summary")
	}
	if filtered.Summary.Total != 4 || filtered.Summary.Active != 2 || filtered.Summary.Unclaimed != 1 || filtered.Summary.Deactivated != 1 || filtered.Summary.ActiveAdmin != 1 {
		t.Fatalf("unexpected school-wide summary under filter: %+v", filtered.Summary)
	}
}
