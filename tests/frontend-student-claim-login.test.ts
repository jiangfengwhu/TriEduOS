import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { API_ERROR_CODE_SET } from "../src/shared/error-codes";
import { zhCN } from "../src/client/i18n/dictionaries/zh-CN";
import { en } from "../src/client/i18n/dictionaries/en";
import { assignTemporaryStudentNos, parseCsvRosterText } from "../src/client/lib/roster-import";

const ROOT = resolve(process.cwd());

function readClient(relPath: string): string {
  return readFileSync(resolve(ROOT, "src/client", relPath), "utf8");
}

describe("K12 免邮箱认领学生二次登录闭环与新版班级名册账号卡", () => {
  describe("1. 花名册导入：无学号且无邮箱行预警与一键临时学号兜底", () => {
    it("准确识别无学号且无邮箱的行，且不误报有学号或有邮箱的行", () => {
      const raw = [
        "姓名,学号,家长手机号,邮箱",
        "林星辰,20250901,13800138001,",
        "周子墨,,13800138002,",
        "陈雨桐,,,",
        "张同学,,,zhang@school.edu.cn",
      ].join("\n");

      const parsed = parseCsvRosterText(raw);
      expect(parsed.items).toHaveLength(4);
      expect(parsed.missingStudentNoRows).toEqual([
        { row: 3, displayName: "周子墨", parentPhone: "13800138002" },
        { row: 4, displayName: "陈雨桐", parentPhone: undefined },
      ]);
    });

    it("assignTemporaryStudentNos 为无学号免邮箱行一键生成不重复临时学号并避开已有学号", () => {
      const raw = [
        "林星辰,TMP2026001",
        "周子墨",
        "陈雨桐",
        "张同学,zhang@school.edu.cn",
      ].join("\n");

      const parsed = parseCsvRosterText(raw);
      expect(parsed.missingStudentNoRows).toHaveLength(2);

      const { items, generatedCount } = assignTemporaryStudentNos(parsed.items, {
        prefix: "TMP2026",
        existingStudentNos: ["TMP2026002"],
      });

      expect(generatedCount).toBe(2);
      expect(items[0].studentNo).toBe("TMP2026001");
      // 跳过已存在的 TMP2026001 和 TMP2026002
      expect(items[1].studentNo).toBe("TMP2026003");
      expect(items[2].studentNo).toBe("TMP2026004");
      // 有邮箱行不强行生成临时学号
      expect(items[3].email).toBe("zhang@school.edu.cn");
      expect(items[3].studentNo).toBeUndefined();
    });
  });

  describe("2. 新版 Looseleaf AuthScreen 学号+班级码登录与认领冲突引导", () => {
    it("保留冒烟契约属性并支持学号+班级码登录、学生认领与 AMBIGUOUS_STUDENT_NO / STUDENT_ALREADY_CLAIMED 本地化引导", () => {
      const authDir = resolve(ROOT, "src/client/features/auth");
      const src = readdirSync(authDir)
        .filter((name) => name.endsWith(".ts") || name.endsWith(".tsx"))
        .sort()
        .map((name) => readFileSync(resolve(authDir, name), "utf8"))
        .join("\n");

      // 保留冒烟契约
      expect(src).toContain('data-testid="auth-login-identifier-input"');
      expect(src).toContain('name="identifier"');
      expect(src).toContain('data-testid="auth-login-password-input"');
      expect(src).toContain('data-testid="auth-login-submit"');

      // 统一账号/学号输入 + 可选班级码折叠与认领页签（Wave 57B 去除冗余 standard/studentNo 二级切换）
      expect(src).toContain('data-testid="auth-toggle-optional-class-code"');
      expect(src).toContain('data-testid="auth-login-class-code-input"');
      expect(src).not.toContain('data-testid="auth-login-mode-standard"');
      expect(src).not.toContain('data-testid="auth-login-mode-student-no"');
      expect(src).toContain('data-testid="auth-tab-claim"');
      expect(src).toContain("claimStudentAccount");

      // 本地化错误引导
      expect(src).toContain("AMBIGUOUS_STUDENT_NO");
      expect(src).toContain("STUDENT_ALREADY_CLAIMED");
      expect(src).toContain('data-testid="auth-already-claimed-login-btn"');
      expect(src).toContain("getLocalizedErrorInfo");
    });
  });

  describe("3. 新版 TeacherClassesView 临时学号兜底、重置密码与可打印账号登录卡", () => {
    it("覆盖无学号导入提示、免邮箱学生直接重置密码与可打印学生账号登录卡", () => {
      const src = readClient("features/teacher/TeacherClassesView.tsx");

      // 临时学号兜底
      expect(src).toContain("parseCsvRosterText");
      expect(src).toContain("assignTemporaryStudentNos");
      expect(src).toContain('data-testid="roster-missing-student-no-alert"');
      expect(src).toContain('data-testid="roster-generate-temp-student-nos-btn"');

      // 教师重置免邮箱学生登录密码（行内 Popover 原位重置）
      expect(src).toContain("resetClassStudentPassword");
      expect(src).toContain('data-testid="student-password-reset-popover"');
      expect(src).toContain('data-testid="confirm-direct-reset-password-btn"');
      expect(src).toContain('data-testid="direct-reset-result-card"');

      // 可打印学生账号登录卡（统一入班与家校凭证中心内）
      expect(src).toContain('data-testid="teacher-credentials-center-btn"');
      expect(src).toContain('data-testid="class-credentials-center-panel"');
      expect(src).toContain('data-testid="student-account-cards-dialog"');
      expect(src).toContain('id="triedu-student-account-cards-print-sheet"');
      expect(src).toContain('data-testid="trigger-print-account-cards-btn"');
      expect(src).toContain("window.print()");
    });
  });

  describe("4. 错误码、API 客户端与中英双语词典对齐", () => {
    it("AMBIGUOUS_STUDENT_NO 在共享错误码与双语词典中 1:1 对齐", () => {
      expect(API_ERROR_CODE_SET.has("AMBIGUOUS_STUDENT_NO")).toBe(true);
      expect(zhCN.errors.AMBIGUOUS_STUDENT_NO).toContain("学号");
      expect(en.errors.AMBIGUOUS_STUDENT_NO.toLowerCase()).toContain("student id");
      expect(zhCN.errors.STUDENT_ALREADY_CLAIMED).toContain("学号");
      expect(en.errors.STUDENT_ALREADY_CLAIMED.toLowerCase()).toContain("student id");

      const authKeysZh = Object.keys(zhCN.auth).sort();
      const authKeysEn = Object.keys(en.auth).sort();
      expect(authKeysEn).toEqual(authKeysZh);
    });

    it("api.ts 暴露学号登录字段与教师重置学生密码接口", () => {
      const apiSrc = readClient("lib/api.ts");
      expect(apiSrc).toContain("studentNo?: string;");
      expect(apiSrc).toContain("classCode?: string;");
      expect(apiSrc).toContain("schoolCode?: string;");
      expect(apiSrc).toContain("export function resetClassStudentPassword");
      expect(apiSrc).toContain("/reset-password");
    });
  });
});
