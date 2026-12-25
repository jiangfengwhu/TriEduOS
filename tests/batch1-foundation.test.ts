import { describe, expect, it } from "vitest";
import { en } from "../src/client/i18n/dictionaries/en";
import { zhCN } from "../src/client/i18n/dictionaries/zh-CN";
import { ApiError } from "../src/client/lib/api";
import { formatGradeLevel, formatLocalDate, formatLocalDateTime } from "../src/client/lib/datetime";
import { getLocalizedErrorMessage } from "../src/client/lib/errors";

function collectLeafValues(obj: Record<string, unknown>): string[] {
  const values: string[] = [];
  for (const val of Object.values(obj)) {
    if (typeof val === "string") {
      values.push(val);
    } else if (val && typeof val === "object") {
      values.push(...collectLeafValues(val as Record<string, unknown>));
    }
  }
  return values;
}

describe("Batch 1 Foundation: Error Mapping, i18n Copy & Datetime", () => {
  it("maps ApiError codes, HTTP statuses, and network TypeErrors to localized messages", () => {
    expect(
      getLocalizedErrorMessage(
        new ApiError(401, "Invalid email or password", "INVALID_CREDENTIALS"),
        zhCN,
      ),
    ).toBe(zhCN.errors.INVALID_CREDENTIALS);

    expect(
      getLocalizedErrorMessage(
        new ApiError(403, "Demo blocked", "DEMO_ACCOUNT_RESTRICTED"),
        en,
      ),
    ).toBe(en.errors.DEMO_ACCOUNT_RESTRICTED);

    expect(
      getLocalizedErrorMessage(new ApiError(429, "Too many requests"), zhCN),
    ).toBe(zhCN.errors.RATE_LIMITED);

    expect(
      getLocalizedErrorMessage(new ApiError(503, "Service unavailable"), en),
    ).toBe(en.errors.INTERNAL_ERROR);

    expect(
      getLocalizedErrorMessage(new TypeError("Failed to fetch"), zhCN),
    ).toBe(zhCN.errors.NETWORK_ERROR);
  });

  it("formats local dates, datetimes, and grade levels cleanly in zh-CN and en", () => {
    // Pure calendar date YYYY-MM-DD should not shift day regardless of timezone
    const dZh = formatLocalDate("2026-09-01", "zh-CN");
    const dEn = formatLocalDate("2026-09-01", "en");
    expect(dZh).toContain("2026");
    expect(dZh).toContain("09");
    expect(dZh).toContain("01");
    expect(dEn).toContain("2026");

    // Explicit timezone conversion for ISO timestamp
    const dtTokyo = formatLocalDateTime("2026-09-01T16:30:00.000Z", "zh-CN", "Asia/Shanghai");
    expect(dtTokyo).toContain("09");
    expect(dtTokyo).toContain("02"); // +8h crosses midnight to Sep 2
    expect(dtTokyo).toContain("00:30");

    expect(formatGradeLevel(8, "zh-CN")).toBe("八年级");
    expect(formatGradeLevel(10, "zh-CN")).toBe("高一");
    expect(formatGradeLevel(8, "en")).toBe("Grade 8");
  });

  it("excludes raw developer/infrastructure jargon from user-facing i18n dictionaries", () => {
    const forbiddenTerms = [
      "297782.xyz",
      "Phase 1",
      "Phase 2",
      "Phase 3",
      "Phase 4",
      "Wrangler",
      "Cloudflare D1",
      "R2 对象存储",
      "localStorage",
      "workers-ai",
    ];

    const allZh = collectLeafValues(zhCN as unknown as Record<string, unknown>).join("\n");
    const allEn = collectLeafValues(en as unknown as Record<string, unknown>).join("\n");

    for (const term of forbiddenTerms) {
      expect(allZh, `zh-CN should not contain "${term}"`).not.toContain(term);
      expect(allEn, `en should not contain "${term}"`).not.toContain(term);
    }
  });
});
