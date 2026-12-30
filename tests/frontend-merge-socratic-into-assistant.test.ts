import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { buildNavItems } from "@/App";
import { SandboxProvider } from "@/context/SandboxContext";
import {
  OPEN_GLOBAL_ASSISTANT_EVENT,
  openGlobalAssistant,
  type OpenGlobalAssistantOptions,
} from "@/features/agent/GlobalAssistantContext";
import { GlobalPersonalAssistant } from "@/features/agent/GlobalPersonalAssistant";
import { resolveRoleSafeTargetTab } from "@/features/agent/agentCitations";
import {
  DEFAULT_SOCRATIC_HINT_PROMPT,
  SCAFFOLD_STAGES,
  SOCRATIC_QUICK_STARTERS,
  SUBJECT_OPTIONS,
  normalizeTutorSubject,
  stripStreamingSubjectToolDirective,
} from "@/features/student/socraticTutorUtils";
import { handleStudentAgentCardAction } from "@/features/student/shared";
import {
  VALID_TABS_BY_ROLE,
  WORKSPACE_TAB_IDS_BY_ROLE,
  normalizeTabAliasForRole,
  resolveNotificationNavigation,
} from "@/lib/notification-router";
import { normalizeTabForRole } from "@/lib/url-routing";

const ROOT = resolve(process.cwd());

function readClient(relPath: string): string {
  return readFileSync(resolve(ROOT, "src/client", relPath), "utf8");
}

describe("裁撤独立助教一级导航并在右侧全局助手内收编苏格拉底导学模式", () => {
  describe("1. 学生端一级导航精简为 5 项，彻底删除独立 StudentTutorView", () => {
    it("buildNavItems('student')、WORKSPACE_TAB_IDS_BY_ROLE.student 与 VALID_STUDENT_TABS 均严格为 5 项且不含 tutor", () => {
      const studentNavIds = buildNavItems("student", 0, "student").map((item) => item.id);
      expect(studentNavIds).toEqual([
        "overview",
        "assignments",
        "mistakes",
        "textbooks",
        "schedule",
      ]);
      expect(studentNavIds).not.toContain("tutor");

      expect(WORKSPACE_TAB_IDS_BY_ROLE.student).toEqual([
        "overview",
        "assignments",
        "mistakes",
        "textbooks",
        "schedule",
      ]);
      expect(Array.from(VALID_TABS_BY_ROLE.student)).toEqual([
        "overview",
        "assignments",
        "mistakes",
        "textbooks",
        "schedule",
      ]);

      expect(
        existsSync(resolve(ROOT, "src/client/features/student/StudentTutorView.tsx")),
      ).toBe(false);
    });

    it("旧 tutor / ai-tutor 路由在路由归一、通知跳转与引用解析中统一平滑回退至 overview", () => {
      expect(normalizeTabAliasForRole("student", "tutor")).toBe("overview");
      expect(normalizeTabAliasForRole("student", "ai-tutor")).toBe("overview");
      expect(normalizeTabForRole("student", "tutor")).toBe("overview");
      expect(normalizeTabForRole("student", "ai-tutor")).toBe("overview");
      expect(resolveNotificationNavigation("student", "tutor").tab).toBe("overview");
      expect(resolveNotificationNavigation("student", "ai-tutor").tab).toBe("overview");
      expect(resolveRoleSafeTargetTab("student", "tutor", "socratic")).toBe("overview");
      expect(resolveRoleSafeTargetTab("student", "ai-tutor", "socratic")).toBe("overview");
    });
  });

  describe("2. openGlobalAssistant 事件总线与学生卡片原位唤起苏格拉底模式", () => {
    it("openGlobalAssistant 支持 mode: 'socratic' 与 tutorContext 透传，不触发任何页面切换", () => {
      const target = new EventTarget();
      vi.stubGlobal("window", target);

      const received: OpenGlobalAssistantOptions[] = [];
      const handler = (ev: Event) => {
        received.push((ev as CustomEvent<OpenGlobalAssistantOptions>).detail);
      };
      target.addEventListener(OPEN_GLOBAL_ASSISTANT_EVENT, handler);

      openGlobalAssistant({
        mode: "socratic",
        tutorContext: {
          subject: "math",
          knowledgePoint: "二次函数顶点式",
          sourceLabel: "错题本 · 二次函数",
          excerpt: "求 y = 2x^2 - 4x + 1 的最小值",
          mistakeId: "mst_1",
        },
        prompt: "请用苏格拉底式提问一步步引导我拆解这道错题。",
        autoSend: false,
      });

      target.removeEventListener(OPEN_GLOBAL_ASSISTANT_EVENT, handler);
      vi.unstubAllGlobals();

      expect(received).toHaveLength(1);
      expect(received[0]?.mode).toBe("socratic");
      expect(received[0]?.autoSend).toBe(false);
      expect(received[0]?.tutorContext?.knowledgePoint).toBe("二次函数顶点式");
      expect(received[0]?.tutorContext?.mistakeId).toBe("mst_1");
    });

    it("handleStudentAgentCardAction 拦截 targetTab === 'tutor' / 'ai-tutor' 并原位唤起右侧苏格拉底导学，不调用 onSelectTab", () => {
      const target = new EventTarget();
      vi.stubGlobal("window", target);

      const received: OpenGlobalAssistantOptions[] = [];
      target.addEventListener(OPEN_GLOBAL_ASSISTANT_EVENT, (ev: Event) => {
        received.push((ev as CustomEvent<OpenGlobalAssistantOptions>).detail);
      });

      const onNavigateTab = vi.fn();
      const handled = handleStudentAgentCardAction(
        {
          cardId: "card_tutor_1",
          cardType: "tutor",
          title: "苏格拉底启发答疑",
          summary: "分步引导理解欧姆定律",
          status: "ok",
          riskLevel: "read",
        },
        {
          id: "act_tutor_1",
          label: "苏格拉底启发答疑",
          kind: "navigate",
          payload: { tab: "tutor", subject: "物理", knowledgePoint: "欧姆定律" },
        },
        onNavigateTab,
      );

      vi.unstubAllGlobals();

      expect(handled).toBe(true);
      expect(onNavigateTab).not.toHaveBeenCalled();
      expect(received).toHaveLength(1);
      expect(received[0]?.mode).toBe("socratic");
      expect(received[0]?.tutorContext?.subject).toBe("物理");
      expect(received[0]?.tutorContext?.knowledgePoint).toBe("欧姆定律");
    });
  });

  describe("3. 纯工具模块（socraticTutorUtils）与全局助手双模式 UI 渲染", () => {
    it("socraticTutorUtils 导出完整学科列表、4 阶段思维支架与流式教具指令过滤工具", () => {
      expect(SUBJECT_OPTIONS).toContain("数学");
      expect(SUBJECT_OPTIONS).toContain("物理");
      expect(SCAFFOLD_STAGES).toHaveLength(4);
      expect(SCAFFOLD_STAGES.map((s) => s.id)).toEqual([
        "understand",
        "plan",
        "derive",
        "verify",
      ]);
      expect(SOCRATIC_QUICK_STARTERS.length).toBeGreaterThanOrEqual(3);
      expect(DEFAULT_SOCRATIC_HINT_PROMPT).toContain("小提示");
      expect(normalizeTutorSubject("english")).toBe("英语");
      expect(
        stripStreamingSubjectToolDirective("先画图<subject_tool>{\"tool_id\":\"circuit-lab\"}</subject_tool>"),
      ).toBe("先画图");
    });

    it("GlobalPersonalAssistant 仅对学生角色渲染「通用伴学 / 苏格拉底导学」模式切换条，教师/家长角色不显示", () => {
      const studentHtml = renderToStaticMarkup(
        createElement(SandboxProvider, {
          isSandbox: false,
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
      expect(studentHtml).toContain('data-testid="student-assistant-mode-bar"');
      expect(studentHtml).toContain('data-testid="assistant-mode-general"');
      expect(studentHtml).toContain('data-testid="assistant-mode-socratic"');
      expect(studentHtml).toContain("通用伴学");
      expect(studentHtml).toContain("苏格拉底导学");

      const teacherHtml = renderToStaticMarkup(
        createElement(SandboxProvider, {
          isSandbox: false,
          onUpgradeToAuth: () => {},
          children: createElement(GlobalPersonalAssistant, {
            open: true,
            onClose: () => {},
            role: "teacher",
            sectionLabel: "备课",
            usePersistentAgent: false,
          }),
        }),
      );
      expect(teacherHtml).not.toContain('data-testid="student-assistant-mode-bar"');
      expect(teacherHtml).not.toContain('data-testid="assistant-mode-socratic"');
    });
  });

  describe("4. 原位收敛、考试锁透传与 Looseleaf 视觉零红线静态守卫", () => {
    it("教材页已移除顶部重复伴学按钮并收敛至选区浮标与原位解析浮卡，TextbookInlineAnalysisCard 升级为 mode: 'socratic'", () => {
      const textbooksSrc = readClient("features/student/StudentTextbooksView.tsx");
      expect(textbooksSrc).not.toContain('data-testid="textbook-launch-tutor-btn"');
      expect(textbooksSrc).not.toContain('data-testid="textbook-excerpt-launch-tutor-btn"');
      expect(textbooksSrc).toContain('data-testid="selection-action-concept"');
      expect(textbooksSrc).toContain('data-testid="selection-action-exam"');
      expect(textbooksSrc).toContain("isExamLocked");

      const inlineCardSrc = readClient("features/student/TextbookInlineAnalysisCard.tsx");
      expect(inlineCardSrc).toContain('mode: "socratic"');
      expect(inlineCardSrc).toContain("tutorContext:");
    });

    it("StudentWorkbench 与核心学生视图在限时测验锁定期间全链路透传 isExamLocked", () => {
      const wbSrc = readClient("features/workspaces/StudentWorkbench.tsx");
      expect(wbSrc).toContain("if (examLocked)");
      expect(wbSrc).toContain("isExamLocked={examLocked}");
      expect(wbSrc).toContain('mode: "socratic"');
      expect(wbSrc).not.toContain('onSelectTab("tutor")');

      const overviewSrc = readClient("features/student/StudentOverviewView.tsx");
      expect(overviewSrc).toContain("disabled={isExamLocked}");

      const mistakesSrc = readClient("features/student/StudentMistakesView.tsx");
      expect(mistakesSrc).toContain("disabled={isExamLocked}");

      const kgSrc = readClient("features/student/StudentKnowledgeGraphView.tsx");
      expect(kgSrc).toContain("disabled={isExamLocked}");
    });

    it("全部新增及重构前端文件严守 Looseleaf 视觉零红线", () => {
      const files = [
        "features/student/socraticTutorUtils.ts",
        "features/agent/useStudentSocraticTutor.ts",
        "features/agent/GlobalAssistantContext.tsx",
        "features/agent/GlobalPersonalAssistant.tsx",
        "features/workspaces/StudentWorkbench.tsx",
        "features/student/StudentTextbooksView.tsx",
        "features/student/TextbookInlineAnalysisCard.tsx",
      ];
      for (const rel of files) {
        const src = readClient(rel);
        expect(src, `${rel} 不应包含 fixed inset-0`).not.toMatch(/fixed\s+inset-0/);
        expect(src, `${rel} 不应包含 slate-*`).not.toMatch(/\bslate-\d{2,3}\b/);
        expect(src, `${rel} 不应包含 transition-all`).not.toMatch(/\btransition-all\b/);
        expect(src, `${rel} 不应包含 backdrop-blur`).not.toMatch(/\bbackdrop-blur/);
        expect(src, `${rel} 不应包含 glass-panel`).not.toContain("glass-panel");
        expect(src, `${rel} 不应包含 bg-gradient-to-*`).not.toMatch(/\bbg-gradient-to-/);
        expect(src, `${rel} 不应包含小于 12px 的任意字号`).not.toMatch(/text-\[(10|11)px\]/);
      }
    });
  });
});
