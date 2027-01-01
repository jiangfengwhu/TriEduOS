import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { LinkedChildSummary } from "@shared/types";
import type { ParentWeeklyReportWithChecklist } from "@/api";
import { I18nProvider, SandboxProvider } from "@/core";
import {
  formatWeeklyReportCompactPeriod,
  formatWeeklyReportFullPeriod,
  formatWeeklyReportTitle,
  ParentWeeklyReportView,
  resolveWeeklyAttendancePct,
  resolveWeeklyCompletionPct,
  resolveWeeklyMistakePct,
} from "../src/client/features/parent/ParentWeeklyReportView";

const ROOT = resolve(process.cwd());

function makeChild(): LinkedChildSummary {
  return {
    studentId: "usr_student_01",
    displayName: "张宇涵",
    displayNameEn: "Yuhan Zhang",
    className: "初中八年级（2）班",
    classNameEn: "Grade 8 Class 2",
    relationship: "father",
    attendanceRate: 67,
    averageScore: 94,
    completedAssignments: 2,
    totalAssignments: 3,
  };
}

function makeReport(
  index: number,
  overrides: Partial<ParentWeeklyReportWithChecklist> = {},
): ParentWeeklyReportWithChecklist {
  const day = String(23 - index * 7 > 0 ? 23 - index * 7 : 1).padStart(2, "0");
  const startDay = String(17 - index * 7 > 0 ? 17 - index * 7 : 1).padStart(2, "0");
  const month = index < 3 ? "12" : "11";
  return {
    id: `pwr_test_${index + 1}`,
    studentUserId: "usr_student_01",
    parentUserId: "usr_parent_01",
    locale: "zh-CN",
    weekStart: `2026-${month}-${startDay}`,
    weekEnd: `2026-${month}-${day}`,
    title: `张宇涵 本周学情周报 · 2026-${month}-${startDay} ~ 2026-${month}-${day}`,
    summary: "本周学习状态积极稳健。",
    highlights: ["数学一次函数练习获得 94 分"],
    weakPoints: ["英语短文写作待完成"],
    studyHabits: ["作业提交节奏较稳定"],
    parentTips: ["周末安排 15 分钟复盘一次函数"],
    metricsSnapshot: {
      attendanceRate: 67,
      attendanceRecordsCount: 3,
      presentCount: 2,
      lateCount: 1,
      absentCount: 0,
      excusedCount: 0,
      averageScore: 94,
      completedAssignments: 2,
      totalAssignments: 3,
      gradedAssignments: 1,
      totalMistakes: 2,
      masteredMistakes: 1,
      reviewingMistakes: 1,
      unmasteredMistakes: 0,
      subjectBreakdown: [
        {
          subjectZh: "数学",
          subjectEn: "Mathematics",
          completedAssignments: 1,
          totalAssignments: 1,
          gradedAssignments: 1,
          averageScore: 94,
          totalMistakes: 1,
          masteredMistakes: 0,
        },
        {
          subjectZh: "物理",
          subjectEn: "Physics",
          completedAssignments: 1,
          totalAssignments: 1,
          gradedAssignments: 0,
          averageScore: null,
          totalMistakes: 1,
          masteredMistakes: 0,
        },
        {
          subjectZh: "英语",
          subjectEn: "English",
          completedAssignments: 0,
          totalAssignments: 1,
          gradedAssignments: 0,
          averageScore: null,
          totalMistakes: 0,
          masteredMistakes: 0,
        },
      ],
    },
    aiProvider: null,
    aiModel: null,
    usedFallback: false,
    createdAt: `2026-${month}-${day}T08:00:00Z`,
    checklistState: [],
    ...overrides,
  };
}

describe("家长端成长周报 KPI 排版、分科聚合、诚实空态、三曲线趋势与全量历史归档", () => {
  it("1. 4 张紧凑 KPI IndexCard 不再启用 hole 装订孔，避免遮挡脚注数字", () => {
    const src = readFileSync(
      resolve(ROOT, "src/client/features/parent/ParentWeeklyReportView.tsx"),
      "utf-8",
    );
    for (const seed of ["report-kpi-1", "report-kpi-2", "report-kpi-3", "report-kpi-4"]) {
      const idx = src.indexOf(`seed="${seed}"`);
      expect(idx).toBeGreaterThan(-1);
      const tagSlice = src.slice(idx, src.indexOf(">", idx));
      expect(tagSlice).not.toMatch(/\bhole\b/);
    }
  });

  it("2. 空样本计算口径诚实返回 null，KPI 展示「—」与诚实脚注而非误导性 100%", () => {
    expect(
      resolveWeeklyAttendancePct({
        attendanceRate: 100,
        attendanceRecordsCount: 0,
        presentCount: 0,
        lateCount: 0,
        absentCount: 0,
        excusedCount: 0,
        averageScore: null,
        completedAssignments: 0,
        totalAssignments: 0,
        gradedAssignments: 0,
        totalMistakes: 0,
        masteredMistakes: 0,
        reviewingMistakes: 0,
        unmasteredMistakes: 0,
      }),
    ).toBeNull();
    expect(resolveWeeklyCompletionPct({ completedAssignments: 0, totalAssignments: 0 })).toBeNull();
    expect(resolveWeeklyMistakePct({ masteredMistakes: 0, totalMistakes: 0 })).toBeNull();

    const emptySampleReport = makeReport(0, {
      metricsSnapshot: {
        attendanceRate: 0,
        attendanceRecordsCount: 0,
        presentCount: 0,
        lateCount: 0,
        absentCount: 0,
        excusedCount: 0,
        averageScore: null,
        completedAssignments: 0,
        totalAssignments: 0,
        gradedAssignments: 0,
        totalMistakes: 0,
        masteredMistakes: 0,
        reviewingMistakes: 0,
        unmasteredMistakes: 0,
      },
    });

    const html = renderToStaticMarkup(
      createElement(I18nProvider, {
        initialLocale: "zh-CN",
        children: createElement(SandboxProvider, {
          isSandbox: false,
          onUpgradeToAuth: () => {},
          children: createElement(ParentWeeklyReportView, {
            activeChild: makeChild(),
            reports: [emptySampleReport],
          }),
        }),
      }),
    );

    expect(html).toContain("本周暂无考勤记录");
    expect(html).toContain("本周暂无布置作业");
    expect(html).toContain("本周暂无新增错题");
    expect(html).not.toContain(">100%<");
  });

  it("3. 统一同屏日期格式：规范化历史标题（12/17 - 12/23）尾缀并统一 ~ 分隔符", () => {
    expect(
      formatWeeklyReportTitle("张宇涵 本周学情周报（12/17 - 12/23）", "2026-12-17", "2026-12-23"),
    ).toBe("张宇涵 本周学情周报 · 2026-12-17 ~ 2026-12-23");
    expect(
      formatWeeklyReportTitle("张宇涵 学情周报 (2026/12/17 - 2026/12/23)", "2026-12-17", "2026-12-23"),
    ).toBe("张宇涵 学情周报 · 2026-12-17 ~ 2026-12-23");
    expect(formatWeeklyReportCompactPeriod("2026-12-17", "2026-12-23")).toBe("12-17 ~ 12-23");
    expect(formatWeeklyReportFullPeriod("2026-12-17", "2026-12-23")).toBe(
      "2026-12-17 ~ 2026-12-23",
    );

    const legacyReport = makeReport(0, {
      weekStart: "2026-12-17",
      weekEnd: "2026-12-23",
      title: "张宇涵 本周学情周报（12/17 - 12/23）",
    });
    const html = renderToStaticMarkup(
      createElement(I18nProvider, {
        initialLocale: "zh-CN",
        children: createElement(SandboxProvider, {
          isSandbox: false,
          onUpgradeToAuth: () => {},
          children: createElement(ParentWeeklyReportView, {
            activeChild: makeChild(),
            reports: [legacyReport],
          }),
        }),
      }),
    );

    expect(html).toContain("张宇涵 本周学情周报 · 2026-12-17 ~ 2026-12-23");
    expect(html).not.toContain("（12/17 - 12/23）");
  });

  it("4. 多周趋势图包含出勤率、作业完成与错题巩固率三条曲线及图例，且超过 5 期展示全部历史归档入口", () => {
    const eightReports = Array.from({ length: 8 }, (_, idx) => makeReport(idx));
    const html = renderToStaticMarkup(
      createElement(I18nProvider, {
        initialLocale: "zh-CN",
        children: createElement(SandboxProvider, {
          isSandbox: false,
          onUpgradeToAuth: () => {},
          children: createElement(ParentWeeklyReportView, {
            activeChild: makeChild(),
            reports: eightReports,
          }),
        }),
      }),
    );

    expect(html).toContain("多周出勤、作业与错题巩固趋势");
    expect(html).toContain("出勤率 (%)");
    expect(html).toContain("作业完成 (%)");
    expect(html).toContain("错题巩固率 (%)");
    expect(html).toContain('data-testid="weekly-report-all-history-trigger"');
    expect(html).toContain("全部历史（共 8 期）");
    expect(html).toContain("本周作业 2/3 份");
    expect(html).toContain("数学");
    expect(html).toContain("物理");
    expect(html).toContain("英语");

    // 5 期及以内不展示「全部历史」按钮
    const fiveReportsHtml = renderToStaticMarkup(
      createElement(I18nProvider, {
        initialLocale: "zh-CN",
        children: createElement(SandboxProvider, {
          isSandbox: false,
          onUpgradeToAuth: () => {},
          children: createElement(ParentWeeklyReportView, {
            activeChild: makeChild(),
            reports: eightReports.slice(0, 5),
          }),
        }),
      }),
    );
    expect(fiveReportsHtml).not.toContain('data-testid="weekly-report-all-history-trigger"');
  });

  it("5. 种子迁移 0006_parent_companion_hub.sql 包含完整 subjectBreakdown 与规范标题日期", () => {
    const sql = readFileSync(
      resolve(ROOT, "server/migrations/0006_parent_companion_hub.sql"),
      "utf-8",
    );
    expect(sql).toContain("张宇涵 本周学情周报 · 2026-12-17 ~ 2026-12-23");
    expect(sql).toContain('"subjectBreakdown"');
    expect(sql).toContain('"subjectZh":"数学"');
    expect(sql).toContain('"subjectZh":"物理"');
    expect(sql).toContain('"subjectZh":"英语"');
  });
});
