package agent

import (
	"context"
	"errors"
	"net/http"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
	"github.com/jiangfengwhu/TriEduOS/server/internal/db"
	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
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

func TestRuntimePG_SecurityHardening_CardPathAContextSanitizePathBFailAndExamLock(t *testing.T) {
	pool := openAgentTestDB(t)
	ctx := context.Background()

	var teacher auth.AuthUser
	if err := pool.QueryRow(ctx, `SELECT id, school_id, role, email FROM users WHERE role = 'teacher' LIMIT 1`).
		Scan(&teacher.ID, &teacher.SchoolID, &teacher.Role, &teacher.Email); err != nil {
		t.Fatalf("failed to load seeded teacher user: %v", err)
	}
	var student auth.AuthUser
	if err := pool.QueryRow(ctx, `SELECT id, school_id, role, email FROM users WHERE role = 'student' LIMIT 1`).
		Scan(&student.ID, &student.SchoolID, &student.Role, &student.Email); err != nil {
		t.Fatalf("failed to load seeded student user: %v", err)
	}

	var capturedCtx *ai.AgentContextPayload
	reg := NewToolRegistry()
	reg.Register(&ToolDefinition{
		Name:         "test_card_write_tool",
		Description:  "test mutating tool for deterministic card Path A",
		Category:     CategoryAssignmentGrading,
		AllowedRoles: []string{"teacher"},
		RiskLevel:    RiskWrite,
		InputSchema:  JSONSchema{Type: "object"},
		Execute: func(_ context.Context, _ map[string]any, _ *ToolExecutionContext) (ToolHandlerResult, error) {
			return ToolHandlerResult{
				CardType: "test_write",
				Title:    "写操作完成",
				Summary:  "已确定性完成写操作。",
			}, nil
		},
	})
	reg.Register(&ToolDefinition{
		Name:         "test_card_read_sanitize_tool",
		Description:  "test read-only tool capturing sanitized AgentContext",
		Category:     CategoryStudentLearning,
		AllowedRoles: []string{"student", "teacher"},
		RiskLevel:    RiskRead,
		InputSchema:  JSONSchema{Type: "object"},
		Execute: func(_ context.Context, _ map[string]any, execCtx *ToolExecutionContext) (ToolHandlerResult, error) {
			capturedCtx = execCtx.AgentContext
			return ToolHandlerResult{
				CardType: "test_read",
				Title:    "查询成功",
				Summary:  "ok",
			}, nil
		},
	})
	reg.Register(&ToolDefinition{
		Name:         "test_card_read_fail_tool",
		Description:  "test read-only tool returning failure",
		Category:     CategoryStudentLearning,
		AllowedRoles: []string{"teacher"},
		RiskLevel:    RiskRead,
		InputSchema:  JSONSchema{Type: "object"},
		Execute: func(_ context.Context, _ map[string]any, _ *ToolExecutionContext) (ToolHandlerResult, error) {
			return ToolHandlerResult{}, apierror.BadRequest("CARD_TOOL_ERR", "模拟工具执行失败")
		},
	})

	aiReg := ai.NewRegistry(config.AIConfig{DefaultProvider: "mock"}, nil)
	rt := NewRuntimeService(aiReg, reg, &ServiceBundle{Pool: pool})
	t.Cleanup(func() {
		shutCtx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		_ = rt.Shutdown(shutCtx)
	})

	// 1. Deterministic card Path A -> ConfirmAction completes directly without LLM resumption (llm_calls_count = 0).
	teacherSess, err := rt.CreateSession(ctx, &teacher, CreateSessionRequest{Title: "card-path-a-test"})
	if err != nil {
		t.Fatalf("CreateSession failed: %v", err)
	}
	invRes, err := rt.InvokeCardTool(ctx, &teacher, teacherSess.ID, InvokeCardToolRequest{
		ToolName: "test_card_write_tool",
		Label:    "执行卡片写操作",
	}, "req_card_a")
	if err != nil {
		t.Fatalf("InvokeCardTool Path A failed: %v", err)
	}
	if invRes.PendingAction == nil {
		t.Fatalf("expected pending action for Path A, got %+v", invRes)
	}
	// 1.1 重复触发同一写卡片动作应幂等复用现有未过期待确认单，且不新增记录。
	invResDup, err := rt.InvokeCardTool(ctx, &teacher, teacherSess.ID, InvokeCardToolRequest{
		ToolName: "test_card_write_tool",
		Label:    "执行卡片写操作",
	}, "req_card_a_dup")
	if err != nil {
		t.Fatalf("InvokeCardTool Path A duplicate failed: %v", err)
	}
	if invResDup.PendingAction == nil || invResDup.PendingAction.ID != invRes.PendingAction.ID || invResDup.Run.ID != invRes.Run.ID {
		t.Fatalf("expected idempotent reuse of pending action %s / run %s, got %+v", invRes.PendingAction.ID, invRes.Run.ID, invResDup)
	}
	var pendingCnt int
	if err := pool.QueryRow(ctx, `SELECT COUNT(*) FROM agent_pending_actions WHERE session_id = $1`, teacherSess.ID).Scan(&pendingCnt); err != nil || pendingCnt != 1 {
		t.Fatalf("expected 1 pending action row in PG, got count=%d err=%v", pendingCnt, err)
	}
	// 1.2 存在 awaiting_confirmation 活跃任务时，调用只读卡片动作返回 409 AGENT_SESSION_BUSY 且不篡改 last_run_id。
	if _, busyErr := rt.InvokeCardTool(ctx, &teacher, teacherSess.ID, InvokeCardToolRequest{
		ToolName: "test_card_read_fail_tool",
	}, "req_card_busy"); busyErr == nil {
		t.Fatalf("expected 409 AGENT_SESSION_BUSY while session has awaiting_confirmation run")
	} else if appErr, ok := errors.AsType[*apierror.AppError](busyErr); !ok || appErr.Status != http.StatusConflict || appErr.Code != "AGENT_SESSION_BUSY" {
		t.Fatalf("expected 409 AGENT_SESSION_BUSY, got %v", busyErr)
	}
	var dbLastRunID string
	if err := pool.QueryRow(ctx, `SELECT COALESCE(last_run_id, '') FROM agent_sessions WHERE id = $1`, teacherSess.ID).Scan(&dbLastRunID); err != nil || dbLastRunID != invRes.Run.ID {
		t.Fatalf("expected last_run_id preserved as %q, got %q (err=%v)", invRes.Run.ID, dbLastRunID, err)
	}
	outcome, err := rt.ConfirmAction(ctx, &teacher, invRes.PendingAction.ID, ConfirmActionRequest{
		IdempotencyKey: invRes.PendingAction.IdempotencyKey,
	})
	if err != nil {
		t.Fatalf("ConfirmAction on Path A failed: %v", err)
	}
	if outcome.ShouldResumeRun {
		t.Fatalf("expected ShouldResumeRun=false for deterministic card Path A")
	}
	if outcome.Run.Status != "completed" {
		t.Fatalf("expected run status=completed after Path A confirm, got %q", outcome.Run.Status)
	}
	if outcome.Run.FinalOutput != "已确定性完成写操作。" {
		t.Fatalf("expected final_output populated, got %q", outcome.Run.FinalOutput)
	}
	if outcome.Run.CompletedAt == nil || outcome.Run.LLMCallsCount != 0 {
		t.Fatalf("expected completed_at non-nil and llm_calls_count=0, got completedAt=%v llmCalls=%d", outcome.Run.CompletedAt, outcome.Run.LLMCallsCount)
	}

	// 2. InvokeCardTool Path B sanitizes spoofed role & unauthorized class/assignment context.
	studentSess, err := rt.CreateSession(ctx, &student, CreateSessionRequest{Title: "card-sanitize-test"})
	if err != nil {
		t.Fatalf("CreateSession for student failed: %v", err)
	}
	_, err = rt.InvokeCardTool(ctx, &student, studentSess.ID, InvokeCardToolRequest{
		ToolName: "test_card_read_sanitize_tool",
		AgentContext: &ai.AgentContextPayload{
			Role:    "teacher",
			ClassID: "cls_unauthorized_999",
		},
	}, "req_card_san")
	if err != nil {
		t.Fatalf("InvokeCardTool sanitize test failed: %v", err)
	}
	if capturedCtx == nil || capturedCtx.Role != "student" {
		t.Fatalf("expected sanitized AgentContext.Role=student, got %+v", capturedCtx)
	}
	if capturedCtx.ClassID != "" {
		t.Fatalf("expected unauthorized ClassID stripped for student, got %q", capturedCtx.ClassID)
	}
	var enrolledClassID string
	if err := pool.QueryRow(ctx, `
		SELECT ce.class_id
		FROM class_enrollments ce
		JOIN grades_classes gc ON gc.id = ce.class_id
		WHERE ce.student_user_id = $1 AND gc.school_id = $2
		LIMIT 1`,
		student.ID, student.SchoolID,
	).Scan(&enrolledClassID); err == nil && enrolledClassID != "" {
		capturedCtx = nil
		_, err = rt.InvokeCardTool(ctx, &student, studentSess.ID, InvokeCardToolRequest{
			ToolName: "test_card_read_sanitize_tool",
			AgentContext: &ai.AgentContextPayload{
				Role:      "student",
				ClassID:   enrolledClassID,
				ClassName: "已加入班级",
			},
		}, "req_card_san_ok")
		if err != nil {
			t.Fatalf("InvokeCardTool enrolled class test failed: %v", err)
		}
		if capturedCtx == nil || capturedCtx.ClassID != enrolledClassID {
			t.Fatalf("expected enrolled ClassID %q preserved for student, got %+v", enrolledClassID, capturedCtx)
		}
	}

	// 3. InvokeCardTool Path B failure persists status='failed', error_code, error_message consistent with HTTP response.
	failRes, err := rt.InvokeCardTool(ctx, &teacher, teacherSess.ID, InvokeCardToolRequest{
		ToolName: "test_card_read_fail_tool",
	}, "req_card_fail")
	if err != nil {
		t.Fatalf("InvokeCardTool Path B fail tool returned unexpected error: %v", err)
	}
	if failRes.Status != "failed" || failRes.Run.Status != "failed" {
		t.Fatalf("expected both response and persisted run status=failed, got resp=%q run=%q", failRes.Status, failRes.Run.Status)
	}
	if failRes.ErrorCode != "CARD_TOOL_ERR" || failRes.Run.ErrorCode == nil || *failRes.Run.ErrorCode != "CARD_TOOL_ERR" {
		t.Fatalf("expected consistent error_code=CARD_TOOL_ERR, got resp=%q run=%v", failRes.ErrorCode, failRes.Run.ErrorCode)
	}
	if failRes.ErrorMessage == "" || failRes.Run.ErrorMessage == nil || *failRes.Run.ErrorMessage != failRes.ErrorMessage {
		t.Fatalf("expected consistent error_message, got resp=%q run=%v", failRes.ErrorMessage, failRes.Run.ErrorMessage)
	}

	// 4. ExecuteRun exam AI lock transitions run to failed with EXAM_IN_PROGRESS_AI_LOCKED and cleans ephemeralOpts.
	stuRun, err := rt.CreateRun(ctx, &student, CreateRunRequest{
		SessionID: studentSess.ID,
		Message:   "考前创建的任务",
	})
	if err != nil {
		t.Fatalf("CreateRun for student before exam failed: %v", err)
	}
	rt.mu.Lock()
	rt.ephemeralOpts[stuRun.Run.ID] = RunExecutionOptions{APIKey: "sk-exam-lock-clean"}
	rt.mu.Unlock()
	rt.examLockChecker = func(_ context.Context, u *auth.AuthUser) error {
		if u != nil && u.Role == "student" {
			return apierror.Forbidden(service.ErrCodeExamInProgressAILocked, "限时测验进行中，AI 助手已锁定。")
		}
		return nil
	}

	execItem, execErr := rt.ExecuteRun(ctx, stuRun.Run.ID, &student, RunExecutionOptions{})
	if apiErr, ok := errors.AsType[*apierror.AppError](execErr); !ok || apiErr.Code != service.ErrCodeExamInProgressAILocked {
		t.Fatalf("expected ExecuteRun to return EXAM_IN_PROGRESS_AI_LOCKED, got %v", execErr)
	}
	if execItem.Status != "failed" || execItem.ErrorCode == nil || *execItem.ErrorCode != service.ErrCodeExamInProgressAILocked {
		t.Fatalf("expected persisted run status=failed error_code=EXAM_IN_PROGRESS_AI_LOCKED, got status=%q errorCode=%v", execItem.Status, execItem.ErrorCode)
	}
	rt.mu.Lock()
	_, optStillThere := rt.ephemeralOpts[stuRun.Run.ID]
	rt.mu.Unlock()
	if optStillThere {
		t.Fatalf("expected ephemeralOpts cleaned after ExecuteRun exam lock failure")
	}
}
