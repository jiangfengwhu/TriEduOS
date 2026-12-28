import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { AgentCitationItem, AgentResultCard, AgentRunStepItem } from "../src/shared/types";
import {
  AGENT_CITATION_WORKSPACE_ACTION_EVENT,
  buildCitationNavigationPayload,
  dispatchCitationNavigation,
  extractCitationsFromSteps,
  extractRunSources,
  resolveRoleSafeTargetTab,
} from "../src/client/features/agent/agentCitations";
import { AgentGenUICards } from "../src/client/features/agent/AgentGenUICards";
import { AgentMessageBubble } from "../src/client/features/agent/AgentMessageBubble";
import { AgentSourcesBar } from "../src/client/features/agent/AgentSourcesBar";
import { GlobalPersonalAssistant } from "../src/client/features/agent/GlobalPersonalAssistant";

const ROOT = resolve(process.cwd());

describe("Wave 57C：AI 结构化引用契约与可点击深链来源胶囊", () => {
  describe("1. extractRunSources 优先读取结构化 citations 并向后兼容历史记录", () => {
    it("优先使用 run.citations 并按实体去重、解析角色目标页签与页码", () => {
      const citations: AgentCitationItem[] = [
        {
          citationId: "cit_textbook_tb1",
          entityType: "textbook",
          entityId: "tb1",
          label: "人教版八年级数学上册",
          sublabel: "第 11 章 三角形",
          snippet: "三角形任意两边之和大于第三边。",
          targetTab: "lesson-prep",
          pageNumber: 14,
          textbookId: "tb1",
          chapterId: "ch11",
          classId: "cls_mid_8a",
        },
        {
          citationId: "cit_textbook_tb1_dup",
          entityType: "textbook",
          entityId: "tb1",
          label: "重复教材条目",
          targetTab: "lesson-prep",
        },
        {
          citationId: "cit_assignment_asg1",
          entityType: "assignment",
          entityId: "asg1",
          label: "二次函数巩固练习",
          sublabel: "截止 2026-12-30",
          snippet: "已提交 28/32 人",
          targetTab: "grading",
          assignmentId: "asg1",
          classId: "cls_mid_8a",
        },
      ];

      const sources = extractRunSources({
        run: { citations, resultCards: [] },
        role: "teacher",
      });

      expect(sources).toHaveLength(2);
      expect(sources[0]).toMatchObject({
        entityType: "textbook",
        entityId: "tb1",
        label: "人教版八年级数学上册",
        kindLabel: "教材",
        targetTab: "lesson-prep",
        pageNumber: 14,
        navigable: true,
      });
      // grading 别称在教师端归一化为 assignments
      expect(sources[1]).toMatchObject({
        entityType: "assignment",
        entityId: "asg1",
        targetTab: "assignments",
        assignmentId: "asg1",
        navigable: true,
      });
    });

    it("支持从 tool_result 与 assistant_message 步骤载荷提取结构化引用", () => {
      const steps: AgentRunStepItem[] = [
        {
          id: "step_1",
          runId: "run_1",
          seq: 2,
          stepType: "tool_result",
          title: "到期错题复习清单",
          payload: {
            toolName: "list_due_mistakes",
            citations: [
              {
                entityType: "mistake",
                entityId: "mst_01",
                label: "勾股定理逆定理",
                sublabel: "数学",
                snippet: "已知三角形三边长为 3, 4, 5...",
                targetTab: "mistakes",
              },
            ],
          },
          createdAt: "2026-12-27T08:00:00Z",
        },
      ];

      const extracted = extractCitationsFromSteps(steps);
      expect(extracted).toHaveLength(1);
      expect(extracted[0]?.citationId).toBe("cit_mistake_mst_01");

      const sources = extractRunSources({ steps, role: "student" });
      expect(sources).toHaveLength(1);
      expect(sources[0]?.targetTab).toBe("mistakes");
      expect(sources[0]?.navigable).toBe(true);
    });

    it("历史无 citations 的运行记录平滑回退至 resultCards 与 agentContext 只读来源标签", () => {
      const legacyCards: AgentResultCard[] = [
        {
          cardId: "card_legacy_1",
          cardType: "assignment",
          title: "八年级(1)班作业列表",
          summary: "共 3 项作业",
          status: "ok",
          riskLevel: "read",
        },
      ];

      const sources = extractRunSources({
        run: { resultCards: legacyCards },
        agentContext: {
          role: "teacher",
          activeTab: "assignments",
          classId: "cls_mid_8a",
          className: "八年级(1)班",
        },
        role: "teacher",
      });

      expect(sources).toHaveLength(2);
      expect(sources[0]).toMatchObject({
        label: "八年级(1)班作业列表",
        navigable: false,
      });
      expect(sources[1]).toMatchObject({
        label: "八年级(1)班",
        kindLabel: "当前班级",
        navigable: false,
      });
    });
  });

  describe("2. 角色权限边界与深链导航载荷构建", () => {
    it("家长端严格守卫单孩边界，拦截跨子女引用跳转，允许当前绑定子女跳转", () => {
      const childSource = extractRunSources({
        citations: [
          {
            citationId: "cit_asg_child",
            entityType: "assignment",
            entityId: "asg_88",
            label: "语文阅读理解",
            targetTab: "overview",
            assignmentId: "asg_88",
            studentId: "stu_a",
          },
        ],
        role: "parent",
      })[0]!;

      const allowed = buildCitationNavigationPayload(childSource, "parent", "stu_a");
      expect(allowed).toMatchObject({
        tab: "overview",
        entityType: "assignment",
        entityId: "asg_88",
        studentId: "stu_a",
        assignmentId: "asg_88",
      });

      const blocked = buildCitationNavigationPayload(childSource, "parent", "stu_b");
      expect(blocked).toBeNull();
    });

    it("学生端不越权跳转至教师页签，并将旧 tutor 路由平滑回退至 overview（配合右侧全局助手苏格拉底模式）", () => {
      expect(resolveRoleSafeTargetTab("student", "gradebook", "assignment")).toBe("assignments");
      expect(resolveRoleSafeTargetTab("student", "lesson-prep", "textbook")).toBe("textbooks");
      expect(resolveRoleSafeTargetTab("student", "tutor", "socratic")).toBe("overview");
      expect(resolveRoleSafeTargetTab("teacher", "lesson-prep", "textbook")).toBe("lesson-prep");
    });
  });

  describe("3. AgentSourcesBar 与 GlobalPersonalAssistant 渲染与 Looseleaf 规范", () => {
    it("可跳转来源渲染为原生 button，只读回退来源渲染为 span，且包含来源摘要信息", () => {
      const sources = [
        ...extractRunSources({
          citations: [
            {
              citationId: "cit_tb_1",
              entityType: "textbook",
              entityId: "tb_1",
              label: "八年级数学上册",
              sublabel: "人教版",
              snippet: "全等三角形的判定方法 SSS / SAS / ASA",
              targetTab: "lesson-prep",
              pageNumber: 36,
              textbookId: "tb_1",
            },
          ],
          role: "teacher",
        }),
        {
          id: "ctx_readonly",
          entityType: "context",
          entityId: "cls_1",
          label: "八年级(1)班",
          kindLabel: "当前班级",
          navigable: false,
        },
      ];

      const html = renderToStaticMarkup(
        createElement(AgentSourcesBar, {
          sources,
          onSelectSource: () => {},
        }),
      );

      expect(html).toContain('data-agent-sources-bar="true"');
      expect(html).toContain("参考来源（2）");
      expect(html).toContain("<button");
      expect(html).toContain('data-source-pill="navigable"');
      expect(html).toContain('data-target-tab="lesson-prep"');
      expect(html).toContain("第 36 页");
      expect(html).toContain('data-source-pill="readonly"');
      expect(html).toContain("展开摘要");
    });

    it("GlobalPersonalAssistant 支持传入 initialCitations 并渲染来源胶囊", () => {
      const html = renderToStaticMarkup(
        createElement(GlobalPersonalAssistant, {
          open: true,
          onClose: () => {},
          role: "teacher",
          sectionLabel: "作业与批改",
          activeTab: "assignments",
          initialCitations: [
            {
              citationId: "cit_asg_1",
              entityType: "assignment",
              entityId: "asg_1",
              label: "单元测试卷 A",
              sublabel: "八年级(1)班",
              snippet: "已完成批改 30/32 份",
              targetTab: "assignments",
              assignmentId: "asg_1",
              classId: "cls_mid_8a",
            },
          ],
        }),
      );

      expect(html).toContain("单元测试卷 A");
      expect(html).toContain('data-source-pill="navigable"');
    });

    it("新增前端组件严格遵守 Looseleaf 视觉与排版护栏（无 <12px、无 bg-white/backdrop-blur/gradient）", () => {
      for (const relPath of [
        "src/client/features/agent/AgentSourcesBar.tsx",
        "src/client/features/agent/AgentMessageBubble.tsx",
      ]) {
        const src = readFileSync(resolve(ROOT, relPath), "utf-8");
        expect(src).not.toMatch(/text-\[(10|11)px\]|backdrop-blur|bg-gradient-to-|bg-white|slate-/);
        expect(src).not.toContain("transition-all");
      }
    });
  });

  describe("4. 共享消息/卡片渲染层解耦（供全局个人助手与 StudentTutorView 直接复用）", () => {
    it("AgentMessageBubble 支持助教消息渲染来源胶囊与自定义 footer，用户消息不渲染来源胶囊", () => {
      const assistantHtml = renderToStaticMarkup(
        createElement(AgentMessageBubble, {
          role: "assistant",
          content: "这道二次函数题可以参考教材第 24 页的配方法步骤。",
          workspaceRole: "student",
          citations: [
            {
              citationId: "cit_stu_tb1",
              entityType: "textbook",
              entityId: "tb_math_9",
              label: "九年级数学上册",
              sublabel: "第二十二章 二次函数",
              snippet: "配方时注意提取二次项系数后再加减一次项系数一半的平方。",
              targetTab: "textbooks",
              pageNumber: 24,
              textbookId: "tb_math_9",
            },
          ],
          footer: createElement("div", { "data-tutor-footer": "true" }, "一键收藏启发笔记"),
        }),
      );

      expect(assistantHtml).toContain("这道二次函数题可以参考教材第 24 页的配方法步骤。");
      expect(assistantHtml).toContain('data-agent-sources-bar="true"');
      expect(assistantHtml).toContain('data-source-pill="navigable"');
      expect(assistantHtml).toContain('data-target-tab="textbooks"');
      expect(assistantHtml).toContain("九年级数学上册");
      expect(assistantHtml).toContain("第 24 页");
      expect(assistantHtml).toContain('data-tutor-footer="true"');

      const userHtml = renderToStaticMarkup(
        createElement(AgentMessageBubble, {
          role: "user",
          content: "帮我看看这题哪里算错了",
          workspaceRole: "student",
          citations: [
            {
              citationId: "cit_ignored",
              entityType: "mistake",
              entityId: "m1",
              label: "不应出现在用户气泡中的引用",
            },
          ],
        }),
      );

      expect(userHtml).toContain("帮我看看这题哪里算错了");
      expect(userHtml).not.toContain('data-agent-sources-bar="true"');
    });

    it("AgentGenUICards 支持通过可选 citations 属性在共享卡片层直接渲染可点击来源胶囊", () => {
      const html = renderToStaticMarkup(
        createElement(AgentGenUICards, {
          cards: [
            {
              cardId: "card_1",
              cardType: "assignment",
              title: "八年级(1)班作业进度",
              summary: "已批改 30/32 份",
              status: "ok",
              riskLevel: "read",
            },
          ],
          role: "teacher",
          citations: [
            {
              citationId: "cit_card_asg1",
              entityType: "assignment",
              entityId: "asg_card_1",
              label: "二次函数巩固练习",
              targetTab: "assignments",
              assignmentId: "asg_card_1",
            },
          ],
        }),
      );

      expect(html).toContain('data-agent-genui-cards="true"');
      expect(html).toContain("八年级(1)班作业进度");
      expect(html).toContain('data-agent-sources-bar="true"');
      expect(html).toContain('data-source-pill="navigable"');
      expect(html).toContain("二次函数巩固练习");
    });

    it("dispatchCitationNavigation 支持自定义拦截与角色安全深链校验，不依赖 InlineContextualAgentBar", () => {
      const source = extractRunSources({
        citations: [
          {
            citationId: "cit_parent_1",
            entityType: "assignment",
            entityId: "asg_p1",
            label: "周末阅读打卡",
            targetTab: "overview",
            studentId: "stu_a",
          },
        ],
        role: "parent",
      })[0]!;

      let capturedLabel = "";
      const intercepted = dispatchCitationNavigation({
        source,
        role: "parent",
        activeStudentId: "stu_a",
        onSelectSource: (s) => {
          capturedLabel = s.label;
          return true;
        },
      });
      expect(intercepted).toBe(true);
      expect(capturedLabel).toBe("周末阅读打卡");

      // 家长端跨子女边界仍被严格拦截
      const blocked = dispatchCitationNavigation({
        source,
        role: "parent",
        activeStudentId: "stu_other",
      });
      expect(blocked).toBe(false);
      expect(AGENT_CITATION_WORKSPACE_ACTION_EVENT).toBe("trieduos:agent-workspace-action");
    });

    it("共享引用/消息/卡片渲染层对 InlineContextualAgentBar 与 AppShell 零反向耦合", () => {
      for (const relPath of [
        "src/client/features/agent/agentCitations.ts",
        "src/client/features/agent/AgentSourcesBar.tsx",
        "src/client/features/agent/AgentMessageBubble.tsx",
        "src/client/features/agent/AgentGenUICards.tsx",
      ]) {
        const src = readFileSync(resolve(ROOT, relPath), "utf-8");
        expect(src).not.toMatch(/from\s+["'][^"']*(InlineContextualAgentBar|AppShell)["']/);
      }
    });
  });
});
