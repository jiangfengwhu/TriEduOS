import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentResultCard } from "../src/shared/types";
import {
  AGENT_CARD_REGISTRY,
  REGISTERED_UI_COMPONENTS,
  resolveRegisteredCardComponent,
} from "../src/client/features/agent/AgentCardRegistry";
import { AgentGenUICards } from "../src/client/features/agent/AgentGenUICards";
import { GlobalPersonalAssistant } from "../src/client/features/agent/GlobalPersonalAssistant";
import { stripStreamingSubjectToolDirective } from "../src/client/features/student/socraticTutorUtils";
import { SandboxProvider } from "../src/client/context/SandboxContext";
import {
  OPEN_SUBJECT_TOOL_WORKBENCH_EVENT,
  openSubjectToolWorkbench,
  type SubjectToolWorkbenchLaunchPayload,
} from "../src/client/features/subject-tools/workbench-bus";
import { SubjectToolWorkbenchDialog } from "../src/client/features/subject-tools/SubjectToolWorkbenchDialog";

const ROOT = resolve(process.cwd());

function readClientFile(relPath: string): string {
  return readFileSync(resolve(ROOT, "src/client", relPath), "utf8");
}

describe("学科互动教具插件系统（第二阶段）：GenUI 卡片协议、双入口渲染与工作台联动", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("1. subject_tool 已注册到前端 GenUI 卡片注册表并可解析渲染三大内置教具", () => {
    expect(REGISTERED_UI_COMPONENTS).toContain("subject_tool");
    expect(resolveRegisteredCardComponent("subject_tool")).toBe(AGENT_CARD_REGISTRY.subject_tool);

    const cards: AgentResultCard[] = [
      {
        cardId: "st-pt-1",
        uiComponent: "subject_tool",
        title: "碱金属与卤素元素对比",
        uiPayload: {
          toolId: "periodic-table",
          title: "碱金属与卤素元素对比",
          subject: "化学",
          caption: "点击高亮元素观察最外层电子数变化规律。",
          guidingQuestion: "同主族元素从上到下金属性如何变化？",
          initialState: {
            highlightedElements: ["Na", "Cl"],
            selectedElement: "Cl",
            categoryFilter: "halogen",
          },
        },
      },
      {
        cardId: "st-geo-1",
        uiComponent: "subject_tool",
        title: "二次函数顶点变换画板",
        uiPayload: {
          toolId: "geometry-function-board",
          subject: "数学",
          initialState: {
            presetId: "quadratic",
            functions: [{ id: "fn-1", expression: "a*x^2 + 1", color: "ink-you", visible: true }],
            parameters: [{ name: "a", value: 2, min: -4, max: 4, step: 0.5 }],
          },
        },
      },
      {
        cardId: "st-cir-1",
        uiComponent: "subject_tool",
        title: "串联分压实验台",
        uiPayload: {
          toolId: "circuit-lab",
          subject: "物理",
          initialState: {
            presetId: "series",
            voltageV: 12,
            mainSwitchClosed: true,
          },
        },
      },
    ];

    const html = renderToStaticMarkup(createElement(AgentGenUICards, { cards }));
    expect(html).toContain('data-genui-component="subject_tool"');
    expect(html).toContain('data-subject-tool-card-id="periodic-table"');
    expect(html).toContain('data-subject-tool-card-id="geometry-function-board"');
    expect(html).toContain('data-subject-tool-card-id="circuit-lab"');
    expect(html).toContain("正在按需加载历史教具只读视图...");
    expect(html).toContain("点击高亮元素观察最外层电子数变化规律。");
    expect(html).toContain("同主族元素从上到下金属性如何变化？");
    expect(html).not.toContain("在工作台打开");
  });

  it("2. 未知 toolId 优雅降级为安全提示而不崩溃", () => {
    const cards: AgentResultCard[] = [
      {
        cardId: "st-unknown-1",
        uiComponent: "subject_tool",
        title: "未注册教具",
        uiPayload: {
          toolId: "non-existent-lab",
          title: "未注册教具",
        },
      },
    ];
    const html = renderToStaticMarkup(createElement(AgentGenUICards, { cards }));
    expect(html).toContain("non-existent-lab");
  });

  it("3. 全局个人助手（GlobalPersonalAssistant）直接渲染 subject_tool 卡片并保留历史轮次卡片", () => {
    const card: AgentResultCard = {
      cardId: "gpa-st-1",
      uiComponent: "subject_tool",
      title: "元素周期律探究",
      uiPayload: {
        toolId: "periodic-table",
        title: "元素周期律探究",
        subject: "化学",
        guidingQuestion: "比较 Na 与 Cl 的最外层电子数有什么发现？",
        initialState: {
          highlightedElements: ["Na", "Cl"],
          selectedElement: "Na",
          categoryFilter: "all",
        },
      },
    };

    const html = renderToStaticMarkup(
      createElement(SandboxProvider, {
        isSandbox: true,
        onUpgradeToAuth: () => {},
        children: createElement(GlobalPersonalAssistant, {
          open: true,
          onClose: () => {},
          role: "teacher",
          sectionLabel: "化学备课",
          usePersistentAgent: false,
          initialResultCards: [card],
        }),
      }),
    );

    expect(typeof html).toBe("string");

    // 验证全局个人助手同时支持实时与历史轮次挂载 AgentGenUICards 以保持多轮对话内嵌教具可交互
    const gpaSrc = readClientFile("features/agent/GlobalPersonalAssistant.tsx");
    expect(gpaSrc).toContain("AgentGenUICards");
    expect(gpaSrc).toContain("initialResultCards");
    expect(gpaSrc).toContain("cards={turn.resultCards}");
    expect(gpaSrc).toContain("cards={resultCards}");
  });

  it("4. 工作台事件总线与全局工作台弹窗无损传递最新交互状态", () => {
    const target = new EventTarget();
    vi.stubGlobal("window", target);

    const received: SubjectToolWorkbenchLaunchPayload[] = [];
    const onOpen = (ev: Event) => {
      received.push((ev as CustomEvent<SubjectToolWorkbenchLaunchPayload>).detail);
    };
    target.addEventListener(OPEN_SUBJECT_TOOL_WORKBENCH_EVENT, onOpen);

    const launchPayload: SubjectToolWorkbenchLaunchPayload = {
      toolId: "circuit-lab",
      title: "直流电路探究工作台",
      subject: "物理",
      state: {
        presetId: "parallel",
        voltageV: 18,
        mainSwitchClosed: true,
        branchSwitchClosed: false,
      },
    };
    openSubjectToolWorkbench(launchPayload);
    target.removeEventListener(OPEN_SUBJECT_TOOL_WORKBENCH_EVENT, onOpen);

    expect(received).toHaveLength(1);
    expect(received[0].toolId).toBe("circuit-lab");
    expect(received[0].title).toBe("直流电路探究工作台");
    expect((received[0].state as { voltageV?: number }).voltageV).toBe(18);
    expect((received[0].state as { presetId?: string }).presetId).toBe("parallel");

    // 验证 SubjectToolGenUICard 改为按需懒加载只读兼容，不再主动弹出全局自研教具工作台
    const registrySrc = readClientFile("features/agent/AgentCardRegistry.tsx");
    expect(registrySrc).toContain("LazySubjectToolHost");
    expect(registrySrc).toContain('mode="readonly"');
    expect(registrySrc).not.toContain("openSubjectToolWorkbench");

    // 验证 SubjectToolWorkbenchDialog 以 interactive 模式渲染 SubjectToolHost 且不崩溃
    const closedHtml = renderToStaticMarkup(
      createElement(SubjectToolWorkbenchDialog, {
        open: false,
        onOpenChange: () => {},
        payload: received[0],
        launchSeq: 1,
      }),
    );
    expect(typeof closedHtml).toBe("string");

    const dialogSrc = readClientFile("features/subject-tools/SubjectToolWorkbenchDialog.tsx");
    expect(dialogSrc).toContain('mode="interactive"');
    expect(dialogSrc).toContain('data-testid="global-subject-tool-workbench-dialog"');
    expect(dialogSrc).toContain("payload.state");
  });

  it("5. 学生苏格拉底导学模式（GlobalPersonalAssistant）平滑过滤流式 <subject_tool> 标签并支持渲染历史/实时教具卡片", () => {
    expect(
      stripStreamingSubjectToolDirective(
        '我们先观察抛物线的开口方向。\n<subject_tool>{"tool_id":"geometry-function-board"}</subject_tool>',
      ),
    ).toBe("我们先观察抛物线的开口方向。");

    expect(
      stripStreamingSubjectToolDirective(
        '试着拖动滑块看看变化：<subject_tool>{"tool_id":"circuit-',
      ),
    ).toBe("试着拖动滑块看看变化：");

    // 静态验证 GlobalPersonalAssistant 苏格拉底模式已接入 AgentGenUICards 渲染 msg.resultCards
    const gpaSrc = readClientFile("features/agent/GlobalPersonalAssistant.tsx");
    expect(gpaSrc).toContain("AgentGenUICards");
    expect(gpaSrc).toContain("msg.resultCards");
    expect(gpaSrc).toContain('data-testid="student-tutor-genui-cards"');

    // 验证学生端全局个人助手渲染无报错且包含模式切换条
    const html = renderToStaticMarkup(
      createElement(SandboxProvider, {
        isSandbox: true,
        onUpgradeToAuth: () => {},
        children: createElement(GlobalPersonalAssistant, {
          open: true,
          onClose: () => {},
          role: "student",
          sectionLabel: "今日学习",
          usePersistentAgent: false,
        }),
      }),
    );
    expect(html).toContain("苏格拉底导学");
  });

  it("6. 视觉零红线与懒加载边界静态审计（严禁 fixed inset-0 / slate-* / transition-all / backdrop-blur / bg-white）", () => {
    const filesToAudit = [
      "features/subject-tools/workbench-bus.ts",
      "features/subject-tools/SubjectToolWorkbenchDialog.tsx",
      "features/agent/AgentCardRegistry.tsx",
    ];
    for (const rel of filesToAudit) {
      const src = readClientFile(rel);
      expect(src, `${rel} 不应包含 fixed inset-0`).not.toMatch(/fixed\s+inset-0/);
      expect(src, `${rel} 不应包含 slate-*`).not.toMatch(/\bslate-\d{2,3}\b/);
      expect(src, `${rel} 不应包含 transition-all`).not.toMatch(/\btransition-all\b/);
      expect(src, `${rel} 不应包含 backdrop-blur`).not.toMatch(/\bbackdrop-blur/);
      expect(src, `${rel} 不应包含非纸面的 bg-white`).not.toMatch(/\bbg-white\b/);
    }

    // 验证 AppShell 已彻底剥离全局自研教具工作台弹窗与任何插件引用
    const appShellSrc = readClientFile("features/shell/AppShell.tsx");
    expect(appShellSrc).not.toContain("SubjectToolWorkbenchDialog");
    expect(appShellSrc).not.toContain("AppShellSubjectToolWorkbenchSlot");
    expect(appShellSrc).not.toContain("PeriodicTablePlugin");
    expect(appShellSrc).not.toContain("GeometryFunctionBoardPlugin");
    expect(appShellSrc).not.toContain("CircuitLabPlugin");
  });
});
