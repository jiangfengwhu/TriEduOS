import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { API_ERROR_CODE_SET } from "../src/shared/error-codes";
import { zhCN } from "../src/client/i18n/dictionaries/zh-CN";
import { en } from "../src/client/i18n/dictionaries/en";

const ROOT = resolve(process.cwd());

function readClient(relPath: string): string {
  return readFileSync(resolve(ROOT, "src/client", relPath), "utf8");
}

function readClientDir(relDir: string): string {
  const dirPath = resolve(ROOT, "src/client", relDir);
  return readdirSync(dirPath)
    .filter((name) => name.endsWith(".ts") || name.endsWith(".tsx"))
    .sort()
    .map((name) => readFileSync(resolve(dirPath, name), "utf8"))
    .join("\n");
}

describe("每生一次性高熵认领码与统一认领错误响应前端闭环", () => {
  it("共享错误码与中英双语词典包含 CLAIM_VERIFICATION_FAILED 与专属认领码文案", () => {
    expect(API_ERROR_CODE_SET.has("CLAIM_VERIFICATION_FAILED")).toBe(true);
    expect(zhCN.errors.CLAIM_VERIFICATION_FAILED).toContain("专属认领码");
    expect(en.errors.CLAIM_VERIFICATION_FAILED.toLowerCase()).toContain("claim code");

    expect(zhCN.auth.claimPersonalCodeLabel).toContain("专属认领码");
    expect(en.auth.claimPersonalCodeLabel.toLowerCase()).toContain("claim code");
    expect(zhCN.auth.claimPersonalCodeHint.length).toBeGreaterThan(0);
    expect(en.auth.claimPersonalCodeHint.length).toBeGreaterThan(0);

    const authKeysZh = Object.keys(zhCN.auth).sort();
    const authKeysEn = Object.keys(en.auth).sort();
    expect(authKeysEn).toEqual(authKeysZh);
  });

  it("AuthScreen.tsx 渲染必填专属认领码输入框（自动去空格转大写）并适配 CLAIM_VERIFICATION_FAILED", () => {
    const src = readClientDir("features/auth");
    expect(src).toContain('id="auth-claim-personal-code"');
    expect(src).toContain('data-testid="auth-claim-personal-code-input"');
    expect(src).toContain("claimCode: normalizedPersonalCode");
    expect(src).toContain("CLAIM_VERIFICATION_FAILED");
  });

  it("TeacherClassesView.tsx 登录卡展示未激活学生专属认领码、单生重置与批量补发入口", () => {
    const src = readClient("features/teacher/TeacherClassesView.tsx");
    expect(src).toContain("batchIssueClassClaimCodes");
    expect(src).toContain("rotateStudentClaimCode");
    expect(src).toContain('data-testid="batch-issue-claim-codes-btn"');
    expect(src).toContain("student-claim-code-value-");
    expect(src).toContain("rotate-claim-code-");
    expect(src).toContain("专属认领码（一次性）");
  });

  it("api.ts 暴露认领码参数、全班批量补发与单生轮换接口", () => {
    const apiSrc = readClient("lib/api.ts");
    expect(apiSrc).toContain("claimCode: string;");
    expect(apiSrc).toContain("export function batchIssueClassClaimCodes");
    expect(apiSrc).toContain("/claim-codes/batch");
    expect(apiSrc).toContain("export function rotateStudentClaimCode");
    expect(apiSrc).toContain("/claim-code/rotate");
  });
});
