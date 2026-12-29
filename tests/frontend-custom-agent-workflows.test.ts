import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { AgentWorkflowItem, SchoolClassSummary } from "../src/shared/types";
import { deleteAgentWorkflowApi } from "../src/client/api";
import {
  buildTeacherWorkflowCronExpr,
  canCancelWorkflowRun,
  DEFAULT_TEACHER_WORKFLOW_TEMPLATES,
  formatTeacherScheduleLabel,
  parseTeacherWorkflowSchedule,
  TeacherAgentWorkflowsPanel,
} from "../src/client/features/teacher/TeacherAgentWorkflowsPanel";
import {
  buildStudentWorkflowCronExpr,
  canCancelStudentWorkflowRun,
  DEFAULT_STUDENT_WORKFLOW_TEMPLATE,
  formatStudentScheduleLabel,
  parseStudentWorkflowSchedule,
  StudentWorkflowsContent,
} from "../src/client/features/student/StudentWorkflowsSheet";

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

describe("自定义定时工作流、删除中止控制与学生端只读伴学计划", () => {
  it("deleteAgentWorkflowApi 正确导出且为函数", () => {
    expect(typeof deleteAgentWorkflowApi).toBe("function");
  });

  it("canCancelWorkflowRun 与 custom_prompt 调度解析符合预期", () => {
    expect(canCancelWorkflowRun("running")).toBe(true);
    expect(canCancelWorkflowRun("queued")).toBe(true);
    expect(canCancelWorkflowRun("completed")).toBe(false);
    expect(canCancelWorkflowRun("cancelled")).toBe(false);
    expect(canCancelWorkflowRun("awaiting_confirmation")).toBe(false);

    expect(parseTeacherWorkflowSchedule("custom_prompt", "30 18 * * 1-5", "Asia/Shanghai")).toEqual(
      {
        cadence: "weekdays",
        time: "18:30",
        timezone: "Asia/Shanghai",
        isCustomFallback: false,
      },
    );
    expect(buildTeacherWorkflowCronExpr("custom_prompt", "3", "20:15")).toBe("15 20 * * 3");
    expect(
      formatTeacherScheduleLabel("custom_prompt", "", {
        cronExpr: "15 20 * * 3",
        timezone: "Asia/Shanghai",
      }),
    ).toBe("每周三 20:15");
  });

  it("TeacherAgentWorkflowsPanel 渲染自定义计划、补充要求、删除与中止运行按钮，且不泄露裸 Cron 与内部 ID", () => {
    const workflows: AgentWorkflowItem[] = [
      {
        id: "wf_secret_teacher_running",
        schoolId: "sch_001",
        userId: "usr_teacher_01",
        role: "teacher",
        studentId: null,
        classId: "cls_mid_8a",
        name: "每日作业催交汇总",
        templateType: "teacher_daily_missing_homework",
        cronExpr: "0 17 * * 1-5",
        timezone: "Asia/Shanghai",
        customPrompt: "重点关注几何证明题未交同学",
        enabled: true,
        nextRunAt: "2026-12-28T09:00:00Z",
        lastRunAt: "2026-12-27T09:00:00Z",
        lastRunStatus: "running",
        lastRunId: "agrun_secret_running_01",
        lastSessionId: "agsess_secret_running_01",
        lastErrorMessage: null,
        createdAt: "2026-12-20T09:00:00Z",
        updatedAt: "2026-12-27T09:00:00Z",
      },
      {
        id: "wf_secret_teacher_custom",
        schoolId: "sch_001",
        userId: "usr_teacher_01",
        role: "teacher",
        studentId: null,
        classId: "cls_mid_8a",
        name: "每周三几何易错题巡检",
        templateType: "custom_prompt",
        cronExpr: "30 19 * * 3",
        timezone: "Asia/Shanghai",
        customPrompt: "统计本班全等三角形错题率最高的前三道题并草拟讲解提纲",
        enabled: true,
        nextRunAt: "2026-12-30T11:30:00Z",
        lastRunAt: "2026-12-23T11:30:00Z",
        lastRunStatus: "completed",
        lastRunId: "agrun_secret_custom_02",
        lastSessionId: "agsess_secret_custom_02",
        lastErrorMessage: null,
        createdAt: "2026-12-20T09:00:00Z",
        updatedAt: "2026-12-23T11:30:00Z",
      },
    ];

    const html = renderToStaticMarkup(
      React.createElement(TeacherAgentWorkflowsPanel, {
        classes: MOCK_CLASSES,
        selectedClassId: "cls_mid_8a",
        initialWorkflows: workflows,
        initialTemplates: DEFAULT_TEACHER_WORKFLOW_TEMPLATES,
      }),
    );

    expect(html).toContain("新建自定义计划");
    expect(html).toContain("我的自定义定时计划");
    expect(html).toContain("每周三几何易错题巡检");
    expect(html).toContain("统计本班全等三角形错题率最高的前三道题并草拟讲解提纲");
    expect(html).toContain("每周三 19:30");
    expect(html).toContain("编辑补充要求");
    expect(html).toContain("中止运行");
    expect(html).toContain("删除计划");

    expect(html).not.toContain("30 19 * * 3");
    expect(html).not.toContain("0 17 * * 1-5");
    expect(html).not.toContain("wf_secret_teacher_running");
    expect(html).not.toContain("wf_secret_teacher_custom");
    expect(html).not.toContain("agrun_secret_running_01");
    expect(html).not.toContain("agsess_secret_custom_02");
  });

  it("StudentWorkflowsContent 调度辅助函数、只读提醒渲染与测验锁定态符合预期", () => {
    expect(canCancelStudentWorkflowRun("running")).toBe(true);
    expect(canCancelStudentWorkflowRun("queued")).toBe(true);
    expect(canCancelStudentWorkflowRun("completed")).toBe(false);

    expect(parseStudentWorkflowSchedule("30 19 * * *", "Asia/Shanghai")).toEqual({
      cadence: "everyday",
      time: "19:30",
      timezone: "Asia/Shanghai",
    });
    expect(buildStudentWorkflowCronExpr("everyday", "19:30")).toBe("30 19 * * *");
    expect(formatStudentScheduleLabel("30 19 * * *", "Asia/Shanghai")).toBe("每天 19:30");

    const studentWorkflows: AgentWorkflowItem[] = [
      {
        id: "wf_secret_student_preset",
        schoolId: "sch_001",
        userId: "usr_student_01",
        role: "student",
        studentId: "usr_student_01",
        classId: null,
        name: "每周个人错题与作业复盘",
        templateType: "student_weekly_review_brief",
        cronExpr: "0 19 * * 0",
        timezone: "Asia/Shanghai",
        customPrompt: "优先整理数学到期错题",
        enabled: true,
        nextRunAt: "2026-12-27T11:00:00Z",
        lastRunAt: "2026-12-20T11:00:00Z",
        lastRunStatus: "running",
        lastRunId: "agrun_secret_stu_01",
        lastSessionId: "agsess_secret_stu_01",
        lastErrorMessage: null,
        createdAt: "2026-12-10T09:00:00Z",
        updatedAt: "2026-12-20T11:00:00Z",
      },
      {
        id: "wf_secret_student_custom",
        schoolId: "sch_001",
        userId: "usr_student_01",
        role: "student",
        studentId: "usr_student_01",
        classId: null,
        name: "每晚睡前错题速览",
        templateType: "custom_prompt",
        cronExpr: "30 19 * * *",
        timezone: "Asia/Shanghai",
        customPrompt: "挑出今天到期的 3 道数学错题并给 15 分钟复习顺序",
        enabled: true,
        nextRunAt: "2026-12-28T11:30:00Z",
        lastRunAt: "2026-12-27T11:30:00Z",
        lastRunStatus: "completed",
        lastRunId: "agrun_secret_stu_02",
        lastSessionId: "agsess_secret_stu_02",
        lastErrorMessage: null,
        createdAt: "2026-12-15T09:00:00Z",
        updatedAt: "2026-12-27T11:30:00Z",
      },
    ];

    const html = renderToStaticMarkup(
      React.createElement(StudentWorkflowsContent, {
        isExamLocked: false,
        initialWorkflows: studentWorkflows,
        initialTemplates: [DEFAULT_STUDENT_WORKFLOW_TEMPLATE],
      }),
    );

    expect(html).toContain("仅基于本人学习数据生成只读复习提醒");
    expect(html).toContain("已启用 2 / 3");
    expect(html).toContain('data-testid="student-rhythm-cards"');
    expect(html).toContain("每晚 19:30");
    expect(html).toContain("工作日 19:30");
    expect(html).toContain("每周日 19:00");
    expect(html).not.toContain("新建学习提醒");
    expect(html).toContain("每周个人错题与作业复盘");
    expect(html).toContain("每晚睡前错题速览");
    expect(html).toContain("每天 19:30");
    expect(html).toContain("中止运行");
    expect(html).toContain("删除");

    // 严禁泄露裸 Cron 或内部 ID
    expect(html).not.toContain("30 19 * * *");
    expect(html).not.toContain("0 19 * * 0");
    expect(html).not.toContain("wf_secret_student_preset");
    expect(html).not.toContain("wf_secret_student_custom");
    expect(html).not.toContain("agrun_secret_stu_01");
    expect(html).not.toContain("agsess_secret_stu_02");

    // 测验锁定态
    const lockedHtml = renderToStaticMarkup(
      React.createElement(StudentWorkflowsContent, {
        isExamLocked: true,
        initialWorkflows: studentWorkflows,
        initialTemplates: [DEFAULT_STUDENT_WORKFLOW_TEMPLATE],
      }),
    );
    expect(lockedHtml).toContain("限时测验进行中");
    expect(lockedHtml).toContain('data-testid="student-workflow-exam-lock-notice"');
  });
});
