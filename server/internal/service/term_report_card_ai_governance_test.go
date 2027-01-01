package service

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"

	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

func TestWithUserCallMeta_PropagatesIsDemo(t *testing.T) {
	demoUser := &auth.AuthUser{
		ID:       "usr_demo_teacher",
		SchoolID: "sch_demo_01",
		Role:     "teacher",
		IsDemo:   true,
	}
	ctx := withUserCallMeta(context.Background(), demoUser, "teacher.report_card.ai_draft")
	meta := ai.CallMetaFromContext(ctx)

	if meta.SchoolID != "sch_demo_01" || meta.UserID != "usr_demo_teacher" || meta.Role != "teacher" || meta.Endpoint != "teacher.report_card.ai_draft" || !meta.IsDemo {
		t.Fatalf("unexpected CallMeta from withUserCallMeta: %+v", meta)
	}
}

func sampleReportCardRecordForAITest() *repository.TermReportCardRecord {
	avg := 91.5
	snap := TermReportCardSnapshot{
		StudentName:         "林星辰",
		StudentNameEn:       "Lin Xingchen",
		ClassName:           "八年级1班",
		ClassNameEn:         "Grade 8 Class 1",
		Subject:             "数学",
		SchoolName:          "三元示范学校",
		AveragePercent:      &avg,
		CompletionRate:      95,
		TotalAssignments:    20,
		SubmittedCount:      19,
		AttendanceSummary:   TermReportCardAttendanceSnapshot{Rate: 98},
		BehaviorSummary:     TermReportCardBehaviorSnapshot{PositiveCount: 6},
		WeakKnowledgePoints: []string{"一次函数图像"},
	}
	rawSnap, _ := json.Marshal(snap)
	return &repository.TermReportCardRecord{
		ID:            "rc_test_1",
		SchoolID:      "sch_test_01",
		ClassID:       "cls_test_8a",
		StudentUserID: "stu_test_01",
		StudentName:   "林星辰",
		StudentNameEn: "Lin Xingchen",
		ClassName:     "八年级1班",
		ClassNameEn:   "Grade 8 Class 1",
		TermName:      "2026年秋季学期期末",
		Snapshot:      rawSnap,
	}
}

func TestDraftReportCardCommentAI_DemoForceMockAndUsageAttribution(t *testing.T) {
	var upstreamHits atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		upstreamHits.Add(1)
		w.WriteHeader(http.StatusInternalServerError)
	}))
	defer upstream.Close()

	var (
		mu     sync.Mutex
		events []ai.UsageEvent
	)
	reg := ai.NewRegistryWithOptions(config.AIConfig{
		DefaultProvider: "openai",
		OpenAIAPIKey:    "sk-platform-should-not-be-used",
		OpenAIBaseURL:   upstream.URL,
		OpenAIModel:     "gpt-4o-mini",
		DemoForceMock:   true,
	}, upstream.Client(), ai.RegistryOptions{
		UsageHook: func(_ context.Context, ev ai.UsageEvent) {
			mu.Lock()
			events = append(events, ev)
			mu.Unlock()
		},
	})

	svc := NewTermReportCardService(nil, nil, nil, reg)
	demoTeacher := &auth.AuthUser{
		ID:       "usr_demo_teacher_1",
		SchoolID: "sch_test_01",
		Role:     "teacher",
		IsDemo:   true,
	}

	draft, err := svc.draftReportCardCommentAIWithCard(context.Background(), demoTeacher, sampleReportCardRecordForAITest())
	if err != nil {
		t.Fatalf("draftReportCardCommentAIWithCard returned error: %v", err)
	}
	if draft == nil || strings.TrimSpace(draft.TeacherCommentZh) == "" {
		t.Fatalf("expected non-empty draft comment, got %+v", draft)
	}
	if upstreamHits.Load() != 0 {
		t.Fatalf("demo teacher must never contact external upstream when DemoForceMock is enabled, got %d hits", upstreamHits.Load())
	}

	mu.Lock()
	defer mu.Unlock()
	if len(events) != 1 {
		t.Fatalf("expected 1 UsageEvent, got %d", len(events))
	}
	ev := events[0]
	if ev.Provider != ai.ProviderMock || ev.KeySource != ai.KeySourceMock {
		t.Fatalf("expected mock provider & key source for demo user, got provider=%q keySource=%q", ev.Provider, ev.KeySource)
	}
	if ev.SchoolID != "sch_test_01" || ev.UserID != "usr_demo_teacher_1" || ev.Role != "teacher" || ev.Endpoint != "teacher.report_card.ai_draft" {
		t.Fatalf("unexpected UsageEvent attribution: %+v", ev)
	}
}

func TestDraftReportCardCommentAI_BYOKRoutingAndPIISanitization(t *testing.T) {
	var (
		capturedAuth   string
		capturedPrompt string
	)
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		capturedAuth = r.Header.Get("Authorization")
		bodyBytes, _ := io.ReadAll(r.Body)
		capturedPrompt = string(bodyBytes)

		// 从脱敏后的 prompt 中提取占位符以验证 PII 还原
		replyObj := map[string]string{
			"strengthsZh":         "[STUDENT_1] 课堂表现积极，作业认真。",
			"growthSuggestionsZh": "建议继续巩固一次函数图像相关练习。",
			"teacherCommentZh":    "[STUDENT_1] 本学期在 [CLASS_1] 数学学习稳步提升，继续保持。",
			"teacherCommentEn":    "[STUDENT_1] showed steady progress in mathematics this term.",
		}
		replyJSON, _ := json.Marshal(replyObj)
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"id":    "chatcmpl-byok-1",
			"model": "gpt-4o-mini",
			"choices": []map[string]any{
				{
					"index": 0,
					"message": map[string]any{
						"role":    "assistant",
						"content": string(replyJSON),
					},
					"finish_reason": "stop",
				},
			},
			"usage": map[string]any{
				"prompt_tokens":     120,
				"completion_tokens": 80,
				"total_tokens":      200,
			},
		})
	}))
	defer upstream.Close()

	var (
		mu     sync.Mutex
		events []ai.UsageEvent
	)
	reg := ai.NewRegistryWithOptions(config.AIConfig{
		DefaultProvider: "openai",
		OpenAIAPIKey:    "sk-platform-default-key",
		OpenAIBaseURL:   upstream.URL,
		OpenAIModel:     "gpt-4o-mini",
	}, upstream.Client(), ai.RegistryOptions{
		UsageHook: func(_ context.Context, ev ai.UsageEvent) {
			mu.Lock()
			events = append(events, ev)
			mu.Unlock()
		},
	})
	reg.SetSchoolConfigResolver(func(_ context.Context, schoolID string) (*ai.SchoolAIConfig, error) {
		if schoolID == "sch_test_01" {
			return &ai.SchoolAIConfig{
				Provider: ai.ProviderOpenAI,
				APIKey:   "sk-school-byok-secret",
				BaseURL:  upstream.URL,
				Model:    "gpt-4o-mini",
			}, nil
		}
		return nil, nil
	})

	svc := NewTermReportCardService(nil, nil, nil, reg)
	teacher := &auth.AuthUser{
		ID:       "usr_teacher_byok",
		SchoolID: "sch_test_01",
		Role:     "teacher",
		IsDemo:   false,
	}

	draft, err := svc.draftReportCardCommentAIWithCard(context.Background(), teacher, sampleReportCardRecordForAITest())
	if err != nil {
		t.Fatalf("draftReportCardCommentAIWithCard failed: %v", err)
	}
	if capturedAuth != "Bearer sk-school-byok-secret" {
		t.Fatalf("expected school BYOK Authorization header, got %q", capturedAuth)
	}
	if strings.Contains(capturedPrompt, "林星辰") || strings.Contains(capturedPrompt, "八年级1班") {
		t.Fatalf("expected student/class PII to be masked before sending to LLM, prompt=%s", capturedPrompt)
	}
	if draft.Source != "ai" {
		t.Fatalf("expected draft.Source=ai, got %q", draft.Source)
	}
	if !strings.Contains(draft.TeacherCommentZh, "林星辰") || !strings.Contains(draft.TeacherCommentZh, "八年级1班") {
		t.Fatalf("expected PII restored in TeacherCommentZh, got %q", draft.TeacherCommentZh)
	}

	mu.Lock()
	defer mu.Unlock()
	if len(events) != 1 {
		t.Fatalf("expected 1 UsageEvent, got %d", len(events))
	}
	ev := events[0]
	if ev.KeySource != ai.KeySourceBYOK {
		t.Fatalf("expected KeySource=byok, got %q", ev.KeySource)
	}
	if ev.SchoolID != "sch_test_01" || ev.UserID != "usr_teacher_byok" || ev.Role != "teacher" || ev.Endpoint != "teacher.report_card.ai_draft" {
		t.Fatalf("unexpected UsageEvent attribution: %+v", ev)
	}
}

func TestDraftReportCardCommentAI_PlatformAttributionAndDeterministicFallback(t *testing.T) {
	t.Run("platform_key_attribution", func(t *testing.T) {
		upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"id":    "chatcmpl-plat-1",
				"model": "gpt-4o-mini",
				"choices": []map[string]any{
					{
						"index": 0,
						"message": map[string]any{
							"role":    "assistant",
							"content": `{"strengthsZh":"学习踏实","growthSuggestionsZh":"加强函数练习","teacherCommentZh":"本学期进步明显。","teacherCommentEn":"Great progress this term."}`,
						},
						"finish_reason": "stop",
					},
				},
				"usage": map[string]any{
					"prompt_tokens":     100,
					"completion_tokens": 50,
					"total_tokens":      150,
				},
			})
		}))
		defer upstream.Close()

		var events []ai.UsageEvent
		reg := ai.NewRegistryWithOptions(config.AIConfig{
			DefaultProvider: "openai",
			OpenAIAPIKey:    "sk-platform-key",
			OpenAIBaseURL:   upstream.URL,
			OpenAIModel:     "gpt-4o-mini",
		}, upstream.Client(), ai.RegistryOptions{
			UsageHook: func(_ context.Context, ev ai.UsageEvent) {
				events = append(events, ev)
			},
		})

		svc := NewTermReportCardService(nil, nil, nil, reg)
		teacher := &auth.AuthUser{
			ID:       "usr_teacher_plat",
			SchoolID: "sch_test_01",
			Role:     "teacher",
		}
		draft, err := svc.draftReportCardCommentAIWithCard(context.Background(), teacher, sampleReportCardRecordForAITest())
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if draft.Source != "ai" {
			t.Fatalf("expected Source=ai, got %q", draft.Source)
		}
		if len(events) != 1 {
			t.Fatalf("expected 1 UsageEvent, got %d", len(events))
		}
		ev := events[0]
		if ev.KeySource != ai.KeySourcePlatform || ev.SchoolID != "sch_test_01" || ev.UserID != "usr_teacher_plat" || ev.Endpoint != "teacher.report_card.ai_draft" {
			t.Fatalf("unexpected platform UsageEvent: %+v", ev)
		}
	})

	t.Run("invalid_json_falls_back_to_deterministic_template", func(t *testing.T) {
		upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"id":    "chatcmpl-bad-json",
				"model": "gpt-4o-mini",
				"choices": []map[string]any{
					{
						"index": 0,
						"message": map[string]any{
							"role":    "assistant",
							"content": "not-valid-json",
						},
						"finish_reason": "stop",
					},
				},
			})
		}))
		defer upstream.Close()

		reg := ai.NewRegistryWithOptions(config.AIConfig{
			DefaultProvider: "openai",
			OpenAIAPIKey:    "sk-platform-key",
			OpenAIBaseURL:   upstream.URL,
			OpenAIModel:     "gpt-4o-mini",
		}, upstream.Client(), ai.RegistryOptions{})

		svc := NewTermReportCardService(nil, nil, nil, reg)
		teacher := &auth.AuthUser{
			ID:       "usr_teacher_fb",
			SchoolID: "sch_test_01",
			Role:     "teacher",
		}
		draft, err := svc.draftReportCardCommentAIWithCard(context.Background(), teacher, sampleReportCardRecordForAITest())
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if draft.Source != "template" || !strings.Contains(draft.TeacherCommentZh, "林星辰") {
			t.Fatalf("expected deterministic template fallback with student name, got %+v", draft)
		}
	})
}
