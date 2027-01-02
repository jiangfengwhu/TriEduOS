package agent

import (
	"context"
	"errors"
	"fmt"
	"math"
	"net/http"
	"slices"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
)

func AssignmentGradingTools() []*ToolDefinition {
	return []*ToolDefinition{
		listClassAssignmentsTool(),
		listAssignmentSubmissionsTool(),
		getClassGradebookAnalyticsTool(),
		createClassAssignmentTool(),
		gradeAssignmentSubmissionTool(),
		remindMissingSubmissionsTool(),
		listAssignmentExtensionsTool(),
		grantAssignmentExtensionsTool(),
		revokeAssignmentExtensionsTool(),
	}
}

func assertTeacherOwnsAssignment(ctx context.Context, execCtx *ToolExecutionContext, asgID string) error {
	if execCtx == nil || execCtx.Services == nil || execCtx.Services.Pool == nil {
		return nil
	}
	var classID, schoolID string
	err := execCtx.Services.Pool.QueryRow(ctx, `
		SELECT a.class_id, gc.school_id
		FROM assignments a
		JOIN grades_classes gc ON gc.id = a.class_id
		WHERE a.id = $1 AND a.deleted_at IS NULL LIMIT 1`, asgID).Scan(&classID, &schoolID)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return NewGuardError(http.StatusNotFound, "NOT_FOUND", fmt.Sprintf(`Assignment %q was not found`, asgID))
		}
		return err
	}
	if err := AssertSameSchool(execCtx.User, schoolID, fmt.Sprintf(`assignment %q`, asgID)); err != nil {
		return err
	}
	return AssertTeacherOwnsClass(ctx, execCtx, classID)
}

func listClassAssignmentsTool() *ToolDefinition {
	return &ToolDefinition{
		Name:         "list_class_assignments",
		Description:  "查询班级作业列表（教师/管理员）或本人所属班级的作业列表（学生）。",
		Category:     CategoryAssignmentGrading,
		AllowedRoles: []string{"teacher", "student", "admin"},
		RiskLevel:    RiskRead,
		InputSchema: JSONSchema{
			Type:                 "object",
			AdditionalProperties: new(false),
			Properties: map[string]*JSONSchema{
				"classId": {Type: "string", MinLength: new(1), MaxLength: new(64), Description: "班级 ID（教师/管理员查询时必填，学生查询时可选）"},
				"status":  {Type: "string", Enum: []any{"draft", "published", "closed"}, Description: "按作业状态筛选"},
				"limit":   {Type: "integer", Minimum: new(1.0), Maximum: new(50.0), Description: "返回条数上限（默认最多 20 条）"},
			},
		},
		Guard: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) error {
			classID := strArg(args, "classId")
			if execCtx.User.Role == "student" {
				if classID != "" {
					return AssertStudentEnrolledInClass(ctx, execCtx, classID, execCtx.User.ID)
				}
				return nil
			}
			if classID == "" {
				return NewGuardError(http.StatusBadRequest, "VALIDATION_ERROR", "classId is required for teacher or admin assignment queries")
			}
			return AssertCanReadClass(ctx, execCtx, classID)
		},
		Execute: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) (ToolHandlerResult, error) {
			classID := strArg(args, "classId")
			statusFilter := strArg(args, "status")
			limit := min(intArg(args, "limit", execCtx.MaxListItems), execCtx.MaxListItems)

			if execCtx.User.Role == "student" {
				list, err := execCtx.Services.AssignmentSvc.ListStudentAssignments(ctx, execCtx.User)
				if err != nil {
					return ToolHandlerResult{}, err
				}
				filtered := make([]map[string]any, 0, len(list))
				for _, a := range list {
					if classID != "" && mapStr(a, "classId") != classID {
						continue
					}
					if statusFilter != "" && mapStr(a, "status") != statusFilter {
						continue
					}
					filtered = append(filtered, a)
				}
				mapped := make([]ResultCardItem, 0, len(filtered))
				citations := make([]CitationItem, 0, min(len(filtered), 6))
				for _, a := range filtered {
					asgID := mapStr(a, "id")
					title := mapStr(a, "titleZh")
					dueAt := mapStr(a, "dueAt")
					effectiveDueAt := fallbackText(mapStr(a, "effectiveDueAt"), dueAt)
					isExtended, _ := a["isExtended"].(bool)
					subStatus := mapStr(a, "submissionStatus")
					dueSubtitle := fmt.Sprintf("截止 %s · 状态 %s", effectiveDueAt, subStatus)
					if isExtended {
						dueSubtitle = fmt.Sprintf("已延期至 %s · 状态 %s", effectiveDueAt, subStatus)
					}
					meta := map[string]any{
						"classId":        a["classId"],
						"maxScore":       a["maxScore"],
						"score":          a["score"],
						"effectiveDueAt": effectiveDueAt,
						"isExtended":     isExtended,
					}
					if origDue := mapStr(a, "originalDueAt"); origDue != "" {
						meta["originalDueAt"] = origDue
					}
					if waive, ok := a["waiveLatePenalty"].(bool); ok && isExtended {
						meta["waiveLatePenalty"] = waive
					}
					if reason := mapStr(a, "extensionReason"); reason != "" {
						meta["extensionReason"] = reason
					}
					mapped = append(mapped, ResultCardItem{
						ID:       asgID,
						Title:    title,
						Subtitle: dueSubtitle,
						Badge:    mapStr(a, "assignmentType"),
						Meta:     meta,
					})
					if len(citations) < 6 && asgID != "" {
						sublabel := fmt.Sprintf("截止 %s", effectiveDueAt)
						if isExtended {
							sublabel = fmt.Sprintf("已延期至 %s", effectiveDueAt)
						}
						citations = append(citations, CitationItem{
							EntityType:   "assignment",
							EntityID:     asgID,
							Label:        fallbackText(title, asgID),
							Sublabel:     sublabel,
							Snippet:      fmt.Sprintf("提交状态：%s", subStatus),
							TargetTab:    resolveCitationTargetTab(execCtx.User.Role, "assignment"),
							ClassID:      mapStr(a, "classId"),
							AssignmentID: asgID,
							ToolName:     "list_class_assignments",
						})
					}
				}
				items, total, truncated := TruncateItems(mapped, limit)
				tCopy := total
				var sliceData []map[string]any
				if len(filtered) > limit {
					sliceData = filtered[:limit]
				} else {
					sliceData = filtered
				}
				suffix := ""
				if truncated {
					suffix = fmt.Sprintf("（已展示前 %d 项）", len(items))
				}
				uiArt := BuildClassAssignmentListPayload(classID, sliceData, execCtx.User.Role, "list")
				return ToolHandlerResult{
					SchemaVersion: uiArt.SchemaVersion,
					CardType:      "assignment",
					UIComponent:   uiArt.UIComponent,
					UIPayload:     uiArt.UIPayload,
					Title:         "我的作业列表",
					Summary:       fmt.Sprintf("共找到 %d 项作业%s。", total, suffix),
					Metrics: []ResultCardMetric{
						{Label: "作业总数", Value: total},
						{Label: "当前展示", Value: len(items)},
					},
					Items:         items,
					Actions:       uiArt.Actions,
					FollowUpChips: uiArt.FollowUpChips,
					TotalCount:    &tCopy,
					Truncated:     truncated,
					Data:          map[string]any{"assignments": sliceData, "totalCount": total},
					Citations:     citations,
				}, nil
			}

			list, err := execCtx.Services.AssignmentSvc.ListClassAssignments(ctx, execCtx.User, classID)
			if err != nil {
				return ToolHandlerResult{}, err
			}
			filtered := make([]map[string]any, 0, len(list))
			for _, a := range list {
				if statusFilter != "" && mapStr(a, "status") != statusFilter {
					continue
				}
				filtered = append(filtered, a)
			}
			mapped := make([]ResultCardItem, 0, len(filtered))
			citations := make([]CitationItem, 0, min(len(filtered), 6))
			for _, a := range filtered {
				asgID := mapStr(a, "id")
				title := mapStr(a, "titleZh")
				dueAt := mapStr(a, "dueAt")
				mapped = append(mapped, ResultCardItem{
					ID:       asgID,
					Title:    title,
					Subtitle: fmt.Sprintf("截止 %s · 满分 %v", dueAt, a["maxScore"]),
					Badge:    mapStr(a, "status"),
					Meta:     map[string]any{"classId": a["classId"], "assignmentType": a["assignmentType"], "submittedCount": a["submittedCount"], "totalStudents": a["totalStudents"]},
				})
				if len(citations) < 6 && asgID != "" {
					citations = append(citations, CitationItem{
						EntityType:   "assignment",
						EntityID:     asgID,
						Label:        fallbackText(title, asgID),
						Sublabel:     fmt.Sprintf("截止 %s · %s", dueAt, mapStr(a, "status")),
						Snippet:      fmt.Sprintf("已提交 %v/%v 人", a["submittedCount"], a["totalStudents"]),
						TargetTab:    resolveCitationTargetTab(execCtx.User.Role, "assignment"),
						ClassID:      fallbackText(mapStr(a, "classId"), classID),
						AssignmentID: asgID,
						ToolName:     "list_class_assignments",
					})
				}
			}
			items, total, truncated := TruncateItems(mapped, limit)
			tCopy := total
			var sliceData []map[string]any
			if len(filtered) > limit {
				sliceData = filtered[:limit]
			} else {
				sliceData = filtered
			}
			suffix := ""
			if truncated {
				suffix = fmt.Sprintf("（已展示前 %d 项）", len(items))
			}
			uiArt := BuildClassAssignmentListPayload(classID, sliceData, execCtx.User.Role, "list")
			return ToolHandlerResult{
				SchemaVersion: uiArt.SchemaVersion,
				CardType:      "assignment",
				UIComponent:   uiArt.UIComponent,
				UIPayload:     uiArt.UIPayload,
				Title:         "班级作业列表",
				Summary:       fmt.Sprintf("班级 %s 共有 %d 项作业%s。", classID, total, suffix),
				Metrics: []ResultCardMetric{
					{Label: "作业总数", Value: total},
					{Label: "当前展示", Value: len(items)},
				},
				Items:         items,
				Actions:       uiArt.Actions,
				FollowUpChips: uiArt.FollowUpChips,
				TotalCount:    &tCopy,
				Truncated:     truncated,
				Data:          map[string]any{"assignments": sliceData, "totalCount": total},
				Citations:     citations,
			}, nil
		},
	}
}

func createClassAssignmentTool() *ToolDefinition {
	return &ToolDefinition{
		Name:         "create_class_assignment",
		Description:  "为一个或多个自己任教的班级布置新作业或随堂测验。",
		Category:     CategoryAssignmentGrading,
		AllowedRoles: []string{"teacher", "admin"},
		RiskLevel:    RiskWrite,
		InputSchema: JSONSchema{
			Type:                 "object",
			AdditionalProperties: new(false),
			Required:             []string{"classId", "titleZh", "dueAt"},
			Properties: map[string]*JSONSchema{
				"classId":          {Type: "string", MinLength: new(1), MaxLength: new(64), Description: "主班级 ID"},
				"targetClassIds":   {Type: "array", MaxItems: new(10), Items: &JSONSchema{Type: "string", MinLength: new(1), MaxLength: new(64)}, Description: "可选，同时布置给其他自己任教的班级 ID"},
				"titleZh":          {Type: "string", MinLength: new(1), MaxLength: new(160), Description: "作业中文标题"},
				"titleEn":          {Type: "string", MinLength: new(1), MaxLength: new(160), Description: "作业英文标题"},
				"descriptionZh":    {Type: "string", MaxLength: new(2000), Description: "作业要求说明（中文）"},
				"descriptionEn":    {Type: "string", MaxLength: new(2000), Description: "作业要求说明（英文）"},
				"dueAt":            {Type: "string", MinLength: new(8), MaxLength: new(40), Description: "截止时间（ISO 字符串）"},
				"publishAt":        {Type: "string", MinLength: new(8), MaxLength: new(40), Description: "可选定时发布时间"},
				"assignmentType":   {Type: "string", Enum: []any{"homework", "quiz"}},
				"status":           {Type: "string", Enum: []any{"draft", "published", "closed"}},
				"maxScore":         {Type: "number", Minimum: new(1.0), Maximum: new(1000.0)},
				"timeLimitMinutes":        {Type: "integer", Minimum: new(1.0), Maximum: new(300.0)},
				"knowledgePoints":         {Type: "array", MaxItems: new(15), Items: &JSONSchema{Type: "string", MinLength: new(1), MaxLength: new(80)}},
				"targetStudentIds":        {Type: "array", MaxItems: new(100), Items: &JSONSchema{Type: "string", MinLength: new(1), MaxLength: new(64)}, Description: "可选，分层定向布置给指定学生 ID 列表"},
				"targetGroupIds":          {Type: "array", MaxItems: new(30), Items: &JSONSchema{Type: "string", MinLength: new(1), MaxLength: new(64)}, Description: "可选，按班级学习小组 ID 定向布置"},
				"latePolicy":              {Type: "string", Enum: []any{"allow", "block", "window", "deduct"}, Description: "可选，逾期补交策略：allow（允许补交）、block（截止后禁止）、window（宽限窗口内可补交）、deduct（逾期按比例扣分）"},
				"lateWindowMinutes":       {Type: "integer", Minimum: new(0.0), Maximum: new(43200.0), Description: "可选，逾期宽限窗口（分钟，latePolicy=window 时 1~43200）"},
				"lateDeductPercent":       {Type: "integer", Minimum: new(0.0), Maximum: new(100.0), Description: "可选，逾期扣分百分比（latePolicy=deduct 时 1~100）"},
				"autoRemindBeforeMinutes": {Type: "integer", Minimum: new(5.0), Maximum: new(20160.0), Description: "可选，截止前自动提醒未交学生的提前分钟数（5~20160）"},
			},
		},
		Guard: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) error {
			cids := append([]string{strArg(args, "classId")}, strSliceArg(args, "targetClassIds")...)
			return AssertTeacherOwnsClasses(ctx, execCtx, cids)
		},
		BuildConfirmationPreview: func(_ context.Context, args map[string]any, _ *ToolExecutionContext) (ConfirmationPreview, error) {
			title := fallbackText(strArg(args, "titleZh"), fallbackText(strArg(args, "titleEn"), "未命名作业"))
			cid := fallbackText(strArg(args, "classId"), "指定班级")
			return ConfirmationPreview{
				Title:   fmt.Sprintf("确认创建作业：《%s》", title),
				Summary: fmt.Sprintf("将在班级 %s 创建作业《%s》并通知班级学生，确认前不会落库。", cid, title),
			}, nil
		},
		Execute: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) (ToolHandlerResult, error) {
			classID := strArg(args, "classId")
			asgType := strArg(args, "assignmentType")
			if asgType == "" {
				asgType = "homework"
			}
			status := strArg(args, "status")
			if status == "" {
				status = "published"
			}
			maxScore := intArg(args, "maxScore", 100)
			var pubAt *string
			if p := strArg(args, "publishAt"); p != "" {
				pubAt = &p
			}
			var timeLimit *int
			if tl, ok := floatArg(args, "timeLimitMinutes"); ok && tl > 0 {
				v := int(tl)
				timeLimit = &v
			}
			var autoRemind *int
			if ar, ok := floatArg(args, "autoRemindBeforeMinutes"); ok && ar > 0 {
				v := int(ar)
				autoRemind = &v
			}

			primary, all, err := execCtx.Services.AssignmentSvc.CreateClassAssignment(ctx, execCtx.User, classID, service.CreateAssignmentInput{
				TitleZh:                 strArg(args, "titleZh"),
				TitleEn:                 strArg(args, "titleEn"),
				DescriptionZh:           strArg(args, "descriptionZh"),
				DescriptionEn:           strArg(args, "descriptionEn"),
				DueAt:                   strArg(args, "dueAt"),
				PublishAt:               pubAt,
				AssignmentType:          asgType,
				Status:                  status,
				MaxScore:                maxScore,
				TimeLimitMinutes:        timeLimit,
				KnowledgePoints:         strSliceArg(args, "knowledgePoints"),
				TargetClassIDs:          strSliceArg(args, "targetClassIds"),
				TargetStudentIDs:        strSliceArg(args, "targetStudentIds"),
				TargetGroupIDs:          strSliceArg(args, "targetGroupIds"),
				LatePolicy:              strArg(args, "latePolicy"),
				LateWindowMinutes:       intArg(args, "lateWindowMinutes", 0),
				LateDeductPercent:       intArg(args, "lateDeductPercent", 0),
				AutoRemindBeforeMinutes: autoRemind,
			})
			if err != nil {
				return ToolHandlerResult{}, err
			}
			if len(all) == 0 && primary != nil {
				all = []map[string]any{primary}
			}
			items := make([]ResultCardItem, 0, len(all))
			for _, a := range all {
				items = append(items, ResultCardItem{
					ID:       mapStr(a, "id"),
					Title:    mapStr(a, "titleZh"),
					Subtitle: fmt.Sprintf("班级 %s · 截止 %s", mapStr(a, "classId"), mapStr(a, "dueAt")),
					Badge:    mapStr(a, "status"),
					Meta:     map[string]any{"maxScore": a["maxScore"], "assignmentType": a["assignmentType"]},
				})
			}
			titleZh := strArg(args, "titleZh")
			if len(all) > 0 && mapStr(all[0], "titleZh") != "" {
				titleZh = mapStr(all[0], "titleZh")
			}
			uiArt := BuildClassAssignmentListPayload(classID, all, execCtx.User.Role, "created")
			return ToolHandlerResult{
				SchemaVersion: uiArt.SchemaVersion,
				CardType:      "assignment",
				UIComponent:   uiArt.UIComponent,
				UIPayload:     uiArt.UIPayload,
				Title:         fmt.Sprintf("作业已布置：%s", titleZh),
				Summary:       fmt.Sprintf("已为 %d 个班级创建作业，截止时间 %s。", len(all), strArg(args, "dueAt")),
				Metrics: []ResultCardMetric{
					{Label: "覆盖班级数", Value: len(all), Tone: "success"},
					{Label: "满分", Value: maxScore},
					{Label: "状态", Value: status},
				},
				Items:         items,
				Actions:       uiArt.Actions,
				FollowUpChips: uiArt.FollowUpChips,
				Data:          map[string]any{"assignments": all},
			}, nil
		},
	}
}

func gradeAssignmentSubmissionTool() *ToolDefinition {
	return &ToolDefinition{
		Name:         "grade_assignment_submission",
		Description:  "对学生作业提交进行打分批改（grade）或打回订正（return）。",
		Category:     CategoryAssignmentGrading,
		AllowedRoles: []string{"teacher", "admin"},
		RiskLevel:    RiskWrite,
		InputSchema: JSONSchema{
			Type:                 "object",
			AdditionalProperties: new(false),
			Required:             []string{"submissionId"},
			Properties: map[string]*JSONSchema{
				"submissionId": {Type: "string", MinLength: new(1), MaxLength: new(64), Description: "作业提交记录 ID"},
				"action":       {Type: "string", Enum: []any{"grade", "return"}, Description: "操作类型：grade（评分）或 return（打回订正），默认 grade"},
				"score":        {Type: "number", Minimum: new(0.0), Maximum: new(1000.0), Description: "评分分数（action=grade 时必填）"},
				"feedback":     {Type: "string", MaxLength: new(2000), Description: "评语或批改反馈"},
				"reason":       {Type: "string", MaxLength: new(500), Description: "打回原因（action=return 时使用）"},
				"rubricScores": {
					Type:     "array",
					MaxItems: new(20),
					Items: &JSONSchema{
						Type:                 "object",
						AdditionalProperties: new(false),
						Required:             []string{"criterion", "maxPoints", "score"},
						Properties: map[string]*JSONSchema{
							"criterion": {Type: "string", MinLength: new(1), MaxLength: new(120)},
							"maxPoints": {Type: "number", Minimum: new(1.0), Maximum: new(1000.0)},
							"score":     {Type: "number", Minimum: new(0.0), Maximum: new(1000.0)},
							"comment":   {Type: "string", MaxLength: new(300)},
						},
					},
				},
			},
		},
		Guard: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) error {
			action := strArg(args, "action")
			if action == "" {
				action = "grade"
			}
			if action == "grade" {
				if _, ok := floatArg(args, "score"); !ok {
					return NewGuardError(http.StatusBadRequest, "VALIDATION_ERROR", "score is required when action is 'grade'")
				}
			} else if action == "return" {
				if strArg(args, "reason") == "" && strArg(args, "feedback") == "" {
					return NewGuardError(http.StatusBadRequest, "VALIDATION_ERROR", "reason or feedback is required when action is 'return'")
				}
			}
			if execCtx.Services == nil || execCtx.Services.Pool == nil {
				return nil
			}
			subID := strArg(args, "submissionId")
			var classID, schoolID string
			err := execCtx.Services.Pool.QueryRow(ctx, `
				SELECT a.class_id, gc.school_id
				FROM submissions s
				JOIN assignments a ON a.id = s.assignment_id
				JOIN grades_classes gc ON gc.id = a.class_id
				WHERE s.id = $1 AND a.deleted_at IS NULL LIMIT 1`, subID).Scan(&classID, &schoolID)
			if err != nil {
				if errors.Is(err, pgx.ErrNoRows) {
					return NewGuardError(http.StatusNotFound, "NOT_FOUND", fmt.Sprintf(`Submission %q was not found`, subID))
				}
				return err
			}
			if err := AssertSameSchool(execCtx.User, schoolID, fmt.Sprintf(`submission %q`, subID)); err != nil {
				return err
			}
			return AssertTeacherOwnsClass(ctx, execCtx, classID)
		},
		BuildConfirmationPreview: func(_ context.Context, args map[string]any, _ *ToolExecutionContext) (ConfirmationPreview, error) {
			subID := strArg(args, "submissionId")
			act := fallbackText(strArg(args, "action"), "grade")
			if act == "return" {
				return ConfirmationPreview{
					Title:   fmt.Sprintf("确认打回作业提交 %s 订正", subID),
					Summary: fmt.Sprintf("将把作业提交 %s 打回给学生订正并推送站内提醒，确认前不会修改状态。", subID),
				}, nil
			}
			scoreText := "待定"
			if sc, ok := args["score"]; ok && sc != nil {
				scoreText = fmt.Sprintf("%v 分", sc)
			}
			return ConfirmationPreview{
				Title:   fmt.Sprintf("确认批改作业提交 %s（%s）", subID, scoreText),
				Summary: fmt.Sprintf("将为作业提交 %s 录入成绩（%s）并推送批改反馈，确认前不会落库。", subID, scoreText),
			}, nil
		},
		Execute: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) (ToolHandlerResult, error) {
			action := strArg(args, "action")
			if action == "" {
				action = "grade"
			}
			subID := strArg(args, "submissionId")

			if action == "return" {
				reason := strArg(args, "reason")
				if reason == "" {
					reason = strArg(args, "feedback")
				}
				updated, err := execCtx.Services.AssignmentSvc.ReturnSubmission(ctx, execCtx.User, subID, reason)
				if err != nil {
					return ToolHandlerResult{}, err
				}
				stuName := mapStr(updated, "studentName")
				if stuName == "" {
					stuName = subID
				}
				return ToolHandlerResult{
					CardType: "grading",
					Title:    fmt.Sprintf("已打回订正：%s", stuName),
					Summary:  fmt.Sprintf("提交 %s 已标记为待订正，原因：%s。", subID, reason),
					Metrics: []ResultCardMetric{
						{Label: "状态", Value: mapStr(updated, "status"), Tone: "warning"},
						{Label: "订正次数", Value: mapInt(updated, "revisionCount")},
					},
					Items: []ResultCardItem{{
						ID:       subID,
						Title:    stuName,
						Subtitle: reason,
						Badge:    mapStr(updated, "status"),
					}},
					Data: updated,
				}, nil
			}

			score, _ := floatArg(args, "score")
			var rubrics []map[string]any
			if rawRubrics, ok := toAnySlice(args["rubricScores"]); ok {
				for _, r := range rawRubrics {
					if m, ok := r.(map[string]any); ok {
						rubrics = append(rubrics, m)
					}
				}
			}
			feedback := strArg(args, "feedback")
			updated, err := execCtx.Services.AssignmentSvc.GradeSubmission(ctx, execCtx.User, subID, service.GradeSubmissionInput{
				Score:        &score,
				Feedback:     &feedback,
				RubricScores: rubrics,
			})
			if err != nil {
				return ToolHandlerResult{}, err
			}
			stuName := mapStr(updated, "studentName")
			if stuName == "" {
				stuName = subID
			}
			fb := mapStr(updated, "feedback")
			fbText := ""
			if fb != "" {
				fbText = "，评语：" + fb
			}
			return ToolHandlerResult{
				CardType: "grading",
				Title:    fmt.Sprintf("作业批改完成：%s", stuName),
				Summary:  fmt.Sprintf("已为 %s 的提交评分 %v 分%s。", stuName, score, fbText),
				Metrics: []ResultCardMetric{
					{Label: "得分", Value: score, Tone: "success"},
					{Label: "状态", Value: mapStr(updated, "status")},
				},
				Items: []ResultCardItem{{
					ID:       subID,
					Title:    stuName,
					Subtitle: fb,
					Badge:    fmt.Sprintf("%v 分", score),
				}},
				Data: updated,
			}, nil
		},
	}
}

func remindMissingSubmissionsTool() *ToolDefinition {
	return &ToolDefinition{
		Name:         "remind_missing_submissions",
		Description:  "针对指定作业，向尚未提交的学生和家长发送催交提醒。",
		Category:     CategoryAssignmentGrading,
		AllowedRoles: []string{"teacher", "admin"},
		RiskLevel:    RiskWrite,
		InputSchema: JSONSchema{
			Type:                 "object",
			AdditionalProperties: new(false),
			Required:             []string{"assignmentId"},
			Properties: map[string]*JSONSchema{
				"assignmentId": {Type: "string", MinLength: new(1), MaxLength: new(64), Description: "作业 ID"},
				"studentIds":   {Type: "array", MaxItems: new(50), Items: &JSONSchema{Type: "string", MinLength: new(1), MaxLength: new(64)}, Description: "可选，仅催交指定的学生 ID 列表"},
			},
		},
		Guard: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) error {
			if execCtx.Services == nil || execCtx.Services.Pool == nil {
				return nil
			}
			asgID := strArg(args, "assignmentId")
			var classID, schoolID string
			err := execCtx.Services.Pool.QueryRow(ctx, `
				SELECT a.class_id, gc.school_id
				FROM assignments a
				JOIN grades_classes gc ON gc.id = a.class_id
				WHERE a.id = $1 AND a.deleted_at IS NULL LIMIT 1`, asgID).Scan(&classID, &schoolID)
			if err != nil {
				if errors.Is(err, pgx.ErrNoRows) {
					return NewGuardError(http.StatusNotFound, "NOT_FOUND", fmt.Sprintf(`Assignment %q was not found`, asgID))
				}
				return err
			}
			if err := AssertSameSchool(execCtx.User, schoolID, fmt.Sprintf(`assignment %q`, asgID)); err != nil {
				return err
			}
			return AssertTeacherOwnsClass(ctx, execCtx, classID)
		},
		BuildConfirmationPreview: func(_ context.Context, args map[string]any, _ *ToolExecutionContext) (ConfirmationPreview, error) {
			asgID := strArg(args, "assignmentId")
			sids := strSliceArg(args, "studentIds")
			targetDesc := "全部未提交学生"
			if len(sids) > 0 {
				targetDesc = fmt.Sprintf("指定的 %d 名未提交学生", len(sids))
			}
			return ConfirmationPreview{
				Title:   fmt.Sprintf("确认向%s发送作业催交提醒", targetDesc),
				Summary: fmt.Sprintf("将针对作业 %s 向%s发送温和的站内催交提醒，确认前不会发送。", asgID, targetDesc),
			}, nil
		},
		Execute: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) (ToolHandlerResult, error) {
			res, err := execCtx.Services.AssignmentSvc.RemindMissingStudents(ctx, execCtx.User, strArg(args, "assignmentId"), strSliceArg(args, "studentIds"))
			if err != nil {
				return ToolHandlerResult{}, err
			}
			reminded := mapInt(res, "remindedStudents")
			parents := mapInt(res, "notifiedParents")
			skipped := mapInt(res, "alreadyRemindedCount")
			skippedExtended := mapInt(res, "skippedExtendedCount")
			skippedWithoutParent := mapInt(res, "skippedWithoutParent")
			summaryParts := []string{
				fmt.Sprintf("已催交 %d 名未交学生，通知 %d 位家长", reminded, parents),
				fmt.Sprintf("已提醒跳过 %d 人", skipped),
			}
			if skippedExtended > 0 {
				summaryParts = append(summaryParts, fmt.Sprintf("个人延期跳过 %d 人", skippedExtended))
			}
			if skippedWithoutParent > 0 {
				summaryParts = append(summaryParts, fmt.Sprintf("无家长绑定跳过 %d 人", skippedWithoutParent))
			}
			return ToolHandlerResult{
				CardType: "assignment",
				Title:    "未交作业催交完成",
				Summary:  strings.Join(summaryParts, "，") + "。",
				Metrics: []ResultCardMetric{
					{Label: "催交学生数", Value: reminded, Tone: "success"},
					{Label: "通知家长数", Value: parents},
					{Label: "已提醒跳过", Value: skipped},
					{Label: "延期跳过", Value: skippedExtended},
					{Label: "无家长绑定跳过", Value: skippedWithoutParent},
				},
				Data: res,
			}, nil
		},
	}
}

func listAssignmentSubmissionsTool() *ToolDefinition {
	return &ToolDefinition{
		Name:         "list_assignment_submissions",
		Description:  "查询指定作业下所有学生的提交状态、得分与 submissionId，便于后续定向批改或催交。",
		Category:     CategoryAssignmentGrading,
		AllowedRoles: []string{"teacher", "admin"},
		RiskLevel:    RiskRead,
		InputSchema: JSONSchema{
			Type:                 "object",
			AdditionalProperties: new(false),
			Required:             []string{"assignmentId"},
			Properties: map[string]*JSONSchema{
				"assignmentId": {Type: "string", MinLength: new(1), MaxLength: new(64), Description: "作业 ID"},
				"status":       {Type: "string", Enum: []any{"pending", "submitted", "graded", "returned"}, Description: "可选，按提交状态筛选"},
				"limit":        {Type: "integer", Minimum: new(1.0), Maximum: new(50.0), Description: "返回条数上限（默认最多 20 条）"},
			},
		},
		Guard: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) error {
			if execCtx.Services == nil || execCtx.Services.Pool == nil {
				return nil
			}
			asgID := strArg(args, "assignmentId")
			var classID, schoolID string
			err := execCtx.Services.Pool.QueryRow(ctx, `
				SELECT a.class_id, gc.school_id
				FROM assignments a
				JOIN grades_classes gc ON gc.id = a.class_id
				WHERE a.id = $1 AND a.deleted_at IS NULL LIMIT 1`, asgID).Scan(&classID, &schoolID)
			if err != nil {
				if errors.Is(err, pgx.ErrNoRows) {
					return NewGuardError(http.StatusNotFound, "NOT_FOUND", fmt.Sprintf(`Assignment %q was not found`, asgID))
				}
				return err
			}
			if err := AssertSameSchool(execCtx.User, schoolID, fmt.Sprintf(`assignment %q`, asgID)); err != nil {
				return err
			}
			return AssertTeacherOwnsClass(ctx, execCtx, classID)
		},
		Execute: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) (ToolHandlerResult, error) {
			asgID := strArg(args, "assignmentId")
			statusFilter := strArg(args, "status")
			limit := min(intArg(args, "limit", execCtx.MaxListItems), execCtx.MaxListItems)

			res, err := execCtx.Services.AssignmentSvc.ListAssignmentSubmissions(ctx, execCtx.User, asgID)
			if err != nil {
				return ToolHandlerResult{}, err
			}
			asgMeta, _ := res["assignment"].(map[string]any)
			asgTitleZh := mapStr(asgMeta, "titleZh")
			globalDueAt := mapStr(asgMeta, "dueAt")
			maxScore, _ := toFloat64(asgMeta["maxScore"])
			if maxScore <= 0 {
				maxScore = 100
			}

			// Best-effort load per-student due extensions so submission rows carry effectiveDueAt & extension flags.
			extByStudent := make(map[string]service.AssignmentExtensionItem)
			if extRes, extErr := execCtx.Services.AssignmentSvc.ListAssignmentExtensions(ctx, execCtx.User, asgID); extErr == nil && extRes != nil {
				switch rawExts := extRes["extensions"].(type) {
				case []service.AssignmentExtensionItem:
					for _, ext := range rawExts {
						if ext.StudentID != "" {
							extByStudent[ext.StudentID] = ext
						}
					}
				default:
					if slice, ok := toAnySlice(rawExts); ok {
						for _, raw := range slice {
							if em, ok := raw.(map[string]any); ok {
								sid := mapStr(em, "studentId")
								if sid != "" {
									waive, _ := em["waiveLatePenalty"].(bool)
									extByStudent[sid] = service.AssignmentExtensionItem{
										StudentID:        sid,
										ExtendedDueAt:    mapStr(em, "extendedDueAt"),
										WaiveLatePenalty: waive,
										Reason:           mapStr(em, "reason"),
									}
								}
							}
						}
					}
				}
			}

			rawSubs, _ := toAnySlice(res["submissions"])
			pendingCount, submittedCount, gradedCount, returnedCount := 0, 0, 0, 0
			filtered := make([]map[string]any, 0, len(rawSubs))
			mapped := make([]ResultCardItem, 0, len(rawSubs))
			piiStudentNames := make([]string, 0, len(rawSubs))
			for _, item := range rawSubs {
				m, ok := item.(map[string]any)
				if !ok {
					continue
				}
				st := mapStr(m, "status")
				switch st {
				case "graded":
					gradedCount++
				case "submitted":
					submittedCount++
				case "returned":
					returnedCount++
				default:
					pendingCount++
				}
				if statusFilter != "" && st != statusFilter {
					continue
				}
				subID := mapStr(m, "id")
				stuID := mapStr(m, "studentId")
				rawStuName := mapStr(m, "studentName")
				if rawStuName != "" {
					piiStudentNames = append(piiStudentNames, rawStuName)
				}
				if rawStuNameEn := mapStr(m, "studentNameEn"); rawStuNameEn != "" {
					piiStudentNames = append(piiStudentNames, rawStuNameEn)
				}
				if rawDispEn := mapStr(m, "displayNameEn"); rawDispEn != "" {
					piiStudentNames = append(piiStudentNames, rawDispEn)
				}
				stuName := rawStuName
				if stuName == "" {
					stuName = stuID
				}
				scoreText := "未评分"
				if sc, ok := toFloat64(m["score"]); ok {
					scoreText = fmt.Sprintf("%.1f 分", sc)
				}
				effectiveDueAt := fallbackText(mapStr(m, "effectiveDueAt"), globalDueAt)
				isExtended, _ := m["isExtended"].(bool)
				waiveLatePenalty, hasWaive := m["waiveLatePenalty"].(bool)
				extensionReason := mapStr(m, "extensionReason")
				if ext, ok := extByStudent[stuID]; ok && ext.ExtendedDueAt != "" {
					effectiveDueAt = ext.ExtendedDueAt
					isExtended = true
					waiveLatePenalty = ext.WaiveLatePenalty
					hasWaive = true
					if ext.Reason != "" {
						extensionReason = ext.Reason
					}
				}
				subEntry := map[string]any{
					"submissionId":     subID,
					"studentId":        stuID,
					"studentName":      stuName,
					"status":           st,
					"score":            m["score"],
					"aiSuggestedScore": m["aiSuggestedScore"],
					"aiFeedback":       m["aiFeedback"],
					"returnReason":     m["returnReason"],
					"revisionCount":    m["revisionCount"],
					"submittedAt":      m["submittedAt"],
					"effectiveDueAt":   effectiveDueAt,
					"isExtended":       isExtended,
				}
				if globalDueAt != "" {
					subEntry["originalDueAt"] = globalDueAt
				}
				if isExtended || hasWaive {
					subEntry["waiveLatePenalty"] = waiveLatePenalty
				}
				if extensionReason != "" {
					subEntry["extensionReason"] = extensionReason
				}
				filtered = append(filtered, subEntry)
				subSubtitle := fmt.Sprintf("状态 %s · %s · submissionId=%s", st, scoreText, subID)
				if isExtended && effectiveDueAt != "" {
					subSubtitle = fmt.Sprintf("状态 %s · %s · 已延期至 %s", st, scoreText, effectiveDueAt)
				}
				mapped = append(mapped, ResultCardItem{
					ID:       subID,
					Title:    stuName,
					Subtitle: subSubtitle,
					Badge:    st,
					Meta: map[string]any{
						"submissionId":   subID,
						"studentId":      stuID,
						"score":          m["score"],
						"effectiveDueAt": effectiveDueAt,
						"isExtended":     isExtended,
					},
				})
			}

			items, total, truncated := TruncateItems(mapped, limit)
			tCopy := total
			var sliceSubs []map[string]any
			if len(filtered) > limit {
				sliceSubs = filtered[:limit]
			} else {
				sliceSubs = filtered
			}
			pendingTone := "success"
			if pendingCount > 0 {
				pendingTone = "warning"
			}
			uiArt := BuildAssignmentGradingPayload(
				asgID, asgTitleZh, maxScore,
				gradedCount, submittedCount, returnedCount, pendingCount,
				sliceSubs,
			)
			cardTitle := "作业提交明细"
			if asgTitleZh != "" {
				cardTitle = fmt.Sprintf("作业批改与提交：%s", asgTitleZh)
			}
			asgClassID := mapStr(asgMeta, "classId")
			citations := []CitationItem{{
				EntityType:   "assignment",
				EntityID:     asgID,
				Label:        fallbackText(asgTitleZh, asgID),
				Sublabel:     fmt.Sprintf("已批改 %d · 待批改 %d · 未交 %d", gradedCount, submittedCount, pendingCount),
				Snippet:      fmt.Sprintf("共匹配 %d 条提交记录，满分 %.0f 分", total, maxScore),
				TargetTab:    resolveCitationTargetTab(execCtx.User.Role, "assignment"),
				ClassID:      asgClassID,
				AssignmentID: asgID,
				ToolName:     "list_assignment_submissions",
			}}
			return ToolHandlerResult{
				CardType:    "submission_list",
				UIComponent: uiArt.UIComponent,
				UIPayload:   uiArt.UIPayload,
				Title:       cardTitle,
				Summary:     fmt.Sprintf("作业 %s 共匹配 %d 条提交记录（已批改 %d / 待批改 %d / 待订正 %d / 未交 %d）。", fallbackText(asgTitleZh, asgID), total, gradedCount, submittedCount, returnedCount, pendingCount),
				Metrics: []ResultCardMetric{
					{Label: "已批改", Value: gradedCount, Tone: "success"},
					{Label: "待批改", Value: submittedCount},
					{Label: "未提交", Value: pendingCount, Tone: pendingTone},
					{Label: "待订正", Value: returnedCount},
				},
				Items:         items,
				Actions:       uiArt.Actions,
				FollowUpChips: uiArt.FollowUpChips,
				TotalCount:    &tCopy,
				Truncated:     truncated,
				Data: map[string]any{
					"assignmentId": asgID,
					"assignment":   asgMeta,
					"submissions":  sliceSubs,
					"counts": map[string]int{
						"graded":    gradedCount,
						"submitted": submittedCount,
						"pending":   pendingCount,
						"returned":  returnedCount,
					},
				},
				PIIEntities: &ToolPIIEntities{
					StudentNames: piiStudentNames,
					ClassNames:   nonEmptyStrings(mapStr(asgMeta, "className")),
				},
				Citations: citations,
			}, nil
		},
	}
}

func getClassGradebookAnalyticsTool() *ToolDefinition {
	return &ToolDefinition{
		Name:         "get_class_gradebook_analytics",
		Description:  "查询班级成绩册的多维统计分析，包括平均分、中位数、及格率、分数段分布与预警学生名单。",
		Category:     CategoryAssignmentGrading,
		AllowedRoles: []string{"teacher", "admin"},
		RiskLevel:    RiskRead,
		InputSchema: JSONSchema{
			Type:                 "object",
			AdditionalProperties: new(false),
			Required:             []string{"classId"},
			Properties: map[string]*JSONSchema{
				"classId":          {Type: "string", MinLength: new(1), MaxLength: new(64), Description: "目标班级 ID"},
				"warningThreshold": {Type: "number", Minimum: new(0.0), Maximum: new(100.0), Description: "预警分数线（百分制，默认 60）"},
			},
		},
		Guard: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) error {
			return AssertTeacherOwnsClass(ctx, execCtx, strArg(args, "classId"))
		},
		Execute: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) (ToolHandlerResult, error) {
			classID := strArg(args, "classId")
			warningThreshold := 60.0
			if th, ok := floatArg(args, "warningThreshold"); ok && th >= 0 && th <= 100 {
				warningThreshold = th
			}

			gb, err := execCtx.Services.AssignmentSvc.GetClassGradebook(ctx, execCtx.User, classID)
			if err != nil {
				return ToolHandlerResult{}, err
			}

			rawClassName := mapStr(gb, "className")
			className := rawClassName
			if className == "" {
				className = classID
			}
			totalStudents := mapInt(gb, "totalStudents")
			overallCompletion, _ := toFloat64(gb["overallCompletionRate"])

			rawStudents, _ := toAnySlice(gb["students"])
			scores := make([]float64, 0, len(rawStudents))
			band90, band80, band60, bandLow := 0, 0, 0, 0
			atRiskItems := make([]ResultCardItem, 0)
			atRiskData := make([]map[string]any, 0)
			piiStudentNames := make([]string, 0, len(rawStudents))

			for _, rs := range rawStudents {
				m, ok := rs.(map[string]any)
				if !ok {
					continue
				}
				if rawDisp := mapStr(m, "displayName"); rawDisp != "" {
					piiStudentNames = append(piiStudentNames, rawDisp)
				}
				if rawDispEn := mapStr(m, "displayNameEn"); rawDispEn != "" {
					piiStudentNames = append(piiStudentNames, rawDispEn)
				}
				if rawStuName := mapStr(m, "studentName"); rawStuName != "" {
					piiStudentNames = append(piiStudentNames, rawStuName)
				}
				var avg float64
				var hasScore bool
				if v, ok := toFloat64(m["weightedAveragePercent"]); ok {
					avg, hasScore = v, true
				} else if v, ok := toFloat64(m["averagePercent"]); ok {
					avg, hasScore = v, true
				}
				if !hasScore {
					continue
				}
				scores = append(scores, avg)
				switch {
				case avg >= 90:
					band90++
				case avg >= 80:
					band80++
				case avg >= 60:
					band60++
				default:
					bandLow++
				}
				if avg < warningThreshold {
					stuID := mapStr(m, "studentId")
					stuName := mapStr(m, "displayName")
					if stuName == "" {
						stuName = stuID
					}
					atRiskData = append(atRiskData, map[string]any{
						"studentId":   stuID,
						"displayName": stuName,
						"average":     math.Round(avg*10) / 10,
						"trend":       mapStr(m, "trend"),
					})
					atRiskItems = append(atRiskItems, ResultCardItem{
						ID:       stuID,
						Title:    stuName,
						Subtitle: fmt.Sprintf("均分 %.1f%% · 趋势 %s", avg, mapStr(m, "trend")),
						Badge:    "需关注",
						Meta:     map[string]any{"studentId": stuID, "average": avg},
					})
				}
			}

			slices.Sort(scores)
			avgVal := 0.0
			medianVal := 0.0
			passRate := 0.0
			if len(scores) > 0 {
				sum := 0.0
				passCount := 0
				for _, sc := range scores {
					sum += sc
					if sc >= 60.0 {
						passCount++
					}
				}
				avgVal = math.Round((sum/float64(len(scores)))*10) / 10
				mid := len(scores) / 2
				if len(scores)%2 == 0 {
					medianVal = math.Round(((scores[mid-1]+scores[mid])/2.0)*10) / 10
				} else {
					medianVal = math.Round(scores[mid]*10) / 10
				}
				passRate = math.Round((float64(passCount)/float64(len(scores)))*1000) / 10
			}

			items, totalRisk, truncated := TruncateItems(atRiskItems, execCtx.MaxListItems)
			tCopy := totalRisk

			passTone := "success"
			if passRate < 60 {
				passTone = "danger"
			} else if passRate < 80 {
				passTone = "warning"
			}
			riskTone := "success"
			if totalRisk > 0 {
				riskTone = "warning"
			}

			bands := map[string]int{
				"90+":   band90,
				"80-89": band80,
				"60-79": band60,
				"<60":   bandLow,
			}

			uiArtifact := BuildGradebookDistributionPayload(
				classID,
				className,
				totalStudents,
				len(scores),
				avgVal,
				medianVal,
				passRate,
				overallCompletion,
				warningThreshold,
				band90,
				band80,
				band60,
				bandLow,
				atRiskData,
				gb["weakPoints"],
			)

			citations := []CitationItem{{
				EntityType: "class",
				EntityID:   classID,
				Label:      fmt.Sprintf("%s 成绩册", className),
				Sublabel:   fmt.Sprintf("均分 %.1f%% · 及格率 %.1f%%", avgVal, passRate),
				Snippet:    fmt.Sprintf("共 %d 名学生，预警学生 %d 人（预警线 %.0f 分）", totalStudents, totalRisk, warningThreshold),
				TargetTab:  resolveCitationTargetTab(execCtx.User.Role, "gradebook"),
				ClassID:    classID,
				ToolName:   "get_class_gradebook_analytics",
			}}
			for _, risk := range atRiskData {
				if len(citations) >= 5 {
					break
				}
				stuID := mapStr(risk, "studentId")
				stuName := mapStr(risk, "displayName")
				if stuID == "" || stuName == "" {
					continue
				}
				citations = append(citations, CitationItem{
					EntityType: "student",
					EntityID:   stuID,
					Label:      stuName,
					Sublabel:   fmt.Sprintf("%s · 预警关注", className),
					Snippet:    fmt.Sprintf("当前均分 %v%%（趋势：%s）", risk["average"], mapStr(risk, "trend")),
					TargetTab:  resolveCitationTargetTab(execCtx.User.Role, "student"),
					ClassID:    classID,
					StudentID:  stuID,
					ToolName:   "get_class_gradebook_analytics",
				})
			}

			return ToolHandlerResult{
				SchemaVersion: uiArtifact.SchemaVersion,
				CardType:      "gradebook_analytics",
				UIComponent:   uiArtifact.UIComponent,
				UIPayload:     uiArtifact.UIPayload,
				Title:         fmt.Sprintf("%s 成绩分析", className),
				Summary:       fmt.Sprintf("%s 共 %d 名学生（已评 %d 人）：平均分 %.1f%%，中位数 %.1f%%，及格率 %.1f%%，低于 %.0f 分预警学生 %d 人。", className, totalStudents, len(scores), avgVal, medianVal, passRate, warningThreshold, totalRisk),
				Metrics: []ResultCardMetric{
					{Label: "班级均分", Value: avgVal, Unit: "%"},
					{Label: "中位数", Value: medianVal, Unit: "%"},
					{Label: "及格率", Value: passRate, Unit: "%", Tone: passTone},
					{Label: "预警学生", Value: totalRisk, Unit: "人", Tone: riskTone},
					{Label: "作业完成率", Value: overallCompletion, Unit: "%"},
				},
				Items:         items,
				Actions:       uiArtifact.Actions,
				FollowUpChips: uiArtifact.FollowUpChips,
				TotalCount:    &tCopy,
				Truncated:     truncated,
				Data: map[string]any{
					"classId":          classID,
					"className":        className,
					"totalStudents":    totalStudents,
					"evaluatedCount":   len(scores),
					"averagePercent":   avgVal,
					"medianPercent":    medianVal,
					"passRatePercent":  passRate,
					"scoreBands":       bands,
					"atRiskStudents":   atRiskData,
					"weakPoints":       gb["weakPoints"],
					"warningThreshold": warningThreshold,
				},
				PIIEntities: &ToolPIIEntities{
					StudentNames: piiStudentNames,
					ClassNames:   nonEmptyStrings(rawClassName),
				},
				Citations: citations,
			}, nil
		},
	}
}

func listAssignmentExtensionsTool() *ToolDefinition {
	return &ToolDefinition{
		Name:         "list_assignment_extensions",
		Description:  "查询指定作业的全局截止时间、逾期策略及所有已设置的学生个性化延期名单。",
		Category:     CategoryAssignmentGrading,
		AllowedRoles: []string{"teacher", "admin"},
		RiskLevel:    RiskRead,
		InputSchema: JSONSchema{
			Type:                 "object",
			AdditionalProperties: new(false),
			Required:             []string{"assignmentId"},
			Properties: map[string]*JSONSchema{
				"assignmentId": {Type: "string", MinLength: new(1), MaxLength: new(64), Description: "作业 ID"},
			},
		},
		Guard: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) error {
			return assertTeacherOwnsAssignment(ctx, execCtx, strArg(args, "assignmentId"))
		},
		Execute: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) (ToolHandlerResult, error) {
			if execCtx.Services == nil || execCtx.Services.AssignmentSvc == nil {
				return ToolHandlerResult{}, NewGuardError(http.StatusServiceUnavailable, "SERVICE_UNAVAILABLE", "作业延期查询服务暂不可用")
			}
			asgID := strArg(args, "assignmentId")
			res, err := execCtx.Services.AssignmentSvc.ListAssignmentExtensions(ctx, execCtx.User, asgID)
			if err != nil {
				return ToolHandlerResult{}, err
			}

			titleZh := fallbackText(mapStr(res, "titleZh"), asgID)
			dueAt := mapStr(res, "dueAt")
			latePolicy := fallbackText(mapStr(res, "latePolicy"), "allow")

			mapped := make([]ResultCardItem, 0)
			piiStudentNames := make([]string, 0)
			appendExtItem := func(stuID, displayName, displayNameEn, extDueAt, reason, subStatus string, waive bool) {
				if displayName != "" {
					piiStudentNames = append(piiStudentNames, displayName)
				}
				if displayNameEn != "" {
					piiStudentNames = append(piiStudentNames, displayNameEn)
				}
				name := fallbackText(displayName, stuID)
				waiveLabel := "免逾期扣分"
				if !waive {
					waiveLabel = "保留逾期扣分"
				}
				subParts := []string{
					fmt.Sprintf("延期至 %s", extDueAt),
					waiveLabel,
					fmt.Sprintf("状态 %s", fallbackText(subStatus, "pending")),
				}
				if strings.TrimSpace(reason) != "" {
					subParts = append(subParts, "原因："+strings.TrimSpace(reason))
				}
				mapped = append(mapped, ResultCardItem{
					ID:       stuID,
					Title:    name,
					Subtitle: strings.Join(subParts, " · "),
					Badge:    "已延期",
					Meta: map[string]any{
						"studentId":        stuID,
						"effectiveDueAt":   extDueAt,
						"isExtended":       true,
						"waiveLatePenalty": waive,
						"extensionReason":  reason,
						"submissionStatus": subStatus,
					},
				})
			}

			switch exts := res["extensions"].(type) {
			case []service.AssignmentExtensionItem:
				for _, ext := range exts {
					appendExtItem(ext.StudentID, ext.DisplayName, ext.DisplayNameEn, ext.ExtendedDueAt, ext.Reason, ext.SubmissionStatus, ext.WaiveLatePenalty)
				}
			default:
				if slice, ok := toAnySlice(exts); ok {
					for _, raw := range slice {
						if em, ok := raw.(map[string]any); ok {
							waive, _ := em["waiveLatePenalty"].(bool)
							appendExtItem(
								mapStr(em, "studentId"),
								mapStr(em, "displayName"),
								mapStr(em, "displayNameEn"),
								mapStr(em, "extendedDueAt"),
								mapStr(em, "reason"),
								mapStr(em, "submissionStatus"),
								waive,
							)
						}
					}
				}
			}

			items, total, truncated := TruncateItems(mapped, execCtx.MaxListItems)
			tCopy := total
			summary := fmt.Sprintf("作业《%s》全局截止时间 %s（逾期策略：%s），当前共有 %d 名学生设置了个人延期。", titleZh, dueAt, latePolicy, total)
			if total == 0 {
				summary = fmt.Sprintf("作业《%s》全局截止时间 %s（逾期策略：%s），当前暂无学生个人延期记录。", titleZh, dueAt, latePolicy)
			}

			return ToolHandlerResult{
				CardType: "assignment",
				Title:    fmt.Sprintf("作业延期名单：%s", titleZh),
				Summary:  summary,
				Metrics: []ResultCardMetric{
					{Label: "全局截止", Value: fallbackText(dueAt, "—")},
					{Label: "已延期人数", Value: total, Unit: "人"},
					{Label: "逾期策略", Value: latePolicy},
				},
				Items:      items,
				TotalCount: &tCopy,
				Truncated:  truncated,
				Data:       res,
				PIIEntities: &ToolPIIEntities{
					StudentNames: piiStudentNames,
				},
			}, nil
		},
	}
}

func grantAssignmentExtensionsTool() *ToolDefinition {
	return &ToolDefinition{
		Name:         "grant_assignment_extensions",
		Description:  "为指定作业的一名或多名学生授予或更新个性化截止时间延期，支持免除逾期扣分与重算已交逾期记录。需人工二次确认。",
		Category:     CategoryAssignmentGrading,
		AllowedRoles: []string{"teacher", "admin"},
		RiskLevel:    RiskWrite,
		InputSchema: JSONSchema{
			Type:                 "object",
			AdditionalProperties: new(false),
			Required:             []string{"assignmentId", "studentIds", "extendedDueAt"},
			Properties: map[string]*JSONSchema{
				"assignmentId":         {Type: "string", MinLength: new(1), MaxLength: new(64), Description: "作业 ID"},
				"studentIds":           {Type: "array", MinItems: new(1), MaxItems: new(200), Items: &JSONSchema{Type: "string", MinLength: new(1), MaxLength: new(64)}, Description: "需要延期的学生 ID 列表"},
				"extendedDueAt":        {Type: "string", MinLength: new(8), MaxLength: new(40), Description: "延期后的个人截止时间（ISO 8601 字符串）"},
				"waiveLatePenalty":     {Type: "boolean", Description: "是否免除延期窗口内的逾期扣分，默认 true"},
				"reason":               {Type: "string", MaxLength: new(300), Description: "可选，延期原因说明（如病假、竞赛外出）"},
				"recalculateSubmitted": {Type: "boolean", Description: "是否对已提交的逾期作业重算状态并恢复已扣逾期分，默认 false"},
			},
		},
		Guard: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) error {
			if len(strSliceArg(args, "studentIds")) == 0 {
				return NewGuardError(http.StatusBadRequest, "VALIDATION_ERROR", "studentIds must contain at least one student")
			}
			if strArg(args, "extendedDueAt") == "" {
				return NewGuardError(http.StatusBadRequest, "VALIDATION_ERROR", "extendedDueAt is required")
			}
			return assertTeacherOwnsAssignment(ctx, execCtx, strArg(args, "assignmentId"))
		},
		BuildConfirmationPreview: func(_ context.Context, args map[string]any, _ *ToolExecutionContext) (ConfirmationPreview, error) {
			asgID := fallbackText(strArg(args, "assignmentId"), "指定作业")
			sids := strSliceArg(args, "studentIds")
			extDue := fallbackText(strArg(args, "extendedDueAt"), "待确认时间")
			waive := boolArg(args, "waiveLatePenalty", true)
			recalc := boolArg(args, "recalculateSubmitted", false)
			reason := strArg(args, "reason")

			waiveText := "免除逾期扣分"
			if !waive {
				waiveText = "保留逾期扣分规则"
			}
			recalcText := "不重算已提交记录"
			if recalc {
				recalcText = "重算已交逾期记录并恢复扣分"
			}
			items := []ResultCardItem{
				{
					ID:       asgID,
					Title:    fmt.Sprintf("为 %d 名学生设置个人延期", len(sids)),
					Subtitle: fmt.Sprintf("新截止时间：%s · %s · %s", extDue, waiveText, recalcText),
					Badge:    "pending_confirmation",
				},
			}
			if reason != "" {
				items = append(items, ResultCardItem{
					ID:       "extension_reason",
					Title:    "延期原因",
					Subtitle: reason,
					Badge:    "说明",
				})
			}
			return ConfirmationPreview{
				Title:   fmt.Sprintf("确认授予作业延期（%d 名学生）", len(sids)),
				Summary: fmt.Sprintf("将为作业 %s 下的 %d 名学生延长截止时间至 %s（%s，%s），并向学生及家长发送温和通知，确认前不会落库。", asgID, len(sids), extDue, waiveText, recalcText),
				Metrics: []ResultCardMetric{
					{Label: "受影响学生", Value: len(sids), Unit: "人"},
					{Label: "新截止时间", Value: extDue},
					{Label: "逾期扣分", Value: waiveText},
				},
				Items: items,
			}, nil
		},
		Execute: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) (ToolHandlerResult, error) {
			if execCtx.Services == nil || execCtx.Services.AssignmentSvc == nil {
				return ToolHandlerResult{}, NewGuardError(http.StatusServiceUnavailable, "SERVICE_UNAVAILABLE", "作业延期服务暂不可用")
			}
			asgID := strArg(args, "assignmentId")
			waive := boolArg(args, "waiveLatePenalty", true)
			recalc := boolArg(args, "recalculateSubmitted", false)
			res, err := execCtx.Services.AssignmentSvc.UpsertAssignmentExtensions(ctx, execCtx.User, asgID, service.UpsertAssignmentExtensionsInput{
				StudentIDs:           strSliceArg(args, "studentIds"),
				ExtendedDueAt:        strArg(args, "extendedDueAt"),
				WaiveLatePenalty:     &waive,
				Reason:               strArg(args, "reason"),
				RecalculateSubmitted: recalc,
			})
			if err != nil {
				return ToolHandlerResult{}, err
			}
			updatedCount := mapInt(res, "updatedCount")
			recalcCount := mapInt(res, "recalculatedCount")
			restoredTotal, _ := toFloat64(res["restoredPenaltyTotal"])
			titleZh := fallbackText(mapStr(res, "titleZh"), asgID)
			extDue := strArg(args, "extendedDueAt")
			return ToolHandlerResult{
				CardType: "assignment",
				Title:    fmt.Sprintf("作业延期已生效：%s", titleZh),
				Summary:  fmt.Sprintf("已为 %d 名学生延长作业《%s》截止时间至 %s，重算已交逾期记录 %d 份。", updatedCount, titleZh, extDue, recalcCount),
				Metrics: []ResultCardMetric{
					{Label: "已延期人数", Value: updatedCount, Unit: "人", Tone: "success"},
					{Label: "重算已交记录", Value: recalcCount, Unit: "份"},
					{Label: "恢复逾期扣分", Value: restoredTotal, Unit: "分"},
				},
				Data: res,
			}, nil
		},
	}
}

func revokeAssignmentExtensionsTool() *ToolDefinition {
	return &ToolDefinition{
		Name:         "revoke_assignment_extensions",
		Description:  "撤销指定作业下部分学生的个人截止时间延期，恢复为作业全局截止时间；绝不会静默改写已评分成绩。需人工二次确认。",
		Category:     CategoryAssignmentGrading,
		AllowedRoles: []string{"teacher", "admin"},
		RiskLevel:    RiskWrite,
		InputSchema: JSONSchema{
			Type:                 "object",
			AdditionalProperties: new(false),
			Required:             []string{"assignmentId", "studentIds"},
			Properties: map[string]*JSONSchema{
				"assignmentId": {Type: "string", MinLength: new(1), MaxLength: new(64), Description: "作业 ID"},
				"studentIds":   {Type: "array", MinItems: new(1), MaxItems: new(200), Items: &JSONSchema{Type: "string", MinLength: new(1), MaxLength: new(64)}, Description: "需要撤销延期的学生 ID 列表"},
			},
		},
		Guard: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) error {
			if len(strSliceArg(args, "studentIds")) == 0 {
				return NewGuardError(http.StatusBadRequest, "VALIDATION_ERROR", "studentIds must contain at least one student")
			}
			return assertTeacherOwnsAssignment(ctx, execCtx, strArg(args, "assignmentId"))
		},
		BuildConfirmationPreview: func(_ context.Context, args map[string]any, _ *ToolExecutionContext) (ConfirmationPreview, error) {
			asgID := fallbackText(strArg(args, "assignmentId"), "指定作业")
			sids := strSliceArg(args, "studentIds")
			return ConfirmationPreview{
				Title:   fmt.Sprintf("确认撤销 %d 名学生的作业延期", len(sids)),
				Summary: fmt.Sprintf("将撤销作业 %s 下 %d 名学生的个人延期设置并恢复全局截止时间。注意：此操作不会静默改写已评分成绩，确认前不会落库。", asgID, len(sids)),
				Metrics: []ResultCardMetric{
					{Label: "撤销人数", Value: len(sids), Unit: "人"},
					{Label: "已评分成绩保护", Value: "原样保留", Tone: "success"},
				},
				Items: []ResultCardItem{
					{
						ID:       asgID,
						Title:    fmt.Sprintf("撤销 %d 名学生的个人延期", len(sids)),
						Subtitle: "恢复作业全局截止时间；已批改提交的分数将原样保留，不会被静默扣分或改写。",
						Badge:    "pending_confirmation",
					},
				},
			}, nil
		},
		Execute: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) (ToolHandlerResult, error) {
			if execCtx.Services == nil || execCtx.Services.AssignmentSvc == nil {
				return ToolHandlerResult{}, NewGuardError(http.StatusServiceUnavailable, "SERVICE_UNAVAILABLE", "作业延期服务暂不可用")
			}
			asgID := strArg(args, "assignmentId")
			res, err := execCtx.Services.AssignmentSvc.RevokeAssignmentExtensions(ctx, execCtx.User, asgID, strSliceArg(args, "studentIds"))
			if err != nil {
				return ToolHandlerResult{}, err
			}
			revokedCount := mapInt(res, "revokedCount")
			preservedGraded := mapInt(res, "preservedGradedCount")
			titleZh := fallbackText(mapStr(res, "titleZh"), asgID)
			return ToolHandlerResult{
				CardType: "assignment",
				Title:    fmt.Sprintf("作业延期已撤销：%s", titleZh),
				Summary:  fmt.Sprintf("已撤销 %d 名学生的个人延期，保留已评分成绩 %d 份（未改写分数）。", revokedCount, preservedGraded),
				Metrics: []ResultCardMetric{
					{Label: "已撤销人数", Value: revokedCount, Unit: "人", Tone: "success"},
					{Label: "保留已评成绩", Value: preservedGraded, Unit: "份", Tone: "success"},
				},
				Data: res,
			}, nil
		},
	}
}
