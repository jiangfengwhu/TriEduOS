import type { AssignmentItem, RubricScoreItem, StudentAssignmentDetail } from "../../../shared/types";
import {
  AgentGuardError,
  assertCanReadClass,
  assertSameSchool,
  assertStudentEnrolledInClass,
  assertTeacherOwnsClass,
} from "./guards";
import type { AgentResultCardItem, AgentToolDefinition } from "./types";
import { truncateList } from "./utils";

interface ListClassAssignmentsInput {
  classId?: string;
  status?: "draft" | "published" | "closed";
  limit?: number;
}

interface CreateClassAssignmentInput {
  classId: string;
  targetClassIds?: string[];
  titleZh: string;
  titleEn?: string;
  descriptionZh?: string;
  descriptionEn?: string;
  dueAt: string;
  publishAt?: string;
  assignmentType?: "homework" | "quiz";
  status?: "draft" | "published" | "closed";
  maxScore?: number;
  timeLimitMinutes?: number;
  knowledgePoints?: string[];
}

interface GradeAssignmentSubmissionInput {
  submissionId: string;
  action?: "grade" | "return";
  score?: number;
  feedback?: string;
  reason?: string;
  rubricScores?: RubricScoreItem[];
}

interface RemindMissingSubmissionsInput {
  assignmentId: string;
  studentIds?: string[];
}

export const listClassAssignmentsTool: AgentToolDefinition<ListClassAssignmentsInput> = {
  name: "list_class_assignments",
  description: "查询班级作业列表（教师/管理员）或本人所属班级的作业列表（学生）。",
  category: "assignment_grading",
  allowedRoles: ["teacher", "student", "admin"],
  riskLevel: "read",
  inputSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      classId: {
        type: "string",
        minLength: 1,
        maxLength: 64,
        description: "班级 ID（教师/管理员查询时必填，学生查询时可选）",
      },
      status: {
        type: "string",
        enum: ["draft", "published", "closed"],
        description: "按作业状态筛选",
      },
      limit: {
        type: "integer",
        minimum: 1,
        maximum: 50,
        description: "返回条数上限（默认最多 20 条）",
      },
    },
  },
  async guard(input, ctx) {
    if (ctx.user.role === "student") {
      if (input.classId) {
        await assertStudentEnrolledInClass(ctx, input.classId);
      }
      return;
    }
    if (!input.classId) {
      throw new AgentGuardError(
        400,
        "VALIDATION_ERROR",
        "classId is required for teacher or admin assignment queries",
      );
    }
    await assertCanReadClass(ctx, input.classId);
  },
  async execute(input, ctx) {
    const maxItems = Math.min(ctx.maxListItems, input.limit ?? ctx.maxListItems);

    if (ctx.user.role === "student") {
      const classIds = input.classId ? [input.classId] : undefined;
      let studentAssignments: StudentAssignmentDetail[] =
        await ctx.services.studentLearningHub.listStudentAssignments(ctx.user, classIds, 50);
      if (input.status) {
        studentAssignments = studentAssignments.filter((a) => a.status === input.status);
      }
      const mapped: AgentResultCardItem[] = studentAssignments.map((a) => ({
        id: a.id,
        title: a.titleZh,
        subtitle: `截止 ${a.dueAt} · 状态 ${a.submissionStatus}`,
        badge: a.assignmentType,
        meta: {
          classId: a.classId,
          maxScore: a.maxScore,
          score: a.score,
        },
      }));
      const { items, totalCount, truncated } = truncateList(mapped, maxItems);
      return {
        cardType: "assignment",
        title: "我的作业列表",
        summary: `共找到 ${totalCount} 项作业${truncated ? `（已展示前 ${items.length} 项）` : ""}。`,
        metrics: [
          { label: "作业总数", value: totalCount },
          { label: "当前展示", value: items.length },
        ],
        items,
        totalCount,
        truncated,
        data: { assignments: studentAssignments.slice(0, maxItems), totalCount },
      };
    }

    let assignments: AssignmentItem[] =
      await ctx.services.teacherWorkbench.listClassAssignments(ctx.user, input.classId!);
    if (input.status) {
      assignments = assignments.filter((a) => a.status === input.status);
    }

    const mapped: AgentResultCardItem[] = assignments.map((a) => ({
      id: a.id,
      title: a.titleZh,
      subtitle: `截止 ${a.dueAt} · 满分 ${a.maxScore}`,
      badge: a.status,
      meta: {
        classId: a.classId,
        assignmentType: a.assignmentType,
        submittedCount: a.submittedCount ?? 0,
      },
    }));

    const { items, totalCount, truncated } = truncateList(mapped, maxItems);
    return {
      cardType: "assignment",
      title: "班级作业列表",
      summary: `班级 ${input.classId} 共有 ${totalCount} 项作业${truncated ? `（已展示前 ${items.length} 项）` : ""}。`,
      metrics: [
        { label: "作业总数", value: totalCount },
        { label: "当前展示", value: items.length },
      ],
      items,
      totalCount,
      truncated,
      data: { assignments: assignments.slice(0, maxItems), totalCount },
    };
  },
};

export const createClassAssignmentTool: AgentToolDefinition<CreateClassAssignmentInput> = {
  name: "create_class_assignment",
  description: "为一个或多个自己任教的班级布置新作业或随堂测验。",
  category: "assignment_grading",
  allowedRoles: ["teacher", "admin"],
  riskLevel: "write",
  inputSchema: {
    type: "object",
    additionalProperties: false,
    required: ["classId", "titleZh", "dueAt"],
    properties: {
      classId: { type: "string", minLength: 1, maxLength: 64, description: "主班级 ID" },
      targetClassIds: {
        type: "array",
        items: { type: "string", minLength: 1, maxLength: 64 },
        maxItems: 10,
        description: "可选，同时布置给其他自己任教的班级 ID",
      },
      titleZh: { type: "string", minLength: 1, maxLength: 160, description: "作业中文标题" },
      titleEn: { type: "string", minLength: 1, maxLength: 160, description: "作业英文标题" },
      descriptionZh: { type: "string", maxLength: 2000, description: "作业要求说明（中文）" },
      descriptionEn: { type: "string", maxLength: 2000, description: "作业要求说明（英文）" },
      dueAt: { type: "string", minLength: 8, maxLength: 40, description: "截止时间（ISO 字符串）" },
      publishAt: { type: "string", minLength: 8, maxLength: 40, description: "可选定时发布时间" },
      assignmentType: { type: "string", enum: ["homework", "quiz"] },
      status: { type: "string", enum: ["draft", "published", "closed"] },
      maxScore: { type: "number", minimum: 1, maximum: 1000 },
      timeLimitMinutes: { type: "integer", minimum: 1, maximum: 300 },
      knowledgePoints: {
        type: "array",
        items: { type: "string", minLength: 1, maxLength: 80 },
        maxItems: 15,
      },
    },
  },
  async guard(input, ctx) {
    const classIds = [input.classId, ...(input.targetClassIds ?? [])];
    for (const cid of new Set(classIds)) {
      await assertTeacherOwnsClass(ctx, cid);
    }
  },
  async execute(input, ctx) {
    const created = await ctx.services.teacherWorkbench.createAssignmentForClasses(
      ctx.user,
      input.classId,
      {
        titleZh: input.titleZh,
        titleEn: input.titleEn,
        descriptionZh: input.descriptionZh,
        descriptionEn: input.descriptionEn,
        dueAt: input.dueAt,
        publishAt: input.publishAt,
        assignmentType: input.assignmentType ?? "homework",
        status: input.status ?? "published",
        maxScore: input.maxScore ?? 100,
        timeLimitMinutes: input.timeLimitMinutes,
        knowledgePoints: input.knowledgePoints,
        targetClassIds: input.targetClassIds,
      },
    );

    const items: AgentResultCardItem[] = created.map((a) => ({
      id: a.id,
      title: a.titleZh,
      subtitle: `班级 ${a.classId} · 截止 ${a.dueAt}`,
      badge: a.status,
      meta: { maxScore: a.maxScore, assignmentType: a.assignmentType },
    }));

    return {
      cardType: "assignment",
      title: `作业已布置：${created[0]?.titleZh ?? input.titleZh}`,
      summary: `已为 ${created.length} 个班级创建作业，截止时间 ${input.dueAt}。`,
      metrics: [
        { label: "覆盖班级数", value: created.length, tone: "success" },
        { label: "满分", value: created[0]?.maxScore ?? input.maxScore ?? 100 },
        { label: "状态", value: created[0]?.status ?? input.status ?? "published" },
      ],
      items,
      data: { assignments: created },
    };
  },
};

export const gradeAssignmentSubmissionTool: AgentToolDefinition<GradeAssignmentSubmissionInput> = {
  name: "grade_assignment_submission",
  description: "对学生作业提交进行打分批改（grade）或打回订正（return）。",
  category: "assignment_grading",
  allowedRoles: ["teacher", "admin"],
  riskLevel: "write",
  inputSchema: {
    type: "object",
    additionalProperties: false,
    required: ["submissionId"],
    properties: {
      submissionId: { type: "string", minLength: 1, maxLength: 64, description: "作业提交记录 ID" },
      action: {
        type: "string",
        enum: ["grade", "return"],
        description: "操作类型：grade（评分）或 return（打回订正），默认 grade",
      },
      score: { type: "number", minimum: 0, maximum: 1000, description: "评分分数（action=grade 时必填）" },
      feedback: { type: "string", maxLength: 2000, description: "评语或批改反馈" },
      reason: { type: "string", maxLength: 500, description: "打回原因（action=return 时使用）" },
      rubricScores: {
        type: "array",
        maxItems: 20,
        items: {
          type: "object",
          additionalProperties: false,
          required: ["criterion", "maxPoints", "score"],
          properties: {
            criterion: { type: "string", minLength: 1, maxLength: 120 },
            maxPoints: { type: "number", minimum: 1, maximum: 1000 },
            score: { type: "number", minimum: 0, maximum: 1000 },
            comment: { type: "string", maxLength: 300 },
          },
        },
      },
    },
  },
  async guard(input, ctx) {
    const action = input.action ?? "grade";
    if (action === "grade" && input.score === undefined) {
      throw new AgentGuardError(
        400,
        "VALIDATION_ERROR",
        "score is required when action is 'grade'",
      );
    }
    if (action === "return" && !input.reason?.trim() && !input.feedback?.trim()) {
      throw new AgentGuardError(
        400,
        "VALIDATION_ERROR",
        "reason or feedback is required when action is 'return'",
      );
    }

    if (!ctx.db) return;
    const row = await ctx.db
      .prepare(
        `SELECT a.class_id, gc.school_id
         FROM submissions s
         JOIN assignments a ON a.id = s.assignment_id
         JOIN grades_classes gc ON gc.id = a.class_id
         WHERE s.id = ?
         LIMIT 1`,
      )
      .bind(input.submissionId)
      .first<{ class_id: string; school_id: string }>();

    if (!row) {
      throw new AgentGuardError(404, "NOT_FOUND", `Submission "${input.submissionId}" was not found`);
    }
    assertSameSchool(ctx.user, row.school_id, `submission "${input.submissionId}"`);
    await assertTeacherOwnsClass(ctx, row.class_id);
  },
  async execute(input, ctx) {
    const action = input.action ?? "grade";

    if (action === "return") {
      const updated = await ctx.services.teacherWorkbench.returnSubmission(
        ctx.user,
        input.submissionId,
        {
          reason: input.reason,
          feedback: input.feedback,
        },
      );
      return {
        cardType: "grading",
        title: `已打回订正：${updated.studentName}`,
        summary: `提交 ${updated.id} 已标记为待订正，原因：${updated.returnReason ?? input.reason ?? input.feedback}。`,
        metrics: [
          { label: "状态", value: updated.status, tone: "warning" },
          { label: "订正次数", value: updated.revisionCount ?? 0 },
        ],
        items: [
          {
            id: updated.id,
            title: updated.studentName,
            subtitle: updated.returnReason ?? updated.feedback ?? "",
            badge: updated.status,
          },
        ],
        data: updated,
      };
    }

    const updated = await ctx.services.teacherWorkbench.gradeSubmission(
      ctx.user,
      input.submissionId,
      {
        score: input.score!,
        feedback: input.feedback,
        rubricScores: input.rubricScores,
      },
    );

    return {
      cardType: "grading",
      title: `作业批改完成：${updated.studentName}`,
      summary: `已为 ${updated.studentName} 的提交评分 ${updated.score} 分${updated.feedback ? `，评语：${updated.feedback}` : ""}。`,
      metrics: [
        { label: "得分", value: updated.score ?? 0, tone: "success" },
        { label: "状态", value: updated.status },
      ],
      items: [
        {
          id: updated.id,
          title: updated.studentName,
          subtitle: updated.feedback ?? "已完成批改",
          badge: `${updated.score ?? 0} 分`,
        },
      ],
      data: updated,
    };
  },
};

export const remindMissingSubmissionsTool: AgentToolDefinition<RemindMissingSubmissionsInput> = {
  name: "remind_missing_submissions",
  description: "针对指定作业，向尚未提交的学生和家长发送催交提醒。",
  category: "assignment_grading",
  allowedRoles: ["teacher", "admin"],
  riskLevel: "write",
  inputSchema: {
    type: "object",
    additionalProperties: false,
    required: ["assignmentId"],
    properties: {
      assignmentId: { type: "string", minLength: 1, maxLength: 64, description: "作业 ID" },
      studentIds: {
        type: "array",
        items: { type: "string", minLength: 1, maxLength: 64 },
        maxItems: 50,
        description: "可选，仅催交指定的学生 ID 列表",
      },
    },
  },
  async guard(input, ctx) {
    if (!ctx.db) return;
    const row = await ctx.db
      .prepare(
        `SELECT a.class_id, gc.school_id
         FROM assignments a
         JOIN grades_classes gc ON gc.id = a.class_id
         WHERE a.id = ?
         LIMIT 1`,
      )
      .bind(input.assignmentId)
      .first<{ class_id: string; school_id: string }>();
    if (!row) {
      throw new AgentGuardError(404, "NOT_FOUND", `Assignment "${input.assignmentId}" was not found`);
    }
    assertSameSchool(ctx.user, row.school_id, `assignment "${input.assignmentId}"`);
    await assertTeacherOwnsClass(ctx, row.class_id);
  },
  async execute(input, ctx) {
    const result = await ctx.services.teacherWorkbench.remindMissingSubmissions(
      ctx.user,
      input.assignmentId,
      input.studentIds,
    );

    return {
      cardType: "assignment",
      title: "未交作业催交完成",
      summary: `已催交 ${result.remindedStudents} 名未交学生，通知 ${result.notifiedParents} 位家长，跳过已提醒 ${result.alreadyRemindedCount} 人。`,
      metrics: [
        { label: "催交学生数", value: result.remindedStudents, tone: "success" },
        { label: "通知家长数", value: result.notifiedParents },
        { label: "已提醒跳过", value: result.alreadyRemindedCount },
      ],
      data: result,
    };
  },
};

export const ASSIGNMENT_GRADING_TOOLS: readonly AgentToolDefinition[] = [
  listClassAssignmentsTool as unknown as AgentToolDefinition,
  createClassAssignmentTool as unknown as AgentToolDefinition,
  gradeAssignmentSubmissionTool as unknown as AgentToolDefinition,
  remindMissingSubmissionsTool as unknown as AgentToolDefinition,
];
