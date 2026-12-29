package service

import (
	"context"
	"errors"
	"net/http"
	"testing"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

type fakeRefreshAuthStore struct {
	*fakeAuthStore
	sessions map[string]*repository.SessionRefreshRecord
}

func newFakeRefreshAuthStore(users ...*auth.AuthUser) *fakeRefreshAuthStore {
	return &fakeRefreshAuthStore{
		fakeAuthStore: newFakeAuthStore(users...),
		sessions:      make(map[string]*repository.SessionRefreshRecord),
	}
}

func (f *fakeRefreshAuthStore) putSession(rawToken string, rec *repository.SessionRefreshRecord) {
	f.mu.Lock()
	defer f.mu.Unlock()
	cp := *rec
	f.sessions[auth.HashSessionToken(rawToken)] = &cp
}

func (f *fakeRefreshAuthStore) FindSessionForRefresh(_ context.Context, tokenHash string) (*repository.SessionRefreshRecord, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	rec, ok := f.sessions[tokenHash]
	if !ok {
		return nil, nil
	}
	cp := *rec
	return &cp, nil
}

func (f *fakeRefreshAuthStore) ExtendSessionExpiry(_ context.Context, sessionID string, newExpiresAt, now time.Time) (bool, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	for _, rec := range f.sessions {
		if rec.SessionID == sessionID {
			if rec.RevokedAt != nil || !rec.ExpiresAt.After(now) {
				return false, nil
			}
			if newExpiresAt.After(rec.ExpiresAt) {
				rec.ExpiresAt = newExpiresAt.UTC()
			}
			return true, nil
		}
	}
	return false, nil
}

func TestAuthService_RefreshSession_SlidingWindowAndAbsoluteCap(t *testing.T) {
	t.Parallel()

	teacher := &auth.AuthUser{
		ID:              "usr_teacher_refresh_1",
		SchoolID:        auth.DefaultSchoolID,
		Email:           "refresh.teacher@trieduos.edu",
		DisplayName:     "陈老师",
		DisplayNameEn:   "Ms. Chen",
		Role:            "teacher",
		PreferredLocale: "zh-CN",
	}
	store := newFakeRefreshAuthStore(teacher)
	svc := NewAuthServiceWithStores(store, nil)

	createdAt := time.Date(2026, 3, 1, 8, 0, 0, 0, time.UTC)
	now := createdAt.Add(6 * 24 * time.Hour) // 1 day left before 7d expiry
	svc.SetClock(func() time.Time { return now })

	rawToken := "tok_active_sliding_01"
	store.putSession(rawToken, &repository.SessionRefreshRecord{
		SessionID:  "ses_sliding_01",
		User:       *teacher,
		UserStatus: "active",
		CreatedAt:  createdAt,
		ExpiresAt:  createdAt.Add(7 * 24 * time.Hour),
	})

	// 1. Active session within absolute limit -> extends by 7 days from now
	res, err := svc.RefreshSession(context.Background(), rawToken)
	if err != nil {
		t.Fatalf("expected sliding refresh to succeed, got err: %v", err)
	}
	if !res.Extended {
		t.Fatalf("expected extended=true")
	}
	if res.User.ID != teacher.ID {
		t.Fatalf("expected user %s, got %s", teacher.ID, res.User.ID)
	}
	expectedExpiry := repository.FormatISO(now.Add(auth.DefaultSessionTTL))
	if res.ExpiresAt != expectedExpiry {
		t.Fatalf("expected expiresAt=%s, got %s", expectedExpiry, res.ExpiresAt)
	}

	// 2. Near 30-day absolute cap (day 28) -> expires_at capped at created_at + 30d
	now = createdAt.Add(28 * 24 * time.Hour)
	store.putSession("tok_near_cap", &repository.SessionRefreshRecord{
		SessionID:  "ses_near_cap",
		User:       *teacher,
		UserStatus: "active",
		CreatedAt:  createdAt,
		ExpiresAt:  now.Add(12 * time.Hour),
	})
	capRes, err := svc.RefreshSession(context.Background(), "tok_near_cap")
	if err != nil {
		t.Fatalf("expected capped refresh to succeed, got err: %v", err)
	}
	expectedAbs := repository.FormatISO(createdAt.Add(auth.DefaultSessionAbsoluteMaxLifetime))
	if capRes.ExpiresAt != expectedAbs {
		t.Fatalf("expected expiresAt capped at %s, got %s", expectedAbs, capRes.ExpiresAt)
	}
	if capRes.MaxAgeSeconds != int((2 * 24 * time.Hour).Seconds()) {
		t.Fatalf("expected maxAgeSeconds=172800 (2d), got %d", capRes.MaxAgeSeconds)
	}

	// 3. Past 30-day absolute cap -> 401 SESSION_ABSOLUTE_EXPIRED
	now = createdAt.Add(30*24*time.Hour + time.Minute)
	store.putSession("tok_over_cap", &repository.SessionRefreshRecord{
		SessionID:  "ses_over_cap",
		User:       *teacher,
		UserStatus: "active",
		CreatedAt:  createdAt,
		ExpiresAt:  now.Add(time.Hour),
	})
	_, err = svc.RefreshSession(context.Background(), "tok_over_cap")
	var apiErr *apierror.AppError
	if !errors.As(err, &apiErr) || apiErr.Status != http.StatusUnauthorized || apiErr.Code != "SESSION_ABSOLUTE_EXPIRED" {
		t.Fatalf("expected 401 SESSION_ABSOLUTE_EXPIRED, got %v", err)
	}
}

func TestAuthService_RefreshSession_RejectsRevokedExpiredInactiveAndSandbox(t *testing.T) {
	t.Parallel()

	teacher := &auth.AuthUser{
		ID:              "usr_teacher_refresh_2",
		SchoolID:        auth.DefaultSchoolID,
		Email:           "revoked.teacher@trieduos.edu",
		DisplayName:     "王老师",
		DisplayNameEn:   "Mr. Wang",
		Role:            "teacher",
		PreferredLocale: "zh-CN",
	}
	store := newFakeRefreshAuthStore(teacher)
	svc := NewAuthServiceWithStores(store, nil)

	now := time.Date(2026, 3, 10, 12, 0, 0, 0, time.UTC)
	svc.SetClock(func() time.Time { return now })

	revokedAt := now.Add(-time.Minute)
	store.putSession("tok_revoked", &repository.SessionRefreshRecord{
		SessionID:  "ses_revoked",
		User:       *teacher,
		UserStatus: "active",
		CreatedAt:  now.Add(-24 * time.Hour),
		ExpiresAt:  now.Add(6 * 24 * time.Hour),
		RevokedAt:  &revokedAt,
	})
	store.putSession("tok_expired", &repository.SessionRefreshRecord{
		SessionID:  "ses_expired",
		User:       *teacher,
		UserStatus: "active",
		CreatedAt:  now.Add(-8 * 24 * time.Hour),
		ExpiresAt:  now.Add(-time.Minute),
	})
	store.putSession("tok_inactive", &repository.SessionRefreshRecord{
		SessionID:  "ses_inactive",
		User:       *teacher,
		UserStatus: "disabled",
		CreatedAt:  now.Add(-24 * time.Hour),
		ExpiresAt:  now.Add(6 * 24 * time.Hour),
	})

	cases := []struct {
		name     string
		token    string
		wantCode string
	}{
		{name: "empty token", token: "", wantCode: "UNAUTHORIZED"},
		{name: "sandbox token", token: auth.SandboxTokenPrefix + "demo123", wantCode: "SANDBOX_SESSION_NON_REFRESHABLE"},
		{name: "revoked session", token: "tok_revoked", wantCode: "SESSION_REVOKED"},
		{name: "expired session", token: "tok_expired", wantCode: "SESSION_EXPIRED"},
		{name: "inactive user", token: "tok_inactive", wantCode: "SESSION_REVOKED"},
		{name: "unknown token", token: "tok_unknown", wantCode: "SESSION_REVOKED"},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			_, err := svc.RefreshSession(context.Background(), tc.token)
			var apiErr *apierror.AppError
			if !errors.As(err, &apiErr) || apiErr.Status != http.StatusUnauthorized || apiErr.Code != tc.wantCode {
				t.Fatalf("case %s: expected 401 %s, got %v", tc.name, tc.wantCode, err)
			}
		})
	}
}
