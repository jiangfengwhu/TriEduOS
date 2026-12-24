import type { Context, Hono } from "hono";
import type {
  AgentPendingActionStatus,
  CancelAgentActionRequest,
  ConfirmAgentActionRequest,
  CreateAgentRunRequest,
  CreateAgentSessionRequest,
} from "../../shared/types";
import { createAIRegistry, isValidProviderId, type AIProviderRegistry } from "../ai/registry";
import { requireAuthUser } from "../auth/middleware";
import type { Env } from "../env";
import { AgentRuntimeError, AgentRuntimeService } from "./runtime";
import type { AgentToolRegistry } from "./tools/registry";

export interface AgentRoutesOptions {
  aiRegistryFactory?: (env: Env) => AIProviderRegistry;
  toolRegistry?: AgentToolRegistry;
}

function scheduleBackgroundTask(
  c: Context<{ Bindings: Env }>,
  task: Promise<unknown>,
): void {
  const safeTask = task.catch((err) => {
    console.error("[AgentRuntime] Background waitUntil task error:", err);
  });
  try {
    c.executionCtx.waitUntil(safeTask);
  } catch {
    // Direct test invocation without an ExecutionContext: promise still runs in-process
  }
}

async function parseOptionalJson<T>(c: Context<{ Bindings: Env }>): Promise<T> {
  try {
    const text = await c.req.text();
    if (!text.trim()) return {} as T;
    return JSON.parse(text) as T;
  } catch {
    throw new AgentRuntimeError(400, "INVALID_JSON", "请求体必须为有效的 JSON。");
  }
}

function formatSSE(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

function isTerminalOrPausedStatus(status: string): boolean {
  return (
    status === "completed" ||
    status === "failed" ||
    status === "cancelled" ||
    status === "timed_out" ||
    status === "awaiting_confirmation"
  );
}

export function registerAgentRoutes(
  app: Hono<{ Bindings: Env }>,
  options: AgentRoutesOptions = {},
): void {
  const getRuntime = (c: Context<{ Bindings: Env }>) => {
    const aiRegistry = options.aiRegistryFactory
      ? options.aiRegistryFactory(c.env)
      : createAIRegistry(c.env);
    return new AgentRuntimeService({
      db: c.env.DB,
      bucket: c.env.STORAGE,
      aiRegistry,
      toolRegistry: options.toolRegistry,
    });
  };

  // -------------------- Sessions --------------------

  app.post("/api/agent/sessions", async (c) => {
    const auth = await requireAuthUser(c);
    if ("response" in auth) return auth.response;

    const body = await parseOptionalJson<CreateAgentSessionRequest>(c);
    const runtime = getRuntime(c);
    const session = await runtime.createSession(auth.user, body);
    return c.json({ session }, 201);
  });

  app.get("/api/agent/sessions", async (c) => {
    const auth = await requireAuthUser(c);
    if ("response" in auth) return auth.response;

    const studentId = c.req.query("studentId") || undefined;
    const limitParam = c.req.query("limit");
    const limit = limitParam ? Number(limitParam) : undefined;

    const runtime = getRuntime(c);
    const sessions = await runtime.listSessions(auth.user, { studentId, limit });
    return c.json({ sessions });
  });

  app.get("/api/agent/sessions/:sessionId", async (c) => {
    const auth = await requireAuthUser(c);
    if ("response" in auth) return auth.response;

    const runtime = getRuntime(c);
    const detail = await runtime.getSessionDetail(auth.user, c.req.param("sessionId"));
    return c.json(detail);
  });

  app.delete("/api/agent/sessions/:sessionId", async (c) => {
    const auth = await requireAuthUser(c);
    if ("response" in auth) return auth.response;

    const runtime = getRuntime(c);
    const session = await runtime.archiveSession(auth.user, c.req.param("sessionId"));
    return c.json({ session, archived: true });
  });

  // -------------------- Runs --------------------

  const handleCreateRun = async (
    c: Context<{ Bindings: Env }>,
    sessionIdFromPath?: string,
  ) => {
    const auth = await requireAuthUser(c);
    if ("response" in auth) return auth.response;

    const body = await parseOptionalJson<CreateAgentRunRequest>(c);
    if (body.provider && !isValidProviderId(body.provider)) {
      throw new AgentRuntimeError(
        400,
        "INVALID_PROVIDER",
        `不支持的 AI 模型提供商：${body.provider}`,
      );
    }

    const runtime = getRuntime(c);
    const created = await runtime.createRun(auth.user, {
      ...body,
      sessionId: sessionIdFromPath ?? body.sessionId,
    });

    scheduleBackgroundTask(
      c,
      runtime.executeRun(created.run.id, auth.user, {
        provider: body.provider,
        model: body.model,
        apiKey: body.apiKey,
        baseUrl: body.baseUrl,
        allowFallback: body.allowFallback ?? true,
        maxSteps: body.maxSteps,
      }),
    );

    return c.json(
      {
        session: created.session,
        run: created.run,
        lastSeq: created.lastSeq,
      },
      202,
    );
  };

  app.post("/api/agent/runs", async (c) => handleCreateRun(c));
  app.post("/api/agent/sessions/:sessionId/runs", async (c) =>
    handleCreateRun(c, c.req.param("sessionId")),
  );

  app.get("/api/agent/runs/:runId", async (c) => {
    const auth = await requireAuthUser(c);
    if ("response" in auth) return auth.response;

    const afterSeq = Number(c.req.query("afterSeq") ?? 0);
    const runtime = getRuntime(c);
    const detail = await runtime.getRunDetail(
      auth.user,
      c.req.param("runId"),
      Number.isFinite(afterSeq) ? afterSeq : 0,
    );
    return c.json(detail);
  });

  app.get("/api/agent/runs/:runId/events", async (c) => {
    const auth = await requireAuthUser(c);
    if ("response" in auth) return auth.response;

    const runId = c.req.param("runId");
    const afterSeqRaw = Number(c.req.query("afterSeq") ?? 0);
    const initialAfterSeq = Number.isFinite(afterSeqRaw) && afterSeqRaw >= 0 ? Math.floor(afterSeqRaw) : 0;
    const runtime = getRuntime(c);

    // Always validate ownership & get initial snapshot before opening stream
    const initial = await runtime.getRunDetail(auth.user, runId, initialAfterSeq);
    const accept = c.req.header("accept") ?? "";

    if (!accept.includes("text/event-stream")) {
      return c.json(initial);
    }

    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        let closed = false;
        const send = (event: string, data: unknown) => {
          if (closed) return;
          try {
            controller.enqueue(encoder.encode(formatSSE(event, data)));
          } catch {
            closed = true;
          }
        };

        try {
          let cursor = initialAfterSeq;
          for (const step of initial.steps) {
            send("step", step);
            cursor = Math.max(cursor, step.seq);
          }

          let latest = initial;
          // Brief bounded poll loop for active runs so SSE clients receive live updates without hanging forever
          for (let attempt = 0; attempt < 10 && !closed && !isTerminalOrPausedStatus(latest.run.status); attempt += 1) {
            await new Promise((resolve) => setTimeout(resolve, 250));
            if (closed) break;
            latest = await runtime.getRunDetail(auth.user, runId, cursor);
            for (const step of latest.steps) {
              send("step", step);
              cursor = Math.max(cursor, step.seq);
            }
          }

          send("sync", {
            run: latest.run,
            pendingActions: latest.pendingActions,
            lastSeq: Math.max(cursor, latest.lastSeq),
          });
          send("done", {
            runId: latest.run.id,
            status: latest.run.status,
            lastSeq: Math.max(cursor, latest.lastSeq),
          });
        } catch (err) {
          const message = err instanceof Error ? err.message : "Stream error";
          send("error", { error: { code: "STREAM_ERROR", message } });
        } finally {
          if (!closed) {
            closed = true;
            try {
              controller.close();
            } catch {
              // Already closed by client abort
            }
          }
        }
      },
    });

    return new Response(stream, {
      status: 200,
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
      },
    });
  });

  app.post("/api/agent/runs/:runId/cancel", async (c) => {
    const auth = await requireAuthUser(c);
    if ("response" in auth) return auth.response;

    const runtime = getRuntime(c);
    const run = await runtime.cancelRun(auth.user, c.req.param("runId"));
    return c.json({ run });
  });

  // -------------------- HITL Pending Actions --------------------

  app.get("/api/agent/actions", async (c) => {
    const auth = await requireAuthUser(c);
    if ("response" in auth) return auth.response;

    const statusParam = c.req.query("status") as AgentPendingActionStatus | "all" | undefined;
    const runId = c.req.query("runId") || undefined;
    const limitParam = c.req.query("limit");
    const limit = limitParam ? Number(limitParam) : undefined;

    const runtime = getRuntime(c);
    const actions = await runtime.listPendingActions(auth.user, {
      status: statusParam ?? "pending",
      runId,
      limit,
    });
    return c.json({ actions });
  });

  app.get("/api/agent/actions/:actionId", async (c) => {
    const auth = await requireAuthUser(c);
    if ("response" in auth) return auth.response;

    const runtime = getRuntime(c);
    const action = await runtime.getPendingAction(auth.user, c.req.param("actionId"));
    return c.json({ action });
  });

  app.post("/api/agent/actions/:actionId/confirm", async (c) => {
    const auth = await requireAuthUser(c);
    if ("response" in auth) return auth.response;

    const body = await parseOptionalJson<ConfirmAgentActionRequest>(c);
    const runtime = getRuntime(c);
    const outcome = await runtime.confirmAction(auth.user, c.req.param("actionId"), body);

    if (outcome.shouldResumeRun) {
      scheduleBackgroundTask(
        c,
        runtime.executeRun(outcome.run.id, auth.user, {
          allowFallback: true,
        }),
      );
    }

    return c.json({
      idempotentReplay: outcome.idempotentReplay,
      action: outcome.action,
      result: outcome.result,
      run: outcome.run,
    });
  });

  app.post("/api/agent/actions/:actionId/cancel", async (c) => {
    const auth = await requireAuthUser(c);
    if ("response" in auth) return auth.response;

    const body = await parseOptionalJson<CancelAgentActionRequest>(c);
    const runtime = getRuntime(c);
    const outcome = await runtime.cancelAction(auth.user, c.req.param("actionId"), body);

    return c.json({
      idempotentReplay: outcome.idempotentReplay,
      action: outcome.action,
      run: outcome.run,
    });
  });

  // -------------------- Audit Logs --------------------

  app.get("/api/agent/audit-logs", async (c) => {
    const auth = await requireAuthUser(c);
    if ("response" in auth) return auth.response;

    const runId = c.req.query("runId") || undefined;
    const pendingActionId = c.req.query("pendingActionId") || undefined;
    const limitParam = c.req.query("limit");
    const limit = limitParam ? Number(limitParam) : undefined;

    const runtime = getRuntime(c);
    const logs = await runtime.listAuditLogs(auth.user, {
      runId,
      pendingActionId,
      limit,
    });
    return c.json({ logs });
  });
}
