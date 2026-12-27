package agent

import (
	"context"
	"os"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
)

func TestRunMetaSelectCols_ExcludesMessagesJSONAndEquivalence(t *testing.T) {
	if strings.Contains(runMetaSelectCols, "messages_json") {
		t.Fatalf("runMetaSelectCols must not include messages_json: %s", runMetaSelectCols)
	}
	if strings.Contains(runMetaSelectColsR, "messages_json") {
		t.Fatalf("runMetaSelectColsR must not include messages_json: %s", runMetaSelectColsR)
	}
	if !strings.Contains(runSelectCols, "messages_json") {
		t.Fatalf("runSelectCols must keep messages_json for ExecuteRun and RetryRun")
	}

	now := time.Now().UTC().Truncate(time.Second)
	provider := "openai"
	model := "gpt-4o-mini"
	studentID := "stu_01"
	errCode := "SOME_CODE"
	errMsg := "some error"

	fullRow := runRow{
		ID:               "agr_test1",
		SessionID:        "ags_test1",
		SchoolID:         "sch_1",
		UserID:           "usr_1",
		Role:             "teacher",
		StudentID:        &studentID,
		Status:           "completed",
		Provider:         &provider,
		Model:            &model,
		Locale:           "zh-CN",
		InputMessage:     "请分析班级错题",
		AttachmentsJSON:  `[{"name":"hw.png","mimeType":"image/png"}]`,
		MessagesJSON:     `[{"role":"user","content":"` + strings.Repeat("x", 100*1024) + `"}]`,
		FinalOutput:      "分析完成",
		ResultCardsJSON:  `[{"type":"summary","title":"错题汇总"}]`,
		ErrorCode:        &errCode,
		ErrorMessage:     &errMsg,
		LastSeq:          5,
		PromptTokens:     1200,
		CompletionTokens: 450,
		TotalTokens:      1650,
		TTFTMs:           210,
		LatencyMs:        1500,
		LLMCallsCount:    2,
		HeartbeatAt:      now,
		TimeoutAt:        now.Add(2 * time.Minute),
		StartedAt:        &now,
		CompletedAt:      &now,
		CreatedAt:        now,
		UpdatedAt:        now,
	}
	metaRow := fullRow
	metaRow.MessagesJSON = ""

	gotFull := mapRunRow(fullRow)
	gotMeta := mapRunRow(metaRow)
	if !reflect.DeepEqual(gotFull, gotMeta) {
		t.Fatalf("mapRunRow mismatch between full runRow and meta runRow:\nfull=%+v\nmeta=%+v", gotFull, gotMeta)
	}
}

func TestExtractRunStepMetaAndSortSteps_FiltersDeltaAndPreservesSemantics(t *testing.T) {
	t0 := time.Date(2026, 12, 27, 10, 0, 0, 0, time.UTC)
	// Input ordered by (run_id ASC, seq ASC) as returned by idx_agent_run_steps_run_seq.
	raw := []stepRow{
		{
			ID:          "s_r1_1",
			RunID:       "run_1",
			Seq:         1,
			StepType:    "status_change",
			Title:       "运行中",
			PayloadJSON: `{"status":"running","fallbackReason":"初始降级提示"}`,
			CreatedAt:   t0.Add(1 * time.Second),
		},
		{
			ID:          "s_r1_2",
			RunID:       "run_1",
			Seq:         2,
			StepType:    "assistant_delta",
			Title:       "流式片段",
			PayloadJSON: `{"delta":"正在生成..."}`,
			CreatedAt:   t0.Add(2 * time.Second),
		},
		{
			ID:          "s_r1_3",
			RunID:       "run_1",
			Seq:         3,
			StepType:    "tool_result",
			Title:       "工具结果",
			PayloadJSON: `{"citations":[{"citationId":"cit_1","entityType":"assignment","entityId":"asg_1","label":"数学作业1"}]}`,
			CreatedAt:   t0.Add(3 * time.Second),
		},
		{
			ID:          "s_r1_4",
			RunID:       "run_1",
			Seq:         4,
			StepType:    "assistant_message",
			Title:       "助手回复",
			PayloadJSON: `{"content":"回复完成","usedFallback":true,"fallbackReason":"已切换本地演示回退"}`,
			CreatedAt:   t0.Add(5 * time.Second),
		},
		{
			ID:          "s_r2_1",
			RunID:       "run_2",
			Seq:         1,
			StepType:    "status_change",
			Title:       "状态变更",
			PayloadJSON: `{"status":"running","fallbackReason":"仅原因未标记回退"}`,
			CreatedAt:   t0.Add(4 * time.Second),
		},
		{
			ID:          "s_r2_2",
			RunID:       "run_2",
			Seq:         2,
			StepType:    "assistant_delta",
			Title:       "流式片段",
			PayloadJSON: `{"delta":"delta2"}`,
			CreatedAt:   t0.Add(4*time.Second + 500*time.Millisecond),
		},
	}

	steps, fbMeta, citationsMap := extractRunStepMetaAndSortSteps(raw)

	// assistant_delta must be excluded -> 4 non-delta steps remain.
	if len(steps) != 4 {
		t.Fatalf("expected 4 non-delta steps, got %d: %+v", len(steps), steps)
	}
	for _, st := range steps {
		if st.StepType == "assistant_delta" {
			t.Fatalf("assistant_delta should have been filtered out: %+v", st)
		}
	}

	// Order must be created_at ASC, seq ASC: s_r1_1 (1s), s_r1_3 (3s), s_r2_1 (4s), s_r1_4 (5s).
	wantOrder := []string{"s_r1_1", "s_r1_3", "s_r2_1", "s_r1_4"}
	for i, wantID := range wantOrder {
		if steps[i].ID != wantID {
			t.Fatalf("step[%d] order mismatch: got %s want %s", i, steps[i].ID, wantID)
		}
	}

	// Fallback metadata semantics must match loadFallbackMetaByRunIDs.
	if !fbMeta["run_1"].UsedFallback || fbMeta["run_1"].FallbackReason != "已切换本地演示回退" {
		t.Fatalf("unexpected fallback meta for run_1: %+v", fbMeta["run_1"])
	}
	if fbMeta["run_2"].UsedFallback || fbMeta["run_2"].FallbackReason != "仅原因未标记回退" {
		t.Fatalf("unexpected fallback meta for run_2: %+v", fbMeta["run_2"])
	}

	// Citations extracted from tool_result must match loadCitationsByRunIDs.
	if len(citationsMap["run_1"]) != 1 || citationsMap["run_1"][0].EntityID != "asg_1" {
		t.Fatalf("unexpected citations for run_1: %+v", citationsMap["run_1"])
	}
}

func TestRuntimeHotPaths_SQLRegressionGuard(t *testing.T) {
	srcBytes, err := os.ReadFile("runtime.go")
	if err != nil {
		t.Fatalf("read runtime.go: %v", err)
	}
	src := string(srcBytes)

	extractFuncBody := func(sig string) string {
		start := strings.Index(src, sig)
		if start < 0 {
			t.Fatalf("function signature not found: %s", sig)
		}
		rest := src[start:]
		nextFunc := strings.Index(rest[len(sig):], "\nfunc ")
		if nextFunc < 0 {
			return rest
		}
		return rest[:len(sig)+nextFunc]
	}

	sessionDetailBody := extractFuncBody("func (s *RuntimeService) GetSessionDetail(")
	if strings.Contains(sessionDetailBody, "runSelectCols") || strings.Contains(sessionDetailBody, "messages_json") || strings.Contains(sessionDetailBody, "scanRun(") {
		t.Fatalf("GetSessionDetail must use runMetaSelectCols/scanRunMeta and never select messages_json")
	}
	if strings.Contains(sessionDetailBody, "loadFallbackMetaByRunIDs") || strings.Contains(sessionDetailBody, "loadCitationsByRunIDs") {
		t.Fatalf("GetSessionDetail must merge step scanning into a single query without loadFallbackMetaByRunIDs or loadCitationsByRunIDs")
	}
	if !strings.Contains(sessionDetailBody, "run_id = ANY($1)") || !strings.Contains(sessionDetailBody, "ORDER BY run_id ASC, seq ASC") {
		t.Fatalf("GetSessionDetail must query agent_run_steps using WHERE run_id = ANY($1) ORDER BY run_id ASC, seq ASC")
	}

	listRunsBody := extractFuncBody("func (s *RuntimeService) ListRuns(")
	if strings.Contains(listRunsBody, "runSelectCols") || strings.Contains(listRunsBody, "messages_json") || strings.Contains(listRunsBody, "scanRun(") {
		t.Fatalf("ListRuns must use runMetaSelectColsR/scanRunMeta and never select messages_json")
	}
}

func TestListRunsAndGetSessionDetail_LargeMessagesAndSingleStepScan_PG(t *testing.T) {
	pool := openAgentTestDB(t)
	ctx := context.Background()

	aiReg := ai.NewRegistry(config.AIConfig{DefaultProvider: "mock"}, nil)
	rt := NewRuntimeService(aiReg, NewDefaultToolRegistry(), &ServiceBundle{Pool: pool})
	t.Cleanup(func() {
		shutCtx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		_ = rt.Shutdown(shutCtx)
	})

	var teacher auth.AuthUser
	if err := pool.QueryRow(ctx, `
		SELECT id, school_id, role, email FROM users WHERE role = 'teacher' LIMIT 1`,
	).Scan(&teacher.ID, &teacher.SchoolID, &teacher.Role, &teacher.Email); err != nil {
		t.Fatalf("load seeded teacher: %v", err)
	}

	created, err := rt.CreateRun(ctx, &teacher, CreateRunRequest{Message: "测试列投影优化 " + ai.RandomHex(3)})
	if err != nil {
		t.Fatalf("CreateRun: %v", err)
	}
	t.Cleanup(func() {
		cCtx, cCancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cCancel()
		_, _ = pool.Exec(cCtx, `DELETE FROM agent_run_steps WHERE run_id = $1`, created.Run.ID)
		_, _ = pool.Exec(cCtx, `DELETE FROM agent_runs WHERE id = $1`, created.Run.ID)
		_, _ = pool.Exec(cCtx, `DELETE FROM agent_sessions WHERE id = $1`, created.Session.ID)
	})

	// Write a 100KB TOAST-sized messages_json payload onto the run.
	largeMessagesJSON := `[{"role":"user","content":"` + strings.Repeat("A", 100*1024) + `"}]`
	if _, err := pool.Exec(ctx, `UPDATE agent_runs SET messages_json = $1, status = 'completed' WHERE id = $2`, largeMessagesJSON, created.Run.ID); err != nil {
		t.Fatalf("update large messages_json: %v", err)
	}

	// Append assistant_delta + tool_result citation + assistant_message fallback steps.
	if _, err := rt.repo.commitStepsAndAudit(ctx, created.Run.ID, nil, []batchStepSpec{
		{
			StepType: "assistant_delta",
			Title:    "流式片段",
			Payload:  map[string]any{"delta": "chunk-1"},
		},
		{
			StepType: "tool_result",
			Title:    "工具结果",
			Payload: map[string]any{
				"citations": []map[string]any{
					{"citationId": "cit_opt_1", "entityType": "assignment", "entityId": "asg_opt_1", "label": "单元作业"},
				},
			},
		},
		{
			StepType: "assistant_message",
			Title:    "助手回复",
			Payload: map[string]any{
				"content":        "已汇总完成",
				"usedFallback":   true,
				"fallbackReason": "单次步骤扫描回退校验",
			},
		},
	}); err != nil {
		t.Fatalf("commit steps: %v", err)
	}

	detail, err := rt.GetSessionDetail(ctx, &teacher, created.Session.ID)
	if err != nil {
		t.Fatalf("GetSessionDetail: %v", err)
	}
	if len(detail.Runs) != 1 {
		t.Fatalf("expected 1 run in session detail, got %d", len(detail.Runs))
	}
	if !detail.Runs[0].UsedFallback || detail.Runs[0].FallbackReason != "单次步骤扫描回退校验" {
		t.Fatalf("expected fallback metadata hydrated via single step scan, got %+v", detail.Runs[0])
	}
	if len(detail.Runs[0].Citations) != 1 || detail.Runs[0].Citations[0].EntityID != "asg_opt_1" {
		t.Fatalf("expected citations hydrated via single step scan, got %+v", detail.Runs[0].Citations)
	}
	for _, st := range detail.Steps {
		if st.StepType == "assistant_delta" {
			t.Fatalf("GetSessionDetail must exclude assistant_delta steps, got %+v", st)
		}
	}

	listResp, err := rt.ListRuns(ctx, &teacher, "", created.Session.ID, nil, 20)
	if err != nil {
		t.Fatalf("ListRuns: %v", err)
	}
	if len(listResp.Runs) != 1 {
		t.Fatalf("expected 1 run in ListRuns, got %d", len(listResp.Runs))
	}
	if !listResp.Runs[0].UsedFallback || listResp.Runs[0].FallbackReason != "单次步骤扫描回退校验" {
		t.Fatalf("expected fallback metadata on ListRuns item, got %+v", listResp.Runs[0])
	}
	if listResp.Runs[0].SessionTitle == "" {
		t.Fatalf("expected non-empty SessionTitle in ListRuns")
	}
}
