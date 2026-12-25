package ai

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"

	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
)

// GeminiProvider implements ProviderAdapter for Google Generative Language API.
type GeminiProvider struct {
	apiKey       string
	baseURL      string
	defaultModel string
	client       *http.Client
}

func NewGeminiProvider(cfg config.AIConfig, client *http.Client) *GeminiProvider {
	baseURL := NormalizeBaseURL(cfg.GeminiBaseURL)
	if baseURL == "" {
		baseURL = config.DefaultGeminiBaseURL
	}
	model := strings.TrimSpace(cfg.GeminiModel)
	if model == "" {
		model = config.DefaultGeminiModel
	}
	return &GeminiProvider{
		apiKey:       strings.TrimSpace(cfg.GeminiAPIKey),
		baseURL:      baseURL,
		defaultModel: model,
		client:       client,
	}
}

func (p *GeminiProvider) ID() ProviderID     { return ProviderGemini }
func (p *GeminiProvider) Name() string       { return "Google Gemini" }
func (p *GeminiProvider) Mode() string       { return "external-api" }
func (p *GeminiProvider) DefaultModel() string { return p.defaultModel }
func (p *GeminiProvider) Capabilities() ProviderCapabilities {
	return ProviderCapabilities{
		Chat:             true,
		Streaming:        true,
		SystemPrompt:     true,
		MaxContextTokens: 1000000,
		ToolCalling:      true,
		StructuredOutput: true,
	}
}
func (p *GeminiProvider) IsConfigured() bool { return p.apiKey != "" }
func (p *GeminiProvider) IsConfiguredForRequest(apiKey, _ string) bool {
	return strings.TrimSpace(apiKey) != "" || p.apiKey != ""
}
func (p *GeminiProvider) GetStatus(isDefault bool) ProviderStatus {
	return buildProviderStatus(p, isDefault, "API key configured", "GEMINI_API_KEY is not set")
}

func wrapGeminiFunctionResponse(content string) map[string]any {
	trimmed := strings.TrimSpace(content)
	if strings.HasPrefix(trimmed, "{") && strings.HasSuffix(trimmed, "}") {
		var obj map[string]any
		if err := json.Unmarshal([]byte(trimmed), &obj); err == nil && obj != nil {
			return obj
		}
	}
	return map[string]any{"result": content}
}

func serializeGeminiContents(messages []Message) []map[string]any {
	contents := make([]map[string]any, 0, len(messages))
	for _, m := range messages {
		if m.Role == "system" {
			continue
		}
		if m.Role == "tool" {
			name := m.ToolName
			if name == "" {
				name = m.ToolCallID
			}
			if name == "" {
				name = "tool"
			}
			part := map[string]any{
				"functionResponse": map[string]any{
					"name":     name,
					"response": wrapGeminiFunctionResponse(m.Content),
				},
			}
			contents = append(contents, map[string]any{
				"role":  "user",
				"parts": []any{part},
			})
			continue
		}
		if m.Role == "assistant" && len(m.ToolCalls) > 0 {
			parts := make([]any, 0, len(m.ToolCalls)+1)
			if m.Content != "" {
				parts = append(parts, map[string]any{"text": m.Content})
			}
			for _, tc := range m.ToolCalls {
				parts = append(parts, map[string]any{
					"functionCall": map[string]any{
						"name": tc.Name,
						"args": tc.Arguments,
					},
				})
			}
			contents = append(contents, map[string]any{
				"role":  "model",
				"parts": parts,
			})
			continue
		}
		role := "user"
		if m.Role == "assistant" {
			role = "model"
		}
		parts := make([]any, 0, 2)
		if m.Content != "" {
			parts = append(parts, map[string]any{"text": m.Content})
		}
		if mimeType, b64Data, ok := ParseImageDataURL(m.ImageDataURL); ok {
			parts = append(parts, map[string]any{
				"inlineData": map[string]any{
					"mimeType": mimeType,
					"data":     b64Data,
				},
			})
		}
		if len(parts) == 0 {
			parts = append(parts, map[string]any{"text": ""})
		}
		contents = append(contents, map[string]any{
			"role":  role,
			"parts": parts,
		})
	}
	return contents
}

func (p *GeminiProvider) buildRequestBody(req ChatRequest) map[string]any {
	var systemParts []string
	for _, m := range req.Messages {
		if m.Role == "system" && strings.TrimSpace(m.Content) != "" {
			systemParts = append(systemParts, m.Content)
		}
	}
	body := map[string]any{
		"contents": serializeGeminiContents(req.Messages),
	}
	if len(systemParts) > 0 {
		body["systemInstruction"] = map[string]any{
			"parts": []any{map[string]any{"text": strings.Join(systemParts, "\n\n")}},
		}
	}
	if len(req.Tools) > 0 {
		decls := make([]map[string]any, 0, len(req.Tools))
		for _, t := range req.Tools {
			decls = append(decls, map[string]any{
				"name":        t.Name,
				"description": t.Description,
				"parameters":  t.Parameters,
			})
		}
		body["tools"] = []any{map[string]any{"functionDeclarations": decls}}
		if req.ToolChoice != nil {
			switch tc := req.ToolChoice.(type) {
			case string:
				mode := "AUTO"
				switch tc {
				case "none":
					mode = "NONE"
				case "required":
					mode = "ANY"
				}
				body["toolConfig"] = map[string]any{
					"functionCallingConfig": map[string]any{"mode": mode},
				}
			case map[string]any:
				if name, ok := tc["name"].(string); ok && name != "" {
					body["toolConfig"] = map[string]any{
						"functionCallingConfig": map[string]any{
							"mode":                 "ANY",
							"allowedFunctionNames": []string{name},
						},
					}
				}
			}
		}
	}
	return body
}

type geminiResponsePayload struct {
	Candidates []struct {
		FinishReason string `json:"finishReason"`
		Content      struct {
			Parts []struct {
				Text         string `json:"text"`
				FunctionCall *struct {
					Name string `json:"name"`
					Args any    `json:"args"`
				} `json:"functionCall"`
			} `json:"parts"`
		} `json:"content"`
	} `json:"candidates"`
	UsageMetadata *struct {
		PromptTokenCount     int `json:"promptTokenCount"`
		CandidatesTokenCount int `json:"candidatesTokenCount"`
		TotalTokenCount      int `json:"totalTokenCount"`
	} `json:"usageMetadata"`
}

func (p *GeminiProvider) Chat(ctx context.Context, req ChatRequest) (InvocationResult, error) {
	apiKey := strings.TrimSpace(req.APIKey)
	if apiKey == "" {
		apiKey = p.apiKey
	}
	if apiKey == "" {
		return InvocationResult{}, fmt.Errorf("GEMINI_API_KEY is not configured")
	}
	model := strings.TrimSpace(req.Model)
	if model == "" {
		model = p.defaultModel
	}
	baseURL := p.baseURL
	if strings.TrimSpace(req.BaseURL) != "" {
		baseURL = NormalizeBaseURL(req.BaseURL)
	}

	endpoint := fmt.Sprintf("%s/models/%s:generateContent?key=%s", baseURL, url.PathEscape(model), url.QueryEscape(apiKey))
	payload, err := json.Marshal(p.buildRequestBody(req))
	if err != nil {
		return InvocationResult{}, err
	}

	httpReq, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(payload))
	if err != nil {
		return InvocationResult{}, err
	}
	httpReq.Header.Set("Content-Type", "application/json")

	client := p.client
	if client == nil {
		client = defaultHTTPClient()
	}
	resp, err := client.Do(httpReq)
	if err != nil {
		return InvocationResult{}, fmt.Errorf("Gemini API error: %s", SanitizeSecret(err.Error(), apiKey))
	}
	defer resp.Body.Close()

	rawBody, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if err != nil {
		return InvocationResult{}, fmt.Errorf("Gemini API error: %w", err)
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		errText := SanitizeSecret(string(rawBody), apiKey)
		if len(errText) > 200 {
			errText = errText[:200]
		}
		return InvocationResult{}, fmt.Errorf("Gemini API error (%d): %s", resp.StatusCode, errText)
	}

	var data geminiResponsePayload
	if err := json.Unmarshal(rawBody, &data); err != nil {
		return InvocationResult{}, fmt.Errorf("Gemini API error: invalid JSON response")
	}

	var textParts []string
	var toolCalls []ToolCall
	finishReason := "stop"
	if len(data.Candidates) > 0 {
		cand := data.Candidates[0]
		for i, part := range cand.Content.Parts {
			if part.Text != "" {
				textParts = append(textParts, part.Text)
			}
			if part.FunctionCall != nil && strings.TrimSpace(part.FunctionCall.Name) != "" {
				args, rawArgs := parseToolCallArgs(part.FunctionCall.Args)
				toolCalls = append(toolCalls, ToolCall{
					ID:           fmt.Sprintf("gemini_tc_%d_%s", i, RandomHex(4)),
					Name:         strings.TrimSpace(part.FunctionCall.Name),
					Arguments:    args,
					RawArguments: rawArgs,
				})
			}
		}
		if len(toolCalls) > 0 {
			finishReason = "tool_calls"
		} else if cand.FinishReason == "MAX_TOKENS" {
			finishReason = "length"
		}
	}

	reply := strings.TrimSpace(strings.Join(textParts, ""))
	if reply == "" && len(toolCalls) == 0 {
		return InvocationResult{}, fmt.Errorf("Gemini returned an empty response")
	}

	var pt, ct, tt int
	if data.UsageMetadata != nil {
		pt = data.UsageMetadata.PromptTokenCount
		ct = data.UsageMetadata.CandidatesTokenCount
		tt = data.UsageMetadata.TotalTokenCount
	}
	return buildInvocationResult(reply, model, req.Messages, pt, ct, tt, toolCalls, finishReason), nil
}

func (p *GeminiProvider) ChatStream(ctx context.Context, req ChatRequest, onDelta DeltaCallback) (InvocationResult, error) {
	apiKey := strings.TrimSpace(req.APIKey)
	if apiKey == "" {
		apiKey = p.apiKey
	}
	if apiKey == "" {
		return InvocationResult{}, fmt.Errorf("GEMINI_API_KEY is not configured")
	}
	model := strings.TrimSpace(req.Model)
	if model == "" {
		model = p.defaultModel
	}
	baseURL := p.baseURL
	if strings.TrimSpace(req.BaseURL) != "" {
		baseURL = NormalizeBaseURL(req.BaseURL)
	}

	endpoint := fmt.Sprintf("%s/models/%s:streamGenerateContent?alt=sse&key=%s", baseURL, url.PathEscape(model), url.QueryEscape(apiKey))
	payload, err := json.Marshal(p.buildRequestBody(req))
	if err != nil {
		return InvocationResult{}, err
	}

	httpReq, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(payload))
	if err != nil {
		return InvocationResult{}, err
	}
	httpReq.Header.Set("Content-Type", "application/json")
	httpReq.Header.Set("Accept", "text/event-stream")

	client := p.client
	if client == nil {
		client = defaultHTTPClient()
	}
	resp, err := client.Do(httpReq)
	if err != nil {
		return InvocationResult{}, fmt.Errorf("Gemini API error: %s", SanitizeSecret(err.Error(), apiKey))
	}
	defer resp.Body.Close()

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		rawErr, _ := io.ReadAll(io.LimitReader(resp.Body, 64<<10))
		errText := SanitizeSecret(string(rawErr), apiKey)
		if len(errText) > 200 {
			errText = errText[:200]
		}
		return InvocationResult{}, fmt.Errorf("Gemini API error (%d): %s", resp.StatusCode, errText)
	}

	var sb strings.Builder
	var pt, ct, tt int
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
		var chunk geminiResponsePayload
		if err := json.Unmarshal([]byte(dataStr), &chunk); err != nil {
			continue
		}
		if chunk.UsageMetadata != nil {
			pt = chunk.UsageMetadata.PromptTokenCount
			ct = chunk.UsageMetadata.CandidatesTokenCount
			tt = chunk.UsageMetadata.TotalTokenCount
		}
		if len(chunk.Candidates) > 0 {
			for _, part := range chunk.Candidates[0].Content.Parts {
				if part.Text != "" {
					sb.WriteString(part.Text)
					if onDelta != nil {
						onDelta(part.Text)
					}
				}
			}
		}
	}
	if err := scanner.Err(); err != nil && ctx.Err() == nil {
		return InvocationResult{}, fmt.Errorf("Gemini stream error: %w", err)
	}

	reply := strings.TrimSpace(sb.String())
	if reply == "" {
		return InvocationResult{}, fmt.Errorf("Gemini returned an empty response")
	}
	return buildInvocationResult(reply, model, req.Messages, pt, ct, tt, nil, "stop"), nil
}
