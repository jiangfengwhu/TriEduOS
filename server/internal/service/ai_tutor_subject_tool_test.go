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

func TestGuardSubjectToolPayloadForStudent_GeometryExpressionAndPeriodicElements(t *testing.T) {
	// 1. geometry-function-board：functions[].expression 命中参考答案时剔除违规曲线，保留安全曲线并上报 socratic_answer_leak
	var mathEvents []GuardrailEventRecord
	mathPayload, err := subjecttool.ValidateAndSanitize(subjecttool.RenderInput{
		ToolID:  subjecttool.ToolGeometryFunctionBoard,
		Title:   "二次函数图像探究",
		Subject: "数学",
		InitialState: map[string]any{
			"presetId": "quadratic",
			"functions": []any{
				map[string]any{"id": "f1", "expression": "2*x^2 + 3*x - 1", "color": "ink-you", "label": "抛物线 A"},
				map[string]any{"id": "f2", "expression": "a*x^2 + b*x + c", "color": "blue", "label": "通用抛物线"},
			},
		},
	})
	if err != nil {
		t.Fatalf("ValidateAndSanitize failed: %v", err)
	}

	guardedMath, triggered := GuardSubjectToolPayloadForStudent(
		context.Background(),
		mathPayload,
		"stu-math-1",
		"sch-1",
		"zh-CN",
		[]string{"2*x^2+3*x-1"},
		func(_ context.Context, ev GuardrailEventRecord) {
			mathEvents = append(mathEvents, ev)
		},
	)
	if !triggered {
		t.Fatalf("期望 geometry-function-board 泄题函数表达式触发防泄题护栏")
	}
	fns, ok := guardedMath.InitialState["functions"].([]map[string]any)
	if !ok {
		t.Fatalf("期望 functions 保持 []map[string]any 契约，实际=%T", guardedMath.InitialState["functions"])
	}
	if len(fns) != 1 || fns[0]["id"] != "f2" || fns[0]["expression"] != "a*x^2 + b*x + c" {
		t.Fatalf("期望仅剔除泄题表达式曲线 f1 并保留安全曲线 f2，实际=%+v", fns)
	}
	if len(mathEvents) != 1 {
		t.Fatalf("期望上报 1 条 socratic_answer_leak 审计事件，实际=%d (%+v)", len(mathEvents), mathEvents)
	}
	if mathEvents[0].Category != SafetyCategoryAnswerLeak || mathEvents[0].SessionID != "" || mathEvents[0].StudentUserID != "stu-math-1" || mathEvents[0].SchoolID != "sch-1" {
		t.Fatalf("审计事件字段不符预期: %+v", mathEvents[0])
	}

	// 2. periodic-table：selectedElement 与 highlightedElements（[]string）命中 1-2 字符元素符号参考答案时置空/剔除并上报审计
	var chemEvents []GuardrailEventRecord
	chemPayload, err := subjecttool.ValidateAndSanitize(subjecttool.RenderInput{
		ToolID:  subjecttool.ToolPeriodicTable,
		Title:   "碱金属与常见元素探究",
		Subject: "化学",
		InitialState: map[string]any{
			"selectedElement":     "Na",
			"highlightedElements": []string{"H", "O", "Na", "Cl"},
			"searchQuery":         "正确答案是 Na",
		},
	})
	if err != nil {
		t.Fatalf("ValidateAndSanitize failed: %v", err)
	}

	guardedChem, chemTriggered := GuardSubjectToolPayloadForStudent(
		context.Background(),
		chemPayload,
		"stu-chem-1",
		"sch-1",
		"zh-CN",
		[]string{"Na"},
		func(_ context.Context, ev GuardrailEventRecord) {
			chemEvents = append(chemEvents, ev)
		},
	)
	if !chemTriggered {
		t.Fatalf("期望 periodic-table 泄题元素触发防泄题护栏")
	}
	if guardedChem.InitialState["selectedElement"] != nil {
		t.Fatalf("期望泄题 selectedElement 被置为 nil，实际=%#v", guardedChem.InitialState["selectedElement"])
	}
	hl, ok := guardedChem.InitialState["highlightedElements"].([]string)
	if !ok {
		t.Fatalf("期望 highlightedElements 保持 []string 契约，实际=%T", guardedChem.InitialState["highlightedElements"])
	}
	if len(hl) != 3 || hl[0] != "H" || hl[1] != "O" || hl[2] != "Cl" {
		t.Fatalf("期望 highlightedElements 剔除 Na 并保留 [H O Cl]，实际=%+v", hl)
	}
	if sq, _ := guardedChem.InitialState["searchQuery"].(string); sq != "" {
		t.Fatalf("期望泄题 searchQuery 被清空，实际=%q", sq)
	}
	if len(chemEvents) < 2 {
		t.Fatalf("期望至少上报 selectedElement 与 highlightedElements 审计事件，实际=%+v", chemEvents)
	}
	for _, ev := range chemEvents {
		if ev.Category != SafetyCategoryAnswerLeak || ev.SessionID != "" {
			t.Fatalf("期望审计事件 category=socratic_answer_leak 且 session_id 为空，实际=%+v", ev)
		}
	}

	// 3. []any 切片形态（如直接 JSON 反序列化）同样保留键名并清洗 1 字符元素符号与表达式
	var anySliceEvents []GuardrailEventRecord
	rawAnyPayload := subjecttool.SanitizedPayload{
		ToolID:  subjecttool.ToolPeriodicTable,
		Title:   "元素周期律探究",
		Subject: "化学",
		InitialState: map[string]any{
			"selectedElement":     "O",
			"highlightedElements": []any{"H", "O", "C"},
		},
	}
	guardedAny, anyTriggered := GuardSubjectToolPayloadForStudent(
		context.Background(),
		rawAnyPayload,
		"stu-chem-2",
		"sch-2",
		"zh-CN",
		[]string{"O"},
		func(_ context.Context, ev GuardrailEventRecord) {
			anySliceEvents = append(anySliceEvents, ev)
		},
	)
	if !anyTriggered {
		t.Fatalf("期望 []any 形态下 1 字符元素符号 O 命中防泄题护栏")
	}
	if guardedAny.InitialState["selectedElement"] != nil {
		t.Fatalf("期望 selectedElement=O 被置空，实际=%#v", guardedAny.InitialState["selectedElement"])
	}
	hlAny, ok := guardedAny.InitialState["highlightedElements"].([]any)
	if !ok || len(hlAny) != 2 || hlAny[0] != "H" || hlAny[1] != "C" {
		t.Fatalf("期望 []any highlightedElements 剔除 O 并保留 [H C]，实际=%#v", guardedAny.InitialState["highlightedElements"])
	}
	if len(anySliceEvents) != 2 {
		t.Fatalf("期望上报 2 条审计事件，实际=%d", len(anySliceEvents))
	}

	// 4. 非泄题教具应完整保留，不误触发护栏
	var cleanEvents []GuardrailEventRecord
	cleanPayload, err := subjecttool.ValidateAndSanitize(subjecttool.RenderInput{
		ToolID:  subjecttool.ToolPeriodicTable,
		Title:   "常见主族元素对比",
		Subject: "化学",
		InitialState: map[string]any{
			"selectedElement":     "H",
			"highlightedElements": []string{"H", "Li", "K"},
		},
	})
	if err != nil {
		t.Fatalf("ValidateAndSanitize failed: %v", err)
	}
	guardedClean, cleanTriggered := GuardSubjectToolPayloadForStudent(
		context.Background(),
		cleanPayload,
		"stu-chem-3",
		"sch-1",
		"zh-CN",
		[]string{"Na", "Cl"},
		func(_ context.Context, ev GuardrailEventRecord) {
			cleanEvents = append(cleanEvents, ev)
		},
	)
	if cleanTriggered || len(cleanEvents) != 0 {
		t.Fatalf("期望非泄题教具不触发护栏，triggered=%v events=%+v", cleanTriggered, cleanEvents)
	}
	if guardedClean.InitialState["selectedElement"] != "H" {
		t.Fatalf("期望非泄题 selectedElement 保持 H，实际=%#v", guardedClean.InitialState["selectedElement"])
	}
}
