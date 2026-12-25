import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { HomeSchoolContactParent } from "../src/shared/types";
import {
  buildTeacherReplyTemplate,
  filterTeacherContacts,
  formatIsoDateOnly,
  getRetentionBadgeClasses,
  getRetentionBadgeTone,
  getSubmissionProgressClasses,
  getSubmissionProgressTone,
  getWeeklyPresetMatch,
  shouldShowDispersionStats,
  TEACHER_REPLY_TEMPLATES,
} from "../src/client/lib/ui-semantics";

describe("UI Semantics Helpers — Student, Parent & Teacher", () => {
  it("maps FSRS memory retention rates to danger (<40%), warning (40-74%), and success (>=75%)", () => {
    expect(getRetentionBadgeTone(0)).toBe("danger");
    expect(getRetentionBadgeTone(0.39)).toBe("danger");
    expect(getRetentionBadgeTone(0.4)).toBe("warning");
    expect(getRetentionBadgeTone(0.74)).toBe("warning");
    expect(getRetentionBadgeTone(0.75)).toBe("success");
    expect(getRetentionBadgeTone(1)).toBe("success");

    expect(getRetentionBadgeClasses(0)).toContain("--tone-danger-bg");
    expect(getRetentionBadgeClasses(0.55)).toContain("--tone-warning-bg");
    expect(getRetentionBadgeClasses(0.9)).toContain("--tone-success-bg");
  });

  it("maps assignment submission progress to neutral, warning, info, and success tones", () => {
    expect(getSubmissionProgressTone(0, 0)).toBe("neutral");
    expect(getSubmissionProgressTone(0, 2)).toBe("warning");
    expect(getSubmissionProgressTone(1, 2)).toBe("info");
    expect(getSubmissionProgressTone(2, 2)).toBe("success");
    expect(getSubmissionProgressTone(5, 4)).toBe("success");

    expect(getSubmissionProgressClasses(0, 0)).toContain("--tone-neutral-bg");
    expect(getSubmissionProgressClasses(0, 2)).toContain("--tone-warning-bg");
    expect(getSubmissionProgressClasses(1, 2)).toContain("--tone-info-bg");
    expect(getSubmissionProgressClasses(2, 2)).toContain("--tone-success-bg");
  });

  it("normalizes weekly report dates to YYYY-MM-DD and highlights matching presets only", () => {
    expect(formatIsoDateOnly("2026-12-23T08:15:00Z")).toBe("2026-12-23");
    expect(formatIsoDateOnly("2026-12-17")).toBe("2026-12-17");
    expect(formatIsoDateOnly("")).toBe("");

    const thisWeek = { start: "2026-12-18", end: "2026-12-24" };
    const lastWeek = { start: "2026-12-11", end: "2026-12-17" };

    expect(getWeeklyPresetMatch("2026-12-18", "2026-12-24", thisWeek, lastWeek)).toBe("thisWeek");
    expect(getWeeklyPresetMatch("2026-12-11", "2026-12-17", thisWeek, lastWeek)).toBe("lastWeek");
    expect(getWeeklyPresetMatch("2026-12-01", "2026-12-10", thisWeek, lastWeek)).toBeNull();
  });

  it("hides degenerate gradebook dispersion stats for small samples or zero variance", () => {
    expect(shouldShowDispersionStats(0, 0, 0)).toBe(false);
    expect(shouldShowDispersionStats(2, 12.5, 10)).toBe(false);
    expect(shouldShowDispersionStats(5, 0, 0)).toBe(false);
    expect(shouldShowDispersionStats(3, 8.2, 6)).toBe(true);
    expect(shouldShowDispersionStats(4, 5.1, 0)).toBe(true);
  });

  it("filters teacher parent contacts by search query and unreadOnly flag", () => {
    const sampleContacts: HomeSchoolContactParent[] = [
      {
        studentId: "s1",
        studentName: "张小明",
        studentNameEn: "Xiaoming Zhang",
        parentId: "p1",
        parentName: "张妈妈",
        parentNameEn: "Ms. Zhang",
        parentEmail: "p1@example.com",
        relationship: "mother",
        classId: "c1",
        className: "八年级一班",
        classNameEn: "Grade 8 Class 1",
        unreadCount: 2,
        lastMessageAt: null,
        lastMessagePreview: null,
      },
      {
        studentId: "s2",
        studentName: "李华",
        studentNameEn: "Hua Li",
        parentId: "p2",
        parentName: "李爸爸",
        parentNameEn: "Mr. Li",
        parentEmail: "p2@example.com",
        relationship: "father",
        classId: "c1",
        className: "八年级一班",
        classNameEn: "Grade 8 Class 1",
        unreadCount: 0,
        lastMessageAt: null,
        lastMessagePreview: null,
      },
    ];

    expect(filterTeacherContacts(sampleContacts, "", false)).toHaveLength(2);
    expect(filterTeacherContacts(sampleContacts, "", true).map((c) => c.parentId)).toEqual(["p1"]);
    expect(filterTeacherContacts(sampleContacts, "李华", false).map((c) => c.parentId)).toEqual([
      "p2",
    ]);
    expect(filterTeacherContacts(sampleContacts, "李华", true)).toHaveLength(0);
  });

  it("builds localized quick reply templates with parent and student interpolation", () => {
    expect(TEACHER_REPLY_TEMPLATES.map((t) => t.id)).toEqual([
      "homework_reminder",
      "classroom_praise",
      "leave_confirm",
    ]);

    const zh = buildTeacherReplyTemplate("homework_reminder", "zh-CN", {
      parentName: "张妈妈",
      studentName: "张小明",
    });
    expect(zh.subject).toContain("张小明");
    expect(zh.body).toContain("张妈妈");
    expect(zh.body).toContain("张小明");

    const en = buildTeacherReplyTemplate("classroom_praise", "en", {
      parentName: "Ms. Zhang",
      studentName: "Xiaoming",
    });
    expect(en.subject).toContain("Xiaoming");
    expect(en.body).toContain("Ms. Zhang");
  });
});

describe("Global Shell & Theme Regression Guards", () => {
  it("docks GlobalAgentFloatingTrigger in top bar without bottom-right fixed overlay", () => {
    const triggerSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/client/components/agent/GlobalAgentFloatingTrigger.tsx"),
      "utf8",
    );
    expect(triggerSrc).not.toContain("fixed right-4 bottom-5");
    expect(triggerSrc).not.toContain("bottom-6");
    expect(triggerSrc).toContain("isOnAiTutorPage");
  });

  it("removes hardcoded light gradient from StudentOverviewPanel FSRS banner", () => {
    const overviewSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/client/components/student/StudentOverviewPanel.tsx"),
      "utf8",
    );
    expect(overviewSrc).not.toContain("from-indigo-50 via-white to-emerald-50");
    expect(overviewSrc).toContain("bg-[var(--tone-info-bg)]");
  });

  it("migrates ParentTimetableNoticesPanel away from hardcoded bg-white and border-slate-200", () => {
    const panelSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/client/components/parent/ParentTimetableNoticesPanel.tsx"),
      "utf8",
    );
    expect(panelSrc).not.toMatch(/\bbg-white\b(?!\/)/);
    expect(panelSrc).not.toContain("border-slate-200");
    expect(panelSrc).toContain("var(--surface-card)");
    expect(panelSrc).toContain("whitespace-nowrap tabular-nums");
  });

  it("keeps a single refresh button in TeacherMessagesPanel", () => {
    const msgSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/client/components/teacher/TeacherMessagesPanel.tsx"),
      "utf8",
    );
    const refreshCalls = msgSrc.match(/void handleManualRefresh\(\)/g) ?? [];
    expect(refreshCalls.length).toBe(1);
  });
});
