package agent

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/db"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
)

func TestParentWave122Tools_SchemaRBACAndHitlPolicy(t *testing.T) {
	reg := NewDefaultToolRegistry()

	// 1. Schema validation
	praiseTool := reg.Get("get_child_behavior_praise")
	if praiseTool == nil {
		t.Fatalf("get_child_behavior_praise not registered")
	}
	if res := ValidateJSONSchema(praiseTool.InputSchema, map[string]any{"studentId": "usr_student_01", "limit": 10}); !res.OK {
		t.Fatalf("expected valid praise args, got %+v", res.Errors)
	}
	if res := ValidateJSONSchema(praiseTool.InputSchema, map[string]any{"limit": 100}); res.OK {
		t.Fatalf("expected limit=100 to fail schema validation")
	}

	overrideTool := reg.Get("get_child_timetable_overrides")
	if overrideTool == nil {
		t.Fatalf("get_child_timetable_overrides not registered")
	}
	if res := ValidateJSONSchema(overrideTool.InputSchema, map[string]any{"fromDate": "2026-12-20", "toDate": "2026-12-27"}); !res.OK {
		t.Fatalf("expected valid override date range, got %+v", res.Errors)
	}
	if res := ValidateJSONSchema(overrideTool.InputSchema, map[string]any{"fromDate": "2026/12/20"}); res.OK {
		t.Fatalf("expected invalid date format to fail schema validation")
	}

	ackTool := reg.Get("acknowledge_parent_announcement")
	if ackTool == nil {
		t.Fatalf("acknowledge_parent_announcement not registered")
	}
	if res := ValidateJSONSchema(ackTool.InputSchema, map[string]any{}); res.OK {
		t.Fatalf("expected missing announcementId to fail schema validation")
	}
	if res := ValidateJSONSchema(ackTool.InputSchema, map[string]any{"announcementId": "ann_01"}); !res.OK {
		t.Fatalf("expected valid announcementId to pass, got %+v", res.Errors)
	}

	// 2. RBAC: teacher and student must receive FORBIDDEN when executing any Wave #122 parent tool
	nonParents := []*auth.AuthUser{
		{ID: "t-1", Role: "teacher", SchoolID: "sch-1"},
		{ID: "s-1", Role: "student", SchoolID: "sch-1"},
		{ID: "a-1", Role: "admin", SchoolID: "sch-1"},
	}
	for _, u := range nonParents {
		for _, toolCall := range []struct {
			name string
			args map[string]any
		}{
			{"get_child_behavior_praise", map[string]any{}},
			{"get_child_timetable_overrides", map[string]any{}},
			{"acknowledge_parent_announcement", map[string]any{"announcementId": "ann_01"}},
		} {
			res := reg.Execute(context.Background(), toolCall.name, toolCall.args, ToolExecuteOptions{User: u})
			if res.OK || res.Audit.ErrorCode != "FORBIDDEN" {
				t.Fatalf("role %s calling %s: expected FORBIDDEN, got %+v", u.Role, toolCall.name, res)
			}
		}
	}

	// 3. HITL policy for acknowledge_parent_announcement
	policy := EvaluateHitlPolicy(ackTool, map[string]any{"announcementId": "ann_01"})
	if !policy.RequiresConfirmation || policy.EffectiveRiskLevel != RiskWrite {
		t.Fatalf("expected HITL write confirmation for acknowledge_parent_announcement, got %+v", policy)
	}
	if !strings.Contains(policy.ImpactSummary, "ann_01") {
		t.Fatalf("expected impact summary to mention announcementId, got %q", policy.ImpactSummary)
	}
}

func TestParentWave122Tools_PostgresEndToEndAndIDOR(t *testing.T) {
	testDSN := strings.TrimSpace(os.Getenv("TEST_DATABASE_URL"))
	if testDSN == "" {
		t.Skip("TEST_DATABASE_URL is not set; skipping PostgreSQL Wave #122 agent tools test")
	}

	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()

	adminPool, err := db.OpenPostgres(ctx, db.PoolConfig{URL: testDSN, MaxConns: 2, MinConns: 1})
	if err != nil {
		t.Fatalf("OpenPostgres(admin) failed: %v", err)
	}
	defer adminPool.Close()

	schemaName := fmt.Sprintf("test_w122_%d", time.Now().UTC().UnixNano())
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

	authRepo := repository.NewAuthRepository(pool)
	classRepo := repository.NewClassRepository(pool)
	commRepo := repository.NewCommunicationRepository(pool)
	ttRepo := repository.NewTimetableRepository(pool)
	attRepo := repository.NewAttendanceRepository(pool)
	behaviorRepo := repository.NewBehaviorRepository(pool)

	authSvc := service.NewAuthService(authRepo, nil)
	ttSvc := service.NewTimetableService(ttRepo, classRepo)
	behaviorSvc := service.NewBehaviorService(behaviorRepo, classRepo, attRepo, authRepo)
	commSvc := service.NewCommunicationService(commRepo, classRepo, authRepo)

	bundle := &ServiceBundle{
		Pool:         pool,
		AuthRepo:     authRepo,
		ClassRepo:    classRepo,
		CommRepo:     commRepo,
		AuthSvc:      authSvc,
		TimetableSvc: ttSvc,
		BehaviorSvc:  behaviorSvc,
		CommSvc:      commSvc,
	}

	reg := NewDefaultToolRegistry()
	boundParent := &auth.AuthUser{ID: "usr_parent_01", SchoolID: "sch_triedu_01", Role: "parent", DisplayName: "张伟"}
	unboundParent := &auth.AuthUser{ID: "usr_parent_unlinked", SchoolID: "sch_triedu_01", Role: "parent", DisplayName: "陌生家长"}

	// 1. Execute get_child_behavior_praise for bound parent
	praiseRes := reg.Execute(ctx, "get_child_behavior_praise", map[string]any{
		"studentId": "usr_student_01",
		"limit":     10,
	}, ToolExecuteOptions{User: boundParent, Services: bundle})
	if !praiseRes.OK {
		t.Fatalf("expected get_child_behavior_praise to succeed, got %+v", praiseRes)
	}
	if praiseRes.Card.CardType != "behavior_praise" || len(praiseRes.Card.FollowUpChips) == 0 {
		t.Fatalf("unexpected behavior_praise card: %+v", praiseRes.Card)
	}

	// IDOR: unbound parent calling get_child_behavior_praise for usr_student_01 -> FORBIDDEN
	praiseIDOR := reg.Execute(ctx, "get_child_behavior_praise", map[string]any{
		"studentId": "usr_student_01",
	}, ToolExecuteOptions{User: unboundParent, Services: bundle})
	if praiseIDOR.OK || praiseIDOR.Audit.ErrorCode != "FORBIDDEN" {
		t.Fatalf("expected FORBIDDEN for unbound parent on get_child_behavior_praise, got %+v", praiseIDOR)
	}

	// 2. Execute get_child_timetable_overrides for bound parent
	ovRes := reg.Execute(ctx, "get_child_timetable_overrides", map[string]any{
		"studentId": "usr_student_01",
		"fromDate":  "2026-12-20",
		"toDate":    "2026-12-27",
	}, ToolExecuteOptions{User: boundParent, Services: bundle})
	if !ovRes.OK {
		t.Fatalf("expected get_child_timetable_overrides to succeed, got %+v", ovRes)
	}
	if ovRes.Card.CardType != "timetable_overrides" || len(ovRes.Card.FollowUpChips) == 0 {
		t.Fatalf("unexpected timetable_overrides card: %+v", ovRes.Card)
	}

	// IDOR: unbound parent calling get_child_timetable_overrides for usr_student_01 -> FORBIDDEN
	ovIDOR := reg.Execute(ctx, "get_child_timetable_overrides", map[string]any{
		"studentId": "usr_student_01",
	}, ToolExecuteOptions{User: unboundParent, Services: bundle})
	if ovIDOR.OK || ovIDOR.Audit.ErrorCode != "FORBIDDEN" {
		t.Fatalf("expected FORBIDDEN for unbound parent on get_child_timetable_overrides, got %+v", ovIDOR)
	}

	// 3. Execute acknowledge_parent_announcement for a seeded demo announcement
	var seededAnnID string
	if err := pool.QueryRow(
		ctx,
		`SELECT id FROM announcements WHERE school_id = 'sch_triedu_01' AND (audience IN ('all', 'parents')) LIMIT 1`,
	).Scan(&seededAnnID); err != nil {
		t.Fatalf("failed to find seeded announcement: %v", err)
	}

	ackRes := reg.Execute(ctx, "acknowledge_parent_announcement", map[string]any{
		"announcementId": seededAnnID,
		"studentId":      "usr_student_01",
	}, ToolExecuteOptions{User: boundParent, Services: bundle, Confirmed: true})
	if !ackRes.OK {
		t.Fatalf("expected acknowledge_parent_announcement to succeed, got %+v", ackRes)
	}
	if ackRes.Card.CardType != "announcement_receipt" || len(ackRes.Card.Items) != 1 {
		t.Fatalf("unexpected announcement_receipt card: %+v", ackRes.Card)
	}
	if dataMap, ok := ackRes.Data.(map[string]any); !ok || dataMap["acknowledged"] != true || strings.TrimSpace(fmt.Sprintf("%v", dataMap["acknowledgedAt"])) == "" {
		t.Fatalf("expected acknowledged=true and non-empty acknowledgedAt, got %+v", ackRes.Data)
	}

	// IDOR: unbound parent passing someone else's studentId -> FORBIDDEN
	ackIDOR := reg.Execute(ctx, "acknowledge_parent_announcement", map[string]any{
		"announcementId": seededAnnID,
		"studentId":      "usr_student_01",
	}, ToolExecuteOptions{User: unboundParent, Services: bundle, Confirmed: true})
	if ackIDOR.OK || ackIDOR.Audit.ErrorCode != "FORBIDDEN" {
		t.Fatalf("expected FORBIDDEN for unbound parent on acknowledge_parent_announcement, got %+v", ackIDOR)
	}
}
