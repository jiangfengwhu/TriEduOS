import { describe, expect, it } from "vitest";
import {
  computeRetrievability,
  deriveMasteryStatusFromFsrs,
  formatIntervalLabel,
  previewMistakeSchedule,
  reviewMistakeCard,
  type FsrsCardInput,
} from "../src/shared/fsrs-engine";

describe("fsrs-engine (ts-fsrs defineScheduler FSRS-6)", () => {
  const baseNow = new Date("2026-05-01T10:00:00.000Z");

  it("formats interval labels in both zh-CN and en", () => {
    expect(formatIntervalLabel(0, "zh-CN")).toBe("1 分钟");
    expect(formatIntervalLabel(10, "en")).toBe("10m");
    expect(formatIntervalLabel(120, "zh-CN")).toBe("2 小时");
    expect(formatIntervalLabel(120, "en")).toBe("2h");
    expect(formatIntervalLabel(3 * 1440, "zh-CN")).toBe("3 天");
    expect(formatIntervalLabel(3 * 1440, "en")).toBe("3d");
    expect(formatIntervalLabel(45 * 1440, "zh-CN")).toBe("1.5 个月");
    expect(formatIntervalLabel(45 * 1440, "en")).toBe("1.5mo");
  });

  it("previews all four ratings monotonically for a new card", () => {
    const preview = previewMistakeSchedule({}, baseNow);

    expect(preview[1].rating).toBe(1);
    expect(preview[2].rating).toBe(2);
    expect(preview[3].rating).toBe(3);
    expect(preview[4].rating).toBe(4);

    // Learning steps: Again=1m, Hard=6m (avg of 1m & 10m), Good=10m, Easy=Review (>=1d)
    expect(preview[1].intervalMinutes).toBe(1);
    expect(preview[2].intervalMinutes).toBeGreaterThanOrEqual(5);
    expect(preview[3].intervalMinutes).toBe(10);
    expect(preview[4].scheduledDays).toBeGreaterThanOrEqual(1);
    expect(preview[4].intervalMinutes).toBeGreaterThan(preview[3].intervalMinutes);
    expect(preview[4].nextState).toBe(2); // State.Review
  });

  it("reviews a new card and transitions state, stability, and mastery status", () => {
    const goodOutcome = reviewMistakeCard({}, 3, baseNow);
    expect(goodOutcome.stateBefore).toBe(0);
    expect(goodOutcome.fsrs.state).toBe(1); // Learning
    expect(goodOutcome.fsrs.reps).toBe(1);
    expect(goodOutcome.fsrs.lapses).toBe(0);
    expect(goodOutcome.fsrs.stability).toBeGreaterThan(0);
    expect(goodOutcome.fsrs.difficulty).toBeGreaterThan(0);
    expect(goodOutcome.fsrs.lastReviewAt).toBe(baseNow.toISOString());
    expect(goodOutcome.fsrs.retrievability).toBe(1);
    expect(goodOutcome.derivedMasteryStatus).toBe("reviewing");

    const easyOutcome = reviewMistakeCard({}, 4, baseNow);
    expect(easyOutcome.fsrs.state).toBe(2); // Review
    expect(easyOutcome.fsrs.scheduledDays).toBeGreaterThanOrEqual(1);
    expect(easyOutcome.derivedMasteryStatus).toBe("mastered");
  });

  it("handles existing review cards, lapses on Again, and retrievability decay", () => {
    const reviewedCard: FsrsCardInput = {
      dueAt: "2026-05-01T10:00:00.000Z",
      fsrsState: 2,
      fsrsStability: 10,
      fsrsDifficulty: 5,
      fsrsReps: 3,
      fsrsLapses: 0,
      fsrsScheduledDays: 10,
      fsrsLearningSteps: 0,
      fsrsLastReviewAt: "2026-04-21T10:00:00.000Z",
    };

    const rSameDay = computeRetrievability(reviewedCard, new Date("2026-04-21T12:00:00.000Z"));
    const rAfter10Days = computeRetrievability(reviewedCard, baseNow);
    expect(rSameDay).toBe(1);
    expect(rAfter10Days).toBeGreaterThan(0.8);
    expect(rAfter10Days).toBeLessThan(1);

    const againOutcome = reviewMistakeCard(reviewedCard, 1, baseNow);
    expect(againOutcome.stateBefore).toBe(2);
    expect(againOutcome.fsrs.state).toBe(3); // Relearning
    expect(againOutcome.fsrs.lapses).toBe(1);
    expect(againOutcome.derivedMasteryStatus).toBe("unmastered");

    const goodOutcome = reviewMistakeCard(reviewedCard, 3, baseNow);
    expect(goodOutcome.fsrs.state).toBe(2); // Review
    expect(goodOutcome.fsrs.scheduledDays).toBeGreaterThan(10);
    expect(goodOutcome.derivedMasteryStatus).toBe("mastered");
  });

  it("returns 0 retrievability for new cards and gracefully handles invalid date strings", () => {
    expect(computeRetrievability({}, baseNow)).toBe(0);

    const malformed: FsrsCardInput = {
      dueAt: "not-a-valid-date",
      fsrsState: 2,
      fsrsStability: 4,
      fsrsDifficulty: 5,
      fsrsReps: 2,
      fsrsLapses: 0,
      fsrsScheduledDays: 4,
      fsrsLearningSteps: 0,
      fsrsLastReviewAt: "also-invalid",
    };

    expect(computeRetrievability(malformed, baseNow)).toBe(0);
    const preview = previewMistakeSchedule(malformed, baseNow);
    expect(preview[3].dueAt).toBeTruthy();
    expect(preview[3].intervalMinutes).toBeGreaterThanOrEqual(1);
  });

  it("derives mastery status consistently across states and ratings", () => {
    expect(deriveMasteryStatusFromFsrs(2, 10, 1)).toBe("unmastered");
    expect(deriveMasteryStatusFromFsrs(3, 10, 3)).toBe("unmastered");
    expect(deriveMasteryStatusFromFsrs(2, 5, 3)).toBe("mastered");
    expect(deriveMasteryStatusFromFsrs(1, 3.5, 4)).toBe("mastered");
    expect(deriveMasteryStatusFromFsrs(1, 2, 3)).toBe("reviewing");
  });
});
