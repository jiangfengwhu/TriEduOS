import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import React from "react";
import { canRoleConfigurePersonalByok } from "../src/client/features/shell/personal-byok-access";
import {
  MAX_SEARCH_BUILTIN_AI_ITEMS,
  MAX_SEARCH_CUSTOM_TEMPLATES,
  MAX_SEARCH_GROUP_ITEMS,
  MAX_SEARCH_NAV_ITEMS,
  MAX_SEARCH_RECENT_ITEMS,
  planSearchStateCommandSections,
  scoreLocalCommandMatch,
} from "../src/client/features/shell/ShellCommandPalette";
import { CommandShortcut } from "../src/client/components/ui/command";
import type { ShellCommandGroup, ShellNavItem } from "../src/client/features/shell/types";

const CLIENT_DIR = resolve(process.cwd(), "src/client");

function readClient(relPath: string): string {
  return readFileSync(resolve(CLIENT_DIR, relPath), "utf8");
}

describe("命令面板前端性能优化与解耦验证", () => {
  describe("1. 纯函数抽离与首开分包解耦", () => {
    it("personal-byok-access 仅含纯函数逻辑且严格限定 admin 角色", () => {
      expect(canRoleConfigurePersonalByok("admin")).toBe(true);
      expect(canRoleConfigurePersonalByok("teacher")).toBe(false);
      expect(canRoleConfigurePersonalByok("student")).toBe(false);
      expect(canRoleConfigurePersonalByok("parent")).toBe(false);
      expect(canRoleConfigurePersonalByok(undefined)).toBe(false);
    });

    it("ShellCommandPalette 与 UnifiedPreferencesDrawer 均从 personal-byok-access 引用，解除对 PersonalAISettingsDialog 的静态耦合", () => {
      const paletteSrc = readClient("features/shell/ShellCommandPalette.tsx");
      const prefsSrc = readClient("features/shell/UnifiedPreferencesDrawer.tsx");
      const dialogSrc = readClient("features/shell/PersonalAISettingsDialog.tsx");

      expect(paletteSrc).toContain('from "./personal-byok-access"');
      expect(paletteSrc).not.toContain('from "./PersonalAISettingsDialog"');
      expect(prefsSrc).toContain('from "./personal-byok-access"');
      expect(dialogSrc).toContain('from "./personal-byok-access"');
      expect(dialogSrc).toContain("export { canRoleConfigurePersonalByok }");
    });
  });

  describe("2. 壳层命令面板状态与 ⌘K 快捷键隔离", () => {
    it("AppShell 将 commandOpen、commandHasOpened 与 ⌘K 监听隔离至 CommandPaletteController 子组件", () => {
      const shellSrc = readClient("features/shell/AppShell.tsx");

      expect(shellSrc).toContain("function CommandPaletteController(");
      expect(shellSrc).toContain("<CommandPaletteController");

      const controllerStart = shellSrc.indexOf("function CommandPaletteController(");
      const innerStart = shellSrc.indexOf("function AppShellInner(");
      expect(controllerStart).toBeGreaterThan(-1);
      expect(innerStart).toBeGreaterThan(controllerStart);

      const controllerSrc = shellSrc.slice(controllerStart, innerStart);
      const innerSrc = shellSrc.slice(innerStart);

      // commandOpen / commandHasOpened 仅存在于 CommandPaletteController 中，避免壳层整树重渲染
      expect(controllerSrc).toContain("const [commandOpen, setCommandOpen] = useState(false);");
      expect(controllerSrc).toContain(
        "const [commandHasOpened, setCommandHasOpened] = useState(false);",
      );
      expect(controllerSrc).toContain('if (key === "k")');
      expect(controllerSrc).toContain("if (!canOpenCommandPalette && commandOpen)");

      expect(innerSrc).not.toContain("const [commandOpen, setCommandOpen]");
      expect(innerSrc).not.toContain("const [commandHasOpened, setCommandHasOpened]");
      expect(innerSrc).toContain("openCommandPaletteRef");
      expect(innerSrc).toContain("onClick={handleOpenCommandPalette}");
    });
  });

  describe("3. 基础命令组件消除双次挂载、同步布局读取与高频 useInk", () => {
    it("command.tsx 移除 StatusSlotContext 双次挂载、ResizeObserver 同步测量与 useLayoutEffect，并禁用 Separator/Shortcut 手绘测量", () => {
      const commandSrc = readClient("components/ui/command.tsx");

      // 无双次挂载 Portal slot
      expect(commandSrc).not.toContain("StatusSlotContext");
      expect(commandSrc).not.toContain("setSlot");
      expect(commandSrc).not.toContain("createPortal");

      // 无 ResizeObserver 同步 scrollHeight / scrollTop / clientHeight 测量
      expect(commandSrc).not.toContain("ResizeObserver");
      expect(commandSrc).not.toContain("scrollHeight");
      expect(commandSrc).not.toContain("clientHeight");

      // 保留隐藏滚动条与纯 CSS 底部渐隐遮罩
      expect(commandSrc).toContain("[scrollbar-width:none]");
      expect(commandSrc).toContain("ll-command-scroll-fade");

      // useFreshActiveDescendant 不再使用阻塞绘制的 useLayoutEffect
      expect(commandSrc).not.toContain("useLayoutEffect");
      expect(commandSrc).toContain("requestAnimationFrame");

      // CommandSeparator 复用 disableInk，CommandShortcut 使用纯 CSS 键帽且不导入 Kbd
      expect(commandSrc).toContain("disableInk");
      expect(commandSrc).not.toContain('@/components/ui/kbd');

      const shortcutHtml = renderToStaticMarkup(
        React.createElement(CommandShortcut, null, "⌘/"),
      );
      expect(shortcutHtml).toContain('data-slot="kbd"');
      expect(shortcutHtml).toContain('data-ink-disabled="true"');
      expect(shortcutHtml).toContain("⌘/");
      expect(shortcutHtml).not.toContain("<svg");
    });
  });

  describe("4. 首字符输入延迟过滤与分组上限截断", () => {
    it("ShellCommandPalette 使用 useDeferredValue 驱动本地过滤并保留现有交互契约", () => {
      const paletteSrc = readClient("features/shell/ShellCommandPalette.tsx");

      expect(paletteSrc).toContain("useDeferredValue");
      expect(paletteSrc).toContain("planSearchStateCommandSections");
      expect(paletteSrc).toContain("onCompositionStart");
      expect(paletteSrc).toContain("onCompositionEnd");
      expect(paletteSrc).toContain("GLOBAL_SEARCH_DEBOUNCE_MS");
    });

    it("scoreLocalCommandMatch 支持大小写无关子串、多词及顺序模糊匹配", () => {
      expect(scoreLocalCommandMatch("新建教案与备课", "教案")).toBe(2);
      expect(scoreLocalCommandMatch("打开偏好设置中心 settings preferences", "settings")).toBe(2);
      expect(scoreLocalCommandMatch("界面语言：English（Beta 实验版）", "en beta")).toBe(2);
      expect(scoreLocalCommandMatch("布置课堂作业", "布作")).toBe(1);
      expect(scoreLocalCommandMatch("布置课堂作业", "不存在的词")).toBe(0);
    });

    it("planSearchStateCommandSections 在首字符高频命中时严格按分组上限截断，并尊重 isExamLocked", () => {
      const manyRecent = Array.from({ length: 12 }, (_, idx) => ({
        id: `r-${idx}`,
        label: `教案记录 ${idx}`,
        targetTab: "lesson-prep",
        visitedAt: idx,
      }));
      const manyGroupItems: ShellCommandGroup = {
        id: "teacher-actions",
        heading: "高频教务动作",
        items: Array.from({ length: 20 }, (_, idx) => ({
          id: `cmd-${idx}`,
          label: `教务快捷动作 ${idx}`,
          onSelect: () => {},
        })),
      };
      const manyNav: ShellNavItem[] = Array.from({ length: 12 }, (_, idx) => ({
        id: `nav-${idx}`,
        label: `教学栏目 ${idx}`,
        icon: null,
      }));
      const manyTemplates = Array.from({ length: 12 }, (_, idx) => ({
        id: `tpl-${idx}`,
        schoolId: "school-1",
        userId: "teacher-1",
        command: `teach-${idx}`,
        title: `教学模板 ${idx}`,
        description: `教案模板说明 ${idx}`,
        keywords: ["教案", "备课"],
        content: `教案生成内容 ${idx}`,
        category: "lesson",
        scope: "personal" as const,
        isPinned: idx === 0,
        useCount: 1,
        createdAt: "2026-01-01T00:00:00Z",
        updatedAt: "2026-01-01T00:00:00Z",
      }));
      const manyBuiltInAi = Array.from({ length: 10 }, (_, idx) => ({
        id: `ai-${idx}`,
        label: `教学 AI 助手 ${idx}`,
        description: `教研辅助 ${idx}`,
        prompt: `prompt-${idx}`,
      }));

      const normalPlan = planSearchStateCommandSections({
        query: "教",
        recentItems: manyRecent,
        commandGroups: [manyGroupItems],
        navItems: manyNav,
        customTemplates: manyTemplates,
        builtInAiActions: manyBuiltInAi,
        isExamLocked: false,
        assistantOpen: false,
      });

      expect(normalPlan.recentItems.length).toBe(MAX_SEARCH_RECENT_ITEMS);
      expect(normalPlan.commandGroups[0]?.items.length).toBe(MAX_SEARCH_GROUP_ITEMS);
      expect(normalPlan.customTemplates.length).toBe(MAX_SEARCH_CUSTOM_TEMPLATES);
      expect(normalPlan.builtInAiActions.length).toBe(MAX_SEARCH_BUILTIN_AI_ITEMS);
      expect(normalPlan.navItems.length).toBe(MAX_SEARCH_NAV_ITEMS);
      expect(normalPlan.totalCount).toBeLessThanOrEqual(
        MAX_SEARCH_RECENT_ITEMS +
          MAX_SEARCH_GROUP_ITEMS +
          MAX_SEARCH_CUSTOM_TEMPLATES +
          MAX_SEARCH_BUILTIN_AI_ITEMS +
          MAX_SEARCH_NAV_ITEMS +
          1,
      );

      // 考试锁定时严格屏蔽所有 AI 模板、内置 AI 动作与助手切换
      const lockedPlan = planSearchStateCommandSections({
        query: "教",
        recentItems: manyRecent,
        commandGroups: [manyGroupItems],
        navItems: manyNav,
        customTemplates: manyTemplates,
        builtInAiActions: manyBuiltInAi,
        isExamLocked: true,
        assistantOpen: false,
      });

      expect(lockedPlan.showAssistantToggle).toBe(false);
      expect(lockedPlan.customTemplates).toHaveLength(0);
      expect(lockedPlan.builtInAiActions).toHaveLength(0);
      expect(lockedPlan.commandGroups[0]?.items.length).toBe(MAX_SEARCH_GROUP_ITEMS);
    });
  });
});
