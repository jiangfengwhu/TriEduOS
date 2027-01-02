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

func TestGuardSubjectToolPayloadForStudent_ExtendedFieldsAndDynamicScene(t *testing.T) {
	// 1. periodic-table formulaInput 命中参考答案时清空并上报审计
	var formulaEvents []GuardrailEventRecord
	ptPayload, err := subjecttool.ValidateAndSanitize(subjecttool.RenderInput{
		ToolID:  subjecttool.ToolPeriodicTable,
		Title:   "常见化学式摩尔质量探究",
		Subject: "化学",
		InitialState: map[string]any{
			"selectedElement": "S",
			"formulaInput":    "H2SO4",
		},
	})
	if err != nil {
		t.Fatalf("ValidateAndSanitize periodic-table failed: %v", err)
	}
	guardedPT, triggered := GuardSubjectToolPayloadForStudent(
		context.Background(),
		ptPayload,
		"stu-pt-1",
		"sch-1",
		"zh-CN",
		[]string{"H2SO4"},
		func(_ context.Context, ev GuardrailEventRecord) { formulaEvents = append(formulaEvents, ev) },
	)
	if !triggered || guardedPT.InitialState["formulaInput"] != "" || len(formulaEvents) == 0 {
		t.Fatalf("期望 formulaInput=H2SO4 触发防泄题清空并上报审计，triggered=%v state=%+v events=%+v", triggered, guardedPT.InitialState, formulaEvents)
	}

	// 2. math-function-grapher curves[].expressionY 命中参考答案时剔除曲线并上报审计
	var exprYEvents []GuardrailEventRecord
	mfgPayload, err := subjecttool.ValidateAndSanitize(subjecttool.RenderInput{
		ToolID:  subjecttool.ToolMathFunctionGrapher,
		Title:   "参数方程轨迹探究",
		Subject: "数学",
		InitialState: map[string]any{
			"coordinateMode": "parametric",
			"curves": []any{
				map[string]any{"id": "c1", "expression": "cos(t)", "expressionY": "2*sin(t)+1", "color": "purple"},
				map[string]any{"id": "c2", "expression": "cos(t)", "expressionY": "sin(t)", "color": "teal"},
			},
		},
	})
	if err != nil {
		t.Fatalf("ValidateAndSanitize math-function-grapher failed: %v", err)
	}
	guardedMFG, mfgTriggered := GuardSubjectToolPayloadForStudent(
		context.Background(),
		mfgPayload,
		"stu-mfg-1",
		"sch-1",
		"zh-CN",
		[]string{"2*sin(t)+1"},
		func(_ context.Context, ev GuardrailEventRecord) { exprYEvents = append(exprYEvents, ev) },
	)
	curves, _ := guardedMFG.InitialState["curves"].([]map[string]any)
	if !mfgTriggered || len(curves) != 1 || curves[0]["id"] != "c2" || len(exprYEvents) == 0 {
		t.Fatalf("期望 expressionY 命中参考答案时剔除 c1 并保留 c2，triggered=%v curves=%+v events=%+v", mfgTriggered, curves, exprYEvents)
	}

	// 3. biology-lab parent1Genotype / parent2Genotype / templateStrand 命中参考答案时清空并上报审计
	var bioEvents []GuardrailEventRecord
	bioPayload, err := subjecttool.ValidateAndSanitize(subjecttool.RenderInput{
		ToolID:  subjecttool.ToolBiologyLab,
		Title:   "遗传与转录实验探究",
		Subject: "生物",
		InitialState: map[string]any{
			"activeTab": "genetics",
			"genetics": map[string]any{
				"mode":            "monohybrid",
				"parent1Genotype": "Aa",
				"parent2Genotype": "bb",
			},
			"dna": map[string]any{
				"templateStrand": "ATGGCCATTGTA",
			},
		},
	})
	if err != nil {
		t.Fatalf("ValidateAndSanitize biology-lab failed: %v", err)
	}
	guardedBio, bioTriggered := GuardSubjectToolPayloadForStudent(
		context.Background(),
		bioPayload,
		"stu-bio-1",
		"sch-1",
		"zh-CN",
		[]string{"Aa", "ATGGCCATTGTA"},
		func(_ context.Context, ev GuardrailEventRecord) { bioEvents = append(bioEvents, ev) },
	)
	genMap, _ := guardedBio.InitialState["genetics"].(map[string]any)
	dnaMap, _ := guardedBio.InitialState["dna"].(map[string]any)
	if !bioTriggered || genMap["parent1Genotype"] != "" || genMap["parent2Genotype"] != "bb" || dnaMap["templateStrand"] != "" || len(bioEvents) < 2 {
		t.Fatalf("期望 biology-lab 泄题基因型与模板链被清空而安全字段保留，triggered=%v gen=%+v dna=%+v events=%+v", bioTriggered, genMap, dnaMap, bioEvents)
	}

	// 4. geography-astronomy-lab timezone.baseDateStr 命中参考答案时清空并上报审计
	var geoAstEvents []GuardrailEventRecord
	geoAstPayload, err := subjecttool.ValidateAndSanitize(subjecttool.RenderInput{
		ToolID:  subjecttool.ToolGeographyAstronomyLab,
		Title:   "时区与日期换算探究",
		Subject: "地理",
		InitialState: map[string]any{
			"activeTab": "timezone",
			"timezone": map[string]any{
				"baseCityId":  "beijing",
				"destCityId":  "new-york",
				"baseDateStr": "2026-12-22",
			},
		},
	})
	if err != nil {
		t.Fatalf("ValidateAndSanitize geography-astronomy-lab failed: %v", err)
	}
	guardedGeoAst, geoAstTriggered := GuardSubjectToolPayloadForStudent(
		context.Background(),
		geoAstPayload,
		"stu-geo-1",
		"sch-1",
		"zh-CN",
		[]string{"2026-12-22"},
		func(_ context.Context, ev GuardrailEventRecord) { geoAstEvents = append(geoAstEvents, ev) },
	)
	tzMap, _ := guardedGeoAst.InitialState["timezone"].(map[string]any)
	if !geoAstTriggered || tzMap["baseDateStr"] != "" || len(geoAstEvents) == 0 {
		t.Fatalf("期望 baseDateStr 命中参考答案时清空并上报审计，triggered=%v tz=%+v events=%+v", geoAstTriggered, tzMap, geoAstEvents)
	}

	// 5. geometry-function-board dynamicScene.objects[].label 泄露答案时脱敏并上报审计
	var dsEvents []GuardrailEventRecord
	dsPayload, err := subjecttool.ValidateAndSanitize(subjecttool.RenderInput{
		ToolID:  subjecttool.ToolGeometryFunctionBoard,
		Title:   "三角形外接圆探究",
		Subject: "数学",
		InitialState: map[string]any{
			"presetId": "circumcircle",
			"dynamicScene": map[string]any{
				"objects": []any{
					map[string]any{"id": "pO", "kind": "free-point", "x": 0, "y": 1, "label": "正确答案是外心 O"},
				},
			},
		},
	})
	if err != nil {
		t.Fatalf("ValidateAndSanitize dynamicScene failed: %v", err)
	}
	guardedDS, dsTriggered := GuardSubjectToolPayloadForStudent(
		context.Background(),
		dsPayload,
		"stu-ds-1",
		"sch-1",
		"zh-CN",
		nil,
		func(_ context.Context, ev GuardrailEventRecord) { dsEvents = append(dsEvents, ev) },
	)
	dsMap, _ := guardedDS.InitialState["dynamicScene"].(map[string]any)
	dsObjs, _ := dsMap["objects"].([]map[string]any)
	if !dsTriggered || len(dsObjs) != 1 || dsObjs[0]["label"] != "探究对象" || len(dsEvents) == 0 {
		t.Fatalf("期望 dynamicScene.objects[].label 脱敏为探究对象并上报审计，triggered=%v objs=%+v events=%+v", dsTriggered, dsObjs, dsEvents)
	}
}
