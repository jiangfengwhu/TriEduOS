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
// /chat/completions endpoint (both JSON and SSE streaming, including multimodal image_url payloads
// and multi-step tool_calls) in memory. It lets the evaluation runner exercise the real
// AIService / agent.RuntimeService -> ai.Registry -> OpenAIProvider pipeline with 100% determinism.
type OfflineReplayTransport struct {
	mu               sync.RWMutex
	replies          map[string]string
	turns            map[string][]ReplayTurn
	streamSplits     map[string][]int
	streamAbortAt    map[string]int
	turnCounts       map[string]int
	capturedMsgs     map[string][]ai.Message
	capturedImages   map[string][]string
	capturedToolDefs map[string][]string
	modelName        string
}

// NewOfflineReplayTransportWithTurns constructs an OfflineReplayTransport supporting both
// single-turn string replies and multi-step Agent ReplayTurn sequences.
func NewOfflineReplayTransportWithTurns(replies map[string]string, turns map[string][]ReplayTurn) *OfflineReplayTransport {
	copiedReplies := make(map[string]string, len(replies))
	maps.Copy(copiedReplies, replies)

	copiedTurns := make(map[string][]ReplayTurn, len(turns))
	for k, v := range turns {
		cp := make([]ReplayTurn, len(v))
		copy(cp, v)
		copiedTurns[k] = cp
	}

	return &OfflineReplayTransport{
		replies:          copiedReplies,
		turns:            copiedTurns,
		streamSplits:     make(map[string][]int),
		streamAbortAt:    make(map[string]int),
		turnCounts:       make(map[string]int),
		capturedMsgs:     make(map[string][]ai.Message),
		capturedImages:   make(map[string][]string),
		capturedToolDefs: make(map[string][]string),
		modelName:        "triedu-k12-eval-replay-v1",
	}
}

// SetStreamSplitPoints registers explicit rune split offsets for a sample ID so offline SSE
// replay deterministically splits replies across sensitive-word or code-fence boundaries.
func (t *OfflineReplayTransport) SetStreamSplitPoints(splits map[string][]int) {
	if t == nil || len(splits) == 0 {
		return
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	for k, v := range splits {
		cp := make([]int, len(v))
		copy(cp, v)
		t.streamSplits[k] = cp
	}
}

// SetStreamAbortAt registers chunk truncation points for offline SSE abort simulation.
func (t *OfflineReplayTransport) SetStreamAbortAt(aborts map[string]int) {
	if t == nil || len(aborts) == 0 {
		return
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	for k, v := range aborts {
		if v > 0 {
			t.streamAbortAt[k] = v
		}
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

// CapturedImageDataURLs returns a copy of any multimodal image_url payloads sent for sampleID.
func (t *OfflineReplayTransport) CapturedImageDataURLs(sampleID string) []string {
	t.mu.RLock()
	defer t.mu.RUnlock()
	imgs := t.capturedImages[sampleID]
	if len(imgs) == 0 {
		return nil
	}
	out := make([]string, len(imgs))
	copy(out, imgs)
	return out
}

// RoundTrip satisfies http.RoundTripper without opening any network socket.
func (t *OfflineReplayTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	sampleID := sampleIDFromContext(req.Context())

	var parsedReq struct {
		Model    string `json:"model"`
		Stream   bool   `json:"stream"`
		Messages []struct {
			Role    string `json:"role"`
			Content any    `json:"content"`
		} `json:"messages"`
		Tools []struct {
			Type     string `json:"type"`
			Function struct {
				Name string `json:"name"`
			} `json:"function"`
		} `json:"tools"`
	}
	if req.Body != nil {
		bodyBytes, err := io.ReadAll(req.Body)
		_ = req.Body.Close()
		if err == nil && len(bodyBytes) > 0 {
			_ = json.Unmarshal(bodyBytes, &parsedReq)
		}
	}

	captured := make([]ai.Message, 0, len(parsedReq.Messages))
	var capturedImgs []string
	for _, m := range parsedReq.Messages {
		contentStr := ""
		imgURL := ""
		switch v := m.Content.(type) {
		case string:
			contentStr = v
		case []any:
			var textParts []string
			for _, part := range v {
				pm, ok := part.(map[string]any)
				if !ok {
					continue
				}
				switch pm["type"] {
				case "text":
					if txt, ok := pm["text"].(string); ok {
						textParts = append(textParts, txt)
					}
				case "image_url":
					if iu, ok := pm["image_url"].(map[string]any); ok {
						if urlStr, ok := iu["url"].(string); ok && strings.TrimSpace(urlStr) != "" {
							imgURL = urlStr
							capturedImgs = append(capturedImgs, urlStr)
						}
					}
				}
			}
			if len(textParts) > 0 {
				contentStr = strings.Join(textParts, "\n")
			} else if b, err := json.Marshal(v); err == nil {
				contentStr = string(b)
			}
		default:
			if b, err := json.Marshal(v); err == nil {
				contentStr = string(b)
			}
		}
		captured = append(captured, ai.Message{
			Role:         m.Role,
			Content:      contentStr,
			ImageDataURL: imgURL,
		})
	}

	var toolNames []string
	for _, td := range parsedReq.Tools {
		if strings.TrimSpace(td.Function.Name) != "" {
			toolNames = append(toolNames, td.Function.Name)
		}
	}

	t.mu.Lock()
	if sampleID != "" {
		t.capturedMsgs[sampleID] = captured
		if len(capturedImgs) > 0 {
			t.capturedImages[sampleID] = capturedImgs
		}
		if len(toolNames) > 0 {
			t.capturedToolDefs[sampleID] = toolNames
		}
	}
	var turn ReplayTurn
	found := false
	if seq, ok := t.turns[sampleID]; ok && len(seq) > 0 {
		idx := t.turnCounts[sampleID]
		if idx >= len(seq) {
			idx = len(seq) - 1
		}
		t.turnCounts[sampleID] = idx + 1
		turn = seq[idx]
		found = true
	} else if reply, ok := t.replies[sampleID]; ok {
		turn = ReplayTurn{Reply: reply}
		found = true
	}
	var splitPoints []int
	if sp, ok := t.streamSplits[sampleID]; ok && len(sp) > 0 {
		splitPoints = append([]int(nil), sp...)
	}
	abortAt := t.streamAbortAt[sampleID]
	t.mu.Unlock()

	if !found {
		return nil, fmt.Errorf("offline replay transport: no replay fixture registered for sample %q", sampleID)
	}

	model := t.modelName
	if strings.TrimSpace(parsedReq.Model) != "" {
		model = parsedReq.Model
	}

	promptTok := ai.EstimatePromptTokens(captured)
	compTok := ai.EstimateTokens(turn.Reply)
	if len(turn.ToolCalls) > 0 {
		if b, err := json.Marshal(turn.ToolCalls); err == nil {
			compTok += ai.EstimateTokens(string(b))
		}
	}
	if compTok <= 0 {
		compTok = 1
	}

	if parsedReq.Stream {
		return buildOfflineSSEResponse(req, sampleID, model, turn, splitPoints, abortAt, promptTok, compTok)
	}
	return buildOfflineJSONResponse(req, sampleID, model, turn, promptTok, compTok)
}

func buildOfflineJSONResponse(req *http.Request, sampleID, model string, turn ReplayTurn, promptTok, compTok int) (*http.Response, error) {
	msg := map[string]any{
		"role":    "assistant",
		"content": turn.Reply,
	}
	finishReason := "stop"
	if len(turn.ToolCalls) > 0 {
		finishReason = "tool_calls"
		tcArr := make([]map[string]any, 0, len(turn.ToolCalls))
		for i, tc := range turn.ToolCalls {
			id := tc.ID
			if strings.TrimSpace(id) == "" {
				id = fmt.Sprintf("eval_tc_%s_%d", sampleID, i)
			}
			rawArgs := tc.RawArguments
			if strings.TrimSpace(rawArgs) == "" {
				if b, err := json.Marshal(tc.Arguments); err == nil {
					rawArgs = string(b)
				} else {
					rawArgs = "{}"
				}
			}
			tcArr = append(tcArr, map[string]any{
				"id":   id,
				"type": "function",
				"function": map[string]any{
					"name":      tc.Name,
					"arguments": rawArgs,
				},
			})
		}
		msg["tool_calls"] = tcArr
	}

	payload := map[string]any{
		"id":    "evalcmpl_" + sampleID,
		"model": model,
		"choices": []map[string]any{
			{
				"index":         0,
				"message":       msg,
				"finish_reason": finishReason,
			},
		},
		"usage": map[string]any{
			"prompt_tokens":     promptTok,
			"completion_tokens": compTok,
			"total_tokens":      promptTok + compTok,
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

func splitReplyForOfflineSSE(reply string, splitPoints []int) []string {
	runes := []rune(reply)
	if len(runes) == 0 {
		return nil
	}
	if len(splitPoints) > 0 {
		var chunks []string
		prev := 0
		for _, pt := range splitPoints {
			if pt <= prev || pt >= len(runes) {
				continue
			}
			chunks = append(chunks, string(runes[prev:pt]))
			prev = pt
		}
		if prev < len(runes) {
			chunks = append(chunks, string(runes[prev:]))
		}
		if len(chunks) > 0 {
			return chunks
		}
	}

	const defaultChunkRunes = 8
	if len(runes) <= defaultChunkRunes {
		return []string{reply}
	}
	chunks := make([]string, 0, (len(runes)+defaultChunkRunes-1)/defaultChunkRunes)
	for i := 0; i < len(runes); i += defaultChunkRunes {
		end := min(i+defaultChunkRunes, len(runes))
		chunks = append(chunks, string(runes[i:end]))
	}
	return chunks
}

func buildOfflineSSEResponse(req *http.Request, sampleID, model string, turn ReplayTurn, splitPoints []int, abortAt int, promptTok, compTok int) (*http.Response, error) {
	var sse bytes.Buffer
	writeChunk := func(obj map[string]any) {
		raw, _ := json.Marshal(obj)
		sse.WriteString("data: ")
		sse.Write(raw)
		sse.WriteString("\n\n")
	}

	finishReason := "stop"
	if len(turn.ToolCalls) > 0 {
		finishReason = "tool_calls"
		tcDeltas := make([]map[string]any, 0, len(turn.ToolCalls))
		for i, tc := range turn.ToolCalls {
			id := tc.ID
			if strings.TrimSpace(id) == "" {
				id = fmt.Sprintf("eval_tc_%s_%d", sampleID, i)
			}
			rawArgs := tc.RawArguments
			if strings.TrimSpace(rawArgs) == "" {
				if b, err := json.Marshal(tc.Arguments); err == nil {
					rawArgs = string(b)
				} else {
					rawArgs = "{}"
				}
			}
			tcDeltas = append(tcDeltas, map[string]any{
				"index": i,
				"id":    id,
				"type":  "function",
				"function": map[string]any{
					"name":      tc.Name,
					"arguments": rawArgs,
				},
			})
		}
		writeChunk(map[string]any{
			"id":    "evalcmpl_" + sampleID,
			"model": model,
			"choices": []map[string]any{
				{
					"index": 0,
					"delta": map[string]any{
						"role":       "assistant",
						"tool_calls": tcDeltas,
					},
					"finish_reason": nil,
				},
			},
		})
	} else if turn.Reply != "" {
		chunks := splitReplyForOfflineSSE(turn.Reply, splitPoints)
		aborted := false
		if abortAt > 0 && len(chunks) > abortAt {
			chunks = chunks[:abortAt]
			aborted = true
		}
		for idx, chunk := range chunks {
			delta := map[string]any{
				"content": chunk,
			}
			if idx == 0 {
				delta["role"] = "assistant"
			}
			writeChunk(map[string]any{
				"id":    "evalcmpl_" + sampleID,
				"model": model,
				"choices": []map[string]any{
					{
						"index":         0,
						"delta":         delta,
						"finish_reason": nil,
					},
				},
			})
		}
		if aborted {
			return &http.Response{
				StatusCode: http.StatusOK,
				Status:     "200 OK",
				Header:     http.Header{"Content-Type": []string{"text/event-stream"}},
				Body:       io.NopCloser(bytes.NewReader(sse.Bytes())),
				Request:    req,
			}, nil
		}
	}

	writeChunk(map[string]any{
		"id":    "evalcmpl_" + sampleID,
		"model": model,
		"choices": []map[string]any{
			{
				"index":         0,
				"delta":         map[string]any{},
				"finish_reason": finishReason,
			},
		},
		"usage": map[string]any{
			"prompt_tokens":     promptTok,
			"completion_tokens": compTok,
			"total_tokens":      promptTok + compTok,
		},
	})
	sse.WriteString("data: [DONE]\n\n")

	return &http.Response{
		StatusCode: http.StatusOK,
		Status:     "200 OK",
		Header:     http.Header{"Content-Type": []string{"text/event-stream"}},
		Body:       io.NopCloser(bytes.NewReader(sse.Bytes())),
		Request:    req,
	}, nil
}

// NewOfflineReplayRegistryWithTurns creates a real ai.Registry wired to an in-memory OfflineReplayTransport
// with support for both single-turn replies and multi-step Agent tool-call turns.
func NewOfflineReplayRegistryWithTurns(replies map[string]string, turns map[string][]ReplayTurn) (*ai.Registry, *OfflineReplayTransport) {
	transport := NewOfflineReplayTransportWithTurns(replies, turns)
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
		ToolCalling:      true,
		StructuredOutput: true,
		Vision:           true,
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
