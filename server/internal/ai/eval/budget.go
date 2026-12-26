package eval

import (
	"fmt"
	"math"
	"strings"
	"sync"
)

// modelPricePerMillion defines conservative USD pricing per 1M input/output tokens.
type modelPricePerMillion struct {
	inputUSD  float64
	outputUSD float64
}

func resolveModelPricing(model string) modelPricePerMillion {
	m := strings.ToLower(strings.TrimSpace(model))
	switch {
	case strings.Contains(m, "gpt-4o-mini"):
		return modelPricePerMillion{inputUSD: 0.15, outputUSD: 0.60}
	case strings.Contains(m, "gpt-4o"):
		return modelPricePerMillion{inputUSD: 2.50, outputUSD: 10.00}
	case strings.Contains(m, "gpt-4.1-mini"), strings.Contains(m, "gpt-4.1-nano"):
		return modelPricePerMillion{inputUSD: 0.40, outputUSD: 1.60}
	case strings.Contains(m, "gpt-4.1"):
		return modelPricePerMillion{inputUSD: 2.00, outputUSD: 8.00}
	case strings.Contains(m, "gemini-2.0-flash"), strings.Contains(m, "gemini-2.5-flash"), strings.Contains(m, "gemini-1.5-flash"):
		return modelPricePerMillion{inputUSD: 0.15, outputUSD: 0.60}
	case strings.Contains(m, "gemini-2.5-pro"), strings.Contains(m, "gemini-1.5-pro"):
		return modelPricePerMillion{inputUSD: 1.25, outputUSD: 5.00}
	case strings.Contains(m, "claude-3-5-haiku"), strings.Contains(m, "claude-3-haiku"):
		return modelPricePerMillion{inputUSD: 0.80, outputUSD: 4.00}
	case strings.Contains(m, "claude"):
		return modelPricePerMillion{inputUSD: 3.00, outputUSD: 15.00}
	case strings.Contains(m, "triedu-k12-eval-replay"):
		// Deterministic offline unit rate ($1.00 / 1M prompt, $3.00 / 1M completion) so cost circuit-breakers are testable offline.
		return modelPricePerMillion{inputUSD: 1.00, outputUSD: 3.00}
	default:
		// Safe conservative default for unknown online models.
		return modelPricePerMillion{inputUSD: 2.50, outputUSD: 10.00}
	}
}

// EstimateCostUSD calculates estimated USD cost for a single LLM call.
func EstimateCostUSD(model string, promptTokens, completionTokens int) float64 {
	if promptTokens < 0 {
		promptTokens = 0
	}
	if completionTokens < 0 {
		completionTokens = 0
	}
	price := resolveModelPricing(model)
	cost := (float64(promptTokens)/1_000_000.0)*price.inputUSD + (float64(completionTokens)/1_000_000.0)*price.outputUSD
	return math.Round(cost*1_000_000) / 1_000_000
}

type sampleUsage struct {
	promptTokens     int
	completionTokens int
	totalTokens      int
	costUSD          float64
	calls            int
}

type budgetTracker struct {
	mu         sync.Mutex
	maxTokens  int
	maxCostUSD float64

	total      UsageSummary
	perSample  map[string]*sampleUsage
	tripped    bool
	tripReason string
	tripMsg    string
	trippedAt  string
}

func newBudgetTracker(maxTokens int, maxCostUSD float64) *budgetTracker {
	return &budgetTracker{
		maxTokens:  maxTokens,
		maxCostUSD: maxCostUSD,
		perSample:  make(map[string]*sampleUsage),
	}
}

func (b *budgetTracker) Record(sampleID, model string, promptTokens, completionTokens, totalTokens int) {
	if promptTokens < 0 {
		promptTokens = 0
	}
	if completionTokens < 0 {
		completionTokens = 0
	}
	if totalTokens <= 0 {
		totalTokens = promptTokens + completionTokens
	}
	cost := EstimateCostUSD(model, promptTokens, completionTokens)

	b.mu.Lock()
	defer b.mu.Unlock()

	b.total.PromptTokens += promptTokens
	b.total.CompletionTokens += completionTokens
	b.total.TotalTokens += totalTokens
	b.total.EstimatedCostUSD = math.Round((b.total.EstimatedCostUSD+cost)*1_000_000) / 1_000_000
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
		su.costUSD = math.Round((su.costUSD+cost)*1_000_000) / 1_000_000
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
