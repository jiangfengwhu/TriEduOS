package service

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

func TestComputeNextHintLevel_CountsOnlyHintTurnsAndCapsAt4(t *testing.T) {
	// 4 normal Q&A turns (hintLevel == 0) -> requesting first hint must return 1, not 5!
	normalHistory := []repository.TutorMessageItem{
		{Role: "user", Content: "q1", HintLevel: 0},
		{Role: "assistant", Content: "a1", HintLevel: 0},
		{Role: "user", Content: "q2", HintLevel: 0},
		{Role: "assistant", Content: "a2", HintLevel: 0},
		{Role: "user", Content: "q3", HintLevel: 0},
		{Role: "assistant", Content: "a3", HintLevel: 0},
		{Role: "user", Content: "q4", HintLevel: 0},
		{Role: "assistant", Content: "a4", HintLevel: 0},
	}

	// Non-hint turn reports hintLevel=0 and hintsUsed=0
	lvl, used := ComputeNextHintLevel(normalHistory, false)
	if lvl != 0 || used != 0 {
		t.Fatalf("expected (0, 0) for non-hint turn after normal history, got (%d, %d)", lvl, used)
	}

	// First hint request after 4 normal turns -> hintLevel=1
	lvl, used = ComputeNextHintLevel(normalHistory, true)
	if lvl != 1 || used != 1 {
		t.Fatalf("expected first hint to be (1, 1) after 4 normal turns, got (%d, %d)", lvl, used)
	}

	// Consecutive hints: 1 -> 2 -> 3 -> 4 -> 4 (capped)
	history := append([]repository.TutorMessageItem{}, normalHistory...)
	for expected := 1; expected <= 6; expected++ {
		want := min(expected, MaxTutorHintLevel)
		gotLvl, gotUsed := ComputeNextHintLevel(history, true)
		if gotLvl != want || gotUsed != want {
			t.Fatalf("step %d: expected (%d, %d), got (%d, %d)", expected, want, want, gotLvl, gotUsed)
		}
		history = append(history,
			repository.TutorMessageItem{Role: "user", Content: "hint"},
			repository.TutorMessageItem{Role: "assistant", Content: "hint reply", HintLevel: gotLvl},
		)
	}
}

func TestComputeTutorScaffoldStage(t *testing.T) {
	if got := ComputeTutorScaffoldStage(nil, "这题看不懂条件", false, 0); got != "understand" {
		t.Fatalf("expected understand on first turn, got %s", got)
	}
	if got := ComputeTutorScaffoldStage([]repository.TutorMessageItem{{Role: "user", Content: "已知a=1"}}, "接下来思路是什么", false, 0); got != "plan" {
		t.Fatalf("expected plan on second turn, got %s", got)
	}
	if got := ComputeTutorScaffoldStage([]repository.TutorMessageItem{
		{Role: "user", Content: "已知a=1"},
		{Role: "user", Content: "用配方法"},
	}, "我列式 x^2-4x+4=0", false, 1); got != "derive" {
		t.Fatalf("expected derive on third turn / equation step, got %s", got)
	}
	if got := ComputeTutorScaffoldStage([]repository.TutorMessageItem{
		{Role: "user", Content: "已知a=1"},
	}, "我学会了，帮我验证一下", false, 1); got != "verify" {
		t.Fatalf("expected verify when student signals mastery/verification, got %s", got)
	}
}

func TestSubmitDocumentOCRPage_ForwardsImageDataURLAndRepairsLaTeX(t *testing.T) {
	var sawImagePart bool
	var sawTempZero bool
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body map[string]any
		_ = json.NewDecoder(r.Body).Decode(&body)
		if temp, ok := body["temperature"].(float64); ok && temp == 0 {
			sawTempZero = true
		}
		if msgs, ok := body["messages"].([]any); ok {
			for _, m := range msgs {
				mm, _ := m.(map[string]any)
				if parts, ok := mm["content"].([]any); ok {
					for _, p := range parts {
						pm, _ := p.(map[string]any)
						if pm["type"] == "image_url" {
							sawImagePart = true
						}
					}
				}
			}
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"choices":[{"message":{"content":"# 第1页\n核心公式：$a^2 + b^2 = c^2"},"finish_reason":"stop"}]}`))
	}))
	defer srv.Close()

	reg := ai.NewRegistry(config.AIConfig{
		DefaultProvider: "openai",
		OpenAIAPIKey:    "sk-test",
		OpenAIBaseURL:   srv.URL,
		OpenAIModel:     "gpt-4o-mini",
	}, srv.Client())

	var savedOCR string
	svc := NewAIService(reg, nil, nil, nil, nil)
	svc.getDocDetailFn = func(_ context.Context, _ *auth.AuthUser, docID string) (map[string]any, error) {
		return map[string]any{"document": repository.TextbookDocumentItem{ID: docID, SchoolID: "school-1", UploaderID: "teacher-1"}}, nil
	}
	svc.saveOCRPageFn = func(_ context.Context, _ string, _ *string, _ int, ocrText string) error {
		savedOCR = ocrText
		return nil
	}

	user := &auth.AuthUser{ID: "teacher-1", Role: "teacher", SchoolID: "school-1"}
	validPNG := "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
	_, err := svc.SubmitDocumentOCRPage(context.Background(), user, "doc-1", SubmitOCRPageInput{
		RequestProviderConfig: ai.RequestProviderConfig{Provider: "openai"},
		PageNumber:            1,
		ImageDataURL:          validPNG,
	})
	if err != nil {
		t.Fatalf("SubmitDocumentOCRPage failed: %v", err)
	}
	if !sawImagePart {
		t.Fatalf("expected multimodal image_url payload to be forwarded to vision provider")
	}
	if !sawTempZero {
		t.Fatalf("expected temperature=0 for OCR transcription")
	}
	if ai.HasUnbalancedLaTeX(savedOCR) {
		t.Fatalf("expected unbalanced LaTeX in OCR output to be repaired, got %q", savedOCR)
	}
}

func TestSubmitDocumentOCRPage_RejectsMockFallbackAndInvalidImage(t *testing.T) {
	reg := ai.NewRegistry(config.AIConfig{}, nil)
	svc := NewAIService(reg, nil, nil, nil, nil)
	svc.getDocDetailFn = func(_ context.Context, _ *auth.AuthUser, docID string) (map[string]any, error) {
		return map[string]any{"document": repository.TextbookDocumentItem{ID: docID, SchoolID: "school-1", UploaderID: "teacher-1"}}, nil
	}
	user := &auth.AuthUser{ID: "teacher-1", Role: "teacher", SchoolID: "school-1"}

	_, err := svc.SubmitDocumentOCRPage(context.Background(), user, "doc-1", SubmitOCRPageInput{
		PageNumber:   1,
		ImageDataURL: "not-a-valid-data-url",
	})
	if apiErr, ok := errors.AsType[*apierror.AppError](err); !ok || apiErr.Status != http.StatusBadRequest || apiErr.Code != "INVALID_IMAGE" {
		t.Fatalf("expected 400 INVALID_IMAGE, got %v", err)
	}

	validPNG := "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
	_, err = svc.SubmitDocumentOCRPage(context.Background(), user, "doc-1", SubmitOCRPageInput{
		PageNumber:   1,
		ImageDataURL: validPNG,
	})
	if apiErr, ok := errors.AsType[*apierror.AppError](err); !ok || apiErr.Status != http.StatusServiceUnavailable || apiErr.Code != "VISION_NOT_CONFIGURED" {
		t.Fatalf("expected 503 VISION_NOT_CONFIGURED, got %v", err)
	}
}

func TestSubmitDocumentOCRPage_RejectsUnauthorizedBeforeVisionCall(t *testing.T) {
	visionCalls := 0
	saveCalls := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		visionCalls++
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"choices":[{"message":{"content":"recognized"},"finish_reason":"stop"}]}`))
	}))
	defer srv.Close()

	reg := ai.NewRegistry(config.AIConfig{
		DefaultProvider: "openai",
		OpenAIAPIKey:    "sk-test",
		OpenAIBaseURL:   srv.URL,
		OpenAIModel:     "gpt-4o-mini",
	}, srv.Client())

	validPNG := "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
	svc := NewAIService(reg, nil, nil, nil, nil)
	svc.saveOCRPageFn = func(_ context.Context, _ string, _ *string, _ int, _ string) error {
		saveCalls++
		return nil
	}

	// 1. Same-school non-uploader teacher must be rejected with 403 before invoking vision model
	svc.getDocDetailFn = func(_ context.Context, _ *auth.AuthUser, docID string) (map[string]any, error) {
		return map[string]any{"document": &repository.TextbookDocumentItem{
			ID:         docID,
			SchoolID:   "school-1",
			UploaderID: "teacher-owner",
			R2Key:      "schools/school-1/textbook-docs/teacher-owner/doc.pdf",
		}}, nil
	}
	otherTeacher := &auth.AuthUser{ID: "teacher-other", Role: "teacher", SchoolID: "school-1"}
	_, err := svc.SubmitDocumentOCRPage(context.Background(), otherTeacher, "doc-1", SubmitOCRPageInput{
		RequestProviderConfig: ai.RequestProviderConfig{Provider: "openai"},
		PageNumber:            1,
		ImageDataURL:          validPNG,
	})
	if apiErr, ok := errors.AsType[*apierror.AppError](err); !ok || apiErr.Status != http.StatusForbidden || apiErr.Code != "FORBIDDEN" {
		t.Fatalf("expected 403 FORBIDDEN for non-uploader teacher, got %v", err)
	}
	if visionCalls != 0 || saveCalls != 0 {
		t.Fatalf("expected 0 visionCalls and 0 saveCalls on 403, got vision=%d save=%d", visionCalls, saveCalls)
	}

	// 2. Cross-school admin must be rejected with 403 before invoking vision model
	crossAdmin := &auth.AuthUser{ID: "admin-2", Role: "admin", SchoolID: "school-2"}
	_, err = svc.SubmitDocumentOCRPage(context.Background(), crossAdmin, "doc-1", SubmitOCRPageInput{
		RequestProviderConfig: ai.RequestProviderConfig{Provider: "openai"},
		PageNumber:            1,
		ImageDataURL:          validPNG,
	})
	if apiErr, ok := errors.AsType[*apierror.AppError](err); !ok || apiErr.Status != http.StatusForbidden || apiErr.Code != "FORBIDDEN" {
		t.Fatalf("expected 403 FORBIDDEN for cross-school admin, got %v", err)
	}
	if visionCalls != 0 || saveCalls != 0 {
		t.Fatalf("expected 0 visionCalls and 0 saveCalls for cross-school admin, got vision=%d save=%d", visionCalls, saveCalls)
	}

	// 3. Built-in textbook key must be rejected even for same-school admin
	svc.getDocDetailFn = func(_ context.Context, _ *auth.AuthUser, docID string) (map[string]any, error) {
		return map[string]any{"document": &repository.TextbookDocumentItem{
			ID:         docID,
			SchoolID:   "school-1",
			UploaderID: "admin-1",
			R2Key:      "builtin-textbooks/tb_math_8a.pdf",
		}}, nil
	}
	sameAdmin := &auth.AuthUser{ID: "admin-1", Role: "admin", SchoolID: "school-1"}
	_, err = svc.SubmitDocumentOCRPage(context.Background(), sameAdmin, "doc-builtin", SubmitOCRPageInput{
		RequestProviderConfig: ai.RequestProviderConfig{Provider: "openai"},
		PageNumber:            1,
		ImageDataURL:          validPNG,
	})
	if apiErr, ok := errors.AsType[*apierror.AppError](err); !ok || apiErr.Status != http.StatusForbidden || apiErr.Code != "FORBIDDEN" {
		t.Fatalf("expected 403 FORBIDDEN for builtin textbook document, got %v", err)
	}
	if visionCalls != 0 || saveCalls != 0 {
		t.Fatalf("expected 0 visionCalls and 0 saveCalls for builtin textbook, got vision=%d save=%d", visionCalls, saveCalls)
	}

	// 4. Same-school admin with pointer *TextbookDocumentItem succeeds
	svc.getDocDetailFn = func(_ context.Context, _ *auth.AuthUser, docID string) (map[string]any, error) {
		return map[string]any{"document": &repository.TextbookDocumentItem{
			ID:         docID,
			SchoolID:   "school-1",
			UploaderID: "teacher-owner",
			R2Key:      "schools/school-1/textbook-docs/teacher-owner/doc.pdf",
		}}, nil
	}
	if _, err := svc.SubmitDocumentOCRPage(context.Background(), sameAdmin, "doc-1", SubmitOCRPageInput{
		RequestProviderConfig: ai.RequestProviderConfig{Provider: "openai"},
		PageNumber:            1,
		ImageDataURL:          validPNG,
	}); err != nil {
		t.Fatalf("expected same-school admin to succeed on pointer document, got %v", err)
	}
	if visionCalls != 1 || saveCalls != 1 {
		t.Fatalf("expected 1 visionCall and 1 saveCall for authorized admin, got vision=%d save=%d", visionCalls, saveCalls)
	}
}

func TestSendTutorMessageStream_PersistsPartialReplyOnInterruption(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		flusher, _ := w.(http.Flusher)
		_, _ = fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"我们先一起审题，看看已知条件里有哪些关键数字，再思考第一步可以列什么关系式？\"}}]}\n\n")
		flusher.Flush()
		_, _ = fmt.Fprint(w, "event: error\ndata: {\"error\":{\"message\":\"upstream stream reset\"}}\n\n")
		flusher.Flush()
	}))
	defer srv.Close()

	reg := ai.NewRegistry(config.AIConfig{
		DefaultProvider: "openai",
		OpenAIAPIKey:    "sk-test",
		OpenAIBaseURL:   srv.URL,
		OpenAIModel:     "gpt-4o-mini",
	}, srv.Client())

	var persistedUser, persistedAssistant string
	var persistCalled int
	svc := NewAIService(reg, nil, nil, nil, nil)
	svc.persistTutorMessagesFn = func(ctx context.Context, studentID, sessionID, userContent, assistantContent string, hintLevel int, provider, model string) (repository.TutorSessionItem, repository.TutorMessageItem, repository.TutorMessageItem, error) {
		if ctx.Err() != nil {
			t.Errorf("expected detached non-canceled context for partial persistence")
		}
		persistCalled++
		persistedUser = userContent
		persistedAssistant = assistantContent
		return repository.TutorSessionItem{ID: sessionID},
			repository.TutorMessageItem{Role: "user", Content: userContent},
			repository.TutorMessageItem{Role: "assistant", Content: assistantContent},
			nil
	}

	student := &auth.AuthUser{ID: "stu-1", Role: "student", SchoolID: "school-1"}
	turn := &PreparedTutorTurn{
		SessionID:     "sess-1",
		Content:       "这道应用题怎么列方程？",
		HintLevel:     1,
		HintsUsed:     1,
		ScaffoldStage: "understand",
		Locale:        "zh-CN",
		Input: ai.SocraticTutorInput{
			RequestProviderConfig: ai.RequestProviderConfig{Provider: "openai", Locale: "zh-CN"},
			Subject:               "数学",
			StudentMessage:        "这道应用题怎么列方程？",
			HintLevel:             1,
			MaxHintLevel:          4,
			ScaffoldStage:         "understand",
		},
	}

	var received strings.Builder
	_, err := svc.SendTutorMessageStream(context.Background(), student, turn, func(delta string) {
		received.WriteString(delta)
	})
	if err == nil {
		t.Fatalf("expected error on interrupted stream")
	}

	interrupted, ok := errors.AsType[*TutorStreamInterruptedError](err)
	if !ok {
		t.Fatalf("expected *TutorStreamInterruptedError, got %T (%v)", err, err)
	}
	if !interrupted.PartialSaved {
		t.Fatalf("expected PartialSaved=true")
	}
	if persistCalled != 1 {
		t.Fatalf("expected persist called exactly once, got %d", persistCalled)
	}
	if persistedUser != turn.Content || strings.TrimSpace(persistedAssistant) == "" {
		t.Fatalf("unexpected persisted messages: user=%q assistant=%q", persistedUser, persistedAssistant)
	}
}
