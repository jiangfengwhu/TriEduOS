import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AgentReasoningBlock } from "../src/client/components/agent/elements/AgentReasoningBlock";
import { AgentSourcesBar } from "../src/client/components/agent/elements/AgentSourcesBar";
import { AgentToolCallCard } from "../src/client/components/agent/elements/AgentToolCallCard";
import {
  buildAgentExternalMessages,
  convertAgentExternalMessage,
  extractRunReasoning,
  extractRunSources,
  extractRunToolCalls,
} from "../src/client/components/agent/useAgentExternalStoreRuntime";
import { getRoleNavKeywords } from "../src/client/components/CommandCenterDialog";
import { Avatar, AvatarFallback } from "../src/client/components/ui/Avatar";
import { Badge } from "../src/client/components/ui/Badge";
import { Popover, PopoverContent, PopoverTrigger } from "../src/client/components/ui/Popover";
import { ScrollArea } from "../src/client/components/ui/ScrollArea";
import { Select } from "../src/client/components/ui/Select";
import { Separator } from "../src/client/components/ui/Separator";
import { Switch } from "../src/client/components/ui/Switch";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "../src/client/components/ui/Table";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "../src/client/components/ui/Tooltip";
import { I18nProvider } from "../src/client/i18n/context";
import type { AgentContextPayload, AgentRunItem, AgentRunStepItem } from "../src/shared/types";

function renderWithI18n(node: React.ReactElement): string {
  return renderToStaticMarkup(createElement(I18nProvider, null, node));
}

describe("Architectural Matte UI Primitives Suite", () => {
  it("renders Table, Switch, Select, Avatar, Separator, ScrollArea, Popover, Tooltip, and Badge cleanly via SSR", () => {
    const html = renderToStaticMarkup(
      createElement(
        "div",
        null,
        createElement(
          Table,
          null,
          createElement(
            TableHeader,
            null,
            createElement(
              TableRow,
              null,
              createElement(TableHead, null, "学生"),
              createElement(TableHead, null, "得分"),
            ),
          ),
          createElement(
            TableBody,
            null,
            createElement(
              TableRow,
              null,
              createElement(TableCell, null, "林小雨"),
              createElement(TableCell, null, "96"),
            ),
          ),
        ),
        createElement(Switch, { checked: true, onCheckedChange: () => {}, "aria-label": "启用提醒" }),
        createElement(
          Select,
          { defaultValue: "math", "aria-label": "学科" },
          createElement("option", { value: "math" }, "数学"),
        ),
        createElement(
          Avatar,
          null,
          createElement(AvatarFallback, null, "陈"),
        ),
        createElement(Separator, null),
        createElement(ScrollArea, null, createElement("p", null, "滚动内容")),
        createElement(Popover, {
          open: true,
          onOpenChange: () => {},
          children: [
            createElement(PopoverTrigger, { key: "t" }, "打开浮层"),
            createElement(PopoverContent, { key: "c" }, "浮层内容"),
          ],
        }),
        createElement(
          TooltipProvider,
          null,
          createElement(Tooltip, {
            defaultOpen: true,
            children: [
              createElement(TooltipTrigger, { key: "tt", children: "提示触发" }),
              createElement(TooltipContent, { key: "tc", children: "提示正文" }),
            ],
          }),
        ),
        createElement(Badge, { variant: "role" }, "教师端"),
      ),
    );

    expect(html).toContain("<table");
    expect(html).toContain("tabular-nums");
    expect(html).toContain('role="switch"');
    expect(html).toContain('aria-checked="true"');
    expect(html).toContain("<select");
    expect(html).toContain("林小雨");
    expect(html).toContain("浮层内容");
    expect(html).toContain('role="tooltip"');
    expect(html).toContain("教师端");
  });
});

describe("Command Center (⌘K) & Global Shell Contract", () => {
  it("provides bilingual search keywords for all three workspace roles", () => {
    expect(getRoleNavKeywords("teacher", "grading")).toEqual(
      expect.arrayContaining(["grading", "批改", "作业"]),
    );
    expect(getRoleNavKeywords("student", "mistakes")).toEqual(
      expect.arrayContaining(["mistakes", "错题本"]),
    );
    expect(getRoleNavKeywords("parent", "weekly-reports")).toEqual(
      expect.arrayContaining(["weekly", "周报"]),
    );
  });

  it("wires CommandCenterDialog with ⌘K trigger and ⌘J AI Assistant shortcut in AppShell", () => {
    const appShellSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/client/components/AppShell.tsx"),
      "utf-8",
    );
    expect(appShellSrc).toContain("CommandCenterDialog");
    expect(appShellSrc).toContain('data-testid="command-center-trigger"');
    expect(appShellSrc).toContain('keyLower === "k"');
    expect(appShellSrc).toContain('keyLower === "j"');
  });

  it("keeps desktop TriEduOS brand wordmark non-truncating and hides duplicate sign-out on 390px mobile topbar", () => {
    const appShellSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/client/components/AppShell.tsx"),
      "utf-8",
    );
    expect(appShellSrc).toContain('data-testid="topbar-brand-name"');
    expect(appShellSrc).toMatch(
      /data-testid="topbar-brand-name"\s+className="[^"]*shrink-0[^"]*whitespace-nowrap/,
    );
    expect(appShellSrc).not.toMatch(
      /data-testid="topbar-brand-name"\s+className="[^"]*truncate/,
    );
    expect(appShellSrc).toContain('data-testid="mobile-drawer-signout-button"');
    expect(appShellSrc).toContain('data-testid="topbar-signout-button"');
    expect(appShellSrc).toMatch(
      /data-testid="topbar-signout-button"[\s\S]*?className=\{`hidden\s+[^`]*sm:inline-flex/,
    );
  });
});

describe("@assistant-ui/react ExternalStoreRuntime Bridge & AI Elements", () => {
  const sampleRun: AgentRunItem = {
    id: "run-101",
    sessionId: "sess-1",
    schoolId: "sch-1",
    userId: "usr-teacher-1",
    role: "teacher",
    studentId: null,
    status: "completed",
    provider: "demo",
    model: "demo-fast",
    locale: "zh-CN",
    inputMessage: "请分析初二(1)班最近的数学错题分布",
    finalOutput: "初二(1)班近期薄弱知识点集中在一次函数图像与二元一次方程组应用题。",
    resultCards: [
      {
        cardId: "card-1",
        uiComponent: "metric_summary",
        title: "初二(1)班错题分布统计",
        summary: "共统计 42 名学生的 128 条错题记录",
      },
    ],
    errorCode: null,
    errorMessage: null,
    lastSeq: 3,
    heartbeatAt: "2026-06-01T08:00:04.000Z",
    timeoutAt: "2026-06-01T08:05:00.000Z",
    startedAt: "2026-06-01T08:00:00.000Z",
    completedAt: "2026-06-01T08:00:04.000Z",
    createdAt: "2026-06-01T08:00:00.000Z",
    updatedAt: "2026-06-01T08:00:04.000Z",
  };

  const sampleSteps: AgentRunStepItem[] = [
    {
      id: "step-1",
      runId: "run-101",
      seq: 1,
      stepType: "plan",
      title: "检索班级近期作业与错题记录",
      payload: { reasoning: "先获取初二(1)班最近 14 天的作业批改与错题归类数据" },
      createdAt: "2026-06-01T08:00:01.000Z",
    },
    {
      id: "step-2",
      runId: "run-101",
      seq: 2,
      stepType: "tool_call",
      title: "查询班级错题统计",
      payload: {
        toolCallId: "tc-1",
        toolName: "query_class_mistakes",
        args: { classId: "cls-201", days: 14 },
      },
      createdAt: "2026-06-01T08:00:02.000Z",
    },
    {
      id: "step-3",
      runId: "run-101",
      seq: 3,
      stepType: "tool_result",
      title: "查询班级错题统计",
      payload: {
        toolCallId: "tc-1",
        toolName: "query_class_mistakes",
        durationMs: 184,
        result: { totalMistakes: 128, topTopic: "一次函数图像" },
      },
      createdAt: "2026-06-01T08:00:03.000Z",
    },
  ];

  const sampleContext: AgentContextPayload = {
    role: "teacher",
    activeTab: "grading",
    tabLabel: "作业与批改",
    classId: "cls-201",
    className: "初二(1)班",
    entities: [
      {
        type: "assignment",
        id: "asg-9",
        label: "第六章函数单元测试",
      },
    ],
  };

  it("extracts reasoning, paired tool calls, and grounding sources accurately", () => {
    const reasoning = extractRunReasoning(sampleSteps);
    expect(reasoning).toContain("先获取初二(1)班最近 14 天的作业批改与错题归类数据");

    const toolCalls = extractRunToolCalls(sampleSteps);
    expect(toolCalls).toHaveLength(1);
    expect(toolCalls[0]).toMatchObject({
      id: "tc-1",
      toolName: "query_class_mistakes",
      status: "completed",
      durationMs: 184,
      args: { classId: "cls-201", days: 14 },
      result: { totalMistakes: 128, topTopic: "一次函数图像" },
    });

    const sources = extractRunSources(sampleRun, sampleContext);
    expect(sources.map((s) => s.label)).toEqual(
      expect.arrayContaining(["初二(1)班错题分布统计", "初二(1)班", "第六章函数单元测试"]),
    );
  });

  it("projects TriEduOS runs into @assistant-ui/react ThreadMessageLike parts", () => {
    const externalMessages = buildAgentExternalMessages(
      [sampleRun],
      { "run-101": sampleSteps },
      {},
      sampleContext,
    );
    expect(externalMessages).toHaveLength(2);
    expect(externalMessages[0].role).toBe("user");
    expect(externalMessages[1].role).toBe("assistant");

    const assistantThreadMsg = convertAgentExternalMessage(externalMessages[1]);
    expect(assistantThreadMsg.role).toBe("assistant");
    expect(assistantThreadMsg.status).toEqual({ type: "complete", reason: "stop" });
    const parts = Array.isArray(assistantThreadMsg.content) ? assistantThreadMsg.content : [];
    const partTypes = parts.map((p) => p.type);
    expect(partTypes).toContain("reasoning");
    expect(partTypes).toContain("tool-call");
    expect(partTypes).toContain("text");
    expect(partTypes).toContain("source");
  });

  it("renders AgentReasoningBlock, AgentToolCallCard, and AgentSourcesBar via SSR", () => {
    const toolCalls = extractRunToolCalls(sampleSteps);
    const sources = extractRunSources(sampleRun, sampleContext);

    const html = renderWithI18n(
      createElement(
        "div",
        null,
        createElement(AgentReasoningBlock, {
          content: "正在分析班级知识图谱薄弱点",
          isStreaming: true,
        }),
        createElement(AgentToolCallCard, {
          toolCall: toolCalls[0],
          defaultExpanded: true,
        }),
        createElement(AgentSourcesBar, { sources }),
      ),
    );

    expect(html).toContain('data-testid="agent-reasoning-block"');
    expect(html).toContain('data-streaming="true"');
    expect(html).toContain("正在分析班级知识图谱薄弱点");
    expect(html).toContain('data-testid="agent-tool-card"');
    expect(html).toContain("query_class_mistakes");
    expect(html).toContain("184ms");
    expect(html).toContain('data-testid="agent-sources-bar"');
    expect(html).toContain("初二(1)班错题分布统计");
  });

  it("wraps GlobalAgentDrawer in AssistantRuntimeProvider", () => {
    const drawerSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/client/components/agent/GlobalAgentDrawer.tsx"),
      "utf-8",
    );
    expect(drawerSrc).toContain("AssistantRuntimeProvider");
    expect(drawerSrc).toContain("useAgentExternalStoreRuntime");
    expect(drawerSrc).toContain('data-assistant-runtime="external-store"');
  });
});
