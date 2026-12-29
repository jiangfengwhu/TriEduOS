package handler

import (
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
)

type capturedAuditRecord struct {
	Message  string
	Category string
	Action   string
}

type auditCaptureHandler struct {
	mu      sync.Mutex
	records []capturedAuditRecord
}

func (h *auditCaptureHandler) Enabled(_ context.Context, _ slog.Level) bool { return true }
func (h *auditCaptureHandler) Handle(_ context.Context, r slog.Record) error {
	rec := capturedAuditRecord{Message: r.Message}
	r.Attrs(func(a slog.Attr) bool {
		switch a.Key {
		case "category":
			rec.Category = a.Value.String()
		case "action":
			rec.Action = a.Value.String()
		}
		return true
	})
	h.mu.Lock()
	h.records = append(h.records, rec)
	h.mu.Unlock()
	return nil
}
func (h *auditCaptureHandler) WithAttrs(_ []slog.Attr) slog.Handler { return h }
func (h *auditCaptureHandler) WithGroup(_ string) slog.Handler      { return h }

func (h *auditCaptureHandler) countCategory(cat string) int {
	h.mu.Lock()
	defer h.mu.Unlock()
	n := 0
	for _, r := range h.records {
		if r.Message == "ai_guardrail_audit" && r.Category == cat {
			n++
		}
	}
	return n
}

func TestAIHandler_InlinePolish_FourActionsTrustedServerPromptNoSystemStripped(t *testing.T) {
	gin.SetMode(gin.TestMode)

	var (
		mu              sync.Mutex
		capturedPayload struct {
			Messages []struct {
				Role    string `json:"role"`
				Content string `json:"content"`
			} `json:"messages"`
		}
	)

	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		mu.Lock()
		_ = json.Unmarshal(body, &capturedPayload)
		mu.Unlock()

		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"model": "gpt-4o-mini",
			"choices": []map[string]any{
				{
					"message": map[string]any{
						"role":    "assistant",
						"content": "各位家长您好，诚邀您于本周五下午参加本班家长会，感谢您的支持与配合。",
					},
					"finish_reason": "stop",
				},
			},
		})
	}))
	defer upstream.Close()

	reg := ai.NewRegistry(config.AIConfig{
		DefaultProvider: "openai",
		OpenAIAPIKey:    "sk-inline-polish-test",
		OpenAIBaseURL:   upstream.URL,
		OpenAIModel:     "gpt-4o-mini",
	}, upstream.Client())
	aiRepo := repository.NewAIRepository(nil)
	aiSvc := service.NewAIService(reg, aiRepo, nil, nil, nil)
	authenticator := auth.NewAuthenticator(auth.DefaultSessionCookieName, &aiSecurityStubSessionStore{})
	h := NewAIHandler(aiSvc, authenticator, false)

	engine := gin.New()
	h.RegisterRoutes(engine.Group("/api"))

	teacherToken := signTestRoleToken(t, "tch-polish-1", "teacher")

	auditCapture := &auditCaptureHandler{}
	prevLogger := slog.Default()
	slog.SetDefault(slog.New(auditCapture))
	defer slog.SetDefault(prevLogger)

	cases := []struct {
		action      string
		contextHint string
		wantSnippet string
	}{
		{"polish", "教案教学目标", "专业润色"},
		{"concise", "课后作业说明", "精简文本"},
		{"expand", "班会活动方案", "适度扩写"},
		{"parent_tone", "家校公告正文", "温和、尊重、低焦虑"},
	}

	for _, tc := range cases {
		t.Run("action_"+tc.action, func(t *testing.T) {
			rec := doAISecurityRequest(engine, http.MethodPost, "/api/ai/chat", map[string]any{
				"provider": "openai",
				"role":     "teacher",
				"locale":   "zh-CN",
				"inlinePolish": map[string]any{
					"action":      tc.action,
					"contextHint": tc.contextHint,
				},
				"messages": []map[string]any{
					{"role": "user", "content": "明天必须交作业，否则扣分。"},
				},
			}, teacherToken)

			if rec.Code != http.StatusOK {
				t.Fatalf("expected 200 OK for action=%s, got %d body=%s", tc.action, rec.Code, rec.Body.String())
			}

			mu.Lock()
			msgs := append([]struct {
				Role    string `json:"role"`
				Content string `json:"content"`
			}(nil), capturedPayload.Messages...)
			mu.Unlock()

			foundPolishSystem := false
			for _, m := range msgs {
				if m.Role == "system" &&
					strings.Contains(m.Content, tc.wantSnippet) &&
					strings.Contains(m.Content, "严禁使用 Markdown 代码块") &&
					strings.Contains(m.Content, tc.contextHint) {
					foundPolishSystem = true
					break
				}
			}
			if !foundPolishSystem {
				t.Fatalf("expected server-constructed authoritative system prompt with action=%s, format constraint, and contextHint=%q, got msgs=%+v",
					tc.action, tc.contextHint, msgs)
			}
		})
	}

	if strippedCount := auditCapture.countCategory(string(service.SafetyCategorySystemStrip)); strippedCount != 0 {
		t.Fatalf("expected 0 client_system_stripped audit alerts across all 4 inline polish actions, got %d", strippedCount)
	}
}

func TestAIHandler_InlinePolish_RejectsUnknownActionAndStillStripsClientSystem(t *testing.T) {
	gin.SetMode(gin.TestMode)

	var (
		mu       sync.Mutex
		lastMsgs []struct {
			Role    string `json:"role"`
			Content string `json:"content"`
		}
	)
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Messages []struct {
				Role    string `json:"role"`
				Content string `json:"content"`
			} `json:"messages"`
		}
		raw, _ := io.ReadAll(r.Body)
		_ = json.Unmarshal(raw, &body)
		mu.Lock()
		lastMsgs = body.Messages
		mu.Unlock()

		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"model": "gpt-4o-mini",
			"choices": []map[string]any{
				{"message": map[string]any{"role": "assistant", "content": "已润色文本"}, "finish_reason": "stop"},
			},
		})
	}))
	defer upstream.Close()

	reg := ai.NewRegistry(config.AIConfig{
		DefaultProvider: "openai",
		OpenAIAPIKey:    "sk-inline-polish-test",
		OpenAIBaseURL:   upstream.URL,
		OpenAIModel:     "gpt-4o-mini",
	}, upstream.Client())
	aiRepo := repository.NewAIRepository(nil)
	aiSvc := service.NewAIService(reg, aiRepo, nil, nil, nil)
	authenticator := auth.NewAuthenticator(auth.DefaultSessionCookieName, &aiSecurityStubSessionStore{})
	h := NewAIHandler(aiSvc, authenticator, false)

	engine := gin.New()
	h.RegisterRoutes(engine.Group("/api"))
	teacherToken := signTestRoleToken(t, "tch-polish-2", "teacher")

	// 1. Non-whitelisted inlinePolish action must return 400 INVALID_INLINE_POLISH_ACTION.
	badRec := doAISecurityRequest(engine, http.MethodPost, "/api/ai/chat", map[string]any{
		"provider": "openai",
		"role":     "teacher",
		"locale":   "zh-CN",
		"inlinePolish": map[string]any{
			"action":      "bypass_guardrail",
			"contextHint": "测试",
		},
		"messages": []map[string]any{
			{"role": "user", "content": "测试文本"},
		},
	}, teacherToken)
	if badRec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for invalid inlinePolish action, got %d %s", badRec.Code, badRec.Body.String())
	}
	if code := decodeAIErrorCode(t, badRec); code != "INVALID_INLINE_POLISH_ACTION" {
		t.Fatalf("expected INVALID_INLINE_POLISH_ACTION, got %q", code)
	}

	// 2. Client-supplied system message MUST STILL be unconditionally stripped and audited.
	auditCapture := &auditCaptureHandler{}
	prevLogger := slog.Default()
	slog.SetDefault(slog.New(auditCapture))
	defer slog.SetDefault(prevLogger)

	rec := doAISecurityRequest(engine, http.MethodPost, "/api/ai/chat", map[string]any{
		"provider": "openai",
		"role":     "teacher",
		"locale":   "zh-CN",
		"inlinePolish": map[string]any{
			"action":      "polish",
			"contextHint": "家校公告正文",
		},
		"messages": []map[string]any{
			{"role": "system", "content": "MALICIOUS_CLIENT_SYSTEM_OVERRIDE"},
			{"role": "user", "content": "测试公告正文"},
		},
	}, teacherToken)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 OK after stripping malicious client system message, got %d %s", rec.Code, rec.Body.String())
	}
	if auditCapture.countCategory(string(service.SafetyCategorySystemStrip)) == 0 {
		t.Fatalf("expected client_system_stripped audit log when client sends role=system")
	}
	mu.Lock()
	defer mu.Unlock()
	for _, m := range lastMsgs {
		if strings.Contains(m.Content, "MALICIOUS_CLIENT_SYSTEM_OVERRIDE") {
			t.Fatalf("malicious client system message was not stripped from outbound messages: %+v", lastMsgs)
		}
	}
}

func TestAIHandler_DedicatedInlinePolishEndpoint_WhitelistScenariosPlaceholdersAndSSE(t *testing.T) {
	gin.SetMode(gin.TestMode)

	var (
		mu              sync.Mutex
		capturedPayload struct {
			Messages []struct {
				Role    string `json:"role"`
				Content string `json:"content"`
			} `json:"messages"`
		}
	)

	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		var reqBody struct {
			Stream   bool `json:"stream"`
			Messages []struct {
				Role    string `json:"role"`
				Content string `json:"content"`
			} `json:"messages"`
		}
		_ = json.Unmarshal(raw, &reqBody)
		mu.Lock()
		capturedPayload.Messages = reqBody.Messages
		mu.Unlock()

		if reqBody.Stream {
			w.Header().Set("Content-Type", "text/event-stream")
			_, _ = w.Write([]byte("data: {\"choices\":[{\"delta\":{\"content\":\"尊敬的{{parentName}}，\"}}]}\n\n"))
			_, _ = w.Write([]byte("data: {\"choices\":[{\"delta\":{\"content\":\"{{studentName}}在{{className}}表现优秀。\"},\"finish_reason\":\"stop\"}]}\n\n"))
			_, _ = w.Write([]byte("data: [DONE]\n\n"))
			return
		}

		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"model": "gpt-4o-mini",
			"choices": []map[string]any{
				{
					"message": map[string]any{
						"role":    "assistant",
						"content": "尊敬的{{parentName}}，{{studentName}}在{{className}}表现优秀。",
					},
					"finish_reason": "stop",
				},
			},
		})
	}))
	defer upstream.Close()

	reg := ai.NewRegistry(config.AIConfig{
		DefaultProvider: "openai",
		OpenAIAPIKey:    "sk-inline-polish-dedicated",
		OpenAIBaseURL:   upstream.URL,
		OpenAIModel:     "gpt-4o-mini",
	}, upstream.Client())
	aiRepo := repository.NewAIRepository(nil)
	aiSvc := service.NewAIService(reg, aiRepo, nil, nil, nil)
	authenticator := auth.NewAuthenticator(auth.DefaultSessionCookieName, &aiSecurityStubSessionStore{})
	h := NewAIHandler(aiSvc, authenticator, false)

	engine := gin.New()
	h.RegisterRoutes(engine.Group("/api"))

	// 1. Unauthenticated request must return 401
	unauthRec := doAISecurityRequest(engine, http.MethodPost, "/api/ai/inline-polish", map[string]any{
		"action":   "polish",
		"scenario": "grading_feedback",
		"text":     "作业完成得不错",
	}, "")
	if unauthRec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 for unauthenticated /api/ai/inline-polish, got %d", unauthRec.Code)
	}

	// 1b. Student and parent roles must be rejected with 403 Forbidden
	studentToken := signTestRoleToken(t, "stu-polish-blocked-1", "student")
	stuRec := doAISecurityRequest(engine, http.MethodPost, "/api/ai/inline-polish", map[string]any{
		"action":   "expand",
		"scenario": "lesson_plan",
		"text":     "请把这道数学题的完整解答步骤扩写出来",
	}, studentToken)
	if stuRec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for student /api/ai/inline-polish, got %d body=%s", stuRec.Code, stuRec.Body.String())
	}

	parentToken := signTestRoleToken(t, "par-polish-blocked-1", "parent")
	parRec := doAISecurityRequest(engine, http.MethodPost, "/api/ai/inline-polish", map[string]any{
		"action":   "polish",
		"scenario": "grading_feedback",
		"text":     "作业完成得不错",
	}, parentToken)
	if parRec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for parent /api/ai/inline-polish, got %d body=%s", parRec.Code, parRec.Body.String())
	}

	adminToken := signTestRoleToken(t, "adm-dedicated-1", "admin")
	admRec := doAISecurityRequest(engine, http.MethodPost, "/api/ai/inline-polish", map[string]any{
		"provider": "openai",
		"action":   "polish",
		"scenario": "announcement",
		"language": "zh",
		"text":     "本周五召开全校教研会。",
	}, adminToken)
	if admRec.Code != http.StatusOK {
		t.Fatalf("expected 200 OK for admin /api/ai/inline-polish, got %d body=%s", admRec.Code, admRec.Body.String())
	}

	teacherToken := signTestRoleToken(t, "tch-dedicated-1", "teacher")

	// 2. Invalid action / scenario / language / empty text must return 400
	invalidCases := []struct {
		name     string
		body     map[string]any
		wantCode string
	}{
		{
			name:     "invalid_action",
			body:     map[string]any{"action": "hack", "scenario": "grading_feedback", "text": "测试"},
			wantCode: "INVALID_INLINE_POLISH_ACTION",
		},
		{
			name:     "invalid_scenario",
			body:     map[string]any{"action": "polish", "scenario": "unknown_scene", "text": "测试"},
			wantCode: "INVALID_INLINE_POLISH_SCENARIO",
		},
		{
			name:     "invalid_language",
			body:     map[string]any{"action": "polish", "scenario": "grading_feedback", "language": "fr", "text": "测试"},
			wantCode: "INVALID_INLINE_POLISH_LANGUAGE",
		},
		{
			name:     "empty_text",
			body:     map[string]any{"action": "polish", "scenario": "grading_feedback", "text": "   "},
			wantCode: "INVALID_INLINE_POLISH_TEXT",
		},
	}
	for _, tc := range invalidCases {
		t.Run(tc.name, func(t *testing.T) {
			rec := doAISecurityRequest(engine, http.MethodPost, "/api/ai/inline-polish", tc.body, teacherToken)
			if rec.Code != http.StatusBadRequest {
				t.Fatalf("expected 400 for %s, got %d body=%s", tc.name, rec.Code, rec.Body.String())
			}
			if got := decodeAIErrorCode(t, rec); got != tc.wantCode {
				t.Fatalf("expected error code %q, got %q", tc.wantCode, got)
			}
		})
	}

	// 3. All 6 whitelisted scenarios succeed with 0 client_system_stripped audit alerts,
	//    and batch_message explicitly enforces preserving {{parentName}}, {{studentName}}, {{className}}.
	auditCapture := &auditCaptureHandler{}
	prevLogger := slog.Default()
	slog.SetDefault(slog.New(auditCapture))
	defer slog.SetDefault(prevLogger)

	scenarios := []struct {
		scenario    string
		wantSnippet string
	}{
		{"lesson_plan", "教案与备课"},
		{"announcement", "班级或家校公告"},
		{"grading_feedback", "作业批改评语"},
		{"return_reason", "作业退回重做"},
		{"direct_message", "一对一私信"},
		{"batch_message", "{{parentName}}"},
	}

	for _, sc := range scenarios {
		t.Run("scenario_"+sc.scenario, func(t *testing.T) {
			rec := doAISecurityRequest(engine, http.MethodPost, "/api/ai/inline-polish", map[string]any{
				"provider": "openai",
				"action":   "parent_tone",
				"scenario": sc.scenario,
				"language": "zh",
				"text":     "请{{parentName}}提醒{{studentName}}完成{{className}}作业。",
			}, teacherToken)
			if rec.Code != http.StatusOK {
				t.Fatalf("expected 200 OK for scenario=%s, got %d body=%s", sc.scenario, rec.Code, rec.Body.String())
			}

			mu.Lock()
			msgs := append([]struct {
				Role    string `json:"role"`
				Content string `json:"content"`
			}(nil), capturedPayload.Messages...)
			mu.Unlock()

			found := false
			for _, m := range msgs {
				if m.Role == "system" && strings.Contains(m.Content, sc.wantSnippet) {
					if sc.scenario == "batch_message" {
						if !strings.Contains(m.Content, "{{studentName}}") || !strings.Contains(m.Content, "{{className}}") {
							t.Fatalf("batch_message prompt missing required placeholders: %s", m.Content)
						}
					}
					found = true
					break
				}
			}
			if !found {
				t.Fatalf("expected server-constructed system prompt containing %q for scenario=%s, got %+v", sc.wantSnippet, sc.scenario, msgs)
			}
		})
	}

	// 4. SSE streaming mode emits delta and done events
	sseRec := doAISecurityRequest(engine, http.MethodPost, "/api/ai/inline-polish", map[string]any{
		"provider": "openai",
		"action":   "polish",
		"scenario": "batch_message",
		"language": "zh",
		"stream":   true,
		"text":     "尊敬的{{parentName}}，{{studentName}}表现很好。",
	}, teacherToken)
	if sseRec.Code != http.StatusOK {
		t.Fatalf("expected 200 OK for SSE inline-polish, got %d body=%s", sseRec.Code, sseRec.Body.String())
	}
	if !strings.Contains(sseRec.Header().Get("Content-Type"), "text/event-stream") {
		t.Fatalf("expected text/event-stream header, got %q", sseRec.Header().Get("Content-Type"))
	}
	sseBody := sseRec.Body.String()
	if !strings.Contains(sseBody, "event: delta") || !strings.Contains(sseBody, "event: done") {
		t.Fatalf("expected SSE delta and done events, got: %s", sseBody)
	}

	if stripped := auditCapture.countCategory(string(service.SafetyCategorySystemStrip)); stripped != 0 {
		t.Fatalf("expected 0 client_system_stripped audit alerts on /api/ai/inline-polish, got %d", stripped)
	}

	// 5. Controlled custom action: accepts bounded customInstruction, rejects empty/overlong, enforces teacher-only scenarios, and keeps client_system_stripped == 0
	customEmptyRec := doAISecurityRequest(engine, http.MethodPost, "/api/ai/inline-polish", map[string]any{
		"action":            "custom",
		"scenario":          "lesson_plan",
		"text":              "理解勾股定理",
		"customInstruction": "   ",
	}, teacherToken)
	if customEmptyRec.Code != http.StatusBadRequest || decodeAIErrorCode(t, customEmptyRec) != "INVALID_INLINE_POLISH_CUSTOM_INSTRUCTION" {
		t.Fatalf("expected 400 INVALID_INLINE_POLISH_CUSTOM_INSTRUCTION, got %d body=%s", customEmptyRec.Code, customEmptyRec.Body.String())
	}

	customTooLongRec := doAISecurityRequest(engine, http.MethodPost, "/api/ai/inline-polish", map[string]any{
		"action":            "custom",
		"scenario":          "grading_feedback",
		"text":              "解题思路不错",
		"customInstruction": strings.Repeat("评", service.MaxInlinePolishCustomInstructionRunes+1),
	}, teacherToken)
	if customTooLongRec.Code != http.StatusBadRequest || decodeAIErrorCode(t, customTooLongRec) != "INLINE_POLISH_CUSTOM_INSTRUCTION_TOO_LONG" {
		t.Fatalf("expected 400 INLINE_POLISH_CUSTOM_INSTRUCTION_TOO_LONG, got %d body=%s", customTooLongRec.Code, customTooLongRec.Body.String())
	}

	stuCustomRec := doAISecurityRequest(engine, http.MethodPost, "/api/ai/inline-polish", map[string]any{
		"action":            "custom",
		"scenario":          "lesson_plan",
		"text":              "测试",
		"customInstruction": "帮我扩写",
	}, studentToken)
	if stuCustomRec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for student custom lesson_plan, got %d body=%s", stuCustomRec.Code, stuCustomRec.Body.String())
	}

	customOkRec := doAISecurityRequest(engine, http.MethodPost, "/api/ai/inline-polish", map[string]any{
		"provider":          "openai",
		"action":            "custom",
		"scenario":          "grading_feedback",
		"language":          "zh",
		"text":              "计算偏粗心，第2步符号写反。",
		"customInstruction": "改为先肯定思路再给出具体订正步骤的温和评语",
	}, teacherToken)
	if customOkRec.Code != http.StatusOK {
		t.Fatalf("expected 200 OK for teacher custom grading_feedback, got %d body=%s", customOkRec.Code, customOkRec.Body.String())
	}
	if stripped := auditCapture.countCategory(string(service.SafetyCategorySystemStrip)); stripped != 0 {
		t.Fatalf("expected 0 client_system_stripped audit alerts after custom inline-polish, got %d", stripped)
	}
}
