package agent

import (
	"context"
	"fmt"
	"os"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
	"github.com/jiangfengwhu/TriEduOS/server/internal/db"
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
	if strings.Contains(listRunsBody, "loadFallbackMetaByRunIDs") || strings.Contains(listRunsBody, "loadCitationsByRunIDs") {
		t.Fatalf("ListRuns must not use dual-scan loadFallbackMetaByRunIDs or loadCitationsByRunIDs")
	}
	if !strings.Contains(listRunsBody, "loadRunStepMetaByRunIDs") {
		t.Fatalf("ListRuns must use single-scan loadRunStepMetaByRunIDs")
	}

	detailBody := extractFuncBody("func (s *RuntimeService) getRunDetailInternal(")
	if strings.Contains(detailBody, "loadFallbackMetaByRunIDs") || strings.Contains(detailBody, "loadCitationsByRunIDs") {
		t.Fatalf("getRunDetailInternal must not use dual-scan loadFallbackMetaByRunIDs or loadCitationsByRunIDs")
	}
	if !strings.Contains(detailBody, "if alwaysLoadActions || isRunTerminalOrPaused(reconciledRun.Status)") {
		t.Fatalf("getRunDetailInternal must gate loadRunStepMetaByRunIDs on alwaysLoadActions || isRunTerminalOrPaused(reconciledRun.Status)")
	}
	if !strings.Contains(detailBody, "loadRunStepMetaByRunIDs") {
		t.Fatalf("getRunDetailInternal must call loadRunStepMetaByRunIDs when metadata is required")
	}

	repoBytes, err := os.ReadFile("runtime_repo.go")
	if err != nil {
		t.Fatalf("read runtime_repo.go: %v", err)
	}
	repoSrc := string(repoBytes)
	if strings.Contains(repoSrc, "func (r *runtimeRepo) loadFallbackMetaByRunIDs(") || strings.Contains(repoSrc, "func (r *runtimeRepo) loadCitationsByRunIDs(") {
		t.Fatalf("runtime_repo.go must remove legacy dual-scan loadFallbackMetaByRunIDs and loadCitationsByRunIDs")
	}
	if !strings.Contains(repoSrc, "run_id = ANY($1::text[])") || !strings.Contains(repoSrc, "step_type IN ('assistant_message', 'status_change', 'tool_result')") {
		t.Fatalf("loadRunStepMetaByRunIDs must use single filtered query with run_id = ANY($1::text[]) and step_type IN ('assistant_message', 'status_change', 'tool_result')")
	}
}

func TestMergeRunStepMetaPayload_PreFilterAndEquivalence(t *testing.T) {
	fbMeta := make(map[string]runFallbackMeta)
	groupedCitations := make(map[string][]CitationItem)

	type stepInput struct {
		runID       string
		stepType    string
		payloadJSON string
		wantParsed  bool
	}
	inputs := []stepInput{
		// Pure-text steps must skip safeJSONUnmarshal completely.
		{runID: "run_1", stepType: "status_change", payloadJSON: `{"status":"running","message":"正在分析班级数据"}`, wantParsed: false},
		{runID: "run_1", stepType: "tool_result", payloadJSON: `{"ok":true,"summary":"已查询到 32 名学生记录"}`, wantParsed: false},
		{runID: "run_1", stepType: "assistant_message", payloadJSON: `{"content":"这是一段不含元数据的普通回复"}`, wantParsed: false},
		// Cross-type keywords must also be skipped (status_change ignores citations; tool_result ignores fallback).
		{runID: "run_1", stepType: "status_change", payloadJSON: `{"status":"running","note":"citation mentioned"}`, wantParsed: false},
		{runID: "run_1", stepType: "tool_result", payloadJSON: `{"usedFallback":true,"fallbackReason":"ignored on tool_result"}`, wantParsed: false},
		// Fallback reason without usedFallback sets initial fallbackReason.
		{runID: "run_1", stepType: "status_change", payloadJSON: `{"status":"running","fallbackReason":"初始降级提示"}`, wantParsed: true},
		// Duplicate + distinct citations on tool_result.
		{runID: "run_1", stepType: "tool_result", payloadJSON: `{"citations":[{"citationId":"c1","entityType":"assignment","entityId":"asg_1","label":"作业1"},{"citationId":"c1","entityType":"assignment","entityId":"asg_1","label":"作业1"}]}`, wantParsed: true},
		// assistant_message with both usedFallback override and additional citation.
		{runID: "run_1", stepType: "assistant_message", payloadJSON: `{"content":"最终答复","usedFallback":true,"fallbackReason":"已切换本地演示回退","citations":[{"citationId":"c2","entityType":"student","entityId":"stu_1","label":"张同学"}]}`, wantParsed: true},
		// Second run with only fallbackReason (UsedFallback remains false).
		{runID: "run_2", stepType: "status_change", payloadJSON: `{"fallbackReason":"仅原因提示"}`, wantParsed: true},
		{runID: "run_2", stepType: "status_change", payloadJSON: `{"fallbackReason":"不应覆盖首次原因"}`, wantParsed: true},
	}

	parsedCount := 0
	for i, tc := range inputs {
		parsed := mergeRunStepMetaPayload(tc.runID, tc.stepType, tc.payloadJSON, fbMeta, groupedCitations)
		if parsed != tc.wantParsed {
			t.Fatalf("case[%d] (%s) parsed=%v, want %v", i, tc.stepType, parsed, tc.wantParsed)
		}
		if parsed {
			parsedCount++
		}
	}
	if parsedCount != 5 {
		t.Fatalf("expected exactly 5 rows parsed after pre-filtering, got %d", parsedCount)
	}

	if !fbMeta["run_1"].UsedFallback || fbMeta["run_1"].FallbackReason != "已切换本地演示回退" {
		t.Fatalf("unexpected run_1 fallback meta: %+v", fbMeta["run_1"])
	}
	if fbMeta["run_2"].UsedFallback || fbMeta["run_2"].FallbackReason != "仅原因提示" {
		t.Fatalf("unexpected run_2 fallback meta: %+v", fbMeta["run_2"])
	}

	cits1 := dedupeAndCapCitations(DefaultMaxRunCitations, groupedCitations["run_1"])
	if len(cits1) != 2 || cits1[0].EntityID != "asg_1" || cits1[1].EntityID != "stu_1" {
		t.Fatalf("unexpected deduped citations for run_1: %+v", cits1)
	}

	// Empty citations must remain non-nil empty slice when applied to RunItem.
	item := RunItem{ID: "run_2"}
	applyCitationsToRun(&item, map[string][]CitationItem{})
	if item.Citations == nil || len(item.Citations) != 0 {
		t.Fatalf("expected non-nil empty Citations slice, got %#v", item.Citations)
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

type sqlCountingTracer struct {
	mu      sync.Mutex
	queries []string
}

func (tr *sqlCountingTracer) TraceQueryStart(ctx context.Context, _ *pgx.Conn, data pgx.TraceQueryStartData) context.Context {
	tr.mu.Lock()
	tr.queries = append(tr.queries, data.SQL)
	tr.mu.Unlock()
	return ctx
}

func (tr *sqlCountingTracer) TraceQueryEnd(_ context.Context, _ *pgx.Conn, _ pgx.TraceQueryEndData) {}

func (tr *sqlCountingTracer) reset() {
	tr.mu.Lock()
	tr.queries = nil
	tr.mu.Unlock()
}

func (tr *sqlCountingTracer) countMatching(substr string) int {
	tr.mu.Lock()
	defer tr.mu.Unlock()
	n := 0
	for _, q := range tr.queries {
		if strings.Contains(q, substr) {
			n++
		}
	}
	return n
}

func TestRunStepMeta_SingleScanAndNonTerminalSSESkip_PG(t *testing.T) {
	dsn := strings.TrimSpace(os.Getenv("TEST_DATABASE_URL"))
	if dsn == "" {
		t.Skip("TEST_DATABASE_URL is not set; skipping PostgreSQL 16 SQL count regression test")
	}
	ctx := context.Background()

	tracer := &sqlCountingTracer{}
	poolCfg, err := pgxpool.ParseConfig(dsn)
	if err != nil {
		t.Fatalf("pgxpool.ParseConfig: %v", err)
	}
	poolCfg.ConnConfig.Tracer = tracer
	pool, err := pgxpool.NewWithConfig(ctx, poolCfg)
	if err != nil {
		t.Fatalf("pgxpool.NewWithConfig: %v", err)
	}
	t.Cleanup(pool.Close)

	if _, err := db.RunMigrations(ctx, pool, ""); err != nil {
		t.Fatalf("RunMigrations: %v", err)
	}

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

	created, err := rt.CreateRun(ctx, &teacher, CreateRunRequest{Message: "SQL计数回归校验 " + ai.RandomHex(3)})
	if err != nil {
		t.Fatalf("CreateRun: %v", err)
	}
	runID := created.Run.ID
	t.Cleanup(func() {
		cCtx, cCancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cCancel()
		_, _ = pool.Exec(cCtx, `DELETE FROM agent_run_steps WHERE run_id = $1`, runID)
		_, _ = pool.Exec(cCtx, `DELETE FROM agent_runs WHERE id = $1`, runID)
		_, _ = pool.Exec(cCtx, `DELETE FROM agent_sessions WHERE id = $1`, created.Session.ID)
	})

	// Put run into active 'running' status and commit steps containing fallback & citations.
	if _, err := pool.Exec(ctx, `UPDATE agent_runs SET status = 'running' WHERE id = $1`, runID); err != nil {
		t.Fatalf("set running: %v", err)
	}
	committed, err := rt.repo.commitStepsAndAudit(ctx, runID, nil, []batchStepSpec{
		{StepType: "status_change", Title: "执行中", Payload: map[string]any{"status": "running"}},
		{
			StepType: "tool_result",
			Title:    "工具结果",
			Payload: map[string]any{
				"citations": []map[string]any{
					{"citationId": "cit_sql_1", "entityType": "assignment", "entityId": "asg_sql_1", "label": "数学测验"},
				},
			},
		},
		{
			StepType: "assistant_message",
			Title:    "助手回复",
			Payload: map[string]any{
				"content":        "分析完成",
				"usedFallback":   true,
				"fallbackReason": "SQL单扫描校验回退",
			},
		},
	})
	if err != nil {
		t.Fatalf("commitStepsAndAudit: %v", err)
	}
	lastSeq := committed[len(committed)-1].Seq

	// 1. Non-terminal idle SSE reconcile (afterSeq == lastSeq): 0 queries to agent_run_steps.
	tracer.reset()
	idleUpdate, err := rt.GetRunStreamUpdate(ctx, &teacher, runID, lastSeq)
	if err != nil {
		t.Fatalf("GetRunStreamUpdate(idle): %v", err)
	}
	if got := tracer.countMatching("FROM agent_run_steps"); got != 0 {
		t.Fatalf("expected 0 agent_run_steps queries on non-terminal idle SSE update, got %d", got)
	}
	if idleUpdate.Run.Citations == nil {
		t.Fatalf("expected non-nil empty Citations slice on non-terminal SSE update")
	}

	// 2. Non-terminal incremental SSE update (afterSeq < lastSeq): 1 incremental query, 0 metadata queries.
	tracer.reset()
	incUpdate, err := rt.GetRunStreamUpdate(ctx, &teacher, runID, lastSeq-1)
	if err != nil {
		t.Fatalf("GetRunStreamUpdate(incremental): %v", err)
	}
	if len(incUpdate.Steps) != 1 || incUpdate.Steps[0].Seq != lastSeq {
		t.Fatalf("expected 1 incremental step (seq=%d), got %+v", lastSeq, incUpdate.Steps)
	}
	if got := tracer.countMatching("FROM agent_run_steps"); got != 1 {
		t.Fatalf("expected exactly 1 incremental agent_run_steps query (0 metadata scans), got %d", got)
	}
	if got := tracer.countMatching("step_type IN"); got != 0 {
		t.Fatalf("expected 0 metadata scan queries on non-terminal incremental SSE update, got %d", got)
	}

	// 3. GetRunDetail while running: exactly 1 metadata scan query and full hydration.
	tracer.reset()
	fullDetail, err := rt.GetRunDetail(ctx, &teacher, runID, lastSeq)
	if err != nil {
		t.Fatalf("GetRunDetail: %v", err)
	}
	if got := tracer.countMatching("step_type IN"); got != 1 {
		t.Fatalf("expected exactly 1 single-scan metadata query in GetRunDetail, got %d", got)
	}
	if !fullDetail.Run.UsedFallback || fullDetail.Run.FallbackReason != "SQL单扫描校验回退" {
		t.Fatalf("expected hydrated fallback meta in GetRunDetail, got %+v", fullDetail.Run)
	}
	if len(fullDetail.Run.Citations) != 1 || fullDetail.Run.Citations[0].EntityID != "asg_sql_1" {
		t.Fatalf("expected hydrated citations in GetRunDetail, got %+v", fullDetail.Run.Citations)
	}

	// 4. Paused (awaiting_confirmation) and terminal (completed) GetRunStreamUpdate: 1 metadata scan & full hydration.
	for _, st := range []string{"awaiting_confirmation", "completed"} {
		if _, err := pool.Exec(ctx, `UPDATE agent_runs SET status = $1 WHERE id = $2`, st, runID); err != nil {
			t.Fatalf("update status=%s: %v", st, err)
		}
		tracer.reset()
		termUpdate, err := rt.GetRunStreamUpdate(ctx, &teacher, runID, lastSeq)
		if err != nil {
			t.Fatalf("GetRunStreamUpdate(%s): %v", st, err)
		}
		if got := tracer.countMatching("step_type IN"); got != 1 {
			t.Fatalf("expected exactly 1 metadata query on %s GetRunStreamUpdate, got %d", st, got)
		}
		if !termUpdate.Run.UsedFallback || termUpdate.Run.FallbackReason != "SQL单扫描校验回退" {
			t.Fatalf("expected hydrated fallback meta on %s GetRunStreamUpdate, got %+v", st, termUpdate.Run)
		}
		if len(termUpdate.Run.Citations) != 1 || termUpdate.Run.Citations[0].EntityID != "asg_sql_1" {
			t.Fatalf("expected hydrated citations on %s GetRunStreamUpdate, got %+v", st, termUpdate.Run.Citations)
		}
	}

	// 5. ListRuns: exactly 1 single-scan metadata query (not 2) and identical hydration.
	tracer.reset()
	listResp, err := rt.ListRuns(ctx, &teacher, "", created.Session.ID, nil, 20)
	if err != nil {
		t.Fatalf("ListRuns: %v", err)
	}
	if got := tracer.countMatching("step_type IN"); got != 1 {
		t.Fatalf("expected exactly 1 single-scan metadata query in ListRuns, got %d", got)
	}
	if len(listResp.Runs) != 1 || !listResp.Runs[0].UsedFallback || listResp.Runs[0].FallbackReason != "SQL单扫描校验回退" || len(listResp.Runs[0].Citations) != 1 {
		t.Fatalf("unexpected ListRuns hydrated metadata: %+v", listResp.Runs)
	}
}

func BenchmarkRunStepMeta(b *testing.B) {
	// Simulate K=50 steps in a single run (mostly plain-text steps + 2 citation steps + 1 fallback step)
	// across M=10 SSE reconciles (9 non-terminal + 1 terminal).
	type benchRow struct {
		runID       string
		stepType    string
		payloadJSON string
	}
	const (
		totalSteps = 50
		reconciles = 10
	)
	rows := make([]benchRow, 0, totalSteps)
	for i := 1; i <= totalSteps; i++ {
		switch {
		case i == 15 || i == 35:
			rows = append(rows, benchRow{
				runID:       "run_bench_1",
				stepType:    "tool_result",
				payloadJSON: fmt.Sprintf(`{"ok":true,"summary":"工具返回第 %d 步数据","citations":[{"citationId":"cit_%d","entityType":"assignment","entityId":"asg_%d","label":"数学作业%d"}]}`, i, i, i, i),
			})
		case i == totalSteps:
			rows = append(rows, benchRow{
				runID:       "run_bench_1",
				stepType:    "assistant_message",
				payloadJSON: `{"content":"综合分析已完成，请查看上述数据。","usedFallback":true,"fallbackReason":"主模型超时已回退"}`,
			})
		case i%3 == 0:
			rows = append(rows, benchRow{
				runID:       "run_bench_1",
				stepType:    "tool_result",
				payloadJSON: fmt.Sprintf(`{"ok":true,"summary":"普通工具返回文本第 %d 步，不含引用元数据，内容长度模拟真实教学数据摘要"}`, i),
			})
		case i%3 == 1:
			rows = append(rows, benchRow{
				runID:       "run_bench_1",
				stepType:    "status_change",
				payloadJSON: fmt.Sprintf(`{"status":"running","stage":"step_%d","message":"正在执行第 %d 步推理"}`, i, i),
			})
		default:
			rows = append(rows, benchRow{
				runID:       "run_bench_1",
				stepType:    "assistant_message",
				payloadJSON: fmt.Sprintf(`{"content":"第 %d 步中间说明文本，用于模拟多轮对话步骤内容"}`, i),
			})
		}
	}

	b.Run("Before_DualScanUnmarshal_K50_M10", func(b *testing.B) {
		b.ReportAllocs()
		for b.Loop() {
			for m := 0; m < reconciles; m++ {
				fbOut := make(map[string]runFallbackMeta)
				for _, r := range rows {
					if r.stepType != "assistant_message" && r.stepType != "status_change" {
						continue
					}
					payload := safeJSONUnmarshal(r.payloadJSON, map[string]any{})
					if uf, ok := payload["usedFallback"].(bool); ok && uf {
						cur := fbOut[r.runID]
						cur.UsedFallback = true
						if fr, ok := payload["fallbackReason"].(string); ok && strings.TrimSpace(fr) != "" {
							cur.FallbackReason = strings.TrimSpace(fr)
						}
						fbOut[r.runID] = cur
					}
				}
				grouped := make(map[string][]CitationItem)
				for _, r := range rows {
					if r.stepType != "tool_result" && r.stepType != "assistant_message" {
						continue
					}
					payload := safeJSONUnmarshal(r.payloadJSON, map[string]any{})
					if cits := extractCitationsFromStepPayload(payload); len(cits) > 0 {
						grouped[r.runID] = append(grouped[r.runID], cits...)
					}
				}
				for rid, list := range grouped {
					_ = dedupeAndCapCitations(DefaultMaxRunCitations, list)
					_ = rid
				}
			}
		}
	})

	b.Run("After_SkipNonTerminalAndSinglePreFilteredScan_K50_M10", func(b *testing.B) {
		b.ReportAllocs()
		for b.Loop() {
			for m := 0; m < reconciles; m++ {
				// First M-1 reconciles are non-terminal: skip metadata scan completely.
				isTerminal := m == reconciles-1
				if !isTerminal {
					continue
				}
				fbOut := make(map[string]runFallbackMeta)
				grouped := make(map[string][]CitationItem)
				for _, r := range rows {
					mergeRunStepMetaPayload(r.runID, r.stepType, r.payloadJSON, fbOut, grouped)
				}
				for rid, list := range grouped {
					_ = dedupeAndCapCitations(DefaultMaxRunCitations, list)
					_ = rid
				}
			}
		}
	})

	b.Run("After_SinglePreFilteredScan_DetailOrList_K50", func(b *testing.B) {
		b.ReportAllocs()
		for b.Loop() {
			fbOut := make(map[string]runFallbackMeta)
			grouped := make(map[string][]CitationItem)
			for _, r := range rows {
				mergeRunStepMetaPayload(r.runID, r.stepType, r.payloadJSON, fbOut, grouped)
			}
			for rid, list := range grouped {
				_ = dedupeAndCapCitations(DefaultMaxRunCitations, list)
				_ = rid
			}
		}
	})
}
