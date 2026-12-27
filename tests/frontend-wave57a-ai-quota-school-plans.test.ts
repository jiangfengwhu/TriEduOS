import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SandboxProvider } from "../src/client/context/SandboxContext";
import { ThemeProvider } from "../src/client/theme/context";
import {
  GlobalPersonalAssistant,
  resolveQuotaErrorGuidance,
} from "../src/client/features/agent/GlobalPersonalAssistant";
import { canRoleConfigurePersonalByok } from "../src/client/features/shell/PersonalAISettingsDialog";
import { SchoolPlanAndQuotaPanel } from "../src/client/features/teacher/SchoolPlanAndQuotaPanel";
import { getRoleAwareQuotaExceededMessage } from "../src/client/lib/errors";
import { zhCN } from "../src/client/i18n/dictionaries/zh-CN";
import { en } from "../src/client/i18n/dictionaries/en";

const ROOT = resolve(process.cwd());

function readClient(relPath: string): string {
  return readFileSync(resolve(ROOT, "src/client", relPath), "utf8");
}

function renderInlineAgentQuotaError(role: "student" | "parent" | "teacher"): string {
  return renderToStaticMarkup(
    createElement(ThemeProvider, {
      children: createElement(SandboxProvider, {
        isSandbox: false,
        onUpgradeToAuth: () => {},
        children: createElement(GlobalPersonalAssistant, {
          open: true,
          onClose: () => {},
          role,
          sectionLabel: "今日学习",
          initialErrorState: {
            code: "AI_DAILY_QUOTA_EXCEEDED",
            status: 429,
            message:
              role === "student"
                ? "今日学校 AI 辅导额度已用完，将于明日自动重置。如需继续，请联系老师或点击下方按钮向学校申请扩容。"
                : role === "parent"
                  ? "今日学校 AI 辅导额度已用完，将于明日自动重置。您可点击下方按钮向学校申请扩容或联系任课老师。"
                  : "今日平台 AI 配额已用尽。建议向学校管理员申请临时扩容，或按需配置个人 BYOK 密钥恢复。",
            allowByok: role === "teacher",
            resetAt: "2026-12-28T00:00:00Z",
          },
        }),
      }),
    }),
  );
}

describe("Wave 57A：按角色差异化 AI 额度引导与学校套餐/扩容申请闭环", () => {
  describe("1. GlobalPersonalAssistant 按角色差异化渲染 429 额度超限引导", () => {
    it("resolveQuotaErrorGuidance 对学生与家长禁用 BYOK，仅引导申请扩容与重置时间", () => {
      const student = resolveQuotaErrorGuidance("student", {
        code: "AI_DAILY_QUOTA_EXCEEDED",
        message: "今日学校 AI 辅导额度已用完",
        resetAt: "2026-12-28T00:00:00Z",
      });
      expect(student.showByokCta).toBe(false);
      expect(student.showExpansionCta).toBe(true);
      expect(student.stampText).toBe("QUOTA");
      expect(student.resetLabel).toBeTruthy();

      const parent = resolveQuotaErrorGuidance("parent", {
        code: "AI_DAILY_QUOTA_EXCEEDED",
        message: "今日学校 AI 辅导额度已用完",
        resetAt: "2026-12-28T00:00:00Z",
      });
      expect(parent.showByokCta).toBe(false);
      expect(parent.showExpansionCta).toBe(true);

      const teacher = resolveQuotaErrorGuidance("teacher", {
        code: "AI_DAILY_QUOTA_EXCEEDED",
        message: "今日平台 AI 配额已用尽",
        allowByok: true,
        resetAt: "2026-12-28T00:00:00Z",
      });
      expect(teacher.showExpansionCta).toBe(true);
      expect(teacher.showByokCta).toBe(true);
    });

    it("SSR 渲染：学生与家长 429 错误卡片零 BYOK / API Key 暴露，展示重置时间与一键扩容申请", () => {
      for (const role of ["student", "parent"] as const) {
        const html = renderInlineAgentQuotaError(role);
        expect(html).toContain('data-testid="inline-ai-error-card"');
        expect(html).toContain('data-testid="inline-ai-request-expansion-btn"');
        expect(html).toContain('data-testid="inline-ai-quota-reset"');
        expect(html).toContain("向学校申请扩容");
        expect(html).not.toContain('data-testid="inline-ai-byok-trigger"');
        expect(html).not.toContain("BYOK");
        expect(html).not.toContain("API Key");
      }
    });

    it("SSR 渲染：教师 429 错误卡片优先展示申请扩容，并保留次级 BYOK 兜底入口", () => {
      const html = renderInlineAgentQuotaError("teacher");
      expect(html).toContain('data-testid="inline-ai-request-expansion-btn"');
      expect(html).toContain('data-testid="inline-ai-byok-trigger"');
      expect(html).toContain("向学校申请扩容");
      expect(html).toContain("配置个人 BYOK 密钥");
    });
  });

  describe("2. PersonalAISettingsDialog 按角色隔离个人 BYOK 与额度透明化", () => {
    it("canRoleConfigurePersonalByok 仅允许 teacher 与 admin 配置个人 BYOK", () => {
      expect(canRoleConfigurePersonalByok("student")).toBe(false);
      expect(canRoleConfigurePersonalByok("parent")).toBe(false);
      expect(canRoleConfigurePersonalByok("teacher")).toBe(true);
      expect(canRoleConfigurePersonalByok("admin")).toBe(true);
    });

    it("PersonalAISettingsDialog 包含学校套餐额度进度条、一键申请扩容，并对学生/家长屏蔽 BYOK 表单", () => {
      const src = readClient("features/shell/PersonalAISettingsDialog.tsx");
      expect(src).toContain('data-testid="ai-dialog-quota-summary"');
      expect(src).toContain('data-testid="ai-dialog-school-plan-badge"');
      expect(src).toContain('data-testid="ai-dialog-request-expansion-btn"');
      expect(src).toContain('data-testid="ai-dialog-byok-section"');
      expect(src).toContain("canUseByok");
    });
  });

  describe("3. SchoolPlanAndQuotaPanel 管理员与教师双视角渲染", () => {
    const commonProps = {
      myQuota: null,
      usageReport: null,
      quotas: [],
      guardWrite: () => true,
      onRefreshParent: async () => {},
    };

    it("管理员视角展示学校套餐概览卡与扩容审批队列卡", () => {
      const html = renderToStaticMarkup(
        createElement(ThemeProvider, {
          children: createElement(SchoolPlanAndQuotaPanel, {
            ...commonProps,
            userRole: "admin",
          }),
        }),
      );
      expect(html).toContain('data-testid="admin-school-plan-card"');
      expect(html).toContain('data-testid="admin-plan-name-badge"');
      expect(html).toContain('data-testid="admin-quota-requests-card"');
      expect(html).toContain("成员扩容申请审批队列");
    });

    it("教师视角展示个人额度与一键向学校申请扩容入口，不展示管理员审批队列", () => {
      const html = renderToStaticMarkup(
        createElement(ThemeProvider, {
          children: createElement(SchoolPlanAndQuotaPanel, {
            ...commonProps,
            userRole: "teacher",
          }),
        }),
      );
      expect(html).toContain('data-testid="teacher-quota-expansion-card"');
      expect(html).toContain('data-testid="teacher-submit-expansion-btn"');
      expect(html).not.toContain('data-testid="admin-quota-requests-card"');
    });
  });

  describe("4. 中英双语字典与按角色错误文案完整", () => {
    it("zh-CN 与 en 字典均包含学校套餐、扩容申请与四角色额度超限文案", () => {
      expect(zhCN.errors.AI_DAILY_QUOTA_EXCEEDED).toBeTruthy();
      expect(en.errors.AI_DAILY_QUOTA_EXCEEDED).toBeTruthy();

      const requiredAiKeys = [
        "quotaExceededStudent",
        "quotaExceededParent",
        "quotaExceededTeacher",
        "quotaExceededAdmin",
        "quotaRequestExpansionCta",
        "quotaRequestSubmittedHint",
        "quotaSchoolPlanLabel",
        "quotaAdminManagePlanCta",
      ] as const;
      for (const key of requiredAiKeys) {
        expect(zhCN.ai[key]).toBeTruthy();
        expect(en.ai[key]).toBeTruthy();
      }
      // 学生与家长文案不得出现 BYOK 或 API Key
      expect(zhCN.ai.quotaExceededStudent).not.toMatch(/BYOK|API Key/i);
      expect(zhCN.ai.quotaExceededParent).not.toMatch(/BYOK|API Key/i);
      expect(en.ai.quotaExceededStudent).not.toMatch(/BYOK|API Key/i);
      expect(en.ai.quotaExceededParent).not.toMatch(/BYOK|API Key/i);
    });

    it("getRoleAwareQuotaExceededMessage 根据角色返回对应中英文引导", () => {
      expect(getRoleAwareQuotaExceededMessage("student", zhCN)).not.toMatch(/BYOK|API Key/i);
      expect(getRoleAwareQuotaExceededMessage("parent", en)).not.toMatch(/BYOK|API Key/i);
      expect(getRoleAwareQuotaExceededMessage("teacher", zhCN)).toContain("扩容");
      expect(getRoleAwareQuotaExceededMessage("admin", zhCN)).toContain("AI");
    });
  });

  describe("5. Looseleaf 视觉规范红线检查", () => {
    it("Wave 57A 新增与修改的前端组件不使用 fixed inset-0、slate-*、transition-all 或 backdrop-blur", () => {
      const files = [
        "features/agent/GlobalPersonalAssistant.tsx",
        "features/shell/PersonalAISettingsDialog.tsx",
        "features/teacher/SchoolPlanAndQuotaPanel.tsx",
        "features/teacher/TeacherSystemSettingsView.tsx",
      ];
      for (const rel of files) {
        const src = readClient(rel);
        expect(src, `${rel} 不应包含 fixed inset-0`).not.toContain("fixed inset-0");
        expect(src, `${rel} 不应包含 slate-*`).not.toMatch(/\bslate-\d+/);
        expect(src, `${rel} 不应包含 transition-all`).not.toContain("transition-all");
        expect(src, `${rel} 不应包含 backdrop-blur`).not.toContain("backdrop-blur");
      }
    });
  });
});
