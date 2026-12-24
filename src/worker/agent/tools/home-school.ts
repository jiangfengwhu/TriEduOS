import {
  AgentGuardError,
  assertParentLinkedToChild,
} from "./guards";
import type { AgentResultCardItem, AgentToolDefinition } from "./types";
import { truncateList } from "./utils";

interface GetChildCompanionOverviewInput {
  studentId?: string;
  includeWeeklyReports?: boolean;
}

interface SendHomeSchoolMessageInput {
  studentId: string;
  teacherId?: string;
  parentId?: string;
  classId?: string;
  subject?: string;
  body: string;
}

interface ListAndAckNotificationsInput {
  unreadOnly?: boolean;
  category?: "grade" | "assignment" | "announcement" | "attendance" | "message";
  limit?: number;
  ackNotificationId?: string;
  markAllRead?: boolean;
}

export const getChildCompanionOverviewTool: AgentToolDefinition<GetChildCompanionOverviewInput> = {
  name: "get_child_companion_overview",
  description: "家长查询已绑定子女的学情伴学概览、近期作业/考勤汇总及周报列表。",
  category: "home_school",
  allowedRoles: ["parent"],
  riskLevel: "read",
  inputSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      studentId: {
        type: "string",
        minLength: 1,
        maxLength: 64,
        description: "已绑定子女的学生 ID（省略时自动选取第一位已绑定子女）",
      },
      includeWeeklyReports: {
        type: "boolean",
        description: "是否附带近期成长周报列表，默认 true",
      },
    },
  },
  async guard(input, ctx) {
    if (input.studentId) {
      await assertParentLinkedToChild(ctx, input.studentId);
    }
  },
  async execute(input, ctx) {
    const linkedChildren = await ctx.services.authService.listLinkedChildren(ctx.user);
    if (linkedChildren.length === 0) {
      return {
        cardType: "companion_overview",
        title: "子女学情概览",
        summary: "当前家长账号尚未绑定任何子女，请先完成亲子绑定。",
        metrics: [{ label: "已绑定子女", value: 0 }],
        items: [],
        data: { linkedChildren: [] },
      };
    }

    const targetStudentId = input.studentId ?? linkedChildren[0].studentId;
    await assertParentLinkedToChild(ctx, targetStudentId);

    const childHub = await ctx.services.parentCompanionHub.getChildHub(ctx.user, targetStudentId);
    const reports =
      input.includeWeeklyReports !== false
        ? await ctx.services.parentCompanionHub.listWeeklyReports(ctx.user, targetStudentId)
        : [];

    const mappedReports: AgentResultCardItem[] = reports.map((r) => ({
      id: r.id,
      title: r.title,
      subtitle: `${r.weekStart} ~ ${r.weekEnd} · ${r.summary.slice(0, 90)}`,
      badge: "周报",
    }));

    const { items, totalCount, truncated } = truncateList(mappedReports, ctx.maxListItems);

    return {
      cardType: "companion_overview",
      title: `${childHub.child.displayName} 的伴学周报与概览`,
      summary: `${childHub.child.displayName} 所在班级 ${childHub.enrolledClasses.length} 个，平均分 ${childHub.assignmentSummary.averageScore ?? "-"}，出勤率 ${childHub.attendanceSummary.rate}%，待完成作业 ${childHub.assignmentSummary.pending} 项，已有周报 ${reports.length} 份。`,
      metrics: [
        { label: "平均分", value: childHub.assignmentSummary.averageScore ?? "-" },
        { label: "出勤率", value: `${childHub.attendanceSummary.rate}%` },
        { label: "待完成作业", value: childHub.assignmentSummary.pending },
        { label: "周报数量", value: reports.length },
      ],
      items,
      totalCount,
      truncated,
      data: {
        child: childHub.child,
        assignmentSummary: childHub.assignmentSummary,
        attendanceSummary: childHub.attendanceSummary,
        enrolledClasses: childHub.enrolledClasses,
        weeklyReports: reports.slice(0, ctx.maxListItems),
      },
    };
  },
};

export const sendHomeSchoolMessageTool: AgentToolDefinition<SendHomeSchoolMessageInput> = {
  name: "send_home_school_message",
  description: "家长向子女任课教师发送家校私信，或教师向本班学生家长发送家校私信。",
  category: "home_school",
  allowedRoles: ["parent", "teacher"],
  riskLevel: "write",
  inputSchema: {
    type: "object",
    additionalProperties: false,
    required: ["studentId", "body"],
    properties: {
      studentId: { type: "string", minLength: 1, maxLength: 64, description: "关联学生 ID" },
      teacherId: {
        type: "string",
        minLength: 1,
        maxLength: 64,
        description: "家长发消息时必填：目标教师 ID",
      },
      parentId: {
        type: "string",
        minLength: 1,
        maxLength: 64,
        description: "教师发消息时必填：目标家长 ID",
      },
      classId: { type: "string", minLength: 1, maxLength: 64, description: "可选关联班级 ID" },
      subject: { type: "string", maxLength: 120, description: "可选消息主题" },
      body: { type: "string", minLength: 1, maxLength: 2000, description: "私信正文内容" },
    },
  },
  async guard(input, ctx) {
    if (ctx.user.role === "parent") {
      if (!input.teacherId?.trim()) {
        throw new AgentGuardError(
          400,
          "VALIDATION_ERROR",
          "teacherId is required when sending a home-school message as a parent",
        );
      }
      await assertParentLinkedToChild(ctx, input.studentId);
    } else if (ctx.user.role === "teacher") {
      if (!input.parentId?.trim()) {
        throw new AgentGuardError(
          400,
          "VALIDATION_ERROR",
          "parentId is required when sending a home-school message as a teacher",
        );
      }
    }
  },
  async execute(input, ctx) {
    const message =
      ctx.user.role === "parent"
        ? await ctx.services.parentCompanionHub.sendParentThreadMessage(
            ctx.user,
            input.studentId,
            input.teacherId!.trim(),
            {
              classId: input.classId,
              subject: input.subject,
              body: input.body,
            },
          )
        : await ctx.services.parentCompanionHub.sendTeacherThreadMessage(
            ctx.user,
            input.studentId,
            input.parentId!.trim(),
            {
              classId: input.classId,
              subject: input.subject,
              body: input.body,
            },
          );

    return {
      cardType: "message",
      title: `家校私信已发送给 ${message.recipientName}`,
      summary: `已围绕学生 ${input.studentId} 向 ${message.recipientName} 发送私信：${message.body.slice(0, 80)}`,
      metrics: [
        { label: "消息 ID", value: message.id },
        { label: "接收人", value: message.recipientName },
      ],
      items: [
        {
          id: message.id,
          title: message.subject || `致 ${message.recipientName}`,
          subtitle: message.body.slice(0, 120),
          badge: "已发送",
        },
      ],
      data: message,
    };
  },
};

export const listAndAckNotificationsTool: AgentToolDefinition<ListAndAckNotificationsInput> = {
  name: "list_and_ack_notifications",
  description: "查询当前用户的站内通知列表，并支持确认单条已读或一键全部已读。",
  category: "home_school",
  allowedRoles: ["teacher", "student", "parent", "admin"],
  riskLevel: "write",
  inputSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      unreadOnly: { type: "boolean", description: "是否仅查看未读通知" },
      category: {
        type: "string",
        enum: ["grade", "assignment", "announcement", "attendance", "message"],
        description: "按通知分类筛选",
      },
      limit: { type: "integer", minimum: 1, maximum: 30, description: "返回条数上限（默认最多 20 条）" },
      ackNotificationId: {
        type: "string",
        minLength: 1,
        maxLength: 64,
        description: "可选，将指定通知 ID 标记为已读",
      },
      markAllRead: {
        type: "boolean",
        description: "可选，为 true 时将当前用户所有未读通知标记为已读",
      },
    },
  },
  async execute(input, ctx) {
    let ackedNotificationId: string | null = null;
    let markedAllCount = 0;

    if (input.ackNotificationId) {
      const acked = await ctx.services.notificationService.markRead(
        ctx.user,
        input.ackNotificationId,
      );
      ackedNotificationId = acked.id;
    } else if (input.markAllRead) {
      const res = await ctx.services.notificationService.markAllRead(ctx.user);
      markedAllCount = res.markedCount;
    }

    const maxItems = Math.min(ctx.maxListItems, input.limit ?? ctx.maxListItems);
    const list = await ctx.services.notificationService.listNotifications(ctx.user, {
      unreadOnly: input.unreadOnly,
      category: input.category,
      limit: maxItems,
    });

    const mapped: AgentResultCardItem[] = list.notifications.map((n) => ({
      id: n.id,
      title: n.title,
      subtitle: n.body.slice(0, 100),
      badge: n.isRead ? "已读" : "未读",
      meta: { category: n.category, severity: n.severity },
    }));

    const { items, totalCount, truncated } = truncateList(mapped, maxItems);

    const actionNote = ackedNotificationId
      ? `已将通知 ${ackedNotificationId} 标记为已读；`
      : input.markAllRead
        ? `已将 ${markedAllCount} 条通知全部标记为已读；`
        : "";

    return {
      cardType: "notification",
      title: "站内通知中心",
      summary: `${actionNote}当前共有 ${list.total} 条匹配通知，其中未读 ${list.unreadCount} 条。`,
      metrics: [
        { label: "未读通知", value: list.unreadCount, tone: list.unreadCount > 0 ? "warning" : "success" },
        { label: "通知总数", value: list.total },
      ],
      items,
      totalCount: list.total,
      truncated: truncated || list.total > items.length,
      data: {
        ackedNotificationId,
        markedAllCount,
        unreadCount: list.unreadCount,
        total: totalCount,
        notifications: list.notifications,
      },
    };
  },
};

export const HOME_SCHOOL_TOOLS: readonly AgentToolDefinition[] = [
  getChildCompanionOverviewTool as unknown as AgentToolDefinition,
  sendHomeSchoolMessageTool as unknown as AgentToolDefinition,
  listAndAckNotificationsTool as unknown as AgentToolDefinition,
];
