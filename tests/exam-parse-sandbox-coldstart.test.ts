import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AuthScreen } from "../src/client/components/AuthScreen";
import { ParentUnlinkedGuard } from "../src/client/components/parent/ParentUnlinkedGuard";
import { I18nProvider } from "../src/client/i18n/context";
import { en } from "../src/client/i18n/dictionaries/en";
import { zhCN } from "../src/client/i18n/dictionaries/zh-CN";
import { ThemeProvider } from "../src/client/theme/context";

function renderWithProviders(node: ReturnType<typeof createElement>): string {
  return renderToStaticMarkup(
    createElement(ThemeProvider, null, createElement(I18nProvider, null, node)),
  );
}

describe("Exam parse, read-only sandbox tour, and cold-start UX contracts", () => {
  it("AuthScreen renders 30-second read-only sandbox tour buttons for all 3 roles", () => {
    const html = renderWithProviders(
      createElement(AuthScreen, { onAuthenticated: () => {} }),
    );
    expect(html).toContain('data-testid="auth-sandbox-tour-section"');
    expect(html).toContain('data-testid="auth-sandbox-tour-teacher"');
    expect(html).toContain('data-testid="auth-sandbox-tour-student"');
    expect(html).toContain('data-testid="auth-sandbox-tour-parent"');
  });

  it("AuthScreen hides dead email forgot-password link when emailResetEnabled is false", () => {
    const src = fs.readFileSync(
      path.resolve(process.cwd(), "src/client/components/AuthScreen.tsx"),
      "utf8",
    );
    expect(src).toContain('mode === "login" && emailResetEnabled !== false');
    expect(src).toContain('mode === "login" && emailResetEnabled === false');
    expect(src).toContain('data-testid="auth-admin-reset-link"');
    expect(src).toContain("startSandboxTour");
  });

  it("ParentUnlinkedGuard renders sample weekly report toggle without hardcoded light classes", () => {
    const html = renderWithProviders(createElement(ParentUnlinkedGuard, {}));
    expect(html).toContain('data-testid="parent-sample-weekly-report-toggle"');

    const src = fs.readFileSync(
      path.resolve(process.cwd(), "src/client/components/parent/ParentUnlinkedGuard.tsx"),
      "utf8",
    );
    expect(src).not.toMatch(/\bbg-white\b|\bslate-\d+|\bindigo-\d+/);
    expect(src).toContain("var(--parent-card-sub)");
  });

  it("AssignmentsGradingPanel drawer includes exam upload auto-split & editable preview", () => {
    const src = fs.readFileSync(
      path.resolve(process.cwd(), "src/client/components/teacher/AssignmentsGradingPanel.tsx"),
      "utf8",
    );
    expect(src).toContain('data-testid="asg-exam-import-box"');
    expect(src).toContain('data-testid="asg-exam-import-btn"');
    expect(src).toContain('data-testid="asg-exam-preview-panel"');
    expect(src).toContain('data-testid="asg-exam-apply-btn"');
    expect(src).toContain("parseExamToAssignmentApi");
    expect(src).toContain(".pdf,.docx,.png,.jpg,.jpeg,.webp");
  });

  it("TeacherWorkspace empty class state includes try-exam and sample data preview entries", () => {
    const src = fs.readFileSync(
      path.resolve(process.cwd(), "src/client/views/TeacherWorkspace.tsx"),
      "utf8",
    );
    expect(src).toContain('data-testid="teacher-empty-try-exam-btn"');
    expect(src).toContain('data-testid="teacher-empty-sample-data-btn"');
    expect(src).toContain('data-testid="teacher-empty-sample-preview"');
  });

  it("parseExamToAssignmentApi attaches X-AI-BYOK header when personal apiKey is provided", () => {
    const src = fs.readFileSync(
      path.resolve(process.cwd(), "src/client/lib/api.ts"),
      "utf8",
    );
    expect(src).toContain('headers["X-AI-BYOK"] = "1"');
  });

  it("has 1:1 zh-CN and en translations for sandbox tour, exam import, and cold-start previews", () => {
    expect(zhCN.auth.sandboxTourTitle).toContain("沙盒");
    expect(en.auth.sandboxTourTitle.toLowerCase()).toContain("sandbox");
    expect(zhCN.teacher.asgExamImportTitle).toContain("试卷");
    expect(en.teacher.asgExamImportTitle.toLowerCase()).toContain("exam");
    expect(zhCN.parent.sampleWeeklyReportToggleBtn).toContain("周报");
    expect(en.parent.sampleWeeklyReportToggleBtn.toLowerCase()).toContain("weekly report");
  });
});
