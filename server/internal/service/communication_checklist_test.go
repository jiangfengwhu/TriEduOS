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

func TestNormalizeWeeklyReportContent(t *testing.T) {
	t.Run("trims fields and filters blank list items", func(t *testing.T) {
		got, err := NormalizeWeeklyReportContent(UpdateWeeklyReportInput{
			Title:      "  第 16 周学习周报  ",
			Summary:    "  孩子本周数学主动整理错题，节奏稳定。 ",
			Highlights: []string{" 数学作业按时完成 ", "   ", "课堂发言积极"},
			WeakPoints: []string{"", " 英语听力细节 "},
			ParentTips: []string{" 每天睡前聊 10 分钟 ", " "},
		})
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if got.Title != "第 16 周学习周报" || got.Summary != "孩子本周数学主动整理错题，节奏稳定。" {
			t.Fatalf("unexpected trimmed title/summary: %+v", got)
		}
		if len(got.Highlights) != 2 || got.Highlights[0] != "数学作业按时完成" || got.Highlights[1] != "课堂发言积极" {
			t.Fatalf("unexpected highlights: %#v", got.Highlights)
		}
		if len(got.WeakPoints) != 1 || got.WeakPoints[0] != "英语听力细节" {
			t.Fatalf("unexpected weakPoints: %#v", got.WeakPoints)
		}
		if len(got.ParentTips) != 1 || got.ParentTips[0] != "每天睡前聊 10 分钟" {
			t.Fatalf("unexpected parentTips: %#v", got.ParentTips)
		}
	})

	t.Run("rejects empty title or summary", func(t *testing.T) {
		if _, err := NormalizeWeeklyReportContent(UpdateWeeklyReportInput{Title: "   ", Summary: "ok"}); err == nil {
			t.Fatalf("expected error for empty title")
		} else if apiErr, ok := errors.AsType[*apierror.AppError](err); !ok || apiErr.Status != http.StatusBadRequest {
			t.Fatalf("expected 400 AppError, got %v", err)
		}

		if _, err := NormalizeWeeklyReportContent(UpdateWeeklyReportInput{Title: "ok", Summary: "   "}); err == nil {
			t.Fatalf("expected error for empty summary")
		} else if apiErr, ok := errors.AsType[*apierror.AppError](err); !ok || apiErr.Status != http.StatusBadRequest {
			t.Fatalf("expected 400 AppError, got %v", err)
		}
	})

	t.Run("rejects over-length fields and too many list items", func(t *testing.T) {
		if _, err := NormalizeWeeklyReportContent(UpdateWeeklyReportInput{
			Title:   strings.Repeat("a", MaxWeeklyReportTitleLen+1),
			Summary: "ok",
		}); err == nil {
			t.Fatalf("expected error for over-length title")
		}
		if _, err := NormalizeWeeklyReportContent(UpdateWeeklyReportInput{
			Title:   "ok",
			Summary: strings.Repeat("b", MaxWeeklyReportSummaryLen+1),
		}); err == nil {
			t.Fatalf("expected error for over-length summary")
		}
		tooMany := make([]string, MaxWeeklyReportListItems+1)
		for i := range tooMany {
			tooMany[i] = fmt.Sprintf("item-%d", i+1)
		}
		if _, err := NormalizeWeeklyReportContent(UpdateWeeklyReportInput{
			Title:      "ok",
			Summary:    "ok",
			Highlights: tooMany,
		}); err == nil {
			t.Fatalf("expected error for too many highlights")
		}
	})
}

func TestWeeklyReportUpdate_PostgresPersistenceAndIDOR(t *testing.T) {
	testDSN := strings.TrimSpace(os.Getenv("TEST_DATABASE_URL"))
	if testDSN == "" {
		t.Skip("TEST_DATABASE_URL is not set; skipping PostgreSQL weekly report update test")
	}

	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()

	adminPool, err := db.OpenPostgres(ctx, db.PoolConfig{URL: testDSN, MaxConns: 2, MinConns: 1})
	if err != nil {
		t.Fatalf("OpenPostgres(admin) failed: %v", err)
	}
	defer adminPool.Close()

	schemaName := fmt.Sprintf("test_wrup_%d", time.Now().UTC().UnixNano())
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

	updated, err := svc.UpdateWeeklyReport(ctx, boundParent, "usr_student_01", "pwr_demo_01", UpdateWeeklyReportInput{
		Title:      "  家长修订版成长周报  ",
		Summary:    "  本周孩子自主安排复习，进步明显。 ",
		Highlights: []string{" 数学错题订正完整 ", " "},
		WeakPoints: []string{" 英语完形填空节奏 "},
		ParentTips: []string{" 周末一起复盘错题本 ", " 保持每日阅读 15 分钟 "},
	})
	if err != nil {
		t.Fatalf("UpdateWeeklyReport failed: %v", err)
	}
	if updated.Title != "家长修订版成长周报" || updated.Summary != "本周孩子自主安排复习，进步明显。" {
		t.Fatalf("unexpected updated report: %+v", updated)
	}
	if len(updated.Highlights) != 1 || updated.Highlights[0] != "数学错题订正完整" {
		t.Fatalf("unexpected updated highlights: %#v", updated.Highlights)
	}
	if len(updated.ParentTips) != 2 || updated.ParentTips[0] != "周末一起复盘错题本" {
		t.Fatalf("unexpected updated parentTips: %#v", updated.ParentTips)
	}

	// Reload from DB to verify true persistence
	reloaded, err := svc.GetWeeklyReport(ctx, boundParent, "usr_student_01", "pwr_demo_01")
	if err != nil {
		t.Fatalf("GetWeeklyReport after update failed: %v", err)
	}
	if reloaded.Title != "家长修订版成长周报" || len(reloaded.ParentTips) != 2 {
		t.Fatalf("reloaded report did not persist changes: %+v", reloaded)
	}

	// Unbound parent -> 403 Forbidden
	if _, err := svc.UpdateWeeklyReport(ctx, unboundParent, "usr_student_01", "pwr_demo_01", UpdateWeeklyReportInput{
		Title:   "越权标题",
		Summary: "越权摘要",
	}); err == nil {
		t.Fatalf("expected unbound parent to be rejected")
	} else if apiErr, ok := errors.AsType[*apierror.AppError](err); !ok || apiErr.Status != http.StatusForbidden {
		t.Fatalf("expected 403 for unbound parent, got %v", err)
	}

	// Cross-school parent -> 404 or 403 rejected
	if _, err := svc.UpdateWeeklyReport(ctx, crossSchoolParent, "usr_student_01", "pwr_demo_01", UpdateWeeklyReportInput{
		Title:   "跨校标题",
		Summary: "跨校摘要",
	}); err == nil {
		t.Fatalf("expected cross-school parent update to fail")
	}

	// Non-existent report -> 404 Not Found
	if _, err := svc.UpdateWeeklyReport(ctx, boundParent, "usr_student_01", "pwr_missing_999", UpdateWeeklyReportInput{
		Title:   "有效标题",
		Summary: "有效摘要",
	}); err == nil {
		t.Fatalf("expected 404 for nonexistent report")
	} else if apiErr, ok := errors.AsType[*apierror.AppError](err); !ok || apiErr.Status != http.StatusNotFound {
		t.Fatalf("expected 404 Not Found, got %v", err)
	}
}
