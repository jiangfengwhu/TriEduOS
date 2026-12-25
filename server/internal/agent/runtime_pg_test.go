package agent

import (
	"context"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
	"github.com/jiangfengwhu/TriEduOS/server/internal/db"
)

func openAgentTestDB(t *testing.T) *pgxpool.Pool {
	t.Helper()
	dsn := strings.TrimSpace(os.Getenv("TEST_DATABASE_URL"))
	if dsn == "" {
		t.Skip("TEST_DATABASE_URL is not set; skipping PostgreSQL 16 agent runtime test")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()

	pool, err := pgxpool.New(ctx, dsn)
	if err != nil {
		t.Fatalf("pgxpool.New failed: %v", err)
	}
	t.Cleanup(pool.Close)

	if _, err := db.RunMigrations(ctx, pool, ""); err != nil {
		t.Fatalf("RunMigrations failed: %v", err)
	}
	return pool
}

func TestRuntimeRepo_BatchTx_Audit_ExpiryCleanup_And_StreamUpdate(t *testing.T) {
	pool := openAgentTestDB(t)
	ctx := context.Background()

	aiReg := ai.NewRegistry(config.AIConfig{DefaultProvider: "mock"}, nil)
	rt := NewRuntimeService(aiReg, NewDefaultToolRegistry(), &ServiceBundle{Pool: pool})
	t.Cleanup(func() {
		shutCtx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		_ = rt.Shutdown(shutCtx)
	})

	// Pick a seeded teacher user from demo migrations so foreign keys (school_id, user_id) are satisfied.
	var user auth.AuthUser
	err := pool.QueryRow(ctx, `
		SELECT id, school_id, role, email FROM users WHERE role = 'teacher' LIMIT 1`,
	).Scan(&user.ID, &user.SchoolID, &user.Role, &user.Email)
	if err != nil {
		t.Fatalf("failed to load seeded teacher user: %v", err)
	}

	// 1. Create a run and verify startRunBatch + commitStepsAndAudit maintain strictly monotonic seq.
	created, err := rt.CreateRun(ctx, &user, CreateRunRequest{
		Message: "查看本周教学安排",
	})
	if err != nil {
		t.Fatalf("CreateRun failed: %v", err)
	}
	runID := created.Run.ID
	if created.LastSeq != 1 {
		t.Fatalf("expected initial lastSeq=1, got %d", created.LastSeq)
	}

	startSteps, err := rt.repo.startRunBatch(ctx, runID, []batchStepSpec{
		{StepType: "status_change", Title: "后台执行中", Payload: map[string]any{"status": "running"}},
		{StepType: "plan", Title: "规划执行步骤", Payload: map[string]any{"role": user.Role}},
	})
	if err != nil {
		t.Fatalf("startRunBatch failed: %v", err)
	}
	if len(startSteps) != 2 || startSteps[0].Seq != 2 || startSteps[1].Seq != 3 {
		t.Fatalf("expected contiguous seqs 2,3 from startRunBatch, got %+v", startSteps)
	}

	auditIn := newRunAuditInput(
		&user, created.Session.ID, runID, "get_timetable", RiskRead,
		"auto_executed", "ok", map[string]any{"scope": "week"},
	).withParamsAfter(map[string]any{"scope": "week"})

	batchSteps, err := rt.repo.commitStepsAndAudit(ctx, runID, &auditIn, []batchStepSpec{
		{StepType: "tool_result", Title: "课表查询成功", Payload: map[string]any{"ok": true}},
		{StepType: "result_card", Title: "本周课表", Payload: map[string]any{"card": map[string]any{"title": "本周课表"}}},
	})
	if err != nil {
		t.Fatalf("commitStepsAndAudit failed: %v", err)
	}
	if len(batchSteps) != 2 || batchSteps[0].Seq != 4 || batchSteps[1].Seq != 5 {
		t.Fatalf("expected contiguous seqs 4,5 from commitStepsAndAudit, got %+v", batchSteps)
	}

	// Verify audit log was committed atomically.
	logs, err := rt.ListAuditLogs(ctx, &user, runID, "", 10)
	if err != nil {
		t.Fatalf("ListAuditLogs failed: %v", err)
	}
	if len(logs) != 1 || logs[0].ToolName != "get_timetable" || logs[0].Decision != "auto_executed" || logs[0].ErrorCode != nil {
		t.Fatalf("unexpected audit log after commitStepsAndAudit: %+v", logs)
	}

	// 2. Verify GetRunStreamUpdate returns incremental steps when afterSeq < lastSeq and empty when afterSeq == lastSeq.
	inc, err := rt.GetRunStreamUpdate(ctx, &user, runID, 3)
	if err != nil {
		t.Fatalf("GetRunStreamUpdate(afterSeq=3) failed: %v", err)
	}
	if len(inc.Steps) != 2 || inc.Steps[0].Seq != 4 || inc.Steps[1].Seq != 5 {
		t.Fatalf("expected 2 incremental steps (4,5), got %+v", inc.Steps)
	}

	emptyInc, err := rt.GetRunStreamUpdate(ctx, &user, runID, 5)
	if err != nil {
		t.Fatalf("GetRunStreamUpdate(afterSeq=5) failed: %v", err)
	}
	if len(emptyInc.Steps) != 0 || emptyInc.LastSeq != 5 {
		t.Fatalf("expected 0 steps when afterSeq==lastSeq, got %d steps, lastSeq=%d", len(emptyInc.Steps), emptyInc.LastSeq)
	}

	// 3. Verify expireSinglePendingActionIfNeeded cleans up ephemeralOpts and transitions awaiting_confirmation -> failed.
	rt.mu.Lock()
	rt.ephemeralOpts[runID] = RunExecutionOptions{APIKey: "sk-expire-cleanup-test"}
	rt.mu.Unlock()

	actionID := "agact_exp_" + ai.RandomHex(4)
	past := time.Now().UTC().Add(-2 * time.Minute)
	if _, err := pool.Exec(ctx, `UPDATE agent_runs SET status = 'awaiting_confirmation' WHERE id = $1`, runID); err != nil {
		t.Fatalf("failed to set run awaiting_confirmation: %v", err)
	}
	if _, err := pool.Exec(ctx, `
		INSERT INTO agent_pending_actions (
			id, run_id, session_id, step_seq, school_id, actor_user_id, actor_role,
			tool_name, tool_call_id, risk_level, title, summary, impact_summary,
			params_snapshot_json, editable_fields_json, idempotency_key, status,
			expires_at, created_at, updated_at
		) VALUES ($1,$2,$3,5,$4,$5,$6,'create_announcement','tc_1','write','t','s','i','{"title":"hi"}','[]',$7,'pending',$8,$8,$8)`,
		actionID, runID, created.Session.ID, user.SchoolID, user.ID, user.Role, "idem_"+ai.RandomHex(6), past,
	); err != nil {
		t.Fatalf("failed to insert expired pending action: %v", err)
	}

	// Trigger expiry via GetRunDetail (also verifies GetRunDetail reloads runRow when an action expires).
	detail, err := rt.GetRunDetail(ctx, &user, runID, 5)
	if err != nil {
		t.Fatalf("GetRunDetail after action expiry failed: %v", err)
	}
	if detail.Run.Status != "failed" {
		t.Fatalf("expected run status=failed after pending action expiry, got %s", detail.Run.Status)
	}
	if len(detail.PendingActions) != 1 || detail.PendingActions[0].Status != "expired" {
		t.Fatalf("expected pending action status=expired, got %+v", detail.PendingActions)
	}

	rt.mu.Lock()
	_, stillPresent := rt.ephemeralOpts[runID]
	rt.mu.Unlock()
	if stillPresent {
		t.Fatal("expected ephemeralOpts to be cleaned up after expireSinglePendingActionIfNeeded")
	}
}
