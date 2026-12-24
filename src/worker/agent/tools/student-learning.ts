import type { FsrsRating } from "../../../shared/types";
import type { AgentResultCardItem, AgentToolDefinition } from "./types";
import { truncateList } from "./utils";

interface GetStudentLearningHubInput {
  includeProgress?: boolean;
}

interface ListDueMistakesInput {
  subject?: string;
  limit?: number;
}

interface ScheduleMistakeReviewInput {
  mistakeId: string;
  rating: 1 | 2 | 3 | 4;
  elapsedMs?: number;
}

const RATING_LABELS: Record<1 | 2 | 3 | 4, string> = {
  1: "重来 (Again)",
  2: "困难 (Hard)",
  3: "良好 (Good)",
  4: "简单 (Easy)",
};

export const getStudentLearningHubTool: AgentToolDefinition<GetStudentLearningHubInput> = {
  name: "get_student_learning_hub",
  description: "获取学生本人的学习中心聚合概览，包括已加入班级、待完成作业、课表与可选的学科学习进度。",
  category: "student_learning",
  allowedRoles: ["student"],
  riskLevel: "read",
  inputSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      includeProgress: {
        type: "boolean",
        description: "是否同时聚合详细学习进度指标，默认 true",
      },
    },
  },
  async execute(input, ctx) {
    const includeProgress = input.includeProgress !== false;
    const hub = await ctx.services.studentLearningHub.getStudentHub(ctx.user, []);
    const progress = includeProgress
      ? await ctx.services.studentLearningHub.getStudentProgress(ctx.user)
      : null;

    const pendingAssignments = hub.assignments.filter(
      (a) => a.submissionStatus === "pending" || a.submissionStatus === "returned",
    );

    const mapped: AgentResultCardItem[] = pendingAssignments.map((a) => ({
      id: a.id,
      title: a.titleZh,
      subtitle: `截止 ${a.dueAt} · 状态 ${a.submissionStatus}`,
      badge: a.assignmentType,
      meta: { classId: a.classId, maxScore: a.maxScore },
    }));

    const { items, totalCount, truncated } = truncateList(mapped, ctx.maxListItems);

    return {
      cardType: "learning_hub",
      title: `${ctx.user.displayName} 的今日学习概览`,
      summary: `已加入 ${hub.enrolledClasses.length} 个班级，待完成作业 ${pendingAssignments.length} 项，课表共 ${hub.timetable.length} 节，错题本共 ${hub.mistakesSummary.total} 道。`,
      metrics: [
        { label: "已加入班级", value: hub.enrolledClasses.length },
        { label: "待完成作业", value: pendingAssignments.length, tone: pendingAssignments.length > 0 ? "warning" : "success" },
        { label: "课表节数", value: hub.timetable.length },
        { label: "错题总数", value: hub.mistakesSummary.total },
        ...(progress
          ? [
              {
                label: "平均分",
                value: progress.overview.averageScorePercent ?? "-",
              },
            ]
          : []),
      ],
      items,
      totalCount,
      truncated,
      data: {
        classes: hub.enrolledClasses,
        pendingAssignments: pendingAssignments.slice(0, ctx.maxListItems),
        timetableCount: hub.timetable.length,
        mistakesSummary: hub.mistakesSummary,
        progressOverview: progress?.overview ?? null,
      },
    };
  },
};

export const listDueMistakesTool: AgentToolDefinition<ListDueMistakesInput> = {
  name: "list_due_mistakes",
  description: "查询学生本人当前 FSRS 到期需要复习的错题列表，可按学科筛选。",
  category: "student_learning",
  allowedRoles: ["student"],
  riskLevel: "read",
  inputSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      subject: { type: "string", minLength: 1, maxLength: 60, description: "按学科关键词筛选" },
      limit: { type: "integer", minimum: 1, maximum: 50, description: "返回条数上限（默认最多 20 条）" },
    },
  },
  async execute(input, ctx) {
    const maxItems = Math.min(ctx.maxListItems, input.limit ?? ctx.maxListItems);
    const due = await ctx.services.studentLearningHub.listDueMistakes(ctx.user);

    let filtered = due.items;
    if (input.subject?.trim()) {
      const keyword = input.subject.trim().toLowerCase();
      filtered = filtered.filter((m) => m.subject.toLowerCase().includes(keyword));
    }

    const mapped: AgentResultCardItem[] = filtered.map((m) => ({
      id: m.id,
      title: `[${m.subject}] ${m.knowledgePoint || m.questionText.slice(0, 40)}`,
      subtitle: m.questionText.slice(0, 100),
      badge: m.masteryStatus,
      meta: {
        subject: m.subject,
        dueAt: m.fsrs?.dueAt ?? m.dueAt ?? null,
        reps: m.fsrs?.reps ?? 0,
      },
    }));

    const { items, totalCount, truncated } = truncateList(mapped, maxItems);

    return {
      cardType: "mistake_review",
      title: "到期错题复习清单",
      summary: `当前共有 ${totalCount} 道到期错题待复习（错题本总计 ${due.totalCount} 道）。`,
      metrics: [
        { label: "到期错题", value: totalCount, tone: totalCount > 0 ? "warning" : "success" },
        { label: "错题本总数", value: due.totalCount },
      ],
      items,
      totalCount,
      truncated,
      data: {
        dueCount: totalCount,
        totalCount: due.totalCount,
        items: filtered.slice(0, maxItems),
      },
    };
  },
};

export const scheduleMistakeReviewTool: AgentToolDefinition<ScheduleMistakeReviewInput> = {
  name: "schedule_mistake_review",
  description: "根据 FSRS 间隔重复算法提交学生本人错题的复习评分（1=重来, 2=困难, 3=良好, 4=简单），计算下次复习时间。",
  category: "student_learning",
  allowedRoles: ["student"],
  riskLevel: "write",
  inputSchema: {
    type: "object",
    additionalProperties: false,
    required: ["mistakeId", "rating"],
    properties: {
      mistakeId: { type: "string", minLength: 1, maxLength: 64, description: "错题 ID" },
      rating: {
        type: "integer",
        enum: [1, 2, 3, 4],
        description: "FSRS 复习评分：1=重来，2=困难，3=良好，4=简单",
      },
      elapsedMs: {
        type: "integer",
        minimum: 0,
        maximum: 3600000,
        description: "可选，本次复习耗时（毫秒）",
      },
    },
  },
  async execute(input, ctx) {
    const updated = await ctx.services.studentLearningHub.reviewMistake(ctx.user, input.mistakeId, {
      rating: input.rating as FsrsRating,
      elapsedMs: input.elapsedMs,
    });

    const nextDue = updated.fsrs?.dueAt ?? updated.dueAt ?? "待计算";
    const scheduledDays = updated.fsrs?.scheduledDays ?? 0;

    return {
      cardType: "mistake_review",
      title: `错题复习已记录：${updated.knowledgePoint || updated.subject}`,
      summary: `评分「${RATING_LABELS[input.rating]}」，FSRS 已安排下次复习时间为 ${nextDue}（间隔 ${scheduledDays} 天）。`,
      metrics: [
        { label: "复习评分", value: RATING_LABELS[input.rating], tone: input.rating >= 3 ? "success" : "warning" },
        { label: "间隔天数", value: scheduledDays, unit: "天" },
        { label: "掌握状态", value: updated.masteryStatus },
      ],
      items: [
        {
          id: updated.id,
          title: `[${updated.subject}] ${updated.knowledgePoint || updated.questionText.slice(0, 40)}`,
          subtitle: `下次复习：${nextDue}`,
          badge: updated.masteryStatus,
        },
      ],
      data: updated,
    };
  },
};

export const STUDENT_LEARNING_TOOLS: readonly AgentToolDefinition[] = [
  getStudentLearningHubTool as unknown as AgentToolDefinition,
  listDueMistakesTool as unknown as AgentToolDefinition,
  scheduleMistakeReviewTool as unknown as AgentToolDefinition,
];
