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
