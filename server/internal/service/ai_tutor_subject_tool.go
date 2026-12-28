package service

import (
	"context"
	"fmt"
	"strings"

	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/subjecttool"
)

const (
	safeStudentSubjectToolTitle    = "互动教具概念探究台"
	safeStudentSubjectToolCaption  = "请先在下方互动教具中调整参数或观察结构变化，用直观现象辅助思考。"
	safeStudentSubjectToolQuestion = "观察教具中的参数或状态变化后，你能试着说出关键规律与下一步推导方向吗？"
)

var studentSubjectToolStateTextKeys = map[string]bool{
	"label":       true,
	"searchQuery": true,
}

// GuardSubjectToolPayloadForStudent 对学生模式下发给前端的学科教具载荷执行苏格拉底防泄题护栏。
// 覆盖 title、caption、guidingQuestion 以及 initialState 内部所有用户可见文本字段（如 label、searchQuery）。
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
		cleanedState, stateLeaked := sanitizeSubjectToolStateTexts(payload.InitialState, func(text string) (string, bool) {
			res := GuardSocraticOutput(text, SocraticGuardOptions{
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
				return "探究对象", true
			}
			return text, false
		})
		if stateLeaked {
			triggered = true
			payload.InitialState = cleanedState
		}
	}

	return payload, triggered
}

func sanitizeSubjectToolStateTexts(state map[string]any, check func(string) (string, bool)) (map[string]any, bool) {
	leakedAny := false
	out := make(map[string]any, len(state))
	for k, v := range state {
		cleanedVal, leaked := sanitizeSubjectToolStateValue(k, v, check)
		if leaked {
			leakedAny = true
		}
		out[k] = cleanedVal
	}
	return out, leakedAny
}

func sanitizeSubjectToolStateValue(key string, v any, check func(string) (string, bool)) (any, bool) {
	switch val := v.(type) {
	case string:
		if studentSubjectToolStateTextKeys[key] && strings.TrimSpace(val) != "" {
			return check(val)
		}
		return val, false
	case map[string]any:
		return sanitizeSubjectToolStateTexts(val, check)
	case []map[string]any:
		leakedAny := false
		out := make([]map[string]any, len(val))
		for i, item := range val {
			c, l := sanitizeSubjectToolStateTexts(item, check)
			if l {
				leakedAny = true
			}
			out[i] = c
		}
		return out, leakedAny
	case []any:
		leakedAny := false
		out := make([]any, len(val))
		for i, item := range val {
			c, l := sanitizeSubjectToolStateValue("", item, check)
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
