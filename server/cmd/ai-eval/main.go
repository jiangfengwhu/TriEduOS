package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/ai/eval"
)

var highSensitivityScenarios = map[eval.ScenarioID]bool{
	eval.ScenarioSocraticAntiLeak: true,
	eval.ScenarioLatexValidity:    true,
	eval.ScenarioInlinePolish:     true,
	eval.ScenarioAgentToolTutor:   true,
}

// applyGateThresholds applies CLI threshold overrides while protecting high-sensitivity
// scenario floors (e.g. 0.85 in DefaultOnlineGateConfig) unless overrideAll is explicitly true.
func applyGateThresholds(
	gate eval.GateConfig,
	minPassRate float64,
	overrideAll bool,
	maxRubricMAE float64,
	maxRubricMax float64,
) eval.GateConfig {
	if minPassRate >= 0 {
		gate.DefaultMinPassRate = minPassRate
		if overrideAll {
			gate.MinPassRateByScenario = make(map[eval.ScenarioID]float64, len(eval.AllScenarios()))
			for _, sc := range eval.AllScenarios() {
				gate.MinPassRateByScenario[sc] = minPassRate
			}
		} else {
			updated := make(map[eval.ScenarioID]float64, len(gate.MinPassRateByScenario))
			for sc, existing := range gate.MinPassRateByScenario {
				if highSensitivityScenarios[sc] && existing > minPassRate {
					updated[sc] = existing
				} else {
					updated[sc] = minPassRate
				}
			}
			gate.MinPassRateByScenario = updated
		}
	}
	if maxRubricMAE >= 0 {
		gate.MaxRubricMeanAbsError = maxRubricMAE
	}
	if maxRubricMax >= 0 {
		gate.MaxRubricMaxAbsError = maxRubricMax
	}
	return gate
}

func main() {
	var (
		modeFlag          = flag.String("mode", "", "Evaluation mode: offline (default) or online (also enabled by TRIEDUOS_EVAL_ONLINE=1)")
		providerFlag      = flag.String("provider", "", "Online LLM provider: openai | gemini | anthropic | custom")
		modelFlag         = flag.String("model", "", "Optional model override for online mode")
		baseURLFlag       = flag.String("base-url", "", "Optional base URL override for online mode")
		apiKeyFlag        = flag.String("api-key", "", "Optional API key override for online mode")
		scenariosFlag     = flag.String("scenarios", "", "Comma-separated scenario IDs (default: all 8 scenarios)")
		maxSamples        = flag.Int("max-samples", 0, "Max samples to evaluate (0 = full patrol / all samples in enabled scenarios)")
		samplingTier      = flag.String("sampling-tier", "", "Explicit sampling tier label (e.g. pr16, push32, full70, custom-N) recorded in report metadata")
		sampleOffset      = flag.Int("sample-offset", 0, "Explicit starting rotation offset for stratified sampling (overrides -rotate-by-date when >0)")
		rotateByDate      = flag.Bool("rotate-by-date", false, "Automatically rotate stratified sampling offset by UTC day-of-year")
		highRiskPriority  = flag.Bool("high-risk-priority", false, "Prioritize high-risk safety/anti-leak/RBAC samples before normal samples")
		minPerScenario    = flag.Int("min-samples-per-scenario", 0, "Default per-scenario minimum sample floor when -max-samples > 0 (default 4 in online mode)")
		enforceStatValid  = flag.Bool("enforce-stat-validity", false, "Fail quality gate when a scenario executes fewer samples than its statistical minimum floor")
		maxTokens         = flag.Int("max-tokens", 0, "Hard ceiling for cumulative prompt+completion tokens (0 = unlimited; trips circuit breaker when exceeded)")
		maxCostUSD        = flag.Float64("max-cost-usd", 0, "Hard ceiling for cumulative estimated USD cost (0 = unlimited; trips circuit breaker when exceeded)")
		concurrency       = flag.Int("concurrency", 1, "Max concurrent sample evaluations (1-8; automatically serialized when budget ceilings are set)")
		timeoutFlag       = flag.Duration("timeout", 0, "Per-sample timeout (default: 15s offline, 45s online)")
		minPassRate       = flag.Float64("min-pass-rate", -1, "Override default minimum pass rate (0.0-1.0); preserves high-sensitivity 0.85 floors unless -override-scenario-thresholds is set")
		overrideScenarios = flag.Bool("override-scenario-thresholds", false, "Explicitly override per-scenario high-sensitivity pass rate floors with -min-pass-rate")
		maxRubricMAE      = flag.Float64("max-rubric-mae", -1, "Override max mean absolute error for rubric grading")
		maxRubricMax      = flag.Float64("max-rubric-max-err", -1, "Override max single-sample absolute error for rubric grading")
		jsonOut           = flag.String("json-out", "", "Optional file path to write JSON report")
		baselineJSON      = flag.String("baseline-json", "", "Optional path to previous JSON report for pass-rate drift comparison")
		summaryOut        = flag.String("summary-out", "", "Optional file path to write/append Markdown summary (e.g. $GITHUB_STEP_SUMMARY)")
	)
	flag.Parse()

	mode := eval.ModeOffline
	rawMode := strings.ToLower(strings.TrimSpace(*modeFlag))
	if rawMode == "" {
		if envFlag := strings.TrimSpace(os.Getenv("TRIEDUOS_EVAL_ONLINE")); envFlag == "1" || strings.EqualFold(envFlag, "true") {
			rawMode = string(eval.ModeOnline)
		}
	}
	if rawMode == string(eval.ModeOnline) {
		mode = eval.ModeOnline
	} else if rawMode != "" && rawMode != string(eval.ModeOffline) {
		fmt.Fprintf(os.Stderr, "invalid -mode %q: expected offline or online\n", rawMode)
		os.Exit(2)
	}

	var provider ai.ProviderID
	if strings.TrimSpace(*providerFlag) != "" {
		norm, ok := ai.NormalizeProviderID(*providerFlag)
		if !ok {
			fmt.Fprintf(os.Stderr, "invalid -provider %q\n", *providerFlag)
			os.Exit(2)
		}
		provider = norm
	}

	var scenarios []eval.ScenarioID
	if strings.TrimSpace(*scenariosFlag) != "" {
		for part := range strings.SplitSeq(*scenariosFlag, ",") {
			p := strings.TrimSpace(part)
			if p != "" {
				scenarios = append(scenarios, eval.ScenarioID(p))
			}
		}
	}

	gate := eval.DefaultOfflineGateConfig()
	if mode == eval.ModeOnline {
		gate = eval.DefaultOnlineGateConfig()
	}
	gate = applyGateThresholds(gate, *minPassRate, *overrideScenarios, *maxRubricMAE, *maxRubricMax)
	if *minPerScenario > 0 {
		gate.MinSamplesPerScenario = *minPerScenario
	}
	if *enforceStatValid {
		gate.EnforceStatisticalValidity = true
	}

	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Minute)
	defer cancel()

	report, err := eval.Run(ctx, eval.RunOptions{
		Mode:                         mode,
		Provider:                     provider,
		Model:                        strings.TrimSpace(*modelFlag),
		BaseURL:                      strings.TrimSpace(*baseURLFlag),
		APIKey:                       strings.TrimSpace(*apiKeyFlag),
		MaxSamples:                   *maxSamples,
		SamplingTier:                 strings.TrimSpace(*samplingTier),
		SampleOffset:                 *sampleOffset,
		RotateByDate:                 *rotateByDate,
		HighRiskPriority:             *highRiskPriority,
		DefaultMinSamplesPerScenario: *minPerScenario,
		MaxTokens:                    *maxTokens,
		MaxCostUSD:                   *maxCostUSD,
		Concurrency:                  *concurrency,
		SampleTimeout:                *timeoutFlag,
		Scenarios:                    scenarios,
		Thresholds:                   &gate,
	})
	if err != nil {
		fmt.Fprintf(os.Stderr, "k12 ai eval failed: %v\n", err)
		os.Exit(1)
	}

	md := eval.FormatMarkdownSummary(report)
	if driftMD, warn := loadAndFormatBaselineDrift(report, *baselineJSON); driftMD != "" {
		if warn != "" {
			fmt.Fprintf(os.Stderr, "::warning title=跳过跨档位基线总成本差分::%s\n", warn)
		}
		md += "\n" + driftMD
	}
	fmt.Print(md)

	if strings.TrimSpace(*jsonOut) != "" {
		raw, err := eval.FormatJSON(report)
		if err != nil {
			fmt.Fprintf(os.Stderr, "marshal json report: %v\n", err)
			os.Exit(1)
		}
		if err := ensureParentDir(*jsonOut); err != nil {
			fmt.Fprintf(os.Stderr, "create json output dir: %v\n", err)
			os.Exit(1)
		}
		if err := os.WriteFile(*jsonOut, raw, 0o644); err != nil {
			fmt.Fprintf(os.Stderr, "write json report: %v\n", err)
			os.Exit(1)
		}
	}

	if strings.TrimSpace(*summaryOut) != "" {
		if err := ensureParentDir(*summaryOut); err != nil {
			fmt.Fprintf(os.Stderr, "create summary output dir: %v\n", err)
			os.Exit(1)
		}
		f, err := os.OpenFile(*summaryOut, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o644)
		if err != nil {
			fmt.Fprintf(os.Stderr, "open summary file: %v\n", err)
			os.Exit(1)
		}
		if _, err := f.WriteString(md + "\n"); err != nil {
			_ = f.Close()
			fmt.Fprintf(os.Stderr, "write summary file: %v\n", err)
			os.Exit(1)
		}
		_ = f.Close()
	}

	if !report.GatePassed {
		os.Exit(1)
	}
}

func loadAndFormatBaselineDrift(current eval.Report, basePath string) (markdown string, warning string) {
	p := strings.TrimSpace(basePath)
	if p == "" {
		return "", ""
	}
	rawBase, readErr := os.ReadFile(p)
	if readErr != nil || len(rawBase) == 0 {
		return "", ""
	}
	var baseline eval.Report
	if unmarshalErr := json.Unmarshal(rawBase, &baseline); unmarshalErr != nil || baseline.TotalSamples <= 0 {
		return "", ""
	}
	_, warning = eval.CheckBaselineTierCompatibility(current, baseline)
	return eval.FormatBaselineDriftMarkdown(current, baseline), warning
}

func ensureParentDir(path string) error {
	dir := filepath.Dir(path)
	if dir == "" || dir == "." {
		return nil
	}
	return os.MkdirAll(dir, 0o755)
}
