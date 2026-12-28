package agent

import (
	"context"
	"testing"

	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
)

func TestNewDefaultToolRegistry_HasAll43Tools(t *testing.T) {
	reg := NewDefaultToolRegistry()
	all := reg.ListAll()
	expected := []string{
		"get_timetable",
		"list_timetable_overrides",
		"create_timetable_date_override",
		"get_child_timetable_overrides",
		"acknowledge_parent_announcement",
		"list_pending_leaves_and_announcements",
		"publish_announcement",
		"remind_unread_parents",
		"list_class_assignments",
		"list_assignment_submissions",
		"get_class_gradebook_analytics",
		"create_class_assignment",
		"grade_assignment_submission",
		"remind_missing_submissions",
		"record_class_attendance",
		"review_leave_request",
		"create_parent_leave_request",
		"get_student_learning_hub",
		"list_due_mistakes",
		"schedule_mistake_review",
		"start_or_resume_socratic_tutor",
		"generate_weak_point_practice",
		"add_student_mistake",
		"get_child_companion_overview",
		"get_child_behavior_praise",
		"get_class_behavior_summary",
		"award_class_behavior",
		"list_class_students_and_parents",
		"send_home_school_message",
		"send_batch_parent_messages",
		"list_and_ack_notifications",
		"query_student_knowledge_graph",
		"search_textbook_curriculum",
		"search_courseware_documents",
		"create_and_save_lesson_plan",
		"get_student_profile_360",
		"get_assignment_question_analytics",
		"search_school_question_bank",
		"list_teacher_comment_templates",
		"get_class_gradebook_weights",
		"collect_questions_to_bank",
		"create_teacher_comment_template",
		"update_class_gradebook_weights",
		"get_class_mistakes_analytics",
		"release_assignment_grades",
		"set_submission_grade_release",
		"upsert_gradebook_cell_exempt",
		"list_recycle_bin_items",
		"restore_recycle_bin_item",
		"render_subject_tool",
	}

	if len(all) != 50 {
		t.Fatalf("expected 50 registered tools, got %d", len(all))
	}
	for _, name := range expected {
		if reg.Get(name) == nil {
			t.Fatalf("expected tool %q to be registered in default registry", name)
		}
	}

	// Verify student-only tools are NOT visible to teacher or parent, and add_student_mistake requires HITL confirmation.
	teacher := &auth.AuthUser{ID: "t-1", Role: "teacher", SchoolID: "sch-1"}
	parent := &auth.AuthUser{ID: "p-1", Role: "parent", SchoolID: "sch-1"}
	student := &auth.AuthUser{ID: "s-1", Role: "student", SchoolID: "sch-1"}
	admin := &auth.AuthUser{ID: "a-1", Role: "admin", SchoolID: "sch-1"}

	// Verify parent role now has exactly 12 tools (8 baseline + 3 Wave #122 tools + render_subject_tool)
	parentTools := reg.ListToolsForUser(parent)
	if len(parentTools) != 12 {
		names := make([]string, 0, len(parentTools))
		for _, pt := range parentTools {
			names = append(names, pt.Name)
		}
		t.Fatalf("expected parent role to have 12 tools, got %d: %v", len(parentTools), names)
	}
	wave122ParentOnly := map[string]bool{
		"get_child_behavior_praise":       true,
		"get_child_timetable_overrides":   true,
		"acknowledge_parent_announcement": true,
	}
	parentVisible := map[string]bool{}
	for _, pt := range parentTools {
		parentVisible[pt.Name] = true
	}
	for name := range wave122ParentOnly {
		if !parentVisible[name] {
			t.Fatalf("expected parent to see Wave #122 tool %q", name)
		}
	}
	for _, u := range []*auth.AuthUser{teacher, student, admin} {
		for _, vt := range reg.ListToolsForUser(u) {
			if wave122ParentOnly[vt.Name] {
				t.Fatalf("role %s must not see parent-only Wave #122 tool %q", u.Role, vt.Name)
			}
		}
	}

	// Verify HITL policy for Wave #122 parent tools
	if p := EvaluateHitlPolicy(reg.Get("get_child_behavior_praise"), map[string]any{}); p.RequiresConfirmation || p.EffectiveRiskLevel != RiskRead {
		t.Fatalf("expected get_child_behavior_praise to be read-only without confirmation, got %+v", p)
	}
	if p := EvaluateHitlPolicy(reg.Get("get_child_timetable_overrides"), map[string]any{}); p.RequiresConfirmation || p.EffectiveRiskLevel != RiskRead {
		t.Fatalf("expected get_child_timetable_overrides to be read-only without confirmation, got %+v", p)
	}
	ackPolicy := EvaluateHitlPolicy(reg.Get("acknowledge_parent_announcement"), map[string]any{
		"announcementId": "ann_01",
	})
	if !ackPolicy.RequiresConfirmation || ackPolicy.EffectiveRiskLevel != RiskWrite {
		t.Fatalf("expected acknowledge_parent_announcement to require write confirmation, got %+v", ackPolicy)
	}
	if len(ackPolicy.EditableFields) == 0 {
		t.Fatalf("expected acknowledge_parent_announcement to expose editable fields")
	}
	studentOnly := map[string]bool{
		"start_or_resume_socratic_tutor": true,
		"generate_weak_point_practice":   true,
		"add_student_mistake":            true,
	}
	for _, u := range []*auth.AuthUser{teacher, parent} {
		for _, vt := range reg.ListToolsForUser(u) {
			if studentOnly[vt.Name] {
				t.Fatalf("role %s must not see student-only tool %q", u.Role, vt.Name)
			}
		}
	}

	// Verify 5 new teacher tools are visible to teacher/admin and NOT visible to student/parent
	newTeacherTools := map[string]bool{
		"list_class_students_and_parents":       true,
		"list_assignment_submissions":           true,
		"list_pending_leaves_and_announcements": true,
		"create_and_save_lesson_plan":           true,
		"get_class_gradebook_analytics":         true,
	}
	teacherVisible := map[string]bool{}
	for _, vt := range reg.ListToolsForUser(teacher) {
		teacherVisible[vt.Name] = true
	}
	for name := range newTeacherTools {
		if !teacherVisible[name] {
			t.Fatalf("expected teacher to see new tool %q", name)
		}
	}
	for _, u := range []*auth.AuthUser{student, parent} {
		for _, vt := range reg.ListToolsForUser(u) {
			if newTeacherTools[vt.Name] {
				t.Fatalf("role %s must not see teacher tool %q", u.Role, vt.Name)
			}
		}
	}

	// Verify create_and_save_lesson_plan requires HITL confirmation
	lpPolicy := EvaluateHitlPolicy(reg.Get("create_and_save_lesson_plan"), map[string]any{
		"subject": "数学",
		"topic":   "一次函数与图像",
	})
	if !lpPolicy.RequiresConfirmation || lpPolicy.EffectiveRiskLevel != RiskWrite {
		t.Fatalf("expected create_and_save_lesson_plan to require write confirmation, got %+v", lpPolicy)
	}
	if len(lpPolicy.EditableFields) == 0 {
		t.Fatalf("expected create_and_save_lesson_plan to expose editable fields")
	}

	addPolicy := EvaluateHitlPolicy(reg.Get("add_student_mistake"), map[string]any{
		"subject":        "数学",
		"knowledgePoint": "二次函数",
		"questionText":   "求顶点坐标",
	})
	if !addPolicy.RequiresConfirmation || addPolicy.EffectiveRiskLevel != RiskWrite {
		t.Fatalf("expected add_student_mistake to require write confirmation, got %+v", addPolicy)
	}
}

func TestEnrichToolArgsFromContext(t *testing.T) {
	reg := NewDefaultToolRegistry()
	teacher := &auth.AuthUser{ID: "t-1", Role: "teacher", SchoolID: "sch-1"}
	parent := &auth.AuthUser{ID: "p-1", Role: "parent", SchoolID: "sch-1"}

	// Auto-fill classId for teacher tool from AgentContext
	gbTool := reg.Get("get_class_gradebook_analytics")
	enriched, _ := enrichToolArgsFromContext(gbTool, map[string]any{}, &ai.AgentContextPayload{
		Role:    "teacher",
		ClassID: "cls-8a",
	}, teacher).(map[string]any)
	if enriched["classId"] != "cls-8a" {
		t.Fatalf("expected classId=cls-8a from AgentContext, got %+v", enriched)
	}

	// Do not overwrite explicit classId
	explicit, _ := enrichToolArgsFromContext(gbTool, map[string]any{"classId": "cls-9b"}, &ai.AgentContextPayload{
		Role:    "teacher",
		ClassID: "cls-8a",
	}, teacher).(map[string]any)
	if explicit["classId"] != "cls-9b" {
		t.Fatalf("expected explicit classId=cls-9b to be preserved, got %+v", explicit)
	}

	// Auto-fill studentId for parent tool from AgentContext
	compTool := reg.Get("get_child_companion_overview")
	pEnriched, _ := enrichToolArgsFromContext(compTool, map[string]any{}, &ai.AgentContextPayload{
		Role:      "parent",
		StudentID: "stu-child-1",
		Entities: []ai.AgentFocusedEntity{
			{Type: "student", ID: "stu-child-1", Label: "子女A"},
		},
	}, parent).(map[string]any)
	if pEnriched["studentId"] != "stu-child-1" {
		t.Fatalf("expected studentId=stu-child-1 from AgentContext, got %+v", pEnriched)
	}

	// Do not auto-fill studentId when sanitized AgentContext cleared invalid StudentID
	pCleared, _ := enrichToolArgsFromContext(compTool, map[string]any{}, &ai.AgentContextPayload{
		Role:      "parent",
		StudentID: "",
	}, parent).(map[string]any)
	if _, exists := pCleared["studentId"]; exists {
		t.Fatalf("expected no studentId auto-filled when sanitized StudentID is empty, got %+v", pCleared)
	}

	// Defense-in-depth: do not mix childA studentId with a conflicting childB focused student entity
	pMismatch, _ := enrichToolArgsFromContext(compTool, map[string]any{}, &ai.AgentContextPayload{
		Role:      "parent",
		StudentID: "stu-child-a",
		Entities: []ai.AgentFocusedEntity{
			{Type: "student", ID: "stu-child-b", Label: "子女B"},
		},
	}, parent).(map[string]any)
	if _, exists := pMismatch["studentId"]; exists {
		t.Fatalf("expected studentId auto-fill blocked when focused student entity mismatches StudentID, got %+v", pMismatch)
	}
}

func TestValidateJSONSchema(t *testing.T) {
	schema := JSONSchema{
		Type:                 "object",
		AdditionalProperties: new(false),
		Required:             []string{"title", "score", "tags"},
		Properties: map[string]*JSONSchema{
			"title": {
				Type:      "string",
				MinLength: new(2),
				MaxLength: new(20),
			},
			"score": {
				Type:    "number",
				Minimum: new(0.0),
				Maximum: new(100.0),
			},
			"priority": {
				Type: "string",
				Enum: []any{"normal", "urgent"},
			},
			"date": {
				Type:    "string",
				Pattern: `^\d{4}-\d{2}-\d{2}$`,
			},
			"tags": {
				Type:     "array",
				MinItems: new(1),
				MaxItems: new(3),
				Items: &JSONSchema{
					Type:      "string",
					MinLength: new(1),
				},
			},
		},
	}

	okRes := ValidateJSONSchema(schema, map[string]any{
		"title":    "期中通知",
		"score":    95.5,
		"priority": "urgent",
		"date":     "2026-04-20",
		"tags":     []any{"math"},
	})
	if !okRes.OK {
		t.Fatalf("expected valid payload to pass, got errors: %+v", okRes.Errors)
	}

	badRes := ValidateJSONSchema(schema, map[string]any{
		"title":    "a",
		"score":    120,
		"priority": "invalid",
		"date":     "2026/04/20",
		"tags":     []any{},
		"extraKey": true,
	})
	if badRes.OK {
		t.Fatalf("expected invalid payload to fail schema validation")
	}
	if len(badRes.Errors) < 5 {
		t.Fatalf("expected multiple validation issues, got %d: %+v", len(badRes.Errors), badRes.Errors)
	}
}

func TestRBAC_VisibilityAndExecutionGuard(t *testing.T) {
	reg := NewDefaultToolRegistry()
	student := &auth.AuthUser{ID: "stu-1", Role: "student", SchoolID: "sch-1", DisplayName: "小明"}

	studentTools := reg.ListToolsForUser(student)
	for _, tool := range studentTools {
		if tool.Name == "publish_announcement" || tool.Name == "grade_assignment_submission" || tool.Name == "create_class_assignment" {
			t.Fatalf("student must not see teacher-only tool %q", tool.Name)
		}
	}

	res := reg.Execute(context.Background(), "publish_announcement", map[string]any{
		"titleZh": "越权公告",
		"bodyZh":  "测试越权调用",
	}, ToolExecuteOptions{
		User: student,
	})
	if res.OK || res.Status != "error" || res.Audit.ErrorCode != "FORBIDDEN" {
		t.Fatalf("expected FORBIDDEN for student calling publish_announcement, got: %+v", res)
	}
	if res.Card.CardID == "" {
		t.Fatalf("expected non-empty CardID on error card")
	}

	// Teacher attempting school-wide publish_announcement (empty classId) must be rejected in Guard
	teacher := &auth.AuthUser{ID: "t-1", Role: "teacher", SchoolID: "sch-1", DisplayName: "王老师"}
	pubTool := reg.Get("publish_announcement")
	if pubTool == nil || pubTool.Guard == nil {
		t.Fatalf("expected publish_announcement to have Guard")
	}
	if err := pubTool.Guard(context.Background(), map[string]any{
		"titleZh": "全校通知",
		"bodyZh":  "非管理员越权测试",
	}, &ToolExecutionContext{User: teacher}); err == nil {
		t.Fatalf("expected teacher school-wide publish_announcement to be rejected by Guard")
	}

	// AssertSameSchool must fail closed on nil user, empty user.SchoolID, empty targetSchoolID, or mismatch
	if err := AssertSameSchool(nil, "sch-1", "班级"); err == nil {
		t.Fatalf("expected error for nil user")
	}
	if err := AssertSameSchool(&auth.AuthUser{ID: "u1", SchoolID: ""}, "sch-1", "班级"); err == nil {
		t.Fatalf("expected error for empty user.SchoolID")
	}
	if err := AssertSameSchool(&auth.AuthUser{ID: "u1", SchoolID: "sch-1"}, "", "班级"); err == nil {
		t.Fatalf("expected error for empty targetSchoolID")
	}
	if err := AssertSameSchool(&auth.AuthUser{ID: "u1", SchoolID: "sch-1"}, "sch-2", "班级"); err == nil {
		t.Fatalf("expected error for cross-school mismatch")
	}
	if err := AssertSameSchool(&auth.AuthUser{ID: "u1", SchoolID: "sch-1"}, "sch-1", "班级"); err != nil {
		t.Fatalf("expected same school to pass, got %v", err)
	}
}

func TestHITLPolicy_DynamicRiskAndEditableWhitelist(t *testing.T) {
	reg := NewDefaultToolRegistry()

	// 1. Read tool auto-executes
	readPolicy := EvaluateHitlPolicy(reg.Get("get_timetable"), map[string]any{})
	if readPolicy.RequiresConfirmation || readPolicy.EffectiveRiskLevel != RiskRead {
		t.Fatalf("expected get_timetable to auto-execute, got %+v", readPolicy)
	}

	// 2. list_and_ack_notifications split: list -> read, ackNotificationId/markAllRead -> write
	notifTool := reg.Get("list_and_ack_notifications")
	listPolicy := EvaluateHitlPolicy(notifTool, map[string]any{"unreadOnly": true})
	if listPolicy.RequiresConfirmation || listPolicy.EffectiveRiskLevel != RiskRead {
		t.Fatalf("expected list_and_ack_notifications(list) to be read/auto, got %+v", listPolicy)
	}
	ackPolicy := EvaluateHitlPolicy(notifTool, map[string]any{"ackNotificationId": "n-1"})
	if !ackPolicy.RequiresConfirmation || ackPolicy.EffectiveRiskLevel != RiskWrite {
		t.Fatalf("expected list_and_ack_notifications(ackNotificationId) to require confirmation, got %+v", ackPolicy)
	}

	// 3. publish_announcement: with classId -> write, without classId (school-wide) -> high_risk
	pubTool := reg.Get("publish_announcement")
	classPolicy := EvaluateHitlPolicy(pubTool, map[string]any{"classId": "c-1", "titleZh": "t", "bodyZh": "c"})
	if !classPolicy.RequiresConfirmation || classPolicy.EffectiveRiskLevel != RiskWrite {
		t.Fatalf("expected class announcement to be write+confirm, got %+v", classPolicy)
	}
	schoolPolicy := EvaluateHitlPolicy(pubTool, map[string]any{"titleZh": "t", "bodyZh": "c"})
	if !schoolPolicy.RequiresConfirmation || schoolPolicy.EffectiveRiskLevel != RiskHighRisk {
		t.Fatalf("expected school announcement to elevate to high_risk, got %+v", schoolPolicy)
	}

	// 4. Editable field whitelist enforcement
	editableFields := BuildEditableFields(pubTool)
	okMerge := ValidateAndMergeEditedParams(
		map[string]any{"classId": "c-1", "titleZh": "原标题", "bodyZh": "原内容"},
		map[string]any{"titleZh": "新标题", "priority": "urgent"},
		editableFields,
	)
	if !okMerge.OK {
		t.Fatalf("expected whitelisted edits to succeed, got: %+v", okMerge)
	}
	if okMerge.MergedParams["titleZh"] != "新标题" || okMerge.MergedParams["priority"] != "urgent" {
		t.Fatalf("unexpected merged params: %+v", okMerge.MergedParams)
	}

	badMerge := ValidateAndMergeEditedParams(
		map[string]any{"classId": "c-1", "titleZh": "原标题", "bodyZh": "原内容"},
		map[string]any{"nonEditableField": "hack"},
		editableFields,
	)
	if badMerge.OK || len(badMerge.DisallowedFields) == 0 {
		t.Fatalf("expected non-editable field to be rejected, got: %+v", badMerge)
	}
}

func TestToolRegistry_ExecuteConfirmationGate(t *testing.T) {
	executed := false
	reg := NewToolRegistry()
	reg.Register(&ToolDefinition{
		Name:                 "demo_high_risk",
		Description:          "Demo high risk tool",
		Category:             CategoryTimetableAnnouncement,
		AllowedRoles:         []string{"teacher"},
		RiskLevel:            RiskHighRisk,
		RequiresConfirmation: true,
		InputSchema: JSONSchema{
			Type:     "object",
			Required: []string{"title"},
			Properties: map[string]*JSONSchema{
				"title": {Type: "string", MinLength: new(1)},
			},
		},
		Execute: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) (ToolHandlerResult, error) {
			executed = true
			return ToolHandlerResult{
				CardType: "announcement",
				Title:    "已执行",
				Summary:  "执行成功",
			}, nil
		},
	})

	teacher := &auth.AuthUser{ID: "t-1", Role: "teacher", SchoolID: "sch-1", DisplayName: "张老师"}
	pendingRes := reg.Execute(context.Background(), "demo_high_risk", map[string]any{"title": "重要通知"}, ToolExecuteOptions{
		User:      teacher,
		Confirmed: false,
	})
	if pendingRes.Status != "pending_confirmation" || executed {
		t.Fatalf("expected pending_confirmation without executing handler, got status=%s executed=%v", pendingRes.Status, executed)
	}

	okRes := reg.Execute(context.Background(), "demo_high_risk", map[string]any{"title": "重要通知"}, ToolExecuteOptions{
		User:      teacher,
		Confirmed: true,
	})
	if !okRes.OK || okRes.Status != "ok" || !executed {
		t.Fatalf("expected confirmed execution to succeed, got %+v executed=%v", okRes, executed)
	}
}
