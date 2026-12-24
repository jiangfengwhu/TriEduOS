import {
  AlertCircle,
  BookMarked,
  Bot,
  ClipboardCheck,
  Lightbulb,
  MessageSquarePlus,
  RotateCcw,
  Sigma,
  Sparkles,
  Trash2,
  Undo2,
  User,
} from "lucide-react";
import { memo, useCallback, useEffect, useMemo, useRef, useState, type SubmitEvent } from "react";
import type {
  ClientAISettings,
  CourseItem,
  MistakeNotebookItem,
  StudentAssignmentDetail,
  TutorMessageItem,
  TutorSessionDetail,
  TutorSessionItem,
} from "../../../shared/types";
import { useI18n } from "../../i18n/context";
import { getActiveProviderRequestConfig } from "../../lib/ai-settings";
import {
  createTutorSession,
  deleteTutorSession,
  fetchTutorSessionDetail,
  listStudentMistakes,
  listTutorSessions,
  streamTutorMessage,
} from "../../lib/api";
import { formatLocalDateTime } from "../../lib/datetime";
import { getLocalizedErrorMessage } from "../../lib/errors";
import { createDeltaBatcher, type DeltaBatcher } from "../../lib/rafBatcher";
import { localizeSubjectName } from "../../lib/subject";
import { isAbortError } from "../../lib/useAsyncResource";
import { ChatComposer, type ChatScaffoldChip } from "../chat/ChatComposer";
import { ThinkingBubble } from "../chat/ThinkingBubble";
import { useChatScroll } from "../chat/useChatScroll";
import { LazyMathFormulaInput } from "../stem/LazyMathFormulaInput";
import { TextbookChapterSelector } from "../textbooks/TextbookChapterSelector";
import { useConfirm } from "../ui/ConfirmDialog";
import { RichContentRenderer } from "../ui/RichContentRenderer";
import { CardListSkeleton } from "../ui/Skeleton";

export interface TutorLaunchContext {
  title?: string;
  subject?: string;
  assignmentId?: string;
  mistakeId?: string;
  textbookId?: string;
  chapterId?: string;
  knowledgePoint?: string;
  initialPrompt?: string;
}

interface DisplayTutorMessage extends TutorMessageItem {
  optimistic?: boolean;
  failed?: boolean;
  requestHint?: boolean;
  streaming?: boolean;
  stopped?: boolean;
}

interface TutorMessageRowProps {
  msg: DisplayTutorMessage;
  sending: boolean;
  hintLevelBadge: string;
  stoppedNotice: string;
  sendFailedTag: string;
  retrySendBtn: string;
  restoreDraftBtn: string;
  onRetry: (msg: DisplayTutorMessage) => void;
  onRestoreDraft: (msg: DisplayTutorMessage) => void;
}

const TutorMessageRow = memo(function TutorMessageRow({
  msg,
  sending,
  hintLevelBadge,
  stoppedNotice,
  sendFailedTag,
  retrySendBtn,
  restoreDraftBtn,
  onRetry,
  onRestoreDraft,
}: TutorMessageRowProps) {
  const isUser = msg.role === "user";
  return (
    <div className={`flex gap-3 ${isUser ? "flex-row-reverse" : "flex-row"}`}>
      <div
        className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl ${
          isUser ? "bg-slate-900 text-white" : "bg-emerald-100 text-emerald-700"
        }`}
      >
        {isUser ? <User className="h-4 w-4" /> : <Bot className="h-4 w-4" />}
      </div>
      <div className="max-w-[82%] space-y-1.5">
        <div
          className={`rounded-2xl px-4 py-3 text-sm leading-relaxed ${
            isUser
              ? msg.failed
                ? "border border-rose-300 bg-slate-800 text-white"
                : "bg-slate-900 text-white"
              : "border border-emerald-100 bg-emerald-50/50 text-slate-800"
          }`}
        >
          {!isUser && msg.hintLevel > 0 && (
            <span className="mb-1.5 inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-800">
              <Lightbulb className="h-3 w-3" />
              {hintLevelBadge} #{msg.hintLevel}
            </span>
          )}
          <RichContentRenderer content={msg.content} inverted={isUser} />
          {msg.stopped && (
            <p className="mt-2 text-[11px] font-medium text-slate-400">{stoppedNotice}</p>
          )}
        </div>

        {msg.failed && isUser && (
          <div className="flex flex-wrap items-center justify-end gap-2 text-[11px]">
            <span className="inline-flex items-center gap-1 font-medium text-rose-600">
              <AlertCircle className="h-3.5 w-3.5" />
              {sendFailedTag}
            </span>
            <button
              type="button"
              disabled={sending}
              onClick={() => onRetry(msg)}
              className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1 font-semibold text-rose-700 hover:bg-rose-100 disabled:opacity-50"
            >
              <RotateCcw className="h-3 w-3" />
              {retrySendBtn}
            </button>
            <button
              type="button"
              disabled={sending}
              onClick={() => onRestoreDraft(msg)}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 font-medium text-slate-600 hover:bg-slate-50 disabled:opacity-50"
            >
              <Undo2 className="h-3 w-3" />
              {restoreDraftBtn}
            </button>
          </div>
        )}
      </div>
    </div>
  );
});

interface SocraticTutorPanelProps {
  courses: CourseItem[];
  assignments: StudentAssignmentDetail[];
  aiSettings: ClientAISettings;
  launchContext?: TutorLaunchContext | null;
  onConsumeLaunchContext?: () => void;
  compact?: boolean;
  initialSessionId?: string | null;
  onSessionChange?: (sessionId: string | null) => void;
}

export function SocraticTutorPanel({
  courses,
  assignments,
  aiSettings,
  launchContext,
  onConsumeLaunchContext,
  compact = false,
  initialSessionId,
  onSessionChange,
}: SocraticTutorPanelProps) {
  const { locale, t, pick } = useI18n();
  const confirm = useConfirm();
  const [sessions, setSessions] = useState<TutorSessionItem[]>([]);
  const [activeDetail, setActiveDetail] = useState<{
    session: TutorSessionItem;
    messages: DisplayTutorMessage[];
  } | null>(null);
  const [mistakes, setMistakes] = useState<MistakeNotebookItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [sessionsReady, setSessionsReady] = useState(false);

  // New session form
  const [showNewForm, setShowNewForm] = useState(false);
  const [subject, setSubject] = useState("");
  const [customTitle, setCustomTitle] = useState("");
  const [assignmentId, setAssignmentId] = useState("");
  const [mistakeId, setMistakeId] = useState("");
  const [textbookId, setTextbookId] = useState<string | null>(null);
  const [chapterId, setChapterId] = useState<string | null>(null);
  const [knowledgePoint, setKnowledgePoint] = useState("");
  const [creating, setCreating] = useState(false);

  // Chat input
  const [input, setInput] = useState("");
  const [showFormulaBar, setShowFormulaBar] = useState(false);
  const [formulaLatex, setFormulaLatex] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handlingLaunchRef = useRef(false);
  const detailAbortRef = useRef<AbortController | null>(null);
  const detailSeqRef = useRef(0);
  const streamAbortRef = useRef<AbortController | null>(null);
  const deltaBatcherRef = useRef<DeltaBatcher | null>(null);
  const handleSendRef = useRef<
    (opts?: { overrideText?: string; requestHint?: boolean; retryMessageId?: string }) => Promise<void>
  >(async () => {});

  const lastMessageLen =
    activeDetail?.messages[activeDetail.messages.length - 1]?.content.length ?? 0;
  const { containerRef, handleScroll, scrollToBottom } = useChatScroll([
    activeDetail?.session.id,
    activeDetail?.messages.length ?? 0,
    lastMessageLen,
    sending,
  ]);

  useEffect(() => {
    return () => {
      deltaBatcherRef.current?.cancel();
      deltaBatcherRef.current = null;
      detailAbortRef.current?.abort();
      streamAbortRef.current?.abort();
    };
  }, []);

  const loadSessionDetailGuarded = useCallback(async (id: string) => {
    detailAbortRef.current?.abort();
    const controller = new AbortController();
    detailAbortRef.current = controller;
    const seq = ++detailSeqRef.current;
    try {
      const detail = await fetchTutorSessionDetail(id, controller.signal);
      if (seq !== detailSeqRef.current || controller.signal.aborted) {
        return null;
      }
      return detail;
    } catch (err) {
      if (isAbortError(err) || controller.signal.aborted) {
        return null;
      }
      throw err;
    }
  }, []);

  const scaffoldChips: ChatScaffoldChip[] = useMemo(
    () => [
      { label: t.student.tutorScaffoldIdea, prompt: t.student.tutorScaffoldIdea },
      { label: t.student.tutorScaffoldFirstStep, prompt: t.student.tutorScaffoldFirstStep },
      { label: t.student.tutorScaffoldCheckWork, prompt: t.student.tutorScaffoldCheckWork },
    ],
    [
      t.student.tutorScaffoldCheckWork,
      t.student.tutorScaffoldFirstStep,
      t.student.tutorScaffoldIdea,
    ],
  );

  const loadSessions = useCallback(
    async (selectId?: string) => {
      setLoading(true);
      try {
        const [sRes, mRes] = await Promise.all([listTutorSessions(), listStudentMistakes()]);
        setSessions(sRes.sessions);
        setMistakes(mRes.mistakes);

        const targetId = selectId || sRes.sessions[0]?.id;
        if (targetId) {
          const detail = await loadSessionDetailGuarded(targetId);
          if (detail) {
            setActiveDetail(detail);
          }
        } else {
          setActiveDetail(null);
        }
      } catch (err) {
        setError(getLocalizedErrorMessage(err, t));
      } finally {
        setLoading(false);
        setSessionsReady(true);
      }
    },
    [t, loadSessionDetailGuarded],
  );

  useEffect(() => {
    void loadSessions(initialSessionId ?? undefined);
  }, [loadSessions, initialSessionId]);

  const activeSessionIdVal = activeDetail?.session.id ?? null;
  useEffect(() => {
    onSessionChange?.(activeSessionIdVal);
  }, [activeSessionIdVal, onSessionChange]);

  // Auto-reuse existing session or auto-create and activate new session on deep-link launchContext
  useEffect(() => {
    if (!launchContext || !sessionsReady || handlingLaunchRef.current) return;
    handlingLaunchRef.current = true;

    const ctx = launchContext;
    onConsumeLaunchContext?.();

    void (async () => {
      setError(null);
      setShowNewForm(false);
      try {
        // Match existing session by assignmentId, mistakeId, or textbook+chapter
        const existing = sessions.find((s) => {
          if (ctx.assignmentId && s.assignmentId === ctx.assignmentId) return true;
          if (ctx.mistakeId && s.mistakeId === ctx.mistakeId) return true;
          if (ctx.chapterId && s.chapterId === ctx.chapterId) return true;
          return false;
        });

        let detail: TutorSessionDetail | null;
        if (existing) {
          detail = await loadSessionDetailGuarded(existing.id);
        } else {
          detailAbortRef.current?.abort();
          detailSeqRef.current += 1;
          detail = await createTutorSession({
            title: ctx.title?.trim() || undefined,
            subject: ctx.subject?.trim() || undefined,
            assignmentId: ctx.assignmentId || null,
            mistakeId: ctx.mistakeId || null,
            textbookId: ctx.textbookId ?? null,
            chapterId: ctx.chapterId ?? null,
            knowledgePoint: ctx.knowledgePoint?.trim() || undefined,
            locale,
          });
          const listRes = await listTutorSessions();
          setSessions(listRes.sessions);
        }

        if (detail) {
          setActiveDetail(detail);
        }
        if (ctx.initialPrompt) {
          setInput(ctx.initialPrompt);
        }
      } catch (err) {
        setError(getLocalizedErrorMessage(err, t));
      } finally {
        handlingLaunchRef.current = false;
      }
    })();
  }, [
    launchContext,
    sessionsReady,
    sessions,
    locale,
    t,
    onConsumeLaunchContext,
    loadSessionDetailGuarded,
  ]);

  async function handleSelectSession(id: string) {
    if (activeDetail?.session.id === id) return;
    streamAbortRef.current?.abort();
    streamAbortRef.current = null;
    setSending(false);
    setError(null);
    try {
      const detail = await loadSessionDetailGuarded(id);
      if (detail) {
        setActiveDetail(detail);
        setShowNewForm(false);
      }
    } catch (err) {
      setError(getLocalizedErrorMessage(err, t));
    }
  }

  async function handleCreateSession(e: SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    setCreating(true);
    setError(null);
    try {
      const detail = await createTutorSession({
        title: customTitle.trim() || undefined,
        subject: subject.trim() || undefined,
        assignmentId: assignmentId || null,
        mistakeId: mistakeId || null,
        textbookId: textbookId || null,
        chapterId: chapterId || null,
        knowledgePoint: knowledgePoint.trim() || undefined,
        locale,
      });
      setActiveDetail(detail);
      setShowNewForm(false);
      setSubject("");
      setCustomTitle("");
      setAssignmentId("");
      setMistakeId("");
      setTextbookId(null);
      setChapterId(null);
      setKnowledgePoint("");
      const listRes = await listTutorSessions();
      setSessions(listRes.sessions);
    } catch (err) {
      setError(getLocalizedErrorMessage(err, t));
    } finally {
      setCreating(false);
    }
  }

  async function handleDeleteSession(id: string) {
    const ok = await confirm({
      title: t.confirm.deleteTutorSessionTitle,
      description: t.confirm.deleteTutorSessionDesc,
      variant: "danger",
    });
    if (!ok) return;
    setError(null);
    try {
      await deleteTutorSession(id);
      await loadSessions();
    } catch (err) {
      setError(getLocalizedErrorMessage(err, t));
    }
  }

  function handleStop() {
    deltaBatcherRef.current?.flush();
    streamAbortRef.current?.abort();
  }

  async function handleSend(opts?: {
    overrideText?: string;
    requestHint?: boolean;
    retryMessageId?: string;
  }) {
    if (sending) return;
    const requestHint = Boolean(opts?.requestHint);
    const text =
      (opts?.overrideText ?? input).trim() || (requestHint ? t.student.tutorNeedHintBtn : "");
    if (!text) return;

    deltaBatcherRef.current?.cancel();
    streamAbortRef.current?.abort();
    const controller = new AbortController();
    streamAbortRef.current = controller;

    const optimisticId = opts?.retryMessageId ?? `opt_${Date.now()}`;
    const streamingAssistantId = `opt_a_${Date.now()}`;
    setSending(true);
    setError(null);

    let targetSessionId = activeDetail?.session.id ?? "";

    try {
      let currentDetail = activeDetail;
      if (!currentDetail) {
        const created = await createTutorSession({
          subject: courses[0] ? pick(courses[0].nameZh, courses[0].nameEn) : undefined,
          locale,
        });
        currentDetail = created;
        setActiveDetail(created);
      }

      targetSessionId = currentDetail.session.id;

      const streamingPlaceholder: DisplayTutorMessage = {
        id: streamingAssistantId,
        sessionId: targetSessionId,
        role: "assistant",
        content: "",
        hintLevel: 0,
        aiProvider: null,
        aiModel: null,
        createdAt: new Date().toISOString(),
        streaming: true,
      };

      if (opts?.retryMessageId) {
        setActiveDetail((prev) =>
          prev
            ? {
                ...prev,
                messages: [
                  ...prev.messages.map((m) =>
                    m.id === optimisticId ? { ...m, failed: false } : m,
                  ),
                  streamingPlaceholder,
                ],
              }
            : prev,
        );
      } else {
        const optimisticMsg: DisplayTutorMessage = {
          id: optimisticId,
          sessionId: targetSessionId,
          role: "user",
          content: text,
          hintLevel: 0,
          aiProvider: null,
          aiModel: null,
          createdAt: new Date().toISOString(),
          optimistic: true,
          requestHint,
        };
        setActiveDetail((prev) =>
          prev
            ? {
                ...prev,
                messages: [
                  ...prev.messages.filter((m) => !m.failed),
                  optimisticMsg,
                  streamingPlaceholder,
                ],
              }
            : prev,
        );
        if (!opts?.overrideText) {
          setInput("");
        }
      }

      scrollToBottom("smooth");

      const providerCfg = getActiveProviderRequestConfig(aiSettings);
      const batcher = createDeltaBatcher((chunk) => {
        setActiveDetail((prev) =>
          prev && prev.session.id === targetSessionId
            ? {
                ...prev,
                messages: prev.messages.map((m) =>
                  m.id === streamingAssistantId ? { ...m, content: m.content + chunk } : m,
                ),
              }
            : prev,
        );
      });
      deltaBatcherRef.current = batcher;

      const res = await streamTutorMessage(
        targetSessionId,
        {
          ...providerCfg,
          locale,
          content: text,
          requestHint,
        },
        {
          signal: controller.signal,
          onDelta: (delta) => {
            batcher.push(delta);
          },
        },
      );

      batcher.flush();
      setActiveDetail((prev) => {
        if (prev && prev.session.id !== targetSessionId) return prev;
        return {
          session: res.session,
          messages: [
            ...(prev?.messages ?? []).filter(
              (m) => m.id !== optimisticId && m.id !== streamingAssistantId && !m.failed,
            ),
            res.userMessage,
            res.assistantMessage,
          ],
        };
      });
      const listRes = await listTutorSessions();
      setSessions(listRes.sessions);
    } catch (err) {
      if (isAbortError(err) || controller.signal.aborted) {
        deltaBatcherRef.current?.flush();
        setActiveDetail((prev) =>
          prev && prev.session.id === targetSessionId
            ? {
                ...prev,
                messages: prev.messages
                  .map((m) =>
                    m.id === streamingAssistantId
                      ? { ...m, streaming: false, stopped: true }
                      : m,
                  )
                  .filter((m) => !(m.id === streamingAssistantId && !m.content.trim())),
              }
            : prev,
        );
      } else {
        deltaBatcherRef.current?.cancel();
        setError(getLocalizedErrorMessage(err, t, t.ai.errorMessage));
        setActiveDetail((prev) =>
          prev && prev.session.id === targetSessionId
            ? {
                ...prev,
                messages: prev.messages
                  .filter((m) => m.id !== streamingAssistantId)
                  .map((m) => (m.id === optimisticId ? { ...m, failed: true } : m)),
              }
            : prev,
        );
      }
    } finally {
      deltaBatcherRef.current = null;
      if (streamAbortRef.current === controller) {
        streamAbortRef.current = null;
      }
      setSending(false);
    }
  }

  handleSendRef.current = handleSend;

  const handleRetryMessage = useCallback((msg: DisplayTutorMessage) => {
    void handleSendRef.current({
      overrideText: msg.content,
      requestHint: msg.requestHint,
      retryMessageId: msg.id,
    });
  }, []);

  const handleRestoreDraft = useCallback((msg: DisplayTutorMessage) => {
    setInput(msg.content);
    setActiveDetail((prev) =>
      prev ? { ...prev, messages: prev.messages.filter((m) => m.id !== msg.id) } : prev,
    );
    setError(null);
  }, []);

  const linkedAssignment = activeDetail?.session.assignmentId
    ? assignments.find((a) => a.id === activeDetail.session.assignmentId)
    : undefined;
  const linkedMistake = activeDetail?.session.mistakeId
    ? mistakes.find((m) => m.id === activeDetail.session.mistakeId)
    : undefined;

  return (
    <div className={compact ? "flex h-full flex-col gap-3" : "grid gap-6 lg:grid-cols-12"}>
      {/* Left Sidebar: Persistent Tutor Sessions (hidden in compact drawer mode in favor of inline selector) */}
      <aside
        className={
          compact
            ? "rounded-xl border border-[var(--student-soft-border)] bg-white p-2.5 shadow-2xs"
            : "rounded-2xl border border-[var(--student-soft-border)] bg-white p-4 shadow-2xs lg:col-span-4"
        }
      >
        <div className="flex items-center justify-between gap-2 pb-3">
          <h2 className="text-sm font-bold text-slate-900">{t.student.tutorSessionsTitle}</h2>
          <button
            type="button"
            onClick={() => setShowNewForm((v) => !v)}
            className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700"
          >
            <MessageSquarePlus className="h-3.5 w-3.5" />
            {t.student.tutorNewSessionBtn}
          </button>
        </div>

        {/* New Session Context Picker */}
        {showNewForm && (
          <form
            onSubmit={handleCreateSession}
            className="mb-4 space-y-2.5 rounded-xl border border-emerald-200 bg-emerald-50/40 p-3"
          >
            <TextbookChapterSelector
              compact
              textbookId={textbookId}
              chapterId={chapterId}
              onChange={({ textbookId: nextTbId, chapterId: nextChId, textbook, chapter }) => {
                setTextbookId(nextTbId);
                setChapterId(nextChId);
                if (textbook) {
                  setSubject(locale === "en" ? textbook.subjectEn : textbook.subjectZh);
                }
                if (chapter) {
                  const chTitle = locale === "en" ? chapter.titleEn : chapter.titleZh;
                  setKnowledgePoint(chapter.keyPoints[0] ?? chTitle);
                  if (textbook) {
                    setCustomTitle(
                      `${locale === "en" ? textbook.titleEn : textbook.titleZh} · ${chTitle}`,
                    );
                  }
                }
              }}
            />
            <div>
              <label className="block text-[11px] font-semibold text-slate-700">
                {t.student.tutorContextSubject}
              </label>
              <input
                type="text"
                list="student-course-subjects"
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                placeholder={t.student.mistakeSubjectPlaceholder}
                className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs focus:border-emerald-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1"
              />
              <datalist id="student-course-subjects">
                {courses.map((c) => (
                  <option key={c.id} value={pick(c.nameZh, c.nameEn)} />
                ))}
              </datalist>
            </div>

            <div>
              <label className="block text-[11px] font-semibold text-slate-700">
                {t.student.tutorContextAssignment}
              </label>
              <select
                value={assignmentId}
                onChange={(e) => setAssignmentId(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs focus:border-emerald-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1"
              >
                <option value="">{t.student.tutorNoneOption}</option>
                {assignments.map((a) => (
                  <option key={a.id} value={a.id}>
                    {pick(a.titleZh, a.titleEn)}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-[11px] font-semibold text-slate-700">
                {t.student.tutorContextMistake}
              </label>
              <select
                value={mistakeId}
                onChange={(e) => setMistakeId(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs focus:border-emerald-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1"
              >
                <option value="">{t.student.tutorNoneOption}</option>
                {mistakes.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.knowledgePoint} ({m.subject})
                  </option>
                ))}
              </select>
            </div>

            <button
              type="submit"
              disabled={creating}
              className="w-full rounded-lg bg-emerald-600 px-3 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
            >
              {t.student.tutorCreateSessionBtn}
            </button>
          </form>
        )}

        {/* Session List */}
        {loading && sessions.length === 0 ? (
          <CardListSkeleton count={3} />
        ) : sessions.length === 0 ? (
          <p className="rounded-xl bg-slate-50 p-3 text-xs text-slate-500">
            {t.student.tutorEmptySession}
          </p>
        ) : (
          <div className="space-y-2">
            {sessions.map((s) => {
              const active = activeDetail?.session.id === s.id;
              return (
                <div
                  key={s.id}
                  className={`flex items-start justify-between gap-2 rounded-xl border p-3 transition ${
                    active
                      ? "border-emerald-500 bg-emerald-50/50"
                      : "border-slate-100 bg-slate-50/60 hover:border-emerald-200"
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => void handleSelectSession(s.id)}
                    className="min-w-0 flex-1 text-left"
                  >
                    <p className="truncate text-xs font-semibold text-slate-900">{s.title}</p>
                    {s.subject && (
                      <p className="mt-0.5 truncate text-[11px] text-emerald-700">
                        {localizeSubjectName(s.subject, locale)}
                      </p>
                    )}
                    <p className="mt-1 text-[10px] text-slate-400 tabular-nums">
                      {formatLocalDateTime(s.updatedAt, locale)} · {s.messageCount}{" "}
                      {t.common.msgsUnit}
                    </p>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDeleteSession(s.id)}
                    title={t.student.tutorDeleteSessionBtn}
                    className="rounded-lg p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </aside>

      {/* Right Main Panel: Socratic Chat */}
      <section
        className={
          compact
            ? "flex min-h-[360px] flex-1 flex-col rounded-xl border border-[var(--student-soft-border)] bg-white shadow-2xs"
            : "flex min-h-[560px] flex-col rounded-2xl border border-[var(--student-soft-border)] bg-white shadow-2xs lg:col-span-8"
        }
      >
        <div className="border-b border-slate-100 p-4">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="flex items-start gap-2.5">
              <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-emerald-50 text-emerald-600">
                <Sparkles className="h-5 w-5" />
              </div>
              <div>
                <h2 className="text-base font-bold text-slate-900">
                  {activeDetail?.session.title || t.student.aiTutorTitle}
                </h2>
                <p className="text-xs text-slate-500">{t.student.tutorSocraticNotice}</p>

                {/* Context Tags */}
                <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                  {linkedAssignment && (
                    <span className="inline-flex items-center gap-1 rounded-md border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-800">
                      <ClipboardCheck className="h-3 w-3" />
                      {t.student.tutorContextBadgeAsg}:{" "}
                      {pick(linkedAssignment.titleZh, linkedAssignment.titleEn)}
                    </span>
                  )}
                  {linkedMistake && (
                    <span className="inline-flex items-center gap-1 rounded-md border border-amber-200 bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-800">
                      <BookMarked className="h-3 w-3" />
                      {t.student.tutorContextBadgeMistake}: {linkedMistake.knowledgePoint}
                    </span>
                  )}
                  {(activeDetail?.session.textbookTitle || activeDetail?.session.chapterTitle) && (
                    <span className="inline-flex items-center gap-1 rounded-md bg-teal-50 px-2 py-0.5 text-[11px] font-medium text-teal-800">
                      {[
                        activeDetail.session.textbookTitle
                          ? pick(
                              activeDetail.session.textbookTitle,
                              activeDetail.session.textbookTitleEn,
                            )
                          : null,
                        activeDetail.session.chapterTitle
                          ? pick(
                              activeDetail.session.chapterTitle,
                              activeDetail.session.chapterTitleEn,
                            )
                          : null,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                  )}
                </div>
              </div>
            </div>
            <span className="rounded-full bg-emerald-100 px-3 py-1 text-xs font-semibold text-emerald-800">
              {t.student.tutorSocraticBadge}
            </span>
          </div>
        </div>

        {/* Messages Feed */}
        <div
          ref={containerRef}
          onScroll={handleScroll}
          className="max-h-[480px] flex-1 space-y-4 overflow-y-auto p-4"
        >
          {!activeDetail || activeDetail.messages.length === 0 ? (
            <div className="flex h-full min-h-[260px] flex-col items-center justify-center rounded-xl bg-[var(--student-soft-card)] p-6 text-center">
              <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-emerald-100 text-emerald-700">
                <Sparkles className="h-6 w-6" />
              </div>
              <p className="mt-3 max-w-md text-sm text-slate-600">{t.student.tutorEmptySession}</p>
              <div className="mt-4 flex flex-wrap justify-center gap-2">
                {scaffoldChips.map((chip) => (
                  <button
                    key={chip.label}
                    type="button"
                    disabled={sending}
                    onClick={() => void handleSend({ overrideText: chip.prompt })}
                    className="rounded-full border border-emerald-200 bg-white px-3.5 py-1.5 text-xs font-medium text-emerald-800 shadow-2xs transition hover:bg-emerald-50 disabled:opacity-50"
                  >
                    {chip.label}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <>
              {activeDetail.messages
                .filter((msg) => !(msg.role === "assistant" && msg.streaming && !msg.content))
                .map((msg) => (
                  <TutorMessageRow
                    key={msg.id}
                    msg={msg}
                    sending={sending}
                    hintLevelBadge={t.student.tutorHintLevelBadge}
                    stoppedNotice={t.ai.stoppedNotice}
                    sendFailedTag={t.ai.sendFailedTag}
                    retrySendBtn={t.ai.retrySendBtn}
                    restoreDraftBtn={t.ai.restoreDraftBtn}
                    onRetry={handleRetryMessage}
                    onRestoreDraft={handleRestoreDraft}
                  />
                ))}
              {sending &&
                !activeDetail.messages.some(
                  (m) => m.role === "assistant" && m.streaming && m.content.length > 0,
                ) && <ThinkingBubble label={t.ai.thinkingLabel} accent="emerald" />}
            </>
          )}
        </div>

        {error && (
          <p className="mx-4 mb-2 rounded-lg bg-rose-50 px-3 py-2 text-xs font-medium text-rose-700">
            {error}
          </p>
        )}

        {showFormulaBar && (
          <div className="border-t border-slate-100 bg-slate-50/70 px-4 py-2.5">
            <LazyMathFormulaInput
              value={formulaLatex}
              onChange={setFormulaLatex}
              onInsert={(wrapped) => {
                setInput((prev) => (prev ? `${prev} ${wrapped}` : wrapped));
                setFormulaLatex("");
              }}
              compact
            />
          </div>
        )}

        {/* Shared Multi-Line Composer with Scaffold Prompt Chips */}
        <ChatComposer
          value={input}
          onChange={setInput}
          onSubmit={() => void handleSend({ requestHint: false })}
          onStop={handleStop}
          placeholder={t.student.tutorInputPlaceholder}
          sendLabel={t.ai.send}
          sendingLabel={t.ai.sending}
          stopLabel={t.ai.stopGenerating}
          hintText={t.ai.composerHint}
          sending={sending}
          accent="emerald"
          scaffoldChips={scaffoldChips}
          onSelectScaffold={(prompt) => void handleSend({ overrideText: prompt })}
          extraActions={
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setShowFormulaBar((v) => !v)}
                className={`inline-flex items-center gap-1 rounded-xl border px-3 py-2.5 text-xs font-semibold transition ${
                  showFormulaBar
                    ? "border-indigo-300 bg-indigo-50 text-indigo-700"
                    : "border-slate-200 bg-white text-slate-600 hover:border-indigo-200 hover:bg-indigo-50/50 hover:text-indigo-700"
                }`}
              >
                <Sigma className="h-4 w-4" />
                <span>{locale === "en" ? "Formula" : "公式"}</span>
              </button>
              <button
                type="button"
                disabled={sending}
                onClick={() => void handleSend({ requestHint: true })}
                className="inline-flex items-center gap-1.5 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs font-semibold text-amber-800 transition hover:bg-amber-100 disabled:opacity-50"
              >
                <Lightbulb className="h-4 w-4" />
                <span>{t.student.tutorNeedHintBtn}</span>
              </button>
            </div>
          }
        />
      </section>
    </div>
  );
}
