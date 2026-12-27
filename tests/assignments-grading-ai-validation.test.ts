import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  computeAdoptedTotalScore,
  shouldAutoApplyBatchSuggestion,
} from "../src/client/components/teacher/AssignmentsGradingPanel";

describe("AssignmentsGradingPanel AI grading validation & fallback protection", () => {
  it("aligns adopted total score to rubric sum when rubricScores are present", () => {
    const total = computeAdoptedTotalScore({
      suggestedScore: 95, // mismatched raw total
      rubricScores: [
        { criterion: "思路", score: 25, maxPoints: 30 },
        { criterion: "计算", score: 35.5, maxPoints: 50 },
        { criterion: "书写", score: 15, maxPoints: 20 },
      ],
    });
    expect(total).toBe(75.5);
  });

  it("falls back to suggestedScore when rubricScores are empty", () => {
    expect(
      computeAdoptedTotalScore({
        suggestedScore: 88,
        rubricScores: [],
      }),
    ).toBe(88);
  });

  it("blocks auto-applying fallback, degraded, and empty-submission guard suggestions during batch pre-grading", () => {
    expect(shouldAutoApplyBatchSuggestion({ usedFallback: true })).toBe(false);
    expect(shouldAutoApplyBatchSuggestion({ usedFallback: false })).toBe(true);
    expect(shouldAutoApplyBatchSuggestion({ usedFallback: false, emptySubmissionGuard: true })).toBe(false);
    expect(shouldAutoApplyBatchSuggestion({ usedFallback: false, model: "deterministic-empty-guard" })).toBe(false);
    expect(shouldAutoApplyBatchSuggestion({ usedFallback: false, degraded: true })).toBe(false);
    expect(shouldAutoApplyBatchSuggestion(null)).toBe(false);
    expect(shouldAutoApplyBatchSuggestion(undefined)).toBe(false);
  });

  it("renders a visible fallback alert banner in the AI suggestion comparison card", () => {
    const src = readFileSync(
      resolve(process.cwd(), "src/client/components/teacher/AssignmentsGradingPanel.tsx"),
      "utf8",
    );
    expect(src).toContain('data-testid="ai-grade-fallback-banner"');
    expect(src).toContain("aiSug.usedFallback");
    expect(src).toContain("shouldAutoApplyBatchSuggestion(suggestion)");
  });
});
