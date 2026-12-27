package ai

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
)

// GeminiProvider implements ProviderAdapter for Google Generative Language API.
type GeminiProvider struct {
	apiKey       string
	baseURL      string
	defaultModel string
	client       *http.Client
	retryPolicy  *RetryPolicy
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
		Vision:           true,
	}
}
func (p *GeminiProvider) IsConfigured() bool { return p.apiKey != "" }
func (p *GeminiProvider) isCustomEndpoint(baseURL string) bool {
	return isCustomBaseURL(baseURL, p.baseURL)
}
func (p *GeminiProvider) IsConfiguredForRequest(apiKey, baseURL string) bool {
	if p.isCustomEndpoint(baseURL) {
		return strings.TrimSpace(apiKey) != ""
	}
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

func lastGeminiContentHasFunctionResponse(contents []map[string]any) bool {
	if len(contents) == 0 {
		return false
	}
	last := contents[len(contents)-1]
	if last["role"] != "user" {
		return false
	}
	parts, ok := last["parts"].([]any)
	if !ok || len(parts) == 0 {
		return false
	}
	for _, p := range parts {
		if pm, ok := p.(map[string]any); ok {
			if _, hasFR := pm["functionResponse"]; hasFR {
				return true
			}
		}
	}
	return false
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
			if lastGeminiContentHasFunctionResponse(contents) {
				parts := contents[len(contents)-1]["parts"].([]any)
				contents[len(contents)-1]["parts"] = append(parts, part)
				continue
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
		imgURLs := m.EffectiveImageDataURLs()
		parts := make([]any, 0, len(imgURLs)+1)
		if m.Content != "" {
			parts = append(parts, map[string]any{"text": m.Content})
		}
		for _, imgURL := range imgURLs {
			if mimeType, b64Data, ok := ParseImageDataURL(imgURL); ok {
				parts = append(parts, map[string]any{
					"inlineData": map[string]any{
						"mimeType": mimeType,
						"data":     b64Data,
					},
				})
			}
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
	genCfg := make(map[string]any)
	if req.MaxTokens > 0 {
		genCfg["maxOutputTokens"] = req.MaxTokens
	}
	if req.Temperature != nil {
		genCfg["temperature"] = *req.Temperature
	}
	switch strings.ToLower(strings.TrimSpace(req.ResponseFormat)) {
	case "json_object", "json_schema":
		genCfg["responseMimeType"] = "application/json"
	}
	if len(req.JSONSchema) > 0 {
		genCfg["responseMimeType"] = "application/json"
		genCfg["responseSchema"] = req.JSONSchema
	}
	if len(genCfg) > 0 {
		body["generationConfig"] = genCfg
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
	Error *struct {
		Code    int    `json:"code"`
		Message string `json:"message"`
		Status  string `json:"status"`
	} `json:"error"`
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
		PromptTokenCount        int `json:"promptTokenCount"`
		CandidatesTokenCount    int `json:"candidatesTokenCount"`
		TotalTokenCount         int `json:"totalTokenCount"`
		CachedContentTokenCount int `json:"cachedContentTokenCount"`
		ThoughtsTokenCount      int `json:"thoughtsTokenCount"`
	} `json:"usageMetadata"`
}

func (p *GeminiProvider) resolveParams(req ChatRequest) (apiKey, model, baseURL string, err error) {
	baseURL = p.baseURL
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
		return "", "", "", fmt.Errorf("GEMINI_API_KEY is not configured")
	}
	model = strings.TrimSpace(req.Model)
	if model == "" {
		model = p.defaultModel
	}
	return apiKey, model, baseURL, nil
}

// stripGeminiStructuredOutputConfig 在上游不支持 responseMimeType/responseSchema 返回 400 时剥离对应字段。
func stripGeminiStructuredOutputConfig(body map[string]any) bool {
	genCfg, ok := body["generationConfig"].(map[string]any)
	if !ok {
		return false
	}
	_, hasMime := genCfg["responseMimeType"]
	_, hasSchema := genCfg["responseSchema"]
	if !hasMime && !hasSchema {
		return false
	}
	delete(genCfg, "responseMimeType")
	delete(genCfg, "responseSchema")
	if len(genCfg) == 0 {
		delete(body, "generationConfig")
	}
	return true
}

func normalizeGeminiModelPathSegment(model string) string {
	trimmed := strings.TrimLeft(strings.TrimSpace(model), "/")
	const prefix = "models/"
	if len(trimmed) >= len(prefix) && strings.EqualFold(trimmed[:len(prefix)], prefix) {
		trimmed = strings.TrimSpace(trimmed[len(prefix):])
	}
	return trimmed
}

func (p *GeminiProvider) Chat(ctx context.Context, req ChatRequest) (InvocationResult, error) {
	apiKey, model, baseURL, err := p.resolveParams(req)
	if err != nil {
		return InvocationResult{}, err
	}

	modelPathSegment := normalizeGeminiModelPathSegment(model)
	endpoint := fmt.Sprintf("%s/models/%s:generateContent?key=%s", baseURL, url.PathEscape(modelPathSegment), url.QueryEscape(apiKey))
	body := p.buildRequestBody(req)
	reqCfg := aiHTTPRequest{
		Client:       p.client,
		Endpoint:     endpoint,
		Body:         body,
		Secret:       apiKey,
		ExtraSecrets: []string{p.apiKey},
		ErrorLabel:   "Gemini API error",
		Retry:        p.retryPolicy,
	}
	var data geminiResponsePayload
	if err := doAIJSONRequest(ctx, reqCfg, &data); err != nil {
		if isUpstreamBadRequest(err) && !IsContextLengthExceededError(err) && stripGeminiStructuredOutputConfig(body) {
			reqCfg.Body = body
			if retryErr := doAIJSONRequest(ctx, reqCfg, &data); retryErr != nil {
				return InvocationResult{}, retryErr
			}
		} else {
			return InvocationResult{}, err
		}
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
		finishReason = mapGeminiFinishReason(cand.FinishReason, len(toolCalls) > 0)
	}

	reply := strings.TrimSpace(strings.Join(textParts, ""))
	if reply == "" && len(toolCalls) == 0 {
		return InvocationResult{}, fmt.Errorf("Gemini returned an empty response")
	}

	var pt, ct, tt, cachedTokens, reasoningTokens int
	if data.UsageMetadata != nil {
		pt = data.UsageMetadata.PromptTokenCount
		ct = data.UsageMetadata.CandidatesTokenCount
		tt = data.UsageMetadata.TotalTokenCount
		cachedTokens = data.UsageMetadata.CachedContentTokenCount
		reasoningTokens = data.UsageMetadata.ThoughtsTokenCount
	}
	res := buildInvocationResult(reply, model, req.Messages, pt, ct, tt, toolCalls, finishReason)
	res.CachedTokens = cachedTokens
	res.ReasoningTokens = reasoningTokens
	return res, nil
}

func (p *GeminiProvider) ChatStream(ctx context.Context, req ChatRequest, onDelta DeltaCallback) (InvocationResult, error) {
	streamStartedAt := time.Now()
	apiKey, model, baseURL, err := p.resolveParams(req)
	if err != nil {
		return InvocationResult{}, err
	}

	modelPathSegment := normalizeGeminiModelPathSegment(model)
	endpoint := fmt.Sprintf("%s/models/%s:streamGenerateContent?alt=sse&key=%s", baseURL, url.PathEscape(modelPathSegment), url.QueryEscape(apiKey))
	body := p.buildRequestBody(req)
	reqCfg := aiHTTPRequest{
		Client:       p.client,
		Endpoint:     endpoint,
		Body:         body,
		Secret:       apiKey,
		ExtraSecrets: []string{p.apiKey},
		ErrorLabel:   "Gemini API error",
		Retry:        p.retryPolicy,
	}
	resp, err := doAIStreamRequest(ctx, reqCfg)
	if err != nil {
		if isUpstreamBadRequest(err) && !IsContextLengthExceededError(err) && stripGeminiStructuredOutputConfig(body) {
			reqCfg.Body = body
			resp, err = doAIStreamRequest(ctx, reqCfg)
		}
		if err != nil {
			return InvocationResult{}, err
		}
	}
	defer resp.Body.Close()

	var toolCalls []ToolCall

	secrets := collectRequestSecrets(apiKey, []string{p.apiKey})
	var sb strings.Builder
	var pt, ct, tt, cachedTokens, reasoningTokens int
	var upstreamTTFTMs, clientTTFTMs int64
	rawFinishReason := ""
	err = consumeSSEStream(ctx, resp.Body, "Gemini stream error", func(eventType, dataStr string) error {
		var chunk geminiResponsePayload
		if err := json.Unmarshal([]byte(dataStr), &chunk); err != nil {
			if strings.EqualFold(eventType, "error") {
				return fmt.Errorf("Gemini stream error: %s", SanitizeSecrets(dataStr, secrets...))
			}
			return nil
		}
		if chunk.Error != nil {
			msg := strings.TrimSpace(chunk.Error.Message)
			if msg == "" {
				msg = dataStr
			}
			if chunk.Error.Status != "" {
				msg = fmt.Sprintf("%s: %s", chunk.Error.Status, msg)
			}
			return fmt.Errorf("Gemini stream error: %s", SanitizeSecrets(msg, secrets...))
		}
		if strings.EqualFold(eventType, "error") {
			return fmt.Errorf("Gemini stream error: %s", SanitizeSecrets(dataStr, secrets...))
		}
		if upstreamTTFTMs == 0 {
			upstreamTTFTMs = elapsedTTFTMs(streamStartedAt)
		}
		if chunk.UsageMetadata != nil {
			if chunk.UsageMetadata.PromptTokenCount > 0 {
				pt = chunk.UsageMetadata.PromptTokenCount
			}
			if chunk.UsageMetadata.CandidatesTokenCount > 0 {
				ct = chunk.UsageMetadata.CandidatesTokenCount
			}
			if chunk.UsageMetadata.TotalTokenCount > 0 {
				tt = chunk.UsageMetadata.TotalTokenCount
			}
			if chunk.UsageMetadata.CachedContentTokenCount > 0 {
				cachedTokens = chunk.UsageMetadata.CachedContentTokenCount
			}
			if chunk.UsageMetadata.ThoughtsTokenCount > 0 {
				reasoningTokens = chunk.UsageMetadata.ThoughtsTokenCount
			}
		}
		if len(chunk.Candidates) > 0 {
			if chunk.Candidates[0].FinishReason != "" {
				rawFinishReason = chunk.Candidates[0].FinishReason
			}
			for _, part := range chunk.Candidates[0].Content.Parts {
				if part.FunctionCall != nil && strings.TrimSpace(part.FunctionCall.Name) != "" {
					args, rawArgs := parseToolCallArgs(part.FunctionCall.Args)
					toolCalls = append(toolCalls, ToolCall{
						ID:           fmt.Sprintf("gemini_tc_%d_%s", len(toolCalls), RandomHex(4)),
						Name:         strings.TrimSpace(part.FunctionCall.Name),
						Arguments:    args,
						RawArguments: rawArgs,
					})
				}
				if part.Text != "" {
					sb.WriteString(part.Text)
					if onDelta != nil && len(toolCalls) == 0 {
						if clientTTFTMs == 0 {
							clientTTFTMs = elapsedTTFTMs(streamStartedAt)
						}
						onDelta(part.Text)
					}
				}
			}
		}
		return nil
	})
	ttftMs := clientTTFTMs
	if ttftMs == 0 {
		ttftMs = upstreamTTFTMs
	}
	if err != nil {
		partialReply := strings.TrimSpace(sb.String())
		if partialReply != "" || pt > 0 || ct > 0 || tt > 0 || cachedTokens > 0 || reasoningTokens > 0 || ttftMs > 0 || len(toolCalls) > 0 {
			effectiveTT := tt
			if ct <= 0 && (partialReply != "" || len(toolCalls) > 0) {
				effectiveTT = 0
			}
			partial := buildInvocationResult(partialReply, model, req.Messages, pt, ct, effectiveTT, toolCalls, "")
			partial.TTFTMs = ttftMs
			partial.UpstreamTTFTMs = upstreamTTFTMs
			partial.ClientTTFTMs = clientTTFTMs
			partial.CachedTokens = cachedTokens
			partial.ReasoningTokens = reasoningTokens
			return partial, err
		}
		return InvocationResult{}, err
	}

	reply := strings.TrimSpace(sb.String())
	if reply == "" && len(toolCalls) == 0 {
		return InvocationResult{}, fmt.Errorf("Gemini returned an empty response")
	}
	finishReason := mapGeminiFinishReason(rawFinishReason, len(toolCalls) > 0)
	res := buildInvocationResult(reply, model, req.Messages, pt, ct, tt, toolCalls, finishReason)
	res.TTFTMs = ttftMs
	res.UpstreamTTFTMs = upstreamTTFTMs
	res.ClientTTFTMs = clientTTFTMs
	res.CachedTokens = cachedTokens
	res.ReasoningTokens = reasoningTokens
	return res, nil
}

func mapGeminiFinishReason(raw string, hasToolCalls bool) string {
	if hasToolCalls {
		return "tool_calls"
	}
	switch strings.ToUpper(strings.TrimSpace(raw)) {
	case "MAX_TOKENS":
		return "length"
	case "SAFETY", "RECITATION", "PROHIBITED_CONTENT", "BLOCKLIST", "SPII":
		return "content_filter"
	default:
		return "stop"
	}
}
