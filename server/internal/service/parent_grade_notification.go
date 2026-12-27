package service

import (
	"fmt"
	"strings"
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
