package ai

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
)

func TestGenerateTargetedPracticeQuestions_InjectsTextbookContentExcerpts(t *testing.T) {
	var capturedUserPrompt string

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		var payload struct {
			Messages []struct {
				Role    string `json:"role"`
				Content string `json:"content"`
			} `json:"messages"`
		}
		if err := json.Unmarshal(body, &payload); err == nil {
			for _, m := range payload.Messages {
				if m.Role == "user" {
					capturedUserPrompt = m.Content
				}
			}
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"choices":[{"message":{"content":"{\"title\":\"校本二次函数变式巩固\",\"questions\":[{\"id\":\"pq_1\",\"type\":\"short-answer\",\"prompt\":\"将 y=x^2-6x+5 化为顶点式\",\"hint\":\"配方\",\"referenceAnswer\":\"y=(x-3)^2-4\",\"explanation\":\"补全完全平方\",\"points\":50}]}"}}]}`))
	}))
	defer srv.Close()

	reg := NewRegistry(config.AIConfig{
		DefaultProvider: "openai",
		OpenAIAPIKey:    "sk-test-key",
		OpenAIBaseURL:   srv.URL,
		OpenAIModel:     "gpt-4o-mini",
	}, srv.Client())

	res, err := GenerateTargetedPracticeQuestions(context.Background(), reg, TargetedPracticeInput{
		RequestProviderConfig: RequestProviderConfig{
			Provider: "openai",
			Locale:   "zh-CN",
		},
		Subject:        "数学",
		KnowledgePoint: "配方法求顶点式",
		QuestionText:   "求 y = x^2 - 4x + 1 的顶点坐标",
		QuestionCount:  1,
		TextbookContext: &TextbookContextSummary{
			RegionNameZh:   "校本自编",
			TitleZh:        "九年级校本数学讲义",
			EditionName:    "校本版",
			ChapterTitleZh: "第1章 二次函数",
			ContentExcerpts: []string{
				"[第11页 · 顶点式推导] 通过配方将一般式转化为顶点式 y=a(x-h)^2+k。",
			},
		},
	})
	if err != nil {
		t.Fatalf("GenerateTargetedPracticeQuestions: %v", err)
	}
	if res.UsedFallback {
		t.Fatalf("expected mock provider response, got fallback")
	}
	if !strings.Contains(capturedUserPrompt, "Textbook Original Excerpts:") {
		t.Fatalf("expected Textbook Original Excerpts section in prompt, got:\n%s", capturedUserPrompt)
	}
	if !strings.Contains(capturedUserPrompt, "[第11页 · 顶点式推导] 通过配方将一般式转化为顶点式") {
		t.Fatalf("expected textbook PDF chunk excerpt in prompt, got:\n%s", capturedUserPrompt)
	}
}
