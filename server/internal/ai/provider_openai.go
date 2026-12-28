package ai

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
)

func serializeOpenAIMessages(messages []Message) []map[string]any {
	out := make([]map[string]any, 0, len(messages))
	for _, m := range messages {
		if m.Role == "assistant" && len(m.ToolCalls) > 0 {
			tcs := make([]map[string]any, 0, len(m.ToolCalls))
			for _, tc := range m.ToolCalls {
				args := tc.RawArguments
				if args == "" {
					if b, err := json.Marshal(tc.Arguments); err == nil {
						args = string(b)
					} else {
						args = "{}"
					}
				}
				tcs = append(tcs, map[string]any{
					"id":   tc.ID,
					"type": "function",
					"function": map[string]any{
						"name":      tc.Name,
						"arguments": args,
					},
				})
			}
			var content any = m.Content
			if m.Content == "" {
				content = nil
			}
			out = append(out, map[string]any{
				"role":       "assistant",
				"content":    content,
				"tool_calls": tcs,
			})
			continue
		}

		if m.Role == "tool" {
			item := map[string]any{
				"role":         "tool",
				"tool_call_id": m.ToolCallID,
				"content":      m.Content,
			}
			if m.ToolName != "" {
				item["name"] = m.ToolName
			}
			out = append(out, item)
			continue
		}

		if imgURLs := m.EffectiveImageDataURLs(); len(imgURLs) > 0 {
			parts := make([]map[string]any, 0, len(imgURLs)+1)
			if m.Content != "" {
				parts = append(parts, map[string]any{"type": "text", "text": m.Content})
			}
			for _, imgURL := range imgURLs {
				parts = append(parts, map[string]any{
					"type":      "image_url",
					"image_url": map[string]string{"url": imgURL},
				})
			}
			out = append(out, map[string]any{
				"role":    m.Role,
				"content": parts,
			})
			continue
		}

		out = append(out, map[string]any{
			"role":    m.Role,
			"content": m.Content,
		})
	}
	return out
}

func serializeOpenAITools(tools []ToolDefinition) []map[string]any {
	out := make([]map[string]any, 0, len(tools))
	for _, t := range tools {
		out = append(out, map[string]any{
			"type": "function",
			"function": map[string]any{
				"name":        t.Name,
				"description": t.Description,
				"parameters":  t.Parameters,
			},
		})
	}
	return out
}

func serializeOpenAIToolChoice(choice any) any {
	if choice == nil {
		return nil
	}
	if s, ok := choice.(string); ok {
		return s
	}
	if m, ok := choice.(map[string]any); ok {
		if name, ok := m["name"].(string); ok && name != "" {
			return map[string]any{
				"type":     "function",
				"function": map[string]any{"name": name},
			}
		}
	}
	return choice
}

func mapOpenAIFinishReason(raw string, hasToolCalls bool) string {
	switch raw {
	case "tool_calls", "function_call":
		return "tool_calls"
	case "length":
		return "length"
	case "content_filter":
		return "content_filter"
	case "stop":
		if hasToolCalls {
			return "tool_calls"
		}
		return "stop"
	default:
		if hasToolCalls {
			return "tool_calls"
		}
		return "stop"
	}
}

type openAICompatParams struct {
	Client            *http.Client
	BaseURL           string
	APIKey            string
	ExtraSecrets      []string
	Model             string
	Messages          []Message
	Tools             []ToolDefinition
	ToolChoice        any
	MaxTokens         int
	Temperature       *float64
	ResponseFormat    string
	JSONSchema        map[string]any
	Retry             *RetryPolicy
	ErrorLabel        string
	EmptyReplyMessage string
}

func resolveOpenAITemperature(t *float64) float64 {
	if t != nil {
		return *t
	}
	return 0.4
}

func applyOpenAIResponseFormat(bodyMap map[string]any, responseFormat string, jsonSchema map[string]any) bool {
	switch strings.ToLower(strings.TrimSpace(responseFormat)) {
	case "json_object":
		bodyMap["response_format"] = map[string]any{"type": "json_object"}
		return true
	case "json_schema":
		if len(jsonSchema) > 0 {
			bodyMap["response_format"] = map[string]any{
				"type":        "json_schema",
				"json_schema": jsonSchema,
			}
			return true
		}
		bodyMap["response_format"] = map[string]any{"type": "json_object"}
		return true
	default:
		return false
	}
}

func isUpstreamBadRequest(err error) bool {
	httpErr, ok := errors.AsType[*UpstreamHTTPError](err)
	return ok && httpErr.StatusCode == http.StatusBadRequest
}

type openAIUsagePayload struct {
	PromptTokens        int `json:"prompt_tokens"`
	CompletionTokens    int `json:"completion_tokens"`
	TotalTokens         int `json:"total_tokens"`
	PromptTokensDetails *struct {
		CachedTokens int `json:"cached_tokens"`
	} `json:"prompt_tokens_details"`
	CompletionTokensDetails *struct {
		ReasoningTokens int `json:"reasoning_tokens"`
	} `json:"completion_tokens_details"`
}

func (u openAIUsagePayload) details() (cachedTokens, reasoningTokens int) {
	if u.PromptTokensDetails != nil && u.PromptTokensDetails.CachedTokens > 0 {
		cachedTokens = u.PromptTokensDetails.CachedTokens
	}
	if u.CompletionTokensDetails != nil && u.CompletionTokensDetails.ReasoningTokens > 0 {
		reasoningTokens = u.CompletionTokensDetails.ReasoningTokens
	}
	return cachedTokens, reasoningTokens
}

func invokeOpenAICompatibleChat(ctx context.Context, p openAICompatParams) (InvocationResult, error) {
	endpoint := p.BaseURL
	if !strings.HasSuffix(endpoint, "/chat/completions") {
		endpoint = endpoint + "/chat/completions"
	}

	bodyMap := map[string]any{
		"model":       p.Model,
		"messages":    serializeOpenAIMessages(p.Messages),
		"temperature": resolveOpenAITemperature(p.Temperature),
	}
	if p.MaxTokens > 0 {
		bodyMap["max_tokens"] = p.MaxTokens
	}
	hasResponseFormat := applyOpenAIResponseFormat(bodyMap, p.ResponseFormat, p.JSONSchema)
	if len(p.Tools) > 0 {
		bodyMap["tools"] = serializeOpenAITools(p.Tools)
		if p.ToolChoice != nil {
			bodyMap["tool_choice"] = serializeOpenAIToolChoice(p.ToolChoice)
		}
	}

	var headers map[string]string
	if p.APIKey != "" {
		headers = map[string]string{"Authorization": "Bearer " + p.APIKey}
	}

	var parsed struct {
		Choices []struct {
			FinishReason string `json:"finish_reason"`
			Message      struct {
				Content   string `json:"content"`
				ToolCalls []struct {
					ID       string `json:"id"`
					Type     string `json:"type"`
					Function struct {
						Name      string `json:"name"`
						Arguments any    `json:"arguments"`
					} `json:"function"`
				} `json:"tool_calls"`
			} `json:"message"`
		} `json:"choices"`
		Usage openAIUsagePayload `json:"usage"`
	}
	reqCfg := aiHTTPRequest{
		Client:       p.Client,
		Endpoint:     endpoint,
		Body:         bodyMap,
		Headers:      headers,
		Secret:       p.APIKey,
		ExtraSecrets: p.ExtraSecrets,
		ErrorLabel:   p.ErrorLabel,
		Retry:        p.Retry,
	}
	if err := doAIJSONRequest(ctx, reqCfg, &parsed); err != nil {
		// Safe compatibility fallback: some OpenAI-compatible relays reject response_format with HTTP 400.
		if hasResponseFormat && isUpstreamBadRequest(err) && !IsContextLengthExceededError(err) {
			delete(bodyMap, "response_format")
			reqCfg.Body = bodyMap
			if retryErr := doAIJSONRequest(ctx, reqCfg, &parsed); retryErr != nil {
				return InvocationResult{}, retryErr
			}
		} else {
			return InvocationResult{}, err
		}
	}

	var reply string
	var finishReason string
	var toolCalls []ToolCall
	if len(parsed.Choices) > 0 {
		ch := parsed.Choices[0]
		reply = strings.TrimSpace(ch.Message.Content)
		finishReason = ch.FinishReason
		for i, tc := range ch.Message.ToolCalls {
			name := strings.TrimSpace(tc.Function.Name)
			if name == "" {
				continue
			}
			args, rawArgs := parseToolCallArgs(tc.Function.Arguments)
			id := strings.TrimSpace(tc.ID)
			if id == "" {
				id = fmt.Sprintf("openai_tc_%d_%s", i, RandomHex(4))
			}
			toolCalls = append(toolCalls, ToolCall{
				ID:           id,
				Name:         name,
				Arguments:    args,
				RawArguments: rawArgs,
			})
		}
	}

	if reply == "" && len(toolCalls) == 0 {
		return InvocationResult{}, fmt.Errorf("%s", p.EmptyReplyMessage)
	}

	cachedTokens, reasoningTokens := parsed.Usage.details()
	res := buildInvocationResult(
		reply,
		p.Model,
		p.Messages,
		parsed.Usage.PromptTokens,
		parsed.Usage.CompletionTokens,
		parsed.Usage.TotalTokens,
		toolCalls,
		mapOpenAIFinishReason(finishReason, len(toolCalls) > 0),
	)
	res.CachedTokens = cachedTokens
	res.ReasoningTokens = reasoningTokens
	return res, nil
}

func invokeOpenAICompatibleChatStream(ctx context.Context, p openAICompatParams, onDelta DeltaCallback) (InvocationResult, error) {
	streamStartedAt := time.Now()
	endpoint := p.BaseURL
	if !strings.HasSuffix(endpoint, "/chat/completions") {
		endpoint = endpoint + "/chat/completions"
	}

	bodyMap := map[string]any{
		"model":       p.Model,
		"messages":    serializeOpenAIMessages(p.Messages),
		"temperature": resolveOpenAITemperature(p.Temperature),
		"stream":      true,
		"stream_options": map[string]any{
			"include_usage": true,
		},
	}
	hasStreamOptions := true
	streamOptionsDegraded := false
	if p.MaxTokens > 0 {
		bodyMap["max_tokens"] = p.MaxTokens
	}
	hasResponseFormat := applyOpenAIResponseFormat(bodyMap, p.ResponseFormat, p.JSONSchema)
	if len(p.Tools) > 0 {
		bodyMap["tools"] = serializeOpenAITools(p.Tools)
		if p.ToolChoice != nil {
			bodyMap["tool_choice"] = serializeOpenAIToolChoice(p.ToolChoice)
		}
	}
	var headers map[string]string
	if p.APIKey != "" {
		headers = map[string]string{"Authorization": "Bearer " + p.APIKey}
	}

	streamReqCfg := aiHTTPRequest{
		Client:       p.Client,
		Endpoint:     endpoint,
		Body:         bodyMap,
		Headers:      headers,
		Secret:       p.APIKey,
		ExtraSecrets: p.ExtraSecrets,
		ErrorLabel:   p.ErrorLabel,
		Retry:        p.Retry,
	}
	resp, err := doAIStreamRequest(ctx, streamReqCfg)
	if err != nil && isUpstreamBadRequest(err) && !IsContextLengthExceededError(err) {
		if hasStreamOptions {
			delete(bodyMap, "stream_options")
			hasStreamOptions = false
			streamOptionsDegraded = true
			streamReqCfg.Body = bodyMap
			resp, err = doAIStreamRequest(ctx, streamReqCfg)
		}
		if err != nil && hasResponseFormat && isUpstreamBadRequest(err) && !IsContextLengthExceededError(err) {
			delete(bodyMap, "response_format")
			hasResponseFormat = false
			streamReqCfg.Body = bodyMap
			resp, err = doAIStreamRequest(ctx, streamReqCfg)
		}
	}
	if err != nil {
		return InvocationResult{}, err
	}
	defer resp.Body.Close()

	secrets := collectRequestSecrets(p.APIKey, p.ExtraSecrets)

	// If upstream ignored stream:true and returned application/json, handle gracefully.
	ct := strings.ToLower(resp.Header.Get("Content-Type"))
	if strings.Contains(ct, "application/json") {
		rawBody, err := io.ReadAll(io.LimitReader(resp.Body, maxJSONResponseBytes))
		if err != nil {
			return InvocationResult{}, err
		}
		var parsed struct {
			Error *struct {
				Message string `json:"message"`
				Type    string `json:"type"`
				Code    any    `json:"code"`
			} `json:"error"`
			Choices []struct {
				FinishReason string `json:"finish_reason"`
				Message      struct {
					Content   string `json:"content"`
					ToolCalls []struct {
						ID       string `json:"id"`
						Type     string `json:"type"`
						Function struct {
							Name      string `json:"name"`
							Arguments any    `json:"arguments"`
						} `json:"function"`
					} `json:"tool_calls"`
				} `json:"message"`
			} `json:"choices"`
			Usage openAIUsagePayload `json:"usage"`
		}
		if err := json.Unmarshal(rawBody, &parsed); err == nil {
			if parsed.Error != nil && strings.TrimSpace(parsed.Error.Message) != "" {
				return InvocationResult{}, fmt.Errorf("%s: %s", p.ErrorLabel, SanitizeSecrets(parsed.Error.Message, secrets...))
			}
			if len(parsed.Choices) > 0 {
				ch := parsed.Choices[0]
				reply := strings.TrimSpace(ch.Message.Content)
				var toolCalls []ToolCall
				for i, tc := range ch.Message.ToolCalls {
					name := strings.TrimSpace(tc.Function.Name)
					if name == "" {
						continue
					}
					args, rawArgs := parseToolCallArgs(tc.Function.Arguments)
					id := strings.TrimSpace(tc.ID)
					if id == "" {
						id = fmt.Sprintf("openai_tc_%d_%s", i, RandomHex(4))
					}
					toolCalls = append(toolCalls, ToolCall{
						ID:           id,
						Name:         name,
						Arguments:    args,
						RawArguments: rawArgs,
					})
				}
				if reply != "" || len(toolCalls) > 0 {
					upstreamTTFTMs := elapsedTTFTMs(streamStartedAt)
					var clientTTFTMs int64
					if reply != "" && len(toolCalls) == 0 {
						clientTTFTMs = upstreamTTFTMs
						EmitTextInChunks(ctx, reply, 24, onDelta)
					}
					ttftMs := clientTTFTMs
					if ttftMs == 0 {
						ttftMs = upstreamTTFTMs
					}
					cachedTokens, reasoningTokens := parsed.Usage.details()
					res := buildInvocationResult(
						reply,
						p.Model,
						p.Messages,
						parsed.Usage.PromptTokens,
						parsed.Usage.CompletionTokens,
						parsed.Usage.TotalTokens,
						toolCalls,
						mapOpenAIFinishReason(ch.FinishReason, len(toolCalls) > 0),
					)
					res.TTFTMs = ttftMs
					res.UpstreamTTFTMs = upstreamTTFTMs
					res.ClientTTFTMs = clientTTFTMs
					res.CachedTokens = cachedTokens
					res.ReasoningTokens = reasoningTokens
					if streamOptionsDegraded {
						res.IsEstimated = true
					}
					return res, nil
				}
			}
		}
		return InvocationResult{}, fmt.Errorf("%s", p.EmptyReplyMessage)
	}

	type streamedToolCall struct {
		id   string
		name string
		args strings.Builder
	}
	streamedToolCalls := make(map[int]*streamedToolCall)

	var sb strings.Builder
	var promptTokens, completionTokens, totalTokens int
	var cachedTokens, reasoningTokens int
	var upstreamTTFTMs, clientTTFTMs int64
	rawFinishReason := ""
	err = consumeSSEStream(ctx, resp.Body, p.ErrorLabel+" stream error", func(eventType, data string) error {
		var chunk struct {
			Error *struct {
				Message string `json:"message"`
				Type    string `json:"type"`
				Code    any    `json:"code"`
			} `json:"error"`
			Choices []struct {
				FinishReason string `json:"finish_reason"`
				Delta        struct {
					Content   string `json:"content"`
					ToolCalls []struct {
						Index    int    `json:"index"`
						ID       string `json:"id"`
						Function struct {
							Name      string `json:"name"`
							Arguments string `json:"arguments"`
						} `json:"function"`
					} `json:"tool_calls"`
				} `json:"delta"`
			} `json:"choices"`
			Usage *openAIUsagePayload `json:"usage"`
		}
		if err := json.Unmarshal([]byte(data), &chunk); err != nil {
			if strings.EqualFold(eventType, "error") {
				return fmt.Errorf("%s stream error: %s", p.ErrorLabel, SanitizeSecrets(data, secrets...))
			}
			return nil
		}
		if chunk.Error != nil {
			msg := strings.TrimSpace(chunk.Error.Message)
			if msg == "" {
				msg = data
			}
			return fmt.Errorf("%s stream error: %s", p.ErrorLabel, SanitizeSecrets(msg, secrets...))
		}
		if strings.EqualFold(eventType, "error") {
			return fmt.Errorf("%s stream error: %s", p.ErrorLabel, SanitizeSecrets(data, secrets...))
		}
		if upstreamTTFTMs == 0 {
			upstreamTTFTMs = elapsedTTFTMs(streamStartedAt)
		}
		if chunk.Usage != nil {
			promptTokens = chunk.Usage.PromptTokens
			completionTokens = chunk.Usage.CompletionTokens
			totalTokens = chunk.Usage.TotalTokens
			cTok, rTok := chunk.Usage.details()
			if cTok > 0 {
				cachedTokens = cTok
			}
			if rTok > 0 {
				reasoningTokens = rTok
			}
		}
		if len(chunk.Choices) > 0 {
			ch := chunk.Choices[0]
			if ch.FinishReason != "" {
				rawFinishReason = ch.FinishReason
			}
			for _, tc := range ch.Delta.ToolCalls {
				entry, ok := streamedToolCalls[tc.Index]
				if !ok {
					entry = &streamedToolCall{}
					streamedToolCalls[tc.Index] = entry
				}
				if tc.ID != "" {
					entry.id = tc.ID
				}
				if tc.Function.Name != "" {
					entry.name += tc.Function.Name
				}
				if tc.Function.Arguments != "" {
					entry.args.WriteString(tc.Function.Arguments)
				}
			}
			if ch.Delta.Content != "" {
				delta := ch.Delta.Content
				sb.WriteString(delta)
				if onDelta != nil && len(streamedToolCalls) == 0 {
					if clientTTFTMs == 0 {
						clientTTFTMs = elapsedTTFTMs(streamStartedAt)
					}
					onDelta(delta)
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
			rawArgStr := strings.TrimSpace(entry.args.String())
			if name == "" && (!allowPartial || rawArgStr == "") {
				continue
			}
			args, rawArgs := parseToolCallArgs(rawArgStr)
			id := strings.TrimSpace(entry.id)
			if id == "" {
				id = fmt.Sprintf("openai_tc_%d_%s", idx, RandomHex(4))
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
		if partialReply != "" || promptTokens > 0 || completionTokens > 0 || totalTokens > 0 || cachedTokens > 0 || reasoningTokens > 0 || ttftMs > 0 || len(partialToolCalls) > 0 {
			effectiveTotal := totalTokens
			if completionTokens <= 0 && (partialReply != "" || len(partialToolCalls) > 0) {
				effectiveTotal = 0
			}
			partial := buildInvocationResult(partialReply, p.Model, p.Messages, promptTokens, completionTokens, effectiveTotal, partialToolCalls, "")
			partial.TTFTMs = ttftMs
			partial.UpstreamTTFTMs = upstreamTTFTMs
			partial.ClientTTFTMs = clientTTFTMs
			partial.CachedTokens = cachedTokens
			partial.ReasoningTokens = reasoningTokens
			if streamOptionsDegraded {
				partial.IsEstimated = true
			}
			return partial, err
		}
		return InvocationResult{}, err
	}

	toolCalls := buildStreamedToolCalls(false)

	reply := strings.TrimSpace(sb.String())
	if reply == "" && len(toolCalls) == 0 {
		return InvocationResult{}, fmt.Errorf("%s", p.EmptyReplyMessage)
	}
	finishReason := mapOpenAIFinishReason(rawFinishReason, len(toolCalls) > 0)
	res := buildInvocationResult(reply, p.Model, p.Messages, promptTokens, completionTokens, totalTokens, toolCalls, finishReason)
	res.TTFTMs = ttftMs
	res.UpstreamTTFTMs = upstreamTTFTMs
	res.ClientTTFTMs = clientTTFTMs
	res.CachedTokens = cachedTokens
	res.ReasoningTokens = reasoningTokens
	if streamOptionsDegraded {
		res.IsEstimated = true
	}
	return res, nil
}

// OpenAIProvider implements ProviderAdapter for OpenAI's Chat Completions API.
type OpenAIProvider struct {
	apiKey       string
	baseURL      string
	defaultModel string
	client       *http.Client
	retryPolicy  *RetryPolicy
}

func NewOpenAIProvider(cfg config.AIConfig, client *http.Client) *OpenAIProvider {
	baseURL := NormalizeBaseURL(cfg.OpenAIBaseURL)
	if baseURL == "" {
		baseURL = config.DefaultOpenAIBaseURL
	}
	model := strings.TrimSpace(cfg.OpenAIModel)
	if model == "" {
		model = config.DefaultOpenAIModel
	}
	return &OpenAIProvider{
		apiKey:       strings.TrimSpace(cfg.OpenAIAPIKey),
		baseURL:      baseURL,
		defaultModel: model,
		client:       client,
	}
}

func (p *OpenAIProvider) ID() ProviderID     { return ProviderOpenAI }
func (p *OpenAIProvider) Name() string       { return "OpenAI" }
func (p *OpenAIProvider) Mode() string       { return "external-api" }
func (p *OpenAIProvider) DefaultModel() string { return p.defaultModel }
func (p *OpenAIProvider) Capabilities() ProviderCapabilities {
	return ProviderCapabilities{
		Chat:             true,
		Streaming:        true,
		SystemPrompt:     true,
		MaxContextTokens: 128000,
		ToolCalling:      true,
		StructuredOutput: true,
		Vision:           true,
	}
}
func (p *OpenAIProvider) IsConfigured() bool { return p.apiKey != "" }
func (p *OpenAIProvider) isCustomEndpoint(baseURL string) bool {
	return isCustomBaseURL(baseURL, p.baseURL)
}
func (p *OpenAIProvider) IsConfiguredForRequest(apiKey, baseURL string) bool {
	if p.isCustomEndpoint(baseURL) {
		return strings.TrimSpace(apiKey) != ""
	}
	return strings.TrimSpace(apiKey) != "" || p.apiKey != ""
}
func (p *OpenAIProvider) GetStatus(isDefault bool) ProviderStatus {
	return buildProviderStatus(p, isDefault, "API key configured", "OPENAI_API_KEY is not set")
}

func (p *OpenAIProvider) resolveParams(req ChatRequest) (openAICompatParams, error) {
	baseURL := p.baseURL
	customEndpoint := p.isCustomEndpoint(req.BaseURL)
	if strings.TrimSpace(req.BaseURL) != "" {
		baseURL = NormalizeBaseURL(req.BaseURL)
	}

	apiKey := strings.TrimSpace(req.APIKey)
	if customEndpoint {
		if apiKey == "" {
			return openAICompatParams{}, ErrCustomEndpointRequiresAPIKey
		}
	} else if apiKey == "" {
		apiKey = p.apiKey
	}
	if apiKey == "" {
		return openAICompatParams{}, fmt.Errorf("OPENAI_API_KEY is not configured")
	}

	model := strings.TrimSpace(req.Model)
	if model == "" {
		model = p.defaultModel
	}
	return openAICompatParams{
		Client:            p.client,
		BaseURL:           baseURL,
		APIKey:            apiKey,
		ExtraSecrets:      []string{p.apiKey},
		Model:             model,
		Messages:          req.Messages,
		Tools:             req.Tools,
		ToolChoice:        req.ToolChoice,
		MaxTokens:         req.MaxTokens,
		Temperature:       req.Temperature,
		ResponseFormat:    req.ResponseFormat,
		JSONSchema:        req.JSONSchema,
		Retry:             p.retryPolicy,
		ErrorLabel:        "OpenAI API error",
		EmptyReplyMessage: "OpenAI returned an empty completion",
	}, nil
}

func (p *OpenAIProvider) Chat(ctx context.Context, req ChatRequest) (InvocationResult, error) {
	params, err := p.resolveParams(req)
	if err != nil {
		return InvocationResult{}, err
	}
	return invokeOpenAICompatibleChat(ctx, params)
}

func (p *OpenAIProvider) ChatStream(ctx context.Context, req ChatRequest, onDelta DeltaCallback) (InvocationResult, error) {
	params, err := p.resolveParams(req)
	if err != nil {
		return InvocationResult{}, err
	}
	return invokeOpenAICompatibleChatStream(ctx, params, onDelta)
}

// CustomOpenAIProvider implements ProviderAdapter for any OpenAI-compatible custom endpoint.
type CustomOpenAIProvider struct {
	apiKey       string
	baseURL      string
	defaultModel string
	client       *http.Client
	retryPolicy  *RetryPolicy
}

func NewCustomOpenAIProvider(cfg config.AIConfig, client *http.Client) *CustomOpenAIProvider {
	model := strings.TrimSpace(cfg.CustomAIModel)
	if model == "" {
		model = config.DefaultCustomAIModel
	}
	return &CustomOpenAIProvider{
		apiKey:       strings.TrimSpace(cfg.CustomAIAPIKey),
		baseURL:      NormalizeBaseURL(cfg.CustomAIBaseURL),
		defaultModel: model,
		client:       client,
	}
}

func (p *CustomOpenAIProvider) ID() ProviderID     { return ProviderCustom }
func (p *CustomOpenAIProvider) Name() string       { return "Custom OpenAI-Compatible" }
func (p *CustomOpenAIProvider) Mode() string       { return "external-api" }
func (p *CustomOpenAIProvider) DefaultModel() string { return p.defaultModel }
func (p *CustomOpenAIProvider) Capabilities() ProviderCapabilities {
	return ProviderCapabilities{
		Chat:             true,
		Streaming:        true,
		SystemPrompt:     true,
		MaxContextTokens: 128000,
		ToolCalling:      true,
		StructuredOutput: true,
		Vision:           true,
	}
}
func (p *CustomOpenAIProvider) IsConfigured() bool { return p.baseURL != "" }
func (p *CustomOpenAIProvider) isCustomEndpoint(baseURL string) bool {
	return isCustomBaseURL(baseURL, p.baseURL)
}
func (p *CustomOpenAIProvider) IsConfiguredForRequest(apiKey, baseURL string) bool {
	if p.isCustomEndpoint(baseURL) {
		return strings.TrimSpace(apiKey) != ""
	}
	return p.baseURL != ""
}
func (p *CustomOpenAIProvider) GetStatus(isDefault bool) ProviderStatus {
	return buildProviderStatus(
		p,
		isDefault,
		"Custom OpenAI-compatible endpoint configured",
		"Configure Base URL & API Key in AI Settings",
	)
}

func (p *CustomOpenAIProvider) resolveParams(req ChatRequest) (openAICompatParams, error) {
	customEndpoint := p.isCustomEndpoint(req.BaseURL)
	baseURL := NormalizeBaseURL(req.BaseURL)
	if baseURL == "" {
		baseURL = p.baseURL
	}
	if baseURL == "" {
		return openAICompatParams{}, fmt.Errorf("Custom provider Base URL is not configured")
	}
	apiKey := strings.TrimSpace(req.APIKey)
	if customEndpoint {
		if apiKey == "" {
			return openAICompatParams{}, ErrCustomEndpointRequiresAPIKey
		}
	} else if apiKey == "" {
		apiKey = p.apiKey
	}
	model := strings.TrimSpace(req.Model)
	if model == "" {
		model = p.defaultModel
	}
	return openAICompatParams{
		Client:            p.client,
		BaseURL:           baseURL,
		APIKey:            apiKey,
		ExtraSecrets:      []string{p.apiKey},
		Model:             model,
		Messages:          req.Messages,
		Tools:             req.Tools,
		ToolChoice:        req.ToolChoice,
		MaxTokens:         req.MaxTokens,
		Temperature:       req.Temperature,
		ResponseFormat:    req.ResponseFormat,
		JSONSchema:        req.JSONSchema,
		Retry:             p.retryPolicy,
		ErrorLabel:        "Custom LLM API error",
		EmptyReplyMessage: "Custom LLM returned an empty completion",
	}, nil
}

func (p *CustomOpenAIProvider) Chat(ctx context.Context, req ChatRequest) (InvocationResult, error) {
	params, err := p.resolveParams(req)
	if err != nil {
		return InvocationResult{}, err
	}
	return invokeOpenAICompatibleChat(ctx, params)
}

func (p *CustomOpenAIProvider) ChatStream(ctx context.Context, req ChatRequest, onDelta DeltaCallback) (InvocationResult, error) {
	params, err := p.resolveParams(req)
	if err != nil {
		return InvocationResult{}, err
	}
	return invokeOpenAICompatibleChatStream(ctx, params, onDelta)
}
