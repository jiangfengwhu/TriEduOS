package service

import (
	"fmt"
	"strings"
	"time"
)

// ParentGradeNotificationInput 家长低焦虑成绩通知构建器的统一输入。
type ParentGradeNotificationInput struct {
	EventKind       string
	TitleZh         string
	TitleEn         string
	Score           float64
	MaxScore        int
	Feedback        string
	KnowledgePoints []string
	Subject         string
}

// ParentGradeNotificationCopy 面向家长端的双语低焦虑成长伴学通知文案。
type ParentGradeNotificationCopy struct {
	TitleZh string
	TitleEn string
	BodyZh  string
	BodyEn  string
}

// BuildParentLowAnxietyGradeNotification 将原始成绩、教师评语与薄弱知识点翻译为
// 「亮点肯定 + 薄弱概念 + 1 条可执行家庭微建议」的温和双语文案，
// 标题不暴露裸分与低分预警前缀，不阻塞批改与放分主事务。
func BuildParentLowAnxietyGradeNotification(in ParentGradeNotificationInput) ParentGradeNotificationCopy {
	titleZh := strings.TrimSpace(in.TitleZh)
	if titleZh == "" {
		titleZh = "本次练习"
	}
	titleEn := strings.TrimSpace(in.TitleEn)
	if titleEn == "" {
		titleEn = titleZh
	}
	subject := strings.TrimSpace(in.Subject)
	feedback := sanitizeParentGradeFeedback(in.Feedback, 120)
	kps := normalizeParentKnowledgePoints(in.KnowledgePoints, 2)

	hasScoreBand := in.MaxScore > 0
	var pct float64
	if hasScoreBand {
		pct = (in.Score / float64(in.MaxScore)) * 100.0
	}

	var (
		outTitleZh   string
		outTitleEn   string
		highlightZh  string
		highlightEn  string
		conceptZh    string
		conceptEn    string
		microTipZh   string
		microTipEn   string
	)

	switch {
	case !hasScoreBand:
		outTitleZh = fmt.Sprintf("孩子学习进展：%s 已完成反馈", titleZh)
		outTitleEn = fmt.Sprintf("Learning Progress: %s — Feedback Ready", titleEn)
		highlightZh = fmt.Sprintf("亮点肯定：孩子按时完成了「%s」，老师已给出学习反馈。", titleZh)
		highlightEn = fmt.Sprintf("Highlight: Your child completed \"%s\" and received teacher feedback.", titleEn)
	case pct >= 85:
		outTitleZh = fmt.Sprintf("孩子学习进展：%s 表现亮眼", titleZh)
		outTitleEn = fmt.Sprintf("Learning Progress: %s — Great Effort", titleEn)
		highlightZh = fmt.Sprintf("亮点肯定：孩子在「%s」中掌握扎实，学习状态非常投入。", titleZh)
		highlightEn = fmt.Sprintf("Highlight: Your child showed solid understanding and steady focus on \"%s\".", titleEn)
	case pct >= 65:
		outTitleZh = fmt.Sprintf("孩子学习进展：%s 稳步推进", titleZh)
		outTitleEn = fmt.Sprintf("Learning Progress: %s — Steady Progress", titleEn)
		highlightZh = fmt.Sprintf("亮点肯定：孩子认真完成了「%s」，整体思路清晰，正在稳步积累。", titleZh)
		highlightEn = fmt.Sprintf("Highlight: Your child completed \"%s\" thoughtfully and is making steady progress.", titleEn)
	default:
		outTitleZh = fmt.Sprintf("孩子成长陪伴提醒：%s 发现可巩固方向", titleZh)
		outTitleEn = fmt.Sprintf("Growth Companion Note: %s — Focus Area Spotted", titleEn)
		highlightZh = fmt.Sprintf("亮点肯定：孩子认真完成了「%s」并留下了宝贵的练习足迹，每一次订正都是成长的起点。", titleZh)
		highlightEn = fmt.Sprintf("Highlight: Your child finished \"%s\" and built a helpful practice record—every review is a step forward.", titleEn)
	}

	if len(kps) > 0 {
		conceptZh = fmt.Sprintf("关注知识点：%s。", strings.Join(kps, "、"))
		conceptEn = fmt.Sprintf("Focus concept: %s.", strings.Join(kps, ", "))
		if hasScoreBand && pct >= 85 {
			microTipZh = fmt.Sprintf("家庭微建议：今晚花 5 分钟请孩子当“小老师”，用自己的话讲讲「%s」里最有把握的一道题，并及时给予肯定。", kps[0])
			microTipEn = fmt.Sprintf("Home micro-tip: Spend 5 minutes tonight letting your child teach you one question they enjoyed on \"%s\" and celebrate their clarity.", kps[0])
		} else {
			microTipZh = fmt.Sprintf("家庭微建议：今晚花 5 分钟陪孩子一起看 1 道与「%s」相关的错题，先肯定做对的步骤，再鼓励孩子口述一遍新思路。", kps[0])
			microTipEn = fmt.Sprintf("Home micro-tip: Spend 5 minutes tonight reviewing 1 question on \"%s\" together—praise what they got right first, then let them explain the revised step.", kps[0])
		}
	} else {
		if subject != "" {
			conceptZh = fmt.Sprintf("关注方向：%s「%s」中的核心概念与关键步骤。", subject, titleZh)
			conceptEn = fmt.Sprintf("Focus area: key concepts and steps in %s (%s).", subject, titleEn)
		} else {
			conceptZh = fmt.Sprintf("关注方向：「%s」中的核心思路与易错步骤回顾。", titleZh)
			conceptEn = fmt.Sprintf("Focus area: reviewing key steps in \"%s\".", titleEn)
		}
		if hasScoreBand && pct >= 85 {
			microTipZh = "家庭微建议：今晚花 5 分钟听孩子分享本次练习中最有成就感的一道题，肯定孩子的专注与方法。"
			microTipEn = "Home micro-tip: Spend 5 minutes tonight asking your child to share the question they felt proudest of and acknowledge their effort."
		} else {
			microTipZh = "家庭微建议：今晚花 5 分钟陪孩子挑选 1 道最想弄懂的题目轻松复盘，不催促、不比较，一起把卡点讲顺即可。"
			microTipEn = "Home micro-tip: Spend 5 minutes tonight calmly reviewing 1 tricky question together—no rushing or comparing, just talk through the key step."
		}
	}

	partsZh := []string{highlightZh, conceptZh}
	partsEn := []string{highlightEn, conceptEn}
	if feedback != "" {
		partsZh = append(partsZh, fmt.Sprintf("老师寄语：%s。", feedback))
		partsEn = append(partsEn, fmt.Sprintf("Teacher note: %s.", feedback))
	}
	partsZh = append(partsZh, microTipZh)
	partsEn = append(partsEn, microTipEn)

	return ParentGradeNotificationCopy{
		TitleZh: outTitleZh,
		TitleEn: outTitleEn,
		BodyZh:  strings.Join(partsZh, " "),
		BodyEn:  strings.Join(partsEn, " "),
	}
}

func normalizeParentKnowledgePoints(raw []string, limit int) []string {
	if len(raw) == 0 || limit <= 0 {
		return nil
	}
	out := make([]string, 0, min(len(raw), limit))
	seen := make(map[string]struct{}, len(raw))
	for _, item := range raw {
		trimmed := strings.TrimSpace(item)
		if trimmed == "" {
			continue
		}
		if _, dup := seen[trimmed]; dup {
			continue
		}
		seen[trimmed] = struct{}{}
		out = append(out, trimmed)
		if len(out) >= limit {
			break
		}
	}
	return out
}

func sanitizeParentGradeFeedback(raw string, maxRunes int) string {
	cleaned := strings.Join(strings.Fields(strings.TrimSpace(raw)), " ")
	cleaned = strings.TrimRight(cleaned, "。.")
	if cleaned == "" {
		return ""
	}
	runes := []rune(cleaned)
	if maxRunes > 0 && len(runes) > maxRunes {
		return string(runes[:maxRunes]) + "…"
	}
	return cleaned
}

// ParentExtensionNotificationInput 家长低焦虑作业延期同步通知构建器输入。
type ParentExtensionNotificationInput struct {
	TitleZh          string
	TitleEn          string
	ExtendedDueAt    time.Time
	WaiveLatePenalty bool
	Reason           string
}

// BuildParentLowAnxietyExtensionNotification 构造面向家长端的温和、低焦虑双语作业延期通知，
// 明确告知新截止时间、免扣分状态与延期原因，不带责备或警报口吻。
func BuildParentLowAnxietyExtensionNotification(in ParentExtensionNotificationInput) ParentGradeNotificationCopy {
	titleZh := strings.TrimSpace(in.TitleZh)
	if titleZh == "" {
		titleZh = "本次作业"
	}
	titleEn := strings.TrimSpace(in.TitleEn)
	if titleEn == "" {
		titleEn = titleZh
	}
	reason := sanitizeParentGradeFeedback(in.Reason, 120)
	dueLabelZh := in.ExtendedDueAt.In(time.FixedZone("CST", 8*3600)).Format("01-02 15:04")
	dueLabelEn := in.ExtendedDueAt.UTC().Format("2006-01-02 15:04 UTC")

	penaltyZh := "按新截止时间完成即可，请协助孩子合理安排学习节奏。"
	penaltyEn := "Please help your child plan calmly to submit by the updated deadline."
	if in.WaiveLatePenalty {
		penaltyZh = "本次延期已免除迟交扣分，孩子可以按节奏从容完成。"
		penaltyEn = "Late penalty is waived for this extension so your child can finish comfortably."
	}

	partsZh := []string{
		fmt.Sprintf("老师已为孩子延长作业《%s》的个人截止时间至 %s。", titleZh, dueLabelZh),
		penaltyZh,
	}
	partsEn := []string{
		fmt.Sprintf("The teacher has extended your child's personal deadline for \"%s\" to %s.", titleEn, dueLabelEn),
		penaltyEn,
	}
	if reason != "" {
		partsZh = append(partsZh, fmt.Sprintf("延期说明：%s。", reason))
		partsEn = append(partsEn, fmt.Sprintf("Note: %s.", reason))
	}
	partsZh = append(partsZh, "无需担心逾期提醒，在家温和陪伴孩子按新时间提交即可。")
	partsEn = append(partsEn, "No need to worry about overdue alerts—thank you for supporting your child at home.")

	return ParentGradeNotificationCopy{
		TitleZh: fmt.Sprintf("家校同步：作业《%s》已安排个人延期", titleZh),
		TitleEn: fmt.Sprintf("Home-School Update: Extended Deadline for \"%s\"", titleEn),
		BodyZh:  strings.Join(partsZh, " "),
		BodyEn:  strings.Join(partsEn, " "),
	}
}
