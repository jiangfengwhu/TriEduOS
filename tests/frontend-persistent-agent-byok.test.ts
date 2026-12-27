import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAgentRunApi } from "../src/client/lib/api";
import {
  classifyInlineAIError,
  InlineContextualAgentBar,
  shouldBlockPersistentAgentFallback,
} from "../src/client/features/agent/InlineContextualAgentBar";
import { SandboxProvider } from "../src/client/context/SandboxContext";
import {
  handleTeacherAgentCardAction,
  shouldRefreshOnAgentActionUpdate,
} from "../src/client/features/teacher/shared";
import {
  handleStudentAgentCardAction,
  shouldRefreshOnStudentActionUpdate,
} from "../src/client/features/student/shared";
import {
  handleParentAgentCardAction,
  shouldRefreshOnParentActionUpdate,
} from "../src/client/features/parent/shared";
import type {
  AgentPendingActionItem,
  AgentResultCard,
  AgentResultCardAction,
} from "../src/shared/types";

const ROOT = resolve(process.cwd());

function readClient(relPath: string): string {
  return readFileSync(resolve(ROOT, "src/client", relPath), "utf8");
}

function makeDummyCard(): AgentResultCard {
  return {
    cardId: "card-1",
    title: "测试卡片",
  };
}

function makeDummyAction(
  overrides: Partial<AgentPendingActionItem> = {},
): AgentPendingActionItem {
  return {
    id: "act-1",
    runId: "run-1",
    sessionId: "sess-1",
    stepSeq: 1,
    schoolId: "sch-1",
    actorUserId: "usr-1",
    actorRole: "teacher",
    toolName: "publish_announcement",
    toolCallId: "tc-1",
    riskLevel: "write",
    title: "发布班级公告",
    summary: "向九年级一班发布周末复习提醒",
    impactSummary: "影响 42 名家长",
    paramsSnapshot: {},
    editableFields: [],
    editedParams: null,
    idempotencyKey: "idem-1",
    status: "pending",
    expiresAt: "2026-12-28T00:00:00Z",
    decidedBy: null,
    decidedAt: null,
    confirmedAt: null,
    executedAt: null,
    result: null,
    errorMessage: null,
    createdAt: "2026-12-27T00:00:00Z",
    updatedAt: "2026-12-27T00:00:00Z",
    ...overrides,
  };
}

describe("Wave 53A：默认启用持久化 Agent 运行时、三端上下文与 BYOK 透传", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  describe("1. createAgentRunApi 条件透传 X-AI-BYOK 请求头与上下文载荷", () => {
    it("携带非空 apiKey 时自动附带 X-AI-BYOK: 1 请求头并透传 agentContext 与 BYOK 字段", async () => {
      const fetchMock = vi.fn(async () =>
        new Response(
          JSON.stringify({
            session: { id: "sess_byok_1" },
            run: { id: "run_byok_1", status: "running" },
            lastSeq: 0,
          }),
          {
            status: 200,
            headers: { "content-type": "application/json" },
          },
        ),
      );
      globalThis.fetch = fetchMock as unknown as typeof fetch;

      const res = await createAgentRunApi({
        message: "帮我整理本周错题",
        locale: "zh-CN",
        studentId: "stu_101",
        provider: "openai",
        model: "gpt-4o-mini",
        apiKey: "sk-user-byok-secret",
        baseUrl: "https://api.openai.com/v1",
        agentContext: {
          role: "student",
          activeTab: "mistakes",
          tabLabel: "活页错题本",
          studentId: "stu_101",
          summary: "已收录 5 道错题",
          entities: [{ type: "mistake", id: "mis_1", label: "二次函数顶点式" }],
        },
      });

      expect(res.run.id).toBe("run_byok_1");
      expect(fetchMock).toHaveBeenCalledTimes(1);

      const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
      expect(url).toBe("/api/agent/runs");
      expect(init.method).toBe("POST");

      const headers = init.headers as Record<string, string>;
      expect(headers["X-AI-BYOK"]).toBe("1");

      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      expect(body.provider).toBe("openai");
      expect(body.model).toBe("gpt-4o-mini");
      expect(body.apiKey).toBe("sk-user-byok-secret");
      expect(body.baseUrl).toBe("https://api.openai.com/v1");
      expect(body.agentContext).toEqual({
        role: "student",
        activeTab: "mistakes",
        tabLabel: "活页错题本",
        studentId: "stu_101",
        summary: "已收录 5 道错题",
        entities: [{ type: "mistake", id: "mis_1", label: "二次函数顶点式" }],
      });
    });

    it("未携带 apiKey 或仅空白字符串时不附带 X-AI-BYOK 请求头（防伪造护栏）", async () => {
      const fetchMock = vi.fn(async () =>
        new Response(
          JSON.stringify({
            session: { id: "sess_no_byok" },
            run: { id: "run_no_byok", status: "running" },
            lastSeq: 0,
          }),
          {
            status: 200,
            headers: { "content-type": "application/json" },
          },
        ),
      );
      globalThis.fetch = fetchMock as unknown as typeof fetch;

      await createAgentRunApi({
        message: "分析成绩分布",
        agentContext: { role: "teacher", activeTab: "gradebook", classId: "cls_1" },
      });

      const [, init1] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
      const headers1 = init1.headers as Record<string, string>;
      expect(headers1["X-AI-BYOK"]).toBeUndefined();

      await createAgentRunApi({
        message: "空白密钥测试",
        apiKey: "   \t  ",
      });

      const [, init2] = fetchMock.mock.calls[1] as unknown as [string, RequestInit];
      const headers2 = init2.headers as Record<string, string>;
      expect(headers2["X-AI-BYOK"]).toBeUndefined();
    });
  });

  describe("2. InlineContextualAgentBar 默认持久化模式、错误分类防降级与渲染能力", () => {
    it("InlineContextualAgentBar 默认 usePersistentAgent = true，且在调用 createAgentRunApi 前统一构建 agentContext 与 BYOK 参数", () => {
      const barSrc = readClient("features/agent/InlineContextualAgentBar.tsx");

      expect(barSrc).toContain("usePersistentAgent = true");
      expect(barSrc).not.toContain("usePersistentAgent = false");

      const buildCtxIdx = barSrc.indexOf("const agentContext = buildAgentContextPayload();");
      const loadByokIdx = barSrc.indexOf("const savedAISettings = loadClientAISettings(userId);");
      const branchIdx = barSrc.indexOf("if (usePersistentAgent) {");
      const createRunIdx = barSrc.indexOf("const created = await createAgentRunApi({");

      expect(buildCtxIdx).toBeGreaterThan(-1);
      expect(loadByokIdx).toBeGreaterThan(-1);
      expect(branchIdx).toBeGreaterThan(buildCtxIdx);
      expect(branchIdx).toBeGreaterThan(loadByokIdx);
      expect(createRunIdx).toBeGreaterThan(branchIdx);

      const createRunBlock = barSrc.slice(createRunIdx, createRunIdx + 260);
      expect(createRunBlock).toContain("agentContext");
      expect(createRunBlock).toContain("...byokPayload");

      // 持久化异常捕获必须阻止 exam-locked 与 quota-byok 静默降级
      expect(barSrc).toContain(
        'if (agentErrorKind === "exam-locked" || agentErrorKind === "quota-byok")',
      );
      expect(barSrc).toContain("throw agentErr;");
    });

    it("错误分类与降级拦截函数正确阻断 AbortError、考试锁定、429 配额超限、BYOK_REQUIRED 与 409 作用域冲突", () => {
      const abortErr = new Error("Aborted");
      abortErr.name = "AbortError";
      expect(shouldBlockPersistentAgentFallback(abortErr)).toBe(true);

      expect(
        classifyInlineAIError({ code: "EXAM_IN_PROGRESS_AI_LOCKED", message: "locked", status: 403 }),
      ).toBe("exam-locked");
      expect(
        shouldBlockPersistentAgentFallback({ code: "EXAM_IN_PROGRESS_AI_LOCKED", message: "locked", status: 403 }),
      ).toBe(true);
      expect(
        shouldBlockPersistentAgentFallback({ code: "EXAM_LOCKED", message: "locked", status: 403 }),
      ).toBe(true);

      expect(
        classifyInlineAIError({ code: "AI_DAILY_QUOTA_EXCEEDED", message: "quota", status: 429 }),
      ).toBe("quota-byok");
      expect(
        shouldBlockPersistentAgentFallback({ status: 429, message: "Too Many Requests" }),
      ).toBe(true);
      expect(
        shouldBlockPersistentAgentFallback({ code: "BYOK_REQUIRED", message: "need key", status: 429 }),
      ).toBe(true);

      expect(
        shouldBlockPersistentAgentFallback({ code: "SESSION_STUDENT_SCOPE_CONFLICT", status: 409, message: "conflict" }),
      ).toBe(true);

      // 普通服务不可用（503）仍允许回退至无状态流式接口
      expect(
        shouldBlockPersistentAgentFallback({ code: "SERVICE_UNAVAILABLE", status: 503, message: "unavailable" }),
      ).toBe(false);
    });

    it("未显式传入 usePersistentAgent 时仍可完整渲染执行轨迹、生成式卡片与人工审批卡片", () => {
      const html = renderToStaticMarkup(
        createElement(SandboxProvider, {
          isSandbox: false,
          onUpgradeToAuth: () => {},
          children: createElement(InlineContextualAgentBar, {
            role: "teacher",
            sectionLabel: "教学书桌总览",
            activeTab: "overview",
            userId: "tch_001",
            classId: "cls_mid_8a",
            classNameLabel: "八年级(1)班",
            initialTraceSteps: [
              {
                id: "step_1",
                runId: "run_1",
                seq: 1,
                stepType: "tool_call",
                title: "已查询八年级(1)班近期成绩分布",
                payload: { toolName: "query_class_gradebook" },
                createdAt: "2026-12-27T00:00:00Z",
              },
            ],
            initialResultCards: [
              {
                cardId: "card_gb_1",
                uiComponent: "gradebook_distribution_chart",
                title: "班级成绩分布",
                uiPayload: {
                  className: "八年级(1)班",
                  averagePercent: 84,
                  medianPercent: 86,
                  passRatePercent: 95,
                  evaluatedCount: 40,
                  bands: [{ key: "90+", label: "优秀", count: 14, percent: 35, tone: "success" }],
                  atRiskStudents: [],
                  weakPoints: ["二次函数"],
                },
              },
            ],
            initialPendingActions: [makeDummyAction()],
          }),
        }),
      );

      expect(html).toContain('data-agent-execution-trace="true"');
      expect(html).toContain("助教推理与工具调用轨迹（1 步）");
      expect(html).toContain('data-genui-component="gradebook_distribution_chart"');
      expect(html).toContain('data-agent-hitl-list="true"');
      expect(html).toContain("发布班级公告");
    });
  });

  describe("3. 三端卡片导航与动作刷新回调行为验证", () => {
    it("教师端卡片动作正确处理页签导航与作业批改跳转，非导航动作返回 false 交由内置调度器处理", () => {
      const navSpy = vi.fn();
      const gradeSpy = vi.fn();
      const card = makeDummyCard();

      expect(
        handleTeacherAgentCardAction(
          card,
          { id: "a1", label: "前往成绩册", kind: "navigate", payload: { tab: "gradebook" } },
          navSpy,
          gradeSpy,
        ),
      ).toBe(true);
      expect(navSpy).toHaveBeenCalledWith("gradebook");

      expect(
        handleTeacherAgentCardAction(
          card,
          {
            id: "a2",
            label: "红笔批改",
            kind: "navigate",
            payload: { tab: "grading", assignmentId: "asg_9", classId: "cls_1" },
          },
          navSpy,
          gradeSpy,
        ),
      ).toBe(true);
      expect(gradeSpy).toHaveBeenCalledWith("asg_9", "cls_1");

      const toolAction: AgentResultCardAction = {
        id: "a3",
        label: "执行工具",
        kind: "invoke_tool",
        payload: { toolName: "remind_unread_parents" },
      };
      expect(handleTeacherAgentCardAction(card, toolAction, navSpy, gradeSpy)).toBe(false);

      expect(shouldRefreshOnAgentActionUpdate(makeDummyAction({ status: "executed" }))).toBe(true);
      expect(shouldRefreshOnAgentActionUpdate(makeDummyAction({ status: "confirmed" }))).toBe(true);
      expect(shouldRefreshOnAgentActionUpdate(makeDummyAction({ status: "pending" }))).toBe(false);
    });

    it("学生端与家长端卡片动作正确规范化导航页签并触发刷新判定", () => {
      const stuNav = vi.fn();
      const openAsg = vi.fn();
      const card = makeDummyCard();

      expect(
        handleStudentAgentCardAction(
          card,
          { id: "s1", label: "查看课表", kind: "navigate", payload: { tab: "timetable" } },
          stuNav,
          openAsg,
        ),
      ).toBe(true);
      expect(stuNav).toHaveBeenCalledWith("schedule");

      expect(
        handleStudentAgentCardAction(
          card,
          { id: "s2", label: "打开作业", kind: "navigate", payload: { tab: "assignments", assignmentId: "asg_2" } },
          stuNav,
          openAsg,
        ),
      ).toBe(true);
      expect(openAsg).toHaveBeenCalledWith("asg_2");

      expect(
        handleStudentAgentCardAction(
          card,
          { id: "s3", label: "调用工具", kind: "invoke_tool", payload: { toolName: "add_student_mistake" } },
          stuNav,
          openAsg,
        ),
      ).toBe(false);

      const parentNav = vi.fn();
      expect(
        handleParentAgentCardAction(
          card,
          { id: "p1", label: "查看周报", kind: "navigate", payload: { tab: "weekly-report" } },
          parentNav,
        ),
      ).toBe(true);
      expect(parentNav).toHaveBeenCalledWith("weekly-report");

      expect(shouldRefreshOnStudentActionUpdate(makeDummyAction({ status: "executed" }))).toBe(true);
      expect(shouldRefreshOnParentActionUpdate(makeDummyAction({ status: "confirmed" }))).toBe(true);
    });
  });

  describe("4. 三端全部 14 处挂载点上下文属性与样式红线核验", () => {
    it("教师端 7 处、学生端 5 处与家长端 2 处挂载点均完整传入 activeTab、userId、entities、onCardAction 与 onActionUpdated", () => {
      const mountFiles: Array<{ relPath: string; expectedMounts: number; requiredTokens: string[] }> = [
        // 教师端 7 处
        {
          relPath: "features/teacher/TeacherOverviewView.tsx",
          expectedMounts: 1,
          requiredTokens: ['activeTab="overview"', "classId=", "classNameLabel=", "userId=", "entities=", "onCardAction=", "onActionUpdated="],
        },
        {
          relPath: "features/teacher/TeacherLessonPrepView.tsx",
          expectedMounts: 1,
          requiredTokens: ['activeTab="lesson-prep"', "classId=", "classNameLabel=", "userId=", "entities=", "onCardAction=", "onActionUpdated="],
        },
        {
          relPath: "features/teacher/TeacherClassesView.tsx",
          expectedMounts: 1,
          requiredTokens: ['activeTab="classes"', "classId=", "classNameLabel=", "userId=", "entities=", "onCardAction=", "onActionUpdated="],
        },
        {
          relPath: "features/teacher/TeacherGradebookView.tsx",
          expectedMounts: 1,
          requiredTokens: ['activeTab="gradebook"', "classId=", "classNameLabel=", "userId=", "entities=", "onCardAction=", "onActionUpdated="],
        },
        {
          relPath: "features/teacher/TeacherAttendanceTimetableView.tsx",
          expectedMounts: 1,
          requiredTokens: ['activeTab="timetable"', "classId=", "classNameLabel=", "userId=", "entities=", "onCardAction=", "onActionUpdated="],
        },
        {
          relPath: "features/teacher/TeacherMessagesView.tsx",
          expectedMounts: 1,
          requiredTokens: ['activeTab="messages"', "classId=", "classNameLabel=", "userId=", "entities=", "onCardAction=", "onActionUpdated="],
        },
        {
          relPath: "features/teacher/TeacherAssignmentsView.tsx",
          expectedMounts: 1,
          requiredTokens: ['activeTab="assignments"', "classId=", "classNameLabel=", "userId=", "entities=", "onCardAction=", "onActionUpdated="],
        },
        // 学生端 5 处（4 文件，其中 StudentAssignmentsView 有 2 处）
        {
          relPath: "features/student/StudentOverviewView.tsx",
          expectedMounts: 1,
          requiredTokens: ['activeTab="overview"', "userId=", "studentId=", "entities=", "onCardAction=", "onActionUpdated="],
        },
        {
          relPath: "features/student/StudentKnowledgeGraphView.tsx",
          expectedMounts: 1,
          requiredTokens: ['activeTab="knowledge-graph"', "userId=", "studentId=", "entities=", "onCardAction=", "onActionUpdated="],
        },
        {
          relPath: "features/student/StudentMistakesView.tsx",
          expectedMounts: 1,
          requiredTokens: ['activeTab="mistakes"', "userId=", "studentId=", "entities=", "onCardAction=", "onActionUpdated="],
        },
        {
          relPath: "features/student/StudentAssignmentsView.tsx",
          expectedMounts: 2,
          requiredTokens: ['activeTab="assignments"', "userId=", "studentId=", "entities=", "onCardAction=", "onActionUpdated="],
        },
        // 家长端 2 处
        {
          relPath: "features/parent/ParentOverviewView.tsx",
          expectedMounts: 1,
          requiredTokens: ['activeTab="overview"', "userId=", "studentId=", "entities=", "onCardAction=", "onActionUpdated="],
        },
        {
          relPath: "features/parent/shared.tsx",
          expectedMounts: 1,
          requiredTokens: ["activeTab={activeTab}", "userId={userId}", "entities=", "onCardAction=", "onActionUpdated="],
        },
      ];

      let totalMounts = 0;
      const forbidden: Array<{ name: string; regex: RegExp }> = [
        { name: "fixed inset-0", regex: /\bfixed\s+inset-0\b/ },
        { name: "slate-*", regex: /\bslate-[0-9]+\b/ },
        { name: "transition-all", regex: /\btransition-all\b/ },
        { name: "backdrop-blur", regex: /\bbackdrop-blur(?:-[a-z0-9[\]]+)?\b/ },
      ];

      for (const item of mountFiles) {
        const src = readClient(item.relPath);
        const matches = src.match(/<InlineContextualAgentBar\b/g) ?? [];
        expect(matches.length, `${item.relPath} 挂载点数量不匹配`).toBe(item.expectedMounts);
        totalMounts += matches.length;

        for (const token of item.requiredTokens) {
          expect(src, `${item.relPath} 缺少必需属性 ${token}`).toContain(token);
        }
        for (const rule of forbidden) {
          expect(rule.regex.test(src), `${item.relPath} 违规使用了 ${rule.name}`).toBe(false);
        }
      }

      expect(totalMounts).toBe(14);
    });
  });
});
