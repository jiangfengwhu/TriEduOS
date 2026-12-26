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
	authenticator := auth.NewAuthenticator(aiSecurityTestJWTSecret, auth.DefaultSessionCookieName, &aiSecurityStubSessionStore{})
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
	authenticator := auth.NewAuthenticator(aiSecurityTestJWTSecret, auth.DefaultSessionCookieName, &aiSecurityStubSessionStore{})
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
