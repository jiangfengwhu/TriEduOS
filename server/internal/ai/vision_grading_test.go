package ai

import (
	"context"
	"encoding/base64"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
)

func TestGenerateSubmissionAIGrade_PhotoVisionAndDoubleEmptyGuard(t *testing.T) {
	t.Cleanup(EnableLoopbackForTest())
	validPNG := "data:image/png;base64," + base64.StdEncoding.EncodeToString([]byte{0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x01, 0x02})

	// 1. Both text and image empty -> deterministic-empty-guard returns 0
	mockReg := NewRegistry(config.AIConfig{DefaultProvider: string(ProviderMock)}, nil)
	emptyRes, err := GenerateSubmissionAIGrade(context.Background(), mockReg, SubmissionGradeInput{
		AssignmentTitle: "二次方程练习",
		MaxScore:        100,
		StudentName:     "张同学",
	})
	if err != nil {
		t.Fatalf("unexpected error on empty submission: %v", err)
	}
	if emptyRes.SuggestedScore != 0 || emptyRes.Model != "deterministic-empty-guard" {
		t.Fatalf("expected deterministic-empty-guard score=0, got score=%d model=%s", emptyRes.SuggestedScore, emptyRes.Model)
	}

	// 2. Photo-only submission with NO Vision provider configured -> returns ErrVisionNotConfigured, never fabricates score
	_, err = GenerateSubmissionAIGrade(context.Background(), mockReg, SubmissionGradeInput{
		AssignmentTitle:        "二次方程练习",
		MaxScore:               100,
		StudentName:            "张同学",
		SubmissionContent:      "",
		SubmissionImageDataURL: validPNG,
	})
	if !errors.Is(err, ErrVisionNotConfigured) {
		t.Fatalf("expected ErrVisionNotConfigured, got: %v", err)
	}

	// 3. Photo-only submission with Vision provider -> skips empty guard, calls Vision model, aligns Rubric sum
	var sawImage bool
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body []byte
		body = make([]byte, r.ContentLength)
		_, _ = r.Body.Read(body)
		if strings.Contains(string(body), "data:image/png;base64,") {
			sawImage = true
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"choices":[{"message":{"content":"{\"suggestedScore\":99,\"strengths\":[\"手写步骤清晰\"],\"weaknesses\":[\"最后一步未检验\"],\"knowledgeGaps\":[\"根的检验\"],\"feedback\":\"字迹工整，思路准确！\",\"rubricScores\":[{\"criterion\":\"解题思路\",\"score\":50,\"maxPoints\":60,\"comment\":\"配方正确\"},{\"criterion\":\"计算结果\",\"score\":35,\"maxPoints\":40,\"comment\":\"结果正确但缺检验\"}]}"}}]}`))
	}))
	defer srv.Close()

	visionReg := NewRegistry(config.AIConfig{
		DefaultProvider: string(ProviderOpenAI),
		OpenAIAPIKey:    "sk-test-vision",
		OpenAIBaseURL:   srv.URL,
		OpenAIModel:     "gpt-4o-mini",
	}, srv.Client())

	photoRes, err := GenerateSubmissionAIGrade(context.Background(), visionReg, SubmissionGradeInput{
		AssignmentTitle:        "二次方程练习",
		MaxScore:               100,
		StudentName:            "张同学",
		SubmissionContent:      "",
		SubmissionImageDataURL: validPNG,
		Rubric: []GeneratedAssignmentRubricItem{
			{Criterion: "解题思路", MaxPoints: 60, Description: "方法正确"},
			{Criterion: "计算结果", MaxPoints: 40, Description: "结果与检验"},
		},
	})
	if err != nil {
		t.Fatalf("expected vision photo grading success, got err: %v", err)
	}
	if !sawImage {
		t.Fatalf("expected vision API request to include homework image data URL")
	}
	if photoRes.Model == "deterministic-empty-guard" {
		t.Fatalf("photo-only submission must NOT trigger deterministic-empty-guard")
	}
	// Rubric sum alignment: 50 + 35 = 85 (overriding inconsistent LLM suggestedScore 99)
	if photoRes.SuggestedScore != 85 {
		t.Fatalf("expected rubric-aligned SuggestedScore=85, got %d", photoRes.SuggestedScore)
	}

	// 4. Vision timeout returns ErrVisionTimeout cleanly without fabricating score
	origTimeout := visionRequestTimeout
	visionRequestTimeout = 60 * time.Millisecond
	t.Cleanup(func() { visionRequestTimeout = origTimeout })

	slowSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		time.Sleep(250 * time.Millisecond)
		w.WriteHeader(http.StatusOK)
	}))
	defer slowSrv.Close()

	slowReg := NewRegistry(config.AIConfig{
		DefaultProvider: string(ProviderOpenAI),
		OpenAIAPIKey:    "sk-test-slow",
		OpenAIBaseURL:   slowSrv.URL,
		OpenAIModel:     "gpt-4o-mini",
	}, slowSrv.Client())

	_, err = GenerateSubmissionAIGrade(context.Background(), slowReg, SubmissionGradeInput{
		AssignmentTitle:        "二次方程练习",
		MaxScore:               100,
		StudentName:            "张同学",
		SubmissionImageDataURL: validPNG,
	})
	if !errors.Is(err, ErrVisionTimeout) {
		t.Fatalf("expected ErrVisionTimeout, got: %v", err)
	}
}
