import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("react-pdf", () => ({
  Document: ({ children }: { children?: unknown }) => children ?? null,
  Page: ({ pageNumber }: { pageNumber: number }) =>
    createElement("div", { "data-mock-pdf-page": pageNumber }),
  pdfjs: { GlobalWorkerOptions: { workerSrc: "" } },
}));
vi.mock("react-pdf/dist/Page/AnnotationLayer.css", () => ({}));
vi.mock("react-pdf/dist/Page/TextLayer.css", () => ({}));

import PdfAnnotatorViewer, {
  computeVisiblePageWindow,
  PDF_FULL_RENDER_THRESHOLD,
} from "../src/client/components/textbooks/PdfAnnotatorViewer";
import { TextbookLibraryPanel } from "../src/client/components/textbooks/TextbookLibraryPanel";
import { ConfirmProvider } from "../src/client/components/ui/ConfirmDialog";
import { I18nProvider } from "../src/client/i18n/context";

const ROOT = resolve(process.cwd());

describe("Textbook Workbench Convergence & Multi-Page PDF Viewer", () => {
  it("computes full page window for <= 12 pages and sliding window for large PDFs", () => {
    const small = computeVisiblePageWindow(1, 5);
    expect(Array.from(small).sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5]);

    const atThreshold = computeVisiblePageWindow(6, PDF_FULL_RENDER_THRESHOLD);
    expect(atThreshold.size).toBe(PDF_FULL_RENDER_THRESHOLD);

    const largeStart = computeVisiblePageWindow(1, 40, 2);
    expect(Array.from(largeStart).sort((a, b) => a - b)).toEqual([1, 2, 3]);

    const largeMid = computeVisiblePageWindow(15, 40, 2);
    expect(Array.from(largeMid).sort((a, b) => a - b)).toEqual([13, 14, 15, 16, 17]);

    const largeEnd = computeVisiblePageWindow(40, 40, 2);
    expect(Array.from(largeEnd).sort((a, b) => a - b)).toEqual([38, 39, 40]);
  });

  it("renders TextbookLibraryPanel with converged workbench CTA and hides full catalog modal by default", () => {
    const html = renderToStaticMarkup(
      createElement(
        I18nProvider,
        null,
        createElement(
          ConfirmProvider,
          null,
          createElement(TextbookLibraryPanel, {
            role: "teacher",
            currentUserId: "teacher-1",
          }),
        ),
      ),
    );

    expect(html).toContain('data-testid="textbook-open-catalog-modal"');
    expect(html).toContain('data-testid="textbook-workbench-search"');
    expect(html).toContain('data-testid="textbook-has-pdf-toggle"');
    expect(html).not.toContain('data-testid="textbook-catalog-modal"');
  });

  it("renders multiple page slots in PdfAnnotatorViewer when document has > 1 page", () => {
    const html = renderToStaticMarkup(
      createElement(
        I18nProvider,
        null,
        createElement(
          ConfirmProvider,
          null,
          createElement(PdfAnnotatorViewer, {
            documentId: "doc-multipage-1",
            role: "student",
            currentUserId: "stu-1",
            onClose: () => {},
            initialDetail: {
              document: {
                id: "doc-multipage-1",
                schoolId: "sch-1",
                uploaderUserId: "teacher-1",
                classId: null,
                textbookId: "tb-1",
                chapterId: null,
                r2Key: "builtin-textbooks/tb_pep_g9_math_1.pdf",
                filename: "math-grade9.pdf",
                mimeType: "application/pdf",
                fileSize: 123456,
                sourceType: "textbook",
                parseStatus: "ready",
                pageCount: 5,
                isScanned: false,
                scannedPages: [],
                outline: [],
                summaryText: "",
                wordCount: 0,
                parseError: null,
                pdfUrl: "/api/textbooks/tb_pep_g9_math_1/pdf",
                createdAt: "2026-01-01T00:00:00Z",
                updatedAt: "2026-01-01T00:00:00Z",
              },
              chunks: [],
              annotations: [],
              pdfUrl: "/api/textbooks/tb_pep_g9_math_1/pdf",
            },
          }),
        ),
      ),
    );

    expect(html).toContain('data-testid="pdf-main-scroll"');
    expect(html).toContain('data-testid="pdf-page-1"');
    expect(html).toContain('data-testid="pdf-page-2"');
    expect(html).toContain('data-testid="pdf-page-5"');
    expect(html).toContain("/ 5");
  });

  it("enforces converged workbench API loading and continuous multi-page PDF viewer invariants", () => {
    const panelSrc = readFileSync(
      resolve(ROOT, "src/client/components/textbooks/TextbookLibraryPanel.tsx"),
      "utf8",
    );
    const viewerSrc = readFileSync(
      resolve(ROOT, "src/client/components/textbooks/PdfAnnotatorViewer.tsx"),
      "utf8",
    );

    expect(panelSrc).toContain("fetchWorkbenchTextbooks(");
    expect(panelSrc).toContain("addWorkbenchTextbooks(");
    expect(panelSrc).toContain("removeWorkbenchTextbook(");
    expect(panelSrc).toContain("if (!catalogModalOpen) return;");

    expect(viewerSrc).toContain("setPdfNumPages(loadedPages)");
    expect(viewerSrc).toContain("grid-rows-[minmax(0,1fr)]");
    expect(viewerSrc).toContain("scrollToPage");
    expect(viewerSrc).toContain("data-page-surface={p}");
  });
});
