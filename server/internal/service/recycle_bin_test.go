package service

import (
	"context"
	"net/http"
	"testing"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

func TestComputeRecycleBinExpiry(t *testing.T) {
	now := time.Date(2026, 6, 15, 12, 0, 0, 0, time.UTC)

	deletedJustNow := now.Add(-1 * time.Hour)
	exp, rem := repository.ComputeRecycleBinExpiry(deletedJustNow, 30, now)
	if rem != 30 {
		t.Fatalf("expected 30 remaining days, got %d (expiresAt=%s)", rem, exp)
	}

	deleted10DaysAgo := now.Add(-10 * 24 * time.Hour)
	_, rem = repository.ComputeRecycleBinExpiry(deleted10DaysAgo, 30, now)
	if rem != 20 {
		t.Fatalf("expected 20 remaining days, got %d", rem)
	}

	deleted31DaysAgo := now.Add(-31 * 24 * time.Hour)
	_, rem = repository.ComputeRecycleBinExpiry(deleted31DaysAgo, 30, now)
	if rem != 0 {
		t.Fatalf("expected 0 remaining days for expired item, got %d", rem)
	}
}

func TestIsValidRecycleEntityType(t *testing.T) {
	valid := []string{"assignment", "lesson_plan", "announcement", "textbook_document"}
	for _, v := range valid {
		if !repository.IsValidRecycleEntityType(v) {
			t.Fatalf("expected %q to be valid", v)
		}
	}
	invalid := []string{"", "all", "user", "class", "submission"}
	for _, v := range invalid {
		if repository.IsValidRecycleEntityType(v) {
			t.Fatalf("expected %q to be invalid", v)
		}
	}
}

func TestRecycleBinServiceRBACRejectsStudentAndParent(t *testing.T) {
	svc := NewRecycleBinService(repository.NewRecycleBinRepository(nil), repository.NewClassRepository(nil))
	ctx := context.Background()

	for _, role := range []string{"student", "parent"} {
		u := &auth.AuthUser{ID: "usr_" + role, SchoolID: "sch_1", Role: role}

		if _, err := svc.ListItems(ctx, u, ""); err == nil {
			t.Fatalf("expected %s to be forbidden from ListItems", role)
		} else if appErr, ok := err.(*apierror.AppError); !ok || appErr.Status != http.StatusForbidden {
			t.Fatalf("expected 403 for %s ListItems, got %v", role, err)
		}

		if _, err := svc.RestoreItem(ctx, u, "assignment", "asg_1"); err == nil {
			t.Fatalf("expected %s to be forbidden from RestoreItem", role)
		} else if appErr, ok := err.(*apierror.AppError); !ok || appErr.Status != http.StatusForbidden {
			t.Fatalf("expected 403 for %s RestoreItem, got %v", role, err)
		}

		if _, err := svc.PermanentDeleteItem(ctx, u, "assignment", "asg_1"); err == nil {
			t.Fatalf("expected %s to be forbidden from PermanentDeleteItem", role)
		} else if appErr, ok := err.(*apierror.AppError); !ok || appErr.Status != http.StatusForbidden {
			t.Fatalf("expected 403 for %s PermanentDeleteItem, got %v", role, err)
		}

		if _, err := svc.PurgeExpiredForAdmin(ctx, u); err == nil {
			t.Fatalf("expected %s to be forbidden from PurgeExpiredForAdmin", role)
		}
	}

	teacher := &auth.AuthUser{ID: "usr_teacher", SchoolID: "sch_1", Role: "teacher"}
	if _, err := svc.PurgeExpiredForAdmin(ctx, teacher); err == nil {
		t.Fatalf("expected teacher to be forbidden from PurgeExpiredForAdmin")
	}
	if _, err := svc.ListItems(ctx, teacher, "invalid_type"); err == nil {
		t.Fatalf("expected invalid entityType filter to return 400")
	} else if appErr, ok := err.(*apierror.AppError); !ok || appErr.Status != http.StatusBadRequest {
		t.Fatalf("expected 400 for invalid entityType, got %v", err)
	}
}
