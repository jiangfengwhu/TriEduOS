package agent

import (
	"strings"
	"testing"
)

func TestTeacherWeeklyWeaknessBriefPrompt_IncludesDesensitizedHomeSchoolLoopback(t *testing.T) {
	classID := "cls_mid_8a"
	prompt := BuildWorkflowPrompt(WorkflowItem{
		TemplateType: TemplateTeacherWeeklyWeaknessBrief,
		ClassID:      &classID,
	})

	requiredSnippets := []string{
		"get_class_behavior_summary",
		"家庭伴学清单参与率",
		"平均完成率",
		"课堂表扬家长鼓励响应率",
		"严禁展示家长私密短评全文",
		"公开排名",
	}
	for _, snippet := range requiredSnippets {
		if !strings.Contains(prompt, snippet) {
			t.Fatalf("expected weekly weakness brief prompt to contain %q, got:\n%s", snippet, prompt)
		}
	}
}

func TestGetClassBehaviorSummaryTool_MetadataIncludesHomeSchoolLoopback(t *testing.T) {
	tool := getClassBehaviorSummaryTool()
	if tool.Name != "get_class_behavior_summary" {
		t.Fatalf("unexpected tool name: %q", tool.Name)
	}
	if tool.RiskLevel != RiskRead {
		t.Fatalf("expected read-only risk level, got %q", tool.RiskLevel)
	}
	if !strings.Contains(tool.Description, "家校伴学") || !strings.Contains(tool.Description, "脱敏") {
		t.Fatalf("expected tool description to mention desensitized home-school loopback, got: %q", tool.Description)
	}
}
