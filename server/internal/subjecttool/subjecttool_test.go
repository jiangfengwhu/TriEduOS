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
	if curves[0]["showDerivative"] != true {
		t.Fatalf("期望兼容旧顶层 showDerivative 并透传到曲线级，实际=%+v", curves[0])
	}
}

func TestValidateAndSanitize_AllTenToolsContractAlignment(t *testing.T) {
	// 与前端 tests/frontend-subject-tool-contract-alignment.test.ts 保持完全一致的 10 款教具 JSON 样本
	samples := []struct {
		toolID string
		raw    string
		check  func(t *testing.T, state map[string]any)
	}{
		{
			toolID: ToolPeriodicTable,
			raw: `{
				"highlightedElements": ["Fe", "Cu", "Zn"],
				"selectedElement": "Fe",
				"categoryFilter": "transition-metal",
				"searchQuery": "铁",
				"phaseFilter": "solid",
				"periodFilter": 4,
				"groupFilter": 8,
				"formulaInput": "Fe2O3"
			}`,
			check: func(t *testing.T, s map[string]any) {
				if s["phaseFilter"] != "solid" || s["periodFilter"] != 4 || s["groupFilter"] != 8 || s["formulaInput"] != "Fe2O3" {
					t.Fatalf("periodic-table 进阶字段丢失: %+v", s)
				}
			},
		},
		{
			toolID: ToolMathFunctionGrapher,
			raw: `{
				"coordinateMode": "parametric",
				"viewport": {"xMin": -6, "xMax": 6, "yMin": -6, "yMax": 6},
				"curves": [
					{
						"id": "curve-1",
						"expression": "3*cos(t)",
						"expressionY": "2*sin(t)",
						"color": "purple",
						"visible": true,
						"label": "椭圆",
						"showDerivative": true,
						"tMin": 0,
						"tMax": 6.28
					},
					{
						"id": "curve-2",
						"expression": "sin(x)",
						"color": "teal",
						"visible": true,
						"showDerivative": false
					}
				],
				"parameters": [{"name": "a", "value": 2, "min": -5, "max": 5, "step": 0.5}],
				"showKeyPoints": false,
				"integral": {"enabled": true, "curveId": "curve-2", "x1": 0, "x2": 3.14},
				"angleMode": "deg"
			}`,
			check: func(t *testing.T, s map[string]any) {
				if s["coordinateMode"] != "parametric" || s["showKeyPoints"] != false || s["angleMode"] != "deg" {
					t.Fatalf("math-function-grapher 顶层字段丢失: %+v", s)
				}
				curves, _ := s["curves"].([]map[string]any)
				if len(curves) != 2 || curves[0]["expressionY"] != "2*sin(t)" || curves[0]["color"] != "purple" || curves[0]["showDerivative"] != true || curves[0]["tMin"] != 0.0 || curves[0]["tMax"] != 6.28 {
					t.Fatalf("math-function-grapher 曲线 1 字段异常: %+v", curves)
				}
				if curves[1]["color"] != "teal" {
					t.Fatalf("math-function-grapher 曲线 2 teal 颜色丢失: %+v", curves[1])
				}
				integ, _ := s["integral"].(map[string]any)
				if integ == nil || integ["enabled"] != true || integ["curveId"] != "curve-2" || integ["x1"] != 0.0 || integ["x2"] != 3.14 {
					t.Fatalf("math-function-grapher integral 字段异常: %+v", integ)
				}
			},
		},
		{
			toolID: ToolGeometryFunctionBoard,
			raw: `{
				"presetId": "circumcircle",
				"viewport": {"xMin": -6, "xMax": 6, "yMin": -5, "yMax": 7},
				"functions": [],
				"parameters": [],
				"shapes": [],
				"dynamicScene": {
					"objects": [
						{"id": "pA", "kind": "free-point", "x": -3, "y": -1, "label": "A"},
						{"id": "pB", "kind": "free-point", "x": 3, "y": -1, "label": "B"},
						{"id": "pC", "kind": "free-point", "x": 0, "y": 3.5, "label": "C"},
						{"id": "tri", "kind": "polygon", "pointIds": ["pA", "pB", "pC"], "showMetrics": true}
					]
				}
			}`,
			check: func(t *testing.T, s map[string]any) {
				if s["presetId"] != "circumcircle" {
					t.Fatalf("期望 presetId=circumcircle，实际=%v", s["presetId"])
				}
				ds, _ := s["dynamicScene"].(map[string]any)
				objs, _ := ds["objects"].([]map[string]any)
				if len(objs) != 4 || objs[3]["kind"] != "polygon" {
					t.Fatalf("dynamicScene 未完整保留: %+v", ds)
				}
			},
		},
		{
			toolID: ToolCircuitLab,
			raw: `{
				"presetId": "mixed",
				"sourceMode": "ac",
				"acFrequencyHz": 60,
				"voltageV": 12,
				"mainSwitchClosed": true,
				"branchSwitchClosed": false,
				"components": [
					{"id": "r1", "kind": "resistor", "label": "R1", "resistanceOhm": 8}
				]
			}`,
			check: func(t *testing.T, s map[string]any) {
				if s["presetId"] != "mixed" || s["sourceMode"] != "ac" || s["acFrequencyHz"] != 60.0 || s["voltageV"] != 12.0 {
					t.Fatalf("circuit-lab 交流字段异常: %+v", s)
				}
			},
		},
		{
			toolID: ToolPhysicsMechanicsLab,
			raw: `{
				"activeTab": "projectile",
				"incline": {"angleDeg": 35, "massKg": 5, "frictionCoeff": 0.25, "gravity": 9.8},
				"pendulum": {"lengthM": 1.8, "massKg": 2, "initialAngleDeg": 40, "damping": 0.1, "gravity": 9.8},
				"projectile": {"v0": 28, "angleDeg": 50, "h0": 10, "gravity": 9.8, "airDragEnabled": true}
			}`,
			check: func(t *testing.T, s map[string]any) {
				if s["activeTab"] != "projectile" {
					t.Fatalf("期望 activeTab=projectile，实际=%+v", s)
				}
				pro, _ := s["projectile"].(map[string]any)
				if pro == nil || pro["v0"] != 28.0 || pro["angleDeg"] != 50.0 || pro["h0"] != 10.0 || pro["airDragEnabled"] != true {
					t.Fatalf("physics-mechanics-lab projectile 嵌套字段异常: %+v", pro)
				}
			},
		},
		{
			toolID: ToolPhysicsOpticsLab,
			raw: `{
				"activeTab": "refraction",
				"lens": {"lensType": "concave", "objectDistanceCm": 22, "focalLengthCm": 12, "objectHeightCm": 5},
				"refraction": {"incidentAngleDeg": 42, "n1": 1.33, "n2": 1.52}
			}`,
			check: func(t *testing.T, s map[string]any) {
				if s["activeTab"] != "refraction" {
					t.Fatalf("期望 activeTab=refraction，实际=%+v", s)
				}
				lens, _ := s["lens"].(map[string]any)
				ref, _ := s["refraction"].(map[string]any)
				if lens["lensType"] != "concave" || ref["incidentAngleDeg"] != 42.0 || ref["n1"] != 1.33 || ref["n2"] != 1.52 {
					t.Fatalf("physics-optics-lab 嵌套字段异常: %+v", s)
				}
			},
		},
		{
			toolID: ToolChemistrySolutionLab,
			raw: `{
				"activeTab": "solubility",
				"titration": {
					"analyteId": "ch3cooh",
					"titrantId": "naoh",
					"analyteConcM": 0.2,
					"analyteVolMl": 30,
					"titrantConcM": 0.15,
					"titrantVolMl": 18,
					"addedWaterMl": 20,
					"indicatorId": "methyl-orange"
				},
				"solubility": {
					"soluteId": "kmno4",
					"soluteMoles": 0.6,
					"solventVolL": 0.8
				}
			}`,
			check: func(t *testing.T, s map[string]any) {
				if s["activeTab"] != "solubility" {
					t.Fatalf("期望 activeTab=solubility，实际=%+v", s)
				}
				tit, _ := s["titration"].(map[string]any)
				sol, _ := s["solubility"].(map[string]any)
				if tit["analyteId"] != "ch3cooh" || tit["indicatorId"] != "methyl-orange" || sol["soluteId"] != "kmno4" || sol["soluteMoles"] != 0.6 {
					t.Fatalf("chemistry-solution-lab 嵌套字段异常: %+v", s)
				}
			},
		},
		{
			toolID: ToolPhysicsEMThermoLab,
			raw: `{
				"activeTab": "lorentz",
				"fields": {
					"subMode": "magnet",
					"magnetSource": "solenoid",
					"magnetFlipped": true,
					"charges": [{"id": "q1", "x": 180, "y": 150, "qUc": 6}],
					"probeX": 260,
					"probeY": 140,
					"compassX": 320,
					"compassY": 120,
					"showFieldLines": true,
					"showEquipotentials": false,
					"showVectors": true
				},
				"faraday": {"coilTurns": 8, "fieldStrengthT": 1.6, "magnetX": 0.4, "magnetFlipped": true, "autoOscillate": true},
				"lorentz": {"fieldMode": "velocity-selector", "particlePreset": "alpha", "chargeE": 2, "massU": 4, "v0Kms": 250, "magneticB_mT": 40, "electricE_kVm": 35},
				"gas": {"processType": "isothermal", "moles": 2.5, "temperatureK": 420, "volumeL": 15}
			}`,
			check: func(t *testing.T, s map[string]any) {
				if s["activeTab"] != "lorentz" {
					t.Fatalf("期望 activeTab=lorentz，实际=%+v", s)
				}
				fields, _ := s["fields"].(map[string]any)
				charges, _ := fields["charges"].([]map[string]any)
				if len(charges) != 1 || charges[0]["qUc"] != 6.0 || fields["showEquipotentials"] != false {
					t.Fatalf("physics-em-thermo-lab fields 异常: %+v", fields)
				}
				lor, _ := s["lorentz"].(map[string]any)
				if lor["fieldMode"] != "velocity-selector" || lor["particlePreset"] != "alpha" || lor["magneticB_mT"] != 40.0 {
					t.Fatalf("physics-em-thermo-lab lorentz 异常: %+v", lor)
				}
			},
		},
		{
			toolID: ToolBiologyLab,
			raw: `{
				"activeTab": "enzyme-photo",
				"microscope": {
					"specimenId": "onion-plasmolysis",
					"objectiveMag": 100,
					"coarseFocus": 62,
					"fineFocus": 48,
					"apertureBrightness": 75,
					"solutionTonicity": "hypertonic",
					"selectedOrganelleId": "vacuole"
				},
				"genetics": {"mode": "dihybrid", "parent1Genotype": "AaBb", "parent2Genotype": "Aabb"},
				"dna": {"templateStrand": "ATGGCCATTGTA", "mutationKind": "substitution", "mutationIndex": 6, "mutationBase": "G"},
				"enzymePhoto": {
					"subMode": "photosynthesis",
					"temperatureC": 40,
					"pH": 6.5,
					"substrateConc": 70,
					"inhibitor": "competitive",
					"lightIntensity": 85,
					"co2ConcPpm": 650,
					"photoTempC": 28
				}
			}`,
			check: func(t *testing.T, s map[string]any) {
				if s["activeTab"] != "enzyme-photo" {
					t.Fatalf("期望 activeTab=enzyme-photo，实际=%+v", s)
				}
				mic, _ := s["microscope"].(map[string]any)
				dna, _ := s["dna"].(map[string]any)
				ep, _ := s["enzymePhoto"].(map[string]any)
				if mic["objectiveMag"] != 100 || dna["templateStrand"] != "ATGGCCATTGTA" || ep["subMode"] != "photosynthesis" || ep["co2ConcPpm"] != 650.0 {
					t.Fatalf("biology-lab 嵌套字段异常: %+v", s)
				}
			},
		},
		{
			toolID: ToolGeographyAstronomyLab,
			raw: `{
				"activeTab": "timezone",
				"earthOrbit": {"dayOfYear": 355, "obliquityDeg": 23.44, "observerLatDeg": 40},
				"contour": {"terrainId": "saddle", "pointAX": 20, "pointAY": 30, "pointBX": 80, "pointBY": 70},
				"circulation": {"layerMode": "ocean-currents", "seasonMonth": 1, "selectedFeatureId": "kuroshio"},
				"timezone": {
					"baseCityId": "tokyo",
					"baseHour": 14,
					"baseMinute": 30,
					"baseDateStr": "2026-12-22",
					"destCityId": "london",
					"flightHours": 13.5
				}
			}`,
			check: func(t *testing.T, s map[string]any) {
				if s["activeTab"] != "timezone" {
					t.Fatalf("期望 activeTab=timezone，实际=%+v", s)
				}
				eo, _ := s["earthOrbit"].(map[string]any)
				tz, _ := s["timezone"].(map[string]any)
				if eo["dayOfYear"] != 355 || tz["baseCityId"] != "tokyo" || tz["baseDateStr"] != "2026-12-22" || tz["flightHours"] != 13.5 {
					t.Fatalf("geography-astronomy-lab 嵌套字段异常: %+v", s)
				}
			},
		},
	}

	for _, tc := range samples {
		t.Run(tc.toolID, func(t *testing.T) {
			rawMap := asMap(tc.raw)
			if rawMap == nil {
				t.Fatalf("JSON 样本解析失败")
			}
			sanitized, err := ValidateAndSanitize(RenderInput{
				ToolID:       tc.toolID,
				InitialState: rawMap,
			})
			if err != nil {
				t.Fatalf("ValidateAndSanitize(%s) 失败: %v", tc.toolID, err)
			}
			tc.check(t, sanitized.InitialState)
		})
	}
}

func TestValidateAndSanitize_LegacyPresetIdAliasesAndSecurity(t *testing.T) {
	// 1. 历史扁平 presetId 别名映射
	aliasCases := []struct {
		toolID      string
		legacyKey   string
		expectedTab string
	}{
		{ToolPhysicsEMThermoLab, "electric-field", "fields"},
		{ToolPhysicsEMThermoLab, "ideal-gas", "gas"},
		{ToolGeographyAstronomyLab, "seasons", "earth-orbit"},
		{ToolGeographyAstronomyLab, "plate-tectonics", "circulation"},
		{ToolBiologyLab, "punnett", "genetics"},
		{ToolBiologyLab, "photosynthesis", "enzyme-photo"},
		{ToolChemistrySolutionLab, "ph-meter", "titration"},
		{ToolPhysicsMechanicsLab, "spring", "pendulum"},
		{ToolPhysicsOpticsLab, "mirror", "lens"},
	}
	for _, tc := range aliasCases {
		p, err := ValidateAndSanitize(RenderInput{
			ToolID:       tc.toolID,
			InitialState: map[string]any{"presetId": tc.legacyKey},
		})
		if err != nil {
			t.Fatalf("%s 别名 %q 清洗失败: %v", tc.toolID, tc.legacyKey, err)
		}
		if p.InitialState["activeTab"] != tc.expectedTab {
			t.Fatalf("%s 期望 presetId=%q 映射为 activeTab=%q，实际=%+v", tc.toolID, tc.legacyKey, tc.expectedTab, p.InitialState)
		}
	}

	// 2. geometry-function-board dynamicScene 安全校验：过滤非法 kind 与恶意颜色
	geo, err := ValidateAndSanitize(RenderInput{
		ToolID: ToolGeometryFunctionBoard,
		InitialState: map[string]any{
			"presetId": "incircle",
			"dynamicScene": map[string]any{
				"objects": []any{
					map[string]any{"id": "p1", "kind": "free-point", "x": 999, "y": -999, "label": "A", "color": "javascript:alert(1)"},
					map[string]any{"id": "bad", "kind": "eval-script", "x": 0, "y": 0},
					map[string]any{"id": "poly-bad", "kind": "polygon", "pointIds": []any{"p1", "p2"}},
				},
			},
		},
	})
	if err != nil {
		t.Fatalf("incircle + dynamicScene 清洗失败: %v", err)
	}
	if geo.InitialState["presetId"] != "incircle" {
		t.Fatalf("期望保留 presetId=incircle，实际=%v", geo.InitialState["presetId"])
	}
	ds, _ := geo.InitialState["dynamicScene"].(map[string]any)
	objs, _ := ds["objects"].([]map[string]any)
	if len(objs) != 1 || objs[0]["x"] != 200.0 || objs[0]["y"] != -200.0 {
		t.Fatalf("期望仅保留 1 个合法对象且坐标钳制到 [-200,200]，实际=%+v", objs)
	}
	if _, hasColor := objs[0]["color"]; hasColor {
		t.Fatalf("期望恶意颜色字符串被过滤，实际=%+v", objs[0])
	}

	// 3. math-function-grapher 危险 expressionY 被过滤
	mfg, err := ValidateAndSanitize(RenderInput{
		ToolID: ToolMathFunctionGrapher,
		InitialState: map[string]any{
			"coordinateMode": "parametric",
			"curves": []any{
				map[string]any{"expression": "cos(t)", "expressionY": "window.alert(1)"},
			},
		},
	})
	if err != nil {
		t.Fatalf("math-function-grapher 清洗失败: %v", err)
	}
	curves, _ := mfg.InitialState["curves"].([]map[string]any)
	if len(curves) != 1 {
		t.Fatalf("期望保留安全 expression 曲线，实际=%+v", curves)
	}
	if _, hasY := curves[0]["expressionY"]; hasY {
		t.Fatalf("期望危险 expressionY 被过滤，实际=%+v", curves[0])
	}
}

func TestSpecDescriptionsAndFallbackHaveNoInvalidModes(t *testing.T) {
	forbiddenModes := []string{
		"equation-balancer",
		"vsepr",
		"double-slit",
		"prism",
		"spring",
		"collision",
		"gravitation",
		"mitosis",
		"ecology",
		"双缝干涉",
		"三棱镜",
		"方程式配平",
		"VSEPR",
		"细胞分裂",
		"生态金字塔",
		"天体轨道",
		"弹性碰撞",
	}
	for _, id := range AllowedToolIDs() {
		spec, ok := Get(id)
		if !ok {
			t.Fatalf("未找到已注册工具 %s", id)
		}
		for _, bad := range forbiddenModes {
			if strings.Contains(spec.Description, bad) {
				t.Fatalf("工具 %s 描述仍包含前端不存在的模式 %q: %s", id, bad, spec.Description)
			}
		}
	}

	// 验证 6 款新增实验台的 SuggestFallbackPayload 输出规范 activeTab 与嵌套子对象
	fallbackChecks := []struct {
		subject     string
		msg         string
		toolID      string
		expectedTab string
		nestedKey   string
	}{
		{"物理", "平抛运动轨迹怎么分析", ToolPhysicsMechanicsLab, "projectile", "projectile"},
		{"物理", "凸透镜成像规律", ToolPhysicsOpticsLab, "lens", "lens"},
		{"化学", "酸碱滴定曲线 pH 突跃", ToolChemistrySolutionLab, "titration", "titration"},
		{"物理", "电场线与等势面分布", ToolPhysicsEMThermoLab, "fields", "fields"},
		{"生物", "孟德尔遗传杂交实验", ToolBiologyLab, "genetics", "genetics"},
		{"地理", "四季太阳高度角变化", ToolGeographyAstronomyLab, "earth-orbit", "earthOrbit"},
	}
	for _, tc := range fallbackChecks {
		p := SuggestFallbackPayload(tc.subject, tc.msg)
		if p == nil || p.ToolID != tc.toolID {
			t.Fatalf("SuggestFallbackPayload(%q, %q) 期望 %s，实际=%+v", tc.subject, tc.msg, tc.toolID, p)
		}
		if p.InitialState["activeTab"] != tc.expectedTab {
			t.Fatalf("期望 %s activeTab=%q，实际=%+v", tc.toolID, tc.expectedTab, p.InitialState)
		}
		if _, hasPreset := p.InitialState["presetId"]; hasPreset {
			t.Fatalf("期望 %s 不再输出扁平 presetId，实际=%+v", tc.toolID, p.InitialState)
		}
		if _, hasNested := p.InitialState[tc.nestedKey].(map[string]any); !hasNested {
			t.Fatalf("期望 %s 包含嵌套子对象 %q，实际=%+v", tc.toolID, tc.nestedKey, p.InitialState)
		}
	}
}
