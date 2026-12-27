package ai

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
)

const DefaultAnthropicMaxTokens = 4096

// AnthropicProvider implements ProviderAdapter for Anthropic Claude Messages API.
type AnthropicProvider struct {
	apiKey           string
	baseURL          string
	defaultModel     string
	defaultMaxTokens int
	client           *http.Client
	retryPolicy      *RetryPolicy
}

func resolveDefaultAnthropicMaxTokensFromEnv() int {
	if v := parsePositiveIntEnv("AI_ANTHROPIC_MAX_TOKENS", 0); v > 0 {
		return v
	}
	if v := parsePositiveIntEnv("ANTHROPIC_MAX_TOKENS", 0); v > 0 {
		return v
	}
	return DefaultAnthropicMaxTokens
}

func NewAnthropicProvider(cfg config.AIConfig, client *http.Client) *AnthropicProvider {
	baseURL := NormalizeBaseURL(cfg.AnthropicBaseURL)
	if baseURL == "" {
		baseURL = config.DefaultAnthropicBaseURL
	}
	model := strings.TrimSpace(cfg.AnthropicModel)
	if model == "" {
		model = config.DefaultAnthropicModel
	}
	return &AnthropicProvider{
		apiKey:           strings.TrimSpace(cfg.AnthropicAPIKey),
		baseURL:          baseURL,
		defaultModel:     model,
		defaultMaxTokens: resolveDefaultAnthropicMaxTokensFromEnv(),
		client:           client,
	}
}

func (p *AnthropicProvider) ID() ProviderID     { return ProviderAnthropic }
func (p *AnthropicProvider) Name() string       { return "Anthropic Claude" }
func (p *AnthropicProvider) Mode() string       { return "external-api" }
func (p *AnthropicProvider) DefaultModel() string { return p.defaultModel }
func (p *AnthropicProvider) Capabilities() ProviderCapabilities {
	return ProviderCapabilities{
		Chat:             true,
		Streaming:        true,
		SystemPrompt:     true,
		MaxContextTokens: 200000,
		ToolCalling:      true,
		StructuredOutput: true,
		Vision:           true,
	}
}
func (p *AnthropicProvider) IsConfigured() bool { return p.apiKey != "" }
func (p *AnthropicProvider) isCustomEndpoint(baseURL string) bool {
	return isCustomBaseURL(baseURL, p.baseURL)
}
func (p *AnthropicProvider) IsConfiguredForRequest(apiKey, baseURL string) bool {
	if p.isCustomEndpoint(baseURL) {
		return strings.TrimSpace(apiKey) != ""
	}
	return strings.TrimSpace(apiKey) != "" || p.apiKey != ""
}
func (p *AnthropicProvider) GetStatus(isDefault bool) ProviderStatus {
	return buildProviderStatus(p, isDefault, "API key configured", "ANTHROPIC_API_KEY is not set")
}

func appendAnthropicUserBlocks(out []map[string]any, newBlocks ...any) []map[string]any {
	if len(out) > 0 && out[len(out)-1]["role"] == "user" {
		switch prev := out[len(out)-1]["content"].(type) {
		case []any:
			out[len(out)-1]["content"] = append(prev, newBlocks...)
			return out
		case string:
			blocks := make([]any, 0, 1+len(newBlocks))
			if prev != "" {
				blocks = append(blocks, map[string]any{"type": "text", "text": prev})
			}
			blocks = append(blocks, newBlocks...)
			out[len(out)-1]["content"] = blocks
			return out
		}
	}
	return append(out, map[string]any{
		"role":    "user",
		"content": newBlocks,
	})
}

func serializeAnthropicMessages(messages []Message) []map[string]any {
	out := make([]map[string]any, 0, len(messages))
	for _, m := range messages {
		if m.Role == "system" {
			continue
		}
		if m.Role == "tool" {
			block := map[string]any{
				"type":        "tool_result",
				"tool_use_id": m.ToolCallID,
				"content":     m.Content,
			}
			out = appendAnthropicUserBlocks(out, block)
			continue
		}
		if m.Role == "assistant" && len(m.ToolCalls) > 0 {
			blocks := make([]any, 0, len(m.ToolCalls)+1)
			if m.Content != "" {
				blocks = append(blocks, map[string]any{"type": "text", "text": m.Content})
			}
			for _, tc := range m.ToolCalls {
				blocks = append(blocks, map[string]any{
					"type":  "tool_use",
					"id":    tc.ID,
					"name":  tc.Name,
					"input": tc.Arguments,
				})
			}
			out = append(out, map[string]any{
				"role":    "assistant",
				"content": blocks,
			})
			continue
		}
		if m.Role == "user" {
			if imgURLs := m.EffectiveImageDataURLs(); len(imgURLs) > 0 {
				blocks := make([]any, 0, len(imgURLs)+1)
				for _, imgURL := range imgURLs {
					if mimeType, b64Data, ok := ParseImageDataURL(imgURL); ok {
						blocks = append(blocks, map[string]any{
							"type": "image",
							"source": map[string]any{
								"type":       "base64",
								"media_type": mimeType,
								"data":       b64Data,
							},
						})
					}
				}
				if len(blocks) > 0 {
					if m.Content != "" {
						blocks = append(blocks, map[string]any{"type": "text", "text": m.Content})
					}
					out = appendAnthropicUserBlocks(out, blocks...)
					continue
				}
			}
			if len(out) > 0 && out[len(out)-1]["role"] == "user" {
				out = appendAnthropicUserBlocks(out, map[string]any{"type": "text", "text": m.Content})
				continue
			}
			out = append(out, map[string]any{
				"role":    "user",
				"content": m.Content,
			})
			continue
		}
		out = append(out, map[string]any{
			"role":    "assistant",
			"content": m.Content,
		})
	}
	return out
}

func (p *AnthropicProvider) resolveMaxTokens(req ChatRequest) int {
	if req.MaxTokens > 0 {
		return req.MaxTokens
	}
	if p.defaultMaxTokens > 0 {
		return p.defaultMaxTokens
	}
	return DefaultAnthropicMaxTokens
}

func (p *AnthropicProvider) buildBody(req ChatRequest, model string, stream bool) map[string]any {
	var sysParts []string
	for _, m := range req.Messages {
		if m.Role == "system" && strings.TrimSpace(m.Content) != "" {
			sysParts = append(sysParts, m.Content)
		}
	}
	body := map[string]any{
		"model":      model,
		"max_tokens": p.resolveMaxTokens(req),
		"messages":   serializeAnthropicMessages(req.Messages),
	}
	if req.Temperature != nil {
		body["temperature"] = *req.Temperature
	}
	if strings.EqualFold(strings.TrimSpace(req.ResponseFormat), "json_object") ||
		strings.EqualFold(strings.TrimSpace(req.ResponseFormat), "json_schema") {
		sysParts = append(sysParts, "Output strictly valid JSON matching the requested schema with no surrounding markdown or commentary.")
	}
	if len(sysParts) > 0 {
		body["system"] = strings.Join(sysParts, "\n\n")
	}
	if stream {
		body["stream"] = true
	}
	if len(req.Tools) > 0 {
		tools := make([]map[string]any, 0, len(req.Tools))
		for _, t := range req.Tools {
			tools = append(tools, map[string]any{
				"name":         t.Name,
				"description":  t.Description,
				"input_schema": t.Parameters,
			})
		}
		body["tools"] = tools
		if req.ToolChoice != nil {
			switch tc := req.ToolChoice.(type) {
			case string:
				switch tc {
				case "auto":
					body["tool_choice"] = map[string]any{"type": "auto"}
				case "required":
					body["tool_choice"] = map[string]any{"type": "any"}
				case "none":
					body["tool_choice"] = map[string]any{"type": "none"}
				}
			case map[string]any:
				if name, ok := tc["name"].(string); ok && name != "" {
					body["tool_choice"] = map[string]any{"type": "tool", "name": name}
				}
			}
		}
	}
	return body
}

func (p *AnthropicProvider) resolveEndpoint(req ChatRequest) (apiKey, model, endpoint string, err error) {
	baseURL := p.baseURL
	customEndpoint := p.isCustomEndpoint(req.BaseURL)
	if strings.TrimSpace(req.BaseURL) != "" {
		baseURL = NormalizeBaseURL(req.BaseURL)
	}
	apiKey = strings.TrimSpace(req.APIKey)
	if customEndpoint {
		if apiKey == "" {
			return "", "", "", ErrCustomEndpointRequiresAPIKey
		}
	} else if apiKey == "" {
		apiKey = p.apiKey
	}
	if apiKey == "" {
		return "", "", "", fmt.Errorf("ANTHROPIC_API_KEY is not configured")
	}
	model = strings.TrimSpace(req.Model)
	if model == "" {
		model = p.defaultModel
	}
	endpoint = baseURL
	if !strings.HasSuffix(endpoint, "/messages") {
		endpoint = endpoint + "/messages"
	}
	return apiKey, model, endpoint, nil
}

func (p *AnthropicProvider) Chat(ctx context.Context, req ChatRequest) (InvocationResult, error) {
	apiKey, model, endpoint, err := p.resolveEndpoint(req)
	if err != nil {
		return InvocationResult{}, err
	}

	var data struct {
		StopReason string `json:"stop_reason"`
		Content    []struct {
			Type  string `json:"type"`
			Text  string `json:"text"`
			ID    string `json:"id"`
			Name  string `json:"name"`
			Input any    `json:"input"`
		} `json:"content"`
		Usage struct {
			InputTokens              int `json:"input_tokens"`
			OutputTokens             int `json:"output_tokens"`
			CacheReadInputTokens     int `json:"cache_read_input_tokens"`
			CacheCreationInputTokens int `json:"cache_creation_input_tokens"`
		} `json:"usage"`
	}
	if err := doAIJSONRequest(ctx, aiHTTPRequest{
		Client:   p.client,
		Endpoint: endpoint,
		Body:     p.buildBody(req, model, false),
		Headers: map[string]string{
			"x-api-key":         apiKey,
			"anthropic-version": "2023-06-01",
		},
		Secret:       apiKey,
		ExtraSecrets: []string{p.apiKey},
		ErrorLabel:   "Anthropic API error",
		Retry:        p.retryPolicy,
	}, &data); err != nil {
		return InvocationResult{}, err
	}

	var textParts []string
	var toolCalls []ToolCall
	for i, blk := range data.Content {
		switch blk.Type {
		case "text":
			textParts = append(textParts, blk.Text)
		case "tool_use":
			name := strings.TrimSpace(blk.Name)
			if name == "" {
				continue
			}
			args, rawArgs := parseToolCallArgs(blk.Input)
			id := strings.TrimSpace(blk.ID)
			if id == "" {
				id = fmt.Sprintf("anthropic_tc_%d_%s", i, RandomHex(4))
			}
			toolCalls = append(toolCalls, ToolCall{
				ID:           id,
				Name:         name,
				Arguments:    args,
				RawArguments: rawArgs,
			})
		}
	}

	reply := strings.TrimSpace(strings.Join(textParts, ""))
	if reply == "" && len(toolCalls) == 0 {
		return InvocationResult{}, fmt.Errorf("Anthropic returned an empty response")
	}

	finishReason := mapAnthropicStopReason(data.StopReason, len(toolCalls) > 0)

	totalTokens := data.Usage.InputTokens + data.Usage.CacheCreationInputTokens + data.Usage.CacheReadInputTokens + data.Usage.OutputTokens
	res := buildInvocationResult(
		reply,
		model,
		req.Messages,
		data.Usage.InputTokens,
		data.Usage.OutputTokens,
		totalTokens,
		toolCalls,
		finishReason,
	)
	if minTotal := res.PromptTokens + data.Usage.CacheCreationInputTokens + data.Usage.CacheReadInputTokens + res.CompletionTokens; res.TotalTokens < minTotal {
		res.TotalTokens = minTotal
	}
	res.CachedTokens = data.Usage.CacheReadInputTokens
	res.CacheCreationTokens = data.Usage.CacheCreationInputTokens
	return res, nil
}

func (p *AnthropicProvider) ChatStream(ctx context.Context, req ChatRequest, onDelta DeltaCallback) (InvocationResult, error) {
	streamStartedAt := time.Now()
	apiKey, model, endpoint, err := p.resolveEndpoint(req)
	if err != nil {
		return InvocationResult{}, err
	}

	resp, err := doAIStreamRequest(ctx, aiHTTPRequest{
		Client:   p.client,
		Endpoint: endpoint,
		Body:     p.buildBody(req, model, true),
		Headers: map[string]string{
			"x-api-key":         apiKey,
			"anthropic-version": "2023-06-01",
		},
		Secret:       apiKey,
		ExtraSecrets: []string{p.apiKey},
		ErrorLabel:   "Anthropic API error",
		Retry:        p.retryPolicy,
	})
	if err != nil {
		return InvocationResult{}, err
	}
	defer resp.Body.Close()

	type streamedAnthropicToolCall struct {
		id           string
		name         string
		initialInput any
		partialJSON  strings.Builder
	}
	streamedToolCalls := make(map[int]*streamedAnthropicToolCall)

	secrets := collectRequestSecrets(apiKey, []string{p.apiKey})
	var sb strings.Builder
	var inputTokens, outputTokens int
	var cachedTokens, cacheCreationTokens int
	var upstreamTTFTMs, clientTTFTMs int64
	rawStopReason := ""
	err = consumeSSEStream(ctx, resp.Body, "Anthropic stream error", func(eventType, dataStr string) error {
		var evt struct {
			Type  string `json:"type"`
			Index int    `json:"index"`
			Error *struct {
				Type    string `json:"type"`
				Message string `json:"message"`
			} `json:"error"`
			ContentBlock *struct {
				Type  string `json:"type"`
				ID    string `json:"id"`
				Name  string `json:"name"`
				Input any    `json:"input"`
			} `json:"content_block"`
			Delta *struct {
				Type        string `json:"type"`
				Text        string `json:"text"`
				PartialJSON string `json:"partial_json"`
				StopReason  string `json:"stop_reason"`
			} `json:"delta"`
			Message *struct {
				Usage *struct {
					InputTokens              int `json:"input_tokens"`
					CacheReadInputTokens     int `json:"cache_read_input_tokens"`
					CacheCreationInputTokens int `json:"cache_creation_input_tokens"`
				} `json:"usage"`
			} `json:"message"`
			Usage *struct {
				InputTokens              int `json:"input_tokens"`
				OutputTokens             int `json:"output_tokens"`
				CacheReadInputTokens     int `json:"cache_read_input_tokens"`
				CacheCreationInputTokens int `json:"cache_creation_input_tokens"`
			} `json:"usage"`
		}
		if err := json.Unmarshal([]byte(dataStr), &evt); err != nil {
			if strings.EqualFold(eventType, "error") {
				return fmt.Errorf("Anthropic stream error: %s", SanitizeSecrets(dataStr, secrets...))
			}
			return nil
		}
		if evt.Type == "error" || strings.EqualFold(eventType, "error") || evt.Error != nil {
			msg := dataStr
			if evt.Error != nil && strings.TrimSpace(evt.Error.Message) != "" {
				if evt.Error.Type != "" {
					msg = fmt.Sprintf("%s: %s", evt.Error.Type, evt.Error.Message)
				} else {
					msg = evt.Error.Message
				}
			}
			return fmt.Errorf("Anthropic stream error: %s", SanitizeSecrets(msg, secrets...))
		}
		if upstreamTTFTMs == 0 {
			upstreamTTFTMs = elapsedTTFTMs(streamStartedAt)
		}
		switch evt.Type {
		case "message_start":
			if evt.Message != nil && evt.Message.Usage != nil {
				inputTokens = evt.Message.Usage.InputTokens
				if evt.Message.Usage.CacheReadInputTokens > 0 {
					cachedTokens = evt.Message.Usage.CacheReadInputTokens
				}
				if evt.Message.Usage.CacheCreationInputTokens > 0 {
					cacheCreationTokens = evt.Message.Usage.CacheCreationInputTokens
				}
			}
		case "content_block_start":
			if evt.ContentBlock != nil && evt.ContentBlock.Type == "tool_use" {
				entry, ok := streamedToolCalls[evt.Index]
				if !ok {
					entry = &streamedAnthropicToolCall{}
					streamedToolCalls[evt.Index] = entry
				}
				if evt.ContentBlock.ID != "" {
					entry.id = evt.ContentBlock.ID
				}
				if evt.ContentBlock.Name != "" {
					entry.name = evt.ContentBlock.Name
				}
				if evt.ContentBlock.Input != nil {
					entry.initialInput = evt.ContentBlock.Input
				}
			}
		case "content_block_delta":
			if evt.Delta != nil {
				if evt.Delta.Type == "input_json_delta" || evt.Delta.PartialJSON != "" {
					entry, ok := streamedToolCalls[evt.Index]
					if !ok {
						entry = &streamedAnthropicToolCall{}
						streamedToolCalls[evt.Index] = entry
					}
					if evt.Delta.PartialJSON != "" {
						entry.partialJSON.WriteString(evt.Delta.PartialJSON)
					}
				} else if evt.Delta.Text != "" {
					sb.WriteString(evt.Delta.Text)
					if onDelta != nil && len(streamedToolCalls) == 0 {
						if clientTTFTMs == 0 {
							clientTTFTMs = elapsedTTFTMs(streamStartedAt)
						}
						onDelta(evt.Delta.Text)
					}
				}
			}
		case "message_delta":
			if evt.Delta != nil && evt.Delta.StopReason != "" {
				rawStopReason = evt.Delta.StopReason
			}
			if evt.Usage != nil {
				if evt.Usage.InputTokens > 0 {
					inputTokens = evt.Usage.InputTokens
				}
				outputTokens = evt.Usage.OutputTokens
				if evt.Usage.CacheReadInputTokens > 0 {
					cachedTokens = evt.Usage.CacheReadInputTokens
				}
				if evt.Usage.CacheCreationInputTokens > 0 {
					cacheCreationTokens = evt.Usage.CacheCreationInputTokens
				}
			}
		}
		return nil
	})
	ttftMs := clientTTFTMs
	if ttftMs == 0 {
		ttftMs = upstreamTTFTMs
	}
	buildStreamedToolCalls := func(allowPartial bool) []ToolCall {
		if len(streamedToolCalls) == 0 {
			return nil
		}
		indices := make([]int, 0, len(streamedToolCalls))
		for idx := range streamedToolCalls {
			indices = append(indices, idx)
		}
		slices.Sort(indices)
		var out []ToolCall
		for _, idx := range indices {
			entry := streamedToolCalls[idx]
			name := strings.TrimSpace(entry.name)
			partialJSON := strings.TrimSpace(entry.partialJSON.String())
			if name == "" && (!allowPartial || (partialJSON == "" && entry.initialInput == nil)) {
				continue
			}
			var (
				args    map[string]any
				rawArgs string
			)
			if partialJSON != "" {
				args, rawArgs = parseToolCallArgs(partialJSON)
			} else if entry.initialInput != nil {
				args, rawArgs = parseToolCallArgs(entry.initialInput)
			} else {
				args = map[string]any{}
			}
			id := strings.TrimSpace(entry.id)
			if id == "" {
				id = fmt.Sprintf("anthropic_tc_%d_%s", idx, RandomHex(4))
			}
			out = append(out, ToolCall{
				ID:           id,
				Name:         name,
				Arguments:    args,
				RawArguments: rawArgs,
			})
		}
		return out
	}

	if err != nil {
		partialReply := strings.TrimSpace(sb.String())
		partialToolCalls := buildStreamedToolCalls(true)
		if partialReply != "" || inputTokens > 0 || outputTokens > 0 || cachedTokens > 0 || cacheCreationTokens > 0 || ttftMs > 0 || len(partialToolCalls) > 0 {
			effectiveTotal := inputTokens + cacheCreationTokens + cachedTokens + outputTokens
			if outputTokens <= 0 && (partialReply != "" || len(partialToolCalls) > 0) {
				effectiveTotal = 0
			}
			partial := buildInvocationResult(partialReply, model, req.Messages, inputTokens, outputTokens, effectiveTotal, partialToolCalls, "")
			if minTotal := partial.PromptTokens + cacheCreationTokens + cachedTokens + partial.CompletionTokens; partial.TotalTokens < minTotal {
				partial.TotalTokens = minTotal
			}
			partial.TTFTMs = ttftMs
			partial.UpstreamTTFTMs = upstreamTTFTMs
			partial.ClientTTFTMs = clientTTFTMs
			partial.CachedTokens = cachedTokens
			partial.CacheCreationTokens = cacheCreationTokens
			return partial, err
		}
		return InvocationResult{}, err
	}

	toolCalls := buildStreamedToolCalls(false)

	reply := strings.TrimSpace(sb.String())
	if reply == "" && len(toolCalls) == 0 {
		return InvocationResult{}, fmt.Errorf("Anthropic returned an empty response")
	}
	finishReason := mapAnthropicStopReason(rawStopReason, len(toolCalls) > 0)
	totalTokens := inputTokens + cacheCreationTokens + cachedTokens + outputTokens
	res := buildInvocationResult(reply, model, req.Messages, inputTokens, outputTokens, totalTokens, toolCalls, finishReason)
	if minTotal := res.PromptTokens + cacheCreationTokens + cachedTokens + res.CompletionTokens; res.TotalTokens < minTotal {
		res.TotalTokens = minTotal
	}
	res.TTFTMs = ttftMs
	res.UpstreamTTFTMs = upstreamTTFTMs
	res.ClientTTFTMs = clientTTFTMs
	res.CachedTokens = cachedTokens
	res.CacheCreationTokens = cacheCreationTokens
	return res, nil
}

func mapAnthropicStopReason(raw string, hasToolCalls bool) string {
	switch raw {
	case "tool_use":
		return "tool_calls"
	case "max_tokens":
		return "length"
	case "refusal":
		return "content_filter"
	default:
		if hasToolCalls {
			return "tool_calls"
		}
		return "stop"
	}
}
