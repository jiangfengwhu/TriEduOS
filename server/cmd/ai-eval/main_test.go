package main

import (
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
