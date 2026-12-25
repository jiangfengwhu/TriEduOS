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
	if !report.GatePassed {
		statusIcon = "❌ 未通过（门禁阻断）"
	}

	b.WriteString("## K12 AI 教学评测门禁报告\n\n")
	b.WriteString(fmt.Sprintf("- **门禁结果**：%s\n", statusIcon))
	b.WriteString(fmt.Sprintf("- **运行模式**：`%s` | **提供方**：`%s` | **样本集版本**：`%s`\n", report.Mode, report.Provider, report.DatasetVersion))
	b.WriteString(fmt.Sprintf("- **总通过率**：`%d/%d`（`%.1f%%`）| **耗时**：`%dms`\n\n",
		report.PassedSamples, report.TotalSamples, report.OverallPassRate*100, report.DurationMs))

	b.WriteString("| 评测场景 | 通过数/总数 | 通过率 | 阈值 | 批改平均/最大分差 | 状态 |\n")
	b.WriteString("| :--- | :---: | :---: | :---: | :---: | :---: |\n")

	for _, sc := range report.Scenarios {
		diffCol := "-"
		if sc.MeanAbsScoreDiff != nil && sc.MaxAbsScoreDiff != nil {
			diffCol = fmt.Sprintf("%.2f / %.2f", *sc.MeanAbsScoreDiff, *sc.MaxAbsScoreDiff)
		}
		scIcon := "✅ 通过"
		if !sc.GatePassed {
			scIcon = "❌ 失败"
		}
		b.WriteString(fmt.Sprintf("| %s (`%s`) | %d/%d | %.1f%% | %.1f%% | %s | %s |\n",
			sc.Label, sc.Scenario, sc.Passed, sc.Total, sc.PassRate*100, sc.MinPassRate*100, diffCol, scIcon))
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
