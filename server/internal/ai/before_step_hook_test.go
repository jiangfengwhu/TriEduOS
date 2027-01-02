package ai

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
)

func TestChatWithToolsStream_BeforeStepHookInjectsSteerBetweenSteps(t *testing.T) {
	var mu sync.Mutex
	var capturedBodies []string
	callIdx := 0

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		mu.Lock()
		callIdx++
		cur := callIdx
		capturedBodies = append(capturedBodies, string(raw))
		mu.Unlock()

		w.Header().Set("Content-Type", "application/json")
		if cur == 1 {
			_ = json.NewEncoder(w).Encode(map[string]any{
				"id":      "chatcmpl-step1",
				"object":  "chat.completion",
				"created": 1700000000,
				"model":   "test-model",
				"choices": []map[string]any{{
					"index": 0,
					"message": map[string]any{
						"role":    "assistant",
						"content": "",
						"tool_calls": []map[string]any{{
							"id":   "tc_1",
							"type": "function",
							"function": map[string]any{
								"name":      "get_class_stats",
								"arguments": `{"classId":"c1"}`,
							},
						}},
					},
					"finish_reason": "tool_calls",
				}},
			})
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{
			"id":      "chatcmpl-step2",
			"object":  "chat.completion",
			"created": 1700000001,
			"model":   "test-model",
			"choices": []map[string]any{{
				"index": 0,
				"message": map[string]any{
					"role":    "assistant",
					"content": "已按薄弱知识点分组并排除请假学生完成汇总。",
				},
				"finish_reason": "stop",
			}},
		})
	}))
	defer srv.Close()

	reg := NewRegistry(config.AIConfig{
		DefaultProvider: "openai",
		OpenAIAPIKey:    "sk-test-key",
		OpenAIBaseURL:   srv.URL,
		OpenAIModel:     "test-model",
	}, srv.Client())
	var steerInjectedSteps []int
	resp, err := reg.ChatWithToolsStream(context.Background(), ChatRequest{
		Provider:      ProviderOpenAI,
		AllowFallback: new(false),
		Locale:        "zh-CN",
		Role:          "teacher",
		Messages: []Message{{Role: "user", Content: "汇总高一(2)班作业数据"}},
		Tools: []ToolDefinition{{
			Name:        "get_class_stats",
			Description: "获取班级作业统计",
			Parameters:  ToolParameterSchema{Type: "object", Properties: map[string]map[string]any{"classId": {"type": "string"}}},
		}},
		MaxSteps: 4,
		BeforeStepHook: func(ctx context.Context, step int) []Message {
			if step == 2 {
				steerInjectedSteps = append(steerInjectedSteps, step)
				return []Message{{
					Role:    "user",
					Content: "[用户中途补充纠偏指令] 按薄弱知识点分组并排除请假学生",
				}}
			}
			return nil
		},
	}, func(ctx context.Context, call ToolCall, step int, sessionID string) (ToolExecutionOutcome, error) {
		return ToolExecutionOutcome{Output: `{"ok":true,"avg":82}`}, nil
	}, nil)

	if err != nil {
		t.Fatalf("ChatWithToolsStream failed: %v", err)
	}
	if !strings.Contains(resp.Reply, "按薄弱知识点分组") {
		t.Fatalf("unexpected reply: %q", resp.Reply)
	}
	if len(steerInjectedSteps) != 1 || steerInjectedSteps[0] != 2 {
		t.Fatalf("expected BeforeStepHook to inject at step 2, got %v", steerInjectedSteps)
	}
	mu.Lock()
	defer mu.Unlock()
	if len(capturedBodies) < 2 {
		t.Fatalf("expected at least 2 LLM calls, got %d", len(capturedBodies))
	}
	if strings.Contains(capturedBodies[0], "排除请假学生") {
		t.Fatalf("step 1 must not contain step 2 steer message")
	}
	if !strings.Contains(capturedBodies[1], "按薄弱知识点分组并排除请假学生") {
		t.Fatalf("step 2 request must contain injected steer message, got: %s", capturedBodies[1])
	}
}
