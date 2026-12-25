package agent

import (
	"context"
	"fmt"
	"math"
	"sort"
	"strings"
)

func KnowledgeCoursewareTools() []*ToolDefinition {
	return []*ToolDefinition{
		queryStudentKnowledgeGraphTool(),
		searchTextbookCurriculumTool(),
		searchCoursewareDocumentsTool(),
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
				m, ok := rn.(map[string]any)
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
			return ToolHandlerResult{
				CardType: "knowledge_graph",
				Title:    fmt.Sprintf("%s 的知识图谱掌握情况", targetStudent.DisplayName),
				Summary:  fmt.Sprintf("共分析 %d 个知识点，已掌握 %d 个，薄弱知识点 %d 个%s。", totalNodes, masteredCount, weakCount, oerSuffix),
				Metrics: []ResultCardMetric{
					{Label: "知识点总数", Value: totalNodes},
					{Label: "已掌握", Value: masteredCount, Tone: "success"},
					{Label: "薄弱项", Value: weakCount, Tone: weakTone},
					{Label: "平均掌握度", Value: fmt.Sprintf("%d%%", int(math.Round(avgPKnow*100)))},
				},
				Items:      items,
				TotalCount: &tCopy,
				Truncated:  truncated,
				Data: map[string]any{
					"summary":      map[string]any{"totalNodes": totalNodes, "masteredCount": masteredCount, "weakCount": weakCount, "avgPKnow": avgPKnow},
					"nodes":        graph["nodes"],
					"oerQuestions": oerQuestions,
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
