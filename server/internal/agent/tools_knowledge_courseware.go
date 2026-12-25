package agent

import (
	"context"
	"fmt"
	"math"
	"sort"
	"strings"

	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
)

func KnowledgeCoursewareTools() []*ToolDefinition {
	return []*ToolDefinition{
		queryStudentKnowledgeGraphTool(),
		searchTextbookCurriculumTool(),
		searchCoursewareDocumentsTool(),
		createAndSaveLessonPlanTool(),
	}
}

func queryStudentKnowledgeGraphTool() *ToolDefinition {
	return &ToolDefinition{
		Name:         "query_student_knowledge_graph",
		Description:  "查询学生 BKT 知识图谱掌握度，并可按知识点或难度检索配套 OER 开放练习题。",
		Category:     CategoryKnowledgeCourseware,
		AllowedRoles: []string{"student", "parent", "teacher", "admin"},
		RiskLevel:    RiskRead,
		InputSchema: JSONSchema{
			Type:                 "object",
			AdditionalProperties: BoolPtr(false),
			Properties: map[string]*JSONSchema{
				"studentId":           {Type: "string", MinLength: IntPtr(1), MaxLength: IntPtr(64), Description: "目标学生 ID（学生本人可省略；家长/教师/管理员需指定有权限查看的学生 ID）"},
				"subjectCode":         {Type: "string", MinLength: IntPtr(1), MaxLength: IntPtr(32), Description: "学科代码，如 math、physics"},
				"includeOerQuestions": {Type: "boolean", Description: "是否同时检索配套 OER 练习题"},
				"difficulty":          {Type: "string", Enum: []any{"easy", "medium", "hard"}, Description: "OER 题目难度筛选"},
				"knowledgeNodeId":     {Type: "string", MinLength: IntPtr(1), MaxLength: IntPtr(64), Description: "按知识点 ID 筛选 OER 题目"},
			},
		},
		Guard: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) error {
			_, err := AssertStudentTargetAccess(ctx, execCtx, strArg(args, "studentId"))
			return err
		},
		Execute: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) (ToolHandlerResult, error) {
			targetStudent, err := AssertStudentTargetAccess(ctx, execCtx, strArg(args, "studentId"))
			if err != nil {
				return ToolHandlerResult{}, err
			}
			subjectCode := strArg(args, "subjectCode")
			graph, err := execCtx.Services.TextbookSvc.GetStudentKnowledgeGraph(ctx, targetStudent, subjectCode)
			if err != nil {
				return ToolHandlerResult{}, err
			}

			includeOER := boolArg(args, "includeOerQuestions", false)
			var oerQuestions any = []any{}
			oerCount := 0
			if includeOER {
				qs, qErr := execCtx.Services.TextbookSvc.ListOERQuestions(
					ctx,
					subjectCode,
					strArg(args, "difficulty"),
					strArg(args, "knowledgeNodeId"),
				)
				if qErr == nil {
					oerCount = len(qs)
					if len(qs) > execCtx.MaxListItems {
						oerQuestions = qs[:execCtx.MaxListItems]
					} else {
						oerQuestions = qs
					}
				}
			}

			rawNodes, _ := toAnySlice(graph["nodes"])
			type nodeInfo struct {
				raw          map[string]any
				id           string
				nameZh       string
				subjectZh    string
				pKnow        float64
				masteryBand  string
				mistakeCount int
				attempts     int
			}
			nodes := make([]nodeInfo, 0, len(rawNodes))
			for _, rn := range rawNodes {
				m, ok := convertStructOrMap(rn)
				if !ok {
					continue
				}
				pk, _ := toFloat64(m["pKnow"])
				nodes = append(nodes, nodeInfo{
					raw:          m,
					id:           mapStr(m, "id"),
					nameZh:       mapStr(m, "nameZh"),
					subjectZh:    mapStr(m, "subjectZh"),
					pKnow:        pk,
					masteryBand:  mapStr(m, "masteryBand"),
					mistakeCount: mapInt(m, "mistakeCount"),
					attempts:     mapInt(m, "attempts"),
				})
			}
			sort.Slice(nodes, func(i, j int) bool { return nodes[i].pKnow < nodes[j].pKnow })

			totalNodes := len(nodes)
			masteredCount := 0
			weakCount := 0
			sumPKnow := 0.0
			mapped := make([]ResultCardItem, 0, totalNodes)
			for _, n := range nodes {
				if n.masteryBand == "mastered" {
					masteredCount++
				} else if n.masteryBand == "weak" {
					weakCount++
				}
				sumPKnow += n.pKnow
				mapped = append(mapped, ResultCardItem{
					ID:       n.id,
					Title:    fmt.Sprintf("%s (%s)", n.nameZh, n.subjectZh),
					Subtitle: fmt.Sprintf("掌握度 %d%% · 错题 %d 道", int(math.Round(n.pKnow*100)), n.mistakeCount),
					Badge:    n.masteryBand,
					Meta:     map[string]any{"pKnow": math.Round(n.pKnow*1000) / 1000, "attempts": n.attempts},
				})
			}
			avgPKnow := 0.0
			if totalNodes > 0 {
				avgPKnow = sumPKnow / float64(totalNodes)
			}

			items, total, truncated := TruncateItems(mapped, execCtx.MaxListItems)
			tCopy := total
			oerSuffix := ""
			if includeOER {
				oerSuffix = fmt.Sprintf("，匹配 OER 练习题 %d 道", oerCount)
			}
			weakTone := "success"
			if weakCount > 0 {
				weakTone = "warning"
			}
			uiArtifact := BuildKnowledgeGraphMiniPayload(
				targetStudent.ID,
				targetStudent.DisplayName,
				subjectCode,
				graph,
				execCtx.User.Role,
			)
			return ToolHandlerResult{
				SchemaVersion: uiArtifact.SchemaVersion,
				CardType:      "knowledge_graph",
				UIComponent:   uiArtifact.UIComponent,
				UIPayload:     uiArtifact.UIPayload,
				Title:         fmt.Sprintf("%s 的知识图谱掌握情况", targetStudent.DisplayName),
				Summary:       fmt.Sprintf("共分析 %d 个知识点，已掌握 %d 个，薄弱知识点 %d 个%s。", totalNodes, masteredCount, weakCount, oerSuffix),
				Metrics: []ResultCardMetric{
					{Label: "知识点总数", Value: totalNodes},
					{Label: "已掌握", Value: masteredCount, Tone: "success"},
					{Label: "薄弱项", Value: weakCount, Tone: weakTone},
					{Label: "平均掌握度", Value: fmt.Sprintf("%d%%", int(math.Round(avgPKnow*100)))},
				},
				Items:         items,
				Actions:       uiArtifact.Actions,
				FollowUpChips: uiArtifact.FollowUpChips,
				TotalCount:    &tCopy,
				Truncated:     truncated,
				Data: map[string]any{
					"summary":           map[string]any{"totalNodes": totalNodes, "masteredCount": masteredCount, "weakCount": weakCount, "avgPKnow": avgPKnow},
					"nodes":             graph["nodes"],
					"edges":             graph["edges"],
					"weakPrerequisites": graph["weakPrerequisites"],
					"oerQuestions":      oerQuestions,
				},
			}, nil
		},
	}
}

func searchTextbookCurriculumTool() *ToolDefinition {
	return &ToolDefinition{
		Name:         "search_textbook_curriculum",
		Description:  "检索班级或学生的教材版本绑定关系及指定教材/章节的课标与核心知识点上下文。",
		Category:     CategoryKnowledgeCourseware,
		AllowedRoles: []string{"teacher", "student", "parent", "admin"},
		RiskLevel:    RiskRead,
		InputSchema: JSONSchema{
			Type:                 "object",
			AdditionalProperties: BoolPtr(false),
			Properties: map[string]*JSONSchema{
				"classId":    {Type: "string", MinLength: IntPtr(1), MaxLength: IntPtr(64), Description: "可选，按班级 ID 查询教材绑定"},
				"studentId":  {Type: "string", MinLength: IntPtr(1), MaxLength: IntPtr(64), Description: "家长查询时可指定已绑定子女 ID"},
				"textbookId": {Type: "string", MinLength: IntPtr(1), MaxLength: IntPtr(64), Description: "可选，查询指定教材上下文"},
				"chapterId":  {Type: "string", MinLength: IntPtr(1), MaxLength: IntPtr(64), Description: "可选，查询指定章节课标与要点"},
			},
		},
		Guard: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) error {
			if cid := strArg(args, "classId"); cid != "" {
				if err := AssertCanReadClass(ctx, execCtx, cid); err != nil {
					return err
				}
			}
			if execCtx.User.Role == "parent" {
				if sid := strArg(args, "studentId"); sid != "" {
					if err := AssertParentLinkedToChild(ctx, execCtx, sid); err != nil {
						return err
					}
				}
			}
			return nil
		},
		Execute: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) (ToolHandlerResult, error) {
			bindings, err := execCtx.Services.TextbookSvc.ListBindings(ctx, execCtx.User, strArg(args, "classId"), strArg(args, "studentId"))
			if err != nil {
				return ToolHandlerResult{}, err
			}

			var chapterContext map[string]any
			tbID := strArg(args, "textbookId")
			chID := strArg(args, "chapterId")
			if tbID != "" {
				if detail, dErr := execCtx.Services.TextbookSvc.GetTextbookDetail(ctx, tbID); dErr == nil {
					chapterContext = detail
					if chID != "" {
						chapterContext["requestedChapterId"] = chID
					}
				}
			}

			mapped := make([]ResultCardItem, 0, len(bindings))
			for _, b := range bindings {
				tbTitle := b.TitleZh
				if tbTitle == "" {
					tbTitle = b.TextbookID
				}
				mapped = append(mapped, ResultCardItem{
					ID:       b.ID,
					Title:    fmt.Sprintf("%s (%s)", tbTitle, b.SubjectZh),
					Subtitle: fmt.Sprintf("%s · %s", b.ClassName, b.EditionName),
					Badge:    b.Semester,
					Meta:     map[string]any{"textbookId": b.TextbookID, "classId": b.ClassID},
				})
			}

			items, total, truncated := TruncateItems(mapped, execCtx.MaxListItems)
			tCopy := total
			ctxLabel := "未指定"
			ctxSuffix := ""
			if chapterContext != nil {
				ctxLabel = "已加载"
				ctxSuffix = "，并已加载教材课标上下文"
			}
			return ToolHandlerResult{
				CardType: "textbook",
				Title:    "教材与课程标准检索",
				Summary:  fmt.Sprintf("共找到 %d 条教材绑定记录%s。", total, ctxSuffix),
				Metrics: []ResultCardMetric{
					{Label: "绑定教材数", Value: total},
					{Label: "章节上下文", Value: ctxLabel},
				},
				Items:      items,
				TotalCount: &tCopy,
				Truncated:  truncated,
				Data: map[string]any{
					"bindings":       bindings,
					"chapterContext": chapterContext,
				},
			}, nil
		},
	}
}

func searchCoursewareDocumentsTool() *ToolDefinition {
	return &ToolDefinition{
		Name:         "search_courseware_documents",
		Description:  "检索当前用户有权访问的教材文档与课件资料，并可构建供 AI 备课/答疑使用的精简上下文。",
		Category:     CategoryKnowledgeCourseware,
		AllowedRoles: []string{"teacher", "student", "parent", "admin"},
		RiskLevel:    RiskRead,
		InputSchema: JSONSchema{
			Type:                 "object",
			AdditionalProperties: BoolPtr(false),
			Properties: map[string]*JSONSchema{
				"documentId":       {Type: "string", MinLength: IntPtr(1), MaxLength: IntPtr(64), Description: "可选，校验并检索指定文档 ID"},
				"textbookId":       {Type: "string", MinLength: IntPtr(1), MaxLength: IntPtr(64), Description: "按教材 ID 筛选"},
				"chapterId":        {Type: "string", MinLength: IntPtr(1), MaxLength: IntPtr(64), Description: "按章节 ID 筛选"},
				"sourceType":       {Type: "string", Enum: []any{"textbook", "courseware"}, Description: "文档来源类型"},
				"attachmentKeys":   {Type: "array", MaxItems: IntPtr(10), Items: &JSONSchema{Type: "string", MinLength: IntPtr(1), MaxLength: IntPtr(256)}, Description: "可选，指定附件 key 列表"},
				"includeAiContext": {Type: "boolean", Description: "是否构建面向 AI 的课件文本摘要上下文"},
				"maxChars":         {Type: "integer", Minimum: Float64Ptr(500), Maximum: Float64Ptr(10000), Description: "AI 上下文最大字符预算"},
			},
		},
		Guard: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) error {
			if docID := strArg(args, "documentId"); docID != "" {
				return AssertCanAccessDocument(ctx, execCtx, docID)
			}
			return nil
		},
		Execute: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) (ToolHandlerResult, error) {
			docs, err := execCtx.Services.TextbookSvc.ListDocuments(
				ctx,
				execCtx.User,
				strArg(args, "textbookId"),
				strArg(args, "chapterId"),
				strArg(args, "sourceType"),
				strSliceArg(args, "attachmentKeys"),
			)
			if err != nil {
				return ToolHandlerResult{}, err
			}
			docID := strArg(args, "documentId")
			if docID != "" {
				filtered := docs[:0]
				for _, d := range docs {
					if d.ID == docID {
						filtered = append(filtered, d)
					}
				}
				docs = filtered
			}

			var aiContext map[string]any
			aiIncludedCount := 0
			if boolArg(args, "includeAiContext", false) {
				maxChars := intArg(args, "maxChars", 3000)
				var snippetBuilder strings.Builder
				included := make([]string, 0, len(docs))
				for _, d := range docs {
					if snippetBuilder.Len() >= maxChars {
						break
					}
					part := fmt.Sprintf("【%s】%s\n", d.Filename, d.SummaryText)
					snippetBuilder.WriteString(truncateRunes(part, maxChars-snippetBuilder.Len()))
					included = append(included, d.ID)
				}
				aiIncludedCount = len(included)
				aiContext = map[string]any{
					"includedDocs": included,
					"contextText":  snippetBuilder.String(),
				}
			}

			mapped := make([]ResultCardItem, 0, len(docs))
			for _, d := range docs {
				mapped = append(mapped, ResultCardItem{
					ID:       d.ID,
					Title:    d.Filename,
					Subtitle: fmt.Sprintf("%s · %s · %d 字", d.SourceType, d.ParseStatus, d.WordCount),
					Badge:    d.ParseStatus,
					Meta:     map[string]any{"r2Key": d.R2Key, "textbookId": d.TextbookID},
				})
			}

			items, total, truncated := TruncateItems(mapped, execCtx.MaxListItems)
			tCopy := total
			ctxSuffix := ""
			if aiContext != nil {
				ctxSuffix = fmt.Sprintf("，已汇总 %d 份文档的 AI 上下文", aiIncludedCount)
			}
			return ToolHandlerResult{
				CardType: "courseware",
				Title:    "课件与教材文档检索",
				Summary:  fmt.Sprintf("共找到 %d 份可访问文档%s。", total, ctxSuffix),
				Metrics: []ResultCardMetric{
					{Label: "可访问文档", Value: total},
					{Label: "AI 上下文文档数", Value: aiIncludedCount},
				},
				Items:      items,
				TotalCount: &tCopy,
				Truncated:  truncated,
				Data: map[string]any{
					"documents": docs,
					"aiContext": aiContext,
				},
			}, nil
		},
	}
}

func createAndSaveLessonPlanTool() *ToolDefinition {
	return &ToolDefinition{
		Name:                 "create_and_save_lesson_plan",
		Description:          "创建并保存一份结构化教案到教师备课室（需人工确认后落库）。",
		Category:             CategoryKnowledgeCourseware,
		AllowedRoles:         []string{"teacher", "admin"},
		RiskLevel:            RiskWrite,
		RequiresConfirmation: true,
		InputSchema: JSONSchema{
			Type:                 "object",
			AdditionalProperties: BoolPtr(false),
			Required:             []string{"subject", "topic"},
			Properties: map[string]*JSONSchema{
				"classId":         {Type: "string", MinLength: IntPtr(1), MaxLength: IntPtr(64), Description: "可选，关联的任教班级 ID"},
				"stage":           {Type: "string", Enum: []any{"elementary", "middle", "high"}, Description: "学段：elementary / middle / high，默认 middle"},
				"gradeLevel":      {Type: "integer", Minimum: Float64Ptr(1), Maximum: Float64Ptr(12), Description: "年级（1-12），默认 8"},
				"subject":         {Type: "string", MinLength: IntPtr(1), MaxLength: IntPtr(80), Description: "学科名称"},
				"topic":           {Type: "string", MinLength: IntPtr(1), MaxLength: IntPtr(160), Description: "教案课题名称"},
				"durationMinutes": {Type: "integer", Minimum: Float64Ptr(10), Maximum: Float64Ptr(240), Description: "课时时长（分钟），默认 45"},
				"objectives":      {Type: "array", MaxItems: IntPtr(15), Items: &JSONSchema{Type: "string", MinLength: IntPtr(1), MaxLength: IntPtr(300)}, Description: "教学目标列表"},
				"keyPoints":       {Type: "array", MaxItems: IntPtr(15), Items: &JSONSchema{Type: "string", MinLength: IntPtr(1), MaxLength: IntPtr(300)}, Description: "教学重点列表"},
				"difficultPoints": {Type: "array", MaxItems: IntPtr(15), Items: &JSONSchema{Type: "string", MinLength: IntPtr(1), MaxLength: IntPtr(300)}, Description: "教学难点列表"},
				"teachingFlow": {
					Type:     "array",
					MaxItems: IntPtr(15),
					Items: &JSONSchema{
						Type: "object",
					},
					Description: "教学环节安排列表",
				},
				"differentiatedExercises": {
					Type:     "array",
					MaxItems: IntPtr(15),
					Items: &JSONSchema{
						Type: "object",
					},
					Description: "分层练习题列表",
				},
				"notes":      {Type: "string", MaxLength: IntPtr(4000), Description: "教案备注与板书/反思"},
				"textbookId": {Type: "string", MinLength: IntPtr(1), MaxLength: IntPtr(64), Description: "可选，关联教材 ID"},
				"chapterId":  {Type: "string", MinLength: IntPtr(1), MaxLength: IntPtr(64), Description: "可选，关联章节 ID"},
			},
		},
		Guard: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) error {
			if cid := strArg(args, "classId"); cid != "" {
				return AssertTeacherOwnsClass(ctx, execCtx, cid)
			}
			return nil
		},
		BuildConfirmationPreview: func(_ context.Context, args map[string]any, _ *ToolExecutionContext) (ConfirmationPreview, error) {
			subj := strArg(args, "subject")
			topic := strArg(args, "topic")
			dur := intArg(args, "durationMinutes", 45)
			return ConfirmationPreview{
				Title:   fmt.Sprintf("确认保存教案：《%s》", topic),
				Summary: fmt.Sprintf("将在备课室保存 %s 教案《%s》（%d 分钟），确认前不会写入数据库。", subj, topic, dur),
			}, nil
		},
		Execute: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) (ToolHandlerResult, error) {
			var classPtr, tbPtr, chPtr *string
			if cid := strArg(args, "classId"); cid != "" {
				classPtr = &cid
			}
			if tb := strArg(args, "textbookId"); tb != "" {
				tbPtr = &tb
			}
			if ch := strArg(args, "chapterId"); ch != "" {
				chPtr = &ch
			}
			stage := strArg(args, "stage")
			if stage == "" {
				stage = "middle"
			}
			gradeLevel := intArg(args, "gradeLevel", 8)
			duration := intArg(args, "durationMinutes", 45)

			var flow []map[string]any
			if rawFlow, ok := toAnySlice(args["teachingFlow"]); ok {
				for _, f := range rawFlow {
					if m, ok := f.(map[string]any); ok {
						flow = append(flow, m)
					}
				}
			}
			var exercises []map[string]any
			if rawEx, ok := toAnySlice(args["differentiatedExercises"]); ok {
				for _, e := range rawEx {
					if m, ok := e.(map[string]any); ok {
						exercises = append(exercises, m)
					}
				}
			}

			saved, err := execCtx.Services.AssignmentSvc.CreateLessonPlan(ctx, execCtx.User, service.LessonPlanInput{
				ClassID:                 classPtr,
				Stage:                   stage,
				GradeLevel:              gradeLevel,
				Subject:                 strArg(args, "subject"),
				Topic:                   strArg(args, "topic"),
				DurationMinutes:         duration,
				Objectives:              strSliceArg(args, "objectives"),
				KeyPoints:               strSliceArg(args, "keyPoints"),
				DifficultPoints:         strSliceArg(args, "difficultPoints"),
				TeachingFlow:            flow,
				DifferentiatedExercises: exercises,
				Notes:                   strArg(args, "notes"),
				TextbookID:              tbPtr,
				ChapterID:               chPtr,
			})
			if err != nil {
				return ToolHandlerResult{}, err
			}
			return ToolHandlerResult{
				CardType: "lesson_plan",
				Title:    fmt.Sprintf("教案已保存：《%s》", saved.Topic),
				Summary:  fmt.Sprintf("已保存 %s（%d 年级 · %d 分钟）教案《%s》到备课室。", saved.Subject, saved.GradeLevel, saved.DurationMinutes, saved.Topic),
				Metrics: []ResultCardMetric{
					{Label: "教案 ID", Value: saved.ID},
					{Label: "课时时长", Value: saved.DurationMinutes, Unit: "分钟"},
					{Label: "教学目标", Value: len(saved.Objectives), Unit: "项", Tone: "success"},
				},
				Items: []ResultCardItem{{
					ID:       saved.ID,
					Title:    saved.Topic,
					Subtitle: fmt.Sprintf("%s · %d 年级 · %d 分钟", saved.Subject, saved.GradeLevel, saved.DurationMinutes),
					Badge:    "已保存",
					Meta:     map[string]any{"lessonPlanId": saved.ID, "classId": saved.ClassID},
				}},
				Data: map[string]any{"lessonPlan": saved},
			}, nil
		},
	}
}
