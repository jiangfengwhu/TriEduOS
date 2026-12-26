import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildScoreTrendLineOption,
  buildSubjectMasteryRadarOption,
  formatRadarSubjectLabel,
} from "../src/client/components/student/StudentProgressPanel";
import { en } from "../src/client/i18n/dictionaries/en";
import { zhCN } from "../src/client/i18n/dictionaries/zh-CN";
import {
  formatAuditDecision,
  formatAuditOutcomeStatus,
  formatAuditRiskLevel,
  formatAuditToolLabel,
} from "../src/client/lib/agent-audit-labels";
import {
  buildAgentContextPayload,
  filterContextLayersForRole,
  isContextLayerAllowedForRole,
} from "../src/client/lib/agent-store";
import {
  formatBilingualText,
  formatTextbookKeyPointLabel,
  stripDuplicateBilingualTitle,
} from "../src/client/lib/bilingual-display";
import { formatLocalDate, formatLocalMonthDay } from "../src/client/lib/datetime";
import type { ScoreTrendPoint, SubjectMasteryItem } from "../src/shared/types";

function readSource(relPath: string): string {
  return readFileSync(path.resolve(process.cwd(), relPath), "utf-8");
}

describe("Wave 37 — 1. Quota Toggle Action Verbs & Accessibility", () => {
  it("defines distinct action verb keys aligned across zh-CN and en dictionaries", () => {
    expect(zhCN.aiGovernance.quotaEnabledBadge).toBe("已启用");
    expect(zhCN.aiGovernance.quotaDisabledBadge).toBe("已停用");
    expect(zhCN.aiGovernance.quotaEnableAction).toBe("启用");
    expect(zhCN.aiGovernance.quotaDisableAction).toBe("停用");
    expect(zhCN.aiGovernance.quotaToggleEnableAria).toContain("{role}");
    expect(zhCN.aiGovernance.quotaToggleDisableAria).toContain("{role}");

    expect(en.aiGovernance.quotaEnabledBadge).toBe("Enabled");
    expect(en.aiGovernance.quotaDisabledBadge).toBe("Disabled");
    expect(en.aiGovernance.quotaEnableAction).toBe("Enable");
    expect(en.aiGovernance.quotaDisableAction).toBe("Disable");
    expect(en.aiGovernance.quotaToggleEnableAria).toContain("{role}");
    expect(en.aiGovernance.quotaToggleDisableAria).toContain("{role}");
  });

  it("binds action verbs and role-targeted aria-labels on AdminAIGovernancePanel toggle button", () => {
    const src = readSource("src/client/components/teacher/AdminAIGovernancePanel.tsx");
    expect(src).toContain("policy.enabled ? g.quotaDisableAction : g.quotaEnableAction");
    expect(src).toContain("g.quotaToggleDisableAria");
    expect(src).toContain("g.quotaToggleEnableAria");
    expect(src).not.toContain("policy.enabled ? g.quotaDisabledBadge : g.quotaEnabledBadge");
  });
});

describe("Wave 37 — 2. Audit Log Semantic Mapping & Unified DateTime", () => {
  it("maps known backend tool names, risk levels, decisions, and outcomes in zh-CN and en", () => {
    expect(formatAuditToolLabel("publish_announcement", "zh-CN")).toBe("发布校园公告");
    expect(formatAuditToolLabel("publish_announcement", "en")).toBe("Publish Announcement");
    expect(formatAuditToolLabel("review_leave_request", "zh-CN")).toBe("审批请假申请");
    expect(formatAuditToolLabel("review_leave_request", "en")).toBe("Review Leave Request");

    expect(formatAuditRiskLevel("read", "zh-CN")).toEqual({ label: "只读查询", tone: "neutral" });
    expect(formatAuditRiskLevel("write", "en")).toEqual({ label: "Write", tone: "warning" });
    expect(formatAuditRiskLevel("high_risk", "zh-CN")).toEqual({
      label: "高风险操作",
      tone: "danger",
    });

    expect(formatAuditDecision("auto_approved", "zh-CN")).toBe("自动放行");
    expect(formatAuditDecision("auto_approved", "en")).toBe("Auto-approved");
    expect(formatAuditDecision("rejected", "en")).toBe("Rejected");

    expect(formatAuditOutcomeStatus("ok", "zh-CN")).toEqual({
      label: "执行成功",
      isError: false,
    });
    expect(formatAuditOutcomeStatus("success", "en")).toEqual({
      label: "Succeeded",
      isError: false,
    });
    expect(formatAuditOutcomeStatus("failed", "zh-CN")).toEqual({
      label: "执行失败",
      isError: true,
    });
  });

  it("safely falls back for unknown enum values without throwing or leaking raw underscores", () => {
    expect(formatAuditToolLabel("custom_export_report", "en")).toBe("Custom Export Report");
    expect(formatAuditToolLabel("custom_export_report", "zh-CN")).toContain("Custom Export Report");
    expect(formatAuditRiskLevel("elevated_audit", "en")).toEqual({
      label: "Elevated Audit",
      tone: "neutral",
    });
    expect(formatAuditDecision("manual_override", "en")).toBe("Manual Override");
    expect(formatAuditOutcomeStatus("partial_failure", "en")).toEqual({
      label: "Partial Failure",
      isError: true,
    });
  });

  it("replaces toLocaleString() with formatLocalDateTime and preserves collapsible technical details in GlobalAgentDrawer", () => {
    const src = readSource("src/client/components/agent/GlobalAgentDrawer.tsx");
    expect(src).not.toContain(".toLocaleString()");
    expect(src).toContain("formatLocalDateTime(run.createdAt, locale)");
    expect(src).toContain("formatLocalDateTime(log.createdAt, locale)");
    expect(src).toContain("formatAuditToolLabel(log.toolName, locale)");
    expect(src).toContain("formatAuditRiskLevel(log.riskLevel, locale)");
    expect(src).toContain("formatAuditDecision(log.decision, locale)");
    expect(src).toContain("formatAuditOutcomeStatus(log.outcomeStatus, locale)");
    expect(src).toContain("tool: {log.toolName}");
  });
});

describe("Wave 37 — 3. Cross-Role Context Isolation & Anti-Clipping Empty State", () => {
  it("filters role-prefixed context layers strictly by active role", () => {
    expect(isContextLayerAllowedForRole("parent-workspace", "parent")).toBe(true);
    expect(isContextLayerAllowedForRole("parent-workspace", "teacher")).toBe(false);
    expect(isContextLayerAllowedForRole("parent-weekly-report", "student")).toBe(false);
    expect(isContextLayerAllowedForRole("teacher-gradebook", "teacher")).toBe(true);
    expect(isContextLayerAllowedForRole("teacher-gradebook", "parent")).toBe(false);
    expect(isContextLayerAllowedForRole("student-workspace", "student")).toBe(true);
    expect(isContextLayerAllowedForRole("student-workspace", "teacher")).toBe(false);
    expect(isContextLayerAllowedForRole("textbook-library", "teacher")).toBe(true);
    expect(isContextLayerAllowedForRole("__transient__", "teacher")).toBe(true);

    const filtered = filterContextLayersForRole(
      {
        "parent-workspace": { studentId: "stu_1", studentName: "张宇涵" },
        "teacher-workspace": { classId: "cls_1", className: "八年级1班" },
        "textbook-library": { summary: "Math Textbook" },
      },
      "teacher",
    );
    expect(Object.keys(filtered)).toEqual(["teacher-workspace", "textbook-library"]);
  });

  it("prevents parent studentId, studentName, and parentContext from leaking into teacher or student payloads", () => {
    const leakyLayers = {
      "parent-workspace": {
        studentId: "stu_child_1",
        studentName: "张宇涵",
        parentContext: {
          weekStart: "2026-12-21",
          weekEnd: "2026-12-27",
          summary: "Weekly summary for child",
        },
        entities: [{ type: "student" as const, id: "stu_child_1", label: "张宇涵" }],
      },
      "__transient__": {
        studentId: "stu_child_1",
        studentName: "张宇涵",
        parentContext: {
          weekStart: "2026-12-21",
          summary: "Transient parent card",
        },
        entities: [{ type: "student" as const, id: "stu_child_1", label: "张宇涵" }],
      },
      "teacher-workspace": {
        classId: "cls_8a",
        className: "八年级1班",
      },
    };

    const teacherBuilt = buildAgentContextPayload({
      role: "teacher",
      activeTab: "overview",
      selectedChildId: "stu_child_1",
      layers: leakyLayers,
    });
    expect(teacherBuilt.payload.studentId).toBeUndefined();
    expect(teacherBuilt.payload.studentName).toBeUndefined();
    expect(teacherBuilt.payload.parentContext).toBeUndefined();
    expect(teacherBuilt.payload.classId).toBe("cls_8a");
    expect(teacherBuilt.attachedEntities.some((e) => e.id === "stu_child_1")).toBe(false);

    const studentBuilt = buildAgentContextPayload({
      role: "student",
      activeTab: "overview",
      selectedChildId: "stu_child_1",
      layers: leakyLayers,
    });
    expect(studentBuilt.payload.studentId).toBeUndefined();
    expect(studentBuilt.payload.studentName).toBeUndefined();
    expect(studentBuilt.payload.parentContext).toBeUndefined();

    // Parent role still receives parentContext and child identity normally
    const parentBuilt = buildAgentContextPayload({
      role: "parent",
      activeTab: "overview",
      selectedChildId: "stu_child_1",
      layers: leakyLayers,
    });
    expect(parentBuilt.payload.studentId).toBe("stu_child_1");
    expect(parentBuilt.payload.studentName).toBe("张宇涵");
    expect(parentBuilt.payload.parentContext?.weekStart).toBe("2026-12-21");
  });

  it("uses my-auto anti-clipping layout for GlobalAgentDrawer empty state instead of bare justify-center", () => {
    const drawerSrc = readSource("src/client/components/agent/GlobalAgentDrawer.tsx");
    expect(drawerSrc).toContain('data-testid="agent-chat-empty-state"');
    expect(drawerSrc).toContain("my-auto flex w-full shrink-0 flex-col items-center py-4");

    const providerSrc = readSource("src/client/agent/GlobalAgentProvider.tsx");
    expect(providerSrc).toContain("isContextLayerAllowedForRole(sourceId, roleRef.current)");
    expect(providerSrc).toContain("filterContextLayersForRole(prev, role)");
  });
});

describe("Wave 37 — 4. Localized Month-Day Axis & Adaptive Radar Chart Labels", () => {
  it("formats localized month-day strings cleanly without year artifacts", () => {
    expect(formatLocalMonthDay("2026-12-20", "zh-CN")).toBe("12-20");
    expect(formatLocalMonthDay("2026-12-20", "en")).toBe("12/20");
    expect(formatLocalMonthDay("2026-01-05T08:00:00Z", "zh-CN", "Asia/Shanghai")).toBe("01-05");
    expect(formatLocalMonthDay("2026-01-05T08:00:00Z", "en", "Asia/Shanghai")).toBe("01/05");
    expect(formatLocalMonthDay("2026-12-20", "en")).not.toContain("2026");
  });

  it("strips redundant grade prefixes and wraps long radar labels without mid-word truncation", () => {
    expect(formatRadarSubjectLabel("Grade 8 English", true)).toBe("English");
    expect(formatRadarSubjectLabel("Grade 8 Mathematics", true)).toBe("Mathematics");
    expect(formatRadarSubjectLabel("Grade 8 Physics", true)).toBe("Physics");
    expect(formatRadarSubjectLabel("Grade 8 Information Technology", true)).toBe(
      "Information\nTechnology",
    );
    expect(formatRadarSubjectLabel("八年级数学", false)).toBe("数学");
    expect(formatRadarSubjectLabel("初二物理（实验班）", false)).toBe("物理");
  });

  it("produces readable radar indicators, full subject names in tooltip, and valid trend X-axis dates in English mode", () => {
    const masteryItems: SubjectMasteryItem[] = [
      {
        courseId: "c1",
        subject: "八年级英语",
        subjectEn: "Grade 8 English",
        gradedCount: 4,
        averageScorePercent: 90,
        masteryPercent: 88,
        mistakesMastered: 8,
        mistakesTotal: 9,
      },
      {
        courseId: "c2",
        subject: "八年级数学",
        subjectEn: "Grade 8 Mathematics",
        gradedCount: 5,
        averageScorePercent: 92,
        masteryPercent: 91,
        mistakesMastered: 9,
        mistakesTotal: 10,
      },
      {
        courseId: "c3",
        subject: "八年级物理",
        subjectEn: "Grade 8 Physics",
        gradedCount: 3,
        averageScorePercent: 85,
        masteryPercent: 84,
        mistakesMastered: 4,
        mistakesTotal: 5,
      },
    ];

    const radarOption = buildSubjectMasteryRadarOption(
      masteryItems,
      (it) => it.subjectEn || it.subject,
      true,
      "dark",
    ) as {
      radar: { indicator: Array<{ name: string; max: number }> };
      tooltip: { formatter: (params: unknown) => string };
    };

    const names = radarOption.radar.indicator.map((ind) => ind.name);
    expect(names).toEqual(["English", "Mathematics", "Physics"]);
    expect(names.some((n) => n.startsWith("Grade 8 En"))).toBe(false);

    const tooltipHtml = radarOption.tooltip.formatter({
      name: "Mastery %",
      value: [88, 91, 84],
    });
    expect(tooltipHtml).toContain("Grade 8 English");
    expect(tooltipHtml).toContain("Grade 8 Mathematics");
    expect(tooltipHtml).toContain("Grade 8 Physics");

    const trendPoints: ScoreTrendPoint[] = [
      {
        assignmentId: "a1",
        titleZh: "一次函数周测",
        titleEn: "Linear Functions Quiz",
        subject: "Mathematics",
        score: 88,
        maxScore: 100,
        percent: 88,
        gradedAt: "2026-12-20T08:00:00Z",
      },
      {
        assignmentId: "a2",
        titleZh: "几何证明练习",
        titleEn: "Geometry Proof Practice",
        subject: "Mathematics",
        score: 94,
        maxScore: 100,
        percent: 94,
        gradedAt: "2026-12-24T08:00:00Z",
      },
    ];

    // Even if passed formatLocalDate (MM/DD/YYYY) or formatLocalMonthDay (MM/DD), X-axis never produces /2026
    const trendWithMonthDay = buildScoreTrendLineOption(
      trendPoints,
      (pt) => pt.titleEn,
      (iso) => formatLocalMonthDay(iso, "en", "UTC"),
      84,
      true,
      "dark",
    ) as { xAxis: { data: string[] } };
    expect(trendWithMonthDay.xAxis.data).toEqual(["12/20", "12/24"]);

    const trendWithFullDate = buildScoreTrendLineOption(
      trendPoints,
      (pt) => pt.titleEn,
      (iso) => formatLocalDate(iso, "en", "UTC"),
      84,
      true,
      "dark",
    ) as { xAxis: { data: string[] } };
    expect(trendWithFullDate.xAxis.data).toEqual(["12/20", "12/24"]);
    expect(trendWithFullDate.xAxis.data.some((d) => d.includes("2026"))).toBe(false);
  });
});

describe("Wave 37 — 5. English-Mode Bilingual Display & Textbook KeyPoint Governance", () => {
  it("strips duplicated Chinese/English concatenated titles according to active locale", () => {
    expect(stripDuplicateBilingualTitle("数学 / Mathematics", "en")).toBe("Mathematics");
    expect(stripDuplicateBilingualTitle("数学 / Mathematics", "zh-CN")).toBe("数学");
    expect(stripDuplicateBilingualTitle("第1节 / P1", "en")).toBe("P1");
    expect(stripDuplicateBilingualTitle("第1节 / P1", "zh-CN")).toBe("第1节");
    expect(stripDuplicateBilingualTitle("Linear Functions（一次函数）", "en")).toBe(
      "Linear Functions",
    );

    expect(formatBilingualText("en", "一次函数 / Linear Functions", null)).toBe("Linear Functions");
    expect(
      formatBilingualText("en", "一次函数图像与斜率练习", "Linear Functions & Slope Practice"),
    ).toBe("Linear Functions & Slope Practice");
  });

  it("maps seeded Chinese textbook keyPoints to English and marks unmapped Chinese terms with explicit source-language fallback", () => {
    const mapped = formatTextbookKeyPointLabel("分式有意义条件", "en");
    expect(mapped).toEqual({
      label: "Domain of Rational Expressions",
      isOriginalLanguageFallback: false,
      originalText: "分式有意义条件",
    });

    const mappedQuad = formatTextbookKeyPointLabel("一元二次方程", "en");
    expect(mappedQuad.label).toBe("Quadratic Equations");
    expect(mappedQuad.isOriginalLanguageFallback).toBe(false);

    const unmapped = formatTextbookKeyPointLabel("校本拓展探究专题", "en");
    expect(unmapped.isOriginalLanguageFallback).toBe(true);
    expect(unmapped.label).toBe("ZH Topic · 校本拓展探究专题");

    const zhMode = formatTextbookKeyPointLabel("分式有意义条件", "zh-CN");
    expect(zhMode).toEqual({
      label: "分式有意义条件",
      isOriginalLanguageFallback: false,
      originalText: "分式有意义条件",
    });
  });
});
