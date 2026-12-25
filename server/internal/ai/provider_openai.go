package ai

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"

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

		if m.ImageDataURL != "" {
			parts := make([]map[string]any, 0, 2)
			if m.Content != "" {
				parts = append(parts, map[string]any{"type": "text", "text": m.Content})
			}
			parts = append(parts, map[string]any{
				"type":      "image_url",
				"image_url": map[string]string{"url": m.ImageDataURL},
			})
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
	Retry             *RetryPolicy
	ErrorLabel        string
	EmptyReplyMessage string
}

func invokeOpenAICompatibleChat(ctx context.Context, p openAICompatParams) (InvocationResult, error) {
	endpoint := p.BaseURL
	if !strings.HasSuffix(endpoint, "/chat/completions") {
		endpoint = endpoint + "/chat/completions"
	}

	bodyMap := map[string]any{
		"model":       p.Model,
		"messages":    serializeOpenAIMessages(p.Messages),
		"temperature": 0.4,
	}
	if p.MaxTokens > 0 {
		bodyMap["max_tokens"] = p.MaxTokens
	}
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
		Usage struct {
			PromptTokens     int `json:"prompt_tokens"`
			CompletionTokens int `json:"completion_tokens"`
			TotalTokens      int `json:"total_tokens"`
		} `json:"usage"`
	}
	if err := doAIJSONRequest(ctx, aiHTTPRequest{
		Client:       p.Client,
		Endpoint:     endpoint,
		Body:         bodyMap,
		Headers:      headers,
		Secret:       p.APIKey,
		ExtraSecrets: p.ExtraSecrets,
		ErrorLabel:   p.ErrorLabel,
		Retry:        p.Retry,
	}, &parsed); err != nil {
		return InvocationResult{}, err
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

	return buildInvocationResult(
		reply,
		p.Model,
		p.Messages,
		parsed.Usage.PromptTokens,
		parsed.Usage.CompletionTokens,
		parsed.Usage.TotalTokens,
		toolCalls,
		mapOpenAIFinishReason(finishReason, len(toolCalls) > 0),
	), nil
}

func invokeOpenAICompatibleChatStream(ctx context.Context, p openAICompatParams, onDelta DeltaCallback) (InvocationResult, error) {
	endpoint := p.BaseURL
	if !strings.HasSuffix(endpoint, "/chat/completions") {
		endpoint = endpoint + "/chat/completions"
	}

	bodyMap := map[string]any{
		"model":       p.Model,
		"messages":    serializeOpenAIMessages(p.Messages),
		"temperature": 0.4,
		"stream":      true,
	}
	if p.MaxTokens > 0 {
		bodyMap["max_tokens"] = p.MaxTokens
	}
	var headers map[string]string
	if p.APIKey != "" {
		headers = map[string]string{"Authorization": "Bearer " + p.APIKey}
	}

	resp, err := doAIStreamRequest(ctx, aiHTTPRequest{
		Client:       p.Client,
		Endpoint:     endpoint,
		Body:         bodyMap,
		Headers:      headers,
		Secret:       p.APIKey,
		ExtraSecrets: p.ExtraSecrets,
		ErrorLabel:   p.ErrorLabel,
		Retry:        p.Retry,
	})
	if err != nil {
		return InvocationResult{}, err
	}
	defer resp.Body.Close()

	// If upstream ignored stream:true and returned application/json, handle gracefully.
	ct := strings.ToLower(resp.Header.Get("Content-Type"))
	if strings.Contains(ct, "application/json") {
		rawBody, err := io.ReadAll(io.LimitReader(resp.Body, maxJSONResponseBytes))
		if err != nil {
			return InvocationResult{}, err
		}
		var parsed struct {
			Choices []struct {
				Message struct {
					Content string `json:"content"`
				} `json:"message"`
			} `json:"choices"`
			Usage struct {
				PromptTokens     int `json:"prompt_tokens"`
				CompletionTokens int `json:"completion_tokens"`
				TotalTokens      int `json:"total_tokens"`
			} `json:"usage"`
		}
		if err := json.Unmarshal(rawBody, &parsed); err == nil && len(parsed.Choices) > 0 {
			reply := strings.TrimSpace(parsed.Choices[0].Message.Content)
			if reply != "" {
				EmitTextInChunks(ctx, reply, 24, onDelta)
				return buildInvocationResult(reply, p.Model, p.Messages, parsed.Usage.PromptTokens, parsed.Usage.CompletionTokens, parsed.Usage.TotalTokens, nil, "stop"), nil
			}
		}
		return InvocationResult{}, fmt.Errorf("%s", p.EmptyReplyMessage)
	}

	var sb strings.Builder
	var promptTokens, completionTokens, totalTokens int
	finishReason := "stop"
	err = consumeSSEStream(ctx, resp.Body, p.ErrorLabel+" stream error", func(data string) {
		var chunk struct {
			Choices []struct {
				FinishReason string `json:"finish_reason"`
				Delta        struct {
					Content string `json:"content"`
				} `json:"delta"`
			} `json:"choices"`
			Usage *struct {
				PromptTokens     int `json:"prompt_tokens"`
				CompletionTokens int `json:"completion_tokens"`
				TotalTokens      int `json:"total_tokens"`
			} `json:"usage"`
		}
		if err := json.Unmarshal([]byte(data), &chunk); err != nil {
			return
		}
		if chunk.Usage != nil {
			promptTokens = chunk.Usage.PromptTokens
			completionTokens = chunk.Usage.CompletionTokens
			totalTokens = chunk.Usage.TotalTokens
		}
		if len(chunk.Choices) > 0 {
			if chunk.Choices[0].FinishReason != "" {
				finishReason = mapOpenAIFinishReason(chunk.Choices[0].FinishReason, false)
			}
			if chunk.Choices[0].Delta.Content != "" {
				delta := chunk.Choices[0].Delta.Content
				sb.WriteString(delta)
				if onDelta != nil {
					onDelta(delta)
				}
			}
		}
	})
	if err != nil {
		return InvocationResult{}, err
	}

	reply := strings.TrimSpace(sb.String())
	if reply == "" {
		return InvocationResult{}, fmt.Errorf("%s", p.EmptyReplyMessage)
	}
	return buildInvocationResult(reply, p.Model, p.Messages, promptTokens, completionTokens, totalTokens, nil, finishReason), nil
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
