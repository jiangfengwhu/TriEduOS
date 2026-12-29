import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  fetchAgentRunDetailApi,
  fetchAgentSessionDetailApi,
} from "../src/client/lib/api";
import {
  isAbortLikeError,
  isAgentSessionBusyError,
  isSessionStudentScopeConflictError,
  mergeResumedRunDetailIntoTurns,
  shouldBlockPersistentAgentFallback,
  type ChatTurn,
} from "../src/client/features/agent/GlobalPersonalAssistant";
import type { AgentRunDetailResponse } from "../src/shared/types";

const ROOT = resolve(process.cwd());

function readAssistantSource(): string {
  return readFileSync(
    resolve(ROOT, "src/client/features/agent/GlobalPersonalAssistant.tsx"),
    "utf8",
  );
}

describe("全局 AI 助手：会话级锁 409 处理与前端代际隔离防串扰", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  describe("1. 409 AGENT_SESSION_BUSY 与作用域冲突区分及 AbortError 判定", () => {
    it("isAgentSessionBusyError 与 isSessionStudentScopeConflictError 正确区分 409 忙碌与跨子女冲突", () => {
      const busyErr = {
        code: "AGENT_SESSION_BUSY",
        status: 409,
        message: "当前会话已有正在执行或待确认的任务，请等待完成后再发送新消息。",
      };
      expect(isAgentSessionBusyError(busyErr)).toBe(true);
      expect(isAgentSessionBusyError({ code: "agent_session_busy", message: "busy" })).toBe(true);
      expect(isSessionStudentScopeConflictError(busyErr)).toBe(false);
      expect(shouldBlockPersistentAgentFallback(busyErr)).toBe(true);

      const scopeConflictErr = {
        code: "SESSION_STUDENT_SCOPE_CONFLICT",
        status: 409,
        message: "跨子女冲突",
      };
      expect(isAgentSessionBusyError(scopeConflictErr)).toBe(false);
      expect(isSessionStudentScopeConflictError(scopeConflictErr)).toBe(true);
      expect(shouldBlockPersistentAgentFallback(scopeConflictErr)).toBe(true);

      // 无 code 的 409 保持既有作用域冲突兼容行为
      expect(isSessionStudentScopeConflictError({ status: 409, message: "conflict" })).toBe(true);
    });

    it("isAbortLikeError 识别 Error / DOMException / 类 AbortError 对象并放行普通错误", () => {
      const err = new Error("Aborted");
      err.name = "AbortError";
      expect(isAbortLikeError(err)).toBe(true);
      expect(isAbortLikeError({ name: "AbortError" })).toBe(true);
      expect(isAbortLikeError(new Error("Network error"))).toBe(false);
      expect(isAbortLikeError(null)).toBe(false);
    });
  });

  describe("2. 抽屉重开恢复流：mergeResumedRunDetailIntoTurns 严格限定 assistant 角色", () => {
    it("用户与助手共享同一 runId 时，仅更新 assistant 气泡，用户提问与附件不被覆写", () => {
      const sharedRunId = "agrun_shared_42";
      const initialTurns: ChatTurn[] = [
        {
          id: `u-${sharedRunId}`,
          role: "user",
          content: "帮我统计三年级二班本周待审批请假单",
          attachments: [
            {
              name: "请假条.png",
              mimeType: "image/png",
              dataUrl: "data:image/png;base64,AAAA",
            },
          ],
          runId: sharedRunId,
          createdAt: "2026-05-01T08:00:00Z",
        },
        {
          id: `a-${sharedRunId}`,
          role: "assistant",
          content: "正在查询...",
          runId: sharedRunId,
          executionSteps: [
            {
              id: "step_1",
              runId: sharedRunId,
              seq: 1,
              stepType: "tool_call",
              title: "查询请假单",
              payload: {},
              createdAt: "2026-05-01T08:00:01Z",
            },
          ],
        },
      ];

      const detail: AgentRunDetailResponse = {
        run: {
          id: sharedRunId,
          sessionId: "agsess_1",
          schoolId: "sch_1",
          userId: "usr_1",
          role: "teacher",
          studentId: null,
          status: "completed",
          provider: null,
          model: null,
          locale: "zh-CN",
          inputMessage: "帮我统计三年级二班本周待审批请假单",
          finalOutput: "共查到 2 条待审批请假申请，已在下方卡片展示。",
          resultCards: [
            {
              cardId: "card_leave_list",
              title: "待审批请假清单",
              summary: "共 2 条待处理",
            },
          ],
          citations: [
            {
              citationId: "cit_1",
              entityType: "leave_request",
              entityId: "lv_1",
              label: "李华病假申请",
            },
          ],
          errorCode: null,
          errorMessage: null,
          lastSeq: 2,
          heartbeatAt: "2026-05-01T08:00:05Z",
          timeoutAt: "2026-05-01T08:05:00Z",
          startedAt: "2026-05-01T08:00:00Z",
          completedAt: "2026-05-01T08:00:05Z",
          createdAt: "2026-05-01T08:00:00Z",
          updatedAt: "2026-05-01T08:00:05Z",
        },
        steps: [
          {
            id: "step_1",
            runId: sharedRunId,
            seq: 1,
            stepType: "tool_call",
            title: "查询请假单",
            payload: {},
            createdAt: "2026-05-01T08:00:01Z",
          },
          {
            id: "step_2",
            runId: sharedRunId,
            seq: 2,
            stepType: "result_card",
            title: "待审批请假清单",
            payload: {},
            createdAt: "2026-05-01T08:00:04Z",
          },
        ],
        pendingActions: [],
        lastSeq: 2,
      };

      // 即使 targetAssistantId 为 null 仅按 runId 匹配，也不得修改 user 气泡
      const merged = mergeResumedRunDetailIntoTurns(initialTurns, detail, sharedRunId, null);
      expect(merged).toHaveLength(2);

      // 用户气泡内容、附件、卡片、引用、步骤均保持原样
      expect(merged[0]).toBe(initialTurns[0]);
      expect(merged[0].role).toBe("user");
      expect(merged[0].content).toBe("帮我统计三年级二班本周待审批请假单");
      expect(merged[0].attachments).toHaveLength(1);
      expect(merged[0].resultCards).toBeUndefined();
      expect(merged[0].citations).toBeUndefined();

      // 助手气泡正确合并 finalOutput、resultCards、citations 与去重后的 executionSteps
      expect(merged[1].role).toBe("assistant");
      expect(merged[1].content).toBe("共查到 2 条待审批请假申请，已在下方卡片展示。");
      expect(merged[1].resultCards).toHaveLength(1);
      expect(merged[1].resultCards?.[0].cardId).toBe("card_leave_list");
      expect(merged[1].citations).toHaveLength(1);
      expect(merged[1].executionSteps?.map((s) => s.id)).toEqual(["step_1", "step_2"]);
    });
  });

  describe("3. API 取消信号透传与前端代际隔离实现契约", () => {
    it("fetchAgentSessionDetailApi 与 fetchAgentRunDetailApi 正确透传 AbortSignal（在途可中止）", async () => {
      const capturedSignals: Array<AbortSignal | null | undefined> = [];
      const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
        capturedSignals.push(init?.signal);
        return new Promise<Response>((_resolve, reject) => {
          const sig = init?.signal;
          if (sig?.aborted) {
            const err = new Error("Aborted");
            err.name = "AbortError";
            reject(err);
            return;
          }
          sig?.addEventListener("abort", () => {
            const err = new Error("Aborted");
            err.name = "AbortError";
            reject(err);
          });
        });
      });
      globalThis.fetch = fetchMock as unknown as typeof fetch;

      const c1 = new AbortController();
      const p1 = fetchAgentSessionDetailApi("agsess_1", c1.signal);
      expect(capturedSignals[0]).toBeDefined();
      expect(capturedSignals[0]?.aborted).toBe(false);
      c1.abort();
      expect(capturedSignals[0]?.aborted).toBe(true);
      await expect(p1).rejects.toMatchObject({ name: "AbortError" });

      const c2 = new AbortController();
      const p2 = fetchAgentRunDetailApi("agrun_9", 3, c2.signal);
      expect(capturedSignals[1]).toBeDefined();
      expect(capturedSignals[1]?.aborted).toBe(false);
      c2.abort();
      expect(capturedSignals[1]?.aborted).toBe(true);
      await expect(p2).rejects.toMatchObject({ name: "AbortError" });
    });

    it("GlobalPersonalAssistant 具备 loadSessionById 取消/序号校验、卡片动作代际隔离与抽屉重开角色过滤", () => {
      const src = readAssistantSource();
      // loadSessionById 序号与独立 AbortController
      expect(src).toContain("sessionLoadSeqRef");
      expect(src).toContain("sessionLoadAbortRef");
      expect(src).toContain("fetchAgentSessionDetailApi(targetSessionId, loadController.signal)");
      expect(src).toContain("isAbortLikeError(err)");

      // handleCardActionDispatch 会话代际与 409 AGENT_SESSION_BUSY 处理
      expect(src).toContain("sessionGenerationRef");
      expect(src).toContain("const dispatchGeneration = sessionGenerationRef.current;");
      expect(src).toContain("isDispatchStillCurrent(activeSessionId)");
      expect(src).toContain("isAgentSessionBusyError(extracted)");

      // 抽屉重开恢复流传递 AbortSignal、校验会话代际并通过 mergeResumedRunDetailIntoTurns 过滤 assistant
      expect(src).toContain("drawerResumeAbortRef");
      expect(src).toContain(
        "fetchAgentRunDetailApi(pausedRunId, activeLastSeqRef.current, resumeController.signal)",
      );
      expect(src).toContain(
        "mergeResumedRunDetailIntoTurns(prev, detail, pausedRunId, targetAssistantId)",
      );
    });
  });
});
