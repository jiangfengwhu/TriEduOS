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
	if strings.TrimSpace(report.SamplingTier) != "" {
		b.WriteString(fmt.Sprintf("- **运行模式**：`%s` | **提供方**：`%s` | **抽样档位**：`%s` | **样本集版本**：`%s`\n",
			report.Mode, report.Provider, report.SamplingTier, report.DatasetVersion))
	} else {
		b.WriteString(fmt.Sprintf("- **运行模式**：`%s` | **提供方**：`%s` | **样本集版本**：`%s`\n", report.Mode, report.Provider, report.DatasetVersion))
	}
	if report.TotalDatasetSamples > 0 {
		b.WriteString(fmt.Sprintf("- **抽样覆盖**：`%d/%d`（覆盖率 `%.1f%%`，轮换偏移 `offset=%d`）| **耗时**：`%dms`\n",
			report.TotalSamples, report.TotalDatasetSamples, report.CoverageRate*100, report.SamplingOffset, report.DurationMs))
	}
	b.WriteString(fmt.Sprintf("- **总通过率**：`%d/%d`（`%.1f%%`）| **耗时**：`%dms`\n",
		report.PassedSamples, report.TotalSamples, report.OverallPassRate*100, report.DurationMs))
	if report.TotalSamples > 0 {
		avgTokens := float64(report.Usage.TotalTokens) / float64(report.TotalSamples)
		avgCost := report.Usage.EstimatedCostUSD / float64(report.TotalSamples)
		b.WriteString(fmt.Sprintf("- **累计用量**：`%d` tokens（输入 `%d` / 输出 `%d`，LLM 调用 `%d` 次）| **估算费用**：`$%.6f`（单样本均值：`%.1f` tokens / `$%.6f`）\n",
			report.Usage.TotalTokens, report.Usage.PromptTokens, report.Usage.CompletionTokens, report.Usage.LLMCalls, report.Usage.EstimatedCostUSD, avgTokens, avgCost))
	} else {
		b.WriteString(fmt.Sprintf("- **累计用量**：`%d` tokens（输入 `%d` / 输出 `%d`，LLM 调用 `%d` 次）| **估算费用**：`$%.6f`\n",
			report.Usage.TotalTokens, report.Usage.PromptTokens, report.Usage.CompletionTokens, report.Usage.LLMCalls, report.Usage.EstimatedCostUSD))
	}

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

// CheckBaselineTierCompatibility checks whether two reports belong to the same sampling tier
// so total token/cost deltas are only computed between comparable sampling budgets.
func CheckBaselineTierCompatibility(current, baseline Report) (bool, string) {
	curTier := strings.TrimSpace(current.SamplingTier)
	baseTier := strings.TrimSpace(baseline.SamplingTier)

	if curTier != baseTier {
		curLabel := curTier
		if curLabel == "" {
			curLabel = "未标注"
		}
		baseLabel := baseTier
		if baseLabel == "" {
			baseLabel = "未标注"
		}
		return false, fmt.Sprintf(
			"基线抽样档位（`%s`，样本数 `%d`）与当前运行档位（`%s`，样本数 `%d`）不一致，已自动跳过跨档位总成本与总 Token 差分，仅保留单样本均值对比以防基线污染。",
			baseLabel, baseline.TotalSamples, curLabel, current.TotalSamples,
		)
	}

	if curTier == "" && current.TotalSamples > 0 && baseline.TotalSamples > 0 && current.TotalSamples != baseline.TotalSamples {
		return false, fmt.Sprintf(
			"历史基线未标注抽样档位且样本量不一致（基线 `%d` 条 vs 当前 `%d` 条），已自动跳过跨档位总成本与总 Token 差分，仅保留单样本均值对比。",
			baseline.TotalSamples, current.TotalSamples,
		)
	}

	return true, ""
}

func perSampleUsage(report Report) (avgTokens float64, avgCost float64) {
	if report.TotalSamples <= 0 {
		return 0, 0
	}
	return float64(report.Usage.TotalTokens) / float64(report.TotalSamples),
		report.Usage.EstimatedCostUSD / float64(report.TotalSamples)
}

// FormatBaselineDriftMarkdown renders a Markdown comparison table between the current
// evaluation report and a previous baseline report so CI summaries highlight pass-rate drift
// and usage/cost trends while rejecting cross-tier total cost comparisons.
func FormatBaselineDriftMarkdown(current, baseline Report) string {
	var b strings.Builder
	b.WriteString("### 基线通过率漂移对比\n\n")

	baseTierLabel := strings.TrimSpace(baseline.SamplingTier)
	curTierLabel := strings.TrimSpace(current.SamplingTier)
	if baseTierLabel != "" || curTierLabel != "" {
		if baseTierLabel == "" {
			baseTierLabel = "未标注"
		}
		if curTierLabel == "" {
			curTierLabel = "未标注"
		}
		b.WriteString(fmt.Sprintf("- **历史基线**：生成于 `%s`（档位 `%s`，总通过率 `%.1f%%`，样本数 `%d`）\n",
			baseline.GeneratedAt, baseTierLabel, baseline.OverallPassRate*100, baseline.TotalSamples))
	} else {
		b.WriteString(fmt.Sprintf("- **历史基线**：生成于 `%s`（总通过率 `%.1f%%`，样本数 `%d`）\n",
			baseline.GeneratedAt, baseline.OverallPassRate*100, baseline.TotalSamples))
	}

	baseAvgTokens, baseAvgCost := perSampleUsage(baseline)
	curAvgTokens, curAvgCost := perSampleUsage(current)
	avgTokensDelta := curAvgTokens - baseAvgTokens
	avgCostDelta := curAvgCost - baseAvgCost

	compatible, mismatchWarning := CheckBaselineTierCompatibility(current, baseline)
	if !compatible {
		b.WriteString(fmt.Sprintf("- ⚠️ **跨档位告警**：%s\n", mismatchWarning))
		b.WriteString(fmt.Sprintf("- **单样本平均用量对比**：Token `%.1f` → `%.1f`（`%+.1f` tokens/样本）| 估算费用 `$%.6f` → `$%.6f`（`%+.6f` USD/样本）\n",
			baseAvgTokens, curAvgTokens, avgTokensDelta, baseAvgCost, curAvgCost, avgCostDelta))
		return b.String()
	}

	overallDelta := (current.OverallPassRate - baseline.OverallPassRate) * 100
	tokenDelta := current.Usage.TotalTokens - baseline.Usage.TotalTokens
	costDelta := current.Usage.EstimatedCostUSD - baseline.Usage.EstimatedCostUSD

	b.WriteString(fmt.Sprintf("- **本次变化**：总通过率 `%.1f%%`（`%+.1f%%`）\n",
		current.OverallPassRate*100, overallDelta))
	b.WriteString(fmt.Sprintf("- **同档位总用量对比**：总 Token `%d` → `%d`（`%+d`）| 总估算费用 `$%.6f` → `$%.6f`（`%+.6f` USD）\n",
		baseline.Usage.TotalTokens, current.Usage.TotalTokens, tokenDelta,
		baseline.Usage.EstimatedCostUSD, current.Usage.EstimatedCostUSD, costDelta))
	b.WriteString(fmt.Sprintf("- **单样本平均用量对比**：Token `%.1f` → `%.1f`（`%+.1f` tokens/样本）| 估算费用 `$%.6f` → `$%.6f`（`%+.6f` USD/样本）\n\n",
		baseAvgTokens, curAvgTokens, avgTokensDelta, baseAvgCost, curAvgCost, avgCostDelta))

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
