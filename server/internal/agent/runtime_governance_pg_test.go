package agent

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
)

func TestRuntime_SessionRenameAndSearch_Isolation(t *testing.T) {
	pool := openAgentTestDB(t)
	ctx := context.Background()

	aiReg := ai.NewRegistry(config.AIConfig{DefaultProvider: "mock"}, nil)
	rt := NewRuntimeService(aiReg, NewDefaultToolRegistry(), &ServiceBundle{Pool: pool})
	t.Cleanup(func() {
		shutCtx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		_ = rt.Shutdown(shutCtx)
	})

	rows, err := pool.Query(ctx, `SELECT id, school_id, role, email FROM users WHERE role = 'teacher' LIMIT 2`)
	if err != nil {
		t.Fatalf("query teachers: %v", err)
	}
	var users []auth.AuthUser
	for rows.Next() {
		var u auth.AuthUser
		if err := rows.Scan(&u.ID, &u.SchoolID, &u.Role, &u.Email); err != nil {
			t.Fatalf("scan teacher: %v", err)
		}
		users = append(users, u)
	}
	rows.Close()
	if len(users) == 0 {
		t.Fatal("expected at least 1 seeded teacher user")
	}
	teacher := users[0]

	token := "UniqueTag_" + ai.RandomHex(4)
	created, err := rt.CreateRun(ctx, &teacher, CreateRunRequest{
		Message: "初始会话消息 " + token,
	})
	if err != nil {
		t.Fatalf("CreateRun: %v", err)
	}
	sessionID := created.Session.ID

	// Reject empty / whitespace-only title.
	if _, err := rt.RenameSession(ctx, &teacher, sessionID, "   "); err == nil {
		t.Fatal("expected error for blank session title")
	}

	// Rename with surrounding whitespace and verify trimming.
	newTitle := "  期中复盘-" + token + "  "
	renamed, err := rt.RenameSession(ctx, &teacher, sessionID, newTitle)
	if err != nil {
		t.Fatalf("RenameSession: %v", err)
	}
	if renamed.Title != strings.TrimSpace(newTitle) {
		t.Fatalf("expected trimmed title %q, got %q", strings.TrimSpace(newTitle), renamed.Title)
	}

	// Verify 120-rune truncation.
	longTitle := strings.Repeat("教", 150)
	truncated, err := rt.RenameSession(ctx, &teacher, sessionID, longTitle)
	if err != nil {
		t.Fatalf("RenameSession long title: %v", err)
	}
	if len([]rune(truncated.Title)) != 120 {
		t.Fatalf("expected 120 runes, got %d", len([]rune(truncated.Title)))
	}

	// Restore searchable title and test case-insensitive search.
	if _, err := rt.RenameSession(ctx, &teacher, sessionID, "MathReview_"+token); err != nil {
		t.Fatalf("RenameSession restore: %v", err)
	}
	matched, err := rt.ListSessions(ctx, &teacher, nil, strings.ToLower("mathreview_"+token), 20)
	if err != nil {
		t.Fatalf("ListSessions search: %v", err)
	}
	if len(matched) != 1 || matched[0].ID != sessionID {
		t.Fatalf("expected 1 matching session %s, got %+v", sessionID, matched)
	}

	// Escaped wildcard should not match arbitrary titles.
	wildcardRes, err := rt.ListSessions(ctx, &teacher, nil, "%_no_such_session_"+token, 20)
	if err != nil {
		t.Fatalf("ListSessions wildcard: %v", err)
	}
	if len(wildcardRes) != 0 {
		t.Fatalf("expected 0 sessions for literal wildcard query, got %d", len(wildcardRes))
	}

	// Ownership isolation: another user cannot rename or see this session.
	otherUser := auth.AuthUser{
		ID:       "usr_other_" + ai.RandomHex(4),
		SchoolID: teacher.SchoolID,
		Role:     "teacher",
		Email:    "other@example.com",
	}
	if len(users) > 1 {
		otherUser = users[1]
	}
	if _, err := rt.RenameSession(ctx, &otherUser, sessionID, "Hijack"); err == nil {
		t.Fatal("expected ownership error when another user renames session")
	}
	otherSessions, err := rt.ListSessions(ctx, &otherUser, nil, token, 20)
	if err != nil {
		t.Fatalf("ListSessions other user: %v", err)
	}
	if len(otherSessions) != 0 {
		t.Fatalf("expected 0 sessions visible to other user, got %d", len(otherSessions))
	}
}

func TestRuntime_CrossSessionRuns_Order_Retry_And_FallbackMeta(t *testing.T) {
	pool := openAgentTestDB(t)
	ctx := context.Background()

	aiReg := ai.NewRegistry(config.AIConfig{DefaultProvider: "mock"}, nil)
	rt := NewRuntimeService(aiReg, NewDefaultToolRegistry(), &ServiceBundle{Pool: pool})
	t.Cleanup(func() {
		shutCtx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		_ = rt.Shutdown(shutCtx)
	})

	var teacher auth.AuthUser
	if err := pool.QueryRow(ctx, `
		SELECT id, school_id, role, email FROM users WHERE role = 'teacher' LIMIT 1`,
	).Scan(&teacher.ID, &teacher.SchoolID, &teacher.Role, &teacher.Email); err != nil {
		t.Fatalf("load seeded teacher: %v", err)
	}

	// Create 2 runs in session A with distinct timestamps and verify GetSessionDetail returns created_at ASC.
	runA1, err := rt.CreateRun(ctx, &teacher, CreateRunRequest{Message: "第一次提问 " + ai.RandomHex(3)})
	if err != nil {
		t.Fatalf("CreateRun A1: %v", err)
	}
	time.Sleep(15 * time.Millisecond)
	runA2, err := rt.CreateRun(ctx, &teacher, CreateRunRequest{
		SessionID: runA1.Session.ID,
		Message:   "第二次提问 " + ai.RandomHex(3),
	})
	if err != nil {
		t.Fatalf("CreateRun A2: %v", err)
	}

	// Persist fallback metadata on runA1 via assistant_message step (0 DB migrations) and mark completed.
	if _, err := rt.repo.commitStepsAndAudit(ctx, runA1.Run.ID, nil, []batchStepSpec{
		{
			StepType: "assistant_message",
			Title:    "助手回复",
			Payload: map[string]any{
				"content":        "已使用演示降级回答",
				"usedFallback":   true,
				"fallbackReason": "当前环境未配置真实模型，已使用本地演示降级响应",
			},
		},
	}); err != nil {
		t.Fatalf("commit fallback step: %v", err)
	}
	if _, err := pool.Exec(ctx, `UPDATE agent_runs SET status = 'completed' WHERE id = $1`, runA1.Run.ID); err != nil {
		t.Fatalf("update runA1 status: %v", err)
	}

	// Mark runA2 as failed so we can test RetryRun.
	if _, err := pool.Exec(ctx, `UPDATE agent_runs SET status = 'failed', error_code = 'RUN_FAILED', error_message = 'simulated failure' WHERE id = $1`, runA2.Run.ID); err != nil {
		t.Fatalf("update runA2 status: %v", err)
	}

	// Session detail should return runs in chronological ASC order and hydrate usedFallback.
	sessDetail, err := rt.GetSessionDetail(ctx, &teacher, runA1.Session.ID)
	if err != nil {
		t.Fatalf("GetSessionDetail: %v", err)
	}
	if len(sessDetail.Runs) < 2 {
		t.Fatalf("expected at least 2 runs in session detail, got %d", len(sessDetail.Runs))
	}
	if sessDetail.Runs[0].ID != runA1.Run.ID || sessDetail.Runs[1].ID != runA2.Run.ID {
		t.Fatalf("expected chronological order [%s, %s], got [%s, %s]",
			runA1.Run.ID, runA2.Run.ID, sessDetail.Runs[0].ID, sessDetail.Runs[1].ID)
	}
	if !sessDetail.Runs[0].UsedFallback || sessDetail.Runs[0].FallbackReason == "" {
		t.Fatalf("expected usedFallback=true and fallbackReason hydrated on runA1, got %+v", sessDetail.Runs[0])
	}

	// GetRunDetail should also hydrate usedFallback.
	runDetail, err := rt.GetRunDetail(ctx, &teacher, runA1.Run.ID, 0)
	if err != nil {
		t.Fatalf("GetRunDetail: %v", err)
	}
	if !runDetail.Run.UsedFallback || runDetail.Run.FallbackReason == "" {
		t.Fatalf("expected usedFallback hydrated in GetRunDetail, got %+v", runDetail.Run)
	}

	// Create a second session B with an active (queued) run and verify ListRuns cross-session listing.
	runB1, err := rt.CreateRun(ctx, &teacher, CreateRunRequest{Message: "跨会话任务 " + ai.RandomHex(3)})
	if err != nil {
		t.Fatalf("CreateRun B1: %v", err)
	}

	runsResp, err := rt.ListRuns(ctx, &teacher, "", "", nil, 20)
	if err != nil {
		t.Fatalf("ListRuns: %v", err)
	}
	if runsResp.RunningCount < 1 {
		t.Fatalf("expected runningCount >= 1 for queued runB1, got %d", runsResp.RunningCount)
	}
	foundA1 := false
	foundB1 := false
	for _, item := range runsResp.Runs {
		if item.ID == runA1.Run.ID {
			foundA1 = true
			if !item.UsedFallback || item.SessionTitle == "" {
				t.Fatalf("expected usedFallback and sessionTitle on runA1 in ListRuns, got %+v", item)
			}
		}
		if item.ID == runB1.Run.ID {
			foundB1 = true
			if item.SessionTitle == "" {
				t.Fatalf("expected sessionTitle on runB1 in ListRuns, got %+v", item)
			}
		}
	}
	if !foundA1 || !foundB1 {
		t.Fatalf("expected both runA1 and runB1 in cross-session ListRuns, foundA1=%v foundB1=%v", foundA1, foundB1)
	}

	// RetryRun must reject non-terminal (completed / queued) runs with 409 RUN_NOT_RETRYABLE.
	if _, err := rt.RetryRun(ctx, &teacher, runA1.Run.ID, RetryRunRequest{}); err == nil {
		t.Fatal("expected error retrying completed runA1")
	}
	if _, err := rt.RetryRun(ctx, &teacher, runB1.Run.ID, RetryRunRequest{}); err == nil {
		t.Fatal("expected error retrying queued runB1")
	}

	// RetryRun must succeed on failed runA2, preserving original runA2 and creating a new run in session A.
	retried, err := rt.RetryRun(ctx, &teacher, runA2.Run.ID, RetryRunRequest{})
	if err != nil {
		t.Fatalf("RetryRun on failed runA2: %v", err)
	}
	if retried.Run.ID == runA2.Run.ID {
		t.Fatal("expected new run ID on retry, got same ID")
	}
	if retried.Run.SessionID != runA1.Session.ID {
		t.Fatalf("expected retried run in same session %s, got %s", runA1.Session.ID, retried.Run.SessionID)
	}
	if retried.Run.Status != "queued" {
		t.Fatalf("expected retried run status=queued, got %s", retried.Run.Status)
	}
	// Verify original failed run is preserved untouched.
	origAfterRetry, err := rt.GetRunDetail(ctx, &teacher, runA2.Run.ID, 0)
	if err != nil {
		t.Fatalf("GetRunDetail original after retry: %v", err)
	}
	if origAfterRetry.Run.Status != "failed" {
		t.Fatalf("expected original run status to remain failed, got %s", origAfterRetry.Run.Status)
	}
}
