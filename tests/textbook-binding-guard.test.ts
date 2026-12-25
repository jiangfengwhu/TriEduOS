import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("react-pdf", () => ({
  Document: () => null,
  Page: () => null,
  pdfjs: { GlobalWorkerOptions: { workerSrc: "" } },
}));
vi.mock("react-pdf/dist/Page/AnnotationLayer.css", () => ({}));
vi.mock("react-pdf/dist/Page/TextLayer.css", () => ({}));

import {
  classifyMasteryBand,
  findWeakPrerequisites,
  MASTERY_THRESHOLD_DEVELOPING,
  MASTERY_THRESHOLD_MASTERED,
  WEAK_PREREQUISITE_THRESHOLD,
} from "../src/shared/bkt-engine";
import { extractAnnotationBoxes } from "../src/client/components/textbooks/PdfAnnotatorViewer";
import { TextbookChapterSelector } from "../src/client/components/textbooks/TextbookChapterSelector";
import { TextbookLibraryPanel } from "../src/client/components/textbooks/TextbookLibraryPanel";
import { ConfirmProvider } from "../src/client/components/ui/ConfirmDialog";
import { I18nProvider } from "../src/client/i18n/context";

const ROOT = resolve(process.cwd());

describe("Textbook Binding Defensive Rendering & API Contract Guards", () => {
  it("renders TextbookLibraryPanel and TextbookChapterSelector safely without crashing on SSR", () => {
    const htmlLibrary = renderToStaticMarkup(
      createElement(
        I18nProvider,
        null,
        createElement(
          ConfirmProvider,
          null,
          createElement(TextbookLibraryPanel, {
            role: "student",
            currentUserId: "stu-1",
          }),
        ),
      ),
    );
    expect(htmlLibrary).toBeTruthy();

    const htmlSelector = renderToStaticMarkup(
      createElement(
        I18nProvider,
        null,
        createElement(TextbookChapterSelector, {
          textbookId: null,
          chapterId: null,
          onChange: () => {},
        }),
      ),
    );
    expect(htmlSelector).toBeTruthy();
  });

  it("contains explicit defensive null-guards for binding.textbook === undefined in both textbook components", () => {
    const librarySrc = readFileSync(
      resolve(ROOT, "src/client/components/textbooks/TextbookLibraryPanel.tsx"),
      "utf8",
    );
    const selectorSrc = readFileSync(
      resolve(ROOT, "src/client/components/textbooks/TextbookChapterSelector.tsx"),
      "utf8",
    );

    // TextbookLibraryPanel must guard binding.textbook before reading nested fields
    expect(librarySrc).toContain("const tb = binding.textbook;");
    expect(librarySrc).not.toMatch(/binding\.textbook\.(titleZh|titleEn|publisher|id)/);

    // TextbookChapterSelector must skip bindings where textbook is undefined
    expect(selectorSrc).toContain("if (!b?.textbook || !b.textbook.id) continue;");
  });
});

describe("Unified BKT Thresholds & Weak Prerequisite Detection", () => {
  it("exports unified mastery and weak prerequisite thresholds matching Go backend", () => {
    expect(MASTERY_THRESHOLD_MASTERED).toBe(0.8);
    expect(MASTERY_THRESHOLD_DEVELOPING).toBe(0.55);
    expect(WEAK_PREREQUISITE_THRESHOLD).toBe(0.6);
  });

  it("classifies mastery bands accurately at boundary values", () => {
    expect(classifyMasteryBand(0.8)).toBe("mastered");
    expect(classifyMasteryBand(0.95)).toBe("mastered");
    expect(classifyMasteryBand(0.799)).toBe("developing");
    expect(classifyMasteryBand(0.55)).toBe("developing");
    expect(classifyMasteryBand(0.549)).toBe("weak");
    expect(classifyMasteryBand(0.2)).toBe("weak");
  });

  it("detects weak prerequisites using the unified 0.60 default threshold", () => {
    const masteryMap = new Map<string, number>([
      ["n1", 0.59],
      ["n2", 0.6],
      ["n3", 0.4],
    ]);
    const edges = [
      { sourceNodeId: "n1", targetNodeId: "n3" },
      { sourceNodeId: "n2", targetNodeId: "n3" },
    ];
    const weak = findWeakPrerequisites("n3", edges, masteryMap);
    expect(weak).toEqual(["n1"]);
  });
});

describe("PDF Annotator Highlight Rect Extraction & Ownership Guard", () => {
  it("extracts normalized boxes from both single-rect and multi-rect rect_json payloads", () => {
    expect(extractAnnotationBoxes(null)).toEqual([]);
    expect(extractAnnotationBoxes(undefined)).toEqual([]);

    const single = extractAnnotationBoxes({ x: 0.1, y: 0.2, width: 0.3, height: 0.05 });
    expect(single).toEqual([{ x: 0.1, y: 0.2, width: 0.3, height: 0.05 }]);

    const multi = extractAnnotationBoxes({
      x: 0.1,
      y: 0.2,
      width: 0.5,
      height: 0.1,
      rects: [
        { x: 0.1, y: 0.2, width: 0.5, height: 0.04 },
        { x: 0.1, y: 0.26, width: 0.3, height: 0.04 },
      ],
    });
    expect(multi).toHaveLength(2);
    expect(multi[1]).toEqual({ x: 0.1, y: 0.26, width: 0.3, height: 0.04 });
  });

  it("enforces strict ownership guard for deleting PDF annotations", () => {
    const annotatorSrc = readFileSync(
      resolve(ROOT, "src/client/components/textbooks/PdfAnnotatorViewer.tsx"),
      "utf8",
    );
    expect(annotatorSrc).toContain("Boolean(currentUserId) && ann.userId === currentUserId");
  });
});

describe("K-12 Student & STEM Jargon Removal & Theme-Aware Contrast", () => {
  it("removes internal algorithm/library jargon from student-facing panels and STEM canvases", () => {
    const kgSrc = readFileSync(
      resolve(ROOT, "src/client/components/student/KnowledgeGraphPanel.tsx"),
      "utf8",
    );
    const progressSrc = readFileSync(
      resolve(ROOT, "src/client/components/student/StudentProgressPanel.tsx"),
      "utf8",
    );
    const overviewSrc = readFileSync(
      resolve(ROOT, "src/client/components/student/StudentOverviewPanel.tsx"),
      "utf8",
    );
    const mistakeSrc = readFileSync(
      resolve(ROOT, "src/client/components/student/MistakeNotebookPanel.tsx"),
      "utf8",
    );
    const matterSrc = readFileSync(
      resolve(ROOT, "src/client/components/stem/MatterPhysicsCanvas.tsx"),
      "utf8",
    );
    const jsxSrc = readFileSync(
      resolve(ROOT, "src/client/components/stem/JsxGraphGeometryCanvas.tsx"),
      "utf8",
    );
    const mafsSrc = readFileSync(
      resolve(ROOT, "src/client/components/stem/MafsFunctionCanvas.tsx"),
      "utf8",
    );
    const formulaSrc = readFileSync(
      resolve(ROOT, "src/client/components/stem/MathFormulaInput.tsx"),
      "utf8",
    );

    // KnowledgeGraphPanel: no BKT, DAG, P(Known), OER 许可证白名单门禁, no silent slice(0, 4) fallback
    expect(kgSrc).not.toContain("P(Known)");
    expect(kgSrc).not.toContain("有向无环图");
    expect(kgSrc).not.toContain("OER 许可证白名单门禁");
    expect(kgSrc).not.toContain("oerQuestions.slice(0, 4)");
    expect(kgSrc).toContain("graph.weakPrerequisites ?? graph.weakRootCauses");

    // StudentProgressPanel: no BKT, σ=, IQR=
    expect(progressSrc).not.toContain("(BKT)");
    expect(progressSrc).not.toContain("σ=");
    expect(progressSrc).not.toContain("IQR=");

    // StudentOverviewPanel & MistakeNotebookPanel: no student-facing FSRS strings
    expect(overviewSrc).not.toContain("FSRS spaced review");
    expect(overviewSrc).not.toContain("待 FSRS");
    expect(mistakeSrc).not.toContain("FSRS Memory Rating");
    expect(mistakeSrc).not.toContain("FSRS 记忆自评");
    expect(mistakeSrc).not.toContain("Today's FSRS");
    expect(mistakeSrc).not.toContain("(FSRS)");

    // STEM canvases: no library branding badges & MatterPhysicsCanvas reads CSS theme tokens
    expect(matterSrc).not.toContain(">Matter.js<");
    expect(matterSrc).toContain("--surface-card");
    expect(matterSrc).toContain("--chart-grid");
    expect(jsxSrc).not.toContain("JSXGraph · MIT");
    expect(mafsSrc).not.toContain(">Mafs<");
    expect(formulaSrc).not.toContain("MathLive）");
    expect(formulaSrc).not.toContain("(MathLive)");
  });
});
