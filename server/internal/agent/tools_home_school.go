package agent

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
	"github.com/jiangfengwhu/TriEduOS/server/internal/textutil"
)

func HomeSchoolTools() []*ToolDefinition {
	return []*ToolDefinition{
		getChildCompanionOverviewTool(),
		getChildBehaviorPraiseTool(),
		listClassStudentsAndParentsTool(),
		sendHomeSchoolMessageTool(),
		sendBatchParentMessagesTool(),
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
							Subtitle: fmt.Sprintf("%s ~ %s · %s", r.WeekStart, r.WeekEnd, textutil.TruncateRunes(r.Summary, 90)),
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
						dueAt := mapStr(m, "dueAt")
						effectiveDueAt := fallbackText(mapStr(m, "effectiveDueAt"), dueAt)
						isExtended, _ := m["isExtended"].(bool)
						item := map[string]any{
							"id":               mapStr(m, "id"),
							"titleZh":          mapStr(m, "titleZh"),
							"titleEn":          mapStr(m, "titleEn"),
							"courseNameZh":     mapStr(m, "courseNameZh"),
							"dueAt":            dueAt,
							"effectiveDueAt":   effectiveDueAt,
							"isExtended":       isExtended,
							"submissionStatus": st,
						}
						if origDue := mapStr(m, "originalDueAt"); origDue != "" {
							item["originalDueAt"] = origDue
						}
						if waive, ok := m["waiveLatePenalty"].(bool); ok && isExtended {
							item["waiveLatePenalty"] = waive
						}
						if reason := mapStr(m, "extensionReason"); reason != "" {
							item["extensionReason"] = reason
						}
						actionableAssignments = append(actionableAssignments, item)
						badge := "待提交"
						if st == "returned" {
							badge = "待订正"
						} else if st == "overdue" {
							badge = "已逾期"
						} else if isExtended {
							badge = "已延期"
						}
						subText := fmt.Sprintf("%s · 截止 %s", mapStr(m, "courseNameZh"), effectiveDueAt)
						if isExtended {
							subText = fmt.Sprintf("%s · 已延期至 %s", mapStr(m, "courseNameZh"), effectiveDueAt)
						}
						actionableItems = append(actionableItems, ResultCardItem{
							ID:       mapStr(m, "id"),
							Title:    mapStr(m, "titleZh"),
							Subtitle: subText,
							Badge:    badge,
							Meta: map[string]any{
								"type":           "assignment",
								"status":         st,
								"effectiveDueAt": effectiveDueAt,
								"isExtended":     isExtended,
							},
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

			artifact := BuildCompanionOverviewPayload(
				targetStudentID,
				childName,
				enrolledCount,
				avgScore,
				attRate,
				todayTimetable,
				actionableAssignments,
				weakKnowledgePoints,
				tutorSummary,
				reportCount,
				execCtx.User.Role,
			)

			return ToolHandlerResult{
				SchemaVersion: artifact.SchemaVersion,
				CardType:      "companion_overview",
				UIComponent:   artifact.UIComponent,
				Title:         fmt.Sprintf("%s 的实时伴学概览", childName),
				Summary:       summaryParts[0],
				LLMSummary:    strings.Join(summaryParts, "；"),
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
				Items:         items,
				Actions:       artifact.Actions,
				FollowUpChips: artifact.FollowUpChips,
				UIPayload:     artifact.UIPayload,
				TotalCount:    &tCopy,
				Truncated:     truncated,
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

func checkParentCanMessageTeacher(
	ctx context.Context,
	studentID, teacherID string,
	getEligibleTeachers func(ctx context.Context, studentID string) ([]repository.HomeSchoolContactTeacher, error),
) error {
	return checkParentCanMessageTeacherAndClass(ctx, studentID, teacherID, "", getEligibleTeachers)
}

func checkParentCanMessageTeacherAndClass(
	ctx context.Context,
	studentID, teacherID, classID string,
	getEligibleTeachers func(ctx context.Context, studentID string) ([]repository.HomeSchoolContactTeacher, error),
) error {
	eligible, err := getEligibleTeachers(ctx, studentID)
	if err != nil {
		return err
	}
	reqClassID := strings.TrimSpace(classID)
	for _, t := range eligible {
		if t.TeacherID != teacherID {
			continue
		}
		if reqClassID == "" || reqClassID == strings.TrimSpace(t.ClassID) || slices.Contains(t.EligibleClassIDs, reqClassID) {
			return nil
		}
		return NewGuardError(http.StatusForbidden, "FORBIDDEN", "Specified classId does not belong to a class this teacher teaches for your bound child")
	}
	return NewGuardError(http.StatusForbidden, "FORBIDDEN", "You can only message teachers of classes your bound child is enrolled in")
}

func validateScheduledAtArg(raw string) error {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return nil
	}
	if _, err := time.Parse(time.RFC3339Nano, trimmed); err != nil {
		if _, err2 := time.Parse(time.RFC3339, trimmed); err2 != nil {
			return NewGuardError(http.StatusBadRequest, "VALIDATION_ERROR", "scheduledAt must be a valid RFC3339 timestamp")
		}
	}
	return nil
}

func resolveCommRepo(execCtx *ToolExecutionContext) *repository.CommunicationRepository {
	if execCtx == nil || execCtx.Services == nil {
		return nil
	}
	if execCtx.Services.CommRepo != nil {
		return execCtx.Services.CommRepo
	}
	if execCtx.Services.Pool != nil {
		return repository.NewCommunicationRepository(execCtx.Services.Pool)
	}
	return nil
}

func findEligibleTeacher(eligible []repository.HomeSchoolContactTeacher, teacherID string) *repository.HomeSchoolContactTeacher {
	for i := range eligible {
		if eligible[i].TeacherID == teacherID {
			return &eligible[i]
		}
	}
	return nil
}

func resolveParentAutoScheduledAtFromEligible(eligible []repository.HomeSchoolContactTeacher, teacherID string) *string {
	t := findEligibleTeacher(eligible, teacherID)
	if t == nil || !t.InQuietHours || t.NextAvailableAt == nil {
		return nil
	}
	nextAt := strings.TrimSpace(*t.NextAvailableAt)
	if nextAt == "" {
		return nil
	}
	return &nextAt
}

func buildSendHomeSchoolMessagePreview(
	ctx context.Context,
	args map[string]any,
	execCtx *ToolExecutionContext,
	getEligibleTeachers func(ctx context.Context, studentID string) ([]repository.HomeSchoolContactTeacher, error),
) (ConfirmationPreview, error) {
	subj := fallbackText(strArg(args, "subject"), "家校沟通消息")
	bodyPreview := textutil.TruncateRunes(strArg(args, "body"), 64)
	title := fmt.Sprintf("确认发送家校消息：《%s》", subj)
	summary := fmt.Sprintf("将发送正式家校沟通消息（正文预览：%s），确认前不会发送或推送通知。", bodyPreview)

	if scheduledAt := strArg(args, "scheduledAt"); scheduledAt != "" {
		summary = fmt.Sprintf("将定时于 %s 发送正式家校沟通消息（正文预览：%s），确认前不会发送或推送通知。", scheduledAt, bodyPreview)
		return ConfirmationPreview{Title: title, Summary: summary}, nil
	}

	if execCtx != nil && execCtx.User != nil && execCtx.User.Role == "parent" && getEligibleTeachers != nil {
		studentID := strArg(args, "studentId")
		teacherID := strArg(args, "teacherId")
		if studentID != "" && teacherID != "" {
			if eligible, err := getEligibleTeachers(ctx, studentID); err == nil {
				if t := findEligibleTeacher(eligible, teacherID); t != nil && t.InQuietHours && t.NextAvailableAt != nil {
					if nextAt := strings.TrimSpace(*t.NextAvailableAt); nextAt != "" {
						quietWindow := ""
						if t.QuietHoursStart != nil && t.QuietHoursEnd != nil &&
							strings.TrimSpace(*t.QuietHoursStart) != "" && strings.TrimSpace(*t.QuietHoursEnd) != "" {
							quietWindow = fmt.Sprintf("（%s-%s）", strings.TrimSpace(*t.QuietHoursStart), strings.TrimSpace(*t.QuietHoursEnd))
						}
						teacherLabel := fallbackText(strings.TrimSpace(t.DisplayName), "目标教师")
						summary = fmt.Sprintf(
							"%s当前处于免打扰时段%s，将自动顺延至 %s 定时发送（正文预览：%s），确认前不会发送或推送通知。",
							teacherLabel, quietWindow, nextAt, bodyPreview,
						)
					}
				}
			}
		}
	}

	return ConfirmationPreview{
		Title:   title,
		Summary: summary,
	}, nil
}

func buildSendHomeSchoolMessageResultCard(studentID string, m repository.HomeSchoolThreadMessage) ToolHandlerResult {
	itemTitle := m.Subject
	if itemTitle == "" {
		itemTitle = "致 " + m.RecipientName
	}
	metrics := []ResultCardMetric{
		{Label: "消息 ID", Value: m.ID},
		{Label: "接收人", Value: m.RecipientName},
	}
	title := fmt.Sprintf("家校私信已发送给 %s", m.RecipientName)
	summary := fmt.Sprintf("已围绕学生 %s 向 %s 发送私信：%s", studentID, m.RecipientName, textutil.TruncateRunes(m.Body, 80))
	badge := "已发送"

	if m.DeliveryStatus == repository.MessageDeliveryStatusScheduled {
		badge = "定时发送"
		title = fmt.Sprintf("家校私信已定时发送给 %s", m.RecipientName)
		scheduledVal := ""
		if m.ScheduledAt != nil {
			scheduledVal = strings.TrimSpace(*m.ScheduledAt)
		}
		if scheduledVal != "" {
			metrics = append(metrics, ResultCardMetric{Label: "预计送达时间", Value: scheduledVal})
			summary = fmt.Sprintf("已围绕学生 %s 为 %s 创建定时私信，预计将于 %s 送达：%s", studentID, m.RecipientName, scheduledVal, textutil.TruncateRunes(m.Body, 80))
		} else {
			summary = fmt.Sprintf("已围绕学生 %s 为 %s 创建定时私信：%s", studentID, m.RecipientName, textutil.TruncateRunes(m.Body, 80))
		}
	}

	return ToolHandlerResult{
		CardType: "message",
		Title:    title,
		Summary:  summary,
		Metrics:  metrics,
		Items: []ResultCardItem{{
			ID:       m.ID,
			Title:    itemTitle,
			Subtitle: textutil.TruncateRunes(m.Body, 120),
			Badge:    badge,
		}},
		Data: m,
	}
}

func checkTeacherCanMessageParent(
	ctx context.Context,
	_ any,
	studentID, parentID string,
	isParentLinked func(ctx context.Context, parentID, studentID string) (bool, error),
	isTeacherOfStudent func(ctx context.Context, studentID string) (bool, error),
) error {
	linked, err := isParentLinked(ctx, parentID, studentID)
	if err != nil {
		return err
	}
	if !linked {
		return NewGuardError(http.StatusForbidden, "FORBIDDEN", "Parent is not linked to this student")
	}
	teaches, err := isTeacherOfStudent(ctx, studentID)
	if err != nil {
		return err
	}
	if !teaches {
		return NewGuardError(http.StatusForbidden, "FORBIDDEN", "You do not teach any class containing this student")
	}
	return nil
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
				"studentId":   {Type: "string", MinLength: new(1), MaxLength: new(64), Description: "关联学生 ID"},
				"teacherId":   {Type: "string", MinLength: new(1), MaxLength: new(64), Description: "家长发消息时必填：目标教师 ID"},
				"parentId":    {Type: "string", MinLength: new(1), MaxLength: new(64), Description: "教师发消息时必填：目标家长 ID"},
				"classId":     {Type: "string", MinLength: new(1), MaxLength: new(64), Description: "可选关联班级 ID"},
				"subject":     {Type: "string", MaxLength: new(120), Description: "可选消息主题"},
				"body":        {Type: "string", MinLength: new(1), MaxLength: new(2000), Description: "私信正文内容"},
				"scheduledAt": {Type: "string", MaxLength: new(64), Description: "可选定时发送时间（RFC3339 时间戳）；家长省略且教师处于免打扰时段时将自动顺延至下一个可联系时间"},
			},
		},
		Guard: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) error {
			if err := validateScheduledAtArg(strArg(args, "scheduledAt")); err != nil {
				return err
			}
			studentID := strArg(args, "studentId")
			if execCtx.User.Role == "parent" {
				teacherID := strArg(args, "teacherId")
				if teacherID == "" {
					return NewGuardError(http.StatusBadRequest, "VALIDATION_ERROR", "teacherId is required when sending a home-school message as a parent")
				}
				if err := AssertParentLinkedToChild(ctx, execCtx, studentID); err != nil {
					return err
				}
				commRepo := resolveCommRepo(execCtx)
				if commRepo == nil {
					return nil
				}
				return checkParentCanMessageTeacherAndClass(ctx, studentID, teacherID, strArg(args, "classId"), commRepo.GetEligibleTeachersForStudent)
			}
			if execCtx.User.Role == "teacher" {
				parentID := strArg(args, "parentId")
				if parentID == "" {
					return NewGuardError(http.StatusBadRequest, "VALIDATION_ERROR", "parentId is required when sending a home-school message as a teacher")
				}
				if execCtx.Services == nil || (execCtx.Services.Pool == nil && execCtx.Services.AuthRepo == nil && execCtx.Services.ClassRepo == nil) {
					return nil
				}
				authRepo := execCtx.Services.AuthRepo
				if authRepo == nil && execCtx.Services.Pool != nil {
					authRepo = repository.NewAuthRepository(execCtx.Services.Pool)
				}
				classRepo := execCtx.Services.ClassRepo
				if classRepo == nil && execCtx.Services.Pool != nil {
					classRepo = repository.NewClassRepository(execCtx.Services.Pool)
				}
				return checkTeacherCanMessageParent(
					ctx,
					execCtx.User,
					studentID,
					parentID,
					func(c context.Context, pID, sID string) (bool, error) {
						if authRepo == nil {
							return true, nil
						}
						return authRepo.IsParentLinkedToStudent(c, pID, sID)
					},
					func(c context.Context, sID string) (bool, error) {
						if classRepo == nil {
							return true, nil
						}
						return classRepo.IsTeacherOfStudent(c, execCtx.User, sID)
					},
				)
			}
			return nil
		},
		BuildConfirmationPreview: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) (ConfirmationPreview, error) {
			var getEligible func(context.Context, string) ([]repository.HomeSchoolContactTeacher, error)
			if commRepo := resolveCommRepo(execCtx); commRepo != nil {
				getEligible = commRepo.GetEligibleTeachersForStudent
			}
			return buildSendHomeSchoolMessagePreview(ctx, args, execCtx, getEligible)
		},
		Execute: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) (ToolHandlerResult, error) {
			var classPtr *string
			if cid := strArg(args, "classId"); cid != "" {
				classPtr = &cid
			}
			var scheduledPtr *string
			if rawScheduled := strArg(args, "scheduledAt"); rawScheduled != "" {
				scheduledPtr = &rawScheduled
			}
			studentID := strArg(args, "studentId")
			if execCtx.User.Role == "parent" {
				teacherID := strArg(args, "teacherId")
				if scheduledPtr == nil {
					if commRepo := resolveCommRepo(execCtx); commRepo != nil {
						if eligible, err := commRepo.GetEligibleTeachersForStudent(ctx, studentID); err == nil {
							scheduledPtr = resolveParentAutoScheduledAtFromEligible(eligible, teacherID)
						}
					}
				}
				msgIn := service.SendThreadMessageInput{
					Subject:     strArg(args, "subject"),
					Body:        strArg(args, "body"),
					ClassID:     classPtr,
					ScheduledAt: scheduledPtr,
				}
				m, err := execCtx.Services.CommSvc.SendParentThreadMessage(ctx, execCtx.User, studentID, teacherID, msgIn)
				if err != nil {
					return ToolHandlerResult{}, err
				}
				return buildSendHomeSchoolMessageResultCard(studentID, m), nil
			}

			msgIn := service.SendThreadMessageInput{
				Subject:     strArg(args, "subject"),
				Body:        strArg(args, "body"),
				ClassID:     classPtr,
				ScheduledAt: scheduledPtr,
			}
			m, err := execCtx.Services.CommSvc.SendTeacherThreadMessage(ctx, execCtx.User, studentID, strArg(args, "parentId"), msgIn)
			if err != nil {
				return ToolHandlerResult{}, err
			}
			return buildSendHomeSchoolMessageResultCard(studentID, m), nil
		},
	}
}

const maxNotificationAckActions = 5

func buildNotificationAckActions(notifications []repository.NotificationItem, unreadCount int) []ResultCardAction {
	if unreadCount <= 0 {
		return nil
	}
	actions := make([]ResultCardAction, 0, maxNotificationAckActions+1)
	for _, n := range notifications {
		if n.IsRead || strings.TrimSpace(n.ID) == "" {
			continue
		}
		if len(actions) >= maxNotificationAckActions {
			break
		}
		title := textutil.TruncateRunes(strings.TrimSpace(n.Title), 18)
		label := "标记已读"
		if title != "" {
			label = fmt.Sprintf("标记已读：%s", title)
		}
		actions = append(actions, ResultCardAction{
			ID:      "ack-notification-" + n.ID,
			Label:   label,
			Kind:    "invoke_tool",
			Variant: "secondary",
			Payload: map[string]any{
				"toolName": "list_and_ack_notifications",
				"args": map[string]any{
					"ackNotificationId": n.ID,
				},
			},
		})
	}
	actions = append(actions, ResultCardAction{
		ID:      "ack-all-notifications",
		Label:   "全部标为已读",
		Kind:    "invoke_tool",
		Variant: "primary",
		Payload: map[string]any{
			"toolName": "list_and_ack_notifications",
			"args": map[string]any{
				"markAllRead": true,
			},
		},
	})
	return actions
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
		BuildConfirmationPreview: func(_ context.Context, args map[string]any, _ *ToolExecutionContext) (ConfirmationPreview, error) {
			if boolArg(args, "markAllRead", false) {
				return ConfirmationPreview{
					Title:   "确认将全部未读通知标记为已读",
					Summary: "将把当前账号下所有未读站内通知批量标记为已读，确认前不会修改状态。",
				}, nil
			}
			nid := strArg(args, "ackNotificationId")
			return ConfirmationPreview{
				Title:   fmt.Sprintf("确认标记通知 %s 为已读", nid),
				Summary: fmt.Sprintf("将把站内通知 %s 标记为已读状态，确认前不会写入。", nid),
			}, nil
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
					Subtitle: textutil.TruncateRunes(n.Body, 100),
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
				Actions:    buildNotificationAckActions(list.Notifications, list.UnreadCount),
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
					subtitleParts = append(subtitleParts, textutil.TruncateRunes(strings.TrimSpace(l.Comment), 90))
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

			artifact := BuildBehaviorPraisePayload(
				resp.StudentID,
				resp.TotalPoints,
				resp.PositiveCount,
				resp.NeedsWorkCount,
				resp.Logs,
				execCtx.User.Role,
			)

			return ToolHandlerResult{
				SchemaVersion: artifact.SchemaVersion,
				CardType:      "behavior_praise",
				UIComponent:   artifact.UIComponent,
				Title:         "近期课堂表扬与成长记录",
				Summary:       summary,
				Metrics: []ResultCardMetric{
					{Label: "课堂表扬", Value: resp.PositiveCount, Unit: "次", Tone: "success"},
					{Label: "成长提醒", Value: resp.NeedsWorkCount, Unit: "次", Tone: needsTone},
					{Label: "个人成长分", Value: resp.TotalPoints, Unit: "分"},
				},
				Items:         items,
				Actions:       artifact.Actions,
				FollowUpChips: artifact.FollowUpChips,
				UIPayload:     artifact.UIPayload,
				TotalCount:    &tCopy,
				Truncated:     truncated,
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

type resolvedBatchRecipient struct {
	StudentID   string
	StudentName string
	ParentID    string
	ParentName  string
	ClassID     string
	ClassName   string
}

func resolveBatchParentRecipients(
	ctx context.Context,
	args map[string]any,
	execCtx *ToolExecutionContext,
) ([]resolvedBatchRecipient, error) {
	classID := strArg(args, "classId")
	className := classID
	if execCtx.Services != nil && execCtx.Services.Pool != nil && classID != "" {
		var cname string
		if err := execCtx.Services.Pool.QueryRow(ctx, `SELECT class_name FROM grades_classes WHERE id = $1 LIMIT 1`, classID).Scan(&cname); err == nil && strings.TrimSpace(cname) != "" {
			className = strings.TrimSpace(cname)
		}
	}

	rawRecips, hasExplicit := toAnySlice(args["recipients"])
	if hasExplicit && len(rawRecips) > 0 {
		out := make([]resolvedBatchRecipient, 0, len(rawRecips))
		seen := make(map[string]struct{}, len(rawRecips))
		for _, item := range rawRecips {
			m, ok := item.(map[string]any)
			if !ok {
				continue
			}
			sid := strings.TrimSpace(mapStr(m, "studentId"))
			pid := strings.TrimSpace(mapStr(m, "parentId"))
			cid := strings.TrimSpace(mapStr(m, "classId"))
			if cid == "" {
				cid = classID
			}
			if sid == "" || pid == "" {
				continue
			}
			key := sid + ":" + pid
			if _, dup := seen[key]; dup {
				continue
			}
			seen[key] = struct{}{}
			out = append(out, resolvedBatchRecipient{
				StudentID:   sid,
				StudentName: strings.TrimSpace(mapStr(m, "studentName")),
				ParentID:    pid,
				ParentName:  strings.TrimSpace(mapStr(m, "parentName")),
				ClassID:     cid,
				ClassName:   className,
			})
		}
		// Enrich missing names from DB when pool is available
		if execCtx.Services != nil && execCtx.Services.Pool != nil && len(out) > 0 {
			userIDs := make([]string, 0, len(out)*2)
			for _, r := range out {
				if r.StudentName == "" {
					userIDs = append(userIDs, r.StudentID)
				}
				if r.ParentName == "" {
					userIDs = append(userIDs, r.ParentID)
				}
			}
			if len(userIDs) > 0 {
				nameByID := map[string]string{}
				if rows, err := execCtx.Services.Pool.Query(ctx, `SELECT id, display_name FROM users WHERE id = ANY($1)`, userIDs); err == nil {
					for rows.Next() {
						var uid, dn string
						if rows.Scan(&uid, &dn) == nil {
							nameByID[uid] = dn
						}
					}
					rows.Close()
				}
				for i := range out {
					if out[i].StudentName == "" {
						out[i].StudentName = fallbackText(nameByID[out[i].StudentID], out[i].StudentID)
					}
					if out[i].ParentName == "" {
						out[i].ParentName = fallbackText(nameByID[out[i].ParentID], out[i].ParentID)
					}
				}
			}
		}
		return out, nil
	}

	if execCtx.Services == nil || execCtx.Services.ClassSvc == nil {
		return nil, NewGuardError(http.StatusBadRequest, "VALIDATION_ERROR", "recipients is required when class student lookup is unavailable")
	}
	students, err := execCtx.Services.ClassSvc.ListClassStudents(ctx, execCtx.User, classID)
	if err != nil {
		return nil, err
	}
	filterStudentIDs := strSliceArg(args, "studentIds")
	filterSet := make(map[string]struct{}, len(filterStudentIDs))
	for _, sid := range filterStudentIDs {
		filterSet[sid] = struct{}{}
	}
	targetStudents := make([]repository.ClassStudentSummary, 0, len(students))
	studentIDs := make([]string, 0, len(students))
	studentNameByID := make(map[string]string, len(students))
	for _, stu := range students {
		if len(filterSet) > 0 {
			if _, ok := filterSet[stu.StudentID]; !ok {
				continue
			}
		}
		targetStudents = append(targetStudents, stu)
		studentIDs = append(studentIDs, stu.StudentID)
		studentNameByID[stu.StudentID] = stu.DisplayName
	}
	if len(studentIDs) == 0 || execCtx.Services.Pool == nil {
		return nil, nil
	}

	rows, err := execCtx.Services.Pool.Query(
		ctx,
		`SELECT psl.student_user_id, u.id, u.display_name
		 FROM parent_student_links psl
		 JOIN users u ON u.id = psl.parent_user_id
		 WHERE psl.student_user_id = ANY($1)
		 ORDER BY psl.student_user_id ASC, u.display_name ASC`,
		studentIDs,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]resolvedBatchRecipient, 0, len(targetStudents))
	seen := map[string]struct{}{}
	for rows.Next() {
		var sid, pid, pname string
		if rows.Scan(&sid, &pid, &pname) == nil {
			key := sid + ":" + pid
			if _, dup := seen[key]; dup {
				continue
			}
			seen[key] = struct{}{}
			out = append(out, resolvedBatchRecipient{
				StudentID:   sid,
				StudentName: fallbackText(studentNameByID[sid], sid),
				ParentID:    pid,
				ParentName:  fallbackText(pname, pid),
				ClassID:     classID,
				ClassName:   className,
			})
		}
	}
	return out, nil
}

func buildBatchMessageIdempotencyKey(
	confirmationToken string,
	userID string,
	classID string,
	recipients []service.BatchTeacherMessageRecipient,
	subjectTemplate string,
	bodyTemplate string,
) string {
	token := strings.TrimSpace(confirmationToken)
	if token != "" {
		key := "agent_batch_" + token
		if len(key) <= 128 {
			return key
		}
		sum := sha256.Sum256([]byte(key))
		return "agent_batch_" + hex.EncodeToString(sum[:24])
	}
	pairs := make([]string, 0, len(recipients))
	for _, r := range recipients {
		pairs = append(pairs, r.StudentID+":"+r.ParentID)
	}
	slices.Sort(pairs)
	raw := strings.Join([]string{userID, classID, strings.Join(pairs, ","), subjectTemplate, bodyTemplate}, "|")
	sum := sha256.Sum256([]byte(raw))
	return "agent_batch_" + hex.EncodeToString(sum[:24])
}

func sendBatchParentMessagesTool() *ToolDefinition {
	return &ToolDefinition{
		Name:                 "send_batch_parent_messages",
		Description:          "【高风险】教师向本班多位学生家长批量群发个性化私信（支持 {{parentName}}、{{studentName}}、{{className}} 模板变量）。首次调用返回人工确认预览，确认后按确认令牌绑定幂等键安全群发。",
		Category:             CategoryHomeSchool,
		AllowedRoles:         []string{"teacher", "admin"},
		RiskLevel:            RiskHighRisk,
		RequiresConfirmation: true,
		InputSchema: JSONSchema{
			Type:                 "object",
			AdditionalProperties: new(false),
			Required:             []string{"classId", "bodyTemplate"},
			Properties: map[string]*JSONSchema{
				"classId":         {Type: "string", MinLength: new(1), MaxLength: new(64), Description: "目标班级 ID"},
				"subjectTemplate": {Type: "string", MaxLength: new(120), Description: "可选，私信主题模板（支持 {{parentName}}、{{studentName}}、{{className}}）"},
				"bodyTemplate":    {Type: "string", MinLength: new(1), MaxLength: new(2000), Description: "私信正文模板（支持 {{parentName}}、{{studentName}}、{{className}}）"},
				"locale":          {Type: "string", Enum: []any{"zh-CN", "en"}, Description: "可选，模板渲染语言，默认跟随当前用户语言"},
				"studentIds":      {Type: "array", MaxItems: new(service.MaxBatchMessageRecipients), Items: &JSONSchema{Type: "string", MinLength: new(1), MaxLength: new(64)}, Description: "可选，仅向指定学生已绑定的家长发送（省略 recipients 与 studentIds 时面向全班已绑定家长）"},
				"recipients": {
					Type:        "array",
					MaxItems:    new(service.MaxBatchMessageRecipients),
					Description: "可选，显式指定收件人列表（每项包含 studentId 与 parentId）",
					Items: &JSONSchema{
						Type:                 "object",
						AdditionalProperties: new(false),
						Required:             []string{"studentId", "parentId"},
						Properties: map[string]*JSONSchema{
							"studentId":   {Type: "string", MinLength: new(1), MaxLength: new(64)},
							"parentId":    {Type: "string", MinLength: new(1), MaxLength: new(64)},
							"classId":     {Type: "string", MinLength: new(1), MaxLength: new(64)},
							"studentName": {Type: "string", MaxLength: new(80)},
							"parentName":  {Type: "string", MaxLength: new(80)},
						},
					},
				},
			},
		},
		Guard: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) error {
			classID := strArg(args, "classId")
			if err := AssertTeacherOwnsClass(ctx, execCtx, classID); err != nil {
				return err
			}
			if rawRecips, ok := toAnySlice(args["recipients"]); ok {
				if len(rawRecips) > service.MaxBatchMessageRecipients {
					return NewGuardError(
						http.StatusBadRequest,
						"BATCH_RECIPIENT_LIMIT_EXCEEDED",
						fmt.Sprintf("A single batch cannot exceed %d recipients", service.MaxBatchMessageRecipients),
					)
				}
				seenClass := map[string]bool{classID: true}
				for _, item := range rawRecips {
					if m, ok := item.(map[string]any); ok {
						if cid := strings.TrimSpace(mapStr(m, "classId")); cid != "" && !seenClass[cid] {
							seenClass[cid] = true
							if err := AssertTeacherOwnsClass(ctx, execCtx, cid); err != nil {
								return err
							}
						}
					}
				}
			}
			return nil
		},
		BuildConfirmationPreview: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) (ConfirmationPreview, error) {
			classID := strArg(args, "classId")
			subjectTpl := strArg(args, "subjectTemplate")
			bodyTpl := strArg(args, "bodyTemplate")
			locale := strArg(args, "locale")
			if locale == "" {
				locale = execCtx.Locale
			}

			resolved, _ := resolveBatchParentRecipients(ctx, args, execCtx)
			recipientCount := len(resolved)

			sampleValues := service.BatchTemplateValues{
				ParentName:  "示例家长",
				StudentName: "示例学生",
				ClassName:   classID,
			}
			if recipientCount > 0 {
				sampleValues = service.BatchTemplateValues{
					ParentName:  resolved[0].ParentName,
					StudentName: resolved[0].StudentName,
					ClassName:   resolved[0].ClassName,
				}
			}
			renderedSample := service.RenderBatchMessageTemplate(bodyTpl, locale, sampleValues)

			items := make([]ResultCardItem, 0, min(recipientCount, 5)+2)
			items = append(items, ResultCardItem{
				ID: "batch_template",
				Title: fmt.Sprintf("模板正文%s", func() string {
					if subjectTpl != "" {
						return " · " + subjectTpl
					}
					return ""
				}()),
				Subtitle: textutil.TruncateRunes(bodyTpl, 160),
				Badge:    "模板",
			})
			items = append(items, ResultCardItem{
				ID:       "batch_rendered_sample",
				Title:    fmt.Sprintf("渲染样例（致 %s / %s家长）", sampleValues.ParentName, sampleValues.StudentName),
				Subtitle: textutil.TruncateRunes(renderedSample, 180),
				Badge:    "样例",
			})
			repLimit := min(recipientCount, 5)
			for i := range repLimit {
				r := resolved[i]
				items = append(items, ResultCardItem{
					ID:       r.StudentID + ":" + r.ParentID,
					Title:    fmt.Sprintf("%s（%s家长）", fallbackText(r.ParentName, r.ParentID), fallbackText(r.StudentName, r.StudentID)),
					Subtitle: fmt.Sprintf("studentId=%s · parentId=%s", r.StudentID, r.ParentID),
					Badge:    "收件人",
				})
			}

			summary := fmt.Sprintf("即将向班级 %s 的 %d 位家长群发私信。确认后将按确认令牌生成稳定幂等键投递，重复确认不会重复发送。", classID, recipientCount)
			if recipientCount == 0 {
				summary = fmt.Sprintf("即将向班级 %s 发送批量家长私信（当前未解析到具体收件人，请在确认前核对收件人列表）。", classID)
			}

			return ConfirmationPreview{
				Title:   fmt.Sprintf("待确认：批量发送家长私信（%d 位家长）", recipientCount),
				Summary: summary,
				Metrics: []ResultCardMetric{
					{Label: "目标班级", Value: classID},
					{Label: "收件人数", Value: recipientCount, Unit: "位", Tone: "warning"},
					{Label: "单批上限", Value: service.MaxBatchMessageRecipients, Unit: "位"},
				},
				Items: items,
			}, nil
		},
		Execute: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) (ToolHandlerResult, error) {
			if execCtx.Services == nil || execCtx.Services.CommSvc == nil {
				return ToolHandlerResult{}, NewGuardError(http.StatusServiceUnavailable, "SERVICE_UNAVAILABLE", "家校批量私信服务暂不可用")
			}
			classID := strArg(args, "classId")
			subjectTpl := strArg(args, "subjectTemplate")
			bodyTpl := strArg(args, "bodyTemplate")
			locale := strArg(args, "locale")
			if locale == "" {
				locale = execCtx.Locale
			}

			resolved, err := resolveBatchParentRecipients(ctx, args, execCtx)
			if err != nil {
				return ToolHandlerResult{}, err
			}
			if len(resolved) == 0 {
				return ToolHandlerResult{}, NewGuardError(http.StatusBadRequest, "VALIDATION_ERROR", "未找到可发送的已绑定家长收件人，请检查班级或收件人列表")
			}
			if len(resolved) > service.MaxBatchMessageRecipients {
				return ToolHandlerResult{}, NewGuardError(
					http.StatusBadRequest,
					"BATCH_RECIPIENT_LIMIT_EXCEEDED",
					fmt.Sprintf("A single batch cannot exceed %d recipients", service.MaxBatchMessageRecipients),
				)
			}

			recipients := make([]service.BatchTeacherMessageRecipient, 0, len(resolved))
			piiStudents := make([]string, 0, len(resolved))
			piiParents := make([]string, 0, len(resolved))
			for _, r := range resolved {
				cid := r.ClassID
				var cidPtr *string
				if cid != "" {
					cidPtr = &cid
				}
				recipients = append(recipients, service.BatchTeacherMessageRecipient{
					StudentID: r.StudentID,
					ParentID:  r.ParentID,
					ClassID:   cidPtr,
				})
				piiStudents = appendNonEmpty(piiStudents, r.StudentName)
				piiParents = appendNonEmpty(piiParents, r.ParentName)
			}

			idemKey := buildBatchMessageIdempotencyKey(
				execCtx.ConfirmationToken,
				execCtx.User.ID,
				classID,
				recipients,
				subjectTpl,
				bodyTpl,
			)

			resp, err := execCtx.Services.CommSvc.SendTeacherBatchMessages(ctx, execCtx.User, service.BatchTeacherMessageInput{
				IdempotencyKey:  idemKey,
				Recipients:      recipients,
				SubjectTemplate: subjectTpl,
				BodyTemplate:    bodyTpl,
				Locale:          locale,
			})
			if err != nil {
				return ToolHandlerResult{}, err
			}

			mapped := make([]ResultCardItem, 0, len(resp.Results))
			for _, r := range resp.Results {
				badge := "已发送"
				sub := fmt.Sprintf("studentId=%s · parentId=%s", r.StudentID, r.ParentID)
				if r.Status != "sent" {
					badge = "失败"
					if strings.TrimSpace(r.ErrorMessage) != "" {
						sub = r.ErrorMessage
					}
				}
				mapped = append(mapped, ResultCardItem{
					ID:       r.StudentID + ":" + r.ParentID,
					Title:    fmt.Sprintf("家长 %s（学生 %s）", r.ParentID, r.StudentID),
					Subtitle: sub,
					Badge:    badge,
					Meta:     map[string]any{"status": r.Status, "messageId": r.MessageID},
				})
			}
			items, total, truncated := TruncateItems(mapped, execCtx.MaxListItems)
			tCopy := total
			replayNote := ""
			if resp.IdempotentReplay {
				replayNote = "（命中幂等键，已复用原批次结果，未重复投递）"
			}
			tone := "success"
			if resp.FailedCount > 0 {
				tone = "warning"
			}
			return ToolHandlerResult{
				CardType: "batch_message",
				Title:    fmt.Sprintf("批量家长私信已完成（成功 %d/%d）", resp.SentCount, resp.TotalCount),
				Summary:  fmt.Sprintf("批次 %s 共处理 %d 位家长：成功 %d 位，失败 %d 位%s。", resp.BatchID, resp.TotalCount, resp.SentCount, resp.FailedCount, replayNote),
				Metrics: []ResultCardMetric{
					{Label: "批次 ID", Value: resp.BatchID},
					{Label: "发送成功", Value: resp.SentCount, Unit: "位", Tone: tone},
					{Label: "发送失败", Value: resp.FailedCount, Unit: "位"},
				},
				Items:      items,
				TotalCount: &tCopy,
				Truncated:  truncated,
				Data:       resp,
				PIIEntities: &ToolPIIEntities{
					StudentNames: piiStudents,
					ParentNames:  piiParents,
				},
			}, nil
		},
	}
}
