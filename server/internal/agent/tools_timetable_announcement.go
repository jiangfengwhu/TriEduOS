package agent

import (
	"context"
	"errors"
	"fmt"
	"maps"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
	"github.com/jiangfengwhu/TriEduOS/server/internal/textutil"
)

func TimetableAnnouncementTools() []*ToolDefinition {
	return []*ToolDefinition{
		getTimetableTool(),
		listTimetableOverridesTool(),
		createTimetableDateOverrideTool(),
		swapTimetableDateOverridesTool(),
		getTimetableOverrideHandoverPackTool(),
		respondTimetableOverrideHandoverTool(),
		submitTimetableOverrideFeedbackTool(),
		getChildTimetableOverridesTool(),
		getAnnouncementDetailTool(),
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
		Description:  "查询班级、学校或学生个人课表，支持按星期、班级、教室及日期范围筛选（传入 fromDate/toDate 时自动合并单日调代课记录）。仅返回当前登录用户有权限访问的课表数据。",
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
				"fromDate":      {Type: "string", Pattern: `^\d{4}-\d{2}-\d{2}$`, Description: "可选，起始日期（YYYY-MM-DD），传入时合并返回该日期范围内的单日调代课覆盖记录"},
				"toDate":        {Type: "string", Pattern: `^\d{4}-\d{2}-\d{2}$`, Description: "可选，结束日期（YYYY-MM-DD），传入时合并返回该日期范围内的单日调代课覆盖记录"},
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
			fromDate := strArg(args, "fromDate")
			toDate := strArg(args, "toDate")
			includeOverrides := fromDate != "" || toDate != ""

			var slots []repository.TimetableSlot
			var overrides []repository.TimetableDateOverride
			var err error

			switch {
			case classID != "":
				slots, err = execCtx.Services.TimetableSvc.ListClassTimetable(ctx, execCtx.User, classID)
				if err != nil {
					return ToolHandlerResult{}, err
				}
				if includeOverrides {
					if ovs, oErr := execCtx.Services.TimetableSvc.ListClassTimetableOverrides(ctx, execCtx.User, classID, fromDate, toDate); oErr == nil {
						overrides = append(overrides, ovs...)
					}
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
					if includeOverrides {
						if ovs, oErr := execCtx.Services.TimetableSvc.ListClassTimetableOverrides(ctx, execCtx.User, cls.ID, fromDate, toDate); oErr == nil {
							overrides = append(overrides, ovs...)
						}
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
							Data:     map[string]any{"slots": []any{}, "overrides": []any{}},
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
					if includeOverrides {
						if ovs, oErr := execCtx.Services.TimetableSvc.ListClassTimetableOverrides(ctx, execCtx.User, cls.ID, fromDate, toDate); oErr == nil {
							overrides = append(overrides, ovs...)
						}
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
				if includeOverrides {
					if ovs, oErr := execCtx.Services.TimetableSvc.ListSchoolTimetableOverrides(ctx, execCtx.User, classID, fromDate, toDate); oErr == nil {
						overrides = append(overrides, ovs...)
					}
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

			mapped := make([]ResultCardItem, 0, len(filtered)+len(overrides))
			for _, s := range filtered {
				mapped = append(mapped, mapTimetableSlotToCardItem(s))
			}
			for _, ov := range overrides {
				mapped = append(mapped, mapTimetableOverrideToCardItem(ov))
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
			overrideNote := ""
			if includeOverrides {
				overrideNote = fmt.Sprintf("，含 %d 条单日调代课记录", len(overrides))
			}
			summary := fmt.Sprintf("共查询到 %d 节课程安排%s%s。", len(filtered), overrideNote, suffix)
			if uiArtifact.ConflictCount > 0 {
				summary = fmt.Sprintf("共查询到 %d 节课程安排%s%s，检测到 %d 处时间冲突。", len(filtered), overrideNote, suffix, uiArtifact.ConflictCount)
			}
			metrics := []ResultCardMetric{
				{Label: "课程节数", Value: len(filtered)},
				{Label: "当前展示", Value: len(items)},
				{Label: "冲突检测", Value: uiArtifact.ConflictCount, Unit: "处", Tone: conflictTone},
			}
			if includeOverrides {
				metrics = append(metrics, ResultCardMetric{Label: "单日调代课", Value: len(overrides), Unit: "条"})
			}
			data := map[string]any{
				"slots":         filtered,
				"totalCount":    total,
				"conflictCount": uiArtifact.ConflictCount,
			}
			if includeOverrides {
				data["fromDate"] = fromDate
				data["toDate"] = toDate
				data["overrides"] = overrides
			}
			return ToolHandlerResult{
				SchemaVersion: uiArtifact.SchemaVersion,
				CardType:      "timetable",
				UIComponent:   uiArtifact.UIComponent,
				UIPayload:     uiArtifact.UIPayload,
				Title:         title,
				Summary:       summary,
				Metrics:       metrics,
				Items:         items,
				Actions:       uiArtifact.Actions,
				FollowUpChips: uiArtifact.FollowUpChips,
				TotalCount:    &tCopy,
				Truncated:     truncated,
				Data:          data,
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
		BuildConfirmationPreview: func(_ context.Context, args map[string]any, _ *ToolExecutionContext) (ConfirmationPreview, error) {
			title := fallbackText(strArg(args, "titleZh"), fallbackText(strArg(args, "titleEn"), "未命名公告"))
			scope := "全校范围"
			if cid := strArg(args, "classId"); cid != "" {
				scope = "班级 " + cid
			}
			return ConfirmationPreview{
				Title:   fmt.Sprintf("确认发布公告：《%s》", title),
				Summary: fmt.Sprintf("将向%s发布公告《%s》并推送站内通知，确认前不会落库或外发。", scope, title),
			}, nil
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
					Subtitle: textutil.TruncateRunes(created.BodyZh, 120),
					Badge:    priority,
					Meta:     map[string]any{"audience": audience, "classId": classMeta},
				}},
				Data: map[string]any{"announcement": created},
			}, nil
		},
	}
}

func checkRemindUnreadParentsPermission(
	ctx context.Context,
	user *auth.AuthUser,
	annID, schoolID string,
	classID *string,
	authorUserID string,
	getTeacherClassRole func(ctx context.Context, user *auth.AuthUser, classID string) (string, error),
) error {
	if err := AssertSameSchool(user, schoolID, fmt.Sprintf(`announcement %q`, annID)); err != nil {
		return err
	}
	if user.Role == "admin" || authorUserID == user.ID {
		return nil
	}
	if classID != nil && strings.TrimSpace(*classID) != "" {
		cid := strings.TrimSpace(*classID)
		role, err := getTeacherClassRole(ctx, user, cid)
		if err == nil && repository.CanClassRolePerform(role, repository.ClassActionAnnouncementManage) {
			return nil
		}
	}
	return NewGuardError(http.StatusForbidden, "FORBIDDEN", "Not authorized to manage this announcement")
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
			var authorUserID string
			err := execCtx.Services.Pool.QueryRow(ctx, `
				SELECT school_id, class_id, author_user_id FROM announcements WHERE id = $1 AND deleted_at IS NULL LIMIT 1`, annID).
				Scan(&schoolID, &classID, &authorUserID)
			if err != nil {
				if errors.Is(err, pgx.ErrNoRows) {
					return NewGuardError(http.StatusNotFound, "NOT_FOUND", fmt.Sprintf(`Announcement %q was not found`, annID))
				}
				return err
			}
			classRepo := execCtx.Services.ClassRepo
			if classRepo == nil {
				classRepo = repository.NewClassRepository(execCtx.Services.Pool)
			}
			return checkRemindUnreadParentsPermission(ctx, execCtx.User, annID, schoolID, classID, authorUserID, func(c context.Context, u *auth.AuthUser, cid string) (string, error) {
				roles, rErr := classRepo.ListTeacherClassRoles(c, u, []string{cid})
				if rErr != nil {
					return "", rErr
				}
				return roles[cid], nil
			})
		},
		BuildConfirmationPreview: func(_ context.Context, args map[string]any, _ *ToolExecutionContext) (ConfirmationPreview, error) {
			annID := strArg(args, "announcementId")
			pids := strSliceArg(args, "parentIds")
			targetDesc := "全部未读家长"
			if len(pids) > 0 {
				targetDesc = fmt.Sprintf("指定的 %d 位未读家长", len(pids))
			}
			return ConfirmationPreview{
				Title:   fmt.Sprintf("确认向%s发送公告催读提醒", targetDesc),
				Summary: fmt.Sprintf("将针对公告 %s 向%s发送站内催读提醒，确认前不会发送。", annID, targetDesc),
			}, nil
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
					Subtitle: fmt.Sprintf("%s ~ %s · %s · requestId=%s", lv.StartDate, lv.EndDate, textutil.TruncateRunes(lv.Reason, 60), lv.ID),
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
			citations := make([]CitationItem, 0, min(len(announcements), 5))
			for _, ann := range announcements {
				if len(citations) >= 5 {
					break
				}
				if ann.ID == "" {
					continue
				}
				ackCount := 0
				if ann.AcknowledgedCount != nil {
					ackCount = *ann.AcknowledgedCount
				}
				totalParents := 0
				if ann.TargetParentCount != nil {
					totalParents = *ann.TargetParentCount
				}
				citations = append(citations, CitationItem{
					EntityType: "announcement",
					EntityID:   ann.ID,
					Label:      fallbackText(ann.TitleZh, ann.ID),
					Sublabel:   fmt.Sprintf("已读 %d/%d 家长", ackCount, totalParents),
					Snippet:    textutil.TruncateRunes(ann.BodyZh, 120),
					TargetTab:  resolveCitationTargetTab(execCtx.User.Role, "announcement"),
					ClassID:    classID,
					ToolName:   "list_pending_leaves_and_announcements",
				})
			}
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
				Citations: citations,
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
					subParts = append(subParts, "说明："+textutil.TruncateRunes(strings.TrimSpace(ov.Reason), 80))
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

			artifact := BuildTimetableOverridesPayload(
				targetStudentID,
				fromDate,
				toDate,
				allOverrides,
				execCtx.User.Role,
			)

			return ToolHandlerResult{
				SchemaVersion: artifact.SchemaVersion,
				CardType:      "timetable_overrides",
				UIComponent:   artifact.UIComponent,
				Title:         "单日临时调代课记录",
				Summary:       summary,
				Metrics: []ResultCardMetric{
					{Label: "调代课总数", Value: total, Unit: "条"},
					{Label: "调课/代课", Value: adjustCount, Unit: "条"},
					{Label: "停课取消", Value: cancelCount, Unit: "条"},
				},
				Items:         items,
				Actions:       artifact.Actions,
				FollowUpChips: artifact.FollowUpChips,
				UIPayload:     artifact.UIPayload,
				TotalCount:    &tCopy,
				Truncated:     truncated,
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

// validateAcknowledgeParentAnnouncementScope 校验家长签收目标公告的跨校隔离、班级归属与受众边界：
// 当会话或参数携带已绑定子女 studentID 且目标公告绑定了 class_id 时，必须通过 checkStudentEnrolled
// 验证该绑定子女确实入读目标公告所属班级，避免多子女家长跨会话越界签收其他子女班级公告；
// 未绑定具体子女时回退至 checkCanReadClass 校验家长亲子班级关联。
func validateAcknowledgeParentAnnouncementScope(
	ctx context.Context,
	annSchoolID string,
	annClassID *string,
	annAudience string,
	userSchoolID string,
	boundStudentID string,
	checkStudentEnrolled func(ctx context.Context, classID, studentID string) error,
	checkCanReadClass func(ctx context.Context, classID string) error,
) error {
	if strings.TrimSpace(annSchoolID) == "" || strings.TrimSpace(userSchoolID) == "" || strings.TrimSpace(annSchoolID) != strings.TrimSpace(userSchoolID) {
		return NewGuardError(http.StatusForbidden, "FORBIDDEN", "无权访问其他学校的公告")
	}
	if annClassID != nil && strings.TrimSpace(*annClassID) != "" {
		targetClassID := strings.TrimSpace(*annClassID)
		if sid := strings.TrimSpace(boundStudentID); sid != "" {
			return checkStudentEnrolled(ctx, targetClassID, sid)
		}
		return checkCanReadClass(ctx, targetClassID)
	}
	if annAudience != "all" && annAudience != "parents" {
		return NewGuardError(http.StatusForbidden, "FORBIDDEN", "该公告不对家长开放回执确认")
	}
	return nil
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
			if execCtx != nil && execCtx.Services != nil && execCtx.Services.CommRepo != nil && execCtx.Services.CommRepo.Pool() != nil {
				rec, err := execCtx.Services.CommRepo.GetAnnouncementByID(ctx, annID)
				if err != nil {
					return err
				}
				return validateAcknowledgeParentAnnouncementScope(
					ctx,
					rec.SchoolID,
					rec.ClassID,
					rec.Audience,
					execCtx.User.SchoolID,
					sid,
					func(c context.Context, classID, studentID string) error {
						return AssertStudentEnrolledInClass(c, execCtx, classID, studentID)
					},
					func(c context.Context, classID string) error {
						return AssertCanReadClass(c, execCtx, classID)
					},
				)
			}
			return nil
		},
		BuildConfirmationPreview: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) (ConfirmationPreview, error) {
			annID := strArg(args, "announcementId")
			title := annID
			if execCtx != nil && execCtx.Services != nil && execCtx.Services.CommRepo != nil && execCtx.Services.CommRepo.Pool() != nil && annID != "" {
				if rec, err := execCtx.Services.CommRepo.GetAnnouncementByID(ctx, annID); err == nil && strings.TrimSpace(rec.TitleZh) != "" {
					title = fmt.Sprintf("《%s》（%s）", strings.TrimSpace(rec.TitleZh), annID)
				}
			}
			return ConfirmationPreview{
				Title:   "确认提交学校公告已读回执",
				Summary: fmt.Sprintf("将提交学校公告 %s 的家长已读回执并记录确认时间，确认前不会写入回执状态。", title),
			}, nil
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
			maps.Copy(data, res)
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

func formatHandoverStatusLabel(status string) string {
	switch strings.ToLower(strings.TrimSpace(status)) {
	case "accepted":
		return "已接单"
	case "declined":
		return "已拒单"
	case "pending":
		return "待接单"
	default:
		return ""
	}
}

func mapTimetableOverrideToCardItem(ov repository.TimetableDateOverride) ResultCardItem {
	typeLabel := formatOverrideTypeLabel(ov.OverrideType)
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
	subParts := make([]string, 0, 6)
	if strings.TrimSpace(ov.ClassName) != "" {
		subParts = append(subParts, strings.TrimSpace(ov.ClassName))
	}
	if strings.TrimSpace(ov.TeacherName) != "" {
		subParts = append(subParts, "任课："+strings.TrimSpace(ov.TeacherName))
	}
	if strings.TrimSpace(ov.Room) != "" {
		subParts = append(subParts, "教室："+strings.TrimSpace(ov.Room))
	}
	if hsLabel := formatHandoverStatusLabel(ov.HandoverStatus); hsLabel != "" {
		subParts = append(subParts, "交接："+hsLabel)
	}
	if strings.TrimSpace(ov.HandoverNote) != "" {
		subParts = append(subParts, "备注："+textutil.TruncateRunes(strings.TrimSpace(ov.HandoverNote), 80))
	}
	if strings.TrimSpace(ov.Reason) != "" {
		subParts = append(subParts, "说明："+textutil.TruncateRunes(strings.TrimSpace(ov.Reason), 80))
	}
	meta := map[string]any{
		"classId":        ov.ClassID,
		"baseSlotId":     ov.BaseSlotID,
		"overrideDate":   ov.OverrideDate,
		"overrideType":   ov.OverrideType,
		"subject":        ov.Subject,
		"room":           ov.Room,
		"handoverStatus": strings.TrimSpace(ov.HandoverStatus),
		"handoverNote":   strings.TrimSpace(ov.HandoverNote),
	}
	if ov.HandoverRespondedAt != nil && strings.TrimSpace(*ov.HandoverRespondedAt) != "" {
		meta["handoverRespondedAt"] = strings.TrimSpace(*ov.HandoverRespondedAt)
	}
	if strings.TrimSpace(ov.PostClassProgress) != "" {
		meta["postClassProgress"] = textutil.TruncateRunes(strings.TrimSpace(ov.PostClassProgress), 200)
	}
	if ov.LessonPlanID != nil && strings.TrimSpace(*ov.LessonPlanID) != "" {
		meta["lessonPlanId"] = strings.TrimSpace(*ov.LessonPlanID)
	}
	return ResultCardItem{
		ID:       ov.ID,
		Title:    strings.Join(titleParts, " · "),
		Subtitle: strings.Join(subParts, " · "),
		Badge:    typeLabel,
		Meta:     meta,
	}
}

func listTimetableOverridesTool() *ToolDefinition {
	return &ToolDefinition{
		Name:         "list_timetable_overrides",
		Description:  "教师或管理员查询指定班级或全校在日期范围内的单日临时调课、代课或停课覆盖记录。",
		Category:     CategoryTimetableAnnouncement,
		AllowedRoles: []string{"teacher", "admin"},
		RiskLevel:    RiskRead,
		InputSchema: JSONSchema{
			Type:                 "object",
			AdditionalProperties: new(false),
			Properties: map[string]*JSONSchema{
				"classId":  {Type: "string", MinLength: new(1), MaxLength: new(64), Description: "可选，目标班级 ID；省略时查询本校全部调代课记录"},
				"fromDate": {Type: "string", Pattern: `^\d{4}-\d{2}-\d{2}$`, Description: "可选，起始日期（YYYY-MM-DD，默认今天）"},
				"toDate":   {Type: "string", Pattern: `^\d{4}-\d{2}-\d{2}$`, Description: "可选，结束日期（YYYY-MM-DD，默认未来 7 天）"},
			},
		},
		Guard: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) error {
			if cid := strArg(args, "classId"); cid != "" {
				return AssertCanReadClass(ctx, execCtx, cid)
			}
			return nil
		},
		Execute: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) (ToolHandlerResult, error) {
			if execCtx.Services == nil || execCtx.Services.TimetableSvc == nil {
				return ToolHandlerResult{}, NewGuardError(http.StatusServiceUnavailable, "SERVICE_UNAVAILABLE", "单日调代课查询服务暂不可用")
			}
			classID := strArg(args, "classId")
			fromDate := strArg(args, "fromDate")
			toDate := strArg(args, "toDate")
			if fromDate == "" && toDate == "" {
				now := time.Now()
				fromDate = now.Format("2006-01-02")
				toDate = now.AddDate(0, 0, 7).Format("2006-01-02")
			}

			var overrides []repository.TimetableDateOverride
			var err error
			if classID != "" {
				overrides, err = execCtx.Services.TimetableSvc.ListClassTimetableOverrides(ctx, execCtx.User, classID, fromDate, toDate)
			} else {
				overrides, err = execCtx.Services.TimetableSvc.ListSchoolTimetableOverrides(ctx, execCtx.User, "", fromDate, toDate)
			}
			if err != nil {
				return ToolHandlerResult{}, err
			}

			cancelCount, adjustCount := 0, 0
			mapped := make([]ResultCardItem, 0, len(overrides))
			for _, ov := range overrides {
				if strings.EqualFold(ov.OverrideType, "cancelled") || strings.EqualFold(ov.OverrideType, "cancel") {
					cancelCount++
				} else {
					adjustCount++
				}
				mapped = append(mapped, mapTimetableOverrideToCardItem(ov))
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
			summary := fmt.Sprintf("%s 共查询到 %d 条单日调代课记录（调课/代课 %d 条，停课 %d 条）。", rangeText, total, adjustCount, cancelCount)
			if total == 0 {
				summary = fmt.Sprintf("%s 暂无单日临时调课、代课或停课记录。", rangeText)
			}

			artifact := BuildTimetableOverridesPayload(
				classID,
				fromDate,
				toDate,
				overrides,
				execCtx.User.Role,
			)

			return ToolHandlerResult{
				SchemaVersion: artifact.SchemaVersion,
				CardType:      "timetable_overrides",
				UIComponent:   artifact.UIComponent,
				Title:         "单日临时调代课记录",
				Summary:       summary,
				Metrics: []ResultCardMetric{
					{Label: "调代课总数", Value: total, Unit: "条"},
					{Label: "调课/代课", Value: adjustCount, Unit: "条"},
					{Label: "停课取消", Value: cancelCount, Unit: "条"},
				},
				Items:         items,
				Actions:       artifact.Actions,
				FollowUpChips: artifact.FollowUpChips,
				UIPayload:     artifact.UIPayload,
				TotalCount:    &tCopy,
				Truncated:     truncated,
				Data: map[string]any{
					"classId":   classID,
					"fromDate":  fromDate,
					"toDate":    toDate,
					"overrides": overrides,
				},
			}, nil
		},
	}
}

func isoDateWeekdayShort(dateStr string) string {
	parsed, err := time.Parse("2006-01-02", strings.TrimSpace(dateStr))
	if err != nil {
		return ""
	}
	return weekdayShort(parsed)
}

func createTimetableDateOverrideTool() *ToolDefinition {
	return &ToolDefinition{
		Name:                 "create_timetable_date_override",
		Description:          "【高风险】为指定班级在特定日期创建单日临时调课（reschedule）、代课（substitute）或停课（cancelled）覆盖记录，并自动检测时间冲突与通知学生家长。首次调用需人工二次确认。",
		Category:             CategoryTimetableAnnouncement,
		AllowedRoles:         []string{"teacher", "admin"},
		RiskLevel:            RiskHighRisk,
		RequiresConfirmation: true,
		InputSchema: JSONSchema{
			Type:                 "object",
			AdditionalProperties: new(false),
			Required:             []string{"classId", "overrideDate", "overrideType"},
			Properties: map[string]*JSONSchema{
				"classId":       {Type: "string", MinLength: new(1), MaxLength: new(64), Description: "目标班级 ID"},
				"baseSlotId":    {Type: "string", MinLength: new(1), MaxLength: new(64), Description: "可选，被覆盖的原周课表节次 ID"},
				"overrideDate":  {Type: "string", Pattern: `^\d{4}-\d{2}-\d{2}$`, Description: "生效日期（YYYY-MM-DD）"},
				"overrideType":  {Type: "string", Enum: []any{"substitute", "reschedule", "cancelled"}, Description: "调整类型：substitute（代课）、reschedule（调课）或 cancelled（停课）"},
				"teacherUserId": {Type: "string", MinLength: new(1), MaxLength: new(64), Description: "可选，代课或调课后的任课教师 ID"},
				"periodLabel":   {Type: "string", MaxLength: new(64), Description: "可选，节次标签（如“第3节”）"},
				"startTime":     {Type: "string", Pattern: `^\d{2}:\d{2}$`, Description: "开始时间（HH:MM；停课或指定 baseSlotId 时可省略）"},
				"endTime":       {Type: "string", Pattern: `^\d{2}:\d{2}$`, Description: "结束时间（HH:MM；停课或指定 baseSlotId 时可省略）"},
				"subject":       {Type: "string", MaxLength: new(80), Description: "课程科目（停课或指定 baseSlotId 时可省略）"},
				"room":          {Type: "string", MaxLength: new(64), Description: "可选，教室名称"},
				"reason":        {Type: "string", MaxLength: new(300), Description: "可选，调代课或停课原因说明"},
				"handoverNote":  {Type: "string", MaxLength: new(500), Description: "可选，代课交接备注（如本节进度、重点提醒）"},
				"lessonPlanId":  {Type: "string", MinLength: new(1), MaxLength: new(64), Description: "可选，关联的教案 ID（供代课教师在交接包中查看）"},
			},
		},
		Guard: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) error {
			if err := AssertTeacherOwnsClass(ctx, execCtx, strArg(args, "classId")); err != nil {
				return err
			}
			overrideType := strArg(args, "overrideType")
			startTime := strArg(args, "startTime")
			endTime := strArg(args, "endTime")
			if overrideType != "cancelled" && startTime != "" && endTime != "" && startTime >= endTime {
				return NewGuardError(http.StatusBadRequest, "INVALID_TIME_RANGE", "endTime must be later than startTime")
			}
			return nil
		},
		BuildConfirmationPreview: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) (ConfirmationPreview, error) {
			classID := strArg(args, "classId")
			baseSlotID := strArg(args, "baseSlotId")
			overrideDate := strArg(args, "overrideDate")
			overrideType := strArg(args, "overrideType")
			typeLabel := formatOverrideTypeLabel(overrideType)
			startTime := strArg(args, "startTime")
			endTime := strArg(args, "endTime")
			subject := strArg(args, "subject")
			room := strArg(args, "room")
			periodLabel := strArg(args, "periodLabel")
			teacherUserID := strArg(args, "teacherUserId")
			reason := strArg(args, "reason")

			baseSlotDesc := "新增/未绑定原节次"
			if execCtx.Services != nil && execCtx.Services.TimetableSvc != nil && baseSlotID != "" {
				if slots, err := execCtx.Services.TimetableSvc.ListClassTimetable(ctx, execCtx.User, classID); err == nil {
					for _, s := range slots {
						if s.ID == baseSlotID {
							baseSlotDesc = fmt.Sprintf("%s %s-%s %s（%s）", s.DayOfWeek, s.StartTime, s.EndTime, s.Subject, fallbackText(s.TeacherName, s.TeacherUserID))
							if startTime == "" {
								startTime = s.StartTime
							}
							if endTime == "" {
								endTime = s.EndTime
							}
							if subject == "" {
								subject = s.Subject
							}
							if room == "" {
								room = s.Room
							}
							if periodLabel == "" {
								periodLabel = s.PeriodLabel
							}
							if teacherUserID == "" {
								teacherUserID = s.TeacherUserID
							}
							break
						}
					}
				}
			}
			if teacherUserID == "" && execCtx.User != nil {
				teacherUserID = execCtx.User.ID
			}

			// Pre-flight conflict detection for human confirmation preview
			conflictCount := 0
			conflictMsgs := make([]string, 0)
			if overrideType != "cancelled" && startTime != "" && endTime != "" && execCtx.Services != nil && execCtx.Services.TimetableSvc != nil {
				dow := isoDateWeekdayShort(overrideDate)
				if dow != "" {
					schoolSlots, sErr := execCtx.Services.TimetableSvc.ListSchoolTimetable(ctx, execCtx.User, service.SchoolTimetableFilters{})
					existingOvs, oErr := execCtx.Services.TimetableSvc.ListSchoolTimetableOverrides(ctx, execCtx.User, "", overrideDate, overrideDate)
					if sErr == nil {
						overriddenBaseIDs := map[string]struct{}{}
						if baseSlotID != "" {
							overriddenBaseIDs[baseSlotID] = struct{}{}
						}
						for _, ov := range existingOvs {
							if ov.BaseSlotID != nil && *ov.BaseSlotID != "" {
								overriddenBaseIDs[*ov.BaseSlotID] = struct{}{}
							}
						}
						effective := make([]service.TimetableSlotLike, 0, len(schoolSlots)+len(existingOvs))
						for _, bs := range schoolSlots {
							if bs.DayOfWeek != dow {
								continue
							}
							if _, replaced := overriddenBaseIDs[bs.ID]; replaced {
								continue
							}
							effective = append(effective, service.TimetableSlotLike{
								ID:            bs.ID,
								ClassID:       bs.ClassID,
								ClassName:     bs.ClassName,
								TeacherUserID: bs.TeacherUserID,
								TeacherName:   bs.TeacherName,
								DayOfWeek:     bs.DayOfWeek,
								StartTime:     bs.StartTime,
								EndTime:       bs.EndTime,
								Subject:       bs.Subject,
								Room:          bs.Room,
							})
						}
						if oErr == nil {
							for _, ov := range existingOvs {
								if ov.OverrideType == "cancelled" {
									continue
								}
								if baseSlotID != "" && ov.BaseSlotID != nil && *ov.BaseSlotID == baseSlotID {
									continue
								}
								effective = append(effective, service.TimetableSlotLike{
									ID:            ov.ID,
									ClassID:       ov.ClassID,
									ClassName:     ov.ClassName,
									TeacherUserID: ov.TeacherUserID,
									TeacherName:   ov.TeacherName,
									DayOfWeek:     dow,
									StartTime:     ov.StartTime,
									EndTime:       ov.EndTime,
									Subject:       ov.Subject,
									Room:          ov.Room,
								})
							}
						}
						conflicts := service.DetectTimetableSlotConflicts(service.TimetableSlotLike{
							ClassID:       classID,
							TeacherUserID: teacherUserID,
							DayOfWeek:     dow,
							StartTime:     startTime,
							EndTime:       endTime,
							Subject:       subject,
							Room:          room,
						}, effective, "")
						conflictCount = len(conflicts)
						for _, cf := range conflicts {
							conflictMsgs = append(conflictMsgs, cf.Message)
						}
					}
				}
			}

			newPlan := fmt.Sprintf("%s %s-%s %s", fallbackText(periodLabel, "单日调整"), fallbackText(startTime, "--:--"), fallbackText(endTime, "--:--"), fallbackText(subject, "待确认科目"))
			if room != "" {
				newPlan += " · 教室 " + room
			}
			if overrideType == "cancelled" {
				newPlan = fmt.Sprintf("停课取消（%s）", fallbackText(subject, baseSlotDesc))
			}

			conflictTone := "success"
			conflictVal := "无冲突"
			summary := fmt.Sprintf("即将为班级 %s 在 %s 创建「%s」单日课表覆盖（原节次：%s；新安排：%s），确认后将落库并通知学生与家长。", classID, overrideDate, typeLabel, baseSlotDesc, newPlan)
			if conflictCount > 0 {
				conflictTone = "danger"
				conflictVal = fmt.Sprintf("检测到 %d 处冲突", conflictCount)
				summary = fmt.Sprintf("【冲突预警】%s 在 %s 创建「%s」存在 %d 处时间冲突（%s）。请调整时间/教师/教室后再确认。", classID, overrideDate, typeLabel, conflictCount, strings.Join(conflictMsgs, "；"))
			}

			items := []ResultCardItem{
				{
					ID:       fallbackText(baseSlotID, overrideDate),
					Title:    fmt.Sprintf("%s · %s", overrideDate, typeLabel),
					Subtitle: fmt.Sprintf("原节次：%s → 新安排：%s", baseSlotDesc, newPlan),
					Badge:    "pending_confirmation",
				},
			}
			if reason != "" {
				items = append(items, ResultCardItem{
					ID:       "override_reason",
					Title:    "调整原因",
					Subtitle: reason,
					Badge:    "说明",
				})
			}
			if handoverNote := strArg(args, "handoverNote"); handoverNote != "" {
				items = append(items, ResultCardItem{
					ID:       "override_handover_note",
					Title:    "代课交接备注",
					Subtitle: textutil.TruncateRunes(handoverNote, 200),
					Badge:    "交接",
				})
			}
			for idx, cm := range conflictMsgs {
				items = append(items, ResultCardItem{
					ID:       fmt.Sprintf("conflict_%d", idx+1),
					Title:    "时间冲突检测",
					Subtitle: cm,
					Badge:    "冲突",
				})
			}

			return ConfirmationPreview{
				Title:   fmt.Sprintf("待确认：创建%s安排（%s）", typeLabel, overrideDate),
				Summary: summary,
				Metrics: []ResultCardMetric{
					{Label: "生效日期", Value: overrideDate},
					{Label: "调整类型", Value: typeLabel},
					{Label: "冲突检测", Value: conflictVal, Tone: conflictTone},
				},
				Items: items,
			}, nil
		},
		Execute: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) (ToolHandlerResult, error) {
			if execCtx.Services == nil || execCtx.Services.TimetableSvc == nil {
				return ToolHandlerResult{}, NewGuardError(http.StatusServiceUnavailable, "SERVICE_UNAVAILABLE", "单日调代课服务暂不可用")
			}
			classID := strArg(args, "classId")
			created, err := execCtx.Services.TimetableSvc.CreateTimetableDateOverride(ctx, execCtx.User, classID, service.CreateTimetableDateOverrideInput{
				BaseSlotID:    strArg(args, "baseSlotId"),
				OverrideDate:  strArg(args, "overrideDate"),
				OverrideType:  strArg(args, "overrideType"),
				TeacherUserID: strArg(args, "teacherUserId"),
				PeriodLabel:   strArg(args, "periodLabel"),
				StartTime:     strArg(args, "startTime"),
				EndTime:       strArg(args, "endTime"),
				Subject:       strArg(args, "subject"),
				Room:          strArg(args, "room"),
				Reason:        strArg(args, "reason"),
				HandoverNote:  strArg(args, "handoverNote"),
				LessonPlanID:  strArg(args, "lessonPlanId"),
			})
			if err != nil {
				return ToolHandlerResult{}, err
			}
			typeLabel := formatOverrideTypeLabel(created.OverrideType)
			return ToolHandlerResult{
				CardType: "timetable_override",
				Title:    fmt.Sprintf("单日%s已生效（%s）", typeLabel, created.OverrideDate),
				Summary:  fmt.Sprintf("已为班级 %s 在 %s 创建「%s」单日调代课覆盖并推送站内通知。", created.ClassID, created.OverrideDate, typeLabel),
				Metrics: []ResultCardMetric{
					{Label: "覆盖记录 ID", Value: created.ID},
					{Label: "生效日期", Value: created.OverrideDate},
					{Label: "调整类型", Value: typeLabel, Tone: "success"},
				},
				Items: []ResultCardItem{mapTimetableOverrideToCardItem(*created)},
				Data:  map[string]any{"override": created},
			}, nil
		},
	}
}

func getAnnouncementDetailTool() *ToolDefinition {
	loadAuthorizedAnnouncement := func(ctx context.Context, execCtx *ToolExecutionContext, annID string) (*repository.AnnouncementRecord, error) {
		if execCtx == nil || execCtx.Services == nil || execCtx.Services.Pool == nil {
			return nil, NewGuardError(http.StatusServiceUnavailable, "DB_UNAVAILABLE", "Database pool is not available")
		}
		commRepo := repository.NewCommunicationRepository(execCtx.Services.Pool)
		rec, err := commRepo.GetAnnouncementByID(ctx, annID)
		if err != nil {
			return nil, err
		}
		if err := AssertSameSchool(execCtx.User, rec.SchoolID, fmt.Sprintf("announcement %q", annID)); err != nil {
			return nil, err
		}
		classID := ""
		if rec.ClassID != nil {
			classID = strings.TrimSpace(*rec.ClassID)
		}
		switch execCtx.User.Role {
		case "admin":
			return rec, nil
		case "teacher":
			if rec.AuthorUserID == execCtx.User.ID || classID == "" {
				return rec, nil
			}
			if err := AssertCanReadClass(ctx, execCtx, classID); err != nil {
				return nil, err
			}
			return rec, nil
		case "student":
			if rec.Audience != "all" && rec.Audience != "students" {
				return nil, NewGuardError(http.StatusForbidden, "FORBIDDEN", "该公告不对学生受众开放", map[string]any{"announcementId": annID})
			}
			if classID != "" {
				if err := AssertStudentEnrolledInClass(ctx, execCtx, classID, execCtx.User.ID); err != nil {
					return nil, err
				}
			}
			return rec, nil
		case "parent":
			if rec.Audience != "all" && rec.Audience != "parents" {
				return nil, NewGuardError(http.StatusForbidden, "FORBIDDEN", "该公告不对家长受众开放", map[string]any{"announcementId": annID})
			}
			if classID != "" {
				if err := AssertCanReadClass(ctx, execCtx, classID); err != nil {
					return nil, err
				}
			}
			return rec, nil
		default:
			return nil, NewGuardError(http.StatusForbidden, "FORBIDDEN", "无权查看该公告详情")
		}
	}

	return &ToolDefinition{
		Name:         "get_announcement_detail",
		Description:  "按公告 ID 读取公告完整标题、正文、受众、优先级与发布时间，严格校验学校、受众与班级权限。",
		Category:     CategoryTimetableAnnouncement,
		AllowedRoles: []string{"teacher", "student", "parent", "admin"},
		RiskLevel:    RiskRead,
		InputSchema: JSONSchema{
			Type:                 "object",
			AdditionalProperties: new(false),
			Required:             []string{"announcementId"},
			Properties: map[string]*JSONSchema{
				"announcementId": {Type: "string", MinLength: new(1), MaxLength: new(64), Description: "目标公告 ID"},
			},
		},
		Guard: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) error {
			_, err := loadAuthorizedAnnouncement(ctx, execCtx, strArg(args, "announcementId"))
			return err
		},
		Execute: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) (ToolHandlerResult, error) {
			annID := strArg(args, "announcementId")
			rec, err := loadAuthorizedAnnouncement(ctx, execCtx, annID)
			if err != nil {
				return ToolHandlerResult{}, err
			}

			title := strings.TrimSpace(rec.TitleZh)
			body := strings.TrimSpace(rec.BodyZh)
			if execCtx.Locale == "en" {
				if strings.TrimSpace(rec.TitleEn) != "" {
					title = strings.TrimSpace(rec.TitleEn)
				}
				if strings.TrimSpace(rec.BodyEn) != "" {
					body = strings.TrimSpace(rec.BodyEn)
				}
			}
			if title == "" {
				title = strings.TrimSpace(rec.TitleEn)
			}
			if body == "" {
				body = strings.TrimSpace(rec.BodyEn)
			}

			classIDStr := ""
			if rec.ClassID != nil {
				classIDStr = strings.TrimSpace(*rec.ClassID)
			}

			return ToolHandlerResult{
				CardType: "announcement",
				Title:    fmt.Sprintf("公告详情：%s", title),
				Summary:  fmt.Sprintf("公告《%s》（受众：%s · 优先级：%s · 发布时间：%s）。", title, rec.Audience, rec.Priority, repository.FormatISO(rec.PublishedAt)),
				Metrics: []ResultCardMetric{
					{Label: "受众", Value: rec.Audience},
					{Label: "优先级", Value: rec.Priority},
					{Label: "置顶", Value: rec.IsPinned > 0},
				},
				Items: []ResultCardItem{{
					ID:       rec.ID,
					Title:    title,
					Subtitle: textutil.TruncateRunes(body, 200),
					Badge:    rec.Priority,
					Meta: map[string]any{
						"audience":    rec.Audience,
						"classId":     classIDStr,
						"publishedAt": repository.FormatISO(rec.PublishedAt),
					},
				}},
				Data: map[string]any{
					"id":          rec.ID,
					"titleZh":     rec.TitleZh,
					"titleEn":     rec.TitleEn,
					"bodyZh":      rec.BodyZh,
					"bodyEn":      rec.BodyEn,
					"audience":    rec.Audience,
					"priority":    rec.Priority,
					"isPinned":    rec.IsPinned > 0,
					"classId":     classIDStr,
					"publishedAt": repository.FormatISO(rec.PublishedAt),
				},
				Citations: []CitationItem{{
					EntityType: "announcement",
					EntityID:   rec.ID,
					Label:      title,
					Sublabel:   fmt.Sprintf("受众：%s · %s", rec.Audience, rec.Priority),
					Snippet:    textutil.TruncateRunes(body, 120),
					TargetTab:  resolveCitationTargetTab(execCtx.User.Role, "announcement"),
					ClassID:    classIDStr,
					ToolName:   "get_announcement_detail",
				}},
			}, nil
		},
	}
}

func parseSwapSideArg(args map[string]any, key string) service.SwapDateOverrideSide {
	raw, ok := args[key].(map[string]any)
	if !ok || raw == nil {
		return service.SwapDateOverrideSide{}
	}
	return service.SwapDateOverrideSide{
		ClassID:      mapStr(raw, "classId"),
		OverrideDate: mapStr(raw, "overrideDate"),
		BaseSlotID:   mapStr(raw, "baseSlotId"),
		OverrideID:   mapStr(raw, "overrideId"),
	}
}

func swapSideSchema() *JSONSchema {
	return &JSONSchema{
		Type:                 "object",
		AdditionalProperties: new(false),
		Required:             []string{"overrideDate"},
		Properties: map[string]*JSONSchema{
			"classId":      {Type: "string", MinLength: new(1), MaxLength: new(64), Description: "可选，该节次所属班级 ID"},
			"overrideDate": {Type: "string", Pattern: `^\d{4}-\d{2}-\d{2}$`, Description: "该节次所在日期（YYYY-MM-DD）"},
			"baseSlotId":   {Type: "string", MinLength: new(1), MaxLength: new(64), Description: "原周课表节次 ID（与 overrideId 至少填一项）"},
			"overrideId":   {Type: "string", MinLength: new(1), MaxLength: new(64), Description: "已有单日覆盖记录 ID（与 baseSlotId 至少填一项）"},
		},
	}
}

func swapTimetableDateOverridesTool() *ToolDefinition {
	return &ToolDefinition{
		Name:                 "swap_timetable_date_overrides",
		Description:          "【高风险】在单事务内原子互换两节已排课程（支持同日或跨日双师互换调课），自动排除原节次进行三维冲突检测并写入成对临时调课记录，避免分步调课触发时段冲突。需人工二次确认。",
		Category:             CategoryTimetableAnnouncement,
		AllowedRoles:         []string{"teacher", "admin"},
		RiskLevel:            RiskHighRisk,
		RequiresConfirmation: true,
		InputSchema: JSONSchema{
			Type:                 "object",
			AdditionalProperties: new(false),
			Required:             []string{"slotA", "slotB"},
			Properties: map[string]*JSONSchema{
				"slotA":  swapSideSchema(),
				"slotB":  swapSideSchema(),
				"reason": {Type: "string", MaxLength: new(300), Description: "可选，双师互换调课原因说明"},
			},
		},
		Guard: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) error {
			sideA := parseSwapSideArg(args, "slotA")
			sideB := parseSwapSideArg(args, "slotB")
			if (sideA.BaseSlotID == "" && sideA.OverrideID == "") || (sideB.BaseSlotID == "" && sideB.OverrideID == "") {
				return NewGuardError(http.StatusBadRequest, "VALIDATION_ERROR", "Both slotA and slotB must specify baseSlotId or overrideId")
			}
			if sideA.OverrideDate == sideB.OverrideDate &&
				((sideA.BaseSlotID != "" && sideA.BaseSlotID == sideB.BaseSlotID) ||
					(sideA.OverrideID != "" && sideA.OverrideID == sideB.OverrideID)) {
				return NewGuardError(http.StatusBadRequest, "VALIDATION_ERROR", "Cannot swap a timetable slot with itself")
			}
			classIDs := make([]string, 0, 2)
			if sideA.ClassID != "" {
				classIDs = append(classIDs, sideA.ClassID)
			}
			if sideB.ClassID != "" && sideB.ClassID != sideA.ClassID {
				classIDs = append(classIDs, sideB.ClassID)
			}
			if len(classIDs) > 0 {
				return AssertTeacherOwnsClasses(ctx, execCtx, classIDs)
			}
			return nil
		},
		BuildConfirmationPreview: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) (ConfirmationPreview, error) {
			sideA := parseSwapSideArg(args, "slotA")
			sideB := parseSwapSideArg(args, "slotB")
			reason := fallbackText(strArg(args, "reason"), "双师互换调课")

			describeSide := func(label string, side service.SwapDateOverrideSide) string {
				dateText := fallbackText(side.OverrideDate, "待定日期")
				refID := fallbackText(side.BaseSlotID, fallbackText(side.OverrideID, "待定节次"))
				classText := fallbackText(side.ClassID, "待定班级")
				if execCtx != nil && execCtx.Services != nil && execCtx.Services.TimetableSvc != nil && execCtx.User != nil && side.ClassID != "" && side.BaseSlotID != "" {
					if slots, err := execCtx.Services.TimetableSvc.ListClassTimetable(ctx, execCtx.User, side.ClassID); err == nil {
						for _, s := range slots {
							if s.ID == side.BaseSlotID {
								cls := fallbackText(s.ClassName, side.ClassID)
								period := fallbackText(s.PeriodLabel, fmt.Sprintf("%s-%s", s.StartTime, s.EndTime))
								teacher := fallbackText(s.TeacherName, s.TeacherUserID)
								return fmt.Sprintf("%s %s · %s %s-%s %s（任课：%s）", dateText, cls, period, s.StartTime, s.EndTime, s.Subject, teacher)
							}
						}
					}
				}
				return fmt.Sprintf("%s · 班级 %s · 节次 %s（%s）", dateText, classText, refID, label)
			}

			descA := describeSide("节次 A", sideA)
			descB := describeSide("节次 B", sideB)
			items := []ResultCardItem{
				{
					ID:       fallbackText(sideA.BaseSlotID, fallbackText(sideA.OverrideID, "swap_slot_a")),
					Title:    "互换节次 A",
					Subtitle: descA,
					Badge:    "pending_confirmation",
				},
				{
					ID:       fallbackText(sideB.BaseSlotID, fallbackText(sideB.OverrideID, "swap_slot_b")),
					Title:    "互换节次 B",
					Subtitle: descB,
					Badge:    "pending_confirmation",
				},
				{
					ID:       "swap_reason",
					Title:    "调课原因",
					Subtitle: reason,
					Badge:    "说明",
				},
			}
			return ConfirmationPreview{
				Title:   fmt.Sprintf("待确认：双师原子互换调课（%s ⇄ %s）", fallbackText(sideA.OverrideDate, "日期A"), fallbackText(sideB.OverrideDate, "日期B")),
				Summary: fmt.Sprintf("将在单事务内原子互换两节排课（A：%s ⇄ B：%s），自动校验三维时间冲突并推送站内通知，确认前不会落库。", descA, descB),
				Metrics: []ResultCardMetric{
					{Label: "节次 A 日期", Value: fallbackText(sideA.OverrideDate, "—")},
					{Label: "节次 B 日期", Value: fallbackText(sideB.OverrideDate, "—")},
					{Label: "执行方式", Value: "单事务原子互换"},
				},
				Items: items,
			}, nil
		},
		Execute: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) (ToolHandlerResult, error) {
			if execCtx.Services == nil || execCtx.Services.TimetableSvc == nil {
				return ToolHandlerResult{}, NewGuardError(http.StatusServiceUnavailable, "SERVICE_UNAVAILABLE", "双师互换调课服务暂不可用")
			}
			res, err := execCtx.Services.TimetableSvc.SwapTimetableDateOverrides(ctx, execCtx.User, service.SwapTimetableDateOverridesInput{
				SlotA:  parseSwapSideArg(args, "slotA"),
				SlotB:  parseSwapSideArg(args, "slotB"),
				Reason: strArg(args, "reason"),
			})
			if err != nil {
				return ToolHandlerResult{}, err
			}
			items := make([]ResultCardItem, 0, 2)
			if res.OverrideA != nil {
				items = append(items, mapTimetableOverrideToCardItem(*res.OverrideA))
			}
			if res.OverrideB != nil {
				items = append(items, mapTimetableOverrideToCardItem(*res.OverrideB))
			}
			dateA, dateB := "", ""
			if res.OverrideA != nil {
				dateA = res.OverrideA.OverrideDate
			}
			if res.OverrideB != nil {
				dateB = res.OverrideB.OverrideDate
			}
			return ToolHandlerResult{
				CardType: "timetable_override",
				Title:    "双师原子互换调课已生效",
				Summary:  fmt.Sprintf("已在单事务内完成 %s 与 %s 两节排课的原子互换并推送站内通知，无时段冲突。", fallbackText(dateA, "节次A"), fallbackText(dateB, "节次B")),
				Metrics: []ResultCardMetric{
					{Label: "互换状态", Value: "已生效", Tone: "success"},
					{Label: "节次 A 日期", Value: fallbackText(dateA, "—")},
					{Label: "节次 B 日期", Value: fallbackText(dateB, "—")},
				},
				Items: items,
				Data: map[string]any{
					"swapped":   res.Swapped,
					"overrideA": res.OverrideA,
					"overrideB": res.OverrideB,
				},
			}, nil
		},
	}
}

type handoverOverrideGuardRow struct {
	SchoolID       string
	ClassID        string
	OverrideDate   string
	OverrideType   string
	TeacherUserID  string
	HandoverStatus string
}

func loadOverrideForHandoverGuard(ctx context.Context, execCtx *ToolExecutionContext, overrideID string) (*handoverOverrideGuardRow, error) {
	if execCtx == nil || execCtx.Services == nil || execCtx.Services.Pool == nil {
		return nil, nil
	}
	var row handoverOverrideGuardRow
	err := execCtx.Services.Pool.QueryRow(ctx, `
		SELECT school_id, class_id, override_date, override_type,
		       COALESCE(teacher_user_id, ''), COALESCE(handover_status, '')
		FROM timetable_date_overrides
		WHERE id = $1 LIMIT 1`, overrideID).Scan(
		&row.SchoolID, &row.ClassID, &row.OverrideDate, &row.OverrideType,
		&row.TeacherUserID, &row.HandoverStatus,
	)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, NewGuardError(http.StatusNotFound, "NOT_FOUND", fmt.Sprintf(`Timetable override %q was not found`, overrideID))
		}
		return nil, err
	}
	if err := AssertSameSchool(execCtx.User, row.SchoolID, fmt.Sprintf(`timetable override %q`, overrideID)); err != nil {
		return nil, err
	}
	return &row, nil
}

func getSchoolTodayForGuard(ctx context.Context, execCtx *ToolExecutionContext) string {
	if execCtx != nil && execCtx.Services != nil && execCtx.Services.ClassRepo != nil && execCtx.User != nil {
		if today, err := execCtx.Services.ClassRepo.GetSchoolTodayDate(ctx, execCtx.User.SchoolID); err == nil && strings.TrimSpace(today) != "" {
			return strings.TrimSpace(today)
		}
	}
	return time.Now().Format("2006-01-02")
}

func getTimetableOverrideHandoverPackTool() *ToolDefinition {
	return &ToolDefinition{
		Name:         "get_timetable_override_handover_pack",
		Description:  "获取代课教学交接包（含关联教案摘要、当日脱敏花名册及请假人数、近期作业与近 14 天班级薄弱知识点摘要）。限班级任课教师、管理员或有效期内被指派代课教师访问，过期代课将拒绝访问。",
		Category:     CategoryTimetableAnnouncement,
		AllowedRoles: []string{"teacher", "admin"},
		RiskLevel:    RiskRead,
		InputSchema: JSONSchema{
			Type:                 "object",
			AdditionalProperties: new(false),
			Required:             []string{"overrideId"},
			Properties: map[string]*JSONSchema{
				"overrideId": {Type: "string", MinLength: new(1), MaxLength: new(64), Description: "单日调代课覆盖记录 ID"},
			},
		},
		Guard: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) error {
			overrideID := strArg(args, "overrideId")
			row, err := loadOverrideForHandoverGuard(ctx, execCtx, overrideID)
			if err != nil || row == nil {
				return err
			}
			isOwner := AssertTeacherOwnsClass(ctx, execCtx, row.ClassID) == nil
			isAssignedSub := row.OverrideType == "substitute" && strings.TrimSpace(row.TeacherUserID) == execCtx.User.ID
			if !isOwner {
				if !isAssignedSub {
					return NewGuardError(http.StatusForbidden, "FORBIDDEN", "Not authorized to access this handover pack")
				}
				if row.OverrideDate < getSchoolTodayForGuard(ctx, execCtx) {
					return NewGuardError(http.StatusForbidden, "FORBIDDEN", "Substitute handover access has expired")
				}
			}
			return nil
		},
		Execute: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) (ToolHandlerResult, error) {
			if execCtx.Services == nil || execCtx.Services.TimetableSvc == nil {
				return ToolHandlerResult{}, NewGuardError(http.StatusServiceUnavailable, "SERVICE_UNAVAILABLE", "代课交接包服务暂不可用")
			}
			overrideID := strArg(args, "overrideId")
			pack, err := execCtx.Services.TimetableSvc.GetTimetableOverrideHandoverPack(ctx, execCtx.User, overrideID)
			if err != nil {
				return ToolHandlerResult{}, err
			}

			items := make([]ResultCardItem, 0, 6)
			piiStudents := make([]string, 0, len(pack.Roster.Students))
			for _, st := range pack.Roster.Students {
				if st.DisplayName != "" {
					piiStudents = append(piiStudents, st.DisplayName)
				}
			}

			if pack.LessonPlan != nil {
				lpBadge := "关联教案"
				if pack.LessonPlan.IsFallback {
					lpBadge = "同科最新教案"
				}
				items = append(items, ResultCardItem{
					ID:       "lp_" + pack.LessonPlan.ID,
					Title:    fmt.Sprintf("教案：%s", fallbackText(pack.LessonPlan.Topic, pack.Override.Subject)),
					Subtitle: fmt.Sprintf("学科 %s · 时长 %d 分钟 · 教学目标 %d 条", pack.LessonPlan.Subject, pack.LessonPlan.DurationMinutes, len(pack.LessonPlan.Objectives)),
					Badge:    lpBadge,
				})
			}
			items = append(items, ResultCardItem{
				ID:       "roster_" + pack.Override.ClassID,
				Title:    fmt.Sprintf("当日脱敏花名册（共 %d 人，请假 %d 人）", pack.Roster.TotalStudents, pack.Roster.OnLeaveCount),
				Subtitle: "已自动脱敏，不包含家长手机号与邮箱等敏感信息。",
				Badge:    "花名册",
			})
			if len(pack.RecentAssignments) > 0 {
				titles := make([]string, 0, min(len(pack.RecentAssignments), 3))
				for i, a := range pack.RecentAssignments {
					if i >= 3 {
						break
					}
					titles = append(titles, fallbackText(a.TitleZh, a.ID))
				}
				items = append(items, ResultCardItem{
					ID:       "asgs_" + pack.Override.ClassID,
					Title:    fmt.Sprintf("近期作业（%d 项）", len(pack.RecentAssignments)),
					Subtitle: strings.Join(titles, "、"),
					Badge:    "近期作业",
				})
			}
			if len(pack.MistakesSummary.WeakNodes) > 0 {
				nodes := make([]string, 0, min(len(pack.MistakesSummary.WeakNodes), 4))
				for i, wn := range pack.MistakesSummary.WeakNodes {
					if i >= 4 {
						break
					}
					nodes = append(nodes, wn.NameZh)
				}
				items = append(items, ResultCardItem{
					ID:       "weak_" + pack.Override.ClassID,
					Title:    fmt.Sprintf("近 %d 天薄弱知识点（%d 个）", pack.MistakesSummary.WindowDays, len(pack.MistakesSummary.WeakNodes)),
					Subtitle: strings.Join(nodes, "、"),
					Badge:    "学情预警",
				})
			}

			actions := make([]ResultCardAction, 0, 2)
			if pack.IsAssignedSubstitute {
				st := strings.ToLower(strings.TrimSpace(pack.Override.HandoverStatus))
				if st == "" || st == "pending" {
					actions = append(actions,
						ResultCardAction{
							ID:      "accept-handover-" + pack.Override.ID,
							Label:   "确认接单",
							Kind:    "invoke_tool",
							Variant: "primary",
							Payload: map[string]any{
								"toolName": "respond_timetable_override_handover",
								"args":     map[string]any{"overrideId": pack.Override.ID, "status": "accepted"},
							},
						},
					)
				}
			}

			hsLabel := fallbackText(formatHandoverStatusLabel(pack.Override.HandoverStatus), "待接单")
			summary := fmt.Sprintf(
				"%s %s %s-%s %s（%s）代课交接包：花名册 %d 人（请假 %d 人），近期作业 %d 项，近 %d 天未掌握错题 %d 道。",
				pack.Override.OverrideDate,
				fallbackText(pack.Override.ClassName, pack.Override.ClassID),
				pack.Override.StartTime,
				pack.Override.EndTime,
				pack.Override.Subject,
				hsLabel,
				pack.Roster.TotalStudents,
				pack.Roster.OnLeaveCount,
				len(pack.RecentAssignments),
				pack.MistakesSummary.WindowDays,
				pack.MistakesSummary.TotalUnmasteredMistakes,
			)

			return ToolHandlerResult{
				CardType: "timetable_override",
				Title:    fmt.Sprintf("代课交接包：%s · %s", pack.Override.OverrideDate, fallbackText(pack.Override.Subject, "课程")),
				Summary:  summary,
				Metrics: []ResultCardMetric{
					{Label: "交接状态", Value: hsLabel},
					{Label: "班级人数", Value: pack.Roster.TotalStudents, Unit: "人"},
					{Label: "当日请假", Value: pack.Roster.OnLeaveCount, Unit: "人"},
					{Label: "近期作业", Value: len(pack.RecentAssignments), Unit: "项"},
					{Label: "薄弱知识点", Value: len(pack.MistakesSummary.WeakNodes), Unit: "个"},
				},
				Items:   items,
				Actions: actions,
				Data: map[string]any{
					"override":                pack.Override,
					"lessonPlan":              pack.LessonPlan,
					"roster":                  pack.Roster,
					"recentAssignments":       pack.RecentAssignments,
					"mistakesSummary":         pack.MistakesSummary,
					"canAccessClassroomToday": pack.CanAccessClassroomToday,
					"isAssignedSubstitute":    pack.IsAssignedSubstitute,
					"generatedAt":             pack.GeneratedAt,
				},
				PIIEntities: &ToolPIIEntities{
					StudentNames: piiStudents,
					ClassNames:   nonEmptyStrings(pack.Override.ClassName),
				},
			}, nil
		},
	}
}

func respondTimetableOverrideHandoverTool() *ToolDefinition {
	return &ToolDefinition{
		Name:         "respond_timetable_override_handover",
		Description:  "被指派代课教师对代课交接进行确认接单（accepted）或婉拒代课（declined）回执，通知原任课教师（拒单时同时预警管理员）。需人工二次确认。",
		Category:     CategoryTimetableAnnouncement,
		AllowedRoles: []string{"teacher", "admin"},
		RiskLevel:    RiskWrite,
		InputSchema: JSONSchema{
			Type:                 "object",
			AdditionalProperties: new(false),
			Required:             []string{"overrideId", "status"},
			Properties: map[string]*JSONSchema{
				"overrideId":    {Type: "string", MinLength: new(1), MaxLength: new(64), Description: "单日代课覆盖记录 ID"},
				"status":        {Type: "string", Enum: []any{"accepted", "declined"}, Description: "交接回执：accepted（确认接单）或 declined（婉拒代课）"},
				"declineReason": {Type: "string", MaxLength: new(300), Description: "可选，拒单原因说明（status=declined 时建议填写）"},
			},
		},
		Guard: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) error {
			overrideID := strArg(args, "overrideId")
			row, err := loadOverrideForHandoverGuard(ctx, execCtx, overrideID)
			if err != nil || row == nil {
				return err
			}
			if row.OverrideType != "substitute" || strings.TrimSpace(row.TeacherUserID) != execCtx.User.ID {
				return NewGuardError(http.StatusForbidden, "FORBIDDEN", "Only the assigned substitute teacher can accept or decline this handover")
			}
			if row.OverrideDate < getSchoolTodayForGuard(ctx, execCtx) {
				return NewGuardError(http.StatusForbidden, "FORBIDDEN", "Substitute handover response window has expired")
			}
			return nil
		},
		BuildConfirmationPreview: func(_ context.Context, args map[string]any, _ *ToolExecutionContext) (ConfirmationPreview, error) {
			overrideID := fallbackText(strArg(args, "overrideId"), "指定代课记录")
			status := strings.ToLower(strings.TrimSpace(strArg(args, "status")))
			actionLabel := "确认接单"
			if status == "declined" {
				actionLabel = "婉拒代课"
			}
			declineReason := strArg(args, "declineReason")
			items := []ResultCardItem{
				{
					ID:       overrideID,
					Title:    fmt.Sprintf("代课交接回执：%s", actionLabel),
					Subtitle: fmt.Sprintf("代课记录 %s 将更新为「%s」并通知原任课教师。", overrideID, actionLabel),
					Badge:    "pending_confirmation",
				},
			}
			if declineReason != "" {
				items = append(items, ResultCardItem{
					ID:       "decline_reason",
					Title:    "拒单原因",
					Subtitle: declineReason,
					Badge:    "说明",
				})
			}
			return ConfirmationPreview{
				Title:   fmt.Sprintf("待确认：%s（%s）", actionLabel, overrideID),
				Summary: fmt.Sprintf("将对代课记录 %s 提交「%s」交接回执并通知原任课教师（拒单时同时通知教务管理员改派），确认前不会落库。", overrideID, actionLabel),
				Metrics: []ResultCardMetric{
					{Label: "代课记录", Value: overrideID},
					{Label: "回执状态", Value: actionLabel},
				},
				Items: items,
			}, nil
		},
		Execute: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) (ToolHandlerResult, error) {
			if execCtx.Services == nil || execCtx.Services.TimetableSvc == nil {
				return ToolHandlerResult{}, NewGuardError(http.StatusServiceUnavailable, "SERVICE_UNAVAILABLE", "代课交接回执服务暂不可用")
			}
			overrideID := strArg(args, "overrideId")
			updated, err := execCtx.Services.TimetableSvc.RespondTimetableOverrideHandover(ctx, execCtx.User, overrideID, service.RespondHandoverInput{
				Status:        strArg(args, "status"),
				DeclineReason: strArg(args, "declineReason"),
			})
			if err != nil {
				return ToolHandlerResult{}, err
			}
			hsLabel := fallbackText(formatHandoverStatusLabel(updated.HandoverStatus), updated.HandoverStatus)
			tone := "success"
			if strings.EqualFold(updated.HandoverStatus, "declined") {
				tone = "warning"
			}
			return ToolHandlerResult{
				CardType: "timetable_override",
				Title:    fmt.Sprintf("代课交接回执已提交：%s", hsLabel),
				Summary:  fmt.Sprintf("已对 %s %s 代课记录提交「%s」回执，并已通知原任课教师。", updated.OverrideDate, updated.Subject, hsLabel),
				Metrics: []ResultCardMetric{
					{Label: "交接状态", Value: hsLabel, Tone: tone},
					{Label: "代课日期", Value: updated.OverrideDate},
				},
				Items: []ResultCardItem{mapTimetableOverrideToCardItem(*updated)},
				Data:  map[string]any{"override": updated},
			}, nil
		},
	}
}

func submitTimetableOverrideFeedbackTool() *ToolDefinition {
	return &ToolDefinition{
		Name:         "submit_timetable_override_feedback",
		Description:  "被指派代课教师在课后提交教学进度、布置作业与课堂情况反馈，自动通知原任课教师闭环交接。需人工二次确认。",
		Category:     CategoryTimetableAnnouncement,
		AllowedRoles: []string{"teacher", "admin"},
		RiskLevel:    RiskWrite,
		InputSchema: JSONSchema{
			Type:                 "object",
			AdditionalProperties: new(false),
			Required:             []string{"overrideId", "postClassProgress"},
			Properties: map[string]*JSONSchema{
				"overrideId":        {Type: "string", MinLength: new(1), MaxLength: new(64), Description: "单日代课覆盖记录 ID"},
				"postClassProgress": {Type: "string", MinLength: new(1), MaxLength: new(1000), Description: "课后实际教学进度说明（必填）"},
				"postClassHomework": {Type: "string", MaxLength: new(1000), Description: "可选，本节布置的课后作业内容"},
				"postClassNotes":    {Type: "string", MaxLength: new(1000), Description: "可选，课堂表现与待原任课教师跟进备注"},
			},
		},
		Guard: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) error {
			overrideID := strArg(args, "overrideId")
			if strArg(args, "postClassProgress") == "" {
				return NewGuardError(http.StatusBadRequest, "VALIDATION_ERROR", "postClassProgress is required")
			}
			row, err := loadOverrideForHandoverGuard(ctx, execCtx, overrideID)
			if err != nil || row == nil {
				return err
			}
			if row.OverrideType != "substitute" || strings.TrimSpace(row.TeacherUserID) != execCtx.User.ID {
				return NewGuardError(http.StatusForbidden, "FORBIDDEN", "Only the assigned substitute teacher can submit post-class feedback")
			}
			if strings.EqualFold(row.HandoverStatus, "declined") {
				return NewGuardError(http.StatusBadRequest, "VALIDATION_ERROR", "Cannot submit post-class feedback for a declined substitute assignment")
			}
			today := getSchoolTodayForGuard(ctx, execCtx)
			if ovDate, pErr := time.Parse("2006-01-02", row.OverrideDate); pErr == nil {
				if todayDate, tErr := time.Parse("2006-01-02", today); tErr == nil {
					if todayDate.After(ovDate.AddDate(0, 0, 7)) {
						return NewGuardError(http.StatusForbidden, "FORBIDDEN", "Substitute post-class feedback window has expired")
					}
				}
			}
			return nil
		},
		BuildConfirmationPreview: func(_ context.Context, args map[string]any, _ *ToolExecutionContext) (ConfirmationPreview, error) {
			overrideID := fallbackText(strArg(args, "overrideId"), "指定代课记录")
			progress := fallbackText(strArg(args, "postClassProgress"), "待填写教学进度")
			homework := strArg(args, "postClassHomework")
			notes := strArg(args, "postClassNotes")
			items := []ResultCardItem{
				{
					ID:       overrideID,
					Title:    "课后教学进度",
					Subtitle: textutil.TruncateRunes(progress, 200),
					Badge:    "pending_confirmation",
				},
			}
			if homework != "" {
				items = append(items, ResultCardItem{
					ID:       "post_class_homework",
					Title:    "课后作业布置",
					Subtitle: textutil.TruncateRunes(homework, 200),
					Badge:    "作业",
				})
			}
			if notes != "" {
				items = append(items, ResultCardItem{
					ID:       "post_class_notes",
					Title:    "课堂情况备注",
					Subtitle: textutil.TruncateRunes(notes, 200),
					Badge:    "备注",
				})
			}
			return ConfirmationPreview{
				Title:   fmt.Sprintf("待确认：提交代课课后反馈（%s）", overrideID),
				Summary: fmt.Sprintf("将为代课记录 %s 提交课后教学进度与作业反馈，并同步通知原任课教师，确认前不会落库。", overrideID),
				Metrics: []ResultCardMetric{
					{Label: "代课记录", Value: overrideID},
					{Label: "包含作业说明", Value: homework != ""},
				},
				Items: items,
			}, nil
		},
		Execute: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) (ToolHandlerResult, error) {
			if execCtx.Services == nil || execCtx.Services.TimetableSvc == nil {
				return ToolHandlerResult{}, NewGuardError(http.StatusServiceUnavailable, "SERVICE_UNAVAILABLE", "代课课后反馈服务暂不可用")
			}
			overrideID := strArg(args, "overrideId")
			updated, err := execCtx.Services.TimetableSvc.SubmitTimetableOverrideFeedback(ctx, execCtx.User, overrideID, service.SubmitHandoverFeedbackInput{
				PostClassProgress: strArg(args, "postClassProgress"),
				PostClassHomework: strArg(args, "postClassHomework"),
				PostClassNotes:    strArg(args, "postClassNotes"),
			})
			if err != nil {
				return ToolHandlerResult{}, err
			}
			return ToolHandlerResult{
				CardType: "timetable_override",
				Title:    fmt.Sprintf("代课课后反馈已提交（%s）", updated.OverrideDate),
				Summary:  fmt.Sprintf("已为 %s %s 代课记录提交课后教学进度反馈，并已通知原任课教师。", updated.OverrideDate, updated.Subject),
				Metrics: []ResultCardMetric{
					{Label: "反馈状态", Value: "已提交", Tone: "success"},
					{Label: "代课日期", Value: updated.OverrideDate},
				},
				Items: []ResultCardItem{mapTimetableOverrideToCardItem(*updated)},
				Data:  map[string]any{"override": updated},
			}, nil
		},
	}
}
