import type { TimetableSlot } from "../../../shared/types";
import type { CreateNotificationInput } from "../../services/notification-service";
import {
  AgentGuardError,
  assertCanReadClass,
  assertParentLinkedToChild,
  assertSameSchool,
  assertTeacherOwnsClass,
} from "./guards";
import type { AgentResultCardItem, AgentToolDefinition } from "./types";
import { truncateList } from "./utils";

interface GetTimetableInput {
  classId?: string;
  studentId?: string;
  teacherUserId?: string;
  room?: string;
  dayOfWeek?: "Mon" | "Tue" | "Wed" | "Thu" | "Fri" | "Sat" | "Sun";
}

interface PublishAnnouncementInput {
  classId?: string;
  titleZh: string;
  titleEn?: string;
  bodyZh: string;
  bodyEn?: string;
  audience?: "all" | "teachers" | "students" | "parents";
  priority?: "normal" | "important" | "urgent";
}

interface RemindUnreadParentsInput {
  announcementId: string;
  parentIds?: string[];
}

function mapTimetableSlotToCardItem(slot: TimetableSlot): AgentResultCardItem {
  return {
    id: slot.id,
    title: `${slot.dayOfWeek} ${slot.startTime}-${slot.endTime} ${slot.subject}`,
    subtitle: `${slot.teacherName || "任课教师"} · ${slot.room || "未指定教室"}`,
    badge: slot.dayOfWeek,
    meta: {
      classId: slot.classId,
      subject: slot.subject,
      teacherName: slot.teacherName,
      room: slot.room,
    },
  };
}

export const getTimetableTool: AgentToolDefinition<GetTimetableInput> = {
  name: "get_timetable",
  description:
    "查询班级、学校或学生个人课表，支持按星期、班级、教室筛选。仅返回当前登录用户有权限访问的课表数据。",
  category: "timetable_announcement",
  allowedRoles: ["teacher", "student", "parent", "admin"],
  riskLevel: "read",
  inputSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      classId: { type: "string", minLength: 1, maxLength: 64, description: "目标班级 ID" },
      studentId: {
        type: "string",
        minLength: 1,
        maxLength: 64,
        description: "家长查询时可指定已绑定子女的学生 ID",
      },
      teacherUserId: {
        type: "string",
        minLength: 1,
        maxLength: 64,
        description: "教师或管理员按任课教师筛选课表",
      },
      room: { type: "string", minLength: 1, maxLength: 64, description: "按教室名称筛选" },
      dayOfWeek: {
        type: "string",
        enum: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"],
        description: "按星期筛选",
      },
    },
  },
  async guard(input, ctx) {
    if (input.classId) {
      await assertCanReadClass(ctx, input.classId);
    }
    if (ctx.user.role === "parent" && input.studentId) {
      await assertParentLinkedToChild(ctx, input.studentId);
    }
  },
  async execute(input, ctx) {
    let slots: TimetableSlot[] = [];

    if (input.classId) {
      slots = await ctx.services.teacherWorkbench.listClassTimetable(ctx.user, input.classId);
    } else if (ctx.user.role === "student") {
      const hub = await ctx.services.studentLearningHub.getStudentHub(ctx.user, []);
      slots = hub.timetable ?? [];
    } else if (ctx.user.role === "parent") {
      let targetStudentId = input.studentId;
      if (!targetStudentId) {
        const children = await ctx.services.authService.listLinkedChildren(ctx.user);
        if (children.length === 0) {
          return {
            cardType: "timetable",
            title: "课表查询",
            summary: "当前账号尚未绑定子女，暂无可展示的课表。",
            items: [],
            metrics: [{ label: "课程节数", value: 0 }],
            data: { slots: [] },
          };
        }
        targetStudentId = children[0].studentId;
      }
      await assertParentLinkedToChild(ctx, targetStudentId);
      const childHub = await ctx.services.parentCompanionHub.getChildHub(ctx.user, targetStudentId);
      const classIds = childHub.enrolledClasses.map((c) => c.id);
      for (const cid of classIds) {
        const clsSlots = await ctx.services.teacherWorkbench.listClassTimetable(ctx.user, cid);
        slots.push(...clsSlots);
      }
    } else {
      slots = await ctx.services.teacherWorkbench.listSchoolTimetable(ctx.user, {
        classId: input.classId,
        teacherUserId: input.teacherUserId,
        room: input.room,
      });
    }

    if (input.dayOfWeek) {
      slots = slots.filter((s) => s.dayOfWeek === input.dayOfWeek);
    }
    if (input.room && input.classId) {
      const targetRoom = input.room.trim().toLowerCase();
      slots = slots.filter((s) => (s.room ?? "").toLowerCase() === targetRoom);
    }

    const { items, totalCount, truncated } = truncateList(
      slots.map(mapTimetableSlotToCardItem),
      ctx.maxListItems,
    );

    return {
      cardType: "timetable",
      title: input.dayOfWeek ? `${input.dayOfWeek} 课表安排` : "课表安排",
      summary: `共查询到 ${totalCount} 节课程安排${truncated ? `（已展示前 ${items.length} 条）` : ""}。`,
      metrics: [
        { label: "课程节数", value: totalCount },
        { label: "当前展示", value: items.length },
      ],
      items,
      totalCount,
      truncated,
      data: { slots: slots.slice(0, ctx.maxListItems), totalCount },
    };
  },
};

export const publishAnnouncementTool: AgentToolDefinition<PublishAnnouncementInput> = {
  name: "publish_announcement",
  description: "向指定班级或全校发布公告，并自动向目标受众发送站内通知。",
  category: "timetable_announcement",
  allowedRoles: ["teacher", "admin"],
  riskLevel: "write",
  inputSchema: {
    type: "object",
    additionalProperties: false,
    required: ["titleZh", "bodyZh"],
    properties: {
      classId: { type: "string", minLength: 1, maxLength: 64, description: "目标班级 ID（为空时发给全校）" },
      titleZh: { type: "string", minLength: 1, maxLength: 120, description: "公告中文标题" },
      titleEn: { type: "string", minLength: 1, maxLength: 160, description: "公告英文标题" },
      bodyZh: { type: "string", minLength: 1, maxLength: 2000, description: "公告中文正文" },
      bodyEn: { type: "string", minLength: 1, maxLength: 2000, description: "公告英文正文" },
      audience: {
        type: "string",
        enum: ["all", "teachers", "students", "parents"],
        description: "目标受众范围",
      },
      priority: {
        type: "string",
        enum: ["normal", "important", "urgent"],
        description: "公告优先级",
      },
    },
  },
  async guard(input, ctx) {
    if (input.classId) {
      await assertTeacherOwnsClass(ctx, input.classId);
    }
  },
  async execute(input, ctx) {
    const audience = input.audience ?? "all";
    const priority = input.priority ?? "normal";
    const created = await ctx.services.repository.createAnnouncement({
      authorUser: ctx.user,
      classId: input.classId,
      titleZh: input.titleZh.trim(),
      titleEn: input.titleEn?.trim() || input.titleZh.trim(),
      bodyZh: input.bodyZh.trim(),
      bodyEn: input.bodyEn?.trim() || input.bodyZh.trim(),
      audience,
      priority,
    });

    let notifiedCount = 0;
    if (ctx.db) {
      const severity =
        priority === "urgent" ? "urgent" : priority === "important" ? "warning" : "info";
      const notifications: CreateNotificationInput[] = [];
      const recipients = new Map<string, "student" | "parent">();

      if (input.classId) {
        if (audience === "all" || audience === "students") {
          const studentsRes = await ctx.db
            .prepare("SELECT student_user_id FROM class_enrollments WHERE class_id = ?")
            .bind(input.classId)
            .all<{ student_user_id: string }>();
          for (const row of studentsRes.results ?? []) {
            recipients.set(row.student_user_id, "student");
          }
        }
        if (audience === "all" || audience === "parents") {
          const parentsRes = await ctx.db
            .prepare(
              `SELECT DISTINCT psl.parent_user_id
               FROM parent_student_links psl
               JOIN class_enrollments ce ON ce.student_user_id = psl.student_user_id
               WHERE ce.class_id = ?`,
            )
            .bind(input.classId)
            .all<{ parent_user_id: string }>();
          for (const row of parentsRes.results ?? []) {
            recipients.set(row.parent_user_id, "parent");
          }
        }
      }

      recipients.delete(ctx.user.id);
      for (const [userId, role] of recipients.entries()) {
        notifications.push({
          userId,
          schoolId: ctx.user.schoolId,
          role,
          category: "announcement",
          severity,
          title: `新公告：${created.titleZh}`,
          body: created.bodyZh.slice(0, 140),
          targetView: "announcements",
          targetEntityId: created.id,
        });
      }

      if (notifications.length > 0) {
        await ctx.services.notificationService.dispatchSafely(notifications);
        notifiedCount = notifications.length;
      }
    }

    return {
      cardType: "announcement",
      title: `公告已发布：${created.titleZh}`,
      summary: `已向 ${input.classId ? `班级 ${input.classId}` : "全校"}（受众：${audience}）发布公告，触发 ${notifiedCount} 条站内通知。`,
      metrics: [
        { label: "公告 ID", value: created.id },
        { label: "优先级", value: priority },
        { label: "已通知人数", value: notifiedCount },
      ],
      items: [
        {
          id: created.id,
          title: created.titleZh,
          subtitle: created.bodyZh.slice(0, 120),
          badge: priority,
          meta: { audience, classId: created.classId ?? "school" },
        },
      ],
      data: { announcement: created, notifiedCount },
    };
  },
};

export const remindUnreadParentsTool: AgentToolDefinition<RemindUnreadParentsInput> = {
  name: "remind_unread_parents",
  description: "针对指定公告，向尚未确认已读的家长发送二次提醒。",
  category: "timetable_announcement",
  allowedRoles: ["teacher", "admin"],
  riskLevel: "write",
  inputSchema: {
    type: "object",
    additionalProperties: false,
    required: ["announcementId"],
    properties: {
      announcementId: { type: "string", minLength: 1, maxLength: 64, description: "公告 ID" },
      parentIds: {
        type: "array",
        items: { type: "string", minLength: 1, maxLength: 64 },
        maxItems: 50,
        description: "可选，仅提醒指定的家长 ID 列表",
      },
    },
  },
  async guard(input, ctx) {
    if (!ctx.db) return;
    const ann = await ctx.db
      .prepare("SELECT id, school_id, class_id FROM announcements WHERE id = ? LIMIT 1")
      .bind(input.announcementId)
      .first<{ id: string; school_id: string; class_id: string | null }>();
    if (!ann) {
      throw new AgentGuardError(404, "NOT_FOUND", `Announcement "${input.announcementId}" was not found`);
    }
    assertSameSchool(ctx.user, ann.school_id, `announcement "${input.announcementId}"`);
    if (ann.class_id && ctx.user.role === "teacher") {
      await assertTeacherOwnsClass(ctx, ann.class_id);
    }
  },
  async execute(input, ctx) {
    const result = await ctx.services.teacherWorkbench.remindUnreadParents(
      ctx.user,
      input.announcementId,
      input.parentIds,
    );

    return {
      cardType: "announcement",
      title: "公告未读家长催读完成",
      summary: `已提醒 ${result.remindedCount} 位未读家长，最近催读时间 ${result.lastRemindedAt}。`,
      metrics: [
        { label: "本次提醒人数", value: result.remindedCount, tone: "success" },
        { label: "已提醒家长数", value: result.remindedParentIds.length },
      ],
      data: result,
    };
  },
};

export const TIMETABLE_ANNOUNCEMENT_TOOLS: readonly AgentToolDefinition[] = [
  getTimetableTool as unknown as AgentToolDefinition,
  publishAnnouncementTool as unknown as AgentToolDefinition,
  remindUnreadParentsTool as unknown as AgentToolDefinition,
];
