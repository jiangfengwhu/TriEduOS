import { describe, expect, it } from "vitest";
import {
  buildCloudDraftPayload,
  isNonRetryableAutoSubmitError,
  resolveDraftHydration,
} from "../src/client/lib/assignment-draft-timer";
import type { CloudSubmissionDraft, StudentAssignmentDetail } from "../src/shared/types";

function makeAssignment(
  overrides: Partial<
    Pick<
      StudentAssignmentDetail,
      | "submissionStatus"
      | "submissionContent"
      | "submissionAttachmentKey"
      | "quizAnswers"
      | "flaggedQuestionIds"
      | "questions"
      | "cloudDraft"
    >
  > = {},
) {
  return {
    submissionStatus: "pending" as const,
    submissionContent: "",
    submissionAttachmentKey: null,
    quizAnswers: [],
    flaggedQuestionIds: [],
    questions: [
      { id: "q1", prompt: "2+2=?", points: 10, type: "multiple-choice" as const, options: ["3", "4"] },
      { id: "q2", prompt: "3+3=?", points: 10, type: "multiple-choice" as const, options: ["5", "6"] },
    ],
    cloudDraft: null,
    ...overrides,
  };
}

describe("Cloud draft sync & cross-device recovery", () => {
  it("restores cloud draft when localStorage is empty (cross-device recovery)", () => {
    const cloudDraft: CloudSubmissionDraft = {
      answerText: "设备 A 的作答备注",
      quizAnswers: { q1: "B", q2: "A" },
      attachmentKey: null,
      flaggedQuestionIds: ["q2"],
      savedAt: "2026-05-01T10:15:00Z",
    };

    const hydrated = resolveDraftHydration(makeAssignment({ cloudDraft }), null);
    expect(hydrated.restored).toBe(true);
    expect(hydrated.restoredSource).toBe("cloud");
    expect(hydrated.answerText).toBe("设备 A 的作答备注");
    expect(hydrated.quizAnswers).toEqual({ q1: "B", q2: "A" });
    expect(hydrated.flaggedIds).toEqual({ q2: true });
    expect(hydrated.draftSavedAt).toBe("2026-05-01T10:15:00Z");
  });

  it("prefers newer cloud draft over older localStorage draft", () => {
    const localRaw = JSON.stringify({
      answerText: "older local",
      quizAnswers: { q1: "A" },
      attachmentKey: null,
      flaggedIds: {},
      savedAt: "2026-05-01T10:00:00Z",
    });
    const cloudDraft: CloudSubmissionDraft = {
      answerText: "newer cloud",
      quizAnswers: { q1: "B" },
      attachmentKey: null,
      flaggedQuestionIds: ["q1"],
      savedAt: "2026-05-01T10:05:00Z",
    };

    const hydrated = resolveDraftHydration(makeAssignment({ cloudDraft }), localRaw);
    expect(hydrated.restored).toBe(true);
    expect(hydrated.restoredSource).toBe("cloud");
    expect(hydrated.answerText).toBe("newer cloud");
    expect(hydrated.quizAnswers.q1).toBe("B");
  });

  it("prefers newer localStorage draft over older cloud draft", () => {
    const localRaw = JSON.stringify({
      answerText: "newer local",
      quizAnswers: { q1: "A" },
      attachmentKey: null,
      flaggedIds: { q1: true },
      savedAt: "2026-05-01T10:20:00Z",
    });
    const cloudDraft: CloudSubmissionDraft = {
      answerText: "older cloud",
      quizAnswers: { q1: "B" },
      attachmentKey: null,
      flaggedQuestionIds: [],
      savedAt: "2026-05-01T10:05:00Z",
    };

    const hydrated = resolveDraftHydration(makeAssignment({ cloudDraft }), localRaw);
    expect(hydrated.restored).toBe(true);
    expect(hydrated.restoredSource).toBe("local");
    expect(hydrated.answerText).toBe("newer local");
    expect(hydrated.quizAnswers.q1).toBe("A");
  });

  it("ignores cloud draft when submission is already graded", () => {
    const cloudDraft: CloudSubmissionDraft = {
      answerText: "stale draft",
      quizAnswers: { q1: "A" },
      attachmentKey: null,
      flaggedQuestionIds: [],
      savedAt: "2026-05-01T10:20:00Z",
    };
    const hydrated = resolveDraftHydration(
      makeAssignment({ submissionStatus: "graded", cloudDraft }),
      null,
    );
    expect(hydrated.restored).toBe(false);
    expect(hydrated.answerText).toBe("");
  });

  it("serializes cloud draft payload cleanly", () => {
    const payload = buildCloudDraftPayload({
      answerText: "hello",
      quizAnswers: { q1: "B" },
      attachmentKey: "homework/a.pdf",
      flaggedIds: { q1: true, q2: false },
    });
    expect(payload).toEqual({
      answerText: "hello",
      quizAnswers: { q1: "B" },
      attachmentKey: "homework/a.pdf",
      flaggedQuestionIds: ["q1"],
    });
  });

  it("treats TIME_LIMIT_EXCEEDED as non-retryable auto-submit error", () => {
    expect(isNonRetryableAutoSubmitError({ code: "TIME_LIMIT_EXCEEDED" })).toBe(true);
  });
});
