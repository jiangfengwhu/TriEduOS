package handler

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/mail"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
)

type stubHandlerStaffStore struct {
	mu                      sync.Mutex
	school                  *repository.SchoolRecord
	usersByEmail            map[string]repository.StaffProvisionRecord
	findExistingEmailsCalls int
	provisionBatchCalls     int
}

func newStubHandlerStaffStore() *stubHandlerStaffStore {
	return &stubHandlerStaffStore{
		school:       &repository.SchoolRecord{ID: "sch_http", Name: "实验中学", NameEn: "Experimental High", Code: "EXP01", DefaultLocale: "zh-CN"},
		usersByEmail: make(map[string]repository.StaffProvisionRecord),
	}
}

func (s *stubHandlerStaffStore) HasFormalSchool(_ context.Context) (bool, error) { return true, nil }
func (s *stubHandlerStaffStore) GetSchoolByID(_ context.Context, _ string) (*repository.SchoolRecord, error) {
	cp := *s.school
	return &cp, nil
}
func (s *stubHandlerStaffStore) SchoolCodeExists(_ context.Context, _ string) (bool, error) { return false, nil }
func (s *stubHandlerStaffStore) EmailExists(_ context.Context, _ string) (bool, error) {
	return false, fmt.Errorf("unexpected per-row EmailExists call")
}
func (s *stubHandlerStaffStore) FindExistingEmails(_ context.Context, emails []string) (map[string]bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.findExistingEmailsCalls++
	out := make(map[string]bool)
	for _, e := range emails {
		norm := strings.ToLower(strings.TrimSpace(e))
		if _, ok := s.usersByEmail[norm]; ok {
			out[norm] = true
		}
	}
	return out, nil
}
func (s *stubHandlerStaffStore) BootstrapSchoolWithAdmin(_ context.Context, _ repository.SchoolRecord, _ auth.AuthUser, _ string, _ auth.PasswordHashResult, _ time.Time) (*repository.SchoolRecord, *auth.AuthUser, error) {
	return nil, nil, nil
}
func (s *stubHandlerStaffStore) ListSchoolStaff(_ context.Context, _ string, _ repository.StaffListFilter) ([]repository.StaffMemberSummary, int, error) {
	return nil, 0, nil
}
func (s *stubHandlerStaffStore) GetStaffMemberByID(_ context.Context, _, _ string) (*repository.StaffMemberSummary, error) {
	return nil, fmt.Errorf("unexpected GetStaffMemberByID call")
}
func (s *stubHandlerStaffStore) ProvisionTeacherWithInvite(_ context.Context, _ repository.StaffProvisionRecord, _ time.Time) (*repository.StaffMemberSummary, error) {
	return nil, fmt.Errorf("unexpected single-row ProvisionTeacherWithInvite call")
}
func (s *stubHandlerStaffStore) ProvisionTeachersBatchWithInvites(_ context.Context, recs []repository.StaffProvisionRecord, _ time.Time) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.provisionBatchCalls++
	for _, rec := range recs {
		s.usersByEmail[strings.ToLower(rec.Email)] = rec
	}
	return nil
}
func (s *stubHandlerStaffStore) ReissueTeacherActivationToken(_ context.Context, _, _, _, _, _ string, _, _ time.Time) (*repository.StaffMemberSummary, error) {
	return nil, nil
}
func (s *stubHandlerStaffStore) RevokeTeacherActivationTokens(_ context.Context, _, _ string, _ time.Time) (int64, error) {
	return 0, nil
}
func (s *stubHandlerStaffStore) FindTeacherActivationToken(_ context.Context, _ string) (*repository.TeacherActivationTokenRow, error) {
	return nil, nil
}
func (s *stubHandlerStaffStore) ActivateTeacherWithToken(_ context.Context, _ string, _ auth.PasswordHashResult, _ time.Time) (*auth.AuthUser, error) {
	return nil, nil
}
func (s *stubHandlerStaffStore) GetTeacherHandoverPreview(_ context.Context, _, _ string) (*repository.TeacherHandoverPreview, error) {
	return nil, nil
}
func (s *stubHandlerStaffStore) OffboardTeacherWithHandover(_ context.Context, _, _, _, _, _ string, _ time.Time) (*repository.OffboardHandoverResult, error) {
	return nil, nil
}
func (s *stubHandlerStaffStore) UpdateStaffRole(_ context.Context, _, _, _ string, _ time.Time) (string, *repository.StaffMemberSummary, error) {
	return "", nil, nil
}
func (s *stubHandlerStaffStore) CreateSession(_ context.Context, _, _, _ string, _ time.Time) error {
	return nil
}

type slowFailingMailer struct {
	delay time.Duration
}

func (m *slowFailingMailer) Provider() string   { return "slow-failing" }
func (m *slowFailingMailer) IsConfigured() bool { return true }
func (m *slowFailingMailer) Send(ctx context.Context, _ mail.Message) error {
	select {
	case <-time.After(m.delay):
		return context.DeadlineExceeded
	case <-ctx.Done():
		return ctx.Err()
	}
}

func TestStaffHandler_BatchImportTeachersCSV_FastResponseUnderSlowFailingMailer(t *testing.T) {
	store := newStubHandlerStaffStore()
	mailer := &slowFailingMailer{delay: 2 * time.Second}
	svc := service.NewStaffService(store, store, mailer, "", "https://campus.example.edu")
	svc.SetBatchMailPoolConfig(6, 512, 50*time.Millisecond)
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 500*time.Millisecond)
		defer cancel()
		_ = svc.Shutdown(ctx)
	})

	h := NewStaffHandler(svc, nil, false)
	admin := &auth.AuthUser{ID: "adm_http", SchoolID: "sch_http", Role: "admin", Email: "admin@exp.edu"}

	var csvBuilder strings.Builder
	csvBuilder.WriteString("姓名,邮箱,工号\n")
	for i := 1; i <= 200; i++ {
		fmt.Fprintf(&csvBuilder, "老师%03d,teacher%03d@exp.edu,E%04d\n", i, i, i)
	}

	reqPayload, err := json.Marshal(map[string]any{
		"csvText": csvBuilder.String(),
		"dryRun":  false,
	})
	if err != nil {
		t.Fatalf("marshal request: %v", err)
	}

	c, w := newTestGinContext(http.MethodPost, "/api/admin/staff/import-csv", string(reqPayload))
	c.Set(auth.ContextUserKey, admin)

	start := time.Now()
	h.BatchImportTeachersCSV(c)
	elapsed := time.Since(start)

	if w.Code != http.StatusOK {
		t.Fatalf("expected HTTP 200, got %d: %s", w.Code, w.Body.String())
	}
	if elapsed >= 2*time.Second {
		t.Fatalf("expected HTTP 200 within 2s despite 2s slow mailer, took %v", elapsed)
	}

	var resp service.BatchImportTeachersResult
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("unmarshal response: %v", err)
	}
	if resp.CreatedCount != 200 || !resp.MailConfigured || !resp.MailQueued {
		t.Fatalf("unexpected response summary: created=%d mailConfigured=%v mailQueued=%v",
			resp.CreatedCount, resp.MailConfigured, resp.MailQueued)
	}
	if len(resp.Rows) != 200 {
		t.Fatalf("expected 200 rows, got %d", len(resp.Rows))
	}
	for i, row := range resp.Rows {
		if row.Status != "created" || row.StaffID == "" || !strings.Contains(row.ActivationURL, "#token=") || !row.MailQueued {
			t.Fatalf("row %d invalid: %+v", i, row)
		}
	}
	if store.findExistingEmailsCalls != 1 || store.provisionBatchCalls != 1 {
		t.Fatalf("expected 1 batch lookup and 1 batch tx, got find=%d batch=%d", store.findExistingEmailsCalls, store.provisionBatchCalls)
	}
}
