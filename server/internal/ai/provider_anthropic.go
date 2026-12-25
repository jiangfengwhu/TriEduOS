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

	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
)

// AnthropicProvider implements ProviderAdapter for Anthropic Claude Messages API.
type AnthropicProvider struct {
	apiKey       string
	baseURL      string
	defaultModel string
	client       *http.Client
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
		apiKey:       strings.TrimSpace(cfg.AnthropicAPIKey),
		baseURL:      baseURL,
		defaultModel: model,
		client:       client,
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
	}
}
func (p *AnthropicProvider) IsConfigured() bool { return p.apiKey != "" }
func (p *AnthropicProvider) IsConfiguredForRequest(apiKey, _ string) bool {
	return strings.TrimSpace(apiKey) != "" || p.apiKey != ""
}
func (p *AnthropicProvider) GetStatus(isDefault bool) ProviderStatus {
	return buildProviderStatus(p, isDefault, "API key configured", "ANTHROPIC_API_KEY is not set")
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
			if len(out) > 0 && out[len(out)-1]["role"] == "user" {
				if blocks, ok := out[len(out)-1]["content"].([]any); ok {
					out[len(out)-1]["content"] = append(blocks, block)
					continue
				}
			}
			out = append(out, map[string]any{
				"role":    "user",
				"content": []any{block},
			})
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
			if mimeType, b64Data, ok := ParseImageDataURL(m.ImageDataURL); ok {
				blocks := make([]any, 0, 2)
				blocks = append(blocks, map[string]any{
					"type": "image",
					"source": map[string]any{
						"type":       "base64",
						"media_type": mimeType,
						"data":       b64Data,
					},
				})
				if m.Content != "" {
					blocks = append(blocks, map[string]any{"type": "text", "text": m.Content})
				}
				if len(out) > 0 && out[len(out)-1]["role"] == "user" {
					if existingBlocks, ok := out[len(out)-1]["content"].([]any); ok {
						out[len(out)-1]["content"] = append(existingBlocks, blocks...)
						continue
					}
				}
				out = append(out, map[string]any{
					"role":    "user",
					"content": blocks,
				})
				continue
			}
			if len(out) > 0 && out[len(out)-1]["role"] == "user" {
				if blocks, ok := out[len(out)-1]["content"].([]any); ok {
					out[len(out)-1]["content"] = append(blocks, map[string]any{"type": "text", "text": m.Content})
					continue
				}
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

func (p *AnthropicProvider) buildBody(req ChatRequest, model string, stream bool) map[string]any {
	var sysParts []string
	for _, m := range req.Messages {
		if m.Role == "system" && strings.TrimSpace(m.Content) != "" {
			sysParts = append(sysParts, m.Content)
		}
	}
	body := map[string]any{
		"model":      model,
		"max_tokens": 2048,
		"messages":   serializeAnthropicMessages(req.Messages),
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
	apiKey = strings.TrimSpace(req.APIKey)
	if apiKey == "" {
		apiKey = p.apiKey
	}
	if apiKey == "" {
		return "", "", "", fmt.Errorf("ANTHROPIC_API_KEY is not configured")
	}
	model = strings.TrimSpace(req.Model)
	if model == "" {
		model = p.defaultModel
	}
	baseURL := p.baseURL
	if strings.TrimSpace(req.BaseURL) != "" {
		baseURL = NormalizeBaseURL(req.BaseURL)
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

	payload, err := json.Marshal(p.buildBody(req, model, false))
	if err != nil {
		return InvocationResult{}, err
	}

	httpReq, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(payload))
	if err != nil {
		return InvocationResult{}, err
	}
	httpReq.Header.Set("Content-Type", "application/json")
	httpReq.Header.Set("x-api-key", apiKey)
	httpReq.Header.Set("anthropic-version", "2023-06-01")

	client := p.client
	if client == nil {
		client = defaultHTTPClient()
	}
	resp, err := client.Do(httpReq)
	if err != nil {
		return InvocationResult{}, fmt.Errorf("Anthropic API error: %s", SanitizeSecret(err.Error(), apiKey))
	}
	defer resp.Body.Close()

	rawBody, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if err != nil {
		return InvocationResult{}, fmt.Errorf("Anthropic API error: %w", err)
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		errText := SanitizeSecret(string(rawBody), apiKey)
		if len(errText) > 200 {
			errText = errText[:200]
		}
		return InvocationResult{}, fmt.Errorf("Anthropic API error (%d): %s", resp.StatusCode, errText)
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
			InputTokens  int `json:"input_tokens"`
			OutputTokens int `json:"output_tokens"`
		} `json:"usage"`
	}
	if err := json.Unmarshal(rawBody, &data); err != nil {
		return InvocationResult{}, fmt.Errorf("Anthropic API error: invalid JSON response")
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

	finishReason := "stop"
	switch data.StopReason {
	case "tool_use":
		finishReason = "tool_calls"
	case "max_tokens":
		finishReason = "length"
	default:
		if len(toolCalls) > 0 {
			finishReason = "tool_calls"
		}
	}

	return buildInvocationResult(
		reply,
		model,
		req.Messages,
		data.Usage.InputTokens,
		data.Usage.OutputTokens,
		data.Usage.InputTokens+data.Usage.OutputTokens,
		toolCalls,
		finishReason,
	), nil
}

func (p *AnthropicProvider) ChatStream(ctx context.Context, req ChatRequest, onDelta DeltaCallback) (InvocationResult, error) {
	apiKey, model, endpoint, err := p.resolveEndpoint(req)
	if err != nil {
		return InvocationResult{}, err
	}

	payload, err := json.Marshal(p.buildBody(req, model, true))
	if err != nil {
		return InvocationResult{}, err
	}

	httpReq, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(payload))
	if err != nil {
		return InvocationResult{}, err
	}
	httpReq.Header.Set("Content-Type", "application/json")
	httpReq.Header.Set("Accept", "text/event-stream")
	httpReq.Header.Set("x-api-key", apiKey)
	httpReq.Header.Set("anthropic-version", "2023-06-01")

	client := p.client
	if client == nil {
		client = defaultHTTPClient()
	}
	resp, err := client.Do(httpReq)
	if err != nil {
		return InvocationResult{}, fmt.Errorf("Anthropic API error: %s", SanitizeSecret(err.Error(), apiKey))
	}
	defer resp.Body.Close()

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		rawErr, _ := io.ReadAll(io.LimitReader(resp.Body, 64<<10))
		errText := SanitizeSecret(string(rawErr), apiKey)
		if len(errText) > 200 {
			errText = errText[:200]
		}
		return InvocationResult{}, fmt.Errorf("Anthropic API error (%d): %s", resp.StatusCode, errText)
	}

	var sb strings.Builder
	var inputTokens, outputTokens int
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
		dataStr := strings.TrimSpace(strings.TrimPrefix(line, "data:"))
		if dataStr == "" {
			continue
		}
		var evt struct {
			Type  string `json:"type"`
			Delta *struct {
				Type string `json:"type"`
				Text string `json:"text"`
			} `json:"delta"`
			Message *struct {
				Usage *struct {
					InputTokens int `json:"input_tokens"`
				} `json:"usage"`
			} `json:"message"`
			Usage *struct {
				OutputTokens int `json:"output_tokens"`
			} `json:"usage"`
		}
		if err := json.Unmarshal([]byte(dataStr), &evt); err != nil {
			continue
		}
		switch evt.Type {
		case "message_start":
			if evt.Message != nil && evt.Message.Usage != nil {
				inputTokens = evt.Message.Usage.InputTokens
			}
		case "content_block_delta":
			if evt.Delta != nil && evt.Delta.Text != "" {
				sb.WriteString(evt.Delta.Text)
				if onDelta != nil {
					onDelta(evt.Delta.Text)
				}
			}
		case "message_delta":
			if evt.Usage != nil {
				outputTokens = evt.Usage.OutputTokens
			}
		}
	}
	if err := scanner.Err(); err != nil && ctx.Err() == nil {
		return InvocationResult{}, fmt.Errorf("Anthropic stream error: %w", err)
	}

	reply := strings.TrimSpace(sb.String())
	if reply == "" {
		return InvocationResult{}, fmt.Errorf("Anthropic returned an empty response")
	}
	return buildInvocationResult(reply, model, req.Messages, inputTokens, outputTokens, inputTokens+outputTokens, nil, "stop"), nil
}
