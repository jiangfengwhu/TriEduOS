import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { AgentCitationItem, AgentResultCard, AgentRunStepItem } from "../src/shared/types";
import {
  buildCitationNavigationPayload,
  extractCitationsFromSteps,
  extractRunSources,
  resolveRoleSafeTargetTab,
} from "../src/client/features/agent/agentCitations";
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

    it("学生端不越权跳转至教师页签，并保留苏格拉底辅导路由映射", () => {
      expect(resolveRoleSafeTargetTab("student", "gradebook", "assignment")).toBe("assignments");
      expect(resolveRoleSafeTargetTab("student", "lesson-prep", "textbook")).toBe("textbooks");
      expect(resolveRoleSafeTargetTab("student", "tutor", "socratic")).toBe("tutor");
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
      const sourcesBarSrc = readFileSync(
        resolve(ROOT, "src/client/features/agent/AgentSourcesBar.tsx"),
        "utf-8",
      );
      expect(sourcesBarSrc).not.toMatch(/text-\[(10|11)px\]|backdrop-blur|bg-gradient-to-|bg-white|slate-/);
      expect(sourcesBarSrc).not.toContain("transition-all");
    });
  });
});
