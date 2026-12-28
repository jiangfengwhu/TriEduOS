package service

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
	"github.com/jiangfengwhu/TriEduOS/server/internal/textutil"
)

func TestAIService_RecognizeMistakePhoto_BlockedByExamAILock(t *testing.T) {
	var upstreamCalls atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		upstreamCalls.Add(1)
		w.WriteHeader(http.StatusOK)
	}))
	defer srv.Close()

	reg := ai.NewRegistry(config.AIConfig{
		DefaultProvider: "openai",
		OpenAIAPIKey:    "sk-test-exam-lock",
		OpenAIBaseURL:   srv.URL,
		OpenAIModel:     "gpt-4o",
	}, srv.Client())

	svc := NewAIService(reg, nil, nil, nil, nil)
	svc.examLockChecker = func(_ context.Context, user *auth.AuthUser) error {
		if user != nil && user.Role == "student" {
			return apierror.Forbidden("EXAM_IN_PROGRESS_AI_LOCKED", "限时测验进行中，AI 辅助已锁定")
		}
		return nil
	}

	student := &auth.AuthUser{ID: "stu-exam-1", SchoolID: "sch-1", Role: "student"}
	_, err := svc.RecognizeMistakePhoto(context.Background(), student, ai.RecognizeMistakePhotoInput{
		ImageDataURL: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
	})
	if err == nil {
		t.Fatalf("expected EXAM_IN_PROGRESS_AI_LOCKED error, got nil")
	}
	if appErr, ok := errors.AsType[*apierror.AppError](err); !ok || appErr.Status != http.StatusForbidden || appErr.Code != "EXAM_IN_PROGRESS_AI_LOCKED" {
		t.Fatalf("expected 403 EXAM_IN_PROGRESS_AI_LOCKED, got %v", err)
	}
	if upstreamCalls.Load() != 0 {
		t.Fatalf("expected zero upstream vision calls while exam lock is active, got %d", upstreamCalls.Load())
	}
}

func TestAIService_PrepareChatWithOptions_LoadsReferenceAnswersForChatAndStream(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Stream bool `json:"stream"`
		}
		_ = json.NewDecoder(r.Body).Decode(&body)
		if body.Stream {
			w.Header().Set("Content-Type", "text/event-stream")
			flusher, _ := w.(http.Flusher)
			chunks := []string{
				"第一步我们先观察分子分母的关系。",
				"化简后你会得到 50% 这一数值。",
			}
			for _, ch := range chunks {
				payload, _ := json.Marshal(map[string]any{
					"choices": []map[string]any{
						{"delta": map[string]any{"content": ch}},
					},
				})
				_, _ = w.Write([]byte("data: " + string(payload) + "\n\n"))
				if flusher != nil {
					flusher.Flush()
				}
			}
			_, _ = w.Write([]byte("data: [DONE]\n\n"))
			if flusher != nil {
				flusher.Flush()
			}
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"model": "gpt-4o-mini",
			"choices": []map[string]any{
				{
					"message":       map[string]any{"role": "assistant", "content": "把条件代入后你会得到 0.5 这个结果。"},
					"finish_reason": "stop",
				},
			},
		})
	}))
	defer srv.Close()

	reg := ai.NewRegistry(config.AIConfig{
		DefaultProvider: "openai",
		OpenAIAPIKey:    "sk-test-ref-answers",
		OpenAIBaseURL:   srv.URL,
		OpenAIModel:     "gpt-4o-mini",
	}, srv.Client())

	svc := NewAIService(reg, nil, nil, nil, nil)
	svc.loadAgentContextRefAnswersFn = func(_ context.Context, studentID string, agentCtx *ai.AgentContextPayload) []string {
		if studentID == "stu-ref-1" && agentCtx != nil {
			return []string{"1/2"}
		}
		return nil
	}

	student := &auth.AuthUser{ID: "stu-ref-1", SchoolID: "sch-1", Role: "student"}
	req := ai.ChatRequest{
		Provider: "openai",
		Locale:   "zh-CN",
		Messages: []ai.Message{{Role: "user", Content: "帮我看看这道作业题怎么做"}},
		AgentContext: &ai.AgentContextPayload{
			ActiveTab: "assignments",
			Entities: []ai.AgentFocusedEntity{
				{Type: "mistake", ID: "msk-1", Label: "分数化简错题"},
			},
		},
	}

	prep, err := svc.PrepareChatWithOptions(context.Background(), student, req, nil)
	if err != nil {
		t.Fatalf("PrepareChatWithOptions: %v", err)
	}
	if len(prep.ReferenceAnswers) != 1 || prep.ReferenceAnswers[0] != "1/2" {
		t.Fatalf("expected ReferenceAnswers=[1/2], got %v", prep.ReferenceAnswers)
	}
	// Reference answers must NEVER be injected into outbound LLM messages.
	for _, msg := range prep.Request.Messages {
		if strings.Contains(msg.Content, "1/2") {
			t.Fatalf("reference answer leaked into LLM prompt message: %q", msg.Content)
		}
	}

	// 1. Non-streaming ChatWithGuardrailReport catches mathematically equivalent "0.5" leak.
	report, err := svc.ChatWithGuardrailReport(context.Background(), prep)
	if err != nil {
		t.Fatalf("ChatWithGuardrailReport: %v", err)
	}
	if !report.SocraticGuardTriggered {
		t.Fatalf("expected SocraticGuardTriggered=true on equivalent 0.5 leak, got reply=%q", report.Response.Reply)
	}
	if strings.Contains(report.Response.Reply, "0.5") {
		t.Fatalf("rewritten reply still contains leaked value: %q", report.Response.Reply)
	}

	// 2. Streaming ChatStream uses full-buffer mode and blocks cross-sentence "50%" leak without emitting prefix.
	var streamed strings.Builder
	streamResp, err := svc.ChatStream(context.Background(), prep, func(delta string) {
		streamed.WriteString(delta)
	})
	if err != nil {
		t.Fatalf("ChatStream: %v", err)
	}
	if strings.Contains(streamed.String(), "分子分母") || strings.Contains(streamed.String(), "50%") {
		t.Fatalf("streamed output leaked unverified prefix or answer: %q", streamed.String())
	}
	if streamed.String() != streamResp.Reply {
		t.Fatalf("streamed output and final reply diverged: streamed=%q final=%q", streamed.String(), streamResp.Reply)
	}
}

func TestMergeUniqueStrings(t *testing.T) {
	got := textutil.DedupeTrimmedStrings([]string{"1/2", "  ", "B"}, []string{"1/2", "x=4", "B"})
	want := []string{"1/2", "B", "x=4"}
	if len(got) != len(want) {
		t.Fatalf("mergeUniqueStrings len=%d, want %d (%v)", len(got), len(want), got)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("mergeUniqueStrings[%d]=%q, want %q", i, got[i], want[i])
		}
	}
}
