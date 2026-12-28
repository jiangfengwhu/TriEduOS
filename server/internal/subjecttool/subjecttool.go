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
	// ToolPeriodicTable 化学元素周期表插件 ID。
	ToolPeriodicTable = "periodic-table"
	// ToolGeometryFunctionBoard 数学几何与函数画板插件 ID。
	ToolGeometryFunctionBoard = "geometry-function-board"
	// ToolCircuitLab 物理直流电路实验台插件 ID。
	ToolCircuitLab = "circuit-lab"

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

	validCurveColors = map[string]bool{
		"ink-you": true,
		"marker":  true,
		"green":   true,
		"red":     true,
	}

	validGeometryPresets = map[string]bool{
		"quadratic":       true,
		"linear":          true,
		"trigonometric":   true,
		"pythagorean":     true,
		"inscribed-angle": true,
		"custom":          true,
	}

	validCircuitPresets = map[string]bool{
		"series":   true,
		"parallel": true,
		"ohms-law": true,
		"mixed":    true,
	}

	reElementSymbol = regexp.MustCompile(`^[A-Z][a-z]?$`)
	reParamName     = regexp.MustCompile(`^[a-zA-Z]$`)
	// 仅允许安全数学表达式字符：字母、数字、空白、基本运算与括号逗号。
	reSafeMathExpr      = regexp.MustCompile(`^[0-9a-zA-Z\s+\-*/^().,]+$`)
	reDangerousMathWord = regexp.MustCompile(`(?i)\b(eval|function|return|window|document|global|process|require|import|constructor|prototype|__proto__|fetch|alert)\b`)
	reSubjectToolTag    = regexp.MustCompile(`(?s)<subject_tool>\s*(\{.*?\})\s*</subject_tool>`)
)

func init() {
	Register(Spec{
		ID:             ToolPeriodicTable,
		DefaultTitle:   "元素周期表",
		DefaultSubject: "化学",
		Description:    "交互式 118 号元素周期表，支持高亮/选中指定元素、按类别筛选与电子排布探究。",
		SanitizeState:  sanitizePeriodicTableState,
	})
	Register(Spec{
		ID:             ToolGeometryFunctionBoard,
		DefaultTitle:   "几何与函数画板",
		DefaultSubject: "数学",
		Description:    "交互式坐标系画板，支持自定义函数曲线、参数滑块实时变换与几何图元演示。",
		SanitizeState:  sanitizeGeometryBoardState,
	})
	Register(Spec{
		ID:             ToolCircuitLab,
		DefaultTitle:   "直流电路实验台",
		DefaultSubject: "物理",
		Description:    "交互式直流电路仿真实验台，支持串并联与混联拓扑、开关通断与电压/电阻调节。",
		SanitizeState:  sanitizeCircuitLabState,
	})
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

// Get 按插件 ID 获取规格定义。
func Get(toolID string) (Spec, bool) {
	registryMu.RLock()
	defer registryMu.RUnlock()
	spec, ok := registryMap[strings.TrimSpace(toolID)]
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

	case containsAny(combined, "欧姆定律", "电路", "串联", "并联", "混联", "电阻", "电压", "电流", "小灯泡", "分压", "分流", "物理"):
		preset := "series"
		title := "直流电路互动探究台"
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
		p, err := ValidateAndSanitize(RenderInput{
			ToolID:  ToolCircuitLab,
			Title:   title,
			Subject: "物理",
			InitialState: map[string]any{
				"presetId":           preset,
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

	case containsAny(combined, "二次函数", "一次函数", "三角函数", "抛物线", "配方法", "顶点", "函数图像", "勾股定理", "圆周角", "几何", "坐标系", "数学"):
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

	return map[string]any{
		"highlightedElements": highlighted,
		"selectedElement":     selected,
		"categoryFilter":      categoryFilter,
		"searchQuery":         searchQuery,
	}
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

	return out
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
		"voltageV":           voltageV,
		"mainSwitchClosed":   mainSwitchClosed,
		"branchSwitchClosed": branchSwitchClosed,
	}

	if raw == nil {
		return out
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

func containsAny(s string, subs ...string) bool {
	for _, sub := range subs {
		if strings.Contains(s, sub) {
			return true
		}
	}
	return false
}
