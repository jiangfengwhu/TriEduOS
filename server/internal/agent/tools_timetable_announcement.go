package agent

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
)

func TimetableAnnouncementTools() []*ToolDefinition {
	return []*ToolDefinition{
		getTimetableTool(),
		getChildTimetableOverridesTool(),
		acknowledgeParentAnnouncementTool(),
		listPendingLeavesAndAnnouncementsTool(),
		publishAnnouncementTool(),
		remindUnreadParentsTool(),
	}
}

func mapTimetableSlotToCardItem(slot repository.TimetableSlot) ResultCardItem {
	tName := slot.TeacherName
	if tName == "" {
		tName = "任课教师"
	}
	room := slot.Room
	if room == "" {
		room = "未指定教室"
	}
	return ResultCardItem{
		ID:       slot.ID,
		Title:    fmt.Sprintf("%s %s-%s %s", slot.DayOfWeek, slot.StartTime, slot.EndTime, slot.Subject),
		Subtitle: fmt.Sprintf("%s · %s", tName, room),
		Badge:    slot.DayOfWeek,
		Meta: map[string]any{
			"classId":     slot.ClassID,
			"subject":     slot.Subject,
			"teacherName": slot.TeacherName,
			"room":        slot.Room,
		},
	}
}

func getTimetableTool() *ToolDefinition {
	return &ToolDefinition{
		Name:         "get_timetable",
		Description:  "查询班级、学校或学生个人课表，支持按星期、班级、教室筛选。仅返回当前登录用户有权限访问的课表数据。",
		Category:     CategoryTimetableAnnouncement,
		AllowedRoles: []string{"teacher", "student", "parent", "admin"},
		RiskLevel:    RiskRead,
		InputSchema: JSONSchema{
			Type:                 "object",
			AdditionalProperties: new(false),
			Properties: map[string]*JSONSchema{
				"classId":       {Type: "string", MinLength: new(1), MaxLength: new(64), Description: "目标班级 ID"},
				"studentId":     {Type: "string", MinLength: new(1), MaxLength: new(64), Description: "家长查询时可指定已绑定子女的学生 ID"},
				"teacherUserId": {Type: "string", MinLength: new(1), MaxLength: new(64), Description: "教师或管理员按任课教师筛选课表"},
				"room":          {Type: "string", MinLength: new(1), MaxLength: new(64), Description: "按教室名称筛选"},
				"dayOfWeek":     {Type: "string", Enum: []any{"Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"}, Description: "按星期筛选"},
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
			classID := strArg(args, "classId")
			dayFilter := strArg(args, "dayOfWeek")
			roomFilter := strings.ToLower(strArg(args, "room"))

			var slots []repository.TimetableSlot
			var err error

			switch {
			case classID != "":
				slots, err = execCtx.Services.TimetableSvc.ListClassTimetable(ctx, execCtx.User, classID)
				if err != nil {
					return ToolHandlerResult{}, err
				}
			case execCtx.User.Role == "student":
				classes, cErr := execCtx.Services.ClassRepo.ListClassesForUser(ctx, execCtx.User)
				if cErr != nil {
					return ToolHandlerResult{}, cErr
				}
				for _, cls := range classes {
					clsSlots, sErr := execCtx.Services.TimetableSvc.ListClassTimetable(ctx, execCtx.User, cls.ID)
					if sErr == nil {
						slots = append(slots, clsSlots...)
					}
				}
			case execCtx.User.Role == "parent":
				targetStudentID := strArg(args, "studentId")
				if targetStudentID == "" {
					children, cErr := execCtx.Services.AuthSvc.ListLinkedChildren(ctx, execCtx.User)
					if cErr != nil {
						return ToolHandlerResult{}, cErr
					}
					if len(children) == 0 {
						return ToolHandlerResult{
							CardType: "timetable",
							Title:    "课表查询",
							Summary:  "当前账号尚未绑定子女，暂无可展示的课表。",
							Items:    []ResultCardItem{},
							Metrics:  []ResultCardMetric{{Label: "课程节数", Value: 0}},
							Data:     map[string]any{"slots": []any{}},
						}, nil
					}
					targetStudentID = children[0].StudentID
				}
				if err := AssertParentLinkedToChild(ctx, execCtx, targetStudentID); err != nil {
					return ToolHandlerResult{}, err
				}
				studentUser := &auth.AuthUser{
					ID:       targetStudentID,
					Role:     "student",
					SchoolID: execCtx.User.SchoolID,
				}
				classes, cErr := execCtx.Services.ClassRepo.ListClassesForUser(ctx, studentUser)
				if cErr != nil {
					return ToolHandlerResult{}, cErr
				}
				for _, cls := range classes {
					clsSlots, sErr := execCtx.Services.TimetableSvc.ListClassTimetable(ctx, execCtx.User, cls.ID)
					if sErr == nil {
						slots = append(slots, clsSlots...)
					}
				}
			default:
				slots, err = execCtx.Services.TimetableSvc.ListSchoolTimetable(ctx, execCtx.User, service.SchoolTimetableFilters{
					ClassID:       classID,
					TeacherUserID: strArg(args, "teacherUserId"),
					Room:          strArg(args, "room"),
				})
				if err != nil {
					return ToolHandlerResult{}, err
				}
			}

			filtered := make([]repository.TimetableSlot, 0, len(slots))
			for _, s := range slots {
				if dayFilter != "" && s.DayOfWeek != dayFilter {
					continue
				}
				if roomFilter != "" && strings.ToLower(s.Room) != roomFilter {
					continue
				}
				filtered = append(filtered, s)
			}

			mapped := make([]ResultCardItem, 0, len(filtered))
			for _, s := range filtered {
				mapped = append(mapped, mapTimetableSlotToCardItem(s))
			}
			items, total, truncated := TruncateItems(mapped, execCtx.MaxListItems)
			tCopy := total
			title := "课表安排"
			if dayFilter != "" {
				title = dayFilter + " 课表安排"
			}
			suffix := ""
			if truncated {
				suffix = fmt.Sprintf("（已展示前 %d 条）", len(items))
			}
			uiArtifact := BuildTimetableConflictPayload(filtered, execCtx.User.Role)
			conflictTone := "success"
			if uiArtifact.ConflictCount > 0 {
				conflictTone = "danger"
			}
			summary := fmt.Sprintf("共查询到 %d 节课程安排%s。", total, suffix)
			if uiArtifact.ConflictCount > 0 {
				summary = fmt.Sprintf("共查询到 %d 节课程安排%s，检测到 %d 处时间冲突。", total, suffix, uiArtifact.ConflictCount)
			}
			return ToolHandlerResult{
				SchemaVersion: uiArtifact.SchemaVersion,
				CardType:      "timetable",
				UIComponent:   uiArtifact.UIComponent,
				UIPayload:     uiArtifact.UIPayload,
				Title:         title,
				Summary:       summary,
				Metrics: []ResultCardMetric{
					{Label: "课程节数", Value: total},
					{Label: "当前展示", Value: len(items)},
					{Label: "冲突检测", Value: uiArtifact.ConflictCount, Unit: "处", Tone: conflictTone},
				},
				Items:         items,
				Actions:       uiArtifact.Actions,
				FollowUpChips: uiArtifact.FollowUpChips,
				TotalCount:    &tCopy,
				Truncated:     truncated,
				Data:          map[string]any{"slots": filtered, "totalCount": total, "conflictCount": uiArtifact.ConflictCount},
			}, nil
		},
	}
}

func publishAnnouncementTool() *ToolDefinition {
	return &ToolDefinition{
		Name:         "publish_announcement",
		Description:  "向指定班级或全校发布公告，并自动向目标受众发送站内通知。",
		Category:     CategoryTimetableAnnouncement,
		AllowedRoles: []string{"teacher", "admin"},
		RiskLevel:    RiskWrite,
		InputSchema: JSONSchema{
			Type:                 "object",
			AdditionalProperties: new(false),
			Required:             []string{"titleZh", "bodyZh"},
			Properties: map[string]*JSONSchema{
				"classId":  {Type: "string", MinLength: new(1), MaxLength: new(64), Description: "目标班级 ID（为空时发给全校）"},
				"titleZh":  {Type: "string", MinLength: new(1), MaxLength: new(120), Description: "公告中文标题"},
				"titleEn":  {Type: "string", MinLength: new(1), MaxLength: new(160), Description: "公告英文标题"},
				"bodyZh":   {Type: "string", MinLength: new(1), MaxLength: new(2000), Description: "公告中文正文"},
				"bodyEn":   {Type: "string", MinLength: new(1), MaxLength: new(2000), Description: "公告英文正文"},
				"audience": {Type: "string", Enum: []any{"all", "teachers", "students", "parents"}, Description: "目标受众范围"},
				"priority": {Type: "string", Enum: []any{"normal", "important", "urgent"}, Description: "公告优先级"},
			},
		},
		Guard: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) error {
			if cid := strArg(args, "classId"); cid != "" {
				return AssertTeacherOwnsClass(ctx, execCtx, cid)
			}
			if execCtx.User == nil || execCtx.User.Role != "admin" {
				return NewGuardError(http.StatusForbidden, "FORBIDDEN", "仅学校管理员可发布全校公告，请指定目标班级（classId）。")
			}
			return nil
		},
		Execute: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) (ToolHandlerResult, error) {
			var classPtr *string
			if cid := strArg(args, "classId"); cid != "" {
				classPtr = &cid
			}
			audience := strArg(args, "audience")
			if audience == "" {
				audience = "all"
			}
			priority := strArg(args, "priority")
			if priority == "" {
				priority = "normal"
			}
			titleZh := strArg(args, "titleZh")
			titleEn := strArg(args, "titleEn")
			if titleEn == "" {
				titleEn = titleZh
			}
			bodyZh := strArg(args, "bodyZh")
			bodyEn := strArg(args, "bodyEn")
			if bodyEn == "" {
				bodyEn = bodyZh
			}

			created, err := execCtx.Services.CommSvc.CreateAnnouncement(ctx, execCtx.User, service.CreateAnnouncementInput{
				ClassID:  classPtr,
				TitleZh:  titleZh,
				TitleEn:  titleEn,
				BodyZh:   bodyZh,
				BodyEn:   bodyEn,
				Audience: audience,
				Priority: priority,
			})
			if err != nil {
				return ToolHandlerResult{}, err
			}

			scope := "全校"
			classMeta := "school"
			if classPtr != nil {
				scope = "班级 " + *classPtr
				classMeta = *classPtr
			}
			return ToolHandlerResult{
				CardType: "announcement",
				Title:    fmt.Sprintf("公告已发布：%s", created.TitleZh),
				Summary:  fmt.Sprintf("已向 %s（受众：%s）发布公告并推送站内通知。", scope, audience),
				Metrics: []ResultCardMetric{
					{Label: "公告 ID", Value: created.ID},
					{Label: "优先级", Value: priority},
					{Label: "受众", Value: audience},
				},
				Items: []ResultCardItem{{
					ID:       created.ID,
					Title:    created.TitleZh,
					Subtitle: truncateRunes(created.BodyZh, 120),
					Badge:    priority,
					Meta:     map[string]any{"audience": audience, "classId": classMeta},
				}},
				Data: map[string]any{"announcement": created},
			}, nil
		},
	}
}

func remindUnreadParentsTool() *ToolDefinition {
	return &ToolDefinition{
		Name:         "remind_unread_parents",
		Description:  "针对指定公告，向尚未确认已读的家长发送二次提醒。",
		Category:     CategoryTimetableAnnouncement,
		AllowedRoles: []string{"teacher", "admin"},
		RiskLevel:    RiskWrite,
		InputSchema: JSONSchema{
			Type:                 "object",
			AdditionalProperties: new(false),
			Required:             []string{"announcementId"},
			Properties: map[string]*JSONSchema{
				"announcementId": {Type: "string", MinLength: new(1), MaxLength: new(64), Description: "公告 ID"},
				"parentIds":      {Type: "array", MaxItems: new(50), Items: &JSONSchema{Type: "string", MinLength: new(1), MaxLength: new(64)}, Description: "可选，仅提醒指定的家长 ID 列表"},
			},
		},
		Guard: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) error {
			if execCtx.Services == nil || execCtx.Services.Pool == nil {
				return nil
			}
			annID := strArg(args, "announcementId")
			var schoolID string
			var classID *string
			err := execCtx.Services.Pool.QueryRow(ctx, `
				SELECT school_id, class_id FROM announcements WHERE id = $1 LIMIT 1`, annID).
				Scan(&schoolID, &classID)
			if err != nil {
				if errors.Is(err, pgx.ErrNoRows) {
					return NewGuardError(http.StatusNotFound, "NOT_FOUND", fmt.Sprintf(`Announcement %q was not found`, annID))
				}
				return err
			}
			if err := AssertSameSchool(execCtx.User, schoolID, fmt.Sprintf(`announcement %q`, annID)); err != nil {
				return err
			}
			if classID != nil && *classID != "" && execCtx.User.Role == "teacher" {
				return AssertTeacherOwnsClass(ctx, execCtx, *classID)
			}
			return nil
		},
		Execute: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) (ToolHandlerResult, error) {
			_, hasParentIDs := args["parentIds"]
			res, err := execCtx.Services.CommSvc.RemindUnreadParents(ctx, execCtx.User, strArg(args, "announcementId"), strSliceArg(args, "parentIds"), hasParentIDs)
			if err != nil {
				return ToolHandlerResult{}, err
			}
			reminded := mapInt(res, "remindedCount")
			remindedIDs, _ := toAnySlice(res["remindedParentIds"])
			return ToolHandlerResult{
				CardType: "announcement",
				Title:    "公告未读家长催读完成",
				Summary:  fmt.Sprintf("已提醒 %d 位未读家长，最近催读时间 %s。", reminded, mapStr(res, "lastRemindedAt")),
				Metrics: []ResultCardMetric{
					{Label: "本次提醒人数", Value: reminded, Tone: "success"},
					{Label: "已提醒家长数", Value: len(remindedIDs)},
				},
				Data: res,
			}, nil
		},
	}
}

func listPendingLeavesAndAnnouncementsTool() *ToolDefinition {
	return &ToolDefinition{
		Name:         "list_pending_leaves_and_announcements",
		Description:  "查询指定班级的请假申请列表（含 requestId）与近期班级公告回执情况（含 announcementId 与未读统计）。",
		Category:     CategoryTimetableAnnouncement,
		AllowedRoles: []string{"teacher", "admin"},
		RiskLevel:    RiskRead,
		InputSchema: JSONSchema{
			Type:                 "object",
			AdditionalProperties: new(false),
			Required:             []string{"classId"},
			Properties: map[string]*JSONSchema{
				"classId":              {Type: "string", MinLength: new(1), MaxLength: new(64), Description: "目标班级 ID"},
				"leaveStatus":          {Type: "string", Enum: []any{"pending", "approved", "rejected", "all"}, Description: "请假单状态筛选，默认 pending"},
				"includeAnnouncements": {Type: "boolean", Description: "是否同时返回班级公告及已读回执统计，默认 true"},
			},
		},
		Guard: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) error {
			return AssertTeacherOwnsClass(ctx, execCtx, strArg(args, "classId"))
		},
		Execute: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) (ToolHandlerResult, error) {
			classID := strArg(args, "classId")
			leaveStatus := strArg(args, "leaveStatus")
			if leaveStatus == "" {
				leaveStatus = "pending"
			}
			statusQuery := leaveStatus
			if statusQuery == "all" {
				statusQuery = ""
			}

			leaves, err := execCtx.Services.AttendanceSvc.ListClassLeaveRequests(ctx, execCtx.User, classID, statusQuery)
			if err != nil {
				return ToolHandlerResult{}, err
			}

			includeAnn := boolArg(args, "includeAnnouncements", true)
			var announcements []repository.AnnouncementItem
			if includeAnn {
				if anns, aErr := execCtx.Services.CommSvc.ListAnnouncements(ctx, execCtx.User, classID); aErr == nil {
					announcements = anns
				}
			}

			mapped := make([]ResultCardItem, 0, len(leaves)+len(announcements))
			leaveData := make([]map[string]any, 0, len(leaves))
			piiStudentNames := make([]string, 0, len(leaves)*2)
			piiParentNames := make([]string, 0, len(leaves)*2)
			piiClassNames := make([]string, 0, len(leaves))
			for _, lv := range leaves {
				piiStudentNames = appendNonEmpty(piiStudentNames, lv.StudentName, lv.StudentNameEn)
				piiParentNames = appendNonEmpty(piiParentNames, lv.ParentName, lv.ParentNameEn)
				piiClassNames = appendNonEmpty(piiClassNames, lv.ClassName, lv.ClassNameEn)
				leaveData = append(leaveData, map[string]any{
					"requestId":   lv.ID,
					"studentId":   lv.StudentID,
					"studentName": lv.StudentName,
					"leaveType":   lv.LeaveType,
					"startDate":   lv.StartDate,
					"endDate":     lv.EndDate,
					"reason":      lv.Reason,
					"status":      lv.Status,
				})
				mapped = append(mapped, ResultCardItem{
					ID:       lv.ID,
					Title:    fmt.Sprintf("[请假] %s (%s)", lv.StudentName, lv.LeaveType),
					Subtitle: fmt.Sprintf("%s ~ %s · %s · requestId=%s", lv.StartDate, lv.EndDate, truncateRunes(lv.Reason, 60), lv.ID),
					Badge:    lv.Status,
					Meta:     map[string]any{"type": "leave_request", "requestId": lv.ID, "studentId": lv.StudentID},
				})
			}

			annData := make([]map[string]any, 0, len(announcements))
			unreadAnnCount := 0
			for _, ann := range announcements {
				ackCount := 0
				if ann.AcknowledgedCount != nil {
					ackCount = *ann.AcknowledgedCount
				}
				totalParents := 0
				if ann.TargetParentCount != nil {
					totalParents = *ann.TargetParentCount
				}
				unread := max(totalParents-ackCount, 0)
				if unread > 0 {
					unreadAnnCount++
				}
				annData = append(annData, map[string]any{
					"announcementId":    ann.ID,
					"titleZh":           ann.TitleZh,
					"priority":          ann.Priority,
					"acknowledgedCount": ackCount,
					"totalParents":      totalParents,
					"unreadParents":     unread,
				})
				mapped = append(mapped, ResultCardItem{
					ID:       ann.ID,
					Title:    fmt.Sprintf("[公告] %s", ann.TitleZh),
					Subtitle: fmt.Sprintf("已读 %d/%d 家长（未读 %d）· announcementId=%s", ackCount, totalParents, unread, ann.ID),
					Badge:    ann.Priority,
					Meta:     map[string]any{"type": "announcement", "announcementId": ann.ID, "unreadParents": unread},
				})
			}

			items, total, truncated := TruncateItems(mapped, execCtx.MaxListItems)
			tCopy := total
			leaveTone := "success"
			if len(leaves) > 0 && leaveStatus == "pending" {
				leaveTone = "warning"
			}
			annTone := "success"
			if unreadAnnCount > 0 {
				annTone = "warning"
			}

			uiArtifact := BuildApprovalAndReminderPayload(classID, leaveStatus, leaves, announcements)
			return ToolHandlerResult{
				SchemaVersion: uiArtifact.SchemaVersion,
				CardType:      "leaves_and_announcements",
				UIComponent:   uiArtifact.UIComponent,
				UIPayload:     uiArtifact.UIPayload,
				Title:         "班级请假审批与公告回执",
				Summary:       fmt.Sprintf("班级 %s 共有 %d 条匹配请假单、%d 条公告（其中 %d 条存在未读家长）。", classID, len(leaves), len(announcements), unreadAnnCount),
				Metrics: []ResultCardMetric{
					{Label: "匹配请假单", Value: len(leaves), Tone: leaveTone},
					{Label: "班级公告", Value: len(announcements)},
					{Label: "含未读公告", Value: unreadAnnCount, Tone: annTone},
				},
				Items:         items,
				Actions:       uiArtifact.Actions,
				FollowUpChips: uiArtifact.FollowUpChips,
				TotalCount:    &tCopy,
				Truncated:     truncated,
				Data: map[string]any{
					"classId":       classID,
					"leaveRequests": leaveData,
					"announcements": annData,
				},
				PIIEntities: &ToolPIIEntities{
					StudentNames: piiStudentNames,
					ParentNames:  piiParentNames,
					ClassNames:   piiClassNames,
				},
			}, nil
		},
	}
}

func formatOverrideTypeLabel(overrideType string) string {
	switch strings.ToLower(strings.TrimSpace(overrideType)) {
	case "substitute":
		return "代课"
	case "cancel", "cancelled":
		return "停课"
	case "reschedule", "swap", "move":
		return "调课"
	default:
		if strings.TrimSpace(overrideType) != "" {
			return overrideType
		}
		return "临时调整"
	}
}

func getChildTimetableOverridesTool() *ToolDefinition {
	return &ToolDefinition{
		Name:         "get_child_timetable_overrides",
		Description:  "家长查询已绑定子女所在班级在指定日期区间内的单日临时调课、代课或停课覆盖记录。",
		Category:     CategoryTimetableAnnouncement,
		AllowedRoles: []string{"parent"},
		RiskLevel:    RiskRead,
		InputSchema: JSONSchema{
			Type:                 "object",
			AdditionalProperties: new(false),
			Properties: map[string]*JSONSchema{
				"studentId": {Type: "string", MinLength: new(1), MaxLength: new(64), Description: "已绑定子女的学生 ID（省略时自动选取第一位已绑定子女）"},
				"fromDate":  {Type: "string", Pattern: `^\d{4}-\d{2}-\d{2}$`, Description: "起始日期（YYYY-MM-DD，省略时默认今天）"},
				"toDate":    {Type: "string", Pattern: `^\d{4}-\d{2}-\d{2}$`, Description: "结束日期（YYYY-MM-DD，省略时默认未来 7 天）"},
			},
		},
		Guard: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) error {
			if sid := strArg(args, "studentId"); sid != "" {
				return AssertParentLinkedToChild(ctx, execCtx, sid)
			}
			return nil
		},
		Execute: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) (ToolHandlerResult, error) {
			if execCtx.Services == nil || execCtx.Services.TimetableSvc == nil || execCtx.Services.AuthSvc == nil || execCtx.Services.ClassRepo == nil {
				return ToolHandlerResult{}, NewGuardError(http.StatusServiceUnavailable, "SERVICE_UNAVAILABLE", "临时调代课查询服务暂不可用")
			}

			children, err := execCtx.Services.AuthSvc.ListLinkedChildren(ctx, execCtx.User)
			if err != nil {
				return ToolHandlerResult{}, err
			}
			if len(children) == 0 {
				return ToolHandlerResult{
					CardType: "timetable_overrides",
					Title:    "临时调代课安排",
					Summary:  "当前家长账号尚未绑定任何子女，暂无可查询的班级调代课记录。",
					Metrics:  []ResultCardMetric{{Label: "已绑定子女", Value: 0}},
					Items:    []ResultCardItem{},
					Data:     map[string]any{"overrides": []any{}},
				}, nil
			}

			targetStudentID := strArg(args, "studentId")
			if targetStudentID == "" {
				targetStudentID = children[0].StudentID
			}
			if err := AssertParentLinkedToChild(ctx, execCtx, targetStudentID); err != nil {
				return ToolHandlerResult{}, err
			}

			fromDate := strArg(args, "fromDate")
			toDate := strArg(args, "toDate")
			if fromDate == "" && toDate == "" {
				now := time.Now()
				fromDate = now.Format("2006-01-02")
				toDate = now.AddDate(0, 0, 7).Format("2006-01-02")
			}

			studentUser := &auth.AuthUser{
				ID:       targetStudentID,
				Role:     "student",
				SchoolID: execCtx.User.SchoolID,
			}
			classes, err := execCtx.Services.ClassRepo.ListClassesForUser(ctx, studentUser)
			if err != nil {
				return ToolHandlerResult{}, err
			}

			allOverrides := make([]repository.TimetableDateOverride, 0)
			for _, cls := range classes {
				overrides, oErr := execCtx.Services.TimetableSvc.ListClassTimetableOverrides(ctx, execCtx.User, cls.ID, fromDate, toDate)
				if oErr != nil {
					return ToolHandlerResult{}, oErr
				}
				allOverrides = append(allOverrides, overrides...)
			}

			cancelCount := 0
			adjustCount := 0
			mapped := make([]ResultCardItem, 0, len(allOverrides))
			for _, ov := range allOverrides {
				typeLabel := formatOverrideTypeLabel(ov.OverrideType)
				if strings.EqualFold(ov.OverrideType, "cancel") || strings.EqualFold(ov.OverrideType, "cancelled") {
					cancelCount++
				} else {
					adjustCount++
				}
				timeSpan := strings.TrimSpace(ov.StartTime)
				if strings.TrimSpace(ov.EndTime) != "" {
					timeSpan = fmt.Sprintf("%s-%s", strings.TrimSpace(ov.StartTime), strings.TrimSpace(ov.EndTime))
				}
				titleParts := []string{ov.OverrideDate}
				if strings.TrimSpace(ov.PeriodLabel) != "" {
					titleParts = append(titleParts, strings.TrimSpace(ov.PeriodLabel))
				}
				if timeSpan != "" {
					titleParts = append(titleParts, timeSpan)
				}
				if strings.TrimSpace(ov.Subject) != "" {
					titleParts = append(titleParts, strings.TrimSpace(ov.Subject))
				}
				subParts := make([]string, 0, 4)
				if strings.TrimSpace(ov.ClassName) != "" {
					subParts = append(subParts, strings.TrimSpace(ov.ClassName))
				}
				if strings.TrimSpace(ov.TeacherName) != "" {
					subParts = append(subParts, "任课："+strings.TrimSpace(ov.TeacherName))
				}
				if strings.TrimSpace(ov.Room) != "" {
					subParts = append(subParts, "教室："+strings.TrimSpace(ov.Room))
				}
				if strings.TrimSpace(ov.Reason) != "" {
					subParts = append(subParts, "说明："+truncateRunes(strings.TrimSpace(ov.Reason), 80))
				}
				mapped = append(mapped, ResultCardItem{
					ID:       ov.ID,
					Title:    strings.Join(titleParts, " · "),
					Subtitle: strings.Join(subParts, " · "),
					Badge:    typeLabel,
					Meta: map[string]any{
						"classId":      ov.ClassID,
						"overrideDate": ov.OverrideDate,
						"overrideType": ov.OverrideType,
						"subject":      ov.Subject,
					},
				})
			}

			items, total, truncated := TruncateItems(mapped, execCtx.MaxListItems)
			tCopy := total
			rangeText := "近期"
			if fromDate != "" && toDate != "" {
				rangeText = fmt.Sprintf("%s 至 %s", fromDate, toDate)
			} else if fromDate != "" {
				rangeText = fromDate + " 起"
			} else if toDate != "" {
				rangeText = "截至 " + toDate
			}

			summary := fmt.Sprintf("%s 共有 %d 条临时调代课记录（调课/代课 %d 条，停课 %d 条）。", rangeText, total, adjustCount, cancelCount)
			if total == 0 {
				summary = fmt.Sprintf("%s 暂无临时调课、代课或停课记录，按原周课表正常上课。", rangeText)
			}

			return ToolHandlerResult{
				CardType: "timetable_overrides",
				Title:    "单日临时调代课记录",
				Summary:  summary,
				Metrics: []ResultCardMetric{
					{Label: "调代课总数", Value: total, Unit: "条"},
					{Label: "调课/代课", Value: adjustCount, Unit: "条"},
					{Label: "停课取消", Value: cancelCount, Unit: "条"},
				},
				Items:      items,
				TotalCount: &tCopy,
				Truncated:  truncated,
				FollowUpChips: []ResultCardFollowUpChip{
					{
						ID:     "view-regular-timetable",
						Label:  "查看常规周课表",
						Prompt: "查看孩子本周常规课表安排",
					},
					{
						ID:     "view-child-praise",
						Label:  "查看近期课堂表扬",
						Prompt: "查看孩子近期获得的课堂表扬和成长记录",
					},
					{
						ID:     "ack-unread-announcements",
						Label:  "确认未读学校公告回执",
						Prompt: "帮我查看并确认未读的学校公告回执",
					},
				},
				Data: map[string]any{
					"studentId": targetStudentID,
					"fromDate":  fromDate,
					"toDate":    toDate,
					"overrides": allOverrides,
				},
			}, nil
		},
	}
}

func acknowledgeParentAnnouncementTool() *ToolDefinition {
	return &ToolDefinition{
		Name:                 "acknowledge_parent_announcement",
		Description:          "经家长确认后提交指定学校或班级公告的正式已读回执，并返回回执确认时间。支持显式传入 studentId 或由当前家长会话上下文自动补齐已绑定子女 ID。",
		Category:             CategoryTimetableAnnouncement,
		AllowedRoles:         []string{"parent"},
		RiskLevel:            RiskWrite,
		RequiresConfirmation: true,
		InputSchema: JSONSchema{
			Type:                 "object",
			AdditionalProperties: new(false),
			Required:             []string{"announcementId"},
			Properties: map[string]*JSONSchema{
				"announcementId": {Type: "string", MinLength: new(1), MaxLength: new(64), Description: "待确认已读回执的学校公告 ID"},
				"studentId":      {Type: "string", MinLength: new(1), MaxLength: new(64), Description: "可选，关联的已绑定子女学生 ID；未传时将优先从当前家长会话上下文自动回填"},
			},
		},
		Guard: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) error {
			sid := strArg(args, "studentId")
			if sid == "" && execCtx != nil && execCtx.AgentContext != nil {
				sid = strings.TrimSpace(execCtx.AgentContext.StudentID)
			}
			if sid != "" {
				if err := AssertParentLinkedToChild(ctx, execCtx, sid); err != nil {
					return err
				}
			}
			annID := strArg(args, "announcementId")
			if annID == "" {
				return NewGuardError(http.StatusBadRequest, "INVALID_ARGUMENT", "announcementId 不能为空")
			}
			if execCtx.Services != nil && execCtx.Services.CommRepo != nil && execCtx.Services.CommRepo.Pool() != nil {
				rec, err := execCtx.Services.CommRepo.GetAnnouncementByID(ctx, annID)
				if err != nil {
					return err
				}
				if rec.SchoolID != execCtx.User.SchoolID {
					return NewGuardError(http.StatusForbidden, "FORBIDDEN", "无权访问其他学校的公告")
				}
				if rec.ClassID != nil && strings.TrimSpace(*rec.ClassID) != "" {
					if err := AssertCanReadClass(ctx, execCtx, strings.TrimSpace(*rec.ClassID)); err != nil {
						return err
					}
				} else if rec.Audience != "all" && rec.Audience != "parents" {
					return NewGuardError(http.StatusForbidden, "FORBIDDEN", "该公告不对家长开放回执确认")
				}
			}
			return nil
		},
		Execute: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) (ToolHandlerResult, error) {
			if execCtx.Services == nil || execCtx.Services.CommSvc == nil {
				return ToolHandlerResult{}, NewGuardError(http.StatusServiceUnavailable, "SERVICE_UNAVAILABLE", "公告回执服务暂不可用")
			}
			sid := strArg(args, "studentId")
			if sid == "" && execCtx != nil && execCtx.AgentContext != nil {
				sid = strings.TrimSpace(execCtx.AgentContext.StudentID)
			}
			if sid != "" {
				if err := AssertParentLinkedToChild(ctx, execCtx, sid); err != nil {
					return ToolHandlerResult{}, err
				}
			}
			annID := strArg(args, "announcementId")
			res, err := execCtx.Services.CommSvc.AcknowledgeAnnouncement(ctx, execCtx.User, annID)
			if err != nil {
				return ToolHandlerResult{}, err
			}
			data := make(map[string]any, len(res)+1)
			for k, v := range res {
				data[k] = v
			}
			if sid != "" {
				data["studentId"] = sid
			}
			ackAt, _ := res["acknowledgedAt"].(string)
			summary := fmt.Sprintf("已完成学校公告 %s 的家长已读回执确认。", annID)
			if strings.TrimSpace(ackAt) != "" {
				summary = fmt.Sprintf("已完成学校公告 %s 的家长已读回执确认（确认时间：%s）。", annID, ackAt)
			}
			itemMeta := map[string]any{
				"announcementId": annID,
				"acknowledged":   true,
				"acknowledgedAt": ackAt,
			}
			if sid != "" {
				itemMeta["studentId"] = sid
			}
			return ToolHandlerResult{
				CardType: "announcement_receipt",
				Title:    "学校公告回执已确认",
				Summary:  summary,
				Metrics: []ResultCardMetric{
					{Label: "回执状态", Value: "已确认", Tone: "success"},
				},
				Items: []ResultCardItem{
					{
						ID:       annID,
						Title:    fmt.Sprintf("公告 %s 已读回执", annID),
						Subtitle: fmt.Sprintf("确认时间：%s", ackAt),
						Badge:    "已确认",
						Meta:     itemMeta,
					},
				},
				FollowUpChips: []ResultCardFollowUpChip{
					{
						ID:     "view-child-praise-after-ack",
						Label:  "查看近期课堂表扬",
						Prompt: "查看孩子近期获得的课堂表扬和成长记录",
					},
					{
						ID:     "check-overrides-after-ack",
						Label:  "核对本周临时调代课",
						Prompt: "帮我核对孩子本周是否有临时调课、代课或停课安排",
					},
				},
				Data: data,
			}, nil
		},
	}
}
