package ai

import (
	"testing"
	"time"
)

func TestToolUsageAccumulator_MultiStepAndSnapshot(t *testing.T) {
	tests := []struct {
		name  string
		steps []UsageMetrics
		calls int
		want  UsageMetrics
	}{
		{
			name:  "zero value accumulator snapshot",
			steps: nil,
			calls: 0,
			want: UsageMetrics{
				LLMCallsCount: 0,
			},
		},
		{
			name: "multi-step token cost and isEstimated aggregation",
			steps: []UsageMetrics{
				{
					PromptTokens:        100,
					CompletionTokens:    40,
					TotalTokens:         140,
					CachedTokens:        20,
					CacheCreationTokens: 10,
					ReasoningTokens:     5,
					EstimatedCostMicros: 1200,
					TTFTMs:              80,
					UpstreamTTFTMs:      65,
					ClientTTFTMs:        90,
					IsEstimated:         false,
				},
				{
					PromptTokens:        250,
					CompletionTokens:    60,
					TotalTokens:         310,
					CachedTokens:        50,
					CacheCreationTokens: 30,
					ReasoningTokens:     15,
					EstimatedCostMicros: 2300,
					TTFTMs:              200,
					UpstreamTTFTMs:      150,
					ClientTTFTMs:        220,
					IsEstimated:         true,
				},
				{
					PromptTokens:        50,
					CompletionTokens:    25,
					TotalTokens:         75,
					EstimatedCostMicros: 500,
					IsEstimated:         false,
				},
			},
			calls: 3,
			want: UsageMetrics{
				PromptTokens:        400,
				CompletionTokens:    125,
				TotalTokens:         525,
				CachedTokens:        70,
				CacheCreationTokens: 40,
				ReasoningTokens:     20,
				EstimatedCostMicros: 4000,
				TTFTMs:              90,
				UpstreamTTFTMs:      65,
				ClientTTFTMs:        90,
				IsEstimated:         true,
				LLMCallsCount:       3,
			},
		},
		{
			name: "summary call recorded without adding usage preserves llmCallsCount",
			steps: []UsageMetrics{
				{
					PromptTokens:        120,
					CompletionTokens:    30,
					TotalTokens:         150,
					EstimatedCostMicros: 800,
					TTFTMs:              45,
				},
			},
			calls: 2,
			want: UsageMetrics{
				PromptTokens:        120,
				CompletionTokens:    30,
				TotalTokens:         150,
				EstimatedCostMicros: 800,
				TTFTMs:              45,
				UpstreamTTFTMs:      45,
				ClientTTFTMs:        0,
				IsEstimated:         false,
				LLMCallsCount:       2,
			},
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			var acc toolUsageAccumulator
			for i := 0; i < tc.calls; i++ {
				acc.recordCall()
			}
			for _, u := range tc.steps {
				acc.addUsage(u)
			}

			startedAt := time.Now().Add(-25 * time.Millisecond)
			got := acc.snapshot(startedAt)

			if got.LatencyMs < 1 {
				t.Fatalf("expected LatencyMs >= 1, got %d", got.LatencyMs)
			}
			got.LatencyMs = 0
			if got != tc.want {
				t.Fatalf("snapshot mismatch:\n got: %+v\nwant: %+v", got, tc.want)
			}
		})
	}
}

func TestToolUsageAccumulator_TTFTPriority(t *testing.T) {
	tests := []struct {
		name               string
		preClientDelta     bool
		steps              []UsageMetrics
		wantTTFT           int64
		wantUpstreamTTFT   int64
		wantClientTTFT     int64
		wantClientFromTime bool
	}{
		{
			name: "UpstreamTTFTMs takes priority over TTFTMs, ClientTTFTMs takes priority over TTFTMs for firstTTFTMs",
			steps: []UsageMetrics{
				{TTFTMs: 110, UpstreamTTFTMs: 75, ClientTTFTMs: 130},
				{TTFTMs: 50, UpstreamTTFTMs: 40, ClientTTFTMs: 60},
			},
			wantTTFT:         130,
			wantUpstreamTTFT: 75,
			wantClientTTFT:   130,
		},
		{
			name: "falls back to TTFTMs when UpstreamTTFTMs and ClientTTFTMs are zero",
			steps: []UsageMetrics{
				{TTFTMs: 85},
				{TTFTMs: 20, UpstreamTTFTMs: 15, ClientTTFTMs: 25},
			},
			wantTTFT:         85,
			wantUpstreamTTFT: 85,
			wantClientTTFT:   25,
		},
		{
			name: "later step populates missing TTFT fields without overwriting already set ones",
			steps: []UsageMetrics{
				{UpstreamTTFTMs: 40},
				{TTFTMs: 95, UpstreamTTFTMs: 60, ClientTTFTMs: 105},
			},
			wantTTFT:         105,
			wantUpstreamTTFT: 40,
			wantClientTTFT:   105,
		},
		{
			name:           "recordClientDelta before addUsage sets firstClientTTFTMs and wins firstTTFTMs",
			preClientDelta: true,
			steps: []UsageMetrics{
				{TTFTMs: 999, UpstreamTTFTMs: 42, ClientTTFTMs: 888},
			},
			wantUpstreamTTFT:   42,
			wantClientFromTime: true,
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			var acc toolUsageAccumulator
			startedAt := time.Now().Add(-30 * time.Millisecond)

			if tc.preClientDelta {
				acc.recordClientDelta(startedAt)
				firstRecorded := acc.firstClientTTFTMs
				if firstRecorded < 1 {
					t.Fatalf("expected recordClientDelta to set firstClientTTFTMs >= 1, got %d", firstRecorded)
				}
				// Subsequent recordClientDelta calls must not overwrite the first recorded value.
				acc.recordClientDelta(time.Now().Add(-5 * time.Second))
				if acc.firstClientTTFTMs != firstRecorded {
					t.Fatalf("recordClientDelta overwrote existing firstClientTTFTMs: got %d want %d", acc.firstClientTTFTMs, firstRecorded)
				}
			}

			for _, u := range tc.steps {
				acc.addUsage(u)
			}

			got := acc.snapshot(startedAt)
			if got.UpstreamTTFTMs != tc.wantUpstreamTTFT {
				t.Fatalf("UpstreamTTFTMs = %d, want %d", got.UpstreamTTFTMs, tc.wantUpstreamTTFT)
			}
			if tc.wantClientFromTime {
				if got.ClientTTFTMs < 1 {
					t.Fatalf("expected ClientTTFTMs >= 1 from recordClientDelta, got %d", got.ClientTTFTMs)
				}
				if got.ClientTTFTMs == 888 {
					t.Fatalf("expected recordClientDelta value to take precedence over Usage.ClientTTFTMs=888")
				}
				if got.TTFTMs != got.ClientTTFTMs {
					t.Fatalf("expected TTFTMs (%d) to equal ClientTTFTMs (%d)", got.TTFTMs, got.ClientTTFTMs)
				}
				return
			}
			if got.ClientTTFTMs != tc.wantClientTTFT {
				t.Fatalf("ClientTTFTMs = %d, want %d", got.ClientTTFTMs, tc.wantClientTTFT)
			}
			if got.TTFTMs != tc.wantTTFT {
				t.Fatalf("TTFTMs = %d, want %d", got.TTFTMs, tc.wantTTFT)
			}
		})
	}
}

func TestToolUsageAccumulator_BackfillNonStreamTTFT(t *testing.T) {
	t.Run("backfills both firstClientTTFTMs and firstTTFTMs when unset", func(t *testing.T) {
		var acc toolUsageAccumulator
		startedAt := time.Now().Add(-20 * time.Millisecond)

		acc.backfillNonStreamTTFT(startedAt)

		got := acc.snapshot(startedAt)
		if got.ClientTTFTMs < 1 {
			t.Fatalf("expected backfilled ClientTTFTMs >= 1, got %d", got.ClientTTFTMs)
		}
		if got.TTFTMs != got.ClientTTFTMs {
			t.Fatalf("expected backfilled TTFTMs (%d) == ClientTTFTMs (%d)", got.TTFTMs, got.ClientTTFTMs)
		}
	})

	t.Run("preserves existing firstTTFTMs while backfilling missing firstClientTTFTMs", func(t *testing.T) {
		var acc toolUsageAccumulator
		acc.addUsage(UsageMetrics{TTFTMs: 77})
		startedAt := time.Now().Add(-20 * time.Millisecond)

		acc.backfillNonStreamTTFT(startedAt)

		got := acc.snapshot(startedAt)
		if got.TTFTMs != 77 {
			t.Fatalf("expected existing TTFTMs=77 to be preserved, got %d", got.TTFTMs)
		}
		if got.ClientTTFTMs < 1 {
			t.Fatalf("expected missing ClientTTFTMs to be backfilled >= 1, got %d", got.ClientTTFTMs)
		}
	})

	t.Run("preserves existing firstClientTTFTMs and syncs zero firstTTFTMs", func(t *testing.T) {
		var acc toolUsageAccumulator
		acc.firstClientTTFTMs = 55

		acc.backfillNonStreamTTFT(time.Now().Add(-5 * time.Second))

		got := acc.snapshot(time.Now())
		if got.ClientTTFTMs != 55 || got.TTFTMs != 55 {
			t.Fatalf("expected ClientTTFTMs=55 and TTFTMs=55, got client=%d ttft=%d", got.ClientTTFTMs, got.TTFTMs)
		}
	})
}
