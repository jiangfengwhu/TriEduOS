import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { formatLocalDate, formatLocalDateTime } from "../src/client/lib/datetime";
import { shouldShowGradebookCharts } from "../src/client/lib/ui-semantics";

function readClientFile(relPath: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), relPath), "utf8");
}

describe("Teacher Workspace Visual System & First-Screen Density Refactor", () => {
  it("calibrates teacher, student, and parent role tokens to Looseleaf fountain-pen blue, stamp green, and terracotta across day and dark themes", () => {
    const css = readClientFile("src/client/index.css");

    // Teacher Looseleaf fountain-pen blue tokens
    expect(css).toContain("--role-primary: #2c4f9e;");
    expect(css).toContain("--role-primary: #375eb5;");
    expect(css).toContain("--teacher-hero-bg:");
    expect(css).not.toContain("--role-primary: #4f46e5;");

    // Student & parent Looseleaf palettes
    expect(css).toContain('[data-role="student"] {\n  --role-primary: #285e3c;');
    expect(css).toContain('[data-role="parent"] {\n  --role-primary: #a64328;');
  });

  it("formats zh-CN dates as YYYY-MM-DD and datetimes as YYYY-MM-DD HH:mm without slashes", () => {
    expect(formatLocalDate("2026-12-25", "zh-CN")).toBe("2026-12-25");
    expect(formatLocalDate("2026-01-05", "zh-CN")).toBe("2026-01-05");
    expect(formatLocalDate("2026-12-25", "zh-CN")).not.toContain("/");

    const formattedDt = formatLocalDateTime(
      "2026-09-01T16:30:00.000Z",
      "zh-CN",
      "Asia/Shanghai",
    );
    expect(formattedDt).toBe("2026-09-02 00:30");
    expect(formattedDt).not.toContain("/");

    const formattedAfternoon = formatLocalDateTime(
      "2026-12-25T06:45:00.000Z",
      "zh-CN",
      "Asia/Shanghai",
    );
    expect(formattedAfternoon).toBe("2026-12-25 14:45");
  });

  it("hides degenerate gradebook charts when gradedSampleCount < 3", () => {
    expect(shouldShowGradebookCharts(0)).toBe(false);
    expect(shouldShowGradebookCharts(1)).toBe(false);
    expect(shouldShowGradebookCharts(2)).toBe(false);
    expect(shouldShowGradebookCharts(Number.NaN)).toBe(false);
    expect(shouldShowGradebookCharts(3)).toBe(true);
    expect(shouldShowGradebookCharts(12)).toBe(true);
  });

  it("consolidates desktop topbar into an accessible account dropdown across all three roles with keyboard navigation", () => {
    const shellSrc = readClientFile("src/client/components/AppShell.tsx");

    expect(shellSrc).not.toContain('const isTeacherDesktopConsolidated = role === "teacher";');
    expect(shellSrc).toContain('data-testid="desktop-account-menu-btn"');
    expect(shellSrc).toContain('data-testid="desktop-account-menu"');
    expect(shellSrc).toContain("aria-expanded={accountMenuOpen}");
    expect(shellSrc).toContain('aria-haspopup="menu"');
    expect(shellSrc).toContain('e.key === "Escape"');
    expect(shellSrc).toContain('e.key === "ArrowDown"');
    expect(shellSrc).toContain('e.key === "ArrowUp"');
    // Desktop topbar no longer renders role-gated inline theme toggle
    expect(shellSrc).not.toContain("{!isTeacherDesktopConsolidated && (");
    // All three role accents use semantic CSS role variable instead of hardcoded indigo/emerald
    expect(shellSrc).toContain('teacher: "bg-[var(--role-primary)] text-white"');
    expect(shellSrc).toContain('student: "bg-[var(--role-primary)] text-white"');
    expect(shellSrc).toContain('parent: "bg-[var(--role-primary)] text-white"');
    expect(shellSrc).not.toContain('teacher: "bg-indigo-600 text-white"');
    expect(shellSrc).not.toContain("bg-emerald-600");
  });

  it("uses calm overview hero and single-line neutral sub-page header in TeacherWorkspace without cross-page mismatched CTAs", () => {
    const wsSrc = readClientFile("src/client/views/TeacherWorkspace.tsx");

    expect(wsSrc).toContain('data-testid="teacher-overview-header"');
    expect(wsSrc).toContain("bg-[image:var(--teacher-hero-bg)]");
    expect(wsSrc).toContain('data-testid="teacher-subpage-header"');
    expect(wsSrc).not.toContain("from-indigo-700 via-indigo-700 to-sky-800");
    // Removed cross-page mismatched + New Assignment and duplicate + Publish Announcement from sub-page header
    expect(wsSrc).not.toContain('activeTab === "admin" ?');
    expect(wsSrc).not.toContain('activeTab === "classes" || activeTab === "textbooks"');
  });

  it("merges GradebookPanel summary into a single-row strip with default-collapsed charts and small-sample protection", () => {
    const gbSrc = readClientFile("src/client/components/teacher/GradebookPanel.tsx");

    expect(gbSrc).toContain("shouldShowGradebookCharts");
    expect(gbSrc).toContain("const [chartsExpanded, setChartsExpanded] = useState(false);");
    expect(gbSrc).toContain('data-testid="gradebook-summary-strip"');
    expect(gbSrc).toContain('data-testid="gradebook-toggle-charts-btn"');
    expect(gbSrc).toContain('data-testid="gradebook-small-sample-hint"');
    expect(gbSrc).toContain("aria-expanded={chartsExpanded}");
    expect(gbSrc).not.toContain("lg:grid-cols-5");
    expect(gbSrc).not.toContain("均分与完成率散点图（Z-Score 异常预警）");
  });

  it("uses a spacious 2-column parameter grid and collapsible textbook selector in LessonPrepStudio", () => {
    const lpSrc = readClientFile("src/client/components/teacher/LessonPrepStudio.tsx");

    expect(lpSrc).toContain('data-testid="lesson-prep-textbook-toggle"');
    expect(lpSrc).toContain("aria-expanded={textbookSelectorOpen}");
    expect(lpSrc).toContain('data-testid="lesson-prep-params-grid" className="grid gap-2.5 sm:grid-cols-2"');
    expect(lpSrc).not.toContain("sm:grid-cols-2 xl:grid-cols-4");
  });

  it("pins the grading action bar with shortcut micro-hints and cleans Chinese-English mixed parentheticals in AssignmentsGradingPanel", () => {
    const agSrc = readClientFile("src/client/components/teacher/AssignmentsGradingPanel.tsx");

    expect(agSrc).toContain('data-testid="grading-sticky-action-bar"');
    expect(agSrc).toContain('data-testid="grading-shortcut-hints"');
    expect(agSrc).toContain("J/K");
    expect(agSrc).toContain("⌘/Ctrl+Enter");
    expect(agSrc).not.toContain("日常作业 (homework)");
    expect(agSrc).not.toContain("数学等价 (isEqual)");
    expect(agSrc).not.toContain("严格化简 (isSame)");
  });

  it("renders unified YYYY-MM-DD date display overlays in AttendanceTimetablePanel", () => {
    const attSrc = readClientFile("src/client/components/teacher/AttendanceTimetablePanel.tsx");

    expect(attSrc).toContain('data-testid="attendance-date-display"');
    expect(attSrc).toContain("lang={locale}");
  });
});
