package agent

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"testing"

	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
)

func TestCitationsDedupeMergeAndCap(t *testing.T) {
	p1 := 12
	raw := []CitationItem{
		{
			EntityType: "textbook",
			EntityID:   "tb_math_8a",
			Label:      "人教版八年级数学上册",
			TargetTab:  "lesson-prep",
			TextbookID: "tb_math_8a",
		},
		{
			EntityType: "textbook",
			EntityID:   "tb_math_8a",
			Label:      "人教版八年级数学上册",
			Sublabel:   "数学 · 人教版",
			Snippet:    "第 11 章 三角形核心要点",
			PageNumber: &p1,
			ChapterID:  "ch_11",
		},
		{
			EntityType: "",
			EntityID:   "invalid",
			Label:      "缺少实体类型",
		},
		{
			EntityType: "assignment",
			EntityID:   "asg_01",
			Label:      "二次函数单元练习",
			TargetTab:  "assignments",
		},
	}

	got := dedupeAndCapCitations(DefaultMaxRunCitations, raw)
	if len(got) != 2 {
		t.Fatalf("expected 2 deduped citations, got %d: %+v", len(got), got)
	}
	if got[0].CitationID != "cit_textbook_tb_math_8a" {
		t.Fatalf("unexpected deterministic citationId: %q", got[0].CitationID)
	}
	if got[0].Snippet == "" || got[0].PageNumber == nil || *got[0].PageNumber != 12 || got[0].ChapterID != "ch_11" {
		t.Fatalf("expected duplicate citation to merge richer fields, got %+v", got[0])
	}

	// Verify capping
	many := make([]CitationItem, 0, 20)
	for i := range 20 {
		many = append(many, CitationItem{
			EntityType: "assignment",
			EntityID:   fmt.Sprintf("asg_%02d", i),
			Label:      fmt.Sprintf("作业 %d", i),
		})
	}
	capped := dedupeAndCapCitations(5, many)
	if len(capped) != 5 {
		t.Fatalf("expected cap of 5 citations, got %d", len(capped))
	}
}

func TestCitationsPIIRedaction(t *testing.T) {
	cits := dedupeAndCapCitations(DefaultMaxRunCitations, []CitationItem{
		{
			EntityType: "announcement",
			EntityID:   "ann_01",
			Label:      "家长会通知 13812345678",
			Sublabel:   "联系邮箱 teacher@example.com",
			Snippet:    "请核对身份证号 110101201001011234 并按时参会",
			TargetTab:  "messages",
		},
	})
	if len(cits) != 1 {
		t.Fatalf("expected 1 citation, got %d", len(cits))
	}
	c := cits[0]
	if strings.Contains(c.Label, "13812345678") {
		t.Fatalf("expected phone number to be masked in label, got %q", c.Label)
	}
	if strings.Contains(c.Sublabel, "teacher@example.com") {
		t.Fatalf("expected email to be masked in sublabel, got %q", c.Sublabel)
	}
	if strings.Contains(c.Snippet, "110101201001011234") {
		t.Fatalf("expected CN ID card to be masked in snippet, got %q", c.Snippet)
	}
}

func TestCitationsResolveTargetTabByRole(t *testing.T) {
	cases := []struct {
		role       string
		entityType string
		want       string
	}{
		{"teacher", "textbook", "lesson-prep"},
		{"teacher", "courseware", "lesson-prep"},
		{"teacher", "assignment", "assignments"},
		{"teacher", "gradebook", "gradebook"},
		{"teacher", "student", "classes"},
		{"teacher", "announcement", "messages"},
		{"student", "textbook", "textbooks"},
		{"student", "assignment", "assignments"},
		{"student", "mistake", "mistakes"},
		{"student", "knowledge_node", "knowledge-graph"},
		{"student", "announcement", "schedule"},
		{"student", "tutor", "tutor"},
		{"parent", "assignment", "overview"},
		{"parent", "announcement", "timetable"},
		{"parent", "weekly_report", "weekly-report"},
	}
	for _, tc := range cases {
		if got := resolveCitationTargetTab(tc.role, tc.entityType); got != tc.want {
			t.Errorf("resolveCitationTargetTab(%q, %q) = %q, want %q", tc.role, tc.entityType, got, tc.want)
		}
	}
}

func TestToolRegistryExecutePassthroughCitations(t *testing.T) {
	reg := NewToolRegistry()
	reg.Register(&ToolDefinition{
		Name:         "mock_textbook_lookup",
		Description:  "mock lookup",
		Category:     CategoryKnowledgeCourseware,
		AllowedRoles: []string{"teacher"},
		RiskLevel:    RiskRead,
		InputSchema:  JSONSchema{Type: "object"},
		Execute: func(_ context.Context, _ map[string]any, execCtx *ToolExecutionContext) (ToolHandlerResult, error) {
			return ToolHandlerResult{
				CardType: "textbook",
				Title:    "教材检索结果",
				Summary:  "找到 1 本教材",
				Citations: []CitationItem{
					{
						EntityType: "textbook",
						EntityID:   "tb_001",
						Label:      "数学八年级上册",
						Sublabel:   "人教版",
						Snippet:    "全等三角形判定定理",
						TargetTab:  resolveCitationTargetTab(execCtx.User.Role, "textbook"),
						TextbookID: "tb_001",
					},
				},
			}, nil
		},
	})

	res := reg.Execute(context.Background(), "mock_textbook_lookup", map[string]any{}, ToolExecuteOptions{
		User: &auth.AuthUser{
			ID:       "teacher_1",
			Role:     "teacher",
			SchoolID: "school_1",
		},
	})
	if !res.OK {
		t.Fatalf("expected tool execution ok, got %+v", res)
	}
	if len(res.Citations) != 1 {
		t.Fatalf("expected 1 citation from tool execution, got %d", len(res.Citations))
	}
	if res.Citations[0].ToolName != "mock_textbook_lookup" || res.Citations[0].TargetTab != "lesson-prep" {
		t.Fatalf("unexpected citation fields: %+v", res.Citations[0])
	}
}

func TestExtractCitationsFromStepPayloadAndEmptyRunJSON(t *testing.T) {
	payload := map[string]any{
		"toolName": "list_class_assignments",
		"citations": []map[string]any{
			{
				"entityType":   "assignment",
				"entityId":     "asg_99",
				"label":        "期中复习卷",
				"targetTab":    "assignments",
				"assignmentId": "asg_99",
				"classId":      "cls_mid_8a",
			},
		},
	}
	extracted := extractCitationsFromStepPayload(payload)
	if len(extracted) != 1 || extracted[0].EntityID != "asg_99" || extracted[0].AssignmentID != "asg_99" {
		t.Fatalf("unexpected extracted citations: %+v", extracted)
	}

	// Verify mapRunRow produces non-nil empty slice that marshals to "citations":[]
	runItem := mapRunRow(runRow{ID: "run_legacy", Locale: "zh-CN"})
	rawJSON, err := json.Marshal(runItem)
	if err != nil {
		t.Fatalf("marshal runItem failed: %v", err)
	}
	if !strings.Contains(string(rawJSON), `"citations":[]`) {
		t.Fatalf("expected empty citations array in JSON, got %s", string(rawJSON))
	}
}
