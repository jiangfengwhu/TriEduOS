import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SandboxProvider } from "../src/client/context/SandboxContext";
import {
  normalizeParentTab,
  PARENT_COLD_START_QUICK_PROMPTS,
  ParentUnlinkedGuide,
} from "../src/client/features/parent/shared";
import { ParentWorkbench } from "../src/client/features/workspaces/ParentWorkbench";
import type { WorkspaceDashboardResponse } from "../src/shared/types";

const ROOT = resolve(process.cwd());

function readClient(relPath: string): string {
  return readFileSync(resolve(ROOT, "src/client", relPath), "utf8");
}

describe("家长端工作台（ParentWorkbench）4 大核心场景与冷启动修复", () => {
  it("App.tsx 与 ParentWorkbench.tsx 对齐全部 4 个家长端导航入口与 textbooks 深链安全降级", () => {
    const appSrc = readClient("App.tsx");
    const wbSrc = readClient("features/workspaces/ParentWorkbench.tsx");

    const expectedTabs = ["overview", "weekly-report", "timetable", "messages"];
    for (const tab of expectedTabs) {
      expect(appSrc, `App.tsx 家长导航缺少入口: ${tab}`).toContain(`id: "${tab}"`);
    }

    expect(wbSrc).toContain('data-testid="parent-workbench"');
    expect(wbSrc).toContain('data-testid="parent-child-switcher"');
    expect(wbSrc).toContain('data-testid="parent-link-child-button"');
    expect(wbSrc).toContain("ParentOverviewView");
    expect(wbSrc).toContain("ParentWeeklyReportView");
    expect(wbSrc).toContain("ParentTimetableNoticesView");
    expect(wbSrc).toContain("ParentMessagesView");

    expect(normalizeParentTab("textbooks")).toEqual({
      tab: "overview",
      degradedFromTextbooks: true,
    });
    expect(normalizeParentTab("weekly-report")).toEqual({
      tab: "weekly-report",
      degradedFromTextbooks: false,
    });
    expect(normalizeParentTab("timetable")).toEqual({
      tab: "timetable",
      degradedFromTextbooks: false,
    });
    expect(normalizeParentTab("messages")).toEqual({
      tab: "messages",
      degradedFromTextbooks: false,
    });
  });

  it("未绑定孩子的冷启动态下 ParentWorkbench 与 ParentUnlinkedGuide 仍正常挂载 InlineContextualAgentBar", () => {
    const coldStartWorkspace = {
      role: "parent",
      currentUser: {
        id: "u_parent_cold",
        role: "parent",
        displayName: "测试家长",
        displayNameEn: "Test Parent",
        email: "parent@example.test",
      },
      school: {
        id: "sch_01",
        name: "三元示范学校",
        nameEn: "TriEdu Demo School",
      },
      linkedChildren: [],
      childSummary: undefined,
    } as unknown as WorkspaceDashboardResponse;

    const html = renderToStaticMarkup(
      createElement(SandboxProvider, {
        isSandbox: false,
        onUpgradeToAuth: () => {},
        children: createElement(ParentWorkbench, {
          workspace: coldStartWorkspace,
          activeTab: "overview",
          onSelectTab: () => {},
        }),
      }),
    );

    expect(html).toContain('data-testid="parent-workbench"');
    expect(html).toContain('data-parent-unlinked-guide="true"');
    expect(html).toContain('data-inline-contextual-ai="true"');
    expect(html).toContain("家校伴学冷启动向导");
    expect(html).toContain("输入关联码绑定孩子");
    for (const prompt of PARENT_COLD_START_QUICK_PROMPTS) {
      expect(html).toContain(prompt);
    }

    const guideHtml = renderToStaticMarkup(
      createElement(SandboxProvider, {
        isSandbox: true,
        onUpgradeToAuth: () => {},
        children: createElement(ParentUnlinkedGuide, {
          parentName: "沙盒家长",
          schoolName: "三元示范学校",
          onOpenLinkDialog: () => {},
        }),
      }),
    );
    expect(guideHtml).toContain('data-inline-contextual-ai="true"');
    expect(guideHtml).toContain("READONLY");
  });

  it("家长端坚持低焦虑正向文案、鼓励互动（小红花/鼓掌/便签）与 SANDBOX_READ_ONLY 写操作守卫", () => {
    const overviewSrc = readClient("features/parent/ParentOverviewView.tsx");
    const weeklySrc = readClient("features/parent/ParentWeeklyReportView.tsx");
    const timetableSrc = readClient("features/parent/ParentTimetableNoticesView.tsx");
    const messagesSrc = readClient("features/parent/ParentMessagesView.tsx");
    const sharedSrc = readClient("features/parent/shared.tsx");

    expect(overviewSrc).toContain('data-parent-view="overview"');
    expect(overviewSrc).toContain("<InlineContextualAgentBar");
    expect(overviewSrc).toContain("sendParentEncouragement");
    expect(overviewSrc).toContain("小红花");
    expect(overviewSrc).toContain("鼓掌");
    expect(overviewSrc).toContain("写便签");

    expect(weeklySrc).toContain('data-parent-view="weekly-report"');
    expect(timetableSrc).toContain('data-parent-view="timetable"');
    expect(messagesSrc).toContain('data-parent-view="messages"');

    // 低焦虑原则：家长端概览与冷启动页不展示高压排名词汇
    expect(overviewSrc).not.toContain("班级倒数");
    expect(overviewSrc).not.toContain("排名下滑");
    expect(sharedSrc).toContain("低焦虑");
    expect(sharedSrc).toContain("SANDBOX_READ_ONLY");
    expect(sharedSrc).toContain("guardWrite");
  });
});
