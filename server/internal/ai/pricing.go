package ai

import (
	"context"
	"encoding/json"
	"log/slog"
	"math"
	"os"
	"strings"
	"sync"
	"time"
)

const (
	defaultPricingMissWarnWindow = 5 * time.Minute
	maxPricingMissWarnEntries    = 1024
)

// ModelPricingRule defines per-1M-token unit prices in micro-USD (1 USD = 1,000,000 micros)
// so cost calculations stay strictly integer-based without floating-point drift.
// Example: $2.50 / 1M tokens == 2_500_000 micros per 1M tokens.
type ModelPricingRule struct {
	Provider                   string `json:"provider"`                   // e.g. "openai", "anthropic", "gemini", "*" (wildcard)
	ModelPattern               string `json:"modelPattern"`               // exact model name or prefix ending with "*" (e.g. "gpt-4o-mini*")
	InputMicrosPer1M           int64  `json:"inputMicrosPer1M"`           // uncached input tokens
	OutputMicrosPer1M          int64  `json:"outputMicrosPer1M"`          // standard output tokens
	CachedInputMicrosPer1M     int64  `json:"cachedInputMicrosPer1M"`             // cache read input tokens (defaults to InputMicrosPer1M if 0)
	CacheCreationMicrosPer1M   int64  `json:"cacheCreationMicrosPer1M"`           // cache write/creation tokens (defaults to InputMicrosPer1M if 0)
	ReasoningOutputMicrosPer1M int64  `json:"reasoningOutputMicrosPer1M"`         // reasoning/thought tokens (defaults to OutputMicrosPer1M if 0)
	AudioMicrosPerMinute       int64  `json:"audioMicrosPerMinute,omitempty"`     // speech-to-text audio duration rate in micro-USD per minute
}

// PricingCatalog resolves model unit pricing rules and computes integer micro-USD cost estimates.
type PricingCatalog struct {
	mu             sync.RWMutex
	rules          []ModelPricingRule
	missWarnMu     sync.Mutex
	missWarnLast   map[string]time.Time
	missWarnWindow time.Duration
	now            func() time.Time
}

// DefaultModelPricingRules provides built-in reference rates (micro-USD per 1M tokens)
// for major OpenAI, Anthropic, and Gemini model families.
var DefaultModelPricingRules = []ModelPricingRule{
	// OpenAI
	{Provider: "openai", ModelPattern: "gpt-4o-mini*", InputMicrosPer1M: 150_000, OutputMicrosPer1M: 600_000, CachedInputMicrosPer1M: 75_000},
	{Provider: "openai", ModelPattern: "gpt-4o*", InputMicrosPer1M: 2_500_000, OutputMicrosPer1M: 10_000_000, CachedInputMicrosPer1M: 1_250_000},
	{Provider: "openai", ModelPattern: "gpt-4.1-nano*", InputMicrosPer1M: 100_000, OutputMicrosPer1M: 400_000, CachedInputMicrosPer1M: 25_000},
	{Provider: "openai", ModelPattern: "gpt-4.1-mini*", InputMicrosPer1M: 400_000, OutputMicrosPer1M: 1_600_000, CachedInputMicrosPer1M: 100_000},
	{Provider: "openai", ModelPattern: "gpt-4.1*", InputMicrosPer1M: 2_000_000, OutputMicrosPer1M: 8_000_000, CachedInputMicrosPer1M: 500_000},
	{Provider: "openai", ModelPattern: "o4-mini*", InputMicrosPer1M: 1_100_000, OutputMicrosPer1M: 4_400_000, CachedInputMicrosPer1M: 275_000, ReasoningOutputMicrosPer1M: 4_400_000},
	{Provider: "openai", ModelPattern: "o3-mini*", InputMicrosPer1M: 1_100_000, OutputMicrosPer1M: 4_400_000, CachedInputMicrosPer1M: 550_000, ReasoningOutputMicrosPer1M: 4_400_000},
	{Provider: "openai", ModelPattern: "o3*", InputMicrosPer1M: 2_000_000, OutputMicrosPer1M: 8_000_000, CachedInputMicrosPer1M: 500_000, ReasoningOutputMicrosPer1M: 8_000_000},
	{Provider: "openai", ModelPattern: "o1*", InputMicrosPer1M: 15_000_000, OutputMicrosPer1M: 60_000_000, CachedInputMicrosPer1M: 7_500_000, ReasoningOutputMicrosPer1M: 60_000_000},

	// Anthropic Claude
	{Provider: "anthropic", ModelPattern: "claude-3-5-haiku*", InputMicrosPer1M: 800_000, OutputMicrosPer1M: 4_000_000, CachedInputMicrosPer1M: 80_000, CacheCreationMicrosPer1M: 1_000_000},
	{Provider: "anthropic", ModelPattern: "claude-haiku-4*", InputMicrosPer1M: 800_000, OutputMicrosPer1M: 4_000_000, CachedInputMicrosPer1M: 80_000, CacheCreationMicrosPer1M: 1_000_000},
	{Provider: "anthropic", ModelPattern: "claude-3-5-sonnet*", InputMicrosPer1M: 3_000_000, OutputMicrosPer1M: 15_000_000, CachedInputMicrosPer1M: 300_000, CacheCreationMicrosPer1M: 3_750_000},
	{Provider: "anthropic", ModelPattern: "claude-3-7-sonnet*", InputMicrosPer1M: 3_000_000, OutputMicrosPer1M: 15_000_000, CachedInputMicrosPer1M: 300_000, CacheCreationMicrosPer1M: 3_750_000},
	{Provider: "anthropic", ModelPattern: "claude-sonnet-4*", InputMicrosPer1M: 3_000_000, OutputMicrosPer1M: 15_000_000, CachedInputMicrosPer1M: 300_000, CacheCreationMicrosPer1M: 3_750_000},
	{Provider: "anthropic", ModelPattern: "claude-3-opus*", InputMicrosPer1M: 15_000_000, OutputMicrosPer1M: 75_000_000, CachedInputMicrosPer1M: 1_500_000, CacheCreationMicrosPer1M: 18_750_000},
	{Provider: "anthropic", ModelPattern: "claude-opus-4*", InputMicrosPer1M: 15_000_000, OutputMicrosPer1M: 75_000_000, CachedInputMicrosPer1M: 1_500_000, CacheCreationMicrosPer1M: 18_750_000},

	// Google Gemini
	{Provider: "gemini", ModelPattern: "gemini-2.5-flash-lite*", InputMicrosPer1M: 100_000, OutputMicrosPer1M: 400_000, CachedInputMicrosPer1M: 25_000, ReasoningOutputMicrosPer1M: 400_000},
	{Provider: "gemini", ModelPattern: "gemini-2.5-flash*", InputMicrosPer1M: 300_000, OutputMicrosPer1M: 2_500_000, CachedInputMicrosPer1M: 75_000, ReasoningOutputMicrosPer1M: 2_500_000},
	{Provider: "gemini", ModelPattern: "gemini-2.5-pro*", InputMicrosPer1M: 1_250_000, OutputMicrosPer1M: 10_000_000, CachedInputMicrosPer1M: 312_500, ReasoningOutputMicrosPer1M: 10_000_000},
	{Provider: "gemini", ModelPattern: "gemini-2.0-flash*", InputMicrosPer1M: 100_000, OutputMicrosPer1M: 400_000, CachedInputMicrosPer1M: 25_000},
	{Provider: "gemini", ModelPattern: "gemini-1.5-flash*", InputMicrosPer1M: 75_000, OutputMicrosPer1M: 300_000, CachedInputMicrosPer1M: 18_750},
	{Provider: "gemini", ModelPattern: "gemini-1.5-pro*", InputMicrosPer1M: 1_250_000, OutputMicrosPer1M: 5_000_000, CachedInputMicrosPer1M: 312_500},

	// DeepSeek（兼容 OpenAI 协议与自定义网关，统一使用通配 provider "*"）
	{Provider: "*", ModelPattern: "deepseek-reasoner*", InputMicrosPer1M: 550_000, OutputMicrosPer1M: 2_190_000, CachedInputMicrosPer1M: 140_000, ReasoningOutputMicrosPer1M: 2_190_000},
	{Provider: "*", ModelPattern: "deepseek-r1*", InputMicrosPer1M: 550_000, OutputMicrosPer1M: 2_190_000, CachedInputMicrosPer1M: 140_000, ReasoningOutputMicrosPer1M: 2_190_000},
	{Provider: "*", ModelPattern: "deepseek-chat*", InputMicrosPer1M: 270_000, OutputMicrosPer1M: 1_100_000, CachedInputMicrosPer1M: 70_000},
	{Provider: "*", ModelPattern: "deepseek-v3*", InputMicrosPer1M: 270_000, OutputMicrosPer1M: 1_100_000, CachedInputMicrosPer1M: 70_000},

	// Alibaba Qwen（通义千问）
	{Provider: "*", ModelPattern: "qwen-max*", InputMicrosPer1M: 1_600_000, OutputMicrosPer1M: 6_400_000, CachedInputMicrosPer1M: 400_000},
	{Provider: "*", ModelPattern: "qwen-plus*", InputMicrosPer1M: 400_000, OutputMicrosPer1M: 1_200_000, CachedInputMicrosPer1M: 100_000},
	{Provider: "*", ModelPattern: "qwen-turbo*", InputMicrosPer1M: 50_000, OutputMicrosPer1M: 200_000, CachedInputMicrosPer1M: 12_500},
	{Provider: "*", ModelPattern: "qwen-vl-max*", InputMicrosPer1M: 1_600_000, OutputMicrosPer1M: 4_800_000},
	{Provider: "*", ModelPattern: "qwen-vl-plus*", InputMicrosPer1M: 400_000, OutputMicrosPer1M: 1_200_000},
	{Provider: "*", ModelPattern: "qwq*", InputMicrosPer1M: 200_000, OutputMicrosPer1M: 600_000, ReasoningOutputMicrosPer1M: 600_000},
	{Provider: "*", ModelPattern: "qwen3*", InputMicrosPer1M: 400_000, OutputMicrosPer1M: 1_200_000, CachedInputMicrosPer1M: 100_000},
	{Provider: "*", ModelPattern: "qwen2.5*", InputMicrosPer1M: 200_000, OutputMicrosPer1M: 600_000},

	// Zhipu GLM（智谱清言）
	{Provider: "*", ModelPattern: "glm-4-plus*", InputMicrosPer1M: 700_000, OutputMicrosPer1M: 700_000},
	{Provider: "*", ModelPattern: "glm-4-air*", InputMicrosPer1M: 140_000, OutputMicrosPer1M: 140_000},
	{Provider: "*", ModelPattern: "glm-4-flash*", InputMicrosPer1M: 15_000, OutputMicrosPer1M: 15_000},
	{Provider: "*", ModelPattern: "glm-4v*", InputMicrosPer1M: 700_000, OutputMicrosPer1M: 700_000},
	{Provider: "*", ModelPattern: "glm-4*", InputMicrosPer1M: 700_000, OutputMicrosPer1M: 700_000},
	{Provider: "*", ModelPattern: "glm-z1*", InputMicrosPer1M: 700_000, OutputMicrosPer1M: 700_000, ReasoningOutputMicrosPer1M: 700_000},

	// ByteDance Doubao（字节豆包）
	{Provider: "*", ModelPattern: "doubao-1-5-pro*", InputMicrosPer1M: 110_000, OutputMicrosPer1M: 280_000},
	{Provider: "*", ModelPattern: "doubao-1.5-pro*", InputMicrosPer1M: 110_000, OutputMicrosPer1M: 280_000},
	{Provider: "*", ModelPattern: "doubao-1-5-lite*", InputMicrosPer1M: 42_000, OutputMicrosPer1M: 84_000},
	{Provider: "*", ModelPattern: "doubao-1.5-lite*", InputMicrosPer1M: 42_000, OutputMicrosPer1M: 84_000},
	{Provider: "*", ModelPattern: "doubao-pro*", InputMicrosPer1M: 110_000, OutputMicrosPer1M: 280_000},
	{Provider: "*", ModelPattern: "doubao-lite*", InputMicrosPer1M: 42_000, OutputMicrosPer1M: 84_000},
	{Provider: "*", ModelPattern: "doubao-seed*", InputMicrosPer1M: 110_000, OutputMicrosPer1M: 280_000},
	{Provider: "*", ModelPattern: "doubao-*", InputMicrosPer1M: 110_000, OutputMicrosPer1M: 280_000},

	// Speech-to-Text (Audio)
	{Provider: "openai", ModelPattern: "whisper-1*", AudioMicrosPerMinute: 6_000},
	{Provider: "openai", ModelPattern: "gpt-4o-mini-transcribe*", AudioMicrosPerMinute: 3_000},
	{Provider: "openai", ModelPattern: "gpt-4o-transcribe*", AudioMicrosPerMinute: 6_000},
	{Provider: "*", ModelPattern: "whisper*", AudioMicrosPerMinute: 6_000},
}

// NormalizeModelName 规范化模型名称：去首尾空白并转小写，剥离代理网关或官方路径中的厂商前缀
// （例如 "openai/gpt-4o" -> "gpt-4o"、"anthropic/claude-sonnet-4" -> "claude-sonnet-4"、
// "google/gemini-2.5-flash" -> "gemini-2.5-flash"、"models/gemini-2.5-flash" -> "gemini-2.5-flash"）。
func NormalizeModelName(model string) string {
	normalized := strings.ToLower(strings.TrimSpace(model))
	if normalized == "" {
		return ""
	}
	if slashIdx := strings.LastIndex(normalized, "/"); slashIdx >= 0 && slashIdx+1 < len(normalized) {
		normalized = strings.TrimSpace(normalized[slashIdx+1:])
	}
	return normalized
}

func inferProviderFromModelPrefix(rawLowerModel string) (string, bool) {
	slashIdx := strings.Index(rawLowerModel, "/")
	if slashIdx <= 0 {
		return "", false
	}
	prefix := strings.TrimSpace(rawLowerModel[:slashIdx])
	switch prefix {
	case "openai":
		return string(ProviderOpenAI), true
	case "anthropic":
		return string(ProviderAnthropic), true
	case "google", "gemini", "models":
		return string(ProviderGemini), true
	default:
		if p, ok := NormalizeProviderID(prefix); ok {
			return string(p), true
		}
		return "", false
	}
}

func inferProviderFromBareModelName(normModel string) (string, bool) {
	m := strings.ToLower(strings.TrimSpace(normModel))
	if m == "" {
		return "", false
	}
	switch {
	case strings.HasPrefix(m, "gpt-"),
		m == "o1" || strings.HasPrefix(m, "o1-"),
		m == "o3" || strings.HasPrefix(m, "o3-"),
		m == "o4" || strings.HasPrefix(m, "o4-"):
		return string(ProviderOpenAI), true
	case strings.HasPrefix(m, "claude-"):
		return string(ProviderAnthropic), true
	case strings.HasPrefix(m, "gemini-"):
		return string(ProviderGemini), true
	case strings.HasPrefix(m, "deepseek-"),
		strings.HasPrefix(m, "qwen-"),
		strings.HasPrefix(m, "qwen2"),
		strings.HasPrefix(m, "qwen3"),
		strings.HasPrefix(m, "qwq"),
		strings.HasPrefix(m, "glm-"),
		strings.HasPrefix(m, "doubao-"):
		return "*", true
	default:
		return "", false
	}
}

var defaultPricingCatalog = newDefaultPricingCatalog()

func buildDefaultPricingRules() []ModelPricingRule {
	rules := make([]ModelPricingRule, 0, len(DefaultModelPricingRules))
	if raw := strings.TrimSpace(os.Getenv("AI_MODEL_PRICING_JSON")); raw != "" {
		var envRules []ModelPricingRule
		if err := json.Unmarshal([]byte(raw), &envRules); err != nil {
			slog.Error("ai_pricing_env_parse_failed",
				slog.String("env", "AI_MODEL_PRICING_JSON"),
				slog.String("error", err.Error()),
			)
		} else {
			for _, r := range envRules {
				if strings.TrimSpace(r.ModelPattern) != "" {
					rules = append(rules, r)
				}
			}
		}
	}
	rules = append(rules, DefaultModelPricingRules...)
	return rules
}

func newDefaultPricingCatalog() *PricingCatalog {
	return &PricingCatalog{rules: buildDefaultPricingRules()}
}

// DefaultPricingCatalog returns the shared production pricing catalog initialized from
// AI_MODEL_PRICING_JSON overrides and DefaultModelPricingRules.
func DefaultPricingCatalog() *PricingCatalog {
	return defaultPricingCatalog
}

// ReloadDefaultPricingCatalog refreshes the shared default pricing catalog from the current
// AI_MODEL_PRICING_JSON environment variable and DefaultModelPricingRules.
func ReloadDefaultPricingCatalog() *PricingCatalog {
	rules := buildDefaultPricingRules()
	defaultPricingCatalog.mu.Lock()
	defaultPricingCatalog.rules = rules
	defaultPricingCatalog.mu.Unlock()
	return defaultPricingCatalog
}

// NewPricingCatalog builds an isolated PricingCatalog from explicit rules (useful for tests or custom configs).
func NewPricingCatalog(rules []ModelPricingRule) *PricingCatalog {
	cp := make([]ModelPricingRule, len(rules))
	copy(cp, rules)
	return &PricingCatalog{rules: cp}
}

func matchPricingRules(rules []ModelPricingRule, normProvider, normModel string) (ModelPricingRule, bool) {
	var (
		bestRule  ModelPricingRule
		bestScore int
		matched   bool
	)

	for _, rule := range rules {
		ruleProv := strings.ToLower(strings.TrimSpace(rule.Provider))
		if ruleProv != "" && ruleProv != "*" {
			if p, ok := NormalizeProviderID(ruleProv); ok {
				ruleProv = string(p)
			}
			if ruleProv != normProvider {
				continue
			}
		}

		pattern := strings.ToLower(strings.TrimSpace(rule.ModelPattern))
		if pattern == "" {
			continue
		}

		provScore := 0
		if ruleProv == normProvider && normProvider != "" {
			provScore = 10000
		}

		var modelScore int
		switch {
		case pattern == normModel:
			// Exact match always outranks prefix matches.
			modelScore = 5000 + len(pattern)
		case strings.HasSuffix(pattern, "*"):
			prefix := strings.TrimSuffix(pattern, "*")
			if prefix == "" {
				// Catch-all "*"
				modelScore = 1
			} else if strings.HasPrefix(normModel, prefix) {
				modelScore = 100 + len(prefix)
			} else {
				continue
			}
		default:
			continue
		}

		score := provScore + modelScore
		if !matched || score > bestScore {
			bestRule = rule
			bestScore = score
			matched = true
		}
	}

	return bestRule, matched
}

// Lookup finds the most specific matching pricing rule for provider and model.
// Precedence: raw model match first, then vendor-prefix-stripped fallback (e.g. "openai/", "anthropic/", "google/", "models/").
// Within each pass: exact provider > wildcard provider ("*"/empty); exact model > longest prefix match > wildcard "*".
func (c *PricingCatalog) Lookup(provider ProviderID, model string) (ModelPricingRule, bool) {
	return c.LookupContext(context.Background(), provider, model)
}

func (c *PricingCatalog) shouldLogPricingMiss(provider, model string) bool {
	if c == nil {
		return false
	}
	nowFn := c.now
	if nowFn == nil {
		nowFn = time.Now
	}
	now := nowFn()
	window := c.missWarnWindow
	if window <= 0 {
		window = defaultPricingMissWarnWindow
	}
	key := provider + "|" + model

	c.missWarnMu.Lock()
	defer c.missWarnMu.Unlock()
	if c.missWarnLast == nil {
		c.missWarnLast = make(map[string]time.Time)
	}
	if last, ok := c.missWarnLast[key]; ok && now.Sub(last) < window {
		return false
	}
	if len(c.missWarnLast) >= maxPricingMissWarnEntries {
		for k, ts := range c.missWarnLast {
			if now.Sub(ts) >= window {
				delete(c.missWarnLast, k)
			}
		}
		if len(c.missWarnLast) >= maxPricingMissWarnEntries {
			clear(c.missWarnLast)
		}
	}
	c.missWarnLast[key] = now
	return true
}

// LookupContext finds the most specific matching pricing rule for provider and model,
// propagating ctx to structured warning logs and rate-limiting repeated miss alerts per (provider, model).
func (c *PricingCatalog) LookupContext(ctx context.Context, provider ProviderID, model string) (ModelPricingRule, bool) {
	if c == nil {
		return ModelPricingRule{}, false
	}
	if ctx == nil {
		ctx = context.Background()
	}
	rawModel := strings.ToLower(strings.TrimSpace(model))
	if rawModel == "" {
		return ModelPricingRule{}, false
	}
	normProvider := strings.ToLower(strings.TrimSpace(string(provider)))
	if p, ok := NormalizeProviderID(normProvider); ok {
		normProvider = string(p)
	}
	if normProvider == string(ProviderMock) {
		return ModelPricingRule{}, false
	}

	c.mu.RLock()
	rules := c.rules
	c.mu.RUnlock()

	if rule, ok := matchPricingRules(rules, normProvider, rawModel); ok {
		return rule, true
	}

	strippedModel := NormalizeModelName(rawModel)
	if strippedModel != "" && strippedModel != rawModel {
		if rule, ok := matchPricingRules(rules, normProvider, strippedModel); ok {
			return rule, true
		}
		if inferredProv, ok := inferProviderFromModelPrefix(rawModel); ok && inferredProv != normProvider {
			if rule, ok := matchPricingRules(rules, inferredProv, strippedModel); ok {
				return rule, true
			}
		}
	}

	// Custom/compatible aggregation gateways often supply bare model names (e.g. "gpt-4o-mini").
	// After exact provider and AI_MODEL_PRICING_JSON overrides fail to match, infer canonical vendor
	// from the bare model prefix and retry against the rule catalog.
	if normProvider == string(ProviderCustom) || normProvider == "" {
		targetModel := strippedModel
		if targetModel == "" {
			targetModel = rawModel
		}
		if inferredProv, ok := inferProviderFromBareModelName(targetModel); ok && inferredProv != normProvider {
			if rule, ok := matchPricingRules(rules, inferredProv, targetModel); ok {
				return rule, true
			}
		}
	}

	if c.shouldLogPricingMiss(normProvider, rawModel) {
		slog.WarnContext(ctx, "ai_pricing_rule_not_found",
			slog.String("provider", normProvider),
			slog.String("model", rawModel),
			slog.String("normalized_model", strippedModel),
		)
	}
	return ModelPricingRule{}, false
}

func tokensToMicros(tokens int, rateMicrosPer1M int64) int64 {
	if tokens <= 0 || rateMicrosPer1M <= 0 {
		return 0
	}
	// Half-up integer rounding: (tokens * rateMicrosPer1M + 500_000) / 1_000_000
	return (int64(tokens)*rateMicrosPer1M + 500_000) / 1_000_000
}

// EstimateCostMicros calculates the estimated cost in micro-USD for a single AI invocation.
// Returns (0, false) safely when no pricing rule matches the provider/model.
func (c *PricingCatalog) EstimateCostMicros(
	provider ProviderID,
	model string,
	promptTokens int,
	completionTokens int,
	cachedTokens int,
	cacheCreationTokens int,
	reasoningTokens int,
) (int64, bool) {
	return c.EstimateCostMicrosContext(
		context.Background(),
		provider,
		model,
		promptTokens,
		completionTokens,
		cachedTokens,
		cacheCreationTokens,
		reasoningTokens,
	)
}

// EstimateCostMicrosContext calculates the estimated cost in micro-USD for a single AI invocation,
// propagating ctx to pricing miss logs.
func (c *PricingCatalog) EstimateCostMicrosContext(
	ctx context.Context,
	provider ProviderID,
	model string,
	promptTokens int,
	completionTokens int,
	cachedTokens int,
	cacheCreationTokens int,
	reasoningTokens int,
) (int64, bool) {
	if provider == ProviderMock {
		return 0, true
	}
	rule, ok := c.LookupContext(ctx, provider, model)
	if !ok {
		return 0, false
	}

	if promptTokens < 0 {
		promptTokens = 0
	}
	if completionTokens < 0 {
		completionTokens = 0
	}
	if cachedTokens < 0 {
		cachedTokens = 0
	}
	if cacheCreationTokens < 0 {
		cacheCreationTokens = 0
	}
	if reasoningTokens < 0 {
		reasoningTokens = 0
	}

	cachedRate := rule.CachedInputMicrosPer1M
	if cachedRate <= 0 {
		cachedRate = rule.InputMicrosPer1M
	}
	cacheCreateRate := rule.CacheCreationMicrosPer1M
	if cacheCreateRate <= 0 {
		cacheCreateRate = rule.InputMicrosPer1M
	}
	reasoningRate := rule.ReasoningOutputMicrosPer1M
	if reasoningRate <= 0 {
		reasoningRate = rule.OutputMicrosPer1M
	}

	var uncachedInput, cachedInput, cacheCreate int
	if provider == ProviderAnthropic {
		// Anthropic reports input_tokens exclusively for uncached input; cache_read and cache_creation are separate.
		uncachedInput = promptTokens
		cachedInput = cachedTokens
		cacheCreate = cacheCreationTokens
	} else {
		// OpenAI and Gemini include cached tokens inside prompt_tokens / promptTokenCount.
		cachedInput = min(cachedTokens, promptTokens)
		uncachedInput = max(promptTokens-cachedInput, 0)
		cacheCreate = cacheCreationTokens
	}

	var stdOutput, reasoning int
	if provider == ProviderGemini {
		// Gemini reports thoughtsTokenCount separately from candidatesTokenCount.
		stdOutput = completionTokens
		reasoning = reasoningTokens
	} else {
		// OpenAI includes reasoning_tokens inside completion_tokens.
		reasoning = min(reasoningTokens, completionTokens)
		stdOutput = max(completionTokens-reasoning, 0)
	}

	totalMicros := tokensToMicros(uncachedInput, rule.InputMicrosPer1M) +
		tokensToMicros(cachedInput, cachedRate) +
		tokensToMicros(cacheCreate, cacheCreateRate) +
		tokensToMicros(stdOutput, rule.OutputMicrosPer1M) +
		tokensToMicros(reasoning, reasoningRate)

	return totalMicros, true
}

// EstimateUsageCostMicros computes micro-USD cost using the default pricing catalog.
func EstimateUsageCostMicros(
	provider ProviderID,
	model string,
	promptTokens int,
	completionTokens int,
	cachedTokens int,
	cacheCreationTokens int,
	reasoningTokens int,
) (int64, bool) {
	return EstimateUsageCostMicrosContext(
		context.Background(),
		provider,
		model,
		promptTokens,
		completionTokens,
		cachedTokens,
		cacheCreationTokens,
		reasoningTokens,
	)
}

// EstimateUsageCostMicrosContext computes micro-USD cost using the default pricing catalog
// while propagating ctx to structured warning logs.
func EstimateUsageCostMicrosContext(
	ctx context.Context,
	provider ProviderID,
	model string,
	promptTokens int,
	completionTokens int,
	cachedTokens int,
	cacheCreationTokens int,
	reasoningTokens int,
) (int64, bool) {
	return defaultPricingCatalog.EstimateCostMicrosContext(
		ctx,
		provider,
		model,
		promptTokens,
		completionTokens,
		cachedTokens,
		cacheCreationTokens,
		reasoningTokens,
	)
}

// EstimateAudioCostMicros calculates the estimated micro-USD cost for an audio transcription call
// by ceiling durationSeconds to whole seconds (minimum 1 second) and computing integer ceiling micro-USD.
// Returns (0, false) when no audio pricing rule matches the provider/model.
func (c *PricingCatalog) EstimateAudioCostMicros(
	provider ProviderID,
	model string,
	durationSeconds float64,
) (int64, bool) {
	return c.EstimateAudioCostMicrosContext(context.Background(), provider, model, durationSeconds)
}

// EstimateAudioCostMicrosContext calculates the estimated micro-USD cost for an audio transcription call,
// propagating ctx to pricing miss logs.
func (c *PricingCatalog) EstimateAudioCostMicrosContext(
	ctx context.Context,
	provider ProviderID,
	model string,
	durationSeconds float64,
) (int64, bool) {
	if provider == ProviderMock {
		return 0, true
	}
	rule, ok := c.LookupContext(ctx, provider, model)
	if !ok || rule.AudioMicrosPerMinute <= 0 {
		return 0, false
	}

	billedSeconds := int64(1)
	if !math.IsNaN(durationSeconds) && !math.IsInf(durationSeconds, 0) && durationSeconds > 0 {
		if ceiled := int64(math.Ceil(durationSeconds)); ceiled > billedSeconds {
			billedSeconds = ceiled
		}
	}

	// Pure integer ceiling division: ceil(billedSeconds * AudioMicrosPerMinute / 60).
	return (billedSeconds*rule.AudioMicrosPerMinute + 59) / 60, true
}

// EstimateAudioCostMicros computes micro-USD audio transcription cost using the default pricing catalog.
func EstimateAudioCostMicros(provider ProviderID, model string, durationSeconds float64) (int64, bool) {
	return defaultPricingCatalog.EstimateAudioCostMicros(provider, model, durationSeconds)
}

// HasModelPricing reports whether the default pricing catalog has a configured rate for provider/model.
// Local mock provider is treated as intentionally free (true).
func HasModelPricing(provider ProviderID, model string) bool {
	return HasModelPricingContext(context.Background(), provider, model)
}

// HasModelPricingContext reports whether the default pricing catalog has a configured rate for provider/model,
// propagating ctx to structured warning logs.
func HasModelPricingContext(ctx context.Context, provider ProviderID, model string) bool {
	if provider == ProviderMock {
		return true
	}
	_, ok := defaultPricingCatalog.LookupContext(ctx, provider, model)
	return ok
}
