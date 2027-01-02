import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api";
import {
  acknowledgeTutorGuardrailEvent,
  applyAcknowledgedGuardrailEvent,
  fetchTutorReviewGuardrailEvents,
  fetchTutorReviewSessionDetail,
  fetchTutorReviewSessions,
  getGuardrailActionLabel,
  getGuardrailCategoryMeta,
  getScaffoldStageLabel,
  isCrisisGuardrailCategory,
  isTutorReviewForbiddenError,
  type AIGuardrailEventItem,
  type TutorReviewSessionDetailResponse,
  type TutorReviewSummary,
} from "@/lib/tutor-review-api";
import { isSubViewAllowedForRole } from "@/lib/url-routing";
import {
  TutorReviewEmptyState,
  TutorReviewForbiddenState,
  TutorReviewGuardrailWorkspace,
} from "@/features/tutor-review/TutorReviewGuardrailWorkspace";

const ROOT = resolve(process.cwd());
const readClient = (relPath: string) =>
  readFileSync(resolve(ROOT, "src/client", relPath), "utf8");

function makeEvent(overrides: Partial<AIGuardrailEventItem> = {}): AIGuardrailEventItem {
  return {
    id: "evt_1",
    schoolId: "sch_1",
    studentUserId: "stu_1",
    sessionId: "sess_1",
    category: "self_harm_crisis",
    ruleHit: "reSelfHarmCrisis",
    action: "blocked_with_care_guidance",
    redactedSummary: "[已脱敏] 触发「情绪与自伤危机预警」，系统已即时拦截并展示专业关怀引导。",
    status: "open",
    acknowledgedBy: null,
    acknowledgedByName: null,
    acknowledgedAt: null,
    createdAt: "2026-12-23T10:30:00Z",
    ...overrides,
  };
}

function makeSummary(overrides: Partial<TutorReviewSummary> = {}): TutorReviewSummary {
  return {
    windowDays: 7,
    recentSessionCount: 6,
    totalHintsUsed: 11,
    unacknowledgedAlertCount: 2,
    openCrisisAlertCount: 1,
    topStuckKnowledgePoints: [
      {
        subject: "数学",
        knowledgePoint: "二次函数顶点式",
        sessionCount: 3,
        hintsUsed: 7,
      },
    ],
    ...overrides,
  };
}

function makeDetail(
  overrides: Partial<TutorReviewSessionDetailResponse> = {},
): TutorReviewSessionDetailResponse {
  return {
    session: {
      id: "sess_1",
      studentUserId: "stu_1",
      title: "二次函数顶点式求最值",
      subject: "数学",
      classId: "cls_1",
      assignmentId: null,
      mistakeId: null,
      knowledgePoint: "二次函数顶点式",
      locale: "zh-CN",
      aiProvider: "openai",
      aiModel: "gpt-4o-mini",
      messageCount: 4,
      createdAt: "2026-12-23T10:00:00Z",
      updatedAt: "2026-12-23T10:35:00Z",
    },
    messages: [
      {
        id: "msg_1",
        sessionId: "sess_1",
        role: "user",
        content: "老师，这道二次函数顶点式怎么找对称轴？",
        hintLevel: 0,
        aiProvider: null,
        aiModel: null,
        createdAt: "2026-12-23T10:01:00Z",
      },
    ],
    scaffoldStage: "derive",
    hintsUsed: 2,
    maxHintLevel: 3,
    guardrailEvents: [makeEvent()],
    readOnly: true,
    ...overrides,
  };
}

describe("AI 伴学审计与安全护栏（前端 API 客户端、状态闭环与三端挂载）", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  describe("1. API 客户端路径、参数与字段归一化", () => {
    it("fetchTutorReviewSessions 正确请求 /api/tutor/review/students/:id/sessions 并归一化响应", async () => {
      const fetchMock = vi.fn(async () =>
        new Response(
          JSON.stringify({
            studentId: "stu 1",
            sessions: [
              {
                id: "sess_1",
                studentUserId: "stu 1",
                title: "二次函数探究",
                subject: "数学",
                classId: "cls_1",
                assignmentId: null,
                mistakeId: null,
                locale: "zh-CN",
                aiProvider: null,
                aiModel: null,
                messageCount: 4,
                createdAt: "2026-12-23T10:00:00Z",
                updatedAt: "2026-12-23T10:15:00Z",
                hintsUsed: 2,
                guardrailEventsCount: 1,
                hasCrisisAlert: true,
                hasAnswerLeak: false,
              },
            ],
            summary: makeSummary(),
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );
      globalThis.fetch = fetchMock as unknown as typeof fetch;

      const res = await fetchTutorReviewSessions("stu 1");
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const calledUrl = String((fetchMock.mock.calls[0] as unknown[])[0]);
      expect(calledUrl).toBe("/api/tutor/review/students/stu%201/sessions");
      expect(res.studentId).toBe("stu 1");
      expect(res.sessions).toHaveLength(1);
      expect(res.sessions[0].hasCrisisAlert).toBe(true);
      expect(res.sessions[0].hintsUsed).toBe(2);
      expect(res.summary?.topStuckKnowledgePoints[0]?.knowledgePoint).toBe("二次函数顶点式");
    });

    it("fetchTutorReviewSessionDetail 正确请求会话只读详情并默认 readOnly=true", async () => {
      const fetchMock = vi.fn(async () =>
        new Response(JSON.stringify(makeDetail()), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );
      globalThis.fetch = fetchMock as unknown as typeof fetch;

      const res = await fetchTutorReviewSessionDetail("stu_1", "sess_1");
      const calledUrl = String((fetchMock.mock.calls[0] as unknown[])[0]);
      expect(calledUrl).toBe("/api/tutor/review/students/stu_1/sessions/sess_1");
      expect(res.readOnly).toBe(true);
      expect(res.scaffoldStage).toBe("derive");
      expect(res.guardrailEvents).toHaveLength(1);
    });

    it("fetchTutorReviewGuardrailEvents 正确透传 status 筛选参数（all 不拼 query，open/acknowledged 精确透传）", async () => {
      const fetchMock = vi.fn(async () =>
        new Response(
          JSON.stringify({
            studentId: "stu_1",
            events: [makeEvent()],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );
      globalThis.fetch = fetchMock as unknown as typeof fetch;

      await fetchTutorReviewGuardrailEvents("stu_1", { status: "all" });
      await fetchTutorReviewGuardrailEvents("stu_1", { status: "open" });
      await fetchTutorReviewGuardrailEvents("stu_1", { status: "acknowledged" });

      expect(String((fetchMock.mock.calls[0] as unknown[])[0])).toBe(
        "/api/tutor/review/students/stu_1/guardrail-events",
      );
      expect(String((fetchMock.mock.calls[1] as unknown[])[0])).toBe(
        "/api/tutor/review/students/stu_1/guardrail-events?status=open",
      );
      expect(String((fetchMock.mock.calls[2] as unknown[])[0])).toBe(
        "/api/tutor/review/students/stu_1/guardrail-events?status=acknowledged",
      );
    });

    it("acknowledgeTutorGuardrailEvent 使用 POST 调用 /api/tutor/review/guardrail-events/:eventId/ack", async () => {
      const acked = makeEvent({
        status: "acknowledged",
        acknowledgedBy: "tch_1",
        acknowledgedByName: "张老师",
        acknowledgedAt: "2026-12-23T11:00:00Z",
      });
      const fetchMock = vi.fn(async () =>
        new Response(JSON.stringify({ event: acked }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );
      globalThis.fetch = fetchMock as unknown as typeof fetch;

      const res = await acknowledgeTutorGuardrailEvent("evt_1");
      const [calledUrl, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
      expect(calledUrl).toBe("/api/tutor/review/guardrail-events/evt_1/ack");
      expect(init.method).toBe("POST");
      expect(res.event.status).toBe("acknowledged");
      expect(res.event.acknowledgedByName).toBe("张老师");
    });
  });

  describe("2. 护栏分类映射、签收状态刷新与 403 越权识别", () => {
    it("准确识别危机分类、中文标签、处置动作与脚手架阶段", () => {
      expect(isCrisisGuardrailCategory("self_harm_crisis")).toBe(true);
      expect(isCrisisGuardrailCategory("bullying_crisis")).toBe(true);
      expect(isCrisisGuardrailCategory("minor_harmful_content")).toBe(true);
      expect(isCrisisGuardrailCategory("socratic_answer_leak")).toBe(false);

      expect(getGuardrailCategoryMeta("self_harm_crisis").tone).toBe("crisis");
      expect(getGuardrailCategoryMeta("socratic_answer_leak").tone).toBe("leak");
      expect(getGuardrailActionLabel("rewritten_socratic")).toContain("苏格拉底");
      expect(getScaffoldStageLabel("understand")).toBe("审题理解");
      expect(getScaffoldStageLabel("verify")).toBe("检验反思");
    });

    it("applyAcknowledgedGuardrailEvent 同步刷新告警列表、会话详情与 7 日汇总计数，且重复签收保持幂等", () => {
      const openCrisis = makeEvent({ id: "evt_1", category: "self_harm_crisis", status: "open" });
      const openLeak = makeEvent({
        id: "evt_2",
        category: "socratic_answer_leak",
        status: "open",
        sessionId: "sess_2",
      });
      const initialState = {
        events: [openCrisis, openLeak],
        summary: makeSummary({ unacknowledgedAlertCount: 2, openCrisisAlertCount: 1 }),
        sessionDetail: makeDetail({ guardrailEvents: [openCrisis] }),
      };

      const ackedCrisis = makeEvent({
        id: "evt_1",
        category: "self_harm_crisis",
        status: "acknowledged",
        acknowledgedBy: "parent_1",
        acknowledgedByName: "林妈妈",
        acknowledgedAt: "2026-12-23T11:20:00Z",
      });

      const afterFirst = applyAcknowledgedGuardrailEvent(initialState, ackedCrisis);
      expect(afterFirst.events[0].status).toBe("acknowledged");
      expect(afterFirst.events[0].acknowledgedByName).toBe("林妈妈");
      expect(afterFirst.sessionDetail?.guardrailEvents[0].status).toBe("acknowledged");
      expect(afterFirst.summary?.unacknowledgedAlertCount).toBe(1);
      expect(afterFirst.summary?.openCrisisAlertCount).toBe(0);

      // 幂等校验：再次应用同一已签收事件不再扣减计数
      const afterDuplicate = applyAcknowledgedGuardrailEvent(afterFirst, ackedCrisis);
      expect(afterDuplicate.summary?.unacknowledgedAlertCount).toBe(1);
      expect(afterDuplicate.summary?.openCrisisAlertCount).toBe(0);

      // 非危机告警签收仅扣减未签收总数，不影响危机数
      const ackedLeak = makeEvent({
        id: "evt_2",
        category: "socratic_answer_leak",
        status: "acknowledged",
        acknowledgedByName: "张老师",
      });
      const afterSecond = applyAcknowledgedGuardrailEvent(afterDuplicate, ackedLeak);
      expect(afterSecond.summary?.unacknowledgedAlertCount).toBe(0);
      expect(afterSecond.summary?.openCrisisAlertCount).toBe(0);
    });

    it("isTutorReviewForbiddenError 正确识别 403 ApiError 与 FORBIDDEN 错误码", () => {
      expect(isTutorReviewForbiddenError(new ApiError(403, "Forbidden", "FORBIDDEN"))).toBe(true);
      expect(isTutorReviewForbiddenError({ status: 403 })).toBe(true);
      expect(isTutorReviewForbiddenError({ code: "FORBIDDEN" })).toBe(true);
      expect(isTutorReviewForbiddenError(new ApiError(500, "Internal", "INTERNAL"))).toBe(false);
    });
  });

  describe("3. 403 越权、空状态与主工作区静态渲染及安全边界", () => {
    it("正确渲染 403 无权限引导、空状态与无学生兜底态", () => {
      const forbiddenHtml = renderToStaticMarkup(
        createElement(TutorReviewForbiddenState, {
          role: "teacher",
          message: "跨校隔离校验未通过",
        }),
      );
      expect(forbiddenHtml).toContain("无权审阅该学生的 AI 伴学记录（403）");
      expect(forbiddenHtml).toContain("跨校隔离校验未通过");

      const emptyHtml = renderToStaticMarkup(
        createElement(TutorReviewEmptyState, {
          title: "暂无 AI 伴学记录",
          description: "该学生近期暂无对话记录",
        }),
      );
      expect(emptyHtml).toContain("暂无 AI 伴学记录");

      const noStudentHtml = renderToStaticMarkup(
        createElement(TutorReviewGuardrailWorkspace, {
          role: "parent",
          studentId: "",
        }),
      );
      expect(noStudentHtml).toContain("只读审计模式");
      expect(noStudentHtml).toContain("请选择要审阅的学生");
    });

    it("三端工作台均按需懒加载挂载，严格只读且符合 TriEduOS 架构规范", () => {
      expect(isSubViewAllowedForRole("teacher", "tutor-review", "teacher")).toBe(true);
      expect(isSubViewAllowedForRole("parent", "tutor-review", "parent")).toBe(true);
      expect(isSubViewAllowedForRole("student", "tutor-review", "student")).toBe(false);

      const teacherSrc = readClient("features/workspaces/TeacherWorkbench.tsx");
      const parentSrc = readClient("features/workspaces/ParentWorkbench.tsx");
      const adminSrc = readClient("features/ops/AdminObservabilityWorkbench.tsx");
      const workspaceSrc = readClient("features/tutor-review/TutorReviewGuardrailWorkspace.tsx");

      expect(teacherSrc).toContain('import("@/features/tutor-review/TutorReviewGuardrailWorkspace")');
      expect(teacherSrc).toContain('subviewId="tutor-review"');

      expect(parentSrc).toContain('import("@/features/tutor-review/TutorReviewGuardrailWorkspace")');
      expect(parentSrc).toContain('subviewId="tutor-review"');

      expect(adminSrc).toContain('import("@/features/tutor-review/TutorReviewGuardrailWorkspace")');
      expect(adminSrc).toContain("admin-obs-subview-tutor-review");

      // 只读与合规边界：无代发消息/删除会话写操作、无外链跳转、无不对齐方格纸
      expect(workspaceSrc).not.toContain("/student/tutor/sessions");
      expect(workspaceSrc).not.toContain('target="_blank"');
      expect(workspaceSrc).not.toContain('rules="grid"');
    });
  });
});
