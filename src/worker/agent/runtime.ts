import type {
  AgentAuditDecision,
  AgentAuditLogItem,
  AgentAuditOutcomeStatus,
  AgentEditableField,
  AgentPendingActionItem,
  AgentPendingActionStatus,
  AgentRunItem,
  AgentRunStatus,
  AgentRunStepItem,
  AgentRunStepType,
  AgentSessionItem,
  AgentSessionStatus,
  AIMessage,
  AIProviderId,
  AIToolDefinition,
  AuthUser,
  CancelAgentActionRequest,
  ConfirmAgentActionRequest,
  CreateAgentRunRequest,
  CreateAgentSessionRequest,
  Locale,
  UserRole,
} from "../../shared/types";
import type { AIProviderRegistry } from "../ai/registry";
import { sanitizeSecret } from "../ai/types";
import { AuthServiceError } from "../auth/service";
import { WorkbenchError } from "../services/common";
import { NotificationService } from "../services/notification-service";
import {
  evaluateHitlPolicy,
  validateAndMergeEditedParams,
} from "./hitl-policy";
import { AgentGuardError, assertToolRole } from "./tools/guards";
import {
  AgentToolRegistry,
  createAgentToolServices,
  createDefaultAgentToolRegistry,
} from "./tools/registry";
import { validateJsonSchema } from "./tools/schema";
import type {
  AgentResultCard,
  AgentToolExecutionContext,
  AgentToolRiskLevel,
  AgentToolServices,
} from "./tools/types";
import { createAuditId, DEFAULT_MAX_LIST_ITEMS } from "./tools/utils";

export const DEFAULT_RUN_TIMEOUT_SECONDS = 180;
export const HEARTBEAT_STALE_THRESHOLD_MS = 90_000;

export class AgentRuntimeError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: Record<string, unknown>;

  constructor(
    status: number,
    code: string,
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "AgentRuntimeError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

interface AgentSessionRow {
  id: string;
  school_id: string;
  user_id: string;
  role: UserRole;
  student_id: string | null;
  title: string;
  status: AgentSessionStatus;
  last_run_id: string | null;
  created_at: string;
  updated_at: string;
}

interface AgentRunRow {
  id: string;
  session_id: string;
  school_id: string;
  user_id: string;
  role: UserRole;
  student_id: string | null;
  status: AgentRunStatus;
  provider: string | null;
  model: string | null;
  locale: string;
  input_message: string;
  messages_json: string;
  final_output: string;
  result_cards_json: string;
  error_code: string | null;
  error_message: string | null;
  last_seq: number;
  heartbeat_at: string;
  timeout_at: string;
  started_at: string | null;
  completed_at: string | null;
  created_at: string;
  updated_at: string;
}

interface AgentRunStepRow {
  id: string;
  run_id: string;
  seq: number;
  step_type: AgentRunStepType;
  title: string;
  payload_json: string;
  created_at: string;
}

interface AgentPendingActionRow {
  id: string;
  run_id: string;
  session_id: string;
  step_seq: number;
  school_id: string;
  actor_user_id: string;
  actor_role: UserRole;
  tool_name: string;
  tool_call_id: string;
  risk_level: AgentToolRiskLevel;
  title: string;
  summary: string;
  impact_summary: string;
  params_snapshot_json: string;
  editable_fields_json: string;
  edited_params_json: string | null;
  idempotency_key: string;
  status: AgentPendingActionStatus;
  expires_at: string;
  decided_by: string | null;
  decided_at: string | null;
  confirmed_at: string | null;
  executed_at: string | null;
  result_json: string | null;
  error_message: string | null;
  created_at: string;
  updated_at: string;
}

interface AgentAuditLogRow {
  id: string;
  school_id: string;
  actor_user_id: string;
  actor_role: UserRole;
  session_id: string | null;
  run_id: string | null;
  pending_action_id: string | null;
  tool_name: string;
  risk_level: AgentToolRiskLevel;
  decision: AgentAuditDecision;
  params_before_json: string;
  params_after_json: string | null;
  outcome_status: AgentAuditOutcomeStatus;
  error_code: string | null;
  error_message: string | null;
  idempotency_key: string | null;
  created_at: string;
}

export interface AgentRunExecutionOptions {
  provider?: AIProviderId;
  model?: string;
  apiKey?: string;
  baseUrl?: string;
  allowFallback?: boolean;
  maxSteps?: number;
}

export interface ConfirmActionOutcome {
  idempotentReplay: boolean;
  action: AgentPendingActionItem;
  result: Record<string, unknown> | null;
  run: AgentRunItem;
  shouldResumeRun: boolean;
}

export interface CancelActionOutcome {
  idempotentReplay: boolean;
  action: AgentPendingActionItem;
  run: AgentRunItem;
}

function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function mapSessionRow(row: AgentSessionRow): AgentSessionItem {
  return {
    id: row.id,
    schoolId: row.school_id,
    userId: row.user_id,
    role: row.role,
    studentId: row.student_id,
    title: row.title,
    status: row.status,
    lastRunId: row.last_run_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapRunRow(row: AgentRunRow): AgentRunItem {
  return {
    id: row.id,
    sessionId: row.session_id,
    schoolId: row.school_id,
    userId: row.user_id,
    role: row.role,
    studentId: row.student_id,
    status: row.status,
    provider: row.provider,
    model: row.model,
    locale: row.locale === "en" ? "en" : "zh-CN",
    inputMessage: row.input_message,
    finalOutput: row.final_output,
    resultCards: safeJsonParse<Record<string, unknown>[]>(row.result_cards_json, []),
    errorCode: row.error_code,
    errorMessage: row.error_message,
    lastSeq: Number(row.last_seq ?? 0),
    heartbeatAt: row.heartbeat_at,
    timeoutAt: row.timeout_at,
    startedAt: row.started_at,
    completedAt: row.completed_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapStepRow(row: AgentRunStepRow): AgentRunStepItem {
  return {
    id: row.id,
    runId: row.run_id,
    seq: Number(row.seq),
    stepType: row.step_type,
    title: row.title,
    payload: safeJsonParse<Record<string, unknown>>(row.payload_json, {}),
    createdAt: row.created_at,
  };
}

function mapPendingActionRow(row: AgentPendingActionRow): AgentPendingActionItem {
  return {
    id: row.id,
    runId: row.run_id,
    sessionId: row.session_id,
    stepSeq: Number(row.step_seq ?? 0),
    schoolId: row.school_id,
    actorUserId: row.actor_user_id,
    actorRole: row.actor_role,
    toolName: row.tool_name,
    toolCallId: row.tool_call_id,
    riskLevel: row.risk_level,
    title: row.title,
    summary: row.summary,
    impactSummary: row.impact_summary,
    paramsSnapshot: safeJsonParse<Record<string, unknown>>(row.params_snapshot_json, {}),
    editableFields: safeJsonParse<AgentEditableField[]>(row.editable_fields_json, []),
    editedParams: row.edited_params_json
      ? safeJsonParse<Record<string, unknown>>(row.edited_params_json, {})
      : null,
    idempotencyKey: row.idempotency_key,
    status: row.status,
    expiresAt: row.expires_at,
    decidedBy: row.decided_by,
    decidedAt: row.decided_at,
    confirmedAt: row.confirmed_at,
    executedAt: row.executed_at,
    result: row.result_json ? safeJsonParse<Record<string, unknown>>(row.result_json, {}) : null,
    errorMessage: row.error_message,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapAuditLogRow(row: AgentAuditLogRow): AgentAuditLogItem {
  return {
    id: row.id,
    schoolId: row.school_id,
    actorUserId: row.actor_user_id,
    actorRole: row.actor_role,
    sessionId: row.session_id,
    runId: row.run_id,
    pendingActionId: row.pending_action_id,
    toolName: row.tool_name,
    riskLevel: row.risk_level,
    decision: row.decision,
    paramsBefore: safeJsonParse<Record<string, unknown>>(row.params_before_json, {}),
    paramsAfter: row.params_after_json
      ? safeJsonParse<Record<string, unknown>>(row.params_after_json, {})
      : null,
    outcomeStatus: row.outcome_status,
    errorCode: row.error_code,
    errorMessage: row.error_message,
    idempotencyKey: row.idempotency_key,
    createdAt: row.created_at,
  };
}

function extractGuardError(err: unknown): { status: number; code: string; message: string } {
  if (err instanceof AgentGuardError) {
    return { status: err.status, code: err.code, message: err.message };
  }
  if (err instanceof WorkbenchError) {
    return { status: err.status, code: err.code, message: err.message };
  }
  if (err instanceof AuthServiceError) {
    return { status: err.status, code: err.code, message: err.message };
  }
  if (err instanceof Error) {
    return { status: 403, code: "FORBIDDEN", message: err.message };
  }
  return { status: 403, code: "FORBIDDEN", message: "Permission validation failed" };
}

export class AgentRuntimeService {
  private readonly db?: D1Database;
  private readonly bucket?: R2Bucket;
  private readonly aiRegistry: AIProviderRegistry;
  private readonly toolRegistry: AgentToolRegistry;
  private readonly services: AgentToolServices;
  private readonly notificationService: NotificationService;

  constructor(options: {
    db?: D1Database;
    bucket?: R2Bucket;
    aiRegistry: AIProviderRegistry;
    toolRegistry?: AgentToolRegistry;
  }) {
    this.db = options.db;
    this.bucket = options.bucket;
    this.aiRegistry = options.aiRegistry;
    this.toolRegistry = options.toolRegistry ?? createDefaultAgentToolRegistry();
    this.services = createAgentToolServices(options.db, options.bucket);
    this.notificationService = this.services.notificationService;
  }

  private requireDb(): D1Database {
    if (!this.db) {
      throw new AgentRuntimeError(503, "DB_UNAVAILABLE", "Database is not configured");
    }
    return this.db;
  }

  private async verifyParentChildAccess(user: AuthUser, studentId: string | null | undefined): Promise<string | null> {
    const trimmed = studentId?.trim() || null;
    if (!trimmed) return null;
    if (user.role !== "parent") {
      return trimmed;
    }
    const db = this.requireDb();
    const link = await db
      .prepare(
        `SELECT psl.student_user_id
         FROM parent_student_links psl
         JOIN users u ON u.id = psl.student_user_id
         WHERE psl.parent_user_id = ? AND psl.student_user_id = ? AND u.school_id = ?
         LIMIT 1`,
      )
      .bind(user.id, trimmed, user.schoolId)
      .first<{ student_user_id: string }>();

    if (!link) {
      throw new AgentRuntimeError(
        403,
        "FORBIDDEN",
        "无权访问未绑定的学生会话数据。",
      );
    }
    return trimmed;
  }

  private async assertSessionOwnership(user: AuthUser, sessionId: string): Promise<AgentSessionRow> {
    const db = this.requireDb();
    const row = await db
      .prepare("SELECT * FROM agent_sessions WHERE id = ? LIMIT 1")
      .bind(sessionId)
      .first<AgentSessionRow>();

    if (!row) {
      throw new AgentRuntimeError(404, "SESSION_NOT_FOUND", "未找到对应的 Agent 会话。");
    }
    if (row.school_id !== user.schoolId || row.user_id !== user.id) {
      throw new AgentRuntimeError(403, "FORBIDDEN", "无权访问其他用户的 Agent 会话。");
    }
    return row;
  }

  private async assertRunOwnership(user: AuthUser, runId: string): Promise<AgentRunRow> {
    const db = this.requireDb();
    const row = await db
      .prepare("SELECT * FROM agent_runs WHERE id = ? LIMIT 1")
      .bind(runId)
      .first<AgentRunRow>();

    if (!row) {
      throw new AgentRuntimeError(404, "RUN_NOT_FOUND", "未找到对应的 Agent 运行记录。");
    }
    if (row.school_id !== user.schoolId || row.user_id !== user.id) {
      throw new AgentRuntimeError(403, "FORBIDDEN", "无权访问其他用户的 Agent 运行记录。");
    }
    return row;
  }

  private async assertActionOwnership(user: AuthUser, actionId: string): Promise<AgentPendingActionRow> {
    const db = this.requireDb();
    const row = await db
      .prepare("SELECT * FROM agent_pending_actions WHERE id = ? LIMIT 1")
      .bind(actionId)
      .first<AgentPendingActionRow>();

    if (!row) {
      throw new AgentRuntimeError(404, "ACTION_NOT_FOUND", "未找到对应的待确认动作。");
    }
    if (row.school_id !== user.schoolId || row.actor_user_id !== user.id) {
      throw new AgentRuntimeError(403, "FORBIDDEN", "仅动作发起人本人可查看或处理该待确认动作。");
    }
    return row;
  }

  private async appendStep(
    runId: string,
    stepType: AgentRunStepType,
    title: string,
    payload: Record<string, unknown>,
  ): Promise<AgentRunStepItem> {
    const db = this.requireDb();
    const nowIso = new Date().toISOString();
    const maxRow = await db
      .prepare("SELECT COALESCE(MAX(seq), 0) AS max_seq FROM agent_run_steps WHERE run_id = ?")
      .bind(runId)
      .first<{ max_seq: number }>();

    const nextSeq = Number(maxRow?.max_seq ?? 0) + 1;
    const stepId = `ags_${crypto.randomUUID().slice(0, 12)}`;

    await db
      .prepare(
        `INSERT INTO agent_run_steps (id, run_id, seq, step_type, title, payload_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(stepId, runId, nextSeq, stepType, title, JSON.stringify(payload), nowIso)
      .run();

    await db
      .prepare(
        `UPDATE agent_runs
         SET last_seq = ?, heartbeat_at = ?, updated_at = ?
         WHERE id = ?`,
      )
      .bind(nextSeq, nowIso, nowIso, runId)
      .run();

    return {
      id: stepId,
      runId,
      seq: nextSeq,
      stepType,
      title,
      payload,
      createdAt: nowIso,
    };
  }

  private async writeAuditLog(input: {
    schoolId: string;
    actorUserId: string;
    actorRole: UserRole;
    sessionId?: string | null;
    runId?: string | null;
    pendingActionId?: string | null;
    toolName: string;
    riskLevel: AgentToolRiskLevel;
    decision: AgentAuditDecision;
    paramsBefore: Record<string, unknown>;
    paramsAfter?: Record<string, unknown> | null;
    outcomeStatus: AgentAuditOutcomeStatus;
    errorCode?: string | null;
    errorMessage?: string | null;
    idempotencyKey?: string | null;
  }): Promise<string> {
    const db = this.requireDb();
    const id = `aal_${crypto.randomUUID().slice(0, 12)}`;
    const nowIso = new Date().toISOString();
    try {
      await db
        .prepare(
          `INSERT INTO agent_audit_logs (
             id, school_id, actor_user_id, actor_role, session_id, run_id,
             pending_action_id, tool_name, risk_level, decision,
             params_before_json, params_after_json, outcome_status,
             error_code, error_message, idempotency_key, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          id,
          input.schoolId,
          input.actorUserId,
          input.actorRole,
          input.sessionId ?? null,
          input.runId ?? null,
          input.pendingActionId ?? null,
          input.toolName,
          input.riskLevel,
          input.decision,
          JSON.stringify(input.paramsBefore),
          input.paramsAfter ? JSON.stringify(input.paramsAfter) : null,
          input.outcomeStatus,
          input.errorCode ?? null,
          input.errorMessage ?? null,
          input.idempotencyKey ?? null,
          nowIso,
        )
        .run();
      return id;
    } catch (err) {
      console.error("[AgentRuntimeService] CRITICAL: Failed to write agent_audit_logs:", {
        toolName: input.toolName,
        decision: input.decision,
        pendingActionId: input.pendingActionId,
        error: err instanceof Error ? err.message : String(err),
      });
      throw err;
    }
  }

  private async notifyAgentEvent(params: {
    user: { id: string; schoolId: string; role: UserRole };
    studentId?: string | null;
    severity?: "info" | "warning" | "urgent";
    title: string;
    body: string;
    targetEntityId: string;
  }): Promise<void> {
    await this.notificationService.dispatchSafely([
      {
        schoolId: params.user.schoolId,
        userId: params.user.id,
        role: params.user.role,
        category: "agent",
        severity: params.severity ?? "info",
        title: params.title,
        body: params.body,
        targetView: "ai_assistant",
        targetEntityId: params.targetEntityId,
        childStudentId: params.studentId ?? null,
      },
    ]);
  }

  // -------------------- Session Management --------------------

  async createSession(
    user: AuthUser,
    input: CreateAgentSessionRequest = {},
  ): Promise<AgentSessionItem> {
    const db = this.requireDb();
    const verifiedStudentId = await this.verifyParentChildAccess(user, input.studentId);
    const id = `agses_${crypto.randomUUID().slice(0, 12)}`;
    const nowIso = new Date().toISOString();
    const title = (input.title || "").trim().slice(0, 120) || "新对话";

    await db
      .prepare(
        `INSERT INTO agent_sessions (
           id, school_id, user_id, role, student_id, title, status, last_run_id, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, 'active', NULL, ?, ?)`,
      )
      .bind(id, user.schoolId, user.id, user.role, verifiedStudentId, title, nowIso, nowIso)
      .run();

    const row = await db
      .prepare("SELECT * FROM agent_sessions WHERE id = ? LIMIT 1")
      .bind(id)
      .first<AgentSessionRow>();

    return mapSessionRow(row!);
  }

  async listSessions(
    user: AuthUser,
    options?: { studentId?: string | null; limit?: number },
  ): Promise<AgentSessionItem[]> {
    const db = this.requireDb();
    const limit = Math.min(50, Math.max(1, Number(options?.limit ?? 20)));
    const verifiedStudentId = await this.verifyParentChildAccess(user, options?.studentId);

    const conditions = ["school_id = ?", "user_id = ?", "status = 'active'"];
    const params: unknown[] = [user.schoolId, user.id];

    if (verifiedStudentId) {
      conditions.push("student_id = ?");
      params.push(verifiedStudentId);
    }

    const res = await db
      .prepare(
        `SELECT * FROM agent_sessions
         WHERE ${conditions.join(" AND ")}
         ORDER BY updated_at DESC
         LIMIT ?`,
      )
      .bind(...params, limit)
      .all<AgentSessionRow>();

    return (res.results ?? []).map(mapSessionRow);
  }

  async getSessionDetail(
    user: AuthUser,
    sessionId: string,
  ): Promise<{
    session: AgentSessionItem;
    runs: AgentRunItem[];
    pendingActions: AgentPendingActionItem[];
  }> {
    const db = this.requireDb();
    const sessionRow = await this.assertSessionOwnership(user, sessionId);

    await this.expireStaleActionsForUser(user.id, user.schoolId);

    const runsRes = await db
      .prepare(
        `SELECT * FROM agent_runs
         WHERE session_id = ? AND user_id = ? AND school_id = ?
         ORDER BY created_at DESC
         LIMIT 20`,
      )
      .bind(sessionId, user.id, user.schoolId)
      .all<AgentRunRow>();

    const reconciledRuns: AgentRunItem[] = [];
    for (const runRow of runsRes.results ?? []) {
      const updated = await this.reconcileRunTimeout(runRow);
      reconciledRuns.push(mapRunRow(updated));
    }

    const actionsRes = await db
      .prepare(
        `SELECT * FROM agent_pending_actions
         WHERE session_id = ? AND actor_user_id = ? AND school_id = ?
         ORDER BY created_at DESC
         LIMIT 20`,
      )
      .bind(sessionId, user.id, user.schoolId)
      .all<AgentPendingActionRow>();

    return {
      session: mapSessionRow(sessionRow),
      runs: reconciledRuns,
      pendingActions: (actionsRes.results ?? []).map(mapPendingActionRow),
    };
  }

  async archiveSession(user: AuthUser, sessionId: string): Promise<AgentSessionItem> {
    const db = this.requireDb();
    await this.assertSessionOwnership(user, sessionId);
    const nowIso = new Date().toISOString();
    await db
      .prepare(
        `UPDATE agent_sessions
         SET status = 'archived', updated_at = ?
         WHERE id = ? AND user_id = ? AND school_id = ?`,
      )
      .bind(nowIso, sessionId, user.id, user.schoolId)
      .run();

    const row = await db
      .prepare("SELECT * FROM agent_sessions WHERE id = ? LIMIT 1")
      .bind(sessionId)
      .first<AgentSessionRow>();
    return mapSessionRow(row!);
  }

  // -------------------- Run Creation & Background Execution --------------------

  async createRun(
    user: AuthUser,
    input: CreateAgentRunRequest,
  ): Promise<{ session: AgentSessionItem; run: AgentRunItem; lastSeq: number }> {
    const db = this.requireDb();
    const message = (input.message || "").trim();
    if (!message) {
      throw new AgentRuntimeError(400, "VALIDATION_ERROR", "message 不能为空。");
    }

    let session: AgentSessionItem;
    if (input.sessionId?.trim()) {
      const existing = await this.assertSessionOwnership(user, input.sessionId.trim());
      session = mapSessionRow(existing);
    } else {
      session = await this.createSession(user, {
        title: message.slice(0, 48),
        studentId: input.studentId ?? null,
      });
    }

    const verifiedStudentId =
      session.studentId ?? (await this.verifyParentChildAccess(user, input.studentId));

    const runId = `agrun_${crypto.randomUUID().slice(0, 12)}`;
    const now = Date.now();
    const nowIso = new Date(now).toISOString();
    const timeoutSec = Math.min(
      600,
      Math.max(15, Math.floor(Number(input.timeoutSeconds ?? DEFAULT_RUN_TIMEOUT_SECONDS))),
    );
    const timeoutAt = new Date(now + timeoutSec * 1000).toISOString();
    const locale: Locale = input.locale === "en" ? "en" : user.preferredLocale ?? "zh-CN";

    // Carry recent history from the latest completed run in this session if present
    const historyMessages: AIMessage[] = [];
    if (input.agentContext) {
      const ctxLines: string[] = [];
      ctxLines.push(
        `角色: ${input.agentContext.role} | 页面: ${input.agentContext.tabLabel ?? input.agentContext.activeTab}`,
      );
      if (input.agentContext.classId) {
        ctxLines.push(
          `当前班级: ${input.agentContext.className ? `${input.agentContext.className} (${input.agentContext.classId})` : input.agentContext.classId}`,
        );
      }
      if (input.agentContext.studentId) {
        ctxLines.push(
          `当前关联学生: ${input.agentContext.studentName ? `${input.agentContext.studentName} (${input.agentContext.studentId})` : input.agentContext.studentId}`,
        );
      }
      if (input.agentContext.entities && input.agentContext.entities.length > 0) {
        const entityText = input.agentContext.entities
          .slice(0, 6)
          .map((e) => `[${e.type}] ${e.label} (${e.id})${e.sublabel ? ` - ${e.sublabel}` : ""}`)
          .join("；");
        ctxLines.push(`聚焦业务对象: ${entityText}`);
      }
      if (input.agentContext.summary) {
        ctxLines.push(`页面摘要: ${input.agentContext.summary.slice(0, 400)}`);
      }
      historyMessages.push({
        role: "system",
        content: `[TriEduOS 实时工作台上下文]\n${ctxLines.join("\n")}`,
      });
    }
    if (session.lastRunId) {
      const prevRun = await db
        .prepare("SELECT messages_json FROM agent_runs WHERE id = ? AND user_id = ? LIMIT 1")
        .bind(session.lastRunId, user.id)
        .first<{ messages_json: string }>();
      if (prevRun?.messages_json) {
        const parsed = safeJsonParse<AIMessage[]>(prevRun.messages_json, []);
        for (const msg of parsed.slice(-10)) {
          if (msg.role === "user" || msg.role === "assistant") {
            historyMessages.push({ role: msg.role, content: msg.content });
          }
        }
      }
    }
    historyMessages.push({ role: "user", content: message });

    await db
      .prepare(
        `INSERT INTO agent_runs (
           id, session_id, school_id, user_id, role, student_id, status,
           provider, model, locale, input_message, messages_json,
           final_output, result_cards_json, error_code, error_message,
           last_seq, heartbeat_at, timeout_at, started_at, completed_at, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?, ?, ?, '', '[]', NULL, NULL, 0, ?, ?, NULL, NULL, ?, ?)`,
      )
      .bind(
        runId,
        session.id,
        user.schoolId,
        user.id,
        user.role,
        verifiedStudentId,
        input.provider ?? null,
        input.model ?? null,
        locale,
        message,
        JSON.stringify(historyMessages),
        nowIso,
        timeoutAt,
        nowIso,
        nowIso,
      )
      .run();

    await db
      .prepare("UPDATE agent_sessions SET last_run_id = ?, updated_at = ? WHERE id = ?")
      .bind(runId, nowIso, session.id)
      .run();

    const step = await this.appendStep(runId, "status_change", "任务已入队", {
      status: "queued",
      sessionId: session.id,
    });

    const runRow = await db
      .prepare("SELECT * FROM agent_runs WHERE id = ? LIMIT 1")
      .bind(runId)
      .first<AgentRunRow>();

    return {
      session: { ...session, lastRunId: runId, updatedAt: nowIso },
      run: mapRunRow(runRow!),
      lastSeq: step.seq,
    };
  }

  async executeRun(
    runId: string,
    user: AuthUser,
    options: AgentRunExecutionOptions = {},
  ): Promise<AgentRunItem> {
    const db = this.requireDb();
    const initialRow = await db
      .prepare("SELECT * FROM agent_runs WHERE id = ? AND user_id = ? AND school_id = ? LIMIT 1")
      .bind(runId, user.id, user.schoolId)
      .first<AgentRunRow>();

    if (!initialRow) {
      throw new AgentRuntimeError(404, "RUN_NOT_FOUND", "未找到对应的 Agent 运行记录。");
    }

    if (
      initialRow.status === "cancelled" ||
      initialRow.status === "completed" ||
      initialRow.status === "failed" ||
      initialRow.status === "timed_out"
    ) {
      return mapRunRow(initialRow);
    }

    const nowIso = new Date().toISOString();
    await db
      .prepare(
        `UPDATE agent_runs
         SET status = 'running',
             started_at = COALESCE(started_at, ?),
             heartbeat_at = ?,
             updated_at = ?
         WHERE id = ? AND status IN ('queued', 'running', 'awaiting_confirmation')`,
      )
      .bind(nowIso, nowIso, nowIso, runId)
      .run();

    await this.appendStep(runId, "status_change", "后台执行中", { status: "running" });

    const locale: Locale = initialRow.locale === "en" ? "en" : "zh-CN";
    const workingMessages = safeJsonParse<AIMessage[]>(initialRow.messages_json, [
      { role: "user", content: initialRow.input_message },
    ]);
    const collectedCards = safeJsonParse<Record<string, unknown>[]>(
      initialRow.result_cards_json,
      [],
    );

    const visibleTools = this.toolRegistry.listToolsForUser(user);
    const aiTools: AIToolDefinition[] = visibleTools.map((t) => ({
      name: t.function.name,
      description: t.function.description,
      parameters: {
        type: "object",
        properties: (t.function.parameters.properties ?? {}) as unknown as Record<
          string,
          Record<string, unknown>
        >,
        ...(t.function.parameters.required
          ? { required: [...t.function.parameters.required] }
          : {}),
      },
    }));

    let pausedForConfirmation = false;
    let cancelledDuringLoop = false;

    const isRunCancelled = async (): Promise<boolean> => {
      const statusRow = await db
        .prepare("SELECT status FROM agent_runs WHERE id = ? LIMIT 1")
        .bind(runId)
        .first<{ status: AgentRunStatus }>();
      return !statusRow || statusRow.status === "cancelled";
    };

    try {
      await this.appendStep(runId, "plan", "正在分析意图并规划执行步骤", {
        availableToolsCount: aiTools.length,
        role: user.role,
      });

      const chatResponse = await this.aiRegistry.chatWithTools(
        {
          provider: options.provider ?? (initialRow.provider as AIProviderId | undefined) ?? undefined,
          model: options.model ?? initialRow.model ?? undefined,
          apiKey: options.apiKey,
          baseUrl: options.baseUrl,
          allowFallback: options.allowFallback ?? true,
          sessionId: initialRow.session_id,
          role: user.role === "admin" ? "teacher" : user.role,
          locale,
          messages: workingMessages,
          tools: aiTools,
          maxSteps: options.maxSteps ?? 6,
        },
        async (toolCall, toolCtx) => {
          if (await isRunCancelled()) {
            cancelledDuringLoop = true;
            return {
              output: JSON.stringify({ ok: false, error: "RUN_CANCELLED", message: "任务已被用户取消" }),
              isError: true,
              stopLoop: true,
            };
          }

          await this.appendStep(runId, "tool_call", `调用工具：${toolCall.name}`, {
            step: toolCtx.step,
            toolCallId: toolCall.id,
            toolName: toolCall.name,
            arguments: toolCall.arguments,
          });

          const toolDef = this.toolRegistry.get(toolCall.name);
          if (!toolDef) {
            await this.writeAuditLog({
              schoolId: user.schoolId,
              actorUserId: user.id,
              actorRole: user.role,
              sessionId: initialRow.session_id,
              runId,
              toolName: toolCall.name,
              riskLevel: "read",
              decision: "validation_failed",
              paramsBefore: toolCall.arguments,
              outcomeStatus: "error",
              errorCode: "TOOL_NOT_FOUND",
              errorMessage: `工具 "${toolCall.name}" 未注册`,
            });
            await this.appendStep(runId, "tool_result", `工具未找到：${toolCall.name}`, {
              toolCallId: toolCall.id,
              toolName: toolCall.name,
              ok: false,
              errorCode: "TOOL_NOT_FOUND",
            });
            return {
              output: JSON.stringify({ ok: false, error: "TOOL_NOT_FOUND" }),
              isError: true,
            };
          }

          const policy = evaluateHitlPolicy(toolDef, toolCall.arguments);

          if (policy.requiresConfirmation) {
            // 1. Validate RBAC
            try {
              assertToolRole(user, toolDef.allowedRoles);
            } catch (err) {
              const info = extractGuardError(err);
              await this.writeAuditLog({
                schoolId: user.schoolId,
                actorUserId: user.id,
                actorRole: user.role,
                sessionId: initialRow.session_id,
                runId,
                toolName: toolDef.name,
                riskLevel: policy.effectiveRiskLevel,
                decision: "validation_failed",
                paramsBefore: toolCall.arguments,
                outcomeStatus: "error",
                errorCode: info.code,
                errorMessage: info.message,
              });
              await this.appendStep(runId, "tool_result", `权限校验未通过：${toolDef.name}`, {
                toolCallId: toolCall.id,
                toolName: toolDef.name,
                ok: false,
                errorCode: info.code,
                message: info.message,
              });
              return {
                output: JSON.stringify({ ok: false, error: info.code, message: info.message }),
                isError: true,
              };
            }

            // 2. Validate JSON Schema
            const validation = validateJsonSchema(toolDef.inputSchema, toolCall.arguments);
            if (!validation.ok) {
              await this.writeAuditLog({
                schoolId: user.schoolId,
                actorUserId: user.id,
                actorRole: user.role,
                sessionId: initialRow.session_id,
                runId,
                toolName: toolDef.name,
                riskLevel: policy.effectiveRiskLevel,
                decision: "validation_failed",
                paramsBefore: toolCall.arguments,
                outcomeStatus: "error",
                errorCode: "VALIDATION_ERROR",
                errorMessage: validation.message,
              });
              await this.appendStep(runId, "tool_result", `参数校验失败：${toolDef.name}`, {
                toolCallId: toolCall.id,
                toolName: toolDef.name,
                ok: false,
                errorCode: "VALIDATION_ERROR",
                message: validation.message,
              });
              return {
                output: JSON.stringify({
                  ok: false,
                  error: "VALIDATION_ERROR",
                  message: validation.message,
                }),
                isError: true,
              };
            }

            // 3. Multi-tenant data isolation guard
            const execCtx: AgentToolExecutionContext = {
              user,
              db: this.db,
              bucket: this.bucket,
              services: this.services,
              confirmed: false,
              locale,
              maxListItems: DEFAULT_MAX_LIST_ITEMS,
            };

            if (toolDef.guard) {
              try {
                await toolDef.guard(validation.value, execCtx);
              } catch (err) {
                const info = extractGuardError(err);
                await this.writeAuditLog({
                  schoolId: user.schoolId,
                  actorUserId: user.id,
                  actorRole: user.role,
                  sessionId: initialRow.session_id,
                  runId,
                  toolName: toolDef.name,
                  riskLevel: policy.effectiveRiskLevel,
                  decision: "validation_failed",
                  paramsBefore: validation.value,
                  outcomeStatus: "error",
                  errorCode: info.code,
                  errorMessage: info.message,
                });
                await this.appendStep(runId, "tool_result", `数据范围校验未通过：${toolDef.name}`, {
                  toolCallId: toolCall.id,
                  toolName: toolDef.name,
                  ok: false,
                  errorCode: info.code,
                  message: info.message,
                });
                return {
                  output: JSON.stringify({ ok: false, error: info.code, message: info.message }),
                  isError: true,
                };
              }
            }

            // 4. Build confirmation preview & persist pending action (ZERO business DB writes!)
            const preview = toolDef.buildConfirmationPreview
              ? await toolDef.buildConfirmationPreview(validation.value, execCtx)
              : {
                  title: `待确认操作：${toolDef.name}`,
                  summary: policy.impactSummary,
                };

            const actionId = `agact_${crypto.randomUUID().slice(0, 12)}`;
            const idempotencyKey = `idem_${crypto.randomUUID()}`;
            const createdNow = Date.now();
            const createdIso = new Date(createdNow).toISOString();
            const expiresAt = new Date(createdNow + policy.ttlSeconds * 1000).toISOString();

            const confirmStep = await this.appendStep(
              runId,
              "confirmation_required",
              preview.title,
              {
                actionId,
                toolName: toolDef.name,
                toolCallId: toolCall.id,
                riskLevel: policy.effectiveRiskLevel,
                summary: preview.summary,
                impactSummary: policy.impactSummary,
                paramsSnapshot: validation.value,
                editableFields: policy.editableFields,
                idempotencyKey,
                expiresAt,
              },
            );

            await db
              .prepare(
                `INSERT INTO agent_pending_actions (
                   id, run_id, session_id, step_seq, school_id, actor_user_id, actor_role,
                   tool_name, tool_call_id, risk_level, title, summary, impact_summary,
                   params_snapshot_json, editable_fields_json, edited_params_json,
                   idempotency_key, status, expires_at, created_at, updated_at
                 ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, 'pending', ?, ?, ?)`,
              )
              .bind(
                actionId,
                runId,
                initialRow.session_id,
                confirmStep.seq,
                user.schoolId,
                user.id,
                user.role,
                toolDef.name,
                toolCall.id,
                policy.effectiveRiskLevel,
                preview.title,
                preview.summary,
                policy.impactSummary,
                JSON.stringify(validation.value),
                JSON.stringify(policy.editableFields),
                idempotencyKey,
                expiresAt,
                createdIso,
                createdIso,
              )
              .run();

            await this.writeAuditLog({
              schoolId: user.schoolId,
              actorUserId: user.id,
              actorRole: user.role,
              sessionId: initialRow.session_id,
              runId,
              pendingActionId: actionId,
              toolName: toolDef.name,
              riskLevel: policy.effectiveRiskLevel,
              decision: "pending_created",
              paramsBefore: validation.value,
              outcomeStatus: "pending",
              idempotencyKey,
            });

            const confirmationCard: AgentResultCard = {
              cardType: "confirmation",
              title: preview.title,
              summary: preview.summary,
              status: "pending_confirmation",
              riskLevel: policy.effectiveRiskLevel,
              metrics: preview.metrics,
              items: preview.items,
              auditId: createAuditId(),
              actions: [
                {
                  id: "confirm",
                  label: "确认执行",
                  kind: "confirm",
                  payload: {
                    actionId,
                    idempotencyKey,
                    toolName: toolDef.name,
                    editableFields: policy.editableFields,
                  },
                },
                {
                  id: "cancel",
                  label: "取消",
                  kind: "cancel",
                  payload: { actionId, toolName: toolDef.name },
                },
              ],
            };

            collectedCards.push(confirmationCard as unknown as Record<string, unknown>);
            await this.appendStep(runId, "result_card", confirmationCard.title, {
              card: confirmationCard,
              actionId,
            });

            // Persist conversation messages including the pending assistant tool call for clean resumption
            workingMessages.push({
              role: "assistant",
              content: "",
              toolCalls: [toolCall],
            });

            await db
              .prepare(
                `UPDATE agent_runs
                 SET status = 'awaiting_confirmation',
                     messages_json = ?,
                     result_cards_json = ?,
                     heartbeat_at = ?,
                     updated_at = ?
                 WHERE id = ?`,
              )
              .bind(
                JSON.stringify(workingMessages),
                JSON.stringify(collectedCards),
                createdIso,
                createdIso,
                runId,
              )
              .run();

            await this.appendStep(runId, "status_change", "等待人工确认", {
              status: "awaiting_confirmation",
              actionId,
            });

            await this.notifyAgentEvent({
              user,
              studentId: initialRow.student_id,
              severity: policy.effectiveRiskLevel === "high_risk" ? "warning" : "info",
              title: "AI 助手操作待确认",
              body: `${preview.title}：${policy.impactSummary}`,
              targetEntityId: runId,
            });

            pausedForConfirmation = true;
            return {
              output: JSON.stringify({
                ok: true,
                status: "awaiting_confirmation",
                actionId,
                message: "操作已挂起，等待用户确认。",
              }),
              stopLoop: true,
            };
          }

          // Read-only tool: auto-execute immediately
          const toolResult = await this.toolRegistry.execute(
            toolCall.name,
            toolCall.arguments,
            {
              user,
              db: this.db,
              bucket: this.bucket,
              services: this.services,
              confirmed: false,
              locale,
            },
          );

          await this.writeAuditLog({
            schoolId: user.schoolId,
            actorUserId: user.id,
            actorRole: user.role,
            sessionId: initialRow.session_id,
            runId,
            toolName: toolCall.name,
            riskLevel: toolDef.riskLevel,
            decision: "auto_executed",
            paramsBefore: toolCall.arguments,
            paramsAfter: toolCall.arguments,
            outcomeStatus: toolResult.ok ? "ok" : "error",
            errorCode: toolResult.card.errorCode ?? null,
            errorMessage: toolResult.ok ? null : toolResult.card.summary,
          });

          await this.appendStep(runId, "tool_result", toolResult.card.title, {
            toolCallId: toolCall.id,
            toolName: toolCall.name,
            ok: toolResult.ok,
            summary: toolResult.card.summary,
            auditId: toolResult.audit.auditId,
          });

          collectedCards.push(toolResult.card as unknown as Record<string, unknown>);
          await this.appendStep(runId, "result_card", toolResult.card.title, {
            card: toolResult.card,
          });

          workingMessages.push({
            role: "assistant",
            content: "",
            toolCalls: [toolCall],
          });
          workingMessages.push({
            role: "tool",
            toolCallId: toolCall.id,
            toolName: toolCall.name,
            content: toolResult.llmSummary,
          });

          await db
            .prepare(
              `UPDATE agent_runs
               SET messages_json = ?, result_cards_json = ?, heartbeat_at = ?, updated_at = ?
               WHERE id = ?`,
            )
            .bind(
              JSON.stringify(workingMessages),
              JSON.stringify(collectedCards),
              new Date().toISOString(),
              new Date().toISOString(),
              runId,
            )
            .run();

          return {
            output: toolResult.llmSummary,
            isError: !toolResult.ok,
          };
        },
      );

      if (pausedForConfirmation || cancelledDuringLoop || (await isRunCancelled())) {
        const latest = await db
          .prepare("SELECT * FROM agent_runs WHERE id = ? LIMIT 1")
          .bind(runId)
          .first<AgentRunRow>();
        return mapRunRow(latest!);
      }

      const finalReply = sanitizeSecret(chatResponse.reply || "", options.apiKey);
      workingMessages.push({ role: "assistant", content: finalReply });
      const completedIso = new Date().toISOString();

      await this.appendStep(runId, "assistant_message", "生成最终回复", {
        content: finalReply,
        provider: chatResponse.provider,
        model: chatResponse.model,
        finishReason: chatResponse.finishReason ?? "stop",
      });

      await db
        .prepare(
          `UPDATE agent_runs
           SET status = 'completed',
               provider = ?,
               model = ?,
               messages_json = ?,
               final_output = ?,
               result_cards_json = ?,
               completed_at = ?,
               heartbeat_at = ?,
               updated_at = ?
           WHERE id = ? AND status NOT IN ('cancelled', 'awaiting_confirmation')`,
        )
        .bind(
          chatResponse.provider,
          chatResponse.model,
          JSON.stringify(workingMessages),
          finalReply,
          JSON.stringify(collectedCards),
          completedIso,
          completedIso,
          completedIso,
          runId,
        )
        .run();

      await this.appendStep(runId, "status_change", "任务已完成", {
        status: "completed",
      });

      await this.notifyAgentEvent({
        user,
        studentId: initialRow.student_id,
        severity: "info",
        title: "AI 助手任务已完成",
        body: finalReply.slice(0, 140) || "您的后台 AI 助手任务已完成，点击查看结果。",
        targetEntityId: runId,
      });

      const finalRow = await db
        .prepare("SELECT * FROM agent_runs WHERE id = ? LIMIT 1")
        .bind(runId)
        .first<AgentRunRow>();
      return mapRunRow(finalRow!);
    } catch (err) {
      const rawMessage = err instanceof Error ? err.message : "后台任务执行异常";
      const safeMessage = sanitizeSecret(rawMessage, options.apiKey);
      const errorCode =
        err instanceof AgentRuntimeError ? err.code : "RUN_EXECUTION_FAILED";
      const failedIso = new Date().toISOString();

      await db
        .prepare(
          `UPDATE agent_runs
           SET status = 'failed',
               error_code = ?,
               error_message = ?,
               completed_at = ?,
               heartbeat_at = ?,
               updated_at = ?
           WHERE id = ? AND status NOT IN ('cancelled', 'completed')`,
        )
        .bind(errorCode, safeMessage, failedIso, failedIso, failedIso, runId)
        .run();

      await this.appendStep(runId, "error", "执行失败", {
        code: errorCode,
        message: safeMessage,
      });

      await this.notifyAgentEvent({
        user,
        studentId: initialRow.student_id,
        severity: "warning",
        title: "AI 助手任务执行失败",
        body: safeMessage.slice(0, 140),
        targetEntityId: runId,
      });

      const failedRow = await db
        .prepare("SELECT * FROM agent_runs WHERE id = ? LIMIT 1")
        .bind(runId)
        .first<AgentRunRow>();
      return mapRunRow(failedRow!);
    }
  }

  // -------------------- Timeout & Expiry Reconciliation --------------------

  private async reconcileRunTimeout(row: AgentRunRow): Promise<AgentRunRow> {
    if (row.status !== "queued" && row.status !== "running") {
      return row;
    }

    const nowMs = Date.now();
    const timeoutMs = Date.parse(row.timeout_at);
    const heartbeatMs = Date.parse(row.heartbeat_at);
    const isPastTimeout = Number.isFinite(timeoutMs) && nowMs > timeoutMs;
    const isStaleHeartbeat =
      Number.isFinite(heartbeatMs) && nowMs - heartbeatMs > HEARTBEAT_STALE_THRESHOLD_MS;

    if (!isPastTimeout && !isStaleHeartbeat) {
      return row;
    }

    const db = this.requireDb();
    const nowIso = new Date(nowMs).toISOString();
    const reason = isPastTimeout
      ? "后台任务超过最大执行时限，已自动标记为超时，可重试继续。"
      : "后台任务心跳超时中断，已自动标记为超时，可重试继续。";

    const updateRes = await db
      .prepare(
        `UPDATE agent_runs
         SET status = 'timed_out',
             error_code = 'RUN_TIMEOUT',
             error_message = ?,
             completed_at = ?,
             updated_at = ?
         WHERE id = ? AND status IN ('queued', 'running')`,
      )
      .bind(reason, nowIso, nowIso, row.id)
      .run();

    if (Number(updateRes.meta.changes ?? 0) > 0) {
      await this.appendStep(row.id, "error", "任务执行超时", {
        code: "RUN_TIMEOUT",
        message: reason,
      });
      await this.appendStep(row.id, "status_change", "任务已超时", {
        status: "timed_out",
      });
      await this.notifyAgentEvent({
        user: { id: row.user_id, schoolId: row.school_id, role: row.role },
        studentId: row.student_id,
        severity: "warning",
        title: "AI 助手任务已超时",
        body: reason,
        targetEntityId: row.id,
      });
    }

    const refreshed = await db
      .prepare("SELECT * FROM agent_runs WHERE id = ? LIMIT 1")
      .bind(row.id)
      .first<AgentRunRow>();
    return refreshed ?? row;
  }

  private async expireSinglePendingActionIfNeeded(
    actionRow: AgentPendingActionRow,
  ): Promise<AgentPendingActionRow> {
    if (actionRow.status !== "pending") return actionRow;
    const nowMs = Date.now();
    const expMs = Date.parse(actionRow.expires_at);
    if (!Number.isFinite(expMs) || expMs > nowMs) {
      return actionRow;
    }

    const db = this.requireDb();
    const nowIso = new Date(nowMs).toISOString();
    const updateRes = await db
      .prepare(
        `UPDATE agent_pending_actions
         SET status = 'expired',
             error_message = '待确认动作已超过有效期限，禁止执行。',
             updated_at = ?
         WHERE id = ? AND status = 'pending' AND expires_at <= ?`,
      )
      .bind(nowIso, actionRow.id, nowIso)
      .run();

    if (Number(updateRes.meta.changes ?? 0) > 0) {
      await this.writeAuditLog({
        schoolId: actionRow.school_id,
        actorUserId: actionRow.actor_user_id,
        actorRole: actionRow.actor_role,
        sessionId: actionRow.session_id,
        runId: actionRow.run_id,
        pendingActionId: actionRow.id,
        toolName: actionRow.tool_name,
        riskLevel: actionRow.risk_level,
        decision: "expired",
        paramsBefore: safeJsonParse<Record<string, unknown>>(actionRow.params_snapshot_json, {}),
        outcomeStatus: "expired",
        errorCode: "ACTION_EXPIRED",
        errorMessage: "待确认动作已超期失效",
        idempotencyKey: actionRow.idempotency_key,
      });

      await db
        .prepare(
          `UPDATE agent_runs
           SET status = 'failed',
               error_code = 'ACTION_EXPIRED',
               error_message = '待确认操作已过期，任务已终止。',
               completed_at = ?,
               updated_at = ?
           WHERE id = ? AND status = 'awaiting_confirmation'`,
        )
        .bind(nowIso, nowIso, actionRow.run_id)
        .run();

      await this.appendStep(actionRow.run_id, "error", "待确认操作已过期", {
        actionId: actionRow.id,
        code: "ACTION_EXPIRED",
      });
    }

    const refreshed = await db
      .prepare("SELECT * FROM agent_pending_actions WHERE id = ? LIMIT 1")
      .bind(actionRow.id)
      .first<AgentPendingActionRow>();
    return refreshed ?? actionRow;
  }

  async expireStaleActionsForUser(userId: string, schoolId: string): Promise<number> {
    const db = this.requireDb();
    const nowIso = new Date().toISOString();
    const stale = await db
      .prepare(
        `SELECT * FROM agent_pending_actions
         WHERE actor_user_id = ? AND school_id = ? AND status = 'pending' AND expires_at <= ?`,
      )
      .bind(userId, schoolId, nowIso)
      .all<AgentPendingActionRow>();

    let expiredCount = 0;
    for (const row of stale.results ?? []) {
      const updated = await this.expireSinglePendingActionIfNeeded(row);
      if (updated.status === "expired") {
        expiredCount += 1;
      }
    }
    return expiredCount;
  }

  // -------------------- Run Query, Cursor Recovery & Cancel --------------------

  async getRunDetail(
    user: AuthUser,
    runId: string,
    afterSeq = 0,
  ): Promise<{
    run: AgentRunItem;
    steps: AgentRunStepItem[];
    pendingActions: AgentPendingActionItem[];
    lastSeq: number;
  }> {
    const db = this.requireDb();
    let runRow = await this.assertRunOwnership(user, runId);

    // Expire any stale pending actions for this run first
    const pendingRes = await db
      .prepare(
        `SELECT * FROM agent_pending_actions
         WHERE run_id = ? AND actor_user_id = ? AND school_id = ?
         ORDER BY created_at ASC`,
      )
      .bind(runId, user.id, user.schoolId)
      .all<AgentPendingActionRow>();

    const reconciledActions: AgentPendingActionItem[] = [];
    for (const actionRow of pendingRes.results ?? []) {
      const updatedAction = await this.expireSinglePendingActionIfNeeded(actionRow);
      reconciledActions.push(mapPendingActionRow(updatedAction));
    }

    // Re-read run row in case expiry transitioned it, then check timeout
    runRow = (await db
      .prepare("SELECT * FROM agent_runs WHERE id = ? LIMIT 1")
      .bind(runId)
      .first<AgentRunRow>())!;
    runRow = await this.reconcileRunTimeout(runRow);

    const safeAfterSeq = Number.isFinite(afterSeq) && afterSeq >= 0 ? Math.floor(afterSeq) : 0;
    const stepsRes = await db
      .prepare(
        `SELECT * FROM agent_run_steps
         WHERE run_id = ? AND seq > ?
         ORDER BY seq ASC`,
      )
      .bind(runId, safeAfterSeq)
      .all<AgentRunStepRow>();

    const steps = (stepsRes.results ?? []).map(mapStepRow);
    const run = mapRunRow(runRow);
    const lastSeq = steps.length > 0 ? steps[steps.length - 1].seq : Math.max(safeAfterSeq, run.lastSeq);

    return {
      run,
      steps,
      pendingActions: reconciledActions,
      lastSeq,
    };
  }

  async cancelRun(user: AuthUser, runId: string): Promise<AgentRunItem> {
    const db = this.requireDb();
    const runRow = await this.assertRunOwnership(user, runId);

    if (
      runRow.status === "completed" ||
      runRow.status === "failed" ||
      runRow.status === "cancelled" ||
      runRow.status === "timed_out"
    ) {
      return mapRunRow(runRow);
    }

    const nowIso = new Date().toISOString();
    await db
      .prepare(
        `UPDATE agent_runs
         SET status = 'cancelled',
             completed_at = ?,
             updated_at = ?
         WHERE id = ? AND user_id = ? AND school_id = ?
           AND status IN ('queued', 'running', 'awaiting_confirmation')`,
      )
      .bind(nowIso, nowIso, runId, user.id, user.schoolId)
      .run();

    // Reject any pending actions belonging to this run
    const pendingRes = await db
      .prepare(
        `SELECT * FROM agent_pending_actions
         WHERE run_id = ? AND actor_user_id = ? AND status = 'pending'`,
      )
      .bind(runId, user.id)
      .all<AgentPendingActionRow>();

    for (const action of pendingRes.results ?? []) {
      const upd = await db
        .prepare(
          `UPDATE agent_pending_actions
           SET status = 'rejected', decided_by = ?, decided_at = ?,
               error_message = '所属运行已被用户取消', updated_at = ?
           WHERE id = ? AND status = 'pending'`,
        )
        .bind(user.id, nowIso, nowIso, action.id)
        .run();
      if (Number(upd.meta.changes ?? 0) > 0) {
        await this.writeAuditLog({
          schoolId: user.schoolId,
          actorUserId: user.id,
          actorRole: user.role,
          sessionId: action.session_id,
          runId,
          pendingActionId: action.id,
          toolName: action.tool_name,
          riskLevel: action.risk_level,
          decision: "rejected",
          paramsBefore: safeJsonParse<Record<string, unknown>>(action.params_snapshot_json, {}),
          outcomeStatus: "rejected",
          errorMessage: "所属运行已被用户取消",
          idempotencyKey: action.idempotency_key,
        });
      }
    }

    await this.appendStep(runId, "status_change", "任务已取消", { status: "cancelled" });

    const updated = await db
      .prepare("SELECT * FROM agent_runs WHERE id = ? LIMIT 1")
      .bind(runId)
      .first<AgentRunRow>();
    return mapRunRow(updated!);
  }

  // -------------------- HITL Pending Actions & Audit Logs --------------------

  async listPendingActions(
    user: AuthUser,
    options?: { status?: AgentPendingActionStatus | "all"; runId?: string; limit?: number },
  ): Promise<AgentPendingActionItem[]> {
    const db = this.requireDb();
    await this.expireStaleActionsForUser(user.id, user.schoolId);

    const limit = Math.min(50, Math.max(1, Number(options?.limit ?? 20)));
    const conditions = ["actor_user_id = ?", "school_id = ?"];
    const params: unknown[] = [user.id, user.schoolId];

    if (options?.status && options.status !== "all") {
      conditions.push("status = ?");
      params.push(options.status);
    }
    if (options?.runId?.trim()) {
      conditions.push("run_id = ?");
      params.push(options.runId.trim());
    }

    const res = await db
      .prepare(
        `SELECT * FROM agent_pending_actions
         WHERE ${conditions.join(" AND ")}
         ORDER BY created_at DESC
         LIMIT ?`,
      )
      .bind(...params, limit)
      .all<AgentPendingActionRow>();

    return (res.results ?? []).map(mapPendingActionRow);
  }

  async getPendingAction(user: AuthUser, actionId: string): Promise<AgentPendingActionItem> {
    const row = await this.assertActionOwnership(user, actionId);
    const updated = await this.expireSinglePendingActionIfNeeded(row);
    return mapPendingActionRow(updated);
  }

  async confirmAction(
    user: AuthUser,
    actionId: string,
    input: ConfirmAgentActionRequest = {},
  ): Promise<ConfirmActionOutcome> {
    const db = this.requireDb();
    let actionRow = await this.assertActionOwnership(user, actionId);
    actionRow = await this.expireSinglePendingActionIfNeeded(actionRow);

    // Handle idempotent replay & terminal states before locking
    if (actionRow.status === "executed") {
      const runRow = await db
        .prepare("SELECT * FROM agent_runs WHERE id = ? LIMIT 1")
        .bind(actionRow.run_id)
        .first<AgentRunRow>();
      return {
        idempotentReplay: true,
        action: mapPendingActionRow(actionRow),
        result: actionRow.result_json
          ? safeJsonParse<Record<string, unknown>>(actionRow.result_json, {})
          : null,
        run: mapRunRow(runRow!),
        shouldResumeRun: false,
      };
    }

    if (actionRow.status === "expired") {
      throw new AgentRuntimeError(
        410,
        "ACTION_EXPIRED",
        "该待确认操作已超过有效期限，禁止执行。",
        { action: mapPendingActionRow(actionRow) },
      );
    }

    if (actionRow.status === "confirmed" || actionRow.status === "executing") {
      throw new AgentRuntimeError(
        409,
        "ACTION_ALREADY_PROCESSING",
        "该操作已被确认并正在执行中，请勿重复提交。",
        { idempotentReplay: true, action: mapPendingActionRow(actionRow) },
      );
    }

    if (actionRow.status === "rejected") {
      throw new AgentRuntimeError(
        409,
        "ACTION_ALREADY_REJECTED",
        "该待确认操作已被取消，无法再次确认。",
        { action: mapPendingActionRow(actionRow) },
      );
    }

    if (actionRow.status === "failed") {
      throw new AgentRuntimeError(
        409,
        "ACTION_ALREADY_FAILED",
        "该待确认操作此前执行失败，请重新发起任务。",
        { action: mapPendingActionRow(actionRow) },
      );
    }

    // Validate optional idempotencyKey if client passed one
    if (
      input.idempotencyKey &&
      input.idempotencyKey.trim() !== actionRow.idempotency_key
    ) {
      throw new AgentRuntimeError(
        400,
        "IDEMPOTENCY_KEY_MISMATCH",
        "提交的幂等键与待确认记录不匹配。",
      );
    }

    const paramsSnapshot = safeJsonParse<Record<string, unknown>>(
      actionRow.params_snapshot_json,
      {},
    );
    const editableFields = safeJsonParse<AgentEditableField[]>(
      actionRow.editable_fields_json,
      [],
    );

    // 1. Strict whitelist validation on editedParams
    const mergeRes = validateAndMergeEditedParams(
      paramsSnapshot,
      input.editedParams,
      editableFields,
    );
    if (!mergeRes.ok) {
      await this.writeAuditLog({
        schoolId: user.schoolId,
        actorUserId: user.id,
        actorRole: user.role,
        sessionId: actionRow.session_id,
        runId: actionRow.run_id,
        pendingActionId: actionRow.id,
        toolName: actionRow.tool_name,
        riskLevel: actionRow.risk_level,
        decision: "validation_failed",
        paramsBefore: paramsSnapshot,
        paramsAfter:
          input.editedParams && typeof input.editedParams === "object"
            ? (input.editedParams as Record<string, unknown>)
            : null,
        outcomeStatus: "error",
        errorCode: mergeRes.code,
        errorMessage: mergeRes.message,
        idempotencyKey: actionRow.idempotency_key,
      });
      throw new AgentRuntimeError(400, mergeRes.code, mergeRes.message, {
        disallowedFields: mergeRes.disallowedFields,
      });
    }

    const toolDef = this.toolRegistry.get(actionRow.tool_name);
    if (!toolDef) {
      throw new AgentRuntimeError(404, "TOOL_NOT_FOUND", `工具 ${actionRow.tool_name} 不存在。`);
    }

    // 2. Re-validate RBAC, Schema, and Multi-Tenant Data Isolation on final merged parameters
    try {
      assertToolRole(user, toolDef.allowedRoles);
    } catch (err) {
      const info = extractGuardError(err);
      await this.writeAuditLog({
        schoolId: user.schoolId,
        actorUserId: user.id,
        actorRole: user.role,
        sessionId: actionRow.session_id,
        runId: actionRow.run_id,
        pendingActionId: actionRow.id,
        toolName: toolDef.name,
        riskLevel: actionRow.risk_level,
        decision: "validation_failed",
        paramsBefore: paramsSnapshot,
        paramsAfter: mergeRes.mergedParams,
        outcomeStatus: "error",
        errorCode: info.code,
        errorMessage: info.message,
        idempotencyKey: actionRow.idempotency_key,
      });
      throw new AgentRuntimeError(info.status, info.code, info.message);
    }

    const schemaCheck = validateJsonSchema(toolDef.inputSchema, mergeRes.mergedParams);
    if (!schemaCheck.ok) {
      await this.writeAuditLog({
        schoolId: user.schoolId,
        actorUserId: user.id,
        actorRole: user.role,
        sessionId: actionRow.session_id,
        runId: actionRow.run_id,
        pendingActionId: actionRow.id,
        toolName: toolDef.name,
        riskLevel: actionRow.risk_level,
        decision: "validation_failed",
        paramsBefore: paramsSnapshot,
        paramsAfter: mergeRes.mergedParams,
        outcomeStatus: "error",
        errorCode: "VALIDATION_ERROR",
        errorMessage: schemaCheck.message,
        idempotencyKey: actionRow.idempotency_key,
      });
      throw new AgentRuntimeError(400, "VALIDATION_ERROR", schemaCheck.message, {
        validationErrors: schemaCheck.errors,
      });
    }

    const execCtx: AgentToolExecutionContext = {
      user,
      db: this.db,
      bucket: this.bucket,
      services: this.services,
      confirmed: true,
      locale: user.preferredLocale ?? "zh-CN",
      maxListItems: DEFAULT_MAX_LIST_ITEMS,
    };

    if (toolDef.guard) {
      try {
        await toolDef.guard(schemaCheck.value, execCtx);
      } catch (err) {
        const info = extractGuardError(err);
        await this.writeAuditLog({
          schoolId: user.schoolId,
          actorUserId: user.id,
          actorRole: user.role,
          sessionId: actionRow.session_id,
          runId: actionRow.run_id,
          pendingActionId: actionRow.id,
          toolName: toolDef.name,
          riskLevel: actionRow.risk_level,
          decision: "validation_failed",
          paramsBefore: paramsSnapshot,
          paramsAfter: schemaCheck.value,
          outcomeStatus: "error",
          errorCode: info.code,
          errorMessage: info.message,
          idempotencyKey: actionRow.idempotency_key,
        });
        throw new AgentRuntimeError(info.status, info.code, info.message);
      }
    }

    // 3. Atomic single-consumption lock via conditional UPDATE
    const nowIso = new Date().toISOString();
    const editedParamsJson =
      mergeRes.changedFields.length > 0 ? JSON.stringify(schemaCheck.value) : null;

    const lockRes = await db
      .prepare(
        `UPDATE agent_pending_actions
         SET status = 'confirmed',
             edited_params_json = ?,
             decided_by = ?,
             decided_at = ?,
             confirmed_at = ?,
             updated_at = ?
         WHERE id = ?
           AND actor_user_id = ?
           AND school_id = ?
           AND status = 'pending'
           AND expires_at > ?`,
      )
      .bind(
        editedParamsJson,
        user.id,
        nowIso,
        nowIso,
        nowIso,
        actionId,
        user.id,
        user.schoolId,
        nowIso,
      )
      .run();

    if (Number(lockRes.meta.changes ?? 0) === 0) {
      // Lost race or expired just now — re-read current state and respond deterministically
      const latest = await this.expireSinglePendingActionIfNeeded(
        (await db
          .prepare("SELECT * FROM agent_pending_actions WHERE id = ? LIMIT 1")
          .bind(actionId)
          .first<AgentPendingActionRow>())!,
      );

      if (latest.status === "executed") {
        const runRow = await db
          .prepare("SELECT * FROM agent_runs WHERE id = ? LIMIT 1")
          .bind(latest.run_id)
          .first<AgentRunRow>();
        return {
          idempotentReplay: true,
          action: mapPendingActionRow(latest),
          result: latest.result_json
            ? safeJsonParse<Record<string, unknown>>(latest.result_json, {})
            : null,
          run: mapRunRow(runRow!),
          shouldResumeRun: false,
        };
      }
      if (latest.status === "expired") {
        throw new AgentRuntimeError(410, "ACTION_EXPIRED", "该待确认操作已超过有效期限，禁止执行。", {
          action: mapPendingActionRow(latest),
        });
      }
      throw new AgentRuntimeError(
        409,
        "ACTION_ALREADY_PROCESSING",
        "该操作已被并发确认或状态已变更，已拦截重复执行。",
        { idempotentReplay: true, action: mapPendingActionRow(latest) },
      );
    }

    // 4. Lock acquired! Execute the real business write tool with confirmed: true
    const execResult = await this.toolRegistry.execute(
      toolDef.name,
      schemaCheck.value,
      {
        user,
        db: this.db,
        bucket: this.bucket,
        services: this.services,
        confirmed: true,
        confirmationToken: actionRow.idempotency_key,
        locale: user.preferredLocale ?? "zh-CN",
      },
    );

    const finishedIso = new Date().toISOString();

    if (!execResult.ok) {
      await db
        .prepare(
          `UPDATE agent_pending_actions
           SET status = 'failed',
               error_message = ?,
               result_json = ?,
               updated_at = ?
           WHERE id = ?`,
        )
        .bind(
          execResult.card.summary,
          JSON.stringify(execResult.card),
          finishedIso,
          actionId,
        )
        .run();

      await this.writeAuditLog({
        schoolId: user.schoolId,
        actorUserId: user.id,
        actorRole: user.role,
        sessionId: actionRow.session_id,
        runId: actionRow.run_id,
        pendingActionId: actionId,
        toolName: toolDef.name,
        riskLevel: actionRow.risk_level,
        decision: "execution_failed",
        paramsBefore: paramsSnapshot,
        paramsAfter: schemaCheck.value,
        outcomeStatus: "error",
        errorCode: execResult.card.errorCode ?? "TOOL_EXECUTION_FAILED",
        errorMessage: execResult.card.summary,
        idempotencyKey: actionRow.idempotency_key,
      });

      await this.appendStep(actionRow.run_id, "error", `确认后执行失败：${toolDef.name}`, {
        actionId,
        errorCode: execResult.card.errorCode ?? "TOOL_EXECUTION_FAILED",
        message: execResult.card.summary,
      });

      await db
        .prepare(
          `UPDATE agent_runs
           SET status = 'failed',
               error_code = ?,
               error_message = ?,
               completed_at = ?,
               updated_at = ?
           WHERE id = ?`,
        )
        .bind(
          execResult.card.errorCode ?? "TOOL_EXECUTION_FAILED",
          execResult.card.summary,
          finishedIso,
          finishedIso,
          actionRow.run_id,
        )
        .run();

      const statusCode = execResult.card.errorCode === "FORBIDDEN" ? 403 : 422;
      throw new AgentRuntimeError(
        statusCode,
        execResult.card.errorCode ?? "TOOL_EXECUTION_FAILED",
        execResult.card.summary,
      );
    }

    // Success: mark action executed, write audit log, append steps, and prepare run for resumption
    await db
      .prepare(
        `UPDATE agent_pending_actions
         SET status = 'executed',
             executed_at = ?,
             result_json = ?,
             updated_at = ?
         WHERE id = ?`,
      )
      .bind(finishedIso, JSON.stringify(execResult.card), finishedIso, actionId)
      .run();

    await this.writeAuditLog({
      schoolId: user.schoolId,
      actorUserId: user.id,
      actorRole: user.role,
      sessionId: actionRow.session_id,
      runId: actionRow.run_id,
      pendingActionId: actionId,
      toolName: toolDef.name,
      riskLevel: actionRow.risk_level,
      decision: "confirmed",
      paramsBefore: paramsSnapshot,
      paramsAfter: schemaCheck.value,
      outcomeStatus: "ok",
      idempotencyKey: actionRow.idempotency_key,
    });

    await this.appendStep(actionRow.run_id, "action_confirmed", `已确认并执行：${toolDef.name}`, {
      actionId,
      toolName: toolDef.name,
      changedFields: mergeRes.changedFields,
      idempotencyKey: actionRow.idempotency_key,
    });

    await this.appendStep(actionRow.run_id, "tool_result", execResult.card.title, {
      toolCallId: actionRow.tool_call_id,
      toolName: toolDef.name,
      ok: true,
      summary: execResult.card.summary,
    });

    await this.appendStep(actionRow.run_id, "result_card", execResult.card.title, {
      card: execResult.card,
    });

    // Append tool result into run's conversation messages & cards so background resume can finish cleanly
    const runRow = (await db
      .prepare("SELECT * FROM agent_runs WHERE id = ? LIMIT 1")
      .bind(actionRow.run_id)
      .first<AgentRunRow>())!;

    const messages = safeJsonParse<AIMessage[]>(runRow.messages_json, []);
    messages.push({
      role: "tool",
      toolCallId: actionRow.tool_call_id || actionId,
      toolName: toolDef.name,
      content: execResult.llmSummary,
    });

    const cards = safeJsonParse<Record<string, unknown>[]>(runRow.result_cards_json, []);
    cards.push(execResult.card as unknown as Record<string, unknown>);

    await db
      .prepare(
        `UPDATE agent_runs
         SET status = 'running',
             messages_json = ?,
             result_cards_json = ?,
             heartbeat_at = ?,
             updated_at = ?
         WHERE id = ?`,
      )
      .bind(
        JSON.stringify(messages),
        JSON.stringify(cards),
        finishedIso,
        finishedIso,
        actionRow.run_id,
      )
      .run();

    const updatedAction = (await db
      .prepare("SELECT * FROM agent_pending_actions WHERE id = ? LIMIT 1")
      .bind(actionId)
      .first<AgentPendingActionRow>())!;
    const updatedRun = (await db
      .prepare("SELECT * FROM agent_runs WHERE id = ? LIMIT 1")
      .bind(actionRow.run_id)
      .first<AgentRunRow>())!;

    return {
      idempotentReplay: false,
      action: mapPendingActionRow(updatedAction),
      result: execResult.card as unknown as Record<string, unknown>,
      run: mapRunRow(updatedRun),
      shouldResumeRun: true,
    };
  }

  async cancelAction(
    user: AuthUser,
    actionId: string,
    input: CancelAgentActionRequest = {},
  ): Promise<CancelActionOutcome> {
    const db = this.requireDb();
    let actionRow = await this.assertActionOwnership(user, actionId);
    actionRow = await this.expireSinglePendingActionIfNeeded(actionRow);

    if (actionRow.status === "expired") {
      throw new AgentRuntimeError(
        410,
        "ACTION_EXPIRED",
        "该待确认操作已超过有效期限。",
        { action: mapPendingActionRow(actionRow) },
      );
    }

    if (actionRow.status === "rejected") {
      const runRow = (await db
        .prepare("SELECT * FROM agent_runs WHERE id = ? LIMIT 1")
        .bind(actionRow.run_id)
        .first<AgentRunRow>())!;
      return {
        idempotentReplay: true,
        action: mapPendingActionRow(actionRow),
        run: mapRunRow(runRow),
      };
    }

    if (actionRow.status !== "pending") {
      throw new AgentRuntimeError(
        409,
        "ACTION_ALREADY_CONFIRMED",
        "该操作已被确认或已完成，无法取消。",
        { action: mapPendingActionRow(actionRow) },
      );
    }

    const nowIso = new Date().toISOString();
    const reason = (input.reason || "").trim() || "用户主动取消了该高风险操作。";

    const upd = await db
      .prepare(
        `UPDATE agent_pending_actions
         SET status = 'rejected',
             decided_by = ?,
             decided_at = ?,
             error_message = ?,
             updated_at = ?
         WHERE id = ? AND actor_user_id = ? AND school_id = ? AND status = 'pending'`,
      )
      .bind(user.id, nowIso, reason, nowIso, actionId, user.id, user.schoolId)
      .run();

    if (Number(upd.meta.changes ?? 0) === 0) {
      const latest = (await db
        .prepare("SELECT * FROM agent_pending_actions WHERE id = ? LIMIT 1")
        .bind(actionId)
        .first<AgentPendingActionRow>())!;
      throw new AgentRuntimeError(
        409,
        "ACTION_STATE_CONFLICT",
        "操作状态已变更，无法取消。",
        { action: mapPendingActionRow(latest) },
      );
    }

    await this.writeAuditLog({
      schoolId: user.schoolId,
      actorUserId: user.id,
      actorRole: user.role,
      sessionId: actionRow.session_id,
      runId: actionRow.run_id,
      pendingActionId: actionId,
      toolName: actionRow.tool_name,
      riskLevel: actionRow.risk_level,
      decision: "rejected",
      paramsBefore: safeJsonParse<Record<string, unknown>>(actionRow.params_snapshot_json, {}),
      outcomeStatus: "rejected",
      errorMessage: reason,
      idempotencyKey: actionRow.idempotency_key,
    });

    await this.appendStep(actionRow.run_id, "action_cancelled", `已取消操作：${actionRow.tool_name}`, {
      actionId,
      toolName: actionRow.tool_name,
      reason,
    });

    await db
      .prepare(
        `UPDATE agent_runs
         SET status = 'cancelled',
             final_output = ?,
             completed_at = ?,
             heartbeat_at = ?,
             updated_at = ?
         WHERE id = ? AND status = 'awaiting_confirmation'`,
      )
      .bind(`已根据您的指示取消操作（${reason}），未对业务数据进行任何修改。`, nowIso, nowIso, nowIso, actionRow.run_id)
      .run();

    await this.appendStep(actionRow.run_id, "status_change", "任务已终止", {
      status: "cancelled",
      reason,
    });

    const updatedAction = (await db
      .prepare("SELECT * FROM agent_pending_actions WHERE id = ? LIMIT 1")
      .bind(actionId)
      .first<AgentPendingActionRow>())!;
    const updatedRun = (await db
      .prepare("SELECT * FROM agent_runs WHERE id = ? LIMIT 1")
      .bind(actionRow.run_id)
      .first<AgentRunRow>())!;

    return {
      idempotentReplay: false,
      action: mapPendingActionRow(updatedAction),
      run: mapRunRow(updatedRun),
    };
  }

  async listAuditLogs(
    user: AuthUser,
    options?: { runId?: string; pendingActionId?: string; limit?: number },
  ): Promise<AgentAuditLogItem[]> {
    const db = this.requireDb();
    const limit = Math.min(100, Math.max(1, Number(options?.limit ?? 30)));
    const conditions = ["school_id = ?"];
    const params: unknown[] = [user.schoolId];

    // Non-admin users may only view their own audit trail
    if (user.role !== "admin") {
      conditions.push("actor_user_id = ?");
      params.push(user.id);
    }
    if (options?.runId?.trim()) {
      conditions.push("run_id = ?");
      params.push(options.runId.trim());
    }
    if (options?.pendingActionId?.trim()) {
      conditions.push("pending_action_id = ?");
      params.push(options.pendingActionId.trim());
    }

    const res = await db
      .prepare(
        `SELECT * FROM agent_audit_logs
         WHERE ${conditions.join(" AND ")}
         ORDER BY created_at DESC
         LIMIT ?`,
      )
      .bind(...params, limit)
      .all<AgentAuditLogRow>();

    return (res.results ?? []).map(mapAuditLogRow);
  }
}
