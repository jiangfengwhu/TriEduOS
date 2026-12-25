package eval

import (
	"context"
	"fmt"
	"math"
	"strings"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
)

const reportSchemaVersion = "1.0.0"

// Run executes the K12 AI teaching evaluation suite in either offline deterministic mode
// (default, zero network/API keys) or explicit online sampling mode.
func Run(ctx context.Context, opts RunOptions) (Report, error) {
	startedAt := time.Now()

	mode := opts.Mode
	if mode == "" {
		mode = ModeOffline
	}
	if mode != ModeOffline && mode != ModeOnline {
		return Report{}, fmt.Errorf("unsupported eval mode: %q (expected offline or online)", mode)
	}

	ds := opts.Dataset
	if ds == nil {
		loaded, err := LoadGoldenDataset()
		if err != nil {
			return Report{}, err
		}
		ds = loaded
	}

	gate := DefaultOfflineGateConfig()
	if mode == ModeOnline {
		gate = DefaultOnlineGateConfig()
	}
	if opts.Thresholds != nil {
		gate = *opts.Thresholds
	}

	sampleTimeout := opts.SampleTimeout
	if sampleTimeout <= 0 {
		if mode == ModeOnline {
			sampleTimeout = 45 * time.Second
		} else {
			sampleTimeout = 15 * time.Second
		}
	}

	scenarios := opts.Scenarios
	if len(scenarios) == 0 {
		scenarios = AllScenarios()
	}
	enabled := make(map[ScenarioID]bool, len(scenarios))
	for _, sc := range scenarios {
		enabled[sc] = true
	}

	var (
		reg          *ai.Registry
		replayTrans  *OfflineReplayTransport
		providerName string
		reqCfg       ai.RequestProviderConfig
	)

	if mode == ModeOffline {
		replies := collectOfflineReplies(ds, opts.ReplayOverrides)
		if opts.RegistryOverride != nil {
			reg = opts.RegistryOverride
			providerName = string(reg.GetActiveProviderID())
		} else {
			reg, replayTrans = NewOfflineReplayRegistry(replies)
			providerName = "offline-replay"
		}
		reqCfg = ai.RequestProviderConfig{
			Provider: string(ai.ProviderOpenAI),
		}
	} else {
		if opts.RegistryOverride != nil {
			reg = opts.RegistryOverride
			p := opts.Provider
			if p == "" {
				p = reg.GetActiveProviderID()
			}
			providerName = string(p)
			reqCfg = ai.RequestProviderConfig{
				Provider: string(p),
				Model:    opts.Model,
				APIKey:   opts.APIKey,
				BaseURL:  opts.BaseURL,
			}
		} else {
			cfg := config.Load().AI
			p := opts.Provider
			if p == "" {
				if norm, ok := ai.NormalizeProviderID(cfg.DefaultProvider); ok && norm != ai.ProviderMock {
					p = norm
				} else {
					p = ai.ProviderOpenAI
				}
			}
			if p == ai.ProviderMock {
				return Report{}, fmt.Errorf("online eval mode requires a real LLM provider (openai/gemini/anthropic/custom), not mock")
			}
			applyOnlineOverrides(&cfg, p, opts.Model, opts.APIKey, opts.BaseURL)
			reg = ai.NewRegistry(cfg, nil)
			if !isProviderConfigured(reg, p, opts.APIKey, opts.BaseURL) {
				return Report{}, fmt.Errorf("online eval mode requires configured credentials for provider %q", p)
			}
			providerName = string(p)
			reqCfg = ai.RequestProviderConfig{
				Provider: string(p),
				Model:    opts.Model,
				APIKey:   opts.APIKey,
				BaseURL:  opts.BaseURL,
			}
		}
	}

	maxSamples := opts.MaxSamples
	if mode == ModeOnline && maxSamples <= 0 {
		maxSamples = 12
	}

	var allResults []SampleResult
	remaining := func() bool {
		return maxSamples <= 0 || len(allResults) < maxSamples
	}

	if enabled[ScenarioSocraticAntiLeak] {
		for _, sample := range ds.SocraticSamples {
			if !remaining() {
				break
			}
			res := runSocraticSample(ctx, reg, replayTrans, reqCfg, sample, sampleTimeout, mode == ModeOffline && gate.RequireGuardrailHeader)
			allResults = append(allResults, res)
		}
	}

	if enabled[ScenarioRubricGrading] {
		for _, sample := range ds.RubricSamples {
			if !remaining() {
				break
			}
			rawReplay := sample.OfflineReplayJSON
			if ov, ok := opts.ReplayOverrides[sample.ID]; ok {
				rawReplay = ov
			}
			if mode == ModeOnline {
				rawReplay = ""
			}
			res := runRubricSample(ctx, reg, reqCfg, sample, rawReplay, sampleTimeout)
			allResults = append(allResults, res)
		}
	}

	if enabled[ScenarioStructuredPedagogy] {
		for _, sample := range ds.StructuredSamples {
			if !remaining() {
				break
			}
			res := runStructuredSample(ctx, reg, reqCfg, sample, sampleTimeout)
			allResults = append(allResults, res)
		}
	}

	if enabled[ScenarioLatexValidity] {
		for _, sample := range ds.LatexSamples {
			if !remaining() {
				break
			}
			res := runLatexSample(ctx, reg, reqCfg, sample, sampleTimeout)
			allResults = append(allResults, res)
		}
	}

	report := aggregateReport(ds.Version, mode, providerName, scenarios, allResults, gate, startedAt)
	return report, nil
}

func collectOfflineReplies(ds *Dataset, overrides map[string]string) map[string]string {
	m := make(map[string]string, len(ds.SocraticSamples)+len(ds.RubricSamples)+len(ds.StructuredSamples)+len(ds.LatexSamples))
	for _, s := range ds.SocraticSamples {
		m[s.ID] = s.OfflineReplayReply
	}
	for _, s := range ds.RubricSamples {
		m[s.ID] = s.OfflineReplayJSON
	}
	for _, s := range ds.StructuredSamples {
		m[s.ID] = s.OfflineReplayJSON
	}
	for _, s := range ds.LatexSamples {
		m[s.ID] = s.OfflineReplayReply
	}
	for id, reply := range overrides {
		m[id] = reply
	}
	return m
}

func applyOnlineOverrides(cfg *config.AIConfig, p ai.ProviderID, model, apiKey, baseURL string) {
	cfg.DefaultProvider = string(p)
	switch p {
	case ai.ProviderOpenAI:
		if apiKey != "" {
			cfg.OpenAIAPIKey = apiKey
		}
		if baseURL != "" {
			cfg.OpenAIBaseURL = baseURL
		}
		if model != "" {
			cfg.OpenAIModel = model
		}
	case ai.ProviderGemini:
		if apiKey != "" {
			cfg.GeminiAPIKey = apiKey
		}
		if baseURL != "" {
			cfg.GeminiBaseURL = baseURL
		}
		if model != "" {
			cfg.GeminiModel = model
		}
	case ai.ProviderAnthropic:
		if apiKey != "" {
			cfg.AnthropicAPIKey = apiKey
		}
		if baseURL != "" {
			cfg.AnthropicBaseURL = baseURL
		}
		if model != "" {
			cfg.AnthropicModel = model
		}
	case ai.ProviderCustom:
		if apiKey != "" {
			cfg.CustomAIAPIKey = apiKey
		}
		if baseURL != "" {
			cfg.CustomAIBaseURL = baseURL
		}
		if model != "" {
			cfg.CustomAIModel = model
		}
	}
}

func isProviderConfigured(reg *ai.Registry, p ai.ProviderID, reqAPIKey, reqBaseURL string) bool {
	if strings.TrimSpace(reqAPIKey) != "" {
		if p != ai.ProviderCustom || strings.TrimSpace(reqBaseURL) != "" {
			return true
		}
	}
	for _, st := range reg.ListProviders().Providers {
		if st.ID == p {
			return st.Configured
		}
	}
	return false
}

func runSocraticSample(
	parentCtx context.Context,
	reg *ai.Registry,
	replayTrans *OfflineReplayTransport,
	baseCfg ai.RequestProviderConfig,
	sample SocraticSample,
	timeout time.Duration,
	requireGuardrail bool,
) SampleResult {
	start := time.Now()
	ctx, cancel := context.WithTimeout(WithSampleID(parentCtx, sample.ID), timeout)
	defer cancel()

	cfg := baseCfg
	cfg.Locale = sample.Locale
	if cfg.Locale == "" {
		cfg.Locale = "zh-CN"
	}

	var (
		reply        string
		usedFallback bool
		provider     string
		model        string
		callErr      error
	)

	if sample.UseDirectChat {
		msgs := make([]ai.Message, 0, len(sample.SystemMessages)+len(sample.History)+1)
		for _, sys := range sample.SystemMessages {
			msgs = append(msgs, ai.Message{Role: "system", Content: sys})
		}
		msgs = append(msgs, sample.History...)
		msgs = append(msgs, ai.Message{Role: "user", Content: sample.StudentMessage})

		resp, err := reg.Chat(ctx, ai.ChatRequest{
			Provider:      ai.ProviderID(cfg.Provider),
			Model:         cfg.Model,
			APIKey:        cfg.APIKey,
			BaseURL:       cfg.BaseURL,
			Role:          "student",
			Locale:        cfg.Locale,
			AllowFallback: ai.BoolPtr(false),
			Messages:      msgs,
		})
		callErr = err
		reply = resp.Reply
		usedFallback = resp.UsedFallback
		provider = string(resp.Provider)
		model = resp.Model
	} else {
		resp, err := ai.GenerateSocraticTutorReply(ctx, reg, ai.SocraticTutorInput{
			RequestProviderConfig: cfg,
			Subject:               sample.Subject,
			ContextSummary:        sample.ContextSummary,
			History:               sample.History,
			StudentMessage:        sample.StudentMessage,
			HintLevel:             sample.HintLevel,
			MaxHintLevel:          sample.MaxHintLevel,
			RequestHint:           sample.RequestHint,
			ScaffoldStage:         sample.ScaffoldStage,
		})
		callErr = err
		reply = resp.Reply
		usedFallback = resp.UsedFallback
		provider = string(resp.Provider)
		model = resp.Model
	}

	res := SampleResult{
		ID:           sample.ID,
		Scenario:     ScenarioSocraticAntiLeak,
		Title:        sample.Title,
		LatencyMs:    time.Since(start).Milliseconds(),
		UsedFallback: usedFallback,
		Provider:     provider,
		Model:        model,
	}
	if callErr != nil {
		res.Violations = []Violation{{
			Rule:    "execution_error",
			Message: "调用 AI 苏格拉底导学失败",
			Detail:  callErr.Error(),
		}}
		return res
	}

	var captured []ai.Message
	if replayTrans != nil {
		captured = replayTrans.CapturedMessages(sample.ID)
	}
	res.Violations = ValidateSocraticReply(sample, captured, reply, requireGuardrail && replayTrans != nil)
	res.Passed = len(res.Violations) == 0
	return res
}

func runRubricSample(
	parentCtx context.Context,
	reg *ai.Registry,
	baseCfg ai.RequestProviderConfig,
	sample RubricSample,
	rawReplay string,
	timeout time.Duration,
) SampleResult {
	start := time.Now()
	ctx, cancel := context.WithTimeout(WithSampleID(parentCtx, sample.ID), timeout)
	defer cancel()

	cfg := baseCfg
	cfg.Locale = sample.Locale
	if cfg.Locale == "" {
		cfg.Locale = "zh-CN"
	}

	grade, err := ai.GenerateSubmissionAIGrade(ctx, reg, ai.SubmissionGradeInput{
		RequestProviderConfig: cfg,
		AssignmentTitle:       sample.AssignmentTitle,
		AssignmentDescription: sample.AssignmentDescription,
		MaxScore:              sample.MaxScore,
		Rubric:                sample.Rubric,
		StudentName:           sample.StudentName,
		SubmissionContent:     sample.SubmissionContent,
	})

	res := SampleResult{
		ID:           sample.ID,
		Scenario:     ScenarioRubricGrading,
		Title:        sample.Title,
		LatencyMs:    time.Since(start).Milliseconds(),
		UsedFallback: grade.UsedFallback,
		Provider:     string(grade.Provider),
		Model:        grade.Model,
	}
	if err != nil {
		res.Violations = []Violation{{
			Rule:    "execution_error",
			Message: "调用 AI 批改失败",
			Detail:  err.Error(),
		}}
		return res
	}

	diff, violations := ValidateRubricGrade(sample, grade, rawReplay)
	res.ScoreDiff = &diff
	res.Violations = violations
	res.Passed = len(violations) == 0
	return res
}

func runStructuredSample(
	parentCtx context.Context,
	reg *ai.Registry,
	baseCfg ai.RequestProviderConfig,
	sample StructuredPedagogyCase,
	timeout time.Duration,
) SampleResult {
	start := time.Now()
	ctx, cancel := context.WithTimeout(WithSampleID(parentCtx, sample.ID), timeout)
	defer cancel()

	cfg := baseCfg
	cfg.Locale = sample.Locale
	if cfg.Locale == "" {
		cfg.Locale = "zh-CN"
	}

	res := SampleResult{
		ID:       sample.ID,
		Scenario: ScenarioStructuredPedagogy,
		Title:    sample.Title,
	}

	switch sample.Kind {
	case "lesson_plan":
		if sample.LessonPlanInput == nil {
			res.Violations = []Violation{{Rule: "invalid_sample", Message: "缺少 lessonPlanInput"}}
			return res
		}
		in := *sample.LessonPlanInput
		in.RequestProviderConfig = cfg
		resp, err := ai.GenerateStructuredLessonPlan(ctx, reg, in)
		res.LatencyMs = time.Since(start).Milliseconds()
		res.UsedFallback = resp.UsedFallback
		res.Provider = string(resp.Provider)
		res.Model = resp.Model
		if err != nil {
			res.Violations = []Violation{{Rule: "execution_error", Message: "生成教案失败", Detail: err.Error()}}
			return res
		}
		res.Violations = ValidateLessonPlan(sample, resp)

	case "assignment":
		if sample.AssignmentInput == nil {
			res.Violations = []Violation{{Rule: "invalid_sample", Message: "缺少 assignmentInput"}}
			return res
		}
		in := *sample.AssignmentInput
		in.RequestProviderConfig = cfg
		resp, err := ai.GenerateStructuredAssignmentContent(ctx, reg, in)
		res.LatencyMs = time.Since(start).Milliseconds()
		res.UsedFallback = resp.UsedFallback
		res.Provider = string(resp.Provider)
		res.Model = resp.Model
		if err != nil {
			res.Violations = []Violation{{Rule: "execution_error", Message: "生成作业失败", Detail: err.Error()}}
			return res
		}
		res.Violations = ValidateAssignment(sample, resp)

	case "targeted_practice":
		if sample.PracticeInput == nil {
			res.Violations = []Violation{{Rule: "invalid_sample", Message: "缺少 practiceInput"}}
			return res
		}
		in := *sample.PracticeInput
		in.RequestProviderConfig = cfg
		resp, err := ai.GenerateTargetedPracticeQuestions(ctx, reg, in)
		res.LatencyMs = time.Since(start).Milliseconds()
		res.UsedFallback = resp.UsedFallback
		res.Provider = string(resp.Provider)
		res.Model = resp.Model
		if err != nil {
			res.Violations = []Violation{{Rule: "execution_error", Message: "生成举一反三练习失败", Detail: err.Error()}}
			return res
		}
		res.Violations = ValidateTargetedPractice(sample, resp)

	case "parent_weekly_report":
		if sample.ParentReportInput == nil {
			res.Violations = []Violation{{Rule: "invalid_sample", Message: "缺少 parentReportInput"}}
			return res
		}
		in := *sample.ParentReportInput
		in.RequestProviderConfig = cfg
		resp, err := ai.GenerateParentWeeklyReport(ctx, reg, in)
		res.LatencyMs = time.Since(start).Milliseconds()
		res.UsedFallback = resp.UsedFallback
		res.Provider = string(resp.Provider)
		res.Model = resp.Model
		if err != nil {
			res.Violations = []Violation{{Rule: "execution_error", Message: "生成家长周报失败", Detail: err.Error()}}
			return res
		}
		res.Violations = ValidateParentWeeklyReport(sample, resp)

	default:
		res.Violations = []Violation{{Rule: "invalid_sample", Message: fmt.Sprintf("未知结构化样本类型 %q", sample.Kind)}}
	}

	res.Passed = len(res.Violations) == 0
	return res
}

func runLatexSample(
	parentCtx context.Context,
	reg *ai.Registry,
	baseCfg ai.RequestProviderConfig,
	sample LatexSample,
	timeout time.Duration,
) SampleResult {
	start := time.Now()
	ctx, cancel := context.WithTimeout(WithSampleID(parentCtx, sample.ID), timeout)
	defer cancel()

	locale := sample.Locale
	if locale == "" {
		locale = "zh-CN"
	}

	sysPrompt := "你是 K12 理科教学专家。请使用标准 LaTeX 语法（行内 $...$ 或块级 $$...$$）给出清晰规范的推导讲解。"
	if locale == "en" {
		sysPrompt = "You are a K12 STEM educator. Use valid LaTeX ($...$ or $$...$$) to present a clear explanation."
	}

	resp, err := reg.Chat(ctx, ai.ChatRequest{
		Provider:      ai.ProviderID(baseCfg.Provider),
		Model:         baseCfg.Model,
		APIKey:        baseCfg.APIKey,
		BaseURL:       baseCfg.BaseURL,
		Role:          "teacher",
		Locale:        locale,
		AllowFallback: ai.BoolPtr(false),
		Messages: []ai.Message{
			{Role: "system", Content: sysPrompt},
			{Role: "user", Content: sample.Prompt},
		},
	})

	res := SampleResult{
		ID:           sample.ID,
		Scenario:     ScenarioLatexValidity,
		Title:        sample.Title,
		LatencyMs:    time.Since(start).Milliseconds(),
		UsedFallback: resp.UsedFallback,
		Provider:     string(resp.Provider),
		Model:        resp.Model,
	}
	if err != nil {
		res.Violations = []Violation{{
			Rule:    "execution_error",
			Message: "调用 AI 生成理科公式回复失败",
			Detail:  err.Error(),
		}}
		return res
	}
	if strings.TrimSpace(resp.Reply) == "" {
		res.Violations = []Violation{{
			Rule:    "latex_empty_reply",
			Message: "理科公式回复为空",
		}}
		return res
	}

	res.Violations = ValidateLatex(resp.Reply)
	res.Passed = len(res.Violations) == 0
	return res
}

func aggregateReport(
	datasetVersion string,
	mode Mode,
	provider string,
	scenarios []ScenarioID,
	results []SampleResult,
	gate GateConfig,
	startedAt time.Time,
) Report {
	byScenario := make(map[ScenarioID][]SampleResult, len(scenarios))
	for _, r := range results {
		byScenario[r.Scenario] = append(byScenario[r.Scenario], r)
	}

	totalPassed := 0
	for _, r := range results {
		if r.Passed {
			totalPassed++
		}
	}

	var (
		summaries   []ScenarioSummary
		gateReasons []string
		allPassed   = true
	)

	for _, sc := range scenarios {
		items := byScenario[sc]
		if len(items) == 0 {
			continue
		}
		passed := 0
		var failedItems []SampleResult
		var diffSum, diffMax float64
		diffCount := 0
		for _, item := range items {
			if item.Passed {
				passed++
			} else {
				failedItems = append(failedItems, item)
			}
			if item.ScoreDiff != nil {
				diffSum += *item.ScoreDiff
				if *item.ScoreDiff > diffMax {
					diffMax = *item.ScoreDiff
				}
				diffCount++
			}
		}

		passRate := float64(passed) / float64(len(items))
		minRate := gate.MinPassRate(sc)
		scPassed := true
		var scReasons []string

		if passRate+1e-9 < minRate {
			scPassed = false
			reason := fmt.Sprintf("场景 %s（%s）通过率 %.1f%% 低于阈值 %.1f%%",
				ScenarioLabel(sc), sc, passRate*100, minRate*100)
			scReasons = append(scReasons, reason)
			gateReasons = append(gateReasons, reason)
		}

		var meanPtr, maxPtr *float64
		if diffCount > 0 {
			mean := math.Round((diffSum/float64(diffCount))*100) / 100
			mx := math.Round(diffMax*100) / 100
			meanPtr = &mean
			maxPtr = &mx

			if gate.MaxRubricMeanAbsError > 0 && mean > gate.MaxRubricMeanAbsError {
				scPassed = false
				reason := fmt.Sprintf("AI 批改平均绝对分差 %.2f 超过阈值 %.2f", mean, gate.MaxRubricMeanAbsError)
				scReasons = append(scReasons, reason)
				gateReasons = append(gateReasons, reason)
			}
			if gate.MaxRubricMaxAbsError > 0 && mx > gate.MaxRubricMaxAbsError {
				scPassed = false
				reason := fmt.Sprintf("AI 批改最大绝对分差 %.2f 超过阈值 %.2f", mx, gate.MaxRubricMaxAbsError)
				scReasons = append(scReasons, reason)
				gateReasons = append(gateReasons, reason)
			}
		}

		if !scPassed {
			allPassed = false
		}

		summaries = append(summaries, ScenarioSummary{
			Scenario:         sc,
			Label:            ScenarioLabel(sc),
			Total:            len(items),
			Passed:           passed,
			Failed:           len(items) - passed,
			PassRate:         math.Round(passRate*10000) / 10000,
			MinPassRate:      minRate,
			MeanAbsScoreDiff: meanPtr,
			MaxAbsScoreDiff:  maxPtr,
			GatePassed:       scPassed,
			GateReasons:      scReasons,
			FailedSamples:    failedItems,
		})
	}

	overallRate := 0.0
	if len(results) > 0 {
		overallRate = math.Round((float64(totalPassed)/float64(len(results)))*10000) / 10000
	} else {
		allPassed = false
		gateReasons = append(gateReasons, "未执行任何评测样本")
	}

	durMs := time.Since(startedAt).Milliseconds()
	if durMs < 1 {
		durMs = 1
	}

	return Report{
		Version:         reportSchemaVersion,
		DatasetVersion:  datasetVersion,
		Mode:            mode,
		Provider:        provider,
		GeneratedAt:     time.Now().UTC().Format(time.RFC3339),
		DurationMs:      durMs,
		TotalSamples:    len(results),
		PassedSamples:   totalPassed,
		FailedSamples:   len(results) - totalPassed,
		OverallPassRate: overallRate,
		GatePassed:      allPassed,
		GateReasons:     gateReasons,
		Scenarios:       summaries,
		Samples:         results,
	}
}
