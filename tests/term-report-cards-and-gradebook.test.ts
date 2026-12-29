import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { TermReportCardRecord } from "@shared/types";
import { formatGradebookCellCsvValue } from "../src/client/features/teacher/TeacherGradebookView";
import { summarizeTermReportCards } from "../src/client/features/teacher/TermReportCardDrawer";
import {
  formatReportCardCategoryLabel,
  formatReportCardPeriod,
} from "../src/client/features/shared/TermReportCardPrintPortal";

const ROOT = resolve(process.cwd());

describe("学期评语报告单与成绩册退回/迟交状态回归测试", () => {
  it("formatGradebookCellCsvValue 准确输出退回待订正、订正次数、迟交扣分与免考标记", () => {
    expect(formatGradebookCellCsvValue(undefined)).toBe("");
    expect(formatGradebookCellCsvValue({ status: "not_assigned", score: null })).toBe("");
    expect(formatGradebookCellCsvValue({ status: "excused", score: null })).toBe("EX");
    expect(
      formatGradebookCellCsvValue({
        status: "returned",
        score: null,
        revisionCount: 2,
      }),
    ).toBe("待订正 第2次");
    expect(
      formatGradebookCellCsvValue({
        status: "returned",
        score: null,
        isLate: true,
        latePenaltyApplied: 5,
        revisionCount: 1,
      }),
    ).toBe("待订正 第1次 (迟交 -5)");
    expect(
      formatGradebookCellCsvValue({
        status: "graded",
        score: 88,
        isLate: true,
        latePenaltyApplied: 4,
      }),
    ).toBe("88 (迟交 -4)");
    expect(
      formatGradebookCellCsvValue({
        status: "graded",
        score: 95,
        isLate: false,
      }),
    ).toBe("95");
  });

  it("summarizeTermReportCards 正确统计草稿、已签发、已撤回与家长已阅回执数", () => {
    const base: Omit<TermReportCardRecord, "id" | "studentId" | "status"> = {
      schoolId: "sch_1",
      classId: "cls_1",
      className: "八年级1班",
      classNameEn: "Grade 8 Class 1",
      subject: "数学",
      schoolName: "三元示范学校",
      studentName: "学生",
      studentNameEn: "Student",
      termName: "2026年秋季学期 · 期末评语",
      termType: "final",
      teacherCommentZh: "",
      teacherCommentEn: "",
      strengthsZh: "",
      growthSuggestionsZh: "",
      createdByUserId: "usr_t1",
      createdAt: "2026-12-28T08:00:00Z",
      updatedAt: "2026-12-28T08:00:00Z",
      snapshot: {
        studentName: "学生",
        studentNameEn: "Student",
        className: "八年级1班",
        classNameEn: "Grade 8 Class 1",
        subject: "数学",
        schoolName: "三元示范学校",
        weightedAverageScore: 90,
        equalAverageScore: 89,
        averagePercent: 90,
        masteryLevel: "excellent",
        categoryAverages: { homework: 92 },
        completionRate: 100,
        totalAssignments: 5,
        submittedCount: 5,
        gradedCount: 5,
        excusedCount: 0,
        returnedCount: 0,
        attendanceSummary: { present: 20, late: 0, absent: 0, excused: 0, total: 20, rate: 100 },
        behaviorSummary: { positiveCount: 4, needsSupportCount: 0, totalPoints: 8 },
        weakKnowledgePoints: [],
        recentScores: [],
        generatedAt: "2026-12-28T08:00:00Z",
      },
    };

    const cards: TermReportCardRecord[] = [
      { ...base, id: "c1", studentId: "s1", status: "draft" },
      {
        ...base,
        id: "c2",
        studentId: "s2",
        status: "published",
        parentAcknowledgedAt: "2026-12-28T10:00:00Z",
      },
      { ...base, id: "c3", studentId: "s3", status: "published", parentAcknowledgedAt: null },
      { ...base, id: "c4", studentId: "s4", status: "recalled" },
    ];

    expect(summarizeTermReportCards(cards)).toEqual({
      total: 4,
      draft: 1,
      published: 2,
      recalled: 1,
      acknowledged: 1,
    });
  });

  it("A4 打印辅助函数正确格式化分类名称与统计周期", () => {
    expect(formatReportCardCategoryLabel("homework")).toBe("平时作业");
    expect(formatReportCardCategoryLabel("midterm")).toBe("期中考试");
    expect(formatReportCardCategoryLabel("custom_cat")).toBe("custom_cat");
    expect(formatReportCardPeriod("2026-09-01", "2026-12-28")).toBe("2026-09-01 至 2026-12-28");
    expect(formatReportCardPeriod("2026-09-01", null)).toBe("2026-09-01 起");
    expect(formatReportCardPeriod(null, null)).toBe("本学期统计周期");
  });

  it("各端入口采用独立组件最小挂载且符合 Looseleaf 规范", () => {
    const gradebookSrc = readFileSync(
      resolve(ROOT, "src/client/features/teacher/TeacherGradebookView.tsx"),
      "utf8",
    );
    const parentReportSrc = readFileSync(
      resolve(ROOT, "src/client/features/parent/ParentWeeklyReportView.tsx"),
      "utf8",
    );
    const drawerSrc = readFileSync(
      resolve(ROOT, "src/client/features/teacher/TermReportCardDrawer.tsx"),
      "utf8",
    );
    const parentSectionSrc = readFileSync(
      resolve(ROOT, "src/client/features/parent/ParentTermReportCardSection.tsx"),
      "utf8",
    );

    expect(gradebookSrc).toContain("TermReportCardDrawer");
    expect(gradebookSrc).toContain("gradebook-returned-badge-");
    expect(gradebookSrc).toContain("gradebook-late-badge-");
    expect(gradebookSrc).toContain("exportClassGradebookCsv");
    expect(gradebookSrc).toContain("gradebook-export-csv-btn");
    expect(parentReportSrc).toContain("ParentTermReportCardSection");

    const typesSrc = readFileSync(resolve(ROOT, "src/shared/types.ts"), "utf8");
    expect(typesSrc).toContain("studentNo?: string;");
    const wechatShareSrc = readFileSync(resolve(ROOT, "src/client/lib/wechat-share.ts"), "utf8");
    expect(wechatShareSrc).toContain("/gradebook/export");

    for (const src of [drawerSrc, parentSectionSrc]) {
      expect(src).not.toContain("backdrop-blur");
      expect(src).not.toContain("bg-gradient-to-");
      expect(src).not.toContain("fixed inset-0");
      expect(src).not.toContain("transition-all");
    }
  });
});
