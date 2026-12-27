import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = resolve(process.cwd());

const PHASE3_FILES = [
  "src/client/views/StudentWorkspace.tsx",
  "src/client/components/student/StudentOverviewPanel.tsx",
  "src/client/components/student/StudentEncouragementsCard.tsx",
  "src/client/components/student/StudentAssignmentsPanel.tsx",
  "src/client/components/student/MistakeNotebookPanel.tsx",
  "src/client/components/student/KnowledgeGraphPanel.tsx",
  "src/client/components/student/StudentProgressPanel.tsx",
  "src/client/components/student/SocraticTutorPanel.tsx",
  "src/client/components/textbooks/TextbookLibraryPanel.tsx",
  "src/client/components/textbooks/PdfAnnotatorViewer.tsx",
  "src/client/components/textbooks/InlineReadingCompanionOverlay.tsx",
] as const;

function readSource(relPath: string): string {
  return readFileSync(resolve(ROOT, relPath), "utf8");
}

describe("Looseleaf Phase 3: Student Workbench & Textbook Reader Contract", () => {
  it("imports and renders real Looseleaf primitive components across ALL Phase 3 target files", () => {
    for (const file of PHASE3_FILES) {
      const content = readSource(file);
      expect(
        /from\s+["'](?:\.\.\/|\.\.\/components\/)looseleaf["']/.test(content),
        `${file} must import real Looseleaf components from looseleaf/`,
      ).toBe(true);
      expect(
        /<(?:Paper|IndexCard|StickyNote|Stamp|FolderTab|DividerRule)\b/.test(content),
        `${file} must render at least one Looseleaf primitive component`,
      ).toBe(true);
      // Forbid raw ll-paper / ll-index-card / ll-sticky / ll-paper-graph / ll-paper-slip CSS classes
      // in favor of the actual Looseleaf components so Phase 1B <svg data-ink> upgrades apply everywhere.
      expect(
        /(?<!-)\bll-(?:paper(?:-(?:ruled|graph|pad|kraft|slip))?|index-card|sticky|stamp|folder-tab)\b/.test(
          content,
        ),
        `${file} must use Looseleaf components instead of raw ll-* primitive classes`,
      ).toBe(false);
    }
  });

  it("eliminates raw slate-* and transition-all utilities from all Phase 3 target files", () => {
    for (const file of PHASE3_FILES) {
      const content = readSource(file);
      expect(content, `${file} must not use raw slate-* color classes`).not.toMatch(
        /\b(?:bg|text|border|ring|from|to|via)-slate-\d+/,
      );
      expect(content, `${file} must not use transition-all`).not.toMatch(/\btransition-all\b/);
    }
  });

  it("eliminates hardcoded bg-white outside PDF paper canvas in Phase 3 target files", () => {
    for (const file of PHASE3_FILES) {
      if (file === "src/client/components/textbooks/PdfAnnotatorViewer.tsx") {
        // PdfAnnotatorViewer intentionally keeps bg-white strictly on .pdf-page-surface
        const content = readSource(file);
        const linesWithBgWhite = content
          .split("\n")
          .filter((line) => /\bbg-white(?:\/\d+)?\b/.test(line));
        expect(linesWithBgWhite.length).toBeLessThanOrEqual(2);
        for (const line of linesWithBgWhite) {
          expect(line).toMatch(/pdf-page-surface|pdfCanvasFilterClass/);
        }
        continue;
      }
      const content = readSource(file);
      expect(content, `${file} must not use hardcoded bg-white`).not.toMatch(
        /\bbg-white(?:\/\d+)?\b/,
      );
    }
  });

  it("preserves key student learning & textbook Looseleaf structures and testids", () => {
    const overview = readSource("src/client/components/student/StudentOverviewPanel.tsx");
    expect(overview).toContain("StickyNote");
    expect(overview).toContain("punchedMargin");
    expect(overview).toContain('data-testid="student-fsrs-due-banner"');
    expect(overview).toContain('data-testid="today-tasks-badge"');

    const assignments = readSource("src/client/components/student/StudentAssignmentsPanel.tsx");
    expect(assignments).toContain("FolderTab");
    expect(assignments).toContain("punchedMargin={isImmersiveView}");
    expect(assignments).toContain('data-testid="timed-quiz-ai-locked-banner"');

    const mistakes = readSource("src/client/components/student/MistakeNotebookPanel.tsx");
    expect(mistakes).toContain('variant="ruled"');
    expect(mistakes).toContain("punchedMargin");

    const kg = readSource("src/client/components/student/KnowledgeGraphPanel.tsx");
    expect(kg).toContain('variant="graph"');
    expect(kg).toContain("StickyNote");
    expect(kg).toContain('data-testid="kg-graph-paper-canvas"');

    const textbook = readSource("src/client/components/textbooks/TextbookLibraryPanel.tsx");
    expect(textbook).toContain("<Paper");
    expect(textbook).toContain("<IndexCard");
    expect(textbook).toContain("<FolderTab");
    expect(textbook).toContain('data-testid="textbook-bookshelf-grid"');

    const pdf = readSource("src/client/components/textbooks/PdfAnnotatorViewer.tsx");
    expect(pdf).toContain("bg-[var(--ll-desk)]");
    expect(pdf).toContain("<Paper");
    expect(pdf).toContain("<StickyNote");
    expect(pdf).toContain("<FolderTab");
    expect(pdf).toContain('data-testid="pdf-toggle-right-sidebar"');

    const companion = readSource(
      "src/client/components/textbooks/InlineReadingCompanionOverlay.tsx",
    );
    expect(companion).toContain("<Paper");
    expect(companion).toContain("<StickyNote");
    expect(companion).toContain("<Stamp");
    expect(companion).toContain('data-testid="inline-reading-companion-overlay"');
  });
});
