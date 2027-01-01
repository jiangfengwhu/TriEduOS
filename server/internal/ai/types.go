package ai

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"math"
	"net/url"
	"strings"
	"unicode"
)

// ProviderID identifies a supported AI engine provider (Cloudflare Workers AI is intentionally omitted).
type ProviderID string

const (
	ProviderOpenAI    ProviderID = "openai"
	ProviderGemini    ProviderID = "gemini"
	ProviderAnthropic ProviderID = "anthropic"
	ProviderCustom    ProviderID = "custom"
	ProviderMock      ProviderID = "mock"
)

// NormalizeProviderID maps supported provider strings (including openai_compatible alias) to canonical ProviderID.
func NormalizeProviderID(raw string) (ProviderID, bool) {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "openai":
		return ProviderOpenAI, true
	case "gemini":
		return ProviderGemini, true
	case "anthropic":
		return ProviderAnthropic, true
	case "custom", "openai_compatible", "openai-compatible":
		return ProviderCustom, true
	case "mock":
		return ProviderMock, true
	default:
		return "", false
	}
}

type ProviderCapabilities struct {
	Chat             bool `json:"chat"`
	Streaming        bool `json:"streaming"`
	SystemPrompt     bool `json:"systemPrompt"`
	MaxContextTokens int  `json:"maxContextTokens"`
	ToolCalling      bool `json:"toolCalling,omitempty"`
	StructuredOutput bool `json:"structuredOutput,omitempty"`
	Vision           bool `json:"vision,omitempty"`
}

type ProviderStatus struct {
	ID           ProviderID           `json:"id"`
	Name         string               `json:"name"`
	Model        string               `json:"model"`
	Configured   bool                 `json:"configured"`
	Healthy      bool                 `json:"healthy"`
	IsDefault    bool                 `json:"isDefault"`
	Mode         string               `json:"mode"` // "external-api" | "local-fallback"
	Capabilities ProviderCapabilities `json:"capabilities"`
	Reason       string               `json:"reason,omitempty"`
}

type ProvidersResponse struct {
	DefaultProvider ProviderID       `json:"defaultProvider"`
	ActiveProvider  ProviderID       `json:"activeProvider"`
	Providers       []ProviderStatus `json:"providers"`
}

type ToolParameterSchema struct {
	Type                 string                    `json:"type"`
	Properties           map[string]map[string]any `json:"properties,omitempty"`
	Required             []string                  `json:"required,omitempty"`
	AdditionalProperties *bool                     `json:"additionalProperties,omitempty"`
}

type ToolDefinition struct {
	Name        string              `json:"name"`
	Description string              `json:"description"`
	Parameters  ToolParameterSchema `json:"parameters"`
}

type ToolCall struct {
	ID           string         `json:"id"`
	Name         string         `json:"name"`
	Arguments    map[string]any `json:"arguments"`
	RawArguments string         `json:"rawArguments,omitempty"`
}

type ToolExecutionTraceStep struct {
	Step              int            `json:"step"`
	ToolCallID        string         `json:"toolCallId"`
	ToolName          string         `json:"toolName"`
	Arguments         map[string]any `json:"arguments"`
	Result            string         `json:"result,omitempty"`
	Error             string         `json:"error,omitempty"`
	DurationMs        int64          `json:"durationMs"`
	UsedReactFallback bool           `json:"usedReactFallback,omitempty"`
}

type MultiStepConfig struct {
	MaxSteps          int `json:"maxSteps,omitempty"`
	MaxDuplicateCalls int `json:"maxDuplicateCalls,omitempty"`
}

// SystemMessageKind classifies server-internal system messages for K12 guardrail routing.
// It is never serialized to upstream LLM APIs (`json:"-"`).
type SystemMessageKind string

const (
	SystemKindNone                   SystemMessageKind = ""
	SystemKindAuthoritativeGuardrail SystemMessageKind = "authoritative_guardrail"
	SystemKindWorkspaceContext       SystemMessageKind = "workspace_context"
	SystemKindCustomInstructions     SystemMessageKind = "custom_instructions"
	SystemKindSpecializedPrompt      SystemMessageKind = "specialized_prompt"
)

type Message struct {
	Role          string            `json:"role"` // "system" | "user" | "assistant" | "tool"
	Content       string            `json:"content"`
	ImageDataURL  string            `json:"imageDataUrl,omitempty"`
	ImageDataURLs []string          `json:"imageDataUrls,omitempty"`
	ToolCallID    string            `json:"toolCallId,omitempty"`
	ToolName      string            `json:"toolName,omitempty"`
	ToolCalls     []ToolCall        `json:"toolCalls,omitempty"`
	SystemKind    SystemMessageKind `json:"-"`
}

// EffectiveImageDataURLs returns all unique, non-empty image data URLs attached to the message,
// preserving order with the legacy single ImageDataURL field first when present.
func (m Message) EffectiveImageDataURLs() []string {
	total := len(m.ImageDataURLs)
	if strings.TrimSpace(m.ImageDataURL) != "" {
		total++
	}
	if total == 0 {
		return nil
	}
	out := make([]string, 0, total)
	seen := make(map[string]struct{}, total)
	add := func(raw string) {
		trimmed := strings.TrimSpace(raw)
		if trimmed == "" {
			return
		}
		if _, dup := seen[trimmed]; dup {
			return
		}
		seen[trimmed] = struct{}{}
		out = append(out, trimmed)
	}
	add(m.ImageDataURL)
	for _, u := range m.ImageDataURLs {
		add(u)
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

type ParentChatContext struct {
	WeekStart  string         `json:"weekStart,omitempty"`
	WeekEnd    string         `json:"weekEnd,omitempty"`
	Summary    string         `json:"summary,omitempty"`
	Highlights []string       `json:"highlights,omitempty"`
	WeakPoints []string       `json:"weakPoints,omitempty"`
	Metrics    map[string]any `json:"metrics,omitempty"`
}

type AgentFocusedEntity struct {
	Type     string         `json:"type"`
	ID       string         `json:"id"`
	Label    string         `json:"label"`
	Sublabel string         `json:"sublabel,omitempty"`
	Metadata map[string]any `json:"metadata,omitempty"`
}

type AgentContextPayload struct {
	Role          string               `json:"role"`
	ActiveTab     string               `json:"activeTab"`
	TabLabel      string               `json:"tabLabel,omitempty"`
	ClassID       string               `json:"classId,omitempty"`
	ClassName     string               `json:"className,omitempty"`
	StudentID     string               `json:"studentId,omitempty"`
	StudentName   string               `json:"studentName,omitempty"`
	Entities      []AgentFocusedEntity `json:"entities,omitempty"`
	Summary       string               `json:"summary,omitempty"`
	ParentContext *ParentChatContext   `json:"parentContext,omitempty"`
}

// SchoolAIConfig 表示从数据库解密后的学校级已启用 AI 提供商配置。
type SchoolAIConfig struct {
	SchoolID string
	Provider ProviderID
	BaseURL  string
	Model    string
	APIKey   string
}

// SchoolAIConfigResolver 根据学校租户 ID 解析已启用的学校级 AI 配置（返回 nil 表示未启用或未配置）。
type SchoolAIConfigResolver func(ctx context.Context, schoolID string) (*SchoolAIConfig, error)

// RequestProviderConfig represents optional request-level LLM override credentials.
type RequestProviderConfig struct {
	Provider string `json:"provider,omitempty"`
	Model    string `json:"model,omitempty"`
	APIKey   string `json:"apiKey,omitempty"`
	BaseURL  string `json:"baseUrl,omitempty"`
	Locale   string `json:"locale,omitempty"`
}

type ChatRequest struct {
	Provider       ProviderID           `json:"provider,omitempty"`
	Model          string               `json:"model,omitempty"`
	APIKey         string               `json:"apiKey,omitempty"`
	BaseURL        string               `json:"baseUrl,omitempty"`
	Role           string               `json:"role,omitempty"`   // "teacher" | "student" | "parent"
	Locale         string               `json:"locale,omitempty"` // "zh-CN" | "en"
	SessionID      string               `json:"sessionId,omitempty"`
	AllowFallback  *bool                `json:"allowFallback,omitempty"`
	Stream         bool                 `json:"stream,omitempty"`
	StudentID      string               `json:"studentId,omitempty"`
	ParentContext  *ParentChatContext   `json:"parentContext,omitempty"`
	AgentContext   *AgentContextPayload `json:"agentContext,omitempty"`
	Messages       []Message            `json:"messages"`
	Tools          []ToolDefinition     `json:"tools,omitempty"`
	ToolChoice     any                  `json:"toolChoice,omitempty"` // "auto" | "none" | "required" | map{"type":"function","name":"..."}
	MaxTokens      int                  `json:"maxTokens,omitempty"`
	Temperature    *float64             `json:"temperature,omitempty"`
	ResponseFormat string               `json:"responseFormat,omitempty"` // "text" | "json_object" | "json_schema"
	JSONSchema     map[string]any       `json:"jsonSchema,omitempty"`
	MaxSteps       int                  `json:"maxSteps,omitempty"`
	ToolLoopConfig *MultiStepConfig     `json:"toolLoopConfig,omitempty"`
	// BeforeStepHook is an optional server-internal callback invoked at the start of each
	// reasoning step (and before the final summary turn) to inject mid-run steering messages.
	BeforeStepHook func(ctx context.Context, step int) []Message `json:"-"`
}

type UsageMetrics struct {
	PromptTokens        int   `json:"promptTokens"`
	CompletionTokens    int   `json:"completionTokens"`
	TotalTokens         int   `json:"totalTokens"`
	CachedTokens        int   `json:"cachedTokens,omitempty"`
	CacheCreationTokens int   `json:"cacheCreationTokens,omitempty"`
	ReasoningTokens     int   `json:"reasoningTokens,omitempty"`
	EstimatedCostMicros int64 `json:"estimatedCostMicros,omitempty"`
	TTFTMs              int64 `json:"ttftMs,omitempty"`
	UpstreamTTFTMs      int64 `json:"upstreamTtftMs,omitempty"`
	ClientTTFTMs        int64 `json:"clientTtftMs,omitempty"`
	LatencyMs           int64 `json:"latencyMs"`
	IsEstimated         bool  `json:"isEstimated,omitempty"`
	LLMCallsCount       int   `json:"llmCallsCount,omitempty"`
}

type ChatResponse struct {
	ID                string                   `json:"id"`
	SessionID         string                   `json:"sessionId"`
	Provider          ProviderID               `json:"provider"`
	RequestedProvider ProviderID               `json:"requestedProvider"`
	Model             string                   `json:"model"`
	Reply             string                   `json:"reply"`
	ToolCalls         []ToolCall               `json:"toolCalls,omitempty"`
	FinishReason      string                   `json:"finishReason,omitempty"`
	Truncated         bool                     `json:"truncated,omitempty"`
	ToolTrace         []ToolExecutionTraceStep `json:"toolTrace,omitempty"`
	UsedFallback      bool                     `json:"usedFallback"`
	FallbackReason    string                   `json:"fallbackReason,omitempty"`
	Degraded          bool                     `json:"degraded"`
	DegradeReason     string                   `json:"degradeReason,omitempty"`
	Usage             UsageMetrics             `json:"usage"`
	CreatedAt         string                   `json:"createdAt"`
}

type TestConnectionRequest struct {
	Provider string `json:"provider"`
	Model    string `json:"model,omitempty"`
	APIKey   string `json:"apiKey,omitempty"`
	BaseURL  string `json:"baseUrl,omitempty"`
}

type TestConnectionResponse struct {
	OK        bool       `json:"ok"`
	Provider  ProviderID `json:"provider"`
	Model     string     `json:"model"`
	LatencyMs int64      `json:"latencyMs"`
	Message   string     `json:"message,omitempty"`
	Error     string     `json:"error,omitempty"`
}

// InvocationResult is the normalized output returned by a single ProviderAdapter call.
type InvocationResult struct {
	Reply               string
	Model               string
	PromptTokens        int
	CompletionTokens    int
	TotalTokens         int
	CachedTokens        int
	CacheCreationTokens int
	ReasoningTokens     int
	TTFTMs              int64
	UpstreamTTFTMs      int64
	ClientTTFTMs        int64
	IsEstimated         bool
	ToolCalls           []ToolCall
	FinishReason        string
	UsedReactFallback   bool
}

// DeltaCallback receives streamed text chunks from a provider.
type DeltaCallback func(delta string)

const (
	// StreamStageContent indicates normal incremental assistant text output.
	StreamStageContent = "content"
	// StreamStageToolTransition marks the structured boundary after leading thinking text
	// when the model transitions into tool invocation within the same turn.
	StreamStageToolTransition = "tool_transition"
)

// StreamDeltaMeta carries metadata about the active provider emitting a chunk or stage event.
type StreamDeltaMeta struct {
	Provider  ProviderID
	Stage     string
	Step      int
	ToolCalls []ToolCall
}

// ToolExecutionOutcome is returned by a ToolExecutor in ChatWithToolsStream (Phase 3B extension point).
type ToolExecutionOutcome struct {
	Output   string
	IsError  bool
	StopLoop bool
}

// ToolExecutor executes a single model-requested tool call.
type ToolExecutor func(ctx context.Context, tc ToolCall, step int, sessionID string) (ToolExecutionOutcome, error)

// ProviderAdapter is the unified interface implemented by all LLM vendor adapters.
type ProviderAdapter interface {
	ID() ProviderID
	Name() string
	Mode() string
	DefaultModel() string
	Capabilities() ProviderCapabilities
	IsConfigured() bool
	IsConfiguredForRequest(apiKey, baseURL string) bool
	GetStatus(isDefault bool) ProviderStatus
	Chat(ctx context.Context, req ChatRequest) (InvocationResult, error)
	ChatStream(ctx context.Context, req ChatRequest, onDelta DeltaCallback) (InvocationResult, error)
}

func RandomHex(bytesLen int) string {
	b := make([]byte, bytesLen)
	if _, err := rand.Read(b); err != nil {
		return "00000000"
	}
	return hex.EncodeToString(b)
}

func NormalizeBaseURL(raw string) string {
	trimmed := strings.TrimSpace(raw)
	return strings.TrimRight(trimmed, "/")
}

func SanitizeSecret(text, secret string) string {
	return SanitizeSecrets(text, secret)
}

// SanitizeSecrets redacts every non-empty secret (both raw and URL-query-escaped forms) from text.
func SanitizeSecrets(text string, secrets ...string) string {
	if text == "" || len(secrets) == 0 {
		return text
	}
	out := text
	for _, secret := range secrets {
		s := strings.TrimSpace(secret)
		if s == "" {
			continue
		}
		out = strings.ReplaceAll(out, s, "[REDACTED]")
		if escaped := url.QueryEscape(s); escaped != "" && escaped != s {
			out = strings.ReplaceAll(out, escaped, "[REDACTED]")
		}
	}
	return out
}

// ParseImageDataURL extracts mimeType and base64 payload from a data:image/...;base64,... URL.
func ParseImageDataURL(dataURL string) (mimeType, base64Data string, ok bool) {
	trimmed := strings.TrimSpace(dataURL)
	if !strings.HasPrefix(trimmed, "data:image/") {
		return "", "", false
	}
	commaIdx := strings.IndexByte(trimmed, ',')
	if commaIdx <= 0 {
		return "", "", false
	}
	meta := trimmed[len("data:"):commaIdx]
	payload := strings.TrimSpace(trimmed[commaIdx+1:])
	if payload == "" {
		return "", "", false
	}
	semiIdx := strings.IndexByte(meta, ';')
	if semiIdx <= 0 || !strings.Contains(strings.ToLower(meta[semiIdx+1:]), "base64") {
		return "", "", false
	}
	mime := strings.TrimSpace(meta[:semiIdx])
	if !strings.HasPrefix(mime, "image/") {
		return "", "", false
	}
	return mime, payload, true
}

// EstimatedImageTokens is the shared fixed token estimate reserved for each attached image
// when falling back to local prompt token estimation or computing context budgets.
const EstimatedImageTokens = 512

// isCJKOrFullwidthRune 判断字符是否为中日韩表意文字、假名、韩文或全角/CJK 标点符号。
func isCJKOrFullwidthRune(r rune) bool {
	if unicode.Is(unicode.Han, r) {
		return true
	}
	return (r >= 0x3000 && r <= 0x303F) || // CJK 符号和标点
		(r >= 0x3040 && r <= 0x30FF) || // 平假名、片假名
		(r >= 0xAC00 && r <= 0xD7AF) || // 韩文音节
		(r >= 0xFE30 && r <= 0xFE4F) || // CJK 兼容形式
		(r >= 0xFF00 && r <= 0xFFEF) // 半角及全角形式
}

// EstimateTokens 采用纯 Go 轻量级字符权重估算文本 Token 数量：
// - ASCII 字符按约 3.5 字符/token（1/3.5）估算，保持英文估算口径兼容；
// - CJK 与全角字符按 1.0 token/字符估算，消除中文文本 2.5~3.5 倍低估；
// - 其余非 ASCII 字符（数学符号、希腊字母、Emoji 等）按 0.6 token/字符估算。
func EstimateTokens(text string) int {
	if text == "" {
		return 0
	}
	var tokens float64
	for _, r := range text {
		switch {
		case r <= 0x7F:
			tokens += 1.0 / 3.5
		case isCJKOrFullwidthRune(r):
			tokens += 1.0
		default:
			tokens += 0.6
		}
	}
	return int(math.Ceil(tokens))
}

func EstimatePromptTokens(messages []Message) int {
	sum := 0
	for _, m := range messages {
		sum += EstimateTokens(m.Content)
		sum += EstimateMessageImageTokens(m)
		if len(m.ToolCalls) > 0 {
			if b, err := json.Marshal(m.ToolCalls); err == nil {
				sum += EstimateTokens(string(b))
			}
		}
	}
	return sum
}

func buildInvocationResult(reply, model string, messages []Message, promptTokens, completionTokens, totalTokens int, toolCalls []ToolCall, finishReason string) InvocationResult {
	isEstimated := false
	if promptTokens <= 0 {
		promptTokens = EstimatePromptTokens(messages)
		isEstimated = true
	}
	if completionTokens <= 0 {
		if reply != "" {
			completionTokens = EstimateTokens(reply)
			isEstimated = true
		} else if len(toolCalls) > 0 {
			if b, err := json.Marshal(toolCalls); err == nil {
				completionTokens = EstimateTokens(string(b))
				isEstimated = true
			}
		}
	}
	if totalTokens <= 0 || totalTokens < promptTokens+completionTokens {
		totalTokens = promptTokens + completionTokens
	}
	return InvocationResult{
		Reply:            reply,
		Model:            model,
		PromptTokens:     promptTokens,
		CompletionTokens: completionTokens,
		TotalTokens:      totalTokens,
		IsEstimated:      isEstimated,
		ToolCalls:        toolCalls,
		FinishReason:     finishReason,
	}
}

func buildProviderStatus(adapter ProviderAdapter, isDefault bool, configuredMsg, unconfiguredMsg string) ProviderStatus {
	configured := adapter.IsConfigured()
	reason := unconfiguredMsg
	if configured {
		reason = configuredMsg
	}
	return ProviderStatus{
		ID:           adapter.ID(),
		Name:         adapter.Name(),
		Model:        adapter.DefaultModel(),
		Configured:   configured,
		Healthy:      configured,
		IsDefault:    isDefault,
		Mode:         adapter.Mode(),
		Capabilities: adapter.Capabilities(),
		Reason:       reason,
	}
}

func applyCircuitStatus(status ProviderStatus, snap CircuitSnapshot) ProviderStatus {
	if !status.Configured || status.ID == ProviderMock {
		return status
	}
	switch snap.State {
	case CircuitOpen:
		status.Healthy = false
		secs := max(int(math.Ceil(snap.RetryAfter.Seconds())), 1)
		status.Reason = fmt.Sprintf("Circuit breaker open (%d consecutive failures; retry in %ds)", snap.ConsecutiveFailures, secs)
	case CircuitHalfOpen:
		status.Healthy = false
		status.Reason = "Circuit breaker half-open (awaiting recovery probe)"
	default:
		status.Healthy = true
	}
	return status
}

// EmitTextInChunks splits text into rune-safe chunks and emits each via onDelta.
func EmitTextInChunks(ctx context.Context, text string, chunkSize int, onDelta DeltaCallback) {
	if text == "" || onDelta == nil {
		return
	}
	if chunkSize <= 0 {
		chunkSize = 24
	}
	runes := []rune(text)
	for i := 0; i < len(runes); i += chunkSize {
		if ctx != nil && ctx.Err() != nil {
			return
		}
		end := min(i+chunkSize, len(runes))
		onDelta(string(runes[i:end]))
	}
}

// ExtractJSONObject parses the first valid JSON object from an LLM reply (handling markdown code fences).
func ExtractJSONObject(raw string) map[string]any {
	cleaned := strings.TrimSpace(raw)
	if cleaned == "" {
		return nil
	}
	// Strip ```json ... ``` fences if present
	if strings.HasPrefix(cleaned, "```") {
		lines := strings.Split(cleaned, "\n")
		if len(lines) >= 2 {
			lines = lines[1:]
			if len(lines) > 0 && strings.TrimSpace(lines[len(lines)-1]) == "```" {
				lines = lines[:len(lines)-1]
			}
			cleaned = strings.TrimSpace(strings.Join(lines, "\n"))
		}
	}

	var obj map[string]any
	if err := json.Unmarshal([]byte(cleaned), &obj); err == nil && obj != nil {
		return obj
	}

	start := strings.IndexByte(cleaned, '{')
	end := strings.LastIndexByte(cleaned, '}')
	if start >= 0 && end > start {
		sub := cleaned[start : end+1]
		if err := json.Unmarshal([]byte(sub), &obj); err == nil && obj != nil {
			return obj
		}
	}
	return nil
}

func parseToolCallArgs(raw any) (map[string]any, string) {
	if raw == nil {
		return map[string]any{}, ""
	}
	switch v := raw.(type) {
	case map[string]any:
		return v, ""
	case string:
		trimmed := strings.TrimSpace(v)
		if trimmed == "" {
			return map[string]any{}, ""
		}
		var out map[string]any
		if err := json.Unmarshal([]byte(trimmed), &out); err == nil && out != nil {
			return out, ""
		}
		return map[string]any{}, trimmed
	default:
		b, err := json.Marshal(v)
		if err != nil {
			return map[string]any{}, fmt.Sprintf("%v", v)
		}
		var out map[string]any
		if err := json.Unmarshal(b, &out); err == nil && out != nil {
			return out, ""
		}
		return map[string]any{}, string(b)
	}
}
