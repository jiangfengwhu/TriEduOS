import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AuthUser, WorkspaceRole } from "../src/shared/types";
import { SandboxProvider } from "../src/client/context/SandboxContext";
import { ThemeProvider } from "../src/client/theme/context";
import {
  AppShell,
  shouldShowTopbarStaffControls,
} from "../src/client/features/shell/AppShell";
import {
  BYOK_PROVIDERS,
  getDefaultModelForProvider,
} from "../src/client/features/shell/PersonalAISettingsDialog";
import { DEFAULT_PROVIDER_MODELS } from "../src/client/lib/ai-settings";
import {
  OPEN_AI_SETTINGS_EVENT,
  openAISettingsModal,
  type AISettingsModalTab,
} from "../src/client/lib/errors";
import {
  isTabReachableForRole,
  resolveNotificationNavigation,
} from "../src/client/lib/notification-router";
import {
  resetFeatureFlagOverrides,
  setFeatureFlagOverrides,
} from "../src/client/lib/featureFlags";

const ROOT = resolve(process.cwd());

function readClient(relPath: string): string {
  return readFileSync(resolve(ROOT, "src/client", relPath), "utf8");
}

function makeUser(role: AuthUser["role"]): AuthUser {
  return {
    id: `u_${role}_1`,
    schoolId: "sch_1",
    role,
    displayName: `${role} 测试用户`,
    displayNameEn: `${role} Test User`,
    email: `${role}@trieduos.local`,
    preferredLocale: "zh-CN",
  };
}

function renderShellForRole(role: WorkspaceRole, userRole: AuthUser["role"] = role): string {
  return renderToStaticMarkup(
    createElement(ThemeProvider, {
      children: createElement(SandboxProvider, {
        isSandbox: false,
        onUpgradeToAuth: () => {},
        children: createElement(AppShell, {
          user: makeUser(userRole),
          role,
          schoolName: "实验中学",
          navItems: [{ id: "overview", label: "工作台总览", icon: null }],
          activeTab: "overview",
          onSelectTab: () => {},
          savedAccounts: [],
          onSwitchAccount: () => {},
          onRemoveSavedAccount: () => {},
          onLogout: () => {},
          onLogoutAll: () => {},
          onRefresh: () => {},
          children: createElement("div", null, "content"),
        }),
      }),
    }),
  );
}

describe("Wave 56B：下线空转功能开关抽屉、精简全局壳层并统一全站个人 BYOK 配置", () => {
  beforeEach(() => {
    resetFeatureFlagOverrides();
  });

  afterEach(() => {
    resetFeatureFlagOverrides();
  });

  describe("1. 彻底移除空转功能开关抽屉与侧栏重复偏好组，保留通知路由兼容", () => {
    it("AppShell 不再包含功能开关抽屉、顶栏/侧栏开关入口、⌘K 开关命令或侧栏「书桌偏好」组", () => {
      const shellSrc = readClient("features/shell/AppShell.tsx");

      expect(shellSrc).not.toContain("渐进式功能开关");
      expect(shellSrc).not.toContain("功能开关抽屉");
      expect(shellSrc).not.toContain('data-testid="app-shell-flags-trigger"');
      expect(shellSrc).not.toContain("useFeatureFlags");
      expect(shellSrc).not.toContain("getToggleableFeatureFlagKeysForRole");
      expect(shellSrc).not.toContain("<SidebarGroupLabel>书桌偏好</SidebarGroupLabel>");
      // 主题与排版密度统一收口至 UnifiedPreferencesDrawer 与 ⌘K 面板
      const prefsSrc = readClient("features/shell/UnifiedPreferencesDrawer.tsx");
      expect(shellSrc).toContain('data-testid="app-shell-open-preferences"');
      expect(shellSrc).toContain('data-testid="app-shell-account-ai-settings"');
      expect(prefsSrc).toContain('data-testid="app-shell-theme-toggle"');
      expect(prefsSrc).toContain('data-testid={`app-shell-density-${opt.value}`}');
    });

    it("notification-router.ts 仍保持对 enableParentTextbooksNav 的兼容跳转逻辑", () => {
      // 默认收敛为 4 核心导航，textbooks 降级回 overview
      expect(isTabReachableForRole("parent", "textbooks")).toBe(false);
      expect(resolveNotificationNavigation("parent", "textbooks").tab).toBe("overview");

      // 显式开启开关时支持直达 textbooks
      setFeatureFlagOverrides({ enableParentTextbooksNav: true });
      expect(isTabReachableForRole("parent", "textbooks")).toBe(true);
      expect(resolveNotificationNavigation("parent", "textbooks").tab).toBe("textbooks");
    });
  });

  describe("2. 顶栏严格按角色隔离，避免对学生与家长暴露教师/开发快捷入口", () => {
    it("shouldShowTopbarStaffControls 仅对 teacher 与 admin 返回 true", () => {
      expect(shouldShowTopbarStaffControls("teacher", "teacher")).toBe(true);
      expect(shouldShowTopbarStaffControls("teacher", "admin")).toBe(true);
      expect(shouldShowTopbarStaffControls("student", "student")).toBe(false);
      expect(shouldShowTopbarStaffControls("parent", "parent")).toBe(false);
    });

    it("SSR 渲染验证：全角色顶栏均展示 ⌘K 与通知铃铛入口，个人 AI 入口仅教师/管理员可见且四视角均无功能开关抽屉", () => {
      const teacherHtml = renderShellForRole("teacher", "teacher");
      const adminHtml = renderShellForRole("teacher", "admin");
      const studentHtml = renderShellForRole("student", "student");
      const parentHtml = renderShellForRole("parent", "parent");

      for (const html of [teacherHtml, adminHtml, studentHtml, parentHtml]) {
        expect(html).not.toContain("app-shell-flags-trigger");
        expect(html).not.toContain("功能开关");
        expect(html).not.toContain("书桌偏好");
        expect(html).toContain('aria-label="刷新工作台数据"');
        // 全三端顶栏均常驻全局个人助手入口（⌘J）、全局搜索（⌘K）与统一通知铃铛
        expect(html).toContain('data-testid="app-shell-assistant-trigger"');
        expect(html).toContain('data-testid="app-shell-command-trigger"');
        expect(html).toContain('data-testid="app-shell-notifications-trigger"');
      }

      // 四视角均不再于顶栏重复渲染「个人 AI」按钮，统一收口至左下角账号菜单
      expect(teacherHtml).not.toContain('data-testid="app-shell-topbar-ai-settings"');
      expect(adminHtml).not.toContain('data-testid="app-shell-topbar-ai-settings"');
      expect(studentHtml).not.toContain('data-testid="app-shell-topbar-ai-settings"');
      expect(parentHtml).not.toContain('data-testid="app-shell-topbar-ai-settings"');
    });
  });

  describe("3. 全局 OPEN_AI_SETTINGS_EVENT 监听与全站唯一 PersonalAISettingsDialog", () => {
    it("AppShell 注册 window 级 OPEN_AI_SETTINGS_EVENT 监听并响应 openAISettingsModal('personal')", () => {
      const shellSrc = readClient("features/shell/AppShell.tsx");
      expect(shellSrc).toContain("OPEN_AI_SETTINGS_EVENT");
      expect(shellSrc).toContain("window.addEventListener(OPEN_AI_SETTINGS_EVENT");
      expect(shellSrc).toContain("window.removeEventListener(OPEN_AI_SETTINGS_EVENT");
      expect(shellSrc).toContain('if (tab === "personal" || tab === "instructions")');
      expect(shellSrc).toContain("setAiSettingsOpen(true)");

      // 验证 openAISettingsModal("personal") 正确派发 trieduos:open-ai-settings 自定义事件
      const originalWindow = globalThis.window;
      const receivedTabs: AISettingsModalTab[] = [];
      const mockWindow = {
        dispatchEvent(ev: CustomEvent<{ tab: AISettingsModalTab }>) {
          if (ev.type === OPEN_AI_SETTINGS_EVENT) {
            receivedTabs.push(ev.detail.tab);
          }
          return true;
        },
      };
      Object.defineProperty(globalThis, "window", {
        value: mockWindow,
        configurable: true,
        writable: true,
      });
      try {
        openAISettingsModal("personal");
        expect(receivedTabs).toEqual(["personal"]);
      } finally {
        if (originalWindow === undefined) {
          delete (globalThis as { window?: unknown }).window;
        } else {
          Object.defineProperty(globalThis, "window", {
            value: originalWindow,
            configurable: true,
            writable: true,
          });
        }
      }
    });

    it("PersonalAISettingsDialog 与 ai-settings.ts 默认模型映射完全一致，且仅 custom 展示 Base URL", () => {
      expect(DEFAULT_PROVIDER_MODELS).toEqual({
        openai: "gpt-4o-mini",
        gemini: "gemini-2.5-flash",
        anthropic: "claude-3-5-sonnet-latest",
        custom: "deepseek-chat",
      });
      for (const item of BYOK_PROVIDERS) {
        expect(getDefaultModelForProvider(item.id)).toBe(DEFAULT_PROVIDER_MODELS[item.id]);
      }

      const dialogSrc = readClient("features/shell/PersonalAISettingsDialog.tsx");
      expect(dialogSrc).toContain('provider === "custom"');
      expect(dialogSrc).toContain('data-testid="personal-ai-settings-dialog"');
      expect(dialogSrc).not.toContain("sessionStorage");
    });

    it("全前端仅保留单一 PersonalAISettingsDialog：StudentSettingsDialog、助教条内联表单与教师独立表单均已移除或收口", () => {
      const studentSharedSrc = readClient("features/student/shared.tsx");
      const studentWbSrc = readClient("features/workspaces/StudentWorkbench.tsx");
      const agentBarSrc = readClient("features/agent/GlobalPersonalAssistant.tsx");
      const teacherSysSrc = readClient("features/teacher/TeacherSystemSettingsView.tsx");

      // 学生端：移除重复弹窗与工作台顶部重复个人 AI 配置按钮，统一收口至左下角账号菜单
      expect(studentSharedSrc).not.toContain("StudentSettingsDialog");
      expect(studentSharedSrc).not.toContain("saveClientAISettings");
      expect(studentWbSrc).not.toContain("StudentSettingsDialog");
      expect(studentWbSrc).not.toContain('data-testid="student-workbench-ai-settings-btn"');

      // 助教条：移除过期内联表单与错误 sessionStorage 说明，统一调用全局弹窗
      expect(agentBarSrc).not.toContain('data-testid="inline-ai-byok-form"');
      expect(agentBarSrc).not.toContain("sessionStorage");
      expect(agentBarSrc).not.toContain("saveClientAISettings");
      expect(agentBarSrc).toContain('openAISettingsModal("personal")');

      // 教师系统设置页：移除重复的只读个人 BYOK 卡片，保留顶栏轻量「管理个人 AI 配置」按钮，保留学校级 AI 配置不变
      expect(teacherSysSrc).not.toContain('data-testid="teacher-personal-byok-summary"');
      expect(teacherSysSrc).toContain('data-testid="teacher-manage-personal-ai-btn"');
      expect(teacherSysSrc).toContain("管理个人 AI 配置");
      expect(teacherSysSrc).toContain('openAISettingsModal("personal")');
      expect(teacherSysSrc).not.toContain("saveClientAISettings");
      expect(teacherSysSrc).not.toContain("handleSavePersonalByok");
      // 学校级 AI 配置保持不变
      expect(teacherSysSrc).toContain("saveSchoolAISettings");
      expect(teacherSysSrc).toContain("testSchoolAISettings");
    });
  });
});
