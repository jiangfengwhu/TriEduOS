import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { StudentAssignmentDetail } from "../src/shared/types";
import {
  evaluateStudentAssignmentPolicy,
  formatLatePolicyBadgeText,
  formatLatePolicyLockMessage,
  formatLateSubmissionStatusLabels,
  formatStudentDueDateTime,
} from "../src/client/lib/assignment-deadline";
import {
  buildCrossTabAutoSubmitPayload,
  collectActiveTimedQuizzes,
  deriveClockOffsetFromAssignments,
  formatCountdownClock,
  resolveTimedQuizAlertLevel,
  timedQuizDraftStorageKey,
  TimedQuizSubmissionLock,
} from "../src/client/lib/timed-quiz-guard";
import { shouldShowShortAnswerFormulaPreview } from "../src/client/components/student/StudentAssignmentsPanel";
import { insertTextAtCursor } from "../src/client/components/stem/stemWorkbenchUtils";

function makeAssignment(overrides: Partial<StudentAssignmentDetail> = {}): StudentAssignmentDetail {
  return {
    id: "asg_w25_1",
    courseId: "crs_1",
    classId: "cls_1",
    className: "八年级1班",
    classNameEn: "Grade 8 Class 1",
    courseNameZh: "数学",
    courseNameEn: "Mathematics",
    titleZh: "二次函数综合测验",
    titleEn: "Quadratic Functions Quiz",
    descriptionZh: "请写出完整解答过程",
    descriptionEn: "Show your full work",
    attachmentKey: null,
    dueAt: "2026-06-10T12:00:00.000Z",
    maxScore: 100,
    status: "published",
    assignmentType: "quiz",
    questions: [
      {
        id: "q1",
        prompt: "化简表达式",
        points: 20,
        type: "short-answer",
      },
    ],
    rubric: [],
    submissionId: null,
    submissionContent: "",
    quizAnswers: [],
    submissionAttachmentKey: null,
    submissionStatus: "pending",
    score: null,
    feedback: null,
    aiSuggestedScore: null,
    aiFeedback: null,
    submittedAt: null,
    gradedAt: null,
    startedAt: null,
    flaggedQuestionIds: [],
    isOverdue: false,
    latePolicy: "allow",
    lateWindowMinutes: 0,
    lateDeductPercent: 0,
    isLate: false,
    latePenaltyApplied: 0,
    ...overrides,
  };
}

describe("Wave 25-1: Student late policy evaluation & bilingual formatting", () => {
  const dueAt = "2026-06-10T12:00:00.000Z";
  const beforeDue = Date.parse("2026-06-10T11:30:00.000Z");
  const afterDue20m = Date.parse("2026-06-10T12:20:00.000Z");
  const afterDue90m = Date.parse("2026-06-10T13:30:00.000Z");

  it("blocks start, submit, and unsubmit for closed assignments regardless of due date", () => {
    const res = evaluateStudentAssignmentPolicy(
      makeAssignment({ status: "closed", dueAt, latePolicy: "allow" }),
      beforeDue,
    );
    expect(res.isClosed).toBe(true);
    expect(res.isLocked).toBe(true);
    expect(res.lockReason).toBe("closed");
    expect(res.canStart).toBe(false);
    expect(res.canSubmit).toBe(false);
    expect(res.canUnsubmit).toBe(false);
    expect(res.unsubmitLockReason).toBe("closed");
  });

  it("enforces block, window, deduct, and allow policies in exact parity with backend", () => {
    // block: before due -> allowed; after due -> locked
    const blockBefore = evaluateStudentAssignmentPolicy(
      makeAssignment({ dueAt, latePolicy: "block" }),
      beforeDue,
    );
    expect(blockBefore.canStart).toBe(true);
    expect(blockBefore.canSubmit).toBe(true);
    expect(blockBefore.canUnsubmit).toBe(true);

    const blockAfter = evaluateStudentAssignmentPolicy(
      makeAssignment({ dueAt, latePolicy: "block", submissionStatus: "submitted" }),
      afterDue20m,
    );
    expect(blockAfter.isLocked).toBe(true);
    expect(blockAfter.lockReason).toBe("block");
    expect(blockAfter.canStart).toBe(false);
    expect(blockAfter.canSubmit).toBe(false);
    expect(blockAfter.canUnsubmit).toBe(false);
    expect(blockAfter.unsubmitLockReason).toBe("block");

    // window (60m): within window -> allowed; past window -> locked
    const winInside = evaluateStudentAssignmentPolicy(
      makeAssignment({ dueAt, latePolicy: "window", lateWindowMinutes: 60 }),
      afterDue20m,
    );
    expect(winInside.isPastDue).toBe(true);
    expect(winInside.isLocked).toBe(false);
    expect(winInside.graceDeadlineIso).toBe("2026-06-10T13:00:00.000Z");
    expect(winInside.canStart).toBe(true);
    expect(winInside.canSubmit).toBe(true);

    const winExpired = evaluateStudentAssignmentPolicy(
      makeAssignment({
        dueAt,
        latePolicy: "window",
        lateWindowMinutes: 60,
        submissionStatus: "late",
      }),
      afterDue90m,
    );
    expect(winExpired.isLocked).toBe(true);
    expect(winExpired.lockReason).toBe("window_expired");
    expect(winExpired.canStart).toBe(false);
    expect(winExpired.canSubmit).toBe(false);
    expect(winExpired.canUnsubmit).toBe(false);
    expect(winExpired.unsubmitLockReason).toBe("window_expired");

    // deduct & allow: still open after due
    const deductAfter = evaluateStudentAssignmentPolicy(
      makeAssignment({ dueAt, latePolicy: "deduct", lateDeductPercent: 15 }),
      afterDue90m,
    );
    expect(deductAfter.isLocked).toBe(false);
    expect(deductAfter.canStart).toBe(true);
    expect(deductAfter.canSubmit).toBe(true);
    expect(deductAfter.canUnsubmit).toBe(true);

    const allowAfter = evaluateStudentAssignmentPolicy(
      makeAssignment({ dueAt, latePolicy: "allow" }),
      afterDue90m,
    );
    expect(allowAfter.isLocked).toBe(false);
    expect(allowAfter.canStart).toBe(true);
  });

  it("blocks unsubmit when a timed quiz has reached or exceeded started_at + time_limit_minutes", () => {
    const startedAt = "2026-06-10T10:00:00.000Z";
    const timedAsg = makeAssignment({
      dueAt: "2026-06-10T20:00:00.000Z",
      latePolicy: "allow",
      timeLimitMinutes: 30,
      startedAt,
      submissionStatus: "submitted",
    });

    // 29m59s elapsed -> can still unsubmit
    const active = evaluateStudentAssignmentPolicy(
      timedAsg,
      Date.parse("2026-06-10T10:29:59.000Z"),
    );
    expect(active.isTimedQuizExpired).toBe(false);
    expect(active.canUnsubmit).toBe(true);

    // Exact 30m00s boundary -> unsubmit blocked
    const exactBoundary = evaluateStudentAssignmentPolicy(
      timedAsg,
      Date.parse("2026-06-10T10:30:00.000Z"),
    );
    expect(exactBoundary.isTimedQuizExpired).toBe(true);
    expect(exactBoundary.canUnsubmit).toBe(false);
    expect(exactBoundary.unsubmitLockReason).toBe("timed_quiz_expired");
  });

  it("formats local exact minute deadlines and bilingual policy & penalty labels", () => {
    expect(formatStudentDueDateTime("2026-06-10T16:30:00Z", "zh-CN", "Asia/Shanghai")).toBe(
      "2026-06-11 00:30",
    );

    expect(formatLatePolicyBadgeText(makeAssignment({ latePolicy: "block" }), "zh-CN")).toBe(
      "禁止补交",
    );
    expect(formatLatePolicyBadgeText(makeAssignment({ latePolicy: "block" }), "en")).toBe(
      "No late submissions",
    );
    expect(
      formatLatePolicyBadgeText(
        makeAssignment({
          dueAt: "2026-06-10T12:00:00Z",
          latePolicy: "window",
          lateWindowMinutes: 45,
        }),
        "zh-CN",
        { includeGraceDeadline: true, timeZone: "Asia/Shanghai" },
      ),
    ).toBe("宽限至 2026-06-10 20:45");
    expect(
      formatLatePolicyBadgeText(
        makeAssignment({ latePolicy: "deduct", lateDeductPercent: 20 }),
        "zh-CN",
      ),
    ).toBe("迟交扣 20%");
    expect(formatLatePolicyBadgeText(makeAssignment({ latePolicy: "allow" }), "zh-CN")).toBe(
      "允许迟交",
    );

    const lateLabels = formatLateSubmissionStatusLabels(
      makeAssignment({ isLate: true, latePenaltyApplied: 12.5, submissionStatus: "graded" }),
      "zh-CN",
    );
    expect(lateLabels.lateLabel).toBe("逾期提交");
    expect(lateLabels.penaltyLabel).toBe("迟交扣分 -12.5 分");

    expect(
      formatLatePolicyLockMessage("timed_quiz_expired", makeAssignment(), "zh-CN", "unsubmit"),
    ).toContain("限时测验计时已结束");
    expect(
      formatLatePolicyLockMessage("block", makeAssignment(), "en", "start"),
    ).toContain("does not allow late attempts");
  });
});

describe("Wave 25-1: Cross-tab timed quiz guard, alerts & re-entrancy lock", () => {
  it("collects active in-progress timed quizzes sorted by soonest deadline with 5m/1m alert tiers", () => {
    const baseNow = Date.parse("2026-06-10T10:25:30.000Z");
    const quizWarn1m = makeAssignment({
      id: "asg_urgent",
      timeLimitMinutes: 30,
      startedAt: "2026-06-10T09:56:00.000Z", // expires at 10:26:00 -> 30s left
      submissionStatus: "pending",
    });
    const quizWarn5m = makeAssignment({
      id: "asg_warn5",
      timeLimitMinutes: 30,
      startedAt: "2026-06-10T09:59:30.000Z", // expires at 10:29:30 -> 240s left (4m)
      submissionStatus: "pending",
    });
    const quizSubmitted = makeAssignment({
      id: "asg_done",
      timeLimitMinutes: 30,
      startedAt: "2026-06-10T09:55:00.000Z",
      submissionStatus: "submitted",
    });
    const quizNotStarted = makeAssignment({
      id: "asg_unstarted",
      timeLimitMinutes: 30,
      startedAt: null,
      submissionStatus: "pending",
    });

    const active = collectActiveTimedQuizzes({
      assignments: [quizWarn5m, quizSubmitted, quizNotStarted, quizWarn1m],
      startedAtMap: {},
      deadlineAtMap: {},
      clockOffsetMs: 0,
      localNowMs: baseNow,
    });

    expect(active.map((e) => e.assignment.id)).toEqual(["asg_urgent", "asg_warn5"]);
    expect(active[0].remainingSec).toBe(30);
    expect(active[0].alertLevel).toBe("warn1m");
    expect(active[1].remainingSec).toBe(240);
    expect(active[1].alertLevel).toBe("warn5m");

    expect(resolveTimedQuizAlertLevel(301)).toBe("normal");
    expect(resolveTimedQuizAlertLevel(300)).toBe("warn5m");
    expect(resolveTimedQuizAlertLevel(60)).toBe("warn1m");
    expect(resolveTimedQuizAlertLevel(0)).toBe("expired");
    expect(formatCountdownClock(65)).toBe("01:05");
    expect(formatCountdownClock(3661)).toBe("01:01:01");
  });

  it("calibrates server clock offset and builds cross-tab auto-submit payload from localStorage draft", () => {
    const localNow = Date.parse("2026-06-10T10:05:00.000Z");
    const serverNow = "2026-06-10T10:00:00.000Z";
    const offset = deriveClockOffsetFromAssignments([{ serverNow }], localNow);
    expect(offset).toBe(-5 * 60_000);

    const asg = makeAssignment({ id: "asg_cross_tab" });
    const draftKey = timedQuizDraftStorageKey("stu_42", "asg_cross_tab");
    const storageMap = new Map<string, string>([
      [
        draftKey,
        JSON.stringify({
          answerText: "解：当 $x = 2$ 时取得最小值",
          quizAnswers: { q1: "答案为 $x^2 + 1$" },
          attachmentKey: null,
          flaggedIds: { q1: true },
          savedAt: "2026-06-10T10:02:00.000Z",
        }),
      ],
    ]);

    const payload = buildCrossTabAutoSubmitPayload({
      assignment: asg,
      userId: "stu_42",
      readStorage: (k) => storageMap.get(k) ?? null,
    });

    expect(payload.content).toBe("解：当 $x = 2$ 时取得最小值");
    expect(payload.quizAnswers).toEqual([{ questionId: "q1", answer: "答案为 $x^2 + 1$" }]);
    expect(payload.flaggedQuestionIds).toEqual(["q1"]);
  });

  it("prevents concurrent auto-submit and manual submit via TimedQuizSubmissionLock", () => {
    const lock = new TimedQuizSubmissionLock();
    expect(lock.tryAcquire("asg_1")).toBe(true);
    expect(lock.isLocked("asg_1")).toBe(true);
    // Second concurrent acquire for the same assignment is rejected
    expect(lock.tryAcquire("asg_1")).toBe(false);
    // Different assignment can still acquire
    expect(lock.tryAcquire("asg_2")).toBe(true);
    lock.release("asg_1");
    expect(lock.isLocked("asg_1")).toBe(false);
    expect(lock.tryAcquire("asg_1")).toBe(true);
  });
});

describe("Wave 25-1: Short-answer cursor formula insertion, preview & dark-mode MathLive CSS", () => {
  it("inserts inline formula at cursor position without overwriting existing short-answer text", () => {
    const initial = "由勾股定理得，斜边长为";
    const cursorPos = 6; // right after "由勾股定理得"
    const { nextValue, nextCursor } = insertTextAtCursor(
      initial,
      "$a^2 + b^2 = c^2$",
      cursorPos,
      cursorPos,
      { padInlineSpace: true },
    );
    expect(nextValue).toBe("由勾股定理得 $a^2 + b^2 = c^2$ ，斜边长为");
    expect(nextCursor).toBe(cursorPos + 1 + "$a^2 + b^2 = c^2$".length);

    expect(shouldShowShortAnswerFormulaPreview(nextValue)).toBe(true);
    expect(shouldShowShortAnswerFormulaPreview("\\frac{1}{2}")).toBe(true);
    expect(shouldShowShortAnswerFormulaPreview("纯文本答案 42")).toBe(false);
    expect(shouldShowShortAnswerFormulaPreview("   ")).toBe(false);
  });

  it("defines dark-mode math-field CSS custom properties and semantic theme tokens in MathFormulaInput", () => {
    const css = fs.readFileSync(path.resolve(process.cwd(), "src/client/index.css"), "utf8");
    expect(css).toContain('[data-theme="dark"] math-field');
    expect(css).toContain("--caret-color:");
    expect(css).toContain("--selection-background-color:");
    expect(css).toContain("--placeholder-color:");
    expect(css).toContain("math-field::part(virtual-keyboard-toggle)");

    const formulaInputSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/client/components/stem/MathFormulaInput.tsx"),
      "utf8",
    );
    expect(formulaInputSrc).not.toContain("bg-white");
    expect(formulaInputSrc).not.toContain("text-slate-");
    expect(formulaInputSrc).not.toContain("border-slate-");
    expect(formulaInputSrc).toContain("var(--surface-input)");
    expect(formulaInputSrc).toContain("var(--ink-primary)");
  });
});
