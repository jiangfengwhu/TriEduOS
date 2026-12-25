package agent

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"testing"

	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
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
	for i := 0; i < 20; i++ {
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
