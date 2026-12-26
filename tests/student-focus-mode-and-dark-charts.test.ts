import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildScoreTrendLineOption,
  buildStudentProgressChartPalette,
  buildSubjectMasteryRadarOption,
} from "../src/client/components/student/StudentProgressPanel";
import { I18nProvider } from "../src/client/i18n/context";
import { createDefaultAISettings } from "../src/client/lib/ai-settings";
import { ThemeProvider } from "../src/client/theme/context";
import {
  readStudentFocusModePreference,
  STUDENT_FOCUS_MODE_STORAGE_KEY,
  StudentWorkspace,
  writeStudentFocusModePreference,
} from "../src/client/views/StudentWorkspace";
import type {
  ScoreTrendPoint,
  SubjectMasteryItem,
  WorkspaceDashboardResponse,
} from "../src/shared/types";

function readSource(relPath: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), relPath), "utf8");
}

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
}

const originalWindow = globalThis.window;

afterEach(() => {
  if (originalWindow === undefined) {
    // @ts-expect-error restore undefined window in Node test env
    delete globalThis.window;
  } else {
    globalThis.window = originalWindow;
  }
});

const mockDashboard: WorkspaceDashboardResponse = {
  role: "student",
  dataSource: "postgres",
  school: {
    id: "school-1",
    name: "实验中学",
    nameEn: "Experimental School",
    code: "EXP-01",
  },
  currentUser: {
    id: "student-1",
    role: "student",
    displayName: "张宇涵",
    displayNameEn: "Yuhan Zhang",
    className: "初二(1)班",
    classNameEn: "Grade 8 Class 1",
  },
  stats: {
    primaryCount: 6,
    secondaryCount: 2,
    tertiaryValue: "88%",
    quaternaryCount: 1,
  },
  classes: [],
  courses: [],
  assignments: [],
  announcements: [],
  attendance: [],
  messages: [],
  materials: [],
  linkedChildren: [],
  parentLinkCodes: [],
};

describe("Wave 13: Student Global Focus Mode, 1280x800 Panel Convergence & Dark Charts", () => {
  it("persists and clears student focus mode preference in localStorage", () => {
    const storage = createMemoryStorage();
    // @ts-expect-error minimal window mock for persistence helpers
    globalThis.window = { localStorage: storage };

    expect(readStudentFocusModePreference()).toBe(false);

    writeStudentFocusModePreference(true);
    expect(storage.getItem(STUDENT_FOCUS_MODE_STORAGE_KEY)).toBe("true");
    expect(readStudentFocusModePreference()).toBe(true);

    writeStudentFocusModePreference(false);
    expect(storage.getItem(STUDENT_FOCUS_MODE_STORAGE_KEY)).toBeNull();
    expect(readStudentFocusModePreference()).toBe(false);
  });

  it("renders focus mode toggle in normal mode and slim focus strip without floating exit when persisted", () => {
    const storage = createMemoryStorage();
    // @ts-expect-error minimal window mock for SSR render
    globalThis.window = { localStorage: storage, navigator: { language: "zh-CN" } };

    const normalHtml = renderToStaticMarkup(
      createElement(
        ThemeProvider,
        null,
        createElement(
          I18nProvider,
          null,
          createElement(StudentWorkspace, {
            activeTab: "mistakes",
            dashboard: mockDashboard,
            aiSettings: createDefaultAISettings(),
            onRefresh: async () => {},
          }),
        ),
      ),
    );
    expect(normalHtml).toContain('data-testid="student-subpage-header"');
    expect(normalHtml).toContain('data-testid="student-focus-mode-toggle"');
    expect(normalHtml).not.toContain('data-testid="student-focus-strip"');
    expect(normalHtml).not.toContain('data-testid="student-focus-floating-exit"');

    writeStudentFocusModePreference(true);
    const focusHtml = renderToStaticMarkup(
      createElement(
        ThemeProvider,
        null,
        createElement(
          I18nProvider,
          null,
          createElement(StudentWorkspace, {
            activeTab: "mistakes",
            dashboard: mockDashboard,
            aiSettings: createDefaultAISettings(),
            onRefresh: async () => {},
          }),
        ),
      ),
    );
    expect(focusHtml).toContain('data-testid="student-focus-strip"');
    expect(focusHtml).toContain('data-testid="student-focus-exit-btn"');
    expect(focusHtml).not.toContain('data-testid="student-focus-floating-exit"');
    expect(focusHtml).not.toContain('data-testid="student-subpage-header"');
  });

  it("wires Esc exit with modal/immersive-review guards and cleans up dataset on unmount", () => {
    const workspaceSrc = readSource("src/client/views/StudentWorkspace.tsx");
    expect(workspaceSrc).toContain("document.documentElement.dataset.studentFocusMode");
    expect(workspaceSrc).toContain("delete document.documentElement.dataset.studentFocusMode");
    expect(workspaceSrc).toContain("[data-immersive-review-active='true']");
    expect(workspaceSrc).toContain("[role='dialog'][aria-modal='true']");
    expect(workspaceSrc).toContain("e.isComposing");

    const css = readSource("src/client/index.css");
    expect(css).toContain('html[data-student-focus-mode="true"] #mobile-nav-drawer:not([role="dialog"])');
    expect(css).toContain('html[data-student-focus-mode="true"] #main-content');
    expect(css).toContain('[data-theme="dark"] .text-emerald-950');
    expect(css).toContain('[data-theme="dark"] .text-teal-800');
    expect(css).toContain('[data-theme="dark"] .bg-teal-50\\/50');
  });

  it("converges MistakeNotebookPanel and SocraticTutorPanel for 1280x800 focus layouts", () => {
    const mistakeSrc = readSource("src/client/components/student/MistakeNotebookPanel.tsx");
    expect(mistakeSrc).toContain('data-immersive-review-active="true"');
    expect(mistakeSrc).toContain("{!immersiveMode && (");
    expect(mistakeSrc).toContain('data-testid="mistake-focus-filter-toggle"');
    expect(mistakeSrc).toContain("{!immersiveMode && practiceSessions.length > 0 && (");

    const tutorSrc = readSource("src/client/components/student/SocraticTutorPanel.tsx");
    expect(tutorSrc).toContain('data-testid="socratic-chat-header"');
    expect(tutorSrc).toContain('data-testid="socratic-toggle-sessions-btn"');
    expect(tutorSrc).toContain("h-[calc(100vh-11.5rem)]");
    expect(tutorSrc).toContain("h-[calc(100vh-9.5rem)]");
    expect(tutorSrc).not.toContain("max-h-[480px]");
  });

  it("produces high-contrast light and dark ECharts palettes for radar and trend charts", () => {
    const lightPalette = buildStudentProgressChartPalette("light");
    const darkPalette = buildStudentProgressChartPalette("dark");

    expect(lightPalette.primaryLine).toBe("#047857");
    expect(darkPalette.primaryLine).toBe("#34d399");
    expect(darkPalette.radarSplitArea).not.toEqual(["#f8fafc", "#f1f5f9"]);
    expect(darkPalette.radarAxisName).toBe("#e4e4e7");
    expect(darkPalette.tooltipBg).toBe("#18181b");
    expect(darkPalette.tooltipText).toBe("#f4f4f5");

    const masteryItems: SubjectMasteryItem[] = [
      {
        courseId: "c1",
        subject: "数学",
        subjectEn: "Math",
        gradedCount: 4,
        averageScorePercent: 88,
        masteryPercent: 86,
        mistakesMastered: 8,
        mistakesTotal: 10,
      },
      {
        courseId: "c2",
        subject: "物理",
        subjectEn: "Physics",
        gradedCount: 3,
        averageScorePercent: 76,
        masteryPercent: 74,
        mistakesMastered: 5,
        mistakesTotal: 8,
      },
      {
        courseId: "c3",
        subject: "英语",
        subjectEn: "English",
        gradedCount: 5,
        averageScorePercent: 93,
        masteryPercent: 92,
        mistakesMastered: 9,
        mistakesTotal: 10,
      },
    ];
    const darkRadar = buildSubjectMasteryRadarOption(
      masteryItems,
      (item) => item.subject,
      false,
      "dark",
    ) as Record<string, unknown>;
    const radarCfg = darkRadar.radar as {
      axisName: { color: string };
      splitArea: { areaStyle: { color: string[] } };
    };
    expect(radarCfg.axisName.color).toBe("#e4e4e7");
    expect(radarCfg.splitArea.areaStyle.color).toEqual(darkPalette.radarSplitArea);

    const trendPoints: ScoreTrendPoint[] = [
      {
        assignmentId: "a1",
        titleZh: "一次函数周测",
        titleEn: "Linear Functions Quiz",
        subject: "数学",
        score: 88,
        maxScore: 100,
        percent: 88,
        gradedAt: "2026-12-20T08:00:00Z",
      },
      {
        assignmentId: "a2",
        titleZh: "几何证明练习",
        titleEn: "Geometry Proof Practice",
        subject: "数学",
        score: 94,
        maxScore: 100,
        percent: 94,
        gradedAt: "2026-12-24T08:00:00Z",
      },
    ];
    const darkTrend = buildScoreTrendLineOption(
      trendPoints,
      (pt) => pt.titleZh,
      (iso) => iso.slice(0, 10),
      84,
      false,
      "dark",
    ) as Record<string, unknown>;

    const grid = darkTrend.grid as { containLabel?: boolean };
    expect(grid.containLabel).toBe(true);

    const seriesList = darkTrend.series as Array<{
      markLine?: {
        label?: {
          position?: string;
          formatter?: string;
          color?: string;
          backgroundColor?: string;
        };
      };
    }>;
    const medianLabel = seriesList[0]?.markLine?.label;
    expect(medianLabel?.position).toBe("insideEndTop");
    expect(medianLabel?.formatter).toBe("班级中位数 84%");
    expect(medianLabel?.color).toBe(darkPalette.medianLabelColor);
    expect(medianLabel?.backgroundColor).toBe(darkPalette.medianLabelBg);
  });
});

describe("Wave 24-2: Student Focus Isolation, Dark Contrast & Mobile Socratic Layout", () => {
  it("removes redundant bottom-right floating exit focus button and isolates transient immersive focus from localStorage", () => {
    const workspaceSrc = readSource("src/client/views/StudentWorkspace.tsx");
    expect(workspaceSrc).not.toContain("student-focus-floating-exit");
    expect(workspaceSrc).toContain("persistedFocusMode");
    expect(workspaceSrc).toContain("transientFocusActive");
    expect(workspaceSrc).toContain("writeStudentFocusModePreference(persistedFocusMode)");
    expect(workspaceSrc).toContain("onSetTransientFocusMode={setTransientFocusActive}");
    expect(workspaceSrc).toContain("setTransientFocusActive(false)");

    const mistakeSrc = readSource("src/client/components/student/MistakeNotebookPanel.tsx");
    expect(mistakeSrc).toContain("onSetTransientFocusMode?: (enabled: boolean) => void");
    expect(mistakeSrc).toContain("const applyTransientFocus = onSetTransientFocusMode ?? onSetFocusMode");
    expect(mistakeSrc).toContain("applyTransientFocus?.(false)");
  });

  it("maintains WCAG AA >= 4.5:1 contrast for dark-mode student --role-primary (#047857) vs --role-primary-ink (#ffffff) while preserving dark --ink-inverse (#09090b)", () => {
    const css = readSource("src/client/index.css");
    const darkRoot = css.match(/\[data-theme="dark"\]\s*\{([\s\S]*?)\n\}/)?.[1] ?? "";
    const studentDark =
      css.match(/\[data-theme="dark"\]\[data-role="student"\][^{]*\{([\s\S]*?)\n\}/)?.[1] ?? "";

    expect(darkRoot).toContain("--ink-inverse: #09090b;");
    expect(darkRoot).toContain("--role-primary-ink: #ffffff;");
    expect(studentDark).toContain("--role-primary: #047857;");

    const toLinear = (channel: number) => {
      const c = channel / 255;
      return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    };
    const luminance = (hex: string) => {
      const r = parseInt(hex.slice(1, 3), 16);
      const g = parseInt(hex.slice(3, 5), 16);
      const b = parseInt(hex.slice(5, 7), 16);
      return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
    };
    const ratio = (luminance("#ffffff") + 0.05) / (luminance("#047857") + 0.05);
    expect(ratio).toBeGreaterThanOrEqual(4.5);
  });

  it("compresses mobile SocraticTutorPanel header/composer without pb-20 while preserving all 1-click scaffolding tools", () => {
    const tutorSrc = readSource("src/client/components/student/SocraticTutorPanel.tsx");
    expect(tutorSrc).not.toContain("pb-20");
    expect(tutorSrc).toContain("pb-2 sm:p-4 sm:pb-4");
    expect(tutorSrc).toContain('data-testid="socratic-mobile-stage-indicator"');
    expect(tutorSrc).toContain('data-testid="socratic-mobile-context-toggle"');
    expect(tutorSrc).toContain('data-testid="socratic-quick-prompts-strip"');
    expect(tutorSrc).toContain('data-testid="socratic-scaffold-toolbar"');
    expect(tutorSrc).toContain("flex-nowrap items-center gap-1.5 overflow-x-auto");
    expect(tutorSrc).toContain('data-testid="socratic-mastered-check-btn"');
    expect(tutorSrc).toContain("t.student.tutorNeedHintBtn");
  });

  it("upgrades mobile core navigation and focus buttons to >= 44px touch targets", () => {
    const appShellSrc = readSource("src/client/components/AppShell.tsx");
    const breadcrumbsSrc = readSource("src/client/components/WorkspaceBreadcrumbs.tsx");
    const workspaceSrc = readSource("src/client/views/StudentWorkspace.tsx");

    expect(appShellSrc).toMatch(/role="tab"[\s\S]*?min-h-\[44px\]/);
    expect(breadcrumbsSrc).toContain('data-testid="breadcrumb-home-btn"');
    expect(breadcrumbsSrc).toMatch(/data-testid="breadcrumb-home-btn"[\s\S]*?min-h-\[44px\]/);
    expect(workspaceSrc).toMatch(/data-testid="student-focus-exit-btn"[\s\S]*?min-h-\[44px\]/);
    expect(workspaceSrc).toMatch(/data-testid="student-focus-mode-toggle"[\s\S]*?min-h-\[44px\]/);
  });
});
