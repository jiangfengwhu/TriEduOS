package agent

import (
	"context"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/db"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

type guardSQLTracer struct {
	mu      sync.Mutex
	enabled bool
	queries []string
}

func (tr *guardSQLTracer) Reset(enable bool) {
	tr.mu.Lock()
	tr.enabled = enable
	tr.queries = tr.queries[:0]
	tr.mu.Unlock()
}

func (tr *guardSQLTracer) Snapshot() []string {
	tr.mu.Lock()
	defer tr.mu.Unlock()
	out := make([]string, len(tr.queries))
	copy(out, tr.queries)
	return out
}

func (tr *guardSQLTracer) TraceQueryStart(ctx context.Context, _ *pgx.Conn, data pgx.TraceQueryStartData) context.Context {
	tr.mu.Lock()
	if tr.enabled {
		tr.queries = append(tr.queries, strings.TrimSpace(data.SQL))
	}
	tr.mu.Unlock()
	return ctx
}

func (tr *guardSQLTracer) TraceQueryEnd(_ context.Context, _ *pgx.Conn, _ pgx.TraceQueryEndData) {}

func TestAssertTeacherOwnsClasses_DefensiveChecks(t *testing.T) {
	ctx := context.Background()

	t.Run("nil_execCtx", func(t *testing.T) {
		err := AssertTeacherOwnsClasses(ctx, nil, []string{"cls_1"})
		status, code, _ := ExtractErrorInfo(err)
		if status != http.StatusUnauthorized || code != "UNAUTHORIZED" {
			t.Fatalf("expected 401 UNAUTHORIZED, got status=%d code=%s err=%v", status, code, err)
		}
	})

	t.Run("student_role_rejected", func(t *testing.T) {
		err := AssertTeacherOwnsClasses(ctx, &ToolExecutionContext{
			User: &auth.AuthUser{ID: "stu_1", SchoolID: "sch_1", Role: "student"},
		}, []string{"cls_1"})
		status, code, _ := ExtractErrorInfo(err)
		if status != http.StatusForbidden || code != "FORBIDDEN" {
			t.Fatalf("expected 403 FORBIDDEN, got status=%d code=%s err=%v", status, code, err)
		}
	})

	t.Run("nil_pool", func(t *testing.T) {
		err := AssertTeacherOwnsClasses(ctx, &ToolExecutionContext{
			User:     &auth.AuthUser{ID: "t_1", SchoolID: "sch_1", Role: "teacher"},
			Services: &ServiceBundle{Pool: nil},
		}, []string{"cls_1"})
		status, code, _ := ExtractErrorInfo(err)
		if status != http.StatusServiceUnavailable || code != "DB_UNAVAILABLE" {
			t.Fatalf("expected 503 DB_UNAVAILABLE, got status=%d code=%s err=%v", status, code, err)
		}
	})
}

func TestCreateClassAssignmentGuard_BatchOwnership_PGIntegration(t *testing.T) {
	dsn := strings.TrimSpace(os.Getenv("TEST_DATABASE_URL"))
	if dsn == "" {
		t.Skip("TEST_DATABASE_URL is not set; skipping PostgreSQL integration test")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()

	adminPool, err := db.OpenPostgres(ctx, db.PoolConfig{URL: dsn, MaxConns: 2, MinConns: 1})
	if err != nil {
		t.Fatalf("OpenPostgres(admin): %v", err)
	}
	t.Cleanup(adminPool.Close)

	schemaName := fmt.Sprintf("test_asg_guard_%d", time.Now().UTC().UnixNano())
	if _, err := adminPool.Exec(ctx, fmt.Sprintf(`CREATE SCHEMA "%s"`, schemaName)); err != nil {
		t.Fatalf("create schema: %v", err)
	}
	t.Cleanup(func() {
		cctx, ccancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer ccancel()
		_, _ = adminPool.Exec(cctx, fmt.Sprintf(`DROP SCHEMA IF EXISTS "%s" CASCADE`, schemaName))
	})

	cfg, err := pgxpool.ParseConfig(dsn)
	if err != nil {
		t.Fatalf("pgxpool.ParseConfig: %v", err)
	}
	cfg.MaxConns = 4
	cfg.MinConns = 1
	if cfg.ConnConfig.RuntimeParams == nil {
		cfg.ConnConfig.RuntimeParams = make(map[string]string)
	}
	cfg.ConnConfig.RuntimeParams["search_path"] = fmt.Sprintf(`"%s", public`, schemaName)
	tracer := &guardSQLTracer{}
	cfg.ConnConfig.Tracer = tracer

	pool, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		t.Fatalf("pgxpool.NewWithConfig: %v", err)
	}
	t.Cleanup(pool.Close)

	if _, err := db.RunMigrations(ctx, pool, filepath.Join("..", "..", "migrations")); err != nil {
		t.Fatalf("RunMigrations: %v", err)
	}

	const (
		schoolA = "sch_grd_a"
		schoolB = "sch_grd_b"
	)
	for _, s := range []struct{ id, name, code string }{
		{schoolA, "School A", "GRDA"},
		{schoolB, "School B", "GRDB"},
	} {
		if _, err := pool.Exec(ctx, `INSERT INTO schools (id, code, name, name_en) VALUES ($1, $2, $3, $3)`, s.id, s.code, s.name); err != nil {
			t.Fatalf("seed school %s: %v", s.id, err)
		}
	}

	seedUser := func(schoolID, uid, role string) *auth.AuthUser {
		if _, err := pool.Exec(ctx, `INSERT INTO users (id, school_id, role, email, display_name, display_name_en, status, created_at) VALUES ($1, $2, $3, $4, $1, $1, 'active', NOW())`, uid, schoolID, role, uid+"@grd.test"); err != nil {
			t.Fatalf("seed user %s: %v", uid, err)
		}
		return &auth.AuthUser{ID: uid, SchoolID: schoolID, Role: role}
	}

	teacher := seedUser(schoolA, "t_grd_owner", "teacher")
	otherTeacher := seedUser(schoolA, "t_grd_other", "teacher")
	subTeacher := seedUser(schoolA, "t_grd_sub", "teacher")
	adminUser := seedUser(schoolA, "adm_grd_a", "admin")

	ownedClasses := make([]string, 5)
	for i := range 5 {
		cid := fmt.Sprintf("cls_grd_own_%d", i)
		ownedClasses[i] = cid
		if _, err := pool.Exec(ctx, `INSERT INTO grades_classes (id, school_id, class_name, class_name_en, grade_level, stage, subject, academic_year, homeroom_teacher_id, created_at) VALUES ($1, $2, $3, $3, 8, 'middle', '数学', '2026-2027', $4, NOW())`, cid, schoolA, fmt.Sprintf("班%d", i), teacher.ID); err != nil {
			t.Fatalf("seed owned class %s: %v", cid, err)
		}
	}
	unownedClass := "cls_grd_unowned"
	if _, err := pool.Exec(ctx, `INSERT INTO grades_classes (id, school_id, class_name, class_name_en, grade_level, stage, subject, academic_year, homeroom_teacher_id, created_at) VALUES ($1, $2, '他班', 'Other', 8, 'middle', '数学', '2026-2027', $3, NOW())`, unownedClass, schoolA, otherTeacher.ID); err != nil {
		t.Fatalf("seed unowned class: %v", err)
	}
	crossSchoolClass := "cls_grd_cross"
	if _, err := pool.Exec(ctx, `INSERT INTO grades_classes (id, school_id, class_name, class_name_en, grade_level, stage, subject, academic_year, created_at) VALUES ($1, $2, '外校班', 'Cross', 8, 'middle', '数学', '2026-2027', NOW())`, crossSchoolClass, schoolB); err != nil {
		t.Fatalf("seed cross school class: %v", err)
	}

	// Seed substitute override for subTeacher on ownedClasses[0] today
	classRepo := repository.NewClassRepository(pool)
	todayDate, err := classRepo.GetSchoolTodayDate(ctx, schoolA)
	if err != nil {
		t.Fatalf("GetSchoolTodayDate: %v", err)
	}
	if _, err := pool.Exec(ctx, `
		INSERT INTO timetable_date_overrides (
			id, school_id, class_id, base_slot_id, override_date, override_type,
			teacher_user_id, period_label, start_time, end_time, subject, room, reason, created_by
		) VALUES ($1, $2, $3, NULL, $4, 'substitute', $5, '第1节', '08:00', '08:45', '数学', '101', '临时代课', $6)
	`, auth.NewID("tdo", 8), schoolA, ownedClasses[0], todayDate, subTeacher.ID, teacher.ID); err != nil {
		t.Fatalf("seed substitute override: %v", err)
	}

	reg := NewDefaultToolRegistry()
	tool := reg.Get("create_class_assignment")
	if tool == nil || tool.Guard == nil {
		t.Fatalf("create_class_assignment tool or Guard not found")
	}

	mkExecCtx := func(u *auth.AuthUser) *ToolExecutionContext {
		return &ToolExecutionContext{
			User:     u,
			Services: &ServiceBundle{Pool: pool},
		}
	}

	t.Run("TeacherMultiClassValidUsesConstantQueries", func(t *testing.T) {
		tracer.Reset(true)
		err := tool.Guard(ctx, map[string]any{
			"classId":        ownedClasses[0],
			"targetClassIds": []any{ownedClasses[0], ownedClasses[1], ownedClasses[2], ownedClasses[3], ownedClasses[4], ownedClasses[2]},
		}, mkExecCtx(teacher))
		queries := tracer.Snapshot()
		tracer.Reset(false)

		if err != nil {
			t.Fatalf("expected valid multi-class Guard to pass, got %v", err)
		}
		// Must be O(1): 1 grades_classes batch + 1 ListTeacherClassRoles batch = 2 queries for 5 classes!
		if len(queries) > 2 {
			t.Fatalf("expected <= 2 SQL queries for 5-class Guard, got %d:\n%s", len(queries), strings.Join(queries, "\n---\n"))
		}
	})

	t.Run("TeacherMixedWithUnownedClassRejected403", func(t *testing.T) {
		err := tool.Guard(ctx, map[string]any{
			"classId":        ownedClasses[0],
			"targetClassIds": []any{ownedClasses[1], unownedClass},
		}, mkExecCtx(teacher))
		status, code, _ := ExtractErrorInfo(err)
		if status != http.StatusForbidden || code != "FORBIDDEN" {
			t.Fatalf("expected 403 FORBIDDEN, got status=%d code=%s err=%v", status, code, err)
		}
	})

	t.Run("SubstituteTeacherRejectedFailClosed403", func(t *testing.T) {
		err := tool.Guard(ctx, map[string]any{
			"classId": ownedClasses[0],
		}, mkExecCtx(subTeacher))
		status, code, _ := ExtractErrorInfo(err)
		if status != http.StatusForbidden || code != "FORBIDDEN" {
			t.Fatalf("expected 403 FORBIDDEN for substitute teacher, got status=%d code=%s err=%v", status, code, err)
		}
	})

	t.Run("CrossSchoolClassRejected403", func(t *testing.T) {
		err := tool.Guard(ctx, map[string]any{
			"classId":        ownedClasses[0],
			"targetClassIds": []any{crossSchoolClass},
		}, mkExecCtx(teacher))
		status, code, _ := ExtractErrorInfo(err)
		if status != http.StatusForbidden || code != "FORBIDDEN" {
			t.Fatalf("expected 403 FORBIDDEN for cross-school class, got status=%d code=%s err=%v", status, code, err)
		}
	})

	t.Run("NonExistentClassRejected404", func(t *testing.T) {
		err := tool.Guard(ctx, map[string]any{
			"classId":        ownedClasses[0],
			"targetClassIds": []any{"cls_does_not_exist"},
		}, mkExecCtx(teacher))
		status, code, _ := ExtractErrorInfo(err)
		if status != http.StatusNotFound || code != "CLASS_NOT_FOUND" {
			t.Fatalf("expected 404 CLASS_NOT_FOUND, got status=%d code=%s err=%v", status, code, err)
		}
	})

	t.Run("AdminMultiClassInSchoolAllowedInSingleQuery", func(t *testing.T) {
		tracer.Reset(true)
		err := tool.Guard(ctx, map[string]any{
			"classId":        ownedClasses[0],
			"targetClassIds": []any{ownedClasses[1], unownedClass},
		}, mkExecCtx(adminUser))
		queries := tracer.Snapshot()
		tracer.Reset(false)

		if err != nil {
			t.Fatalf("expected admin same-school multi-class Guard to pass, got %v", err)
		}
		if len(queries) != 1 {
			t.Fatalf("expected 1 SQL query for admin multi-class Guard, got %d", len(queries))
		}
	})

	t.Run("AdminCrossSchoolRejected403", func(t *testing.T) {
		err := tool.Guard(ctx, map[string]any{
			"classId":        ownedClasses[0],
			"targetClassIds": []any{crossSchoolClass},
		}, mkExecCtx(adminUser))
		status, code, _ := ExtractErrorInfo(err)
		if status != http.StatusForbidden || code != "FORBIDDEN" {
			t.Fatalf("expected 403 FORBIDDEN for admin cross-school class, got status=%d code=%s err=%v", status, code, err)
		}
	})
}
