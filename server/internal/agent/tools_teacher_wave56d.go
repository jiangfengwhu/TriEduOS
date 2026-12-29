package agent

import (
	"context"
	"fmt"
	"net/http"
	"strings"

	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
	"github.com/jiangfengwhu/TriEduOS/server/internal/textutil"
)

// TeacherWave56DTools exposes four new teacher business capabilities (6 tools total):
// 1. Class mistakes analytics (get_class_mistakes_analytics)
// 2. Assignment & submission grade release control (release_assignment_grades, set_submission_grade_release)
// 3. Gradebook cell exemption/excused upsert (upsert_gradebook_cell_exempt)
// 4. Teaching asset recycle bin list & restore (list_recycle_bin_items, restore_recycle_bin_item)
// All tools enforce teacher/admin RBAC and delegate tenant/ownership checks to the domain services.
func TeacherWave56DTools() []*ToolDefinition {
	return []*ToolDefinition{
		getClassMistakesAnalyticsTool(),
		releaseAssignmentGradesTool(),
		setSubmissionGradeReleaseTool(),
		upsertGradebookCellExemptTool(),
		listRecycleBinItemsTool(),
		restoreRecycleBinItemTool(),
	}
}

func requireRecycleBinService(execCtx *ToolExecutionContext) (*service.RecycleBinService, error) {
	if execCtx == nil || execCtx.Services == nil || execCtx.Services.RecycleBinSvc == nil {
		return nil, NewGuardError(http.StatusServiceUnavailable, "SERVICE_UNAVAILABLE", "Recycle bin service is not configured")
	}
	return execCtx.Services.RecycleBinSvc, nil
}

func requireAssignmentService(execCtx *ToolExecutionContext) (*service.AssignmentService, error) {
	if execCtx == nil || execCtx.Services == nil || execCtx.Services.AssignmentSvc == nil {
		return nil, NewGuardError(http.StatusServiceUnavailable, "SERVICE_UNAVAILABLE", "Assignment service is not configured")
	}
	return execCtx.Services.AssignmentSvc, nil
}

func formatRecycleEntityTypeLabel(entityType string) string {
	switch strings.ToLower(strings.TrimSpace(entityType)) {
	case "assignment":
		return "作业"
	case "lesson_plan":
		return "教案"
	case "announcement":
		return "公告"
	case "textbook_document":
		return "教材/课件文档"
	default:
		return entityType
	}
}

func getClassMistakesAnalyticsTool() *ToolDefinition {
	return &ToolDefinition{
		Name:         "get_class_mistakes_analytics",
		Description:  "查询指定班级的全班错题聚合分析、薄弱知识点排行与高频典型错题，辅助讲评备课与精准教学干预。",
		Category:     CategoryAssignmentGrading,
		AllowedRoles: []string{"teacher", "admin"},
		RiskLevel:    RiskRead,
		InputSchema: JSONSchema{
			Type:                 "object",
			AdditionalProperties: new(false),
			Required:             []string{"classId"},
			Properties: map[string]*JSONSchema{
				"classId":    {Type: "string", MinLength: new(1), MaxLength: new(64), Description: "班级 ID"},
				"subject":    {Type: "string", MaxLength: new(64), Description: "按学科名称筛选（可选）"},
				"textbookId": {Type: "string", MaxLength: new(64), Description: "按教材 ID 筛选（可选）"},
				"chapterId":  {Type: "string", MaxLength: new(64), Description: "按章节 ID 筛选（可选）"},
				"days":       {Type: "integer", Minimum: new(1.0), Maximum: new(365.0), Description: "统计最近天数（可选，如 7、14、30）"},
				"limit":      {Type: "integer", Minimum: new(1.0), Maximum: new(50.0), Description: "返回薄弱知识点与高频错题条数上限（默认 10）"},
			},
		},
		Guard: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) error {
			classID := strArg(args, "classId")
			if classID == "" {
				return NewGuardError(http.StatusBadRequest, "VALIDATION_ERROR", "classId is required")
			}
			return AssertTeacherOwnsClass(ctx, execCtx, classID)
		},
		Execute: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) (ToolHandlerResult, error) {
			twSvc, err := requireTeacherWorkflowService(execCtx)
			if err != nil {
				return ToolHandlerResult{}, err
			}
			classID := strArg(args, "classId")
			limit := min(intArg(args, "limit", service.DefaultClassMistakesLimit), execCtx.MaxListItems)
			res, err := twSvc.GetClassMistakesAnalytics(ctx, execCtx.User, classID, service.ClassMistakesAnalyticsFilter{
				Subject:    strArg(args, "subject"),
				TextbookID: strArg(args, "textbookId"),
				ChapterID:  strArg(args, "chapterId"),
				Days:       intArg(args, "days", 0),
				Limit:      limit,
			})
			if err != nil {
				return ToolHandlerResult{}, err
			}

			items := make([]ResultCardItem, 0, len(res.KnowledgeGroups)+len(res.WeakNodes))
			for _, g := range res.KnowledgeGroups {
				if len(items) >= limit {
					break
				}
				reasonHint := ""
				if len(g.TopErrorReasons) > 0 {
					reasonHint = " · 常见错因：" + strings.Join(g.TopErrorReasons[:min(2, len(g.TopErrorReasons))], "；")
				}
				items = append(items, ResultCardItem{
					ID:       g.KnowledgePoint,
					Title:    fmt.Sprintf("[%s] %s", fallbackText(g.Subject, res.ClassSubject), g.KnowledgePoint),
					Subtitle: fmt.Sprintf("未掌握错题 %d 次 · 涉及 %d 名学生（%.0f%%）%s", g.MistakeCount, g.StudentCount, g.StudentRatio*100, reasonHint),
					Badge:    fmt.Sprintf("%d 题", g.MistakeCount),
					Meta: map[string]any{
						"knowledgePoint": g.KnowledgePoint,
						"subject":        g.Subject,
						"mistakeCount":   g.MistakeCount,
						"studentCount":   g.StudentCount,
					},
				})
			}

			truncatedItems, total, truncated := TruncateItems(items, execCtx.MaxListItems)
			tCopy := total
			className := fallbackText(res.ClassName, classID)
			uiArt := BuildClassMistakesClusterPayload(res)
			return ToolHandlerResult{
				SchemaVersion: uiArt.SchemaVersion,
				CardType:      "class_mistakes_analytics",
				UIComponent:   uiArt.UIComponent,
				UIPayload:     uiArt.UIPayload,
				Title:         fmt.Sprintf("%s · 全班错题聚合分析", className),
				Summary: fmt.Sprintf(
					"班级 %s 共统计 %d 道未掌握错题，涉及 %d/%d 名学生，识别出 %d 个高频薄弱知识点与 %d 道高频典型错题。",
					className, res.TotalUnmasteredMistakes, res.AffectedStudents, res.TotalStudents, len(res.KnowledgeGroups), len(res.FrequentMistakes),
				),
				Metrics: []ResultCardMetric{
					{Label: "未掌握错题", Value: res.TotalUnmasteredMistakes},
					{Label: "涉及学生", Value: fmt.Sprintf("%d/%d", res.AffectedStudents, res.TotalStudents)},
					{Label: "薄弱知识点", Value: len(res.KnowledgeGroups)},
					{Label: "高频错题", Value: len(res.FrequentMistakes)},
				},
				Items:         truncatedItems,
				TotalCount:    &tCopy,
				Truncated:     truncated,
				Actions:       uiArt.Actions,
				FollowUpChips: uiArt.FollowUpChips,
				PIIEntities: &ToolPIIEntities{
					ClassNames:   []string{res.ClassName},
					StudentNames: res.StudentNames,
				},
				Data: res,
			}, nil
		},
	}
}

func releaseAssignmentGradesTool() *ToolDefinition {
	return &ToolDefinition{
		Name:                 "release_assignment_grades",
		Description:          "按作业批量统一放分：将已批改但处于草稿态的成绩一次性向学生与家长公开并触发通知（写操作，需教师确认）。",
		Category:             CategoryAssignmentGrading,
		AllowedRoles:         []string{"teacher", "admin"},
		RiskLevel:            RiskWrite,
		RequiresConfirmation: true,
		InputSchema: JSONSchema{
			Type:                 "object",
			AdditionalProperties: new(false),
			Required:             []string{"assignmentId"},
			Properties: map[string]*JSONSchema{
				"assignmentId": {Type: "string", MinLength: new(1), MaxLength: new(64), Description: "待放分的作业 ID"},
				"classId":      {Type: "string", MaxLength: new(64), Description: "所属班级 ID（可选，用于上下文校验）"},
				"releaseNote":  {Type: "string", MaxLength: new(200), Description: "放分说明备注（可选）"},
			},
		},
		Guard: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) error {
			if strArg(args, "assignmentId") == "" {
				return NewGuardError(http.StatusBadRequest, "VALIDATION_ERROR", "assignmentId is required")
			}
			if classID := strArg(args, "classId"); classID != "" && execCtx != nil && execCtx.Services != nil && execCtx.Services.Pool != nil {
				return AssertTeacherOwnsClass(ctx, execCtx, classID)
			}
			return nil
		},
		BuildConfirmationPreview: func(_ context.Context, args map[string]any, _ *ToolExecutionContext) (ConfirmationPreview, error) {
			aid := strArg(args, "assignmentId")
			note := strArg(args, "releaseNote")
			summary := fmt.Sprintf("将把作业 %s 中所有已批改但尚未公开的成绩统一放分，并向对应学生和家长发送成绩通知，确认前不会修改放分状态。", aid)
			if note != "" {
				summary = fmt.Sprintf("%s（备注：%s）", summary, textutil.TruncateRunes(note, 60))
			}
			return ConfirmationPreview{
				Title:   fmt.Sprintf("确认批量放分：作业 %s", aid),
				Summary: summary,
			}, nil
		},
		Execute: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) (ToolHandlerResult, error) {
			asgSvc, err := requireAssignmentService(execCtx)
			if err != nil {
				return ToolHandlerResult{}, err
			}
			assignmentID := strArg(args, "assignmentId")
			out, err := asgSvc.ReleaseAssignmentGrades(ctx, execCtx.User, assignmentID)
			if err != nil {
				return ToolHandlerResult{}, err
			}
			releasedCount := mapInt(out, "releasedCount")
			alreadyReleased := mapInt(out, "alreadyReleasedCount")
			totalGraded := mapInt(out, "totalGradedCount")
			notifiedStudents := mapInt(out, "notifiedStudents")
			notifiedParents := mapInt(out, "notifiedParents")
			return ToolHandlerResult{
				CardType: "grade_release",
				Title:    "作业成绩已统一放分",
				Summary: fmt.Sprintf(
					"作业 %s 本次新放分 %d 份（此前已放分 %d 份，已批改共 %d 份），已通知 %d 名学生与 %d 位家长。",
					assignmentID, releasedCount, alreadyReleased, totalGraded, notifiedStudents, notifiedParents,
				),
				Metrics: []ResultCardMetric{
					{Label: "本次放分", Value: releasedCount},
					{Label: "已批改总数", Value: totalGraded},
					{Label: "通知学生/家长", Value: fmt.Sprintf("%d/%d", notifiedStudents, notifiedParents)},
				},
				Actions: []ResultCardAction{
					{
						ID:      "view-assignment-grading",
						Label:   "前往作业批改查看",
						Kind:    "navigate",
						Payload: map[string]any{"tab": "assignments", "assignmentId": assignmentID},
					},
				},
				Data: out,
			}, nil
		},
	}
}

func setSubmissionGradeReleaseTool() *ToolDefinition {
	return &ToolDefinition{
		Name:                 "set_submission_grade_release",
		Description:          "对单份已批改作业提交执行单独放分（公开成绩）或重新隐藏（恢复草稿态）（写操作，需教师确认）。",
		Category:             CategoryAssignmentGrading,
		AllowedRoles:         []string{"teacher", "admin"},
		RiskLevel:            RiskWrite,
		RequiresConfirmation: true,
		InputSchema: JSONSchema{
			Type:                 "object",
			AdditionalProperties: new(false),
			Required:             []string{"submissionId", "release"},
			Properties: map[string]*JSONSchema{
				"submissionId": {Type: "string", MinLength: new(1), MaxLength: new(64), Description: "作业提交记录 ID"},
				"release":      {Type: "boolean", Description: "true=单独放分公开成绩，false=隐藏成绩恢复草稿态"},
			},
		},
		BuildConfirmationPreview: func(_ context.Context, args map[string]any, _ *ToolExecutionContext) (ConfirmationPreview, error) {
			subID := strArg(args, "submissionId")
			release := boolArg(args, "release", true)
			actionText := "公开成绩（单独放分）"
			if !release {
				actionText = "隐藏成绩（恢复草稿态）"
			}
			return ConfirmationPreview{
				Title:   fmt.Sprintf("确认%s：提交 %s", actionText, subID),
				Summary: fmt.Sprintf("将把作业提交 %s 的放分状态更新为「%s」，确认前不会写入数据库或推送通知。", subID, actionText),
			}, nil
		},
		Execute: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) (ToolHandlerResult, error) {
			asgSvc, err := requireAssignmentService(execCtx)
			if err != nil {
				return ToolHandlerResult{}, err
			}
			submissionID := strArg(args, "submissionId")
			release := boolArg(args, "release", true)
			out, err := asgSvc.SetSubmissionGradeRelease(ctx, execCtx.User, submissionID, release)
			if err != nil {
				return ToolHandlerResult{}, err
			}
			statusLabel := "已公开成绩"
			if !release {
				statusLabel = "已隐藏成绩（草稿态）"
			}
			return ToolHandlerResult{
				CardType: "grade_release",
				Title:    fmt.Sprintf("单份提交%s", statusLabel),
				Summary:  fmt.Sprintf("提交记录 %s 当前状态已更新为「%s」。", submissionID, statusLabel),
				Metrics: []ResultCardMetric{
					{Label: "放分状态", Value: statusLabel},
				},
				Data: out,
			}, nil
		},
	}
}

func upsertGradebookCellExemptTool() *ToolDefinition {
	return &ToolDefinition{
		Name:                 "upsert_gradebook_cell_exempt",
		Description:          "在班级成绩册中为指定学生的指定作业设置免评/豁免（EX）或取消免评状态（写操作，需教师确认）。",
		Category:             CategoryAssignmentGrading,
		AllowedRoles:         []string{"teacher", "admin"},
		RiskLevel:            RiskWrite,
		RequiresConfirmation: true,
		InputSchema: JSONSchema{
			Type:                 "object",
			AdditionalProperties: new(false),
			Required:             []string{"classId", "assignmentId", "studentId"},
			Properties: map[string]*JSONSchema{
				"classId":      {Type: "string", MinLength: new(1), MaxLength: new(64), Description: "班级 ID"},
				"assignmentId": {Type: "string", MinLength: new(1), MaxLength: new(64), Description: "作业 ID"},
				"studentId":    {Type: "string", MinLength: new(1), MaxLength: new(64), Description: "学生用户 ID"},
				"excused":      {Type: "boolean", Description: "true=标记为免评/豁免（EX），false=取消免评恢复待评状态（默认 true）"},
				"gradeNote":    {Type: "string", MaxLength: new(200), Description: "免评/豁免原因备注（如病假、公假）"},
				"notify":       {Type: "boolean", Description: "是否向学生发送通知（默认 false）"},
			},
		},
		Guard: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) error {
			classID := strArg(args, "classId")
			if classID == "" {
				return NewGuardError(http.StatusBadRequest, "VALIDATION_ERROR", "classId is required")
			}
			if strArg(args, "assignmentId") == "" || strArg(args, "studentId") == "" {
				return NewGuardError(http.StatusBadRequest, "VALIDATION_ERROR", "assignmentId and studentId are required")
			}
			return AssertTeacherOwnsClass(ctx, execCtx, classID)
		},
		BuildConfirmationPreview: func(_ context.Context, args map[string]any, _ *ToolExecutionContext) (ConfirmationPreview, error) {
			classID := strArg(args, "classId")
			aid := strArg(args, "assignmentId")
			sid := strArg(args, "studentId")
			excused := boolArg(args, "excused", true)
			note := strArg(args, "gradeNote")
			modeLabel := "标记为免评/豁免（EX）"
			if !excused {
				modeLabel = "取消免评并恢复待评状态"
			}
			summary := fmt.Sprintf("将在班级 %s 成绩册中把学生 %s 的作业 %s %s，确认前不会修改成绩册。", classID, sid, aid, modeLabel)
			if note != "" {
				summary = fmt.Sprintf("%s（备注：%s）", summary, textutil.TruncateRunes(note, 60))
			}
			return ConfirmationPreview{
				Title:   fmt.Sprintf("确认成绩册单元格%s", modeLabel),
				Summary: summary,
			}, nil
		},
		Execute: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) (ToolHandlerResult, error) {
			asgSvc, err := requireAssignmentService(execCtx)
			if err != nil {
				return ToolHandlerResult{}, err
			}
			classID := strArg(args, "classId")
			assignmentID := strArg(args, "assignmentId")
			studentID := strArg(args, "studentId")
			excused := boolArg(args, "excused", true)
			notify := boolArg(args, "notify", false)

			input := service.UpsertGradebookCellInput{
				Notify: notify,
			}
			if note := strArg(args, "gradeNote"); note != "" {
				input.GradeNote = &note
			}
			if excused {
				t := true
				input.Excused = &t
				input.Status = "excused"
			} else {
				input.ClearExcused = true
				input.Status = "pending"
			}

			out, err := asgSvc.UpsertGradebookCell(ctx, execCtx.User, classID, assignmentID, studentID, input)
			if err != nil {
				return ToolHandlerResult{}, err
			}
			modeLabel := "已标记免评（EX）"
			if !excused {
				modeLabel = "已取消免评"
			}
			return ToolHandlerResult{
				CardType: "gradebook_cell",
				Title:    fmt.Sprintf("成绩册单元格%s", modeLabel),
				Summary:  fmt.Sprintf("已更新班级 %s 学生 %s 在作业 %s 的成绩册状态为「%s」。", classID, studentID, assignmentID, modeLabel),
				Metrics: []ResultCardMetric{
					{Label: "单元格状态", Value: modeLabel},
				},
				Actions: []ResultCardAction{
					{
						ID:      "open-gradebook",
						Label:   "前往成绩册查看",
						Kind:    "navigate",
						Payload: map[string]any{"tab": "gradebook", "classId": classID},
					},
				},
				Data: out,
			}, nil
		},
	}
}

func listRecycleBinItemsTool() *ToolDefinition {
	return &ToolDefinition{
		Name:         "list_recycle_bin_items",
		Description:  "查询当前教师或管理员可管理的教学资产回收站条目（支持按作业、教案、公告、教材/课件筛选）。",
		Category:     CategoryKnowledgeCourseware,
		AllowedRoles: []string{"teacher", "admin"},
		RiskLevel:    RiskRead,
		InputSchema: JSONSchema{
			Type:                 "object",
			AdditionalProperties: new(false),
			Properties: map[string]*JSONSchema{
				"entityType": {
					Type:        "string",
					Enum:        []any{"all", "assignment", "lesson_plan", "announcement", "textbook_document"},
					Description: "按教学资产类型筛选（可选，默认 all）",
				},
				"limit": {Type: "integer", Minimum: new(1.0), Maximum: new(50.0), Description: "返回条目上限（默认最多 20 条）"},
			},
		},
		Execute: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) (ToolHandlerResult, error) {
			rbSvc, err := requireRecycleBinService(execCtx)
			if err != nil {
				return ToolHandlerResult{}, err
			}
			entityType := strArg(args, "entityType")
			if entityType == "" {
				entityType = "all"
			}
			limit := min(intArg(args, "limit", execCtx.MaxListItems), execCtx.MaxListItems)
			res, err := rbSvc.ListItems(ctx, execCtx.User, entityType)
			if err != nil {
				return ToolHandlerResult{}, err
			}

			mapped := make([]ResultCardItem, 0, len(res.Items))
			for _, it := range res.Items {
				title := fallbackText(it.TitleZh, it.TitleEn)
				if title == "" {
					title = formatRecycleEntityTypeLabel(it.EntityType)
				}
				classSuffix := ""
				if it.ClassName != nil && strings.TrimSpace(*it.ClassName) != "" {
					classSuffix = " · " + strings.TrimSpace(*it.ClassName)
				}
				mapped = append(mapped, ResultCardItem{
					ID:       it.ID,
					Title:    title,
					Subtitle: fmt.Sprintf("%s%s · 剩余保留 %d 天", formatRecycleEntityTypeLabel(it.EntityType), classSuffix, it.RemainingDays),
					Badge:    formatRecycleEntityTypeLabel(it.EntityType),
					Meta: map[string]any{
						"id":            it.ID,
						"entityType":    it.EntityType,
						"remainingDays": it.RemainingDays,
						"deletedAt":     it.DeletedAt,
					},
				})
			}

			items, total, truncated := TruncateItems(mapped, limit)
			tCopy := total
			uiArt := BuildRecycleBinManagerPayload(entityType, &res)
			return ToolHandlerResult{
				SchemaVersion: uiArt.SchemaVersion,
				CardType:      "recycle_bin",
				UIComponent:   uiArt.UIComponent,
				UIPayload:     uiArt.UIPayload,
				Title:         "教学资产回收站",
				Summary: fmt.Sprintf(
					"当前回收站共有 %d 条可恢复记录（作业 %d · 教案 %d · 公告 %d · 教材课件 %d），保留期 %d 天。",
					res.Counts.All, res.Counts.Assignment, res.Counts.LessonPlan, res.Counts.Announcement, res.Counts.TextbookDocument, res.RetentionDays,
				),
				Metrics: []ResultCardMetric{
					{Label: "可恢复总数", Value: res.Counts.All},
					{Label: "作业/教案", Value: fmt.Sprintf("%d/%d", res.Counts.Assignment, res.Counts.LessonPlan)},
					{Label: "公告/课件", Value: fmt.Sprintf("%d/%d", res.Counts.Announcement, res.Counts.TextbookDocument)},
				},
				Items:         items,
				Actions:       uiArt.Actions,
				FollowUpChips: uiArt.FollowUpChips,
				TotalCount:    &tCopy,
				Truncated:     truncated,
				Data:          res,
			}, nil
		},
	}
}

func restoreRecycleBinItemTool() *ToolDefinition {
	return &ToolDefinition{
		Name:                 "restore_recycle_bin_item",
		Description:          "从教学资产回收站恢复已软删除的作业、教案、公告或教材/课件文档（写操作，需教师确认）。",
		Category:             CategoryKnowledgeCourseware,
		AllowedRoles:         []string{"teacher", "admin"},
		RiskLevel:            RiskWrite,
		RequiresConfirmation: true,
		InputSchema: JSONSchema{
			Type:                 "object",
			AdditionalProperties: new(false),
			Required:             []string{"entityType", "id"},
			Properties: map[string]*JSONSchema{
				"entityType": {
					Type:        "string",
					Enum:        []any{"assignment", "lesson_plan", "announcement", "textbook_document"},
					Description: "待恢复的教学资产类型",
				},
				"id":          {Type: "string", MinLength: new(1), MaxLength: new(64), Description: "待恢复的回收站条目 ID"},
				"restoreNote": {Type: "string", MaxLength: new(200), Description: "恢复说明备注（可选）"},
			},
		},
		BuildConfirmationPreview: func(_ context.Context, args map[string]any, _ *ToolExecutionContext) (ConfirmationPreview, error) {
			et := strArg(args, "entityType")
			id := strArg(args, "id")
			label := formatRecycleEntityTypeLabel(et)
			return ConfirmationPreview{
				Title:   fmt.Sprintf("确认从回收站恢复%s", label),
				Summary: fmt.Sprintf("将恢复回收站中的%s记录（%s）并使其重新在工作区可见，确认前不会修改数据库。", label, id),
			}, nil
		},
		Execute: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) (ToolHandlerResult, error) {
			rbSvc, err := requireRecycleBinService(execCtx)
			if err != nil {
				return ToolHandlerResult{}, err
			}
			et := strArg(args, "entityType")
			id := strArg(args, "id")
			out, err := rbSvc.RestoreItem(ctx, execCtx.User, et, id)
			if err != nil {
				return ToolHandlerResult{}, err
			}
			label := formatRecycleEntityTypeLabel(et)
			return ToolHandlerResult{
				CardType: "recycle_bin",
				Title:    fmt.Sprintf("已恢复%s", label),
				Summary:  fmt.Sprintf("已成功从回收站恢复%s记录（%s），可在对应教学工作区继续使用。", label, id),
				Metrics: []ResultCardMetric{
					{Label: "资产类型", Value: label},
					{Label: "恢复状态", Value: "已恢复"},
				},
				Data: out,
			}, nil
		},
	}
}
