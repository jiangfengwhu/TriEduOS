package router

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jiangfengwhu/TriEduOS/server/internal/agent"
	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
	"github.com/jiangfengwhu/TriEduOS/server/internal/db"
	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
	"github.com/jiangfengwhu/TriEduOS/server/internal/storage"
)

type phase3BEnv struct {
	*phase2AEnv
	agentRuntime *agent.RuntimeService
}

func setupPhase3BEnv(t *testing.T) *phase3BEnv {
	t.Helper()
	testDSN := strings.TrimSpace(os.Getenv("TEST_DATABASE_URL"))
	if testDSN == "" {
		t.Skip("TEST_DATABASE_URL is not set; skipping real PostgreSQL 16 Phase 3B integration tests")
	}

	gin.SetMode(gin.TestMode)
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()

	adminPool, err := db.OpenPostgres(ctx, db.PoolConfig{URL: testDSN, MaxConns: 2, MinConns: 1})
	if err != nil {
		t.Fatalf("OpenPostgres(admin) failed: %v", err)
	}
	t.Cleanup(func() { adminPool.Close() })

	schemaName := fmt.Sprintf("test_p3b_%d", time.Now().UTC().UnixNano())
	if _, err := adminPool.Exec(ctx, fmt.Sprintf(`CREATE SCHEMA "%s"`, schemaName)); err != nil {
		t.Fatalf("create isolated test schema %s: %v", schemaName, err)
	}
	t.Cleanup(func() {
		cleanupCtx, cleanupCancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cleanupCancel()
		_, _ = adminPool.Exec(cleanupCtx, fmt.Sprintf(`DROP SCHEMA IF EXISTS "%s" CASCADE`, schemaName))
	})

	pool, err := db.OpenPostgres(ctx, db.PoolConfig{
		URL:        testDSN,
		MaxConns:   8,
		MinConns:   1,
		SearchPath: schemaName,
	})
	if err != nil {
		t.Fatalf("OpenPostgres(isolated) failed: %v", err)
	}
	t.Cleanup(func() { pool.Close() })

	if _, err := db.RunMigrations(ctx, pool, filepath.Join("..", "..", "migrations")); err != nil {
		t.Fatalf("RunMigrations failed: %v", err)
	}

	store, err := storage.NewLocalStorage(t.TempDir())
	if err != nil {
		t.Fatalf("NewLocalStorage failed: %v", err)
	}

	base := &phase2AEnv{
		t:          t,
		pool:       pool,
		resetToken: make(map[string]string),
	}

	var rt *agent.RuntimeService
	base.engine = New(Dependencies{
		Config: config.Config{
			AppEnv:            "test",
			JWTSecret:         "test-jwt-secret",
			SessionCookieName: "trieduos_session",
			CORSAllowOrigins:  []string{"*"},
			StaticDir:         t.TempDir(),
		},
		DB:      pool,
		Storage: store,
		OnAgentRuntimeReady: func(r *agent.RuntimeService) {
			rt = r
		},
		OnAIMeteringReady: func(m *service.AIMeteringService) {
			base.aiMetering = m
		},
		OnPasswordResetIssued: func(email, token string) {
			base.resetToken[email] = token
		},
	})

	t.Cleanup(ai.EnableLoopbackForTest())

	// Register Shutdown AFTER pool.Close() so LIFO cleanup shuts down goroutines BEFORE closing pool/dropping schema.
	t.Cleanup(func() {
		if rt != nil {
			shutCtx, shutCancel := context.WithTimeout(context.Background(), 10*time.Second)
			defer shutCancel()
			_ = rt.Shutdown(shutCtx)
		}
		if base.aiMetering != nil {
			shutCtx, shutCancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer shutCancel()
			_ = base.aiMetering.Shutdown(shutCtx)
		}
	})

	return &phase3BEnv{phase2AEnv: base, agentRuntime: rt}
}

func waitForRunStatus(t *testing.T, env *phase3BEnv, token, runID string, targets ...string) map[string]any {
	t.Helper()
	targetSet := map[string]bool{}
	for _, s := range targets {
		targetSet[s] = true
	}
	deadline := time.Now().Add(10 * time.Second)
	var lastBody map[string]any
	for time.Now().Before(deadline) {
		rec := env.doJSON(http.MethodGet, "/api/agent/runs/"+runID, nil, token)
		if rec.Code != http.StatusOK {
			t.Fatalf("GET /api/agent/runs/%s failed: %d %s", runID, rec.Code, rec.Body.String())
		}
		lastBody = decodeJSONMap(t, rec)
		runObj, _ := lastBody["run"].(map[string]any)
		status, _ := runObj["status"].(string)
		if targetSet[status] {
			return lastBody
		}
		time.Sleep(40 * time.Millisecond)
	}
	t.Fatalf("timed out waiting for run %s to reach %v, last response: %+v", runID, targets, lastBody)
	return nil
}

func seedClassAndTimetable(t *testing.T, env *phase3BEnv, teacherToken, studentToken string) (classID string) {
	t.Helper()
	clsRec := env.doJSON(http.MethodPost, "/api/classes", map[string]any{
		"className":  "高一(3)班",
		"gradeLevel": 10,
		"subject":    "数学",
	}, teacherToken)
	if clsRec.Code != http.StatusCreated {
		t.Fatalf("create class failed: %d %s", clsRec.Code, clsRec.Body.String())
	}
	clsBody := decodeJSONMap(t, clsRec)
	clsObj := clsBody["class"].(map[string]any)
	classID = clsObj["id"].(string)
	inviteObj := clsBody["inviteCode"].(map[string]any)
	inviteCode := inviteObj["code"].(string)

	joinRec := env.doJSON(http.MethodPost, "/api/classes/join", map[string]any{"code": inviteCode}, studentToken)
	if joinRec.Code != http.StatusOK {
		t.Fatalf("student join class failed: %d %s", joinRec.Code, joinRec.Body.String())
	}

	ttRec := env.doJSON(http.MethodPost, "/api/classes/"+classID+"/timetable", map[string]any{
		"dayOfWeek": "Mon",
		"startTime": "08:00",
		"endTime":   "08:45",
		"subject":   "数学",
		"room":      "教学楼 302",
	}, teacherToken)
	if ttRec.Code != http.StatusCreated {
		t.Fatalf("create timetable slot failed: %d %s", ttRec.Code, ttRec.Body.String())
	}
	return classID
}

func linkParentToStudent(t *testing.T, pool *pgxpool.Pool, parentID, studentID string) {
	t.Helper()
	_, err := pool.Exec(context.Background(), `
		INSERT INTO parent_student_links (id, parent_user_id, student_user_id, relationship, created_at)
		VALUES ($1, $2, $3, 'guardian', NOW())
		ON CONFLICT DO NOTHING`,
		fmt.Sprintf("link-%d", time.Now().UnixNano()), parentID, studentID,
	)
	if err != nil {
		t.Fatalf("insert parent_student_links failed: %v", err)
	}
}

func TestPhase3B_ThreeRoles_Sessions_ReadTools_And_SSE(t *testing.T) {
	env := setupPhase3BEnv(t)

	_, teacherToken, _ := env.registerUser("p3b-t1@school.edu", "Pass1234!", "张老师", "teacher")
	studentID, studentToken, _ := env.registerUser("p3b-s1@school.edu", "Pass1234!", "李小明", "student")
	parentID, parentToken, _ := env.registerUser("p3b-p1@school.edu", "Pass1234!", "李爸爸", "parent")
	linkParentToStudent(t, env.pool, parentID, studentID)
	_ = seedClassAndTimetable(t, env, teacherToken, studentToken)

	// 1. Create Session & Run for Teacher (Mock provider executes get_timetable automatically)
	sessRec := env.doJSON(http.MethodPost, "/api/agent/sessions", map[string]any{"title": "教师课表助手"}, teacherToken)
	if sessRec.Code != http.StatusCreated {
		t.Fatalf("POST /api/agent/sessions failed: %d %s", sessRec.Code, sessRec.Body.String())
	}
	sessionID := decodeJSONMap(t, sessRec)["session"].(map[string]any)["id"].(string)

	runRec := env.doJSON(http.MethodPost, "/api/agent/sessions/"+sessionID+"/runs", map[string]any{
		"message":  "帮我查一下这周的课表安排",
		"provider": "mock",
	}, teacherToken)
	if runRec.Code != http.StatusAccepted {
		t.Fatalf("POST /api/agent/sessions/:id/runs failed: %d %s", runRec.Code, runRec.Body.String())
	}
	runID := decodeJSONMap(t, runRec)["run"].(map[string]any)["id"].(string)

	// 2. Verify SSE endpoint (/api/agent/runs/:runId/events with Accept: text/event-stream)
	req := httptest.NewRequest(http.MethodGet, "/api/agent/runs/"+runID+"/events?afterSeq=0", nil)
	req.Header.Set("Authorization", "Bearer "+teacherToken)
	req.Header.Set("Accept", "text/event-stream")
	sseRec := httptest.NewRecorder()
	env.engine.ServeHTTP(sseRec, req)
	if sseRec.Code != http.StatusOK {
		t.Fatalf("SSE /events failed: %d %s", sseRec.Code, sseRec.Body.String())
	}
	if !strings.Contains(sseRec.Header().Get("Content-Type"), "text/event-stream") {
		t.Fatalf("expected text/event-stream content-type, got %q", sseRec.Header().Get("Content-Type"))
	}
	sseBody := sseRec.Body.String()
	if !strings.Contains(sseBody, "event: snapshot") || !strings.Contains(sseBody, "event: done") {
		t.Fatalf("expected snapshot and done SSE events, got:\n%s", sseBody)
	}

	// 3. Verify GET /api/agent/sessions/:sessionId includes steps (required by GlobalAgentProvider.tsx)
	detailRec := env.doJSON(http.MethodGet, "/api/agent/sessions/"+sessionID, nil, teacherToken)
	if detailRec.Code != http.StatusOK {
		t.Fatalf("GET /api/agent/sessions/:id failed: %d %s", detailRec.Code, detailRec.Body.String())
	}
	detailBody := decodeJSONMap(t, detailRec)
	steps, ok := detailBody["steps"].([]any)
	if !ok || len(steps) == 0 {
		t.Fatalf("expected non-empty steps array in session detail, got: %+v", detailBody["steps"])
	}

	// 4. Student run (get_student_learning_hub)
	stuRunRec := env.doJSON(http.MethodPost, "/api/agent/runs", map[string]any{
		"message":  "查看我的学习情况和待完成作业",
		"provider": "mock",
	}, studentToken)
	if stuRunRec.Code != http.StatusAccepted {
		t.Fatalf("student POST /api/agent/runs failed: %d %s", stuRunRec.Code, stuRunRec.Body.String())
	}
	stuRunID := decodeJSONMap(t, stuRunRec)["run"].(map[string]any)["id"].(string)
	stuDetail := waitForRunStatus(t, env, studentToken, stuRunID, "completed")
	if stuDetail["run"].(map[string]any)["finalOutput"].(string) == "" {
		t.Fatalf("expected non-empty finalOutput for student run")
	}

	// 5. Parent run (get_child_companion_overview)
	parRunRec := env.doJSON(http.MethodPost, "/api/agent/runs", map[string]any{
		"message":   "帮我查看孩子最近的学习和成长概况",
		"studentId": studentID,
		"provider":  "mock",
	}, parentToken)
	if parRunRec.Code != http.StatusAccepted {
		t.Fatalf("parent POST /api/agent/runs failed: %d %s", parRunRec.Code, parRunRec.Body.String())
	}
	parRunID := decodeJSONMap(t, parRunRec)["run"].(map[string]any)["id"].(string)
	parDetail := waitForRunStatus(t, env, parentToken, parRunID, "completed")
	if parDetail["run"].(map[string]any)["finalOutput"].(string) == "" {
		t.Fatalf("expected non-empty finalOutput for parent run")
	}

	// 6. Archive session
	archRec := env.doJSON(http.MethodDelete, "/api/agent/sessions/"+sessionID, nil, teacherToken)
	if archRec.Code != http.StatusOK {
		t.Fatalf("DELETE /api/agent/sessions/:id failed: %d %s", archRec.Code, archRec.Body.String())
	}
	if decodeJSONMap(t, archRec)["session"].(map[string]any)["status"] != "archived" {
		t.Fatalf("expected archived status")
	}
}

func TestPhase3B_BackgroundDecoupledFromClientDisconnect_AndNotifications(t *testing.T) {
	env := setupPhase3BEnv(t)

	// Slow upstream server (250ms) so the client disconnects BEFORE the background goroutine finishes.
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		time.Sleep(250 * time.Millisecond)
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"model": "gpt-4o-mini",
			"choices": []map[string]any{{
				"message":       map[string]any{"role": "assistant", "content": "后台任务已在客户端断开后独立完成。"},
				"finish_reason": "stop",
			}},
		})
	}))
	defer upstream.Close()

	teacherID, teacherToken, _ := env.registerUser("p3b-bg@school.edu", "Pass1234!", "陈老师", "teacher")

	// Start run with a request whose context we cancel immediately after receiving 202.
	payload, _ := json.Marshal(map[string]any{
		"message":  "执行一个耗时后台任务",
		"provider": "openai_compatible",
		"apiKey":   "sk-test-bg",
		"baseUrl":  upstream.URL,
		"model":    "gpt-4o-mini",
	})
	reqCtx, cancelReq := context.WithCancel(context.Background())
	req := httptest.NewRequest(http.MethodPost, "/api/agent/runs", bytes.NewReader(payload)).WithContext(reqCtx)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+teacherToken)
	rec := httptest.NewRecorder()
	env.engine.ServeHTTP(rec, req)
	cancelReq() // Simulate immediate HTTP client disconnect

	if rec.Code != http.StatusAccepted {
		t.Fatalf("expected 202 Accepted, got %d %s", rec.Code, rec.Body.String())
	}
	runID := decodeJSONMap(t, rec)["run"].(map[string]any)["id"].(string)

	// Wait for background goroutine to finish cleanly and write DB + notification
	detail := waitForRunStatus(t, env, teacherToken, runID, "completed")
	finalOut, _ := detail["run"].(map[string]any)["finalOutput"].(string)
	if !strings.Contains(finalOut, "后台任务已在客户端断开后独立完成") {
		t.Fatalf("unexpected finalOutput: %q", finalOut)
	}
	steps, _ := detail["steps"].([]any)
	hasCompletedStatusStep := false
	for _, raw := range steps {
		st, _ := raw.(map[string]any)
		if st["stepType"] == "status_change" {
			payload, _ := st["payload"].(map[string]any)
			if payload["status"] == "completed" {
				hasCompletedStatusStep = true
			}
		}
	}
	if !hasCompletedStatusStep {
		t.Fatalf("expected status_change(completed) step to be visible immediately upon status=completed, got steps: %+v", steps)
	}

	var notifCount int
	err := env.pool.QueryRow(context.Background(), `
		SELECT COUNT(*) FROM notifications
		WHERE user_id = $1 AND category = 'agent'`, teacherID).Scan(&notifCount)
	if err != nil {
		t.Fatalf("query notifications failed: %v", err)
	}
	if notifCount == 0 {
		t.Fatalf("expected at least 1 agent notification persisted in PostgreSQL")
	}
}

func TestPhase3B_HITL_FullLifecycle_Idempotency_Cancel_And_Expiry(t *testing.T) {
	env := setupPhase3BEnv(t)

	teacherID, teacherToken, _ := env.registerUser("p3b-hitl-t1@school.edu", "Pass1234!", "周老师", "teacher")
	_, otherTeacherToken, _ := env.registerUser("p3b-hitl-t2@school.edu", "Pass1234!", "吴老师", "teacher")
	_, studentToken, _ := env.registerUser("p3b-hitl-s1@school.edu", "Pass1234!", "孙同学", "student")
	classID := seedClassAndTimetable(t, env, teacherToken, studentToken)
	_ = teacherID

	var turnCount atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body map[string]any
		_ = json.NewDecoder(r.Body).Decode(&body)
		msgs, _ := body["messages"].([]any)
		hasToolResult := false
		for _, m := range msgs {
			if mm, ok := m.(map[string]any); ok && mm["role"] == "tool" {
				hasToolResult = true
			}
		}
		w.Header().Set("Content-Type", "application/json")
		if !hasToolResult {
			turnCount.Add(1)
			argsJSON, _ := json.Marshal(map[string]any{
				"classId":  classID,
				"titleZh":  "原定班会通知",
				"bodyZh":   "本周五下午四点召开班会。",
				"audience": "all",
				"priority": "normal",
			})
			_ = json.NewEncoder(w).Encode(map[string]any{
				"model": "gpt-4o-mini",
				"choices": []map[string]any{{
					"message": map[string]any{
						"role":    "assistant",
						"content": "",
						"tool_calls": []map[string]any{{
							"id":   "call_pub_ann_1",
							"type": "function",
							"function": map[string]any{
								"name":      "publish_announcement",
								"arguments": string(argsJSON),
							},
						}},
					},
					"finish_reason": "tool_calls",
				}},
			})
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{
			"model": "gpt-4o-mini",
			"choices": []map[string]any{{
				"message":       map[string]any{"role": "assistant", "content": "班级公告已按您确认修改后的内容正式发布。"},
				"finish_reason": "stop",
			}},
		})
	}))
	defer upstream.Close()

	// 1. Trigger write tool -> pauses at awaiting_confirmation with ZERO announcement rows
	runRec := env.doJSON(http.MethodPost, "/api/agent/runs", map[string]any{
		"message":  "帮我给高一(3)班发一条班会公告",
		"provider": "openai_compatible",
		"apiKey":   "sk-hitl",
		"baseUrl":  upstream.URL,
		"model":    "gpt-4o-mini",
	}, teacherToken)
	if runRec.Code != http.StatusAccepted {
		t.Fatalf("POST /api/agent/runs failed: %d %s", runRec.Code, runRec.Body.String())
	}
	runID := decodeJSONMap(t, runRec)["run"].(map[string]any)["id"].(string)
	paused := waitForRunStatus(t, env, teacherToken, runID, "awaiting_confirmation")

	var hitlNotifCount int
	if err := env.pool.QueryRow(context.Background(), `
		SELECT COUNT(*) FROM notifications
		WHERE user_id = $1 AND category = 'agent' AND target_entity_id = $2`, teacherID, runID).Scan(&hitlNotifCount); err != nil {
		t.Fatalf("query awaiting_confirmation notifications failed: %v", err)
	}
	if hitlNotifCount == 0 {
		t.Fatalf("expected agent notification persisted immediately upon awaiting_confirmation")
	}

	var annCount int
	_ = env.pool.QueryRow(context.Background(), `SELECT COUNT(*) FROM announcements WHERE class_id = $1`, classID).Scan(&annCount)
	if annCount != 0 {
		t.Fatalf("expected 0 announcements for class %s before HITL confirmation, got %d", classID, annCount)
	}

	actions := paused["pendingActions"].([]any)
	if len(actions) != 1 {
		t.Fatalf("expected 1 pending action, got %d", len(actions))
	}
	actionID := actions[0].(map[string]any)["id"].(string)

	// 2. Non-editable field edit rejected (400 FIELD_NOT_EDITABLE)
	badEditRec := env.doJSON(http.MethodPost, "/api/agent/actions/"+actionID+"/confirm", map[string]any{
		"editedParams": map[string]any{"schoolId": "other_school"},
	}, teacherToken)
	if badEditRec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for non-editable field, got %d %s", badEditRec.Code, badEditRec.Body.String())
	}

	// 3. Another user cannot confirm (403 FORBIDDEN)
	otherRec := env.doJSON(http.MethodPost, "/api/agent/actions/"+actionID+"/confirm", map[string]any{}, otherTeacherToken)
	if otherRec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for cross-user confirmation, got %d %s", otherRec.Code, otherRec.Body.String())
	}

	// 4. Actor confirms with allowed editedParams -> creates announcement + resumes run
	confirmRec := env.doJSON(http.MethodPost, "/api/agent/actions/"+actionID+"/confirm", map[string]any{
		"editedParams": map[string]any{
			"titleZh":  "紧急班会通知（已修改）",
			"priority": "urgent",
		},
	}, teacherToken)
	if confirmRec.Code != http.StatusOK {
		t.Fatalf("POST /api/agent/actions/:id/confirm failed: %d %s", confirmRec.Code, confirmRec.Body.String())
	}
	confirmBody := decodeJSONMap(t, confirmRec)
	if confirmBody["idempotentReplay"] != false {
		t.Fatalf("expected idempotentReplay=false on first confirm")
	}

	// 5. Idempotent replay on second confirm -> does NOT create duplicate announcement
	replayRec := env.doJSON(http.MethodPost, "/api/agent/actions/"+actionID+"/confirm", map[string]any{}, teacherToken)
	if replayRec.Code != http.StatusOK {
		t.Fatalf("second confirm failed: %d %s", replayRec.Code, replayRec.Body.String())
	}
	if decodeJSONMap(t, replayRec)["idempotentReplay"] != true {
		t.Fatalf("expected idempotentReplay=true on second confirm")
	}

	var savedTitle string
	err := env.pool.QueryRow(context.Background(), `SELECT COUNT(*), COALESCE(MAX(title_zh), '') FROM announcements WHERE class_id = $1`, classID).Scan(&annCount, &savedTitle)
	if err != nil || annCount != 1 || savedTitle != "紧急班会通知（已修改）" {
		t.Fatalf("expected exactly 1 edited announcement, got count=%d title=%q err=%v", annCount, savedTitle, err)
	}

	// 6. Auto-resumed run completes & audit logs recorded
	completed := waitForRunStatus(t, env, teacherToken, runID, "completed")
	if !strings.Contains(completed["run"].(map[string]any)["finalOutput"].(string), "班级公告已按您确认修改后的内容正式发布") {
		t.Fatalf("unexpected resumed finalOutput: %+v", completed["run"])
	}

	auditRec := env.doJSON(http.MethodGet, "/api/agent/audit-logs?runId="+runID, nil, teacherToken)
	if auditRec.Code != http.StatusOK {
		t.Fatalf("GET /api/agent/audit-logs failed: %d %s", auditRec.Code, auditRec.Body.String())
	}
	logs := decodeJSONMap(t, auditRec)["logs"].([]any)
	if len(logs) == 0 {
		t.Fatalf("expected at least 1 audit log for confirmed action")
	}

	// 7. HITL Cancel flow
	run2Rec := env.doJSON(http.MethodPost, "/api/agent/runs", map[string]any{
		"message":  "再发一条公告",
		"provider": "openai_compatible",
		"apiKey":   "sk-hitl",
		"baseUrl":  upstream.URL,
		"model":    "gpt-4o-mini",
	}, teacherToken)
	run2ID := decodeJSONMap(t, run2Rec)["run"].(map[string]any)["id"].(string)
	paused2 := waitForRunStatus(t, env, teacherToken, run2ID, "awaiting_confirmation")
	action2ID := paused2["pendingActions"].([]any)[0].(map[string]any)["id"].(string)

	cancelRec := env.doJSON(http.MethodPost, "/api/agent/actions/"+action2ID+"/cancel", map[string]any{"reason": "暂不发送"}, teacherToken)
	if cancelRec.Code != http.StatusOK {
		t.Fatalf("cancel action failed: %d %s", cancelRec.Code, cancelRec.Body.String())
	}
	if decodeJSONMap(t, cancelRec)["run"].(map[string]any)["status"] != "cancelled" {
		t.Fatalf("expected cancelled run after action cancel")
	}

	// 8. Expired pending action returns 410 ACTION_EXPIRED
	run3Rec := env.doJSON(http.MethodPost, "/api/agent/runs", map[string]any{
		"message":  "第三条公告用于测试过期",
		"provider": "openai_compatible",
		"apiKey":   "sk-hitl",
		"baseUrl":  upstream.URL,
		"model":    "gpt-4o-mini",
	}, teacherToken)
	run3ID := decodeJSONMap(t, run3Rec)["run"].(map[string]any)["id"].(string)
	paused3 := waitForRunStatus(t, env, teacherToken, run3ID, "awaiting_confirmation")
	action3ID := paused3["pendingActions"].([]any)[0].(map[string]any)["id"].(string)

	_, err = env.pool.Exec(context.Background(), `UPDATE agent_pending_actions SET expires_at = NOW() - INTERVAL '1 hour' WHERE id = $1`, action3ID)
	if err != nil {
		t.Fatalf("backdate expires_at failed: %v", err)
	}
	expRec := env.doJSON(http.MethodPost, "/api/agent/actions/"+action3ID+"/confirm", map[string]any{}, teacherToken)
	if expRec.Code != http.StatusGone {
		t.Fatalf("expected 410 ACTION_EXPIRED for expired action, got %d %s", expRec.Code, expRec.Body.String())
	}
}

func TestPhase3B_ReactJSONFallback_EndToEnd(t *testing.T) {
	env := setupPhase3BEnv(t)

	_, teacherToken, _ := env.registerUser("p3b-react-t1@school.edu", "Pass1234!", "刘老师", "teacher")
	_, studentToken, _ := env.registerUser("p3b-react-s1@school.edu", "Pass1234!", "林同学", "student")
	_ = seedClassAndTimetable(t, env, teacherToken, studentToken)

	// Upstream server rejects native `tools` parameter (400) and responds with ReAct JSON protocol when called without `tools`.
	var nativeRejects atomic.Int32
	var reactCalls atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body map[string]any
		_ = json.NewDecoder(r.Body).Decode(&body)
		if _, hasTools := body["tools"]; hasTools {
			nativeRejects.Add(1)
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusBadRequest)
			_ = json.NewEncoder(w).Encode(map[string]any{
				"error": map[string]any{
					"message": "tools parameter is not supported by this model",
				},
			})
			return
		}

		n := reactCalls.Add(1)
		w.Header().Set("Content-Type", "application/json")
		reply := `{"type":"final","reply":"已通过 ReAct JSON 回退协议成功查询到本周课表。"}`
		if n == 1 {
			reply = `{"type":"tool_call","tool":"get_timetable","arguments":{}}`
		}
		_ = json.NewEncoder(w).Encode(map[string]any{
			"model": "legacy-no-tools-model",
			"choices": []map[string]any{{
				"message":       map[string]any{"role": "assistant", "content": reply},
				"finish_reason": "stop",
			}},
		})
	}))
	defer upstream.Close()

	runRec := env.doJSON(http.MethodPost, "/api/agent/runs", map[string]any{
		"message":  "查询我这周的课表",
		"provider": "openai_compatible",
		"apiKey":   "sk-react",
		"baseUrl":  upstream.URL,
		"model":    "legacy-no-tools-model",
	}, teacherToken)
	if runRec.Code != http.StatusAccepted {
		t.Fatalf("POST /api/agent/runs failed: %d %s", runRec.Code, runRec.Body.String())
	}
	runID := decodeJSONMap(t, runRec)["run"].(map[string]any)["id"].(string)

	detail := waitForRunStatus(t, env, teacherToken, runID, "completed")
	finalOut, _ := detail["run"].(map[string]any)["finalOutput"].(string)
	if !strings.Contains(finalOut, "ReAct JSON 回退协议") {
		t.Fatalf("expected ReAct fallback final answer, got: %q", finalOut)
	}
	if nativeRejects.Load() == 0 || reactCalls.Load() < 2 {
		t.Fatalf("expected native tool rejection + >=2 ReAct calls, got rejects=%d reactCalls=%d", nativeRejects.Load(), reactCalls.Load())
	}
}
