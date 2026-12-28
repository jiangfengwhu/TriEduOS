import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SandboxProvider } from "../src/client/context/SandboxContext";
import { ThemeProvider } from "../src/client/theme/context";
import { GlobalPersonalAssistant } from "../src/client/features/agent/GlobalPersonalAssistant";
import { AIInstructionsAndPromptsTab } from "../src/client/features/shell/AIInstructionsAndPromptsTab";
import {
  formatSlashCommandDisplay,
  getSlashCommandsForRole,
  mergeSlashCommands,
} from "../src/client/lib/composer-commands";
import type { AIPromptTemplateItem } from "../src/client/lib/ai-custom-instructions-api";
import { OPEN_AI_SETTINGS_EVENT, openAISettingsModal } from "../src/client/lib/errors";

function makeTemplate(overrides: Partial<AIPromptTemplateItem>): AIPromptTemplateItem {
  return {
    id: "apt-1",
    schoolId: "school-1",
    userId: "teacher-1",
    command: "周报评语",
    title: "班主任三段式周报评语",
    description: "按亮点与建议生成周报评语",
    content: "请按三段式生成周报评语：",
    keywords: ["周报", "评语"],
    isPinned: false,
    useCount: 0,
    createdAt: "2026-12-27T00:00:00Z",
    updatedAt: "2026-12-27T00:00:00Z",
    ...overrides,
  };
}

describe("Wave 60A：个人与班级级教学指令及自定义斜杠提示词库", () => {
  describe("1. mergeSlashCommands 合并排序与过滤", () => {
    it("置顶自定义模板始终排在未置顶自定义模板与内置指令之前", () => {
      const templates: AIPromptTemplateItem[] = [
        makeTemplate({
          id: "apt-unpinned-high",
          command: "分层作业",
          title: "分层作业讲评",
          isPinned: false,
          useCount: 15,
        }),
        makeTemplate({
          id: "apt-pinned",
          command: "周报评语",
          title: "周报评语",
          isPinned: true,
          useCount: 2,
        }),
      ];

      const merged = mergeSlashCommands("teacher", "zh-CN", "", templates);
      expect(merged[0].id).toBe("custom-apt-pinned");
      expect(merged[0].source).toBe("custom");
      expect(merged[0].isPinned).toBe(true);
      expect(merged[1].id).toBe("custom-apt-unpinned-high");
      expect(merged[1].source).toBe("custom");
      expect(merged[2].source).toBe("builtin");
      expect(formatSlashCommandDisplay(merged[0], "zh-CN")).toBe("/周报评语");
    });

    it("支持按关键词、命令名与标题检索自定义与内置指令", () => {
      const templates = [
        makeTemplate({
          id: "apt-weekly",
          command: "周报评语",
          title: "班主任周报评语",
          keywords: ["家校", "点评"],
          isPinned: true,
        }),
      ];

      const byKeyword = getSlashCommandsForRole("teacher", "zh-CN", "点评", templates);
      expect(byKeyword).toHaveLength(1);
      expect(byKeyword[0].templateId).toBe("apt-weekly");

      const byBuiltin = getSlashCommandsForRole("teacher", "en", "lesson", templates);
      expect(byBuiltin.some((c) => c.id === "teacher-lesson-plan")).toBe(true);
    });
  });

  describe("2. openAISettingsModal('instructions') 页签直达事件", () => {
    it("派发带 instructions 页签参数的 OPEN_AI_SETTINGS_EVENT 自定义事件", () => {
      const originalWindow = globalThis.window;
      const received: string[] = [];
      Object.defineProperty(globalThis, "window", {
        value: {
          dispatchEvent(ev: CustomEvent<{ tab: string }>) {
            if (ev.type === OPEN_AI_SETTINGS_EVENT) {
              received.push(ev.detail.tab);
            }
            return true;
          },
        },
        configurable: true,
        writable: true,
      });
      try {
        openAISettingsModal("instructions");
        expect(received).toEqual(["instructions"]);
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
  });

  describe("3. AIInstructionsAndPromptsTab 按角色渲染（教师 vs 学生）", () => {
    it("教师视角展示个人默认指令、班级教学人设编辑器、生效预览与自定义 / 提示词库", () => {
      const html = renderToStaticMarkup(
        createElement(ThemeProvider, {
          children: createElement(AIInstructionsAndPromptsTab, {
            userRole: "teacher",
            isSandbox: true,
          }),
        }),
      );
      expect(html).toContain('data-testid="ai-instructions-prompts-tab"');
      expect(html).toContain('data-testid="ai-personal-instruction-section"');
      expect(html).toContain('data-testid="ai-class-instruction-section"');
      expect(html).toContain('data-testid="ai-instructions-preview"');
      expect(html).toContain('data-testid="ai-prompt-templates-section"');
      expect(html).toContain("0 / 1000 字");
    });

    it("学生视角仅展示个人学习偏好与模板库，隐藏班级教学人设编辑器", () => {
      const html = renderToStaticMarkup(
        createElement(ThemeProvider, {
          children: createElement(AIInstructionsAndPromptsTab, {
            userRole: "student",
            isSandbox: true,
          }),
        }),
      );
      expect(html).toContain('data-testid="ai-personal-instruction-section"');
      expect(html).toContain("防泄题护栏始终生效");
      expect(html).not.toContain('data-testid="ai-class-instruction-section"');
    });
  });

  describe("4. GlobalPersonalAssistant 快捷管理入口渲染", () => {
    it("底部输入工具栏展示「指令与模板」快捷管理入口", () => {
      const html = renderToStaticMarkup(
        createElement(ThemeProvider, {
          children: createElement(SandboxProvider, {
            isSandbox: true,
            onUpgradeToAuth: () => {},
            children: createElement(GlobalPersonalAssistant, {
              open: true,
              onClose: () => {},
              role: "teacher",
              sectionLabel: "备课中心",
            }),
          }),
        }),
      );
      expect(html).toContain('data-testid="assistant-manage-instructions-btn"');
      expect(html).toContain("指令与模板");
    });
  });
});
