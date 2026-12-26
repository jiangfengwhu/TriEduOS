import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { InlineContextualAgentBar } from "../src/client/components/agent/InlineContextualAgentBar";
import { I18nProvider } from "../src/client/i18n/context";

const ROOT = process.cwd();

function readClientFile(relPath: string): string {
  return fs.readFileSync(path.resolve(ROOT, relPath), "utf8");
}

describe("UI Decluttering & Immersive UX Refactor", () => {
  it("renders InlineContextualAgentBar in low-noise collapsed state by default while preserving SSR contracts", () => {
    const html = renderToStaticMarkup(
      createElement(
        I18nProvider,
        null,
        createElement(InlineContextualAgentBar, {
          role: "student",
          slotId: "student-overview-ai",
          testId: "student-overview-inline-ai",
          socraticGuardrail: true,
          title: "原位 AI 今日学习规划",
          subtitle: "结合待交作业与到期错题生成建议",
          actions: [
            { id: "plan", label: "今日 30 分钟规划", prompt: "制定今日 30 分钟学习规划" },
            { id: "weak", label: "薄弱点行动", prompt: "梳理薄弱知识点" },
          ],
        }),
      ),
    );

    expect(html).toContain('data-inline-contextual-ai="true"');
    expect(html).toContain('data-inline-ai-expanded="false"');
    expect(html).toContain('data-inline-slot="student-overview-ai"');
    expect(html).toContain('data-testid="student-overview-inline-ai"');
    expect(html).toContain("苏格拉底引导 · 不直接给答案");
    expect(html).toContain("今日 30 分钟规划");
    expect(html).toContain("⌘J");

    // Must not contain hardcoded light-only Tailwind classes
    expect(html).not.toMatch(/\bbg-white\b/);
    expect(html).not.toMatch(/\bbg-slate-\d+/);
    expect(html).not.toMatch(/\btext-slate-\d+/);
  });

  it("wires Global Focus Mode hook and CSS rules across Teacher and Parent immersive tabs", () => {
    const hookSrc = readClientFile("src/client/hooks/useWorkspaceFocusMode.ts");
    const cssSrc = readClientFile("src/client/index.css");
    const teacherSrc = readClientFile("src/client/views/TeacherWorkspace.tsx");
    const parentSrc = readClientFile("src/client/views/ParentWorkspace.tsx");

    expect(hookSrc).toContain("dataset.workspaceFocusMode");
    expect(hookSrc).toContain('e.key !== "Escape"');
    expect(cssSrc).toContain('html[data-workspace-focus-mode="true"]');

    expect(teacherSrc).toContain("useWorkspaceFocusMode");
    expect(teacherSrc).toContain('data-testid="teacher-focus-mode-toggle"');
    expect(teacherSrc).toContain('data-testid="teacher-focus-strip"');
    expect(teacherSrc).toContain('data-testid="teacher-focus-exit-btn"');

    expect(parentSrc).toContain("useWorkspaceFocusMode");
    expect(parentSrc).toContain('data-testid="parent-focus-mode-toggle"');
    expect(parentSrc).toContain('data-testid="parent-focus-strip"');
    expect(parentSrc).toContain('data-testid="parent-focus-exit-btn"');
  });

  it("refactors Teacher LessonPrepStudio to full-width canvas with collapsible metadata and slide-over library drawer", () => {
    const src = readClientFile("src/client/components/teacher/LessonPrepStudio.tsx");
    expect(src).toContain('data-testid="lesson-prep-editor-canvas"');
    expect(src).toContain('data-testid="lesson-prep-meta-toggle"');
    expect(src).toContain('data-testid="lesson-prep-meta-panel"');
    expect(src).toContain('data-testid="lesson-prep-library-drawer-trigger"');
    expect(src).toContain('data-testid="lesson-prep-library-drawer"');
    expect(src).not.toContain("xl:grid-cols-12");
  });

  it("separates Teacher AssignmentsGradingPanel list view from immersive grading bench", () => {
    const src = readClientFile("src/client/components/teacher/AssignmentsGradingPanel.tsx");
    expect(src).toContain('data-testid="assignments-tab-list"');
    expect(src).toContain('data-testid="assignments-tab-grading"');
    expect(src).toContain('data-testid="assignments-view-list"');
    expect(src).toContain('data-testid="assignments-view-grading"');
    expect(src).toContain('data-testid="grading-back-to-list-btn"');
    expect(src).toContain('data-testid="grading-sticky-action-bar"');
    expect(src).toContain('data-testid="grading-shortcut-hints"');
  });

  it("supports Student AssignmentsPanel immersive answering view while preserving timed quiz exam lock", () => {
    const src = readClientFile("src/client/components/student/StudentAssignmentsPanel.tsx");
    expect(src).toContain('data-testid="student-assignment-enter-focus-btn"');
    expect(src).toContain('data-testid="student-assignment-focus-view"');
    expect(src).toContain('data-testid="student-assignment-exit-focus-btn"');
    expect(src).toMatch(/if \(isTimedQuizInProgress\)\s*\{\s*setImmersiveAnswering\(true\);/s);
    expect(src).toContain('data-testid="timed-quiz-ai-locked-banner"');
  });

  it("collapses Student MistakeNotebookPanel filters by default in both normal and focus modes", () => {
    const src = readClientFile("src/client/components/student/MistakeNotebookPanel.tsx");
    expect(src).toContain("const showFiltersAndImport = showFocusFilters;");
    expect(src).toContain('data-testid="mistake-focus-filter-toggle"');
    expect(src).toContain('data-immersive-review-active="true"');
  });

  it("centers Parent WeeklyReportPanel editorial canvas with on-demand history and generator toggles", () => {
    const src = readClientFile("src/client/components/parent/ParentWeeklyReportPanel.tsx");
    expect(src).toContain('data-testid="weekly-report-history-toggle"');
    expect(src).toContain('data-testid="weekly-report-generator-toggle"');
    expect(src).toContain('data-testid="weekly-report-generator-panel"');
    expect(src).toContain('data-testid="weekly-report-history-panel"');
    expect(src).toContain("mx-auto max-w-4xl");
  });

  it("keeps detached global floating AI components absent from App and all role workspaces", () => {
    const appSrc = readClientFile("src/client/App.tsx");
    const teacherSrc = readClientFile("src/client/views/TeacherWorkspace.tsx");
    const studentSrc = readClientFile("src/client/views/StudentWorkspace.tsx");
    const parentSrc = readClientFile("src/client/views/ParentWorkspace.tsx");
    for (const src of [appSrc, teacherSrc, studentSrc, parentSrc]) {
      expect(src).not.toMatch(/GlobalAgentFloatingTrigger|GlobalAgentDock|GlobalAgentDrawer/);
    }
  });
});
