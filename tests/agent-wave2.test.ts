import { afterEach, describe, expect, it, vi } from "vitest";
import { normalizeResultMetrics } from "../src/client/components/agent/AgentResultCardView";
import {
  buildDynamicQuickPrompts,
  buildParentQuickPrompts,
  buildTeacherQuickPrompts,
} from "../src/client/lib/agent-prompts";
import { streamAgentRunEventsApi } from "../src/client/lib/api";
import type { AgentContextPayload } from "../src/shared/types";

describe("Wave 2: Dynamic Quick Prompts (Teacher & Parent)", () => {
  it("generates tab-aware teacher prompts with class name in zh-CN and en", () => {
    const prepCtx: AgentContextPayload = {
      role: "teacher",
      activeTab: "lesson-prep",
      classId: "cls_8a",
      className: "初二（1）班",
    };
    const prepZh = buildTeacherQuickPrompts(prepCtx, "zh-CN");
    expect(prepZh).toHaveLength(2);
    expect(prepZh[0]).toContain("初二（1）班");
    expect(prepZh[0]).toContain("教案");

    const prepEn = buildTeacherQuickPrompts(
      { ...prepCtx, className: "Grade 8 Class 1" },
      "en",
    );
    expect(prepEn).toHaveLength(2);
    expect(prepEn[0]).toContain("Grade 8 Class 1");

    const gradingCtx: AgentContextPayload = {
      role: "teacher",
      activeTab: "grading",
      classId: "cls_8a",
      className: "初二（1）班",
      entities: [{ type: "assignment", id: "asg_1", label: "一次函数周测" }],
    };
    const gradingZh = buildTeacherQuickPrompts(gradingCtx, "zh-CN");
    expect(gradingZh[0]).toContain("初二（1）班");
    expect(gradingZh[0]).toContain("提交");

    for (const tab of ["classes", "admin", "messages", "overview"]) {
      const prompts = buildTeacherQuickPrompts(
        { role: "teacher", activeTab: tab, classId: "cls_8a", className: "初二（1）班" },
        "zh-CN",
      );
      expect(prompts.length).toBeGreaterThanOrEqual(2);
    }
  });

  it("generates low-anxiety parent prompts from weak points, actionable assignments, and positive fallback", () => {
    const richCtx: AgentContextPayload = {
      role: "parent",
      activeTab: "overview",
      studentId: "stu_1",
      studentName: "林晓明",
      entities: [
        { type: "mistake", id: "m_1", label: "一元一次方程应用题", sublabel: "数学" },
        { type: "assignment", id: "asg_2", label: "英语阅读理解练习", sublabel: "pending" },
      ],
    };
    const richZh = buildParentQuickPrompts(richCtx, "zh-CN");
    expect(richZh).toHaveLength(2);
    expect(richZh[0]).toContain("一元一次方程应用题");
    expect(richZh[0]).toContain("林晓明");
    expect(richZh[1]).toContain("英语阅读理解练习");

    const richEn = buildParentQuickPrompts(
      { ...richCtx, studentName: "Xiaoming" },
      "en",
    );
    expect(richEn[0]).toContain("Xiaoming");
    expect(richEn[0]).toContain("10-minute");

    // Positive fallback when no weak points or pending assignments exist
    const calmCtx: AgentContextPayload = {
      role: "parent",
      activeTab: "overview",
      studentId: "stu_1",
      studentName: "林晓明",
      entities: [],
    };
    const calmZh = buildParentQuickPrompts(calmCtx, "zh-CN");
    expect(calmZh).toHaveLength(2);
    expect(calmZh[0]).toContain("林晓明");
  });

  it("dispatches dynamic quick prompts by role and preserves student fallback", () => {
    const studentFallback = ["学生提示 1", "学生提示 2"];
    const studentPrompts = buildDynamicQuickPrompts(
      "student",
      { role: "student", activeTab: "overview" },
      "zh-CN",
      studentFallback,
    );
    expect(studentPrompts).toEqual(studentFallback);
  });
});

describe("Wave 2: AgentResultCardView KPI Metric Normalization", () => {
  it("normalizes Go AgentResultMetric arrays with unit and tone", () => {
    const metrics = normalizeResultMetrics([
      { label: "完成率", value: 92, unit: "%", tone: "success" },
      { label: "待补交", value: 3, unit: "人", tone: "warning" },
      { label: "异常数", value: 1, tone: "danger" },
      { label: "备注", value: null, tone: "unknown" },
    ]);
    expect(metrics).toHaveLength(4);
    expect(metrics[0]).toMatchObject({ label: "完成率", valueText: "92%", tone: "success" });
    expect(metrics[1]).toMatchObject({ label: "待补交", valueText: "3人", tone: "warning" });
    expect(metrics[2]).toMatchObject({ label: "异常数", valueText: "1", tone: "danger" });
    expect(metrics[3]).toMatchObject({ label: "备注", valueText: "—", tone: "default" });
  });

  it("remains backwards-compatible with legacy key-value metric objects", () => {
    const metrics = normalizeResultMetrics({ total: 42, avgScore: 88.5 });
    expect(metrics).toHaveLength(2);
    expect(metrics[0]).toMatchObject({ label: "total", valueText: "42", tone: "default" });
    expect(metrics[1]).toMatchObject({ label: "avgScore", valueText: "88.5", tone: "default" });
  });
});

describe("Wave 2: SSE streamAgentRunEventsApi parsing (snapshot, delta, sync, done, error)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("parses snapshot, delta, sync, and done SSE events in order", async () => {
    const ssePayload = [
      `event: snapshot\ndata: ${JSON.stringify({ run: { id: "run_1", status: "running" }, steps: [], pendingActions: [] })}\n\n`,
      `event: delta\ndata: ${JSON.stringify({ runId: "run_1", delta: "你好", round: 1, seq: 1 })}\n\n`,
      `event: delta\ndata: ${JSON.stringify({ runId: "run_1", delta: "，世界", round: 1, seq: 2 })}\n\n`,
      `event: sync\ndata: ${JSON.stringify({ run: { id: "run_1", status: "completed" }, steps: [], pendingActions: [] })}\n\n`,
      `event: done\ndata: ${JSON.stringify({ status: "completed" })}\n\n`,
    ].join("");

    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(ssePayload));
        controller.close();
      },
    });

    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(stream, {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        }),
      ),
    );

    const snapshots: string[] = [];
    const deltas: string[] = [];
    const syncs: string[] = [];
    let doneStatus = "";

    await streamAgentRunEventsApi("run_1", 0, {
      onSnapshot: (d) => snapshots.push(d.run.id),
      onDelta: (ev) => deltas.push(ev.delta),
      onSync: (d) => syncs.push(d.run.status),
      onDone: (d) => {
        doneStatus = d.status;
      },
    });

    expect(snapshots).toEqual(["run_1"]);
    expect(deltas.join("")).toBe("你好，世界");
    expect(syncs).toEqual(["completed"]);
    expect(doneStatus).toBe("completed");
  });

  it("handles both unified nested {error:{code,message}} and legacy flat {error:'...'} SSE error events", async () => {
    const encoder = new TextEncoder();

    const makeStream = (payload: string) =>
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode(payload));
          controller.close();
        },
      });

    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValueOnce(
        new Response(
          makeStream(
            `event: error\ndata: ${JSON.stringify({ error: { code: "STREAM_ERR", message: "流式连接超时" } })}\n\n`,
          ),
          { status: 200, headers: { "Content-Type": "text/event-stream" } },
        ),
      ),
    );
    await expect(streamAgentRunEventsApi("run_2", 0)).rejects.toThrow("流式连接超时");

    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValueOnce(
        new Response(
          makeStream(`event: error\ndata: ${JSON.stringify({ error: "legacy error text" })}\n\n`),
          { status: 200, headers: { "Content-Type": "text/event-stream" } },
        ),
      ),
    );
    await expect(streamAgentRunEventsApi("run_3", 0)).rejects.toThrow("legacy error text");
  });
});
