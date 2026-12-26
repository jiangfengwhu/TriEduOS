package ai

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
)

func TestGenerateLessonPlan_PreservesObjectiveExerciseFieldsAndLegacyCompat(t *testing.T) {
	t.Cleanup(EnableLoopbackForTest())

	payload := map[string]any{
		"objectives":      []string{"掌握一元二次方程的解法"},
		"keyPoints":       []string{"一元二次方程求根公式"},
		"difficultPoints": []string{"判别式应用"},
		"teachingFlow": []map[string]any{
			{
				"phase":           "新知探究",
				"durationMinutes": 15,
				"activity":        "例题讲解",
				"teacherAction":   "板书推导",
				"studentAction":   "跟随演算",
			},
		},
		"differentiatedExercises": []map[string]any{
			{
				"level":         "basic",
				"prompt":        "方程 x^2 - 9 = 0 的正数解是？",
				"hint":          "直接开平方",
				"type":          "single_choice",
				"options":       []string{"A. 2", "B. 3", "C. 9"},
				"answerKey":     "B",
				"allowMultiple": false,
			},
			{
				"level":         "standard",
				"prompt":        "下列哪些是一元二次方程的解法？",
				"type":          "multiple_choice",
				"options":       []string{"A. 配方法", "B. 公式法", "C. 消元法"},
				"answerKey":     "A,B",
				"allowMultiple": true,
			},
			{
				"level":  "challenge",
				"prompt": "历史兼容主观题：结合实际情境列出方程并求解。",
				"hint":   "设未知数",
			},
		},
		"notes": "课堂注意分层辅导",
	}
	contentBytes, _ := json.Marshal(payload)

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"id":    "chatcmpl_test",
			"model": "test-model",
			"choices": []map[string]any{
				{
					"index": 0,
					"message": map[string]any{
						"role":    "assistant",
						"content": string(contentBytes),
					},
					"finish_reason": "stop",
				},
			},
		})
	}))
	defer srv.Close()

	reg := NewRegistry(config.AIConfig{}, srv.Client())
	res, err := GenerateStructuredLessonPlan(context.Background(), reg, GenerateLessonPlanInput{
		RequestProviderConfig: RequestProviderConfig{
			Provider: string(ProviderOpenAI),
			Model:    "test-model",
			APIKey:   "sk-test-key",
			BaseURL:  srv.URL,
		},
		Subject:    "数学",
		Topic:      "一元二次方程",
		GradeLevel: 9,
	})
	if err != nil {
		t.Fatalf("GenerateStructuredLessonPlan returned unexpected error: %v", err)
	}

	if res.UsedFallback {
		t.Fatalf("expected live mock response without fallback, got degradeReason=%q", res.DegradeReason)
	}
	exs := res.Draft.DifferentiatedExercises
	if len(exs) != 3 {
		t.Fatalf("expected 3 exercises, got %d", len(exs))
	}

	// 1. Single choice objective exercise
	if exs[0].Type != "single_choice" || exs[0].AnswerKey != "B" || len(exs[0].Options) != 3 || exs[0].AllowMultiple {
		t.Fatalf("unexpected single_choice exercise: %+v", exs[0])
	}
	// 2. Multiple choice objective exercise
	if exs[1].Type != "multiple_choice" || exs[1].AnswerKey != "A,B" || len(exs[1].Options) != 3 || !exs[1].AllowMultiple {
		t.Fatalf("unexpected multiple_choice exercise: %+v", exs[1])
	}
	// 3. Legacy exercise without objective fields
	if exs[2].Type != "" || exs[2].AnswerKey != "" || len(exs[2].Options) != 0 || exs[2].AllowMultiple {
		t.Fatalf("expected legacy exercise fields to stay empty, got %+v", exs[2])
	}
}
