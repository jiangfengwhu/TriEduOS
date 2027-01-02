package subjecttool

import (
	"strings"
	"testing"
)

func TestValidateAndSanitize_WhitelistAndPerToolSanitization(t *testing.T) {
	// 1. 拒绝未知 tool_id
	if _, err := ValidateAndSanitize(RenderInput{ToolID: "unknown-malicious-tool"}); err == nil {
		t.Fatalf("期望未知 tool_id 被严格白名单拒绝")
	}

	// 2. 元素周期表：兼容 snake_case 别名、过滤非法元素与越界原子序数
	pt, err := ValidateAndSanitize(RenderInput{
		ToolID: ToolPeriodicTable,
		Title:  "卤族元素对比",
		InitialState: map[string]any{
			"highlighted_elements": []any{"F", "Cl", 35, 999, "<script>", "Cl"},
			"selected_element":     "Cl",
			"category_filter":      "halogen",
			"search_query":         "氯",
		},
		Caption:         "对比卤族元素的原子序数变化。",
		GuidingQuestion: "从 F 到 Br，最外层电子数有什么共同特点？",
	})
	if err != nil {
		t.Fatalf("元素周期表清洗失败: %v", err)
	}
	if pt.Subject != "化学" || pt.Mode != "embedded" {
		t.Fatalf("期望默认学科为化学、模式为 embedded，实际=%+v", pt)
	}
	hl, _ := pt.InitialState["highlightedElements"].([]string)
	if len(hl) != 3 || hl[0] != "F" || hl[1] != "Cl" || hl[2] != "35" {
		t.Fatalf("期望去重清洗后的高亮元素为 [F Cl 35]，实际=%v", hl)
	}
	if pt.InitialState["selectedElement"] != "Cl" || pt.InitialState["categoryFilter"] != "halogen" {
		t.Fatalf("元素周期表选中项或分类筛选异常: %+v", pt.InitialState)
	}

	// 3. 几何与函数画板：过滤危险表达式，钳制数值范围
	geo, err := ValidateAndSanitize(RenderInput{
		ToolID: ToolGeometryFunctionBoard,
		InitialState: map[string]any{
			"preset_id": "custom",
			"viewport":  map[string]any{"xMin": -999, "xMax": 999, "yMin": -10, "yMax": 10},
			"functions": []any{
				map[string]any{"expression": "a*x^2 + 1", "color": "marker", "label": "抛物线"},
				map[string]any{"expression": "eval(alert(1))", "color": "red"},
				map[string]any{"expression": "x; process.exit()", "color": "green"},
			},
			"parameters": []any{
				map[string]any{"name": "a", "value": 500, "min": -5, "max": 5, "step": 0.5},
				map[string]any{"name": "x", "value": 1}, // x 不可作为参数滑块
			},
			"shapes": []any{
				map[string]any{"type": "point", "x": 1, "y": 2, "label": "顶点"},
				map[string]any{"type": "circle", "cx": 0, "cy": 0, "r": 999},
			},
		},
	})
	if err != nil {
		t.Fatalf("几何函数画板清洗失败: %v", err)
	}
	fns, _ := geo.InitialState["functions"].([]map[string]any)
	if len(fns) != 1 || fns[0]["expression"] != "a*x^2 + 1" {
		t.Fatalf("期望仅保留 1 条安全数学表达式，实际=%+v", fns)
	}
	params, _ := geo.InitialState["parameters"].([]map[string]any)
	if len(params) != 1 || params[0]["name"] != "a" || params[0]["value"] != 5.0 {
		t.Fatalf("期望参数 a 被钳制到 5 且忽略 x，实际=%+v", params)
	}
	vp, _ := geo.InitialState["viewport"].(map[string]any)
	if vp["xMin"] != -200.0 || vp["xMax"] != 200.0 {
		t.Fatalf("期望视口范围钳制在 [-200, 200]，实际=%+v", vp)
	}

	// 4. 直流电路实验台：钳制电压与电阻，兼容 snake_case
	cir, err := ValidateAndSanitize(RenderInput{
		ToolID: ToolCircuitLab,
		InitialState: map[string]any{
			"preset_id":            "parallel",
			"voltage_v":            100,
			"main_switch_closed":   true,
			"branch_switch_closed": false,
			"components": []any{
				map[string]any{"id": "r1", "resistance_ohm": 250},
				map[string]any{"id": "l1", "resistance_ohm": -5},
			},
		},
	})
	if err != nil {
		t.Fatalf("电路实验台清洗失败: %v", err)
	}
	if cir.InitialState["voltageV"] != 24.0 || cir.InitialState["branchSwitchClosed"] != false {
		t.Fatalf("电路电压或支路开关清洗异常: %+v", cir.InitialState)
	}
	comps, _ := cir.InitialState["components"].([]map[string]any)
	if len(comps) != 2 || comps[0]["resistanceOhm"] != 100.0 || comps[1]["resistanceOhm"] != 0.0 {
		t.Fatalf("电路电阻钳制异常: %+v", comps)
	}
}

func TestExtractDirectives_ParsesAndStripsCleanly(t *testing.T) {
	reply := "我们先观察串联电路的电流变化。\n<subject_tool>{\"tool_id\":\"circuit-lab\",\"title\":\"串联分压探究\",\"initial_state\":{\"presetId\":\"series\",\"voltageV\":12}}</subject_tool>\n试着调大 R1 的阻值，看看总电流怎么变？"
	clean, payloads := ExtractDirectives(reply)
	if strings.Contains(clean, "<subject_tool>") || strings.Contains(clean, "presetId") {
		t.Fatalf("期望清理后的文本不包含 subject_tool 标签与原始 JSON，实际=%q", clean)
	}
	if len(payloads) != 1 || payloads[0].ToolID != ToolCircuitLab || payloads[0].Title != "串联分压探究" {
		t.Fatalf("期望提取 1 个电路教具载荷，实际=%+v", payloads)
	}
}

func TestSuggestFallbackPayload(t *testing.T) {
	if p := SuggestFallbackPayload("化学", "帮我理解碱金属元素周期律"); p == nil || p.ToolID != ToolPeriodicTable {
		t.Fatalf("期望化学元素周期律命中 periodic-table，实际=%+v", p)
	}
	if p := SuggestFallbackPayload("数学", "二次函数配方法顶点怎么移动"); p == nil || p.ToolID != ToolGeometryFunctionBoard {
		t.Fatalf("期望二次函数命中 geometry-function-board，实际=%+v", p)
	}
	if p := SuggestFallbackPayload("物理", "欧姆定律串联分压"); p == nil || p.ToolID != ToolCircuitLab {
		t.Fatalf("期望欧姆定律命中 circuit-lab，实际=%+v", p)
	}
	if p := SuggestFallbackPayload("数学", "微积分求导数和切线斜率"); p == nil || p.ToolID != ToolMathFunctionGrapher {
		t.Fatalf("期望微积分命中 math-function-grapher，实际=%+v", p)
	}
	if p := SuggestFallbackPayload("物理", "平抛运动和斜面受力分析"); p == nil || p.ToolID != ToolPhysicsMechanicsLab {
		t.Fatalf("期望平抛运动命中 physics-mechanics-lab，实际=%+v", p)
	}
	if p := SuggestFallbackPayload("物理", "凸透镜成像与光的折射"); p == nil || p.ToolID != ToolPhysicsOpticsLab {
		t.Fatalf("期望凸透镜成像命中 physics-optics-lab，实际=%+v", p)
	}
	if p := SuggestFallbackPayload("物理", "洛伦兹力与理想气体热力学"); p == nil || p.ToolID != ToolPhysicsEMThermoLab {
		t.Fatalf("期望电磁热力学命中 physics-em-thermo-lab，实际=%+v", p)
	}
	if p := SuggestFallbackPayload("化学", "酸碱滴定曲线与VSEPR分子构型"); p == nil || p.ToolID != ToolChemistrySolutionLab {
		t.Fatalf("期望酸碱滴定命中 chemistry-solution-lab，实际=%+v", p)
	}
	if p := SuggestFallbackPayload("生物", "孟德尔遗传旁氏表与DNA双螺旋"); p == nil || p.ToolID != ToolBiologyLab {
		t.Fatalf("期望遗传学命中 biology-lab，实际=%+v", p)
	}
	if p := SuggestFallbackPayload("地理", "等高线地形剖面与时区换算"); p == nil || p.ToolID != ToolGeographyAstronomyLab {
		t.Fatalf("期望等高线命中 geography-astronomy-lab，实际=%+v", p)
	}
	if p := SuggestFallbackPayload("英语", "完形填空怎么做"); p != nil {
		t.Fatalf("期望英语完形填空不误触发理科学科教具，实际=%+v", p)
	}
}

func TestAllTenToolsRegisteredAndAliasNormalized(t *testing.T) {
	ids := AllowedToolIDs()
	if len(ids) != 10 {
		t.Fatalf("期望注册 10 款全学科教具，实际=%d (%v)", len(ids), ids)
	}
	for _, id := range ids {
		p, err := ValidateAndSanitize(RenderInput{ToolID: id})
		if err != nil {
			t.Fatalf("教具 %q 校验失败: %v", id, err)
		}
		if p.ToolID != id || p.Title == "" || p.Subject == "" {
			t.Fatalf("教具 %q 默认载荷不完整: %+v", id, p)
		}
	}

	// 兼容旧别名 function-grapher -> math-function-grapher
	aliasPayload, err := ValidateAndSanitize(RenderInput{
		ToolID: "function-grapher",
		InitialState: map[string]any{
			"showDerivative": true,
			"curves": []any{
				map[string]any{"expression": "sin(x) + x^2", "color": "ink-you"},
				map[string]any{"expression": "eval(alert(1))", "color": "red"},
			},
		},
	})
	if err != nil {
		t.Fatalf("期望别名 function-grapher 自动归一化，实际错误: %v", err)
	}
	if aliasPayload.ToolID != ToolMathFunctionGrapher {
		t.Fatalf("期望归一化后 ToolID=%q，实际=%q", ToolMathFunctionGrapher, aliasPayload.ToolID)
	}
	curves, _ := aliasPayload.InitialState["curves"].([]map[string]any)
	if len(curves) != 1 || curves[0]["expression"] != "sin(x) + x^2" {
		t.Fatalf("期望仅保留 1 条安全曲线表达式，实际=%+v", curves)
	}
}
