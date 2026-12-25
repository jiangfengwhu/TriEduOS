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
	resp, err := reg.ChatWithTools(context.Background(), ChatRequest{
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
	})
	if err != nil {
		t.Fatalf("ChatWithTools mock failed: %v", err)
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

	resp, err := reg.ChatWithTools(context.Background(), ChatRequest{
		Provider:      ProviderCustom,
		APIKey:        "sk-react-test",
		BaseURL:       upstream.URL,
		Model:         "legacy-chat-7b",
		AllowFallback: BoolPtr(false),
		Locale:        "zh-CN",
		Messages:      []Message{{Role: "user", Content: "查一下周一的课表"}},
		Tools:         tools,
	}, func(_ context.Context, tc ToolCall, _ int, _ string) (ToolExecutionOutcome, error) {
		if tc.Name != "get_timetable" || tc.Arguments["dayOfWeek"] != "Mon" {
			t.Errorf("unexpected tool call: %+v", tc)
		}
		return ToolExecutionOutcome{Output: "周一 08:00 八年级数学"}, nil
	})
	if err != nil {
		t.Fatalf("ChatWithTools ReAct fallback failed: %v", err)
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

