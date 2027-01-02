package service

import (
	"context"
	"fmt"
	"strings"
	"unicode"

	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/subjecttool"
)

const (
	safeStudentSubjectToolTitle    = "互动教具概念探究台"
	safeStudentSubjectToolCaption  = "请先在下方互动教具中调整参数或观察结构变化，用直观现象辅助思考。"
	safeStudentSubjectToolQuestion = "观察教具中的参数或状态变化后，你能试着说出关键规律与下一步推导方向吗？"
)

var studentSubjectToolStateTextKeys = map[string]bool{
	"label":           true,
	"searchQuery":     true,
	"formulaInput":    true,
	"expressionY":     true,
	"parent1Genotype": true,
	"parent2Genotype": true,
	"templateStrand":  true,
	"baseDateStr":     true,
}

var studentSubjectToolClearOnLeakKeys = map[string]bool{
	"searchQuery":     true,
	"formulaInput":    true,
	"expressionY":     true,
	"parent1Genotype": true,
	"parent2Genotype": true,
	"templateStrand":  true,
	"baseDateStr":     true,
}

var studentSubjectToolTokenMatchKeys = map[string]bool{
	"formulaInput":    true,
	"parent1Genotype": true,
	"parent2Genotype": true,
	"templateStrand":  true,
	"baseDateStr":     true,
}

type subjectToolStateGuardCtx struct {
	ctx        context.Context
	subject    string
	studentID  string
	schoolID   string
	locale     string
	refAnswers []string
	onEvent    GuardrailEventSink
}

func (g *subjectToolStateGuardCtx) checkText(key, text string) (string, bool) {
	if key == "expressionY" {
		if g.isMathExpressionLeaking(text) {
			return "", true
		}
		return text, false
	}
	res := GuardSocraticOutput(text, SocraticGuardOptions{
		Ctx:              g.ctx,
		Role:             "student",
		Locale:           g.locale,
		Subject:          g.subject,
		ReferenceAnswers: g.refAnswers,
		UserID:           g.studentID,
		SchoolID:         g.schoolID,
		OnGuardrailEvent: g.onEvent,
	})
	if res.Leaked {
		if studentSubjectToolClearOnLeakKeys[key] {
			return "", true
		}
		return "探究对象", true
	}
	if studentSubjectToolTokenMatchKeys[key] && matchesReferenceStateToken(key, text, g.refAnswers) {
		EmitGuardrailEvent(g.ctx, g.onEvent, GuardrailEventRecord{
			SchoolID:      g.schoolID,
			StudentUserID: g.studentID,
			SessionID:     "",
			Role:          "student",
			Category:      SafetyCategoryAnswerLeak,
			RuleHit:       "subject_tool_state_field_leak",
			Action:        "clear_subject_tool_" + key,
			RawExcerpt:    strings.TrimSpace(text),
		})
		return "", true
	}
	return text, false
}

func (g *subjectToolStateGuardCtx) isMathExpressionLeaking(expr string) bool {
	trimmed := strings.TrimSpace(expr)
	if trimmed == "" {
		return false
	}
	res := GuardSocraticOutput(trimmed, SocraticGuardOptions{
		Ctx:              g.ctx,
		Role:             "student",
		Locale:           g.locale,
		Subject:          g.subject,
		ReferenceAnswers: g.refAnswers,
		UserID:           g.studentID,
		SchoolID:         g.schoolID,
		OnGuardrailEvent: g.onEvent,
	})
	if res.Leaked {
		return true
	}
	if matchesReferenceMathExpression(trimmed, g.refAnswers) {
		EmitGuardrailEvent(g.ctx, g.onEvent, GuardrailEventRecord{
			SchoolID:      g.schoolID,
			StudentUserID: g.studentID,
			SessionID:     "",
			Role:          "student",
			Category:      SafetyCategoryAnswerLeak,
			RuleHit:       "subject_tool_math_expression_leak",
			Action:        "strip_subject_tool_expression",
			RawExcerpt:    trimmed,
		})
		return true
	}
	return false
}

func (g *subjectToolStateGuardCtx) isPeriodicElementLeaking(elem, action string) bool {
	trimmed := strings.TrimSpace(elem)
	if trimmed == "" {
		return false
	}
	if matchesReferencePeriodicElement(trimmed, g.refAnswers) {
		EmitGuardrailEvent(g.ctx, g.onEvent, GuardrailEventRecord{
			SchoolID:      g.schoolID,
			StudentUserID: g.studentID,
			SessionID:     "",
			Role:          "student",
			Category:      SafetyCategoryAnswerLeak,
			RuleHit:       "subject_tool_periodic_element_leak",
			Action:        action,
			RawExcerpt:    trimmed,
		})
		return true
	}
	return false
}

func normalizeMathExprCompact(raw string) string {
	var b strings.Builder
	b.Grow(len(raw))
	for _, r := range strings.ToLower(raw) {
		if unicode.IsSpace(r) {
			continue
		}
		b.WriteRune(r)
	}
	return b.String()
}

func stripMathExprLHS(compact string) string {
	for _, prefix := range []string{"f(x)=", "g(x)=", "h(x)=", "y="} {
		if strings.HasPrefix(compact, prefix) {
			return compact[len(prefix):]
		}
	}
	return compact
}

func matchesReferenceMathExpression(expr string, refAnswers []string) bool {
	if len(refAnswers) == 0 {
		return false
	}
	normExpr := normalizeMathExprCompact(expr)
	if normExpr == "" {
		return false
	}
	coreExpr := stripMathExprLHS(normExpr)
	for _, ref := range refAnswers {
		normRef := normalizeMathExprCompact(ref)
		if normRef == "" {
			continue
		}
		coreRef := stripMathExprLHS(normRef)
		if coreRef == "" {
			continue
		}
		if normExpr == normRef || coreExpr == coreRef {
			return true
		}
		if len([]rune(coreRef)) >= 3 && (strings.Contains(coreExpr, coreRef) || strings.Contains(normExpr, normRef)) {
			return true
		}
	}
	return false
}

func matchesReferencePeriodicElement(elem string, refAnswers []string) bool {
	if len(refAnswers) == 0 {
		return false
	}
	normElem := strings.TrimSpace(elem)
	if normElem == "" {
		return false
	}
	for _, ref := range refAnswers {
		trimmedRef := strings.TrimSpace(ref)
		if trimmedRef == "" {
			continue
		}
		if strings.EqualFold(trimmedRef, normElem) {
			return true
		}
		tokens := strings.FieldsFunc(trimmedRef, func(r rune) bool {
			return !(unicode.IsLetter(r) || unicode.IsDigit(r))
		})
		for _, tok := range tokens {
			if strings.EqualFold(tok, normElem) {
				return true
			}
		}
	}
	return false
}

func matchesReferenceStateToken(key, val string, refAnswers []string) bool {
	if len(refAnswers) == 0 {
		return false
	}
	normVal := strings.TrimSpace(val)
	if normVal == "" {
		return false
	}
	caseSensitive := key == "parent1Genotype" || key == "parent2Genotype"
	matches := func(a, b string) bool {
		if caseSensitive {
			return a == b
		}
		return strings.EqualFold(a, b)
	}
	for _, ref := range refAnswers {
		trimmedRef := strings.TrimSpace(ref)
		if trimmedRef == "" {
			continue
		}
		if matches(trimmedRef, normVal) {
			return true
		}
		tokens := strings.FieldsFunc(trimmedRef, func(r rune) bool {
			return !(unicode.IsLetter(r) || unicode.IsDigit(r) || r == '-')
		})
		for _, tok := range tokens {
			if matches(tok, normVal) {
				return true
			}
		}
	}
	return false
}

// GuardSubjectToolPayloadForStudent 对学生模式下发给前端的学科教具载荷执行苏格拉底防泄题护栏。
// 覆盖 title、caption、guidingQuestion 以及 initialState 内部的文本字段（label、searchQuery、formulaInput、
// expressionY、parent1Genotype、parent2Genotype、templateStrand、baseDateStr 及 dynamicScene 内文本标签）、
// 数学函数表达式（functions[]/curves[] 的 expression 与 expressionY）与元素周期表字段（selectedElement、highlightedElements）。
func GuardSubjectToolPayloadForStudent(
	ctx context.Context,
	payload subjecttool.SanitizedPayload,
	studentID, schoolID, locale string,
	refAnswers []string,
	onEvent GuardrailEventSink,
) (subjecttool.SanitizedPayload, bool) {
	if locale == "" {
		locale = "zh-CN"
	}
	triggered := false
	checkText := func(text, fallback string) string {
		trimmed := strings.TrimSpace(text)
		if trimmed == "" {
			return ""
		}
		res := GuardSocraticOutput(trimmed, SocraticGuardOptions{
			Ctx:              ctx,
			Role:             "student",
			Locale:           locale,
			Subject:          payload.Subject,
			ReferenceAnswers: refAnswers,
			UserID:           studentID,
			SchoolID:         schoolID,
			OnGuardrailEvent: onEvent,
		})
		if res.Leaked {
			triggered = true
			return fallback
		}
		return trimmed
	}

	payload.Title = checkText(payload.Title, safeStudentSubjectToolTitle)
	if payload.Title == "" {
		payload.Title = safeStudentSubjectToolTitle
	}
	payload.Caption = checkText(payload.Caption, safeStudentSubjectToolCaption)
	payload.GuidingQuestion = checkText(payload.GuidingQuestion, safeStudentSubjectToolQuestion)

	if len(payload.InitialState) > 0 {
		guardCtx := &subjectToolStateGuardCtx{
			ctx:        ctx,
			subject:    payload.Subject,
			studentID:  studentID,
			schoolID:   schoolID,
			locale:     locale,
			refAnswers: refAnswers,
			onEvent:    onEvent,
		}
		cleanedState, stateLeaked := sanitizeSubjectToolStateTexts(payload.InitialState, guardCtx)
		if stateLeaked {
			triggered = true
			payload.InitialState = cleanedState
		}
	}

	return payload, triggered
}

func sanitizeSubjectToolStateTexts(state map[string]any, guardCtx *subjectToolStateGuardCtx) (map[string]any, bool) {
	leakedAny := false
	out := make(map[string]any, len(state))
	for k, v := range state {
		cleanedVal, leaked := sanitizeSubjectToolStateValue(k, v, guardCtx)
		if leaked {
			leakedAny = true
		}
		out[k] = cleanedVal
	}
	return out, leakedAny
}

func sanitizeSubjectToolStateValue(key string, v any, guardCtx *subjectToolStateGuardCtx) (any, bool) {
	if key == "functions" || key == "curves" {
		return sanitizeGeometryFunctionsList(v, guardCtx)
	}
	switch val := v.(type) {
	case string:
		if key == "selectedElement" {
			if guardCtx.isPeriodicElementLeaking(val, "clear_subject_tool_selected_element") {
				return nil, true
			}
			return val, false
		}
		if key == "highlightedElements" {
			if guardCtx.isPeriodicElementLeaking(val, "strip_subject_tool_highlighted_element") {
				return "", true
			}
			return val, false
		}
		if studentSubjectToolStateTextKeys[key] && strings.TrimSpace(val) != "" {
			return guardCtx.checkText(key, val)
		}
		return val, false
	case []string:
		if key == "highlightedElements" {
			leakedAny := false
			out := make([]string, 0, len(val))
			for _, item := range val {
				if guardCtx.isPeriodicElementLeaking(item, "strip_subject_tool_highlighted_element") {
					leakedAny = true
					continue
				}
				out = append(out, item)
			}
			return out, leakedAny
		}
		if studentSubjectToolStateTextKeys[key] {
			leakedAny := false
			out := make([]string, len(val))
			for i, item := range val {
				if strings.TrimSpace(item) == "" {
					out[i] = item
					continue
				}
				c, l := guardCtx.checkText(key, item)
				if l {
					leakedAny = true
				}
				out[i] = c
			}
			return out, leakedAny
		}
		return val, false
	case map[string]any:
		return sanitizeSubjectToolStateTexts(val, guardCtx)
	case []map[string]any:
		leakedAny := false
		out := make([]map[string]any, len(val))
		for i, item := range val {
			c, l := sanitizeSubjectToolStateTexts(item, guardCtx)
			if l {
				leakedAny = true
			}
			out[i] = c
		}
		return out, leakedAny
	case []any:
		if key == "highlightedElements" {
			leakedAny := false
			out := make([]any, 0, len(val))
			for _, item := range val {
				if s, ok := item.(string); ok {
					if guardCtx.isPeriodicElementLeaking(s, "strip_subject_tool_highlighted_element") {
						leakedAny = true
						continue
					}
				}
				out = append(out, item)
			}
			return out, leakedAny
		}
		leakedAny := false
		out := make([]any, len(val))
		for i, item := range val {
			c, l := sanitizeSubjectToolStateValue(key, item, guardCtx)
			if l {
				leakedAny = true
			}
			out[i] = c
		}
		return out, leakedAny
	default:
		return v, false
	}
}

func sanitizeGeometryFunctionsList(v any, guardCtx *subjectToolStateGuardCtx) (any, bool) {
	switch list := v.(type) {
	case []map[string]any:
		leakedAny := false
		out := make([]map[string]any, 0, len(list))
		for _, item := range list {
			if expr, ok := item["expression"].(string); ok && guardCtx.isMathExpressionLeaking(expr) {
				leakedAny = true
				continue
			}
			if exprY, ok := item["expressionY"].(string); ok && guardCtx.isMathExpressionLeaking(exprY) {
				leakedAny = true
				continue
			}
			cleanedItem, l := sanitizeSubjectToolStateTexts(item, guardCtx)
			if l {
				leakedAny = true
			}
			out = append(out, cleanedItem)
		}
		return out, leakedAny
	case []any:
		leakedAny := false
		out := make([]any, 0, len(list))
		for _, rawItem := range list {
			item, ok := rawItem.(map[string]any)
			if !ok {
				out = append(out, rawItem)
				continue
			}
			if expr, ok := item["expression"].(string); ok && guardCtx.isMathExpressionLeaking(expr) {
				leakedAny = true
				continue
			}
			if exprY, ok := item["expressionY"].(string); ok && guardCtx.isMathExpressionLeaking(exprY) {
				leakedAny = true
				continue
			}
			cleanedItem, l := sanitizeSubjectToolStateTexts(item, guardCtx)
			if l {
				leakedAny = true
			}
			out = append(out, cleanedItem)
		}
		return out, leakedAny
	default:
		return v, false
	}
}

// ExtractAndBuildTutorSubjectToolCards 从学生苏格拉底导学回复中提取学科教具指令块（并在 Mock 模式下按场景自动推荐），
// 对每个卡片强制执行学生端苏格拉底防泄题护栏，返回清洗后的纯文本回复与标准 GenUI 卡片数组。
func ExtractAndBuildTutorSubjectToolCards(
	ctx context.Context,
	reply string,
	subject string,
	studentMessage string,
	provider ai.ProviderID,
	studentID, schoolID, locale string,
	refAnswers []string,
	onEvent GuardrailEventSink,
) (string, []map[string]any) {
	cleanReply, directives := subjecttool.ExtractDirectives(reply)
	if len(directives) == 0 && provider == ai.ProviderMock {
		if fallback := subjecttool.SuggestFallbackPayload(subject, studentMessage); fallback != nil {
			directives = append(directives, *fallback)
		}
	}
	if len(directives) == 0 {
		return cleanReply, nil
	}

	cards := make([]map[string]any, 0, len(directives))
	for _, rawPayload := range directives {
		guarded, _ := GuardSubjectToolPayloadForStudent(
			ctx,
			rawPayload,
			studentID,
			schoolID,
			locale,
			refAnswers,
			onEvent,
		)
		uiPayload := map[string]any{
			"toolId":       guarded.ToolID,
			"title":        guarded.Title,
			"subject":      guarded.Subject,
			"initialState": guarded.InitialState,
			"mode":         guarded.Mode,
		}
		if guarded.Caption != "" {
			uiPayload["caption"] = guarded.Caption
		}
		if guarded.GuidingQuestion != "" {
			uiPayload["guidingQuestion"] = guarded.GuidingQuestion
		}
		summary := guarded.Caption
		if summary == "" {
			summary = fmt.Sprintf("已在对话中打开「%s」（%s），动手调节参数并思考背后规律吧。", guarded.Title, guarded.Subject)
		}
		cards = append(cards, map[string]any{
			"cardId":        "card_st_" + ai.RandomHex(5),
			"schemaVersion": "1.0",
			"cardType":      "subject_tool",
			"uiComponent":   "subject_tool",
			"uiPayload":     uiPayload,
			"title":         guarded.Title,
			"summary":       summary,
			"status":        "ok",
			"riskLevel":     "read",
		})
	}
	return cleanReply, cards
}
