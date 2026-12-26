import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type {
  BatchGradeColumnPayload,
  GradebookCsvImportPreview,
  GradebookWeightConfig,
  SubmissionStatus,
  UpsertGradebookCellPayload,
} from "../src/shared/types";

const ROOT = process.cwd();

function readFile(relPath: string): string {
  return fs.readFileSync(path.resolve(ROOT, relPath), "utf8");
}

describe("Gradebook Full-Featured Ledger Upgrade", () => {
  it("supports excused status and dropLowestRules in shared TypeScript contracts", () => {
    const status: SubmissionStatus = "excused";
    expect(status).toBe("excused");

    const cfg: GradebookWeightConfig = {
      weights: { homework: 40, quiz: 20, midterm: 20, final: 20, participation: 0 },
      missingCategoryPolicy: "normalize",
      dropLowestRules: { quiz: 1 },
    };
    expect(cfg.dropLowestRules?.quiz).toBe(1);

    const cellPayload: UpsertGradebookCellPayload = {
      excused: true,
      status: "excused",
      gradeNote: "病假免评",
      notify: false,
    };
    expect(cellPayload.notify).toBe(false);

    const batchPayload: BatchGradeColumnPayload = {
      mode: "zero_missing_overdue",
      overwriteExcused: false,
      overwriteGraded: false,
      notify: false,
    };
    expect(batchPayload.mode).toBe("zero_missing_overdue");

    const preview: GradebookCsvImportPreview = {
      totalRows: 2,
      matchedStudents: 2,
      unmatchedStudents: [],
      matchedColumns: [],
      unmatchedColumns: [],
      validCellCount: 2,
      excusedCellCount: 1,
      outOfRangeWarnings: [],
      previewItems: [],
    };
    expect(preview.excusedCellCount).toBe(1);
  });

  it("removes submissionId click lock in GradebookPanel and enables blank-cell editing, EX badge, keyboard navigation, column batch menu, CSV import, and drop-lowest controls", () => {
    const src = readFile("src/client/components/teacher/GradebookPanel.tsx");

    // Must not lock cell clickability to existing submissionId
    expect(src).not.toContain("Boolean(cell?.submissionId)");

    // Blank cell direct grading & EX badge & keyboard navigation
    expect(src).toContain("gradebook-blank-cell-");
    expect(src).toContain("gradebook-cell-ex-");
    expect(src).toContain("gradebook-inline-input-");
    expect(src).toContain("handleGridInputKeyDown");
    expect(src).toContain("ArrowDown");
    expect(src).toContain("ArrowUp");
    expect(src).toContain("ArrowRight");
    expect(src).toContain("ArrowLeft");
    expect(src).toContain("upsertGradebookCellApi");

    // Column batch actions dropdown
    expect(src).toContain("gradebook-col-menu-btn-");
    expect(src).toContain("fill_default");
    expect(src).toContain("zero_missing_overdue");
    expect(src).toContain("excuse_missing");
    expect(src).toContain("GradebookBatchColumnModal");

    // CSV import wizard entry & EX export round-trip
    expect(src).toContain('data-testid="gradebook-import-csv-btn"');
    expect(src).toContain("GradebookCsvImportModal");
    expect(src).toContain('if (cell?.status === "excused") return "EX";');

    // Drop lowest N rules in Weights modal
    expect(src).toContain("gradebook-drop-lowest-");
    expect(src).toContain("dropLowestRules");
  });

  it("provides affected-count confirmation in GradebookBatchColumnModal and preview/commit validation in GradebookCsvImportModal", () => {
    const batchSrc = readFile("src/client/components/teacher/GradebookBatchColumnModal.tsx");
    expect(batchSrc).toContain("batchGradeAssignmentColumnApi");
    expect(batchSrc).toContain('data-testid="batch-column-impact-summary"');
    expect(batchSrc).toContain("overwriteExcused: false");
    expect(batchSrc).toContain("notify: false");

    const csvSrc = readFile("src/client/components/teacher/GradebookCsvImportModal.tsx");
    expect(csvSrc).toContain("previewGradebookCsvImportApi");
    expect(csvSrc).toContain("commitGradebookCsvImportApi");
    expect(csvSrc).toContain('data-testid="gradebook-csv-preview"');
    expect(csvSrc).toContain('data-testid="gradebook-csv-warnings"');
    expect(csvSrc).toContain('data-testid="gradebook-csv-commit-btn"');
  });

  it("exposes all four new ledger API helpers in src/client/lib/api.ts", () => {
    const apiSrc = readFile("src/client/lib/api.ts");
    expect(apiSrc).toContain("export function upsertGradebookCellApi");
    expect(apiSrc).toContain("export function batchGradeAssignmentColumnApi");
    expect(apiSrc).toContain("export function previewGradebookCsvImportApi");
    expect(apiSrc).toContain("export function commitGradebookCsvImportApi");
  });
});
