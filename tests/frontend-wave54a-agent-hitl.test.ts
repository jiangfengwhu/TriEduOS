import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentEditableField, AgentPendingActionItem } from "../src/shared/types";
import { SandboxProvider } from "../src/client/context/SandboxContext";
import {
  AgentHitlActionCard,
  dispatchHitlWorkspaceRefresh,
  extractChangedHitlEditedParams,
  formatHitlExpiryCountdown,
} from "../src/client/features/agent/AgentHitlActionCard";
import { shouldBlockPersistentAgentFallback } from "../src/client/features/agent/InlineContextualAgentBar";
import {
  AGENT_WORKSPACE_REFRESH_EVENT,
  type AgentWorkspaceRefreshDetail,
  type HitlEditableFieldMeta,
} from "../src/client/lib/agent-store";

const ROOT = resolve(process.cwd());

function readClient(relPath: string): string {
  return readFileSync(resolve(ROOT, "src/client", relPath), "utf8");
}

function makePendingAction(overrides: Partial<AgentPendingActionItem> = {}): AgentPendingActionItem {
  return {
    id: "agact_wave54a_1",
    runId: "agrun_wave54a_1",
    sessionId: "agsess_wave54a_1",
    stepSeq: 3,
    schoolId: "sch_01",
    actorUserId: "tch_01",
    actorRole: "teacher",
    toolName: "create_class_assignment",
    toolCallId: "tc_01",
    riskLevel: "write",
    title: "发布数学作业",
    summary: "向九年级一班发布二次函数综合练习",
    impactSummary: "将通知全班 32 名学生",
    paramsSnapshot: {
      classId: "cls_01",
      title: "二次函数综合练习",
      description: "完成第 1-5 题",
      maxScore: 100,
      published: true,
      category: "homework",
      difficulty: "medium",
      dueDate: "2026-12-30",
      dueAt: "2026-12-30T18:00:00Z",
      tags: ["二次函数", "期末复习"],
      records: [{ studentUserId: "stu_01", status: "present", noteZh: "准时" }],
      weights: { homework: 40, exam: 60 },
    },
    editableFields: [],
    editedParams: null,
    workspaceTarget: {
      tab: "assignments",
      formKey: "assignment_create",
      labelZh: "作业发布工作台",
      labelEn: "Assignment Composer",
      supportsDraft: true,
    },
    refreshDomains: ["assignments"],
    idempotencyKey: "idem_wave54a_1",
    status: "pending",
    expiresAt: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
    decidedBy: null,
    decidedAt: null,
    confirmedAt: null,
    executedAt: null,
    result: null,
    errorMessage: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    ...overrides,
  };
}

function renderHitlCard(
  action: AgentPendingActionItem,
  role?: "teacher" | "student" | "parent",
): string {
  return renderToStaticMarkup(
    createElement(SandboxProvider, {
      isSandbox: false,
      onUpgradeToAuth: () => {},
      children: createElement(AgentHitlActionCard, { action, role }),
    }),
  );
}

describe("Wave 54A：前后端流式生命周期加固与 HITL 审批卡片原位升级", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe("1. AgentHitlActionCard 11 类可编辑控件、全量参数、倒计时与终态渲染", () => {
    it("原位渲染全部 11 类控件并移除 paramsSnapshot 前 6 项硬截断", () => {
      const allElevenFields: HitlEditableFieldMeta[] = [
        { name: "title", label: "作业标题", type: "string", widget: "text", required: true },
        { name: "description", label: "作业说明", type: "string", widget: "textarea" },
        { name: "maxScore", label: "满分", type: "number", widget: "number", min: 1, max: 150 },
        { name: "published", label: "立即发布", type: "boolean", widget: "boolean" },
        {
          name: "category",
          label: "分类",
          type: "string",
          widget: "select",
          enum: ["homework", "quiz", "exam", "lab", "project"],
        },
        {
          name: "difficulty",
          label: "难度",
          type: "string",
          widget: "segmented",
          enum: ["easy", "medium", "hard"],
        },
        { name: "dueDate", label: "截止日期", type: "string", widget: "date" },
        { name: "dueAt", label: "截止时间", type: "string", widget: "datetime" },
        { name: "tags", label: "知识点标签", type: "array", widget: "tag_list" },
        { name: "records", label: "考勤明细", type: "array", widget: "attendance_records" },
        { name: "weights", label: "成绩权重", type: "object", widget: "gradebook_weights" },
      ];

      const action = makePendingAction({
        editableFields: allElevenFields as unknown as AgentEditableField[],
      });
      const html = renderHitlCard(action, "teacher");

      const expectedWidgets = [
        "text",
        "textarea",
        "number",
        "boolean",
        "select",
        "segmented",
        "date",
        "datetime",
        "tag_list",
        "attendance_records",
        "gradebook_weights",
      ];
      for (const widget of expectedWidgets) {
        expect(html, `缺少控件 ${widget}`).toContain(`data-hitl-widget="${widget}"`);
      }
      expect(html).toContain('data-testid="gradebook-weights-sum"');
      expect(html).toContain("总计 100%");
      expect(html).toContain('data-testid="hitl-workspace-transfer-btn"');
      expect(html).toContain("转交「作业发布工作台」草稿");
      expect(html).toContain('data-testid="hitl-expiry-badge"');

      // 无 editableFields 时，超过 6 项的 paramsSnapshot 全部完整展示（无 .slice(0, 6) 截断）
      const manyParams: Record<string, unknown> = {};
      for (let i = 1; i <= 10; i++) {
        manyParams[`paramKey_${i}`] = `value_${i}`;
      }
      const readonlyHtml = renderHitlCard(
        makePendingAction({ paramsSnapshot: manyParams, editableFields: [] }),
      );
      expect(readonlyHtml).toContain("paramKey_10");
      expect(readonlyHtml).toContain("value_10");
    });

    it("准确渲染已过期禁用态、executed 终态结果摘要与 failed 失败原因", () => {
      const now = Date.now();
      expect(formatHitlExpiryCountdown(new Date(now - 5000).toISOString(), now).isExpired).toBe(true);
      expect(formatHitlExpiryCountdown(new Date(now + 95_000).toISOString(), now)).toMatchObject({
        isExpired: false,
        label: "剩余 01:35",
      });

      const expiredHtml = renderHitlCard(
        makePendingAction({ expiresAt: new Date(now - 60_000).toISOString() }),
      );
      expect(expiredHtml).toContain('data-hitl-status="expired"');
      expect(expiredHtml).toContain("已过期");

      const executedHtml = renderHitlCard(
        makePendingAction({
          status: "executed",
          result: {
            title: "作业已发布",
            summary: "已成功向 32 名学生发布作业",
            assignmentId: "asg_99",
          },
        }),
      );
      expect(executedHtml).toContain('data-testid="hitl-result-summary"');
      expect(executedHtml).toContain("已成功向 32 名学生发布作业");

      const failedHtml = renderHitlCard(
        makePendingAction({
          status: "failed",
          errorMessage: "目标班级已被归档，无法创建新作业",
        }),
      );
      expect(failedHtml).toContain('data-testid="hitl-error-message"');
      expect(failedHtml).toContain("目标班级已被归档，无法创建新作业");
    });

    it("extractChangedHitlEditedParams 仅提取白名单内实际发生变更的字段", () => {
      const fields: HitlEditableFieldMeta[] = [
        { name: "title", label: "标题", type: "string" },
        { name: "maxScore", label: "满分", type: "number" },
      ];
      const changed = extractChangedHitlEditedParams(
        {
          title: "二次函数综合练习（修订版）",
          maxScore: 100, // unchanged
          classId: "cls_evil", // not in whitelist
        },
        {
          title: "二次函数综合练习",
          maxScore: 100,
          classId: "cls_01",
        },
        fields,
      );
      expect(changed).toEqual({ title: "二次函数综合练习（修订版）" });
    });

    it("dispatchHitlWorkspaceRefresh 按 refreshDomains 派发 AGENT_WORKSPACE_REFRESH_EVENT", () => {
      const dispatched: CustomEvent<AgentWorkspaceRefreshDetail>[] = [];
      const fakeWindow = {
        dispatchEvent: vi.fn((evt: CustomEvent<AgentWorkspaceRefreshDetail>) => {
          dispatched.push(evt);
          return true;
        }),
      };
      vi.stubGlobal("window", fakeWindow);

      dispatchHitlWorkspaceRefresh(
        makePendingAction({
          status: "executed",
          toolName: "publish_announcement",
          refreshDomains: ["announcements", "notifications"],
        }),
      );

      expect(dispatched).toHaveLength(1);
      expect(dispatched[0].type).toBe(AGENT_WORKSPACE_REFRESH_EVENT);
      expect(dispatched[0].detail.domains).toEqual(["announcements", "notifications"]);
      expect(dispatched[0].detail.status).toBe("executed");
    });
  });

  describe("2. InlineContextualAgentBar 错误边界、停止联动、续跑与卸载清理契约", () => {
    it("shouldBlockPersistentAgentFallback 严格拦截 EXAM_LOCKED、429、409、500+ 及已产出部分内容的任务", () => {
      expect(
        shouldBlockPersistentAgentFallback({ code: "EXAM_IN_PROGRESS_AI_LOCKED", status: 403 }),
      ).toBe(true);
      expect(shouldBlockPersistentAgentFallback({ code: "AI_DAILY_QUOTA_EXCEEDED", status: 429 })).toBe(true);
      expect(shouldBlockPersistentAgentFallback({ status: 429, message: "Too Many Requests" })).toBe(true);
      expect(shouldBlockPersistentAgentFallback({ status: 500, message: "Internal Server Error" })).toBe(true);
      expect(shouldBlockPersistentAgentFallback({ code: "SERVICE_UNAVAILABLE", status: 503, message: "Service Unavailable" }, false)).toBe(false);
      expect(shouldBlockPersistentAgentFallback({ code: "SERVICE_UNAVAILABLE", status: 503, message: "Service Unavailable" }, true)).toBe(true);
      expect(
        shouldBlockPersistentAgentFallback({ code: "SESSION_STUDENT_SCOPE_CONFLICT", status: 409 }),
      ).toBe(true);
      expect(shouldBlockPersistentAgentFallback({ status: 404, message: "Not Found" }, true)).toBe(true);
      expect(shouldBlockPersistentAgentFallback({ status: 404, message: "Not Found" }, false)).toBe(false);
    });

    it("InlineContextualAgentBar 绑定 cancelAgentRunApi、onSnapshot、跨轮重置与 HITL 自动续跑", () => {
      const src = readClient("features/agent/InlineContextualAgentBar.tsx");
      expect(src).toContain("cancelAgentRunApi");
      expect(src).toContain("activeRunIdRef");
      expect(src).toContain("onSnapshot:");
      expect(src).toContain('run.status === "failed" || run.status === "timed_out"');
      expect(src).toContain("setTraceSteps([])");
      expect(src).toContain("setResultCards([])");
      expect(src).toContain("setPendingActions([])");
      expect(src).toContain("outcome?.shouldResumeRun && outcome.run?.id");
      expect(src).toContain("resumeRunEventStream");
    });
  });

  describe("3. StudentTextbooksView 页边伴学浮层与 StudentTutorView 卸载中止清理契约", () => {
    it("InlineReadingCompanionOverlay 引入 AbortController 并在关闭、翻页、卸载时中止", () => {
      const src = readClient("features/student/StudentTextbooksView.tsx");
      const overlayStart = src.indexOf("export function InlineReadingCompanionOverlay");
      const overlayEnd = src.indexOf("</Popover>", overlayStart);
      expect(overlayStart).toBeGreaterThan(-1);
      expect(overlayEnd).toBeGreaterThan(overlayStart);
      const overlaySrc = src.slice(overlayStart, overlayEnd);
      expect(overlaySrc).toContain("new AbortController()");
      expect(overlaySrc).toContain("signal: controller.signal");
      expect(overlaySrc).toContain("abortActiveRequest()");
      expect(overlaySrc).toContain("[currentPage, abortActiveRequest]");
      expect(overlaySrc).toContain("abortRef.current?.abort()");
    });

    it("StudentTutorView 在组件卸载时中止 abortRef", () => {
      const src = readClient("features/student/StudentTutorView.tsx");
      expect(src).toMatch(/useEffect\(\(\)\s*=>\s*\{\s*return\s*\(\)\s*=>\s*\{\s*abortRef\.current\?\.abort\(\);/s);
    });
  });
});
