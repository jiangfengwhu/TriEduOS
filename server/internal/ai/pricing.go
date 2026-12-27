package ai

import (
	"encoding/json"
	"os"
	"strings"
	"sync"
)

// ModelPricingRule defines per-1M-token unit prices in micro-USD (1 USD = 1,000,000 micros)
// so cost calculations stay strictly integer-based without floating-point drift.
// Example: $2.50 / 1M tokens == 2_500_000 micros per 1M tokens.
type ModelPricingRule struct {
	Provider                   string `json:"provider"`                   // e.g. "openai", "anthropic", "gemini", "*" (wildcard)
	ModelPattern               string `json:"modelPattern"`               // exact model name or prefix ending with "*" (e.g. "gpt-4o-mini*")
	InputMicrosPer1M           int64  `json:"inputMicrosPer1M"`           // uncached input tokens
	OutputMicrosPer1M          int64  `json:"outputMicrosPer1M"`          // standard output tokens
	CachedInputMicrosPer1M     int64  `json:"cachedInputMicrosPer1M"`     // cache read input tokens (defaults to InputMicrosPer1M if 0)
	CacheCreationMicrosPer1M   int64  `json:"cacheCreationMicrosPer1M"`   // cache write/creation tokens (defaults to InputMicrosPer1M if 0)
	ReasoningOutputMicrosPer1M int64  `json:"reasoningOutputMicrosPer1M"` // reasoning/thought tokens (defaults to OutputMicrosPer1M if 0)
}

// PricingCatalog resolves model unit pricing rules and computes integer micro-USD cost estimates.
type PricingCatalog struct {
	mu    sync.RWMutex
	rules []ModelPricingRule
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
}

var defaultPricingCatalog = newDefaultPricingCatalog()

func buildDefaultPricingRules() []ModelPricingRule {
	rules := make([]ModelPricingRule, 0, len(DefaultModelPricingRules))
	if raw := strings.TrimSpace(os.Getenv("AI_MODEL_PRICING_JSON")); raw != "" {
		var envRules []ModelPricingRule
		if err := json.Unmarshal([]byte(raw), &envRules); err == nil {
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

// Lookup finds the most specific matching pricing rule for provider and model.
// Precedence: exact provider > wildcard provider ("*"/empty); exact model > longest prefix match > wildcard "*".
func (c *PricingCatalog) Lookup(provider ProviderID, model string) (ModelPricingRule, bool) {
	if c == nil {
		return ModelPricingRule{}, false
	}
	normModel := strings.ToLower(strings.TrimSpace(model))
	if normModel == "" {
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
	if provider == ProviderMock {
		return 0, true
	}
	rule, ok := c.Lookup(provider, model)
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
	return defaultPricingCatalog.EstimateCostMicros(
		provider,
		model,
		promptTokens,
		completionTokens,
		cachedTokens,
		cacheCreationTokens,
		reasoningTokens,
	)
}

// HasModelPricing reports whether the default pricing catalog has a configured rate for provider/model.
// Local mock provider is treated as intentionally free (true).
func HasModelPricing(provider ProviderID, model string) bool {
	if provider == ProviderMock {
		return true
	}
	_, ok := defaultPricingCatalog.Lookup(provider, model)
	return ok
}
