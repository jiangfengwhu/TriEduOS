import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

function readClientFile(relPath: string): string {
  return readFileSync(resolve(process.cwd(), relPath), "utf8");
}

describe("Teacher workbench render isolation & concurrency contracts", () => {
  it("use-media-query initializes synchronously from matchMedia and cleans up change listener", () => {
    const src = readClientFile("src/client/hooks/use-media-query.ts");
    expect(src).toContain("useState<boolean>(() => getMediaQueryMatches(query))");
    expect(src).toContain('mql.addEventListener("change", onChange)');
    expect(src).toContain('mql.removeEventListener("change", onChange)');
  });

  it("TeacherAssignmentsView single-mounts grading workbench via useMediaQuery and isolates memoized subtrees", () => {
    const src = [
      readClientFile("src/client/features/teacher/TeacherAssignmentsView.tsx"),
      readClientFile("src/client/features/teacher/TeacherRedPenGradingPanel.tsx"),
      readClientFile("src/client/features/teacher/TeacherAssignmentEditorDrawer.tsx"),
    ].join("\n");

    // Conditional single-mount desktop vs mobile layout
    expect(src).toContain('useMediaQuery("(min-width: 1024px)")');
    expect(src).toContain("isDesktopSplit ? (");
    expect(src).not.toContain('<div className="hidden lg:block">\n              <ResizablePanelGroup');

    // Memoized subcomponents isolating list cards, grading right-pane, and create/edit drawer
    expect(src).toContain("const AssignmentCard = memo(function AssignmentCard(");
    expect(src).toContain("const RedPenGradingPanel = memo(function RedPenGradingPanel(");
    expect(src).toContain("const AssignmentEditorDrawer = memo(function AssignmentEditorDrawer(");

    // Draft continuity across desktop/mobile breakpoint switch
    expect(src).toContain("gradingDraftCacheRef");

    // Batch AI pre-grade uses bounded concurrency + AbortController
    expect(src).toContain("runWithConcurrency");
    expect(src).toContain("batchPreGradeAbortRef");
    expect(src).toContain("new AbortController()");
  });

  it("TeacherAttendanceTimetableView uses O(1) Map indexes, singleton PopoverAnchor, memoized student cards, and targeted leave refresh", () => {
    const src = readClientFile("src/client/features/teacher/TeacherAttendanceTimetableView.tsx");

    // Pre-indexed Maps for timetable cells and overrides
    expect(src).toContain("slotByCellKey");
    expect(src).toContain("overrideBySlotId");
    expect(src).toContain("new Map<string, TimetableSlot>()");
    expect(src).toContain("new Map<string, TimetableDateOverride>()");

    // Singleton Popover + PopoverAnchor virtualRef outside the 50-cell grid
    const popoverMatches = src.match(/<Popover\b/g) ?? [];
    expect(popoverMatches).toHaveLength(1);
    expect(src).toContain("<PopoverAnchor virtualRef={popoverAnchorRef} />");
    expect(src).toContain("const TimetableCellPopoverForm = memo(");
    expect(src).toContain("const AttendanceStudentCard = memo(");

    // Batch leave review uses bounded concurrency and targeted refresh instead of loadAll
    expect(src).toContain("runWithConcurrency");
    expect(src).toContain("refreshAfterLeaveBatchCommit");
    const commitLeaveIdx = src.indexOf("const commitLeaveBatch =");
    const commitLeaveEnd = src.indexOf("const flushAllPendingLeaveBatches =", commitLeaveIdx);
    expect(commitLeaveIdx).toBeGreaterThan(-1);
    expect(commitLeaveEnd).toBeGreaterThan(commitLeaveIdx);
    const commitLeaveBlock = src.slice(commitLeaveIdx, commitLeaveEnd);
    expect(commitLeaveBlock).not.toContain("loadAll(");
    expect(commitLeaveBlock).toContain("refreshAfterLeaveBatchCommit");
  });

  it("TeacherGradebookView memoizes cells, rows, and BarChart distribution card, sinks cell draft state, and batches draft release concurrently", () => {
    const src = readClientFile("src/client/features/teacher/TeacherGradebookView.tsx");

    expect(src).toContain("const GradebookCell = memo(function GradebookCell(");
    expect(src).toContain("const GradebookRow = memo(function GradebookRow(");
    expect(src).toContain("const GradebookDistributionCard = memo(function GradebookDistributionCard(");

    // Draft input state sunk into GradebookCell while parent tracks activeCellKey
    expect(src).toContain("const [draftValue, setDraftValue] = useState");
    expect(src).toContain("const [activeCellKey, setActiveCellKey] = useState");
    expect(src).toContain("savingByStudentMap");

    // Batch release uses bounded concurrency + AbortController
    expect(src).toContain("runWithConcurrency");
    expect(src).toContain("releaseAbortRef");
  });

  it("PaperScanArchiveDialog uses bounded concurrency 4 with AbortController and progress tracking", () => {
    const src = readClientFile("src/client/features/teacher/PaperScanArchiveDialog.tsx");

    expect(src).toContain("runWithConcurrency");
    expect(src).toContain("concurrency: 4");
    expect(src).toContain("uploadAbortRef");
    expect(src).toContain("uploadProgress");
  });

  it("api.ts exposes optional AbortSignal passthrough on batch-invoked teacher endpoints", () => {
    const src = readClientFile("src/client/lib/api.ts");

    expect(src).toMatch(/requestAIGradeSuggestion\([^)]*signal\?:\s*AbortSignal/s);
    expect(src).toMatch(/releaseAssignmentGrades\([^)]*signal\?:\s*AbortSignal/s);
    expect(src).toMatch(/reviewClassLeaveRequestApi\([^)]*signal\?:\s*AbortSignal/s);
  });
});
