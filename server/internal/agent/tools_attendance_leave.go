package agent

import (
	"context"
	"fmt"
	"net/http"
	"strings"

	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
)

func AttendanceLeaveTools() []*ToolDefinition {
	return []*ToolDefinition{
		recordClassAttendanceTool(),
		reviewLeaveRequestTool(),
		createParentLeaveRequestTool(),
	}
}

func recordClassAttendanceTool() *ToolDefinition {
	return &ToolDefinition{
		Name:         "record_class_attendance",
		Description:  "批量登记班级学生考勤，或按日期查询班级考勤记录。",
		Category:     CategoryAttendanceLeave,
		AllowedRoles: []string{"teacher", "admin"},
		RiskLevel:    RiskWrite,
		InputSchema: JSONSchema{
			Type:                 "object",
			AdditionalProperties: new(false),
			Required:             []string{"classId"},
			Properties: map[string]*JSONSchema{
				"classId":                  {Type: "string", MinLength: new(1), MaxLength: new(64), Description: "班级 ID"},
				"recordDate":               {Type: "string", Pattern: `^\d{4}-\d{2}-\d{2}$`, Description: "考勤日期（YYYY-MM-DD）"},
				"timetableSlotId":          {Type: "string", MinLength: new(1), MaxLength: new(64), Description: "可选，按节次考勤或筛选时的课表节次 ID"},
				"periodLabel":              {Type: "string", MinLength: new(1), MaxLength: new(64), Description: "可选，节次标签（如“第3节 数学”）"},
				"notifyGuardiansOnAnomaly": {Type: "boolean", Description: "迟到/缺勤异常时是否通知家长"},
				"records": {
					Type:        "array",
					MinItems:    new(1),
					MaxItems:    new(100),
					Description: "传入该数组时执行批量登记；不传时仅查询考勤记录",
					Items: &JSONSchema{
						Type:                 "object",
						AdditionalProperties: new(false),
						Required:             []string{"studentUserId", "status"},
						Properties: map[string]*JSONSchema{
							"studentUserId": {Type: "string", MinLength: new(1), MaxLength: new(64)},
							"status":        {Type: "string", Enum: []any{"present", "late", "absent", "excused"}},
							"noteZh":        {Type: "string", MaxLength: new(200)},
							"noteEn":        {Type: "string", MaxLength: new(200)},
						},
					},
				},
			},
		},
		Guard: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) error {
			if err := AssertTeacherClassAction(ctx, execCtx, strArg(args, "classId"), repository.ClassActionAttendance); err != nil {
				return err
			}
			if recs, ok := toAnySlice(args["records"]); ok && len(recs) > 0 && strArg(args, "recordDate") == "" {
				return NewGuardError(http.StatusBadRequest, "VALIDATION_ERROR", "recordDate (YYYY-MM-DD) is required when submitting attendance records")
			}
			return nil
		},
		BuildConfirmationPreview: func(_ context.Context, args map[string]any, _ *ToolExecutionContext) (ConfirmationPreview, error) {
			classID := strArg(args, "classId")
			recDate := strArg(args, "recordDate")
			count := 0
			if recs, ok := toAnySlice(args["records"]); ok {
				count = len(recs)
			}
			return ConfirmationPreview{
				Title:   fmt.Sprintf("确认录入 %s 班级考勤（%d 条）", recDate, count),
				Summary: fmt.Sprintf("将为班级 %s 在 %s 批量写入 %d 条考勤记录，确认前不会修改考勤表。", classID, recDate, count),
			}, nil
		},
		Execute: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) (ToolHandlerResult, error) {
			classID := strArg(args, "classId")
			recDate := strArg(args, "recordDate")
			slotID := strArg(args, "timetableSlotId")
			periodLabel := strArg(args, "periodLabel")
			rawRecs, hasRecs := toAnySlice(args["records"])
			isWrite := hasRecs && len(rawRecs) > 0

			var resp *service.ClassAttendanceResponse
			var err error
			if isWrite {
				entries := make([]service.BulkAttendanceEntry, 0, len(rawRecs))
				for _, item := range rawRecs {
					if m, ok := item.(map[string]any); ok {
						entries = append(entries, service.BulkAttendanceEntry{
							StudentUserID: mapStr(m, "studentUserId"),
							Status:        mapStr(m, "status"),
							NoteZh:        mapStr(m, "noteZh"),
							NoteEn:        mapStr(m, "noteEn"),
						})
					}
				}
				if slotID != "" || periodLabel != "" {
					resp, err = execCtx.Services.AttendanceSvc.BulkUpsertAttendanceForSlot(
						ctx,
						execCtx.User,
						classID,
						recDate,
						slotID,
						periodLabel,
						entries,
						boolArg(args, "notifyGuardiansOnAnomaly", false),
					)
				} else {
					resp, err = execCtx.Services.AttendanceSvc.BulkUpsertAttendance(
						ctx,
						execCtx.User,
						classID,
						recDate,
						entries,
						boolArg(args, "notifyGuardiansOnAnomaly", false),
					)
				}
			} else {
				var slotIDPtr *string
				if slotID != "" {
					slotIDPtr = &slotID
				}
				resp, err = execCtx.Services.AttendanceSvc.GetClassAttendance(ctx, execCtx.User, classID, service.AttendanceQueryOptions{
					Date:            recDate,
					TimetableSlotID: slotIDPtr,
				})
			}
			if err != nil {
				return ToolHandlerResult{}, err
			}

			mapped := make([]ResultCardItem, 0, len(resp.Records))
			piiStudentNames := make([]string, 0, len(resp.Students)+len(resp.Records))
			for _, stu := range resp.Students {
				piiStudentNames = appendNonEmpty(piiStudentNames, stu.DisplayName, stu.DisplayNameEn)
			}
			anomalyCount := 0
			for _, r := range resp.Records {
				piiStudentNames = appendNonEmpty(piiStudentNames, r.StudentName)
				if r.Status == "late" || r.Status == "absent" {
					anomalyCount++
				}
				sub := r.NoteZh
				if sub == "" {
					sub = r.Status
				}
				if strings.TrimSpace(r.PeriodLabel) != "" {
					sub = fmt.Sprintf("%s · %s", strings.TrimSpace(r.PeriodLabel), sub)
				}
				itemMeta := map[string]any{"studentId": r.StudentID, "status": r.Status}
				if strings.TrimSpace(r.TimetableSlotID) != "" {
					itemMeta["timetableSlotId"] = r.TimetableSlotID
				}
				if strings.TrimSpace(r.PeriodLabel) != "" {
					itemMeta["periodLabel"] = r.PeriodLabel
				}
				mapped = append(mapped, ResultCardItem{
					ID:       r.ID,
					Title:    fmt.Sprintf("%s (%s)", r.StudentName, r.RecordDate),
					Subtitle: sub,
					Badge:    r.Status,
					Meta:     itemMeta,
				})
			}
			items, total, truncated := TruncateItems(mapped, execCtx.MaxListItems)
			tCopy := total
			periodSuffix := ""
			if periodLabel != "" {
				periodSuffix = " · " + periodLabel
			} else if slotID != "" {
				periodSuffix = " · 节次 " + slotID
			}
			title := "班级考勤记录" + periodSuffix
			summary := fmt.Sprintf("共查询到 %d 条考勤记录%s，异常 %d 条。", total, periodSuffix, anomalyCount)
			if isWrite {
				title = fmt.Sprintf("班级考勤已登记（%s%s）", recDate, periodSuffix)
				summary = fmt.Sprintf("已完成 %d 名学生考勤登记%s，异常（迟到/缺勤）%d 人。", len(rawRecs), periodSuffix, anomalyCount)
			}
			tone := "success"
			if anomalyCount > 0 {
				tone = "warning"
			}
			return ToolHandlerResult{
				CardType: "attendance",
				Title:    title,
				Summary:  summary,
				Metrics: []ResultCardMetric{
					{Label: "班级人数", Value: len(resp.Students)},
					{Label: "考勤记录数", Value: total},
					{Label: "异常人次", Value: anomalyCount, Tone: tone},
				},
				Items:      items,
				TotalCount: &tCopy,
				Truncated:  truncated,
				Data:       resp,
				PIIEntities: &ToolPIIEntities{
					StudentNames: piiStudentNames,
				},
			}, nil
		},
	}
}

func reviewLeaveRequestTool() *ToolDefinition {
	return &ToolDefinition{
		Name:                 "review_leave_request",
		Description:          "【高风险】审批学生请假申请（批准或驳回），并将联动写入考勤与家校通知。首次调用需人工二次确认。",
		Category:             CategoryAttendanceLeave,
		AllowedRoles:         []string{"teacher", "admin"},
		RiskLevel:            RiskHighRisk,
		RequiresConfirmation: true,
		InputSchema: JSONSchema{
			Type:                 "object",
			AdditionalProperties: new(false),
			Required:             []string{"classId", "requestId", "decision"},
			Properties: map[string]*JSONSchema{
				"classId":      {Type: "string", MinLength: new(1), MaxLength: new(64), Description: "班级 ID"},
				"requestId":    {Type: "string", MinLength: new(1), MaxLength: new(64), Description: "请假申请 ID"},
				"decision":     {Type: "string", Enum: []any{"approved", "rejected"}, Description: "审批结论：approved（批准）或 rejected（驳回）"},
				"reviewerNote": {Type: "string", MaxLength: new(500), Description: "审批意见备注"},
			},
		},
		Guard: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) error {
			return AssertTeacherOwnsClass(ctx, execCtx, strArg(args, "classId"))
		},
		BuildConfirmationPreview: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) (ConfirmationPreview, error) {
			classID := strArg(args, "classId")
			reqID := strArg(args, "requestId")
			decision := strArg(args, "decision")
			detailText := fmt.Sprintf("请假单 %s", reqID)
			studentName := "未知学生"
			dateRange := "待确认"

			if execCtx != nil && execCtx.Services != nil && execCtx.Services.Pool != nil {
				var leaveType, startDate, endDate, reason, stuName string
				err := execCtx.Services.Pool.QueryRow(ctx, `
					SELECT lr.leave_type, lr.start_date, lr.end_date, lr.reason, u.display_name
					FROM leave_requests lr
					JOIN users u ON u.id = lr.student_id
					WHERE lr.id = $1 AND lr.class_id = $2 LIMIT 1`, reqID, classID).
					Scan(&leaveType, &startDate, &endDate, &reason, &stuName)
				if err == nil {
					studentName = stuName
					dateRange = fmt.Sprintf("%s ~ %s", startDate, endDate)
					ltLabel := "事假"
					if leaveType == "sick" {
						ltLabel = "病假"
					}
					detailText = fmt.Sprintf("%s 的%s（%s）：%s", stuName, ltLabel, dateRange, reason)
				}
			}

			decisionLabel := "驳回"
			tone := "danger"
			if decision == "approved" {
				decisionLabel = "批准"
				tone = "success"
			}
			sub := strArg(args, "reviewerNote")
			if sub == "" {
				sub = detailText
			}
			return ConfirmationPreview{
				Title:   fmt.Sprintf("待确认：%s请假申请", decisionLabel),
				Summary: fmt.Sprintf("即将%s %s。此操作会更新请假状态、同步考勤并通知家长，请确认后执行。", decisionLabel, detailText),
				Metrics: []ResultCardMetric{
					{Label: "学生", Value: studentName},
					{Label: "请假区间", Value: dateRange},
					{Label: "拟定结论", Value: decisionLabel, Tone: tone},
				},
				Items: []ResultCardItem{{
					ID:       reqID,
					Title:    fmt.Sprintf("%s · %s", studentName, decisionLabel),
					Subtitle: sub,
					Badge:    "pending_confirmation",
				}},
			}, nil
		},
		Execute: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) (ToolHandlerResult, error) {
			decision := strArg(args, "decision")
			note := strArg(args, "reviewerNote")
			if note == "" {
				note = strArg(args, "reviewNote")
			}
			res, err := execCtx.Services.AttendanceSvc.ReviewClassLeaveRequest(
				ctx,
				execCtx.User,
				strArg(args, "classId"),
				strArg(args, "requestId"),
				service.ReviewLeaveRequestInput{
					Decision:   decision,
					ReviewNote: note,
				},
			)
			if err != nil {
				return ToolHandlerResult{}, err
			}
			lr := res.LeaveRequest
			decisionLabel := "已驳回"
			tone := "warning"
			if decision == "approved" {
				decisionLabel = "已批准"
				tone = "success"
			}
			noteStr := lr.Reason
			if strings.TrimSpace(lr.ReviewNote) != "" {
				noteStr = lr.ReviewNote
			}
			return ToolHandlerResult{
				CardType: "leave_request",
				Title:    fmt.Sprintf("请假审批完成：%s（%s）", lr.StudentName, decisionLabel),
				Summary:  fmt.Sprintf("%s（%s ~ %s）请假申请%s，已同步 %d 天考勤记录。", lr.StudentName, lr.StartDate, lr.EndDate, decisionLabel, res.SyncedAttendanceDays),
				Metrics: []ResultCardMetric{
					{Label: "审批状态", Value: lr.Status, Tone: tone},
					{Label: "同步考勤天数", Value: res.SyncedAttendanceDays},
				},
				Items: []ResultCardItem{{
					ID:       lr.ID,
					Title:    fmt.Sprintf("%s (%s)", lr.StudentName, lr.LeaveType),
					Subtitle: fmt.Sprintf("%s ~ %s · %s", lr.StartDate, lr.EndDate, noteStr),
					Badge:    lr.Status,
				}},
				Data: res,
				PIIEntities: &ToolPIIEntities{
					StudentNames: nonEmptyStrings(lr.StudentName, lr.StudentNameEn),
					ParentNames:  nonEmptyStrings(lr.ParentName, lr.ParentNameEn),
					ClassNames:   nonEmptyStrings(lr.ClassName, lr.ClassNameEn),
				},
			}, nil
		},
	}
}

func createParentLeaveRequestTool() *ToolDefinition {
	return &ToolDefinition{
		Name:         "create_parent_leave_request",
		Description:  "家长为已绑定子女发起病假或事假申请，自动通知班主任审批。",
		Category:     CategoryAttendanceLeave,
		AllowedRoles: []string{"parent"},
		RiskLevel:    RiskWrite,
		InputSchema: JSONSchema{
			Type:                 "object",
			AdditionalProperties: new(false),
			Required:             []string{"studentId", "leaveType", "startDate", "endDate", "reason"},
			Properties: map[string]*JSONSchema{
				"studentId": {Type: "string", MinLength: new(1), MaxLength: new(64), Description: "已绑定子女的学生 ID"},
				"classId":   {Type: "string", MinLength: new(1), MaxLength: new(64), Description: "可选，目标班级 ID"},
				"leaveType": {Type: "string", Enum: []any{"sick", "personal"}, Description: "请假类型：病假/事假"},
				"startDate": {Type: "string", Pattern: `^\d{4}-\d{2}-\d{2}$`, Description: "开始日期（YYYY-MM-DD）"},
				"endDate":   {Type: "string", Pattern: `^\d{4}-\d{2}-\d{2}$`, Description: "结束日期（YYYY-MM-DD）"},
				"reason":    {Type: "string", MinLength: new(1), MaxLength: new(1000), Description: "请假事由"},
			},
		},
		Guard: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) error {
			return AssertParentLinkedToChild(ctx, execCtx, strArg(args, "studentId"))
		},
		BuildConfirmationPreview: func(_ context.Context, args map[string]any, _ *ToolExecutionContext) (ConfirmationPreview, error) {
			leaveType := "请假"
			if strArg(args, "leaveType") == "sick" {
				leaveType = "病假"
			} else if strArg(args, "leaveType") == "personal" {
				leaveType = "事假"
			}
			startDate := strArg(args, "startDate")
			endDate := strArg(args, "endDate")
			return ConfirmationPreview{
				Title:   fmt.Sprintf("确认提交%s申请（%s 至 %s）", leaveType, startDate, endDate),
				Summary: fmt.Sprintf("将为学生 %s 提交 %s 至 %s 的%s申请并通知班主任审批，确认前不会提交。", strArg(args, "studentId"), startDate, endDate, leaveType),
			}, nil
		},
		Execute: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) (ToolHandlerResult, error) {
			leave, err := execCtx.Services.AttendanceSvc.CreateParentLeaveRequest(
				ctx,
				execCtx.User,
				strArg(args, "studentId"),
				service.CreateLeaveRequestInput{
					ClassID:   strArg(args, "classId"),
					LeaveType: strArg(args, "leaveType"),
					StartDate: strArg(args, "startDate"),
					EndDate:   strArg(args, "endDate"),
					Reason:    strArg(args, "reason"),
				},
			)
			if err != nil {
				return ToolHandlerResult{}, err
			}
			ltLabel := "事假"
			if leave.LeaveType == "sick" {
				ltLabel = "病假"
			}
			return ToolHandlerResult{
				CardType: "leave_request",
				Title:    fmt.Sprintf("请假申请已提交：%s", leave.StudentName),
				Summary:  fmt.Sprintf("已为 %s 提交 %s 至 %s 的%s申请，等待班主任审批。", leave.StudentName, leave.StartDate, leave.EndDate, ltLabel),
				Metrics: []ResultCardMetric{
					{Label: "请假单 ID", Value: leave.ID},
					{Label: "类型", Value: leave.LeaveType},
					{Label: "状态", Value: leave.Status},
				},
				Items: []ResultCardItem{{
					ID:       leave.ID,
					Title:    fmt.Sprintf("%s · %s ~ %s", leave.StudentName, leave.StartDate, leave.EndDate),
					Subtitle: leave.Reason,
					Badge:    leave.Status,
				}},
				Data: leave,
				PIIEntities: &ToolPIIEntities{
					StudentNames: nonEmptyStrings(leave.StudentName, leave.StudentNameEn),
					ParentNames:  nonEmptyStrings(leave.ParentName, leave.ParentNameEn),
					ClassNames:   nonEmptyStrings(leave.ClassName, leave.ClassNameEn),
				},
			}, nil
		},
	}
}
