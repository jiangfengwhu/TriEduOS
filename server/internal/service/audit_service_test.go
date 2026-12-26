package service

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/observability"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

type fakeAuditStore struct {
	inserted   []repository.SecurityAuditLogInput
	insertErr  error
	listResult []repository.SecurityAuditLog
	listTotal  int64
	listErr    error
	lastFilter repository.SecurityAuditLogFilter
}

func (f *fakeAuditStore) Insert(_ context.Context, in repository.SecurityAuditLogInput) error {
	if f.insertErr != nil {
		return f.insertErr
	}
	f.inserted = append(f.inserted, in)
	return nil
}

func (f *fakeAuditStore) InsertTx(_ context.Context, _ pgx.Tx, in repository.SecurityAuditLogInput) error {
	if f.insertErr != nil {
		return f.insertErr
	}
	f.inserted = append(f.inserted, in)
	return nil
}

func (f *fakeAuditStore) List(_ context.Context, filter repository.SecurityAuditLogFilter) ([]repository.SecurityAuditLog, int64, error) {
	f.lastFilter = filter
	if f.listErr != nil {
		return nil, 0, f.listErr
	}
	return f.listResult, f.listTotal, nil
}

func TestSanitizeAuditSnapshotStripsSensitiveKeysRecursively(t *testing.T) {
	raw := map[string]any{
		"score":          95,
		"feedback":       "Great improvement",
		"password":       "plain-secret",
		"passwordHash":   "pbkdf2$hash",
		"salt":           "random-salt",
		"resetToken":     "tok-12345",
		"sessionCookie":  "trieduos_session=abc",
		"jwt":            "eyJhbGciOiJIUzI1NiJ9.payload.sig",
		"authorization":  "Bearer secret",
		"api_key":        "sk-123",
		"nested": map[string]any{
			"relationship": "mother",
			"token":        "should-be-stripped",
			"secretValue":  "should-be-stripped",
		},
		"items": []map[string]any{
			{
				"id":         "item_1",
				"credential": "stripped",
			},
		},
	}

	sanitized := SanitizeAuditSnapshot(raw)

	if sanitized["score"] != 95 {
		t.Fatalf("expected score=95, got %v", sanitized["score"])
	}
	if sanitized["feedback"] != "Great improvement" {
		t.Fatalf("expected feedback preserved, got %v", sanitized["feedback"])
	}
	for _, forbidden := range []string{"password", "passwordHash", "salt", "resetToken", "sessionCookie", "jwt", "authorization", "api_key"} {
		if _, exists := sanitized[forbidden]; exists {
			t.Fatalf("expected sensitive key %q to be stripped", forbidden)
		}
	}

	nested, ok := sanitized["nested"].(map[string]any)
	if !ok {
		t.Fatalf("expected nested map preserved, got %T", sanitized["nested"])
	}
	if nested["relationship"] != "mother" {
		t.Fatalf("expected nested relationship preserved, got %v", nested["relationship"])
	}
	if _, exists := nested["token"]; exists {
		t.Fatalf("expected nested token to be stripped")
	}
	if _, exists := nested["secretValue"]; exists {
		t.Fatalf("expected nested secretValue to be stripped")
	}

	items, ok := sanitized["items"].([]map[string]any)
	if !ok || len(items) != 1 {
		t.Fatalf("expected items slice preserved, got %#v", sanitized["items"])
	}
	if items[0]["id"] != "item_1" {
		t.Fatalf("expected items[0].id=item_1, got %v", items[0]["id"])
	}
	if _, exists := items[0]["credential"]; exists {
		t.Fatalf("expected items[0].credential to be stripped")
	}
}

func TestAuditRequestMetaContextPropagation(t *testing.T) {
	ctx := observability.WithRequestID(context.Background(), "req-fallback-1")
	meta := AuditRequestMetaFromContext(ctx)
	if meta.RequestID != "req-fallback-1" {
		t.Fatalf("expected fallback request_id req-fallback-1, got %q", meta.RequestID)
	}

	ctx = WithAuditRequestMeta(ctx, AuditRequestMeta{
		IPAddress: " 198.51.100.42 ",
		UserAgent: " TriEduOS-Test/1.0 ",
		RequestID: " req-explicit-2 ",
	})
	meta = AuditRequestMetaFromContext(ctx)
	if meta.IPAddress != "198.51.100.42" || meta.UserAgent != "TriEduOS-Test/1.0" || meta.RequestID != "req-explicit-2" {
		t.Fatalf("unexpected extracted meta: %+v", meta)
	}
}

func TestAuditServiceRecordPropagatesContextAndNeverSwallowsErrors(t *testing.T) {
	store := &fakeAuditStore{}
	svc := NewAuditService(store)

	ctx := WithAuditRequestMeta(context.Background(), AuditRequestMeta{
		IPAddress: "203.0.113.7",
		UserAgent: "AuditUnitTest/1.0",
		RequestID: "req-audit-unit-1",
	})

	err := svc.Record(ctx, AuditRecordInput{
		SchoolID:     "sch_1",
		ActorID:      "usr_teacher_1",
		ActorRole:    "teacher",
		Action:       "assignment.grade_submission",
		ResourceType: "submission",
		ResourceID:   "sub_1",
		BeforeSnapshot: map[string]any{
			"score":    80,
			"password": "must-not-be-logged",
		},
		AfterSnapshot: map[string]any{
			"score":      92,
			"resetToken": "must-not-be-logged",
		},
	})
	if err != nil {
		t.Fatalf("expected Record to succeed, got %v", err)
	}
	if len(store.inserted) != 1 {
		t.Fatalf("expected 1 inserted record, got %d", len(store.inserted))
	}
	rec := store.inserted[0]
	if rec.IPAddress != "203.0.113.7" || rec.UserAgent != "AuditUnitTest/1.0" || rec.RequestID != "req-audit-unit-1" {
		t.Fatalf("expected context meta propagated, got %+v", rec)
	}
	if _, ok := rec.BeforeSnapshot["password"]; ok {
		t.Fatalf("password leaked into before_snapshot")
	}
	if _, ok := rec.AfterSnapshot["resetToken"]; ok {
		t.Fatalf("resetToken leaked into after_snapshot")
	}

	// Verify write failure is NEVER silently swallowed.
	store.insertErr = errors.New("disk full")
	err = svc.Record(ctx, AuditRecordInput{
		SchoolID:     "sch_1",
		ActorID:      "usr_teacher_1",
		ActorRole:    "teacher",
		Action:       "assignment.delete",
		ResourceType: "assignment",
		ResourceID:   "asg_1",
	})
	if err == nil {
		t.Fatalf("expected Record to return error when store insert fails")
	}
}

func TestAuditServiceListEnforcesAdminRoleAndTenantIsolation(t *testing.T) {
	store := &fakeAuditStore{
		listResult: []repository.SecurityAuditLog{{ID: "aud_1", SchoolID: "sch_a"}},
		listTotal:  1,
	}
	svc := NewAuditService(store)

	// Non-admin must be rejected with 403.
	teacher := &auth.AuthUser{ID: "t1", Role: "teacher", SchoolID: "sch_a"}
	_, _, err := svc.ListAuditLogs(context.Background(), teacher, repository.SecurityAuditLogFilter{})
	if appErr, ok := errors.AsType[*apierror.AppError](err); !ok || appErr.Status != 403 {
		t.Fatalf("expected 403 for teacher, got %v", err)
	}

	// Invalid time range must be rejected with 400.
	admin := &auth.AuthUser{ID: "a1", Role: "admin", SchoolID: "sch_a"}
	t1 := time.Now().UTC()
	t0 := t1.Add(-time.Hour)
	_, _, err = svc.ListAuditLogs(context.Background(), admin, repository.SecurityAuditLogFilter{
		From: &t1,
		To:   &t0,
	})
	if appErr, ok := errors.AsType[*apierror.AppError](err); !ok || appErr.Status != 400 {
		t.Fatalf("expected 400 for inverted time range, got %v", err)
	}

	// Admin querying with a spoofed SchoolID must have SchoolID forced to admin.SchoolID.
	logs, total, err := svc.ListAuditLogs(context.Background(), admin, repository.SecurityAuditLogFilter{
		SchoolID: "sch_b_spoofed",
		Action:   "assignment.grade_submission",
		Limit:    500, // should clamp to 100
		Offset:   -5,  // should clamp to 0
	})
	if err != nil {
		t.Fatalf("expected ListAuditLogs to succeed, got %v", err)
	}
	if total != 1 || len(logs) != 1 {
		t.Fatalf("unexpected logs/total: len=%d total=%d", len(logs), total)
	}
	if store.lastFilter.SchoolID != "sch_a" {
		t.Fatalf("expected SchoolID forced to sch_a, got %q", store.lastFilter.SchoolID)
	}
	if store.lastFilter.Limit != 100 || store.lastFilter.Offset != 0 {
		t.Fatalf("expected clamped limit=100 offset=0, got limit=%d offset=%d", store.lastFilter.Limit, store.lastFilter.Offset)
	}
}
