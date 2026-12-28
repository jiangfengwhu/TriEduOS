package agent

import (
	"context"
	"encoding/json"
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

func TestContract_AllWriteAndHighRiskToolsHaveBuildConfirmationPreview(t *testing.T) {
	reg := NewDefaultToolRegistry()
	writeCount := 0

	for _, tool := range reg.ListAll() {
		if tool.RiskLevel != RiskWrite && tool.RiskLevel != RiskHighRisk {
			continue
		}
		writeCount++
		if tool.BuildConfirmationPreview == nil {
			t.Errorf("write/high-risk tool %q (risk=%s) is missing BuildConfirmationPreview", tool.Name, tool.RiskLevel)
			continue
		}
		preview, err := tool.BuildConfirmationPreview(context.Background(), map[string]any{
			"classId":               "cls_1",
			"studentId":             "stu_1",
			"assignmentId":          "asg_1",
			"submissionId":          "sub_1",
			"announcementId":        "ann_1",
			"requestId":             "lv_1",
			"mistakeId":             "mst_1",
			"titleZh":               "测试标题",
			"content":               "解题思路清晰，步骤规范！",
			"subject":               "数学",
			"topic":                 "一次函数",
			"knowledgePoint":        "斜率与截距",
			"overrideDate":          "2026-12-28",
			"overrideType":          "reschedule",
			"recordDate":            "2026-12-28",
			"startDate":             "2026-12-28",
			"endDate":               "2026-12-29",
			"leaveType":             "sick",
			"decision":              "approved",
			"labelZh":               "积极发言",
			"studentUserIds":        []any{"stu_1"},
			"weights":               map[string]any{"homework": 40, "quiz": 30, "exam": 30},
			"missingCategoryPolicy": "normalize",
			"release":               true,
			"excused":               true,
			"entityType":            "assignment",
			"id":                    "asg_1",
		}, &ToolExecutionContext{})
		if err != nil {
			t.Errorf("tool %q BuildConfirmationPreview returned error: %v", tool.Name, err)
			continue
		}
		if strings.TrimSpace(preview.Title) == "" || strings.TrimSpace(preview.Summary) == "" {
			t.Errorf("tool %q BuildConfirmationPreview returned empty title/summary: %+v", tool.Name, preview)
		}
	}

	if writeCount == 0 {
		t.Fatal("expected at least 1 write/high-risk tool in registry")
	}
}

func TestContract_ObjectSchemaFieldsNeverMapToTextWidget(t *testing.T) {
	reg := NewDefaultToolRegistry()

	for _, tool := range reg.ListAll() {
		for propName, prop := range tool.InputSchema.Properties {
			if prop == nil || prop.Type != "object" {
				continue
			}
			if meta, ok := fieldUIMetaMap[propName]; ok && meta.Widget == "text" {
				t.Errorf("tool %q object field %q must not map to Widget: \"text\" in fieldUIMetaMap", tool.Name, propName)
			}
		}

		for _, ef := range BuildEditableFields(tool) {
			if ef.Type == "object" && ef.Widget == "text" {
				t.Errorf("tool %q editable object field %q resolved to Widget: \"text\"", tool.Name, ef.Name)
			}
		}
	}

	weightsTool := reg.Get("update_class_gradebook_weights")
	if weightsTool == nil {
		t.Fatal("update_class_gradebook_weights not found")
	}
	foundWeights := false
	for _, ef := range BuildEditableFields(weightsTool) {
		if ef.Name == "weights" {
			foundWeights = true
			if ef.Widget != "gradebook_weights" {
				t.Fatalf("expected update_class_gradebook_weights.weights widget=gradebook_weights, got %q", ef.Widget)
			}
		}
	}
	if !foundWeights {
		t.Fatal("expected weights editable field on update_class_gradebook_weights")
	}
}

func TestContract_NewWriteToolsHaveWorkspacePrefillTargets(t *testing.T) {
	reg := NewDefaultToolRegistry()
	expected := map[string]struct {
		tab     string
		formKey string
	}{
		"collect_questions_to_bank":       {tab: "grading", formKey: "question_bank_collect"},
		"create_teacher_comment_template": {tab: "grading", formKey: "comment_template"},
		"update_class_gradebook_weights":  {tab: "gradebook", formKey: "gradebook_weights"},
		"acknowledge_parent_announcement": {tab: "attendance", formKey: "announcement_ack"},
	}

	for name, want := range expected {
		tool := reg.Get(name)
		if tool == nil {
			t.Fatalf("tool %q not found", name)
		}
		decision := EvaluateHitlPolicy(tool, map[string]any{
			"classId":        "cls_1",
			"assignmentId":   "asg_1",
			"announcementId": "ann_1",
			"content":        "评语内容",
			"weights":        map[string]any{"homework": 50, "exam": 50},
		})
		if decision.WorkspaceTarget == nil {
			t.Fatalf("tool %q missing WorkspaceTarget in EvaluateHitlPolicy", name)
		}
		if decision.WorkspaceTarget.Tab != want.tab || decision.WorkspaceTarget.FormKey != want.formKey || !decision.WorkspaceTarget.SupportsDraft {
			t.Fatalf("tool %q unexpected WorkspaceTarget: got %+v, want tab=%s formKey=%s", name, decision.WorkspaceTarget, want.tab, want.formKey)
		}
	}
}

func TestContract_MapPendingActionRowDeserializesWorkspaceTarget(t *testing.T) {
	now := time.Now().UTC()
	wsRaw := `{"tab":"gradebook","formKey":"gradebook_weights","labelZh":"成绩册权重配置","labelEn":"Gradebook Weights","supportsDraft":true}`
	row := pendingActionRow{
		ID:                  "agact_ws_1",
		RunID:               "agrun_1",
		SessionID:           "agsess_1",
		StepSeq:             2,
		SchoolID:            "sch_1",
		ActorUserID:         "usr_teacher_01",
		ActorRole:           "teacher",
		ToolName:            "update_class_gradebook_weights",
		ToolCallID:          "tc_1",
		RiskLevel:           "write",
		Title:               "确认更新权重",
		Summary:             "summary",
		ImpactSummary:       "impact",
		ParamsSnapshotJSON:  `{"classId":"cls_1","weights":{"homework":40,"quiz":30,"exam":30}}`,
		EditableFieldsJSON:  `[]`,
		WorkspaceTargetJSON: &wsRaw,
		IdempotencyKey:      "idem_1",
		Status:              "pending",
		ExpiresAt:           now.Add(10 * time.Minute),
		CreatedAt:           now,
		UpdatedAt:           now,
	}

	mapped := mapPendingActionRow(row)
	if mapped.WorkspaceTarget == nil {
		t.Fatal("expected WorkspaceTarget to be deserialized from workspace_target_json")
	}
	if mapped.WorkspaceTarget.Tab != "gradebook" || mapped.WorkspaceTarget.FormKey != "gradebook_weights" || !mapped.WorkspaceTarget.SupportsDraft {
		t.Fatalf("unexpected deserialized WorkspaceTarget: %+v", mapped.WorkspaceTarget)
	}

	// Legacy row with NULL workspace_target_json must remain nil cleanly
	row.WorkspaceTargetJSON = nil
	legacy := mapPendingActionRow(row)
	if legacy.WorkspaceTarget != nil {
		t.Fatalf("expected nil WorkspaceTarget for legacy NULL column, got %+v", legacy.WorkspaceTarget)
	}
	if len(legacy.RefreshDomains) == 0 || legacy.RefreshDomains[0] != "gradebook" {
		t.Fatalf("expected mapPendingActionRow to derive RefreshDomains=[gradebook] for legacy row, got %+v", legacy.RefreshDomains)
	}

	// Legacy serialized PendingActionItem JSON without refreshDomains must deserialize cleanly
	legacyJSON := `{"id":"agact_legacy_1","runId":"agrun_1","sessionId":"agsess_1","stepSeq":1,"schoolId":"sch_1","actorUserId":"usr_1","actorRole":"teacher","toolName":"create_class_assignment","toolCallId":"tc_1","riskLevel":"write","title":"t","summary":"s","impactSummary":"i","paramsSnapshot":{},"editableFields":[],"editedParams":null,"idempotencyKey":"k","status":"pending","expiresAt":"2099-01-01T00:00:00Z","decidedBy":null,"decidedAt":null,"confirmedAt":null,"executedAt":null,"result":null,"errorMessage":null,"createdAt":"2026-12-26T00:00:00Z","updatedAt":"2026-12-26T00:00:00Z"}`
	var parsedLegacy PendingActionItem
	if err := json.Unmarshal([]byte(legacyJSON), &parsedLegacy); err != nil {
		t.Fatalf("expected legacy PendingActionItem JSON without refreshDomains to unmarshal cleanly: %v", err)
	}
	if parsedLegacy.RefreshDomains != nil {
		t.Fatalf("expected nil RefreshDomains for legacy JSON without field, got %+v", parsedLegacy.RefreshDomains)
	}
}

func TestContract_AllConfirmableWriteToolsDeclareRefreshDomains(t *testing.T) {
	reg := NewDefaultToolRegistry()
	writeArgs := map[string]any{
		"classId":               "cls_1",
		"studentId":             "stu_1",
		"assignmentId":          "asg_1",
		"submissionId":          "sub_1",
		"announcementId":        "ann_1",
		"requestId":             "lv_1",
		"mistakeId":             "mst_1",
		"markAllRead":           true,
		"records":               []any{map[string]any{"studentId": "stu_1", "status": "present"}},
		"weights":               map[string]any{"homework": 50, "exam": 50},
		"missingCategoryPolicy": "normalize",
		"release":               true,
		"excused":               true,
		"entityType":            "assignment",
		"id":                    "asg_1",
	}

	if len(toolEditableFieldWhitelist) != 24 {
		t.Fatalf("expected 24 tools in toolEditableFieldWhitelist, got %d", len(toolEditableFieldWhitelist))
	}
	if len(toolWorkspacePrefillTargets) != 12 {
		t.Fatalf("expected 12 tools in toolWorkspacePrefillTargets, got %d", len(toolWorkspacePrefillTargets))
	}

	confirmableCount := 0
	for _, tool := range reg.ListAll() {
		decision := EvaluateHitlPolicy(tool, writeArgs)
		if !decision.RequiresConfirmation {
			continue
		}
		confirmableCount++
		if len(decision.RefreshDomains) == 0 {
			t.Errorf("confirmable tool %q is missing RefreshDomains in EvaluateHitlPolicy", tool.Name)
		}
		if len(BuildWorkspaceRefreshDomains(tool.Name)) == 0 {
			t.Errorf("confirmable tool %q is missing entry in toolWorkspaceRefreshDomains", tool.Name)
		}
	}

	if confirmableCount != len(toolEditableFieldWhitelist) {
		t.Fatalf("expected %d confirmable write tools in registry, got %d", len(toolEditableFieldWhitelist), confirmableCount)
	}

	for toolName := range toolEditableFieldWhitelist {
		if len(BuildWorkspaceRefreshDomains(toolName)) == 0 {
			t.Errorf("whitelisted HITL write tool %q missing non-empty RefreshDomains", toolName)
		}
	}

	if target := BuildWorkspacePrefillTarget("acknowledge_parent_announcement"); target == nil || target.Tab != "attendance" || target.FormKey != "announcement_ack" {
		t.Fatalf("expected acknowledge_parent_announcement target tab=attendance formKey=announcement_ack, got %+v", target)
	}
}

func TestContract_SixNewGenerativeUIBuildersSanitizationAndRoleIsolation(t *testing.T) {
	teacherWriteTools := map[string]bool{
		"collect_questions_to_bank":       true,
		"create_and_save_lesson_plan":     true,
		"send_home_school_message":        true,
		"create_teacher_comment_template": true,
		"update_class_gradebook_weights":  true,
		"publish_announcement":            true,
	}

	assertNoTeacherWriteTools := func(t *testing.T, label string, actions []ResultCardAction) {
		t.Helper()
		for _, act := range actions {
			if act.Kind != "invoke_tool" {
				continue
			}
			tn, _ := act.Payload["toolName"].(string)
			if teacherWriteTools[tn] {
				t.Fatalf("%s leaked teacher write tool %q in invoke_tool actions", label, tn)
			}
		}
	}

	assertPayloadValid := func(t *testing.T, art GenerativeUIArtifact, wantComponent string) {
		t.Helper()
		if art.UIComponent != wantComponent {
			t.Fatalf("expected UIComponent=%q, got %q", wantComponent, art.UIComponent)
		}
		if art.SchemaVersion != DefaultResultCardSchemaVersion {
			t.Fatalf("expected SchemaVersion=%q, got %q", DefaultResultCardSchemaVersion, art.SchemaVersion)
		}
		if art.UIPayload == nil {
			t.Fatalf("expected non-nil UIPayload for %q", wantComponent)
		}
		raw, err := json.Marshal(art.UIPayload)
		if err != nil {
			t.Fatalf("marshal UIPayload failed: %v", err)
		}
		if len(raw) > MaxUIPayloadBytes {
			t.Fatalf("UIPayload for %q exceeded 64KB: %d bytes", wantComponent, len(raw))
		}
		if strings.Contains(strings.ToLower(string(raw)), "api_key") || strings.Contains(strings.ToLower(string(raw)), "secret") {
			t.Fatalf("UIPayload for %q leaked sensitive key: %s", wantComponent, string(raw))
		}
	}

	// 1. student_profile_360
	profileArt := BuildStudentProfile360Payload("cls_1", "初二1班", "stu_1", "林小雨", map[string]any{
		"recentScores": []map[string]any{{"assignmentId": "asg_1", "titleZh": "周测", "score": 82, "maxScore": 100, "api_key": "leaked"}},
		"knowledgeGraph": map[string]any{
			"weakNodes": []map[string]any{{"id": "kn_1", "nameZh": "一次函数", "subjectZh": "数学", "pKnow": 0.42, "masteryBand": "weak"}},
		},
		"mistakes":  []map[string]any{{"id": "m_1", "subject": "数学", "knowledgePoint": "一次函数", "questionText": "求斜率"}},
		"guardians": []map[string]any{{"parentId": "par_1", "displayName": "林女士", "relationship": "mother"}},
		"attendance": map[string]any{
			"summary": map[string]int{"present": 18, "late": 1, "absent": 0},
		},
	}, "teacher")
	assertPayloadValid(t, profileArt, UIComponentStudentProfile360)
	if len(profileArt.Actions) < 2 {
		t.Fatalf("expected teacher student_profile_360 to include invoke_tool actions, got %+v", profileArt.Actions)
	}
	profileParentArt := BuildStudentProfile360Payload("cls_1", "初二1班", "stu_1", "林小雨", map[string]any{
		"guardians": []map[string]any{{"parentId": "par_1", "displayName": "林女士"}},
	}, "parent")
	assertNoTeacherWriteTools(t, "student_profile_360(parent)", profileParentArt.Actions)

	// 2. question_analytics
	sr := 45.0
	dist := "B"
	qaArt := BuildQuestionAnalyticsPayload("asg_1", "cls_1", "期中复习卷", 30, []service.QuestionAnalyticsItem{
		{QuestionID: "q_1", Index: 1, Type: "multiple-choice", Prompt: "函数图像过哪几个象限？", AnsweredCount: 30, TotalSubmissions: 30, ScoreRate: &sr, MostConfusingDistractor: &dist},
	}, []string{"一次函数"}, "teacher")
	assertPayloadValid(t, qaArt, UIComponentQuestionAnalytics)
	hasCollect := false
	for _, a := range qaArt.Actions {
		if a.Kind == "invoke_tool" && a.Payload["toolName"] == "collect_questions_to_bank" {
			hasCollect = true
		}
	}
	if !hasCollect {
		t.Fatalf("expected question_analytics to include collect_questions_to_bank invoke_tool action, got %+v", qaArt.Actions)
	}
	qaParentArt := BuildQuestionAnalyticsPayload("asg_1", "cls_1", "期中复习卷", 30, nil, nil, "parent")
	assertNoTeacherWriteTools(t, "question_analytics(parent)", qaParentArt.Actions)

	// 3. question_bank
	qbArt := BuildQuestionBankPayload(map[string]any{"subjectCode": "math"}, []repository.SchoolQuestionItem{
		{ID: "sq_1", SubjectCode: "math", QuestionType: "short-answer", Difficulty: "medium", Prompt: "解方程 2x+3=7", KnowledgePoints: []string{"一元一次方程"}, UsageCount: 4},
	}, 1, "teacher")
	assertPayloadValid(t, qbArt, UIComponentQuestionBank)
	qbStudentArt := BuildQuestionBankPayload(nil, nil, 0, "student")
	assertNoTeacherWriteTools(t, "question_bank(student)", qbStudentArt.Actions)

	// 4. companion_overview
	compArt := BuildCompanionOverviewPayload(
		"stu_1", "张小明", 2, 88, 96,
		[]map[string]any{{"subject": "数学", "startTime": "08:00"}},
		[]map[string]any{{"id": "asg_1", "titleZh": "一次函数练习", "submissionStatus": "pending"}},
		[]map[string]any{{"subject": "数学", "knowledgePoint": "一次函数", "mistakeCount": 2}},
		&repository.TutorReviewSummary{WindowDays: 7, RecentSessionCount: 3, TotalHintsUsed: 5},
		1, "parent",
	)
	assertPayloadValid(t, compArt, UIComponentCompanionOverview)
	assertNoTeacherWriteTools(t, "companion_overview(parent)", compArt.Actions)
	if len(compArt.Actions) < 2 {
		t.Fatalf("expected parent companion_overview to include parent-safe invoke_tool actions, got %+v", compArt.Actions)
	}

	// 5. behavior_praise
	praiseArt := BuildBehaviorPraisePayload("stu_1", 12, 4, 1, []repository.BehaviorLog{
		{ID: "bl_1", LabelZh: "积极发言", Category: "positive", Delta: 2, TeacherName: "王老师", ClassName: "初二1班", Comment: "主动分享解题思路"},
	}, "parent")
	assertPayloadValid(t, praiseArt, UIComponentBehaviorPraise)
	assertNoTeacherWriteTools(t, "behavior_praise(parent)", praiseArt.Actions)

	// 6. timetable_overrides
	ovArt := BuildTimetableOverridesPayload("stu_1", "2026-12-21", "2026-12-28", []repository.TimetableDateOverride{
		{ID: "ov_1", ClassID: "cls_1", ClassName: "初二1班", OverrideDate: "2026-12-23", OverrideType: "substitute", StartTime: "08:00", EndTime: "08:45", Subject: "数学", TeacherName: "李老师", Room: "302"},
	}, "parent")
	assertPayloadValid(t, ovArt, UIComponentTimetableOverrides)
	assertNoTeacherWriteTools(t, "timetable_overrides(parent)", ovArt.Actions)
}

func TestContract_GradebookWeightsGuardAndWorkspaceTargetPG(t *testing.T) {
	testDSN := strings.TrimSpace(os.Getenv("TEST_DATABASE_URL"))
	if testDSN == "" {
		t.Skip("TEST_DATABASE_URL is not set; skipping PostgreSQL HITL contract test")
	}

	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()

	adminPool, err := db.OpenPostgres(ctx, db.PoolConfig{URL: testDSN, MaxConns: 2, MinConns: 1})
	if err != nil {
		t.Fatalf("OpenPostgres(admin) failed: %v", err)
	}
	defer adminPool.Close()

	schemaName := fmt.Sprintf("test_hitl_ct_%d", time.Now().UTC().UnixNano())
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

	classRepo := repository.NewClassRepository(pool)
	classSvc := service.NewClassService(classRepo)
	bundle := &ServiceBundle{
		Pool:      pool,
		ClassRepo: classRepo,
		ClassSvc:  classSvc,
	}

	var classID string
	var ownerTeacher auth.AuthUser
	if err := pool.QueryRow(ctx, `
		SELECT gc.id, u.id, u.school_id, u.role, u.email
		FROM grades_classes gc
		JOIN users u ON u.id = gc.homeroom_teacher_id
		WHERE gc.school_id = 'sch_triedu_01'
		LIMIT 1`).Scan(&classID, &ownerTeacher.ID, &ownerTeacher.SchoolID, &ownerTeacher.Role, &ownerTeacher.Email); err != nil {
		t.Fatalf("failed to find seeded class and owner teacher: %v", err)
	}

	// Non-owner teacher must be rejected in Guard with 403 FORBIDDEN BEFORE confirmation gate
	otherTeacher := &auth.AuthUser{
		ID:       "usr_teacher_readonly_other",
		SchoolID: "sch_triedu_01",
		Role:     "teacher",
	}
	reg := NewDefaultToolRegistry()
	res := reg.Execute(ctx, "update_class_gradebook_weights", map[string]any{
		"classId": classID,
		"weights": map[string]any{"homework": 50, "exam": 50},
	}, ToolExecuteOptions{
		User:      otherTeacher,
		Services:  bundle,
		Confirmed: false,
	})
	if res.OK || res.Audit.ErrorCode != "FORBIDDEN" {
		t.Fatalf("expected non-owner teacher to be blocked with FORBIDDEN in Guard, got %+v", res)
	}

	// Owner teacher must pass AssertTeacherOwnsClass and enter the HITL confirmation gate
	ownerRes := reg.Execute(ctx, "update_class_gradebook_weights", map[string]any{
		"classId": classID,
		"weights": map[string]any{"homework": 50, "exam": 50},
	}, ToolExecuteOptions{
		User:      &ownerTeacher,
		Services:  bundle,
		Confirmed: false,
	})
	if ownerRes.Status != "pending_confirmation" || ownerRes.Card.CardType != "confirmation" {
		t.Fatalf("expected owner teacher to enter HITL confirmation gate, got %+v", ownerRes)
	}

	// Verify workspace_target_json persists and reads back via runtimeRepo
	repo := newRuntimeRepo(pool)

	rt := NewRuntimeService(nil, reg, bundle)
	created, err := rt.CreateRun(ctx, &ownerTeacher, CreateRunRequest{
		Message: "调整成绩册权重",
		Locale:  "zh-CN",
	})
	if err != nil {
		t.Fatalf("CreateRun failed: %v", err)
	}

	wsTarget := BuildWorkspacePrefillTarget("update_class_gradebook_weights")
	wsBytes, _ := json.Marshal(wsTarget)
	wsStr := string(wsBytes)
	actionID := "agact_ws_pg_1"
	now := time.Now().UTC()
	if _, err := pool.Exec(ctx, `
		INSERT INTO agent_pending_actions (
			id, run_id, session_id, step_seq, school_id, actor_user_id, actor_role,
			tool_name, tool_call_id, risk_level, title, summary, impact_summary,
			params_snapshot_json, editable_fields_json, edited_params_json, workspace_target_json,
			idempotency_key, status, expires_at, created_at, updated_at
		) VALUES ($1,$2,$3,1,$4,$5,$6,'update_class_gradebook_weights','tc_ws','write','t','s','i','{}','[]',NULL,$7,'idem_ws_1','pending',$8,$9,$9)`,
		actionID, created.Run.ID, created.Session.ID, ownerTeacher.SchoolID, ownerTeacher.ID, ownerTeacher.Role,
		wsStr, now.Add(10*time.Minute), now,
	); err != nil {
		t.Fatalf("insert pending action with workspace_target_json failed: %v", err)
	}

	fetched, err := repo.getActionByID(ctx, actionID)
	if err != nil || fetched == nil {
		t.Fatalf("getActionByID failed: %v", err)
	}
	item := mapPendingActionRow(*fetched)
	if item.WorkspaceTarget == nil || item.WorkspaceTarget.Tab != "gradebook" || item.WorkspaceTarget.FormKey != "gradebook_weights" {
		t.Fatalf("expected persisted WorkspaceTarget round-trip, got %+v", item.WorkspaceTarget)
	}
}
