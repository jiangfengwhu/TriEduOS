import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { I18nProvider, ThemeProvider } from "@/core";
import {
  ALL_FEATURE_FLAG_KEYS,
  DEFAULT_FEATURE_FLAGS_BY_ROLE,
  getFeatureFlags,
  resetFeatureFlagOverrides,
  setFeatureFlagOverrides,
} from "@/lib/featureFlags";
import {
  isTabReachableForRole,
  resolveNotificationNavigation,
} from "@/lib/notification-router";
import { SchoolPlanAndQuotaPanel } from "@/features/teacher/SchoolPlanAndQuotaPanel";
import { SchoolStaffManagementPanel } from "@/features/teacher/SchoolStaffManagementPanel";
import { TeacherSystemSettingsView } from "@/features/teacher/TeacherSystemSettingsView";
import { UnifiedPreferencesDrawer } from "@/features/shell/UnifiedPreferencesDrawer";

const ROOT = resolve(__dirname, "..");
const CLIENT_DIR = resolve(ROOT, "src/client");

function readClient(relPath: string): string {
  return readFileSync(resolve(CLIENT_DIR, relPath), "utf8");
}

describe("统一偏好设置中心、功能开关清理、校级治理拆分与教职工页内向导", () => {
  beforeEach(() => {
    resetFeatureFlagOverrides();
  });

  afterEach(() => {
    resetFeatureFlagOverrides();
  });

  describe("1. 统一偏好设置中心与全站入口对称", () => {
    it("UnifiedPreferencesDrawer 整合外观/密度/语言、通知偏好与账号安全三大分区", () => {
      const prefsSrc = readClient("features/shell/UnifiedPreferencesDrawer.tsx");

      expect(prefsSrc).toContain('data-testid="unified-preferences-drawer"');
      expect(prefsSrc).toContain('data-testid={`preferences-tab-${sec.id}`}');
      expect(prefsSrc).toContain('id: "appearance"');
      expect(prefsSrc).toContain('id: "notifications"');
      expect(prefsSrc).toContain('id: "security"');
      expect(prefsSrc).toContain('data-testid="app-shell-theme-toggle"');
      expect(prefsSrc).toContain('data-testid={`app-shell-density-${opt.value}`}');
      expect(prefsSrc).toContain('data-testid="app-shell-locale-zh"');
      expect(prefsSrc).toContain('data-testid="app-shell-locale-en"');
      expect(prefsSrc).toContain("NotificationPreferencesPanel");
      expect(prefsSrc).toContain("AccountSecurityPanel");

      // 确保组件在关闭态可无异常 SSR 渲染
      const html = renderToStaticMarkup(
        createElement(I18nProvider, {
          children: createElement(ThemeProvider, {
            children: createElement(UnifiedPreferencesDrawer, {
              open: false,
              onOpenChange: () => {},
              initialSection: "appearance",
              sectionRequestId: 1,
              role: "teacher",
              user: {
                id: "t-1",
                email: "teacher@school.edu.cn",
                displayName: "张老师",
                displayNameEn: "Teacher Zhang",
                role: "teacher",
                schoolId: "school-1",
                preferredLocale: "zh-CN",
              },
              onOpenAISettings: () => {},
              canUseParentFamilyPack: false,
              onOpenParentFamilyPack: () => {},
              onLogout: () => {},
            }),
          }),
        }),
      );
      expect(typeof html).toBe("string");
    });

    it("AppShell 收口侧栏账号菜单、移除顶栏独立语言下拉并贯通通知收件箱偏好直达", () => {
      const shellSrc = readClient("features/shell/AppShell.tsx");

      expect(shellSrc).toMatch(/const\s+UnifiedPreferencesDrawer\s*=\s*lazy\(/);
      expect(shellSrc).toContain('data-testid="app-shell-open-preferences"');
      expect(shellSrc).toContain('openPreferencesCenter("notifications")');
      expect(shellSrc).not.toContain('data-testid="app-shell-locale-trigger"');
      expect(shellSrc).not.toContain('data-testid="app-shell-account-notification-settings"');
      expect(shellSrc).not.toContain('data-testid="app-shell-account-security"');
      expect(shellSrc).not.toContain("NotificationPreferencesDialog");
      expect(shellSrc).not.toContain("AccountSecurityDialog");
    });

    it("ShellCommandPalette (⌘K) 补齐偏好设置中心、通知免打扰与账号安全快捷命令", () => {
      const paletteSrc = readClient("features/shell/ShellCommandPalette.tsx");

      expect(paletteSrc).toContain('data-testid="command-palette-open-preferences"');
      expect(paletteSrc).toContain('data-testid="command-palette-notification-preferences"');
      expect(paletteSrc).toContain('data-testid="command-palette-account-security"');
      expect(paletteSrc).toContain('onOpenPreferences("appearance")');
      expect(paletteSrc).toContain('onOpenPreferences("notifications")');
      expect(paletteSrc).toContain('onOpenPreferences("security")');
    });
  });

  describe("2. 零消费 Feature Flags 清理与家长教材导航开关保留", () => {
    it("ALL_FEATURE_FLAG_KEYS 仅保留唯一有效开关 enableParentTextbooksNav", () => {
      expect(ALL_FEATURE_FLAG_KEYS).toEqual(["enableParentTextbooksNav"]);
      expect(DEFAULT_FEATURE_FLAGS_BY_ROLE.parent.enableParentTextbooksNav).toBe(false);
      expect(getFeatureFlags("parent")).toEqual({ enableParentTextbooksNav: false });

      setFeatureFlagOverrides({ enableParentTextbooksNav: true });
      expect(getFeatureFlags("parent").enableParentTextbooksNav).toBe(true);
      expect(isTabReachableForRole("parent", "textbooks")).toBe(true);
      expect(resolveNotificationNavigation("parent", "textbooks").tab).toBe("textbooks");

      resetFeatureFlagOverrides();
      expect(getFeatureFlags("parent").enableParentTextbooksNav).toBe(false);
      expect(isTabReachableForRole("parent", "textbooks")).toBe(false);
    });

    it("featureFlags.ts 已清除 10 个零消费开关与冗余元数据", () => {
      const flagsSrc = readClient("lib/featureFlags.ts");
      const removedSymbols = [
        "showAgentTasksAudit",
        "showTopbarAiSettings",
        "showDevShortcuts",
        "enableDrawerSocraticMirror",
        "enableStemWorkbench",
        "enableKnowledgeGraphDag",
        "enableOerJsonImport",
        "enableSchoolAutoSchedule",
        "enableClassroomToolkit",
        "enableInlineAdminOps",
        "TOGGLEABLE_FEATURE_FLAGS_BY_ROLE",
        "FEATURE_FLAG_METADATA",
        "getToggleableFeatureFlagKeysForRole",
      ];
      for (const symbol of removedSymbols) {
        expect(flagsSrc, `featureFlags.ts 仍残留废弃符号: ${symbol}`).not.toContain(symbol);
      }
    });
  });

  describe("3. 清理不可达非管理员扩容卡片、重复 BYOK 卡片并拆分校级治理子视图", () => {
    const planPanelProps = {
      userRole: "admin" as const,
      myQuota: null,
      usageReport: null,
      quotas: [],
      guardWrite: () => true,
      onRefreshParent: async () => {},
    };

    it("SchoolPlanAndQuotaPanel 支持按 section 按需渲染套餐/发票与扩容审批，且非管理员返回空", () => {
      const plansHtml = renderToStaticMarkup(
        createElement(I18nProvider, {
          children: createElement(ThemeProvider, {
            children: createElement(SchoolPlanAndQuotaPanel, {
              ...planPanelProps,
              section: "plans",
            }),
          }),
        }),
      );
      expect(plansHtml).toContain('data-testid="admin-school-plan-card"');
      expect(plansHtml).not.toContain('data-testid="admin-quota-requests-card"');

      const expansionsHtml = renderToStaticMarkup(
        createElement(I18nProvider, {
          children: createElement(ThemeProvider, {
            children: createElement(SchoolPlanAndQuotaPanel, {
              ...planPanelProps,
              section: "expansions",
            }),
          }),
        }),
      );
      expect(expansionsHtml).toContain('data-testid="admin-quota-requests-card"');
      expect(expansionsHtml).not.toContain('data-testid="admin-school-plan-card"');

      const nonAdminHtml = renderToStaticMarkup(
        createElement(I18nProvider, {
          children: createElement(ThemeProvider, {
            children: createElement(SchoolPlanAndQuotaPanel, {
              ...planPanelProps,
              userRole: "teacher",
              section: "all",
            }),
          }),
        }),
      );
      expect(nonAdminHtml).toBe("");

      const panelSrc = readClient("features/teacher/SchoolPlanAndQuotaPanel.tsx");
      expect(panelSrc).not.toContain("teacher-quota-expansion-card");
      expect(panelSrc).not.toContain("teacherExtraTokens");
    });

    it("TeacherSystemSettingsView 移除重复 BYOK 卡片与运维台，拆解 AI 配额与套餐管理为 2 个按需子视图", () => {
      const sysSrc = readClient("features/teacher/TeacherSystemSettingsView.tsx");

      expect(sysSrc).not.toContain('data-testid="teacher-personal-byok-summary"');
      expect(sysSrc).toContain('data-testid="teacher-manage-personal-ai-btn"');
      expect(sysSrc).toContain('data-testid="governance-subtab-plans"');
      expect(sysSrc).toContain('data-testid="governance-subtab-expansions"');
      expect(sysSrc).not.toContain('data-testid="governance-subtab-observability"');
      expect(sysSrc).not.toContain('data-testid="admin-kpi-open-errors"');
      expect(sysSrc).toContain('section="plans"');
      expect(sysSrc).toContain('section="expansions"');

      // SSR 渲染验证管理员视角下默认可渲染无报错
      const html = renderToStaticMarkup(
        createElement(I18nProvider, {
          children: createElement(ThemeProvider, {
            children: createElement(TeacherSystemSettingsView, {
              userId: "admin-1",
              userRole: "admin",
            }),
          }),
        }),
      );
      expect(html).toContain('data-testid="teacher-manage-personal-ai-btn"');
      expect(html).not.toContain('data-testid="teacher-personal-byok-summary"');
    });
  });

  describe("4. SchoolStaffManagementPanel 重型弹窗拆解为全宽页内分步向导", () => {
    it("移除 sm:max-w-3xl / sm:max-w-xl 重型弹窗，提供全宽 3 步批量导入与离职交接向导", () => {
      const staffSrc = readClient("features/teacher/SchoolStaffManagementPanel.tsx");

      expect(staffSrc).not.toContain("sm:max-w-3xl");
      expect(staffSrc).not.toContain("sm:max-w-xl");
      expect(staffSrc).toContain('data-testid="staff-batch-import-wizard"');
      expect(staffSrc).toContain('data-testid="staff-import-stepper"');
      expect(staffSrc).toContain('data-testid="staff-import-preview-table"');
      expect(staffSrc).toContain('data-testid="staff-offboard-wizard"');
      expect(staffSrc).toContain('data-testid="staff-offboard-stepper"');
      expect(staffSrc).toContain('data-testid="staff-wizard-back-btn"');
      // 保留轻量单人开通 Dialog
      expect(staffSrc).toContain('data-testid="provision-teacher-submit"');

      // SSR 渲染默认花名册视图
      const html = renderToStaticMarkup(
        createElement(I18nProvider, {
          children: createElement(ThemeProvider, {
            children: createElement(SchoolStaffManagementPanel, {
              currentUserId: "admin-1",
              guardWrite: () => true,
            }),
          }),
        }),
      );
      expect(html).toContain('data-testid="school-staff-management-panel"');
      expect(html).toContain('data-testid="staff-open-provision-btn"');
      expect(html).toContain('data-testid="staff-open-csv-btn"');
    });
  });

  describe("5. Looseleaf 视觉红线静态防回归扫描", () => {
    it("本次新建与重构的所有前端组件零违反 Looseleaf 视觉红线", () => {
      const files = [
        "features/shell/UnifiedPreferencesDrawer.tsx",
        "features/shell/AppShell.tsx",
        "features/shell/ShellCommandPalette.tsx",
        "features/shell/NotificationPreferencesDialog.tsx",
        "features/shell/AccountSecurityDialog.tsx",
        "features/teacher/SchoolPlanAndQuotaPanel.tsx",
        "features/teacher/TeacherSystemSettingsView.tsx",
        "features/teacher/SchoolStaffManagementPanel.tsx",
      ];
      const forbiddenPatterns = [
        /\bfixed\s+inset-0\b/,
        /\bslate-\d+/,
        /\btransition-all\b/,
        /\bbackdrop-blur/,
        /\bbg-white\b/,
      ];
      for (const relPath of files) {
        const src = readClient(relPath);
        for (const pattern of forbiddenPatterns) {
          expect(src, `${relPath} 违反 Looseleaf 视觉红线: ${pattern}`).not.toMatch(pattern);
        }
      }
    });
  });
});
