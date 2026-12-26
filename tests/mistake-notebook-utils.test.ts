import { describe, expect, it } from "vitest";
import {
  PRESET_ERROR_REASONS,
  clampReviewElapsedMs,
  formatElapsedDuration,
  getVisionFailureMessage,
  localizeErrorReasonTag,
  parseErrorReason,
  serializeErrorReason,
  toggleErrorReasonTag,
} from "../src/shared/mistake-utils";
import { previewMistakeSchedule } from "../src/shared/fsrs-engine";
import {
  applyDueSummaryAfterReview,
  applyDueSummaryAfterUndo,
  applyReviewStatsDelta,
  isMistakeCurrentlyDue,
  resolveImportSubmissionNotice,
  syncMistakeItemInList,
} from "../src/client/components/student/MistakeNotebookPanel";
import type {
  DueMistakesResponse,
  MistakeNotebookItem,
  MistakeReviewStats,
} from "../src/shared/types";

describe("mistake-utils error reason serialization & backward compatibility", () => {
  it("parses legacy free-text error reasons without brackets", () => {
    expect(parseErrorReason("移项时忘记变号")).toEqual({
      tags: [],
      detail: "移项时忘记变号",
    });
    expect(parseErrorReason("")).toEqual({ tags: [], detail: "" });
    expect(parseErrorReason(null)).toEqual({ tags: [], detail: "" });
  });

  it("parses single and multiple preset tag prefixes cleanly", () => {
    expect(parseErrorReason("[计算失误] 移项时忘记变号")).toEqual({
      tags: ["计算失误"],
      detail: "移项时忘记变号",
    });
    expect(parseErrorReason("[概念偏差][公式混淆] 正弦定理与余弦定理混用")).toEqual({
      tags: ["概念偏差", "公式混淆"],
      detail: "正弦定理与余弦定理混用",
    });
  });

  it("serializes tags and detail and deduplicates repeated tags", () => {
    expect(serializeErrorReason(["计算失误", "计算失误", "审题遗漏"], "漏看单位")).toBe(
      "[计算失误][审题遗漏] 漏看单位",
    );
    expect(serializeErrorReason(["概念偏差"], "")).toBe("[概念偏差]");
    expect(serializeErrorReason([], "仅自定义说明")).toBe("仅自定义说明");
  });

  it("toggles preset tags on and off while preserving free-text notes", () => {
    const step1 = toggleErrorReasonTag("忘记开方取正负", "计算失误");
    expect(step1).toBe("[计算失误] 忘记开方取正负");

    const step2 = toggleErrorReasonTag(step1, "审题遗漏");
    expect(step2).toBe("[计算失误][审题遗漏] 忘记开方取正负");

    const step3 = toggleErrorReasonTag(step2, "计算失误");
    expect(step3).toBe("[审题遗漏] 忘记开方取正负");

    const step4 = toggleErrorReasonTag(step3, "审题遗漏");
    expect(step4).toBe("忘记开方取正负");
  });

  it("localizes all 5 K12 preset error reason tags in zh-CN and en", () => {
    expect(PRESET_ERROR_REASONS).toHaveLength(5);
    expect(localizeErrorReasonTag("概念偏差", "zh-CN")).toBe("概念偏差");
    expect(localizeErrorReasonTag("概念偏差", "en")).toBe("Concept Gap");
    expect(localizeErrorReasonTag("自定义标签", "en")).toBe("自定义标签");
  });
});

describe("mistake-utils review elapsed timing & vision error messages", () => {
  it("clamps elapsedMs safely within [200ms, 5min]", () => {
    expect(clampReviewElapsedMs(-100)).toBe(500);
    expect(clampReviewElapsedMs(50)).toBe(200);
    expect(clampReviewElapsedMs(12_345)).toBe(12_345);
    expect(clampReviewElapsedMs(999_999)).toBe(300_000);
  });

  it("formats elapsed duration clearly in zh-CN and en", () => {
    expect(formatElapsedDuration(0, "zh-CN")).toBe("0 秒");
    expect(formatElapsedDuration(4500, "zh-CN")).toBe("4.5 秒");
    expect(formatElapsedDuration(4500, "en")).toBe("4.5s");
    expect(formatElapsedDuration(75_000, "zh-CN")).toBe("1 分 15 秒");
    expect(formatElapsedDuration(75_000, "en")).toBe("1m 15s");
  });

  it("maps vision failure reason codes to clear bilingual guidance", () => {
    expect(getVisionFailureMessage("VISION_NOT_CONFIGURED", "zh-CN")).toContain("AI 设置");
    expect(getVisionFailureMessage("IMAGE_TOO_LARGE", "zh-CN")).toContain("6 MB");
    expect(getVisionFailureMessage("VISION_TIMEOUT", "zh-CN")).toContain("20 秒");
    expect(getVisionFailureMessage("VISION_HTTP_429", "en")).toContain("429");
    expect(getVisionFailureMessage("VISION_HTTP_503", "zh-CN")).toContain("HTTP 503");
  });

  it("computes 4-level FSRS schedule previews for pure-photo cards without prior state", () => {
    const previews = previewMistakeSchedule({}, new Date("2026-04-01T00:00:00Z"));
    expect(previews[1].intervalLabelZh).toBeTruthy();
    expect(previews[2].intervalLabelZh).toBeTruthy();
    expect(previews[3].intervalLabelZh).toBeTruthy();
    expect(previews[4].intervalLabelZh).toBeTruthy();
  });
});

function makeMistakeItem(
  id: string,
  overrides: Partial<MistakeNotebookItem> = {},
): MistakeNotebookItem {
  return {
    id,
    studentUserId: "stu_1",
    classId: null,
    courseId: null,
    assignmentId: null,
    submissionId: null,
    subject: "数学",
    knowledgePoint: "二次函数",
    questionText: `题干 ${id}`,
    studentAnswer: "x=1",
    correctAnswer: "x=2",
    errorReason: "计算失误",
    difficulty: "medium",
    masteryStatus: "unmastered",
    notes: "",
    sourceType: "manual",
    practiceCount: 0,
    lastPracticedAt: null,
    dueAt: "2026-12-20T00:00:00.000Z",
    createdAt: "2026-12-19T00:00:00.000Z",
    updatedAt: "2026-12-19T00:00:00.000Z",
    ...overrides,
  };
}

describe("MistakeNotebookPanel state & count synchronization", () => {
  it("decrements and restores totalDue incrementally on 20-item page with 35 total due", () => {
    const pageItems = Array.from({ length: 20 }, (_, i) => makeMistakeItem(`mst_${i + 1}`));
    const initialSummary: DueMistakesResponse = {
      items: pageItems,
      dueMistakes: pageItems,
      dueCount: 35,
      totalDue: 35,
      totalCount: 50,
      reviewedToday: 2,
    };

    const ratedCard = makeMistakeItem("mst_1", {
      masteryStatus: "reviewing",
      dueAt: "2026-12-28T00:00:00.000Z",
    });

    // 非重排评分：totalDue 从 35 递减为 34，而非跌落为单页长度 19
    const afterReview = applyDueSummaryAfterReview(initialSummary, {
      mistakeId: "mst_1",
      optimisticCard: ratedCard,
      reQueued: false,
      wasInDueQueue: true,
    });
    expect(afterReview?.items).toHaveLength(19);
    expect(afterReview?.totalDue).toBe(34);
    expect(afterReview?.dueCount).toBe(34);
    expect(afterReview?.reviewedToday).toBe(3);

    // 撤回评分：totalDue 从 34 恢复为 35
    const afterUndo = applyDueSummaryAfterUndo(afterReview, {
      restored: pageItems[0],
      reQueued: false,
      wasInDueQueue: true,
    });
    expect(afterUndo?.items).toHaveLength(20);
    expect(afterUndo?.items[0].id).toBe("mst_1");
    expect(afterUndo?.totalDue).toBe(35);
    expect(afterUndo?.dueCount).toBe(35);
    expect(afterUndo?.reviewedToday).toBe(2);
  });

  it("keeps totalDue unchanged on re-queued Again rating and non-due card review in All view", () => {
    const pageItems = Array.from({ length: 20 }, (_, i) => makeMistakeItem(`mst_${i + 1}`));
    const initialSummary: DueMistakesResponse = {
      items: pageItems,
      dueMistakes: pageItems,
      dueCount: 35,
      totalDue: 35,
      totalCount: 50,
      reviewedToday: 1,
    };

    // 沉浸模式下评为重来（reQueued = true）：总数保持 35，撤回后仍保持 35
    const afterAgain = applyDueSummaryAfterReview(initialSummary, {
      mistakeId: "mst_1",
      optimisticCard: makeMistakeItem("mst_1", { practiceCount: 1 }),
      reQueued: true,
      wasInDueQueue: true,
    });
    expect(afterAgain?.totalDue).toBe(35);
    expect(afterAgain?.items).toHaveLength(20);

    const afterUndoAgain = applyDueSummaryAfterUndo(afterAgain, {
      restored: pageItems[0],
      reQueued: true,
      wasInDueQueue: true,
    });
    expect(afterUndoAgain?.totalDue).toBe(35);

    // 全部错题视图中评分一道未到期的错题（wasInDueQueue = false）：不得误扣减 totalDue
    const futureCard = makeMistakeItem("mst_future", {
      dueAt: "2027-01-10T00:00:00.000Z",
    });
    expect(isMistakeCurrentlyDue(futureCard, new Date("2026-12-25T12:00:00Z").getTime())).toBe(false);
    expect(
      isMistakeCurrentlyDue(
        makeMistakeItem("mst_mastered", { masteryStatus: "mastered", dueAt: "2026-12-01T00:00:00Z" }),
        new Date("2026-12-25T12:00:00Z").getTime(),
      ),
    ).toBe(false);

    const afterFutureReview = applyDueSummaryAfterReview(initialSummary, {
      mistakeId: "mst_future",
      optimisticCard: futureCard,
      reQueued: false,
      wasInDueQueue: false,
    });
    expect(afterFutureReview?.totalDue).toBe(35);
    expect(afterFutureReview?.dueCount).toBe(35);

    const afterFutureUndo = applyDueSummaryAfterUndo(afterFutureReview, {
      restored: futureCard,
      reQueued: false,
      wasInDueQueue: false,
    });
    expect(afterFutureUndo?.totalDue).toBe(35);
    expect(afterFutureUndo?.items).toHaveLength(20);
  });

  it("synchronizes last7Days today bar count with floor 0 and skips empty or mismatched dates safely", () => {
    const baseStats: MistakeReviewStats = {
      reviewedToday: 2,
      ratingDistributionToday: { again: 0, hard: 1, good: 1, easy: 0 },
      avgElapsedMsToday: 4000,
      streakDays: 3,
      last7Days: [
        { date: "2026-12-24", count: 4 },
        { date: "2026-12-25", count: 2 },
      ],
    };

    const incremented = applyReviewStatsDelta(baseStats, 3, 1, 7000, "2026-12-25");
    expect(incremented.reviewedToday).toBe(3);
    expect(incremented.last7Days[1].count).toBe(3);
    expect(incremented.last7Days[0].count).toBe(4);

    // 撤回递减且下限为 0
    const decremented = applyReviewStatsDelta(
      { ...baseStats, reviewedToday: 0, last7Days: [{ date: "2026-12-25", count: 0 }] },
      3,
      -1,
      4000,
      "2026-12-25",
    );
    expect(decremented.reviewedToday).toBe(0);
    expect(decremented.last7Days[0].count).toBe(0);

    // 跨午夜日期不匹配时安全跳过数组修改
    const midnightSkipped = applyReviewStatsDelta(baseStats, 4, 1, 3000, "2026-12-26");
    expect(midnightSkipped.reviewedToday).toBe(3);
    expect(midnightSkipped.last7Days[1].count).toBe(2);

    // last7Days 为空时安全跳过
    const emptySkipped = applyReviewStatsDelta({ ...baseStats, last7Days: [] }, 4, 1, 3000, "2026-12-25");
    expect(emptySkipped.last7Days).toEqual([]);
  });

  it("replaces edited mistake immediately inside immersiveQueue", () => {
    const q = [makeMistakeItem("mst_1"), makeMistakeItem("mst_2")];
    const updated = makeMistakeItem("mst_1", {
      questionText: "修正后的题干",
      notes: "新增详细解析",
    });
    const next = syncMistakeItemInList(q, updated);
    expect(next[0].questionText).toBe("修正后的题干");
    expect(next[0].notes).toBe("新增详细解析");
    expect(next[1].id).toBe("mst_2");
  });

  it("returns bilingual zero-mistake notice when createdCount === 0 without touching global i18n", () => {
    const messages = {
      importDuplicateNotice: "已导入过",
      importSplitNotice: "共拆题导入 {count} 道错题",
      mistakeImportedSuccess: "已收录 1 道错题",
    };
    expect(resolveImportSubmissionNotice({ createdCount: 0 }, "zh-CN", messages)).toBe(
      "该作业无错题需收录",
    );
    expect(resolveImportSubmissionNotice({ createdCount: 0 }, "en", messages)).toBe(
      "No mistakes to import from this assignment",
    );
    expect(
      resolveImportSubmissionNotice({ alreadyImported: true, createdCount: 0 }, "zh-CN", messages),
    ).toBe("已导入过");
    expect(resolveImportSubmissionNotice({ createdCount: 3 }, "zh-CN", messages)).toBe(
      "共拆题导入 3 道错题",
    );
    expect(resolveImportSubmissionNotice({ createdCount: 1 }, "zh-CN", messages)).toBe(
      "已收录 1 道错题",
    );
  });
});
