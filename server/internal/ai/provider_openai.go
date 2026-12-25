package ai

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
)

func defaultHTTPClient() *http.Client {
	return &http.Client{Timeout: 90 * time.Second}
}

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
	Model             string
	Messages          []Message
	Tools             []ToolDefinition
	ToolChoice        any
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
	if len(p.Tools) > 0 {
		bodyMap["tools"] = serializeOpenAITools(p.Tools)
		if p.ToolChoice != nil {
			bodyMap["tool_choice"] = serializeOpenAIToolChoice(p.ToolChoice)
		}
	}

	payload, err := json.Marshal(bodyMap)
	if err != nil {
		return InvocationResult{}, err
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(payload))
	if err != nil {
		return InvocationResult{}, err
	}
	req.Header.Set("Content-Type", "application/json")
	if p.APIKey != "" {
		req.Header.Set("Authorization", "Bearer "+p.APIKey)
	}

	client := p.Client
	if client == nil {
		client = defaultHTTPClient()
	}
	resp, err := client.Do(req)
	if err != nil {
		return InvocationResult{}, fmt.Errorf("%s: %s", p.ErrorLabel, SanitizeSecret(err.Error(), p.APIKey))
	}
	defer resp.Body.Close()

	rawBody, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if err != nil {
		return InvocationResult{}, fmt.Errorf("%s: %w", p.ErrorLabel, err)
	}

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		errText := SanitizeSecret(string(rawBody), p.APIKey)
		if len(errText) > 200 {
			errText = errText[:200]
		}
		return InvocationResult{}, fmt.Errorf("%s (%d): %s", p.ErrorLabel, resp.StatusCode, errText)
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
	if err := json.Unmarshal(rawBody, &parsed); err != nil {
		return InvocationResult{}, fmt.Errorf("%s: invalid JSON response", p.ErrorLabel)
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
	payload, err := json.Marshal(bodyMap)
	if err != nil {
		return InvocationResult{}, err
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(payload))
	if err != nil {
		return InvocationResult{}, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "text/event-stream")
	if p.APIKey != "" {
		req.Header.Set("Authorization", "Bearer "+p.APIKey)
	}

	client := p.Client
	if client == nil {
		client = defaultHTTPClient()
	}
	resp, err := client.Do(req)
	if err != nil {
		return InvocationResult{}, fmt.Errorf("%s: %s", p.ErrorLabel, SanitizeSecret(err.Error(), p.APIKey))
	}
	defer resp.Body.Close()

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		rawErr, _ := io.ReadAll(io.LimitReader(resp.Body, 64<<10))
		errText := SanitizeSecret(string(rawErr), p.APIKey)
		if len(errText) > 200 {
			errText = errText[:200]
		}
		return InvocationResult{}, fmt.Errorf("%s (%d): %s", p.ErrorLabel, resp.StatusCode, errText)
	}

	// If upstream ignored stream:true and returned application/json, handle gracefully.
	ct := strings.ToLower(resp.Header.Get("Content-Type"))
	if strings.Contains(ct, "application/json") {
		rawBody, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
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
	scanner := bufio.NewScanner(resp.Body)
	scanner.Buffer(make([]byte, 0, 64*1024), 2*1024*1024)

	for scanner.Scan() {
		if ctx.Err() != nil {
			return InvocationResult{}, ctx.Err()
		}
		line := strings.TrimSpace(scanner.Text())
		if !strings.HasPrefix(line, "data:") {
			continue
		}
		data := strings.TrimSpace(strings.TrimPrefix(line, "data:"))
		if data == "" || data == "[DONE]" {
			continue
		}
		var chunk struct {
			Choices []struct {
				Delta struct {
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
			continue
		}
		if chunk.Usage != nil {
			promptTokens = chunk.Usage.PromptTokens
			completionTokens = chunk.Usage.CompletionTokens
			totalTokens = chunk.Usage.TotalTokens
		}
		if len(chunk.Choices) > 0 && chunk.Choices[0].Delta.Content != "" {
			delta := chunk.Choices[0].Delta.Content
			sb.WriteString(delta)
			if onDelta != nil {
				onDelta(delta)
			}
		}
	}
	if err := scanner.Err(); err != nil && ctx.Err() == nil {
		return InvocationResult{}, fmt.Errorf("%s stream error: %w", p.ErrorLabel, err)
	}

	reply := strings.TrimSpace(sb.String())
	if reply == "" {
		return InvocationResult{}, fmt.Errorf("%s", p.EmptyReplyMessage)
	}
	return buildInvocationResult(reply, p.Model, p.Messages, promptTokens, completionTokens, totalTokens, nil, "stop"), nil
}

// OpenAIProvider implements ProviderAdapter for OpenAI's Chat Completions API.
type OpenAIProvider struct {
	apiKey       string
	baseURL      string
	defaultModel string
	client       *http.Client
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
func (p *OpenAIProvider) IsConfiguredForRequest(apiKey, _ string) bool {
	return strings.TrimSpace(apiKey) != "" || p.apiKey != ""
}
func (p *OpenAIProvider) GetStatus(isDefault bool) ProviderStatus {
	return buildProviderStatus(p, isDefault, "API key configured", "OPENAI_API_KEY is not set")
}

func (p *OpenAIProvider) resolveParams(req ChatRequest) (openAICompatParams, error) {
	apiKey := strings.TrimSpace(req.APIKey)
	if apiKey == "" {
		apiKey = p.apiKey
	}
	if apiKey == "" {
		return openAICompatParams{}, fmt.Errorf("OPENAI_API_KEY is not configured")
	}
	baseURL := p.baseURL
	if strings.TrimSpace(req.BaseURL) != "" {
		baseURL = NormalizeBaseURL(req.BaseURL)
	}
	model := strings.TrimSpace(req.Model)
	if model == "" {
		model = p.defaultModel
	}
	return openAICompatParams{
		Client:            p.client,
		BaseURL:           baseURL,
		APIKey:            apiKey,
		Model:             model,
		Messages:          req.Messages,
		Tools:             req.Tools,
		ToolChoice:        req.ToolChoice,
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
func (p *CustomOpenAIProvider) IsConfiguredForRequest(_, baseURL string) bool {
	return strings.TrimSpace(baseURL) != "" || p.baseURL != ""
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
	baseURL := NormalizeBaseURL(req.BaseURL)
	if baseURL == "" {
		baseURL = p.baseURL
	}
	if baseURL == "" {
		return openAICompatParams{}, fmt.Errorf("Custom provider Base URL is not configured")
	}
	apiKey := strings.TrimSpace(req.APIKey)
	if apiKey == "" {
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
		Model:             model,
		Messages:          req.Messages,
		Tools:             req.Tools,
		ToolChoice:        req.ToolChoice,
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
