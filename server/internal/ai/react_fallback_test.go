package ai

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
)

func TestParseReactResponse_Variants(t *testing.T) {
	// Single tool call inside markdown fence
	res1 := ParseReactResponse("```json\n{\"type\":\"tool_call\",\"thought\":\"先查课表\",\"tool\":\"get_timetable\",\"arguments\":{\"dayOfWeek\":\"Mon\"}}\n```")
	if res1.FinishReason != "tool_calls" || len(res1.ToolCalls) != 1 {
		t.Fatalf("expected single tool call, got %+v", res1)
	}
	if res1.ToolCalls[0].Name != "get_timetable" || res1.ToolCalls[0].Arguments["dayOfWeek"] != "Mon" {
		t.Fatalf("unexpected tool call parsed: %+v", res1.ToolCalls[0])
	}
	if res1.Reply != "先查课表" {
		t.Fatalf("expected thought reply, got %q", res1.Reply)
	}

	// Multiple tool calls
	res2 := ParseReactResponse(`{"type":"tool_calls","tool_calls":[{"name":"get_timetable","arguments":{"dayOfWeek":"Tue"}},{"tool":"list_due_mistakes","input":{"limit":5}}]}`)
	if res2.FinishReason != "tool_calls" || len(res2.ToolCalls) != 2 {
		t.Fatalf("expected 2 tool calls, got %+v", res2)
	}
	if res2.ToolCalls[1].Name != "list_due_mistakes" {
		t.Fatalf("unexpected second tool call: %+v", res2.ToolCalls[1])
	}

	// Final answer
	res3 := ParseReactResponse(`{"type":"final","reply":"今天共有 3 节数学课。"}`)
	if res3.FinishReason != "stop" || len(res3.ToolCalls) != 0 || res3.Reply != "今天共有 3 节数学课。" {
		t.Fatalf("unexpected final answer: %+v", res3)
	}

	// Plain text fallback
	res4 := ParseReactResponse("直接输出自然语言回复。")
	if res4.FinishReason != "stop" || res4.Reply != "直接输出自然语言回复。" {
		t.Fatalf("unexpected plain text fallback: %+v", res4)
	}
}

func TestIsToolProtocolUnsupportedError(t *testing.T) {
	if !IsToolProtocolUnsupportedError(errors.New("custom upstream returned (400): unknown field 'tools'")) {
		t.Fatalf("expected 400 unknown field tools to be detected as unsupported")
	}
	if !IsToolProtocolUnsupportedError(errors.New("model does not support function calling")) {
		t.Fatalf("expected function calling rejection to be detected")
	}
	if IsToolProtocolUnsupportedError(errors.New("upstream returned (401): invalid api key")) {
		t.Fatalf("auth error must not be treated as tool protocol unsupported")
	}
}

func TestChatWithTools_MockDeterministicReActLoop(t *testing.T) {
	reg := NewRegistry(config.AIConfig{DefaultProvider: "mock"}, nil)
	tools := []ToolDefinition{
		{
			Name:        "get_timetable",
			Description: "查询课表",
			Parameters: ToolParameterSchema{
				Type: "object",
				Properties: map[string]map[string]any{
					"dayOfWeek": {"type": "string"},
				},
			},
		},
	}

	var called int
	resp, err := reg.ChatWithToolsStream(context.Background(), ChatRequest{
		Provider: ProviderMock,
		Locale:   "zh-CN",
		Messages: []Message{{Role: "user", Content: "帮我调用 get_timetable 查询今天课表"}},
		Tools:    tools,
	}, func(_ context.Context, tc ToolCall, _ int, _ string) (ToolExecutionOutcome, error) {
		called++
		if tc.Name != "get_timetable" {
			t.Errorf("expected get_timetable, got %s", tc.Name)
		}
		return ToolExecutionOutcome{Output: `{"slots":["周一 08:00 数学"]}`}, nil
	}, nil)
	if err != nil {
		t.Fatalf("ChatWithToolsStream mock failed: %v", err)
	}
	if called != 1 {
		t.Fatalf("expected 1 tool execution, got %d", called)
	}
	if resp.FinishReason != "stop" {
		t.Fatalf("expected finishReason=stop, got %s", resp.FinishReason)
	}
	if len(resp.ToolTrace) != 1 || !resp.ToolTrace[0].UsedReactFallback {
		t.Fatalf("expected 1 tool trace step with UsedReactFallback=true, got %+v", resp.ToolTrace)
	}
	if !strings.Contains(resp.Reply, "get_timetable") {
		t.Fatalf("expected summary reply to mention tool result, got %q", resp.Reply)
	}
}

func TestChatWithTools_AutomaticReActFallbackOnUnsupportedUpstream(t *testing.T) {
	var reactCalls atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body map[string]any
		_ = json.NewDecoder(r.Body).Decode(&body)
		// Simulate an OpenAI-compatible model that rejects native `tools` parameter
		if _, hasTools := body["tools"]; hasTools {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusBadRequest)
			_ = json.NewEncoder(w).Encode(map[string]any{
				"error": map[string]any{
					"type":    "invalid_request_error",
					"message": "This model does not support tools / function calling.",
				},
			})
			return
		}

		n := reactCalls.Add(1)
		w.Header().Set("Content-Type", "application/json")
		replyContent := `{"type":"final","reply":"已通过 ReAct 降级查到：周一上午第一节是八年级数学。"}`
		if n == 1 {
			replyContent = `{"type":"tool_call","tool":"get_timetable","arguments":{"dayOfWeek":"Mon"}}`
		}
		_ = json.NewEncoder(w).Encode(map[string]any{
			"model": "legacy-chat-7b",
			"choices": []map[string]any{
				{
					"message":       map[string]any{"role": "assistant", "content": replyContent},
					"finish_reason": "stop",
				},
			},
			"usage": map[string]any{"prompt_tokens": 20, "completion_tokens": 15, "total_tokens": 35},
		})
	}))
	defer upstream.Close()

	reg := NewRegistry(config.AIConfig{DefaultProvider: "mock"}, upstream.Client())
	tools := []ToolDefinition{
		{
			Name:        "get_timetable",
			Description: "查询课表",
			Parameters: ToolParameterSchema{
				Type:       "object",
				Properties: map[string]map[string]any{"dayOfWeek": {"type": "string"}},
			},
		},
	}

	resp, err := reg.ChatWithToolsStream(context.Background(), ChatRequest{
		Provider:      ProviderCustom,
		APIKey:        "sk-react-test",
		BaseURL:       upstream.URL,
		Model:         "legacy-chat-7b",
		AllowFallback: new(false),
		Locale:        "zh-CN",
		Messages:      []Message{{Role: "user", Content: "查一下周一的课表"}},
		Tools:         tools,
	}, func(_ context.Context, tc ToolCall, _ int, _ string) (ToolExecutionOutcome, error) {
		if tc.Name != "get_timetable" || tc.Arguments["dayOfWeek"] != "Mon" {
			t.Errorf("unexpected tool call: %+v", tc)
		}
		return ToolExecutionOutcome{Output: "周一 08:00 八年级数学"}, nil
	}, nil)
	if err != nil {
		t.Fatalf("ChatWithToolsStream ReAct fallback failed: %v", err)
	}
	if resp.Provider != ProviderCustom {
		t.Fatalf("expected provider=custom (via ReAct fallback), got %s", resp.Provider)
	}
	if len(resp.ToolTrace) != 1 || !resp.ToolTrace[0].UsedReactFallback {
		t.Fatalf("expected tool trace with UsedReactFallback=true, got %+v", resp.ToolTrace)
	}
	if !strings.Contains(resp.Reply, "八年级数学") {
		t.Fatalf("unexpected final reply: %q", resp.Reply)
	}
	if reactCalls.Load() != 2 {
		t.Fatalf("expected 2 ReAct upstream calls (plan + summarize), got %d", reactCalls.Load())
	}
}

func TestBuildMockReactPlanWithContext_AutoFillsIDsAndNoDebugPrefix(t *testing.T) {
	tools := []ToolDefinition{
		{
			Name:        "get_class_gradebook_analytics",
			Description: "查询班级成绩分析",
			Parameters: ToolParameterSchema{
				Type:     "object",
				Required: []string{"classId"},
				Properties: map[string]map[string]any{
					"classId": {"type": "string"},
				},
			},
		},
	}

	parsed := BuildMockReactPlanWithContext(
		[]Message{{Role: "user", Content: "帮我分析一下当前班级的成绩"}},
		tools,
		nil,
		"zh-CN",
		&AgentContextPayload{
			Role:    "teacher",
			ClassID: "cls-math-8a",
		},
	)
	if parsed.FinishReason != "tool_calls" || len(parsed.ToolCalls) != 1 {
		t.Fatalf("expected tool_call plan, got %+v", parsed)
	}
	if parsed.ToolCalls[0].Arguments["classId"] != "cls-math-8a" {
		t.Fatalf("expected auto-filled classId=cls-math-8a, got %+v", parsed.ToolCalls[0].Arguments)
	}

	// After tool execution, summary must not contain debug prefix
	summary := BuildMockReactPlanWithContext(
		[]Message{
			{Role: "user", Content: "帮我分析一下当前班级的成绩"},
			{Role: "tool", ToolName: "get_class_gradebook_analytics", Content: "平均分 84.5%"},
		},
		tools,
		nil,
		"zh-CN",
		nil,
	)
	if strings.Contains(summary.Reply, "[TriEduOS Local ReAct Summary]") || strings.Contains(summary.Reply, "【TriEduOS 本地 ReAct 规划总结】") {
		t.Fatalf("summary must not contain internal debug prefix: %q", summary.Reply)
	}
}

func TestInjectK12SystemPrompt_ParentLowAnxietyCompanion(t *testing.T) {
	msgs := injectK12SystemPrompt(
		[]Message{{Role: "user", Content: "孩子数学成绩退步了怎么办"}},
		"parent",
		"zh-CN",
	)
	if len(msgs) < 2 || msgs[0].Role != "system" {
		t.Fatalf("expected system prompt injected first, got %+v", msgs)
	}
	sys := msgs[0].Content
	if !strings.Contains(sys, "low-anxiety") || !strings.Contains(sys, "10-15") || !strings.Contains(sys, "NEVER give away") {
		t.Fatalf("expected parent system prompt to include low-anxiety, 10-15 min companion guidance, and no direct answers rule, got %q", sys)
	}
}

func TestChatWithToolsStream_EmitsIncrementalDeltas(t *testing.T) {
	reg := NewRegistry(config.AIConfig{DefaultProvider: "mock"}, nil)
	var deltas []string
	resp, err := reg.ChatWithToolsStream(context.Background(), ChatRequest{
		Provider: ProviderMock,
		Locale:   "zh-CN",
		Role:     "parent",
		Messages: []Message{{Role: "user", Content: "如何陪孩子复习分数加减法？"}},
	}, nil, func(delta string, _ StreamDeltaMeta) {
		deltas = append(deltas, delta)
	})
	if err != nil {
		t.Fatalf("ChatWithToolsStream failed: %v", err)
	}
	if len(deltas) == 0 {
		t.Fatalf("expected at least one streamed delta chunk")
	}
	joined := strings.Join(deltas, "")
	if joined != resp.Reply {
		t.Fatalf("expected joined deltas (%q) to equal final reply (%q)", joined, resp.Reply)
	}
}

func TestBuildMockReactPlanWithContext_NoBlindToolsZeroFallback(t *testing.T) {
	tools := []ToolDefinition{
		{
			Name:        "create_announcement",
			Description: "发布全校或班级公告通知",
			Parameters: ToolParameterSchema{
				Type:     "object",
				Required: []string{"title"},
				Properties: map[string]map[string]any{
					"title": {"type": "string"},
				},
			},
		},
	}

	parsed := BuildMockReactPlanWithContext(
		[]Message{{Role: "user", Content: "你好，今天天气真不错"}},
		tools,
		nil,
		"zh-CN",
		nil,
	)
	if len(parsed.ToolCalls) != 0 {
		t.Fatalf("expected zero tool calls for unmatched prompt, got %+v", parsed.ToolCalls)
	}
	if parsed.FinishReason != "stop" || strings.TrimSpace(parsed.Reply) == "" {
		t.Fatalf("expected plain-text stop reply for unmatched prompt, got %+v", parsed)
	}
}

func buildParentDemoToolsFixture() []ToolDefinition {
	return []ToolDefinition{
		{
			Name:        "get_timetable",
			Description: "查询班级、学校或学生个人课表，支持按星期、班级、教室及日期范围筛选（传入 fromDate/toDate 时自动合并单日调代课记录）。仅返回当前登录用户有权限访问的课表数据。",
			Parameters: ToolParameterSchema{
				Type: "object",
				Properties: map[string]map[string]any{
					"studentId": {"type": "string"},
				},
			},
		},
		{
			Name:        "get_child_timetable_overrides",
			Description: "家长查询已绑定子女所在班级在指定日期区间内的单日临时调课、代课或停课覆盖记录。",
			Parameters: ToolParameterSchema{
				Type: "object",
				Properties: map[string]map[string]any{
					"studentId": {"type": "string"},
				},
			},
		},
		{
			Name:        "acknowledge_parent_announcement",
			Description: "经家长确认后提交指定学校或班级公告的正式已读回执，并返回回执确认时间。支持显式传入 studentId 或由当前家长会话上下文自动补齐已绑定子女 ID。",
			Parameters: ToolParameterSchema{
				Type:     "object",
				Required: []string{"announcementId"},
				Properties: map[string]map[string]any{
					"announcementId": {"type": "string"},
					"studentId":      {"type": "string"},
				},
			},
		},
		{
			Name:        "get_child_companion_overview",
			Description: "家长查询已绑定子女的实时全量伴学概览，包含今日课表、待完成/已打回作业、薄弱知识点与错题统计、近7天AI导师辅导卡点与安全预警、考勤与成长周报。",
			Parameters: ToolParameterSchema{
				Type: "object",
				Properties: map[string]map[string]any{
					"studentId":            {"type": "string"},
					"includeWeeklyReports": {"type": "boolean"},
				},
			},
		},
		{
			Name:        "get_child_behavior_praise",
			Description: "家长查询已绑定子女近期课堂表扬与待改进记录，仅返回子女个人积分与明细，不暴露班级排名或其他学生数据。",
			Parameters: ToolParameterSchema{
				Type: "object",
				Properties: map[string]map[string]any{
					"studentId": {"type": "string"},
					"limit":     {"type": "integer"},
				},
			},
		},
		{
			Name:        "send_home_school_message",
			Description: "家长向子女任课教师发送家校私信，或教师向本班学生家长发送家校私信。",
			Parameters: ToolParameterSchema{
				Type:     "object",
				Required: []string{"studentId", "body"},
				Properties: map[string]map[string]any{
					"studentId": {"type": "string"},
					"teacherId": {"type": "string"},
					"classId":   {"type": "string"},
					"subject":   {"type": "string"},
					"body":      {"type": "string"},
				},
			},
		},
		{
			Name:        "query_student_knowledge_graph",
			Description: "查询学生 BKT 知识图谱掌握度，并可按知识点或难度检索配套 OER 开放练习题。",
			Parameters: ToolParameterSchema{
				Type: "object",
				Properties: map[string]map[string]any{
					"studentId": {"type": "string"},
				},
			},
		},
		{
			Name:        "create_parent_leave_request",
			Description: "家长为已绑定子女发起病假或事假申请，自动通知班主任审批。",
			Parameters: ToolParameterSchema{
				Type:     "object",
				Required: []string{"studentId", "leaveType", "startDate", "endDate", "reason"},
				Properties: map[string]map[string]any{
					"studentId": {"type": "string"},
					"leaveType": {"type": "string", "enum": []any{"sick", "personal"}},
					"startDate": {"type": "string"},
					"endDate":   {"type": "string"},
					"reason":    {"type": "string"},
				},
			},
		},
	}
}

func TestBuildMockReactPlanWithContext_ParentQuickPromptsAndFallback(t *testing.T) {
	tools := buildParentDemoToolsFixture()
	boundParentCtx := &AgentContextPayload{
		Role:      "parent",
		ActiveTab: "overview",
		StudentID: "stu-child-01",
		ClassID:   "cls-mid-8a",
	}
	entityBoundParentCtx := &AgentContextPayload{
		Role:      "parent",
		ActiveTab: "overview",
		Entities: []AgentFocusedEntity{
			{Type: "student", ID: "stu-child-02", Label: "林小川"},
		},
	}
	unboundParentCtx := &AgentContextPayload{
		Role:      "parent",
		ActiveTab: "overview",
	}
	teacherCtx := &AgentContextPayload{
		Role:      "teacher",
		ActiveTab: "overview",
		StudentID: "stu-child-01",
	}

	cases := []struct {
		name              string
		prompt            string
		agentCtx          *AgentContextPayload
		expectToolName    string
		expectStudentID   string
		expectUnmatched   bool
	}{
		{
			name:            "新版总览官方快捷词1-温暖鼓励解读学习亮点",
			prompt:          "用温暖鼓励的口吻解读孩子本周的学习亮点",
			agentCtx:        boundParentCtx,
			expectToolName:  "get_child_behavior_praise",
			expectStudentID: "stu-child-01",
		},
		{
			name:            "新版总览官方快捷词2-今晚轻松学习话题",
			prompt:          "今晚在家可以和孩子聊哪两个轻松的学习话题？",
			agentCtx:        boundParentCtx,
			expectToolName:  "get_child_companion_overview",
			expectStudentID: "stu-child-01",
		},
		{
			name:            "新版总览官方快捷词3-起草给班主任的礼貌请假留言",
			prompt:          "帮我起草一条给班主任的礼貌请假留言",
			agentCtx:        boundParentCtx,
			expectToolName:  "send_home_school_message",
			expectStudentID: "stu-child-01",
		},
		{
			name:            "周报官方快捷词1-周末错题复盘",
			prompt:          "如何安排初中生周末 30 分钟高效错题复盘？",
			agentCtx:        boundParentCtx,
			expectToolName:  "get_child_companion_overview",
			expectStudentID: "stu-child-01",
		},
		{
			name:            "周报官方快捷词2-期中测验前缓解考前焦虑",
			prompt:          "期中测验前如何帮助孩子缓解考前焦虑？",
			agentCtx:        boundParentCtx,
			expectToolName:  "get_child_companion_overview",
			expectStudentID: "stu-child-01",
		},
		{
			name:            "总览时间轴快捷词-近期动态与晚间鼓励开场白",
			prompt:          "帮我解读孩子近期动态，并给 2 句温和不施压的晚间鼓励开场白",
			agentCtx:        boundParentCtx,
			expectToolName:  "get_child_companion_overview",
			expectStudentID: "stu-child-01",
		},
		{
			name:            "总览时间轴快捷词-起草给任课老师的留言",
			prompt:          "帮我起草一条给任课老师的留言",
			agentCtx:        boundParentCtx,
			expectToolName:  "send_home_school_message",
			expectStudentID: "stu-child-01",
		},
		{
			name:            "家长口语-查询课堂表扬与小红花",
			prompt:          "看看孩子这周有哪些课堂表扬和小红花",
			agentCtx:        boundParentCtx,
			expectToolName:  "get_child_behavior_praise",
			expectStudentID: "stu-child-01",
		},
		{
			name:            "家长口语-薄弱点与周报伴学建议",
			prompt:          "孩子周报里提到的薄弱点怎么在家温和伴学？",
			agentCtx:        boundParentCtx,
			expectToolName:  "get_child_companion_overview",
			expectStudentID: "stu-child-01",
		},
		{
			name:            "家长口语-私信沟通老师",
			prompt:          "我想给老师发条私信沟通一下孩子最近的状态",
			agentCtx:        boundParentCtx,
			expectToolName:  "send_home_school_message",
			expectStudentID: "stu-child-01",
		},
		{
			name:            "家长自然口语无关键词-存在已绑定子女上下文默认走只读伴学概览兜底",
			prompt:          "晚上孩子不太想说话，我该怎么开启亲子对话？",
			agentCtx:        boundParentCtx,
			expectToolName:  "get_child_companion_overview",
			expectStudentID: "stu-child-01",
		},
		{
			name:            "家长自然口语无关键词-通过Entities携带子女ID也走只读伴学概览兜底",
			prompt:          "今天在学校过得开心吗？",
			agentCtx:        entityBoundParentCtx,
			expectToolName:  "get_child_companion_overview",
			expectStudentID: "stu-child-02",
		},
		{
			name:            "高分特定工具不被家长路由劫持-知识图谱掌握度",
			prompt:          "帮我查询孩子的知识图谱掌握度",
			agentCtx:        boundParentCtx,
			expectToolName:  "query_student_knowledge_graph",
			expectStudentID: "stu-child-01",
		},
		{
			name:            "高分特定工具不被家长路由劫持-正式病假申请",
			prompt:          "孩子发烧了，帮我发起病假申请，通知班主任审批",
			agentCtx:        boundParentCtx,
			expectToolName:  "create_parent_leave_request",
			expectStudentID: "stu-child-01",
		},
		{
			name:            "家长未绑定子女且无关键词-不盲目兜底",
			prompt:          "晚上孩子不太想说话，我该怎么开启亲子对话？",
			agentCtx:        unboundParentCtx,
			expectUnmatched: true,
		},
		{
			name:            "非家长角色不触发家长伴学兜底",
			prompt:          "晚上孩子不太想说话，我该怎么开启亲子对话？",
			agentCtx:        teacherCtx,
			expectUnmatched: true,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			parsed := BuildMockReactPlanWithContext(
				[]Message{{Role: "user", Content: tc.prompt}},
				tools,
				nil,
				"zh-CN",
				tc.agentCtx,
			)
			if tc.expectUnmatched {
				if len(parsed.ToolCalls) != 0 || parsed.FinishReason != "stop" {
					t.Fatalf("expected unmatched stop reply without tool calls, got %+v", parsed)
				}
				return
			}
			if parsed.FinishReason != "tool_calls" || len(parsed.ToolCalls) != 1 {
				t.Fatalf("expected single tool call %q, got %+v", tc.expectToolName, parsed)
			}
			got := parsed.ToolCalls[0]
			if got.Name != tc.expectToolName {
				t.Fatalf("expected tool %q, got %q (args=%+v)", tc.expectToolName, got.Name, got.Arguments)
			}
			if tc.expectStudentID != "" && got.Arguments["studentId"] != tc.expectStudentID {
				t.Fatalf("expected studentId=%q, got %+v", tc.expectStudentID, got.Arguments)
			}
		})
	}
}

func TestChatWithTools_ParentWriteMessageRespectsHITLBoundary(t *testing.T) {
	reg := NewRegistry(config.AIConfig{DefaultProvider: "mock"}, nil)
	tools := buildParentDemoToolsFixture()

	var executedTool string
	var callCount int
	resp, err := reg.ChatWithToolsStream(context.Background(), ChatRequest{
		Provider: ProviderMock,
		Locale:   "zh-CN",
		Role:     "parent",
		Messages: []Message{{Role: "user", Content: "帮我起草一条给班主任的礼貌请假留言"}},
		Tools:    tools,
		AgentContext: &AgentContextPayload{
			Role:      "parent",
			ActiveTab: "overview",
			StudentID: "stu-child-01",
			ClassID:   "cls-mid-8a",
		},
	}, func(_ context.Context, tc ToolCall, _ int, _ string) (ToolExecutionOutcome, error) {
		callCount++
		executedTool = tc.Name
		// Simulate HITL guardrail intercepting write tool before side effects occur.
		return ToolExecutionOutcome{
			Output:   `{"status":"awaiting_confirmation","message":"请家长确认后再发送家校私信"}`,
			StopLoop: true,
		}, nil
	}, nil)
	if err != nil {
		t.Fatalf("ChatWithToolsStream failed: %v", err)
	}
	if callCount != 1 || executedTool != "send_home_school_message" {
		t.Fatalf("expected single planned send_home_school_message call, got count=%d tool=%q", callCount, executedTool)
	}
	if resp.FinishReason != "tool_calls" {
		t.Fatalf("expected HITL StopLoop to halt with finishReason=tool_calls, got %q (reply=%q)", resp.FinishReason, resp.Reply)
	}
	if len(resp.ToolTrace) != 1 || resp.ToolTrace[0].ToolName != "send_home_school_message" {
		t.Fatalf("expected single tool trace for send_home_school_message, got %+v", resp.ToolTrace)
	}
}

