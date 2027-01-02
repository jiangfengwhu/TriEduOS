import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  fetchTutorReviewAgentSessionDetail,
  normalizeGuardrailEvent,
  pushTutorReviewMistakeReinforcement,
  type AIGuardrailEventItem,
} from "@/lib/tutor-review-api";
import {
  respondTimetableHandover,
  submitTimetableHandoverFeedback,
  swapTimetableDateOverrides,
} from "@/lib/api";

const ROOT = resolve(process.cwd());
const readClient = (relPath: string) => readFileSync(resolve(ROOT, "src/client", relPath), "utf8");

describe("双会话护栏溯源、教学干预回流、代课双向闭环与双师原子互换", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("保留 agentSessionId 并支持通过通用 AI 会话只读回溯接口加载对话详情", async () => {
    const normalized = normalizeGuardrailEvent({
      id: "evt_agent_1",
      schoolId: "sch_1",
      studentUserId: "stu_1",
      sessionId: null,
      agentSessionId: "ags_99",
      category: "self_harm_crisis",
      ruleHit: "self_harm_crisis_input",
      action: "block_with_care",
      redactedSummary: "[已脱敏] 触发情绪危机预警",
      status: "open",
      createdAt: "2026-12-30T08:00:00Z",
    } as AIGuardrailEventItem);

    expect(normalized.sessionId).toBeNull();
    expect(normalized.agentSessionId).toBe("ags_99");

    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          source: "agent",
          session: {
            id: "ags_99",
            studentUserId: "stu_1",
            title: "通用 AI 助手对话",
            subject: "综合",
            messageCount: 2,
            createdAt: "2026-12-30T08:00:00Z",
            updatedAt: "2026-12-30T08:01:00Z",
          },
          messages: [
            {
              id: "m1",
              sessionId: "ags_99",
              role: "user",
              content: "[已脱敏] 触发危机预警",
              hintLevel: 0,
              createdAt: "2026-12-30T08:00:00Z",
            },
          ],
          hintsUsed: 0,
          maxHintLevel: 0,
          guardrailEvents: [normalized],
          readOnly: true,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const detail = await fetchTutorReviewAgentSessionDetail("stu_1", "ags_99");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain(
      "/api/tutor/review/students/stu_1/agent-sessions/ags_99",
    );
    expect(detail.source).toBe("agent");
    expect(detail.readOnly).toBe(true);
    expect(detail.guardrailEvents[0]?.agentSessionId).toBe("ags_99");
  });

  it("支持从审计台推送错题巩固任务到学生 FSRS 错题队列", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          mistakeId: "mis_1",
          studentId: "stu_1",
          subject: "数学",
          knowledgePoint: "一元二次方程求根公式",
          questionSummary: "完成 2 道判别式分类讨论巩固题",
          notified: true,
        }),
        { status: 201, headers: { "Content-Type": "application/json" } },
      ),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const res = await pushTutorReviewMistakeReinforcement("stu_1", {
      subject: "数学",
      knowledgePoint: "一元二次方程求根公式",
      questionSummary: "完成 2 道判别式分类讨论巩固题",
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain(
      "/api/tutor/review/students/stu_1/mistake-reinforcement",
    );
    expect(res.notified).toBe(true);
    expect(res.mistakeId).toBe("mis_1");
  });

  it("支持代课接单响应、课后交接回执提交与双师原子互换 API 调用", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            override: { id: "ov_1", handoverStatus: "accepted" },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            override: {
              id: "ov_1",
              postClassProgress: "完成例1-例3",
              postClassHomework: "P42 1-5题",
              feedbackSubmittedAt: "2026-12-30T11:50:00Z",
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            swapped: true,
            overrides: [{ id: "ov_a" }, { id: "ov_b" }],
          }),
          { status: 201, headers: { "Content-Type": "application/json" } },
        ),
      );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const r1 = await respondTimetableHandover("ov_1", { status: "accepted" });
    expect(r1.override.handoverStatus).toBe("accepted");
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain(
      "/api/timetable/overrides/ov_1/handover-response",
    );

    const r2 = await submitTimetableHandoverFeedback("ov_1", {
      postClassProgress: "完成例1-例3",
      postClassHomework: "P42 1-5题",
    });
    expect(r2.override.postClassProgress).toBe("完成例1-例3");
    expect(String(fetchMock.mock.calls[1]?.[0])).toContain(
      "/api/timetable/overrides/ov_1/handover-feedback",
    );

    const r3 = await swapTimetableDateOverrides({
      slotA: { classId: "cls_1", baseSlotId: "s_1", overrideDate: "2026-12-30" },
      slotB: { classId: "cls_1", baseSlotId: "s_2", overrideDate: "2026-12-30" },
      reason: "教研互换",
    });
    expect(r3.swapped).toBe(true);
    expect(r3.overrides).toHaveLength(2);
    expect(String(fetchMock.mock.calls[2]?.[0])).toContain("/api/timetable/overrides/swap");
  });

  it("前端审计工作台、代课交接包与课表视图具备完整 UI 契约与宽幅弹窗规范", () => {
    const reviewSrc = readClient("features/tutor-review/TutorReviewGuardrailWorkspace.tsx");
    expect(reviewSrc).toContain("通用 AI 助手");
    expect(reviewSrc).toContain("伴学会话");
    expect(reviewSrc).toContain("fetchTutorReviewAgentSessionDetail");
    expect(reviewSrc).toContain("转补救教案");
    expect(reviewSrc).toContain("推送错题巩固");
    expect(reviewSrc).toContain("私信家校跟进");
    expect(reviewSrc).toContain('data-testid="tutor-review-reinforce-dialog"');
    expect(reviewSrc).toContain('data-testid="tutor-review-message-dialog"');

    const handoverSrc = readClient("features/teacher/SubstituteHandoverPackSheet.tsx");
    expect(handoverSrc).toContain("确认接单");
    expect(handoverSrc).toContain("无法代课");
    expect(handoverSrc).toContain("课后交接回执");
    expect(handoverSrc).toContain('data-testid="handover-decline-dialog"');
    expect(handoverSrc).toContain('data-testid="handover-feedback-card"');

    const timetableSrc = readClient("features/teacher/TeacherAttendanceTimetableView.tsx");
    expect(timetableSrc).toContain("双师互换调课");
    expect(timetableSrc).toContain("双师原子互换调课");
    expect(timetableSrc).toContain('data-testid="timetable-date-swap-dialog"');
    expect(timetableSrc).toContain('data-testid="timetable-date-swap-preview"');
  });
});
