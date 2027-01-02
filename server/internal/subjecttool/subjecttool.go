package subjecttool

import (
	"encoding/json"
	"fmt"
	"math"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"

	"github.com/jiangfengwhu/TriEduOS/server/internal/textutil"
)

const (
	// ToolMathFunctionGrapher 数学函数图像与微积分计算器插件 ID。
	ToolMathFunctionGrapher = "math-function-grapher"
	// ToolPeriodicTable 化学元素周期表插件 ID。
	ToolPeriodicTable = "periodic-table"
	// ToolGeometryFunctionBoard 数学几何与函数画板插件 ID。
	ToolGeometryFunctionBoard = "geometry-function-board"
	// ToolCircuitLab 物理直流电路实验台插件 ID。
	ToolCircuitLab = "circuit-lab"
	// ToolPhysicsMechanicsLab 物理力学虚拟实验室插件 ID。
	ToolPhysicsMechanicsLab = "physics-mechanics-lab"
	// ToolPhysicsOpticsLab 物理光学仿真实验台插件 ID。
	ToolPhysicsOpticsLab = "physics-optics-lab"
	// ToolChemistrySolutionLab 化学溶液与分子实验台插件 ID。
	ToolChemistrySolutionLab = "chemistry-solution-lab"
	// ToolPhysicsEMThermoLab 物理电磁与热力学实验台插件 ID。
	ToolPhysicsEMThermoLab = "physics-em-thermo-lab"
	// ToolBiologyLab 生物显微与遗传实验台插件 ID。
	ToolBiologyLab = "biology-lab"
	// ToolGeographyAstronomyLab 地理天文与地形实验台插件 ID。
	ToolGeographyAstronomyLab = "geography-astronomy-lab"

	maxTitleRunes           = 80
	maxSubjectRunes         = 32
	maxCaptionRunes         = 240
	maxGuidingQuestionRunes = 240
	maxHighlightedElements  = 20
	maxFunctions            = 8
	maxParameters           = 6
	maxShapes               = 16
	maxPolygonPoints        = 12
	maxExpressionRunes      = 120
)

// Spec 描述一个已注册学科互动教具插件的后端元信息与状态清洗函数。
// 结构设计可扩展，后续新增学科教具仅需注册新的 Spec。
type Spec struct {
	ID             string
	DefaultTitle   string
	DefaultSubject string
	Description    string
	SanitizeState  func(raw map[string]any) map[string]any
}

// RenderInput 表示调用学科互动教具工具或解析导学指令的原始参数。
type RenderInput struct {
	ToolID          string         `json:"tool_id"`
	Title           string         `json:"title,omitempty"`
	Subject         string         `json:"subject,omitempty"`
	InitialState    map[string]any `json:"initial_state,omitempty"`
	Caption         string         `json:"caption,omitempty"`
	GuidingQuestion string         `json:"guiding_question,omitempty"`
}

// SanitizedPayload 表示经过白名单校验与结构安全清洗后的学科教具载荷。
type SanitizedPayload struct {
	ToolID          string         `json:"toolId"`
	Title           string         `json:"title"`
	Subject         string         `json:"subject"`
	InitialState    map[string]any `json:"initialState"`
	Caption         string         `json:"caption,omitempty"`
	GuidingQuestion string         `json:"guidingQuestion,omitempty"`
	Mode            string         `json:"mode"`
}

var (
	registryMu    sync.RWMutex
	registryOrder []string
	registryMap   = map[string]Spec{}

	toolIDAliases = map[string]string{
		"function-grapher": ToolMathFunctionGrapher,
		"function-plotter": ToolMathFunctionGrapher,
	}

	validElementCategories = map[string]bool{
		"all":              true,
		"alkali-metal":     true,
		"alkaline-earth":   true,
		"transition-metal": true,
		"post-transition":  true,
		"metalloid":        true,
		"nonmetal":         true,
		"halogen":          true,
		"noble-gas":        true,
		"lanthanide":       true,
		"actinide":         true,
	}

	validElementPhases = map[string]bool{
		"all":    true,
		"solid":  true,
		"liquid": true,
		"gas":    true,
	}

	validCurveColors = map[string]bool{
		"ink-you": true,
		"marker":  true,
		"green":   true,
		"red":     true,
	}

	validGraphColors = map[string]bool{
		"ink-you": true,
		"marker":  true,
		"green":   true,
		"red":     true,
		"purple":  true,
		"teal":    true,
	}

	validGraphModes = map[string]bool{
		"cartesian":  true,
		"polar":      true,
		"parametric": true,
	}

	validGeometryPresets = map[string]bool{
		"quadratic":       true,
		"linear":          true,
		"trigonometric":   true,
		"pythagorean":     true,
		"inscribed-angle": true,
		"circumcircle":    true,
		"incircle":        true,
		"custom":          true,
	}

	validDynamicGeoKinds = map[string]bool{
		"free-point":             true,
		"midpoint":               true,
		"intersection":           true,
		"segment":                true,
		"line":                   true,
		"ray":                    true,
		"perpendicular-bisector": true,
		"angle-bisector":         true,
		"perpendicular-line":     true,
		"parallel-line":          true,
		"circle-two-points":      true,
		"circle-radius":          true,
		"polygon":                true,
		"translated":             true,
		"rotated":                true,
		"reflected":              true,
		"dilated":                true,
		"tangent-line":           true,
		"arc-sector":             true,
		"vector":                 true,
		"vector-op":              true,
		"conic":                  true,
		"measure-distance":       true,
		"measure-angle":          true,
		"measure-polygon":        true,
	}

	validCircuitPresets = map[string]bool{
		"series":   true,
		"parallel": true,
		"ohms-law": true,
		"mixed":    true,
	}

	reElementSymbol = regexp.MustCompile(`^[A-Z][a-z]?$`)
	reParamName     = regexp.MustCompile(`^[a-zA-Z]$`)
	reISODate       = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}$`)
	reSafeColorStr  = regexp.MustCompile(`^[a-zA-Z0-9#(),.\s%-]+$`)
	reNonDNABase    = regexp.MustCompile(`[^ATCG]`)
	// 仅允许安全数学表达式字符：字母、数字、空白、基本运算与括号逗号。
	reSafeMathExpr      = regexp.MustCompile(`^[0-9a-zA-Z\s+\-*/^().,]+$`)
	reDangerousMathWord = regexp.MustCompile(`(?i)\b(eval|function|return|window|document|global|process|require|import|constructor|prototype|__proto__|fetch|alert)\b`)
	reSubjectToolTag    = regexp.MustCompile(`(?s)<subject_tool>\s*(\{.*?\})\s*</subject_tool>`)
)

func init() {
	Register(Spec{
		ID:             ToolMathFunctionGrapher,
		DefaultTitle:   "函数图像与微积分计算器",
		DefaultSubject: "数学",
		Description:    "多曲线函数绘图、导数切线与定积分面积可视化计算器，支持直角/极坐标/参数方程与参数滑块实时变换。",
		SanitizeState:  sanitizeMathFunctionGrapherState,
	})
	Register(Spec{
		ID:             ToolGeometryFunctionBoard,
		DefaultTitle:   "几何与函数画板",
		DefaultSubject: "数学",
		Description:    "交互式坐标系与动态几何画板，支持函数变换、外接圆/内切圆等尺规作图（dynamicScene）与参数联动演示。",
		SanitizeState:  sanitizeGeometryBoardState,
	})
	Register(Spec{
		ID:             ToolCircuitLab,
		DefaultTitle:   "电路仿真实验台",
		DefaultSubject: "物理",
		Description:    "交互式交直流电路仿真实验台，支持串并联与混联拓扑、直流/交流电源（dc/ac）与频率调节、开关通断与电压/电阻调节。",
		SanitizeState:  sanitizeCircuitLabState,
	})
	Register(Spec{
		ID:             ToolPhysicsMechanicsLab,
		DefaultTitle:   "力学仿真实验室",
		DefaultSubject: "物理",
		Description:    "交互式力学实验台，支持斜面受力分解（incline）、单摆运动（pendulum）与平抛/斜抛运动（projectile）探究。",
		SanitizeState:  sanitizePhysicsMechanicsLabState,
	})
	Register(Spec{
		ID:             ToolPhysicsOpticsLab,
		DefaultTitle:   "几何光学实验台",
		DefaultSubject: "物理",
		Description:    "交互式光学实验台，支持凸/凹透镜成像（lens）与斯涅耳折射/全反射（refraction）探究。",
		SanitizeState:  sanitizePhysicsOpticsLabState,
	})
	Register(Spec{
		ID:             ToolPhysicsEMThermoLab,
		DefaultTitle:   "电磁与热力学实验台",
		DefaultSubject: "物理",
		Description:    "交互式电磁学与热力学实验台，支持静电场/磁场线（fields）、法拉第电磁感应（faraday）、洛伦兹力（lorentz）与理想气体状态变化（gas）探究。",
		SanitizeState:  sanitizePhysicsEMThermoLabState,
	})
	Register(Spec{
		ID:             ToolPeriodicTable,
		DefaultTitle:   "元素周期表",
		DefaultSubject: "化学",
		Description:    "交互式 118 号元素周期表，支持高亮/选中指定元素、按类别/物态/周期/族筛选及化学式摩尔质量计算。",
		SanitizeState:  sanitizePeriodicTableState,
	})
	Register(Spec{
		ID:             ToolChemistrySolutionLab,
		DefaultTitle:   "化学溶液与滴定实验台",
		DefaultSubject: "化学",
		Description:    "交互式化学溶液实验台，支持酸碱滴定曲线与指示剂（titration）以及溶液浓度与溶解度（solubility）探究。",
		SanitizeState:  sanitizeChemistrySolutionLabState,
	})
	Register(Spec{
		ID:             ToolBiologyLab,
		DefaultTitle:   "生物显微与遗传实验台",
		DefaultSubject: "生物",
		Description:    "交互式生物实验台，支持虚拟显微镜与细胞观察（microscope）、孟德尔遗传杂交（genetics）、DNA 碱基转录与突变（dna）以及酶活性与光合作用（enzyme-photo）探究。",
		SanitizeState:  sanitizeBiologyLabState,
	})
	Register(Spec{
		ID:             ToolGeographyAstronomyLab,
		DefaultTitle:   "地理天文与地形实验台",
		DefaultSubject: "地理",
		Description:    "交互式地理天文实验台，支持地球公转与太阳高度角（earth-orbit）、等高线地形剖面（contour）、大气环流/洋流/板块（circulation）与时区换算（timezone）探究。",
		SanitizeState:  sanitizeGeographyAstronomyLabState,
	})
}

// ResolveCanonicalToolID 将兼容历史别名归一化为规范插件 ID。
func ResolveCanonicalToolID(toolID string) string {
	trimmed := strings.TrimSpace(toolID)
	if canonical, ok := toolIDAliases[trimmed]; ok {
		return canonical
	}
	return trimmed
}

// Register 注册或更新一个学科互动教具插件规格。
func Register(spec Spec) {
	id := strings.TrimSpace(spec.ID)
	if id == "" {
		return
	}
	spec.ID = id
	registryMu.Lock()
	defer registryMu.Unlock()
	if _, exists := registryMap[id]; !exists {
		registryOrder = append(registryOrder, id)
	}
	registryMap[id] = spec
}

// Get 按插件 ID 获取规格定义（自动兼容历史别名）。
func Get(toolID string) (Spec, bool) {
	canonical := ResolveCanonicalToolID(toolID)
	registryMu.RLock()
	defer registryMu.RUnlock()
	spec, ok := registryMap[canonical]
	return spec, ok
}

// AllowedToolIDs 返回当前所有已注册的白名单教具 ID（有序副本）。
func AllowedToolIDs() []string {
	registryMu.RLock()
	defer registryMu.RUnlock()
	out := make([]string, len(registryOrder))
	copy(out, registryOrder)
	return out
}

// AllowedToolIDsAny 返回可供 JSONSchema.Enum 使用的白名单切片。
func AllowedToolIDsAny() []any {
	ids := AllowedToolIDs()
	out := make([]any, len(ids))
	for i, id := range ids {
		out[i] = id
	}
	return out
}

// ValidateAndSanitize 对学科教具调用参数执行白名单校验与结构清洗。
func ValidateAndSanitize(in RenderInput) (SanitizedPayload, error) {
	toolID := strings.TrimSpace(in.ToolID)
	spec, ok := Get(toolID)
	if !ok {
		return SanitizedPayload{}, fmt.Errorf("不支持的学科教具 ID %q，允许值：%s", toolID, strings.Join(AllowedToolIDs(), ", "))
	}

	title := textutil.TruncateRunes(strings.TrimSpace(in.Title), maxTitleRunes)
	if title == "" {
		title = spec.DefaultTitle
	}
	subject := textutil.TruncateRunes(strings.TrimSpace(in.Subject), maxSubjectRunes)
	if subject == "" {
		subject = spec.DefaultSubject
	}
	caption := textutil.TruncateRunes(strings.TrimSpace(in.Caption), maxCaptionRunes)
	guidingQuestion := textutil.TruncateRunes(strings.TrimSpace(in.GuidingQuestion), maxGuidingQuestionRunes)

	var state map[string]any
	if spec.SanitizeState != nil {
		state = spec.SanitizeState(in.InitialState)
	} else {
		state = map[string]any{}
	}

	return SanitizedPayload{
		ToolID:          spec.ID,
		Title:           title,
		Subject:         subject,
		InitialState:    state,
		Caption:         caption,
		GuidingQuestion: guidingQuestion,
		Mode:            "embedded",
	}, nil
}

// ParseRawRenderInput 从兼容 snake_case / camelCase 的原始 map 中解析 RenderInput。
func ParseRawRenderInput(args map[string]any) RenderInput {
	if args == nil {
		return RenderInput{}
	}
	in := RenderInput{
		ToolID:          firstNonEmptyStr(args, "tool_id", "toolId"),
		Title:           firstNonEmptyStr(args, "title"),
		Subject:         firstNonEmptyStr(args, "subject"),
		Caption:         firstNonEmptyStr(args, "caption"),
		GuidingQuestion: firstNonEmptyStr(args, "guiding_question", "guidingQuestion"),
	}
	if rawState, ok := args["initial_state"]; ok {
		in.InitialState = asMap(rawState)
	} else if rawState, ok := args["initialState"]; ok {
		in.InitialState = asMap(rawState)
	}
	return in
}

// ExtractDirectives 从导学回复文本中提取并移除 <subject_tool>{...}</subject_tool> 指令块。
// 仅保留通过白名单校验的有效教具载荷（单次最多提取 2 个，防止滥用）。
func ExtractDirectives(reply string) (cleanReply string, payloads []SanitizedPayload) {
	if !strings.Contains(reply, "<subject_tool>") {
		return reply, nil
	}
	matches := reSubjectToolTag.FindAllStringSubmatch(reply, 2)
	for _, m := range matches {
		if len(m) < 2 {
			continue
		}
		var raw map[string]any
		if err := json.Unmarshal([]byte(strings.TrimSpace(m[1])), &raw); err != nil {
			continue
		}
		sanitized, err := ValidateAndSanitize(ParseRawRenderInput(raw))
		if err != nil {
			continue
		}
		payloads = append(payloads, sanitized)
	}
	clean := strings.TrimSpace(reSubjectToolTag.ReplaceAllString(reply, ""))
	// 若模型未闭合尾部标签，也将其剥离以免暴露原始 JSON。
	if idx := strings.Index(clean, "<subject_tool>"); idx >= 0 {
		clean = strings.TrimSpace(clean[:idx])
	}
	return clean, payloads
}

// SuggestFallbackPayload 在离线/Mock 导学模式下，根据学科与学生提问自动匹配最贴切的互动教具探究卡片。
// 严格遵循苏格拉底防泄题规范：不预填答案结论，仅提供概念探索初始态。
func SuggestFallbackPayload(subject, studentMessage string) *SanitizedPayload {
	combined := strings.ToLower(strings.TrimSpace(subject + " " + studentMessage))
	if combined == "" {
		return nil
	}

	switch {
	case containsAny(combined, "酸碱滴定", "滴定曲线", "ph计", "ph", "酸碱中和", "溶解度", "溶质", "饱和溶液", "溶液浓度", "溶液"):
		activeTab := "titration"
		initState := map[string]any{
			"activeTab": "titration",
			"titration": map[string]any{
				"analyteId":    "hcl",
				"titrantId":    "naoh",
				"analyteConcM": 0.1,
				"analyteVolMl": 25.0,
				"titrantConcM": 0.1,
				"titrantVolMl": 0.0,
				"addedWaterMl": 0.0,
				"indicatorId":  "phenolphthalein",
			},
		}
		caption := "调节滴定体积或切换指示剂与溶解度模块，直观观察 pH 突跃与溶液饱和状态变化。"
		guiding := "观察滴定曲线在等当点附近的斜率变化，为什么 pH 会出现明显突跃？"
		if containsAny(combined, "溶解度", "溶质", "饱和溶液", "溶液浓度") && !containsAny(combined, "酸碱滴定", "滴定") {
			activeTab = "solubility"
			initState = map[string]any{
				"activeTab": activeTab,
				"solubility": map[string]any{
					"soluteId":    "cuso4",
					"soluteMoles": 0.3,
					"solventVolL": 0.5,
				},
			}
			caption = "调节溶质物质的量与溶剂体积，实时观察溶液浓度与饱和析出状态变化。"
			guiding = "保持溶剂体积不变并逐步增加溶质，浓度在达到饱和后会出现什么变化？"
		}
		p, err := ValidateAndSanitize(RenderInput{
			ToolID:          ToolChemistrySolutionLab,
			Title:           "化学溶液与滴定互动实验台",
			Subject:         "化学",
			InitialState:    initState,
			Caption:         caption,
			GuidingQuestion: guiding,
		})
		if err == nil {
			return &p
		}

	case containsAny(combined, "元素周期", "周期表", "碱金属", "卤素", "稀有气体", "原子序数", "核外电子", "钠", "氯", "化学"):
		highlighted := []any{"H", "O", "Na", "Cl"}
		selected := "Na"
		if containsAny(combined, "卤素", "氯", "氟", "溴") {
			highlighted = []any{"F", "Cl", "Br", "I"}
			selected = "Cl"
		} else if containsAny(combined, "碱金属", "锂", "钾") {
			highlighted = []any{"Li", "Na", "K"}
			selected = "Na"
		}
		p, err := ValidateAndSanitize(RenderInput{
			ToolID:  ToolPeriodicTable,
			Title:   "元素周期律互动探究",
			Subject: "化学",
			InitialState: map[string]any{
				"highlightedElements": highlighted,
				"selectedElement":     selected,
				"categoryFilter":      "all",
			},
			Caption:         "点击高亮元素对比原子序数与最外层电子数变化规律。",
			GuidingQuestion: "试着对比同主族相邻元素的电子排布，你发现了什么递增规律？",
		})
		if err == nil {
			return &p
		}

	case containsAny(combined, "电场线", "静电场", "磁场", "洛伦兹力", "法拉第", "电磁感应", "理想气体", "热力学", "pv图", "电磁"):
		initState := map[string]any{
			"activeTab": "fields",
			"fields": map[string]any{
				"subMode":            "electric",
				"showFieldLines":     true,
				"showEquipotentials": true,
				"showVectors":        true,
			},
		}
		if containsAny(combined, "法拉第", "电磁感应") {
			initState = map[string]any{
				"activeTab": "faraday",
				"faraday": map[string]any{
					"coilTurns":      5,
					"fieldStrengthT": 1.0,
					"magnetX":        -0.7,
					"magnetFlipped":  false,
					"autoOscillate":  false,
				},
			}
		} else if containsAny(combined, "洛伦兹力") {
			initState = map[string]any{
				"activeTab": "lorentz",
				"lorentz": map[string]any{
					"fieldMode":      "magnetic",
					"particlePreset": "proton",
					"v0Kms":          180.0,
					"magneticB_mT":   25.0,
				},
			}
		} else if containsAny(combined, "理想气体", "热力学", "pv图") {
			initState = map[string]any{
				"activeTab": "gas",
				"gas": map[string]any{
					"processType":  "isochoric",
					"moles":        1.5,
					"temperatureK": 300.0,
					"volumeL":      20.0,
				},
			}
		}
		p, err := ValidateAndSanitize(RenderInput{
			ToolID:          ToolPhysicsEMThermoLab,
			Title:           "电磁与热力学仿真实验台",
			Subject:         "物理",
			InitialState:    initState,
			Caption:         "调节电荷量、磁感应强度或气体温度体积，观察场线分布与状态变化。",
			GuidingQuestion: "调节磁场或气体状态参数后，粒子轨迹或压强体积乘积呈现什么规律？",
		})
		if err == nil {
			return &p
		}

	case containsAny(combined, "平抛", "斜抛", "斜面", "单摆", "牛顿定律", "受力分析", "力学"):
		initState := map[string]any{
			"activeTab": "projectile",
			"projectile": map[string]any{
				"v0":             20.0,
				"angleDeg":       45.0,
				"h0":             5.0,
				"gravity":        9.8,
				"airDragEnabled": false,
			},
		}
		if containsAny(combined, "单摆") && !containsAny(combined, "平抛", "斜抛") {
			initState = map[string]any{
				"activeTab": "pendulum",
				"pendulum": map[string]any{
					"lengthM":         1.2,
					"massKg":          1.5,
					"initialAngleDeg": 30.0,
					"damping":         0.0,
					"gravity":         9.8,
				},
			}
		} else if containsAny(combined, "斜面", "受力分析") && !containsAny(combined, "平抛", "斜抛") {
			initState = map[string]any{
				"activeTab": "incline",
				"incline": map[string]any{
					"angleDeg":      30.0,
					"massKg":        4.0,
					"frictionCoeff": 0.2,
					"gravity":       9.8,
				},
			}
		}
		p, err := ValidateAndSanitize(RenderInput{
			ToolID:          ToolPhysicsMechanicsLab,
			Title:           "物理力学互动实验台",
			Subject:         "物理",
			InitialState:    initState,
			Caption:         "调节初速度、抛射角、斜面倾角或摆长参数，观察运动轨迹与受力矢量变化。",
			GuidingQuestion: "当保持初速度不变而改变抛射角时，水平射程在什么角度附近达到最大？",
		})
		if err == nil {
			return &p
		}

	case containsAny(combined, "凸透镜", "凹透镜", "透镜成像", "折射", "斯涅耳", "全反射", "光学"):
		initState := map[string]any{
			"activeTab": "lens",
			"lens": map[string]any{
				"lensType":         "convex",
				"objectDistanceCm": 18.0,
				"focalLengthCm":    10.0,
				"objectHeightCm":   4.0,
			},
		}
		if containsAny(combined, "折射", "斯涅耳", "全反射") && !containsAny(combined, "凸透镜", "凹透镜", "透镜") {
			initState = map[string]any{
				"activeTab": "refraction",
				"refraction": map[string]any{
					"incidentAngleDeg": 35.0,
					"n1":               1.0,
					"n2":               1.5,
				},
			}
		}
		p, err := ValidateAndSanitize(RenderInput{
			ToolID:          ToolPhysicsOpticsLab,
			Title:           "光学折射与成像实验台",
			Subject:         "物理",
			InitialState:    initState,
			Caption:         "拖动滑块改变物距、焦距或入射角，实时观察光路与成像性质变化。",
			GuidingQuestion: "当物距从大于两倍焦距逐渐移近焦点时，像距和像的大小发生了怎样的变化？",
		})
		if err == nil {
			return &p
		}

	case containsAny(combined, "欧姆定律", "电路", "串联", "并联", "混联", "电阻", "电压", "电流", "小灯泡", "分压", "分流", "交流电", "物理"):
		preset := "series"
		title := "直流电路互动探究台"
		sourceMode := "dc"
		if containsAny(combined, "并联", "分流") {
			preset = "parallel"
			title = "并联电路分流探究台"
		} else if containsAny(combined, "欧姆定律", "滑动变阻器") {
			preset = "ohms-law"
			title = "欧姆定律动态实验台"
		} else if containsAny(combined, "混联") {
			preset = "mixed"
			title = "混联电路互动实验台"
		}
		if containsAny(combined, "交流电") {
			sourceMode = "ac"
			title = "交直流电路互动实验台"
		}
		p, err := ValidateAndSanitize(RenderInput{
			ToolID:  ToolCircuitLab,
			Title:   title,
			Subject: "物理",
			InitialState: map[string]any{
				"presetId":           preset,
				"sourceMode":         sourceMode,
				"acFrequencyHz":      50,
				"voltageV":           9,
				"mainSwitchClosed":   true,
				"branchSwitchClosed": true,
			},
			Caption:         "拖动电源电压或元件电阻滑块，实时观察各支路电流与电压读数变化。",
			GuidingQuestion: "当增大其中一个电阻的阻值时，干路电流与各元件分压会如何变化？",
		})
		if err == nil {
			return &p
		}

	case containsAny(combined, "微积分", "导数", "定积分", "积分", "切线", "极坐标", "参数方程", "desmos", "函数计算器"):
		coordMode := "cartesian"
		if containsAny(combined, "极坐标") {
			coordMode = "polar"
		} else if containsAny(combined, "参数方程") {
			coordMode = "parametric"
		}
		enableIntegral := containsAny(combined, "定积分", "积分")
		p, err := ValidateAndSanitize(RenderInput{
			ToolID:  ToolMathFunctionGrapher,
			Title:   "函数图像与微积分探究器",
			Subject: "数学",
			InitialState: map[string]any{
				"coordinateMode": coordMode,
				"showKeyPoints":  true,
				"angleMode":      "rad",
				"curves": []any{
					map[string]any{
						"id":             "curve-1",
						"expression":     "a*x^2 + b*x + c",
						"color":          "ink-you",
						"visible":        true,
						"label":          "f(x)",
						"showDerivative": true,
					},
				},
				"integral": map[string]any{
					"enabled": enableIntegral,
					"curveId": "curve-1",
					"x1":      -2,
					"x2":      2,
				},
			},
			Caption:         "编辑多条函数曲线并观察导数切线斜率或定积分面积变化。",
			GuidingQuestion: "移动切点位置时，切线斜率何时为零？这与函数极值点有什么关系？",
		})
		if err == nil {
			return &p
		}

	case containsAny(combined, "二次函数", "一次函数", "三角函数", "抛物线", "配方法", "顶点", "函数图像", "勾股定理", "圆周角", "外接圆", "内切圆", "几何", "坐标系", "数学"):
		preset := "quadratic"
		title := "二次函数图像变换画板"
		if containsAny(combined, "一次函数", "斜率", "截距") {
			preset = "linear"
			title = "一次函数斜率与截距画板"
		} else if containsAny(combined, "三角函数", "正弦", "余弦", "sin", "cos") {
			preset = "trigonometric"
			title = "三角函数波形探究画板"
		} else if containsAny(combined, "勾股") {
			preset = "pythagorean"
			title = "勾股定理几何探究画板"
		} else if containsAny(combined, "圆周角", "圆心角") {
			preset = "inscribed-angle"
			title = "圆周角与圆心角探究画板"
		} else if containsAny(combined, "外接圆") {
			preset = "circumcircle"
			title = "三角形外接圆探究画板"
		} else if containsAny(combined, "内切圆") {
			preset = "incircle"
			title = "三角形内切圆探究画板"
		}
		p, err := ValidateAndSanitize(RenderInput{
			ToolID:  ToolGeometryFunctionBoard,
			Title:   title,
			Subject: "数学",
			InitialState: map[string]any{
				"presetId": preset,
			},
			Caption:         "拖动下方参数滑块，直观观察图像开口方向、对称轴或几何关系的变化。",
			GuidingQuestion: "试着微调参数滑块，观察图像的关键特征点是如何随之移动的？",
		})
		if err == nil {
			return &p
		}

	case containsAny(combined, "显微镜", "细胞结构", "孟德尔", "遗传", "旁氏表", "dna", "双螺旋", "酶活性", "光合作用", "生物"):
		initState := map[string]any{
			"activeTab": "microscope",
			"microscope": map[string]any{
				"specimenId":       "plant",
				"objectiveMag":     40,
				"solutionTonicity": "isotonic",
			},
		}
		if containsAny(combined, "孟德尔", "遗传", "旁氏表") {
			initState = map[string]any{
				"activeTab": "genetics",
				"genetics": map[string]any{
					"mode":            "monohybrid",
					"parent1Genotype": "Aa",
					"parent2Genotype": "Aa",
				},
			}
		} else if containsAny(combined, "dna", "双螺旋") {
			initState = map[string]any{
				"activeTab": "dna",
				"dna": map[string]any{
					"templateStrand": "TACGGACTACCGATT",
					"mutationKind":   "none",
				},
			}
		} else if containsAny(combined, "酶活性", "光合作用") {
			subMode := "enzyme"
			if containsAny(combined, "光合作用") {
				subMode = "photosynthesis"
			}
			initState = map[string]any{
				"activeTab": "enzyme-photo",
				"enzymePhoto": map[string]any{
					"subMode":        subMode,
					"lightIntensity": 60.0,
					"co2ConcPpm":     400.0,
				},
			}
		}
		p, err := ValidateAndSanitize(RenderInput{
			ToolID:          ToolBiologyLab,
			Title:           "生物显微与遗传互动实验台",
			Subject:         "生物",
			InitialState:    initState,
			Caption:         "切换显微倍率、遗传杂交组合、DNA 碱基链或光合作用光照变量，观察生物现象变化。",
			GuidingQuestion: "改变实验条件或亲本基因型组合后，你观察到了怎样的规律或比例变化？",
		})
		if err == nil {
			return &p
		}

	case containsAny(combined, "等高线", "地形剖面", "时区", "昼夜交替", "四季", "太阳高度角", "大气环流", "板块构造", "洋流", "天文", "地理"):
		initState := map[string]any{
			"activeTab": "earth-orbit",
			"earthOrbit": map[string]any{
				"dayOfYear":      172,
				"obliquityDeg":   23.44,
				"observerLatDeg": 30.0,
			},
		}
		if containsAny(combined, "等高线", "地形剖面") {
			initState = map[string]any{
				"activeTab": "contour",
				"contour": map[string]any{
					"terrainId": "peak",
				},
			}
		} else if containsAny(combined, "大气环流", "板块构造", "洋流") {
			layerMode := "wind-belts"
			if containsAny(combined, "洋流") {
				layerMode = "ocean-currents"
			} else if containsAny(combined, "板块构造") {
				layerMode = "plate-tectonics"
			}
			initState = map[string]any{
				"activeTab": "circulation",
				"circulation": map[string]any{
					"layerMode":   layerMode,
					"seasonMonth": 7,
				},
			}
		} else if containsAny(combined, "时区") {
			initState = map[string]any{
				"activeTab": "timezone",
				"timezone": map[string]any{
					"baseCityId":  "beijing",
					"destCityId":  "new-york",
					"baseHour":    10,
					"baseMinute":  0,
					"baseDateStr": "2026-06-21",
					"flightHours": 14.0,
				},
			}
		}
		p, err := ValidateAndSanitize(RenderInput{
			ToolID:          ToolGeographyAstronomyLab,
			Title:           "地理天文与地形互动实验台",
			Subject:         "地理",
			InitialState:    initState,
			Caption:         "调节纬度、公转日期、等高线剖面位置、环流图层或时区，直观观察天文与地貌变化。",
			GuidingQuestion: "改变观察纬度或公转日期后，昼夜长短和正午太阳高度角是如何变化的？",
		})
		if err == nil {
			return &p
		}
	}
	return nil
}

// -------------------- 各学科插件状态安全清洗实现 --------------------

func sanitizePeriodicTableState(raw map[string]any) map[string]any {
	highlighted := []string{"H", "O", "Na", "Cl"}
	var selected any = "Na"
	categoryFilter := "all"
	searchQuery := ""

	if raw != nil {
		if rawList, ok := firstPresent(raw, "highlightedElements", "highlighted_elements"); ok {
			if items, ok := toAnySlice(rawList); ok {
				cleaned := make([]string, 0, min(len(items), maxHighlightedElements))
				for _, item := range items {
					if len(cleaned) >= maxHighlightedElements {
						break
					}
					tok, valid := normalizeElementToken(item)
					if valid && !slices.Contains(cleaned, tok) {
						cleaned = append(cleaned, tok)
					}
				}
				highlighted = cleaned
			}
		}

		if rawSel, exists := firstPresent(raw, "selectedElement", "selected_element"); exists {
			if rawSel == nil {
				selected = nil
			} else if tok, valid := normalizeElementToken(rawSel); valid {
				selected = tok
			}
		}

		if rawCat := firstNonEmptyStr(raw, "categoryFilter", "category_filter"); validElementCategories[rawCat] {
			categoryFilter = rawCat
		}

		if rawSearch := firstNonEmptyStr(raw, "searchQuery", "search_query"); rawSearch != "" {
			searchQuery = textutil.TruncateRunes(rawSearch, 40)
		}
	}

	out := map[string]any{
		"highlightedElements": highlighted,
		"selectedElement":     selected,
		"categoryFilter":      categoryFilter,
		"searchQuery":         searchQuery,
	}

	if raw != nil {
		if rawPhase := firstNonEmptyStr(raw, "phaseFilter", "phase_filter"); validElementPhases[rawPhase] {
			out["phaseFilter"] = rawPhase
		}
		if rawPeriod, exists := firstPresent(raw, "periodFilter", "period_filter"); exists {
			if rawPeriod == nil {
				out["periodFilter"] = nil
			} else if n, ok := toIntInRange(rawPeriod, 1, 7); ok {
				out["periodFilter"] = n
			}
		}
		if rawGroup, exists := firstPresent(raw, "groupFilter", "group_filter"); exists {
			if rawGroup == nil {
				out["groupFilter"] = nil
			} else if n, ok := toIntInRange(rawGroup, 1, 18); ok {
				out["groupFilter"] = n
			}
		}
		if rawFormula, exists := firstPresent(raw, "formulaInput", "formula_input"); exists {
			if s, ok := rawFormula.(string); ok {
				out["formulaInput"] = textutil.TruncateRunes(strings.TrimSpace(s), 80)
			}
		}
	}

	return out
}

func sanitizeGeometryBoardState(raw map[string]any) map[string]any {
	out := map[string]any{
		"presetId": "quadratic",
	}
	if raw == nil {
		return out
	}

	presetID := firstNonEmptyStr(raw, "presetId", "preset_id")
	if validGeometryPresets[presetID] {
		out["presetId"] = presetID
	}

	if vpRaw, ok := raw["viewport"]; ok {
		if vp := asMap(vpRaw); vp != nil {
			xMin := clampFloat(vp["xMin"], -8, -200, 199)
			xMax := clampFloat(vp["xMax"], 8, xMin+0.5, 200)
			yMin := clampFloat(vp["yMin"], -6, -200, 199)
			yMax := clampFloat(vp["yMax"], 8, yMin+0.5, 200)
			out["viewport"] = map[string]any{
				"xMin": xMin,
				"xMax": xMax,
				"yMin": yMin,
				"yMax": yMax,
			}
		}
	}

	if fnRaw, ok := raw["functions"]; ok {
		if list, ok := toAnySlice(fnRaw); ok {
			parsed := make([]map[string]any, 0, min(len(list), maxFunctions))
			for idx, item := range list {
				if len(parsed) >= maxFunctions {
					break
				}
				rec := asMap(item)
				if rec == nil {
					continue
				}
				expr := sanitizeMathExpression(firstNonEmptyStr(rec, "expression", "expr"))
				if expr == "" {
					continue
				}
				id := firstNonEmptyStr(rec, "id")
				if id == "" {
					id = fmt.Sprintf("fn-%d", idx+1)
				}
				color := firstNonEmptyStr(rec, "color")
				if !validCurveColors[color] {
					color = "ink-you"
				}
				visible := true
				if v, ok := rec["visible"].(bool); ok {
					visible = v
				}
				entry := map[string]any{
					"id":         textutil.TruncateRunes(id, 24),
					"expression": expr,
					"color":      color,
					"visible":    visible,
				}
				if lbl := textutil.TruncateRunes(firstNonEmptyStr(rec, "label"), 32); lbl != "" {
					entry["label"] = lbl
				}
				parsed = append(parsed, entry)
			}
			out["functions"] = parsed
		}
	}

	if paramRaw, ok := raw["parameters"]; ok {
		if list, ok := toAnySlice(paramRaw); ok {
			parsed := make([]map[string]any, 0, min(len(list), maxParameters))
			seen := map[string]bool{}
			for _, item := range list {
				if len(parsed) >= maxParameters {
					break
				}
				rec := asMap(item)
				if rec == nil {
					continue
				}
				name := firstNonEmptyStr(rec, "name")
				if !reParamName.MatchString(name) || name == "x" || name == "e" || seen[name] {
					continue
				}
				seen[name] = true
				minVal := clampFloat(rec["min"], -10, -100, 99)
				maxVal := clampFloat(rec["max"], 10, minVal+0.5, 100)
				stepMax := math.Max(0.1, (maxVal-minVal)/2)
				stepVal := clampFloat(rec["step"], 0.5, 0.05, stepMax)
				val := clampFloat(rec["value"], 1, minVal, maxVal)
				parsed = append(parsed, map[string]any{
					"name":  name,
					"value": val,
					"min":   minVal,
					"max":   maxVal,
					"step":  stepVal,
				})
			}
			out["parameters"] = parsed
		}
	}

	if shapeRaw, ok := raw["shapes"]; ok {
		if list, ok := toAnySlice(shapeRaw); ok {
			parsed := make([]map[string]any, 0, min(len(list), maxShapes))
			for idx, item := range list {
				if len(parsed) >= maxShapes {
					break
				}
				if s := sanitizeGeometryShape(asMap(item), idx); s != nil {
					parsed = append(parsed, s)
				}
			}
			out["shapes"] = parsed
		}
	}

	if rawScene, ok := firstPresent(raw, "dynamicScene", "dynamic_scene"); ok {
		if scene := sanitizeDynamicScene(asMap(rawScene)); scene != nil {
			out["dynamicScene"] = scene
		}
	}

	return out
}

func sanitizeDynamicScene(raw map[string]any) map[string]any {
	if raw == nil {
		return nil
	}
	rawObjs, ok := toAnySlice(raw["objects"])
	if !ok {
		return nil
	}
	const maxDynamicObjects = 64
	objects := make([]map[string]any, 0, min(len(rawObjs), maxDynamicObjects))
	for idx, item := range rawObjs {
		if len(objects) >= maxDynamicObjects {
			break
		}
		rec := asMap(item)
		if rec == nil {
			continue
		}
		kind := firstNonEmptyStr(rec, "kind")
		if !validDynamicGeoKinds[kind] {
			continue
		}
		id := firstNonEmptyStr(rec, "id")
		if id == "" {
			id = fmt.Sprintf("obj-%d", idx+1)
		}
		obj := map[string]any{
			"id":   textutil.TruncateRunes(id, 32),
			"kind": kind,
		}
		if lbl := textutil.TruncateRunes(firstNonEmptyStr(rec, "label"), 32); lbl != "" {
			obj["label"] = lbl
		}
		if color := firstNonEmptyStr(rec, "color"); color != "" && len(color) <= 24 && reSafeColorStr.MatchString(color) {
			obj["color"] = color
		}

		copyIDField := func(keys ...string) {
			for _, k := range keys {
				if s := firstNonEmptyStr(rec, k); s != "" {
					obj[k] = textutil.TruncateRunes(s, 32)
				}
			}
		}

		switch kind {
		case "free-point":
			obj["x"] = clampFloat(rec["x"], 0, -200, 200)
			obj["y"] = clampFloat(rec["y"], 0, -200, 200)
			if _, hasLabel := obj["label"]; !hasLabel {
				obj["label"] = fmt.Sprintf("P%d", idx+1)
			}
		case "midpoint", "perpendicular-bisector", "measure-distance":
			copyIDField("p1Id", "p2Id")
			if kind == "midpoint" {
				if _, hasLabel := obj["label"]; !hasLabel {
					obj["label"] = fmt.Sprintf("M%d", idx+1)
				}
			}
		case "intersection":
			copyIDField("obj1Id", "obj2Id")
			idxVal := 0
			if n, ok := toIntInRange(rec["index"], 0, 1); ok {
				idxVal = n
			}
			obj["index"] = idxVal
			if _, hasLabel := obj["label"]; !hasLabel {
				obj["label"] = fmt.Sprintf("I%d", idx+1)
			}
		case "segment":
			copyIDField("p1Id", "p2Id")
			if b, ok := rec["showLength"].(bool); ok {
				obj["showLength"] = b
			}
		case "line":
			copyIDField("p1Id", "p2Id")
			if b, ok := rec["dashed"].(bool); ok {
				obj["dashed"] = b
			}
		case "ray":
			copyIDField("p1Id", "p2Id")
		case "angle-bisector", "measure-angle":
			copyIDField("p1Id", "vertexId", "p3Id")
		case "perpendicular-line", "parallel-line":
			copyIDField("pointId", "lineId")
		case "circle-two-points":
			copyIDField("centerId", "edgePointId")
		case "circle-radius":
			copyIDField("centerId")
			obj["radius"] = clampFloat(rec["radius"], 2, 0.1, 200)
		case "polygon":
			if ptsRaw, ok := toAnySlice(rec["pointIds"]); ok {
				ptIDs := make([]string, 0, min(len(ptsRaw), maxPolygonPoints))
				for _, p := range ptsRaw {
					if len(ptIDs) >= maxPolygonPoints {
						break
					}
					if s, ok := p.(string); ok {
						if trimmed := textutil.TruncateRunes(strings.TrimSpace(s), 32); trimmed != "" {
							ptIDs = append(ptIDs, trimmed)
						}
					}
				}
				if len(ptIDs) < 3 {
					continue
				}
				obj["pointIds"] = ptIDs
			} else {
				continue
			}
			if b, ok := rec["showMetrics"].(bool); ok {
				obj["showMetrics"] = b
			}
		case "translated":
			copyIDField("sourceId", "fromId", "toId")
		case "rotated":
			copyIDField("sourceId", "centerId")
			obj["angleDeg"] = clampFloat(rec["angleDeg"], 90, -360, 360)
		case "reflected":
			copyIDField("sourceId", "axisLineId")
		case "dilated":
			copyIDField("sourceId", "centerId")
			obj["scale"] = clampFloat(rec["scale"], 1.5, 0.05, 20)
		case "tangent-line":
			copyIDField("pointId", "circleId")
			idxVal := 0
			if n, ok := toIntInRange(rec["index"], 0, 1); ok {
				idxVal = n
			}
			obj["index"] = idxVal
		case "arc-sector":
			copyIDField("centerId", "startPointId", "endPointId")
			if b, ok := rec["isSector"].(bool); ok {
				obj["isSector"] = b
			}
		case "vector":
			copyIDField("fromId", "toId")
		case "vector-op":
			op := firstNonEmptyStr(rec, "op")
			if op != "add" && op != "sub" && op != "dot" {
				op = "add"
			}
			obj["op"] = op
			copyIDField("vec1Id", "vec2Id", "originId")
		case "conic":
			conicType := firstNonEmptyStr(rec, "conicType")
			if conicType != "ellipse" && conicType != "hyperbola" && conicType != "parabola" {
				conicType = "ellipse"
			}
			obj["conicType"] = conicType
			copyIDField("focus1Id", "focus2Id", "directrixLineId", "pointOnConicId")
			if _, exists := rec["semiMajorA"]; exists {
				obj["semiMajorA"] = clampFloat(rec["semiMajorA"], 4, 0.2, 200)
			}
		case "measure-polygon":
			copyIDField("polygonId")
		}

		objects = append(objects, obj)
	}
	return map[string]any{
		"objects": objects,
	}
}

func sanitizeGeometryShape(rec map[string]any, idx int) map[string]any {
	if rec == nil {
		return nil
	}
	shapeType := firstNonEmptyStr(rec, "type")
	id := firstNonEmptyStr(rec, "id")
	if id == "" {
		id = fmt.Sprintf("shape-%d", idx+1)
	}
	id = textutil.TruncateRunes(id, 24)

	switch shapeType {
	case "point":
		lbl := textutil.TruncateRunes(firstNonEmptyStr(rec, "label"), 24)
		if lbl == "" {
			lbl = fmt.Sprintf("P%d", idx+1)
		}
		return map[string]any{
			"id":    id,
			"type":  "point",
			"x":     clampFloat(rec["x"], 0, -200, 200),
			"y":     clampFloat(rec["y"], 0, -200, 200),
			"label": lbl,
		}
	case "segment":
		showLength := true
		if v, ok := rec["showLength"].(bool); ok {
			showLength = v
		}
		s := map[string]any{
			"id":         id,
			"type":       "segment",
			"x1":         clampFloat(rec["x1"], 0, -200, 200),
			"y1":         clampFloat(rec["y1"], 0, -200, 200),
			"x2":         clampFloat(rec["x2"], 3, -200, 200),
			"y2":         clampFloat(rec["y2"], 4, -200, 200),
			"showLength": showLength,
		}
		if lbl := textutil.TruncateRunes(firstNonEmptyStr(rec, "label"), 24); lbl != "" {
			s["label"] = lbl
		}
		return s
	case "circle":
		s := map[string]any{
			"id":   id,
			"type": "circle",
			"cx":   clampFloat(rec["cx"], 0, -200, 200),
			"cy":   clampFloat(rec["cy"], 0, -200, 200),
			"r":    clampFloat(rec["r"], 3, 0.2, 100),
		}
		if lbl := textutil.TruncateRunes(firstNonEmptyStr(rec, "label"), 24); lbl != "" {
			s["label"] = lbl
		}
		return s
	case "polygon":
		ptsRaw, ok := toAnySlice(rec["points"])
		if !ok {
			return nil
		}
		pts := make([]map[string]any, 0, min(len(ptsRaw), maxPolygonPoints))
		for _, p := range ptsRaw {
			if len(pts) >= maxPolygonPoints {
				break
			}
			pr := asMap(p)
			if pr == nil {
				continue
			}
			pt := map[string]any{
				"x": clampFloat(pr["x"], 0, -200, 200),
				"y": clampFloat(pr["y"], 0, -200, 200),
			}
			if lbl := textutil.TruncateRunes(firstNonEmptyStr(pr, "label"), 12); lbl != "" {
				pt["label"] = lbl
			}
			pts = append(pts, pt)
		}
		if len(pts) < 3 {
			return nil
		}
		showLengths := true
		if v, ok := rec["showLengths"].(bool); ok {
			showLengths = v
		}
		s := map[string]any{
			"id":          id,
			"type":        "polygon",
			"points":      pts,
			"showLengths": showLengths,
		}
		if lbl := textutil.TruncateRunes(firstNonEmptyStr(rec, "label"), 24); lbl != "" {
			s["label"] = lbl
		}
		return s
	default:
		return nil
	}
}

func sanitizeCircuitLabState(raw map[string]any) map[string]any {
	presetID := "series"
	if raw != nil {
		if candidate := firstNonEmptyStr(raw, "presetId", "preset_id"); validCircuitPresets[candidate] {
			presetID = candidate
		}
	}
	defaultVoltage := 9.0
	if presetID == "ohms-law" {
		defaultVoltage = 6.0
	}

	voltageV := defaultVoltage
	mainSwitchClosed := true
	branchSwitchClosed := true

	out := map[string]any{
		"presetId":           presetID,
		"sourceMode":         "dc",
		"acFrequencyHz":      50.0,
		"voltageV":           voltageV,
		"mainSwitchClosed":   mainSwitchClosed,
		"branchSwitchClosed": branchSwitchClosed,
	}

	if raw == nil {
		return out
	}

	if mode := firstNonEmptyStr(raw, "sourceMode", "source_mode"); mode == "ac" || mode == "dc" {
		out["sourceMode"] = mode
	}
	if rawFreq, ok := firstPresent(raw, "acFrequencyHz", "ac_frequency_hz"); ok {
		out["acFrequencyHz"] = clampFloat(rawFreq, 50, 1, 200)
	}
	if rawV, ok := firstPresent(raw, "voltageV", "voltage_v", "voltage"); ok {
		out["voltageV"] = clampFloat(rawV, defaultVoltage, 1.5, 24)
	}
	if rawMain, ok := firstPresent(raw, "mainSwitchClosed", "main_switch_closed"); ok {
		if b, ok := rawMain.(bool); ok {
			out["mainSwitchClosed"] = b
		}
	}
	if rawBranch, ok := firstPresent(raw, "branchSwitchClosed", "branch_switch_closed"); ok {
		if b, ok := rawBranch.(bool); ok {
			out["branchSwitchClosed"] = b
		}
	}
	if rawComps, ok := raw["components"]; ok {
		if list, ok := toAnySlice(rawComps); ok {
			parsed := make([]map[string]any, 0, min(len(list), 6))
			for _, item := range list {
				if len(parsed) >= 6 {
					break
				}
				rec := asMap(item)
				if rec == nil {
					continue
				}
				id := textutil.TruncateRunes(firstNonEmptyStr(rec, "id"), 16)
				if id == "" {
					continue
				}
				comp := map[string]any{
					"id": id,
				}
				if rawR, ok := firstPresent(rec, "resistanceOhm", "resistance_ohm", "resistance"); ok {
					comp["resistanceOhm"] = clampFloat(rawR, 6, 0, 100)
				}
				if kind := firstNonEmptyStr(rec, "kind"); kind == "resistor" || kind == "bulb" {
					comp["kind"] = kind
				}
				if lbl := textutil.TruncateRunes(firstNonEmptyStr(rec, "label"), 24); lbl != "" {
					comp["label"] = lbl
				}
				parsed = append(parsed, comp)
			}
			if len(parsed) > 0 {
				out["components"] = parsed
			}
		}
	}

	return out
}

func sanitizeMathFunctionGrapherState(raw map[string]any) map[string]any {
	out := map[string]any{}
	if raw == nil {
		return out
	}

	if mode := firstNonEmptyStr(raw, "coordinateMode", "coordinate_mode"); validGraphModes[mode] {
		out["coordinateMode"] = mode
	}
	if showKP, ok := firstBool(raw, "showKeyPoints", "show_key_points"); ok {
		out["showKeyPoints"] = showKP
	}
	if angleMode := firstNonEmptyStr(raw, "angleMode", "angle_mode"); angleMode == "rad" || angleMode == "deg" {
		out["angleMode"] = angleMode
	}

	// 兼容旧扁平顶层 showDerivative，将其传递给未显式指定 showDerivative 的曲线。
	legacyShowDeriv, hasLegacyShowDeriv := raw["showDerivative"].(bool)

	if rawVP, ok := raw["viewport"]; ok {
		if vp := asMap(rawVP); vp != nil {
			xMin := clampFloat(vp["xMin"], -8, -200, 199)
			xMax := clampFloat(vp["xMax"], 8, xMin+0.5, 200)
			yMin := clampFloat(vp["yMin"], -5, -200, 199)
			yMax := clampFloat(vp["yMax"], 7, yMin+0.5, 200)
			out["viewport"] = map[string]any{
				"xMin": xMin,
				"xMax": xMax,
				"yMin": yMin,
				"yMax": yMax,
			}
		}
	}

	var firstCurveID string
	if rawCurves, ok := firstPresent(raw, "curves", "functions"); ok {
		if items, ok := toAnySlice(rawCurves); ok {
			curves := make([]map[string]any, 0, min(len(items), maxFunctions))
			for idx, item := range items {
				if len(curves) >= maxFunctions {
					break
				}
				rec := asMap(item)
				if rec == nil {
					continue
				}
				expr := sanitizeMathExpression(firstNonEmptyStr(rec, "expression", "expr"))
				if expr == "" {
					continue
				}
				id := firstNonEmptyStr(rec, "id")
				if id == "" {
					id = fmt.Sprintf("curve-%d", idx+1)
				}
				id = textutil.TruncateRunes(id, 24)
				color := firstNonEmptyStr(rec, "color")
				if !validGraphColors[color] {
					color = "ink-you"
				}
				visible := true
				if v, ok := rec["visible"].(bool); ok {
					visible = v
				}
				entry := map[string]any{
					"id":         id,
					"expression": expr,
					"color":      color,
					"visible":    visible,
				}
				if rawExprY := firstNonEmptyStr(rec, "expressionY", "expression_y"); rawExprY != "" {
					if exprY := sanitizeMathExpression(rawExprY); exprY != "" {
						entry["expressionY"] = exprY
					}
				}
				if lbl := textutil.TruncateRunes(firstNonEmptyStr(rec, "label"), 24); lbl != "" {
					entry["label"] = lbl
				}
				if sd, ok := firstBool(rec, "showDerivative", "show_derivative"); ok {
					entry["showDerivative"] = sd
				} else if hasLegacyShowDeriv {
					entry["showDerivative"] = legacyShowDeriv
				}
				if rawTMin, ok := firstPresent(rec, "tMin", "t_min"); ok {
					entry["tMin"] = clampFloat(rawTMin, 0, -100, 100)
				}
				if rawTMax, ok := firstPresent(rec, "tMax", "t_max"); ok {
					entry["tMax"] = clampFloat(rawTMax, 2*math.Pi, -100, 100)
				}
				if firstCurveID == "" {
					firstCurveID = id
				}
				curves = append(curves, entry)
			}
			if len(curves) > 0 {
				out["curves"] = curves
			}
		}
	}

	if rawParams, ok := raw["parameters"]; ok {
		if items, ok := toAnySlice(rawParams); ok {
			params := make([]map[string]any, 0, min(len(items), maxParameters))
			seen := map[string]bool{}
			for _, item := range items {
				if len(params) >= maxParameters {
					break
				}
				rec := asMap(item)
				if rec == nil {
					continue
				}
				name := firstNonEmptyStr(rec, "name")
				if !reParamName.MatchString(name) || name == "x" || name == "t" || name == "e" || seen[name] {
					continue
				}
				seen[name] = true
				minVal := clampFloat(rec["min"], -10, -100, 99)
				maxVal := clampFloat(rec["max"], 10, minVal+0.5, 100)
				stepMax := math.Max(0.1, (maxVal-minVal)/2)
				step := clampFloat(rec["step"], 0.2, 0.01, stepMax)
				val := clampFloat(rec["value"], 1, minVal, maxVal)
				params = append(params, map[string]any{
					"name":  name,
					"value": val,
					"min":   minVal,
					"max":   maxVal,
					"step":  step,
				})
			}
			if len(params) > 0 {
				out["parameters"] = params
			}
		}
	}

	if rawIntegral, ok := raw["integral"]; ok {
		if integ := asMap(rawIntegral); integ != nil {
			enabled := false
			if b, ok := integ["enabled"].(bool); ok {
				enabled = b
			}
			curveID := textutil.TruncateRunes(firstNonEmptyStr(integ, "curveId", "curve_id"), 24)
			if curveID == "" {
				if firstCurveID != "" {
					curveID = firstCurveID
				} else {
					curveID = "curve-1"
				}
			}
			out["integral"] = map[string]any{
				"enabled": enabled,
				"curveId": curveID,
				"x1":      clampFloat(integ["x1"], -2, -200, 200),
				"x2":      clampFloat(integ["x2"], 2, -200, 200),
			}
		}
	}

	return out
}

func resolveActiveTab(raw map[string]any, valid map[string]bool, aliases map[string]string, fallback string) string {
	if raw == nil {
		return fallback
	}
	candidate := firstNonEmptyStr(raw, "activeTab", "active_tab", "presetId", "preset_id", "tab", "mode")
	if candidate == "" {
		return fallback
	}
	if valid[candidate] {
		return candidate
	}
	if mapped, ok := aliases[candidate]; ok && valid[mapped] {
		return mapped
	}
	return fallback
}

func sanitizePhysicsMechanicsLabState(raw map[string]any) map[string]any {
	validTabs := map[string]bool{
		"incline":    true,
		"pendulum":   true,
		"projectile": true,
	}
	aliases := map[string]string{
		"spring":   "pendulum",
		"circular": "pendulum",
	}
	out := map[string]any{
		"activeTab": resolveActiveTab(raw, validTabs, aliases, "incline"),
	}
	if raw == nil {
		return out
	}

	if inc := asMap(raw["incline"]); inc != nil {
		out["incline"] = map[string]any{
			"angleDeg":      clampFloat(inc["angleDeg"], 30, 5, 60),
			"massKg":        clampFloat(inc["massKg"], 4, 0.5, 20),
			"frictionCoeff": clampFloat(inc["frictionCoeff"], 0.2, 0, 0.8),
			"gravity":       clampFloat(inc["gravity"], 9.8, 1, 25),
		}
	}
	if pen := asMap(raw["pendulum"]); pen != nil {
		out["pendulum"] = map[string]any{
			"lengthM":         clampFloat(pen["lengthM"], 1.2, 0.2, 3.0),
			"massKg":          clampFloat(pen["massKg"], 1.5, 0.2, 10),
			"initialAngleDeg": clampFloat(pen["initialAngleDeg"], 30, 5, 75),
			"damping":         clampFloat(pen["damping"], 0, 0, 0.5),
			"gravity":         clampFloat(pen["gravity"], 9.8, 1, 25),
		}
	}
	if pro := asMap(raw["projectile"]); pro != nil {
		airDrag := false
		if b, ok := pro["airDragEnabled"].(bool); ok {
			airDrag = b
		}
		out["projectile"] = map[string]any{
			"v0":             clampFloat(pro["v0"], 20, 5, 50),
			"angleDeg":       clampFloat(pro["angleDeg"], 45, 0, 85),
			"h0":             clampFloat(pro["h0"], 5, 0, 30),
			"gravity":        clampFloat(pro["gravity"], 9.8, 1, 25),
			"airDragEnabled": airDrag,
		}
	}
	return out
}

func sanitizePhysicsOpticsLabState(raw map[string]any) map[string]any {
	validTabs := map[string]bool{
		"lens":       true,
		"refraction": true,
	}
	aliases := map[string]string{
		"mirror": "lens",
	}
	out := map[string]any{
		"activeTab": resolveActiveTab(raw, validTabs, aliases, "lens"),
	}
	if raw == nil {
		return out
	}

	if lens := asMap(raw["lens"]); lens != nil {
		lensType := firstNonEmptyStr(lens, "lensType", "lens_type")
		if lensType != "convex" && lensType != "concave" {
			lensType = "convex"
		}
		out["lens"] = map[string]any{
			"lensType":         lensType,
			"objectDistanceCm": clampFloat(lens["objectDistanceCm"], 18, 4, 40),
			"focalLengthCm":    clampFloat(lens["focalLengthCm"], 10, 4, 20),
			"objectHeightCm":   clampFloat(lens["objectHeightCm"], 4, 1, 8),
		}
	}
	if ref := asMap(raw["refraction"]); ref != nil {
		out["refraction"] = map[string]any{
			"incidentAngleDeg": clampFloat(ref["incidentAngleDeg"], 35, 0, 89),
			"n1":               clampFloat(ref["n1"], 1.0, 1.0, 2.6),
			"n2":               clampFloat(ref["n2"], 1.5, 1.0, 2.6),
		}
	}
	return out
}

func sanitizeChemistrySolutionLabState(raw map[string]any) map[string]any {
	validTabs := map[string]bool{
		"titration":  true,
		"solubility": true,
	}
	aliases := map[string]string{
		"ph-meter": "titration",
	}
	validAnalytes := map[string]bool{
		"hcl":     true,
		"ch3cooh": true,
		"naoh":    true,
		"lemon":   true,
		"water":   true,
		"soap":    true,
	}
	validTitrants := map[string]bool{
		"naoh": true,
		"hcl":  true,
	}
	validIndicators := map[string]bool{
		"phenolphthalein": true,
		"litmus":          true,
		"methyl-orange":   true,
		"universal-paper": true,
	}
	validSolutes := map[string]bool{
		"nacl":    true,
		"cuso4":   true,
		"kmno4":   true,
		"k2cr2o7": true,
		"glucose": true,
	}

	out := map[string]any{
		"activeTab": resolveActiveTab(raw, validTabs, aliases, "titration"),
	}
	if raw == nil {
		return out
	}

	if tit := asMap(raw["titration"]); tit != nil {
		analyteID := firstNonEmptyStr(tit, "analyteId")
		if !validAnalytes[analyteID] {
			analyteID = "hcl"
		}
		titrantID := firstNonEmptyStr(tit, "titrantId")
		if !validTitrants[titrantID] {
			titrantID = "naoh"
		}
		indicatorID := firstNonEmptyStr(tit, "indicatorId")
		if !validIndicators[indicatorID] {
			indicatorID = "phenolphthalein"
		}
		out["titration"] = map[string]any{
			"analyteId":    analyteID,
			"titrantId":    titrantID,
			"analyteConcM": clampFloat(tit["analyteConcM"], 0.1, 0.05, 0.5),
			"analyteVolMl": clampFloat(tit["analyteVolMl"], 25, 10, 50),
			"titrantConcM": clampFloat(tit["titrantConcM"], 0.1, 0.05, 0.5),
			"titrantVolMl": clampFloat(tit["titrantVolMl"], 0, 0, 60),
			"addedWaterMl": clampFloat(tit["addedWaterMl"], 0, 0, 100),
			"indicatorId":  indicatorID,
		}
	}
	if sol := asMap(raw["solubility"]); sol != nil {
		soluteID := firstNonEmptyStr(sol, "soluteId")
		if !validSolutes[soluteID] {
			soluteID = "cuso4"
		}
		out["solubility"] = map[string]any{
			"soluteId":    soluteID,
			"soluteMoles": clampFloat(sol["soluteMoles"], 0.3, 0, 2.0),
			"solventVolL": clampFloat(sol["solventVolL"], 0.5, 0.1, 1.0),
		}
	}
	return out
}

func sanitizePhysicsEMThermoLabState(raw map[string]any) map[string]any {
	validTabs := map[string]bool{
		"fields":  true,
		"faraday": true,
		"lorentz": true,
		"gas":     true,
	}
	aliases := map[string]string{
		"electric-field": "fields",
		"ideal-gas":      "gas",
		"carnot":         "gas",
		"pv-diagram":     "gas",
	}
	out := map[string]any{
		"activeTab": resolveActiveTab(raw, validTabs, aliases, "fields"),
	}
	if raw == nil {
		return out
	}

	if fieldsRec := asMap(raw["fields"]); fieldsRec != nil {
		subMode := firstNonEmptyStr(fieldsRec, "subMode")
		if subMode != "electric" && subMode != "magnet" {
			subMode = "electric"
		}
		magnetSource := firstNonEmptyStr(fieldsRec, "magnetSource")
		if magnetSource != "bar" && magnetSource != "solenoid" {
			magnetSource = "bar"
		}
		magnetFlipped, _ := fieldsRec["magnetFlipped"].(bool)
		showFieldLines := true
		if b, ok := fieldsRec["showFieldLines"].(bool); ok {
			showFieldLines = b
		}
		showEquipotentials := true
		if b, ok := fieldsRec["showEquipotentials"].(bool); ok {
			showEquipotentials = b
		}
		showVectors := true
		if b, ok := fieldsRec["showVectors"].(bool); ok {
			showVectors = b
		}
		fOut := map[string]any{
			"subMode":            subMode,
			"magnetSource":       magnetSource,
			"magnetFlipped":      magnetFlipped,
			"probeX":             clampFloat(fieldsRec["probeX"], 300, 20, 580),
			"probeY":             clampFloat(fieldsRec["probeY"], 110, 20, 300),
			"compassX":           clampFloat(fieldsRec["compassX"], 300, 20, 580),
			"compassY":           clampFloat(fieldsRec["compassY"], 90, 20, 300),
			"showFieldLines":     showFieldLines,
			"showEquipotentials": showEquipotentials,
			"showVectors":        showVectors,
		}
		if rawCharges, ok := toAnySlice(fieldsRec["charges"]); ok {
			charges := make([]map[string]any, 0, min(len(rawCharges), 8))
			for idx, item := range rawCharges {
				if len(charges) >= 8 {
					break
				}
				rec := asMap(item)
				if rec == nil {
					continue
				}
				id := firstNonEmptyStr(rec, "id")
				if id == "" {
					id = fmt.Sprintf("q%d", idx+1)
				}
				charges = append(charges, map[string]any{
					"id":  textutil.TruncateRunes(id, 16),
					"x":   clampFloat(rec["x"], 300, 30, 570),
					"y":   clampFloat(rec["y"], 160, 30, 290),
					"qUc": clampFloat(rec["qUc"], 2, -10, 10),
				})
			}
			if len(charges) > 0 {
				fOut["charges"] = charges
			}
		}
		out["fields"] = fOut
	}

	if faradayRec := asMap(raw["faraday"]); faradayRec != nil {
		magnetFlipped, _ := faradayRec["magnetFlipped"].(bool)
		autoOscillate, _ := faradayRec["autoOscillate"].(bool)
		out["faraday"] = map[string]any{
			"coilTurns":      int(math.Round(clampFloat(faradayRec["coilTurns"], 5, 1, 10))),
			"fieldStrengthT": clampFloat(faradayRec["fieldStrengthT"], 1.0, 0.2, 2.0),
			"magnetX":        clampFloat(faradayRec["magnetX"], -0.7, -1, 1),
			"magnetFlipped":  magnetFlipped,
			"autoOscillate":  autoOscillate,
		}
	}

	if lorentzRec := asMap(raw["lorentz"]); lorentzRec != nil {
		fieldMode := firstNonEmptyStr(lorentzRec, "fieldMode")
		if fieldMode != "magnetic" && fieldMode != "electric" && fieldMode != "velocity-selector" {
			fieldMode = "magnetic"
		}
		particlePreset := firstNonEmptyStr(lorentzRec, "particlePreset")
		if particlePreset != "electron" && particlePreset != "proton" && particlePreset != "alpha" && particlePreset != "custom" {
			particlePreset = "proton"
		}
		out["lorentz"] = map[string]any{
			"fieldMode":      fieldMode,
			"particlePreset": particlePreset,
			"chargeE":        clampFloat(lorentzRec["chargeE"], 1, -4, 4),
			"massU":          clampFloat(lorentzRec["massU"], 1, 0.0005, 12),
			"v0Kms":          clampFloat(lorentzRec["v0Kms"], 180, 10, 500),
			"magneticB_mT":   clampFloat(lorentzRec["magneticB_mT"], 25, 1, 100),
			"electricE_kVm":  clampFloat(lorentzRec["electricE_kVm"], 20, 1, 100),
		}
	}

	if gasRec := asMap(raw["gas"]); gasRec != nil {
		processType := firstNonEmptyStr(gasRec, "processType")
		if processType != "isochoric" && processType != "isobaric" && processType != "isothermal" && processType != "adiabatic" {
			processType = "isochoric"
		}
		out["gas"] = map[string]any{
			"processType":  processType,
			"moles":        clampFloat(gasRec["moles"], 1.5, 0.5, 5.0),
			"temperatureK": clampFloat(gasRec["temperatureK"], 300, 150, 900),
			"volumeL":      clampFloat(gasRec["volumeL"], 20, 5, 40),
		}
	}

	return out
}

func sanitizeBiologyLabState(raw map[string]any) map[string]any {
	validTabs := map[string]bool{
		"microscope":   true,
		"genetics":     true,
		"dna":          true,
		"enzyme-photo": true,
	}
	aliases := map[string]string{
		"cell":           "microscope",
		"punnett":        "genetics",
		"photosynthesis": "enzyme-photo",
		"enzyme":         "enzyme-photo",
	}
	validSpecimens := map[string]bool{
		"animal":            true,
		"plant":             true,
		"bacteria":          true,
		"onion-plasmolysis": true,
	}
	validTonicities := map[string]bool{
		"hypertonic": true,
		"isotonic":   true,
		"hypotonic":  true,
	}
	validGeneticsModes := map[string]bool{
		"monohybrid": true,
		"abo":        true,
		"dihybrid":   true,
	}
	validMutationKinds := map[string]bool{
		"none":         true,
		"substitution": true,
		"insertion":    true,
		"deletion":     true,
	}
	validBases := map[string]bool{
		"A": true,
		"T": true,
		"C": true,
		"G": true,
	}
	validInhibitors := map[string]bool{
		"none":           true,
		"competitive":    true,
		"noncompetitive": true,
	}

	out := map[string]any{
		"activeTab": resolveActiveTab(raw, validTabs, aliases, "microscope"),
	}
	if raw == nil {
		return out
	}

	if mic := asMap(raw["microscope"]); mic != nil {
		specimenID := firstNonEmptyStr(mic, "specimenId")
		if !validSpecimens[specimenID] {
			specimenID = "plant"
		}
		mag := 40
		if f, ok := toFloat64(mic["objectiveMag"]); ok {
			switch int(math.Round(f)) {
			case 4, 10, 40, 100:
				mag = int(math.Round(f))
			}
		}
		tonicity := firstNonEmptyStr(mic, "solutionTonicity")
		if !validTonicities[tonicity] {
			tonicity = "isotonic"
		}
		var selectedOrganelle any = "nucleus"
		if rawOrg, exists := mic["selectedOrganelleId"]; exists {
			if rawOrg == nil {
				selectedOrganelle = nil
			} else if s, ok := rawOrg.(string); ok {
				selectedOrganelle = textutil.TruncateRunes(strings.TrimSpace(s), 32)
			}
		}
		out["microscope"] = map[string]any{
			"specimenId":          specimenID,
			"objectiveMag":        mag,
			"coarseFocus":         clampFloat(mic["coarseFocus"], 50, 0, 100),
			"fineFocus":           clampFloat(mic["fineFocus"], 50, 0, 100),
			"apertureBrightness":  clampFloat(mic["apertureBrightness"], 80, 20, 100),
			"solutionTonicity":    tonicity,
			"selectedOrganelleId": selectedOrganelle,
		}
	}

	if gen := asMap(raw["genetics"]); gen != nil {
		mode := firstNonEmptyStr(gen, "mode")
		if !validGeneticsModes[mode] {
			mode = "monohybrid"
		}
		p1 := textutil.TruncateRunes(firstNonEmptyStr(gen, "parent1Genotype"), 12)
		if p1 == "" {
			p1 = "Aa"
		}
		p2 := textutil.TruncateRunes(firstNonEmptyStr(gen, "parent2Genotype"), 12)
		if p2 == "" {
			p2 = "Aa"
		}
		out["genetics"] = map[string]any{
			"mode":            mode,
			"parent1Genotype": p1,
			"parent2Genotype": p2,
		}
	}

	if dna := asMap(raw["dna"]); dna != nil {
		strand := reNonDNABase.ReplaceAllString(strings.ToUpper(firstNonEmptyStr(dna, "templateStrand")), "")
		if len(strand) > 45 {
			strand = strand[:45]
		}
		if len(strand) < 3 {
			strand = "TACGGACTACCGATT"
		}
		mutKind := firstNonEmptyStr(dna, "mutationKind")
		if !validMutationKinds[mutKind] {
			mutKind = "none"
		}
		mutBase := strings.ToUpper(firstNonEmptyStr(dna, "mutationBase"))
		if !validBases[mutBase] {
			mutBase = "A"
		}
		out["dna"] = map[string]any{
			"templateStrand": strand,
			"mutationKind":   mutKind,
			"mutationIndex":  int(math.Round(clampFloat(dna["mutationIndex"], 4, 0, 44))),
			"mutationBase":   mutBase,
		}
	}

	if rawEP, ok := firstPresent(raw, "enzymePhoto", "enzyme_photo"); ok {
		if ep := asMap(rawEP); ep != nil {
			subMode := firstNonEmptyStr(ep, "subMode")
			if subMode != "enzyme" && subMode != "photosynthesis" {
				subMode = "enzyme"
			}
			inhibitor := firstNonEmptyStr(ep, "inhibitor")
			if !validInhibitors[inhibitor] {
				inhibitor = "none"
			}
			out["enzymePhoto"] = map[string]any{
				"subMode":        subMode,
				"temperatureC":   clampFloat(ep["temperatureC"], 37, 0, 80),
				"pH":             clampFloat(ep["pH"], 7.0, 1, 14),
				"substrateConc":  clampFloat(ep["substrateConc"], 50, 0, 100),
				"inhibitor":      inhibitor,
				"lightIntensity": clampFloat(ep["lightIntensity"], 60, 0, 100),
				"co2ConcPpm":     clampFloat(ep["co2ConcPpm"], 400, 50, 1200),
				"photoTempC":     clampFloat(ep["photoTempC"], 25, 5, 45),
			}
		}
	}

	return out
}

func sanitizeGeographyAstronomyLabState(raw map[string]any) map[string]any {
	validTabs := map[string]bool{
		"earth-orbit": true,
		"contour":     true,
		"circulation": true,
		"timezone":    true,
	}
	aliases := map[string]string{
		"seasons":         "earth-orbit",
		"solar-system":    "earth-orbit",
		"moon-phases":     "earth-orbit",
		"plate-tectonics": "circulation",
		"climate":         "circulation",
	}
	validTerrains := map[string]bool{
		"peak":   true,
		"basin":  true,
		"ridge":  true,
		"valley": true,
		"saddle": true,
		"cliff":  true,
	}
	validLayers := map[string]bool{
		"wind-belts":      true,
		"ocean-currents":  true,
		"plate-tectonics": true,
	}

	out := map[string]any{
		"activeTab": resolveActiveTab(raw, validTabs, aliases, "earth-orbit"),
	}
	if raw == nil {
		return out
	}

	if rawEO, ok := firstPresent(raw, "earthOrbit", "earth_orbit"); ok {
		if eo := asMap(rawEO); eo != nil {
			out["earthOrbit"] = map[string]any{
				"dayOfYear":      int(math.Round(clampFloat(eo["dayOfYear"], 172, 1, 365))),
				"obliquityDeg":   clampFloat(eo["obliquityDeg"], 23.44, 0, 45),
				"observerLatDeg": clampFloat(eo["observerLatDeg"], 30, -90, 90),
			}
		}
	}

	if ct := asMap(raw["contour"]); ct != nil {
		terrainID := firstNonEmptyStr(ct, "terrainId")
		if !validTerrains[terrainID] {
			terrainID = "peak"
		}
		out["contour"] = map[string]any{
			"terrainId": terrainID,
			"pointAX":   clampFloat(ct["pointAX"], 16, 5, 95),
			"pointAY":   clampFloat(ct["pointAY"], 52, 5, 95),
			"pointBX":   clampFloat(ct["pointBX"], 84, 5, 95),
			"pointBY":   clampFloat(ct["pointBY"], 48, 5, 95),
		}
	}

	if cc := asMap(raw["circulation"]); cc != nil {
		layerMode := firstNonEmptyStr(cc, "layerMode")
		if !validLayers[layerMode] {
			layerMode = "wind-belts"
		}
		var selectedFeature any = "northeast-trade"
		if rawFeat, exists := cc["selectedFeatureId"]; exists {
			if rawFeat == nil {
				selectedFeature = nil
			} else if s, ok := rawFeat.(string); ok {
				selectedFeature = textutil.TruncateRunes(strings.TrimSpace(s), 48)
			}
		}
		out["circulation"] = map[string]any{
			"layerMode":         layerMode,
			"seasonMonth":       int(math.Round(clampFloat(cc["seasonMonth"], 7, 1, 12))),
			"selectedFeatureId": selectedFeature,
		}
	}

	if tz := asMap(raw["timezone"]); tz != nil {
		baseCity := textutil.TruncateRunes(firstNonEmptyStr(tz, "baseCityId"), 32)
		if baseCity == "" {
			baseCity = "beijing"
		}
		destCity := textutil.TruncateRunes(firstNonEmptyStr(tz, "destCityId"), 32)
		if destCity == "" {
			destCity = "new-york"
		}
		baseDate := firstNonEmptyStr(tz, "baseDateStr")
		if !reISODate.MatchString(baseDate) {
			baseDate = "2026-06-21"
		}
		out["timezone"] = map[string]any{
			"baseCityId":  baseCity,
			"baseHour":    int(math.Round(clampFloat(tz["baseHour"], 10, 0, 23))),
			"baseMinute":  int(math.Round(clampFloat(tz["baseMinute"], 0, 0, 59))),
			"baseDateStr": baseDate,
			"destCityId":  destCity,
			"flightHours": clampFloat(tz["flightHours"], 14, 1, 24),
		}
	}

	return out
}

// -------------------- 内部辅助工具函数 --------------------

func normalizeElementToken(raw any) (string, bool) {
	switch v := raw.(type) {
	case float64:
		n := int(v)
		if float64(n) == v && n >= 1 && n <= 118 {
			return strconv.Itoa(n), true
		}
	case int:
		if v >= 1 && v <= 118 {
			return strconv.Itoa(v), true
		}
	case string:
		trimmed := strings.TrimSpace(v)
		if trimmed == "" || len(trimmed) > 12 {
			return "", false
		}
		if n, err := strconv.Atoi(trimmed); err == nil {
			if n >= 1 && n <= 118 {
				return strconv.Itoa(n), true
			}
			return "", false
		}
		if reElementSymbol.MatchString(trimmed) {
			return trimmed, true
		}
	}
	return "", false
}

func sanitizeMathExpression(raw string) string {
	trimmed := textutil.TruncateRunes(strings.TrimSpace(raw), maxExpressionRunes)
	if trimmed == "" {
		return ""
	}
	if !reSafeMathExpr.MatchString(trimmed) {
		return ""
	}
	if reDangerousMathWord.MatchString(trimmed) {
		return ""
	}
	return trimmed
}

func clampFloat(raw any, fallback, minVal, maxVal float64) float64 {
	num, ok := toFloat64(raw)
	if !ok || math.IsNaN(num) || math.IsInf(num, 0) {
		return fallback
	}
	if num < minVal {
		return minVal
	}
	if num > maxVal {
		return maxVal
	}
	return num
}

func toFloat64(v any) (float64, bool) {
	switch n := v.(type) {
	case float64:
		return n, true
	case float32:
		return float64(n), true
	case int:
		return float64(n), true
	case int64:
		return float64(n), true
	case json.Number:
		f, err := n.Float64()
		return f, err == nil
	case string:
		f, err := strconv.ParseFloat(strings.TrimSpace(n), 64)
		return f, err == nil
	default:
		return 0, false
	}
}

func toAnySlice(v any) ([]any, bool) {
	switch s := v.(type) {
	case []any:
		return s, true
	case []string:
		out := make([]any, len(s))
		for i, item := range s {
			out[i] = item
		}
		return out, true
	case []map[string]any:
		out := make([]any, len(s))
		for i, item := range s {
			out[i] = item
		}
		return out, true
	default:
		return nil, false
	}
}

func asMap(v any) map[string]any {
	if v == nil {
		return nil
	}
	if m, ok := v.(map[string]any); ok {
		return m
	}
	if s, ok := v.(string); ok {
		var parsed map[string]any
		if err := json.Unmarshal([]byte(strings.TrimSpace(s)), &parsed); err == nil {
			return parsed
		}
	}
	return nil
}

func firstPresent(m map[string]any, keys ...string) (any, bool) {
	for _, k := range keys {
		if v, ok := m[k]; ok {
			return v, true
		}
	}
	return nil, false
}

func firstNonEmptyStr(m map[string]any, keys ...string) string {
	for _, k := range keys {
		if s, ok := m[k].(string); ok {
			if trimmed := strings.TrimSpace(s); trimmed != "" {
				return trimmed
			}
		}
	}
	return ""
}

func firstBool(m map[string]any, keys ...string) (bool, bool) {
	for _, k := range keys {
		if b, ok := m[k].(bool); ok {
			return b, true
		}
	}
	return false, false
}

func toIntInRange(v any, minVal, maxVal int) (int, bool) {
	f, ok := toFloat64(v)
	if !ok || math.IsNaN(f) || math.IsInf(f, 0) {
		return 0, false
	}
	n := int(f)
	if float64(n) != f || n < minVal || n > maxVal {
		return 0, false
	}
	return n, true
}

func containsAny(s string, subs ...string) bool {
	for _, sub := range subs {
		if strings.Contains(s, sub) {
			return true
		}
	}
	return false
}
