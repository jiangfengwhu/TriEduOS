import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { API_ERROR_CODE_SET } from "../src/shared/error-codes";
import { zhCN } from "../src/client/i18n/dictionaries/zh-CN";
import { en } from "../src/client/i18n/dictionaries/en";
import {
  buildTeacherImportCsvTemplate,
  extractTeacherActivationTokenFromLocation,
  stripTeacherActivationTokenFromURL,
} from "../src/client/lib/staff-api";

const ROOT = resolve(process.cwd());

function readClient(relPath: string): string {
  return readFileSync(resolve(ROOT, "src/client", relPath), "utf8");
}

describe("首次建校初始化向导与教职工开通/激活/离职交接闭环", () => {
  describe("1. 教师激活链接 #token= 片段解析与安全清理", () => {
    it("正确提取 #token=...&action=activate 激活令牌，并忽略普通密码重置链接", () => {
      expect(
        extractTeacherActivationTokenFromLocation({
          hash: "#token=act_tok_123456&action=activate",
        }),
      ).toBe("act_tok_123456");

      expect(
        extractTeacherActivationTokenFromLocation({
          hash: "#activateToken=act_tok_abcdef",
        }),
      ).toBe("act_tok_abcdef");

      // 不应误将密码重置链接识别为教师激活链接
      expect(
        extractTeacherActivationTokenFromLocation({
          hash: "#resetToken=rst_tok_999",
        }),
      ).toBe("");

      expect(
        extractTeacherActivationTokenFromLocation({
          hash: "",
        }),
      ).toBe("");
    });

    it("stripTeacherActivationTokenFromURL 安全清除 URL 片段中的敏感令牌", () => {
      const cleaned = stripTeacherActivationTokenFromURL(
        "https://school.example.edu/app?lang=zh#token=secret_activation_token&action=activate",
      );
      expect(cleaned).toBe("/app?lang=zh");
      expect(cleaned).not.toContain("secret_activation_token");
    });
  });

  describe("2. 教职工批量导入 CSV 模板生成", () => {
    it("包含 UTF-8 BOM 与必需列头及示例行", () => {
      const csv = buildTeacherImportCsvTemplate();
      expect(csv.startsWith("\uFEFF")).toBe(true);
      expect(csv).toContain("姓名,邮箱,工号,任教学科,手机号,英文名");
      const lines = csv.replace(/^\uFEFF/, "").trim().split("\n");
      expect(lines.length).toBeGreaterThanOrEqual(3);
    });
  });

  describe("3. 新增错误码与中英双语词典一致性", () => {
    const newErrorCodes = [
      "SCHOOL_ALREADY_INITIALIZED",
      "SCHOOL_CODE_EXISTS",
      "INVALID_BOOTSTRAP_TOKEN",
      "INVALID_ACTIVATION_TOKEN",
      "EXPIRED_ACTIVATION_TOKEN",
      "HANDOVER_SUCCESSOR_REQUIRED",
      "INVALID_HANDOVER_SUCCESSOR",
      "LAST_ACTIVE_ADMIN_PROTECTED",
      "STAFF_NOT_FOUND",
      "STAFF_ALREADY_ACTIVE",
    ] as const;

    it("所有新增错误码均已注册在 API_ERROR_CODE_SET 且双语词典均有非空文案", () => {
      for (const code of newErrorCodes) {
        expect(API_ERROR_CODE_SET.has(code)).toBe(true);
        expect(zhCN.errors[code]?.trim().length).toBeGreaterThan(0);
        expect(en.errors[code]?.trim().length).toBeGreaterThan(0);
      }
    });

    it("staffOnboarding 双语词典键集完全一致且无空值", () => {
      const zhKeys = Object.keys(zhCN.staffOnboarding).sort();
      const enKeys = Object.keys(en.staffOnboarding).sort();
      expect(zhKeys).toEqual(enKeys);
      expect(zhKeys.length).toBeGreaterThan(20);
      for (const key of zhKeys as Array<keyof typeof zhCN.staffOnboarding>) {
        expect(zhCN.staffOnboarding[key].trim().length).toBeGreaterThan(0);
        expect(en.staffOnboarding[key].trim().length).toBeGreaterThan(0);
      }
    });
  });

  describe("4. 前端核心界面挂载与关键交互契约", () => {
    it("AuthScreen 集成未初始化建校提示、建校向导表单、教师激活页与管理员开通提示", () => {
      const authDir = resolve(ROOT, "src/client/features/auth");
      const src = readdirSync(authDir)
        .filter((name) => name.endsWith(".ts") || name.endsWith(".tsx"))
        .sort()
        .map((name) => readFileSync(resolve(authDir, name), "utf8"))
        .join("\n");
      expect(src).toContain("getSchoolOnboardingStatus");
      expect(src).toContain("bootstrapSchool");
      expect(src).toContain("inspectTeacherActivationToken");
      expect(src).toContain("completeTeacherActivation");
      expect(src).toContain('data-testid="auth-school-bootstrap-banner"');
      expect(src).toContain('data-testid="auth-school-bootstrap-locked-banner"');
      expect(src).toContain('data-testid="auth-bootstrap-status-pill"');
      expect(src).toContain('data-testid="auth-mail-status-pill"');
      expect(src).toContain('data-testid="auth-bootstrap-recheck-btn"');
      expect(src).toContain('data-testid="auth-bootstrap-recheck-feedback"');
      expect(src).toContain('data-testid="auth-bootstrap-admin-hint-detail"');
      expect(src).toContain("handleRecheckOnboardingStatus");
      expect(src).toContain('data-testid="auth-school-bootstrap-form"');
      expect(src).toContain('data-testid="auth-teacher-activate-panel"');
      expect(src).toContain('data-testid="teacher-admin-provision-notice"');
    });

    it("TeacherSystemSettingsView 为管理员挂载教职工管理 Tab，且保留全校 AI 卡片与个人 AI 快捷入口", () => {
      const src = readClient("features/teacher/TeacherSystemSettingsView.tsx");
      expect(src).toContain("SchoolStaffManagementPanel");
      expect(src).toContain('value="staff"');
      expect(src).not.toContain('data-testid="teacher-personal-byok-summary"');
      expect(src).toContain('data-testid="teacher-manage-personal-ai-btn"');
      expect(src).toContain('data-testid="admin-school-ai-card"');
    });

    it("SchoolStaffManagementPanel 包含单个开通、CSV 批量校验导入、重发/吊销、离职交接完整流程", () => {
      const src = readClient("features/teacher/SchoolStaffManagementPanel.tsx");
      expect(src).toContain("provisionTeacher");
      expect(src).toContain("batchImportTeachersCsv");
      expect(src).toContain("reissueTeacherInvite");
      expect(src).toContain("revokeTeacherInvite");
      expect(src).toContain("getTeacherHandoverPreview");
      expect(src).toContain("offboardTeacher");
      expect(src).toContain("updateStaffRole");
    });

    it("SchoolStaffManagementPanel 解耦全校统计与交接候选、阻断失败提交、开通后收起弹窗并保护唯一管理员", () => {
      const src = readClient("features/teacher/SchoolStaffManagementPanel.tsx");
      // 全校统计独立缓存，不随搜索词清零
      expect(src).toContain("schoolSummary");
      expect(src).toContain("res.summary");
      // 离职交接弹窗独立拉取全校在职候选人
      expect(src).toContain('listAdminStaff({ status: "active", limit: 200 })');
      // 交接预览失败独立错误态、重试按钮与禁用确认按钮
      expect(src).toContain("offboard-handover-error");
      expect(src).toContain("offboard-handover-retry-btn");
      expect(src).toContain("!handoverPreview ||");
      expect(src).toContain("Boolean(handoverError)");
      // 单个开通成功后自动关闭弹窗以露出激活横幅
      expect(src).toContain("setProvisionOpen(false)");
      // 全校唯一在职管理员禁用撤销管理员按钮
      expect(src).toContain("isLastActiveAdmin");
      expect(src).toContain("disabled={busyActionId !== null || isLastActiveAdmin}");
    });
  });
});
