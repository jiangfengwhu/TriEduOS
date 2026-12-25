package ai

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
)

func newMockOpenAIServer(t *testing.T, replyText string, expectedAuthHeader string) *httptest.Server {
	t.Helper()
	return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if expectedAuthHeader != "" && r.Header.Get("Authorization") != expectedAuthHeader {
			w.WriteHeader(http.StatusUnauthorized)
			_, _ = w.Write([]byte(`{"error":{"message":"invalid key: ` + r.Header.Get("Authorization") + `"}}`))
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"id":    "chatcmpl-test",
			"model": "gpt-4o-mini",
			"choices": []map[string]any{
				{
					"index": 0,
					"message": map[string]any{
						"role":    "assistant",
						"content": replyText,
					},
					"finish_reason": "stop",
				},
			},
			"usage": map[string]any{
				"prompt_tokens":     10,
				"completion_tokens": 5,
				"total_tokens":      15,
			},
		})
	}))
}

func TestRegistry_SchoolRoutingPriorityAndDegradationMetadata(t *testing.T) {
	cleanup := EnableLoopbackForTest()
	defer cleanup()

	schoolServer := newMockOpenAIServer(t, "REPLY_FROM_SCHOOL_CONFIG", "Bearer sk-school-secret-1111")
	defer schoolServer.Close()

	envServer := newMockOpenAIServer(t, "REPLY_FROM_ENV_CONFIG", "Bearer sk-env-secret-2222")
	defer envServer.Close()

	byokServer := newMockOpenAIServer(t, "REPLY_FROM_BYOK_OVERRIDE", "Bearer sk-byok-secret-3333")
	defer byokServer.Close()

	reg := NewRegistry(config.AIConfig{
		DefaultProvider: "openai",
		OpenAIAPIKey:    "sk-env-secret-2222",
		OpenAIBaseURL:   envServer.URL,
		OpenAIModel:     "gpt-4o-mini",
	}, schoolServer.Client())

	reg.SetSchoolConfigResolver(func(_ context.Context, schoolID string) (*SchoolAIConfig, error) {
		if schoolID == "school_alpha" {
			return &SchoolAIConfig{
				SchoolID: "school_alpha",
				Provider: ProviderOpenAI,
				BaseURL:  schoolServer.URL,
				Model:    "gpt-4o-mini",
				APIKey:   "sk-school-secret-1111",
			}, nil
		}
		return nil, nil
	})

	// 1. 优先级 1：显式请求凭据覆盖 > 学校级配置 > 环境变量
	ctxAlpha := WithCallMeta(context.Background(), CallMeta{SchoolID: "school_alpha", Role: "teacher"})
	byokResp, err := reg.Chat(ctxAlpha, ChatRequest{
		Provider: ProviderOpenAI,
		APIKey:   "sk-byok-secret-3333",
		BaseURL:  byokServer.URL,
		Messages: []Message{{Role: "user", Content: "hi"}},
	})
	if err != nil {
		t.Fatalf("BYOK override Chat failed: %v", err)
	}
	if byokResp.Reply != "REPLY_FROM_BYOK_OVERRIDE" || byokResp.Degraded || byokResp.UsedFallback {
		t.Fatalf("expected BYOK override reply without degradation, got reply=%q degraded=%v", byokResp.Reply, byokResp.Degraded)
	}

	// 2. 优先级 2：学校级已启用加密配置 > 服务端环境变量（即使学生未传 apiKey）
	schoolResp, err := reg.Chat(ctxAlpha, ChatRequest{
		Provider: ProviderOpenAI,
		Messages: []Message{{Role: "user", Content: "hi"}},
	})
	if err != nil {
		t.Fatalf("School config Chat failed: %v", err)
	}
	if schoolResp.Reply != "REPLY_FROM_SCHOOL_CONFIG" || schoolResp.Degraded || schoolResp.UsedFallback {
		t.Fatalf("expected school config reply without degradation, got reply=%q degraded=%v", schoolResp.Reply, schoolResp.Degraded)
	}

	// 3. 租户隔离 + 优先级 3：School Beta 未配置学校密钥，应回退到服务端环境变量而非复用 School Alpha 密钥
	ctxBeta := WithCallMeta(context.Background(), CallMeta{SchoolID: "school_beta", Role: "student"})
	envResp, err := reg.Chat(ctxBeta, ChatRequest{
		Provider: ProviderOpenAI,
		Messages: []Message{{Role: "user", Content: "hi"}},
	})
	if err != nil {
		t.Fatalf("Env fallback Chat failed: %v", err)
	}
	if envResp.Reply != "REPLY_FROM_ENV_CONFIG" || envResp.Degraded || envResp.UsedFallback {
		t.Fatalf("expected env config reply for school_beta, got reply=%q degraded=%v", envResp.Reply, envResp.Degraded)
	}

	// 4. 优先级 4：无学校配置且无服务端环境变量 -> 显式 Mock 降级并返回可观测降级元数据
	emptyReg := NewRegistry(config.AIConfig{DefaultProvider: "openai"}, nil)
	mockResp, err := emptyReg.Chat(ctxBeta, ChatRequest{
		Provider: ProviderOpenAI,
		Messages: []Message{{Role: "user", Content: "请帮我讲解一次函数"}},
	})
	if err != nil {
		t.Fatalf("Mock fallback Chat failed: %v", err)
	}
	if !mockResp.Degraded || !mockResp.UsedFallback {
		t.Fatalf("expected Degraded=true and UsedFallback=true, got degraded=%v usedFallback=%v", mockResp.Degraded, mockResp.UsedFallback)
	}
	if mockResp.Provider != ProviderMock || strings.TrimSpace(mockResp.DegradeReason) == "" {
		t.Fatalf("expected provider=mock and non-empty DegradeReason, got provider=%q reason=%q", mockResp.Provider, mockResp.DegradeReason)
	}
}

func TestRegistry_SchoolAPIKeyNeverLeakedInErrors(t *testing.T) {
	cleanup := EnableLoopbackForTest()
	defer cleanup()

	secretKey := "sk-school-ultra-secret-9999"
	errServer := newMockOpenAIServer(t, "unused", "Bearer sk-different-key")
	defer errServer.Close()

	reg := NewRegistry(config.AIConfig{DefaultProvider: "openai"}, errServer.Client())
	reg.SetSchoolConfigResolver(func(_ context.Context, schoolID string) (*SchoolAIConfig, error) {
		return &SchoolAIConfig{
			SchoolID: schoolID,
			Provider: ProviderOpenAI,
			BaseURL:  errServer.URL,
			Model:    "gpt-4o-mini",
			APIKey:   secretKey,
		}, nil
	})

	ctx := WithCallMeta(context.Background(), CallMeta{SchoolID: "school_alpha", Role: "student"})
	_, err := reg.Chat(ctx, ChatRequest{
		Provider: ProviderOpenAI,
		Messages: []Message{{Role: "user", Content: "test"}},
	})
	if err == nil {
		t.Fatalf("expected upstream 401 error")
	}
	if strings.Contains(err.Error(), secretKey) {
		t.Fatalf("school API key leaked in error message: %s", err.Error())
	}
}
