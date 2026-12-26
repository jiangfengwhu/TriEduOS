import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  buildInlineContextualPrompt,
  InlineContextualAgentBar,
} from "../src/client/components/agent/InlineContextualAgentBar";
import { I18nProvider } from "../src/client/i18n/context";

const ROOT = process.cwd();

function readSrc(relPath: string): string {
  return fs.readFileSync(path.resolve(ROOT, relPath), "utf8");
}

describe("Inline Contextual AI Architecture", () => {
  it("buildInlineContextualPrompt enforces Socratic guardrail when enabled", () => {
    expect(buildInlineContextualPrompt("  帮我分析这道函数题  ")).toBe("帮我分析这道函数题");
    expect(buildInlineContextualPrompt("   ")).toBe("");

    const zhGuarded = buildInlineContextualPrompt("这道二次函数题怎么解？", {
      socraticGuardrail: true,
      locale: "zh-CN",
    });
    expect(zhGuarded).toContain("苏格拉底启发护栏");
    expect(zhGuarded).toContain("严禁直接给出最终答案");
    expect(zhGuarded).toContain("这道二次函数题怎么解？");

    const enGuarded = buildInlineContextualPrompt("How do I solve this quadratic?", {
      socraticGuardrail: true,
      locale: "en",
    });
    expect(enGuarded).toContain("Socratic Guardrail");
    expect(enGuarded).toContain("Never reveal the final answer directly");
    expect(enGuarded).toContain("How do I solve this quadratic?");
  });

  it("renders InlineContextualAgentBar in SSR with actions, quickPrompts, and Socratic badge", () => {
    const htmlWithActions = renderToStaticMarkup(
      createElement(
        I18nProvider,
        null,
        createElement(InlineContextualAgentBar, {
          slotId: "student-test-ai",
          role: "student",
          title: "原位苏格拉底导学",
          subtitle: "不直接给答案，分步启发",
          socraticGuardrail: true,
          testId: "student-test-inline-ai",
          actions: [
            { id: "hint", label: "拆解第一步思路", prompt: "请提示第一步" },
          ],
        }),
      ),
    );
    expect(htmlWithActions).toContain('data-inline-contextual-ai="true"');
    expect(htmlWithActions).toContain('data-inline-slot="student-test-ai"');
    expect(htmlWithActions).toContain('data-testid="student-test-inline-ai"');
    expect(htmlWithActions).toContain("原位苏格拉底导学");
    expect(htmlWithActions).toContain("拆解第一步思路");
    expect(htmlWithActions).toContain("苏格拉底引导 · 不直接给答案");

    const htmlWithQuickPrompts = renderToStaticMarkup(
      createElement(
        I18nProvider,
        null,
        createElement(InlineContextualAgentBar, {
          slotId: "parent-test-ai",
          role: "parent",
          title: "AI 伴学动态解读",
          quickPrompts: ["生成今晚 15 分钟伴学清单"],
          testId: "parent-test-inline-ai",
        }),
      ),
    );
    expect(htmlWithQuickPrompts).toContain("生成今晚 15 分钟伴学清单");
  });

  it("completely removes GlobalAgentFloatingTrigger, GlobalAgentDock, and LazyGlobalAgentDrawer from AppShell and ParentWorkbenchShell", () => {
    const appShell = readSrc("src/client/components/AppShell.tsx");
    const parentShell = readSrc("src/client/components/parent/ParentWorkbenchShell.tsx");

    for (const src of [appShell, parentShell]) {
      expect(src).not.toContain("GlobalAgentFloatingTrigger");
      expect(src).not.toContain("GlobalAgentDock");
      expect(src).not.toContain("LazyGlobalAgentDrawer");
      expect(src).not.toContain("GlobalAgentDrawer");
      expect(src).toContain("[data-inline-ai-focus-target='true']");
    }
  });

  it("routes CommandCenterDialog AI commands to inline contextual AI instead of detached global drawer", () => {
    const cmdk = readSrc("src/client/components/CommandCenterDialog.tsx");
    expect(cmdk).toContain("triggerInlinePrompt");
    expect(cmdk).not.toContain("openDrawer(");
    expect(cmdk).not.toContain("command-open-agent");
    expect(cmdk).toContain("command-inline-ai-custom");
  });

  it("embeds InlineContextualAgentBar natively across Teacher, Student, and Parent workspaces", () => {
    const targetPanels = [
      "src/client/views/TeacherWorkspace.tsx",
      "src/client/components/teacher/AssignmentsGradingPanel.tsx",
      "src/client/components/teacher/TeacherMessagesPanel.tsx",
      "src/client/components/student/StudentOverviewPanel.tsx",
      "src/client/components/student/StudentAssignmentsPanel.tsx",
      "src/client/components/student/MistakeNotebookPanel.tsx",
      "src/client/components/parent/ParentOverviewTimelinePanel.tsx",
      "src/client/components/parent/ParentWeeklyReportPanel.tsx",
    ];

    for (const relPath of targetPanels) {
      const src = readSrc(relPath);
      expect(src, `${relPath} should embed InlineContextualAgentBar`).toContain(
        "<InlineContextualAgentBar",
      );
    }
  });

  it("bridges PdfAnnotatorViewer AI calls via InlineReadingCompanionOverlay inside TextbookLibraryPanel", () => {
    const textbookPanel = readSrc("src/client/components/textbooks/TextbookLibraryPanel.tsx");
    const companionOverlay = readSrc(
      "src/client/components/textbooks/InlineReadingCompanionOverlay.tsx",
    );
    expect(textbookPanel).toContain("<InlineReadingCompanionOverlay");
    expect(companionOverlay).toContain('data-testid="inline-reading-companion-overlay"');
    expect(companionOverlay).toContain("LazySocraticTutorPanel");
    expect(companionOverlay).toContain("<InlineContextualAgentBar");
  });

  it("preserves GlobalAgentProvider backward-compatible exports while supporting inline hosts", () => {
    const providerSrc = readSrc("src/client/agent/GlobalAgentProvider.tsx");
    expect(providerSrc).toContain("openDrawer:");
    expect(providerSrc).toContain("closeDrawer:");
    expect(providerSrc).toContain("toggleDrawer:");
    expect(providerSrc).toContain("setInlineHostActive:");
    expect(providerSrc).toContain("triggerInlinePrompt:");
    expect(providerSrc).toContain("consumeInlinePromptRequest:");
    expect(providerSrc).toContain("inlineHostActiveCount");
  });

  it("uses semantic dual-theme tokens without hardcoded light-only Tailwind palette classes in new inline AI components", () => {
    const forbiddenPattern =
      /\b(?:bg-white(?:\/\d+)?|bg-(?:emerald|slate|amber|rose|teal)-(?:50|100|200|600|700|800|900)(?:\/\d+)?|border-(?:emerald|slate|amber|rose)-(?:100|200|300|500)(?:\/\d+)?|text-(?:slate|emerald|amber|rose|teal)-(?:400|500|600|700|800|900))\b/g;

    for (const relPath of [
      "src/client/components/agent/InlineContextualAgentBar.tsx",
      "src/client/components/textbooks/InlineReadingCompanionOverlay.tsx",
    ]) {
      const src = readSrc(relPath);
      expect(src.match(forbiddenPattern) ?? [], `${relPath} hardcoded colors`).toEqual([]);
    }
  });
});
