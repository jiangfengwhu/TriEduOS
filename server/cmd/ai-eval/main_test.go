package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/jiangfengwhu/TriEduOS/server/internal/ai/eval"
)

func TestApplyGateThresholds_ProtectsHighSensitivityFloors(t *testing.T) {
	base := eval.DefaultOnlineGateConfig()

	// 1. Default -min-pass-rate=0.80 MUST preserve 0.85 on all four high-sensitivity scenarios.
	got := applyGateThresholds(base, 0.80, false, -1, -1)
	if got.DefaultMinPassRate != 0.80 {
		t.Fatalf("expected DefaultMinPassRate=0.80, got %.2f", got.DefaultMinPassRate)
	}
	for _, high := range []eval.ScenarioID{
		eval.ScenarioSocraticAntiLeak,
		eval.ScenarioLatexValidity,
		eval.ScenarioInlinePolish,
		eval.ScenarioAgentToolTutor,
	} {
		if rate := got.MinPassRate(high); rate != 0.85 {
			t.Fatalf("expected high-sensitivity scenario %s floor to stay 0.85, got %.2f", high, rate)
		}
	}
	for _, standard := range []eval.ScenarioID{
		eval.ScenarioRubricGrading,
		eval.ScenarioStructuredPedagogy,
		eval.ScenarioMultimodalPhoto,
		eval.ScenarioTextbookPDFOCR,
	} {
		if rate := got.MinPassRate(standard); rate != 0.80 {
			t.Fatalf("expected standard scenario %s threshold=0.80, got %.2f", standard, rate)
		}
	}

	// 2. Lowering -min-pass-rate=0.70 without override MUST still protect high-sensitivity 0.85 floors.
	lowered := applyGateThresholds(base, 0.70, false, -1, -1)
	if lowered.MinPassRate(eval.ScenarioSocraticAntiLeak) != 0.85 {
		t.Fatalf("expected socratic_anti_leak to stay 0.85 when -min-pass-rate=0.70, got %.2f",
			lowered.MinPassRate(eval.ScenarioSocraticAntiLeak))
	}
	if lowered.MinPassRate(eval.ScenarioRubricGrading) != 0.70 {
		t.Fatalf("expected rubric_grading to follow DefaultMinPassRate=0.70, got %.2f",
			lowered.MinPassRate(eval.ScenarioRubricGrading))
	}

	// 3. Explicit -override-scenario-thresholds=true MUST override all scenario thresholds uniformly.
	forced := applyGateThresholds(base, 0.80, true, 6.0, 12.0)
	for _, sc := range eval.AllScenarios() {
		if rate := forced.MinPassRate(sc); rate != 0.80 {
			t.Fatalf("expected scenario %s to be overridden to 0.80, got %.2f", sc, rate)
		}
	}
	if forced.MaxRubricMeanAbsError != 6.0 || forced.MaxRubricMaxAbsError != 12.0 {
		t.Fatalf("expected rubric error overrides 6.0/12.0, got %.2f/%.2f",
			forced.MaxRubricMeanAbsError, forced.MaxRubricMaxAbsError)
	}
}

func TestLoadAndFormatBaselineDrift_TierMismatchGuard(t *testing.T) {
	dir := t.TempDir()
	basePath := filepath.Join(dir, "baseline.json")

	baseline := eval.Report{
		GeneratedAt:     "2026-12-20T02:00:00Z",
		SamplingTier:    "pr16",
		TotalSamples:    16,
		OverallPassRate: 1.0,
		Usage: eval.UsageSummary{
			TotalTokens:      16000,
			EstimatedCostUSD: 0.16,
		},
		Scenarios: []eval.ScenarioSummary{
			{Scenario: eval.ScenarioSocraticAntiLeak, Label: eval.ScenarioLabel(eval.ScenarioSocraticAntiLeak), Total: 2, PassRate: 1.0},
		},
	}
	raw, err := json.Marshal(baseline)
	if err != nil {
		t.Fatalf("marshal baseline: %v", err)
	}
	if err := os.WriteFile(basePath, raw, 0o644); err != nil {
		t.Fatalf("write baseline: %v", err)
	}

	// 1. Mismatched tier (full70 vs pr16) must return a non-empty warning and skip total cost diff.
	curFull := eval.Report{
		GeneratedAt:     "2026-12-27T02:00:00Z",
		SamplingTier:    "full70",
		TotalSamples:    70,
		OverallPassRate: 0.95,
		Usage: eval.UsageSummary{
			TotalTokens:      84000,
			EstimatedCostUSD: 0.84,
		},
	}
	mdCross, warnCross := loadAndFormatBaselineDrift(curFull, basePath)
	if warnCross == "" {
		t.Fatalf("expected warning when loading pr16 baseline for full70 run")
	}
	if strings.Contains(mdCross, "同档位总用量对比") {
		t.Fatalf("expected cross-tier markdown to skip total usage diff:\n%s", mdCross)
	}
	if !strings.Contains(mdCross, "单样本平均用量对比") {
		t.Fatalf("expected cross-tier markdown to include per-sample average comparison:\n%s", mdCross)
	}

	// 2. Matching tier (pr16 vs pr16) must return empty warning and include full total + per-sample comparison.
	curPR16 := curFull
	curPR16.SamplingTier = "pr16"
	curPR16.TotalSamples = 16
	curPR16.Usage = eval.UsageSummary{TotalTokens: 17600, EstimatedCostUSD: 0.176}
	mdSame, warnSame := loadAndFormatBaselineDrift(curPR16, basePath)
	if warnSame != "" {
		t.Fatalf("expected no warning for matching pr16 tier, got %q", warnSame)
	}
	if !strings.Contains(mdSame, "同档位总用量对比") || !strings.Contains(mdSame, "单样本平均用量对比") {
		t.Fatalf("expected same-tier markdown to include both total and per-sample comparisons:\n%s", mdSame)
	}
}
