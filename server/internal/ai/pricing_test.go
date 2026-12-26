package ai

import "testing"

func TestPricingCatalog_ExactPrefixAndUnknownFallback(t *testing.T) {
	cat := NewPricingCatalog([]ModelPricingRule{
		{Provider: "openai", ModelPattern: "gpt-4o*", InputMicrosPer1M: 2_500_000, OutputMicrosPer1M: 10_000_000, CachedInputMicrosPer1M: 1_250_000},
		{Provider: "openai", ModelPattern: "gpt-4o-mini*", InputMicrosPer1M: 150_000, OutputMicrosPer1M: 600_000, CachedInputMicrosPer1M: 75_000},
		{Provider: "openai", ModelPattern: "gpt-4o-mini-2024-07-18", InputMicrosPer1M: 140_000, OutputMicrosPer1M: 560_000, CachedInputMicrosPer1M: 70_000},
	})

	// Exact match beats prefix match
	rule, ok := cat.Lookup(ProviderOpenAI, "gpt-4o-mini-2024-07-18")
	if !ok || rule.InputMicrosPer1M != 140_000 {
		t.Fatalf("expected exact match rule (140_000), got ok=%v rule=%+v", ok, rule)
	}

	// Longest prefix match ("gpt-4o-mini*") beats shorter prefix ("gpt-4o*")
	rule, ok = cat.Lookup(ProviderOpenAI, "gpt-4o-mini-2025-01-01")
	if !ok || rule.InputMicrosPer1M != 150_000 {
		t.Fatalf("expected longest prefix rule (150_000), got ok=%v rule=%+v", ok, rule)
	}

	// Shorter prefix still matches base family
	rule, ok = cat.Lookup(ProviderOpenAI, "gpt-4o-2024-11-20")
	if !ok || rule.InputMicrosPer1M != 2_500_000 {
		t.Fatalf("expected gpt-4o* rule (2_500_000), got ok=%v rule=%+v", ok, rule)
	}

	// Unknown / custom model safely returns (0, false)
	cost, priced := cat.EstimateCostMicros(ProviderCustom, "my-self-hosted-llama-70b", 10000, 5000, 0, 0, 0)
	if priced || cost != 0 {
		t.Fatalf("expected unknown model to safely return (0, false), got (%d, %v)", cost, priced)
	}

	// Mock provider returns (0, true)
	mockCost, mockPriced := cat.EstimateCostMicros(ProviderMock, "mock-v1", 500, 500, 0, 0, 0)
	if !mockPriced || mockCost != 0 {
		t.Fatalf("expected mock provider to return (0, true), got (%d, %v)", mockCost, mockPriced)
	}
}

func TestEstimateUsageCostMicros_ProviderSemantics(t *testing.T) {
	// 1. OpenAI: prompt_tokens includes cached_tokens; completion_tokens includes reasoning_tokens.
	// gpt-4o: input=$2.50/1M, cached=$1.25/1M, output=$10.00/1M
	// 1,000,000 prompt (400,000 cached + 600,000 uncached) + 100,000 completion (20,000 reasoning)
	// = 600k * 2.50 + 400k * 1.25 + 100k * 10.00 = $1.50 + $0.50 + $1.00 = $3.00 = 3_000_000 micros
	oaiCost, oaiPriced := EstimateUsageCostMicros(ProviderOpenAI, "gpt-4o-2024-08-06", 1_000_000, 100_000, 400_000, 0, 20_000)
	if !oaiPriced || oaiCost != 3_000_000 {
		t.Fatalf("expected OpenAI cost 3000000 micros, got %d (priced=%v)", oaiCost, oaiPriced)
	}

	// 2. Anthropic: input_tokens is uncached; cache_read and cache_creation are billed separately.
	// claude-3-5-sonnet: input=$3.00/1M, cache_read=$0.30/1M, cache_create=$3.75/1M, output=$15.00/1M
	// 100k uncached ($0.30) + 1,000k cache_read ($0.30) + 200k cache_create ($0.75) + 100k output ($1.50) = $2.85 = 2_850_000 micros
	antCost, antPriced := EstimateUsageCostMicros(ProviderAnthropic, "claude-3-5-sonnet-20241022", 100_000, 100_000, 1_000_000, 200_000, 0)
	if !antPriced || antCost != 2_850_000 {
		t.Fatalf("expected Anthropic cost 2850000 micros, got %d (priced=%v)", antCost, antPriced)
	}

	// 3. Gemini: promptTokenCount includes cachedContentTokenCount; thoughtsTokenCount is separate from candidatesTokenCount.
	// gemini-2.5-flash: input=$0.30/1M, cached=$0.075/1M, output=$2.50/1M, thoughts=$2.50/1M
	// 1,000k prompt (500k cached + 500k uncached = $0.0375 + $0.15 = $0.1875) + 100k output ($0.25) + 100k thoughts ($0.25) = $0.6875 = 687_500 micros
	gemCost, gemPriced := EstimateUsageCostMicros(ProviderGemini, "gemini-2.5-flash", 1_000_000, 100_000, 500_000, 0, 100_000)
	if !gemPriced || gemCost != 687_500 {
		t.Fatalf("expected Gemini cost 687500 micros, got %d (priced=%v)", gemCost, gemPriced)
	}

	// 4. Unknown model in default catalog
	if HasModelPricing(ProviderCustom, "custom-unlisted-model") {
		t.Fatalf("expected custom-unlisted-model to not have pricing configured")
	}
	if !HasModelPricing(ProviderOpenAI, "gpt-4o-mini") {
		t.Fatalf("expected gpt-4o-mini to have pricing configured")
	}
}
