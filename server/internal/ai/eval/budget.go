package eval

import (
	"fmt"
	"math"
	"strings"
	"sync"

	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
)

const (
	offlineReplayInputMicrosPer1M  int64 = 1_000_000  // $1.00 / 1M prompt tokens (deterministic offline test rate)
	offlineReplayOutputMicrosPer1M int64 = 3_000_000  // $3.00 / 1M completion tokens
	fallbackUnknownInputMicros1M   int64 = 2_500_000  // $2.50 / 1M conservative fallback for unknown online models
	fallbackUnknownOutputMicros1M  int64 = 10_000_000 // $10.00 / 1M conservative fallback for unknown online models
)

func inferProviderFromModel(model string) ai.ProviderID {
	m := strings.ToLower(strings.TrimSpace(model))
	switch {
	case strings.HasPrefix(m, "gemini-"):
		return ai.ProviderGemini
	case strings.HasPrefix(m, "claude-"):
		return ai.ProviderAnthropic
	case strings.HasPrefix(m, "gpt-"),
		strings.HasPrefix(m, "o1"),
		strings.HasPrefix(m, "o3"),
		strings.HasPrefix(m, "o4"):
		return ai.ProviderOpenAI
	default:
		return ""
	}
}

func evalTokensToMicros(tokens int, rateMicrosPer1M int64) int64 {
	if tokens <= 0 || rateMicrosPer1M <= 0 {
		return 0
	}
	return (int64(tokens)*rateMicrosPer1M + 500_000) / 1_000_000
}

// EstimateUsageCostMicros calculates estimated micro-USD cost using the production
// ai.DefaultPricingCatalog (inheriting AI_MODEL_PRICING_JSON overrides and cached/reasoning
// token rules). Unknown offline replay or custom models fall back to deterministic micro rates.
func EstimateUsageCostMicros(
	provider ai.ProviderID,
	model string,
	promptTokens int,
	completionTokens int,
	cachedTokens int,
	cacheCreationTokens int,
	reasoningTokens int,
) int64 {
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

	effProvider := provider
	if effProvider == "" {
		effProvider = inferProviderFromModel(model)
	}

	if micros, ok := ai.DefaultPricingCatalog().EstimateCostMicros(
		effProvider,
		model,
		promptTokens,
		completionTokens,
		cachedTokens,
		cacheCreationTokens,
		reasoningTokens,
	); ok {
		return micros
	}

	// Retry with model-inferred provider in case caller passed "custom" or another alias for a known model.
	if inferred := inferProviderFromModel(model); inferred != "" && inferred != effProvider {
		if micros, ok := ai.DefaultPricingCatalog().EstimateCostMicros(
			inferred,
			model,
			promptTokens,
			completionTokens,
			cachedTokens,
			cacheCreationTokens,
			reasoningTokens,
		); ok {
			return micros
		}
	}

	lowerModel := strings.ToLower(strings.TrimSpace(model))
	inRate := fallbackUnknownInputMicros1M
	outRate := fallbackUnknownOutputMicros1M
	if strings.Contains(lowerModel, "triedu-k12-eval-replay") {
		inRate = offlineReplayInputMicrosPer1M
		outRate = offlineReplayOutputMicrosPer1M
	}

	cachedInput := min(cachedTokens, promptTokens)
	uncachedInput := max(promptTokens-cachedInput, 0)
	reasoning := min(reasoningTokens, completionTokens)
	stdOutput := max(completionTokens-reasoning, 0)

	return evalTokensToMicros(uncachedInput, inRate) +
		evalTokensToMicros(cachedInput, inRate) +
		evalTokensToMicros(cacheCreationTokens, inRate) +
		evalTokensToMicros(stdOutput, outRate) +
		evalTokensToMicros(reasoning, outRate)
}

// EstimateUsageCostUSD calculates estimated USD cost for a single LLM call using production micro-USD pricing.
func EstimateUsageCostUSD(
	provider ai.ProviderID,
	model string,
	promptTokens int,
	completionTokens int,
	cachedTokens int,
	cacheCreationTokens int,
	reasoningTokens int,
) float64 {
	micros := EstimateUsageCostMicros(
		provider,
		model,
		promptTokens,
		completionTokens,
		cachedTokens,
		cacheCreationTokens,
		reasoningTokens,
	)
	return float64(micros) / 1_000_000.0
}

// EstimateCostUSD calculates estimated USD cost for a single LLM call (convenience wrapper).
func EstimateCostUSD(model string, promptTokens, completionTokens int) float64 {
	return EstimateUsageCostUSD("", model, promptTokens, completionTokens, 0, 0, 0)
}

type sampleUsage struct {
	promptTokens     int
	completionTokens int
	totalTokens      int
	costMicros       int64
	costUSD          float64
	calls            int
}

type budgetTracker struct {
	mu         sync.Mutex
	maxTokens  int
	maxCostUSD float64

	total           UsageSummary
	totalCostMicros int64
	perSample       map[string]*sampleUsage
	tripped         bool
	tripReason      string
	tripMsg         string
	trippedAt       string
}

func newBudgetTracker(maxTokens int, maxCostUSD float64) *budgetTracker {
	return &budgetTracker{
		maxTokens:  maxTokens,
		maxCostUSD: maxCostUSD,
		perSample:  make(map[string]*sampleUsage),
	}
}

func (b *budgetTracker) Record(sampleID, model string, promptTokens, completionTokens, totalTokens int) {
	b.RecordUsage(sampleID, "", model, promptTokens, completionTokens, totalTokens, 0, 0, 0)
}

func (b *budgetTracker) RecordUsage(
	sampleID string,
	provider ai.ProviderID,
	model string,
	promptTokens int,
	completionTokens int,
	totalTokens int,
	cachedTokens int,
	cacheCreationTokens int,
	reasoningTokens int,
) {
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
	if totalTokens <= 0 {
		totalTokens = promptTokens + completionTokens
	}
	costMicros := EstimateUsageCostMicros(
		provider,
		model,
		promptTokens,
		completionTokens,
		cachedTokens,
		cacheCreationTokens,
		reasoningTokens,
	)

	b.mu.Lock()
	defer b.mu.Unlock()

	b.total.PromptTokens += promptTokens
	b.total.CompletionTokens += completionTokens
	b.total.TotalTokens += totalTokens
	b.total.CachedTokens += cachedTokens
	b.total.CacheCreationTokens += cacheCreationTokens
	b.total.ReasoningTokens += reasoningTokens
	b.totalCostMicros += costMicros
	b.total.EstimatedCostUSD = math.Round(float64(b.totalCostMicros)) / 1_000_000.0
	b.total.LLMCalls++

	if sampleID != "" {
		su := b.perSample[sampleID]
		if su == nil {
			su = &sampleUsage{}
			b.perSample[sampleID] = su
		}
		su.promptTokens += promptTokens
		su.completionTokens += completionTokens
		su.totalTokens += totalTokens
		su.costMicros += costMicros
		su.costUSD = math.Round(float64(su.costMicros)) / 1_000_000.0
		su.calls++
	}

	if !b.tripped {
		if b.maxTokens > 0 && b.total.TotalTokens >= b.maxTokens {
			b.tripped = true
			b.tripReason = "max_tokens_exceeded"
			b.trippedAt = sampleID
			b.tripMsg = fmt.Sprintf("累计 Token 消耗 %d 已达到或超过硬上限 %d（触发于样本 %s），已熔断中止后续样本",
				b.total.TotalTokens, b.maxTokens, sampleID)
		} else if b.maxCostUSD > 0 && b.total.EstimatedCostUSD+1e-12 >= b.maxCostUSD {
			b.tripped = true
			b.tripReason = "max_cost_usd_exceeded"
			b.trippedAt = sampleID
			b.tripMsg = fmt.Sprintf("累计估算费用 $%.6f 已达到或超过硬上限 $%.6f（触发于样本 %s），已熔断中止后续样本",
				b.total.EstimatedCostUSD, b.maxCostUSD, sampleID)
		}
	}
}

func (b *budgetTracker) IsTripped() bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.tripped
}

func (b *budgetTracker) SampleUsage(sampleID string) sampleUsage {
	b.mu.Lock()
	defer b.mu.Unlock()
	if su := b.perSample[sampleID]; su != nil {
		return *su
	}
	return sampleUsage{}
}

func (b *budgetTracker) Snapshot(skippedSamples int) (UsageSummary, BudgetStatus) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.total, BudgetStatus{
		MaxTokens:          b.maxTokens,
		MaxCostUSD:         b.maxCostUSD,
		Tripped:            b.tripped,
		TripReason:         b.tripReason,
		TripMessage:        b.tripMsg,
		TrippedAfterSample: b.trippedAt,
		SkippedSamples:     skippedSamples,
	}
}
