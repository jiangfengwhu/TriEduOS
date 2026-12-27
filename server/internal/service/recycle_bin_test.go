package service

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/observability"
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

func TestRecycleBinStartCleanupLoop_RecoversPanicContinuesAndLogsContext(t *testing.T) {
	logBuf := &obsTestSyncBuffer{}
	observability.InitLogger("production", "info", logBuf)

	spy := &obsTestSpyRecorder{notify: make(chan struct{}, 2)}
	prevRec := observability.DefaultErrorRecorder()
	observability.SetDefaultErrorRecorder(spy)
	t.Cleanup(func() {
		observability.SetDefaultErrorRecorder(prevRec)
	})

	secret := "sk-recycle-secret-9876543210"
	var ticks atomic.Int32
	doneTicks := make(chan struct{}, 1)

	svc := NewRecycleBinService(nil, nil)
	svc.purgeFn = func(ctx context.Context) (repository.PurgeExpiredResult, error) {
		switch ticks.Add(1) {
		case 1:
			panic("recycle purge panic with " + secret)
		case 2:
			return repository.PurgeExpiredResult{Total: 3, Assignments: 3}, nil
		case 3:
			select {
			case doneTicks <- struct{}{}:
			default:
			}
			return repository.PurgeExpiredResult{}, errors.New("temporary purge failure")
		default:
			return repository.PurgeExpiredResult{}, nil
		}
	}

	parentCtx := observability.WithRequestID(context.Background(), "req-recycle-loop-1")
	svc.StartCleanupLoop(parentCtx, 10*time.Millisecond)

	select {
	case <-spy.notify:
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for GoroutinePanic from recycle_bin_cleanup")
	}

	select {
	case <-doneTicks:
	case <-time.After(2 * time.Second):
		t.Fatal("expected recycle_bin_cleanup loop to continue running after single-round panic")
	}

	shutdownCtx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	if err := svc.Shutdown(shutdownCtx); err != nil {
		t.Fatalf("RecycleBinService.Shutdown failed: %v", err)
	}

	records := spy.snapshot()
	if len(records) != 1 || records[0].ErrorType != "GoroutinePanic" || records[0].Route != "goroutine/recycle_bin_cleanup" {
		t.Fatalf("unexpected GoroutinePanic records: %+v", records)
	}
	if strings.TrimSpace(records[0].Stack) == "" || strings.Contains(records[0].Message, secret) {
		t.Fatalf("expected non-empty redacted stack/message, got: %+v", records[0])
	}

	rawLogs := logBuf.String()
	if strings.Contains(rawLogs, secret) {
		t.Fatalf("logs leaked secret: %s", rawLogs)
	}
	entries := parseServiceJSONLogs(rawLogs)
	var sawPanic, sawCompleted, sawFailed bool
	for _, entry := range entries {
		switch entry["msg"] {
		case "goroutine_panic_recovered":
			if entry["level"] == "ERROR" && entry["goroutine"] == "recycle_bin_cleanup" && entry["request_id"] == "req-recycle-loop-1" {
				if stack, _ := entry["stack"].(string); strings.TrimSpace(stack) != "" {
					sawPanic = true
				}
			}
		case "recycle_bin_ttl_purge_completed":
			if entry["request_id"] == "req-recycle-loop-1" && entry["trace_id"] == "req-recycle-loop-1" {
				sawCompleted = true
			}
		case "recycle_bin_ttl_purge_failed":
			if entry["request_id"] == "req-recycle-loop-1" && entry["trace_id"] == "req-recycle-loop-1" {
				sawFailed = true
			}
		}
	}
	if !sawPanic || !sawCompleted || !sawFailed {
		t.Fatalf("expected panic(ERROR), completed(with request_id), and failed(with request_id) logs; got sawPanic=%v sawCompleted=%v sawFailed=%v\n%s",
			sawPanic, sawCompleted, sawFailed, rawLogs)
	}
}
