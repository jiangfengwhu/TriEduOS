package agent

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"testing"

	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
)

func TestSanitizeUIPayload_RedactsSecretsAndCapsSize(t *testing.T) {
	raw := map[string]any{
		"safeKey":     "ok",
		"apiKey":      "sk-secret-123",
		"accessToken": "tok-abc",
		"nested": map[string]any{
			"password": "hunter2",
			"title":    "kept",
		},
	}
	cleaned := SanitizeUIPayload(raw)
	if cleaned["safeKey"] != "ok" {
		t.Fatalf("expected safeKey preserved, got %+v", cleaned)
	}
	if _, exists := cleaned["apiKey"]; exists {
		t.Fatalf("expected apiKey stripped")
	}
	if _, exists := cleaned["accessToken"]; exists {
		t.Fatalf("expected accessToken stripped")
	}
	nested, _ := cleaned["nested"].(map[string]any)
	if _, exists := nested["password"]; exists {
		t.Fatalf("expected nested password stripped")
	}
	if nested["title"] != "kept" {
		t.Fatalf("expected nested title kept, got %+v", nested)
	}

	// Oversized payload (> 64KB)
	huge := strings.Repeat("A", 70*1024)
	capped := SanitizeUIPayload(map[string]any{
		"blob": huge,
	})
	b, _ := json.Marshal(capped)
	if len(b) > MaxUIPayloadBytes {
		t.Fatalf("expected sanitized payload <= %d bytes, got %d", MaxUIPayloadBytes, len(b))
	}
	if capped["truncated"] != true {
		t.Fatalf("expected truncated=true for oversized payload, got %+v", capped)
	}
}

func TestToolRegistry_PropagatesGenerativeUIFieldsAndKeepsLLMSummaryCompact(t *testing.T) {
	reg := NewToolRegistry()
	reg.Register(&ToolDefinition{
		Name:         "demo_gen_ui_tool",
		Description:  "demo tool",
		Category:     CategoryAssignmentGrading,
		AllowedRoles: []string{"teacher"},
		RiskLevel:    RiskRead,
		InputSchema:  JSONSchema{Type: "object"},
		Execute: func(_ context.Context, _ map[string]any, _ *ToolExecutionContext) (ToolHandlerResult, error) {
			return ToolHandlerResult{
				CardType:    "demo",
				UIComponent: "gradebook_distribution_chart",
				UIPayload: map[string]any{
					"secretMarker": "SHOULD_NOT_BE_IN_LLM_SUMMARY",
					"apiKey":       "must-be-stripped",
					"bands":        []map[string]any{{"key": "90+", "count": 5}},
				},
				Title:   "演示卡片",
				Summary: "精简摘要",
				FollowUpChips: []ResultCardFollowUpChip{
					{ID: "c1", Label: "继续分析", Prompt: "请继续分析"},
				},
			}, nil
		},
	})

	teacher := &auth.AuthUser{ID: "t1", Role: "teacher", SchoolID: "s1"}
	res := reg.Execute(context.Background(), "demo_gen_ui_tool", map[string]any{}, ToolExecuteOptions{
		User: teacher,
	})
	if !res.OK {
		t.Fatalf("expected OK, got %+v", res)
	}
	if res.Card.CardID == "" {
		t.Fatalf("expected non-empty cardId")
	}
	if res.Card.SchemaVersion != DefaultResultCardSchemaVersion {
		t.Fatalf("expected schemaVersion=%s, got %q", DefaultResultCardSchemaVersion, res.Card.SchemaVersion)
	}
	if res.Card.UIComponent != "gradebook_distribution_chart" {
		t.Fatalf("expected uiComponent propagated, got %q", res.Card.UIComponent)
	}
	if _, hasKey := res.Card.UIPayload["apiKey"]; hasKey {
		t.Fatalf("expected sensitive key stripped from uiPayload")
	}
	if len(res.Card.FollowUpChips) != 1 || res.Card.FollowUpChips[0].Label != "继续分析" {
		t.Fatalf("expected followUpChips propagated, got %+v", res.Card.FollowUpChips)
	}
	if strings.Contains(res.LLMSummary, "SHOULD_NOT_BE_IN_LLM_SUMMARY") {
		t.Fatalf("expected BuildCompactLLMSummary to exclude uiPayload, got %q", res.LLMSummary)
	}
}

func TestBuildTimetableConflictPayload(t *testing.T) {
	slots := []repository.TimetableSlot{
		{
			ID:            "slot_1",
			ClassID:       "cls_1",
			ClassName:     "高一1班",
			TeacherUserID: "t_1",
			TeacherName:   "王老师",
			DayOfWeek:     "Mon",
			StartTime:     "08:00",
			EndTime:       "08:45",
			Subject:       "数学",
			Room:          "101",
		},
		{
			ID:            "slot_2",
			ClassID:       "cls_2",
			ClassName:     "高一2班",
			TeacherUserID: "t_1",
			TeacherName:   "王老师",
			DayOfWeek:     "Mon",
			StartTime:     "08:15",
			EndTime:       "09:00",
			Subject:       "数学",
			Room:          "101",
		},
	}

	art := BuildTimetableConflictPayload(slots, "teacher")
	if art.UIComponent != UIComponentTimetableConflictPreview {
		t.Fatalf("unexpected uiComponent: %q", art.UIComponent)
	}
	if art.ConflictCount < 2 {
		t.Fatalf("expected teacher + room conflicts (>=2), got %d", art.ConflictCount)
	}
	byType, _ := art.UIPayload["conflictsByType"].(map[string][]map[string]any)
	if len(byType["teacher"]) == 0 || len(byType["room"]) == 0 {
		t.Fatalf("expected both teacher and room conflicts, got %+v", byType)
	}
	if len(art.Actions) < 2 {
		t.Fatalf("expected teacher to receive manage + reschedule actions, got %+v", art.Actions)
	}

	// Empty state & student role (no teacher/admin actions)
	emptyArt := BuildTimetableConflictPayload(nil, "student")
	if emptyArt.ConflictCount != 0 {
		t.Fatalf("expected 0 conflicts for empty slots, got %d", emptyArt.ConflictCount)
	}
	if len(emptyArt.Actions) != 0 {
		t.Fatalf("expected student to receive no admin actions, got %+v", emptyArt.Actions)
	}
}

func TestBuildKnowledgeGraphMiniPayload_RoleGatingAndEdges(t *testing.T) {
	graph := map[string]any{
		"nodes": []repository.KnowledgeNodeRow{
			{ID: "n1", NameZh: "一次函数", SubjectZh: "数学", PKnow: 0.35, MasteryBand: "weak", Attempts: 5, CorrectCnt: 1},
			{ID: "n2", NameZh: "一元一次方程", SubjectZh: "数学", PKnow: 0.42, MasteryBand: "weak", Attempts: 4, CorrectCnt: 2},
			{ID: "n3", NameZh: "实数运算", SubjectZh: "数学", PKnow: 0.91, MasteryBand: "mastered", Attempts: 8, CorrectCnt: 8},
		},
		"edges": []repository.KnowledgeEdgeRow{
			{ID: "e1", SourceNodeID: "n2", TargetNodeID: "n1", RelationType: "prerequisite"},
		},
		"weakPrerequisites": map[string][]string{
			"n1": {"n2"},
		},
	}

	stuArt := BuildKnowledgeGraphMiniPayload("stu_1", "张小明", "math", graph, "student")
	if stuArt.UIComponent != UIComponentKnowledgeGraphMini {
		t.Fatalf("unexpected uiComponent: %q", stuArt.UIComponent)
	}
	edges, _ := stuArt.UIPayload["edges"].([]map[string]any)
	if len(edges) != 1 || edges[0]["sourceNodeId"] != "n2" || edges[0]["targetNodeId"] != "n1" {
		t.Fatalf("expected prerequisite edge preserved, got %+v", edges)
	}
	hasPractice, hasTutor := false, false
	for _, a := range stuArt.Actions {
		if a.Kind == "invoke_tool" {
			if a.Payload["toolName"] == "generate_weak_point_practice" {
				hasPractice = true
			}
			if a.Payload["toolName"] == "start_or_resume_socratic_tutor" {
				hasTutor = true
			}
		}
	}
	if !hasPractice || !hasTutor {
		t.Fatalf("expected student to have practice and tutor invoke_tool actions, got %+v", stuArt.Actions)
	}

	// Teacher and parent must NOT receive student-only invoke_tool actions
	for _, role := range []string{"teacher", "parent"} {
		art := BuildKnowledgeGraphMiniPayload("stu_1", "张小明", "math", graph, role)
		for _, a := range art.Actions {
			if a.Kind == "invoke_tool" {
				t.Fatalf("role %s must not receive student-only invoke_tool action: %+v", role, a)
			}
		}
	}
}

func TestBuildApprovalAndReminderPayload(t *testing.T) {
	ack2, total5 := 2, 5
	ack5 := 5
	leaves := []repository.LeaveRequest{
		{ID: "lv_1", StudentID: "s1", StudentName: "李华", LeaveType: "sick", StartDate: "2026-05-01", EndDate: "2026-05-02", Reason: "发烧", Status: "pending"},
		{ID: "lv_2", StudentID: "s2", StudentName: "王芳", LeaveType: "personal", StartDate: "2026-05-01", EndDate: "2026-05-01", Reason: "家里有事", Status: "approved"},
	}
	anns := []repository.AnnouncementItem{
		{ID: "ann_1", TitleZh: "期中家长会通知", Priority: "urgent", AcknowledgedCount: &ack2, TargetParentCount: &total5},
		{ID: "ann_2", TitleZh: "运动会安排", Priority: "normal", AcknowledgedCount: &ack5, TargetParentCount: &total5},
	}

	art := BuildApprovalAndReminderPayload("cls_1", "all", leaves, anns)
	if art.UIComponent != UIComponentApprovalAndReminderList {
		t.Fatalf("unexpected uiComponent: %q", art.UIComponent)
	}
	pLeaves, _ := art.UIPayload["leaves"].([]map[string]any)
	if len(pLeaves) != 2 {
		t.Fatalf("expected 2 leaves, got %d", len(pLeaves))
	}
	lv1Actions, _ := pLeaves[0]["actions"].([]ResultCardAction)
	if len(lv1Actions) != 2 || lv1Actions[0].Payload["toolName"] != "review_leave_request" {
		t.Fatalf("expected pending leave to have approve & reject actions, got %+v", pLeaves[0]["actions"])
	}
	for _, act := range lv1Actions {
		if _, hasPrompt := act.Payload["prompt"]; hasPrompt {
			t.Fatalf("invoke_tool action must not contain prompt field: %+v", act.Payload)
		}
		args, _ := act.Payload["args"].(map[string]any)
		if args["classId"] != "cls_1" {
			t.Fatalf("expected review_leave_request args to include classId=cls_1, got %+v", args)
		}
	}
	if _, hasActions := pLeaves[1]["actions"]; hasActions {
		t.Fatalf("expected approved leave NOT to have review actions, got %+v", pLeaves[1]["actions"])
	}

	pAnns, _ := art.UIPayload["announcements"].([]map[string]any)
	ann1Actions, _ := pAnns[0]["actions"].([]ResultCardAction)
	if len(ann1Actions) != 1 || ann1Actions[0].Payload["toolName"] != "remind_unread_parents" {
		t.Fatalf("expected unread announcement to have remind action, got %+v", pAnns[0]["actions"])
	}
	if _, hasActions := pAnns[1]["actions"]; hasActions {
		t.Fatalf("expected fully read announcement NOT to have remind action, got %+v", pAnns[1]["actions"])
	}
}

func TestBuildGradebookDistributionPayload_NormalAndTruncation(t *testing.T) {
	atRisk := make([]map[string]any, 0, 20)
	for i := range 20 {
		atRisk = append(atRisk, map[string]any{
			"studentId":   fmt.Sprintf("stu_%d", i),
			"displayName": fmt.Sprintf("学生%d", i),
			"average":     52.5,
			"trend":       "down",
		})
	}
	art := BuildGradebookDistributionPayload(
		"cls_8a", "初二1班", 40, 40,
		78.5, 80.0, 82.5, 95.0, 60.0,
		10, 12, 11, 7,
		atRisk,
		[]any{map[string]any{"knowledgePoint": "二次函数", "errorRate": 0.45}},
	)
	if art.UIComponent != UIComponentGradebookDistribution {
		t.Fatalf("unexpected uiComponent: %q", art.UIComponent)
	}
	bands, _ := art.UIPayload["bands"].([]map[string]any)
	if len(bands) != 4 {
		t.Fatalf("expected 4 score bands, got %d", len(bands))
	}
	if bands[0]["key"] != "90+" || bands[0]["count"] != 10 || bands[0]["percent"] != 25.0 {
		t.Fatalf("unexpected 90+ band: %+v", bands[0])
	}
	riskOut, _ := art.UIPayload["atRiskStudents"].([]map[string]any)
	if len(riskOut) != maxPayloadAtRiskStudents {
		t.Fatalf("expected atRiskStudents capped at %d, got %d", maxPayloadAtRiskStudents, len(riskOut))
	}
	if art.UIPayload["truncated"] != true {
		t.Fatalf("expected truncated=true when atRiskStudents exceeds cap")
	}
	if _, ok := riskOut[0]["action"].(ResultCardAction); !ok {
		t.Fatalf("expected drill-down action on at-risk student, got %+v", riskOut[0])
	}
}

func TestBuildPracticeAndMistakePayload_BothModesAndNoPrompts(t *testing.T) {
	// 1. Practice mode
	prac := BuildPracticeAndMistakePayload("practice", "math", "一次函数", "prac_1", []map[string]any{
		{
			"id":              "q1",
			"prompt":          "已知 y = 2x + 1，求 x=3 时 y 的值。",
			"options":         []any{"A. 5", "B. 7", "C. 9"},
			"hint":            "把 x=3 代入解析式",
			"referenceAnswer": "B",
			"explanation":     "2*3+1=7",
			"type":            "multiple-choice",
		},
	}, nil)
	if prac.UIComponent != UIComponentPracticeAndMistake {
		t.Fatalf("expected uiComponent=%s, got %q", UIComponentPracticeAndMistake, prac.UIComponent)
	}
	if prac.UIPayload["mode"] != "practice" {
		t.Fatalf("expected mode=practice, got %+v", prac.UIPayload["mode"])
	}
	questions, _ := prac.UIPayload["questions"].([]map[string]any)
	if len(questions) != 1 || questions[0]["referenceAnswer"] != "B" {
		t.Fatalf("unexpected practice questions: %+v", questions)
	}
	addAct, ok := questions[0]["addMistakeAction"].(ResultCardAction)
	if !ok || addAct.Kind != "invoke_tool" || addAct.Payload["toolName"] != "add_student_mistake" {
		t.Fatalf("expected add_student_mistake invoke_tool action, got %+v", questions[0]["addMistakeAction"])
	}
	if _, hasPrompt := addAct.Payload["prompt"]; hasPrompt {
		t.Fatalf("addMistakeAction must not contain prompt")
	}

	// 2. Mistake review mode
	rev := BuildPracticeAndMistakePayload("mistake_review", "math", "", "", nil, []map[string]any{
		{
			"id":             "mk_1",
			"subject":        "math",
			"knowledgePoint": "二次函数",
			"questionText":   "求抛物线顶点坐标",
			"errorReason":    "配方符号出错",
			"dueAt":          "2026-05-01T00:00:00Z",
		},
	})
	if rev.UIComponent != UIComponentPracticeAndMistake || rev.UIPayload["mode"] != "mistake_review" {
		t.Fatalf("unexpected mistake_review payload: %+v", rev)
	}
	mistakes, _ := rev.UIPayload["mistakes"].([]map[string]any)
	if len(mistakes) != 1 {
		t.Fatalf("expected 1 mistake, got %d", len(mistakes))
	}
	ratings, _ := mistakes[0]["ratingActions"].([]ResultCardAction)
	if len(ratings) != 4 {
		t.Fatalf("expected 4 spaced-review rating actions, got %d", len(ratings))
	}
	for _, r := range ratings {
		if r.Kind != "invoke_tool" || r.Payload["toolName"] != "schedule_mistake_review" {
			t.Fatalf("unexpected rating action: %+v", r)
		}
		if _, hasPrompt := r.Payload["prompt"]; hasPrompt {
			t.Fatalf("rating action must not contain prompt")
		}
	}
}

func TestBuildAssignmentGradingPayload_CountsAIFieldsAndActions(t *testing.T) {
	score92 := 92.0
	ai85 := 85.0
	art := BuildAssignmentGradingPayload(
		"asg_1",
		"二次函数专题",
		100,
		1, 1, 1, 1,
		[]map[string]any{
			{
				"submissionId":     "sub_1",
				"studentId":        "stu_1",
				"studentName":      "林小星",
				"status":           "submitted",
				"aiSuggestedScore": ai85,
				"aiFeedback":       "配方准确，建议补充对称轴说明。",
				"submittedAt":      "2026-05-01T10:00:00Z",
			},
			{
				"submissionId": "sub_2",
				"studentId":    "stu_2",
				"studentName":  "陈小宇",
				"status":       "graded",
				"score":        score92,
			},
			{
				"submissionId": "sub_3",
				"studentId":    "stu_3",
				"studentName":  "周小安",
				"status":       "returned",
				"returnReason": "缺少验算步骤",
			},
			{
				"studentId":   "stu_4",
				"studentName": "沈小禾",
				"status":      "pending",
			},
		},
	)
	if art.UIComponent != UIComponentAssignmentGrading {
		t.Fatalf("expected uiComponent=%s, got %q", UIComponentAssignmentGrading, art.UIComponent)
	}
	counts, _ := art.UIPayload["counts"].(map[string]any)
	if counts["submitted"] != 1 || counts["graded"] != 1 || counts["returned"] != 1 || counts["pending"] != 1 {
		t.Fatalf("unexpected counts: %+v", counts)
	}
	subs, _ := art.UIPayload["submissions"].([]map[string]any)
	if len(subs) != 4 {
		t.Fatalf("expected 4 submissions, got %d", len(subs))
	}
	if subs[0]["aiSuggestedScore"] != ai85 || subs[0]["aiFeedback"] != "配方准确，建议补充对称轴说明。" {
		t.Fatalf("expected AI grading fields preserved on submission, got %+v", subs[0])
	}
	subActions, _ := subs[0]["actions"].([]ResultCardAction)
	if len(subActions) < 2 {
		t.Fatalf("expected adopt AI / grade / return actions on submitted item, got %+v", subActions)
	}
	for _, a := range subActions {
		if _, hasPrompt := a.Payload["prompt"]; hasPrompt {
			t.Fatalf("submission action must not contain prompt")
		}
	}
	hasRemind := false
	for _, a := range art.Actions {
		if a.Kind == "invoke_tool" && a.Payload["toolName"] == "remind_missing_submissions" {
			hasRemind = true
			if _, hasPrompt := a.Payload["prompt"]; hasPrompt {
				t.Fatalf("remind action must not contain prompt")
			}
		}
	}
	if !hasRemind {
		t.Fatalf("expected remind_missing_submissions action when pending > 0, got %+v", art.Actions)
	}
}

func TestSanitizeUIPayload_TypedStructSliceRedactsAndTruncatesSmoothly(t *testing.T) {
	type nestedCredential struct {
		Password string `json:"password"`
		Hint     string `json:"hint"`
	}
	type typedItem struct {
		ID          string           `json:"id"`
		Title       string           `json:"title"`
		APIKey      string           `json:"apiKey"`
		AccessToken string           `json:"access_token"`
		Nested      nestedCredential `json:"nested"`
	}

	cleaned := SanitizeUIPayload(map[string]any{
		"items": []typedItem{
			{
				ID:          "q1",
				Title:       "二次函数",
				APIKey:      "sk-leaked-1",
				AccessToken: "tok-leaked-2",
				Nested: nestedCredential{
					Password: "secret-password",
					Hint:     "safe-hint",
				},
			},
		},
	})
	if cleaned == nil {
		t.Fatalf("expected non-nil sanitized payload for typed slice")
	}
	items, ok := cleaned["items"].([]any)
	if !ok || len(items) != 1 {
		t.Fatalf("expected items normalized to []any of len 1, got %T %+v", cleaned["items"], cleaned["items"])
	}
	first, ok := items[0].(map[string]any)
	if !ok {
		t.Fatalf("expected normalized item map[string]any, got %T", items[0])
	}
	if first["id"] != "q1" || first["title"] != "二次函数" {
		t.Fatalf("expected safe fields preserved, got %+v", first)
	}
	for _, forbidden := range []string{"apiKey", "access_token"} {
		if _, exists := first[forbidden]; exists {
			t.Fatalf("expected sensitive key %q stripped from typed struct item, got %+v", forbidden, first)
		}
	}
	nested, _ := first["nested"].(map[string]any)
	if _, exists := nested["password"]; exists {
		t.Fatalf("expected nested password stripped, got %+v", nested)
	}
	if nested["hint"] != "safe-hint" {
		t.Fatalf("expected nested safe hint preserved, got %+v", nested)
	}

	// Oversized typed []repository.SchoolQuestionItem (> 64 KiB) should smoothly truncate to 8 items instead of clearing card.
	questions := make([]repository.SchoolQuestionItem, 20)
	longPrompt := strings.Repeat("函数图像与单调性分析题干内容", 120)
	for i := range questions {
		questions[i] = repository.SchoolQuestionItem{
			ID:           fmt.Sprintf("sq_%02d", i+1),
			SubjectCode:  "math",
			QuestionType: "short_answer",
			Difficulty:   "medium",
			Prompt:       fmt.Sprintf("校本题库第 %d 题：%s", i+1, longPrompt),
			Explanation:  "标准解析过程",
		}
	}
	capped := SanitizeUIPayload(map[string]any{
		"questions": questions,
	})
	if capped == nil {
		t.Fatalf("expected non-nil truncated payload for oversized []repository.SchoolQuestion")
	}
	if capped["truncated"] != true {
		t.Fatalf("expected truncated=true, got %+v", capped["truncated"])
	}
	if _, hasReason := capped["reason"]; hasReason {
		t.Fatalf("expected smooth 8-item truncation rather than empty fallback payload, got %+v", capped)
	}
	truncQuestions, ok := capped["questions"].([]any)
	if !ok || len(truncQuestions) != 8 {
		t.Fatalf("expected questions truncated to 8 items, got %T len=%d", capped["questions"], len(truncQuestions))
	}
	encoded, err := json.Marshal(capped)
	if err != nil {
		t.Fatalf("marshal truncated payload failed: %v", err)
	}
	if len(encoded) > MaxUIPayloadBytes {
		t.Fatalf("expected truncated payload <= %d bytes, got %d", MaxUIPayloadBytes, len(encoded))
	}

	// Unmarshalable payload must degrade safely to nil instead of returning unsanitized raw map.
	degraded := SanitizeUIPayload(map[string]any{
		"bad":    func() {},
		"apiKey": "must-not-leak",
	})
	if degraded != nil {
		t.Fatalf("expected nil on unmarshalable payload, got %+v", degraded)
	}
}

func TestUIPayloadBuilders_NavigateActionTabAndEntityContracts(t *testing.T) {
	findAction := func(actions []ResultCardAction, id string) (ResultCardAction, bool) {
		for _, a := range actions {
			if a.ID == id {
				return a, true
			}
		}
		return ResultCardAction{}, false
	}

	// 1. 课表冲突卡片 -> classes/timetable
	ttArt := BuildTimetableConflictPayload(nil, "teacher")
	ttAct, ok := findAction(ttArt.Actions, "open-timetable-admin")
	if !ok || ttAct.Kind != "navigate" {
		t.Fatalf("expected open-timetable-admin navigate action, got %+v", ttArt.Actions)
	}
	if ttAct.Payload["tab"] != "classes" || ttAct.Payload["subtab"] != "timetable" {
		t.Fatalf("expected open-timetable-admin tab=classes subtab=timetable, got %+v", ttAct.Payload)
	}

	// 2. 请假与公告卡片 -> classes/attendance 且保留 classId
	appArt := BuildApprovalAndReminderPayload("cls_8a", "pending", nil, nil)
	appAct, ok := findAction(appArt.Actions, "open-class-admin")
	if !ok || appAct.Kind != "navigate" {
		t.Fatalf("expected open-class-admin navigate action, got %+v", appArt.Actions)
	}
	if appAct.Payload["tab"] != "classes" || appAct.Payload["subtab"] != "attendance" || appAct.Payload["classId"] != "cls_8a" {
		t.Fatalf("expected open-class-admin tab=classes subtab=attendance classId=cls_8a, got %+v", appAct.Payload)
	}

	// 3. 成绩分布卡片 -> gradebook 且保留 classId
	gbArt := BuildGradebookDistributionPayload("cls_8b", "初二2班", 35, 35, 81, 82, 88, 96, 60, 10, 12, 9, 4, nil, nil)
	gbAct, ok := findAction(gbArt.Actions, "open-grading-tab")
	if !ok || gbAct.Kind != "navigate" {
		t.Fatalf("expected open-grading-tab navigate action, got %+v", gbArt.Actions)
	}
	if gbAct.Payload["tab"] != "gradebook" || gbAct.Payload["classId"] != "cls_8b" {
		t.Fatalf("expected open-grading-tab tab=gradebook classId=cls_8b, got %+v", gbAct.Payload)
	}

	// 4. 错题专项练习卡片 -> mistakes 且保留 practiceId
	pracArt := BuildPracticeAndMistakePayload("practice", "math", "二次函数", "prac_99", []map[string]any{
		{"id": "q1", "prompt": "求顶点坐标"},
	}, nil)
	pracAct, ok := findAction(pracArt.Actions, "open-mistakes-practice")
	if !ok || pracAct.Kind != "navigate" {
		t.Fatalf("expected open-mistakes-practice navigate action, got %+v", pracArt.Actions)
	}
	if pracAct.Payload["tab"] != "mistakes" || pracAct.Payload["practiceId"] != "prac_99" {
		t.Fatalf("expected open-mistakes-practice tab=mistakes practiceId=prac_99, got %+v", pracAct.Payload)
	}

	// 5. 错题复习卡片 -> mistakes
	revArt := BuildPracticeAndMistakePayload("mistake_review", "math", "", "", nil, []map[string]any{
		{"id": "mk_99", "subject": "math", "knowledgePoint": "勾股定理", "questionText": "求斜边长"},
	})
	revAct, ok := findAction(revArt.Actions, "open-mistakes-notebook")
	if !ok || revAct.Kind != "navigate" {
		t.Fatalf("expected open-mistakes-notebook navigate action, got %+v", revArt.Actions)
	}
	if revAct.Payload["tab"] != "mistakes" {
		t.Fatalf("expected open-mistakes-notebook tab=mistakes, got %+v", revAct.Payload)
	}

	// 6. 作业批改卡片 -> grading 且保留 assignmentId，同时验证非百分制 assignment.maxScore
	asgArt := BuildAssignmentGradingPayload("asg_150", "期中数学综合卷", 150, 2, 1, 0, 0, nil)
	asgAct, ok := findAction(asgArt.Actions, "open-grading-workspace")
	if !ok || asgAct.Kind != "navigate" {
		t.Fatalf("expected open-grading-workspace navigate action, got %+v", asgArt.Actions)
	}
	if asgAct.Payload["tab"] != "grading" || asgAct.Payload["assignmentId"] != "asg_150" {
		t.Fatalf("expected open-grading-workspace tab=grading assignmentId=asg_150, got %+v", asgAct.Payload)
	}
	asgMeta, _ := asgArt.UIPayload["assignment"].(map[string]any)
	if asgMeta["maxScore"] != float64(150) {
		t.Fatalf("expected assignment.maxScore=150, got %+v (%T)", asgMeta, asgMeta["maxScore"])
	}
}

func TestBuildStudentProfile360Payload_RoleAndParentIDContract(t *testing.T) {
	t.Parallel()

	profile := map[string]any{
		"recentScores": []map[string]any{
			{"assignmentId": "asg_1", "titleZh": "二次函数测验", "score": 78, "maxScore": 100, "status": "graded"},
		},
		"knowledgeGraph": map[string]any{
			"weakNodes": []map[string]any{
				{"id": "kp_1", "nameZh": "配方法", "subjectZh": "数学", "pKnow": 0.42, "masteryBand": "weak"},
			},
		},
		"mistakes": []map[string]any{
			{"id": "mk_1", "subject": "数学", "knowledgePoint": "配方法", "questionText": "解方程 x^2-4x+3=0"},
		},
		"attendance": map[string]any{
			"summary": map[string]int{"present": 18, "late": 1, "absent": 0, "excused": 1},
		},
		"guardians": []map[string]any{
			{"parentId": "usr_parent_1", "displayName": "张妈妈", "relationship": "mother"},
		},
	}

	reg := NewDefaultToolRegistry()
	sendMsgTool := reg.Get("send_home_school_message")
	if sendMsgTool == nil {
		t.Fatalf("expected send_home_school_message to be registered")
	}

	// Teacher receives send_home_school_message with parentId (never recipientUserId) and passes schema + role checks.
	teacherArt := BuildStudentProfile360Payload("cls_1", "九年级(1)班", "stu_1", "张小明", profile, "teacher")
	if teacherArt.UIComponent != UIComponentStudentProfile360 {
		t.Fatalf("unexpected uiComponent: %q", teacherArt.UIComponent)
	}
	foundMsg := false
	for _, act := range teacherArt.Actions {
		if act.Kind == "invoke_tool" && act.Payload["toolName"] == "send_home_school_message" {
			foundMsg = true
			args, _ := act.Payload["args"].(map[string]any)
			if _, hasInvalid := args["recipientUserId"]; hasInvalid {
				t.Fatalf("send_home_school_message args must NOT contain recipientUserId: %+v", args)
			}
			if args["parentId"] != "usr_parent_1" {
				t.Fatalf("expected parentId=usr_parent_1, got %+v", args)
			}
			if _, roleErr := AssertToolRole(&auth.AuthUser{ID: "t1", Role: "teacher"}, sendMsgTool.AllowedRoles); roleErr != nil {
				t.Fatalf("teacher role check failed: %v", roleErr)
			}
			val := ValidateJSONSchema(sendMsgTool.InputSchema, args)
			if !val.OK {
				t.Fatalf("teacher send_home_school_message args failed schema validation: %s", val.Message)
			}
		}
	}
	if !foundMsg {
		t.Fatalf("expected teacher student_profile_360 artifact to include send_home_school_message action")
	}

	// Admin must NOT receive send_home_school_message action (not in AllowedRoles).
	adminArt := BuildStudentProfile360Payload("cls_1", "九年级(1)班", "stu_1", "张小明", profile, "admin")
	for _, act := range adminArt.Actions {
		if act.Kind == "invoke_tool" && act.Payload["toolName"] == "send_home_school_message" {
			t.Fatalf("admin must NOT receive send_home_school_message action: %+v", act)
		}
	}
}

func TestAllCardBuilders_InvokeToolActionsPassSchemaAndRoleWhitelist(t *testing.T) {
	t.Parallel()

	reg := NewDefaultToolRegistry()

	collectInvokeActions := func(art GenerativeUIArtifact) []ResultCardAction {
		var out []ResultCardAction
		for _, a := range art.Actions {
			if a.Kind == "invoke_tool" {
				out = append(out, a)
			}
		}
		var walk func(v any)
		walk = func(v any) {
			switch typed := v.(type) {
			case ResultCardAction:
				if typed.Kind == "invoke_tool" {
					out = append(out, typed)
				}
			case []ResultCardAction:
				for _, a := range typed {
					if a.Kind == "invoke_tool" {
						out = append(out, a)
					}
				}
			case map[string]any:
				for _, child := range typed {
					walk(child)
				}
			case []map[string]any:
				for _, child := range typed {
					walk(child)
				}
			case []any:
				for _, child := range typed {
					walk(child)
				}
			}
		}
		walk(art.UIPayload)
		return out
	}

	ack1, total3 := 1, 3
	cases := []struct {
		name string
		role string
		art  GenerativeUIArtifact
	}{
		{
			name: "knowledge_graph_mini_student",
			role: "student",
			art: BuildKnowledgeGraphMiniPayload("stu_1", "张小明", "math", map[string]any{
				"nodes": []repository.KnowledgeNodeRow{
					{ID: "n1", NameZh: "一次函数", SubjectZh: "数学", PKnow: 0.35, MasteryBand: "weak"},
				},
			}, "student"),
		},
		{
			name: "approval_and_reminder_list_teacher",
			role: "teacher",
			art: BuildApprovalAndReminderPayload("cls_1", "pending",
				[]repository.LeaveRequest{{ID: "lv_1", StudentID: "s1", StudentName: "李华", LeaveType: "sick", StartDate: "2026-05-01", EndDate: "2026-05-02", Reason: "发烧", Status: "pending"}},
				[]repository.AnnouncementItem{{ID: "ann_1", TitleZh: "通知", Priority: "urgent", AcknowledgedCount: &ack1, TargetParentCount: &total3}},
			),
		},
		{
			name: "gradebook_distribution_chart_teacher",
			role: "teacher",
			art: BuildGradebookDistributionPayload("cls_1", "初二1班", 30, 30, 75, 76, 80, 90, 60, 5, 10, 10, 5,
				[]map[string]any{{"studentId": "stu_1", "displayName": "李华", "average": 55.0, "trend": "down"}},
				nil,
			),
		},
		{
			name: "practice_interactive_student",
			role: "student",
			art: BuildPracticeAndMistakePayload("practice", "math", "二次函数", "prac_1",
				[]map[string]any{{"id": "q1", "prompt": "求顶点坐标", "referenceAnswer": "(1,2)"}},
				nil,
			),
		},
		{
			name: "mistake_review_interactive_student",
			role: "student",
			art: BuildPracticeAndMistakePayload("mistake_review", "math", "", "",
				nil,
				[]map[string]any{{"id": "mk_1", "subject": "math", "knowledgePoint": "勾股定理", "questionText": "求斜边长"}},
			),
		},
		{
			name: "assignment_grading_list_teacher",
			role: "teacher",
			art: BuildAssignmentGradingPayload("asg_1", "期中作业", 100, 1, 1, 0, 1,
				[]map[string]any{
					{"submissionId": "sub_1", "studentId": "stu_1", "studentName": "李华", "status": "submitted", "aiSuggestedScore": 88.0, "aiFeedback": "思路清晰"},
					{"studentId": "stu_2", "studentName": "王芳", "status": "pending"},
				},
			),
		},
		{
			name: "student_profile_360_teacher",
			role: "teacher",
			art: BuildStudentProfile360Payload("cls_1", "九年级1班", "stu_1", "张小明", map[string]any{
				"knowledgeGraph": map[string]any{"weakNodes": []map[string]any{{"id": "kp_1", "nameZh": "配方法", "subjectZh": "数学"}}},
				"guardians":      []map[string]any{{"parentId": "p_1", "displayName": "张妈妈"}},
			}, "teacher"),
		},
		{
			name: "student_profile_360_admin",
			role: "admin",
			art: BuildStudentProfile360Payload("cls_1", "九年级1班", "stu_1", "张小明", map[string]any{
				"knowledgeGraph": map[string]any{"weakNodes": []map[string]any{{"id": "kp_1", "nameZh": "配方法", "subjectZh": "数学"}}},
				"guardians":      []map[string]any{{"parentId": "p_1", "displayName": "张妈妈"}},
			}, "admin"),
		},
		{
			name: "companion_overview_parent",
			role: "parent",
			art:  BuildCompanionOverviewPayload("stu_1", "张小明", 2, 90, 98, nil, nil, nil, nil, 1, "parent"),
		},
		{
			name: "behavior_praise_parent",
			role: "parent",
			art:  BuildBehaviorPraisePayload("stu_1", 12, 4, 0, nil, "parent"),
		},
		{
			name: "timetable_overrides_parent",
			role: "parent",
			art:  BuildTimetableOverridesPayload("stu_1", "2026-05-01", "2026-05-07", nil, "parent"),
		},
		{
			name: "timetable_overrides_teacher",
			role: "teacher",
			art:  BuildTimetableOverridesPayload("cls_1", "2026-05-01", "2026-05-07", nil, "teacher"),
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			actions := collectInvokeActions(tc.art)
			for _, act := range actions {
				toolName, _ := act.Payload["toolName"].(string)
				toolDef := reg.Get(toolName)
				if toolDef == nil {
					t.Fatalf("action %s references unregistered tool %q", act.ID, toolName)
				}
				if _, roleErr := AssertToolRole(&auth.AuthUser{ID: "u_test", Role: tc.role}, toolDef.AllowedRoles); roleErr != nil {
					t.Fatalf("action %s tool %q not allowed for role %q: %v", act.ID, toolName, tc.role, roleErr)
				}
				args, _ := act.Payload["args"].(map[string]any)
				if args == nil {
					args = map[string]any{}
				}
				// Round-trip through JSON to match HTTP transport types (e.g., []string -> []any, int -> float64).
				rawBytes, _ := json.Marshal(args)
				var normalized map[string]any
				_ = json.Unmarshal(rawBytes, &normalized)
				val := ValidateJSONSchema(toolDef.InputSchema, normalized)
				if !val.OK {
					t.Fatalf("action %s tool %q args failed schema validation: %s (args=%+v)", act.ID, toolName, val.Message, normalized)
				}
			}
		})
	}
}

func TestBuildTimetableOverridesPayload_TeacherRoleIsolationAndClassScope(t *testing.T) {
	overrides := []repository.TimetableDateOverride{
		{
			ID:           "ov_1",
			ClassID:      "cls_math_1",
			ClassName:    "高一1班",
			OverrideDate: "2026-05-08",
			OverrideType: "substitute",
			PeriodLabel:  "第2节",
			StartTime:    "09:00",
			EndTime:      "09:45",
			Subject:      "数学",
			TeacherName:  "张老师",
			Room:         "203",
			Reason:       "原任课教师外出教研",
		},
		{
			ID:           "ov_2",
			ClassID:      "cls_math_1",
			ClassName:    "高一1班",
			OverrideDate: "2026-05-09",
			OverrideType: "cancelled",
			PeriodLabel:  "第4节",
			Subject:      "体育",
			Reason:       "校运会彩排",
		},
	}

	art := BuildTimetableOverridesPayload("cls_math_1", "2026-05-08", "2026-05-14", overrides, "teacher")
	if art.UIComponent != UIComponentTimetableOverrides {
		t.Fatalf("expected UIComponent=%q, got %q", UIComponentTimetableOverrides, art.UIComponent)
	}
	if art.SchemaVersion != DefaultResultCardSchemaVersion {
		t.Fatalf("expected schemaVersion=%q, got %q", DefaultResultCardSchemaVersion, art.SchemaVersion)
	}
	if len(art.Actions) != 0 {
		t.Fatalf("teacher role must not leak parent-only actions, got %+v", art.Actions)
	}
	if art.UIPayload["classId"] != "cls_math_1" || art.UIPayload["scope"] != "class" {
		t.Fatalf("expected classId=cls_math_1 and scope=class in uiPayload, got %+v", art.UIPayload)
	}
	if _, hasStudentID := art.UIPayload["studentId"]; hasStudentID {
		t.Fatalf("teacher timetable_overrides payload should not include studentId, got %+v", art.UIPayload)
	}
	if len(art.FollowUpChips) < 2 {
		t.Fatalf("expected teacher follow-up chips, got %+v", art.FollowUpChips)
	}
	for _, chip := range art.FollowUpChips {
		if strings.Contains(chip.Prompt, "孩子") || strings.Contains(chip.Label, "孩子") {
			t.Fatalf("teacher follow-up chip must not contain parent phrasing: %+v", chip)
		}
	}

	// School-wide teacher query (empty classID)
	schoolArt := BuildTimetableOverridesPayload("", "2026-05-08", "2026-05-14", nil, "teacher")
	if schoolArt.UIPayload["scope"] != "school" {
		t.Fatalf("expected scope=school when classID is empty, got %+v", schoolArt.UIPayload)
	}
}

func TestBuildNotificationAckActions_UnreadCapAndAllRead(t *testing.T) {
	reg := NewDefaultToolRegistry()
	toolDef := reg.Get("list_and_ack_notifications")
	if toolDef == nil {
		t.Fatalf("list_and_ack_notifications tool not registered")
	}

	// 1. All read -> empty actions
	allRead := []repository.NotificationItem{
		{ID: "n_read_1", Title: "已读通知", IsRead: true},
	}
	if acts := buildNotificationAckActions(allRead, 0); len(acts) != 0 {
		t.Fatalf("expected 0 actions when unreadCount=0, got %+v", acts)
	}

	// 2. 7 unread + 1 read -> capped at first 5 unread per-item actions + 1 markAllRead action = 6
	mixed := make([]repository.NotificationItem, 0, 8)
	mixed = append(mixed, repository.NotificationItem{ID: "n_read", Title: "已读旧消息", IsRead: true})
	for i := 1; i <= 7; i++ {
		mixed = append(mixed, repository.NotificationItem{
			ID:     fmt.Sprintf("n_unread_%d", i),
			Title:  fmt.Sprintf("未读通知 %d", i),
			IsRead: false,
		})
	}
	acts := buildNotificationAckActions(mixed, 7)
	if len(acts) != 6 {
		t.Fatalf("expected 5 per-item ack actions + 1 mark-all-read = 6, got %d (%+v)", len(acts), acts)
	}

	for i := range 5 {
		act := acts[i]
		if act.Kind != "invoke_tool" {
			t.Fatalf("action %d expected kind=invoke_tool, got %q", i, act.Kind)
		}
		if act.Payload["toolName"] != "list_and_ack_notifications" {
			t.Fatalf("action %d expected toolName=list_and_ack_notifications, got %+v", i, act.Payload)
		}
		args, _ := act.Payload["args"].(map[string]any)
		expectedID := fmt.Sprintf("n_unread_%d", i+1)
		if args["ackNotificationId"] != expectedID {
			t.Fatalf("action %d expected ackNotificationId=%q, got %+v", i, expectedID, args)
		}
		val := ValidateJSONSchema(toolDef.InputSchema, args)
		if !val.OK {
			t.Fatalf("action %d args failed schema validation: %s", i, val.Message)
		}
	}

	last := acts[5]
	if last.ID != "ack-all-notifications" || last.Kind != "invoke_tool" {
		t.Fatalf("expected last action to be ack-all-notifications invoke_tool, got %+v", last)
	}
	lastArgs, _ := last.Payload["args"].(map[string]any)
	if lastArgs["markAllRead"] != true {
		t.Fatalf("expected last action markAllRead=true, got %+v", lastArgs)
	}
	if val := ValidateJSONSchema(toolDef.InputSchema, lastArgs); !val.OK {
		t.Fatalf("markAllRead args failed schema validation: %s", val.Message)
	}
}

func TestBuildLessonPlanCardPayload(t *testing.T) {
	cid := "cls_8a"
	lp := &repository.LessonPlanItem{
		ID:              "lp_01",
		ClassID:         &cid,
		Stage:           "middle",
		GradeLevel:      8,
		Subject:         "数学",
		Topic:           "二元一次方程组消元法",
		DurationMinutes: 45,
		Objectives:      []string{"掌握代入消元法", "掌握加减消元法"},
		KeyPoints:       []string{"消元转化思想"},
		DifficultPoints: []string{"系数不相等时的最小公倍数变换"},
		TeachingFlow: []map[string]any{
			{"title": "情境导入", "durationMinutes": 5, "activity": "鸡兔同笼问题回顾"},
			{"title": "新知探究", "durationMinutes": 20, "activity": "例题演练与小组讨论"},
		},
		DifferentiatedExercises: []map[string]any{
			{"level": "基础", "prompt": "解方程组 x+y=5, x-y=1"},
			{"level": "提高", "prompt": "含参方程组求解"},
		},
		Notes: "板书强调符号移项易错点",
	}

	art := BuildLessonPlanCardPayload(lp, "saved")
	if art.UIComponent != UIComponentLessonPlanCard {
		t.Fatalf("unexpected uiComponent: %q", art.UIComponent)
	}
	if art.SchemaVersion != DefaultResultCardSchemaVersion {
		t.Fatalf("unexpected schemaVersion: %q", art.SchemaVersion)
	}
	if art.UIPayload["stageLabel"] != "初中" || art.UIPayload["topic"] != lp.Topic {
		t.Fatalf("unexpected lesson plan payload: %+v", art.UIPayload)
	}
	if len(art.Actions) < 2 {
		t.Fatalf("expected navigate and prompt actions, got %+v", art.Actions)
	}
	b, _ := json.Marshal(art.UIPayload)
	if len(b) > MaxUIPayloadBytes {
		t.Fatalf("payload exceeds 64KB cap: %d", len(b))
	}
}

func TestBuildTextbookAndCoursewareSearchPayloads_RoleAware(t *testing.T) {
	bindings := []repository.TextbookBinding{
		{
			ID:          "bind_1",
			ClassID:     "cls_8a",
			ClassName:   "八年级一班",
			TextbookID:  "tb_math_8b",
			TitleZh:     "义务教育教科书·数学（八年级下）",
			SubjectZh:   "数学",
			EditionName: "人教版",
			GradeLevel:  8,
			Semester:    "下册",
		},
	}
	chCtx := map[string]any{
		"titleZh":            "二次根式",
		"editionName":        "人教版",
		"curriculumStandard": "了解二次根式、最简二次根式的概念，会进行加减乘除运算。",
		"chapters": []map[string]any{
			{"id": "ch_1", "titleZh": "16.1 二次根式", "keyPoints": "非负性与化简"},
		},
	}

	teacherArt := BuildTextbookCurriculumSearchPayload(bindings, chCtx, "teacher", "cls_8a", "tb_math_8b", "ch_1")
	if teacherArt.UIComponent != UIComponentTextbookCoursewareSearch {
		t.Fatalf("unexpected uiComponent: %q", teacherArt.UIComponent)
	}
	if teacherArt.UIPayload["mode"] != "textbook" {
		t.Fatalf("expected mode=textbook, got %+v", teacherArt.UIPayload["mode"])
	}
	// Student should not get teacher prep actions
	stuArt := BuildTextbookCurriculumSearchPayload(bindings, chCtx, "student", "cls_8a", "tb_math_8b", "ch_1")
	for _, a := range stuArt.Actions {
		if a.ID == "tb-prep-chapter" {
			t.Fatalf("student must not receive teacher prep action: %+v", a)
		}
	}

	tbID := "tb_math_8b"
	docs := []repository.TextbookDocumentItem{
		{
			ID:          "doc_1",
			Filename:    "二元一次方程组讲评课件.pdf",
			SourceType:  "courseware",
			ParseStatus: "ready",
			WordCount:   3200,
			PageCount:   18,
			SummaryText: "包含消元法典型错题剖析与分层练习。",
			TextbookID:  &tbID,
		},
	}
	cwArt := BuildCoursewareDocumentsSearchPayload(docs, map[string]any{"includedDocs": []string{"doc_1"}, "contextText": "摘要"}, "teacher", tbID, "")
	if cwArt.UIComponent != UIComponentTextbookCoursewareSearch || cwArt.UIPayload["mode"] != "courseware" {
		t.Fatalf("unexpected courseware payload: %+v", cwArt)
	}
}

func TestBuildClassAssignmentListPayload_RoleIsolationAndHITL(t *testing.T) {
	reg := NewDefaultToolRegistry()
	remindTool := reg.Get("remind_missing_submissions")
	listSubTool := reg.Get("list_assignment_submissions")
	if remindTool == nil || listSubTool == nil {
		t.Fatalf("expected assignment tools registered")
	}

	asgs := []map[string]any{
		{
			"id":               "asg_01",
			"classId":          "cls_8a",
			"titleZh":          "第 5 周方程组巩固练习",
			"assignmentType":   "homework",
			"status":           "published",
			"dueAt":            "2026-12-30T20:00:00Z",
			"maxScore":         100,
			"submittedCount":   30,
			"gradedCount":      12,
			"totalStudents":    42,
			"submissionStatus": "pending",
		},
	}

	teacherArt := BuildClassAssignmentListPayload("cls_8a", asgs, "teacher", "list")
	if teacherArt.UIComponent != UIComponentClassAssignmentList {
		t.Fatalf("unexpected uiComponent: %q", teacherArt.UIComponent)
	}
	items, _ := teacherArt.UIPayload["assignments"].([]any)
	if len(items) != 1 {
		t.Fatalf("expected 1 assignment item, got %d", len(items))
	}
	item0, _ := items[0].(map[string]any)
	acts, _ := item0["actions"].([]any)
	if len(acts) != 2 {
		t.Fatalf("expected teacher to have view submissions + remind actions, got %+v", acts)
	}
	for _, rawAct := range acts {
		am, _ := rawAct.(map[string]any)
		p, _ := am["payload"].(map[string]any)
		args, _ := p["args"].(map[string]any)
		switch p["toolName"] {
		case "list_assignment_submissions":
			if val := ValidateJSONSchema(listSubTool.InputSchema, args); !val.OK {
				t.Fatalf("list_assignment_submissions args invalid: %s", val.Message)
			}
		case "remind_missing_submissions":
			if val := ValidateJSONSchema(remindTool.InputSchema, args); !val.OK {
				t.Fatalf("remind_missing_submissions args invalid: %s", val.Message)
			}
			decision := EvaluateHitlPolicy(remindTool, args)
			if !decision.RequiresConfirmation {
				t.Fatalf("remind_missing_submissions must require HITL confirmation")
			}
		default:
			t.Fatalf("unexpected toolName %v", p["toolName"])
		}
	}

	// Student must NEVER receive teacher invoke_tool actions and must navigate to canonical "assignments" tab
	stuArt := BuildClassAssignmentListPayload("cls_8a", asgs, "student", "list")
	stuItems, _ := stuArt.UIPayload["assignments"].([]any)
	stuItem0, _ := stuItems[0].(map[string]any)
	stuActs, _ := stuItem0["actions"].([]any)
	if len(stuActs) != 1 {
		t.Fatalf("expected 1 student row action, got %+v", stuActs)
	}
	for _, rawAct := range stuActs {
		am, _ := rawAct.(map[string]any)
		if am["kind"] == "invoke_tool" {
			t.Fatalf("student must not receive teacher invoke_tool action: %+v", am)
		}
		p, _ := am["payload"].(map[string]any)
		if p["tab"] != "assignments" {
			t.Fatalf("expected student row action tab=\"assignments\", got %+v", p["tab"])
		}
		if p["assignmentId"] != "asg_01" {
			t.Fatalf("expected student row action assignmentId=\"asg_01\", got %+v", p["assignmentId"])
		}
	}
	hasStudentAssignmentsPrimary := false
	for _, a := range stuArt.Actions {
		if a.Kind == "navigate" && a.ID == "open-student-homework" {
			if a.Payload["tab"] != "assignments" {
				t.Fatalf("expected student primary action tab=\"assignments\", got %+v", a.Payload["tab"])
			}
			hasStudentAssignmentsPrimary = true
		}
	}
	if !hasStudentAssignmentsPrimary {
		t.Fatalf("expected open-student-homework navigate action, got %+v", stuArt.Actions)
	}
}

func TestBuildClassMistakesClusterPayload(t *testing.T) {
	res := &service.ClassMistakesAnalyticsResult{
		ClassID:                 "cls_8a",
		ClassName:               "八年级一班",
		ClassSubject:            "数学",
		TotalStudents:           42,
		TotalUnmasteredMistakes: 36,
		AffectedStudents:        24,
		KnowledgeGroups: []service.ClassMistakeKnowledgeGroup{
			{
				KnowledgePoint:  "二元一次方程组消元法",
				Subject:         "数学",
				MistakeCount:    18,
				StudentCount:    18,
				StudentRatio:    0.428,
				TopErrorReasons: []string{"符号移项错误", "漏乘常数项"},
			},
		},
		WeakNodes: []service.ClassWeakKnowledgeNode{
			{NodeID: "n_1", NameZh: "二元一次方程组消元法", AvgPKnow: 0.38, StudentCount: 42, WeakStudentCount: 18, MasteryBand: "weak"},
		},
	}

	art := BuildClassMistakesClusterPayload(res)
	if art.UIComponent != UIComponentClassMistakesCluster {
		t.Fatalf("unexpected uiComponent: %q", art.UIComponent)
	}
	groups, _ := art.UIPayload["knowledgeGroups"].([]any)
	if len(groups) != 1 {
		t.Fatalf("expected 1 knowledge group, got %+v", groups)
	}
	g0, _ := groups[0].(map[string]any)
	if g0["avgPKnow"] != 0.38 {
		t.Fatalf("expected avgPKnow matched from weakNodes=0.38, got %+v", g0["avgPKnow"])
	}
	if len(art.Actions) < 2 || len(art.FollowUpChips) < 2 {
		t.Fatalf("expected actions and followUpChips, got actions=%+v chips=%+v", art.Actions, art.FollowUpChips)
	}
}

func TestBuildStudentLearningHubPayload(t *testing.T) {
	art := BuildStudentLearningHubPayload(
		"张小明",
		[]any{map[string]any{"id": "cls_8a"}},
		[]map[string]any{{"id": "asg_1", "classId": "cls_8a", "titleZh": "数学周末练习", "dueAt": "2026-12-30", "submissionStatus": "pending"}},
		[]any{map[string]any{"dayOfWeek": "Mon", "startTime": "08:00", "endTime": "08:45", "subject": "数学", "room": "201"}},
		map[string]any{"total": 12, "dueCount": 4},
		map[string]any{"averageScorePercent": 86.5},
	)
	if art.UIComponent != UIComponentStudentLearningHub {
		t.Fatalf("unexpected uiComponent: %q", art.UIComponent)
	}
	if art.UIPayload["mistakesTotal"] != float64(12) || art.UIPayload["averageScorePercent"] != 86.5 {
		t.Fatalf("unexpected student learning hub payload: %+v", art.UIPayload)
	}
	hasDueTool := false
	hasHubAssignmentsNav := false
	for _, a := range art.Actions {
		if a.Kind == "invoke_tool" && a.Payload["toolName"] == "list_due_mistakes" {
			hasDueTool = true
		}
		if a.Kind == "navigate" && a.ID == "hub-open-homework" {
			if a.Payload["tab"] != "assignments" {
				t.Fatalf("expected hub primary action tab=\"assignments\", got %+v", a.Payload["tab"])
			}
			hasHubAssignmentsNav = true
		}
	}
	if !hasDueTool {
		t.Fatalf("expected list_due_mistakes action, got %+v", art.Actions)
	}
	if !hasHubAssignmentsNav {
		t.Fatalf("expected hub-open-homework navigate action, got %+v", art.Actions)
	}
	pendingAsgs, _ := art.UIPayload["pendingAssignments"].([]any)
	if len(pendingAsgs) != 1 {
		t.Fatalf("expected 1 pending assignment in hub payload, got %+v", pendingAsgs)
	}
	asg0, _ := pendingAsgs[0].(map[string]any)
	rowAct, _ := asg0["action"].(map[string]any)
	rowPayload, _ := rowAct["payload"].(map[string]any)
	if rowPayload["tab"] != "assignments" || rowPayload["assignmentId"] != "asg_1" {
		t.Fatalf("expected hub row action tab=\"assignments\" and assignmentId=\"asg_1\", got %+v", rowPayload)
	}
}

func TestBuildSocraticMistakeTutorPayloads_RoleAndAntiSpoiler(t *testing.T) {
	sessArt := BuildSocraticTutorSessionPayload("sess_1", "二元一次方程组辅导", "数学", "二元一次方程组", true)
	if sessArt.UIComponent != UIComponentSocraticMistakeTutor || sessArt.UIPayload["mode"] != "session" {
		t.Fatalf("unexpected session artifact: %+v", sessArt)
	}

	row := &repository.MistakeRow{
		ID:             "m_01",
		Subject:        "数学",
		KnowledgePoint: "一元一次方程去分母",
		QuestionText:   "解方程 (x-1)/2 - (x+2)/3 = 1",
		StudentAnswer:  "3x-3-2x+4=1",
		CorrectAnswer:  "x=13",
		ErrorReason:    "去分母漏乘常数项且括号变号遗漏",
		Difficulty:     "medium",
		MasteryStatus:  "reviewing",
		PracticeCount:  2,
	}

	// Student with unmastered mistake must NOT see correctAnswer, but gets student tools
	stuArt := BuildMistakeDetailTutorPayload(row, "student")
	if _, hasAns := stuArt.UIPayload["correctAnswer"]; hasAns {
		t.Fatalf("unmastered mistake must not leak correctAnswer to student")
	}
	hasSocratic, hasVariant := false, false
	for _, a := range stuArt.Actions {
		if a.Kind == "invoke_tool" && a.Payload["toolName"] == "start_or_resume_socratic_tutor" {
			hasSocratic = true
		}
		if a.Kind == "invoke_tool" && a.Payload["toolName"] == "generate_weak_point_practice" {
			hasVariant = true
		}
	}
	if !hasSocratic || !hasVariant {
		t.Fatalf("expected student mistake detail to expose socratic & variant tools, got %+v", stuArt.Actions)
	}

	// Teacher/Parent sees correctAnswer, must NOT see student-only invoke_tool actions
	for _, role := range []string{"teacher", "parent"} {
		art := BuildMistakeDetailTutorPayload(row, role)
		if art.UIPayload["correctAnswer"] != "x=13" {
			t.Fatalf("expected %s to see correctAnswer, got %+v", role, art.UIPayload["correctAnswer"])
		}
		for _, a := range art.Actions {
			if a.Kind == "invoke_tool" {
				t.Fatalf("role %s must not receive student-only invoke_tool action: %+v", role, a)
			}
		}
	}
}

func TestBuildRecycleBinManagerPayload_HITLRestoreAction(t *testing.T) {
	reg := NewDefaultToolRegistry()
	restoreTool := reg.Get("restore_recycle_bin_item")
	if restoreTool == nil {
		t.Fatalf("restore_recycle_bin_item not registered")
	}

	clsName := "八年级一班"
	res := &repository.RecycleBinListResult{
		RetentionDays: 30,
		Counts: repository.RecycleBinCounts{
			All:        2,
			Assignment: 1,
			LessonPlan: 1,
		},
		Items: []repository.RecycleBinItem{
			{ID: "asg_del_1", EntityType: "assignment", TitleZh: "旧作业", ClassName: &clsName, DeletedAt: "2026-12-20", RemainingDays: 22},
			{ID: "lp_del_1", EntityType: "lesson_plan", TitleZh: "旧教案", DeletedAt: "2026-12-25", RemainingDays: 27},
		},
	}

	art := BuildRecycleBinManagerPayload("all", res)
	if art.UIComponent != UIComponentRecycleBinManager {
		t.Fatalf("unexpected uiComponent: %q", art.UIComponent)
	}
	groups, _ := art.UIPayload["groups"].([]any)
	if len(groups) != 2 {
		t.Fatalf("expected 2 asset groups, got %+v", groups)
	}
	g0, _ := groups[0].(map[string]any)
	g0Items, _ := g0["items"].([]any)
	item0, _ := g0Items[0].(map[string]any)
	restoreAct, _ := item0["restoreAction"].(map[string]any)
	payload, _ := restoreAct["payload"].(map[string]any)
	if payload["toolName"] != "restore_recycle_bin_item" {
		t.Fatalf("expected restore_recycle_bin_item toolName, got %+v", payload)
	}
	args, _ := payload["args"].(map[string]any)
	if val := ValidateJSONSchema(restoreTool.InputSchema, args); !val.OK {
		t.Fatalf("restore_recycle_bin_item args invalid: %s", val.Message)
	}
	decision := EvaluateHitlPolicy(restoreTool, args)
	if !decision.RequiresConfirmation {
		t.Fatalf("restore_recycle_bin_item must require HITL confirmation")
	}
}

