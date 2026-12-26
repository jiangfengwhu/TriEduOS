package service

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/db"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

func TestNormalizeWeeklyChecklistActionIDs(t *testing.T) {
	t.Run("nil and empty return empty slice", func(t *testing.T) {
		got, err := NormalizeWeeklyChecklistActionIDs(nil)
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if got == nil || len(got) != 0 {
			t.Fatalf("expected empty non-nil slice, got %#v", got)
		}
	})

	t.Run("trims and deduplicates while preserving order", func(t *testing.T) {
		got, err := NormalizeWeeklyChecklistActionIDs([]string{" act-1 ", "act-2", "act-1", "act-3", " act-2"})
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		want := []string{"act-1", "act-2", "act-3"}
		if len(got) != len(want) {
			t.Fatalf("expected %v, got %v", want, got)
		}
		for i := range want {
			if got[i] != want[i] {
				t.Fatalf("index %d: expected %q, got %q", i, want[i], got[i])
			}
		}
	})

	t.Run("rejects empty or whitespace-only ID", func(t *testing.T) {
		_, err := NormalizeWeeklyChecklistActionIDs([]string{"act-1", "   "})
		if apiErr, ok := errors.AsType[*apierror.AppError](err); !ok || apiErr.Status != http.StatusBadRequest {
			t.Fatalf("expected 400 AppError, got %v", err)
		}
	})

	t.Run("rejects ID longer than 64 characters", func(t *testing.T) {
		longID := strings.Repeat("a", 65)
		_, err := NormalizeWeeklyChecklistActionIDs([]string{longID})
		if apiErr, ok := errors.AsType[*apierror.AppError](err); !ok || apiErr.Status != http.StatusBadRequest {
			t.Fatalf("expected 400 AppError for >64 char ID, got %v", err)
		}
		// Exactly 64 characters is allowed
		okID := strings.Repeat("b", 64)
		got, err := NormalizeWeeklyChecklistActionIDs([]string{okID})
		if err != nil || len(got) != 1 || got[0] != okID {
			t.Fatalf("expected 64-char ID to succeed, got %v, err=%v", got, err)
		}
	})

	t.Run("rejects more than 50 unique items", func(t *testing.T) {
		items := make([]string, 51)
		for i := range items {
			items[i] = fmt.Sprintf("action-%02d", i+1)
		}
		_, err := NormalizeWeeklyChecklistActionIDs(items)
		if apiErr, ok := errors.AsType[*apierror.AppError](err); !ok || apiErr.Status != http.StatusBadRequest {
			t.Fatalf("expected 400 AppError for >50 items, got %v", err)
		}
		// Exactly 50 items is allowed
		got, err := NormalizeWeeklyChecklistActionIDs(items[:50])
		if err != nil || len(got) != 50 {
			t.Fatalf("expected 50 items to succeed, got len=%d err=%v", len(got), err)
		}
	})
}

func TestWeeklyReportChecklist_PostgresPersistenceAndIDOR(t *testing.T) {
	testDSN := strings.TrimSpace(os.Getenv("TEST_DATABASE_URL"))
	if testDSN == "" {
		t.Skip("TEST_DATABASE_URL is not set; skipping PostgreSQL checklist IDOR test")
	}

	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()

	adminPool, err := db.OpenPostgres(ctx, db.PoolConfig{URL: testDSN, MaxConns: 2, MinConns: 1})
	if err != nil {
		t.Fatalf("OpenPostgres(admin) failed: %v", err)
	}
	defer adminPool.Close()

	schemaName := fmt.Sprintf("test_chk_%d", time.Now().UTC().UnixNano())
	if _, err := adminPool.Exec(ctx, fmt.Sprintf(`CREATE SCHEMA "%s"`, schemaName)); err != nil {
		t.Fatalf("create schema failed: %v", err)
	}
	t.Cleanup(func() {
		cleanupCtx, cleanupCancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cleanupCancel()
		_, _ = adminPool.Exec(cleanupCtx, fmt.Sprintf(`DROP SCHEMA IF EXISTS "%s" CASCADE`, schemaName))
	})

	pool, err := db.OpenPostgres(ctx, db.PoolConfig{URL: testDSN, MaxConns: 4, MinConns: 1, SearchPath: schemaName})
	if err != nil {
		t.Fatalf("OpenPostgres(schema) failed: %v", err)
	}
	defer pool.Close()

	migrationsDir := filepath.Join("..", "..", "migrations")
	if _, err := db.RunMigrations(ctx, pool, migrationsDir); err != nil {
		t.Fatalf("RunMigrations failed: %v", err)
	}

	commRepo := repository.NewCommunicationRepository(pool)
	authRepo := repository.NewAuthRepository(pool)
	classRepo := repository.NewClassRepository(pool)
	svc := NewCommunicationService(commRepo, classRepo, authRepo)

	boundParent := &auth.AuthUser{ID: "usr_parent_01", SchoolID: "sch_triedu_01", Role: "parent"}
	unboundParent := &auth.AuthUser{ID: "usr_parent_other", SchoolID: "sch_triedu_01", Role: "parent"}
	crossSchoolParent := &auth.AuthUser{ID: "usr_parent_01", SchoolID: "sch_other_99", Role: "parent"}
	teacherUser := &auth.AuthUser{ID: "usr_teacher_01", SchoolID: "sch_triedu_01", Role: "teacher"}

	// 1. Default checklistState on seeded demo report is empty slice
	rep, err := svc.GetWeeklyReport(ctx, boundParent, "usr_student_01", "pwr_demo_01")
	if err != nil {
		t.Fatalf("GetWeeklyReport failed: %v", err)
	}
	if len(rep.ChecklistState) != 0 {
		t.Fatalf("expected empty default checklistState, got %v", rep.ChecklistState)
	}

	// 2. Bound parent updates checklist with duplicates -> persisted deduplicated
	saved, err := svc.UpdateWeeklyReportChecklist(ctx, boundParent, "usr_student_01", "pwr_demo_01", []string{"tip-0", "tip-2", "tip-0"})
	if err != nil {
		t.Fatalf("UpdateWeeklyReportChecklist failed: %v", err)
	}
	if len(saved) != 2 || saved[0] != "tip-0" || saved[1] != "tip-2" {
		t.Fatalf("unexpected saved checklist: %v", saved)
	}

	// 3. Subsequent ListWeeklyReports & GetWeeklyReport reflect persisted state
	list, err := svc.ListWeeklyReports(ctx, boundParent, "usr_student_01")
	if err != nil || len(list) == 0 {
		t.Fatalf("ListWeeklyReports failed: len=%d err=%v", len(list), err)
	}
	if len(list[0].ChecklistState) != 2 || list[0].ChecklistState[0] != "tip-0" {
		t.Fatalf("expected persisted checklistState in ListWeeklyReports, got %v", list[0].ChecklistState)
	}

	// 4. IDOR: unbound parent gets 403 Forbidden
	if _, err := svc.UpdateWeeklyReportChecklist(ctx, unboundParent, "usr_student_01", "pwr_demo_01", []string{"tip-1"}); err == nil {
		t.Fatalf("expected unbound parent to be rejected")
	} else {
		if apiErr, ok := errors.AsType[*apierror.AppError](err); !ok || apiErr.Status != http.StatusForbidden {
			t.Fatalf("expected 403 for unbound parent, got %v", err)
		}
	}

	// 5. IDOR: teacher role gets 403 Forbidden
	if _, err := svc.UpdateWeeklyReportChecklist(ctx, teacherUser, "usr_student_01", "pwr_demo_01", []string{"tip-1"}); err == nil {
		t.Fatalf("expected teacher role to be rejected")
	} else {
		if apiErr, ok := errors.AsType[*apierror.AppError](err); !ok || apiErr.Status != http.StatusForbidden {
			t.Fatalf("expected 403 for teacher role, got %v", err)
		}
	}

	// 6. Cross-school tenant mismatch cannot modify report
	if _, err := svc.UpdateWeeklyReportChecklist(ctx, crossSchoolParent, "usr_student_01", "pwr_demo_01", []string{"tip-1"}); err == nil {
		t.Fatalf("expected cross-school update to fail")
	}
}
