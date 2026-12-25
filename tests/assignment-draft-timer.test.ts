import { describe, expect, it } from "vitest";
import {
  buildAutoSubmitPayload,
  computeClockOffsetMs,
  computeDeadlineMs,
  computeRemainingSeconds,
  isAssignmentDraftDirty,
  isNonRetryableAutoSubmitError,
  mergeFlaggedIds,
  resolveDraftHydration,
} from "../src/client/lib/assignment-draft-timer";
import type { StudentAssignmentDetail } from "../src/shared/types";

function makeBaseAssignment(
  overrides: Partial<StudentAssignmentDetail> = {},
): StudentAssignmentDetail {
  return {
    id: "asg_1",
    courseId: "crs_1",
    classId: "cls_1",
    className: "八年级1班",
    classNameEn: "Grade 8 Class 1",
    courseNameZh: "数学",
    courseNameEn: "Mathematics",
    titleZh: "二次函数测验",
    titleEn: "Quadratic Quiz",
    descriptionZh: "请完成以下题目",
    descriptionEn: "Complete the following questions",
    attachmentKey: null,
    dueAt: "2026-06-10T12:00:00.000Z",
    maxScore: 100,
    status: "published",
    assignmentType: "quiz",
    questions: [
      {
        id: "q1",
        prompt: "1+1=?",
        points: 10,
        type: "multiple-choice",
        options: ["A. 1", "B. 2"],
      },
      {
        id: "q2",
        prompt: "写出推导过程",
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
    ...overrides,
  };
}

describe("assignment-draft-timer: Draft Hydration & attachmentTouched", () => {
  it("restores an attachment-only local draft and sets attachmentTouched = true", () => {
    const asg = makeBaseAssignment({
      submissionContent: "",
      submissionAttachmentKey: null,
    });
    const rawDraft = JSON.stringify({
      answerText: "",
      quizAnswers: {},
      attachmentKey: "homework/asg_1/photo.png",
      savedAt: "2026-06-01T08:00:00.000Z",
    });

    const res = resolveDraftHydration(asg, rawDraft);
    expect(res.restored).toBe(true);
    expect(res.attachmentKey).toBe("homework/asg_1/photo.png");
    expect(res.attachmentTouched).toBe(true);
    expect(res.draftSavedAt).toBe("2026-06-01T08:00:00.000Z");
  });

  it("restores a draft that deleted an existing server attachment and marks attachmentTouched = true", () => {
    const asg = makeBaseAssignment({
      submissionStatus: "returned",
      submissionContent: "old text",
      submissionAttachmentKey: "homework/asg_1/old.pdf",
    });
    const rawDraft = JSON.stringify({
      answerText: "old text",
      quizAnswers: {},
      attachmentKey: null,
      savedAt: "2026-06-01T08:10:00.000Z",
    });

    const res = resolveDraftHydration(asg, rawDraft);
    expect(res.restored).toBe(true);
    expect(res.attachmentKey).toBeNull();
    expect(res.attachmentTouched).toBe(true);
  });

  it("sets attachmentTouched = false when restored draft has same attachment as server", () => {
    const asg = makeBaseAssignment({
      submissionContent: "old text",
      submissionAttachmentKey: "homework/asg_1/same.pdf",
    });
    const rawDraft = JSON.stringify({
      answerText: "updated text",
      quizAnswers: {},
      attachmentKey: "homework/asg_1/same.pdf",
      savedAt: "2026-06-01T08:15:00.000Z",
    });

    const res = resolveDraftHydration(asg, rawDraft);
    expect(res.restored).toBe(true);
    expect(res.answerText).toBe("updated text");
    expect(res.attachmentKey).toBe("homework/asg_1/same.pdf");
    expect(res.attachmentTouched).toBe(false);
  });

  it("stays backward compatible with legacy drafts missing flaggedIds and attachmentKey", () => {
    const asg = makeBaseAssignment({
      submissionAttachmentKey: "homework/asg_1/server.pdf",
      flaggedQuestionIds: ["q2"],
    });
    const legacyDraft = JSON.stringify({
      answerText: "draft note",
      quizAnswers: { q1: "B" },
      savedAt: "2026-06-01T08:20:00.000Z",
    });

    const res = resolveDraftHydration(asg, legacyDraft);
    expect(res.restored).toBe(true);
    expect(res.attachmentKey).toBe("homework/asg_1/server.pdf");
    expect(res.attachmentTouched).toBe(false);
    expect(res.flaggedIds).toEqual({ q2: true });
  });

  it("restores a draft when only flaggedIds changed and detects dirty state", () => {
    const asg = makeBaseAssignment({
      flaggedQuestionIds: [],
    });
    const rawDraft = JSON.stringify({
      answerText: "",
      quizAnswers: {},
      attachmentKey: null,
      flaggedIds: { q1: true },
      savedAt: "2026-06-01T08:25:00.000Z",
    });

    const res = resolveDraftHydration(asg, rawDraft);
    expect(res.restored).toBe(true);
    expect(res.flaggedIds).toEqual({ q1: true });
    expect(
      isAssignmentDraftDirty({
        assignment: asg,
        answerText: res.answerText,
        quizAnswers: res.quizAnswers,
        attachmentKey: res.attachmentKey,
        attachmentTouched: res.attachmentTouched,
        flaggedIds: res.flaggedIds,
      }),
    ).toBe(true);
  });

  it("never restores local drafts for graded assignments and handles malformed JSON safely", () => {
    const graded = makeBaseAssignment({
      submissionStatus: "graded",
      submissionContent: "final",
    });
    const rawDraft = JSON.stringify({ answerText: "stale draft", quizAnswers: {} });
    expect(resolveDraftHydration(graded, rawDraft).restored).toBe(false);
    expect(resolveDraftHydration(makeBaseAssignment(), "{bad-json").restored).toBe(false);
    expect(mergeFlaggedIds(undefined, ["q1"])).toEqual({ q1: true });
  });
});

describe("assignment-draft-timer: Server Clock Calibration & Countdown", () => {
  it("prevents premature auto-submit when local device clock is 10 minutes fast", () => {
    const serverStartMs = Date.parse("2026-06-01T10:00:00.000Z");
    const serverNowIso = "2026-06-01T10:00:00.000Z";
    const deadlineIso = "2026-06-01T10:05:00.000Z"; // 5-minute timed quiz
    const fastLocalNowMs = serverStartMs + 10 * 60 * 1000; // local clock 10 min ahead

    const offsetMs = computeClockOffsetMs(serverNowIso, fastLocalNowMs);
    expect(offsetMs).toBe(-10 * 60 * 1000);

    const deadlineMs = computeDeadlineMs(serverNowIso, 5, deadlineIso);
    expect(deadlineMs).toBe(Date.parse(deadlineIso));

    const remaining = computeRemainingSeconds(deadlineMs!, offsetMs!, fastLocalNowMs);
    expect(remaining).toBe(300); // Full 5 minutes remaining, NOT 0!
  });

  it("continues countdown accurately after page refresh using list serverNow", () => {
    const startedAt = "2026-06-01T10:00:00.000Z";
    const serverNowAfterRefresh = "2026-06-01T10:02:00.000Z"; // 2 min elapsed on server
    const skewedLocalNowMs = Date.parse("2026-06-01T10:07:00.000Z"); // local clock 5 min ahead

    const offsetMs = computeClockOffsetMs(serverNowAfterRefresh, skewedLocalNowMs)!;
    const deadlineMs = computeDeadlineMs(startedAt, 5)!; // 5 min quiz -> 10:05:00Z
    const remaining = computeRemainingSeconds(deadlineMs, offsetMs, skewedLocalNowMs);
    expect(remaining).toBe(180); // 3 minutes left
  });
});

describe("assignment-draft-timer: Auto-Submit Payload & Retry Classification", () => {
  it("carries newly uploaded attachmentKey and avoids placeholder text when attachment exists", () => {
    const asg = makeBaseAssignment({ submissionAttachmentKey: null });
    const payload = buildAutoSubmitPayload({
      assignment: asg,
      answerText: "",
      quizAnswers: {},
      flaggedIds: { q1: true },
      attachmentKey: "homework/asg_1/upload.jpg",
      attachmentTouched: true,
    });

    expect(payload.attachmentKey).toBe("homework/asg_1/upload.jpg");
    expect(payload.content).toBe("");
    expect(payload.flaggedQuestionIds).toEqual(["q1"]);
  });

  it("preserves explicit attachment deletion (null) when attachmentTouched is true", () => {
    const asg = makeBaseAssignment({ submissionAttachmentKey: "homework/asg_1/old.pdf" });
    const payload = buildAutoSubmitPayload({
      assignment: asg,
      answerText: "",
      quizAnswers: { q1: "B" },
      flaggedIds: {},
      attachmentKey: null,
      attachmentTouched: true,
    });

    expect(payload.attachmentKey).toBeNull();
    expect(payload.quizAnswers).toEqual([{ questionId: "q1", answer: "B" }]);
    expect(payload.content).toBe("");
  });

  it("fills fallback content only when text, quiz answers, and attachment are all empty", () => {
    const asg = makeBaseAssignment();
    const payload = buildAutoSubmitPayload({
      assignment: asg,
      answerText: "   ",
      quizAnswers: {},
      flaggedIds: {},
      attachmentKey: null,
      attachmentTouched: false,
    });

    expect(payload.content).toBe("(Timed Quiz Auto-Submitted)");
  });

  it("distinguishes non-retryable already-graded/closed errors from retryable network errors", () => {
    expect(isNonRetryableAutoSubmitError({ code: "ALREADY_GRADED", message: "Graded" })).toBe(true);
    expect(isNonRetryableAutoSubmitError({ code: "ASSIGNMENT_CLOSED", message: "Closed" })).toBe(true);
    expect(isNonRetryableAutoSubmitError(new Error("Network timeout"))).toBe(false);
    expect(isNonRetryableAutoSubmitError({ code: "INTERNAL_ERROR", message: "500" })).toBe(false);
  });
});
