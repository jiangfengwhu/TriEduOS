import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { MistakeNotebookItem } from "../src/shared/types";
import {
  PAPER_SCAN_POLL_INTERVAL_MS,
  WORKSHEET_BACKFILL_RATING_OPTIONS,
  canConfirmPaperScanBatch,
  filterMistakesForWorksheetPreset,
  isPaperScanBatchProcessing,
  mistakeItemToWorksheetSnapshot,
  type PaperScanBatchRecord,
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

    const teacherAssignmentsSrc = readFileSync(
      resolve(ROOT, "src/client/features/teacher/TeacherAssignmentsView.tsx"),
      "utf8",
    );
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
});
