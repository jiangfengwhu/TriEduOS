package eval

import (
	"encoding/json"
	"fmt"
	"strings"
)

// FormatJSON serializes the evaluation report as indented JSON.
func FormatJSON(report Report) ([]byte, error) {
	return json.MarshalIndent(report, "", "  ")
}

// FormatMarkdownSummary renders a concise Simplified Chinese Markdown summary suitable for
// console inspection and GitHub Actions $GITHUB_STEP_SUMMARY.
func FormatMarkdownSummary(report Report) string {
	var b strings.Builder

	statusIcon := "✅ 通过"
	switch report.Status {
	case ReportStatusBudgetTripped:
		statusIcon = "⚠️ 预算熔断中止（已执行样本质量达标）"
	case ReportStatusBudgetTrippedAndQualityError:
		statusIcon = "❌ 预算熔断中止且质量未达标"
	case ReportStatusQualityFailed:
		statusIcon = "❌ 未通过（质量门禁阻断）"
	default:
		if !report.GatePassed {
			statusIcon = "❌ 未通过（门禁阻断）"
		}
	}

	b.WriteString("## K12 AI 教学评测门禁报告\n\n")
	b.WriteString(fmt.Sprintf("- **门禁结果**：%s（状态：`%s`）\n", statusIcon, report.Status))
	b.WriteString(fmt.Sprintf("- **运行模式**：`%s` | **提供方**：`%s` | **样本集版本**：`%s`\n", report.Mode, report.Provider, report.DatasetVersion))
	if report.TotalDatasetSamples > 0 {
		b.WriteString(fmt.Sprintf("- **抽样覆盖**：`%d/%d`（覆盖率 `%.1f%%`，轮换偏移 `offset=%d`）| **耗时**：`%dms`\n",
			report.TotalSamples, report.TotalDatasetSamples, report.CoverageRate*100, report.SamplingOffset, report.DurationMs))
	}
	b.WriteString(fmt.Sprintf("- **总通过率**：`%d/%d`（`%.1f%%`）| **耗时**：`%dms`\n",
		report.PassedSamples, report.TotalSamples, report.OverallPassRate*100, report.DurationMs))
	b.WriteString(fmt.Sprintf("- **累计用量**：`%d` tokens（输入 `%d` / 输出 `%d`，LLM 调用 `%d` 次）| **估算费用**：`$%.6f`\n",
		report.Usage.TotalTokens, report.Usage.PromptTokens, report.Usage.CompletionTokens, report.Usage.LLMCalls, report.Usage.EstimatedCostUSD))

	if report.Budget.MaxTokens > 0 || report.Budget.MaxCostUSD > 0 || report.Budget.Tripped {
		limitParts := []string{}
		if report.Budget.MaxTokens > 0 {
			limitParts = append(limitParts, fmt.Sprintf("maxTokens=%d", report.Budget.MaxTokens))
		}
		if report.Budget.MaxCostUSD > 0 {
			limitParts = append(limitParts, fmt.Sprintf("maxCostUsd=$%.4f", report.Budget.MaxCostUSD))
		}
		limitSummary := strings.Join(limitParts, ", ")
		if limitSummary == "" {
			limitSummary = "无上限"
		}
		tripState := "未触发"
		if report.Budget.Tripped {
			tripState = fmt.Sprintf("已熔断（`%s`，跳过剩余 %d 条样本）", report.Budget.TripReason, report.Budget.SkippedSamples)
		}
		b.WriteString(fmt.Sprintf("- **预算熔断**：%s | **阈值配置**：`%s`\n", tripState, limitSummary))
	}
	b.WriteString("\n")

	b.WriteString("| 评测场景 | 通过数/已测(全量) | 通过率 | 阈值 | 批改平均/最大分差 | 状态 |\n")
	b.WriteString("| :--- | :---: | :---: | :---: | :---: | :---: |\n")

	for _, sc := range report.Scenarios {
		diffCol := "-"
		if sc.MeanAbsScoreDiff != nil && sc.MaxAbsScoreDiff != nil {
			diffCol = fmt.Sprintf("%.2f / %.2f", *sc.MeanAbsScoreDiff, *sc.MaxAbsScoreDiff)
		}
		scIcon := "✅ 通过"
		if sc.Status == ScenarioStatusSkippedUncovered {
			scIcon = "⚠️ 未覆盖 (SKIPPED_UNCOVERED)"
		} else if !sc.GatePassed {
			scIcon = "❌ 失败"
		} else if sc.StatisticalWarning != "" {
			scIcon = "✅ 通过（⚠️ 样本不足）"
		}
		avail := sc.AvailableTotal
		if avail <= 0 {
			avail = sc.Total
		}
		b.WriteString(fmt.Sprintf("| %s (`%s`) | %d/%d (%d) | %.1f%% | %.1f%% | %s | %s |\n",
			sc.Label, sc.Scenario, sc.Passed, sc.Total, avail, sc.PassRate*100, sc.MinPassRate*100, diffCol, scIcon))
	}

	if report.Budget.Tripped {
		b.WriteString("\n### 预算熔断状态\n")
		b.WriteString(fmt.Sprintf("- **熔断原因**：`%s`\n", report.Budget.TripReason))
		if report.Budget.TripMessage != "" {
			b.WriteString(fmt.Sprintf("- **熔断说明**：%s\n", report.Budget.TripMessage))
		}
		b.WriteString(fmt.Sprintf("- **已执行样本**：%d 条 | **已跳过样本**：%d 条 | **已执行样本质量门禁**：%v\n",
			report.TotalSamples, report.Budget.SkippedSamples, report.QualityGatePassed))
	}

	if len(report.GateReasons) > 0 {
		b.WriteString("\n### 门禁阻断原因\n")
		for _, reason := range report.GateReasons {
			b.WriteString(fmt.Sprintf("- %s\n", reason))
		}
	}

	var failed []SampleResult
	for _, s := range report.Samples {
		if !s.Passed {
			failed = append(failed, s)
		}
	}
	if len(failed) > 0 {
		b.WriteString("\n### 失败样本明细\n")
		for _, s := range failed {
			b.WriteString(fmt.Sprintf("- **`%s`**（`%s` · %s）\n", s.ID, s.Scenario, s.Title))
			for _, v := range s.Violations {
				if v.Detail != "" {
					b.WriteString(fmt.Sprintf("  - `[%s]` %s（%s）\n", v.Rule, v.Message, v.Detail))
				} else {
					b.WriteString(fmt.Sprintf("  - `[%s]` %s\n", v.Rule, v.Message))
				}
			}
		}
	}

	return b.String()
}

// FormatBaselineDriftMarkdown renders a Markdown comparison table between the current
// evaluation report and a previous baseline report so CI summaries highlight pass-rate drift.
func FormatBaselineDriftMarkdown(current, baseline Report) string {
	var b strings.Builder
	b.WriteString("### 基线通过率漂移对比\n\n")
	b.WriteString(fmt.Sprintf("- **历史基线**：生成于 `%s`（总通过率 `%.1f%%`，样本数 `%d`）\n",
		baseline.GeneratedAt, baseline.OverallPassRate*100, baseline.TotalSamples))
	overallDelta := (current.OverallPassRate - baseline.OverallPassRate) * 100
	b.WriteString(fmt.Sprintf("- **本次变化**：总通过率 `%.1f%%`（`%+.1f%%`）\n\n",
		current.OverallPassRate*100, overallDelta))

	baseByScenario := make(map[ScenarioID]ScenarioSummary, len(baseline.Scenarios))
	for _, sc := range baseline.Scenarios {
		baseByScenario[sc.Scenario] = sc
	}

	b.WriteString("| 评测场景 | 基线通过率 | 本次通过率 | 漂移变化 | 说明 |\n")
	b.WriteString("| :--- | :---: | :---: | :---: | :--- |\n")
	for _, cur := range current.Scenarios {
		if prev, ok := baseByScenario[cur.Scenario]; ok && prev.Total > 0 {
			delta := (cur.PassRate - prev.PassRate) * 100
			note := "稳定"
			switch {
			case cur.Status == ScenarioStatusSkippedUncovered:
				note = "⚠️ 本次未覆盖"
			case delta <= -5.0:
				note = "🔻 明显退化"
			case delta < -0.05:
				note = "↘️ 轻微下降"
			case delta >= 5.0:
				note = "🔺 显著提升"
			case delta > 0.05:
				note = "↗️ 轻微提升"
			}
			b.WriteString(fmt.Sprintf("| %s (`%s`) | %.1f%% | %.1f%% | %+.1f%% | %s |\n",
				cur.Label, cur.Scenario, prev.PassRate*100, cur.PassRate*100, delta, note))
		} else {
			note := "新增场景"
			if cur.Status == ScenarioStatusSkippedUncovered {
				note = "⚠️ 本次未覆盖"
			}
			b.WriteString(fmt.Sprintf("| %s (`%s`) | - | %.1f%% | - | %s |\n",
				cur.Label, cur.Scenario, cur.PassRate*100, note))
		}
	}
	return b.String()
}
