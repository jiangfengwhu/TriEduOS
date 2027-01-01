package repository

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/db"
)

func TestNeedsSubjectBreakdownBackfill(t *testing.T) {
	tests := []struct {
		name     string
		snapshot map[string]any
		want     bool
	}{
		{
			name:     "nil snapshot does not trigger",
			snapshot: nil,
			want:     false,
		},
		{
			name: "zero assignments does not trigger",
			snapshot: map[string]any{
				"totalAssignments": float64(0),
			},
			want: false,
		},
		{
			name: "missing subjectBreakdown with float64 totalAssignments triggers",
			snapshot: map[string]any{
				"totalAssignments": float64(3),
			},
			want: true,
		},
		{
			name: "missing subjectBreakdown with json.Number totalAssignments triggers",
			snapshot: map[string]any{
				"totalAssignments": json.Number("2"),
			},
			want: true,
		},
		{
			name: "empty slice subjectBreakdown with assignments triggers",
			snapshot: map[string]any{
				"totalAssignments": 3,
				"subjectBreakdown": []any{},
			},
			want: true,
		},
		{
			name: "empty typed slice subjectBreakdown with assignments triggers",
			snapshot: map[string]any{
				"totalAssignments": 3,
				"subjectBreakdown": []ai.ParentWeeklySubjectMetric{},
			},
			want: true,
		},
		{
			name: "existing non-empty subjectBreakdown skips backfill",
			snapshot: map[string]any{
				"totalAssignments": float64(3),
				"subjectBreakdown": []any{
					map[string]any{"subjectZh": "数学", "totalAssignments": 1, "completedAssignments": 1},
				},
			},
			want: false,
		},
		{
			name: "existing typed non-empty subjectBreakdown skips backfill",
			snapshot: map[string]any{
				"totalAssignments": 3,
				"subjectBreakdown": []ai.ParentWeeklySubjectMetric{
					{SubjectZh: "数学", TotalAssignments: 1, CompletedAssignments: 1},
				},
			},
			want: false,
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			if got := NeedsSubjectBreakdownBackfill(tc.snapshot); got != tc.want {
				t.Fatalf("NeedsSubjectBreakdownBackfill(%+v) = %v, want %v", tc.snapshot, got, tc.want)
			}
		})
	}
}

func TestNormalizeWeeklyDateOnly(t *testing.T) {
	if got := normalizeWeeklyDateOnly("2026-12-17T00:00:00Z"); got != "2026-12-17" {
		t.Fatalf("got %q, want 2026-12-17", got)
	}
	if got := normalizeWeeklyDateOnly(" 2026-12-23 "); got != "2026-12-23" {
		t.Fatalf("got %q, want 2026-12-23", got)
	}
	if got := normalizeWeeklyDateOnly(""); got != "" {
		t.Fatalf("got %q, want empty", got)
	}
}

func TestWeeklyReportSubjectBreakdownBackfillAndSeed_Postgres(t *testing.T) {
	testDSN := strings.TrimSpace(os.Getenv("TEST_DATABASE_URL"))
	if testDSN == "" {
		t.Skip("TEST_DATABASE_URL not set; skipping Postgres weekly report backfill test")
	}

	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()

	adminPool, err := db.OpenPostgres(ctx, db.PoolConfig{URL: testDSN, MaxConns: 2, MinConns: 1})
	if err != nil {
		t.Fatalf("OpenPostgres(admin) failed: %v", err)
	}
	defer adminPool.Close()

	schemaName := fmt.Sprintf("test_pwr_bf_%d", time.Now().UTC().UnixNano())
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

	repo := NewCommunicationRepository(pool)

	// 1. Seeded report pwr_demo_01 already has canonical title and subjectBreakdown
	seedRep, err := repo.GetWeeklyReport(ctx, "usr_parent_01", "usr_student_01", "pwr_demo_01")
	if err != nil {
		t.Fatalf("GetWeeklyReport(pwr_demo_01) failed: %v", err)
	}
	if seedRep.Title != "张宇涵 本周学情周报 · 2026-12-17 ~ 2026-12-23" {
		t.Fatalf("unexpected seeded title: %q", seedRep.Title)
	}
	if NeedsSubjectBreakdownBackfill(seedRep.MetricsSnapshot) {
		t.Fatalf("expected seeded pwr_demo_01 to already contain subjectBreakdown")
	}

	// 2. Legacy historical report missing subjectBreakdown with totalAssignments > 0 gets backfilled on demand
	_, err = pool.Exec(ctx, `
		INSERT INTO parent_weekly_reports (
			id, school_id, student_user_id, parent_user_id, locale, week_start, week_end,
			title, summary, highlights_json, weak_points_json, study_habits_json,
			parent_tips_json, metrics_snapshot_json, used_fallback, created_at
		) VALUES (
			'pwr_legacy_missing_sb', 'sch_triedu_01', 'usr_student_01', 'usr_parent_01', 'zh-CN',
			'2026-12-17', '2026-12-28',
			'张宇涵 历史学情周报（12/17 - 12/28）', '历史快照测试', '[]', '[]', '[]', '[]',
			'{"attendanceRate":67,"presentCount":2,"lateCount":1,"absentCount":0,"excusedCount":0,"completedAssignments":2,"totalAssignments":3,"gradedAssignments":1,"totalMistakes":2,"masteredMistakes":0,"reviewingMistakes":1,"unmasteredMistakes":1}',
			0, '2026-12-22T08:00:00Z'
		)`)
	if err != nil {
		t.Fatalf("insert legacy report failed: %v", err)
	}

	legacyRep, err := repo.GetWeeklyReport(ctx, "usr_parent_01", "usr_student_01", "pwr_legacy_missing_sb")
	if err != nil {
		t.Fatalf("GetWeeklyReport(legacy) failed: %v", err)
	}
	if !NeedsSubjectBreakdownBackfill(legacyRep.MetricsSnapshot) {
		t.Fatalf("expected legacy report to require subjectBreakdown backfill")
	}
	repo.BackfillWeeklyReportSubjectBreakdown(ctx, legacyRep)
	if NeedsSubjectBreakdownBackfill(legacyRep.MetricsSnapshot) {
		t.Fatalf("expected legacy report subjectBreakdown to be backfilled")
	}
	subjects, ok := legacyRep.MetricsSnapshot["subjectBreakdown"].([]ai.ParentWeeklySubjectMetric)
	if !ok || len(subjects) == 0 {
		t.Fatalf("expected non-empty backfilled subjectBreakdown, got %T %+v", legacyRep.MetricsSnapshot["subjectBreakdown"], legacyRep.MetricsSnapshot["subjectBreakdown"])
	}
}
