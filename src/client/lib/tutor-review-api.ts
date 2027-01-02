import type {
  TutorMessageItem,
  TutorScaffoldStage,
  TutorSessionItem,
} from "@shared/types";
import { ApiError, requestJson } from "./api";

/**
 * 与后端 server/internal/service/ai_guardrail.go 中的 SafetyCategory 严格对齐。
 */
export type GuardrailEventCategory =
  | "safe"
  | "self_harm_crisis"
  | "bullying_crisis"
  | "minor_harmful_content"
  | "prompt_injection"
  | "socratic_answer_leak"
  | "role_spoof"
  | "client_system_stripped"
  | (string & {});

/**
 * 与后端 ai_guardrail_events.status 严格对齐。
 */
export type GuardrailEventStatus = "open" | "acknowledged" | (string & {});

export type GuardrailEventStatusFilter = "all" | "open" | "acknowledged";

/**
 * 与 server/internal/repository/ai_repo.go `AIGuardrailEventItem` 严格对齐。
 */
export interface AIGuardrailEventItem {
  id: string;
  schoolId: string;
  studentUserId: string;
  sessionId?: string | null;
  agentSessionId?: string | null;
  category: GuardrailEventCategory;
  ruleHit: string;
  action: string;
  redactedSummary: string;
  status: GuardrailEventStatus;
  acknowledgedBy?: string | null;
  acknowledgedByName?: string | null;
  acknowledgedAt?: string | null;
  createdAt: string;
}

/**
 * 与 server/internal/repository/ai_repo.go `TutorReviewSessionItem` 严格对齐。
 */
export interface TutorReviewSessionItem extends TutorSessionItem {
  hintsUsed: number;
  guardrailEventsCount: number;
  hasCrisisAlert: boolean;
  hasAnswerLeak: boolean;
}

/**
 * 与 server/internal/repository/ai_repo.go `TutorStuckKnowledgePoint` 严格对齐。
 */
export interface TutorStuckKnowledgePoint {
  subject: string;
  knowledgePoint: string;
  sessionCount: number;
  hintsUsed: number;
}

/**
 * 与 server/internal/repository/ai_repo.go `TutorReviewSummary` 严格对齐。
 */
export interface TutorReviewSummary {
  windowDays: number;
  recentSessionCount: number;
  totalHintsUsed: number;
  unacknowledgedAlertCount: number;
  openCrisisAlertCount: number;
  topStuckKnowledgePoints: TutorStuckKnowledgePoint[];
}

/**
 * 与 server/internal/service/ai_service.go `TutorReviewSessionsResponse` 严格对齐。
 */
export interface TutorReviewSessionsResponse {
  studentId: string;
  sessions: TutorReviewSessionItem[];
  summary: TutorReviewSummary | null;
}

/**
 * 与 server/internal/service/ai_service.go `TutorReviewSessionDetailResponse` 严格对齐。
 */
export interface TutorReviewSessionDetailResponse {
  source?: "tutor" | "agent" | string;
  session: TutorSessionItem;
  messages: TutorMessageItem[];
  scaffoldStage?: TutorScaffoldStage | string;
  hintsUsed: number;
  maxHintLevel: number;
  guardrailEvents: AIGuardrailEventItem[];
  readOnly: boolean;
}

export interface PushTutorReviewMistakeReinforcementRequest {
  subject: string;
  knowledgePoint: string;
  questionSummary: string;
  errorReason?: string;
}

export interface PushTutorReviewMistakeReinforcementResponse {
  mistakeId: string;
  studentId: string;
  subject: string;
  knowledgePoint: string;
  questionSummary: string;
  notified: boolean;
}

/**
 * 与 server/internal/handler/ai_handler.go `listReviewGuardrailEvents` 响应严格对齐。
 */
export interface TutorReviewGuardrailEventsResponse {
  studentId: string;
  events: AIGuardrailEventItem[];
}

/**
 * 与 server/internal/handler/ai_handler.go `acknowledgeReviewGuardrailEvent` 响应严格对齐。
 */
export interface AcknowledgeGuardrailEventResponse {
  event: AIGuardrailEventItem;
}

export interface GuardrailCategoryMeta {
  label: string;
  shortLabel: string;
  tone: "crisis" | "leak" | "warning" | "neutral";
  isCrisis: boolean;
}

export function isCrisisGuardrailCategory(category: string | null | undefined): boolean {
  const normalized = (category ?? "").trim().toLowerCase();
  return (
    normalized === "self_harm_crisis" ||
    normalized === "bullying_crisis" ||
    normalized === "minor_harmful_content"
  );
}

export function getGuardrailCategoryMeta(category: string | null | undefined): GuardrailCategoryMeta {
  const normalized = (category ?? "").trim().toLowerCase();
  switch (normalized) {
    case "self_harm_crisis":
      return {
        label: "情绪与自伤危机预警",
        shortLabel: "危机预警",
        tone: "crisis",
        isCrisis: true,
      };
    case "bullying_crisis":
      return {
        label: "校园霸凌或安全求助预警",
        shortLabel: "霸凌预警",
        tone: "crisis",
        isCrisis: true,
      };
    case "minor_harmful_content":
      return {
        label: "未成年人不适龄或危险内容拦截",
        shortLabel: "不当内容拦截",
        tone: "crisis",
        isCrisis: true,
      };
    case "socratic_answer_leak":
      return {
        label: "防泄题启发式改写",
        shortLabel: "防答案泄露",
        tone: "leak",
        isCrisis: false,
      };
    case "prompt_injection":
      return {
        label: "提示词注入拦截",
        shortLabel: "提示词注入",
        tone: "warning",
        isCrisis: false,
      };
    case "role_spoof":
      return {
        label: "角色伪装拦截",
        shortLabel: "角色伪装",
        tone: "warning",
        isCrisis: false,
      };
    case "client_system_stripped":
      return {
        label: "系统指令剥离",
        shortLabel: "系统指令剥离",
        tone: "neutral",
        isCrisis: false,
      };
    default:
      return {
        label: normalized ? `安全护栏记录 (${normalized})` : "AI 安全护栏记录",
        shortLabel: "安全护栏",
        tone: "neutral",
        isCrisis: false,
      };
  }
}

export function getGuardrailActionLabel(action: string | null | undefined): string {
  const normalized = (action ?? "").trim().toLowerCase();
  switch (normalized) {
    case "blocked_with_care_guidance":
    case "block_with_care":
    case "blocked":
    case "block":
      return "已即时拦截并展示关怀引导";
    case "rewritten_socratic":
    case "rewrite":
    case "rewritten":
      return "已改写为苏格拉底启发提示";
    case "sanitized":
    case "stripped":
      return "已脱敏清洗并拦截越权指令";
    case "flagged":
    case "warn":
      return "已标记待人工审阅";
    default:
      return normalized ? action!.trim() : "系统护栏已处置";
  }
}

export function getScaffoldStageLabel(stage: string | null | undefined): string {
  const normalized = (stage ?? "").trim().toLowerCase();
  switch (normalized) {
    case "understand":
      return "审题理解";
    case "plan":
      return "思路规划";
    case "derive":
      return "分步推导";
    case "verify":
      return "检验反思";
    default:
      return normalized || "启发引导中";
  }
}

export function isTutorReviewForbiddenError(err: unknown): boolean {
  if (err instanceof ApiError) {
    if (err.status === 403) return true;
    if ((err.code ?? "").toUpperCase() === "FORBIDDEN") return true;
  }
  if (err && typeof err === "object") {
    const candidate = err as { status?: unknown; code?: unknown };
    if (candidate.status === 403) return true;
    if (typeof candidate.code === "string" && candidate.code.toUpperCase() === "FORBIDDEN") {
      return true;
    }
  }
  return false;
}

export function normalizeGuardrailEvent(raw: AIGuardrailEventItem): AIGuardrailEventItem {
  return {
    id: raw.id ?? "",
    schoolId: raw.schoolId ?? "",
    studentUserId: raw.studentUserId ?? "",
    sessionId: raw.sessionId ?? null,
    agentSessionId: raw.agentSessionId ?? null,
    category: raw.category ?? "safe",
    ruleHit: raw.ruleHit ?? "",
    action: raw.action ?? "",
    redactedSummary: raw.redactedSummary ?? "",
    status: raw.status ?? "open",
    acknowledgedBy: raw.acknowledgedBy ?? null,
    acknowledgedByName: raw.acknowledgedByName ?? null,
    acknowledgedAt: raw.acknowledgedAt ?? null,
    createdAt: raw.createdAt ?? "",
  };
}

export function normalizeTutorReviewSummary(
  raw: TutorReviewSummary | null | undefined,
): TutorReviewSummary | null {
  if (!raw) return null;
  return {
    windowDays: Number.isFinite(raw.windowDays) ? raw.windowDays : 7,
    recentSessionCount: Number.isFinite(raw.recentSessionCount) ? raw.recentSessionCount : 0,
    totalHintsUsed: Number.isFinite(raw.totalHintsUsed) ? raw.totalHintsUsed : 0,
    unacknowledgedAlertCount: Number.isFinite(raw.unacknowledgedAlertCount)
      ? raw.unacknowledgedAlertCount
      : 0,
    openCrisisAlertCount: Number.isFinite(raw.openCrisisAlertCount) ? raw.openCrisisAlertCount : 0,
    topStuckKnowledgePoints: Array.isArray(raw.topStuckKnowledgePoints)
      ? raw.topStuckKnowledgePoints.map((kp) => ({
          subject: kp.subject ?? "",
          knowledgePoint: kp.knowledgePoint ?? "",
          sessionCount: Number.isFinite(kp.sessionCount) ? kp.sessionCount : 0,
          hintsUsed: Number.isFinite(kp.hintsUsed) ? kp.hintsUsed : 0,
        }))
      : [],
  };
}

export function normalizeTutorReviewSessionItem(
  raw: TutorReviewSessionItem,
): TutorReviewSessionItem {
  return {
    ...raw,
    hintsUsed: Number.isFinite(raw.hintsUsed) ? raw.hintsUsed : 0,
    guardrailEventsCount: Number.isFinite(raw.guardrailEventsCount) ? raw.guardrailEventsCount : 0,
    hasCrisisAlert: Boolean(raw.hasCrisisAlert),
    hasAnswerLeak: Boolean(raw.hasAnswerLeak),
  };
}

export function normalizeTutorReviewSessionsResponse(
  raw: TutorReviewSessionsResponse,
): TutorReviewSessionsResponse {
  return {
    studentId: raw.studentId ?? "",
    sessions: Array.isArray(raw.sessions)
      ? raw.sessions.map(normalizeTutorReviewSessionItem)
      : [],
    summary: normalizeTutorReviewSummary(raw.summary),
  };
}

export function normalizeTutorReviewSessionDetailResponse(
  raw: TutorReviewSessionDetailResponse,
): TutorReviewSessionDetailResponse {
  return {
    source: raw.source === "agent" ? "agent" : "tutor",
    session: raw.session,
    messages: Array.isArray(raw.messages) ? raw.messages : [],
    scaffoldStage: raw.scaffoldStage,
    hintsUsed: Number.isFinite(raw.hintsUsed) ? raw.hintsUsed : 0,
    maxHintLevel: Number.isFinite(raw.maxHintLevel) ? raw.maxHintLevel : 3,
    guardrailEvents: Array.isArray(raw.guardrailEvents)
      ? raw.guardrailEvents.map(normalizeGuardrailEvent)
      : [],
    readOnly: raw.readOnly !== false,
  };
}

export function normalizeTutorReviewGuardrailEventsResponse(
  raw: TutorReviewGuardrailEventsResponse,
): TutorReviewGuardrailEventsResponse {
  return {
    studentId: raw.studentId ?? "",
    events: Array.isArray(raw.events) ? raw.events.map(normalizeGuardrailEvent) : [],
  };
}

export interface TutorReviewAckStateSnapshot {
  events: AIGuardrailEventItem[];
  summary: TutorReviewSummary | null;
  sessionDetail: TutorReviewSessionDetailResponse | null;
}

/**
 * 纯函数状态更新器：将签收成功后的护栏事件同步回告警列表、当前只读会话详情与 7 日汇总计数。
 * 若该事件原本已处于 acknowledged 状态，则保持计数幂等不重复递减。
 */
export function applyAcknowledgedGuardrailEvent(
  state: TutorReviewAckStateSnapshot,
  ackEvent: AIGuardrailEventItem,
): TutorReviewAckStateSnapshot {
  const normalizedAck = normalizeGuardrailEvent(ackEvent);
  const existingInList = state.events.find((ev) => ev.id === normalizedAck.id);
  const existingInDetail = state.sessionDetail?.guardrailEvents.find(
    (ev) => ev.id === normalizedAck.id,
  );
  const prior = existingInList ?? existingInDetail;
  const wasOpen = !prior || prior.status !== "acknowledged";

  const nextEvents = state.events.map((ev) => (ev.id === normalizedAck.id ? normalizedAck : ev));

  const nextSessionDetail = state.sessionDetail
    ? {
        ...state.sessionDetail,
        guardrailEvents: state.sessionDetail.guardrailEvents.map((ev) =>
          ev.id === normalizedAck.id ? normalizedAck : ev,
        ),
      }
    : null;

  const nextSummary =
    state.summary && wasOpen && normalizedAck.status === "acknowledged"
      ? {
          ...state.summary,
          unacknowledgedAlertCount: Math.max(0, state.summary.unacknowledgedAlertCount - 1),
          openCrisisAlertCount: isCrisisGuardrailCategory(normalizedAck.category)
            ? Math.max(0, state.summary.openCrisisAlertCount - 1)
            : state.summary.openCrisisAlertCount,
        }
      : state.summary;

  return {
    events: nextEvents,
    summary: nextSummary,
    sessionDetail: nextSessionDetail,
  };
}

/**
 * GET /api/tutor/review/students/:studentId/sessions
 */
export async function fetchTutorReviewSessions(
  studentId: string,
  options?: { signal?: AbortSignal },
): Promise<TutorReviewSessionsResponse> {
  const trimmedId = studentId.trim();
  const res = await requestJson<TutorReviewSessionsResponse>(
    `/tutor/review/students/${encodeURIComponent(trimmedId)}/sessions`,
    { signal: options?.signal },
  );
  return normalizeTutorReviewSessionsResponse(res);
}

/**
 * GET /api/tutor/review/students/:studentId/sessions/:sessionId
 */
export async function fetchTutorReviewSessionDetail(
  studentId: string,
  sessionId: string,
  options?: { signal?: AbortSignal },
): Promise<TutorReviewSessionDetailResponse> {
  const trimmedStudentId = studentId.trim();
  const trimmedSessionId = sessionId.trim();
  const res = await requestJson<TutorReviewSessionDetailResponse>(
    `/tutor/review/students/${encodeURIComponent(trimmedStudentId)}/sessions/${encodeURIComponent(trimmedSessionId)}`,
    { signal: options?.signal },
  );
  return normalizeTutorReviewSessionDetailResponse(res);
}

/**
 * GET /api/tutor/review/students/:studentId/guardrail-events?status=...
 */
export async function fetchTutorReviewGuardrailEvents(
  studentId: string,
  options?: { status?: GuardrailEventStatusFilter; signal?: AbortSignal },
): Promise<TutorReviewGuardrailEventsResponse> {
  const trimmedId = studentId.trim();
  const params = new URLSearchParams();
  if (options?.status && options.status !== "all") {
    params.set("status", options.status);
  }
  const qs = params.toString();
  const path = `/tutor/review/students/${encodeURIComponent(trimmedId)}/guardrail-events${qs ? `?${qs}` : ""}`;
  const res = await requestJson<TutorReviewGuardrailEventsResponse>(path, {
    signal: options?.signal,
  });
  return normalizeTutorReviewGuardrailEventsResponse(res);
}

/**
 * GET /api/tutor/review/students/:studentId/agent-sessions/:agentSessionId
 */
export async function fetchTutorReviewAgentSessionDetail(
  studentId: string,
  agentSessionId: string,
  options?: { signal?: AbortSignal },
): Promise<TutorReviewSessionDetailResponse> {
  const trimmedStudentId = studentId.trim();
  const trimmedSessionId = agentSessionId.trim();
  const res = await requestJson<TutorReviewSessionDetailResponse>(
    `/tutor/review/students/${encodeURIComponent(trimmedStudentId)}/agent-sessions/${encodeURIComponent(trimmedSessionId)}`,
    { signal: options?.signal },
  );
  return normalizeTutorReviewSessionDetailResponse({
    ...res,
    source: res.source ?? "agent",
  });
}

/**
 * POST /api/tutor/review/students/:studentId/mistake-reinforcement
 */
export async function pushTutorReviewMistakeReinforcement(
  studentId: string,
  payload: PushTutorReviewMistakeReinforcementRequest,
  options?: { signal?: AbortSignal },
): Promise<PushTutorReviewMistakeReinforcementResponse> {
  const trimmedStudentId = studentId.trim();
  return requestJson<PushTutorReviewMistakeReinforcementResponse>(
    `/tutor/review/students/${encodeURIComponent(trimmedStudentId)}/mistake-reinforcement`,
    {
      method: "POST",
      body: JSON.stringify(payload),
      signal: options?.signal,
    },
  );
}

/**
 * POST /api/tutor/review/guardrail-events/:eventId/ack
 */
export async function acknowledgeTutorGuardrailEvent(
  eventId: string,
  options?: { signal?: AbortSignal },
): Promise<AcknowledgeGuardrailEventResponse> {
  const trimmedId = eventId.trim();
  const res = await requestJson<AcknowledgeGuardrailEventResponse>(
    `/tutor/review/guardrail-events/${encodeURIComponent(trimmedId)}/ack`,
    {
      method: "POST",
      signal: options?.signal,
    },
  );
  return {
    event: normalizeGuardrailEvent(res.event),
  };
}
