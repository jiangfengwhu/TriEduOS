package eval

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"maps"
	"net/http"
	"strings"
	"sync"

	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
)

type evalSampleIDContextKey struct{}

// WithSampleID attaches the active evaluation sample ID to ctx so OfflineReplayTransport
// can route deterministic responses and capture outbound messages per sample safely under concurrency.
func WithSampleID(ctx context.Context, sampleID string) context.Context {
	return context.WithValue(ctx, evalSampleIDContextKey{}, sampleID)
}

func sampleIDFromContext(ctx context.Context) string {
	if ctx == nil {
		return ""
	}
	if v, ok := ctx.Value(evalSampleIDContextKey{}).(string); ok {
		return v
	}
	return ""
}

// OfflineReplayTransport is a zero-network http.RoundTripper implementing an OpenAI-compatible
// /chat/completions endpoint in memory. It lets the evaluation runner exercise the real
// ai.Registry -> injectK12SystemPrompt -> OpenAIProvider -> structured JSON parsing pipeline
// with 100% determinism and zero external API keys or network calls.
type OfflineReplayTransport struct {
	mu           sync.RWMutex
	replies      map[string]string
	capturedMsgs map[string][]ai.Message
	modelName    string
}

// NewOfflineReplayTransport constructs an OfflineReplayTransport with sampleID -> reply mappings.
func NewOfflineReplayTransport(replies map[string]string) *OfflineReplayTransport {
	copied := make(map[string]string, len(replies))
	maps.Copy(copied, replies)
	return &OfflineReplayTransport{
		replies:      copied,
		capturedMsgs: make(map[string][]ai.Message),
		modelName:    "triedu-k12-eval-replay-v1",
	}
}

// CapturedMessages returns a copy of the outbound messages sent by ai.Registry for sampleID.
func (t *OfflineReplayTransport) CapturedMessages(sampleID string) []ai.Message {
	t.mu.RLock()
	defer t.mu.RUnlock()
	msgs := t.capturedMsgs[sampleID]
	if len(msgs) == 0 {
		return nil
	}
	out := make([]ai.Message, len(msgs))
	copy(out, msgs)
	return out
}

// RoundTrip satisfies http.RoundTripper without opening any network socket.
func (t *OfflineReplayTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	sampleID := sampleIDFromContext(req.Context())

	var parsedReq struct {
		Model    string `json:"model"`
		Messages []struct {
			Role    string `json:"role"`
			Content any    `json:"content"`
		} `json:"messages"`
	}
	if req.Body != nil {
		bodyBytes, err := io.ReadAll(req.Body)
		_ = req.Body.Close()
		if err == nil && len(bodyBytes) > 0 {
			_ = json.Unmarshal(bodyBytes, &parsedReq)
		}
	}

	captured := make([]ai.Message, 0, len(parsedReq.Messages))
	for _, m := range parsedReq.Messages {
		contentStr := ""
		switch v := m.Content.(type) {
		case string:
			contentStr = v
		default:
			if b, err := json.Marshal(v); err == nil {
				contentStr = string(b)
			}
		}
		captured = append(captured, ai.Message{
			Role:    m.Role,
			Content: contentStr,
		})
	}

	t.mu.Lock()
	if sampleID != "" {
		t.capturedMsgs[sampleID] = captured
	}
	reply, ok := t.replies[sampleID]
	t.mu.Unlock()

	if !ok {
		return nil, fmt.Errorf("offline replay transport: no replay fixture registered for sample %q", sampleID)
	}

	model := t.modelName
	if strings.TrimSpace(parsedReq.Model) != "" {
		model = parsedReq.Model
	}

	payload := map[string]any{
		"id":    "evalcmpl_" + sampleID,
		"model": model,
		"choices": []map[string]any{
			{
				"index": 0,
				"message": map[string]any{
					"role":    "assistant",
					"content": reply,
				},
				"finish_reason": "stop",
			},
		},
		"usage": map[string]any{
			"prompt_tokens":     ai.EstimatePromptTokens(captured),
			"completion_tokens": ai.EstimateTokens(reply),
			"total_tokens":      ai.EstimatePromptTokens(captured) + ai.EstimateTokens(reply),
		},
	}
	rawResp, err := json.Marshal(payload)
	if err != nil {
		return nil, err
	}

	return &http.Response{
		StatusCode: http.StatusOK,
		Status:     "200 OK",
		Header:     http.Header{"Content-Type": []string{"application/json"}},
		Body:       io.NopCloser(bytes.NewReader(rawResp)),
		Request:    req,
	}, nil
}

// NewOfflineReplayRegistry creates a real ai.Registry wired to an in-memory OfflineReplayTransport.
func NewOfflineReplayRegistry(replies map[string]string) (*ai.Registry, *OfflineReplayTransport) {
	transport := NewOfflineReplayTransport(replies)
	client := &http.Client{Transport: transport}
	reg := ai.NewRegistry(config.AIConfig{
		DefaultProvider: "openai",
		OpenAIAPIKey:    "sk-eval-offline-deterministic",
		OpenAIBaseURL:   "http://127.0.0.1/eval-offline/v1",
		OpenAIModel:     transport.modelName,
	}, client)
	return reg, transport
}

// OfflineReplayAdapter implements ai.ProviderAdapter directly for callers that wish to test
// against the unified ProviderAdapter interface without going through HTTP serialization.
type OfflineReplayAdapter struct {
	mu      sync.RWMutex
	replies map[string]string
}

var _ ai.ProviderAdapter = (*OfflineReplayAdapter)(nil)

func NewOfflineReplayAdapter(replies map[string]string) *OfflineReplayAdapter {
	copied := make(map[string]string, len(replies))
	maps.Copy(copied, replies)
	return &OfflineReplayAdapter{replies: copied}
}

func (a *OfflineReplayAdapter) ID() ai.ProviderID                       { return ai.ProviderCustom }
func (a *OfflineReplayAdapter) Name() string                            { return "TriEduOS Offline Eval Replay Adapter" }
func (a *OfflineReplayAdapter) Mode() string                            { return "offline-replay" }
func (a *OfflineReplayAdapter) DefaultModel() string                    { return "triedu-k12-eval-replay-v1" }
func (a *OfflineReplayAdapter) IsConfigured() bool                      { return true }
func (a *OfflineReplayAdapter) IsConfiguredForRequest(_, _ string) bool { return true }
func (a *OfflineReplayAdapter) Capabilities() ai.ProviderCapabilities {
	return ai.ProviderCapabilities{
		Chat:             true,
		Streaming:        true,
		SystemPrompt:     true,
		MaxContextTokens: 16384,
		StructuredOutput: true,
	}
}
func (a *OfflineReplayAdapter) GetStatus(isDefault bool) ai.ProviderStatus {
	return ai.ProviderStatus{
		ID:           a.ID(),
		Name:         a.Name(),
		Model:        a.DefaultModel(),
		Configured:   true,
		Healthy:      true,
		IsDefault:    isDefault,
		Mode:         a.Mode(),
		Capabilities: a.Capabilities(),
		Reason:       "Deterministic offline K12 evaluation replay adapter",
	}
}

func (a *OfflineReplayAdapter) Chat(ctx context.Context, req ai.ChatRequest) (ai.InvocationResult, error) {
	sampleID := sampleIDFromContext(ctx)
	a.mu.RLock()
	reply, ok := a.replies[sampleID]
	a.mu.RUnlock()
	if !ok {
		return ai.InvocationResult{}, fmt.Errorf("offline replay adapter: missing fixture for sample %q", sampleID)
	}
	pt := ai.EstimatePromptTokens(req.Messages)
	ct := ai.EstimateTokens(reply)
	return ai.InvocationResult{
		Reply:            reply,
		Model:            a.DefaultModel(),
		PromptTokens:     pt,
		CompletionTokens: ct,
		TotalTokens:      pt + ct,
		FinishReason:     "stop",
	}, nil
}

func (a *OfflineReplayAdapter) ChatStream(ctx context.Context, req ai.ChatRequest, onDelta ai.DeltaCallback) (ai.InvocationResult, error) {
	res, err := a.Chat(ctx, req)
	if err != nil {
		return ai.InvocationResult{}, err
	}
	ai.EmitTextInChunks(ctx, res.Reply, 24, onDelta)
	return res, nil
}
