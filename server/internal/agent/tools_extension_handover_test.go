package agent

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/db"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
)

func TestExtensionAndHandoverTools_SchemaAndRBAC(t *testing.T) {
	reg := NewDefaultToolRegistry()

	newTools := []struct {
		name      string
		riskLevel RiskLevel
		readOnly  bool
	}{
		{"list_assignment_extensions", RiskRead, true},
		{"grant_assignment_extensions", RiskWrite, false},
		{"revoke_assignment_extensions", RiskWrite, false},
		{"swap_timetable_date_overrides", RiskHighRisk, false},
		{"get_timetable_override_handover_pack", RiskRead, true},
		{"respond_timetable_override_handover", RiskWrite, false},
		{"submit_timetable_override_feedback", RiskWrite, false},
	}

	teacher := &auth.AuthUser{ID: "usr_t_1", Role: "teacher", SchoolID: "sch_1"}
	admin := &auth.AuthUser{ID: "usr_a_1", Role: "admin", SchoolID: "sch_1"}
	student := &auth.AuthUser{ID: "usr_s_1", Role: "student", SchoolID: "sch_1"}
	parent := &auth.AuthUser{ID: "usr_p_1", Role: "parent", SchoolID: "sch_1"}

	for _, tc := range newTools {
		tool := reg.Get(tc.name)
		if tool == nil {
			t.Fatalf("expected tool %q to be registered", tc.name)
		}
		if tool.RiskLevel != tc.riskLevel {
			t.Fatalf("tool %q: expected RiskLevel=%s, got %s", tc.name, tc.riskLevel, tool.RiskLevel)
		}
		// RBAC: student and parent must be rejected with FORBIDDEN
		for _, deniedUser := range []*auth.AuthUser{student, parent} {
			res := reg.Execute(context.Background(), tc.name, map[string]any{}, ToolExecuteOptions{
				User: deniedUser,
			})
			if res.OK || res.Audit.ErrorCode != "FORBIDDEN" {
				t.Fatalf("tool %q must deny role %s with FORBIDDEN, got %+v", tc.name, deniedUser.Role, res)
			}
		}
		// Allowed roles must include teacher & admin
		if !slices.Contains(tool.AllowedRoles, "teacher") || !slices.Contains(tool.AllowedRoles, "admin") {
			t.Fatalf("tool %q must allow teacher and admin, got %v", tc.name, tool.AllowedRoles)
		}
		_ = teacher
		_ = admin
	}

	// Verify create_timetable_date_override schema accepts handoverNote and lessonPlanId
	createOv := reg.Get("create_timetable_date_override")
	if createOv == nil {
		t.Fatal("create_timetable_date_override not found")
	}
	if _, ok := createOv.InputSchema.Properties["handoverNote"]; !ok {
		t.Fatal("create_timetable_date_override missing handoverNote property")
	}
	if _, ok := createOv.InputSchema.Properties["lessonPlanId"]; !ok {
		t.Fatal("create_timetable_date_override missing lessonPlanId property")
	}
	validOv := ValidateJSONSchema(createOv.InputSchema, map[string]any{
		"classId":      "cls_1",
		"overrideDate": "2026-05-12",
		"overrideType": "substitute",
		"handoverNote": "请讲解例题3",
		"lessonPlanId": "lp_1",
	})
	if !validOv.OK {
		t.Fatalf("expected create_timetable_date_override with handoverNote/lessonPlanId to pass schema, got %v", validOv.Errors)
	}

	// Schema validation checks for new tools
	if res := ValidateJSONSchema(reg.Get("grant_assignment_extensions").InputSchema, map[string]any{
		"assignmentId":         "asg_1",
		"studentIds":           []any{"stu_1"},
		"extendedDueAt":        "2026-05-15T23:59:00Z",
		"waiveLatePenalty":     true,
		"reason":               "病假",
		"recalculateSubmitted": true,
	}); !res.OK {
		t.Fatalf("grant_assignment_extensions valid payload failed schema: %v", res.Errors)
	}

	if res := ValidateJSONSchema(reg.Get("swap_timetable_date_overrides").InputSchema, map[string]any{
		"slotA":  map[string]any{"classId": "cls_1", "overrideDate": "2026-05-12", "baseSlotId": "slot_1"},
		"slotB":  map[string]any{"classId": "cls_1", "overrideDate": "2026-05-12", "baseSlotId": "slot_2"},
		"reason": "教研互换",
	}); !res.OK {
		t.Fatalf("swap_timetable_date_overrides valid payload failed schema: %v", res.Errors)
	}

	// Self-swap on same date must be rejected by Guard
	selfSwap := reg.Execute(context.Background(), "swap_timetable_date_overrides", map[string]any{
		"slotA": map[string]any{"classId": "cls_1", "overrideDate": "2026-05-12", "baseSlotId": "slot_1"},
		"slotB": map[string]any{"classId": "cls_1", "overrideDate": "2026-05-12", "baseSlotId": "slot_1"},
	}, ToolExecuteOptions{User: teacher})
	if selfSwap.OK || selfSwap.Audit.ErrorCode != "VALIDATION_ERROR" {
		t.Fatalf("expected self-swap to fail with VALIDATION_ERROR, got %+v", selfSwap)
	}

	// Invalid handover response status must fail schema
	if res := ValidateJSONSchema(reg.Get("respond_timetable_override_handover").InputSchema, map[string]any{
		"overrideId": "tov_1",
		"status":     "maybe",
	}); res.OK {
		t.Fatal("expected respond_timetable_override_handover invalid status to fail schema")
	}
}

func TestExtensionAndHandoverTools_HitlPolicyAndRefreshDomains(t *testing.T) {
	reg := NewDefaultToolRegistry()

	cases := []struct {
		toolName       string
		wantRisk       RiskLevel
		wantDomains    []string
		wantFields     []string
		wantWidgetByFn map[string]string
	}{
		{
			toolName:       "grant_assignment_extensions",
			wantRisk:       RiskWrite,
			wantDomains:    []string{"assignments", "gradebook"},
			wantFields:     []string{"studentIds", "extendedDueAt", "waiveLatePenalty", "reason", "recalculateSubmitted"},
			wantWidgetByFn: map[string]string{"studentIds": "tag_list", "extendedDueAt": "datetime", "waiveLatePenalty": "boolean"},
		},
		{
			toolName:       "revoke_assignment_extensions",
			wantRisk:       RiskWrite,
			wantDomains:    []string{"assignments", "gradebook"},
			wantFields:     []string{"studentIds"},
			wantWidgetByFn: map[string]string{"studentIds": "tag_list"},
		},
		{
			toolName:       "create_timetable_date_override",
			wantRisk:       RiskHighRisk,
			wantDomains:    []string{"attendance", "leaves"},
			wantFields:     []string{"overrideDate", "overrideType", "handoverNote"},
			wantWidgetByFn: map[string]string{"handoverNote": "textarea"},
		},
		{
			toolName:       "swap_timetable_date_overrides",
			wantRisk:       RiskHighRisk,
			wantDomains:    []string{"attendance", "leaves"},
			wantFields:     []string{"slotA", "slotB", "reason"},
			wantWidgetByFn: map[string]string{"slotA": "json", "slotB": "json", "reason": "textarea"},
		},
		{
			toolName:       "respond_timetable_override_handover",
			wantRisk:       RiskWrite,
			wantDomains:    []string{"attendance", "leaves"},
			wantFields:     []string{"status", "declineReason"},
			wantWidgetByFn: map[string]string{"status": "segmented", "declineReason": "textarea"},
		},
		{
			toolName:       "submit_timetable_override_feedback",
			wantRisk:       RiskWrite,
			wantDomains:    []string{"attendance", "leaves"},
			wantFields:     []string{"postClassProgress", "postClassHomework", "postClassNotes"},
			wantWidgetByFn: map[string]string{"postClassProgress": "textarea", "postClassHomework": "textarea", "postClassNotes": "textarea"},
		},
	}

	for _, tc := range cases {
		tool := reg.Get(tc.toolName)
		if tool == nil {
			t.Fatalf("tool %q not found", tc.toolName)
		}
		decision := EvaluateHitlPolicy(tool, map[string]any{})
		if !decision.RequiresConfirmation {
			t.Fatalf("tool %q must require HITL confirmation", tc.toolName)
		}
		if decision.EffectiveRiskLevel != tc.wantRisk {
			t.Fatalf("tool %q: expected risk %s, got %s", tc.toolName, tc.wantRisk, decision.EffectiveRiskLevel)
		}
		if !slices.Equal(decision.RefreshDomains, tc.wantDomains) {
			t.Fatalf("tool %q: expected refreshDomains=%v, got %v", tc.toolName, tc.wantDomains, decision.RefreshDomains)
		}
		byName := make(map[string]EditableField, len(decision.EditableFields))
		for _, f := range decision.EditableFields {
			byName[f.Name] = f
		}
		for _, fn := range tc.wantFields {
			if _, ok := byName[fn]; !ok {
				t.Fatalf("tool %q missing expected editable field %q", tc.toolName, fn)
			}
		}
		for fn, wantWidget := range tc.wantWidgetByFn {
			if got := byName[fn].Widget; got != wantWidget {
				t.Fatalf("tool %q field %q: expected widget %q, got %q", tc.toolName, fn, wantWidget, got)
			}
		}
	}

	// Verify revoke_assignment_extensions confirmation preview explicitly mentions preserving graded scores
	revokePreview, err := reg.Get("revoke_assignment_extensions").BuildConfirmationPreview(
		context.Background(),
		map[string]any{"assignmentId": "asg_1", "studentIds": []any{"stu_1"}},
		&ToolExecutionContext{},
	)
	if err != nil {
		t.Fatalf("revoke preview failed: %v", err)
	}
	if !strings.Contains(revokePreview.Summary, "不会静默改写已评分成绩") {
		t.Fatalf("expected revoke preview summary to state graded scores are preserved, got %q", revokePreview.Summary)
	}

	// Verify respond_timetable_override_handover status enum labels include accepted & declined
	respFields := BuildEditableFields(reg.Get("respond_timetable_override_handover"))
	for _, f := range respFields {
		if f.Name == "status" {
			if f.EnumLabels["accepted"].Zh == "" || f.EnumLabels["declined"].Zh == "" {
				t.Fatalf("expected bilingual enum labels for accepted/declined, got %+v", f.EnumLabels)
			}
		}
	}
}

func TestUIPayloadBuilders_ExtensionAndHandoverFields(t *testing.T) {
	// 1. ClassAssignmentListPayload
	asgArt := BuildClassAssignmentListPayload("cls_1", []map[string]any{
		{
			"id":               "asg_1",
			"classId":          "cls_1",
			"titleZh":          "一次函数练习",
			"dueAt":            "2026-05-10T23:59:00Z",
			"effectiveDueAt":   "2026-05-13T23:59:00Z",
			"originalDueAt":    "2026-05-10T23:59:00Z",
			"isExtended":       true,
			"waiveLatePenalty": true,
			"extensionReason":  "病假",
			"submissionStatus": "pending",
		},
	}, "student", "list")
	asgList, _ := asgArt.UIPayload["assignments"].([]any)
	if len(asgList) != 1 {
		t.Fatalf("expected 1 assignment in payload, got %d", len(asgList))
	}
	firstAsg, _ := asgList[0].(map[string]any)
	if firstAsg["effectiveDueAt"] != "2026-05-13T23:59:00Z" || firstAsg["isExtended"] != true || firstAsg["waiveLatePenalty"] != true || firstAsg["extensionReason"] != "病假" {
		t.Fatalf("ClassAssignmentListPayload missing extension fields: %+v", firstAsg)
	}

	// 2. AssignmentGradingPayload
	gradeArt := BuildAssignmentGradingPayload("asg_1", "一次函数练习", 100, 0, 0, 0, 1, []map[string]any{
		{
			"submissionId":     "sub_1",
			"studentId":        "stu_1",
			"studentName":      "张小明",
			"status":           "pending",
			"effectiveDueAt":   "2026-05-13T23:59:00Z",
			"originalDueAt":    "2026-05-10T23:59:00Z",
			"isExtended":       true,
			"waiveLatePenalty": true,
			"extensionReason":  "竞赛请假",
		},
	})
	subs, _ := toAnySlice(gradeArt.UIPayload["submissions"])
	if len(subs) != 1 {
		t.Fatalf("expected 1 submission in payload, got %d", len(subs))
	}
	firstSub, _ := subs[0].(map[string]any)
	if firstSub["effectiveDueAt"] != "2026-05-13T23:59:00Z" || firstSub["isExtended"] != true || firstSub["extensionReason"] != "竞赛请假" {
		t.Fatalf("AssignmentGradingPayload missing extension fields: %+v", firstSub)
	}

	// 3. StudentLearningHubPayload
	hubArt := BuildStudentLearningHubPayload("张小明", nil, []map[string]any{
		{
			"id":               "asg_1",
			"classId":          "cls_1",
			"titleZh":          "一次函数练习",
			"dueAt":            "2026-05-10T23:59:00Z",
			"effectiveDueAt":   "2026-05-13T23:59:00Z",
			"originalDueAt":    "2026-05-10T23:59:00Z",
			"isExtended":       true,
			"waiveLatePenalty": true,
			"extensionReason":  "病假",
		},
	}, nil, nil, nil)
	hubAsgs, _ := toAnySlice(hubArt.UIPayload["pendingAssignments"])
	if len(hubAsgs) != 1 {
		t.Fatalf("expected 1 pending assignment in hub payload, got %d", len(hubAsgs))
	}
	firstHubAsg, _ := hubAsgs[0].(map[string]any)
	if firstHubAsg["effectiveDueAt"] != "2026-05-13T23:59:00Z" || firstHubAsg["isExtended"] != true {
		t.Fatalf("StudentLearningHubPayload missing extension fields: %+v", firstHubAsg)
	}

	// 4. TimetableOverridesPayload (teacher vs parent role isolation)
	lpID := "lp_01"
	respAt := "2026-05-11T10:00:00Z"
	overrides := []repository.TimetableDateOverride{
		{
			ID:                  "tov_1",
			ClassID:             "cls_1",
			ClassName:           "初二1班",
			OverrideDate:        "2026-05-12",
			OverrideType:        "substitute",
			StartTime:           "08:00",
			EndTime:             "08:45",
			Subject:             "数学",
			TeacherName:         "李老师",
			HandoverStatus:      "accepted",
			HandoverNote:        "重点讲例题3",
			HandoverRespondedAt: &respAt,
			PostClassProgress:   "已讲完例题3",
			LessonPlanID:        &lpID,
		},
	}

	teacherOvArt := BuildTimetableOverridesPayload("cls_1", "2026-05-11", "2026-05-17", overrides, "teacher")
	tOvs, _ := toAnySlice(teacherOvArt.UIPayload["overrides"])
	if len(tOvs) != 1 {
		t.Fatalf("expected 1 override in teacher payload, got %d", len(tOvs))
	}
	tOv, _ := tOvs[0].(map[string]any)
	if tOv["handoverStatus"] != "accepted" || tOv["handoverNote"] != "重点讲例题3" || tOv["postClassProgress"] != "已讲完例题3" || tOv["lessonPlanId"] != "lp_01" {
		t.Fatalf("teacher TimetableOverridesPayload missing handover fields: %+v", tOv)
	}
	tRowActions, _ := toAnySlice(tOv["actions"])
	if len(tRowActions) != 1 {
		t.Fatalf("expected teacher substitute override to expose 1 handover pack action, got %+v", tOv["actions"])
	}

	// Parent payload must NOT include teacher handover pack action
	parentOvArt := BuildTimetableOverridesPayload("stu_1", "2026-05-11", "2026-05-17", overrides, "parent")
	pOvs, _ := toAnySlice(parentOvArt.UIPayload["overrides"])
	pOv, _ := pOvs[0].(map[string]any)
	if _, hasActions := pOv["actions"]; hasActions {
		t.Fatalf("parent TimetableOverridesPayload must not expose teacher handover pack action: %+v", pOv["actions"])
	}

	// Verify serialized size stays within 64 KiB
	raw, err := json.Marshal(teacherOvArt.UIPayload)
	if err != nil || len(raw) > MaxUIPayloadBytes {
		t.Fatalf("invalid UIPayload serialization: err=%v len=%d", err, len(raw))
	}
}

func TestExtensionAndHandoverTools_EndToEndAndGuardrailsPG(t *testing.T) {
	testDSN := strings.TrimSpace(os.Getenv("TEST_DATABASE_URL"))
	if testDSN == "" {
		t.Skip("TEST_DATABASE_URL is not set; skipping PostgreSQL end-to-end test")
	}

	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()

	adminPool, err := db.OpenPostgres(ctx, db.PoolConfig{URL: testDSN, MaxConns: 2, MinConns: 1})
	if err != nil {
		t.Fatalf("OpenPostgres(admin) failed: %v", err)
	}
	defer adminPool.Close()

	schemaName := fmt.Sprintf("test_ext_ho_%d", time.Now().UTC().UnixNano())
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
	asgRepo := repository.NewAssignmentRepository(pool)
	ttRepo := repository.NewTimetableRepository(pool)
	asgSvc := service.NewAssignmentService(asgRepo, classRepo, nil, nil)
	ttSvc := service.NewTimetableService(ttRepo, classRepo)

	bundle := &ServiceBundle{
		Pool:          pool,
		ClassRepo:     classRepo,
		AssignmentSvc: asgSvc,
		TimetableSvc:  ttSvc,
	}

	var classID string
	var owner auth.AuthUser
	if err := pool.QueryRow(ctx, `
		SELECT gc.id, u.id, u.school_id, u.role, u.email, COALESCE(u.display_name, '')
		FROM grades_classes gc
		JOIN users u ON u.id = gc.homeroom_teacher_id
		WHERE gc.school_id = 'sch_triedu_01'
		LIMIT 1`).Scan(&classID, &owner.ID, &owner.SchoolID, &owner.Role, &owner.Email, &owner.DisplayName); err != nil {
		t.Fatalf("failed to find seeded class: %v", err)
	}

	// Find two base slots in the same class on the same day or create two for atomic swap E2E
	slotAID := auth.NewID("tslot", 8)
	slotBID := auth.NewID("tslot", 8)
	subTeacherID := auth.NewID("usr", 8)
	if _, err := pool.Exec(ctx, `
		INSERT INTO users (id, school_id, role, email, display_name, display_name_en)
		VALUES ($1, $2, 'teacher', $3, '代课李老师', 'Sub Li')`,
		subTeacherID, owner.SchoolID, subTeacherID+"@test.local",
	); err != nil {
		t.Fatalf("insert sub teacher failed: %v", err)
	}
	if _, err := pool.Exec(ctx, `
		INSERT INTO class_timetable_slots (id, school_id, class_id, teacher_user_id, day_of_week, period_label, start_time, end_time, subject, room, note)
		VALUES
		  ($1, $3, $4, $5, 'Sat', '第1节', '08:00', '08:45', '数学', '301', ''),
		  ($2, $3, $4, $6, 'Sat', '第2节', '09:00', '09:45', '英语', '301', '')`,
		slotAID, slotBID, owner.SchoolID, classID, owner.ID, subTeacherID,
	); err != nil {
		t.Fatalf("insert timetable slots failed: %v", err)
	}

	reg := NewDefaultToolRegistry()

	// 1. Atomic swap E2E via swap_timetable_date_overrides
	swapRes := reg.Execute(ctx, "swap_timetable_date_overrides", map[string]any{
		"slotA":  map[string]any{"classId": classID, "overrideDate": "2027-01-09", "baseSlotId": slotAID},
		"slotB":  map[string]any{"classId": classID, "overrideDate": "2027-01-09", "baseSlotId": slotBID},
		"reason": "双师教研互换",
	}, ToolExecuteOptions{
		User:      &owner,
		Services:  bundle,
		Confirmed: true,
	})
	swapData, _ := swapRes.Data.(map[string]any)
	if !swapRes.OK || swapData["swapped"] != true {
		t.Fatalf("expected atomic swap to succeed with swapped=true, got %+v", swapRes)
	}

	// 2. Expired substitute override must fail-closed (FORBIDDEN) for assigned substitute teacher
	expiredOvID := auth.NewID("tov", 8)
	if _, err := pool.Exec(ctx, `
		INSERT INTO timetable_date_overrides (
			id, school_id, class_id, override_date, override_type, teacher_user_id,
			period_label, start_time, end_time, subject, room, reason, handover_note, handover_status, created_by
		) VALUES ($1, $2, $3, '2020-01-01', 'substitute', $4, '第3节', '10:00', '10:45', '数学', '301', '请假', '交接备注', 'pending', $5)`,
		expiredOvID, owner.SchoolID, classID, subTeacherID, owner.ID,
	); err != nil {
		t.Fatalf("insert expired override failed: %v", err)
	}

	subUser := &auth.AuthUser{ID: subTeacherID, SchoolID: owner.SchoolID, Role: "teacher", DisplayName: "代课李老师"}
	expiredPackRes := reg.Execute(ctx, "get_timetable_override_handover_pack", map[string]any{
		"overrideId": expiredOvID,
	}, ToolExecuteOptions{User: subUser, Services: bundle})
	if expiredPackRes.OK || expiredPackRes.Audit.ErrorCode != "FORBIDDEN" {
		t.Fatalf("expected expired substitute handover pack to fail-closed with FORBIDDEN, got %+v", expiredPackRes)
	}

	expiredRespRes := reg.Execute(ctx, "respond_timetable_override_handover", map[string]any{
		"overrideId": expiredOvID,
		"status":     "accepted",
	}, ToolExecuteOptions{User: subUser, Services: bundle, Confirmed: true})
	if expiredRespRes.OK || expiredRespRes.Audit.ErrorCode != "FORBIDDEN" {
		t.Fatalf("expected expired substitute handover response to fail-closed with FORBIDDEN, got %+v", expiredRespRes)
	}

	// 3. Cross-school access must be rejected with FORBIDDEN
	otherSchoolTeacher := &auth.AuthUser{ID: "usr_other_sch", SchoolID: "sch_other_999", Role: "teacher"}
	crossSchoolRes := reg.Execute(ctx, "get_timetable_override_handover_pack", map[string]any{
		"overrideId": expiredOvID,
	}, ToolExecuteOptions{User: otherSchoolTeacher, Services: bundle})
	if crossSchoolRes.OK || crossSchoolRes.Audit.ErrorCode != "FORBIDDEN" {
		t.Fatalf("expected cross-school handover pack access to be rejected with FORBIDDEN, got %+v", crossSchoolRes)
	}
}
