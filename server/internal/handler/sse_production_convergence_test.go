package handler

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jiangfengwhu/TriEduOS/server/internal/agent"
	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
	"github.com/jiangfengwhu/TriEduOS/server/internal/observability"
	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
)

type sseErrorEnvelope struct {
	Error struct {
		Code      string `json:"code"`
		Message   string `json:"message"`
		RequestID string `json:"requestId"`
	} `json:"error"`
}

func extractSSEErrorEnvelope(t *testing.T, body string) sseErrorEnvelope {
	t.Helper()
	lines := strings.Split(body, "\n")
	for i, line := range lines {
		if strings.TrimSpace(line) == "event: error" && i+1 < len(lines) {
			dataLine := strings.TrimSpace(lines[i+1])
			if payload, ok := strings.CutPrefix(dataLine, "data:"); ok {
				var env sseErrorEnvelope
				if err := json.Unmarshal([]byte(strings.TrimSpace(payload)), &env); err != nil {
					t.Fatalf("failed to unmarshal SSE error payload %q: %v", payload, err)
				}
				return env
			}
		}
	}
	t.Fatalf("expected SSE event: error in body:\n%s", body)
	return sseErrorEnvelope{}
}

type stubTutorStreamer struct {
	streamErr error
}

func (s *stubTutorStreamer) PrepareTutorTurn(_ context.Context, _ *auth.AuthUser, _ string, _ service.SendTutorMessageInput) (*service.PreparedTutorTurn, error) {
	return &service.PreparedTutorTurn{}, nil
}

func (s *stubTutorStreamer) SendTutorMessageStream(_ context.Context, _ *auth.AuthUser, _ *service.PreparedTutorTurn, _ ai.DeltaCallback) (service.SendTutorMessageResponse, error) {
	return service.SendTutorMessageResponse{}, s.streamErr
}

func TestAISSEEndpoints_ProductionConverges5xxAndPreserves4xxBusinessErrors(t *testing.T) {
	gin.SetMode(gin.TestMode)
	t.Cleanup(ai.EnableLoopbackForTest())

	internalNeedle := "pq: relation internal_secret_table does not exist"
	secretKey := "sk-sse-prod-secret-1234567890"

	upstream500 := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusInternalServerError)
		_, _ = w.Write([]byte(`{"error":{"message":"` + internalNeedle + ` key ` + secretKey + `"}}`))
	}))
	defer upstream500.Close()

	makeHandler := func(isProd bool, upstreamURL string) (*AIHandler, *handlerSpyRecorder) {
		reg := ai.NewRegistryWithOptions(config.AIConfig{
			DefaultProvider: "openai",
			OpenAIAPIKey:    secretKey,
			OpenAIBaseURL:   upstreamURL,
			OpenAIModel:     "gpt-4o-mini",
		}, upstream500.Client(), ai.RegistryOptions{
			RetryPolicy: &ai.RetryPolicy{MaxRetries: 0},
		})
		aiSvc := service.NewAIService(reg, nil, nil, nil, nil)
		h := NewAIHandler(aiSvc, nil, isProd)
		h.tutorStreamer = &stubTutorStreamer{
			streamErr: errors.New("upstream tutor failure: " + internalNeedle + " key " + secretKey),
		}
		spy := &handlerSpyRecorder{}
		h.SetErrorRecorder(spy)
		return h, spy
	}

	endpoints := []struct {
		name    string
		path    string
		role    string
		userID  string
		payload string
		mount   func(r *gin.Engine, h *AIHandler, user *auth.AuthUser)
	}{
		{
			name:    "chat",
			path:    "/api/ai/chat",
			role:    "teacher",
			userID:  "usr_tch_1",
			payload: `{"stream":true,"provider":"openai","apiKey":"` + secretKey + `","messages":[{"role":"user","content":"你好"}]}`,
			mount: func(r *gin.Engine, h *AIHandler, user *auth.AuthUser) {
				r.POST("/api/ai/chat", func(c *gin.Context) {
					c.Set(auth.ContextUserKey, user)
					h.chat(c)
				})
			},
		},
		{
			name:    "inlinePolish",
			path:    "/api/ai/inline-polish",
			role:    "teacher",
			userID:  "usr_tch_1",
			payload: `{"stream":true,"provider":"openai","apiKey":"` + secretKey + `","action":"polish","scenario":"announcement","text":"明天开家长会"}`,
			mount: func(r *gin.Engine, h *AIHandler, user *auth.AuthUser) {
				r.POST("/api/ai/inline-polish", func(c *gin.Context) {
					c.Set(auth.ContextUserKey, user)
					h.inlinePolish(c)
				})
			},
		},
		{
			name:    "structuredDraft",
			path:    "/api/ai/structured-draft",
			role:    "teacher",
			userID:  "usr_tch_1",
			payload: `{"stream":true,"provider":"openai","apiKey":"` + secretKey + `","scenario":"` + service.StructuredDraftScenarioTeacherRubricDraft + `","input":"初二数学二次函数单元测验评分标准"}`,
			mount: func(r *gin.Engine, h *AIHandler, user *auth.AuthUser) {
				r.POST("/api/ai/structured-draft", func(c *gin.Context) {
					c.Set(auth.ContextUserKey, user)
					h.structuredDraft(c)
				})
			},
		},
		{
			name:    "sendTutorMessage",
			path:    "/api/ai/tutor/sessions/tut_sse_1/messages",
			role:    "student",
			userID:  "usr_stu_1",
			payload: `{"stream":true,"provider":"openai","apiKey":"` + secretKey + `","content":"这道题怎么做"}`,
			mount: func(r *gin.Engine, h *AIHandler, user *auth.AuthUser) {
				r.POST("/api/ai/tutor/sessions/:id/messages", func(c *gin.Context) {
					c.Set(auth.ContextUserKey, user)
					h.sendTutorMessage(c)
				})
			},
		},
	}

	for _, ep := range endpoints {
		for _, isProd := range []bool{true, false} {
			mode := "dev"
			if isProd {
				mode = "prod"
			}
			t.Run(ep.name+"/"+mode, func(t *testing.T) {
				logBuf := &handlerSyncBuffer{}
				observability.InitLogger("production", "info", logBuf)

				h, spy := makeHandler(isProd, upstream500.URL)
				r := gin.New()
				r.Use(observability.RequestIDMiddleware(), observability.AccessLogMiddleware())
				ep.mount(r, h, &auth.AuthUser{ID: ep.userID, Role: ep.role, SchoolID: "sch_sse_1"})

				reqID := "req-sse-" + ep.name + "-" + mode
				req := httptest.NewRequest(http.MethodPost, ep.path, strings.NewReader(ep.payload))
				req.Header.Set("Content-Type", "application/json")
				req.Header.Set("Accept", "text/event-stream")
				req.Header.Set("X-Request-ID", reqID)
				w := httptest.NewRecorder()
				r.ServeHTTP(w, req)

				env := extractSSEErrorEnvelope(t, w.Body.String())
				if env.Error.Code != "AI_ERROR" || env.Error.RequestID != reqID {
					t.Fatalf("unexpected SSE error envelope: %+v", env)
				}
				if isProd {
					if env.Error.Message != prodAISSEInternalErrorMessage {
						t.Fatalf("prod mode must converge 5xx SSE message to %q, got %q", prodAISSEInternalErrorMessage, env.Error.Message)
					}
					if strings.Contains(env.Error.Message, internalNeedle) {
						t.Fatalf("prod SSE payload leaked internal detail: %q", env.Error.Message)
					}
				} else {
					if !strings.Contains(env.Error.Message, internalNeedle) {
						t.Fatalf("non-prod SSE payload should preserve redacted detail, got %q", env.Error.Message)
					}
				}
				if strings.Contains(env.Error.Message, secretKey) {
					t.Fatalf("SSE payload leaked secret key: %q", env.Error.Message)
				}

				recs := spy.snapshot()
				if len(recs) != 1 || !strings.Contains(recs[0].Message, internalNeedle) || strings.Contains(recs[0].Message, secretKey) {
					t.Fatalf("expected backend error record to retain redacted internal detail, got %+v", recs)
				}
			})
		}
	}

	// Verify 4xx business errors remain intact in production mode.
	prodHandler := &AIHandler{baseHandler: newBaseHandler(nil, true)}
	businessCases := []struct {
		name     string
		err      error
		wantCode string
		wantMsg  string
	}{
		{
			name:     "BYOK_REQUIRED",
			err:      ai.ErrBYOKRequired,
			wantCode: "BYOK_REQUIRED",
			wantMsg:  "当前学校或角色今日平台 AI Token 配额已用尽，请明日再试或在设置中配置自有 API Key（BYOK）。",
		},
		{
			name:     "EXAM_LOCKED",
			err:      apierror.Forbidden("EXAM_LOCKED", "考试进行期间已临时锁定 AI 助手"),
			wantCode: "EXAM_LOCKED",
			wantMsg:  "考试进行期间已临时锁定 AI 助手",
		},
	}
	for _, tc := range businessCases {
		t.Run("business_4xx/"+tc.name, func(t *testing.T) {
			code, msg, isInternal := resolveSSEStreamErrorDetail(tc.err, secretKey)
			if code != tc.wantCode || isInternal {
				t.Fatalf("expected business error (%s, internal=false), got (%s, internal=%v)", tc.wantCode, code, isInternal)
			}
			gotClientMsg := prodHandler.sseClientErrorMessage(msg, isInternal)
			if gotClientMsg != tc.wantMsg {
				t.Fatalf("expected prod 4xx message %q preserved, got %q", tc.wantMsg, gotClientMsg)
			}
		})
	}
}

func TestAgentSSEEndpoint_ProductionConverges5xxAndPreserves4xx(t *testing.T) {
	gin.SetMode(gin.TestMode)

	runCase := func(t *testing.T, isProd bool, streamErr error, reqID string) (sseErrorEnvelope, []observability.ServerErrorRecord) {
		t.Helper()
		logBuf := &handlerSyncBuffer{}
		observability.InitLogger("production", "info", logBuf)

		rt := &failingAgentStreamRuntime{
			stubAgentStreamRuntime: *newStubAgentStreamRuntime(),
			failUpdateErr:          streamErr,
		}
		spy := &handlerSpyRecorder{}
		h := &AgentHandler{
			baseHandler:          newBaseHandler(nil, isProd),
			streamRuntime:        rt,
			sseKeepAliveInterval: 10 * time.Second,
			sseReconcileInterval: 10 * time.Second,
		}
		h.SetErrorRecorder(spy)

		r := gin.New()
		r.Use(observability.RequestIDMiddleware(), observability.AccessLogMiddleware())
		r.GET("/api/agent/runs/:runId/events", func(c *gin.Context) {
			c.Set(auth.ContextUserKey, &auth.AuthUser{
				ID:       "usr_student_1",
				Role:     "student",
				SchoolID: "sch_agent_1",
			})
			h.streamRunEvents(c)
		})

		req := httptest.NewRequest(http.MethodGet, "/api/agent/runs/agrun_err_1/events?afterSeq=0", nil)
		req.Header.Set("Accept", "text/event-stream")
		req.Header.Set("X-Request-ID", reqID)
		w := httptest.NewRecorder()

		done := make(chan struct{})
		go func() {
			defer close(done)
			r.ServeHTTP(w, req)
		}()

		time.Sleep(25 * time.Millisecond)
		rt.notifyCh <- struct{}{}

		select {
		case <-done:
		case <-time.After(2 * time.Second):
			t.Fatal("timed out waiting for agent SSE stream to terminate on error")
		}

		return extractSSEErrorEnvelope(t, w.Body.String()), spy.snapshot()
	}

	t.Run("prod 5xx converges client message while preserving redacted server record", func(t *testing.T) {
		env, recs := runCase(t, true, errors.New("pq: fatal internal db socket reset for sk-1234567890abcdef"), "req-agent-prod-500")
		if env.Error.Code != "INTERNAL_ERROR" || env.Error.RequestID != "req-agent-prod-500" {
			t.Fatalf("unexpected agent SSE error envelope: %+v", env)
		}
		if env.Error.Message != "服务暂时不可用，请稍后重试。" {
			t.Fatalf("expected generic prod message, got %q", env.Error.Message)
		}
		if len(recs) != 1 || !strings.Contains(recs[0].Message, "fatal internal db socket reset") || strings.Contains(recs[0].Message, "sk-1234567890abcdef") {
			t.Fatalf("expected server record to retain redacted detail, got %+v", recs)
		}
	})

	t.Run("dev 5xx preserves redacted detail", func(t *testing.T) {
		env, _ := runCase(t, false, errors.New("pq: fatal internal db socket reset for sk-1234567890abcdef"), "req-agent-dev-500")
		if !strings.Contains(env.Error.Message, "fatal internal db socket reset") || strings.Contains(env.Error.Message, "sk-1234567890abcdef") {
			t.Fatalf("expected dev SSE message to contain redacted detail, got %q", env.Error.Message)
		}
	})

	t.Run("prod 4xx business error preserves original message", func(t *testing.T) {
		env, _ := runCase(t, true, agent.NewGuardError(http.StatusForbidden, "EXAM_LOCKED", "考试锁定期间禁止访问智能体流"), "req-agent-prod-403")
		if env.Error.Code != "EXAM_LOCKED" || env.Error.Message != "考试锁定期间禁止访问智能体流" {
			t.Fatalf("expected prod 4xx message preserved, got %+v", env)
		}
	})
}
