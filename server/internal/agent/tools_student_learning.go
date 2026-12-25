package agent

import (
	"context"
	"fmt"
	"strings"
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
		scheduleMistakeReviewTool(),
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
			AdditionalProperties: BoolPtr(false),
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
					mapped = append(mapped, ResultCardItem{
						ID:       mapStr(m, "id"),
						Title:    mapStr(m, "titleZh"),
						Subtitle: fmt.Sprintf("截止 %s · 状态 %s", mapStr(m, "dueAt"), subStatus),
						Badge:    mapStr(m, "assignmentType"),
						Meta:     map[string]any{"classId": m["classId"], "maxScore": m["maxScore"]},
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

			return ToolHandlerResult{
				CardType:   "learning_hub",
				Title:      fmt.Sprintf("%s 的今日学习概览", execCtx.User.DisplayName),
				Summary:    fmt.Sprintf("已加入 %d 个班级，待完成作业 %d 项，课表共 %d 节，错题本共 %d 道。", len(enrolled), len(pendingAsgs), len(timetable), mistakesTotal),
				Metrics:    metrics,
				Items:      items,
				TotalCount: &tCopy,
				Truncated:  truncated,
				Data: map[string]any{
					"classes":            enrolled,
					"pendingAssignments": pendingAsgs,
					"timetableCount":     len(timetable),
					"mistakesSummary":    mistakesSummary,
					"progressOverview":   progressOverview,
				},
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
			AdditionalProperties: BoolPtr(false),
			Properties: map[string]*JSONSchema{
				"subject": {Type: "string", MinLength: IntPtr(1), MaxLength: IntPtr(60), Description: "按学科关键词筛选"},
				"limit":   {Type: "integer", Minimum: Float64Ptr(1), Maximum: Float64Ptr(50), Description: "返回条数上限（默认最多 20 条）"},
			},
		},
		Execute: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) (ToolHandlerResult, error) {
			limit := intArg(args, "limit", execCtx.MaxListItems)
			if limit > execCtx.MaxListItems {
				limit = execCtx.MaxListItems
			}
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
					titleSuffix = truncateRunes(qText, 40)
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
					Subtitle: truncateRunes(qText, 100),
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
			return ToolHandlerResult{
				CardType: "mistake_review",
				Title:    "到期错题复习清单",
				Summary:  fmt.Sprintf("当前共有 %d 道到期错题待复习（错题本总计 %d 道）。", total, totalBookCount),
				Metrics: []ResultCardMetric{
					{Label: "到期错题", Value: total, Tone: tone},
					{Label: "错题本总数", Value: totalBookCount},
				},
				Items:      items,
				TotalCount: &tCopy,
				Truncated:  truncated,
				Data: map[string]any{
					"dueCount":   total,
					"totalCount": totalBookCount,
					"items":      filtered,
				},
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
			AdditionalProperties: BoolPtr(false),
			Required:             []string{"mistakeId", "rating"},
			Properties: map[string]*JSONSchema{
				"mistakeId": {Type: "string", MinLength: IntPtr(1), MaxLength: IntPtr(64), Description: "错题 ID"},
				"rating":    {Type: "integer", Enum: []any{1, 2, 3, 4}, Description: "FSRS 复习评分：1=重来，2=困难，3=良好，4=简单"},
				"elapsedMs": {Type: "integer", Minimum: Float64Ptr(0), Maximum: Float64Ptr(3600000), Description: "可选，本次复习耗时（毫秒）"},
			},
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
