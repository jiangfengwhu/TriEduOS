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

// TeacherWorkflowTools exposes the Wave 1 teacher workflow capabilities
// (student 360 profile, per-question analytics, school question bank,
// personal comment templates, and class gradebook weights) to the Agent runtime.
// All tools strictly delegate to TeacherWorkflowService for RBAC, class ownership,
// enrollment, and school isolation checks.
func TeacherWorkflowTools() []*ToolDefinition {
	return []*ToolDefinition{
		getStudentProfile360Tool(),
		getAssignmentQuestionAnalyticsTool(),
		searchSchoolQuestionBankTool(),
		listTeacherCommentTemplatesTool(),
		getClassGradebookWeightsTool(),
		collectQuestionsToBankTool(),
		createTeacherCommentTemplateTool(),
		updateClassGradebookWeightsTool(),
	}
}

func requireTeacherWorkflowService(execCtx *ToolExecutionContext) (*service.TeacherWorkflowService, error) {
	if execCtx == nil || execCtx.Services == nil || execCtx.Services.TeacherWorkflowSvc == nil {
		return nil, NewGuardError(http.StatusServiceUnavailable, "SERVICE_UNAVAILABLE", "Teacher workflow service is not configured")
	}
	return execCtx.Services.TeacherWorkflowSvc, nil
}

func getStudentProfile360Tool() *ToolDefinition {
	return &ToolDefinition{
		Name:         "get_student_profile_360",
		Description:  "查询指定班级内单个学生的 360° 学情画像（近期成绩与班均对比、考勤统计、待攻克错题、知识图谱薄弱节点与关联家长信息）。",
		Category:     CategoryAssignmentGrading,
		AllowedRoles: []string{"teacher", "admin"},
		RiskLevel:    RiskRead,
		InputSchema: JSONSchema{
			Type:                 "object",
			AdditionalProperties: new(false),
			Required:             []string{"classId", "studentId"},
			Properties: map[string]*JSONSchema{
				"classId":   {Type: "string", MinLength: new(1), MaxLength: new(64), Description: "班级 ID"},
				"studentId": {Type: "string", MinLength: new(1), MaxLength: new(64), Description: "学生用户 ID"},
			},
		},
		Guard: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) error {
			classID := strArg(args, "classId")
			if classID == "" {
				return NewGuardError(http.StatusBadRequest, "VALIDATION_ERROR", "classId is required")
			}
			if strArg(args, "studentId") == "" {
				return NewGuardError(http.StatusBadRequest, "VALIDATION_ERROR", "studentId is required")
			}
			return AssertTeacherOwnsClass(ctx, execCtx, classID)
		},
		Execute: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) (ToolHandlerResult, error) {
			twSvc, err := requireTeacherWorkflowService(execCtx)
			if err != nil {
				return ToolHandlerResult{}, err
			}
			classID := strArg(args, "classId")
			studentID := strArg(args, "studentId")
			profile, err := twSvc.GetStudentProfile360(ctx, execCtx.User, classID, studentID)
			if err != nil {
				return ToolHandlerResult{}, err
			}

			studentMap, _ := profile["student"].(map[string]any)
			stuName := mapStr(studentMap, "displayName")
			if stuName == "" {
				stuName = studentID
			}
			className := mapStr(profile, "className")
			recentScores, _ := profile["recentScores"].([]map[string]any)
			mistakes, _ := profile["mistakes"].([]map[string]any)
			kgMap, _ := profile["knowledgeGraph"].(map[string]any)
			weakNodes, _ := kgMap["weakNodes"].([]map[string]any)
			attMap, _ := profile["attendance"].(map[string]any)
			attSummary, _ := attMap["summary"].(map[string]int)

			items := make([]ResultCardItem, 0, len(weakNodes)+len(mistakes))
			for _, wn := range weakNodes {
				if len(items) >= 6 {
					break
				}
				name := mapStr(wn, "nameZh")
				if name == "" {
					name = mapStr(wn, "titleZh")
				}
				pKnow, _ := toFloat64(wn["pKnow"])
				items = append(items, ResultCardItem{
					ID:       mapStr(wn, "id"),
					Title:    name,
					Subtitle: fmt.Sprintf("掌握度 %.0f%% · %s", pKnow, mapStr(wn, "masteryBand")),
					Badge:    "薄弱节点",
					Meta:     wn,
				})
			}
			for _, m := range mistakes {
				if len(items) >= 10 {
					break
				}
				items = append(items, ResultCardItem{
					ID:       mapStr(m, "id"),
					Title:    fmt.Sprintf("[%s] %s", mapStr(m, "subject"), mapStr(m, "knowledgePoint")),
					Subtitle: textutil.TruncateRunes(mapStr(m, "questionText"), 60),
					Badge:    mapStr(m, "masteryStatus"),
					Meta:     m,
				})
			}

			absentCnt := 0
			lateCnt := 0
			if attSummary != nil {
				absentCnt = attSummary["absent"]
				lateCnt = attSummary["late"]
			}

			artifact := BuildStudentProfile360Payload(classID, className, studentID, stuName, profile, execCtx.User.Role)
			citations := []CitationItem{{
				EntityType: "student",
				EntityID:   studentID,
				Label:      stuName,
				Sublabel:   fmt.Sprintf("%s · 360° 学情画像", fallbackText(className, classID)),
				Snippet:    fmt.Sprintf("近期作业 %d 次，未攻克错题 %d 道，薄弱知识点 %d 个", len(recentScores), len(mistakes), len(weakNodes)),
				TargetTab:  resolveCitationTargetTab(execCtx.User.Role, "student"),
				ClassID:    classID,
				StudentID:  studentID,
				ToolName:   "get_student_profile_360",
			}}

			return ToolHandlerResult{
				SchemaVersion: artifact.SchemaVersion,
				CardType:      "student_profile_360",
				UIComponent:   artifact.UIComponent,
				Title:         fmt.Sprintf("%s · 学生 360° 学情画像", stuName),
				Summary: fmt.Sprintf(
					"班级 %s：近期作业 %d 次、未攻克错题 %d 道、知识图谱薄弱节点 %d 个，考勤迟到 %d 次 / 缺勤 %d 次。",
					className, len(recentScores), len(mistakes), len(weakNodes), lateCnt, absentCnt,
				),
				Metrics: []ResultCardMetric{
					{Label: "近期作业", Value: len(recentScores)},
					{Label: "待攻克错题", Value: len(mistakes)},
					{Label: "薄弱知识点", Value: len(weakNodes)},
					{Label: "迟到/缺勤", Value: fmt.Sprintf("%d/%d", lateCnt, absentCnt)},
				},
				Items:         items,
				Actions:       artifact.Actions,
				FollowUpChips: artifact.FollowUpChips,
				UIPayload:     artifact.UIPayload,
				Data:          profile,
				Citations:     citations,
			}, nil
		},
	}
}

func getAssignmentQuestionAnalyticsTool() *ToolDefinition {
	return &ToolDefinition{
		Name:         "get_assignment_question_analytics",
		Description:  "分析指定作业的逐题得分率、客观题选项分布、最高频混淆干扰项及主观题典型错因（按得分率从低到高排序）。",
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
		Execute: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) (ToolHandlerResult, error) {
			twSvc, err := requireTeacherWorkflowService(execCtx)
			if err != nil {
				return ToolHandlerResult{}, err
			}
			assignmentID := strArg(args, "assignmentId")
			analytics, err := twSvc.GetAssignmentQuestionAnalytics(ctx, execCtx.User, assignmentID)
			if err != nil {
				return ToolHandlerResult{}, err
			}

			titleZh := mapStr(analytics, "titleZh")
			if titleZh == "" {
				titleZh = assignmentID
			}
			totalSubs := mapInt(analytics, "totalSubmissions")
			questions, _ := analytics["questions"].([]service.QuestionAnalyticsItem)
			kps, _ := analytics["knowledgePoints"].([]string)

			items := make([]ResultCardItem, 0, len(questions))
			lowScoreQuestions := 0
			weakPrompts := make([]string, 0, 4)
			for _, q := range questions {
				rateText := "暂无评分"
				if q.ScoreRate != nil {
					rateText = fmt.Sprintf("得分率 %.1f%%", *q.ScoreRate)
					if *q.ScoreRate < 60 {
						lowScoreQuestions++
						if len(weakPrompts) < 4 {
							weakPrompts = append(weakPrompts, fmt.Sprintf("第%d题（%.0f%%）：%s", q.Index, *q.ScoreRate, textutil.TruncateRunes(q.Prompt, 40)))
						}
					}
				}
				extra := ""
				if q.MostConfusingDistractor != nil && *q.MostConfusingDistractor != "" {
					extra = fmt.Sprintf(" · 最高频干扰项 %s", *q.MostConfusingDistractor)
				} else if len(q.SubjectiveErrorSummary) > 0 {
					extra = fmt.Sprintf(" · 典型错因：%s", strings.Join(q.SubjectiveErrorSummary[:min(2, len(q.SubjectiveErrorSummary))], "；"))
				}
				items = append(items, ResultCardItem{
					ID:       q.QuestionID,
					Title:    fmt.Sprintf("第 %d 题：%s", q.Index, textutil.TruncateRunes(q.Prompt, 48)),
					Subtitle: fmt.Sprintf("%s（作答 %d/%d）%s", rateText, q.AnsweredCount, q.TotalSubmissions, extra),
					Badge:    q.Type,
					Meta: map[string]any{
						"questionId":              q.QuestionID,
						"index":                   q.Index,
						"scoreRate":               q.ScoreRate,
						"lowScoreRate":            q.LowScoreRate,
						"mostConfusingDistractor": q.MostConfusingDistractor,
					},
				})
			}

			truncatedItems, total, truncated := TruncateItems(items, execCtx.MaxListItems)
			tCopy := total

			artifact := BuildQuestionAnalyticsPayload(
				assignmentID,
				mapStr(analytics, "classId"),
				titleZh,
				totalSubs,
				questions,
				kps,
				execCtx.User.Role,
			)
			_ = weakPrompts

			return ToolHandlerResult{
				SchemaVersion: artifact.SchemaVersion,
				CardType:      "question_analytics",
				UIComponent:   artifact.UIComponent,
				Title:         fmt.Sprintf("逐题学情分析：%s", titleZh),
				Summary:       fmt.Sprintf("共统计 %d 份提交、%d 道题目，其中 %d 道题目得分率低于 60%%，已按薄弱程度升序排列。", totalSubs, len(questions), lowScoreQuestions),
				Metrics: []ResultCardMetric{
					{Label: "有效提交", Value: totalSubs},
					{Label: "题目总数", Value: len(questions)},
					{Label: "薄弱题数(<60%)", Value: lowScoreQuestions},
				},
				Items:         truncatedItems,
				Actions:       artifact.Actions,
				FollowUpChips: artifact.FollowUpChips,
				TotalCount:    &tCopy,
				Truncated:     truncated,
				UIPayload:     artifact.UIPayload,
				Data:          analytics,
			}, nil
		},
	}
}

func searchSchoolQuestionBankTool() *ToolDefinition {
	return &ToolDefinition{
		Name:         "search_school_question_bank",
		Description:  "检索本校校本题库中的题目，支持按学科、难度、题型、知识点和关键词筛选，用于组卷出题或讲评备课。",
		Category:     CategoryKnowledgeCourseware,
		AllowedRoles: []string{"teacher", "admin"},
		RiskLevel:    RiskRead,
		InputSchema: JSONSchema{
			Type:                 "object",
			AdditionalProperties: new(false),
			Properties: map[string]*JSONSchema{
				"subjectCode":    {Type: "string", MaxLength: new(40), Description: "学科代码（如 math、english、physics）"},
				"difficulty":     {Type: "string", Enum: []any{"easy", "medium", "hard"}, Description: "难度筛选"},
				"questionType":   {Type: "string", MaxLength: new(40), Description: "题型筛选（如 multiple-choice、short-answer、problem-solving）"},
				"knowledgePoint": {Type: "string", MaxLength: new(120), Description: "知识点关键词"},
				"q":              {Type: "string", MaxLength: new(120), Description: "题干全文检索关键词"},
				"limit":          {Type: "integer", Minimum: new(1.0), Maximum: new(50.0), Description: "返回条数上限"},
			},
		},
		Execute: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) (ToolHandlerResult, error) {
			twSvc, err := requireTeacherWorkflowService(execCtx)
			if err != nil {
				return ToolHandlerResult{}, err
			}
			limit := min(intArg(args, "limit", execCtx.MaxListItems), execCtx.MaxListItems)
			list, err := twSvc.ListSchoolQuestions(ctx, execCtx.User, repository.SchoolQuestionFilter{
				SubjectCode:    strArg(args, "subjectCode"),
				Difficulty:     strArg(args, "difficulty"),
				QuestionType:   strArg(args, "questionType"),
				KnowledgePoint: strArg(args, "knowledgePoint"),
				Q:              strArg(args, "q"),
			})
			if err != nil {
				return ToolHandlerResult{}, err
			}

			mapped := make([]ResultCardItem, 0, len(list))
			for _, q := range list {
				kpText := strings.Join(q.KnowledgePoints, " / ")
				if kpText == "" {
					kpText = q.SubjectCode
				}
				mapped = append(mapped, ResultCardItem{
					ID:       q.ID,
					Title:    textutil.TruncateRunes(q.Prompt, 64),
					Subtitle: fmt.Sprintf("%s · 难度 %s · 复用 %d 次", kpText, q.Difficulty, q.UsageCount),
					Badge:    q.QuestionType,
					Meta: map[string]any{
						"id":              q.ID,
						"subjectCode":     q.SubjectCode,
						"difficulty":      q.Difficulty,
						"knowledgePoints": q.KnowledgePoints,
						"answerKey":       q.AnswerKey,
					},
				})
			}
			items, total, truncated := TruncateItems(mapped, limit)
			tCopy := total
			filters := map[string]any{
				"subjectCode":    strArg(args, "subjectCode"),
				"difficulty":     strArg(args, "difficulty"),
				"questionType":   strArg(args, "questionType"),
				"knowledgePoint": strArg(args, "knowledgePoint"),
				"q":              strArg(args, "q"),
			}
			artifact := BuildQuestionBankPayload(filters, list[:min(len(list), limit)], total, execCtx.User.Role)
			return ToolHandlerResult{
				SchemaVersion: artifact.SchemaVersion,
				CardType:      "question_bank",
				UIComponent:   artifact.UIComponent,
				Title:         "校本题库检索结果",
				Summary:       fmt.Sprintf("在校本题库中共检索到 %d 道符合条件的题目。", total),
				Metrics: []ResultCardMetric{
					{Label: "匹配题数", Value: total},
					{Label: "当前展示", Value: len(items)},
				},
				Items:         items,
				Actions:       artifact.Actions,
				FollowUpChips: artifact.FollowUpChips,
				TotalCount:    &tCopy,
				Truncated:     truncated,
				UIPayload:     artifact.UIPayload,
				Data:          map[string]any{"questions": list[:min(len(list), limit)], "totalCount": total},
			}, nil
		},
	}
}

func listTeacherCommentTemplatesTool() *ToolDefinition {
	return &ToolDefinition{
		Name:         "list_teacher_comment_templates",
		Description:  "查询当前教师个人高频评语库模板，按置顶与使用频次排序，用于作业批改快速复用。",
		Category:     CategoryAssignmentGrading,
		AllowedRoles: []string{"teacher", "admin"},
		RiskLevel:    RiskRead,
		InputSchema: JSONSchema{
			Type:                 "object",
			AdditionalProperties: new(false),
			Properties: map[string]*JSONSchema{
				"category": {Type: "string", MaxLength: new(40), Description: "按分类筛选（可选）"},
			},
		},
		Execute: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) (ToolHandlerResult, error) {
			twSvc, err := requireTeacherWorkflowService(execCtx)
			if err != nil {
				return ToolHandlerResult{}, err
			}
			catFilter := strings.ToLower(strArg(args, "category"))
			list, err := twSvc.ListCommentTemplates(ctx, execCtx.User)
			if err != nil {
				return ToolHandlerResult{}, err
			}
			mapped := make([]ResultCardItem, 0, len(list))
			for _, item := range list {
				if catFilter != "" && strings.ToLower(item.Category) != catFilter {
					continue
				}
				badge := item.Category
				if item.IsPinned {
					badge = "置顶 · " + item.Category
				}
				mapped = append(mapped, ResultCardItem{
					ID:       item.ID,
					Title:    textutil.TruncateRunes(item.Content, 72),
					Subtitle: fmt.Sprintf("分类：%s · 已使用 %d 次", item.Category, item.UsageCount),
					Badge:    badge,
				})
			}
			items, total, truncated := TruncateItems(mapped, execCtx.MaxListItems)
			tCopy := total
			return ToolHandlerResult{
				CardType: "comment_templates",
				Title:    "教师高频评语库",
				Summary:  fmt.Sprintf("共找到 %d 条个人评语模板。", total),
				Metrics: []ResultCardMetric{
					{Label: "模板总数", Value: total},
				},
				Items:      items,
				TotalCount: &tCopy,
				Truncated:  truncated,
				Data:       map[string]any{"templates": list, "totalCount": total},
			}, nil
		},
	}
}

func getClassGradebookWeightsTool() *ToolDefinition {
	return &ToolDefinition{
		Name:         "get_class_gradebook_weights",
		Description:  "查询指定班级的成绩册加权配置（各类别权重占比及缺失类别处理策略）。",
		Category:     CategoryAssignmentGrading,
		AllowedRoles: []string{"teacher", "admin"},
		RiskLevel:    RiskRead,
		InputSchema: JSONSchema{
			Type:                 "object",
			AdditionalProperties: new(false),
			Required:             []string{"classId"},
			Properties: map[string]*JSONSchema{
				"classId": {Type: "string", MinLength: new(1), MaxLength: new(64), Description: "班级 ID"},
			},
		},
		Guard: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) error {
			classID := strArg(args, "classId")
			if classID == "" {
				return NewGuardError(http.StatusBadRequest, "VALIDATION_ERROR", "classId is required")
			}
			return AssertCanReadClass(ctx, execCtx, classID)
		},
		Execute: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) (ToolHandlerResult, error) {
			twSvc, err := requireTeacherWorkflowService(execCtx)
			if err != nil {
				return ToolHandlerResult{}, err
			}
			classID := strArg(args, "classId")
			rec, err := twSvc.GetClassGradebookWeights(ctx, execCtx.User, classID)
			if err != nil {
				return ToolHandlerResult{}, err
			}

			items := make([]ResultCardItem, 0, len(rec.Weights))
			parts := make([]string, 0, len(rec.Weights))
			for k, v := range rec.Weights {
				items = append(items, ResultCardItem{
					ID:       k,
					Title:    k,
					Subtitle: fmt.Sprintf("权重 %.1f%%", v),
					Badge:    fmt.Sprintf("%.0f%%", v),
				})
				parts = append(parts, fmt.Sprintf("%s=%.0f%%", k, v))
			}

			return ToolHandlerResult{
				CardType: "gradebook_weights",
				Title:    "班级成绩册权重配置",
				Summary:  fmt.Sprintf("班级 %s 当前权重：%s（缺失策略：%s）。", classID, strings.Join(parts, "，"), rec.MissingCategoryPolicy),
				Metrics: []ResultCardMetric{
					{Label: "权重类别数", Value: len(rec.Weights)},
					{Label: "缺失处理", Value: rec.MissingCategoryPolicy},
				},
				Items: items,
				Actions: []ResultCardAction{
					{
						ID:      "open-gradebook",
						Label:   "前往成绩册调整",
						Kind:    "navigate",
						Payload: map[string]any{"tab": "gradebook", "classId": classID},
					},
				},
				Data: rec,
			}, nil
		},
	}
}

func collectQuestionsToBankTool() *ToolDefinition {
	return &ToolDefinition{
		Name:                 "collect_questions_to_bank",
		Description:          "将指定作业中的题目一键沉淀收录至本校校本题库（写操作，需教师确认）。",
		Category:             CategoryKnowledgeCourseware,
		AllowedRoles:         []string{"teacher", "admin"},
		RiskLevel:            RiskWrite,
		RequiresConfirmation: true,
		InputSchema: JSONSchema{
			Type:                 "object",
			AdditionalProperties: new(false),
			Required:             []string{"assignmentId"},
			Properties: map[string]*JSONSchema{
				"assignmentId":    {Type: "string", MinLength: new(1), MaxLength: new(64), Description: "来源作业 ID"},
				"subjectCode":     {Type: "string", MaxLength: new(40), Description: "学科代码（如 math、english）"},
				"difficulty":      {Type: "string", Enum: []any{"easy", "medium", "hard"}, Description: "默认题目难度"},
				"gradeLevel":      {Type: "integer", Minimum: new(1.0), Maximum: new(12.0), Description: "适用年级"},
				"knowledgePoints": {Type: "array", Items: &JSONSchema{Type: "string"}, Description: "关联知识点列表"},
			},
		},
		BuildConfirmationPreview: func(_ context.Context, args map[string]any, _ *ToolExecutionContext) (ConfirmationPreview, error) {
			aid := strArg(args, "assignmentId")
			subj := fallbackText(strArg(args, "subjectCode"), "自动识别学科")
			diff := fallbackText(strArg(args, "difficulty"), "默认难度")
			kps := strSliceArg(args, "knowledgePoints")
			kpSummary := "按作业原题知识点归类"
			if len(kps) > 0 {
				kpSummary = "知识点：" + strings.Join(kps, "、")
			}
			return ConfirmationPreview{
				Title:   fmt.Sprintf("确认收录作业 %s 题目至校本题库", aid),
				Summary: fmt.Sprintf("将从作业 %s 批量提取题目并沉淀至本校校本题库（学科：%s，难度：%s，%s），确认前不会写入数据库。", aid, subj, diff, kpSummary),
			}, nil
		},
		Execute: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) (ToolHandlerResult, error) {
			twSvc, err := requireTeacherWorkflowService(execCtx)
			if err != nil {
				return ToolHandlerResult{}, err
			}
			var gradePtr *int
			if _, hasGrade := args["gradeLevel"]; hasGrade {
				g := intArg(args, "gradeLevel", 0)
				if g > 0 {
					gradePtr = &g
				}
			}
			created, err := twSvc.CollectQuestionsFromAssignment(ctx, execCtx.User, service.CollectFromAssignmentInput{
				AssignmentID:    strArg(args, "assignmentId"),
				SubjectCode:     strArg(args, "subjectCode"),
				Difficulty:      strArg(args, "difficulty"),
				GradeLevel:      gradePtr,
				KnowledgePoints: strSliceArg(args, "knowledgePoints"),
			})
			if err != nil {
				return ToolHandlerResult{}, err
			}
			return ToolHandlerResult{
				CardType: "question_bank",
				Title:    "题目已收录至校本题库",
				Summary:  fmt.Sprintf("已成功从作业 %s 收录 %d 道题目至本校校本题库。", strArg(args, "assignmentId"), len(created)),
				Metrics: []ResultCardMetric{
					{Label: "新增题目数", Value: len(created)},
				},
				Data: map[string]any{"questions": created, "count": len(created)},
			}, nil
		},
	}
}

func createTeacherCommentTemplateTool() *ToolDefinition {
	return &ToolDefinition{
		Name:                 "create_teacher_comment_template",
		Description:          "为当前教师新增一条高频批改评语模板（写操作，需教师确认）。",
		Category:             CategoryAssignmentGrading,
		AllowedRoles:         []string{"teacher", "admin"},
		RiskLevel:            RiskWrite,
		RequiresConfirmation: true,
		InputSchema: JSONSchema{
			Type:                 "object",
			AdditionalProperties: new(false),
			Required:             []string{"content"},
			Properties: map[string]*JSONSchema{
				"category": {Type: "string", MaxLength: new(40), Description: "评语分类（如 praise、correction、general）"},
				"content":  {Type: "string", MinLength: new(1), MaxLength: new(500), Description: "评语正文内容"},
				"isPinned": {Type: "boolean", Description: "是否置顶展示"},
			},
		},
		BuildConfirmationPreview: func(_ context.Context, args map[string]any, _ *ToolExecutionContext) (ConfirmationPreview, error) {
			cat := fallbackText(strArg(args, "category"), "general")
			content := textutil.TruncateRunes(strArg(args, "content"), 64)
			pinText := "常规展示"
			if boolArg(args, "isPinned", false) {
				pinText = "置顶展示"
			}
			return ConfirmationPreview{
				Title:   fmt.Sprintf("确认新增「%s」评语模板", cat),
				Summary: fmt.Sprintf("将在个人高频评语库中新增模板（%s）：「%s」，确认前不会落库。", pinText, content),
			}, nil
		},
		Execute: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) (ToolHandlerResult, error) {
			twSvc, err := requireTeacherWorkflowService(execCtx)
			if err != nil {
				return ToolHandlerResult{}, err
			}
			pinned := boolArg(args, "isPinned", false)
			created, err := twSvc.CreateCommentTemplate(ctx, execCtx.User, service.CommentTemplateInput{
				Category: strArg(args, "category"),
				Content:  strArg(args, "content"),
				IsPinned: &pinned,
			})
			if err != nil {
				return ToolHandlerResult{}, err
			}
			return ToolHandlerResult{
				CardType: "comment_templates",
				Title:    "已新增个人评语模板",
				Summary:  fmt.Sprintf("已保存评语模板（分类：%s）：%s", created.Category, textutil.TruncateRunes(created.Content, 48)),
				Data:     created,
			}, nil
		},
	}
}

func updateClassGradebookWeightsTool() *ToolDefinition {
	return &ToolDefinition{
		Name:                 "update_class_gradebook_weights",
		Description:          "调整指定班级的成绩册加权配置（权重总和须为 100%，写操作，需教师确认）。",
		Category:             CategoryAssignmentGrading,
		AllowedRoles:         []string{"teacher", "admin"},
		RiskLevel:            RiskWrite,
		RequiresConfirmation: true,
		InputSchema: JSONSchema{
			Type:                 "object",
			AdditionalProperties: new(false),
			Required:             []string{"classId", "weights"},
			Properties: map[string]*JSONSchema{
				"classId": {Type: "string", MinLength: new(1), MaxLength: new(64), Description: "班级 ID"},
				"weights": {
					Type:        "object",
					Description: "各类别权重映射（例如 {\"homework\": 40, \"quiz\": 30, \"exam\": 30}，总和须等于 100）",
				},
				"missingCategoryPolicy": {
					Type:        "string",
					Enum:        []any{"normalize", "zero"},
					Description: "缺失类别处理策略（normalize=按已有类别归一化，zero=按 0 分计入）",
				},
			},
		},
		Guard: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) error {
			classID := strArg(args, "classId")
			if classID == "" {
				return NewGuardError(http.StatusBadRequest, "VALIDATION_ERROR", "classId is required")
			}
			return AssertTeacherOwnsClass(ctx, execCtx, classID)
		},
		BuildConfirmationPreview: func(_ context.Context, args map[string]any, _ *ToolExecutionContext) (ConfirmationPreview, error) {
			classID := strArg(args, "classId")
			policy := fallbackText(strArg(args, "missingCategoryPolicy"), "normalize")
			parts := make([]string, 0, 4)
			if rawWeights, ok := args["weights"].(map[string]any); ok {
				for k, v := range rawWeights {
					if f, ok := toFloat64(v); ok {
						parts = append(parts, fmt.Sprintf("%s=%.0f%%", k, f))
					}
				}
			}
			weightsDesc := "自定义类别权重"
			if len(parts) > 0 {
				weightsDesc = strings.Join(parts, "、")
			}
			return ConfirmationPreview{
				Title:   fmt.Sprintf("确认更新班级 %s 成绩册权重", classID),
				Summary: fmt.Sprintf("将把班级 %s 的成绩册加权配置调整为 %s（缺失类别策略：%s），确认后将立即影响加权总分计算。", classID, weightsDesc, policy),
			}, nil
		},
		Execute: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) (ToolHandlerResult, error) {
			twSvc, err := requireTeacherWorkflowService(execCtx)
			if err != nil {
				return ToolHandlerResult{}, err
			}
			classID := strArg(args, "classId")
			rawWeights, _ := args["weights"].(map[string]any)
			weights := make(map[string]float64, len(rawWeights))
			for k, v := range rawWeights {
				if f, ok := toFloat64(v); ok {
					weights[k] = f
				}
			}
			updated, err := twSvc.UpdateClassGradebookWeights(ctx, execCtx.User, classID, service.UpdateGradebookWeightsInput{
				Weights:               weights,
				MissingCategoryPolicy: strArg(args, "missingCategoryPolicy"),
			})
			if err != nil {
				return ToolHandlerResult{}, err
			}
			return ToolHandlerResult{
				CardType: "gradebook_weights",
				Title:    "班级成绩册权重已更新",
				Summary:  fmt.Sprintf("已更新班级 %s 的成绩册权重配置（缺失策略：%s）。", classID, updated.MissingCategoryPolicy),
				Actions: []ResultCardAction{
					{
						ID:      "view-updated-gradebook",
						Label:   "前往成绩册查看",
						Kind:    "navigate",
						Payload: map[string]any{"tab": "gradebook", "classId": classID},
					},
				},
				Data: updated,
			}, nil
		},
	}
}
