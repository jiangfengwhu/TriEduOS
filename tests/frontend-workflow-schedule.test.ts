import { describe, expect, it, vi } from "vitest";
import type { AgentWorkflowRunStatus } from "../src/shared/types";
import {
  buildWorkflowCronExpr,
  buildWorkflowTimezoneOptions,
  canCancelWorkflowRun,
  DEFAULT_WORKFLOW_TIMEZONE,
  detectBrowserTimezone,
  formatTimezoneShortLabel,
  formatWorkflowRunStatusMeta,
  formatWorkflowScheduleLabel,
  parseWorkflowSchedule,
  resolveTeacherWorkflowScheduleRule,
  STUDENT_WORKFLOW_SCHEDULE_RULE,
  WORKFLOW_TIMEZONE_OPTIONS,
} from "../src/client/lib/workflow-schedule";
import {
  buildStudentWorkflowCronExpr,
  canCancelStudentWorkflowRun,
  formatStudentScheduleLabel,
  parseStudentWorkflowSchedule,
} from "../src/client/features/student/StudentWorkflowsSheet";
import {
  buildTeacherWorkflowCronExpr,
  formatTeacherScheduleLabel,
  parseTeacherWorkflowSchedule,
  TEACHER_WORKFLOW_TIMEZONE_OPTIONS,
} from "../src/client/features/teacher/TeacherAgentWorkflowsPanel";

const ALL_WORKFLOW_RUN_STATUSES: readonly AgentWorkflowRunStatus[] = [
  "queued",
  "running",
  "awaiting_confirmation",
  "completed",
  "failed",
  "skipped_quota",
  "skipped_concurrency",
  "cancelled",
  "timed_out",
];

describe("共享工作流调度与状态工具 (workflow-schedule)", () => {
  describe("时区常量、探测与格式化", () => {
    it("共享时区表包含教师端 8 个常用时区及 UTC，且教师端别名直接复用", () => {
      const values = WORKFLOW_TIMEZONE_OPTIONS.map((item) => item.value);
      expect(DEFAULT_WORKFLOW_TIMEZONE).toBe("Asia/Shanghai");
      expect(values).toEqual([
        "Asia/Shanghai",
        "Asia/Hong_Kong",
        "Asia/Taipei",
        "Asia/Singapore",
        "Asia/Tokyo",
        "Europe/London",
        "America/New_York",
        "America/Los_Angeles",
        "UTC",
      ]);
      expect(TEACHER_WORKFLOW_TIMEZONE_OPTIONS).toBe(WORKFLOW_TIMEZONE_OPTIONS);
    });

    it("detectBrowserTimezone 正常返回浏览器时区并在 Intl 异常时回退默认时区", () => {
      expect(detectBrowserTimezone()).toBeTruthy();

      const spy = vi.spyOn(Intl, "DateTimeFormat").mockImplementationOnce(() => {
        throw new Error("Intl unavailable");
      });
      expect(detectBrowserTimezone()).toBe(DEFAULT_WORKFLOW_TIMEZONE);
      spy.mockRestore();
    });

    it("formatTimezoneShortLabel 与 buildWorkflowTimezoneOptions 正确处理预设与自定义时区", () => {
      expect(formatTimezoneShortLabel("Asia/Tokyo")).toBe("东京时间（UTC+9）");
      expect(formatTimezoneShortLabel("UTC")).toBe("协调世界时（UTC）");
      expect(formatTimezoneShortLabel("Europe/Berlin")).toBe("Europe/Berlin");
      expect(formatTimezoneShortLabel("   ")).toBe(DEFAULT_WORKFLOW_TIMEZONE);

      expect(buildWorkflowTimezoneOptions("Asia/Shanghai")).toBe(WORKFLOW_TIMEZONE_OPTIONS);
      const extended = buildWorkflowTimezoneOptions("Europe/Berlin");
      expect(extended).toHaveLength(WORKFLOW_TIMEZONE_OPTIONS.length + 1);
      expect(extended[extended.length - 1]).toEqual({
        value: "Europe/Berlin",
        label: "Europe/Berlin",
      });
    });
  });

  describe("Cron 解析与构建（含 0-6 / 1-7 通配符、isCustomFallback 与越界安全处理）", () => {
    it("一致识别 *、0-6 与 1-7 星期通配符以及周日 0/7 归一化", () => {
      const dailyRule = resolveTeacherWorkflowScheduleRule("teacher_daily_missing_homework");
      for (const dow of ["*", "0-6", "1-7"]) {
        expect(parseWorkflowSchedule(dailyRule, `30 19 * * ${dow}`, "Asia/Shanghai")).toEqual({
          cadence: "everyday",
          time: "19:30",
          timezone: "Asia/Shanghai",
          isCustomFallback: false,
        });
        expect(
          parseWorkflowSchedule(STUDENT_WORKFLOW_SCHEDULE_RULE, `30 19 * * ${dow}`, "Asia/Tokyo"),
        ).toEqual({
          cadence: "everyday",
          time: "19:30",
          timezone: "Asia/Tokyo",
          isCustomFallback: false,
        });
      }

      expect(
        parseWorkflowSchedule(STUDENT_WORKFLOW_SCHEDULE_RULE, "0 20 * * 7", "UTC"),
      ).toEqual({
        cadence: "0",
        time: "20:00",
        timezone: "UTC",
        isCustomFallback: false,
      });
    });

    it("非预设复杂 Cron 与越界时分均标记 isCustomFallback 并回退默认值", () => {
      const dailyRule = resolveTeacherWorkflowScheduleRule("teacher_daily_missing_homework");

      for (const expr of [
        "*/10 * * * *",
        "0 17 1 * *",
        "0 17 * 1 *",
        "0 25 * * *",
        "60 19 * * *",
        "0 17 * *",
        "0 17 * * 1,3,5",
      ]) {
        const parsed = parseWorkflowSchedule(dailyRule, expr, "Asia/Shanghai");
        expect(parsed).toEqual({
          cadence: "weekdays",
          time: "17:00",
          timezone: "Asia/Shanghai",
          isCustomFallback: true,
        });
      }

      const studentFallback = parseWorkflowSchedule(
        STUDENT_WORKFLOW_SCHEDULE_RULE,
        "0 24 * * *",
        "",
      );
      expect(studentFallback).toEqual({
        cadence: "0",
        time: "19:00",
        timezone: DEFAULT_WORKFLOW_TIMEZONE,
        isCustomFallback: true,
      });
    });

    it("buildWorkflowCronExpr 支持单双位小时并在越界或非法输入时安全回退默认时刻", () => {
      const dailyRule = resolveTeacherWorkflowScheduleRule("teacher_daily_missing_homework");
      const weeklyRule = resolveTeacherWorkflowScheduleRule("teacher_weekly_weakness_brief");

      expect(buildWorkflowCronExpr(dailyRule, "everyday", "9:05")).toBe("5 9 * * *");
      expect(buildWorkflowCronExpr(dailyRule, "weekdays", "09:05")).toBe("5 9 * * 1-5");
      expect(buildWorkflowCronExpr(dailyRule, "weekdays", "25:75")).toBe("0 17 * * 1-5");
      expect(buildWorkflowCronExpr(weeklyRule, "bad", "not-a-time")).toBe("0 18 * * 5");

      // 学生端兼容导出同样支持单数字小时与越界回退至 19:00
      expect(buildStudentWorkflowCronExpr("everyday", "8:30")).toBe("30 8 * * *");
      expect(buildStudentWorkflowCronExpr("weekdays", "29:99")).toBe("0 19 * * 1-5");
      expect(buildStudentWorkflowCronExpr("invalid", "19:30")).toBe("30 19 * * 0");
    });
  });

  describe("自然语言调度文案格式化（绝不泄露裸 Cron）", () => {
    it("教师端与学生端一致识别 0-6/1-7、校验时分范围并按角色输出自定义节奏兜底", () => {
      expect(
        formatWorkflowScheduleLabel({
          role: "teacher",
          rule: resolveTeacherWorkflowScheduleRule("teacher_daily_missing_homework"),
          cronExpr: "30 19 * * 0-6",
          timezone: "Asia/Shanghai",
        }),
      ).toBe("每天 19:30");

      expect(formatStudentScheduleLabel("30 19 * * 0-6", "Asia/Shanghai")).toBe("每天 19:30");
      expect(formatStudentScheduleLabel("30 19 * * 1-7", "America/New_York")).toBe(
        "每天 19:30（美东时间（纽约））",
      );
      expect(formatStudentScheduleLabel("0 19 * * 0", "UTC")).toBe(
        "每周日 19:00（协调世界时（UTC））",
      );

      // 越界小时/分钟不得渲染成 25:99，必须安全回退
      const studentOutOfRange = formatStudentScheduleLabel("99 25 * * *", "Asia/Shanghai");
      expect(studentOutOfRange).toBe("按自定义学习节奏执行");
      expect(studentOutOfRange).not.toContain("*");
      expect(studentOutOfRange).not.toContain("25");

      const teacherOutOfRange = formatTeacherScheduleLabel("custom_prompt", "", {
        cronExpr: "61 24 * * *",
        timezone: "Asia/Tokyo",
      });
      expect(teacherOutOfRange).toBe("按自定义教学节奏自动执行（东京时间（UTC+9））");
      expect(teacherOutOfRange).not.toContain("*");
    });

    it("学生端与教师端兼容导出保持跨角色一致行为", () => {
      expect(parseStudentWorkflowSchedule("30 19 * * 1-7", "Asia/Shanghai")).toEqual({
        cadence: "everyday",
        time: "19:30",
        timezone: "Asia/Shanghai",
      });
      expect(parseTeacherWorkflowSchedule("custom_prompt", "30 19 * * 1-7", "Asia/Shanghai")).toEqual(
        {
          cadence: "everyday",
          time: "19:30",
          timezone: "Asia/Shanghai",
          isCustomFallback: false,
        },
      );
      expect(buildTeacherWorkflowCronExpr("custom_prompt", "everyday", "8:05")).toBe("5 8 * * *");
      expect(buildStudentWorkflowCronExpr("everyday", "8:05")).toBe("5 8 * * *");
    });
  });

  describe("运行状态映射（覆盖全部 9 种 AgentWorkflowRunStatus）与取消判定", () => {
    it("canCancelWorkflowRun 与 canCancelStudentWorkflowRun 仅对 queued/running 返回 true", () => {
      for (const status of ALL_WORKFLOW_RUN_STATUSES) {
        const expected = status === "queued" || status === "running";
        expect(canCancelWorkflowRun(status)).toBe(expected);
        expect(canCancelStudentWorkflowRun(status)).toBe(expected);
      }
      expect(canCancelWorkflowRun(null)).toBe(false);
      expect(canCancelWorkflowRun(undefined)).toBe(false);
    });

    it("教师端与学生端语气均完整覆盖全部 9 种运行状态，不再误落入尚未运行兜底", () => {
      for (const status of ALL_WORKFLOW_RUN_STATUSES) {
        const teacherMeta = formatWorkflowRunStatusMeta(status, { tone: "teacher" });
        const studentMeta = formatWorkflowRunStatusMeta(status, { tone: "student" });

        expect(teacherMeta.label).toBeTruthy();
        expect(teacherMeta.label).not.toBe("尚未运行");
        expect(studentMeta.label).toBeTruthy();
        expect(studentMeta.label).not.toBe("尚未运行");
      }

      // 显式验证此前学生端缺失的 2 种状态映射
      expect(
        formatWorkflowRunStatusMeta("skipped_concurrency", { tone: "student" }),
      ).toEqual({
        label: "已跳过（已有任务进行中）",
        variant: "outline",
      });
      expect(
        formatWorkflowRunStatusMeta("awaiting_confirmation", { tone: "student" }),
      ).toEqual({
        label: "待确认",
        variant: "secondary",
      });

      // 默认空值兜底
      expect(formatWorkflowRunStatusMeta(null)).toEqual({
        label: "尚未运行",
        variant: "outline",
      });
      expect(formatWorkflowRunStatusMeta(undefined, { tone: "student" })).toEqual({
        label: "尚未运行",
        variant: "outline",
      });
    });
  });
});
