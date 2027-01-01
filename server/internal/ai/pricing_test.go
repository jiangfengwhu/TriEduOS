package ai

import (
	"bytes"
	"context"
	"encoding/json"
	"log/slog"
	"math"
	"strings"
	"testing"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/observability"
)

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

func TestPricingCatalog_VendorPrefixNormalizationAndDomesticModels(t *testing.T) {
	cat := NewPricingCatalog(DefaultModelPricingRules)

	cases := []struct {
		name     string
		provider ProviderID
		model    string
	}{
		{name: "openai prefix under OpenAI", provider: ProviderOpenAI, model: "openai/gpt-4o"},
		{name: "openai prefix under Custom gateway", provider: ProviderCustom, model: "openai/gpt-4o"},
		{name: "anthropic prefix under Custom gateway", provider: ProviderCustom, model: "anthropic/claude-sonnet-4-20250514"},
		{name: "google prefix under Custom gateway", provider: ProviderCustom, model: "google/gemini-2.5-flash"},
		{name: "models prefix under Gemini", provider: ProviderGemini, model: "models/gemini-2.5-flash"},
		{name: "models prefix under Custom gateway", provider: ProviderCustom, model: "models/gemini-2.5-flash"},
		{name: "DeepSeek chat", provider: ProviderCustom, model: "deepseek-chat"},
		{name: "DeepSeek reasoner with vendor prefix", provider: ProviderCustom, model: "deepseek/deepseek-reasoner"},
		{name: "Qwen max", provider: ProviderCustom, model: "qwen-max"},
		{name: "Qwen plus under OpenAI compat", provider: ProviderOpenAI, model: "qwen-plus-latest"},
		{name: "GLM-4", provider: ProviderCustom, model: "glm-4"},
		{name: "GLM-4-flash", provider: ProviderOpenAI, model: "glm-4-flash"},
		{name: "Doubao 1.5 pro", provider: ProviderCustom, model: "doubao-1-5-pro-32k-250115"},
		{name: "Doubao generic", provider: ProviderCustom, model: "doubao-thinking-pro"},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			rule, ok := cat.Lookup(tc.provider, tc.model)
			if !ok {
				t.Fatalf("expected pricing rule match for provider=%q model=%q", tc.provider, tc.model)
			}
			if rule.InputMicrosPer1M <= 0 || rule.OutputMicrosPer1M <= 0 {
				t.Fatalf("expected positive pricing rates for %q, got %+v", tc.model, rule)
			}
			cost, priced := cat.EstimateCostMicros(tc.provider, tc.model, 100_000, 50_000, 0, 0, 0)
			if !priced || cost <= 0 {
				t.Fatalf("expected positive estimated cost for %q, got cost=%d priced=%v", tc.model, cost, priced)
			}
		})
	}

	// Verify exact prefixed rule takes precedence over stripped fallback
	overrideCat := NewPricingCatalog([]ModelPricingRule{
		{Provider: "custom", ModelPattern: "openai/gpt-4o", InputMicrosPer1M: 9_999_000, OutputMicrosPer1M: 19_999_000},
		{Provider: "openai", ModelPattern: "gpt-4o*", InputMicrosPer1M: 2_500_000, OutputMicrosPer1M: 10_000_000},
	})
	rule, ok := overrideCat.Lookup(ProviderCustom, "openai/gpt-4o")
	if !ok || rule.InputMicrosPer1M != 9_999_000 {
		t.Fatalf("expected exact prefixed rule (9_999_000) to take precedence, got ok=%v rule=%+v", ok, rule)
	}
}

func TestPricingCatalog_MissLogsWarnAndInvalidEnvLogsError(t *testing.T) {
	var buf bytes.Buffer
	prevLogger := slog.Default()
	slog.SetDefault(slog.New(slog.NewJSONHandler(&buf, &slog.HandlerOptions{Level: slog.LevelDebug})))
	t.Cleanup(func() {
		slog.SetDefault(prevLogger)
	})

	// 1. Mock provider miss should NOT emit warning
	cat := NewPricingCatalog(DefaultModelPricingRules)
	if _, ok := cat.Lookup(ProviderMock, "mock-v1"); ok {
		t.Fatalf("expected mock lookup to return false")
	}
	if strings.Contains(buf.String(), "ai_pricing_rule_not_found") {
		t.Fatalf("did not expect warning log for mock provider, got: %s", buf.String())
	}

	// 2. Non-mock unmatched model MUST emit slog.Warn
	if _, ok := cat.Lookup(ProviderCustom, "unknown-vendor/unlisted-model-x"); ok {
		t.Fatalf("expected unlisted model to miss")
	}
	logOut := buf.String()
	if !strings.Contains(logOut, `"level":"WARN"`) || !strings.Contains(logOut, `"msg":"ai_pricing_rule_not_found"`) || !strings.Contains(logOut, "unlisted-model-x") {
		t.Fatalf("expected structured WARN log for unmatched non-mock model, got: %s", logOut)
	}

	// 3. Invalid AI_MODEL_PRICING_JSON MUST emit slog.Error and fall back to defaults
	buf.Reset()
	t.Setenv("AI_MODEL_PRICING_JSON", `[{"provider":"openai", INVALID_JSON`)
	reloaded := newDefaultPricingCatalog()
	errLog := buf.String()
	if !strings.Contains(errLog, `"level":"ERROR"`) || !strings.Contains(errLog, `"msg":"ai_pricing_env_parse_failed"`) || !strings.Contains(errLog, "AI_MODEL_PRICING_JSON") {
		t.Fatalf("expected structured ERROR log on invalid AI_MODEL_PRICING_JSON, got: %s", errLog)
	}
	// Default rules must still work after env parse error
	if _, ok := reloaded.Lookup(ProviderOpenAI, "gpt-4o"); !ok {
		t.Fatalf("expected fallback to DefaultModelPricingRules when AI_MODEL_PRICING_JSON is invalid")
	}
}

func TestPricingCatalog_MissWarnPropagatesContextAndRateLimitsByProviderModel(t *testing.T) {
	var buf bytes.Buffer
	prevLogger := slog.Default()
	observability.InitLogger("production", "info", &buf)
	t.Cleanup(func() {
		slog.SetDefault(prevLogger)
	})

	now := time.Date(2026, 12, 26, 12, 0, 0, 0, time.UTC)
	cat := NewPricingCatalog(DefaultModelPricingRules)
	cat.missWarnWindow = 5 * time.Minute
	cat.now = func() time.Time { return now }

	ctx1 := observability.WithRequestID(context.Background(), "req-price-miss-1")
	// 5 rapid misses for the same (provider, model) must emit only 1 warning.
	for range 5 {
		if _, ok := cat.LookupContext(ctx1, ProviderCustom, "unknown-vendor/model-alpha"); ok {
			t.Fatalf("expected unknown model to miss")
		}
	}

	// A different model under the same provider must emit its own warning.
	ctx2 := observability.WithRequestID(context.Background(), "req-price-miss-2")
	if _, ok := cat.LookupContext(ctx2, ProviderCustom, "unknown-vendor/model-beta"); ok {
		t.Fatalf("expected second unknown model to miss")
	}

	// Advance clock past window -> model-alpha may warn once more.
	now = now.Add(6 * time.Minute)
	ctx3 := observability.WithRequestID(context.Background(), "req-price-miss-3")
	if _, ok := cat.LookupContext(ctx3, ProviderCustom, "unknown-vendor/model-alpha"); ok {
		t.Fatalf("expected unknown model to miss after window")
	}

	var entries []map[string]any
	for line := range strings.SplitSeq(buf.String(), "\n") {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		var m map[string]any
		if json.Unmarshal([]byte(line), &m) == nil && m["msg"] == "ai_pricing_rule_not_found" {
			entries = append(entries, m)
		}
	}
	if len(entries) != 3 {
		t.Fatalf("expected exactly 3 rate-limited pricing miss warnings, got %d:\n%s", len(entries), buf.String())
	}
	if entries[0]["request_id"] != "req-price-miss-1" || entries[0]["trace_id"] != "req-price-miss-1" {
		t.Fatalf("expected request_id/trace_id on first miss log, got %+v", entries[0])
	}
	if entries[1]["request_id"] != "req-price-miss-2" || entries[1]["model"] != "unknown-vendor/model-beta" {
		t.Fatalf("unexpected second miss log: %+v", entries[1])
	}
	if entries[2]["request_id"] != "req-price-miss-3" || entries[2]["model"] != "unknown-vendor/model-alpha" {
		t.Fatalf("unexpected third miss log after window: %+v", entries[2])
	}
}

func TestPricingCatalog_CustomGatewayBareModelsAndEnvOverridePrecedence(t *testing.T) {
	cat := DefaultPricingCatalog()

	cases := []struct {
		model        string
		wantInputMin int64
	}{
		{"gpt-4o-mini", 150_000},
		{"gpt-4o", 2_500_000},
		{"o3-mini", 1_100_000},
		{"o4-mini", 1_100_000},
		{"o1-preview", 15_000_000},
		{"claude-3-5-sonnet-latest", 3_000_000},
		{"gemini-2.5-flash", 300_000},
		{"deepseek-chat", 270_000},
		{"qwen-max", 1_600_000},
		{"qwq-32b", 200_000},
		{"glm-4-plus", 700_000},
		{"doubao-1.5-pro", 110_000},
	}

	for _, tc := range cases {
		rule, ok := cat.Lookup(ProviderCustom, tc.model)
		if !ok {
			t.Fatalf("expected custom gateway bare model %q to match built-in pricing", tc.model)
		}
		if rule.InputMicrosPer1M != tc.wantInputMin {
			t.Fatalf("custom %q: expected InputMicrosPer1M=%d, got %d", tc.model, tc.wantInputMin, rule.InputMicrosPer1M)
		}
	}

	// Verify AI_MODEL_PRICING_JSON override for custom provider ALWAYS takes precedence over inferred vendor rules
	t.Setenv("AI_MODEL_PRICING_JSON", `[{"provider":"custom","modelPattern":"gpt-4o-mini*","inputMicrosPer1M":999000,"outputMicrosPer1M":1999000}]`)
	overridden := newDefaultPricingCatalog()
	rule, ok := overridden.Lookup(ProviderCustom, "gpt-4o-mini")
	if !ok {
		t.Fatalf("expected overridden custom gpt-4o-mini to match")
	}
	if rule.InputMicrosPer1M != 999_000 || rule.OutputMicrosPer1M != 1_999_000 {
		t.Fatalf("expected AI_MODEL_PRICING_JSON custom override to win, got %+v", rule)
	}
}

func TestPricingCatalog_EstimateAudioCostMicros(t *testing.T) {
	cat := NewPricingCatalog(DefaultModelPricingRules)

	cases := []struct {
		name       string
		provider   ProviderID
		model      string
		duration   float64
		wantCost   int64
		wantPriced bool
	}{
		{
			name:       "openai whisper-1 30s exact",
			provider:   ProviderOpenAI,
			model:      "whisper-1",
			duration:   30.0,
			wantCost:   3_000,
			wantPriced: true,
		},
		{
			name:       "openai whisper-1 sub-second rounds up to min 1s",
			provider:   ProviderOpenAI,
			model:      "whisper-1",
			duration:   0.2,
			wantCost:   100,
			wantPriced: true,
		},
		{
			name:       "openai whisper-1 60.1s ceils to 61s",
			provider:   ProviderOpenAI,
			model:      "whisper-1",
			duration:   60.1,
			wantCost:   6_100,
			wantPriced: true,
		},
		{
			name:       "openai whisper-1 zero or negative duration falls back to 1s",
			provider:   ProviderOpenAI,
			model:      "whisper-1",
			duration:   0,
			wantCost:   100,
			wantPriced: true,
		},
		{
			name:       "openai whisper-1 NaN falls back to 1s",
			provider:   ProviderOpenAI,
			model:      "whisper-1",
			duration:   math.NaN(),
			wantCost:   100,
			wantPriced: true,
		},
		{
			name:       "openai gpt-4o-mini-transcribe 30s",
			provider:   ProviderOpenAI,
			model:      "gpt-4o-mini-transcribe",
			duration:   30.0,
			wantCost:   1_500,
			wantPriced: true,
		},
		{
			name:       "openai gpt-4o-transcribe 60s",
			provider:   ProviderOpenAI,
			model:      "gpt-4o-transcribe-2025-03-20",
			duration:   60.0,
			wantCost:   6_000,
			wantPriced: true,
		},
		{
			name:       "wildcard whisper under custom gateway 45s",
			provider:   ProviderCustom,
			model:      "whisper-large-v3",
			duration:   45.0,
			wantCost:   4_500,
			wantPriced: true,
		},
		{
			name:       "custom gateway bare gpt-4o-mini-transcribe infers openai",
			provider:   ProviderCustom,
			model:      "gpt-4o-mini-transcribe",
			duration:   20.0,
			wantCost:   1_000,
			wantPriced: true,
		},
		{
			name:       "mock provider is intentionally free",
			provider:   ProviderMock,
			model:      "mock-voice-stt",
			duration:   30.0,
			wantCost:   0,
			wantPriced: true,
		},
		{
			name:       "text-only model has no audio rate",
			provider:   ProviderOpenAI,
			model:      "gpt-4o-mini",
			duration:   30.0,
			wantCost:   0,
			wantPriced: false,
		},
		{
			name:       "unlisted custom model returns false",
			provider:   ProviderCustom,
			model:      "unlisted-stt-v1",
			duration:   30.0,
			wantCost:   0,
			wantPriced: false,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			gotCost, gotPriced := cat.EstimateAudioCostMicros(tc.provider, tc.model, tc.duration)
			if gotPriced != tc.wantPriced || gotCost != tc.wantCost {
				t.Fatalf("EstimateAudioCostMicros(%q, %q, %v) = (%d, %v), want (%d, %v)",
					tc.provider, tc.model, tc.duration, gotCost, gotPriced, tc.wantCost, tc.wantPriced)
			}
		})
	}

	// Verify integer ceiling division for non-divisible per-minute rates (1000 / 60 = 16.666... -> 17).
	customCat := NewPricingCatalog([]ModelPricingRule{
		{Provider: "*", ModelPattern: "custom-stt*", AudioMicrosPerMinute: 1_000},
	})
	if cost, ok := customCat.EstimateAudioCostMicros(ProviderCustom, "custom-stt-v1", 1.0); !ok || cost != 17 {
		t.Fatalf("expected integer ceil(1000/60)=17, got (%d, %v)", cost, ok)
	}

	// Verify package-level convenience helper delegates to default catalog.
	if cost, ok := EstimateAudioCostMicros(ProviderOpenAI, "whisper-1", 30.0); !ok || cost != 3_000 {
		t.Fatalf("expected top-level EstimateAudioCostMicros=3000, got (%d, %v)", cost, ok)
	}
}
