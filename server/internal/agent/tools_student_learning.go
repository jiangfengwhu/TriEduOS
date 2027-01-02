package agent

import (
	"context"
	"fmt"
	"net/http"
	"strings"

	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
	"github.com/jiangfengwhu/TriEduOS/server/internal/textutil"
)

var fsrsRatingLabels = map[int]string{
	1: "重来 (Again)",
	2: "困难 (Hard)",
	3: "良好 (Good)",
	4: "简单 (Easy)",
}

func StudentLearningTools() []*ToolDefinition {
	return []*ToolDefinition{
		getStudentLearningHubTool(),
		listDueMistakesTool(),
		getMistakeDetailTool(),
		scheduleMistakeReviewTool(),
		startOrResumeSocraticTutorTool(),
		generateWeakPointPracticeTool(),
		addStudentMistakeTool(),
	}
}

func getStudentLearningHubTool() *ToolDefinition {
	return &ToolDefinition{
		Name:         "get_student_learning_hub",
		Description:  "获取学生本人的学习中心聚合概览，包括已加入班级、待完成作业、课表与可选的学科学习进度。",
		Category:     CategoryStudentLearning,
		AllowedRoles: []string{"student"},
		RiskLevel:    RiskRead,
		InputSchema: JSONSchema{
			Type:                 "object",
			AdditionalProperties: new(false),
			Properties: map[string]*JSONSchema{
				"includeProgress": {Type: "boolean", Description: "是否同时聚合详细学习进度指标，默认 true"},
			},
		},
		Execute: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) (ToolHandlerResult, error) {
			includeProgress := boolArg(args, "includeProgress", true)
			hub, err := execCtx.Services.AssignmentSvc.GetStudentHub(ctx, execCtx.User)
			if err != nil {
				return ToolHandlerResult{}, err
			}
			var progress map[string]any
			if includeProgress {
				progress, _ = execCtx.Services.AssignmentSvc.GetStudentProgress(ctx, execCtx.User)
			}

			rawAsgs, _ := toAnySlice(hub["assignments"])
			var pendingAsgs []map[string]any
			var mapped []ResultCardItem
			for _, ra := range rawAsgs {
				m, ok := ra.(map[string]any)
				if !ok {
					continue
				}
				subStatus := mapStr(m, "submissionStatus")
				if subStatus == "pending" || subStatus == "returned" {
					pendingAsgs = append(pendingAsgs, m)
					effDue := fallbackText(mapStr(m, "effectiveDueAt"), mapStr(m, "dueAt"))
					isExt, _ := m["isExtended"].(bool)
					subText := fmt.Sprintf("截止 %s · 状态 %s", effDue, subStatus)
					if isExt {
						subText = fmt.Sprintf("已延期至 %s · 状态 %s", effDue, subStatus)
					}
					mapped = append(mapped, ResultCardItem{
						ID:       mapStr(m, "id"),
						Title:    mapStr(m, "titleZh"),
						Subtitle: subText,
						Badge:    mapStr(m, "assignmentType"),
						Meta: map[string]any{
							"classId":        m["classId"],
							"maxScore":       m["maxScore"],
							"effectiveDueAt": effDue,
							"isExtended":     isExt,
						},
					})
				}
			}

			enrolled, _ := toAnySlice(hub["enrolledClasses"])
			timetable, _ := toAnySlice(hub["timetable"])
			mistakesSummary, _ := hub["mistakesSummary"].(map[string]any)
			mistakesTotal := mapInt(mistakesSummary, "total")

			items, total, truncated := TruncateItems(mapped, execCtx.MaxListItems)
			tCopy := total
			tone := "success"
			if len(pendingAsgs) > 0 {
				tone = "warning"
			}
			metrics := []ResultCardMetric{
				{Label: "已加入班级", Value: len(enrolled)},
				{Label: "待完成作业", Value: len(pendingAsgs), Tone: tone},
				{Label: "课表节数", Value: len(timetable)},
				{Label: "错题总数", Value: mistakesTotal},
			}
			var progressOverview any
			if progress != nil {
				if ov, ok := progress["overview"].(map[string]any); ok {
					progressOverview = ov
					avg := any("-")
					if ov["averageScorePercent"] != nil {
						avg = ov["averageScorePercent"]
					}
					metrics = append(metrics, ResultCardMetric{Label: "平均分", Value: avg})
				}
			}

			citations := make([]CitationItem, 0, min(len(pendingAsgs), 5))
			for _, a := range pendingAsgs {
				if len(citations) >= 5 {
					break
				}
				asgID := mapStr(a, "id")
				if asgID == "" {
					continue
				}
				effDue := fallbackText(mapStr(a, "effectiveDueAt"), mapStr(a, "dueAt"))
				sublabel := fmt.Sprintf("截止 %s", effDue)
				if isExt, _ := a["isExtended"].(bool); isExt {
					sublabel = fmt.Sprintf("已延期至 %s", effDue)
				}
				citations = append(citations, CitationItem{
					EntityType:   "assignment",
					EntityID:     asgID,
					Label:        fallbackText(mapStr(a, "titleZh"), asgID),
					Sublabel:     sublabel,
					Snippet:      fmt.Sprintf("状态：%s", mapStr(a, "submissionStatus")),
					TargetTab:    resolveCitationTargetTab(execCtx.User.Role, "assignment"),
					ClassID:      mapStr(a, "classId"),
					AssignmentID: asgID,
					ToolName:     "get_student_learning_hub",
				})
			}

			var progressOverviewMap map[string]any
			if ov, ok := progressOverview.(map[string]any); ok {
				progressOverviewMap = ov
			}
			uiArt := BuildStudentLearningHubPayload(execCtx.User.DisplayName, enrolled, pendingAsgs, timetable, mistakesSummary, progressOverviewMap)
			return ToolHandlerResult{
				SchemaVersion: uiArt.SchemaVersion,
				CardType:      "learning_hub",
				UIComponent:   uiArt.UIComponent,
				UIPayload:     uiArt.UIPayload,
				Title:         fmt.Sprintf("%s 的今日学习概览", execCtx.User.DisplayName),
				Summary:       fmt.Sprintf("已加入 %d 个班级，待完成作业 %d 项，课表共 %d 节，错题本共 %d 道。", len(enrolled), len(pendingAsgs), len(timetable), mistakesTotal),
				Metrics:       metrics,
				Items:         items,
				Actions:       uiArt.Actions,
				FollowUpChips: uiArt.FollowUpChips,
				TotalCount:    &tCopy,
				Truncated:     truncated,
				Data: map[string]any{
					"classes":            enrolled,
					"pendingAssignments": pendingAsgs,
					"timetableCount":     len(timetable),
					"mistakesSummary":    mistakesSummary,
					"progressOverview":   progressOverview,
				},
				Citations: citations,
			}, nil
		},
	}
}

func listDueMistakesTool() *ToolDefinition {
	return &ToolDefinition{
		Name:         "list_due_mistakes",
		Description:  "查询学生本人当前 FSRS 到期需要复习的错题列表，可按学科筛选。",
		Category:     CategoryStudentLearning,
		AllowedRoles: []string{"student"},
		RiskLevel:    RiskRead,
		InputSchema: JSONSchema{
			Type:                 "object",
			AdditionalProperties: new(false),
			Properties: map[string]*JSONSchema{
				"subject": {Type: "string", MinLength: new(1), MaxLength: new(60), Description: "按学科关键词筛选"},
				"limit":   {Type: "integer", Minimum: new(1.0), Maximum: new(50.0), Description: "返回条数上限（默认最多 20 条）"},
			},
		},
		Execute: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) (ToolHandlerResult, error) {
			limit := min(intArg(args, "limit", execCtx.MaxListItems), execCtx.MaxListItems)
			due, err := execCtx.Services.MistakeSvc.GetDueMistakes(ctx, execCtx.User, 50)
			if err != nil {
				return ToolHandlerResult{}, err
			}

			rawItems, _ := toAnySlice(due["items"])
			totalBookCount := mapInt(due, "totalCount")
			subjFilter := strings.ToLower(strArg(args, "subject"))

			var filtered []map[string]any
			var mapped []ResultCardItem
			for _, ri := range rawItems {
				m, ok := ri.(map[string]any)
				if !ok {
					continue
				}
				subj := mapStr(m, "subject")
				if subjFilter != "" && !strings.Contains(strings.ToLower(subj), subjFilter) {
					continue
				}
				filtered = append(filtered, m)
				kp := mapStr(m, "knowledgePoint")
				qText := mapStr(m, "questionText")
				titleSuffix := kp
				if titleSuffix == "" {
					titleSuffix = textutil.TruncateRunes(qText, 40)
				}
				fsrsMap, _ := m["fsrs"].(map[string]any)
				dueAt := m["dueAt"]
				reps := 0
				if fsrsMap != nil {
					if fsrsMap["dueAt"] != nil {
						dueAt = fsrsMap["dueAt"]
					}
					reps = mapInt(fsrsMap, "reps")
				}
				mapped = append(mapped, ResultCardItem{
					ID:       mapStr(m, "id"),
					Title:    fmt.Sprintf("[%s] %s", subj, titleSuffix),
					Subtitle: textutil.TruncateRunes(qText, 100),
					Badge:    mapStr(m, "masteryStatus"),
					Meta:     map[string]any{"subject": subj, "dueAt": dueAt, "reps": reps},
				})
			}

			items, total, truncated := TruncateItems(mapped, limit)
			tCopy := total
			tone := "success"
			if total > 0 {
				tone = "warning"
			}
			uiArt := BuildPracticeAndMistakePayload("mistake_review", strArg(args, "subject"), "", "", nil, filtered)
			citations := make([]CitationItem, 0, min(len(filtered), 6))
			for _, m := range filtered {
				if len(citations) >= 6 {
					break
				}
				mid := mapStr(m, "id")
				if mid == "" {
					continue
				}
				subj := mapStr(m, "subject")
				kp := mapStr(m, "knowledgePoint")
				qText := mapStr(m, "questionText")
				lbl := kp
				if lbl == "" {
					lbl = textutil.TruncateRunes(qText, 30)
				}
				citations = append(citations, CitationItem{
					EntityType: "mistake",
					EntityID:   mid,
					Label:      fallbackText(lbl, mid),
					Sublabel:   subj,
					Snippet:    textutil.TruncateRunes(qText, 120),
					TargetTab:  resolveCitationTargetTab(execCtx.User.Role, "mistake"),
					StudentID:  execCtx.User.ID,
					ToolName:   "list_due_mistakes",
				})
			}
			return ToolHandlerResult{
				CardType:    "mistake_review",
				UIComponent: uiArt.UIComponent,
				UIPayload:   uiArt.UIPayload,
				Title:       "到期错题复习清单",
				Summary:     fmt.Sprintf("当前共有 %d 道到期错题待复习（错题本总计 %d 道）。", total, totalBookCount),
				Metrics: []ResultCardMetric{
					{Label: "到期错题", Value: total, Tone: tone},
					{Label: "错题本总数", Value: totalBookCount},
				},
				Items:         items,
				Actions:       uiArt.Actions,
				FollowUpChips: uiArt.FollowUpChips,
				TotalCount:    &tCopy,
				Truncated:     truncated,
				Data: map[string]any{
					"dueCount":   total,
					"totalCount": totalBookCount,
					"items":      filtered,
				},
				Citations: citations,
			}, nil
		},
	}
}

func scheduleMistakeReviewTool() *ToolDefinition {
	return &ToolDefinition{
		Name:         "schedule_mistake_review",
		Description:  "根据 FSRS 间隔重复算法提交学生本人错题的复习评分（1=重来, 2=困难, 3=良好, 4=简单），计算下次复习时间。",
		Category:     CategoryStudentLearning,
		AllowedRoles: []string{"student"},
		RiskLevel:    RiskWrite,
		InputSchema: JSONSchema{
			Type:                 "object",
			AdditionalProperties: new(false),
			Required:             []string{"mistakeId", "rating"},
			Properties: map[string]*JSONSchema{
				"mistakeId": {Type: "string", MinLength: new(1), MaxLength: new(64), Description: "错题 ID"},
				"rating":    {Type: "integer", Enum: []any{1, 2, 3, 4}, Description: "FSRS 复习评分：1=重来，2=困难，3=良好，4=简单"},
				"elapsedMs": {Type: "integer", Minimum: new(0.0), Maximum: new(3600000.0), Description: "可选，本次复习耗时（毫秒）"},
			},
		},
		BuildConfirmationPreview: func(_ context.Context, args map[string]any, _ *ToolExecutionContext) (ConfirmationPreview, error) {
			mid := strArg(args, "mistakeId")
			rating := intArg(args, "rating", 3)
			return ConfirmationPreview{
				Title:   fmt.Sprintf("确认记录错题 %s 复习反馈（评分 %d）", mid, rating),
				Summary: fmt.Sprintf("将按评分 %d 更新错题 %s 的下次复习计划，确认前不会修改复习记录。", rating, mid),
			}, nil
		},
		Execute: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) (ToolHandlerResult, error) {
			mistakeID := strArg(args, "mistakeId")
			rating := intArg(args, "rating", 3)
			var elapsed *int
			if f, ok := floatArg(args, "elapsedMs"); ok {
				v := int(f)
				elapsed = &v
			}

			updated, err := execCtx.Services.MistakeSvc.ReviewMistake(ctx, execCtx.User, mistakeID, rating, elapsed, "agent")
			if err != nil {
				return ToolHandlerResult{}, err
			}

			fsrsMap, _ := updated["fsrs"].(map[string]any)
			nextDue := mapStr(updated, "dueAt")
			scheduledDays := 0
			if fsrsMap != nil {
				if d := mapStr(fsrsMap, "dueAt"); d != "" {
					nextDue = d
				}
				scheduledDays = mapInt(fsrsMap, "scheduledDays")
			}
			if nextDue == "" {
				nextDue = "待计算"
			}
			kp := mapStr(updated, "knowledgePoint")
			subj := mapStr(updated, "subject")
			label := kp
			if label == "" {
				label = subj
			}
			ratingLabel := fsrsRatingLabels[rating]
			tone := "warning"
			if rating >= 3 {
				tone = "success"
			}
			return ToolHandlerResult{
				CardType: "mistake_review",
				Title:    fmt.Sprintf("错题复习已记录：%s", label),
				Summary:  fmt.Sprintf("评分「%s」，FSRS 已安排下次复习时间为 %s（间隔 %d 天）。", ratingLabel, nextDue, scheduledDays),
				Metrics: []ResultCardMetric{
					{Label: "复习评分", Value: ratingLabel, Tone: tone},
					{Label: "间隔天数", Value: scheduledDays, Unit: "天"},
					{Label: "掌握状态", Value: mapStr(updated, "masteryStatus")},
				},
				Items: []ResultCardItem{{
					ID:       mistakeID,
					Title:    fmt.Sprintf("[%s] %s", subj, label),
					Subtitle: fmt.Sprintf("下次复习：%s", nextDue),
					Badge:    mapStr(updated, "masteryStatus"),
				}},
				Data: updated,
			}, nil
		},
	}
}

func startOrResumeSocraticTutorTool() *ToolDefinition {
	return &ToolDefinition{
		Name:         "start_or_resume_socratic_tutor",
		Description:  "为学生启动或续接一个苏格拉底启发式辅导会话，支持按学科、知识点、教材章节或错题 ID 匹配已有会话；若不存在则自动创建新会话。",
		Category:     CategoryStudentLearning,
		AllowedRoles: []string{"student"},
		RiskLevel:    RiskRead,
		InputSchema: JSONSchema{
			Type:                 "object",
			AdditionalProperties: new(false),
			Properties: map[string]*JSONSchema{
				"title":          {Type: "string", MinLength: new(1), MaxLength: new(120), Description: "可选，辅导会话标题"},
				"subject":        {Type: "string", MinLength: new(1), MaxLength: new(60), Description: "学科名称，如数学、物理、英语"},
				"knowledgePoint": {Type: "string", MinLength: new(1), MaxLength: new(120), Description: "目标知识点或困惑主题"},
				"mistakeId":      {Type: "string", MinLength: new(1), MaxLength: new(64), Description: "可选，关联错题 ID"},
				"textbookId":     {Type: "string", MinLength: new(1), MaxLength: new(64), Description: "可选，关联教材 ID"},
				"chapterId":      {Type: "string", MinLength: new(1), MaxLength: new(64), Description: "可选，关联章节 ID"},
				"assignmentId":   {Type: "string", MinLength: new(1), MaxLength: new(64), Description: "可选，关联作业 ID"},
			},
		},
		Execute: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) (ToolHandlerResult, error) {
			if execCtx.Services == nil || execCtx.Services.AISvc == nil {
				return ToolHandlerResult{}, fmt.Errorf("AI tutor service unavailable")
			}
			subject := strArg(args, "subject")
			kp := strArg(args, "knowledgePoint")
			title := strArg(args, "title")
			mistakeID := strArg(args, "mistakeId")
			textbookID := strArg(args, "textbookId")
			chapterID := strArg(args, "chapterId")
			assignmentID := strArg(args, "assignmentId")

			existingList, err := execCtx.Services.AISvc.ListTutorSessions(ctx, execCtx.User)
			if err == nil {
				for _, s := range existingList {
					if mistakeID != "" && s.MistakeID != nil && *s.MistakeID == mistakeID {
						return buildSocraticSessionCard(s.ID, s.Title, s.Subject, s.KnowledgePoint, true), nil
					}
					if chapterID != "" && s.ChapterID != nil && *s.ChapterID == chapterID {
						return buildSocraticSessionCard(s.ID, s.Title, s.Subject, s.KnowledgePoint, true), nil
					}
					if kp != "" && s.KnowledgePoint != "" && strings.EqualFold(strings.TrimSpace(s.KnowledgePoint), kp) {
						if subject == "" || strings.EqualFold(strings.TrimSpace(s.Subject), subject) {
							return buildSocraticSessionCard(s.ID, s.Title, s.Subject, s.KnowledgePoint, true), nil
						}
					}
				}
			}

			optPtr := func(s string) *string {
				if s == "" {
					return nil
				}
				return &s
			}
			created, err := execCtx.Services.AISvc.CreateTutorSession(ctx, execCtx.User, service.CreateTutorSessionInput{
				Title:          title,
				Subject:        subject,
				KnowledgePoint: kp,
				MistakeID:      optPtr(mistakeID),
				TextbookID:     optPtr(textbookID),
				ChapterID:      optPtr(chapterID),
				AssignmentID:   optPtr(assignmentID),
				Locale:         execCtx.Locale,
			})
			if err != nil {
				return ToolHandlerResult{}, err
			}
			return buildSocraticSessionCard(
				created.Session.ID,
				created.Session.Title,
				created.Session.Subject,
				created.Session.KnowledgePoint,
				false,
			), nil
		},
	}
}

func buildSocraticSessionCard(sessionID, title, subject, kp string, resumed bool) ToolHandlerResult {
	actionLabel := "已创建新辅导会话"
	if resumed {
		actionLabel = "已续接已有辅导会话"
	}
	subtitle := subject
	if kp != "" {
		if subtitle != "" {
			subtitle += " · " + kp
		} else {
			subtitle = kp
		}
	}
	if subtitle == "" {
		subtitle = "苏格拉底启发式学伴"
	}
	uiArt := BuildSocraticTutorSessionPayload(sessionID, title, subject, kp, resumed)
	return ToolHandlerResult{
		SchemaVersion: uiArt.SchemaVersion,
		CardType:      "socratic_tutor",
		UIComponent:   uiArt.UIComponent,
		UIPayload:     uiArt.UIPayload,
		Title:         fmt.Sprintf("%s：%s", actionLabel, title),
		Summary:       fmt.Sprintf("%s（%s），请切换到「苏格拉底辅导」标签页或在专注模式中继续分步探究。", actionLabel, subtitle),
		Metrics: []ResultCardMetric{
			{Label: "会话状态", Value: actionLabel, Tone: "success"},
			{Label: "学科", Value: fallbackText(subject, "学科探究")},
		},
		Items: []ResultCardItem{{
			ID:       sessionID,
			Title:    title,
			Subtitle: subtitle,
			Badge:    "苏格拉底辅导",
			Meta:     map[string]any{"sessionId": sessionID, "resumed": resumed},
		}},
		Actions:       uiArt.Actions,
		FollowUpChips: uiArt.FollowUpChips,
		Data: map[string]any{
			"sessionId":      sessionID,
			"title":          title,
			"subject":        subject,
			"knowledgePoint": kp,
			"resumed":        resumed,
		},
	}
}

func generateWeakPointPracticeTool() *ToolDefinition {
	return &ToolDefinition{
		Name:         "generate_weak_point_practice",
		Description:  "针对学生指定的薄弱知识点或学科生成 1-5 道变式巩固练习题并保存到专项练习记录中。",
		Category:     CategoryStudentLearning,
		AllowedRoles: []string{"student"},
		RiskLevel:    RiskRead,
		InputSchema: JSONSchema{
			Type:                 "object",
			AdditionalProperties: new(false),
			Required:             []string{"knowledgePoint"},
			Properties: map[string]*JSONSchema{
				"subject":        {Type: "string", MinLength: new(1), MaxLength: new(60), Description: "学科名称，如数学、物理、英语"},
				"knowledgePoint": {Type: "string", MinLength: new(1), MaxLength: new(120), Description: "薄弱知识点名称"},
				"questionCount":  {Type: "integer", Minimum: new(1.0), Maximum: new(5.0), Description: "生成题量（1-5 题，默认 3 题）"},
			},
		},
		Execute: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) (ToolHandlerResult, error) {
			if execCtx.Services == nil || execCtx.Services.AISvc == nil {
				return ToolHandlerResult{}, fmt.Errorf("AI practice service unavailable")
			}
			subject := strArg(args, "subject")
			kp := strArg(args, "knowledgePoint")
			qCount := intArg(args, "questionCount", 3)

			resp, err := execCtx.Services.AISvc.GenerateWeakPointPractice(ctx, execCtx.User, subject, kp, qCount, execCtx.Locale)
			if err != nil {
				return ToolHandlerResult{}, err
			}

			sessID := mapStr(resp.Session, "id")
			sessTitle := mapStr(resp.Session, "title")
			rawQs, _ := toAnySlice(resp.Session["questions"])
			items := make([]ResultCardItem, 0, len(rawQs))
			structuredQs := make([]map[string]any, 0, len(rawQs))
			for idx, rq := range rawQs {
				m, ok := rq.(map[string]any)
				if !ok {
					continue
				}
				structuredQs = append(structuredQs, m)
				items = append(items, ResultCardItem{
					ID:       mapStr(m, "id"),
					Title:    fmt.Sprintf("第 %d 题 · %s", idx+1, textutil.TruncateRunes(mapStr(m, "prompt"), 60)),
					Subtitle: mapStr(m, "type"),
					Badge:    fmt.Sprintf("%d 分", mapInt(m, "points")),
				})
			}
			total := len(items)
			uiArt := BuildPracticeAndMistakePayload("practice", subject, kp, sessID, structuredQs, nil)
			return ToolHandlerResult{
				CardType:    "weak_point_practice",
				UIComponent: uiArt.UIComponent,
				UIPayload:   uiArt.UIPayload,
				Title:       fmt.Sprintf("已生成薄弱点专项练习：%s", sessTitle),
				Summary:     fmt.Sprintf("已围绕「%s」生成 %d 道变式巩固题，可在对话卡片内直接作答并核对解析。", kp, total),
				Metrics: []ResultCardMetric{
					{Label: "目标知识点", Value: kp},
					{Label: "题目数量", Value: total, Unit: "题", Tone: "success"},
				},
				Items:         items,
				TotalCount:    &total,
				Actions:       uiArt.Actions,
				FollowUpChips: uiArt.FollowUpChips,
				Data:          resp.Session,
			}, nil
		},
	}
}

func addStudentMistakeTool() *ToolDefinition {
	return &ToolDefinition{
		Name:         "add_student_mistake",
		Description:  "将学生当前遇到的错题或易错点录入个人错题本并自动接入 FSRS 间隔复习队列（写操作，需学生确认）。",
		Category:     CategoryStudentLearning,
		AllowedRoles: []string{"student"},
		RiskLevel:    RiskWrite,
		InputSchema: JSONSchema{
			Type:                 "object",
			AdditionalProperties: new(false),
			Required:             []string{"subject", "knowledgePoint", "questionText"},
			Properties: map[string]*JSONSchema{
				"subject":        {Type: "string", MinLength: new(1), MaxLength: new(60), Description: "学科名称"},
				"knowledgePoint": {Type: "string", MinLength: new(1), MaxLength: new(120), Description: "对应知识点"},
				"questionText":   {Type: "string", MinLength: new(2), MaxLength: new(2000), Description: "错题题干"},
				"studentAnswer":  {Type: "string", MaxLength: new(1000), Description: "可选，学生原作答"},
				"correctAnswer":  {Type: "string", MaxLength: new(1000), Description: "可选，正确解答或关键思路"},
				"errorReason":    {Type: "string", MaxLength: new(500), Description: "可选，错因归类与反思"},
				"difficulty":     {Type: "string", Enum: []any{"easy", "medium", "hard"}, Description: "难度：easy / medium / hard"},
				"notes":          {Type: "string", MaxLength: new(1000), Description: "可选，个人复盘笔记"},
			},
		},
		BuildConfirmationPreview: func(_ context.Context, args map[string]any, _ *ToolExecutionContext) (ConfirmationPreview, error) {
			subj := strArg(args, "subject")
			kp := strArg(args, "knowledgePoint")
			return ConfirmationPreview{
				Title:   fmt.Sprintf("确认收录错题：%s · %s", subj, kp),
				Summary: fmt.Sprintf("将把「%s · %s」录入个人错题本并安排复习计划，确认前不会写入数据库。", subj, kp),
			}, nil
		},
		Execute: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) (ToolHandlerResult, error) {
			if execCtx.Services == nil || execCtx.Services.MistakeSvc == nil {
				return ToolHandlerResult{}, fmt.Errorf("mistake service unavailable")
			}
			created, err := execCtx.Services.MistakeSvc.CreateMistake(ctx, execCtx.User, service.MistakeInput{
				Subject:        strArg(args, "subject"),
				KnowledgePoint: strArg(args, "knowledgePoint"),
				QuestionText:   strArg(args, "questionText"),
				StudentAnswer:  strArg(args, "studentAnswer"),
				CorrectAnswer:  strArg(args, "correctAnswer"),
				ErrorReason:    strArg(args, "errorReason"),
				Difficulty:     strArg(args, "difficulty"),
				Notes:          strArg(args, "notes"),
			})
			if err != nil {
				return ToolHandlerResult{}, err
			}
			id := mapStr(created, "id")
			subj := mapStr(created, "subject")
			kp := mapStr(created, "knowledgePoint")
			return ToolHandlerResult{
				CardType: "mistake_created",
				Title:    fmt.Sprintf("已录入错题本：[%s] %s", subj, kp),
				Summary:  fmt.Sprintf("错题已保存并加入 FSRS 间隔复习队列（知识点：%s）。", kp),
				Metrics: []ResultCardMetric{
					{Label: "学科", Value: subj},
					{Label: "知识点", Value: kp, Tone: "success"},
				},
				Items: []ResultCardItem{{
					ID:       id,
					Title:    fmt.Sprintf("[%s] %s", subj, kp),
					Subtitle: textutil.TruncateRunes(mapStr(created, "questionText"), 80),
					Badge:    mapStr(created, "difficulty"),
				}},
				Actions: []ResultCardAction{{
					ID:      "open-mistakes",
					Label:   "查看错题本",
					Kind:    "navigate",
					Payload: map[string]any{"tab": "mistakes", "mistakeId": id},
				}},
				Data: created,
			}, nil
		},
	}
}

func getMistakeDetailTool() *ToolDefinition {
	loadAuthorizedMistake := func(ctx context.Context, execCtx *ToolExecutionContext, mistakeID string) (*repository.MistakeRow, error) {
		if execCtx == nil || execCtx.Services == nil || execCtx.Services.Pool == nil {
			return nil, NewGuardError(http.StatusServiceUnavailable, "DB_UNAVAILABLE", "Database pool is not available")
		}
		mistakeRepo := repository.NewMistakeRepository(execCtx.Services.Pool)
		row, err := mistakeRepo.GetMistakeByID(ctx, mistakeID)
		if err != nil {
			return nil, err
		}
		if err := AssertSameSchool(execCtx.User, row.SchoolID, fmt.Sprintf("mistake %q", mistakeID)); err != nil {
			return nil, err
		}
		switch execCtx.User.Role {
		case "admin":
			return row, nil
		case "student":
			if row.StudentUserID != execCtx.User.ID {
				return nil, NewGuardError(http.StatusForbidden, "FORBIDDEN", "学生仅可查看本人的错题详情", map[string]any{"mistakeId": mistakeID})
			}
			return row, nil
		case "parent":
			if err := AssertParentLinkedToChild(ctx, execCtx, row.StudentUserID); err != nil {
				return nil, err
			}
			return row, nil
		case "teacher":
			allowed, err := repository.NewClassAccessScope(execCtx.Services.Pool).IsTeacherOfStudentInSchool(
				ctx,
				execCtx.User.SchoolID,
				execCtx.User.ID,
				row.StudentUserID,
			)
			if err != nil {
				return nil, err
			}
			if !allowed {
				return nil, NewGuardError(http.StatusForbidden, "FORBIDDEN", "您仅可查看所任教班级学生的错题详情", map[string]any{"mistakeId": mistakeID})
			}
			return row, nil
		default:
			return nil, NewGuardError(http.StatusForbidden, "FORBIDDEN", "无权查看该错题详情")
		}
	}

	return &ToolDefinition{
		Name:         "get_mistake_detail",
		Description:  "按错题 ID 读取错题完整详情（学科、知识点、题干、错因、掌握状态与关联教材章节），严格校验多租户与角色归属。",
		Category:     CategoryStudentLearning,
		AllowedRoles: []string{"student", "parent", "teacher", "admin"},
		RiskLevel:    RiskRead,
		InputSchema: JSONSchema{
			Type:                 "object",
			AdditionalProperties: new(false),
			Required:             []string{"mistakeId"},
			Properties: map[string]*JSONSchema{
				"mistakeId": {Type: "string", MinLength: new(1), MaxLength: new(64), Description: "目标错题 ID"},
			},
		},
		Guard: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) error {
			_, err := loadAuthorizedMistake(ctx, execCtx, strArg(args, "mistakeId"))
			return err
		},
		Execute: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) (ToolHandlerResult, error) {
			mistakeID := strArg(args, "mistakeId")
			row, err := loadAuthorizedMistake(ctx, execCtx, mistakeID)
			if err != nil {
				return ToolHandlerResult{}, err
			}

			classIDStr := ""
			if row.ClassID != nil {
				classIDStr = strings.TrimSpace(*row.ClassID)
			}
			tbIDStr := ""
			if row.TextbookID != nil {
				tbIDStr = strings.TrimSpace(*row.TextbookID)
			}
			chIDStr := ""
			if row.ChapterID != nil {
				chIDStr = strings.TrimSpace(*row.ChapterID)
			}
			asgIDStr := ""
			if row.AssignmentID != nil {
				asgIDStr = strings.TrimSpace(*row.AssignmentID)
			}

			lbl := fallbackText(row.KnowledgePoint, textutil.TruncateRunes(row.QuestionText, 30))
			items := []ResultCardItem{
				{
					ID:       row.ID,
					Title:    fmt.Sprintf("[%s] %s", row.Subject, lbl),
					Subtitle: textutil.TruncateRunes(row.QuestionText, 180),
					Badge:    row.MasteryStatus,
					Meta: map[string]any{
						"difficulty":    row.Difficulty,
						"practiceCount": row.PracticeCount,
						"errorReason":   row.ErrorReason,
					},
				},
			}
			if strings.TrimSpace(row.ErrorReason) != "" {
				items = append(items, ResultCardItem{
					ID:       row.ID + "_reason",
					Title:    "错因分析",
					Subtitle: textutil.TruncateRunes(strings.TrimSpace(row.ErrorReason), 180),
				})
			}

			data := map[string]any{
				"id":             row.ID,
				"subject":        row.Subject,
				"knowledgePoint": row.KnowledgePoint,
				"questionText":   row.QuestionText,
				"studentAnswer":  row.StudentAnswer,
				"errorReason":    row.ErrorReason,
				"difficulty":     row.Difficulty,
				"masteryStatus":  row.MasteryStatus,
				"notes":          row.Notes,
				"practiceCount":  row.PracticeCount,
				"classId":        classIDStr,
				"studentId":      row.StudentUserID,
				"textbookId":     tbIDStr,
				"chapterId":      chIDStr,
			}
			// 仅向教师/管理员/家长或已掌握状态的错题提供参考答案，保护学生防泄题边界。
			if execCtx.User.Role != "student" || row.MasteryStatus == "mastered" {
				data["correctAnswer"] = row.CorrectAnswer
			}

			uiArt := BuildMistakeDetailTutorPayload(row, execCtx.User.Role)
			return ToolHandlerResult{
				SchemaVersion: uiArt.SchemaVersion,
				CardType:      "mistake_detail",
				UIComponent:   uiArt.UIComponent,
				UIPayload:     uiArt.UIPayload,
				Title:         fmt.Sprintf("错题详情：[%s] %s", row.Subject, lbl),
				Summary:       fmt.Sprintf("学科 %s，知识点「%s」，当前掌握状态：%s，已复习 %d 次。", row.Subject, lbl, row.MasteryStatus, row.PracticeCount),
				Metrics: []ResultCardMetric{
					{Label: "学科", Value: row.Subject},
					{Label: "掌握状态", Value: row.MasteryStatus},
					{Label: "难度", Value: fallbackText(row.Difficulty, "medium")},
					{Label: "复习次数", Value: row.PracticeCount, Unit: "次"},
				},
				Items:         items,
				Actions:       uiArt.Actions,
				FollowUpChips: uiArt.FollowUpChips,
				Data:          data,
				Citations: []CitationItem{{
					EntityType:   "mistake",
					EntityID:     row.ID,
					Label:        fallbackText(lbl, row.ID),
					Sublabel:     row.Subject,
					Snippet:      textutil.TruncateRunes(row.QuestionText, 120),
					TargetTab:    resolveCitationTargetTab(execCtx.User.Role, "mistake"),
					ClassID:      classIDStr,
					StudentID:    row.StudentUserID,
					AssignmentID: asgIDStr,
					TextbookID:   tbIDStr,
					ChapterID:    chIDStr,
					ToolName:     "get_mistake_detail",
				}},
			}, nil
		},
	}
}

func fallbackText(s, def string) string {
	if strings.TrimSpace(s) == "" {
		return def
	}
	return s
}
