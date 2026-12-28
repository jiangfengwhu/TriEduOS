import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type {
  AgentWorkflowItem,
  AgentWorkflowRunItem,
  SchoolClassSummary,
} from "../src/shared/types";
import {
  buildTeacherWorkflowCronExpr,
  buildTeacherWorkflowSummaryText,
  canRetryWorkflowRun,
  DEFAULT_TEACHER_WORKFLOW_TEMPLATES,
  formatTeacherScheduleLabel,
  formatWorkflowRunStatusMeta,
  parseTeacherWorkflowSchedule,
  resolveTeacherWorkflowTemplates,
  resolveWorkflowFocusAction,
  TeacherAgentWorkflowsPanel,
} from "../src/client/features/teacher/TeacherAgentWorkflowsPanel";
import { resolveTeacherPrefillRoute } from "../src/client/features/workspaces/TeacherWorkbench";

const MOCK_CLASSES: SchoolClassSummary[] = [
  {
    id: "cls_mid_8a",
    className: "初二（1）班",
    classNameEn: "Grade 8 Class 1",
    stage: "middle",
    gradeLevel: 8,
    academicYear: "2026-2027",
    subject: "数学",
    studentCount: 38,
  },
];

const MOCK_WORKFLOWS: AgentWorkflowItem[] = [
  {
    id: "wf_secret_internal_001",
    schoolId: "sch_001",
    userId: "usr_teacher_01",
    role: "teacher",
    studentId: null,
    classId: "cls_mid_8a",
    name: "每日作业催交汇总",
    templateType: "teacher_daily_missing_homework",
    cronExpr: "0 17 * * 1-5",
    timezone: "Asia/Shanghai",
    customPrompt: "",
    enabled: true,
    nextRunAt: "2026-12-28T09:00:00Z",
    lastRunAt: "2026-12-27T09:00:00Z",
    lastRunStatus: "awaiting_confirmation",
    lastRunId: "agrun_secret_999",
    lastSessionId: "agsess_secret_888",
    lastErrorMessage: null,
    createdAt: "2026-12-20T09:00:00Z",
    updatedAt: "2026-12-27T09:00:00Z",
  },
];

describe("Wave 56D: Looseleaf 教师端定时工作流面板与跨页预填路由", () => {
  it("resolveTeacherWorkflowTemplates 仅保留教师模板并在为空时兜底预设模板", () => {
    const fallback = resolveTeacherWorkflowTemplates([]);
    expect(fallback).toHaveLength(2);
    expect(fallback.map((t) => t.templateType)).toEqual([
      "teacher_daily_missing_homework",
      "teacher_weekly_weakness_brief",
    ]);

    const filtered = resolveTeacherWorkflowTemplates([
      ...DEFAULT_TEACHER_WORKFLOW_TEMPLATES,
      {
        ...DEFAULT_TEACHER_WORKFLOW_TEMPLATES[0],
        templateType: "parent_weekly_growth_brief",
        allowedRoles: ["parent"],
      },
    ]);
    expect(filtered).toHaveLength(2);
  });

  it("formatTeacherScheduleLabel 与摘要文案绝不暴露裸 Cron 表达式与内部数据库 ID", () => {
    expect(formatTeacherScheduleLabel("teacher_daily_missing_homework", "0 17 * * 1-5")).toBe(
      "每个工作日 17:00",
    );
    expect(formatTeacherScheduleLabel("teacher_weekly_weakness_brief", "0 18 * * 5")).toBe(
      "每周五 18:00",
    );

    const summary = buildTeacherWorkflowSummaryText(MOCK_WORKFLOWS[0], "初二（1）班");
    expect(summary).toContain("初二（1）班");
    expect(summary).toContain("待确认草案");
    expect(summary).not.toContain("wf_secret_internal_001");
    expect(summary).not.toContain("agrun_secret_999");
    expect(summary).not.toContain("agsess_secret_888");
    expect(summary).not.toContain("0 17 * * 1-5");

    expect(formatWorkflowRunStatusMeta("awaiting_confirmation").label).toBe("待人工确认");
    expect(formatWorkflowRunStatusMeta("completed").label).toBe("已完成");
    expect(formatWorkflowRunStatusMeta("skipped_quota").label).toBe("已跳过（配额保护）");
  });

  it("TeacherAgentWorkflowsPanel SSR 渲染展示教师模板卡片、启停与立即运行入口，不泄露 Cron 与内部 ID", () => {
    const html = renderToStaticMarkup(
      React.createElement(TeacherAgentWorkflowsPanel, {
        classes: MOCK_CLASSES,
        selectedClassId: "cls_mid_8a",
        initialWorkflows: MOCK_WORKFLOWS,
        initialTemplates: DEFAULT_TEACHER_WORKFLOW_TEMPLATES,
      }),
    );

    expect(html).toContain("每日作业催交汇总");
    expect(html).toContain("每周班级薄弱点预警简报");
    expect(html).toContain("每个工作日 17:00");
    expect(html).toContain("每周五 18:00");
    expect(html).toContain("立即运行一次");
    expect(html).toContain("待人工确认");

    // 严禁暴露裸 Cron 表达式或内部数据库 ID
    expect(html).not.toContain("0 17 * * 1-5");
    expect(html).not.toContain("0 18 * * 5");
    expect(html).not.toContain("wf_secret_internal_001");
    expect(html).not.toContain("agrun_secret_999");
    expect(html).not.toContain("agsess_secret_888");
  });

  it("parseTeacherWorkflowSchedule、buildTeacherWorkflowCronExpr 与 formatTeacherScheduleLabel 准确支持自定义周期、时刻与时区并安全兜底非预设 Cron", () => {
    expect(
      parseTeacherWorkflowSchedule("teacher_daily_missing_homework", "30 19 * * *", "Asia/Tokyo"),
    ).toEqual({
      cadence: "everyday",
      time: "19:30",
      timezone: "Asia/Tokyo",
      isCustomFallback: false,
    });

    expect(
      parseTeacherWorkflowSchedule("teacher_weekly_weakness_brief", "0 20 * * 7", ""),
    ).toEqual({
      cadence: "0",
      time: "20:00",
      timezone: "Asia/Shanghai",
      isCustomFallback: false,
    });

    const fallbackParsed = parseTeacherWorkflowSchedule(
      "teacher_daily_missing_homework",
      "*/10 * * * *",
      "Asia/Shanghai",
    );
    expect(fallbackParsed.isCustomFallback).toBe(true);

    expect(buildTeacherWorkflowCronExpr("teacher_daily_missing_homework", "everyday", "19:30")).toBe(
      "30 19 * * *",
    );
    expect(buildTeacherWorkflowCronExpr("teacher_daily_missing_homework", "weekdays", "16:30")).toBe(
      "30 16 * * 1-5",
    );
    expect(buildTeacherWorkflowCronExpr("teacher_weekly_weakness_brief", "0", "20:00")).toBe(
      "0 20 * * 0",
    );

    expect(
      formatTeacherScheduleLabel("teacher_daily_missing_homework", "每个工作日 17:00", {
        cronExpr: "30 19 * * *",
        timezone: "Asia/Shanghai",
      }),
    ).toBe("每天 19:30");

    expect(
      formatTeacherScheduleLabel("teacher_weekly_weakness_brief", "每周五 18:00", {
        cronExpr: "0 20 * * 0",
        timezone: "Asia/Tokyo",
      }),
    ).toBe("每周日 20:00（东京时间（UTC+9））");

    const complexFallbackLabel = formatTeacherScheduleLabel(
      "teacher_daily_missing_homework",
      "每个工作日 17:00",
      {
        cronExpr: "*/10 * * * *",
        timezone: "Asia/Shanghai",
      },
    );
    expect(complexFallbackLabel).toBe("按自定义教学节奏自动执行");
    expect(complexFallbackLabel).not.toContain("*");
  });

  it("resolveWorkflowFocusAction 与 canRetryWorkflowRun 准确覆盖直达跳转、缺失 ID 与失败重试边界", () => {
    expect(
      resolveWorkflowFocusAction("awaiting_confirmation", "agsess_01", "agrun_01"),
    ).toEqual({
      kind: "approve",
      label: "前往审批",
      sessionId: "agsess_01",
      runId: "agrun_01",
    });

    expect(resolveWorkflowFocusAction("completed", "agsess_02", null)).toEqual({
      kind: "view_result",
      label: "查看结果",
      sessionId: "agsess_02",
      runId: undefined,
    });

    // 缺失 sessionId 且缺失 runId 时绝不渲染直达按钮
    expect(resolveWorkflowFocusAction("completed", null, null)).toBeNull();
    expect(resolveWorkflowFocusAction("awaiting_confirmation", "", "   ")).toBeNull();
    expect(resolveWorkflowFocusAction("queued", "agsess_03", "agrun_03")).toBeNull();
    expect(resolveWorkflowFocusAction("failed", "agsess_04", "agrun_04")).toBeNull();

    expect(canRetryWorkflowRun("failed")).toBe(true);
    expect(canRetryWorkflowRun("timed_out")).toBe(true);
    expect(canRetryWorkflowRun("completed")).toBe(false);
    expect(canRetryWorkflowRun("awaiting_confirmation")).toBe(false);
    expect(canRetryWorkflowRun("queued")).toBe(false);
  });

  it("TeacherAgentWorkflowsPanel SSR 渲染自定义调度、摘要与执行历史直达/重试按钮，且绝不泄露裸 Cron 与内部 ID", () => {
    const customWorkflows: AgentWorkflowItem[] = [
      {
        ...MOCK_WORKFLOWS[0],
        id: "wf_secret_daily_custom",
        cronExpr: "30 19 * * *",
        timezone: "Asia/Tokyo",
        lastRunStatus: "awaiting_confirmation",
        lastRunId: "agrun_secret_daily_01",
        lastSessionId: "agsess_secret_daily_01",
      },
      {
        ...MOCK_WORKFLOWS[0],
        id: "wf_secret_weekly_custom",
        templateType: "teacher_weekly_weakness_brief",
        name: "每周班级薄弱点预警简报",
        cronExpr: "0 20 * * 0",
        timezone: "Asia/Shanghai",
        lastRunStatus: "completed",
        lastRunId: "agrun_secret_weekly_02",
        lastSessionId: "agsess_secret_weekly_02",
      },
    ];

    const mockRuns: Record<string, AgentWorkflowRunItem[]> = {
      wf_secret_daily_custom: [
        {
          id: "wfrun_secret_001",
          workflowId: "wf_secret_daily_custom",
          schoolId: "sch_001",
          userId: "usr_teacher_01",
          scheduledFor: "2026-12-27T10:30:00Z",
          triggerType: "scheduled",
          status: "awaiting_confirmation",
          sessionId: "agsess_secret_run_01",
          runId: "agrun_secret_run_01",
          errorCode: null,
          errorMessage: null,
          createdAt: "2026-12-27T10:30:00Z",
          updatedAt: "2026-12-27T10:31:00Z",
        },
        {
          id: "wfrun_secret_002",
          workflowId: "wf_secret_daily_custom",
          schoolId: "sch_001",
          userId: "usr_teacher_01",
          scheduledFor: "2026-12-26T10:30:00Z",
          triggerType: "manual",
          status: "completed",
          sessionId: "agsess_secret_run_02",
          runId: "agrun_secret_run_02",
          errorCode: null,
          errorMessage: null,
          createdAt: "2026-12-26T10:30:00Z",
          updatedAt: "2026-12-26T10:31:00Z",
        },
        {
          id: "wfrun_secret_003",
          workflowId: "wf_secret_daily_custom",
          schoolId: "sch_001",
          userId: "usr_teacher_01",
          scheduledFor: "2026-12-25T10:30:00Z",
          triggerType: "scheduled",
          status: "failed",
          sessionId: null,
          runId: null,
          errorCode: "LLM_UPSTREAM_TIMEOUT",
          errorMessage: "模型响应超时，请稍后重试",
          createdAt: "2026-12-25T10:30:00Z",
          updatedAt: "2026-12-25T10:31:00Z",
        },
        {
          id: "wfrun_secret_004",
          workflowId: "wf_secret_daily_custom",
          schoolId: "sch_001",
          userId: "usr_teacher_01",
          scheduledFor: "2026-12-24T10:30:00Z",
          triggerType: "scheduled",
          status: "timed_out",
          sessionId: null,
          runId: null,
          errorCode: "RUN_TIMEOUT",
          errorMessage: "执行超时",
          createdAt: "2026-12-24T10:30:00Z",
          updatedAt: "2026-12-24T10:31:00Z",
        },
        {
          id: "wfrun_secret_005",
          workflowId: "wf_secret_daily_custom",
          schoolId: "sch_001",
          userId: "usr_teacher_01",
          scheduledFor: "2026-12-23T10:30:00Z",
          triggerType: "scheduled",
          status: "queued",
          sessionId: null,
          runId: null,
          errorCode: null,
          errorMessage: null,
          createdAt: "2026-12-23T10:30:00Z",
          updatedAt: "2026-12-23T10:30:00Z",
        },
      ],
    };

    const html = renderToStaticMarkup(
      React.createElement(TeacherAgentWorkflowsPanel, {
        classes: MOCK_CLASSES,
        selectedClassId: "cls_mid_8a",
        initialWorkflows: customWorkflows,
        initialTemplates: DEFAULT_TEACHER_WORKFLOW_TEMPLATES,
        initialRunsByWorkflowId: mockRuns,
        initialExpandedTemplateType: "teacher_daily_missing_homework",
      }),
    );

    // 自然语言调度展示与自定义选择器
    expect(html).toContain("每天 19:30（东京时间（UTC+9））");
    expect(html).toContain("每周日 20:00");
    expect(html).toContain("调度设置");

    // 摘要区与执行历史直达按钮
    expect(html).toContain("teacher-workflow-summary-focus-teacher_daily_missing_homework");
    expect(html).toContain("teacher-workflow-summary-focus-teacher_weekly_weakness_brief");
    expect(html).toContain("前往审批");
    expect(html).toContain("查看结果");

    // 历史记录：0=待审批(有直达), 1=已完成(有直达), 2=失败(有重试无直达), 3=超时(有重试无直达), 4=排队中(无直达无重试)
    expect(html).toContain("teacher-workflow-run-focus-teacher_daily_missing_homework-0");
    expect(html).toContain("teacher-workflow-run-focus-teacher_daily_missing_homework-1");
    expect(html).toContain("teacher-workflow-run-retry-teacher_daily_missing_homework-2");
    expect(html).toContain("teacher-workflow-run-retry-teacher_daily_missing_homework-3");
    expect(html).not.toContain("teacher-workflow-run-focus-teacher_daily_missing_homework-2");
    expect(html).not.toContain("teacher-workflow-run-focus-teacher_daily_missing_homework-4");
    expect(html).not.toContain("teacher-workflow-run-retry-teacher_daily_missing_homework-4");

    // 严禁泄露任何裸 Cron 或内部 ID
    expect(html).not.toContain("30 19 * * *");
    expect(html).not.toContain("0 20 * * 0");
    expect(html).not.toContain("wf_secret_daily_custom");
    expect(html).not.toContain("wf_secret_weekly_custom");
    expect(html).not.toContain("wfrun_secret_001");
    expect(html).not.toContain("wfrun_secret_002");
    expect(html).not.toContain("agrun_secret_daily_01");
    expect(html).not.toContain("agsess_secret_daily_01");
    expect(html).not.toContain("agrun_secret_weekly_02");
    expect(html).not.toContain("agsess_secret_weekly_02");
    expect(html).not.toContain("agsess_secret_run_01");
    expect(html).not.toContain("agrun_secret_run_01");
    expect(html).not.toContain("agsess_secret_run_02");
    expect(html).not.toContain("agrun_secret_run_02");
  });

  it("resolveTeacherPrefillRoute 准确映射 gradebook_weights、question_bank_collect 与 comment_template", () => {
    expect(
      resolveTeacherPrefillRoute({
        tab: "gradebook",
        formKey: "gradebook_weights",
        draftParams: { classId: "cls_mid_8a" },
      }),
    ).toEqual({
      tab: "gradebook",
      classId: "cls_mid_8a",
      gradebookAction: "open-weights",
      formKey: "gradebook_weights",
    });

    expect(
      resolveTeacherPrefillRoute({
        tab: "grading",
        formKey: "question_bank_collect",
        draftParams: { classId: "cls_mid_8a", assignmentId: "asg_01" },
      }),
    ).toEqual({
      tab: "assignments",
      classId: "cls_mid_8a",
      assignmentId: "asg_01",
      formKey: "question_bank_collect",
    });

    expect(
      resolveTeacherPrefillRoute({
        tab: "grading",
        formKey: "comment_template",
        classId: "cls_mid_8a",
      }),
    ).toEqual({
      tab: "assignments",
      classId: "cls_mid_8a",
      assignmentId: undefined,
      formKey: "comment_template",
    });

    expect(
      resolveTeacherPrefillRoute({
        tab: "classes",
        formKey: "leave_review",
      }),
    ).toEqual({
      tab: "timetable",
      classId: undefined,
      timetableAction: "view-leaves",
      formKey: "leave_review",
    });

    expect(
      resolveTeacherPrefillRoute({
        tab: "admin",
        formKey: "announcement",
      }),
    ).toEqual({
      tab: "messages",
      classId: undefined,
      formKey: "announcement",
    });
  });
});
