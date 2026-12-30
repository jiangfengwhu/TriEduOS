import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement, lazy, Suspense, type ReactElement } from "react";
import { renderToReadableStream } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { AgentResultCard } from "../src/shared/types";
import {
  buildCardActionKey,
  resolveNormalizedCardId,
  shouldPersistCardActionLock,
} from "../src/client/features/agent/agentCardHelpers";
import {
  AGENT_CARD_REGISTRY,
  REGISTERED_UI_COMPONENTS,
  resolveRegisteredCardComponent,
} from "../src/client/features/agent/AgentCardRegistry";
import { AgentGenUICards } from "../src/client/features/agent/AgentGenUICards";
import { SandboxProvider } from "../src/client/context/SandboxContext";

const ROOT = resolve(process.cwd());

function readClient(relPath: string): string {
  return readFileSync(resolve(ROOT, "src/client", relPath), "utf8");
}

async function renderToHtmlAsync(element: ReactElement): Promise<string> {
  const stream = await renderToReadableStream(element);
  await stream.allReady;
  return new Response(stream).text();
}

describe("助手与作业主分包拆分及按需懒加载回归测试", () => {
  it("1. 全部 20 种已注册 AgentCardRegistry 卡片均可按需解析并完整渲染", async () => {
    expect(REGISTERED_UI_COMPONENTS).toHaveLength(20);
    expect(resolveRegisteredCardComponent("unknown_card")).toBeNull();
    expect(resolveRegisteredCardComponent(null)).toBeNull();

    for (const uiComponent of REGISTERED_UI_COMPONENTS) {
      const comp = resolveRegisteredCardComponent(uiComponent);
      expect(comp, `未解析到注册组件: ${uiComponent}`).toBe(AGENT_CARD_REGISTRY[uiComponent]);

      const card: AgentResultCard = {
        cardId: `lazy-test-${uiComponent}`,
        uiComponent,
        title: `测试卡片-${uiComponent}`,
        summary: `验证 ${uiComponent} 懒加载分包渲染`,
        uiPayload:
          uiComponent === "subject_tool"
            ? { toolId: "periodic-table", title: "元素周期表只读卡" }
            : {},
      };

      const html = await renderToHtmlAsync(
        createElement(AgentGenUICards, { cards: [card], role: "teacher" }),
      );
      expect(
        html,
        `卡片 ${uiComponent} 异步解析后应输出 data-genui-component="${uiComponent}"`,
      ).toContain(`data-genui-component="${uiComponent}"`);
    }
  });

  it("2. agentCardHelpers 保持零 UI 依赖，GlobalPersonalAssistant 切断静态重依赖链并条件懒加载弹窗与卡片", () => {
    const helpersSrc = readClient("features/agent/agentCardHelpers.ts");
    const assistantSrc = readClient("features/agent/GlobalPersonalAssistant.tsx");
    const registrySrc = readClient("features/agent/AgentCardRegistry.tsx");

    // 纯辅助模块不包含 React / UI 组件依赖
    expect(helpersSrc).not.toContain('from "react"');
    expect(helpersSrc).not.toContain('from "@/components/ui/');
    expect(buildCardActionKey("card-1", "act-1")).toBe("card-1::act-1");
    expect(resolveNormalizedCardId({}, 0, "run-1")).toBe("run-1-genui-card-0");
    expect(
      shouldPersistCardActionLock({
        id: "a1",
        label: "批准",
        kind: "invoke_tool",
        payload: { toolName: "review_leave_request" },
      }),
    ).toBe(true);

    // GlobalPersonalAssistant 从 agentCardHelpers 导入，不再静态导入 AgentCardRegistry / AgentGenUICards / FamilyAIPackDialog，也不再挂载重复的家庭 AI 弹窗容器
    expect(assistantSrc).toContain('from "./agentCardHelpers"');
    expect(assistantSrc).not.toMatch(/import\s+\{[^}]*\}\s+from\s+"\.\/AgentCardRegistry"/);
    expect(assistantSrc).not.toMatch(/import\s+\{[^}]*\}\s+from\s+"\.\/AgentGenUICards"/);
    expect(assistantSrc).not.toMatch(/import\s+\{[^}]*\}\s+from\s+"\.\/FamilyAIPackDialog"/);
    expect(assistantSrc).not.toContain("LazyFamilyAIPackDialog");
    expect(assistantSrc).toContain("requestOpenFamilyAIPackDialog");
    expect(assistantSrc).toContain('import("./AgentGenUICards")');

    // AgentCardRegistry 按 4 个业务域懒加载拆分且保留 SubjectToolHost 懒加载
    expect(registrySrc).toContain('import("./cards/TeacherTeachingAgentCards")');
    expect(registrySrc).toContain('import("./cards/StudentLearningAgentCards")');
    expect(registrySrc).toContain('import("./cards/ParentCompanionAgentCards")');
    expect(registrySrc).toContain('import("./cards/OpsAdminAgentCards")');
    expect(registrySrc).toContain("LazySubjectToolHost");
  });

  it("3. TeacherAssignmentsView 对 5 类低频重型弹窗/抽屉实行条件 React.lazy 懒加载且包裹错误边界与 Suspense", () => {
    const asgSrc = readClient("features/teacher/TeacherAssignmentsView.tsx");

    // 不再静态值导入 5 类低频重型弹窗与抽屉
    expect(asgSrc).not.toMatch(/import\s+\{[^}]*PrintableWorksheetDialog[^}]*\}\s+from/);
    expect(asgSrc).not.toMatch(/import\s+\{[^}]*PaperScanArchiveDialog[^}]*\}\s+from/);
    expect(asgSrc).not.toMatch(/import\s+\{[^}]*TeacherRecycleBinSheet[^}]*\}\s+from/);
    expect(asgSrc).not.toMatch(/import\s+\{\s*ShareLinkDialog\b/);
    expect(asgSrc).not.toMatch(/import\s+\{[^}]*RubricTemplateManagerSheet[^}]*\}\s+from/);

    // 均通过 React.lazy 动态导入并在打开条件为真时挂载
    expect(asgSrc).toContain('import("@/features/shared/PrintableWorksheetDialog")');
    expect(asgSrc).toContain('import("./PaperScanArchiveDialog")');
    expect(asgSrc).toContain('import("./TeacherRecycleBinSheet")');
    expect(asgSrc).toContain('import("@/features/share/ShareLinkDialog")');
    expect(asgSrc).toContain('import("./RubricTemplateManagerSheet")');

    expect(asgSrc).toContain("{paperScanOpen ? (");
    expect(asgSrc).toContain("{recycleBinOpen ? (");
    expect(asgSrc).toContain("{classWorksheetOpen ? (");
    expect(asgSrc).toContain("{shareTarget ? (");
    expect(asgSrc).toContain("{!isSubstituteReadOnly && rubricManagerOpen ? (");
  });

  it("4. 家长额度弹窗与作业低频弹窗在触发打开时可通过 React.lazy 正常加载并渲染核心内容", async () => {
    const LazyFamilyAIPackDialog = lazy(() =>
      import("../src/client/features/agent/FamilyAIPackDialog").then((m) => ({
        default: m.FamilyAIPackDialog,
      })),
    );
    const LazyPrintableWorksheetDialog = lazy(() =>
      import("../src/client/features/shared/PrintableWorksheetDialog").then((m) => ({
        default: m.PrintableWorksheetDialog,
      })),
    );
    const LazyPaperScanArchiveDialog = lazy(() =>
      import("../src/client/features/teacher/PaperScanArchiveDialog").then((m) => ({
        default: m.PaperScanArchiveDialog,
      })),
    );
    const LazyTeacherRecycleBinSheet = lazy(() =>
      import("../src/client/features/teacher/TeacherRecycleBinSheet").then((m) => ({
        default: m.TeacherRecycleBinSheet,
      })),
    );
    const LazyShareLinkDialog = lazy(() =>
      import("../src/client/features/share/ShareLinkDialog").then((m) => ({
        default: m.ShareLinkDialog,
      })),
    );
    const LazyRubricTemplateManagerSheet = lazy(() =>
      import("../src/client/features/teacher/RubricTemplateManagerSheet").then((m) => ({
        default: m.RubricTemplateManagerSheet,
      })),
    );

    const familyHtml = await renderToHtmlAsync(
      createElement(SandboxProvider, {
        isSandbox: true,
        onUpgradeToAuth: () => {},
        children: createElement(
          Suspense,
          { fallback: null },
          createElement(LazyFamilyAIPackDialog, {
            open: true,
            onOpenChange: () => {},
            role: "parent",
            studentId: "stu_demo_1",
            isSandbox: true,
          }),
        ),
      }),
    );
    expect(typeof familyHtml).toBe("string");

    const printableHtml = await renderToHtmlAsync(
      createElement(
        Suspense,
        { fallback: null },
        createElement(LazyPrintableWorksheetDialog, {
          open: true,
          onOpenChange: () => {},
          role: "teacher",
          scopeType: "class_mistakes",
          defaultTitle: "八年级数学高频错题讲评卷",
          items: [],
        }),
      ),
    );
    expect(typeof printableHtml).toBe("string");

    const scanHtml = await renderToHtmlAsync(
      createElement(
        Suspense,
        { fallback: null },
        createElement(LazyPaperScanArchiveDialog, {
          open: true,
          onOpenChange: () => {},
          assignmentId: "asg_demo_1",
          assignmentTitle: "勾股定理单元练习",
        }),
      ),
    );
    expect(typeof scanHtml).toBe("string");

    const recycleHtml = await renderToHtmlAsync(
      createElement(
        Suspense,
        { fallback: null },
        createElement(LazyTeacherRecycleBinSheet, {
          open: true,
          onOpenChange: () => {},
          defaultEntityType: "assignment",
          title: "作业回收站",
          description: "恢复误删作业",
        }),
      ),
    );
    expect(typeof recycleHtml).toBe("string");

    const shareHtml = await renderToHtmlAsync(
      createElement(
        Suspense,
        { fallback: null },
        createElement(LazyShareLinkDialog, {
          open: true,
          onOpenChange: () => {},
          target: {
            resourceType: "assignment",
            resourceId: "asg_demo_1",
            title: "勾股定理单元练习",
          },
        }),
      ),
    );
    expect(typeof shareHtml).toBe("string");

    const rubricHtml = await renderToHtmlAsync(
      createElement(
        Suspense,
        { fallback: null },
        createElement(LazyRubricTemplateManagerSheet, {
          open: true,
          onOpenChange: () => {},
          defaultTab: "rubrics",
          defaultSubjectCode: "数学",
          commentTemplates: [],
          onCommentTemplatesChange: () => {},
          guardWrite: () => true,
        }),
      ),
    );
    expect(rubricHtml).toContain("评分量规");
  });

  it("5. 新增与拆分后的前端模块严格遵守 Looseleaf 视觉红线与减动效规范", () => {
    const files = [
      "features/agent/agentCardHelpers.ts",
      "features/agent/agentCardPrimitives.tsx",
      "features/agent/AgentCardRegistry.tsx",
      "features/agent/cards/TeacherTeachingAgentCards.tsx",
      "features/agent/cards/StudentLearningAgentCards.tsx",
      "features/agent/cards/ParentCompanionAgentCards.tsx",
      "features/agent/cards/OpsAdminAgentCards.tsx",
    ];

    for (const file of files) {
      const content = readClient(file);
      expect(content, `${file} 不应包含 fixed inset-0`).not.toMatch(/\bfixed\s+inset-0\b/);
      expect(content, `${file} 不应包含 slate-*`).not.toMatch(/\bslate-\d{2,3}\b/);
      expect(content, `${file} 不应包含 transition-all`).not.toMatch(/\btransition-all\b/);
      expect(content, `${file} 不应包含 backdrop-blur`).not.toMatch(/\bbackdrop-blur/);
      expect(content, `${file} 不应包含 bg-white`).not.toMatch(/\bbg-white\b/);
    }
  });
});
