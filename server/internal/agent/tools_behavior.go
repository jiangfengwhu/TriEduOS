package agent

import (
	"context"
	"fmt"
	"net/http"
	"strings"

	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
)

func BehaviorTools() []*ToolDefinition {
	return []*ToolDefinition{
		getClassBehaviorSummaryTool(),
		awardClassBehaviorTool(),
	}
}

func getClassBehaviorSummaryTool() *ToolDefinition {
	return &ToolDefinition{
		Name:         "get_class_behavior_summary",
		Description:  "教师或管理员查询指定班级的课堂行为积分规则、学生积分汇总、近期奖惩日志及脱敏聚合的本周家校伴学与表扬鼓励共鸣概况。",
		Category:     CategoryAttendanceLeave,
		AllowedRoles: []string{"teacher", "admin"},
		RiskLevel:    RiskRead,
		InputSchema: JSONSchema{
			Type:                 "object",
			AdditionalProperties: new(false),
			Required:             []string{"classId"},
			Properties: map[string]*JSONSchema{
				"classId": {Type: "string", MinLength: new(1), MaxLength: new(64), Description: "目标班级 ID"},
				"limit":   {Type: "integer", Minimum: new(1.0), Maximum: new(50.0), Description: "近期行为日志返回条数上限（默认最多 20 条）"},
			},
		},
		Guard: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) error {
			return AssertTeacherClassAction(ctx, execCtx, strArg(args, "classId"), repository.ClassActionBehavior)
		},
		Execute: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) (ToolHandlerResult, error) {
			if execCtx.Services == nil || execCtx.Services.BehaviorSvc == nil {
				return ToolHandlerResult{}, NewGuardError(http.StatusServiceUnavailable, "SERVICE_UNAVAILABLE", "课堂行为积分服务暂不可用")
			}
			classID := strArg(args, "classId")
			limit := min(intArg(args, "limit", execCtx.MaxListItems), 50)
			if limit <= 0 {
				limit = DefaultMaxListItems
			}

			summary, err := execCtx.Services.BehaviorSvc.GetClassSummary(ctx, execCtx.User, classID, limit)
			if err != nil {
				return ToolHandlerResult{}, err
			}

			totalPositive := 0
			totalNeedsWork := 0
			piiStudentNames := make([]string, 0, len(summary.Students)*2+len(summary.RecentLogs))
			mapped := make([]ResultCardItem, 0, len(summary.Students))
			for _, stu := range summary.Students {
				piiStudentNames = appendNonEmpty(piiStudentNames, stu.StudentName, stu.StudentNameEn)
				totalPositive += stu.PositiveCount
				totalNeedsWork += stu.NeedsWorkCount
				badge := fmt.Sprintf("%+d 分", stu.TotalPoints)
				if stu.TotalPoints == 0 {
					badge = "0 分"
				}
				mapped = append(mapped, ResultCardItem{
					ID:       stu.StudentUserID,
					Title:    stu.StudentName,
					Subtitle: fmt.Sprintf("表扬 %d 次 · 待改进 %d 次 · 总分 %d", stu.PositiveCount, stu.NeedsWorkCount, stu.TotalPoints),
					Badge:    badge,
					Meta: map[string]any{
						"studentId":      stu.StudentUserID,
						"totalPoints":    stu.TotalPoints,
						"positiveCount":  stu.PositiveCount,
						"needsWorkCount": stu.NeedsWorkCount,
					},
				})
			}
			for _, l := range summary.RecentLogs {
				piiStudentNames = appendNonEmpty(piiStudentNames, l.StudentName, l.StudentNameEn)
			}

			items, total, truncated := TruncateItems(mapped, execCtx.MaxListItems)
			tCopy := total
			summaryText := fmt.Sprintf("班级 %s 共有 %d 名学生、%d 条积分规则，累计表扬 %d 次、待改进 %d 次，近期日志 %d 条。", classID, len(summary.Students), len(summary.Rules), totalPositive, totalNeedsWork, len(summary.RecentLogs))
			metrics := []ResultCardMetric{
				{Label: "班级学生数", Value: len(summary.Students)},
				{Label: "累计表扬", Value: totalPositive, Unit: "次", Tone: "success"},
				{Label: "待改进", Value: totalNeedsWork, Unit: "次"},
				{Label: "积分规则", Value: len(summary.Rules), Unit: "条"},
			}
			if lb := summary.HomeSchoolLoopback; lb != nil {
				metrics = append(metrics,
					ResultCardMetric{Label: "本周伴学参与率", Value: fmt.Sprintf("%.0f%%", lb.WeeklyChecklistParticipatePct), Tone: "success"},
					ResultCardMetric{Label: "伴学平均完成率", Value: fmt.Sprintf("%.0f%%", lb.WeeklyChecklistAvgCompletePct)},
					ResultCardMetric{Label: "表扬鼓励响应率", Value: fmt.Sprintf("%.0f%%", lb.PraiseEncouragementRatePct), Tone: "success"},
				)
				summaryText += fmt.Sprintf(
					" 本周家校协同（脱敏聚合）：伴学清单参与率 %.0f%%、平均完成率 %.0f%%，课堂表扬家长鼓励响应率 %.0f%%（%d/%d 条获共鸣）。",
					lb.WeeklyChecklistParticipatePct,
					lb.WeeklyChecklistAvgCompletePct,
					lb.PraiseEncouragementRatePct,
					lb.EncouragedPraiseCount,
					lb.RecentPositivePraiseCount,
				)
				if len(lb.TopResonantLabels) > 0 {
					summaryText += fmt.Sprintf(" 高共鸣表扬主题：%s。", strings.Join(lb.TopResonantLabels, "、"))
				}
			}
			return ToolHandlerResult{
				CardType:   "behavior_summary",
				Title:      "班级课堂行为积分汇总",
				Summary:    summaryText,
				Metrics:    metrics,
				Items:      items,
				TotalCount: &tCopy,
				Truncated:  truncated,
				Data:       summary,
				PIIEntities: &ToolPIIEntities{
					StudentNames: piiStudentNames,
				},
			}, nil
		},
	}
}

func awardClassBehaviorTool() *ToolDefinition {
	return &ToolDefinition{
		Name:         "award_class_behavior",
		Description:  "教师为本班一名或多名学生登记课堂行为积分（表扬加分或待改进扣分），可关联规则或自定义标签并选择是否通知家长。",
		Category:     CategoryAttendanceLeave,
		AllowedRoles: []string{"teacher", "admin"},
		RiskLevel:    RiskWrite,
		InputSchema: JSONSchema{
			Type:                 "object",
			AdditionalProperties: new(false),
			Required:             []string{"classId", "studentUserIds"},
			Properties: map[string]*JSONSchema{
				"classId":         {Type: "string", MinLength: new(1), MaxLength: new(64), Description: "目标班级 ID"},
				"studentUserIds":  {Type: "array", MinItems: new(1), MaxItems: new(50), Items: &JSONSchema{Type: "string", MinLength: new(1), MaxLength: new(64)}, Description: "目标学生 ID 列表（必须属于该班级）"},
				"ruleId":          {Type: "string", MinLength: new(1), MaxLength: new(64), Description: "可选，行为积分规则 ID（与 labelZh 至少提供一个）"},
				"labelZh":         {Type: "string", MinLength: new(1), MaxLength: new(60), Description: "可选，自定义中文行为标签（如“积极发言”）"},
				"labelEn":         {Type: "string", MinLength: new(1), MaxLength: new(60), Description: "可选，自定义英文行为标签"},
				"category":        {Type: "string", Enum: []any{"positive", "needs_work"}, Description: "行为类别：positive（表扬加分）或 needs_work（待改进扣分）"},
				"delta":           {Type: "integer", Minimum: new(-20.0), Maximum: new(20.0), Description: "积分变化值（-20 ~ 20，非 0；使用 ruleId 时可省略）"},
				"comment":         {Type: "string", MaxLength: new(300), Description: "可选，具体课堂点评说明"},
				"timetableSlotId": {Type: "string", MinLength: new(1), MaxLength: new(64), Description: "可选，关联的课表节次 ID"},
				"notifyParents":   {Type: "boolean", Description: "是否向学生家长推送站内表扬/提醒通知（默认 true）"},
			},
		},
		Guard: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) error {
			if err := AssertTeacherClassAction(ctx, execCtx, strArg(args, "classId"), repository.ClassActionBehavior); err != nil {
				return err
			}
			if strArg(args, "ruleId") == "" && strArg(args, "labelZh") == "" {
				return NewGuardError(http.StatusBadRequest, "VALIDATION_ERROR", "ruleId or labelZh is required")
			}
			return nil
		},
		BuildConfirmationPreview: func(_ context.Context, args map[string]any, _ *ToolExecutionContext) (ConfirmationPreview, error) {
			classID := strArg(args, "classId")
			label := fallbackText(strArg(args, "labelZh"), strArg(args, "ruleId"))
			count := len(strSliceArg(args, "studentUserIds"))
			return ConfirmationPreview{
				Title:   fmt.Sprintf("确认登记课堂表扬/积分：%s（%d 人）", label, count),
				Summary: fmt.Sprintf("将为班级 %s 的 %d 名学生登记「%s」课堂行为记录，确认前不会写入积分或发送通知。", classID, count, label),
			}, nil
		},
		Execute: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) (ToolHandlerResult, error) {
			if execCtx.Services == nil || execCtx.Services.BehaviorSvc == nil {
				return ToolHandlerResult{}, NewGuardError(http.StatusServiceUnavailable, "SERVICE_UNAVAILABLE", "课堂行为积分服务暂不可用")
			}
			classID := strArg(args, "classId")
			var notifyPtr *bool
			if v, ok := args["notifyParents"].(bool); ok {
				notifyPtr = &v
			}
			logs, err := execCtx.Services.BehaviorSvc.AwardBehavior(ctx, execCtx.User, classID, service.AwardBehaviorInput{
				StudentUserIDs:  strSliceArg(args, "studentUserIds"),
				RuleID:          strArg(args, "ruleId"),
				LabelZh:         strArg(args, "labelZh"),
				LabelEn:         strArg(args, "labelEn"),
				Category:        strArg(args, "category"),
				Delta:           intArg(args, "delta", 0),
				Comment:         strArg(args, "comment"),
				TimetableSlotID: strArg(args, "timetableSlotId"),
				NotifyParents:   notifyPtr,
			})
			if err != nil {
				return ToolHandlerResult{}, err
			}

			mapped := make([]ResultCardItem, 0, len(logs))
			piiStudentNames := make([]string, 0, len(logs)*2)
			labelZh := strArg(args, "labelZh")
			deltaVal := intArg(args, "delta", 0)
			category := strArg(args, "category")
			for _, l := range logs {
				piiStudentNames = appendNonEmpty(piiStudentNames, l.StudentName, l.StudentNameEn)
				if labelZh == "" {
					labelZh = l.LabelZh
				}
				if deltaVal == 0 {
					deltaVal = l.Delta
				}
				if category == "" {
					category = l.Category
				}
				stuName := strings.TrimSpace(l.StudentName)
				if stuName == "" {
					stuName = l.StudentUserID
				}
				sub := l.LabelZh
				if strings.TrimSpace(l.Comment) != "" {
					sub = fmt.Sprintf("%s · %s", l.LabelZh, strings.TrimSpace(l.Comment))
				}
				mapped = append(mapped, ResultCardItem{
					ID:       l.ID,
					Title:    stuName,
					Subtitle: sub,
					Badge:    fmt.Sprintf("%+d 分", l.Delta),
					Meta: map[string]any{
						"studentId": l.StudentUserID,
						"delta":     l.Delta,
						"category":  l.Category,
					},
				})
			}

			items, total, truncated := TruncateItems(mapped, execCtx.MaxListItems)
			tCopy := total
			tone := "success"
			if category == "needs_work" || deltaVal < 0 {
				tone = "warning"
			}
			return ToolHandlerResult{
				CardType: "behavior_award",
				Title:    fmt.Sprintf("课堂行为积分已登记：%s", fallbackText(labelZh, "课堂表现")),
				Summary:  fmt.Sprintf("已为班级 %s 的 %d 名学生登记「%s」（%+d 分）。", classID, len(logs), fallbackText(labelZh, "课堂表现"), deltaVal),
				Metrics: []ResultCardMetric{
					{Label: "登记人数", Value: len(logs), Tone: tone},
					{Label: "单人分值", Value: fmt.Sprintf("%+d", deltaVal), Unit: "分", Tone: tone},
				},
				Items:      items,
				TotalCount: &tCopy,
				Truncated:  truncated,
				Data:       map[string]any{"classId": classID, "logs": logs},
				PIIEntities: &ToolPIIEntities{
					StudentNames: piiStudentNames,
				},
			}, nil
		},
	}
}
