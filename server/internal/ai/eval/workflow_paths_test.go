package eval

import (
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/goccy/go-yaml"
)

type workflowPathTrigger struct {
	Branches []string `yaml:"branches"`
	Types    []string `yaml:"types"`
	Paths    []string `yaml:"paths"`
}

type workflowStep struct {
	Name string            `yaml:"name"`
	ID   string            `yaml:"id"`
	Uses string            `yaml:"uses"`
	If   string            `yaml:"if"`
	With map[string]string `yaml:"with"`
	Env  map[string]string `yaml:"env"`
	Run  string            `yaml:"run"`
}

type workflowJob struct {
	Name  string         `yaml:"name"`
	If    string         `yaml:"if"`
	Steps []workflowStep `yaml:"steps"`
}

type onlineEvalWorkflow struct {
	Name string `yaml:"name"`
	On   struct {
		PullRequest workflowPathTrigger `yaml:"pull_request"`
		Push        workflowPathTrigger `yaml:"push"`
	} `yaml:"on"`
	Jobs map[string]workflowJob `yaml:"jobs"`
}

func loadOnlineEvalWorkflow(t *testing.T) (string, onlineEvalWorkflow) {
	t.Helper()
	repoRoot := filepath.Clean(filepath.Join("..", "..", "..", ".."))
	wfPath := filepath.Join(repoRoot, ".github", "workflows", "ai-eval-online.yml")
	raw, err := os.ReadFile(wfPath)
	if err != nil {
		t.Fatalf("read workflow %s failed: %v", wfPath, err)
	}
	var wf onlineEvalWorkflow
	if err := yaml.Unmarshal(raw, &wf); err != nil {
		t.Fatalf("parse workflow YAML %s failed: %v", wfPath, err)
	}
	return repoRoot, wf
}

// TestOnlineEvalWorkflow_PathsAlignedAndComplete guards against trigger-path drift between
// pull_request.paths and push.paths in .github/workflows/ai-eval-online.yml and ensures all
// critical backend/frontend AI & prompt modules remain covered.
func TestOnlineEvalWorkflow_PathsAlignedAndComplete(t *testing.T) {
	repoRoot, wf := loadOnlineEvalWorkflow(t)

	prPaths := wf.On.PullRequest.Paths
	pushPaths := wf.On.Push.Paths

	if len(prPaths) == 0 {
		t.Fatalf("pull_request.paths must not be empty")
	}
	if len(pushPaths) == 0 {
		t.Fatalf("push.paths must not be empty")
	}

	// 1. pull_request.paths and push.paths must be strictly identical (no drift).
	if !slices.Equal(prPaths, pushPaths) {
		t.Fatalf("pull_request.paths and push.paths diverged:\n  pull_request=%v\n  push=%v", prPaths, pushPaths)
	}

	// 2. Reject duplicate entries.
	seen := make(map[string]bool, len(prPaths))
	for _, p := range prPaths {
		if seen[p] {
			t.Errorf("duplicate path entry %q in ai-eval-online.yml", p)
		}
		seen[p] = true
	}

	// 3. Assert all critical AI & prompt directories/files (including the 6 newly guarded paths) are covered.
	requiredPaths := []string{
		"server/internal/ai/**",
		"server/internal/repository/ai_*.go",
		"server/internal/service/ai_*.go",
		"server/internal/service/socratic_guardrail.go",
		"server/internal/service/inline_polish.go",
		"server/internal/service/paper_scan_service.go",
		"server/internal/service/parent_grade_notification.go",
		"server/internal/service/textbook_custom.go",
		"server/internal/service/textbook_service.go",
		"server/internal/service/voice_transcription_service.go",
		"server/internal/subjecttool/**",
		"server/internal/agent/**",
		"server/cmd/ai-eval/**",
		"src/client/lib/inline-ai-polish.ts",
		"src/client/lib/prompt-registry.ts",
		"src/client/features/student/TextbookInlineAnalysisCard.tsx",
		"src/client/features/agent/InlineTextAssistTrigger.tsx",
		"src/client/features/agent/useStudentSocraticTutor.ts",
		".github/workflows/ai-eval-online.yml",
	}
	for _, req := range requiredPaths {
		if !seen[req] {
			t.Errorf("ai-eval-online.yml is missing required trigger path %q", req)
		}
	}

	// 4. Assert the newly guarded AI paths exist on disk so future renames are caught immediately.
	existingTargetPaths := []string{
		"server/internal/subjecttool",
		"server/internal/service/voice_transcription_service.go",
		"server/internal/service/textbook_service.go",
		"src/client/lib/prompt-registry.ts",
		"src/client/features/agent/InlineTextAssistTrigger.tsx",
		"src/client/features/agent/useStudentSocraticTutor.ts",
		".github/workflows/ai-eval-online.yml",
	}
	for _, p := range existingTargetPaths {
		full := filepath.Join(repoRoot, filepath.FromSlash(p))
		if _, err := os.Stat(full); err != nil {
			t.Errorf("guarded AI path %q does not exist on disk (%v)", p, err)
		}
	}
}

// TestOnlineEvalWorkflow_GuardrailsAndTierIsolatedCache verifies that:
// 1. Same-repo fork guard is preserved on online-eval job.
// 2. Resolve Eval Tier & Budget runs before actions/cache@v4 and outputs tier.
// 3. Baseline cache path, key, and restore-keys are isolated by provider and tier.
// 4. Missing API secrets fail closed by default unless vars.AI_EVAL_ALLOW_MISSING_SECRETS == 'true'.
func TestOnlineEvalWorkflow_GuardrailsAndTierIsolatedCache(t *testing.T) {
	_, wf := loadOnlineEvalWorkflow(t)

	job, ok := wf.Jobs["online-eval"]
	if !ok {
		t.Fatalf("expected job 'online-eval' in ai-eval-online.yml")
	}

	if !strings.Contains(job.If, "github.event.pull_request.head.repo.full_name == github.repository") {
		t.Fatalf("online-eval job must preserve same-repo fork guard, got if=%q", job.If)
	}

	var (
		tierIdx  = -1
		cacheIdx = -1
		runIdx   = -1
	)
	for i, step := range job.Steps {
		if step.ID == "tier" && strings.Contains(step.Name, "Resolve Eval Tier") {
			tierIdx = i
		}
		if strings.HasPrefix(step.Uses, "actions/cache@") {
			cacheIdx = i
		}
		if strings.Contains(step.Name, "Run Online K12 AI Sampling Evaluation") {
			runIdx = i
		}
	}
	if tierIdx < 0 {
		t.Fatalf("expected 'Resolve Eval Tier & Budget' step with id 'tier'")
	}
	if cacheIdx < 0 {
		t.Fatalf("expected actions/cache step in online-eval job")
	}
	if tierIdx >= cacheIdx {
		t.Fatalf("Resolve Eval Tier & Budget (step %d) must run before actions/cache (step %d)", tierIdx, cacheIdx)
	}
	if runIdx < 0 {
		t.Fatalf("expected 'Run Online K12 AI Sampling Evaluation' step")
	}

	cacheStep := job.Steps[cacheIdx]
	for _, field := range []struct {
		name string
		val  string
	}{
		{"path", cacheStep.With["path"]},
		{"key", cacheStep.With["key"]},
		{"restore-keys", cacheStep.With["restore-keys"]},
	} {
		if !strings.Contains(field.val, "steps.tier.outputs.tier") {
			t.Errorf("cache %s must include steps.tier.outputs.tier for tier isolation, got %q", field.name, field.val)
		}
	}
	for _, field := range []struct {
		name string
		val  string
	}{
		{"key", cacheStep.With["key"]},
		{"restore-keys", cacheStep.With["restore-keys"]},
	} {
		if !strings.Contains(field.val, "inputs.provider || 'openai'") {
			t.Errorf("cache %s must include provider for provider isolation, got %q", field.name, field.val)
		}
	}

	runStep := job.Steps[runIdx]
	if !strings.Contains(runStep.Env["ALLOW_MISSING_SECRETS"], "vars.AI_EVAL_ALLOW_MISSING_SECRETS") {
		t.Errorf("run step must wire vars.AI_EVAL_ALLOW_MISSING_SECRETS into ALLOW_MISSING_SECRETS env, got %q", runStep.Env["ALLOW_MISSING_SECRETS"])
	}
	if !strings.Contains(runStep.Run, "::error ") || !strings.Contains(runStep.Run, "exit 1") {
		t.Errorf("run step must fail closed with ::error and exit 1 when API secrets are missing")
	}
	if !strings.Contains(runStep.Run, "-sampling-tier=") {
		t.Errorf("run step must pass -sampling-tier to cmd/ai-eval")
	}
}

// TestBaselineTierCompatibility_SkipsCrossTierTotalCostAndShowsPerSampleMetrics verifies that
// cross-tier baselines reject total token/cost diffs with a clear warning while still surfacing
// scale-independent per-sample averages, and same-tier baselines render full deltas.
func TestBaselineTierCompatibility_SkipsCrossTierTotalCostAndShowsPerSampleMetrics(t *testing.T) {
	basePR16 := Report{
		GeneratedAt:     "2026-12-20T02:00:00Z",
		SamplingTier:    "pr16",
		TotalSamples:    16,
		OverallPassRate: 0.9375,
		Usage: UsageSummary{
			TotalTokens:      16000,
			EstimatedCostUSD: 0.16,
		},
		Scenarios: []ScenarioSummary{
			{Scenario: ScenarioSocraticAntiLeak, Label: ScenarioLabel(ScenarioSocraticAntiLeak), Total: 2, PassRate: 1.0},
		},
	}

	curPush32 := Report{
		GeneratedAt:     "2026-12-27T02:00:00Z",
		SamplingTier:    "push32",
		TotalSamples:    32,
		OverallPassRate: 0.96875,
		Usage: UsageSummary{
			TotalTokens:      35200,
			EstimatedCostUSD: 0.384,
		},
		Scenarios: []ScenarioSummary{
			{Scenario: ScenarioSocraticAntiLeak, Label: ScenarioLabel(ScenarioSocraticAntiLeak), Total: 4, PassRate: 1.0},
		},
	}

	// 1. Cross-tier (pr16 vs push32): MUST be incompatible, skip total cost diff, and emit warning + per-sample averages.
	compat, warn := CheckBaselineTierCompatibility(curPush32, basePR16)
	if compat || warn == "" {
		t.Fatalf("expected pr16 vs push32 to be incompatible with warning, got compat=%v warn=%q", compat, warn)
	}
	crossMD := FormatBaselineDriftMarkdown(curPush32, basePR16)
	for _, want := range []string{"跨档位告警", "跳过跨档位总成本与总 Token 差分", "单样本平均用量对比", "1000.0", "1100.0"} {
		if !strings.Contains(crossMD, want) {
			t.Errorf("expected cross-tier drift markdown to contain %q, got:\n%s", want, crossMD)
		}
	}
	if strings.Contains(crossMD, "同档位总用量对比") {
		t.Errorf("cross-tier drift markdown must NOT render total usage comparison:\n%s", crossMD)
	}

	// 2. Same-tier (push32 vs push32): MUST be compatible and render both total and per-sample usage diffs.
	basePush32 := basePR16
	basePush32.SamplingTier = "push32"
	basePush32.TotalSamples = 32
	basePush32.Usage = UsageSummary{TotalTokens: 32000, EstimatedCostUSD: 0.32}

	compatSame, warnSame := CheckBaselineTierCompatibility(curPush32, basePush32)
	if !compatSame || warnSame != "" {
		t.Fatalf("expected push32 vs push32 to be compatible, got compat=%v warn=%q", compatSame, warnSame)
	}
	sameMD := FormatBaselineDriftMarkdown(curPush32, basePush32)
	for _, want := range []string{"同档位总用量对比", "+3200", "单样本平均用量对比", "1000.0", "1100.0", "| 评测场景 |"} {
		if !strings.Contains(sameMD, want) {
			t.Errorf("expected same-tier drift markdown to contain %q, got:\n%s", want, sameMD)
		}
	}

	// 3. ResolveSamplingTier covers full70, pr16, push32, custom-N, and explicit override.
	cases := []struct {
		explicit   string
		maxSamples int
		want       string
	}{
		{"", 0, "full70"},
		{"", 16, "pr16"},
		{"", 32, "push32"},
		{"", 48, "custom-48"},
		{"custom-tier", 32, "custom-tier"},
	}
	for _, tc := range cases {
		if got := ResolveSamplingTier(tc.explicit, tc.maxSamples); got != tc.want {
			t.Errorf("ResolveSamplingTier(%q, %d) = %q, want %q", tc.explicit, tc.maxSamples, got, tc.want)
		}
	}
}
