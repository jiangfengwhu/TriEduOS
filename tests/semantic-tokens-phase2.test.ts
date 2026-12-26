import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const CLIENT_DIR = path.resolve(ROOT, "src/client");

function walkClientFiles(dir: string, exts: string[]): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkClientFiles(full, exts));
    } else if (exts.some((ext) => entry.name.endsWith(ext))) {
      out.push(full);
    }
  }
  return out;
}

describe("Semantic Token Cleanup & Form/Theme Guardrails", () => {
  const tsxFiles = walkClientFiles(CLIENT_DIR, [".tsx"]);

  it("forbids hardcoded solid bg-white and light-mode bg-white/60..95 across all client TSX files (except PDF paper canvas)", () => {
    // Only PdfAnnotatorViewer.tsx intentionally renders white paper canvas behind PDF pages.
    const SOLID_BG_WHITE_ALLOWLIST = new Set([
      "src/client/components/textbooks/PdfAnnotatorViewer.tsx",
    ]);

    const solidOrLightBgWhiteRegex =
      /(?<![a-zA-Z0-9_:-])(?:hover:|focus:|active:)?bg-white(?:\/(?:60|70|80|85|90|95))?(?![a-zA-Z0-9_/-])/g;
    const violations: Array<{ file: string; match: string }> = [];

    for (const file of tsxFiles) {
      const rel = path.relative(ROOT, file).replaceAll("\\", "/");
      if (SOLID_BG_WHITE_ALLOWLIST.has(rel)) {
        continue;
      }
      const source = fs.readFileSync(file, "utf8");
      const matches = source.match(solidOrLightBgWhiteRegex);
      if (matches) {
        for (const match of matches) {
          violations.push({ file: rel, match });
        }
      }
    }

    expect(violations).toEqual([]);
  });

  it("forbids hardcoded light-mode slate-* surface, border, and text utility classes across all client TSX files", () => {
    const lightSlateRegex =
      /(?<![a-zA-Z0-9_:-])(?:hover:|focus:|group-hover:|disabled:|placeholder:)?(?:bg-slate-(?:50|100|200|300)|border-slate-(?:100|200|300)|divide-slate-(?:100|200)|ring-slate-200|text-slate-(?:300|400|500|600|700|800|900))(?:\/\d+)?(?![a-zA-Z0-9_/-])/g;
    const violations: Array<{ file: string; count: number; sample: string }> = [];

    for (const file of tsxFiles) {
      const rel = path.relative(ROOT, file).replaceAll("\\", "/");
      const source = fs.readFileSync(file, "utf8");
      const matches = source.match(lightSlateRegex);
      if (matches && matches.length > 0) {
        violations.push({ file: rel, count: matches.length, sample: matches[0] });
      }
    }

    expect(violations).toEqual([]);
  });

  it("keeps src/client/index.css free of global [data-theme='dark'] .bg-white fallback overrides", () => {
    const css = fs.readFileSync(path.resolve(ROOT, "src/client/index.css"), "utf8");
    expect(css).not.toMatch(/\[data-theme="dark"\]\s+\.bg-white\b/);
    expect(css).not.toMatch(/\[data-theme="dark"\]\s+\.hover\\:bg-white:hover\b/);
  });

  it("enforces zero transition-all anti-patterns across src/client TSX and CSS files", () => {
    const files = walkClientFiles(CLIENT_DIR, [".tsx", ".ts", ".css"]);
    const violations: string[] = [];
    for (const file of files) {
      const source = fs.readFileSync(file, "utf8");
      if (/\btransition-all\b/.test(source)) {
        violations.push(path.relative(ROOT, file).replaceAll("\\", "/"));
      }
    }
    expect(violations).toEqual([]);
  });

  it("ensures migrated high-density business panels use semantic surface and ink tokens", () => {
    const keyPanels = [
      "src/client/components/teacher/AssignmentsGradingPanel.tsx",
      "src/client/components/teacher/AttendanceTimetablePanel.tsx",
      "src/client/components/teacher/QuestionBankPickerModal.tsx",
      "src/client/components/teacher/LessonPrepStudio.tsx",
      "src/client/views/TeacherWorkspace.tsx",
      "src/client/components/student/MistakeNotebookPanel.tsx",
      "src/client/components/student/StudentAssignmentsPanel.tsx",
      "src/client/components/student/StudentOverviewPanel.tsx",
      "src/client/components/teacher/AnnouncementsPanel.tsx",
      "src/client/components/teacher/GradebookPanel.tsx",
      "src/client/components/teacher/ClassroomToolkitDrawer.tsx",
      "src/client/components/teacher/StudentProfile360Drawer.tsx",
    ];

    for (const relPath of keyPanels) {
      const source = fs.readFileSync(path.resolve(ROOT, relPath), "utf8");
      expect(source, `${relPath} should use --surface-card`).toContain("var(--surface-card)");
      expect(source, `${relPath} should use --surface-border`).toContain("var(--surface-border)");
      expect(source, `${relPath} should use --ink-primary`).toContain("var(--ink-primary)");
    }
  });
});
