package ai

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"

	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
)

func TestRegistry_ChatWithToolsStream_ReusesSchoolConfigAcrossSteps(t *testing.T) {
	cleanup := EnableLoopbackForTest()
	defer cleanup()

	var llmStep atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer sk-school-loop-key-1234" {
			w.WriteHeader(http.StatusUnauthorized)
			_, _ = w.Write([]byte(`{"error":{"message":"unauthorized"}}`))
			return
		}
		step := llmStep.Add(1)
		w.Header().Set("Content-Type", "application/json")
		if step <= 2 {
			_ = json.NewEncoder(w).Encode(map[string]any{
				"id":    "chatcmpl-tool",
				"model": "gpt-4o-mini",
				"choices": []map[string]any{
					{
						"index": 0,
						"message": map[string]any{
							"role":    "assistant",
							"content": "",
							"tool_calls": []map[string]any{
								{
									"id":   "call_step_" + string(rune('0'+step)),
									"type": "function",
									"function": map[string]any{
										"name":      "lookup_grade",
										"arguments": `{"step":` + string(rune('0'+step)) + `}`,
									},
								},
							},
						},
						"finish_reason": "tool_calls",
					},
				},
			})
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{
			"id":    "chatcmpl-final",
			"model": "gpt-4o-mini",
			"choices": []map[string]any{
				{
					"index": 0,
					"message": map[string]any{
						"role":    "assistant",
						"content": "Final multi-step answer",
					},
					"finish_reason": "stop",
				},
			},
		})
	}))
	defer srv.Close()

	reg := NewRegistry(config.AIConfig{DefaultProvider: "openai"}, srv.Client())
	var resolverCalls atomic.Int32
	reg.SetSchoolConfigResolver(func(_ context.Context, schoolID string) (*SchoolAIConfig, error) {
		resolverCalls.Add(1)
		return &SchoolAIConfig{
			SchoolID: schoolID,
			Provider: ProviderOpenAI,
			BaseURL:  srv.URL,
			Model:    "gpt-4o-mini",
			APIKey:   "sk-school-loop-key-1234",
		}, nil
	})

	ctx := WithCallMeta(context.Background(), CallMeta{
		SchoolID: "sch_loop_1",
		UserID:   "usr_1",
		Role:     "teacher",
		Endpoint: "agent.run",
	})
	resp, err := reg.ChatWithToolsStream(ctx, ChatRequest{
		Role:     "teacher",
		Messages: []Message{{Role: "user", Content: "check grade"}},
		Tools: []ToolDefinition{
			{
				Name:        "lookup_grade",
				Description: "lookup student grade",
				Parameters:  ToolParameterSchema{Type: "object"},
			},
		},
	}, func(_ context.Context, tc ToolCall, _ int, _ string) (ToolExecutionOutcome, error) {
		return ToolExecutionOutcome{Output: `{"ok":true}`}, nil
	}, nil)
	if err != nil {
		t.Fatalf("ChatWithToolsStream failed: %v", err)
	}
	if resp.Reply != "Final multi-step answer" {
		t.Fatalf("unexpected final reply: %q", resp.Reply)
	}
	if llmStep.Load() != 3 {
		t.Fatalf("expected 3 LLM steps, got %d", llmStep.Load())
	}
	if resolverCalls.Load() != 1 {
		t.Fatalf("expected SchoolAIConfigResolver called exactly once across 3 steps, got %d", resolverCalls.Load())
	}
}

func TestRegistry_ChatWithToolsStream_ReusesNegativeSchoolConfigAcrossSteps(t *testing.T) {
	reg := NewRegistry(config.AIConfig{DefaultProvider: "openai"}, nil)
	var resolverCalls atomic.Int32
	reg.SetSchoolConfigResolver(func(_ context.Context, _ string) (*SchoolAIConfig, error) {
		resolverCalls.Add(1)
		return nil, nil
	})

	ctx := WithCallMeta(context.Background(), CallMeta{
		SchoolID: "sch_unconfigured",
		UserID:   "usr_2",
		Role:     "student",
		Endpoint: "agent.run",
	})
	_, err := reg.ChatWithToolsStream(ctx, ChatRequest{
		Role:     "student",
		Messages: []Message{{Role: "user", Content: "hello"}},
		Tools: []ToolDefinition{
			{Name: "noop_tool", Description: "noop", Parameters: ToolParameterSchema{Type: "object"}},
		},
	}, func(_ context.Context, _ ToolCall, _ int, _ string) (ToolExecutionOutcome, error) {
		return ToolExecutionOutcome{Output: `{}`}, nil
	}, nil)
	if err != nil {
		t.Fatalf("ChatWithToolsStream with fallback mock failed: %v", err)
	}
	if resolverCalls.Load() != 1 {
		t.Fatalf("expected negative school config resolved exactly once, got %d", resolverCalls.Load())
	}
}
