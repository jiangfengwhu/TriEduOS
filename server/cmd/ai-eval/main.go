package main

import (
	"context"
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/ai/eval"
)

func main() {
	var (
		modeFlag      = flag.String("mode", "", "Evaluation mode: offline (default) or online (also enabled by TRIEDUOS_EVAL_ONLINE=1)")
		providerFlag  = flag.String("provider", "", "Online LLM provider: openai | gemini | anthropic | custom")
		modelFlag     = flag.String("model", "", "Optional model override for online mode")
		baseURLFlag   = flag.String("base-url", "", "Optional base URL override for online mode")
		apiKeyFlag    = flag.String("api-key", "", "Optional API key override for online mode")
		scenariosFlag = flag.String("scenarios", "", "Comma-separated scenario IDs (default: all 8 scenarios)")
		maxSamples    = flag.Int("max-samples", 0, "Max samples to evaluate (0 = all in offline, defaults to 12 in online)")
		maxTokens     = flag.Int("max-tokens", 0, "Hard ceiling for cumulative prompt+completion tokens (0 = unlimited; trips circuit breaker when exceeded)")
		maxCostUSD    = flag.Float64("max-cost-usd", 0, "Hard ceiling for cumulative estimated USD cost (0 = unlimited; trips circuit breaker when exceeded)")
		concurrency   = flag.Int("concurrency", 1, "Max concurrent sample evaluations (1-8; automatically serialized when budget ceilings are set)")
		timeoutFlag   = flag.Duration("timeout", 0, "Per-sample timeout (default: 15s offline, 45s online)")
		minPassRate   = flag.Float64("min-pass-rate", -1, "Override minimum pass rate threshold for all scenarios (0.0-1.0)")
		maxRubricMAE  = flag.Float64("max-rubric-mae", -1, "Override max mean absolute error for rubric grading")
		maxRubricMax  = flag.Float64("max-rubric-max-err", -1, "Override max single-sample absolute error for rubric grading")
		jsonOut       = flag.String("json-out", "", "Optional file path to write JSON report")
		summaryOut    = flag.String("summary-out", "", "Optional file path to write/append Markdown summary (e.g. $GITHUB_STEP_SUMMARY)")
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
		for _, part := range strings.Split(*scenariosFlag, ",") {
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
	if *minPassRate >= 0 {
		gate.DefaultMinPassRate = *minPassRate
		gate.MinPassRateByScenario = map[eval.ScenarioID]float64{}
		for _, sc := range eval.AllScenarios() {
			gate.MinPassRateByScenario[sc] = *minPassRate
		}
	}
	if *maxRubricMAE >= 0 {
		gate.MaxRubricMeanAbsError = *maxRubricMAE
	}
	if *maxRubricMax >= 0 {
		gate.MaxRubricMaxAbsError = *maxRubricMax
	}

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Minute)
	defer cancel()

	report, err := eval.Run(ctx, eval.RunOptions{
		Mode:          mode,
		Provider:      provider,
		Model:         strings.TrimSpace(*modelFlag),
		BaseURL:       strings.TrimSpace(*baseURLFlag),
		APIKey:        strings.TrimSpace(*apiKeyFlag),
		MaxSamples:    *maxSamples,
		MaxTokens:     *maxTokens,
		MaxCostUSD:    *maxCostUSD,
		Concurrency:   *concurrency,
		SampleTimeout: *timeoutFlag,
		Scenarios:     scenarios,
		Thresholds:    &gate,
	})
	if err != nil {
		fmt.Fprintf(os.Stderr, "k12 ai eval failed: %v\n", err)
		os.Exit(1)
	}

	md := eval.FormatMarkdownSummary(report)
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

func ensureParentDir(path string) error {
	dir := filepath.Dir(path)
	if dir == "" || dir == "." {
		return nil
	}
	return os.MkdirAll(dir, 0o755)
}
