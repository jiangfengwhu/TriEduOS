package agent

import (
	"context"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
)

func HomeSchoolTools() []*ToolDefinition {
	return []*ToolDefinition{
		getChildCompanionOverviewTool(),
		getChildBehaviorPraiseTool(),
		listClassStudentsAndParentsTool(),
		sendHomeSchoolMessageTool(),
		listAndAckNotificationsTool(),
	}
}

func weekdayShort(t time.Time) string {
	switch t.Weekday() {
	case time.Monday:
		return "Mon"
	case time.Tuesday:
		return "Tue"
	case time.Wednesday:
		return "Wed"
	case time.Thursday:
		return "Thu"
	case time.Friday:
		return "Fri"
	case time.Saturday:
		return "Sat"
	default:
		return "Sun"
	}
}

func getChildCompanionOverviewTool() *ToolDefinition {
	return &ToolDefinition{
		Name:         "get_child_companion_overview",
		Description:  "家长查询已绑定子女的实时全量伴学概览，包含今日课表、待完成/已打回作业、薄弱知识点与错题统计、近7天AI导师辅导卡点与安全预警、考勤与成长周报。",
		Category:     CategoryHomeSchool,
		AllowedRoles: []string{"parent"},
		RiskLevel:    RiskRead,
		InputSchema: JSONSchema{
			Type:                 "object",
			AdditionalProperties: new(false),
			Properties: map[string]*JSONSchema{
				"studentId":            {Type: "string", MinLength: new(1), MaxLength: new(64), Description: "已绑定子女的学生 ID（省略时自动选取第一位已绑定子女）"},
				"includeWeeklyReports": {Type: "boolean", Description: "是否附带近期成长周报列表，默认 true"},
			},
		},
		Guard: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) error {
			if sid := strArg(args, "studentId"); sid != "" {
				return AssertParentLinkedToChild(ctx, execCtx, sid)
			}
			return nil
		},
		Execute: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) (ToolHandlerResult, error) {
			children, err := execCtx.Services.AuthSvc.ListLinkedChildren(ctx, execCtx.User)
			if err != nil {
				return ToolHandlerResult{}, err
			}
			if len(children) == 0 {
				return ToolHandlerResult{
					CardType: "companion_overview",
					Title:    "子女学情概览",
					Summary:  "当前家长账号尚未绑定任何子女，请先完成亲子绑定。",
					Metrics:  []ResultCardMetric{{Label: "已绑定子女", Value: 0}},
					Items:    []ResultCardItem{},
					Data:     map[string]any{"linkedChildren": []any{}},
				}, nil
			}
			targetStudentID := strArg(args, "studentId")
			if targetStudentID == "" {
				targetStudentID = children[0].StudentID
			}
			if err := AssertParentLinkedToChild(ctx, execCtx, targetStudentID); err != nil {
				return ToolHandlerResult{}, err
			}

			childHub, err := execCtx.Services.CommSvc.GetChildHub(ctx, execCtx.User, targetStudentID)
			if err != nil {
				return ToolHandlerResult{}, err
			}
			includeReports := boolArg(args, "includeWeeklyReports", true)
			var mappedReports []ResultCardItem
			var reportsData any = []any{}
			reportCount := 0
			if includeReports {
				reports, rErr := execCtx.Services.CommSvc.ListWeeklyReports(ctx, execCtx.User, targetStudentID)
				if rErr == nil {
					reportCount = len(reports)
					reportsData = reports
					for _, r := range reports {
						mappedReports = append(mappedReports, ResultCardItem{
							ID:       r.ID,
							Title:    r.Title,
							Subtitle: fmt.Sprintf("%s ~ %s · %s", r.WeekStart, r.WeekEnd, truncateRunes(r.Summary, 90)),
							Badge:    "周报",
						})
					}
				}
			}

			// Extract today's timetable (capped at 10)
			todayDow := weekdayShort(time.Now())
			todayTimetable := make([]map[string]any, 0)
			if rawTT, ok := toAnySlice(childHub["timetable"]); ok {
				for _, entry := range rawTT {
					m, ok := entry.(map[string]any)
					if !ok {
						continue
					}
					if strings.EqualFold(mapStr(m, "dayOfWeek"), todayDow) {
						todayTimetable = append(todayTimetable, map[string]any{
							"id":          mapStr(m, "id"),
							"dayOfWeek":   mapStr(m, "dayOfWeek"),
							"periodLabel": mapStr(m, "periodLabel"),
							"startTime":   mapStr(m, "startTime"),
							"endTime":     mapStr(m, "endTime"),
							"subject":     mapStr(m, "subject"),
							"room":        mapStr(m, "room"),
						})
						if len(todayTimetable) >= 10 {
							break
						}
					}
				}
			}

			// Extract actionable (pending/overdue/returned) assignments (capped at 12)
			actionableAssignments := make([]map[string]any, 0)
			actionableItems := make([]ResultCardItem, 0)
			if rawAsgs, ok := toAnySlice(childHub["assignments"]); ok {
				for _, entry := range rawAsgs {
					m, ok := entry.(map[string]any)
					if !ok {
						continue
					}
					st := strings.ToLower(mapStr(m, "submissionStatus"))
					if st == "pending" || st == "overdue" || st == "returned" {
						item := map[string]any{
							"id":               mapStr(m, "id"),
							"titleZh":          mapStr(m, "titleZh"),
							"titleEn":          mapStr(m, "titleEn"),
							"courseNameZh":     mapStr(m, "courseNameZh"),
							"dueAt":            mapStr(m, "dueAt"),
							"submissionStatus": st,
						}
						actionableAssignments = append(actionableAssignments, item)
						badge := "待提交"
						if st == "returned" {
							badge = "待订正"
						} else if st == "overdue" {
							badge = "已逾期"
						}
						actionableItems = append(actionableItems, ResultCardItem{
							ID:       mapStr(m, "id"),
							Title:    mapStr(m, "titleZh"),
							Subtitle: fmt.Sprintf("%s · 截止 %s", mapStr(m, "courseNameZh"), mapStr(m, "dueAt")),
							Badge:    badge,
							Meta:     map[string]any{"type": "assignment", "status": st},
						})
						if len(actionableAssignments) >= 12 {
							break
						}
					}
				}
			}

			// Extract weak knowledge points from student_mistakes (unmastered/reviewing, capped at 12)
			weakKnowledgePoints := make([]map[string]any, 0)
			weakItems := make([]ResultCardItem, 0)
			if execCtx.Services != nil && execCtx.Services.Pool != nil {
				rows, mErr := execCtx.Services.Pool.Query(
					ctx,
					`SELECT subject, knowledge_point, mastery_status, COUNT(*) AS cnt
					 FROM student_mistakes
					 WHERE student_user_id = $1 AND mastery_status != 'mastered'
					 GROUP BY subject, knowledge_point, mastery_status
					 ORDER BY cnt DESC, knowledge_point ASC
					 LIMIT 12`,
					targetStudentID,
				)
				if mErr == nil {
					for rows.Next() {
						var subj, kp, ms string
						var cnt int
						if rows.Scan(&subj, &kp, &ms, &cnt) == nil && strings.TrimSpace(kp) != "" {
							weakKnowledgePoints = append(weakKnowledgePoints, map[string]any{
								"subject":        subj,
								"knowledgePoint": kp,
								"masteryStatus":  ms,
								"mistakeCount":   cnt,
							})
							weakItems = append(weakItems, ResultCardItem{
								ID:       subj + ":" + kp,
								Title:    fmt.Sprintf("%s · %s", subj, kp),
								Subtitle: fmt.Sprintf("关联错题 %d 道 · 状态 %s", cnt, ms),
								Badge:    "薄弱点",
								Meta:     map[string]any{"type": "weak_point", "subject": subj, "count": cnt},
							})
						}
					}
					rows.Close()
				}
			}

			// Aggregate last 7 days AI tutor activity, stuck knowledge points, hint consumption & open guardrail alerts
			var tutorSummary *repository.TutorReviewSummary
			tutorItems := make([]ResultCardItem, 0)
			if execCtx.Services != nil && execCtx.Services.Pool != nil {
				aiRepo := repository.NewAIRepository(execCtx.Services.Pool)
				if ts, tsErr := aiRepo.GetTutorCompanionSummary(ctx, execCtx.User.SchoolID, targetStudentID, 7); tsErr == nil && ts != nil {
					tutorSummary = ts
					if ts.UnacknowledgedAlertCount > 0 {
						tutorItems = append(tutorItems, ResultCardItem{
							ID:       "tutor_guardrail_alerts:" + targetStudentID,
							Title:    fmt.Sprintf("待确认 AI 安全护栏记录 %d 条", ts.UnacknowledgedAlertCount),
							Subtitle: fmt.Sprintf("其中高危安全预警 %d 条，请前往伴学概览审阅并确认跟进", ts.OpenCrisisAlertCount),
							Badge:    "安全预警",
							Meta: map[string]any{
								"type":                     "tutor_guardrail_alert",
								"unacknowledgedAlertCount": ts.UnacknowledgedAlertCount,
								"openCrisisAlertCount":     ts.OpenCrisisAlertCount,
							},
						})
					}
					for _, kp := range ts.TopStuckKnowledgePoints {
						tutorItems = append(tutorItems, ResultCardItem{
							ID:       "tutor_kp:" + kp.Subject + ":" + kp.KnowledgePoint,
							Title:    fmt.Sprintf("AI 辅导卡点 · %s · %s", kp.Subject, kp.KnowledgePoint),
							Subtitle: fmt.Sprintf("近7天辅导 %d 次 · 消耗提示阶梯 %d 级", kp.SessionCount, kp.HintsUsed),
							Badge:    "AI 导师",
							Meta: map[string]any{
								"type":           "tutor_stuck_point",
								"subject":        kp.Subject,
								"knowledgePoint": kp.KnowledgePoint,
								"sessionCount":   kp.SessionCount,
								"hintsUsed":      kp.HintsUsed,
							},
						})
					}
				}
			}
			if tutorSummary == nil {
				tutorSummary = &repository.TutorReviewSummary{
					WindowDays:              7,
					TopStuckKnowledgePoints: []repository.TutorStuckKnowledgePoint{},
				}
			}

			combinedItems := make([]ResultCardItem, 0, len(tutorItems)+len(actionableItems)+len(weakItems)+len(mappedReports))
			combinedItems = append(combinedItems, tutorItems...)
			combinedItems = append(combinedItems, actionableItems...)
			combinedItems = append(combinedItems, weakItems...)
			combinedItems = append(combinedItems, mappedReports...)
			items, total, truncated := TruncateItems(combinedItems, execCtx.MaxListItems)
			tCopy := total

			childName := targetStudentID
			if childMap, ok := childHub["child"].(map[string]any); ok {
				if dn := mapStr(childMap, "displayName"); dn != "" {
					childName = dn
				}
			}
			asgSummary, _ := childHub["assignmentSummary"].(map[string]any)
			attSummary, _ := childHub["attendanceSummary"].(map[string]any)
			mistakesSummary, _ := childHub["mistakesSummary"].(map[string]any)
			avgScore := any("-")
			if asgSummary != nil && asgSummary["averageScore"] != nil {
				avgScore = asgSummary["averageScore"]
			}
			pendingAsg := mapInt(asgSummary, "pending")
			returnedAsg := mapInt(asgSummary, "returned")
			attRate := mapInt(attSummary, "rate")
			unmasteredMistakes := mapInt(mistakesSummary, "unmastered")
			enrolledCount := 0
			if ec, ok := toAnySlice(childHub["enrolledClasses"]); ok {
				enrolledCount = len(ec)
			}

			pendingTone := "success"
			if pendingAsg+returnedAsg > 0 {
				pendingTone = "warning"
			}
			weakTone := "success"
			if len(weakKnowledgePoints) > 0 || unmasteredMistakes > 0 {
				weakTone = "warning"
			}

			// Build concise LLM summary with actionable details for companion coaching
			var summaryParts []string
			summaryParts = append(summaryParts, fmt.Sprintf("%s 所在班级 %d 个，平均分 %v，出勤率 %d%%，今日课程 %d 节，待完成/待订正作业 %d 项，未掌握错题/薄弱点 %d 项，近7天 AI 导师辅导 %d 次（提示阶梯消耗 %d 次，未确认安全预警 %d 条），成长周报 %d 份。",
				childName, enrolledCount, avgScore, attRate, len(todayTimetable), len(actionableAssignments), len(weakKnowledgePoints), tutorSummary.RecentSessionCount, tutorSummary.TotalHintsUsed, tutorSummary.UnacknowledgedAlertCount, reportCount))
			if len(tutorSummary.TopStuckKnowledgePoints) > 0 {
				stuckNames := make([]string, 0, len(tutorSummary.TopStuckKnowledgePoints))
				for i, kp := range tutorSummary.TopStuckKnowledgePoints {
					if i >= 5 {
						break
					}
					stuckNames = append(stuckNames, fmt.Sprintf("%s-%s(%d次/%d提示)", kp.Subject, kp.KnowledgePoint, kp.SessionCount, kp.HintsUsed))
				}
				summaryParts = append(summaryParts, "近7天AI辅导高频卡点："+strings.Join(stuckNames, "、"))
			}
			if tutorSummary.UnacknowledgedAlertCount > 0 {
				summaryParts = append(summaryParts, fmt.Sprintf("未确认AI安全护栏预警 %d 条（高危 %d 条）", tutorSummary.UnacknowledgedAlertCount, tutorSummary.OpenCrisisAlertCount))
			}
			if len(todayTimetable) > 0 {
				subjs := make([]string, 0, len(todayTimetable))
				for _, s := range todayTimetable {
					subjs = append(subjs, fmt.Sprintf("%s(%s)", mapStr(s, "subject"), mapStr(s, "startTime")))
				}
				summaryParts = append(summaryParts, "今日课表："+strings.Join(subjs, "、"))
			}
			if len(actionableAssignments) > 0 {
				titles := make([]string, 0, len(actionableAssignments))
				for i, a := range actionableAssignments {
					if i >= 5 {
						break
					}
					titles = append(titles, fmt.Sprintf("%s(%s)", mapStr(a, "titleZh"), mapStr(a, "submissionStatus")))
				}
				summaryParts = append(summaryParts, "待办作业："+strings.Join(titles, "、"))
			}
			if len(weakKnowledgePoints) > 0 {
				kps := make([]string, 0, len(weakKnowledgePoints))
				for i, w := range weakKnowledgePoints {
					if i >= 5 {
						break
					}
					kps = append(kps, fmt.Sprintf("%s-%s", mapStr(w, "subject"), mapStr(w, "knowledgePoint")))
				}
				summaryParts = append(summaryParts, "近期薄弱知识点："+strings.Join(kps, "、"))
			}

			alertTone := "success"
			if tutorSummary.UnacknowledgedAlertCount > 0 {
				alertTone = "warning"
			}

			return ToolHandlerResult{
				CardType:   "companion_overview",
				Title:      fmt.Sprintf("%s 的实时伴学概览", childName),
				Summary:    summaryParts[0],
				LLMSummary: strings.Join(summaryParts, "；"),
				Metrics: []ResultCardMetric{
					{Label: "平均分", Value: avgScore},
					{Label: "出勤率", Value: attRate, Unit: "%"},
					{Label: "待办作业", Value: len(actionableAssignments), Tone: pendingTone},
					{Label: "薄弱知识点", Value: len(weakKnowledgePoints), Tone: weakTone},
					{Label: "今日课程", Value: len(todayTimetable), Unit: "节"},
					{Label: "近7天AI辅导", Value: tutorSummary.RecentSessionCount, Unit: "次"},
					{Label: "提示阶梯消耗", Value: tutorSummary.TotalHintsUsed, Unit: "次"},
					{Label: "未确认安全预警", Value: tutorSummary.UnacknowledgedAlertCount, Tone: alertTone},
				},
				Items:      items,
				TotalCount: &tCopy,
				Truncated:  truncated,
				Data: map[string]any{
					"child":                 childHub["child"],
					"assignmentSummary":     asgSummary,
					"attendanceSummary":     attSummary,
					"mistakesSummary":       mistakesSummary,
					"enrolledClasses":       childHub["enrolledClasses"],
					"todayTimetable":        todayTimetable,
					"actionableAssignments": actionableAssignments,
					"weakKnowledgePoints":   weakKnowledgePoints,
					"tutorSummary":          tutorSummary,
					"weeklyReports":         reportsData,
				},
			}, nil
		},
	}
}

func listClassStudentsAndParentsTool() *ToolDefinition {
	return &ToolDefinition{
		Name:         "list_class_students_and_parents",
		Description:  "教师或管理员查询指定班级的学生名册及已绑定的家长联系人信息（含 studentId 与 parentId，便于后续定向家校沟通）。",
		Category:     CategoryHomeSchool,
		AllowedRoles: []string{"teacher", "admin"},
		RiskLevel:    RiskRead,
		InputSchema: JSONSchema{
			Type:                 "object",
			AdditionalProperties: new(false),
			Required:             []string{"classId"},
			Properties: map[string]*JSONSchema{
				"classId": {Type: "string", MinLength: new(1), MaxLength: new(64), Description: "目标班级 ID"},
				"search":  {Type: "string", MaxLength: new(64), Description: "可选，按学生或家长姓名模糊筛选"},
				"limit":   {Type: "integer", Minimum: new(1.0), Maximum: new(50.0), Description: "返回条数上限（默认最多 20 条）"},
			},
		},
		Guard: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) error {
			return AssertTeacherOwnsClass(ctx, execCtx, strArg(args, "classId"))
		},
		Execute: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) (ToolHandlerResult, error) {
			classID := strArg(args, "classId")
			search := strings.ToLower(strings.TrimSpace(strArg(args, "search")))
			limit := min(intArg(args, "limit", execCtx.MaxListItems), execCtx.MaxListItems)

			students, err := execCtx.Services.ClassSvc.ListClassStudents(ctx, execCtx.User, classID)
			if err != nil {
				return ToolHandlerResult{}, err
			}

			type parentInfo struct {
				ParentID      string `json:"parentId"`
				DisplayName   string `json:"displayName"`
				DisplayNameEn string `json:"displayNameEn,omitempty"`
				Relationship  string `json:"relationship"`
			}
			parentsByStudent := make(map[string][]parentInfo)
			if execCtx.Services != nil && execCtx.Services.Pool != nil && len(students) > 0 {
				studentIDs := make([]string, 0, len(students))
				for _, s := range students {
					studentIDs = append(studentIDs, s.StudentID)
				}
				pRows, pErr := execCtx.Services.Pool.Query(
					ctx,
					`SELECT psl.student_user_id, u.id, u.display_name, COALESCE(u.display_name_en, ''), psl.relationship
					 FROM parent_student_links psl
					 JOIN users u ON u.id = psl.parent_user_id
					 WHERE psl.student_user_id = ANY($1)
					 ORDER BY u.display_name ASC`,
					studentIDs,
				)
				if pErr == nil {
					for pRows.Next() {
						var sid, pid, pname, pnameEn, rel string
						if pRows.Scan(&sid, &pid, &pname, &pnameEn, &rel) == nil {
							parentsByStudent[sid] = append(parentsByStudent[sid], parentInfo{
								ParentID:      pid,
								DisplayName:   pname,
								DisplayNameEn: pnameEn,
								Relationship:  rel,
							})
						}
					}
					pRows.Close()
				}
			}

			roster := make([]map[string]any, 0, len(students))
			mapped := make([]ResultCardItem, 0, len(students))
			piiStudentNames := make([]string, 0, len(students)*2)
			piiParentNames := make([]string, 0, len(students)*2)
			linkedParentCount := 0
			for _, stu := range students {
				parents := parentsByStudent[stu.StudentID]
				if search != "" {
					matched := strings.Contains(strings.ToLower(stu.DisplayName), search) ||
						strings.Contains(strings.ToLower(stu.DisplayNameEn), search)
					if !matched {
						for _, p := range parents {
							if strings.Contains(strings.ToLower(p.DisplayName), search) ||
								strings.Contains(strings.ToLower(p.DisplayNameEn), search) {
								matched = true
								break
							}
						}
					}
					if !matched {
						continue
					}
				}
				if stu.DisplayName != "" {
					piiStudentNames = append(piiStudentNames, stu.DisplayName)
				}
				if stu.DisplayNameEn != "" {
					piiStudentNames = append(piiStudentNames, stu.DisplayNameEn)
				}
				linkedParentCount += len(parents)
				parentSummary := "暂无已绑定家长"
				var primaryParentID string
				if len(parents) > 0 {
					primaryParentID = parents[0].ParentID
					parts := make([]string, 0, len(parents))
					for _, p := range parents {
						if p.DisplayName != "" {
							piiParentNames = append(piiParentNames, p.DisplayName)
						}
						if p.DisplayNameEn != "" {
							piiParentNames = append(piiParentNames, p.DisplayNameEn)
						}
						parts = append(parts, fmt.Sprintf("%s(%s)", p.DisplayName, p.Relationship))
					}
					parentSummary = "家长：" + strings.Join(parts, "、")
				}
				roster = append(roster, map[string]any{
					"studentId":   stu.StudentID,
					"displayName": stu.DisplayName,
					"classId":     classID,
					"parents":     parents,
				})
				mapped = append(mapped, ResultCardItem{
					ID:       stu.StudentID,
					Title:    stu.DisplayName,
					Subtitle: parentSummary,
					Badge:    fmt.Sprintf("%d 位家长", len(parents)),
					Meta: map[string]any{
						"studentId":       stu.StudentID,
						"primaryParentId": primaryParentID,
						"classId":         classID,
					},
				})
			}

			items, total, truncated := TruncateItems(mapped, limit)
			tCopy := total
			var sliceRoster []map[string]any
			if len(roster) > limit {
				sliceRoster = roster[:limit]
			} else {
				sliceRoster = roster
			}
			return ToolHandlerResult{
				CardType: "roster",
				Title:    "班级学生与家长名册",
				Summary:  fmt.Sprintf("班级 %s 共匹配 %d 名学生，关联 %d 位已绑定家长。", classID, total, linkedParentCount),
				Metrics: []ResultCardMetric{
					{Label: "匹配学生数", Value: total},
					{Label: "已绑定家长", Value: linkedParentCount, Tone: "success"},
				},
				Items:      items,
				TotalCount: &tCopy,
				Truncated:  truncated,
				Data: map[string]any{
					"classId":  classID,
					"students": sliceRoster,
				},
				PIIEntities: &ToolPIIEntities{
					StudentNames: piiStudentNames,
					ParentNames:  piiParentNames,
				},
			}, nil
		},
	}
}

func sendHomeSchoolMessageTool() *ToolDefinition {
	return &ToolDefinition{
		Name:         "send_home_school_message",
		Description:  "家长向子女任课教师发送家校私信，或教师向本班学生家长发送家校私信。",
		Category:     CategoryHomeSchool,
		AllowedRoles: []string{"parent", "teacher"},
		RiskLevel:    RiskWrite,
		InputSchema: JSONSchema{
			Type:                 "object",
			AdditionalProperties: new(false),
			Required:             []string{"studentId", "body"},
			Properties: map[string]*JSONSchema{
				"studentId": {Type: "string", MinLength: new(1), MaxLength: new(64), Description: "关联学生 ID"},
				"teacherId": {Type: "string", MinLength: new(1), MaxLength: new(64), Description: "家长发消息时必填：目标教师 ID"},
				"parentId":  {Type: "string", MinLength: new(1), MaxLength: new(64), Description: "教师发消息时必填：目标家长 ID"},
				"classId":   {Type: "string", MinLength: new(1), MaxLength: new(64), Description: "可选关联班级 ID"},
				"subject":   {Type: "string", MaxLength: new(120), Description: "可选消息主题"},
				"body":      {Type: "string", MinLength: new(1), MaxLength: new(2000), Description: "私信正文内容"},
			},
		},
		Guard: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) error {
			if execCtx.User.Role == "parent" {
				if strArg(args, "teacherId") == "" {
					return NewGuardError(http.StatusBadRequest, "VALIDATION_ERROR", "teacherId is required when sending a home-school message as a parent")
				}
				return AssertParentLinkedToChild(ctx, execCtx, strArg(args, "studentId"))
			}
			if execCtx.User.Role == "teacher" {
				if strArg(args, "parentId") == "" {
					return NewGuardError(http.StatusBadRequest, "VALIDATION_ERROR", "parentId is required when sending a home-school message as a teacher")
				}
			}
			return nil
		},
		Execute: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) (ToolHandlerResult, error) {
			var classPtr *string
			if cid := strArg(args, "classId"); cid != "" {
				classPtr = &cid
			}
			msgIn := service.SendThreadMessageInput{
				Subject: strArg(args, "subject"),
				Body:    strArg(args, "body"),
				ClassID: classPtr,
			}
			studentID := strArg(args, "studentId")
			var msg any
			var msgID, recipientName, subject, body string
			if execCtx.User.Role == "parent" {
				m, err := execCtx.Services.CommSvc.SendParentThreadMessage(ctx, execCtx.User, studentID, strArg(args, "teacherId"), msgIn)
				if err != nil {
					return ToolHandlerResult{}, err
				}
				msg = m
				msgID = m.ID
				recipientName = m.RecipientName
				subject = m.Subject
				body = m.Body
			} else {
				m, err := execCtx.Services.CommSvc.SendTeacherThreadMessage(ctx, execCtx.User, studentID, strArg(args, "parentId"), msgIn)
				if err != nil {
					return ToolHandlerResult{}, err
				}
				msg = m
				msgID = m.ID
				recipientName = m.RecipientName
				subject = m.Subject
				body = m.Body
			}

			itemTitle := subject
			if itemTitle == "" {
				itemTitle = "致 " + recipientName
			}
			return ToolHandlerResult{
				CardType: "message",
				Title:    fmt.Sprintf("家校私信已发送给 %s", recipientName),
				Summary:  fmt.Sprintf("已围绕学生 %s 向 %s 发送私信：%s", studentID, recipientName, truncateRunes(body, 80)),
				Metrics: []ResultCardMetric{
					{Label: "消息 ID", Value: msgID},
					{Label: "接收人", Value: recipientName},
				},
				Items: []ResultCardItem{{
					ID:       msgID,
					Title:    itemTitle,
					Subtitle: truncateRunes(body, 120),
					Badge:    "已发送",
				}},
				Data: msg,
			}, nil
		},
	}
}

func listAndAckNotificationsTool() *ToolDefinition {
	return &ToolDefinition{
		Name:         "list_and_ack_notifications",
		Description:  "查询当前用户的站内通知列表，并支持确认单条已读或一键全部已读。",
		Category:     CategoryHomeSchool,
		AllowedRoles: []string{"teacher", "student", "parent", "admin"},
		RiskLevel:    RiskWrite,
		InputSchema: JSONSchema{
			Type:                 "object",
			AdditionalProperties: new(false),
			Properties: map[string]*JSONSchema{
				"unreadOnly":        {Type: "boolean", Description: "是否仅查看未读通知"},
				"category":          {Type: "string", Enum: []any{"grade", "assignment", "announcement", "attendance", "message", "agent"}, Description: "按通知分类筛选"},
				"limit":             {Type: "integer", Minimum: new(1.0), Maximum: new(30.0), Description: "返回条数上限（默认最多 20 条）"},
				"ackNotificationId": {Type: "string", MinLength: new(1), MaxLength: new(64), Description: "可选，将指定通知 ID 标记为已读"},
				"markAllRead":       {Type: "boolean", Description: "可选，为 true 时将当前用户所有未读通知标记为已读"},
			},
		},
		Execute: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) (ToolHandlerResult, error) {
			var ackedID *string
			markedAllCount := 0

			if id := strArg(args, "ackNotificationId"); id != "" {
				acked, err := execCtx.Services.CommSvc.MarkNotificationRead(ctx, execCtx.User, id)
				if err != nil {
					return ToolHandlerResult{}, err
				}
				ackedID = &acked.ID
			} else if boolArg(args, "markAllRead", false) {
				res, err := execCtx.Services.CommSvc.MarkAllNotificationsRead(ctx, execCtx.User)
				if err != nil {
					return ToolHandlerResult{}, err
				}
				markedAllCount = mapInt(res, "markedCount")
			}

			limit := min(intArg(args, "limit", execCtx.MaxListItems), execCtx.MaxListItems)
			list, err := execCtx.Services.CommSvc.ListNotifications(
				ctx,
				execCtx.User,
				boolArg(args, "unreadOnly", false),
				strArg(args, "category"),
				limit,
				0,
			)
			if err != nil {
				return ToolHandlerResult{}, err
			}

			mapped := make([]ResultCardItem, 0, len(list.Notifications))
			for _, n := range list.Notifications {
				badge := "未读"
				if n.IsRead {
					badge = "已读"
				}
				mapped = append(mapped, ResultCardItem{
					ID:       n.ID,
					Title:    n.Title,
					Subtitle: truncateRunes(n.Body, 100),
					Badge:    badge,
					Meta:     map[string]any{"category": n.Category, "severity": n.Severity},
				})
			}
			items, _, truncated := TruncateItems(mapped, limit)
			total := list.Total

			actionNote := ""
			if ackedID != nil {
				actionNote = fmt.Sprintf("已将通知 %s 标记为已读；", *ackedID)
			} else if boolArg(args, "markAllRead", false) {
				actionNote = fmt.Sprintf("已将 %d 条通知全部标记为已读；", markedAllCount)
			}
			tone := "success"
			if list.UnreadCount > 0 {
				tone = "warning"
			}
			return ToolHandlerResult{
				CardType: "notification",
				Title:    "站内通知中心",
				Summary:  fmt.Sprintf("%s当前共有 %d 条匹配通知，其中未读 %d 条。", actionNote, list.Total, list.UnreadCount),
				Metrics: []ResultCardMetric{
					{Label: "未读通知", Value: list.UnreadCount, Tone: tone},
					{Label: "通知总数", Value: list.Total},
				},
				Items:      items,
				TotalCount: &total,
				Truncated:  truncated || list.Total > len(items),
				Data: map[string]any{
					"ackedNotificationId": ackedID,
					"markedAllCount":      markedAllCount,
					"unreadCount":         list.UnreadCount,
					"total":               list.Total,
					"notifications":       list.Notifications,
				},
			}, nil
		},
	}
}

func getChildBehaviorPraiseTool() *ToolDefinition {
	return &ToolDefinition{
		Name:         "get_child_behavior_praise",
		Description:  "家长查询已绑定子女近期课堂表扬与待改进记录，仅返回子女个人积分与明细，不暴露班级排名或其他学生数据。",
		Category:     CategoryHomeSchool,
		AllowedRoles: []string{"parent"},
		RiskLevel:    RiskRead,
		InputSchema: JSONSchema{
			Type:                 "object",
			AdditionalProperties: new(false),
			Properties: map[string]*JSONSchema{
				"studentId": {Type: "string", MinLength: new(1), MaxLength: new(64), Description: "已绑定子女的学生 ID（省略时自动选取第一位已绑定子女）"},
				"limit":     {Type: "integer", Minimum: new(1.0), Maximum: new(30.0), Description: "返回记录条数上限（默认最多 20 条）"},
			},
		},
		Guard: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) error {
			if sid := strArg(args, "studentId"); sid != "" {
				return AssertParentLinkedToChild(ctx, execCtx, sid)
			}
			return nil
		},
		Execute: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) (ToolHandlerResult, error) {
			if execCtx.Services == nil || execCtx.Services.BehaviorSvc == nil || execCtx.Services.AuthSvc == nil {
				return ToolHandlerResult{}, NewGuardError(http.StatusServiceUnavailable, "SERVICE_UNAVAILABLE", "课堂表扬服务暂不可用")
			}

			children, err := execCtx.Services.AuthSvc.ListLinkedChildren(ctx, execCtx.User)
			if err != nil {
				return ToolHandlerResult{}, err
			}
			if len(children) == 0 {
				return ToolHandlerResult{
					CardType: "behavior_praise",
					Title:    "课堂表扬与成长记录",
					Summary:  "当前家长账号尚未绑定任何子女，请先完成亲子绑定后再查看课堂表扬记录。",
					Metrics:  []ResultCardMetric{{Label: "已绑定子女", Value: 0}},
					Items:    []ResultCardItem{},
					Data:     map[string]any{"logs": []any{}},
				}, nil
			}

			targetStudentID := strArg(args, "studentId")
			if targetStudentID == "" {
				targetStudentID = children[0].StudentID
			}
			if err := AssertParentLinkedToChild(ctx, execCtx, targetStudentID); err != nil {
				return ToolHandlerResult{}, err
			}

			limit := min(intArg(args, "limit", execCtx.MaxListItems), 30)
			if limit <= 0 {
				limit = 20
			}
			resp, err := execCtx.Services.BehaviorSvc.ListParentChildBehavior(ctx, execCtx.User, targetStudentID, limit)
			if err != nil {
				return ToolHandlerResult{}, err
			}

			mapped := make([]ResultCardItem, 0, len(resp.Logs))
			for _, l := range resp.Logs {
				badge := "待改进"
				if l.Category == "positive" {
					if l.Delta > 0 {
						badge = fmt.Sprintf("+%d 表扬", l.Delta)
					} else {
						badge = "表扬"
					}
				} else if l.Delta < 0 {
					badge = fmt.Sprintf("%d 提醒", l.Delta)
				}
				teacher := strings.TrimSpace(l.TeacherName)
				if teacher == "" {
					teacher = "任课教师"
				}
				subtitleParts := []string{teacher}
				if strings.TrimSpace(l.ClassName) != "" {
					subtitleParts = append(subtitleParts, strings.TrimSpace(l.ClassName))
				}
				if strings.TrimSpace(l.Comment) != "" {
					subtitleParts = append(subtitleParts, truncateRunes(strings.TrimSpace(l.Comment), 90))
				}
				mapped = append(mapped, ResultCardItem{
					ID:       l.ID,
					Title:    l.LabelZh,
					Subtitle: strings.Join(subtitleParts, " · "),
					Badge:    badge,
					Meta: map[string]any{
						"category":  l.Category,
						"delta":     l.Delta,
						"createdAt": l.CreatedAt,
					},
				})
			}

			items, total, truncated := TruncateItems(mapped, limit)
			tCopy := total
			summary := fmt.Sprintf(
				"近期共记录 %d 条个人课堂反馈：获得 %d 次课堂表扬、%d 次成长提醒，个人累计积分 %d 分（仅展示孩子个人记录）。",
				total, resp.PositiveCount, resp.NeedsWorkCount, resp.TotalPoints,
			)
			if total == 0 {
				summary = "孩子近期暂无新的课堂表扬或待改进记录，继续保持平稳积极的课堂状态。"
			}

			needsTone := "success"
			if resp.NeedsWorkCount > 0 {
				needsTone = "warning"
			}

			return ToolHandlerResult{
				CardType: "behavior_praise",
				Title:    "近期课堂表扬与成长记录",
				Summary:  summary,
				Metrics: []ResultCardMetric{
					{Label: "课堂表扬", Value: resp.PositiveCount, Unit: "次", Tone: "success"},
					{Label: "成长提醒", Value: resp.NeedsWorkCount, Unit: "次", Tone: needsTone},
					{Label: "个人成长分", Value: resp.TotalPoints, Unit: "分"},
				},
				Items:      items,
				TotalCount: &tCopy,
				Truncated:  truncated,
				FollowUpChips: []ResultCardFollowUpChip{
					{
						ID:     "praise-encourage-script",
						Label:  "生成亲子鼓励话术",
						Prompt: "结合孩子最近的课堂表扬记录，给我 3 句具体真诚的家庭鼓励话术",
					},
					{
						ID:     "check-week-overrides",
						Label:  "核对本周临时调代课",
						Prompt: "帮我核对孩子本周是否有临时调课、代课或停课安排",
					},
					{
						ID:     "check-unread-announcements",
						Label:  "确认未读学校公告回执",
						Prompt: "帮我查看并确认未读的学校公告回执",
					},
				},
				Data: map[string]any{
					"studentId":      resp.StudentID,
					"totalPoints":    resp.TotalPoints,
					"positiveCount":  resp.PositiveCount,
					"needsWorkCount": resp.NeedsWorkCount,
					"logs":           resp.Logs,
				},
			}, nil
		},
	}
}
