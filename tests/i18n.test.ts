import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { en } from "../src/client/i18n/dictionaries/en";
import { zhCN } from "../src/client/i18n/dictionaries/zh-CN";
import { localizeSubjectName } from "../src/client/lib/subject";
import { API_ERROR_CODES, API_ERROR_CODE_SET } from "../src/shared/error-codes";

function walkTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkTsFiles(full));
    } else if (full.endsWith(".ts") || full.endsWith(".tsx")) {
      out.push(full);
    }
  }
  return out;
}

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

  it("covers every worker error code literal in API_ERROR_CODES", () => {
    const workerDir = path.resolve(process.cwd(), "src/worker");
    const files = walkTsFiles(workerDir);
    const missing: Array<{ file: string; code: string }> = [];
    const patterns = [
      /new (?:AuthServiceError|WorkbenchError)\(\s*\d+\s*,\s*"([A-Z0-9_]+)"/g,
      /\bcode\s*:\s*"([A-Z][A-Z0-9_]{2,})"/g,
    ];

    for (const file of files) {
      const source = fs.readFileSync(file, "utf8");
      for (const regex of patterns) {
        regex.lastIndex = 0;
        let match: RegExpExecArray | null;
        while ((match = regex.exec(source)) !== null) {
          const code = match[1];
          if (!API_ERROR_CODE_SET.has(code)) {
            missing.push({ file: path.relative(process.cwd(), file), code });
          }
        }
      }
    }

    expect(missing).toEqual([]);
  });

  it("localizes bilingual and monolingual subject names via localizeSubjectName", () => {
    expect(localizeSubjectName("数学 / Mathematics", "en")).toBe("Mathematics");
    expect(localizeSubjectName("数学 / Mathematics", "zh-CN")).toBe("数学");
    expect(localizeSubjectName("物理", "en")).toBe("Physics");
    expect(localizeSubjectName("Physics", "zh-CN")).toBe("物理");
    expect(localizeSubjectName("Custom Elective", "en")).toBe("Custom Elective");
  });
});
