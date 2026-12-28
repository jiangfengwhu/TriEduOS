package service

import (
	"context"
	"strings"
	"testing"

	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/subjecttool"
)

func TestExtractAndBuildTutorSubjectToolCards_AntiLeakAndFallback(t *testing.T) {
	// 1. 解析模型返回的 <subject_tool> 块并对学生端泄露答案文案执行脱敏清洗
	reply := "我们先观察二次函数的对称轴变化规律。\n<subject_tool>{\"tool_id\":\"geometry-function-board\",\"title\":\"正确答案是 x=2\",\"caption\":\"最终答案：最大值等于 9\",\"guiding_question\":\"所以最终结果是 9，对吗？\",\"initial_state\":{\"presetId\":\"quadratic\",\"parameters\":[{\"name\":\"a\",\"value\":-1,\"min\":-4,\"max\":4,\"step\":0.5}]}}</subject_tool>"
	clean, cards := ExtractAndBuildTutorSubjectToolCards(
		context.Background(),
		reply,
		"数学",
		"二次函数顶点怎么求",
		ai.ProviderOpenAI,
		"stu-1",
		"sch-1",
		"zh-CN",
		[]string{"9"},
		nil,
	)
	if strings.Contains(clean, "<subject_tool>") {
		t.Fatalf("期望清理后的导学回复不包含 <subject_tool> 原始标签，实际=%q", clean)
	}
	if len(cards) != 1 {
		t.Fatalf("期望解析出 1 张学科教具卡片，实际=%d", len(cards))
	}
	card := cards[0]
	if card["uiComponent"] != "subject_tool" {
		t.Fatalf("期望 uiComponent=subject_tool，实际=%v", card["uiComponent"])
	}
	title, _ := card["title"].(string)
	if strings.Contains(title, "正确答案") || strings.Contains(title, "x=2") {
		t.Fatalf("期望学生端教具卡片标题脱敏，实际=%q", title)
	}
	uiPayload, _ := card["uiPayload"].(map[string]any)
	if uiPayload["toolId"] != subjecttool.ToolGeometryFunctionBoard {
		t.Fatalf("期望 toolId=geometry-function-board，实际=%+v", uiPayload)
	}
	if caption, _ := uiPayload["caption"].(string); strings.Contains(caption, "最终答案") {
		t.Fatalf("期望学生端教具卡片说明脱敏，实际=%q", caption)
	}

	// 2. Mock 离线导学模式下，针对理科学科场景自动推荐安全探究卡片
	_, mockCards := ExtractAndBuildTutorSubjectToolCards(
		context.Background(),
		"很棒的思考，我们先一起看看欧姆定律中电流和电阻的关系。",
		"物理",
		"欧姆定律串联分压我老记混",
		ai.ProviderMock,
		"stu-1",
		"sch-1",
		"zh-CN",
		nil,
		nil,
	)
	if len(mockCards) != 1 {
		t.Fatalf("期望 Mock 物理电路提问自动生成 1 张学科教具卡片，实际=%d", len(mockCards))
	}
	mockPayload, _ := mockCards[0]["uiPayload"].(map[string]any)
	if mockPayload["toolId"] != subjecttool.ToolCircuitLab {
		t.Fatalf("期望自动推荐 circuit-lab，实际=%+v", mockPayload)
	}
}
