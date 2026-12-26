package agent

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
)

func TestComputeScheduledRunTimeout(t *testing.T) {
	now := time.Date(2026, 6, 1, 10, 0, 0, 0, time.UTC)
	defaultFallback := time.Duration(DefaultRunTimeoutSeconds)*time.Second + runContextTimeoutBuffer

	t.Run("custom timeout exceeding 210s is preserved with 30s buffer", func(t *testing.T) {
		timeoutAt := now.Add(450 * time.Second)
		got := computeScheduledRunTimeout(timeoutAt, now)
		want := 450*time.Second + runContextTimeoutBuffer
		if got != want {
			t.Fatalf("expected %v, got %v", want, got)
		}
		if got <= defaultFallback {
			t.Fatalf("expected custom timeout %v to exceed default fallback %v", got, defaultFallback)
		}
	})

	t.Run("zero timeout_at falls back to DefaultRunTimeoutSeconds+30s", func(t *testing.T) {
		got := computeScheduledRunTimeout(time.Time{}, now)
		if got != defaultFallback {
			t.Fatalf("expected fallback %v, got %v", defaultFallback, got)
		}
	})

	t.Run("already expired while queued returns positive floor", func(t *testing.T) {
		timeoutAt := now.Add(-15 * time.Second)
		got := computeScheduledRunTimeout(timeoutAt, now)
		if got != minScheduledRunTimeout {
			t.Fatalf("expected minScheduledRunTimeout (%v), got %v", minScheduledRunTimeout, got)
		}
		if got <= 0 {
			t.Fatalf("expected strictly positive timeout, got %v", got)
		}
	})

	t.Run("exactly at timeout_at returns positive floor", func(t *testing.T) {
		got := computeScheduledRunTimeout(now, now)
		if got != minScheduledRunTimeout {
			t.Fatalf("expected minScheduledRunTimeout (%v), got %v", minScheduledRunTimeout, got)
		}
	})
}

func TestScheduleRunWithSlot_AlignsRunCtxWithTimeoutAt(t *testing.T) {
	user := &auth.AuthUser{
		ID:       "usr_teacher_timeout",
		Role:     "teacher",
		SchoolID: "sch_alpha",
	}

	runCase := func(
		t *testing.T,
		loader func(ctx context.Context, runID string) (time.Time, error),
		minExpected time.Duration,
		maxExpected time.Duration,
	) {
		t.Helper()
		rt := NewRuntimeService(nil, nil, nil)
		t.Cleanup(func() { _ = rt.Shutdown(context.Background()) })

		deadlineCh := make(chan time.Duration, 1)
		rt.runTimeoutLoader = loader
		rt.executeRunHook = func(ctx context.Context, runID string, _ *auth.AuthUser, _ RunExecutionOptions) (RunItem, error) {
			dl, ok := ctx.Deadline()
			if !ok {
				t.Errorf("expected runCtx to have a deadline")
				deadlineCh <- -1
				return RunItem{}, nil
			}
			deadlineCh <- time.Until(dl)
			return RunItem{}, nil
		}

		rt.ScheduleRunWithSlot("agrun_timeout_case", user, RunExecutionOptions{RequestID: "req_timeout"}, nil)

		select {
		case rem := <-deadlineCh:
			if rem < minExpected || rem > maxExpected {
				t.Fatalf("expected runCtx remaining timeout in [%v, %v], got %v", minExpected, maxExpected, rem)
			}
		case <-time.After(2 * time.Second):
			t.Fatal("timed out waiting for ScheduleRunWithSlot to invoke executeRunHook")
		}
	}

	t.Run("custom timeout_at > 210s is not cancelled early", func(t *testing.T) {
		runCase(t, func(ctx context.Context, _ string) (time.Time, error) {
			if _, ok := ctx.Deadline(); !ok {
				t.Errorf("expected short lookup timeout context to have a deadline")
			}
			return time.Now().UTC().Add(480 * time.Second), nil
		}, 500*time.Second, 515*time.Second)
	})

	t.Run("queued past timeout_at uses positive floor instead of non-positive duration", func(t *testing.T) {
		runCase(t, func(_ context.Context, _ string) (time.Time, error) {
			return time.Now().UTC().Add(-45 * time.Second), nil
		}, 500*time.Millisecond, minScheduledRunTimeout+500*time.Millisecond)
	})

	t.Run("lookup error falls back to DefaultRunTimeoutSeconds+30s", func(t *testing.T) {
		runCase(t, func(_ context.Context, _ string) (time.Time, error) {
			return time.Time{}, errors.New("temporary db error")
		}, 205*time.Second, 215*time.Second)
	})

	t.Run("zero timeout_at falls back to DefaultRunTimeoutSeconds+30s", func(t *testing.T) {
		runCase(t, func(_ context.Context, _ string) (time.Time, error) {
			return time.Time{}, nil
		}, 205*time.Second, 215*time.Second)
	})

	t.Run("nil repo falls back to DefaultRunTimeoutSeconds+30s", func(t *testing.T) {
		runCase(t, nil, 205*time.Second, 215*time.Second)
	})
}

func TestClassifyRunExecutionError(t *testing.T) {
	now := time.Date(2026, 6, 1, 10, 0, 0, 0, time.UTC)
	future := now.Add(60 * time.Second)
	past := now.Add(-1 * time.Second)

	cases := []struct {
		name       string
		ctxErr     error
		chatErr    error
		timeoutAt  time.Time
		wantStatus string
		wantCode   string
	}{
		{
			name:       "ctx deadline exceeded",
			ctxErr:     context.DeadlineExceeded,
			chatErr:    errors.New("stream closed"),
			timeoutAt:  future,
			wantStatus: "timed_out",
			wantCode:   "RUN_TIMEOUT",
		},
		{
			name:       "wrapped chatErr deadline exceeded",
			ctxErr:     nil,
			chatErr:    fmt.Errorf("upstream provider timeout: %w", context.DeadlineExceeded),
			timeoutAt:  future,
			wantStatus: "timed_out",
			wantCode:   "RUN_TIMEOUT",
		},
		{
			name:       "wall clock passed initialRow.TimeoutAt",
			ctxErr:     nil,
			chatErr:    errors.New("unexpected EOF"),
			timeoutAt:  past,
			wantStatus: "timed_out",
			wantCode:   "RUN_TIMEOUT",
		},
		{
			name:       "ordinary upstream error before timeout",
			ctxErr:     nil,
			chatErr:    errors.New("provider 502 bad gateway"),
			timeoutAt:  future,
			wantStatus: "failed",
			wantCode:   "RUN_EXECUTION_FAILED",
		},
		{
			name:       "context canceled before timeout stays failed",
			ctxErr:     context.Canceled,
			chatErr:    context.Canceled,
			timeoutAt:  future,
			wantStatus: "failed",
			wantCode:   "RUN_EXECUTION_FAILED",
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			gotStatus, gotCode := classifyRunExecutionError(tc.ctxErr, tc.chatErr, tc.timeoutAt, now)
			if gotStatus != tc.wantStatus || gotCode != tc.wantCode {
				t.Fatalf("got (%q, %q), want (%q, %q)", gotStatus, gotCode, tc.wantStatus, tc.wantCode)
			}
		})
	}
}

func TestExtractAssistantDeltaText_And_ResolvePartialFinalOutput(t *testing.T) {
	t.Run("concatenates deltas in order and trims outer whitespace", func(t *testing.T) {
		payloads := []string{
			`{"delta":"  第一段内容，","provider":"openai"}`,
			`{"delta":"第二段内容 ","provider":"openai"}`,
			`{"delta":"第三段未完...  \n","provider":"openai"}`,
			`{"notDelta":"ignored"}`,
			`invalid json`,
		}
		got := extractAssistantDeltaText(payloads)
		want := "第一段内容，第二段内容 第三段未完..."
		if got != want {
			t.Fatalf("got %q, want %q", got, want)
		}

		finalOut, partialSaved := resolvePartialFinalOutput("", got)
		if finalOut != want || !partialSaved {
			t.Fatalf("got (%q, %v), want (%q, true)", finalOut, partialSaved, want)
		}
	})

	t.Run("no deltas keeps final_output empty and partialSaved false", func(t *testing.T) {
		got := extractAssistantDeltaText(nil)
		if got != "" {
			t.Fatalf("expected empty delta text, got %q", got)
		}
		finalOut, partialSaved := resolvePartialFinalOutput("", got)
		if finalOut != "" || partialSaved {
			t.Fatalf("got (%q, %v), want (\"\", false)", finalOut, partialSaved)
		}
	})

	t.Run("whitespace-only deltas keep final_output empty and partialSaved false", func(t *testing.T) {
		payloads := []string{
			`{"delta":"   "}`,
			`{"delta":"\n\t  "}`,
		}
		got := extractAssistantDeltaText(payloads)
		if got != "" {
			t.Fatalf("expected empty delta text for whitespace-only deltas, got %q", got)
		}
		finalOut, partialSaved := resolvePartialFinalOutput("", got)
		if finalOut != "" || partialSaved {
			t.Fatalf("got (%q, %v), want (\"\", false)", finalOut, partialSaved)
		}
	})

	t.Run("does not overwrite existing non-empty final_output", func(t *testing.T) {
		finalOut, partialSaved := resolvePartialFinalOutput("已有完整正文", "新的增量片段")
		if finalOut != "已有完整正文" || partialSaved {
			t.Fatalf("got (%q, %v), want (\"已有完整正文\", false)", finalOut, partialSaved)
		}
	})
}

func TestRuntimePG_TimeoutAlignment_And_PartialOutputBackfill(t *testing.T) {
	pool := openAgentTestDB(t)
	ctx := context.Background()

	aiReg := ai.NewRegistry(config.AIConfig{DefaultProvider: "mock"}, nil)
	rt := NewRuntimeService(aiReg, NewDefaultToolRegistry(), &ServiceBundle{Pool: pool})
	t.Cleanup(func() {
		shutCtx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		_ = rt.Shutdown(shutCtx)
	})

	var user auth.AuthUser
	err := pool.QueryRow(ctx, `
		SELECT id, school_id, role, email FROM users WHERE role = 'teacher' LIMIT 1`,
	).Scan(&user.ID, &user.SchoolID, &user.Role, &user.Email)
	if err != nil {
		t.Fatalf("failed to load seeded teacher user: %v", err)
	}

	assertLastErrorStepPartialSaved := func(t *testing.T, runID string, wantCode string, wantPartial bool) {
		t.Helper()
		var payloadJSON string
		err := pool.QueryRow(ctx, `
			SELECT payload_json FROM agent_run_steps
			WHERE run_id = $1 AND step_type = 'error'
			ORDER BY seq DESC LIMIT 1`, runID,
		).Scan(&payloadJSON)
		if err != nil {
			t.Fatalf("failed to load error step for run %s: %v", runID, err)
		}
		payload := safeJSONUnmarshal(payloadJSON, map[string]any{})
		if gotCode, _ := payload["code"].(string); gotCode != wantCode {
			t.Fatalf("expected error step code=%q, got %q (payload=%s)", wantCode, gotCode, payloadJSON)
		}
		gotPartial, ok := payload["partialSaved"].(bool)
		if !ok || gotPartial != wantPartial {
			t.Fatalf("expected error step partialSaved=%v, got %v (present=%v, payload=%s)", wantPartial, gotPartial, ok, payloadJSON)
		}
	}

	t.Run("markRunFailed backfills ordered assistant_delta and sets partialSaved=true", func(t *testing.T) {
		created, err := rt.CreateRun(ctx, &user, CreateRunRequest{
			Message:        "生成详细教案",
			TimeoutSeconds: 450,
		})
		if err != nil {
			t.Fatalf("CreateRun failed: %v", err)
		}
		runID := created.Run.ID

		// Verify resolveScheduledRunTimeout aligns with >210s timeout_at in PostgreSQL.
		resolved := rt.resolveScheduledRunTimeout(ctx, runID)
		if resolved < 460*time.Second {
			t.Fatalf("expected resolved timeout >= 460s for 450s timeout_at + 30s buffer, got %v", resolved)
		}

		if _, err := rt.repo.appendStep(ctx, runID, "assistant_delta", "流式回复片段", map[string]any{"delta": "  教学目标："}); err != nil {
			t.Fatalf("appendStep delta 1 failed: %v", err)
		}
		if _, err := rt.repo.appendStep(ctx, runID, "assistant_delta", "流式回复片段", map[string]any{"delta": "掌握二次函数性质。  "}); err != nil {
			t.Fatalf("appendStep delta 2 failed: %v", err)
		}

		if ok := rt.markRunFailed(ctx, runID, &user, nil, "RUN_EXECUTION_FAILED", "upstream interrupted"); !ok {
			t.Fatalf("expected markRunFailed to succeed")
		}

		row, err := rt.repo.getRunByID(ctx, runID)
		if err != nil || row == nil {
			t.Fatalf("getRunByID failed: %v", err)
		}
		if row.Status != "failed" || row.ErrorCode == nil || *row.ErrorCode != "RUN_EXECUTION_FAILED" {
			t.Fatalf("unexpected run terminal state: status=%q errCode=%v", row.Status, row.ErrorCode)
		}
		if row.FinalOutput != "教学目标：掌握二次函数性质。" {
			t.Fatalf("expected backfilled final_output, got %q", row.FinalOutput)
		}
		assertLastErrorStepPartialSaved(t, runID, "RUN_EXECUTION_FAILED", true)
	})

	t.Run("markRunTerminalError timed_out sets RUN_TIMEOUT and backfills partial output", func(t *testing.T) {
		created, err := rt.CreateRun(ctx, &user, CreateRunRequest{Message: "长耗时教学分析"})
		if err != nil {
			t.Fatalf("CreateRun failed: %v", err)
		}
		runID := created.Run.ID
		if _, err := rt.repo.appendStep(ctx, runID, "assistant_delta", "流式回复片段", map[string]any{"delta": "已完成前半部分分析"}); err != nil {
			t.Fatalf("appendStep delta failed: %v", err)
		}

		if ok := rt.markRunTerminalError(ctx, runID, &user, nil, "timed_out", "RUN_TIMEOUT", "context deadline exceeded"); !ok {
			t.Fatalf("expected markRunTerminalError(timed_out) to succeed")
		}

		row, err := rt.repo.getRunByID(ctx, runID)
		if err != nil || row == nil {
			t.Fatalf("getRunByID failed: %v", err)
		}
		if row.Status != "timed_out" || row.ErrorCode == nil || *row.ErrorCode != "RUN_TIMEOUT" {
			t.Fatalf("unexpected run terminal state: status=%q errCode=%v", row.Status, row.ErrorCode)
		}
		if row.FinalOutput != "已完成前半部分分析" {
			t.Fatalf("expected backfilled final_output, got %q", row.FinalOutput)
		}
		assertLastErrorStepPartialSaved(t, runID, "RUN_TIMEOUT", true)
	})

	t.Run("reconcileRunTimeout backfills partial output and handles whitespace-only deltas", func(t *testing.T) {
		// Case A: non-empty delta
		createdA, err := rt.CreateRun(ctx, &user, CreateRunRequest{Message: "超时回收回填测试A"})
		if err != nil {
			t.Fatalf("CreateRun A failed: %v", err)
		}
		runA := createdA.Run.ID
		if _, err := rt.repo.appendStep(ctx, runA, "assistant_delta", "流式回复片段", map[string]any{"delta": "半截回复A"}); err != nil {
			t.Fatalf("appendStep A failed: %v", err)
		}
		if _, err := pool.Exec(ctx, `UPDATE agent_runs SET timeout_at = $1 WHERE id = $2`, time.Now().UTC().Add(-10*time.Second), runA); err != nil {
			t.Fatalf("update timeout_at A failed: %v", err)
		}
		rowA, err := rt.repo.getRunByID(ctx, runA)
		if err != nil || rowA == nil {
			t.Fatalf("getRunByID A failed: %v", err)
		}
		reconciledA := rt.reconcileRunTimeout(ctx, *rowA)
		if reconciledA.Status != "timed_out" || reconciledA.FinalOutput != "半截回复A" {
			t.Fatalf("unexpected reconciled A: status=%q finalOutput=%q", reconciledA.Status, reconciledA.FinalOutput)
		}
		assertLastErrorStepPartialSaved(t, runA, "RUN_TIMEOUT", true)

		// Case B: whitespace-only delta -> final_output stays empty, partialSaved=false
		createdB, err := rt.CreateRun(ctx, &user, CreateRunRequest{Message: "超时回收空白测试B"})
		if err != nil {
			t.Fatalf("CreateRun B failed: %v", err)
		}
		runB := createdB.Run.ID
		if _, err := rt.repo.appendStep(ctx, runB, "assistant_delta", "流式回复片段", map[string]any{"delta": "  \n\t "}); err != nil {
			t.Fatalf("appendStep B failed: %v", err)
		}
		if _, err := pool.Exec(ctx, `UPDATE agent_runs SET timeout_at = $1 WHERE id = $2`, time.Now().UTC().Add(-10*time.Second), runB); err != nil {
			t.Fatalf("update timeout_at B failed: %v", err)
		}
		// ExecuteRun should immediately reconcile already-expired run as timed_out without invoking LLM.
		execItem, execErr := rt.ExecuteRun(ctx, runB, &user, RunExecutionOptions{})
		if execErr != nil {
			t.Fatalf("ExecuteRun on expired run returned error: %v", execErr)
		}
		if execItem.Status != "timed_out" || execItem.ErrorCode == nil || *execItem.ErrorCode != "RUN_TIMEOUT" {
			t.Fatalf("expected ExecuteRun to immediately time out expired run, got status=%q errCode=%v", execItem.Status, execItem.ErrorCode)
		}
		if execItem.FinalOutput != "" {
			t.Fatalf("expected empty final_output for whitespace-only deltas, got %q", execItem.FinalOutput)
		}
		assertLastErrorStepPartialSaved(t, runB, "RUN_TIMEOUT", false)
	})

	t.Run("existing final_output is never overwritten and failRunAfterPanic backfills via background tx", func(t *testing.T) {
		// Existing final_output preserved
		createdKeep, err := rt.CreateRun(ctx, &user, CreateRunRequest{Message: "保留已有正文"})
		if err != nil {
			t.Fatalf("CreateRun keep failed: %v", err)
		}
		runKeep := createdKeep.Run.ID
		if _, err := pool.Exec(ctx, `UPDATE agent_runs SET final_output = $1 WHERE id = $2`, "已存在的最终回复", runKeep); err != nil {
			t.Fatalf("preset final_output failed: %v", err)
		}
		if _, err := rt.repo.appendStep(ctx, runKeep, "assistant_delta", "流式回复片段", map[string]any{"delta": "不应覆盖的增量"}); err != nil {
			t.Fatalf("appendStep keep failed: %v", err)
		}
		if ok := rt.markRunFailed(ctx, runKeep, &user, nil, "RUN_EXECUTION_FAILED", "err"); !ok {
			t.Fatalf("expected markRunFailed to succeed")
		}
		rowKeep, err := rt.repo.getRunByID(ctx, runKeep)
		if err != nil || rowKeep == nil {
			t.Fatalf("getRunByID keep failed: %v", err)
		}
		if rowKeep.FinalOutput != "已存在的最终回复" {
			t.Fatalf("existing final_output was overwritten: got %q", rowKeep.FinalOutput)
		}
		assertLastErrorStepPartialSaved(t, runKeep, "RUN_EXECUTION_FAILED", false)

		// failRunAfterPanic backfills partial output independently of caller ctx
		createdPanic, err := rt.CreateRun(ctx, &user, CreateRunRequest{Message: "panic回填测试"})
		if err != nil {
			t.Fatalf("CreateRun panic failed: %v", err)
		}
		runPanic := createdPanic.Run.ID
		if _, err := rt.repo.appendStep(ctx, runPanic, "assistant_delta", "流式回复片段", map[string]any{"delta": "panic前已输出内容"}); err != nil {
			t.Fatalf("appendStep panic failed: %v", err)
		}
		rt.failRunAfterPanic(runPanic, &user, "后台任务发生内部异常：simulated panic")
		rowPanic, err := rt.repo.getRunByID(ctx, runPanic)
		if err != nil || rowPanic == nil {
			t.Fatalf("getRunByID panic failed: %v", err)
		}
		if rowPanic.Status != "failed" || rowPanic.FinalOutput != "panic前已输出内容" {
			t.Fatalf("unexpected panic row: status=%q finalOutput=%q", rowPanic.Status, rowPanic.FinalOutput)
		}
		assertLastErrorStepPartialSaved(t, runPanic, "INTERNAL_PANIC", true)
	})

	t.Run("commitCompletedRun persists final_output, completed status, notification and notifies subscribers even when parent ctx is cancelled", func(t *testing.T) {
		created, err := rt.CreateRun(ctx, &user, CreateRunRequest{Message: "临近超时完成落库测试"})
		if err != nil {
			t.Fatalf("CreateRun failed: %v", err)
		}
		runID := created.Run.ID
		subCh, unsub := rt.SubscribeRun(runID)
		defer unsub()

		cancelledCtx, cancel := context.WithCancel(context.Background())
		cancel()

		completedNow := time.Now().UTC()
		committed, commitErr := rt.commitCompletedRun(
			cancelledCtx,
			rt.repo,
			runID,
			&user,
			nil,
			RunExecutionOptions{RequestID: "req_commit_cancelled_parent"},
			ai.ChatResponse{
				Reply:        "最终完整回复内容",
				Provider:     ai.ProviderMock,
				Model:        "mock-model",
				FinishReason: "stop",
			},
			"最终完整回复内容",
			"stop",
			[]byte(`[{"role":"assistant","content":"最终完整回复内容"}]`),
			[]byte(`[]`),
			"最终完整回复内容",
			completedNow.Add(-2*time.Second),
			completedNow,
		)
		if commitErr != nil {
			t.Fatalf("expected commitCompletedRun to succeed under cancelled parent ctx, got error: %v", commitErr)
		}
		if !committed {
			t.Fatalf("expected committed=true")
		}
		rt.notifyRun(runID)

		select {
		case <-subCh:
		case <-time.After(1 * time.Second):
			t.Fatalf("expected subscriber to be notified after commit")
		}

		row, err := rt.repo.getRunByID(ctx, runID)
		if err != nil || row == nil {
			t.Fatalf("getRunByID failed: %v", err)
		}
		if row.Status != "completed" {
			t.Fatalf("expected status=completed, got %q", row.Status)
		}
		if row.FinalOutput != "最终完整回复内容" {
			t.Fatalf("expected final_output persisted, got %q", row.FinalOutput)
		}

		var notifCount int
		if err := pool.QueryRow(ctx, `SELECT COUNT(*) FROM notifications WHERE target_entity_id = $1`, runID).Scan(&notifCount); err != nil {
			t.Fatalf("query notifications failed: %v", err)
		}
		if notifCount == 0 {
			t.Fatalf("expected at least 1 notification row for completed run %s", runID)
		}
	})
}

type fakeScanRow struct {
	status string
	seq    int
	err    error
}

func (r fakeScanRow) Scan(dest ...any) error {
	if r.err != nil {
		return r.err
	}
	if len(dest) == 2 {
		if sPtr, ok := dest[0].(*string); ok {
			*sPtr = r.status
		}
		if iPtr, ok := dest[1].(*int); ok {
			*iPtr = r.seq
		}
	}
	return nil
}

type recordingCommitTx struct {
	fakeAgentTx
	status            string
	seq               int
	sawCancelledCtx   bool
	execCalls         int
	queryRowCalls     int
	lastBeginHasLimit bool
}

func (t *recordingCommitTx) QueryRow(ctx context.Context, sql string, args ...any) pgx.Row {
	t.queryRowCalls++
	if ctx.Err() != nil {
		t.sawCancelledCtx = true
	}
	return fakeScanRow{status: t.status, seq: t.seq}
}

func (t *recordingCommitTx) Exec(ctx context.Context, sql string, arguments ...any) (pgconn.CommandTag, error) {
	t.execCalls++
	if ctx.Err() != nil {
		t.sawCancelledCtx = true
	}
	return pgconn.CommandTag{}, nil
}

type recordingCommitBeginner struct {
	tx          *recordingCommitTx
	beginErr    error
	beginCtxErr error
	beginCalls  int
}

func (b *recordingCommitBeginner) Begin(ctx context.Context) (pgx.Tx, error) {
	b.beginCalls++
	b.beginCtxErr = ctx.Err()
	if b.beginErr != nil {
		return nil, b.beginErr
	}
	if _, ok := ctx.Deadline(); ok {
		b.tx.lastBeginHasLimit = true
	}
	return b.tx, nil
}

func TestCommitCompletedRun_IndependentCommitCtxAndErrorRecording(t *testing.T) {
	user := &auth.AuthUser{
		ID:       "usr_teacher_commit",
		Role:     "teacher",
		SchoolID: "sch_alpha",
	}
	chatResp := ai.ChatResponse{
		Reply:        "最终回复",
		Provider:     ai.ProviderOpenAI,
		Model:        "gpt-4o-mini",
		FinishReason: "stop",
	}

	t.Run("uses independent non-cancelled commitCtx with timeout when parent ctx is cancelled", func(t *testing.T) {
		rt := NewRuntimeService(nil, nil, nil)
		t.Cleanup(func() { _ = rt.Shutdown(context.Background()) })

		tx := &recordingCommitTx{status: "running", seq: 3}
		beginner := &recordingCommitBeginner{tx: tx}
		rt.completionTxBeginner = beginner

		spy := &spyErrorRecorder{}
		rt.SetErrorRecorder(spy)

		parentCtx, cancel := context.WithCancel(context.Background())
		cancel()

		committed, err := rt.commitCompletedRun(
			parentCtx,
			&runtimeRepo{},
			"agrun_commit_ok",
			user,
			nil,
			RunExecutionOptions{RequestID: "req_commit_ok"},
			chatResp,
			"最终回复",
			"stop",
			[]byte(`[]`),
			[]byte(`[]`),
			"最终回复",
			time.Now().UTC().Add(-time.Second),
			time.Now().UTC(),
		)
		if err != nil {
			t.Fatalf("expected nil error, got %v", err)
		}
		if !committed {
			t.Fatalf("expected committed=true")
		}
		if beginner.beginCalls != 1 || beginner.beginCtxErr != nil {
			t.Fatalf("expected Begin to receive non-cancelled commitCtx, calls=%d err=%v", beginner.beginCalls, beginner.beginCtxErr)
		}
		if !tx.lastBeginHasLimit {
			t.Fatalf("expected commitCtx to carry a timeout deadline")
		}
		if tx.sawCancelledCtx {
			t.Fatalf("tx queries/execs unexpectedly saw a cancelled ctx")
		}
		if tx.commitCalls != 1 {
			t.Fatalf("expected 1 Commit call, got %d", tx.commitCalls)
		}
		if len(spy.snapshot()) != 0 {
			t.Fatalf("expected 0 error records on success, got %d", len(spy.snapshot()))
		}
	})

	t.Run("records structured error and returns error when Begin fails", func(t *testing.T) {
		rt := NewRuntimeService(nil, nil, nil)
		t.Cleanup(func() { _ = rt.Shutdown(context.Background()) })

		beginErr := errors.New("pg pool saturated")
		rt.completionTxBeginner = &recordingCommitBeginner{beginErr: beginErr}

		spy := &spyErrorRecorder{}
		rt.SetErrorRecorder(spy)

		committed, err := rt.commitCompletedRun(
			context.Background(),
			&runtimeRepo{},
			"agrun_begin_fail",
			user,
			nil,
			RunExecutionOptions{RequestID: "req_begin_fail"},
			chatResp,
			"最终回复",
			"stop",
			[]byte(`[]`),
			[]byte(`[]`),
			"最终回复",
			time.Now().UTC().Add(-time.Second),
			time.Now().UTC(),
		)
		if committed {
			t.Fatalf("expected committed=false when Begin fails")
		}
		if !errors.Is(err, beginErr) {
			t.Fatalf("expected returned error to wrap beginErr, got %v", err)
		}
		recs := spy.snapshot()
		if len(recs) != 1 {
			t.Fatalf("expected 1 recorded error, got %d", len(recs))
		}
		if recs[0].ErrorType != "AgentRunCommitFailed" || !strings.Contains(recs[0].Message, "pg pool saturated") {
			t.Fatalf("unexpected error record: %+v", recs[0])
		}
		if recs[0].Metadata["run_id"] != "agrun_begin_fail" || recs[0].RequestID != "req_begin_fail" {
			t.Fatalf("unexpected error metadata: %+v", recs[0])
		}
	})

	t.Run("records structured error and returns error when Commit fails", func(t *testing.T) {
		rt := NewRuntimeService(nil, nil, nil)
		t.Cleanup(func() { _ = rt.Shutdown(context.Background()) })

		commitErr := errors.New("serialization failure on commit")
		tx := &recordingCommitTx{
			fakeAgentTx: fakeAgentTx{commitErr: commitErr},
			status:      "running",
			seq:         5,
		}
		rt.completionTxBeginner = &recordingCommitBeginner{tx: tx}

		spy := &spyErrorRecorder{}
		rt.SetErrorRecorder(spy)

		committed, err := rt.commitCompletedRun(
			context.Background(),
			&runtimeRepo{},
			"agrun_commit_fail",
			user,
			nil,
			RunExecutionOptions{RequestID: "req_commit_fail"},
			chatResp,
			"最终回复",
			"stop",
			[]byte(`[]`),
			[]byte(`[]`),
			"最终回复",
			time.Now().UTC().Add(-time.Second),
			time.Now().UTC(),
		)
		if committed {
			t.Fatalf("expected committed=false when Commit fails")
		}
		if !errors.Is(err, commitErr) {
			t.Fatalf("expected returned error to wrap commitErr, got %v", err)
		}
		recs := spy.snapshot()
		if len(recs) != 1 {
			t.Fatalf("expected 1 recorded error, got %d", len(recs))
		}
		if recs[0].ErrorType != "AgentRunCommitFailed" || !strings.Contains(recs[0].Message, "serialization failure on commit") {
			t.Fatalf("unexpected error record: %+v", recs[0])
		}
	})

	t.Run("terminal status aborts cleanly without error or recording", func(t *testing.T) {
		rt := NewRuntimeService(nil, nil, nil)
		t.Cleanup(func() { _ = rt.Shutdown(context.Background()) })

		tx := &recordingCommitTx{status: "cancelled", seq: 4}
		rt.completionTxBeginner = &recordingCommitBeginner{tx: tx}

		spy := &spyErrorRecorder{}
		rt.SetErrorRecorder(spy)

		committed, err := rt.commitCompletedRun(
			context.Background(),
			&runtimeRepo{},
			"agrun_already_cancelled",
			user,
			nil,
			RunExecutionOptions{RequestID: "req_cancelled"},
			chatResp,
			"最终回复",
			"stop",
			[]byte(`[]`),
			[]byte(`[]`),
			"最终回复",
			time.Now().UTC().Add(-time.Second),
			time.Now().UTC(),
		)
		if err != nil || committed {
			t.Fatalf("expected (false, nil) for already-cancelled run, got (%v, %v)", committed, err)
		}
		if len(spy.snapshot()) != 0 {
			t.Fatalf("expected 0 recorded errors on errTxAbort, got %d", len(spy.snapshot()))
		}
	})
}
