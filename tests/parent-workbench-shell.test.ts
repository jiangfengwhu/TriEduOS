import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ParentWorkbenchShell } from "../src/client/components/parent/ParentWorkbenchShell";
import { ConfirmProvider } from "../src/client/components/ui/ConfirmDialog";
import { I18nProvider } from "../src/client/i18n/context";
import { createDefaultAISettings } from "../src/client/lib/ai-settings";
import {
  resetFeatureFlagOverrides,
  setFeatureFlagOverrides,
} from "../src/client/lib/featureFlags";
import { ThemeProvider } from "../src/client/theme/context";
import { ParentWorkspace } from "../src/client/views/ParentWorkspace";
import type { AuthUser, WorkspaceDashboardResponse } from "../src/shared/types";

function readSource(relPath: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), relPath), "utf8");
}

const mockAISettings = createDefaultAISettings();

const mockParentUser: AuthUser = {
  id: "user-parent-1",
  schoolId: "school-1",
  role: "parent",
  email: "zhang.wei@parent.trieduos.edu",
  displayName: "张伟",
  displayNameEn: "Wei Zhang",
  preferredLocale: "zh-CN",
  isDemo: true,
};

const mockDashboard: WorkspaceDashboardResponse = {
  role: "parent",
  dataSource: "postgres",
  school: {
    id: "school-1",
    name: "实验中学",
    nameEn: "Experimental Middle School",
    code: "EXP-01",
  },
  currentUser: {
    id: "user-parent-1",
    role: "parent",
    displayName: "张伟",
    displayNameEn: "Wei Zhang",
  },
  stats: {
    primaryCount: 94,
    secondaryCount: 2,
    tertiaryValue: "67%",
    quaternaryCount: 82,
  },
  classes: [],
  courses: [],
  assignments: [],
  announcements: [],
  attendance: [],
  materials: [],
  messages: [],
  childSummary: {
    studentId: "student-1",
    displayName: "张宇涵",
    displayNameEn: "Yuhan Zhang",
    className: "八年级2班",
    classNameEn: "Grade 8 Class 2",
    attendanceRate: 67,
    averageScore: 94,
    completedAssignments: 2,
    totalAssignments: 3,
  },
  linkedChildren: [
    {
      studentId: "student-1",
      displayName: "张宇涵",
      displayNameEn: "Yuhan Zhang",
      className: "八年级2班",
      classNameEn: "Grade 8 Class 2",
      relationship: "father",
      attendanceRate: 67,
      averageScore: 94,
      completedAssignments: 2,
      totalAssignments: 3,
    },
    {
      studentId: "student-2",
      displayName: "张宇轩",
      displayNameEn: "Yuxuan Zhang",
      className: "五年级1班",
      classNameEn: "Grade 5 Class 1",
      relationship: "father",
      attendanceRate: 96,
      averageScore: 91,
      completedAssignments: 4,
      totalAssignments: 4,
    },
  ],
};

function renderParentShell(overrides?: {
  activeTab?: string;
  unreadAttendanceCount?: number;
  unreadMessageCount?: number;
  unreadNotificationCount?: number;
  unreadByChild?: Record<string, number>;
  selectedChildId?: string;
  isDemo?: boolean;
}) {
  return renderToStaticMarkup(
    createElement(
      ThemeProvider,
      null,
      createElement(
        I18nProvider,
        null,
        createElement(ParentWorkbenchShell, {
          authUser: {
            ...mockParentUser,
            isDemo: overrides?.isDemo ?? true,
          },
          role: "parent",
          onSwitchDemoRole: () => {},
          onSignOut: () => {},
          activeTab: overrides?.activeTab ?? "overview",
          onChangeTab: () => {},
          dashboard: mockDashboard,
          providersData: null,
          aiSettings: mockAISettings,
          onOpenAIModal: () => {},
          onOpenChangePassword: () => {},
          unreadAttendanceCount: overrides?.unreadAttendanceCount ?? 2,
          unreadMessageCount: overrides?.unreadMessageCount ?? 1,
          unreadNotificationCount: overrides?.unreadNotificationCount ?? 3,
          selectedChildId: overrides?.selectedChildId ?? "student-1",
          onSelectChild: () => {},
          unreadByChild: overrides?.unreadByChild ?? { "student-1": 1, "student-2": 4 },
          onRequestBindChild: () => {},
          onRequestManageChildren: () => {},
          children: createElement("div", { "data-testid": "parent-slot" }, "parent-content"),
        }),
      ),
    ),
  );
}

function renderParentWorkspace(activeTab = "overview") {
  return renderToStaticMarkup(
    createElement(
      ThemeProvider,
      null,
      createElement(
        I18nProvider,
        null,
        createElement(
          ConfirmProvider,
          null,
          createElement(ParentWorkspace, {
            activeTab,
            dashboard: mockDashboard,
            aiSettings: mockAISettings,
            selectedChildId: "student-1",
            onSelectChild: () => {},
            onRefresh: async () => {},
            onChangeTab: () => {},
            unreadByChild: { "student-1": 1, "student-2": 2 },
          }),
        ),
      ),
    ),
  );
}

describe("Wave 23-4: ParentWorkbenchShell 独立家长端壳层与底部导航栏", () => {
  it("渲染移动端固定 4 项单手底部导航栏、aria-current=page、48px 触摸热区及未读角标", () => {
    const html = renderParentShell({
      activeTab: "overview",
      unreadAttendanceCount: 2,
      unreadMessageCount: 5,
    });

    expect(html).toContain('data-testid="parent-workbench-shell"');
    expect(html).toContain('data-role="parent"');
    expect(html).toContain('data-testid="parent-bottom-nav"');
    expect(html).toContain("parent-bottom-nav");
    expect(html).toContain("parent-main-safe-bottom");

    // 4 项高频底部入口
    expect(html).toContain('data-testid="parent-bottom-nav-overview"');
    expect(html).toContain('data-testid="parent-bottom-nav-weekly-reports"');
    expect(html).toContain('data-testid="parent-bottom-nav-attendance"');
    expect(html).toContain('data-testid="parent-bottom-nav-communication"');
    expect(html).toContain("伴学");
    expect(html).toContain("周报");
    expect(html).toContain("课表");
    expect(html).toContain("家校");

    // 触摸热区 >= 48px 且高亮项具备 aria-current="page"
    expect(html).toContain("min-h-[48px]");
    expect(html).toMatch(
      /data-testid="parent-bottom-nav-overview"[^>]*aria-current="page"/,
    );

    // 未读角标实时透出
    expect(html).toContain('data-testid="parent-bottom-nav-badge-attendance"');
    expect(html).toContain(">2<");
    expect(html).toContain('data-testid="parent-bottom-nav-badge-communication"');
    expect(html).toContain(">5<");

    // 切换至 attendance 时，aria-current="page" 迁移至课表项
    const attendanceHtml = renderParentShell({ activeTab: "attendance" });
    expect(attendanceHtml).toMatch(
      /data-testid="parent-bottom-nav-attendance"[^>]*aria-current="page"/,
    );
  });

  it("移除移动端汉堡抽屉与传统 288px 静态后台侧边栏，顶栏集成多子女快切胶囊与桌面 4 项默认水平导航（按开关恢复教材标准与快捷键）", () => {
    resetFeatureFlagOverrides();
    try {
      const html = renderParentShell({ activeTab: "overview" });

      // 不包含传统汉堡抽屉与左侧静态侧边栏
      expect(html).not.toContain('id="mobile-nav-drawer"');
      expect(html).not.toContain("<aside");

      // 顶栏多子女快切胶囊与 + 绑定按钮，透出其他子女未读计数
      expect(html).toContain('data-testid="parent-child-switcher-trigger"');
      expect(html).toContain("张宇涵 · 八年级2班");
      expect(html).toContain('data-testid="parent-header-add-child-btn"');
      expect(html).toContain('data-testid="parent-other-children-unread"');
      expect(html).toContain(">4<");

      // 桌面端默认极简 4 项水平导航（默认收敛 textbooks）
      expect(html).toContain('data-testid="parent-desktop-nav"');
      expect(html).toContain('data-testid="parent-desktop-nav-overview"');
      expect(html).toContain('data-testid="parent-desktop-nav-weekly-reports"');
      expect(html).toContain('data-testid="parent-desktop-nav-attendance"');
      expect(html).toContain('data-testid="parent-desktop-nav-communication"');
      expect(html).not.toContain('data-testid="parent-desktop-nav-textbooks"');

      // 工具入口：默认隐藏开发者快捷键，保留家长头像菜单
      expect(html).not.toContain('data-testid="command-center-trigger"');
      expect(html).toContain('data-testid="desktop-account-menu-btn"');

      // 开启对应功能开关后恢复教材标准与快捷键
      setFeatureFlagOverrides({ enableParentTextbooksNav: true, showDevShortcuts: true });
      const enabledHtml = renderParentShell({ activeTab: "overview" });
      expect(enabledHtml).toContain('data-testid="parent-desktop-nav-textbooks"');
      expect(enabledHtml).toContain('data-testid="command-center-trigger"');
    } finally {
      resetFeatureFlagOverrides();
    }
  });

  it("将演示模式三端切换收敛至账号头像菜单内，且源码具备完整的子女切换与演示角色切换入口", () => {
    const shellSrc = readSource("src/client/components/parent/ParentWorkbenchShell.tsx");

    expect(shellSrc).toContain('data-testid="parent-demo-role-switcher"');
    expect(shellSrc).toContain('data-testid={`parent-demo-switch-${item}`}');
    expect(shellSrc).toContain("onSwitchDemoRole(item)");
    expect(shellSrc).toContain('data-testid="parent-child-switcher-menu"');
    expect(shellSrc).toContain('data-testid={`parent-switch-child-${child.studentId}`}');
    expect(shellSrc).toContain('data-testid="parent-menu-bind-child-btn"');
    expect(shellSrc).toContain('data-testid="parent-menu-manage-children-btn"');
    expect(shellSrc).toContain("focus-visible:ring-2");
  });

  it("App.tsx 仅为家长角色挂载独立 LazyParentWorkbenchShell，保持教师端与学生端复用 LazyAppShell", () => {
    const appSrc = readSource("src/client/App.tsx");

    expect(appSrc).toContain("loadParentWorkbenchShellChunk");
    expect(appSrc).toContain("LazyParentWorkbenchShell");
    expect(appSrc).toContain('role === "parent" ? (');
    expect(appSrc).toContain("<LazyParentWorkbenchShell");
    expect(appSrc).toContain("<LazyAppShell");
  });
});

describe("Wave 23-4: ParentWorkspace 低焦虑成长手账首屏与视觉底座统一", () => {
  it("首屏渲染哑光成长手账头与单行三项轻进展条，默认折叠教材标准入口（按开关恢复），不再渲染深棕横幅或 4 格 KPI", () => {
    resetFeatureFlagOverrides();
    try {
      const html = renderParentWorkspace("overview");

      expect(html).toContain('data-testid="parent-growth-journal-header"');
      expect(html).toContain("伴学手账 · 本周概览");
      expect(html).toContain("张宇涵的本周成长手账");
      expect(html).not.toContain('data-testid="parent-textbooks-quick-entry"');
      expect(html).toContain('data-testid="parent-progress-summary-strip"');
      expect(html).toContain('data-testid="parent-summary-attendance"');
      expect(html).toContain('data-testid="parent-summary-tasks"');
      expect(html).toContain('data-testid="parent-summary-score"');
      expect(html).toContain("67%");
      expect(html).toContain("94%");

      // 确认移除旧版深棕渐变横幅与 4 格 KPI 网格
      expect(html).not.toContain("parent-warm-hero");
      expect(html).not.toContain("parent-stat-attendance");
      expect(html).not.toContain("parent-mobile-kpi-toggle");

      // 开启 enableParentTextbooksNav 后恢复教材标准快捷入口
      setFeatureFlagOverrides({ enableParentTextbooksNav: true });
      const enabledHtml = renderParentWorkspace("overview");
      expect(enabledHtml).toContain('data-testid="parent-textbooks-quick-entry"');
      expect(enabledHtml).toContain("教材标准");
    } finally {
      resetFeatureFlagOverrides();
    }
  });

  it("子页面保留中性精简顶栏、子女切换徽标与管理子女按钮", () => {
    const html = renderParentWorkspace("attendance");

    expect(html).toContain('data-testid="parent-subpage-header"');
    expect(html).toContain('data-testid="parent-hero-child-badge"');
    expect(html).toContain('data-testid="manage-children-button"');
  });

  it("index.css 清理 .parent-warm-hero、对齐 Looseleaf 日间 #ebe7dd 与夜间暖墨 #171411 桌面底座并配置 safe-area-inset-bottom", () => {
    const css = readSource("src/client/index.css");

    expect(css).not.toContain(".parent-warm-hero");
    expect(css).not.toContain("--surface-canvas: #f8f6f2;");
    expect(css).toContain("--surface-canvas: #ebe7dd;");
    expect(css).toContain("--surface-canvas: #171411;");
    expect(css).toContain(".parent-bottom-nav");
    expect(css).toContain("env(safe-area-inset-bottom");
    expect(css).toContain(".parent-main-safe-bottom");
    expect(css).toContain(".parent-journal-card");
  });

  it("家长端助手检索与上下文挂载严格收窄至 selectedChildId，同时保留 CommandCenterDialog 跨子女全局检索", () => {
    const drawerSrc = readSource("src/client/components/agent/GlobalAgentDrawer.tsx");
    const popoverSrc = readSource("src/client/components/agent/AgentComposerPopovers.tsx");
    const cmdSrc = readSource("src/client/components/CommandCenterDialog.tsx");
    const providerSrc = readSource("src/client/agent/GlobalAgentProvider.tsx");

    expect(drawerSrc).toContain("selectedChildId");
    expect(drawerSrc).toContain("...(studentId ? { studentId } : {})");
    expect(popoverSrc).toContain("studentId?: string");
    expect(popoverSrc).toContain("...(studentId ? { studentId } : {})");
    // CommandCenterDialog 保持不传 studentId，保留家长跨子女全局跳转能力
    expect(cmdSrc).not.toContain("studentId");
    // GlobalAgentProvider 手动挂载校验子女归属并按 targetScope 入队跨子女草稿
    expect(providerSrc).toContain("validateParentEntityAttachmentScope");
    expect(providerSrc).toContain("resolveWorkspaceActionTargetScope");
    expect(providerSrc).toContain("clearScope(prevScopeKey)");
  });
});
