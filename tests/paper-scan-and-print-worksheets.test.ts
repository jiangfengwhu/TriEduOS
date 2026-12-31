import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { MistakeNotebookItem } from "../src/shared/types";
import {
  PAPER_SCAN_POLL_INTERVAL_MS,
  PAPER_SCAN_POLL_MAX_CONSECUTIVE_FAILURES,
  PAPER_SCAN_POLL_TIMEOUT_MS,
  WORKSHEET_BACKFILL_RATING_OPTIONS,
  canConfirmPaperScanBatch,
  computePaperScanPollDelayMs,
  filterMistakesForWorksheetPreset,
  filterServerWorksheetBatches,
  isLocalWorksheetBatch,
  isPaperScanBatchProcessing,
  isPdfScanPage,
  mistakeItemToWorksheetSnapshot,
  pickRecoverablePaperScanBatch,
  type PaperScanBatchRecord,
  type PrintWorksheetBatchRecord,
} from "../src/client/lib/paper-scan-worksheet-api";

const ROOT = resolve(process.cwd());

const sampleMistakes: MistakeNotebookItem[] = [
  {
    id: "mst_due_1",
    studentUserId: "stu_1",
    classId: null,
    courseId: null,
    assignmentId: null,
    submissionId: null,
    subject: "数学",
    knowledgePoint: "二次函数顶点式",
    questionText: "求抛物线 y = x^2 - 4x + 3 的顶点坐标",
    studentAnswer: "(-2, -1)",
    correctAnswer: "(2, -1)",
    errorReason: "配方法符号相反",
    difficulty: "medium",
    masteryStatus: "unmastered",
    practiceCount: 0,
    lastPracticedAt: null,
    notes: "",
    sourceType: "submission",
    dueAt: "2026-12-26T08:00:00.000Z",
    createdAt: "2026-12-24T08:00:00.000Z",
    updatedAt: "2026-12-25T08:00:00.000Z",
  },
  {
    id: "mst_future_2",
    studentUserId: "stu_1",
    classId: null,
    courseId: null,
    assignmentId: null,
    submissionId: null,
    subject: "物理",
    knowledgePoint: "阿基米德原理",
    questionText: "浸没在水中的金属块排开水的体积为 200cm^3，求浮力",
    studentAnswer: "20N",
    correctAnswer: "2N",
    errorReason: "单位换算漏掉 10^-6",
    difficulty: "easy",
    masteryStatus: "reviewing",
    practiceCount: 1,
    lastPracticedAt: "2026-12-25T08:00:00.000Z",
    notes: "",
    sourceType: "manual",
    dueAt: "2026-12-30T08:00:00.000Z",
    createdAt: "2026-12-22T08:00:00.000Z",
    updatedAt: "2026-12-25T08:00:00.000Z",
  },
  {
    id: "mst_mastered_3",
    studentUserId: "stu_1",
    classId: null,
    courseId: null,
    assignmentId: null,
    submissionId: null,
    subject: "数学",
    knowledgePoint: "勾股定理",
    questionText: "直角边为 3 和 4 的直角三角形斜边长",
    studentAnswer: "7",
    correctAnswer: "5",
    errorReason: "忘记开方",
    difficulty: "easy",
    masteryStatus: "mastered",
    practiceCount: 3,
    lastPracticedAt: "2026-12-26T08:00:00.000Z",
    notes: "",
    sourceType: "manual",
    dueAt: "2027-01-10T08:00:00.000Z",
    createdAt: "2026-12-20T08:00:00.000Z",
    updatedAt: "2026-12-26T08:00:00.000Z",
  },
];

describe("纸质作业批量扫卷归档与跨角色可打印错题巩固卷闭环", () => {
  it("按今日到期 / 本周未掌握 / 全部未掌握准确筛选待打印错题", () => {
    const now = new Date("2026-12-27T10:00:00.000Z");

    const due = filterMistakesForWorksheetPreset(sampleMistakes, "due_today", now);
    expect(due.map((m) => m.id)).toEqual(["mst_due_1"]);

    const weekUnmastered = filterMistakesForWorksheetPreset(sampleMistakes, "week_unmastered", now);
    expect(weekUnmastered.map((m) => m.id)).toEqual(["mst_due_1", "mst_future_2"]);

    const allUnmastered = filterMistakesForWorksheetPreset(sampleMistakes, "all_unmastered", now);
    expect(allUnmastered.map((m) => m.id)).toEqual(["mst_due_1", "mst_future_2"]);
  });

  it("错题快照映射与四档纸面重做评分选项完整且无技术黑话", () => {
    const snap = mistakeItemToWorksheetSnapshot(sampleMistakes[0]);
    expect(snap.id).toBe("mst_due_1");
    expect(snap.mistakeId).toBe("mst_due_1");
    expect(snap.correctAnswer).toBe("(2, -1)");
    expect(snap.errorReason).toBe("配方法符号相反");

    expect(WORKSHEET_BACKFILL_RATING_OPTIONS.map((o) => o.rating)).toEqual([1, 2, 3, 4]);
    for (const opt of WORKSHEET_BACKFILL_RATING_OPTIONS) {
      expect(opt.label.length).toBeGreaterThan(0);
      expect(opt.hint).not.toMatch(/FSRS|BKT|DAG|R2|D1/i);
    }
  });

  it("A4 打印 CSS 具备防跨页截断、独立答案物理分页及 TeacherAssignmentsView 评论开关重置修复", () => {
    const css = readFileSync(resolve(ROOT, "src/client/styles/tri-edu-theme.css"), "utf8");
    expect(css).toContain(".worksheet-question-item");
    expect(css).toContain("break-inside: avoid");
    expect(css).toContain(".worksheet-answer-sheet");
    expect(css).toContain("break-before: page");
    expect(css).toContain("body.printing-worksheet");

    const teacherAssignmentsSrc = [
      readFileSync(
        resolve(ROOT, "src/client/features/teacher/TeacherAssignmentsView.tsx"),
        "utf8",
      ),
      readFileSync(
        resolve(ROOT, "src/client/features/teacher/TeacherAssignmentEditorDrawer.tsx"),
        "utf8",
      ),
    ].join("\n");
    expect(teacherAssignmentsSrc).toContain("setEditingAsg(null);\n      setFormAllowComments(true);");
    expect(teacherAssignmentsSrc).toContain("PaperScanArchiveDialog");
    expect(teacherAssignmentsSrc).toContain("PrintableWorksheetDialog");
  });

  it("扫卷批次支持 processing 异步状态：处理中禁用归档确认按钮并自动轮询进度", () => {
    const processingBatch: Pick<PaperScanBatchRecord, "status"> = { status: "processing" };
    const draftBatch: Pick<PaperScanBatchRecord, "status"> = { status: "draft" };

    expect(PAPER_SCAN_POLL_INTERVAL_MS).toBeGreaterThanOrEqual(500);
    expect(isPaperScanBatchProcessing(processingBatch)).toBe(true);
    expect(isPaperScanBatchProcessing(draftBatch)).toBe(false);
    expect(isPaperScanBatchProcessing(null)).toBe(false);

    // processing 状态下即使已有预匹配页，也必须禁用确认归档按钮
    expect(canConfirmPaperScanBatch({ batch: processingBatch }, 10, false)).toBe(false);
    // 识别完成转为 draft 且存在可归属页时允许确认归档
    expect(canConfirmPaperScanBatch({ batch: draftBatch }, 10, false)).toBe(true);
    // 无可归属页或正在归档中均禁用
    expect(canConfirmPaperScanBatch({ batch: draftBatch }, 0, false)).toBe(false);
    expect(canConfirmPaperScanBatch({ batch: draftBatch }, 10, true)).toBe(false);

    const dialogSrc = readFileSync(
      resolve(ROOT, "src/client/features/teacher/PaperScanArchiveDialog.tsx"),
      "utf8",
    );
    expect(dialogSrc).toContain("getPaperScanBatchApi");
    expect(dialogSrc).toContain("paper-scan-processing-banner");
    expect(dialogSrc).toContain("canConfirmPaperScanBatch");
    expect(dialogSrc).toContain("isPaperScanBatchProcessing");
    expect(dialogSrc).not.toContain("animate-pulse");
  });

  it("扫卷轮询退避、失败上限、总超时与历史批次恢复挑选逻辑正确", () => {
    expect(PAPER_SCAN_POLL_MAX_CONSECUTIVE_FAILURES).toBe(3);
    expect(PAPER_SCAN_POLL_TIMEOUT_MS).toBe(180_000);

    expect(computePaperScanPollDelayMs(0)).toBe(PAPER_SCAN_POLL_INTERVAL_MS);
    expect(computePaperScanPollDelayMs(1)).toBe(PAPER_SCAN_POLL_INTERVAL_MS * 2);
    expect(computePaperScanPollDelayMs(2)).toBe(PAPER_SCAN_POLL_INTERVAL_MS * 4);
    expect(computePaperScanPollDelayMs(10)).toBeLessThanOrEqual(12_000);

    const makeBatch = (
      id: string,
      status: PaperScanBatchRecord["status"],
      updatedAt: string,
    ): PaperScanBatchRecord => ({
      id,
      schoolId: "sch_1",
      classId: "cls_1",
      assignmentId: "asg_1",
      teacherUserId: "tch_1",
      status,
      totalPages: 10,
      matchedCount: 4,
      archivedCount: 0,
      ocrMode: "vision",
      createdAt: updatedAt,
      updatedAt,
    });

    // 仅恢复 processing 或 draft，忽略 archived / completed，并选最新一条
    const batches = [
      makeBatch("b_archived", "archived", "2026-12-27T12:00:00.000Z"),
      makeBatch("b_old_draft", "draft", "2026-12-27T09:00:00.000Z"),
      makeBatch("b_latest_proc", "processing", "2026-12-27T11:00:00.000Z"),
      makeBatch("b_completed", "completed", "2026-12-27T13:00:00.000Z"),
    ];
    expect(pickRecoverablePaperScanBatch(batches)?.id).toBe("b_latest_proc");
    expect(
      pickRecoverablePaperScanBatch([
        makeBatch("b_done", "archived", "2026-12-27T12:00:00.000Z"),
      ]),
    ).toBeNull();
  });

  it("扫描页 PDF/图片识别与离线本地巩固卷批次过滤逻辑准确", () => {
    expect(isPdfScanPage({ contentType: "application/pdf", filename: "scan.bin" })).toBe(true);
    expect(isPdfScanPage({ contentType: "application/octet-stream", filename: "答卷.PDF" })).toBe(true);
    expect(isPdfScanPage({ contentType: "image/jpeg", filename: "scan_001.jpg" })).toBe(false);

    const makeWs = (id: string, studentUserId: string | null): PrintWorksheetBatchRecord => ({
      id,
      batchCode: `PW-${id}`,
      schoolId: "sch_1",
      creatorUserId: "stu_1",
      creatorRole: "student",
      scopeType: "student_mistakes",
      classId: null,
      studentUserId,
      title: "错题巩固卷",
      includeAnswerSheet: true,
      blankHeightMm: 36,
      mistakeIds: ["m1"],
      items: [],
      backfillStatus: "pending",
      backfilledCount: 0,
      createdAt: "2026-12-27T08:00:00.000Z",
      updatedAt: "2026-12-27T08:00:00.000Z",
    });

    const localBatch = makeWs("local_1735286400000", "stu_1");
    const serverBatch = makeWs("pwb_1001", "stu_1");
    const classBatch = makeWs("pwb_class_1", null);

    expect(isLocalWorksheetBatch(localBatch)).toBe(true);
    expect(isLocalWorksheetBatch(serverBatch)).toBe(false);
    expect(isLocalWorksheetBatch(null)).toBe(false);

    const filtered = filterServerWorksheetBatches([localBatch, serverBatch, classBatch]);
    expect(filtered.map((b) => b.id)).toEqual(["pwb_1001"]);
  });

  it("PaperScanArchiveDialog 具备缩略图原图灯箱、拖拽上传、切作业重置、历史批次恢复、退避重试与处理中禁用归属", () => {
    const src = readFileSync(
      resolve(ROOT, "src/client/features/teacher/PaperScanArchiveDialog.tsx"),
      "utf8",
    );
    // 原图缩略图与灯箱（含懒加载、放大与 90 度旋转、PDF 新标签页预览）
    expect(src).toContain('buildStorageDownloadUrl(page.fileKey, "inline")');
    expect(src).toContain('loading="lazy"');
    expect(src).toContain("paper-scan-lightbox-dialog");
    expect(src).toContain("paper-scan-lightbox-zoom-btn");
    expect(src).toContain("paper-scan-lightbox-rotate-btn");
    expect(src).toContain("isPdfScanPage");
    // 轮询失败上限、退避、超时与重试横幅
    expect(src).toContain("PAPER_SCAN_POLL_MAX_CONSECUTIVE_FAILURES");
    expect(src).toContain("PAPER_SCAN_POLL_TIMEOUT_MS");
    expect(src).toContain("computePaperScanPollDelayMs");
    expect(src).toContain("paper-scan-poll-error-banner");
    expect(src).toContain("立即重试");
    // 历史批次恢复与拖拽上传
    expect(src).toContain("listPaperScanBatchesApi");
    expect(src).toContain("pickRecoverablePaperScanBatch");
    expect(src).toContain("onDragEnter={handleDragEnter}");
    expect(src).toContain("onDragOver={handleDragOver}");
    expect(src).toContain("onDragLeave={handleDragLeave}");
    expect(src).toContain("onDrop={handleDrop}");
    // 处理中禁用归属 Select 与不确定态进度条（不再计算 matchedCount/pages.length 百分比）
    expect(src).toContain("disabled={isProcessing}");
    expect(src).toContain("paper-scan-indeterminate-bar");
    expect(src).toContain("当前已匹配 {detail.batch.matchedCount} / {detail.pages.length} 页");
    expect(src).not.toContain("progressPercent");
  });

  it("PrintableWorksheetDialog / WorksheetBackfillDialog 与调用方修复编辑态重置、事件驱动打印清理与离线隔离", () => {
    const printSrc = readFileSync(
      resolve(ROOT, "src/client/features/shared/PrintableWorksheetDialog.tsx"),
      "utf8",
    );
    // 仅在 open 由 false -> true 时初始化，不依赖不稳定 items 引用
    expect(printSrc).toContain("prevOpenRef");
    expect(printSrc).toContain("latestDefaultsRef");
    expect(printSrc).not.toContain("}, [open, defaultTitle, items]);");
    // 移除 1200ms 硬编码定时器，改用 matchMedia("print") + afterprint + 卸载清理
    expect(printSrc).not.toContain("1200");
    expect(printSrc).toContain('window.matchMedia("print")');
    expect(printSrc).toContain("afterprint");
    expect(printSrc).toContain("cleanupPrintMode");
    // 离线 local_ 批次隔离
    expect(printSrc).toContain("isLocalWorksheetBatch");
    expect(printSrc).toContain("worksheet-offline-notice");
    expect(printSrc).toContain("activeBatch && !isOfflineBatch && onOpenBackfill");

    const backfillSrc = readFileSync(
      resolve(ROOT, "src/client/features/shared/WorksheetBackfillDialog.tsx"),
      "utf8",
    );
    expect(backfillSrc).toContain("filterServerWorksheetBatches");
    expect(backfillSrc).toContain("isLocalWorksheetBatch");
    expect(backfillSrc).toContain("backfill-load-error");
    expect(backfillSrc).toContain("重试加载");

    const lessonPrepSrc = readFileSync(
      resolve(ROOT, "src/client/features/teacher/TeacherLessonPrepView.tsx"),
      "utf8",
    );
    expect(lessonPrepSrc).toContain("const classWorksheetItems = useMemo");
    expect(lessonPrepSrc).toContain("items={classWorksheetItems}");

    const studentMistakesSrc = readFileSync(
      resolve(ROOT, "src/client/features/student/StudentMistakesView.tsx"),
      "utf8",
    );
    expect(studentMistakesSrc).toContain("const studentWorksheetItems = useMemo");
    expect(studentMistakesSrc).toContain("items={studentWorksheetItems}");
  });
});
