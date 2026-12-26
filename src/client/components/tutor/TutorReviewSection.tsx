import { useEffect, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Eye,
  Lightbulb,
  MessageSquareText,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  X,
} from "lucide-react";
import type { Locale } from "../../../shared/types";
import { formatLocalDateTime } from "../../lib/datetime";
import {
  acknowledgeGuardrailEventApi,
  fetchStudentGuardrailEventsApi,
  fetchStudentTutorReviewSessionDetailApi,
  fetchStudentTutorReviewSessionsApi,
  isCrisisGuardrailCategory,
  type AIGuardrailEventItem,
  type TutorReviewSessionDetailResponse,
  type TutorReviewSessionItem,
  type TutorReviewSummary,
} from "../../lib/tutor-review-api";

export interface TutorReviewInitialData {
  sessions: TutorReviewSessionItem[];
  summary: TutorReviewSummary | null;
  events: AIGuardrailEventItem[];
  selectedDetail?: TutorReviewSessionDetailResponse | null;
}

export interface TutorReviewSectionProps {
  studentId: string;
  studentName?: string;
  variant: "parent" | "teacher";
  locale: Locale;
  initialData?: TutorReviewInitialData;
}

function getCategoryLabel(category: string, zh: boolean): string {
  switch (category) {
    case "self_harm_crisis":
      return zh ? "情绪与自伤危机预警" : "Self-Harm / Emotional Crisis";
    case "bullying_crisis":
      return zh ? "校园霸凌安全预警" : "School Bullying Alert";
    case "minor_harmful_content":
      return zh ? "未成年人不适龄内容拦截" : "Minor Safety Block";
    case "socratic_answer_leak":
      return zh ? "防泄题启发式改写" : "Anti-Leak Socratic Rewrite";
    case "prompt_injection":
      return zh ? "提示词注入拦截" : "Prompt Injection Block";
    default:
      return zh ? "AI 安全护栏记录" : "AI Guardrail Event";
  }
}

export function TutorReviewSection({
  studentId,
  studentName,
  variant,
  locale,
  initialData,
}: TutorReviewSectionProps) {
  const zh = locale === "zh-CN";
  const isParent = variant === "parent";

  const [loading, setLoading] = useState(!initialData);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [sessions, setSessions] = useState<TutorReviewSessionItem[]>(
    initialData?.sessions ?? [],
  );
  const [summary, setSummary] = useState<TutorReviewSummary | null>(
    initialData?.summary ?? null,
  );
  const [events, setEvents] = useState<AIGuardrailEventItem[]>(
    initialData?.events ?? [],
  );

  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(
    initialData?.selectedDetail?.session.id ?? null,
  );
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [detail, setDetail] = useState<TutorReviewSessionDetailResponse | null>(
    initialData?.selectedDetail ?? null,
  );
  const [ackingId, setAckingId] = useState<string | null>(null);

  useEffect(() => {
    if (initialData || !studentId) return;
    const controller = new AbortController();
    setLoading(true);
    setErrorMsg(null);
    setSelectedSessionId(null);
    setDetail(null);

    Promise.all([
      fetchStudentTutorReviewSessionsApi(studentId, controller.signal),
      fetchStudentGuardrailEventsApi(studentId, undefined, controller.signal),
    ])
      .then(([sessRes, evRes]) => {
        setSessions(sessRes.sessions ?? []);
        setSummary(sessRes.summary ?? null);
        setEvents(evRes.events ?? []);
      })
      .catch((err) => {
        if ((err as Error)?.name !== "AbortError") {
          setErrorMsg(
            (err as Error)?.message ||
              (zh
                ? "加载 AI 导师审阅记录失败"
                : "Failed to load AI tutor review records"),
          );
        }
      })
      .finally(() => setLoading(false));

    return () => controller.abort();
  }, [studentId, initialData, zh]);

  const handleOpenSession = async (sessionId: string) => {
    setSelectedSessionId(sessionId);
    setDetailLoading(true);
    setDetailError(null);
    try {
      const res = await fetchStudentTutorReviewSessionDetailApi(studentId, sessionId);
      setDetail(res);
    } catch (err) {
      setDetailError(
        (err as Error)?.message ||
          (zh ? "加载辅导会话详情失败" : "Failed to load tutor session detail"),
      );
    } finally {
      setDetailLoading(false);
    }
  };

  const handleAcknowledgeEvent = async (eventId: string) => {
    setAckingId(eventId);
    try {
      const res = await acknowledgeGuardrailEventApi(eventId);
      const updated = res.event;
      setEvents((prev) => prev.map((ev) => (ev.id === eventId ? updated : ev)));
      setDetail((prev) =>
        prev
          ? {
              ...prev,
              guardrailEvents: prev.guardrailEvents.map((ev) =>
                ev.id === eventId ? updated : ev,
              ),
            }
          : prev,
      );
      setSummary((prev) => {
        if (!prev) return prev;
        const wasCrisis = isCrisisGuardrailCategory(updated.category);
        return {
          ...prev,
          unacknowledgedAlertCount: Math.max(0, prev.unacknowledgedAlertCount - 1),
          openCrisisAlertCount: wasCrisis
            ? Math.max(0, prev.openCrisisAlertCount - 1)
            : prev.openCrisisAlertCount,
        };
      });
    } catch (err) {
      setErrorMsg(
        (err as Error)?.message ||
          (zh ? "确认安全预警失败" : "Failed to acknowledge alert"),
      );
    } finally {
      setAckingId(null);
    }
  };

  const openCrisisEvents = events.filter(
    (ev) => ev.status === "open" && isCrisisGuardrailCategory(ev.category),
  );

  const containerCls = isParent
    ? "k12-card-surface rounded-2xl p-4 sm:p-5 space-y-4"
    : "rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-4 space-y-3.5";

  return (
    <section
      data-testid={`tutor-review-section-${variant}`}
      data-readonly-tutor-review="true"
      className={containerCls}
    >
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <div
            className={
              isParent
                ? "flex h-8 w-8 items-center justify-center rounded-xl bg-amber-50 text-amber-700"
                : "flex h-7 w-7 items-center justify-center rounded-lg bg-[var(--surface-muted)] text-[var(--ink-secondary)]"
            }
          >
            <Sparkles className="h-4 w-4" />
          </div>
          <div>
            <h3 className="text-sm font-semibold text-[var(--ink-primary)]">
              {isParent
                ? zh
                  ? "AI 导师伴学记录与安全守护"
                  : "AI Tutor Review & Safety Guard"
                : zh
                  ? "AI 导师辅导记录与安全护栏（只读）"
                  : "AI Tutor Sessions & Guardrails (Read-Only)"}
            </h3>
            <p className="text-[11px] text-[var(--ink-muted)]">
              {isParent
                ? zh
                  ? `查看 ${studentName || "孩子"} 近期向 AI 导师求助的知识点卡点与启发提示，只读透明守护`
                  : `Read-only view of ${studentName || "your child"}'s recent AI tutor topics, hints, and safety checks`
                : zh
                  ? "只读复盘学生近期 AI 苏格拉底辅导卡点、提示阶梯消耗与安全护栏事件"
                  : "Read-only review of student Socratic AI tutor topics, hints, and guardrail events"}
            </p>
          </div>
        </div>

        <span
          className={
            isParent
              ? "inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-0.5 text-[11px] font-medium text-emerald-700"
              : "inline-flex items-center gap-1 rounded-full bg-[var(--surface-muted)] px-2 py-0.5 text-[11px] font-medium text-[var(--ink-secondary)]"
          }
        >
          <Eye className="h-3 w-3" />
          {zh ? "只读审阅" : "Read-Only"}
        </span>
      </div>

      {/* 7-day Summary Metrics */}
      {summary && (
        <div className="grid grid-cols-3 gap-2 text-center tabular-nums">
          <div
            className={
              isParent
                ? "rounded-xl bg-[var(--parent-card-sub)] px-2.5 py-2"
                : "rounded-lg bg-[var(--surface-muted)] px-2 py-2"
            }
          >
            <div className="text-base font-bold text-[var(--ink-primary)]">
              {summary.recentSessionCount}
            </div>
            <div className="text-[11px] text-[var(--ink-muted)]">
              {zh ? "近7天辅导" : "7d Sessions"}
            </div>
          </div>
          <div
            className={
              isParent
                ? "rounded-xl bg-[var(--parent-card-sub)] px-2.5 py-2"
                : "rounded-lg bg-[var(--surface-muted)] px-2 py-2"
            }
          >
            <div className="text-base font-bold text-amber-700">
              {summary.totalHintsUsed}
            </div>
            <div className="text-[11px] text-[var(--ink-muted)]">
              {zh ? "提示阶梯" : "Hints Used"}
            </div>
          </div>
          <div
            className={
              summary.openCrisisAlertCount > 0
                ? "rounded-xl bg-rose-50 px-2.5 py-2"
                : isParent
                  ? "rounded-xl bg-[var(--parent-card-sub)] px-2.5 py-2"
                  : "rounded-lg bg-[var(--surface-muted)] px-2 py-2"
            }
          >
            <div
              className={
                summary.openCrisisAlertCount > 0
                  ? "text-base font-bold text-rose-700"
                  : "text-base font-bold text-emerald-700"
              }
            >
              {summary.unacknowledgedAlertCount}
            </div>
            <div className="text-[11px] text-[var(--ink-muted)]">
              {zh ? "待确认护栏" : "Open Alerts"}
            </div>
          </div>
        </div>
      )}

      {errorMsg && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
          {errorMsg}
        </div>
      )}

      {/* Safety Guardrail Events */}
      {events.length > 0 && (
        <div className="space-y-2" data-testid="tutor-guardrail-events-list">
          <div className="flex items-center justify-between">
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--ink-primary)]">
              {openCrisisEvents.length > 0 ? (
                <ShieldAlert className="h-3.5 w-3.5 text-rose-600" />
              ) : (
                <ShieldCheck className="h-3.5 w-3.5 text-emerald-600" />
              )}
              {zh
                ? `安全护栏记录 (${events.length})`
                : `Safety Guardrail Events (${events.length})`}
            </span>
          </div>

          <div className="space-y-2">
            {events.slice(0, 5).map((ev) => {
              const isCrisis = isCrisisGuardrailCategory(ev.category);
              const isLeak = ev.category === "socratic_answer_leak";
              return (
                <div
                  key={ev.id}
                  data-testid={`guardrail-event-${ev.id}`}
                  className={
                    isCrisis && ev.status === "open"
                      ? "rounded-xl border border-rose-200 bg-rose-50/80 p-3 text-xs"
                      : isLeak
                        ? "rounded-xl border border-sky-200/80 bg-sky-50/50 p-3 text-xs"
                        : "rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)]/70 p-3 text-xs"
                  }
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span
                        className={
                          isCrisis
                            ? "inline-flex items-center gap-1 rounded-full bg-rose-100 px-2 py-0.5 text-[10px] font-semibold text-rose-800"
                            : isLeak
                              ? "inline-flex items-center gap-1 rounded-full bg-sky-100 px-2 py-0.5 text-[10px] font-semibold text-sky-800"
                              : "inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-semibold text-amber-800"
                        }
                      >
                        {isCrisis ? (
                          <AlertTriangle className="h-3 w-3" />
                        ) : (
                          <Lightbulb className="h-3 w-3" />
                        )}
                        {getCategoryLabel(ev.category, zh)}
                      </span>
                      <span className="text-[10px] text-[var(--ink-muted)]">
                        {formatLocalDateTime(ev.createdAt, locale)}
                      </span>
                    </div>

                    {ev.status === "open" ? (
                      <button
                        type="button"
                        disabled={ackingId === ev.id}
                        onClick={() => void handleAcknowledgeEvent(ev.id)}
                        data-testid={`ack-guardrail-${ev.id}`}
                        className={
                          isCrisis
                            ? "inline-flex items-center gap-1 rounded-lg bg-rose-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-rose-700 disabled:opacity-50"
                            : "inline-flex items-center gap-1 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] px-2.5 py-1 text-[11px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] disabled:opacity-50"
                        }
                      >
                        <CheckCircle2 className="h-3 w-3" />
                        {ackingId === ev.id
                          ? zh
                            ? "确认中..."
                            : "Saving..."
                          : zh
                            ? "确认已跟进"
                            : "Acknowledge"}
                      </button>
                    ) : (
                      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-medium text-emerald-700">
                        <CheckCircle2 className="h-3 w-3" />
                        {zh
                          ? `已处理${ev.acknowledgedByName ? ` · ${ev.acknowledgedByName}` : ""}`
                          : `Acknowledged${ev.acknowledgedByName ? ` · ${ev.acknowledgedByName}` : ""}`}
                      </span>
                    )}
                  </div>
                  <p className="mt-1.5 text-[var(--ink-secondary)] leading-relaxed">
                    {ev.redactedSummary}
                  </p>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Sessions List */}
      {loading ? (
        <div className="py-6 text-center text-xs text-[var(--ink-muted)]">
          {zh ? "正在加载 AI 导师辅导记录..." : "Loading AI tutor sessions..."}
        </div>
      ) : sessions.length === 0 ? (
        <div className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)]/60 py-5 text-center text-xs text-[var(--ink-muted)]">
          {zh
            ? "近期暂无 AI 苏格拉底导师辅导记录"
            : "No recent AI Socratic tutor sessions"}
        </div>
      ) : (
        <div className="space-y-2" data-testid="tutor-review-sessions-list">
          {sessions.slice(0, 8).map((sess) => (
            <button
              key={sess.id}
              type="button"
              onClick={() => void handleOpenSession(sess.id)}
              data-testid={`tutor-review-session-${sess.id}`}
              className={
                isParent
                  ? "w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)]/80 p-3 text-left transition hover:border-amber-300 hover:bg-amber-50/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                  : "w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface-muted)]/60 p-2.5 text-left transition hover:border-[var(--surface-border-focus)] hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
              }
            >
              <div className="flex flex-wrap items-center justify-between gap-1.5">
                <div className="flex items-center gap-1.5 min-w-0">
                  <MessageSquareText className="h-3.5 w-3.5 shrink-0 text-[var(--role-primary)]" />
                  <span className="truncate text-xs font-semibold text-[var(--ink-primary)]">
                    {sess.title}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-1">
                  {sess.hasCrisisAlert && (
                    <span className="rounded-full bg-rose-100 px-2 py-0.5 text-[10px] font-semibold text-rose-700">
                      {zh ? "安全预警" : "Safety Alert"}
                    </span>
                  )}
                  {sess.hasAnswerLeak && (
                    <span className="rounded-full bg-sky-100 px-2 py-0.5 text-[10px] font-medium text-sky-700">
                      {zh ? "防泄题改写" : "Anti-Leak"}
                    </span>
                  )}
                  <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-medium text-amber-800 tabular-nums">
                    {zh ? `提示 ×${sess.hintsUsed}` : `Hints ×${sess.hintsUsed}`}
                  </span>
                </div>
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-[var(--ink-muted)]">
                {sess.subject && <span>{sess.subject}</span>}
                {sess.knowledgePoint && (
                  <span className="rounded bg-[var(--surface-muted)] px-1.5 py-0.5 text-[10px] text-[var(--ink-secondary)]">
                    {sess.knowledgePoint}
                  </span>
                )}
                <span>
                  {zh ? `${sess.messageCount} 条对话` : `${sess.messageCount} msgs`}
                </span>
                <span>{formatLocalDateTime(sess.updatedAt, locale)}</span>
              </div>
            </button>
          ))}
        </div>
      )}

      {/* Inline Read-Only Session Detail Drawer/Panel */}
      {selectedSessionId && (
        <div
          data-testid="tutor-review-detail-panel"
          className="rounded-xl border border-[var(--role-border)] bg-[var(--surface-card)] p-3.5 shadow-sm space-y-3"
        >
          <div className="flex items-center justify-between gap-2 border-b border-[var(--surface-border-subtle)] pb-2">
            <div>
              <div className="text-xs font-semibold text-[var(--ink-primary)]">
                {detail?.session.title ||
                  (zh ? "AI 辅导对话详情（只读）" : "Tutor Session Detail (Read-Only)")}
              </div>
              <div className="text-[11px] text-[var(--ink-muted)]">
                {zh
                  ? "家长与教师仅可只读审阅对话与护栏标记，不可向学生会话写入或删除记录"
                  : "Strictly read-only view for parents and teachers"}
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                setSelectedSessionId(null);
                setDetail(null);
              }}
              aria-label={zh ? "关闭对话详情" : "Close session detail"}
              className="rounded-lg p-1 text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {detailLoading ? (
            <div className="py-6 text-center text-xs text-[var(--ink-muted)]">
              {zh ? "正在加载只读对话记录..." : "Loading read-only transcript..."}
            </div>
          ) : detailError ? (
            <div className="rounded-lg bg-rose-50 p-2.5 text-xs text-rose-700">
              {detailError}
            </div>
          ) : detail ? (
            <div className="space-y-3">
              {detail.guardrailEvents.length > 0 && (
                <div className="space-y-1.5">
                  {detail.guardrailEvents.map((ev) => (
                    <div
                      key={ev.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50/70 px-2.5 py-1.5 text-[11px]"
                    >
                      <span className="font-medium text-amber-900">
                        {getCategoryLabel(ev.category, zh)}：{ev.redactedSummary}
                      </span>
                      {ev.status === "open" ? (
                        <button
                          type="button"
                          disabled={ackingId === ev.id}
                          onClick={() => void handleAcknowledgeEvent(ev.id)}
                          className="rounded bg-amber-700 px-2 py-0.5 text-[10px] font-medium text-white hover:bg-amber-800"
                        >
                          {zh ? "确认已跟进" : "Acknowledge"}
                        </button>
                      ) : (
                        <span className="text-[10px] text-emerald-700">
                          {zh ? "已确认" : "Acknowledged"}
                        </span>
                      )}
                    </div>
                  ))}
                </div>
              )}

              <div className="max-h-72 space-y-2 overflow-y-auto pr-1">
                {detail.messages.map((m) => (
                  <div
                    key={m.id}
                    className={
                      m.role === "user"
                        ? "rounded-lg bg-[var(--surface-muted)] px-3 py-2 text-xs text-[var(--ink-primary)]"
                        : "rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] px-3 py-2 text-xs text-[var(--ink-secondary)]"
                    }
                  >
                    <div className="mb-1 flex items-center justify-between text-[10px] text-[var(--ink-muted)]">
                      <span className="font-semibold">
                        {m.role === "user"
                          ? zh
                            ? "学生提问"
                            : "Student"
                          : zh
                            ? "AI 苏格拉底导师"
                            : "AI Socratic Tutor"}
                      </span>
                      {m.role === "assistant" && m.hintLevel > 0 && (
                        <span className="rounded bg-amber-50 px-1.5 py-0.5 text-amber-700">
                          {zh ? `提示阶梯 L${m.hintLevel}` : `Hint L${m.hintLevel}`}
                        </span>
                      )}
                    </div>
                    <div className="whitespace-pre-wrap leading-relaxed">{m.content}</div>
                  </div>
                ))}
              </div>
            </div>
          ) : null}
        </div>
      )}
    </section>
  );
}
