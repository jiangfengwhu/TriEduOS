package mail

import (
	"fmt"
	"html"
	netmail "net/mail"
	"net/url"
	"strings"

	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
)

// ParentWeeklySummaryEmailParams holds structured, non-sensitive parameters for
// rendering a parent's weekly child learning summary email (zh-CN or en).
type ParentWeeklySummaryEmailParams struct {
	To                   string
	ParentName           string
	ChildName            string
	SchoolName           string
	WeekStart            string
	WeekEnd              string
	Locale               string
	Summary              string
	Highlights           []string
	AttentionItems       []string
	ParentTips           []string
	AttendanceRate       *int
	CompletedAssignments *int
	TotalAssignments     *int
	ReportURL            string
	IsTest               bool
}

// IsDeliverableParentEmail validates that an email address is syntactically valid
// and safe to pass to an outbound mail gateway.
func IsDeliverableParentEmail(raw string) bool {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" || len(trimmed) > 254 || strings.ContainsAny(trimmed, " \t\r\n") {
		return false
	}
	parsed, err := netmail.ParseAddress(trimmed)
	if err != nil || parsed == nil || parsed.Address != trimmed {
		return false
	}
	parts := strings.Split(trimmed, "@")
	if len(parts) != 2 || parts[0] == "" || parts[1] == "" {
		return false
	}
	domain := parts[1]
	if !strings.Contains(domain, ".") || strings.HasPrefix(domain, ".") || strings.HasSuffix(domain, ".") {
		return false
	}
	return true
}

// BuildParentWeeklyReportURL constructs an in-app SPA deep link to the parent's weekly report view.
// It contains no auth tokens or sensitive PII; opening the link follows standard session authentication.
func BuildParentWeeklyReportURL(baseURL, studentID, reportID string) string {
	trimmedBase := strings.TrimRight(strings.TrimSpace(baseURL), "/")
	if trimmedBase == "" {
		trimmedBase = "https://" + config.DefaultAppDomain
	}
	query := url.Values{}
	if sid := strings.TrimSpace(studentID); sid != "" {
		query.Set("studentId", sid)
	}
	if rid := strings.TrimSpace(reportID); rid != "" {
		query.Set("reportId", rid)
	}
	if encoded := query.Encode(); encoded != "" {
		return trimmedBase + "/#/parent/weekly-report?" + encoded
	}
	return trimmedBase + "/#/parent/weekly-report"
}

func cleanEmailLines(items []string, limit int) []string {
	out := make([]string, 0, min(len(items), limit))
	for _, item := range items {
		trimmed := strings.TrimSpace(item)
		if trimmed == "" {
			continue
		}
		out = append(out, trimmed)
		if limit > 0 && len(out) >= limit {
			break
		}
	}
	return out
}

func formatWeeklyPeriod(weekStart, weekEnd string) string {
	s := strings.TrimSpace(weekStart)
	e := strings.TrimSpace(weekEnd)
	if s != "" && e != "" && s != e {
		return s + " ~ " + e
	}
	if s != "" {
		return s
	}
	return e
}

// BuildParentWeeklySummaryMessage renders a localized (zh-CN or en) weekly learning summary email
// for parents, containing the reporting period, attendance & homework highlights, pending items,
// gentle home tips, and an in-app deep link back to the full weekly report view.
func BuildParentWeeklySummaryMessage(params ParentWeeklySummaryEmailParams) Message {
	isEnglish := strings.EqualFold(strings.TrimSpace(params.Locale), "en")
	parentName := strings.TrimSpace(params.ParentName)
	childName := strings.TrimSpace(params.ChildName)
	schoolName := strings.TrimSpace(params.SchoolName)
	period := formatWeeklyPeriod(params.WeekStart, params.WeekEnd)
	summary := strings.TrimSpace(params.Summary)
	highlights := cleanEmailLines(params.Highlights, 4)
	attention := cleanEmailLines(params.AttentionItems, 4)
	tips := cleanEmailLines(params.ParentTips, 3)
	reportURL := strings.TrimSpace(params.ReportURL)
	if reportURL == "" {
		reportURL = BuildParentWeeklyReportURL("", "", "")
	}

	if isEnglish {
		if childName == "" {
			childName = "Your Child"
		}
		if schoolName == "" {
			schoolName = "TriEduOS"
		}
		greeting := "Hello,"
		if parentName != "" {
			greeting = fmt.Sprintf("Hello %s,", parentName)
		}
		subjectPrefix := ""
		if params.IsTest {
			subjectPrefix = "[Test Preview] "
		}
		subject := fmt.Sprintf("%s%s Weekly Learning Summary (%s)", subjectPrefix, childName, period)
		if period == "" {
			subject = fmt.Sprintf("%s%s Weekly Learning Summary", subjectPrefix, childName)
		}

		metricParts := make([]string, 0, 2)
		if params.AttendanceRate != nil {
			metricParts = append(metricParts, fmt.Sprintf("Attendance: %d%%", *params.AttendanceRate))
		}
		if params.CompletedAssignments != nil && params.TotalAssignments != nil && *params.TotalAssignments > 0 {
			metricParts = append(metricParts, fmt.Sprintf("Assignments completed: %d/%d", *params.CompletedAssignments, *params.TotalAssignments))
		}

		var text strings.Builder
		fmt.Fprintf(&text, "%s\n\n", greeting)
		if period != "" {
			fmt.Fprintf(&text, "Here is %s's weekly learning summary from %s for %s.\n\n", childName, schoolName, period)
		} else {
			fmt.Fprintf(&text, "Here is %s's weekly learning summary from %s.\n\n", childName, schoolName)
		}
		if len(metricParts) > 0 {
			fmt.Fprintf(&text, "Weekly Snapshot: %s\n\n", strings.Join(metricParts, " | "))
		}
		if summary != "" {
			fmt.Fprintf(&text, "Overview:\n%s\n\n", summary)
		}
		if len(highlights) > 0 {
			text.WriteString("Attendance & Homework Highlights:\n")
			for _, item := range highlights {
				fmt.Fprintf(&text, "- %s\n", item)
			}
			text.WriteString("\n")
		}
		if len(attention) > 0 {
			text.WriteString("Items to Watch:\n")
			for _, item := range attention {
				fmt.Fprintf(&text, "- %s\n", item)
			}
			text.WriteString("\n")
		}
		if len(tips) > 0 {
			text.WriteString("Gentle Home Support Tips:\n")
			for _, item := range tips {
				fmt.Fprintf(&text, "- %s\n", item)
			}
			text.WriteString("\n")
		}
		fmt.Fprintf(&text, "Open the full weekly report in TriEduOS (sign-in required):\n%s\n\n", reportURL)
		text.WriteString("You can adjust or turn off weekly email summaries anytime inside TriEduOS Parent Workbench > AI Automation & Command Center.\n")

		var htmlBuf strings.Builder
		htmlBuf.WriteString(`<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; color: #1c1917; background: #faf8f5; padding: 24px 16px;">`)
		htmlBuf.WriteString(`<div style="max-width: 580px; margin: 0 auto; background: #ffffff; border: 1px solid #e7e5e4; border-radius: 10px; padding: 24px; line-height: 1.65;">`)
		fmt.Fprintf(&htmlBuf, `<p style="margin: 0 0 6px; font-size: 12px; color: #78716c;">%s · Weekly Guardian Summary</p>`, html.EscapeString(schoolName))
		fmt.Fprintf(&htmlBuf, `<h2 style="margin: 0 0 8px; font-size: 20px; color: #1c1917;">%s's Weekly Learning Summary</h2>`, html.EscapeString(childName))
		if period != "" {
			fmt.Fprintf(&htmlBuf, `<p style="margin: 0 0 16px; font-size: 13px; color: #57534e;">Reporting Period: <strong>%s</strong></p>`, html.EscapeString(period))
		}
		fmt.Fprintf(&htmlBuf, `<p style="margin: 0 0 14px; font-size: 14px;">%s</p>`, html.EscapeString(greeting))
		if len(metricParts) > 0 {
			fmt.Fprintf(&htmlBuf, `<div style="margin: 0 0 16px; padding: 12px 14px; background: #f5f5f4; border-radius: 8px; font-size: 13px; color: #292524;"><strong>Weekly Snapshot:</strong> %s</div>`, html.EscapeString(strings.Join(metricParts, " · ")))
		}
		if summary != "" {
			fmt.Fprintf(&htmlBuf, `<p style="margin: 0 0 16px; font-size: 14px; color: #292524;">%s</p>`, html.EscapeString(summary))
		}
		if len(highlights) > 0 {
			htmlBuf.WriteString(`<h3 style="margin: 16px 0 8px; font-size: 15px; color: #166534;">Attendance &amp; Homework Highlights</h3><ul style="margin: 0 0 14px; padding-left: 20px; font-size: 14px; color: #292524;">`)
			for _, item := range highlights {
				fmt.Fprintf(&htmlBuf, `<li style="margin-bottom: 6px;">%s</li>`, html.EscapeString(item))
			}
			htmlBuf.WriteString(`</ul>`)
		}
		if len(attention) > 0 {
			htmlBuf.WriteString(`<h3 style="margin: 16px 0 8px; font-size: 15px; color: #9a3412;">Items to Watch</h3><ul style="margin: 0 0 14px; padding-left: 20px; font-size: 14px; color: #292524;">`)
			for _, item := range attention {
				fmt.Fprintf(&htmlBuf, `<li style="margin-bottom: 6px;">%s</li>`, html.EscapeString(item))
			}
			htmlBuf.WriteString(`</ul>`)
		}
		if len(tips) > 0 {
			htmlBuf.WriteString(`<h3 style="margin: 16px 0 8px; font-size: 15px; color: #1e40af;">Gentle Home Support Tips</h3><ul style="margin: 0 0 14px; padding-left: 20px; font-size: 14px; color: #292524;">`)
			for _, item := range tips {
				fmt.Fprintf(&htmlBuf, `<li style="margin-bottom: 6px;">%s</li>`, html.EscapeString(item))
			}
			htmlBuf.WriteString(`</ul>`)
		}
		fmt.Fprintf(&htmlBuf, `<p style="margin: 22px 0 12px;"><a href="%s" style="display: inline-block; background: #2d5a27; color: #ffffff; text-decoration: none; padding: 10px 18px; border-radius: 8px; font-size: 14px; font-weight: 600;">View Full Weekly Report</a></p>`, html.EscapeString(reportURL))
		fmt.Fprintf(&htmlBuf, `<p style="margin: 0 0 18px; font-size: 12px; color: #57534e; word-break: break-all;">In-app link (standard sign-in required): <a href="%s" style="color: #2d5a27;">%s</a></p>`, html.EscapeString(reportURL), html.EscapeString(reportURL))
		htmlBuf.WriteString(`<p style="margin: 16px 0 0; padding-top: 14px; border-top: 1px solid #e7e5e4; font-size: 12px; color: #78716c;">To adjust or unsubscribe from weekly email summaries, sign in to TriEduOS and visit Parent Workbench &gt; AI Automation &amp; Command Center.</p>`)
		htmlBuf.WriteString(`</div></div>`)

		return Message{
			To:       strings.TrimSpace(params.To),
			Subject:  subject,
			TextBody: text.String(),
			HTMLBody: htmlBuf.String(),
		}
	}

	// Default: Simplified Chinese (zh-CN)
	if childName == "" {
		childName = "孩子"
	}
	if schoolName == "" {
		schoolName = "TriEduOS 家校协同"
	}
	greeting := "家长，您好："
	if parentName != "" {
		greeting = fmt.Sprintf("%s，您好：", parentName)
	}
	subjectPrefix := ""
	if params.IsTest {
		subjectPrefix = "【测试预览】"
	}
	subject := fmt.Sprintf("%s%s 本周学情摘要（%s）", subjectPrefix, childName, period)
	if period == "" {
		subject = fmt.Sprintf("%s%s 本周学情摘要", subjectPrefix, childName)
	}

	metricParts := make([]string, 0, 2)
	if params.AttendanceRate != nil {
		metricParts = append(metricParts, fmt.Sprintf("出勤率 %d%%", *params.AttendanceRate))
	}
	if params.CompletedAssignments != nil && params.TotalAssignments != nil && *params.TotalAssignments > 0 {
		metricParts = append(metricParts, fmt.Sprintf("作业完成 %d/%d 项", *params.CompletedAssignments, *params.TotalAssignments))
	}

	var text strings.Builder
	fmt.Fprintf(&text, "%s\n\n", greeting)
	if period != "" {
		fmt.Fprintf(&text, "为您送上 %s（%s）在 %s 的本周学习摘要：\n\n", childName, schoolName, period)
	} else {
		fmt.Fprintf(&text, "为您送上 %s（%s）的本周学习摘要：\n\n", childName, schoolName)
	}
	if len(metricParts) > 0 {
		fmt.Fprintf(&text, "本周概览：%s\n\n", strings.Join(metricParts, " ｜ "))
	}
	if summary != "" {
		fmt.Fprintf(&text, "整体表现：\n%s\n\n", summary)
	}
	if len(highlights) > 0 {
		text.WriteString("出勤与作业亮点：\n")
		for _, item := range highlights {
			fmt.Fprintf(&text, "- %s\n", item)
		}
		text.WriteString("\n")
	}
	if len(attention) > 0 {
		text.WriteString("待关注任务与薄弱提示：\n")
		for _, item := range attention {
			fmt.Fprintf(&text, "- %s\n", item)
		}
		text.WriteString("\n")
	}
	if len(tips) > 0 {
		text.WriteString("家庭轻量化陪伴建议：\n")
		for _, item := range tips {
			fmt.Fprintf(&text, "- %s\n", item)
		}
		text.WriteString("\n")
	}
	fmt.Fprintf(&text, "前往应用内查看完整周报（需按常规方式登录验证）：\n%s\n\n", reportURL)
	text.WriteString("如需调整或关闭每周邮件摘要，请登录 TriEduOS 家长工作台 >「AI 自动化与指令中心」进行设置。\n")

	var htmlBuf strings.Builder
	htmlBuf.WriteString(`<div style="font-family: -apple-system, BlinkMacSystemFont, 'PingFang SC', 'Microsoft YaHei', sans-serif; color: #1c1917; background: #faf8f5; padding: 24px 16px;">`)
	htmlBuf.WriteString(`<div style="max-width: 580px; margin: 0 auto; background: #ffffff; border: 1px solid #e7e5e4; border-radius: 10px; padding: 24px; line-height: 1.7;">`)
	fmt.Fprintf(&htmlBuf, `<p style="margin: 0 0 6px; font-size: 12px; color: #78716c;">%s · 家长每周学情摘要</p>`, html.EscapeString(schoolName))
	fmt.Fprintf(&htmlBuf, `<h2 style="margin: 0 0 8px; font-size: 20px; color: #1c1917;">%s 本周成长摘要</h2>`, html.EscapeString(childName))
	if period != "" {
		fmt.Fprintf(&htmlBuf, `<p style="margin: 0 0 16px; font-size: 13px; color: #57534e;">统计周期：<strong>%s</strong></p>`, html.EscapeString(period))
	}
	fmt.Fprintf(&htmlBuf, `<p style="margin: 0 0 14px; font-size: 14px;">%s</p>`, html.EscapeString(greeting))
	if len(metricParts) > 0 {
		fmt.Fprintf(&htmlBuf, `<div style="margin: 0 0 16px; padding: 12px 14px; background: #f5f5f4; border-radius: 8px; font-size: 13px; color: #292524;"><strong>本周关键数据：</strong>%s</div>`, html.EscapeString(strings.Join(metricParts, " · ")))
	}
	if summary != "" {
		fmt.Fprintf(&htmlBuf, `<p style="margin: 0 0 16px; font-size: 14px; color: #292524;">%s</p>`, html.EscapeString(summary))
	}
	if len(highlights) > 0 {
		htmlBuf.WriteString(`<h3 style="margin: 16px 0 8px; font-size: 15px; color: #166534;">出勤与作业亮点</h3><ul style="margin: 0 0 14px; padding-left: 20px; font-size: 14px; color: #292524;">`)
		for _, item := range highlights {
			fmt.Fprintf(&htmlBuf, `<li style="margin-bottom: 6px;">%s</li>`, html.EscapeString(item))
		}
		htmlBuf.WriteString(`</ul>`)
	}
	if len(attention) > 0 {
		htmlBuf.WriteString(`<h3 style="margin: 16px 0 8px; font-size: 15px; color: #9a3412;">待关注任务与提示</h3><ul style="margin: 0 0 14px; padding-left: 20px; font-size: 14px; color: #292524;">`)
		for _, item := range attention {
			fmt.Fprintf(&htmlBuf, `<li style="margin-bottom: 6px;">%s</li>`, html.EscapeString(item))
		}
		htmlBuf.WriteString(`</ul>`)
	}
	if len(tips) > 0 {
		htmlBuf.WriteString(`<h3 style="margin: 16px 0 8px; font-size: 15px; color: #1e40af;">家庭陪伴建议</h3><ul style="margin: 0 0 14px; padding-left: 20px; font-size: 14px; color: #292524;">`)
		for _, item := range tips {
			fmt.Fprintf(&htmlBuf, `<li style="margin-bottom: 6px;">%s</li>`, html.EscapeString(item))
		}
		htmlBuf.WriteString(`</ul>`)
	}
	fmt.Fprintf(&htmlBuf, `<p style="margin: 22px 0 12px;"><a href="%s" style="display: inline-block; background: #2d5a27; color: #ffffff; text-decoration: none; padding: 10px 18px; border-radius: 8px; font-size: 14px; font-weight: 600;">返回应用内查看完整周报</a></p>`, html.EscapeString(reportURL))
	fmt.Fprintf(&htmlBuf, `<p style="margin: 0 0 18px; font-size: 12px; color: #57534e; word-break: break-all;">应用内链接（遵循标准登录态校验）：<a href="%s" style="color: #2d5a27;">%s</a></p>`, html.EscapeString(reportURL), html.EscapeString(reportURL))
	htmlBuf.WriteString(`<p style="margin: 16px 0 0; padding-top: 14px; border-top: 1px solid #e7e5e4; font-size: 12px; color: #78716c;">如需修改订阅状态或暂停推送，请登录 TriEduOS 家长工作台 &gt;「AI 自动化与指令中心」随时调整。</p>`)
	htmlBuf.WriteString(`</div></div>`)

	return Message{
		To:       strings.TrimSpace(params.To),
		Subject:  subject,
		TextBody: text.String(),
		HTMLBody: htmlBuf.String(),
	}
}
