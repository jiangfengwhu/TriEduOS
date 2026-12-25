package agent

import (
	"context"
	"fmt"
	"net/http"

	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
)

func HomeSchoolTools() []*ToolDefinition {
	return []*ToolDefinition{
		getChildCompanionOverviewTool(),
		sendHomeSchoolMessageTool(),
		listAndAckNotificationsTool(),
	}
}

func getChildCompanionOverviewTool() *ToolDefinition {
	return &ToolDefinition{
		Name:         "get_child_companion_overview",
		Description:  "家长查询已绑定子女的学情伴学概览、近期作业/考勤汇总及周报列表。",
		Category:     CategoryHomeSchool,
		AllowedRoles: []string{"parent"},
		RiskLevel:    RiskRead,
		InputSchema: JSONSchema{
			Type:                 "object",
			AdditionalProperties: BoolPtr(false),
			Properties: map[string]*JSONSchema{
				"studentId":            {Type: "string", MinLength: IntPtr(1), MaxLength: IntPtr(64), Description: "已绑定子女的学生 ID（省略时自动选取第一位已绑定子女）"},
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

			items, total, truncated := TruncateItems(mappedReports, execCtx.MaxListItems)
			tCopy := total

			childName := targetStudentID
			if childMap, ok := childHub["child"].(map[string]any); ok {
				if dn := mapStr(childMap, "displayName"); dn != "" {
					childName = dn
				}
			}
			asgSummary, _ := childHub["assignmentSummary"].(map[string]any)
			attSummary, _ := childHub["attendanceSummary"].(map[string]any)
			avgScore := any("-")
			if asgSummary != nil && asgSummary["averageScore"] != nil {
				avgScore = asgSummary["averageScore"]
			}
			pendingAsg := mapInt(asgSummary, "pending")
			attRate := mapInt(attSummary, "rate")
			enrolledCount := 0
			if ec, ok := toAnySlice(childHub["enrolledClasses"]); ok {
				enrolledCount = len(ec)
			}

			return ToolHandlerResult{
				CardType: "companion_overview",
				Title:    fmt.Sprintf("%s 的伴学周报与概览", childName),
				Summary:  fmt.Sprintf("%s 所在班级 %d 个，平均分 %v，出勤率 %d%%，待完成作业 %d 项，已有周报 %d 份。", childName, enrolledCount, avgScore, attRate, pendingAsg, reportCount),
				Metrics: []ResultCardMetric{
					{Label: "平均分", Value: avgScore},
					{Label: "出勤率", Value: fmt.Sprintf("%d%%", attRate)},
					{Label: "待完成作业", Value: pendingAsg},
					{Label: "周报数量", Value: reportCount},
				},
				Items:      items,
				TotalCount: &tCopy,
				Truncated:  truncated,
				Data: map[string]any{
					"child":             childHub["child"],
					"assignmentSummary": asgSummary,
					"attendanceSummary": attSummary,
					"enrolledClasses":   childHub["enrolledClasses"],
					"weeklyReports":     reportsData,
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
			AdditionalProperties: BoolPtr(false),
			Required:             []string{"studentId", "body"},
			Properties: map[string]*JSONSchema{
				"studentId": {Type: "string", MinLength: IntPtr(1), MaxLength: IntPtr(64), Description: "关联学生 ID"},
				"teacherId": {Type: "string", MinLength: IntPtr(1), MaxLength: IntPtr(64), Description: "家长发消息时必填：目标教师 ID"},
				"parentId":  {Type: "string", MinLength: IntPtr(1), MaxLength: IntPtr(64), Description: "教师发消息时必填：目标家长 ID"},
				"classId":   {Type: "string", MinLength: IntPtr(1), MaxLength: IntPtr(64), Description: "可选关联班级 ID"},
				"subject":   {Type: "string", MaxLength: IntPtr(120), Description: "可选消息主题"},
				"body":      {Type: "string", MinLength: IntPtr(1), MaxLength: IntPtr(2000), Description: "私信正文内容"},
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
			AdditionalProperties: BoolPtr(false),
			Properties: map[string]*JSONSchema{
				"unreadOnly":        {Type: "boolean", Description: "是否仅查看未读通知"},
				"category":          {Type: "string", Enum: []any{"grade", "assignment", "announcement", "attendance", "message", "agent"}, Description: "按通知分类筛选"},
				"limit":             {Type: "integer", Minimum: Float64Ptr(1), Maximum: Float64Ptr(30), Description: "返回条数上限（默认最多 20 条）"},
				"ackNotificationId": {Type: "string", MinLength: IntPtr(1), MaxLength: IntPtr(64), Description: "可选，将指定通知 ID 标记为已读"},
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

			limit := intArg(args, "limit", execCtx.MaxListItems)
			if limit > execCtx.MaxListItems {
				limit = execCtx.MaxListItems
			}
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
