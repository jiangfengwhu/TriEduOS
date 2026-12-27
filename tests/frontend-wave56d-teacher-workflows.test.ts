import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { AgentWorkflowItem, SchoolClassSummary } from "../src/shared/types";
import {
  buildTeacherWorkflowSummaryText,
  DEFAULT_TEACHER_WORKFLOW_TEMPLATES,
  formatTeacherScheduleLabel,
  formatWorkflowRunStatusMeta,
  resolveTeacherWorkflowTemplates,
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
