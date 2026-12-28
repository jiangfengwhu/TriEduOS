package ai

import (
	"encoding/json"
	"fmt"
	"regexp"
	"strings"
)

var (
	unsupportedStatusPattern    = regexp.MustCompile(`\((400|404|422|501)\)`)
	nonProtocolStatusPattern    = regexp.MustCompile(`\((401|403|429|500|502|503|504)\)`)
)

// ReactParseResult is the normalized output parsed from a ReAct JSON model response.
type ReactParseResult struct {
	Reply        string
	ToolCalls    []ToolCall
	FinishReason string
}

// IsToolProtocolUnsupportedError detects whether an upstream HTTP/API error indicates
// that the endpoint or model does not support native `tools` / `tool_choice` parameters.
func IsToolProtocolUnsupportedError(err error) bool {
	if err == nil {
		return false
	}
	lower := strings.ToLower(err.Error())
	if nonProtocolStatusPattern.MatchString(lower) {
		return false
	}

	hasUnsupportedStatus := unsupportedStatusPattern.MatchString(lower)
	mentionsToolProtocol := strings.Contains(lower, "tool_choice") ||
		strings.Contains(lower, "tools") ||
		strings.Contains(lower, "function calling") ||
		strings.Contains(lower, "tool calling") ||
		strings.Contains(lower, "functions") ||
		strings.Contains(lower, "functiondeclarations") ||
		strings.Contains(lower, "toolconfig")
	mentionsRejection := strings.Contains(lower, "not support") ||
		strings.Contains(lower, "unsupported") ||
		strings.Contains(lower, "unknown field") ||
		strings.Contains(lower, "unrecognized") ||
		strings.Contains(lower, "unexpected keyword") ||
		strings.Contains(lower, "invalid_request_error") ||
		strings.Contains(lower, "does not support") ||
		strings.Contains(lower, "not implemented")

	return (hasUnsupportedStatus && mentionsToolProtocol) || (mentionsToolProtocol && mentionsRejection)
}

// BuildReactPromptMessages converts a tool-enabled conversation into a plain-text
// ReAct JSON prompt for models/endpoints that do not support native tool calling.
func BuildReactPromptMessages(messages []Message, tools []ToolDefinition, toolChoice any) []Message {
	toolSpecs := make([]map[string]any, 0, len(tools))
	for _, t := range tools {
		toolSpecs = append(toolSpecs, map[string]any{
			"name":        t.Name,
			"description": t.Description,
			"parameters":  t.Parameters,
		})
	}
	specsBytes, _ := json.MarshalIndent(toolSpecs, "", "  ")

	choiceDirective := "Call a tool only when external data or actions are needed; otherwise return a final answer."
	switch tc := toolChoice.(type) {
	case string:
		if tc == "required" {
			choiceDirective = "You MUST call at least one tool before giving a final answer."
		}
	case map[string]any:
		if tcType, _ := tc["type"].(string); tcType == "function" {
			if name, _ := tc["name"].(string); strings.TrimSpace(name) != "" {
				choiceDirective = fmt.Sprintf(`You MUST call the tool "%s" next.`, strings.TrimSpace(name))
			}
		}
	}

	reactSystemDirective := strings.Join([]string{
		"You have access to the following tools via a strict JSON ReAct protocol:",
		string(specsBytes),
		choiceDirective,
		"Respond ONLY with a single valid JSON object matching one of these exact schemas:",
		`1) To invoke a tool: {"type":"tool_call","tool":"<tool_name>","arguments":{...}}`,
		`2) To invoke multiple tools: {"type":"tool_calls","tool_calls":[{"name":"<tool_name>","arguments":{...}}]}`,
		`3) To return the final answer: {"type":"final","reply":"<your final response>"}`,
	}, "\n\n")

	converted := make([]Message, 0, len(messages)+1)
	injectedSystem := false

	for _, msg := range messages {
		if msg.Role == "system" {
			if !injectedSystem {
				converted = append(converted, Message{
					Role:    "system",
					Content: msg.Content + "\n\n" + reactSystemDirective,
				})
				injectedSystem = true
			} else {
				converted = append(converted, Message{Role: "system", Content: msg.Content})
			}
			continue
		}

		if msg.Role == "assistant" && len(msg.ToolCalls) > 0 {
			var payload map[string]any
			if len(msg.ToolCalls) == 1 {
				payload = map[string]any{
					"type":      "tool_call",
					"tool":      msg.ToolCalls[0].Name,
					"arguments": msg.ToolCalls[0].Arguments,
				}
			} else {
				calls := make([]map[string]any, 0, len(msg.ToolCalls))
				for _, tc := range msg.ToolCalls {
					calls = append(calls, map[string]any{
						"name":      tc.Name,
						"arguments": tc.Arguments,
					})
				}
				payload = map[string]any{
					"type":       "tool_calls",
					"tool_calls": calls,
				}
			}
			b, _ := json.Marshal(payload)
			converted = append(converted, Message{
				Role:    "assistant",
				Content: string(b),
			})
			continue
		}

		if msg.Role == "tool" {
			label := msg.ToolName
			if label == "" {
				label = msg.ToolCallID
			}
			if label == "" {
				label = "tool"
			}
			converted = append(converted, Message{
				Role:    "user",
				Content: fmt.Sprintf("[Tool Result: %s] %s", label, msg.Content),
			})
			continue
		}

		role := "user"
		if msg.Role == "assistant" {
			role = "assistant"
		}
		var imgURLs []string
		if len(msg.ImageDataURLs) > 0 {
			imgURLs = append([]string(nil), msg.ImageDataURLs...)
		}
		converted = append(converted, Message{
			Role:          role,
			Content:       msg.Content,
			ImageDataURL:  msg.ImageDataURL,
			ImageDataURLs: imgURLs,
		})
	}

	if !injectedSystem {
		converted = append([]Message{{Role: "system", Content: reactSystemDirective}}, converted...)
	}
	return converted
}

func makeReactToolCallID(index int) string {
	return fmt.Sprintf("react_tc_%d_%s", index, RandomHex(4))
}

// ParseReactResponse parses a ReAct JSON response into unified Reply / ToolCalls / FinishReason.
// Falls back gracefully to plain text reply when the output is not a structured tool action.
func ParseReactResponse(rawText string) ReactParseResult {
	trimmed := strings.TrimSpace(rawText)
	parsed := ExtractJSONObject(trimmed)
	if parsed == nil {
		return ReactParseResult{
			Reply:        trimmed,
			FinishReason: "stop",
		}
	}

	actionType := ""
	if v, ok := parsed["type"].(string); ok {
		actionType = strings.ToLower(strings.TrimSpace(v))
	} else if v, ok := parsed["action"].(string); ok {
		actionType = strings.ToLower(strings.TrimSpace(v))
	}

	// Case 1: Multiple tool calls
	if rawList, ok := parsed["tool_calls"].([]any); ok && len(rawList) > 0 && (actionType == "tool_calls" || actionType == "") {
		toolCalls := make([]ToolCall, 0, len(rawList))
		for i, item := range rawList {
			obj, ok := item.(map[string]any)
			if !ok {
				continue
			}
			name := ""
			if s, ok := obj["name"].(string); ok {
				name = strings.TrimSpace(s)
			} else if s, ok := obj["tool"].(string); ok {
				name = strings.TrimSpace(s)
			}
			if name == "" {
				continue
			}
			rawArg := obj["arguments"]
			if rawArg == nil {
				rawArg = obj["input"]
			}
			args, rawStr := parseToolCallArgs(rawArg)
			id := makeReactToolCallID(i)
			if s, ok := obj["id"].(string); ok && strings.TrimSpace(s) != "" {
				id = strings.TrimSpace(s)
			}
			toolCalls = append(toolCalls, ToolCall{
				ID:           id,
				Name:         name,
				Arguments:    args,
				RawArguments: rawStr,
			})
		}
		if len(toolCalls) > 0 {
			thought, _ := parsed["thought"].(string)
			return ReactParseResult{
				Reply:        strings.TrimSpace(thought),
				ToolCalls:    toolCalls,
				FinishReason: "tool_calls",
			}
		}
	}

	// Case 2: Single tool call
	singleToolName := ""
	if s, ok := parsed["tool"].(string); ok {
		singleToolName = strings.TrimSpace(s)
	} else if s, ok := parsed["name"].(string); ok && actionType == "tool_call" {
		singleToolName = strings.TrimSpace(s)
	}
	if singleToolName != "" && (actionType == "tool_call" || actionType == "" || actionType == "call") {
		rawArg := parsed["arguments"]
		if rawArg == nil {
			rawArg = parsed["input"]
		}
		args, rawStr := parseToolCallArgs(rawArg)
		id := makeReactToolCallID(0)
		if s, ok := parsed["id"].(string); ok && strings.TrimSpace(s) != "" {
			id = strings.TrimSpace(s)
		}
		thought, _ := parsed["thought"].(string)
		return ReactParseResult{
			Reply: strings.TrimSpace(thought),
			ToolCalls: []ToolCall{
				{
					ID:           id,
					Name:         singleToolName,
					Arguments:    args,
					RawArguments: rawStr,
				},
			},
			FinishReason: "tool_calls",
		}
	}

	// Case 3: Explicit final answer
	for _, key := range []string{"reply", "final_answer", "answer"} {
		if s, ok := parsed[key].(string); ok && strings.TrimSpace(s) != "" {
			return ReactParseResult{
				Reply:        strings.TrimSpace(s),
				FinishReason: "stop",
			}
		}
	}

	return ReactParseResult{
		Reply:        trimmed,
		FinishReason: "stop",
	}
}

var (
	ctxClassIDPattern   = regexp.MustCompile(`当前班级:[^\n]*?\(([^()\s]+)\)`)
	ctxStudentIDPattern = regexp.MustCompile(`当前关联学生:[^\n]*?\(([^()\s]+)\)`)
)

func extractContextIDs(messages []Message, agentCtx *AgentContextPayload) (classID, studentID string) {
	if agentCtx != nil {
		classID = strings.TrimSpace(agentCtx.ClassID)
		studentID = strings.TrimSpace(agentCtx.StudentID)
		if studentID == "" {
			for _, ent := range agentCtx.Entities {
				if strings.EqualFold(strings.TrimSpace(ent.Type), "student") && strings.TrimSpace(ent.ID) != "" {
					studentID = strings.TrimSpace(ent.ID)
					break
				}
			}
		}
	}
	if classID != "" && studentID != "" {
		return classID, studentID
	}
	for _, m := range messages {
		if m.Role != "system" {
			continue
		}
		if classID == "" {
			if match := ctxClassIDPattern.FindStringSubmatch(m.Content); len(match) >= 2 {
				classID = strings.TrimSpace(match[1])
			}
		}
		if studentID == "" {
			if match := ctxStudentIDPattern.FindStringSubmatch(m.Content); len(match) >= 2 {
				studentID = strings.TrimSpace(match[1])
			}
		}
	}
	return classID, studentID
}

type parentIntentKeyword struct {
	term   string
	weight int
}

type parentIntentRoute struct {
	toolName string
	keywords []parentIntentKeyword
}

// parentIntentRoutes maps high-frequency parent colloquial prompts and official quick prompts
// to parent-scoped tools. Read-only tools are ordered ahead of write tools so ties never favor
// a write action; write tools (e.g. send_home_school_message) still strictly go through HITL
// confirmation in the agent registry/runner.
var parentIntentRoutes = []parentIntentRoute{
	{
		toolName: "get_child_companion_overview",
		keywords: []parentIntentKeyword{
			{term: "动态", weight: 2},
			{term: "开场白", weight: 2},
			{term: "错题", weight: 2},
			{term: "复盘", weight: 2},
			{term: "焦虑", weight: 2},
			{term: "测验", weight: 2},
			{term: "周报", weight: 2},
			{term: "伴学", weight: 2},
			{term: "薄弱", weight: 2},
			{term: "概览", weight: 2},
			{term: "学情", weight: 2},
			{term: "作业", weight: 2},
			{term: "考勤", weight: 2},
			{term: "卡点", weight: 2},
			{term: "学习", weight: 1},
			{term: "话题", weight: 1},
			{term: "复习", weight: 1},
			{term: "成绩", weight: 1},
			{term: "状态", weight: 1},
			{term: "近期", weight: 1},
			{term: "本周", weight: 1},
			{term: "今晚", weight: 1},
		},
	},
	{
		toolName: "get_child_behavior_praise",
		keywords: []parentIntentKeyword{
			{term: "表扬", weight: 2},
			{term: "闪光点", weight: 2},
			{term: "小红花", weight: 2},
			{term: "夸奖", weight: 2},
			{term: "奖励", weight: 2},
			{term: "积分", weight: 2},
			{term: "课堂表现", weight: 2},
			{term: "亮点", weight: 2},
			{term: "待改进", weight: 2},
			{term: "鼓励", weight: 1},
			{term: "正向", weight: 1},
			{term: "点赞", weight: 1},
			{term: "课堂", weight: 1},
		},
	},
	{
		toolName: "send_home_school_message",
		keywords: []parentIntentKeyword{
			{term: "起草", weight: 2},
			{term: "留言", weight: 2},
			{term: "私信", weight: 2},
			{term: "沟通", weight: 2},
			{term: "发消息", weight: 2},
			{term: "发信", weight: 2},
			{term: "联系老师", weight: 2},
			{term: "联系班主任", weight: 2},
			{term: "老师", weight: 1},
			{term: "班主任", weight: 1},
			{term: "任课", weight: 1},
		},
	},
}

func findToolByName(tools []ToolDefinition, name string) *ToolDefinition {
	for i := range tools {
		if tools[i].Name == name {
			return &tools[i]
		}
	}
	return nil
}

func isParentRole(agentCtx *AgentContextPayload) bool {
	return agentCtx != nil && strings.EqualFold(strings.TrimSpace(agentCtx.Role), "parent")
}

func matchParentIntentRoute(lowerPrompt string, tools []ToolDefinition) (*ToolDefinition, int) {
	if lowerPrompt == "" || len(tools) == 0 {
		return nil, 0
	}
	var bestTool *ToolDefinition
	bestScore := 0
	for _, route := range parentIntentRoutes {
		candidate := findToolByName(tools, route.toolName)
		if candidate == nil {
			continue
		}
		score := 0
		for _, kw := range route.keywords {
			if strings.Contains(lowerPrompt, kw.term) {
				score += kw.weight
			}
		}
		if score > bestScore {
			bestScore = score
			bestTool = candidate
		}
	}
	return bestTool, bestScore
}

// BuildMockReactPlanWithContext provides a deterministic ReAct planner for MockAIProvider so local dev
// and integration tests exercise the exact same tool-calling contract without external API keys,
// using structured AgentContextPayload to populate required and conditionally required parameters such as classId and studentId.
func BuildMockReactPlanWithContext(
	messages []Message,
	tools []ToolDefinition,
	toolChoice any,
	locale string,
	agentCtx *AgentContextPayload,
) ReactParseResult {
	var toolMsgs []Message
	for _, m := range messages {
		if m.Role == "tool" {
			toolMsgs = append(toolMsgs, m)
		}
	}

	if len(toolMsgs) > 0 {
		summaries := make([]string, 0, len(toolMsgs))
		for _, m := range toolMsgs {
			label := m.ToolName
			if label == "" {
				label = m.ToolCallID
			}
			if label == "" {
				label = "tool"
			}
			snippet := strings.TrimSpace(m.Content)
			if runes := []rune(snippet); len(runes) > 220 {
				snippet = string(runes[:220]) + "…"
			}
			summaries = append(summaries, fmt.Sprintf("- %s: %s", label, snippet))
		}
		var reply string
		if locale == "en" {
			reply = "Here is the summary based on the latest workspace data:\n" + strings.Join(summaries, "\n")
		} else {
			reply = "已根据最新工作台数据为您整理如下结果：\n" + strings.Join(summaries, "\n")
		}
		return ReactParseResult{
			Reply:        reply,
			FinishReason: "stop",
		}
	}

	lastUserPrompt := ""
	for i := len(messages) - 1; i >= 0; i-- {
		if messages[i].Role == "user" {
			lastUserPrompt = strings.TrimSpace(messages[i].Content)
			break
		}
	}

	ctxClassID, ctxStudentID := extractContextIDs(messages, agentCtx)

	var selectedTool *ToolDefinition
	if tcMap, ok := toolChoice.(map[string]any); ok {
		if tcType, _ := tcMap["type"].(string); tcType == "function" {
			if targetName, _ := tcMap["name"].(string); targetName != "" {
				for i := range tools {
					if tools[i].Name == targetName {
						selectedTool = &tools[i]
						break
					}
				}
			}
		}
	}

	if selectedTool == nil && len(tools) > 0 {
		lowerPrompt := strings.ToLower(lastUserPrompt)
		for i := range tools {
			nameLower := strings.ToLower(tools[i].Name)
			if strings.Contains(lowerPrompt, nameLower) {
				selectedTool = &tools[i]
				break
			}
		}
		if selectedTool == nil {
			for i := range tools {
				tokens := strings.FieldsFunc(strings.ToLower(tools[i].Name), func(r rune) bool {
					return r == '_' || r == '-'
				})
				matched := false
				for _, tok := range tokens {
					if len(tok) >= 3 && strings.Contains(lowerPrompt, tok) {
						matched = true
						break
					}
				}
				if matched {
					selectedTool = &tools[i]
					break
				}
			}
		}
		if selectedTool == nil {
			// Match explicit description keywords (e.g. CJK bigrams) only when clearly intended,
			// never blindly falling back to &tools[0].
			bestScore := 0
			for i := range tools {
				score := scoreDescriptionMatch(lowerPrompt, strings.ToLower(tools[i].Description))
				if score > bestScore {
					bestScore = score
					selectedTool = &tools[i]
				}
			}
			if bestScore < 2 {
				selectedTool = nil
				bestScore = 0
			}

			// For parent role, apply colloquial & official quick-prompt routing, and fall back
			// to read-only get_child_companion_overview when a bound child context is present.
			if isParentRole(agentCtx) && lowerPrompt != "" {
				parentTool, parentScore := matchParentIntentRoute(lowerPrompt, tools)
				if parentTool != nil && (selectedTool == nil || parentScore > bestScore) {
					selectedTool = parentTool
				}
				if selectedTool == nil && ctxStudentID != "" {
					selectedTool = findToolByName(tools, "get_child_companion_overview")
				}
			}
		}
	}

	if selectedTool == nil {
		reply := "当前处于本地演示模式，未匹配到明确的工具调用意图，已跳过工具执行。请更具体地说明需要查询或执行的操作，或配置真实模型提供商。"
		if locale == "en" {
			reply = "Running in local demo mode: no clear tool intent was matched, so no tool was executed. Please specify the action you need or configure a live model provider."
		}
		return ReactParseResult{
			Reply:        reply,
			FinishReason: "stop",
		}
	}

	args := map[string]any{}
	requiredSet := make(map[string]bool, len(selectedTool.Parameters.Required))
	for _, r := range selectedTool.Parameters.Required {
		requiredSet[r] = true
	}

	// Preferentially populate context-backed parameters even when conditionally required (e.g. classId, studentId).
	if ctxClassID != "" {
		if _, ok := selectedTool.Parameters.Properties["classId"]; ok {
			args["classId"] = ctxClassID
		}
	}
	if ctxStudentID != "" {
		if _, ok := selectedTool.Parameters.Properties["studentId"]; ok {
			args["studentId"] = ctxStudentID
		}
	}

	for key, schema := range selectedTool.Parameters.Properties {
		if !requiredSet[key] {
			continue
		}
		if _, alreadyFilled := args[key]; alreadyFilled {
			continue
		}
		propType, _ := schema["type"].(string)
		if enumVals, ok := schema["enum"].([]any); ok && len(enumVals) > 0 {
			args[key] = enumVals[0]
			continue
		}
		switch propType {
		case "number", "integer":
			args[key] = 1
		case "boolean":
			args[key] = true
		case "array":
			args[key] = []any{}
		case "object":
			args[key] = map[string]any{}
		default:
			if lastUserPrompt != "" {
				args[key] = lastUserPrompt
			} else {
				args[key] = key
			}
		}
	}

	return ReactParseResult{
		ToolCalls: []ToolCall{
			{
				ID:        makeReactToolCallID(0),
				Name:      selectedTool.Name,
				Arguments: args,
			},
		},
		FinishReason: "tool_calls",
	}
}

// scoreDescriptionMatch counts distinct non-trivial keywords (CJK bigrams or >=4-char ASCII words)
// from a tool description that appear in the user prompt.
func scoreDescriptionMatch(lowerPrompt, lowerDesc string) int {
	if lowerPrompt == "" || lowerDesc == "" {
		return 0
	}
	matched := make(map[string]struct{})
	// ASCII word matching
	for _, tok := range strings.FieldsFunc(lowerDesc, func(r rune) bool {
		return !(r >= 'a' && r <= 'z' || r >= '0' && r <= '9')
	}) {
		if len(tok) >= 4 && strings.Contains(lowerPrompt, tok) {
			matched[tok] = struct{}{}
		}
	}
	// CJK bigram matching
	runes := []rune(lowerDesc)
	isCJK := func(r rune) bool {
		return r >= 0x4E00 && r <= 0x9FFF
	}
	for i := 0; i+1 < len(runes); i++ {
		if isCJK(runes[i]) && isCJK(runes[i+1]) {
			bigram := string(runes[i : i+2])
			if strings.Contains(lowerPrompt, bigram) {
				matched[bigram] = struct{}{}
			}
		}
	}
	return len(matched)
}

