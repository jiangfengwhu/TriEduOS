import type { BulkAttendanceEntry } from "../../../shared/types";
import {
  AgentGuardError,
  assertParentLinkedToChild,
  assertTeacherOwnsClass,
} from "./guards";
import type { AgentResultCardItem, AgentToolDefinition } from "./types";
import { truncateList } from "./utils";

interface RecordClassAttendanceInput {
  classId: string;
  recordDate?: string;
  records?: BulkAttendanceEntry[];
  notifyGuardiansOnAnomaly?: boolean;
}

interface ReviewLeaveRequestInput {
  classId: string;
  requestId: string;
  decision: "approved" | "rejected";
  reviewerNote?: string;
}

interface CreateParentLeaveRequestInput {
  studentId: string;
  classId?: string;
  leaveType: "sick" | "personal";
  startDate: string;
  endDate: string;
  reason: string;
}

export const recordClassAttendanceTool: AgentToolDefinition<RecordClassAttendanceInput> = {
  name: "record_class_attendance",
  description: "批量登记班级学生考勤，或按日期查询班级考勤记录。",
  category: "attendance_leave",
  allowedRoles: ["teacher", "admin"],
  riskLevel: "write",
  inputSchema: {
    type: "object",
    additionalProperties: false,
    required: ["classId"],
    properties: {
      classId: { type: "string", minLength: 1, maxLength: 64, description: "班级 ID" },
      recordDate: {
        type: "string",
        pattern: "^\\d{4}-\\d{2}-\\d{2}$",
        description: "考勤日期（YYYY-MM-DD）",
      },
      notifyGuardiansOnAnomaly: {
        type: "boolean",
        description: "迟到/缺勤异常时是否通知家长",
      },
      records: {
        type: "array",
        minItems: 1,
        maxItems: 100,
        description: "传入该数组时执行批量登记；不传时仅查询考勤记录",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["studentUserId", "status"],
          properties: {
            studentUserId: { type: "string", minLength: 1, maxLength: 64 },
            status: { type: "string", enum: ["present", "late", "absent", "excused"] },
            noteZh: { type: "string", maxLength: 200 },
            noteEn: { type: "string", maxLength: 200 },
          },
        },
      },
    },
  },
  async guard(input, ctx) {
    await assertTeacherOwnsClass(ctx, input.classId);
    if (input.records && input.records.length > 0 && !input.recordDate) {
      throw new AgentGuardError(
        400,
        "VALIDATION_ERROR",
        "recordDate (YYYY-MM-DD) is required when submitting attendance records",
      );
    }
  },
  async execute(input, ctx) {
    const isWrite = Array.isArray(input.records) && input.records.length > 0;
    const response = isWrite
      ? await ctx.services.teacherWorkbench.bulkUpsertAttendance(
          ctx.user,
          input.classId,
          input.recordDate!,
          input.records!,
          Boolean(input.notifyGuardiansOnAnomaly),
        )
      : await ctx.services.teacherWorkbench.getClassAttendance(
          ctx.user,
          input.classId,
          input.recordDate,
        );

    const mapped: AgentResultCardItem[] = response.records.map((r) => ({
      id: r.id,
      title: `${r.studentName} (${r.recordDate})`,
      subtitle: r.noteZh || r.status,
      badge: r.status,
      meta: { studentId: r.studentId, status: r.status },
    }));

    const { items, totalCount, truncated } = truncateList(mapped, ctx.maxListItems);
    const anomalyCount = response.records.filter(
      (r) => r.status === "late" || r.status === "absent",
    ).length;

    return {
      cardType: "attendance",
      title: isWrite ? `班级考勤已登记（${input.recordDate}）` : "班级考勤记录",
      summary: isWrite
        ? `已完成 ${input.records!.length} 名学生考勤登记，异常（迟到/缺勤）${anomalyCount} 人。`
        : `共查询到 ${totalCount} 条考勤记录，异常 ${anomalyCount} 条。`,
      metrics: [
        { label: "班级人数", value: response.students.length },
        { label: "考勤记录数", value: totalCount },
        { label: "异常人次", value: anomalyCount, tone: anomalyCount > 0 ? "warning" : "success" },
      ],
      items,
      totalCount,
      truncated,
      data: { ...response, records: response.records.slice(0, ctx.maxListItems) },
    };
  },
};

export const reviewLeaveRequestTool: AgentToolDefinition<ReviewLeaveRequestInput> = {
  name: "review_leave_request",
  description:
    "【高风险】审批学生请假申请（批准或驳回），并将联动写入考勤与家校通知。首次调用需人工二次确认。",
  category: "attendance_leave",
  allowedRoles: ["teacher", "admin"],
  riskLevel: "high_risk",
  requiresConfirmation: true,
  inputSchema: {
    type: "object",
    additionalProperties: false,
    required: ["classId", "requestId", "decision"],
    properties: {
      classId: { type: "string", minLength: 1, maxLength: 64, description: "班级 ID" },
      requestId: { type: "string", minLength: 1, maxLength: 64, description: "请假申请 ID" },
      decision: {
        type: "string",
        enum: ["approved", "rejected"],
        description: "审批结论：approved（批准）或 rejected（驳回）",
      },
      reviewerNote: { type: "string", maxLength: 500, description: "审批意见备注" },
    },
  },
  async guard(input, ctx) {
    await assertTeacherOwnsClass(ctx, input.classId);
  },
  async buildConfirmationPreview(input, ctx) {
    let detailText = `请假单 ${input.requestId}`;
    let studentName = "未知学生";
    let dateRange = "待确认";

    if (ctx.db) {
      const existing = await ctx.db
        .prepare(
          `SELECT lr.id, lr.leave_type, lr.start_date, lr.end_date, lr.reason, lr.status,
                  u.display_name AS student_name
           FROM leave_requests lr
           JOIN users u ON u.id = lr.student_id
           WHERE lr.id = ? AND lr.class_id = ?
           LIMIT 1`,
        )
        .bind(input.requestId, input.classId)
        .first<{
          id: string;
          leave_type: string;
          start_date: string;
          end_date: string;
          reason: string;
          status: string;
          student_name: string;
        }>();

      if (existing) {
        studentName = existing.student_name;
        dateRange = `${existing.start_date} ~ ${existing.end_date}`;
        detailText = `${existing.student_name} 的${existing.leave_type === "sick" ? "病假" : "事假"}（${dateRange}）：${existing.reason}`;
      }
    }

    const decisionLabel = input.decision === "approved" ? "批准" : "驳回";
    return {
      title: `待确认：${decisionLabel}请假申请`,
      summary: `即将${decisionLabel} ${detailText}。此操作会更新请假状态、同步考勤并通知家长，请确认后执行。`,
      metrics: [
        { label: "学生", value: studentName },
        { label: "请假区间", value: dateRange },
        { label: "拟定结论", value: decisionLabel, tone: input.decision === "approved" ? "success" : "danger" },
      ],
      items: [
        {
          id: input.requestId,
          title: `${studentName} · ${decisionLabel}`,
          subtitle: input.reviewerNote?.trim() || detailText,
          badge: "pending_confirmation",
        },
      ],
    };
  },
  async execute(input, ctx) {
    const result = await ctx.services.teacherWorkbench.reviewClassLeaveRequest(
      ctx.user,
      input.classId,
      input.requestId,
      {
        decision: input.decision,
        reviewNote: input.reviewerNote,
      },
    );

    const decisionLabel = input.decision === "approved" ? "已批准" : "已驳回";
    return {
      cardType: "leave_request",
      title: `请假审批完成：${result.leaveRequest.studentName}（${decisionLabel}）`,
      summary: `${result.leaveRequest.studentName}（${result.leaveRequest.startDate} ~ ${result.leaveRequest.endDate}）请假申请${decisionLabel}，已同步 ${result.syncedAttendanceDays} 天考勤记录。`,
      metrics: [
        { label: "审批状态", value: result.leaveRequest.status, tone: input.decision === "approved" ? "success" : "warning" },
        { label: "同步考勤天数", value: result.syncedAttendanceDays },
      ],
      items: [
        {
          id: result.leaveRequest.id,
          title: `${result.leaveRequest.studentName} (${result.leaveRequest.leaveType})`,
          subtitle: `${result.leaveRequest.startDate} ~ ${result.leaveRequest.endDate} · ${result.leaveRequest.reviewNote || result.leaveRequest.reason}`,
          badge: result.leaveRequest.status,
        },
      ],
      data: result,
    };
  },
};

export const createParentLeaveRequestTool: AgentToolDefinition<CreateParentLeaveRequestInput> = {
  name: "create_parent_leave_request",
  description: "家长为已绑定子女发起病假或事假申请，自动通知班主任审批。",
  category: "attendance_leave",
  allowedRoles: ["parent"],
  riskLevel: "write",
  inputSchema: {
    type: "object",
    additionalProperties: false,
    required: ["studentId", "leaveType", "startDate", "endDate", "reason"],
    properties: {
      studentId: { type: "string", minLength: 1, maxLength: 64, description: "已绑定子女的学生 ID" },
      classId: { type: "string", minLength: 1, maxLength: 64, description: "可选，目标班级 ID" },
      leaveType: { type: "string", enum: ["sick", "personal"], description: "请假类型：病假/事假" },
      startDate: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$", description: "开始日期（YYYY-MM-DD）" },
      endDate: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$", description: "结束日期（YYYY-MM-DD）" },
      reason: { type: "string", minLength: 1, maxLength: 1000, description: "请假事由" },
    },
  },
  async guard(input, ctx) {
    await assertParentLinkedToChild(ctx, input.studentId);
  },
  async execute(input, ctx) {
    const leave = await ctx.services.parentCompanionHub.createParentLeaveRequest(
      ctx.user,
      input.studentId,
      {
        classId: input.classId,
        leaveType: input.leaveType,
        startDate: input.startDate,
        endDate: input.endDate,
        reason: input.reason,
      },
    );

    return {
      cardType: "leave_request",
      title: `请假申请已提交：${leave.studentName}`,
      summary: `已为 ${leave.studentName} 提交 ${leave.startDate} 至 ${leave.endDate} 的${leave.leaveType === "sick" ? "病假" : "事假"}申请，等待班主任审批。`,
      metrics: [
        { label: "请假单 ID", value: leave.id },
        { label: "类型", value: leave.leaveType },
        { label: "状态", value: leave.status },
      ],
      items: [
        {
          id: leave.id,
          title: `${leave.studentName} · ${leave.startDate} ~ ${leave.endDate}`,
          subtitle: leave.reason,
          badge: leave.status,
        },
      ],
      data: leave,
    };
  },
};

export const ATTENDANCE_LEAVE_TOOLS: readonly AgentToolDefinition[] = [
  recordClassAttendanceTool as unknown as AgentToolDefinition,
  reviewLeaveRequestTool as unknown as AgentToolDefinition,
  createParentLeaveRequestTool as unknown as AgentToolDefinition,
];
