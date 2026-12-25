import { describe, expect, it } from "vitest";
import { en } from "../src/client/i18n/dictionaries/en";
import { zhCN } from "../src/client/i18n/dictionaries/zh-CN";
import { localizeSubjectName } from "../src/client/lib/subject";
import { API_ERROR_CODES } from "../src/shared/error-codes";

function collectLeafKeys(obj: Record<string, unknown>, prefix = ""): string[] {
  const keys: string[] = [];
  for (const [key, value] of Object.entries(obj)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (value && typeof value === "object" && !Array.isArray(value)) {
      keys.push(...collectLeafKeys(value as Record<string, unknown>, path));
    } else {
      keys.push(path);
    }
  }
  return keys.sort();
}

function collectLeafValues(obj: Record<string, unknown>): string[] {
  const values: string[] = [];
  for (const value of Object.values(obj)) {
    if (value && typeof value === "object" && !Array.isArray(value)) {
      values.push(...collectLeafValues(value as Record<string, unknown>));
    } else if (typeof value === "string") {
      values.push(value);
    }
  }
  return values;
}

describe("i18n Dictionaries (zh-CN & en)", () => {
  it("maintains exact 1:1 key parity between zh-CN and en", () => {
    const zhKeys = collectLeafKeys(zhCN as unknown as Record<string, unknown>);
    const enKeys = collectLeafKeys(en as unknown as Record<string, unknown>);
    expect(zhKeys).toEqual(enKeys);
    expect(zhKeys.length).toBeGreaterThan(80);
  });

  it("ensures every translation string is non-empty", () => {
    const zhValues = collectLeafValues(zhCN as unknown as Record<string, unknown>);
    const enValues = collectLeafValues(en as unknown as Record<string, unknown>);
    for (const val of [...zhValues, ...enValues]) {
      expect(val.trim().length).toBeGreaterThan(0);
    }
  });

  it("maintains 1:1 parity between API_ERROR_CODES and both error dictionaries", () => {
    const expected = [...API_ERROR_CODES].sort();
    expect(Object.keys(zhCN.errors).sort()).toEqual(expected);
    expect(Object.keys(en.errors).sort()).toEqual(expected);
  });

  it("keeps student-facing i18n copy free of internal infrastructure jargon (R2, D1, Workers)", () => {
    const forbidden = /\b(R2|D1|Workers)\b/;
    for (const [key, value] of Object.entries(zhCN.student)) {
      expect(value, `zhCN.student.${key} leaked infra jargon`).not.toMatch(forbidden);
    }
    for (const [key, value] of Object.entries(en.student)) {
      expect(value, `en.student.${key} leaked infra jargon`).not.toMatch(forbidden);
    }
  });

  it("localizes bilingual and monolingual subject names via localizeSubjectName", () => {
    expect(localizeSubjectName("数学 / Mathematics", "en")).toBe("Mathematics");
    expect(localizeSubjectName("数学 / Mathematics", "zh-CN")).toBe("数学");
    expect(localizeSubjectName("物理", "en")).toBe("Physics");
    expect(localizeSubjectName("Physics", "zh-CN")).toBe("物理");
    expect(localizeSubjectName("Custom Elective", "en")).toBe("Custom Elective");
  });
});
