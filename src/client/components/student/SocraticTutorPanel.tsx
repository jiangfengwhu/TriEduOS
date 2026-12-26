import {
  AlertCircle,
  BookMarked,
  Bot,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ClipboardCheck,
  Layers,
  Lightbulb,
  Loader2,
  MessageSquarePlus,
  PanelLeft,
  RotateCcw,
  Sigma,
  Sparkles,
  Trash2,
  Undo2,
  User,
  X,
} from "lucide-react";
import { memo, useCallback, useEffect, useMemo, useRef, useState, type SubmitEvent } from "react";
import type {
  AgentContextPayload,
  ClientAISettings,
  CourseItem,
  MistakeNotebookItem,
  StudentAssignmentDetail,
  SubmitTutorMasteryCheckResponse,
  TutorMasteryCheckResponse,
  TutorMessageItem,
  TutorScaffoldStage,
  TutorSessionDetail,
  TutorSessionItem,
} from "../../../shared/types";
import {
  useOptionalGlobalAgentActions,
  useOptionalGlobalAgentBridge,
  useOptionalGlobalAgentShell,
} from "../../agent/GlobalAgentProvider";
import { useI18n } from "../../i18n/context";
import { getEntityKey } from "../../lib/agent-store";
import { getActiveProviderRequestConfig } from "../../lib/ai-settings";
import { type AIDegradationInfo, extractAIDegradation } from "../../lib/ai-settings-api";
import {
  getDefaultImagePrompt,
  toAttachmentPayloads,
  type ChatImageAttachment,
} from "../../lib/chat-attachments";
import {
  buildTutorDraftStorageKey,
  createDebouncedDraftWriter,
  isChatDraftCancelledForKey,
  readChatDraft,
  type DebouncedDraftWriter,
} from "../../lib/chat-draft-storage";
import { AIFallbackBanner } from "../AIFallbackBanner";
import {
  createTutorMasteryCheck,
  createTutorSession,
  deleteTutorSession,
  fetchTutorSessionDetail,
  listStudentMistakes,
  listTutorSessions,
  streamTutorMessage,
  submitTutorMasteryCheck,
} from "../../lib/api";
import { formatLocalDateTime } from "../../lib/datetime";
import {
  getLocalizedErrorInfo,
  getLocalizedErrorMessage,
  isAIDailyQuotaExceededError,
} from "../../lib/errors";
import { createDeltaBatcher, type DeltaBatcher } from "../../lib/rafBatcher";
import { localizeSubjectName } from "../../lib/subject";
import { isAbortError } from "../../lib/useAsyncResource";
import { AIThreadSurface, type AIThreadMessageRenderContext } from "../chat/AIThreadSurface";
import { ChatComposer, type ChatScaffoldChip } from "../chat/ChatComposer";
import { ThinkingBubble } from "../chat/ThinkingBubble";
import { useChatScroll } from "../chat/useChatScroll";
import {
  useTutorExternalStoreRuntime,
  type TutorExternalMessage,
} from "./useTutorExternalStoreRuntime";
import { LazyMathFormulaInput } from "../stem/LazyMathFormulaInput";
import { TextbookChapterSelector } from "../textbooks/TextbookChapterSelector";
import { useConfirm } from "../ui/ConfirmDialog";
import { MessageImageAttachments } from "../ui/MessageImageAttachments";
import { InlineErrorAlert } from "../ui/InlineErrorAlert";
import { RichContentRenderer } from "../ui/RichContentRenderer";
import { CardListSkeleton, ContentFadeIn } from "../ui/Skeleton";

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
  pendingAttachments?: ChatImageAttachment[];
}

interface TutorMessageRowProps {
  msg: DisplayTutorMessage;
  sending: boolean;
  isEn: boolean;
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
  isEn,
  hintLevelBadge,
  stoppedNotice,
  sendFailedTag,
  retrySendBtn,
  restoreDraftBtn,
  onRetry,
  onRestoreDraft,
}: TutorMessageRowProps) {
  const isUser = msg.role === "user";
  const displayAttachments =
    msg.attachments && msg.attachments.length > 0
      ? msg.attachments
      : msg.pendingAttachments && msg.pendingAttachments.length > 0
        ? toAttachmentPayloads(msg.pendingAttachments)
        : undefined;
  return (
    <div className={`flex gap-3 ${isUser ? "flex-row-reverse" : "flex-row"}`}>
      <div
        className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl ${
          isUser
            ? "bg-[var(--role-primary)] text-[var(--role-primary-ink)]"
            : "bg-[var(--role-soft)] text-[var(--role-soft-ink)]"
        }`}
      >
        {isUser ? <User className="h-4 w-4" /> : <Bot className="h-4 w-4" />}
      </div>
      <div className="max-w-[82%] space-y-1.5">
        <div
          className={`rounded-2xl px-4 py-3 text-sm leading-relaxed ${
            isUser
              ? msg.failed
                ? "border border-[var(--tone-danger-border)] bg-[var(--role-primary)]/85 text-[var(--role-primary-ink)]"
                : "border border-[var(--role-primary-hover)] bg-[var(--role-primary)] text-[var(--role-primary-ink)]"
              : "border border-[var(--role-border)] bg-[var(--role-soft)]/50 text-[var(--ink-primary)]"
          }`}
        >
          {!isUser && msg.hintLevel > 0 && (
            <span className="mb-1.5 inline-flex items-center gap-1 rounded-full border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] px-2 py-0.5 text-[11px] font-semibold text-[var(--tone-warning-ink)]">
              <Lightbulb className="h-3 w-3" />
              {hintLevelBadge} #{msg.hintLevel}
            </span>
          )}
          <MessageImageAttachments attachments={displayAttachments} inverted={isUser} isEn={isEn} />
          <RichContentRenderer content={msg.content} inverted={isUser} />
          {msg.stopped && (
            <p
              className={`mt-2 text-[11px] font-medium ${
                isUser ? "text-[var(--role-primary-ink)]/75" : "text-[var(--ink-muted)]"
              }`}
            >
              {stoppedNotice}
            </p>
          )}
        </div>

        {msg.failed && isUser && (
          <div className="flex flex-wrap items-center justify-end gap-2 text-[11px]">
            <span className="inline-flex items-center gap-1 font-medium text-[var(--tone-danger-ink)]">
              <AlertCircle className="h-3.5 w-3.5" />
              {sendFailedTag}
            </span>
            <button
              type="button"
              disabled={sending}
              onClick={() => onRetry(msg)}
              className="inline-flex items-center gap-1 rounded-lg border border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] px-2.5 py-1 font-semibold text-[var(--tone-danger-ink)] hover:opacity-90 disabled:opacity-50"
            >
              <RotateCcw className="h-3 w-3" />
              {retrySendBtn}
            </button>
            <button
              type="button"
              disabled={sending}
              onClick={() => onRestoreDraft(msg)}
              className="inline-flex items-center gap-1 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] px-2.5 py-1 font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] disabled:opacity-50"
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
  focusMode?: boolean;
  initialSessionId?: string | null;
  onSessionChange?: (sessionId: string | null) => void;
  agentContext?: AgentContextPayload;
  focusedEntityKey?: string | null;
  detachedContextKeys?: ReadonlySet<string>;
  /** 可选外部草稿作用域键（默认从 GlobalAgentShell 自动读取 userId::role::scope） */
  draftScopeKey?: string;
}

const SCAFFOLD_STAGES: TutorScaffoldStage[] = ["understand", "plan", "derive", "verify"];

export function SocraticTutorPanel({
  courses,
  assignments,
  aiSettings,
  launchContext,
  onConsumeLaunchContext,
  compact = false,
  focusMode = false,
  initialSessionId,
  onSessionChange,
  agentContext,
  focusedEntityKey,
  detachedContextKeys,
  draftScopeKey,
}: SocraticTutorPanelProps) {
  const { locale, t, pick } = useI18n();
  const confirm = useConfirm();
  const agentShell = useOptionalGlobalAgentShell();
  const agentBridge = useOptionalGlobalAgentBridge();
  const agentActions = useOptionalGlobalAgentActions();
  const effectiveAgentContext = agentContext ?? agentBridge?.agentContext;
  const effectiveFocusedKey = focusedEntityKey ?? agentBridge?.focusedEntityKey ?? null;
  const effectiveDetachedKeys = detachedContextKeys ?? agentBridge?.detachedContextKeys;
  const effectiveDraftScopeKey =
    draftScopeKey ?? agentShell?.scopeKey ?? "anonymous::student::default";
  const tutorSyncVersion = agentBridge?.tutorSyncVersion ?? 0;
  const notifyTutorSessionsUpdated = agentActions?.notifyTutorSessionsUpdated;

  const [sessions, setSessions] = useState<TutorSessionItem[]>([]);
  const [activeDetail, setActiveDetail] = useState<{
    session: TutorSessionItem;
    messages: DisplayTutorMessage[];
    scaffoldStage?: TutorScaffoldStage;
    hintsUsed?: number;
    maxHintLevel?: number;
  } | null>(null);
  const [mistakes, setMistakes] = useState<MistakeNotebookItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [sessionsReady, setSessionsReady] = useState(false);
  const [showSessionsInFocus, setShowSessionsInFocus] = useState(false);
  const [mobileContextExpanded, setMobileContextExpanded] = useState(false);
  const [aiDegradation, setAiDegradation] = useState<AIDegradationInfo | null>(null);

  // Mastery variant self-check state ("学会了 · 变式自测")
  const [masteryCheck, setMasteryCheck] = useState<TutorMasteryCheckResponse | null>(null);
  const [masteryAnswer, setMasteryAnswer] = useState("");
  const [masteryLoading, setMasteryLoading] = useState(false);
  const [masterySubmitting, setMasterySubmitting] = useState(false);
  const [masteryResult, setMasteryResult] = useState<SubmitTutorMasteryCheckResponse | null>(null);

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

  // Chat input & scoped draft persistence
  const initialDraftKey = buildTutorDraftStorageKey(
    effectiveDraftScopeKey,
    initialSessionId ?? null,
  );
  const [input, setInput] = useState(() => readChatDraft(initialDraftKey));
  const [imageAttachments, setImageAttachments] = useState<ChatImageAttachment[]>([]);
  const draftWriterRef = useRef<DebouncedDraftWriter | null>(null);
  if (!draftWriterRef.current) {
    draftWriterRef.current = createDebouncedDraftWriter();
  }
  const loadedDraftKeyRef = useRef<string>(initialDraftKey);
  const [showFormulaBar, setShowFormulaBar] = useState(false);
  const [formulaLatex, setFormulaLatex] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<string | undefined>(undefined);

  const handlingLaunchRef = useRef(false);
  const detailAbortRef = useRef<AbortController | null>(null);
  const detailSeqRef = useRef(0);
  const streamAbortRef = useRef<AbortController | null>(null);
  const deltaBatcherRef = useRef<DeltaBatcher | null>(null);
  const handleSendRef = useRef<
    (opts?: {
      overrideText?: string;
      requestHint?: boolean;
      retryMessageId?: string;
      retryAttachments?: ChatImageAttachment[];
    }) => Promise<void>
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
  }, [loadSessions, initialSessionId, tutorSyncVersion]);

  const activeSessionIdVal = activeDetail?.session.id ?? null;
  const tutorDraftKey = useMemo(
    () => buildTutorDraftStorageKey(effectiveDraftScopeKey, activeSessionIdVal ?? initialSessionId),
    [effectiveDraftScopeKey, activeSessionIdVal, initialSessionId],
  );

  // Restore scoped draft & clear ephemeral image attachments when user/scope/session changes
  useEffect(() => {
    if (loadedDraftKeyRef.current === tutorDraftKey) return;
    if (isChatDraftCancelledForKey(loadedDraftKeyRef.current)) {
      draftWriterRef.current?.cancel();
    } else {
      draftWriterRef.current?.flush();
    }
    loadedDraftKeyRef.current = tutorDraftKey;
    setInput(readChatDraft(tutorDraftKey));
    setImageAttachments([]);
  }, [tutorDraftKey]);

  // Debounced write whenever user edits draft for the currently loaded key
  useEffect(() => {
    if (loadedDraftKeyRef.current !== tutorDraftKey) return;
    draftWriterRef.current?.schedule(tutorDraftKey, input);
  }, [tutorDraftKey, input]);

  // Flush pending debounced draft write before reload; cancel on unmount so sign-out cleanup is never reverted
  useEffect(() => {
    const handleBeforeUnload = () => {
      draftWriterRef.current?.flush();
    };
    if (typeof window !== "undefined") {
      window.addEventListener("beforeunload", handleBeforeUnload);
    }
    return () => {
      if (typeof window !== "undefined") {
        window.removeEventListener("beforeunload", handleBeforeUnload);
      }
      draftWriterRef.current?.cancel();
    };
  }, []);

  useEffect(() => {
    onSessionChange?.(activeSessionIdVal);
  }, [activeSessionIdVal, onSessionChange]);

  // Clear mastery self-check card when switching sessions
  useEffect(() => {
    setMasteryCheck(null);
    setMasteryAnswer("");
    setMasteryResult(null);
  }, [activeSessionIdVal]);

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
          notifyTutorSessionsUpdated?.();
        }

        if (detail) {
          if (ctx.initialPrompt) {
            const nextDraftKey = buildTutorDraftStorageKey(
              effectiveDraftScopeKey,
              detail.session.id,
            );
            draftWriterRef.current?.flush();
            loadedDraftKeyRef.current = nextDraftKey;
          }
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
    notifyTutorSessionsUpdated,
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
      notifyTutorSessionsUpdated?.();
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
      notifyTutorSessionsUpdated?.();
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
    retryAttachments?: ChatImageAttachment[];
  }) {
    if (sending) return;
    const requestHint = Boolean(opts?.requestHint);
    const isUserComposed = !opts?.overrideText && !opts?.retryMessageId;
    const attachmentsToSend =
      opts?.retryAttachments !== undefined
        ? opts.retryAttachments
        : isUserComposed
          ? imageAttachments
          : [];
    const hasImages = attachmentsToSend.length > 0;
    const rawUserInput = opts?.overrideText ?? input;
    const text =
      rawUserInput.trim() ||
      (requestHint ? t.student.tutorNeedHintBtn : hasImages ? getDefaultImagePrompt("tutor", locale) : "");
    if (!text) return;

    const draftKeyBeforeSend = tutorDraftKey;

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
          attachments: hasImages ? toAttachmentPayloads(attachmentsToSend) : undefined,
          pendingAttachments: hasImages ? attachmentsToSend : undefined,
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
          if (hasImages) {
            setImageAttachments([]);
          }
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
          attachments: hasImages ? toAttachmentPayloads(attachmentsToSend) : undefined,
          requestHint,
          agentContext: effectiveAgentContext,
        },
        {
          signal: controller.signal,
          onDelta: (delta) => {
            batcher.push(delta);
          },
        },
      );

      batcher.flush();
      if (isUserComposed) {
        draftWriterRef.current?.clear(draftKeyBeforeSend);
        draftWriterRef.current?.clear(
          buildTutorDraftStorageKey(effectiveDraftScopeKey, targetSessionId),
        );
      }
      setAiDegradation(extractAIDegradation(res));
      setActiveDetail((prev) => {
        if (prev && prev.session.id !== targetSessionId) return prev;
        return {
          session: res.session,
          scaffoldStage: res.scaffoldStage ?? prev?.scaffoldStage,
          hintsUsed: res.hintsUsed ?? prev?.hintsUsed,
          maxHintLevel: res.maxHintLevel ?? prev?.maxHintLevel,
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
      notifyTutorSessionsUpdated?.();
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
        const errInfo = getLocalizedErrorInfo(err, t, t.ai.errorMessage);
        setError(errInfo.message);
        setErrorCode(
          errInfo.code ?? (isAIDailyQuotaExceededError(err) ? "AI_DAILY_QUOTA_EXCEEDED" : undefined),
        );
        if (isUserComposed && loadedDraftKeyRef.current === draftKeyBeforeSend) {
          if (rawUserInput) {
            setInput(rawUserInput);
            draftWriterRef.current?.schedule(draftKeyBeforeSend, rawUserInput);
          }
          if (hasImages) {
            setImageAttachments(attachmentsToSend);
          }
        }
        setActiveDetail((prev) =>
          prev && prev.session.id === targetSessionId
            ? {
                ...prev,
                messages: prev.messages
                  .filter((m) => m.id !== streamingAssistantId)
                  .map((m) =>
                    m.id === optimisticId
                      ? {
                          ...m,
                          failed: true,
                          pendingAttachments: hasImages ? attachmentsToSend : m.pendingAttachments,
                        }
                      : m,
                  ),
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
    const retryAttachments: ChatImageAttachment[] | undefined =
      msg.pendingAttachments && msg.pendingAttachments.length > 0
        ? msg.pendingAttachments
        : msg.attachments && msg.attachments.length > 0
          ? msg.attachments.map((att, idx) => ({
              id: `${msg.id}_att_${idx}`,
              name: att.name?.trim() || `image-${idx + 1}`,
              mimeType: att.mimeType?.trim() || "image/jpeg",
              sizeBytes: att.dataUrl.length,
              dataUrl: att.dataUrl,
            }))
          : undefined;
    void handleSendRef.current({
      overrideText: msg.content,
      requestHint: msg.requestHint,
      retryMessageId: msg.id,
      retryAttachments,
    });
  }, []);

  const handleRestoreDraft = useCallback((msg: DisplayTutorMessage) => {
    setInput(msg.content);
    const restoredAttachments: ChatImageAttachment[] =
      msg.pendingAttachments && msg.pendingAttachments.length > 0
        ? msg.pendingAttachments
        : msg.attachments && msg.attachments.length > 0
          ? msg.attachments.map((att, idx) => ({
              id: `${msg.id}_att_${idx}`,
              name: att.name?.trim() || `image-${idx + 1}`,
              mimeType: att.mimeType?.trim() || "image/jpeg",
              sizeBytes: att.dataUrl.length,
              dataUrl: att.dataUrl,
            }))
          : [];
    if (restoredAttachments.length > 0) {
      setImageAttachments(restoredAttachments);
    }
    setActiveDetail((prev) =>
      prev ? { ...prev, messages: prev.messages.filter((m) => m.id !== msg.id) } : prev,
    );
    setError(null);
    setErrorCode(undefined);
  }, []);

  const linkedAssignment = activeDetail?.session.assignmentId
    ? assignments.find((a) => a.id === activeDetail.session.assignmentId)
    : undefined;
  const linkedMistake = activeDetail?.session.mistakeId
    ? mistakes.find((m) => m.id === activeDetail.session.mistakeId)
    : undefined;

  const maxHintLevel = activeDetail?.maxHintLevel ?? 4;
  const hintsUsed = useMemo(() => {
    if (typeof activeDetail?.hintsUsed === "number") {
      return Math.min(maxHintLevel, activeDetail.hintsUsed);
    }
    const counted = (activeDetail?.messages ?? []).filter(
      (m) => m.role === "assistant" && m.hintLevel > 0,
    ).length;
    return Math.min(maxHintLevel, counted);
  }, [activeDetail?.hintsUsed, activeDetail?.messages, maxHintLevel]);

  const currentStage: TutorScaffoldStage = activeDetail?.scaffoldStage ?? "understand";
  const currentStageIdx = Math.max(0, SCAFFOLD_STAGES.indexOf(currentStage));

  const stageLabels: Record<TutorScaffoldStage, string> = {
    understand: t.student.tutorStageUnderstand,
    plan: t.student.tutorStagePlan,
    derive: t.student.tutorStageDerive,
    verify: t.student.tutorStageVerify,
  };

  const liveEntities = useMemo(() => {
    const entities = effectiveAgentContext?.entities ?? [];
    if (!effectiveDetachedKeys || effectiveDetachedKeys.size === 0) return entities;
    return entities.filter((e) => !effectiveDetachedKeys.has(getEntityKey(e)));
  }, [effectiveAgentContext?.entities, effectiveDetachedKeys]);

  async function handleStartMasteryCheck() {
    if (!activeDetail?.session.id || masteryLoading || sending) return;
    setMasteryLoading(true);
    setMasteryResult(null);
    setMasteryAnswer("");
    setError(null);
    setErrorCode(undefined);
    try {
      const providerCfg = getActiveProviderRequestConfig(aiSettings);
      const res = await createTutorMasteryCheck(activeDetail.session.id, {
        ...providerCfg,
        locale,
      });
      setMasteryCheck(res);
    } catch (err) {
      setError(getLocalizedErrorMessage(err, t, t.ai.errorMessage));
      setErrorCode(isAIDailyQuotaExceededError(err) ? "AI_DAILY_QUOTA_EXCEEDED" : undefined);
    } finally {
      setMasteryLoading(false);
    }
  }

  async function handleSubmitMasteryCheck() {
    if (!activeDetail?.session.id || !masteryCheck || !masteryAnswer.trim() || masterySubmitting) {
      return;
    }
    setMasterySubmitting(true);
    setError(null);
    setErrorCode(undefined);
    try {
      const providerCfg = getActiveProviderRequestConfig(aiSettings);
      const res = await submitTutorMasteryCheck(
        activeDetail.session.id,
        masteryCheck.practiceSession.id,
        {
          ...providerCfg,
          locale,
          answer: masteryAnswer.trim(),
        },
      );
      setMasteryResult(res);
    } catch (err) {
      setError(getLocalizedErrorMessage(err, t, t.ai.errorMessage));
      setErrorCode(isAIDailyQuotaExceededError(err) ? "AI_DAILY_QUOTA_EXCEEDED" : undefined);
    } finally {
      setMasterySubmitting(false);
    }
  }

  const showSidebar = compact || !focusMode || showSessionsInFocus;
  const hasLinkedContext = Boolean(
    linkedAssignment ||
      linkedMistake ||
      activeDetail?.session.textbookTitle ||
      activeDetail?.session.chapterTitle,
  );
  const hasLiveContext = Boolean(
    effectiveAgentContext && (liveEntities.length > 0 || effectiveAgentContext.summary),
  );
  const hasMobileCollapsibleContext = hasLinkedContext || hasLiveContext;
  const mobileContextSummary = linkedAssignment
    ? pick(linkedAssignment.titleZh, linkedAssignment.titleEn)
    : linkedMistake
      ? linkedMistake.knowledgePoint
      : activeDetail?.session.chapterTitle
        ? pick(activeDetail.session.chapterTitle, activeDetail.session.chapterTitleEn)
        : activeDetail?.session.textbookTitle
          ? pick(activeDetail.session.textbookTitle, activeDetail.session.textbookTitleEn)
          : liveEntities[0]?.label ?? effectiveAgentContext?.summary ?? "";
  const activeStage = SCAFFOLD_STAGES[currentStageIdx] ?? SCAFFOLD_STAGES[0];

  const visibleTutorMessages = useMemo<TutorExternalMessage[]>(() => {
    if (!activeDetail) return [];
    return activeDetail.messages.filter(
      (msg) => !(msg.role === "assistant" && msg.streaming && !msg.content),
    );
  }, [activeDetail]);

  const handleRuntimeSendText = useCallback(async (text: string) => {
    await handleSendRef.current({ overrideText: text });
  }, []);

  const handleRuntimeSelectSession = useCallback(async (sessionId: string) => {
    await handleSelectSession(sessionId);
  }, []);

  const handleRuntimeNewSession = useCallback(() => {
    setShowNewForm(true);
  }, []);

  const tutorRuntime = useTutorExternalStoreRuntime({
    messages: visibleTutorMessages,
    sessions,
    activeSessionId: activeSessionIdVal,
    sending,
    loadingSession: loading,
    onSendText: handleRuntimeSendText,
    onStop: handleStop,
    onSelectSession: handleRuntimeSelectSession,
    onNewSession: handleRuntimeNewSession,
  });

  const renderTutorMessage = useCallback(
    ({ externalMessages }: AIThreadMessageRenderContext) => {
      const msg = externalMessages[0] as DisplayTutorMessage | undefined;
      if (!msg) return null;
      return (
        <TutorMessageRow
          msg={msg}
          sending={sending}
          isEn={locale === "en"}
          hintLevelBadge={t.student.tutorHintLevelBadge}
          stoppedNotice={t.ai.stoppedNotice}
          sendFailedTag={t.ai.sendFailedTag}
          retrySendBtn={t.ai.retrySendBtn}
          restoreDraftBtn={t.ai.restoreDraftBtn}
          onRetry={handleRetryMessage}
          onRestoreDraft={handleRestoreDraft}
        />
      );
    },
    [
      handleRestoreDraft,
      handleRetryMessage,
      locale,
      sending,
      t.ai.restoreDraftBtn,
      t.ai.retrySendBtn,
      t.ai.sendFailedTag,
      t.ai.stoppedNotice,
      t.student.tutorHintLevelBadge,
    ],
  );

  const showThinkingBubble =
    sending &&
    !(activeDetail?.messages ?? []).some(
      (m) => m.role === "assistant" && m.streaming && m.content.length > 0,
    );

  return (
    <div
      className={
        compact
          ? "flex h-full flex-col gap-3"
          : focusMode && !showSessionsInFocus
            ? "grid gap-4 lg:grid-cols-12"
            : "grid gap-4 lg:grid-cols-12"
      }
    >
      {/* Left Sidebar: Persistent Tutor Sessions (auto-collapsed in focus mode with header toggle) */}
      {showSidebar && (
      <aside
        data-testid="socratic-sessions-sidebar"
        className={
          compact
            ? "rounded-xl border border-[var(--student-soft-border)] bg-[var(--surface-card)] p-2.5 shadow-2xs"
            : "flex max-h-[calc(100vh-11rem)] flex-col overflow-y-auto rounded-2xl border border-[var(--student-soft-border)] bg-[var(--surface-card)] p-3.5 shadow-2xs lg:col-span-4"
        }
      >
        <div className="flex items-center justify-between gap-2 pb-3">
          <h2 className="text-sm font-bold text-[var(--ink-primary)]">{t.student.tutorSessionsTitle}</h2>
          <button
            type="button"
            onClick={() => setShowNewForm((v) => !v)}
            className="inline-flex items-center gap-1 rounded-lg bg-[var(--role-primary)] px-2.5 py-1.5 text-xs font-semibold text-[var(--role-primary-ink)] hover:bg-[var(--role-primary-hover)]"
          >
            <MessageSquarePlus className="h-3.5 w-3.5" />
            {t.student.tutorNewSessionBtn}
          </button>
        </div>

        {/* New Session Context Picker */}
        {showNewForm && (
          <form
            onSubmit={handleCreateSession}
            className="mb-4 space-y-2.5 rounded-xl border border-[var(--role-border)] bg-[var(--role-soft)]/50 p-3"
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
              <label className="block text-[11px] font-semibold text-[var(--ink-secondary)]">
                {t.student.tutorContextSubject}
              </label>
              <input
                type="text"
                list="student-course-subjects"
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                placeholder={t.student.mistakeSubjectPlaceholder}
                className="mt-1 w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface-input)] px-2.5 py-1.5 text-xs text-[var(--ink-primary)] focus:border-[var(--surface-border-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
              />
              <datalist id="student-course-subjects">
                {courses.map((c) => (
                  <option key={c.id} value={pick(c.nameZh, c.nameEn)} />
                ))}
              </datalist>
            </div>

            <div>
              <label className="block text-[11px] font-semibold text-[var(--ink-secondary)]">
                {t.student.tutorContextAssignment}
              </label>
              <select
                value={assignmentId}
                onChange={(e) => setAssignmentId(e.target.value)}
                className="mt-1 w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface-input)] px-2.5 py-1.5 text-xs text-[var(--ink-primary)] focus:border-[var(--surface-border-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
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
              <label className="block text-[11px] font-semibold text-[var(--ink-secondary)]">
                {t.student.tutorContextMistake}
              </label>
              <select
                value={mistakeId}
                onChange={(e) => setMistakeId(e.target.value)}
                className="mt-1 w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface-input)] px-2.5 py-1.5 text-xs text-[var(--ink-primary)] focus:border-[var(--surface-border-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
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
              className="w-full rounded-lg bg-[var(--role-primary)] px-3 py-2 text-xs font-semibold text-[var(--role-primary-ink)] hover:bg-[var(--role-primary-hover)] disabled:opacity-50"
            >
              {t.student.tutorCreateSessionBtn}
            </button>
          </form>
        )}

        {/* Session List */}
        {loading && sessions.length === 0 ? (
          <CardListSkeleton count={3} />
        ) : sessions.length === 0 ? (
          <p className="rounded-xl bg-[var(--surface-muted)] p-3 text-xs text-[var(--ink-secondary)]">
            {t.student.tutorEmptySession}
          </p>
        ) : (
          <ContentFadeIn className="space-y-2">
            {sessions.map((s) => {
              const active = activeDetail?.session.id === s.id;
              return (
                <div
                  key={s.id}
                  className={`flex items-start justify-between gap-2 rounded-xl border p-3 transition ${
                    active
                      ? "border-[var(--role-primary)] bg-[var(--role-soft)]/60"
                      : "border-[var(--surface-border)] bg-[var(--surface-muted)]/60 hover:border-[var(--role-border)]"
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => void handleSelectSession(s.id)}
                    className="min-w-0 flex-1 text-left"
                  >
                    <p className="truncate text-xs font-semibold text-[var(--ink-primary)]">{s.title}</p>
                    {s.subject && (
                      <p className="mt-0.5 truncate text-[11px] text-[var(--role-soft-ink)]">
                        {localizeSubjectName(s.subject, locale)}
                      </p>
                    )}
                    <p className="mt-1 text-[10px] text-[var(--ink-muted)] tabular-nums">
                      {formatLocalDateTime(s.updatedAt, locale)} · {s.messageCount}{" "}
                      {t.common.msgsUnit}
                    </p>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDeleteSession(s.id)}
                    title={t.student.tutorDeleteSessionBtn}
                    className="rounded-lg p-1 text-[var(--ink-muted)] hover:bg-[var(--tone-danger-bg)] hover:text-[var(--tone-danger-ink)]"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              );
            })}
          </ContentFadeIn>
        )}
      </aside>
      )}

      {/* Right Main Panel: Socratic Chat */}
      <section
        data-testid="socratic-chat-section"
        className={
          compact
            ? "flex min-h-[360px] flex-1 flex-col overflow-hidden rounded-xl border border-[var(--student-soft-border)] bg-[var(--surface-card)] shadow-2xs"
            : `flex ${
                focusMode
                  ? "h-[calc(100dvh-6.5rem)] sm:h-[calc(100vh-9.5rem)]"
                  : "h-[calc(100dvh-7.5rem)] sm:h-[calc(100vh-11.5rem)]"
              } min-h-[460px] max-h-[780px] flex-col overflow-hidden rounded-2xl border border-[var(--student-soft-border)] bg-[var(--surface-card)] shadow-2xs ${
                showSidebar ? "lg:col-span-8" : "lg:col-span-12"
              }`
        }
      >
        <div
          data-testid="socratic-chat-header"
          className="shrink-0 border-b border-[var(--surface-border)] px-3 py-2 sm:px-3.5 sm:py-2.5"
        >
          {/* Compact Row 1: Title + Inline Context Pills (sm+) + Mode/Hint Badges */}
          <div className="flex items-center justify-between gap-2 sm:flex-wrap">
            <div className="flex min-w-0 flex-1 items-center gap-2">
              {focusMode && !compact && (
                <button
                  type="button"
                  data-testid="socratic-toggle-sessions-btn"
                  aria-pressed={showSessionsInFocus}
                  onClick={() => setShowSessionsInFocus((v) => !v)}
                  title={locale === "en" ? "Toggle session list" : "展开/收起会话列表"}
                  className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-[var(--surface-border)] bg-[var(--surface-muted)] text-[var(--ink-secondary)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
                >
                  <PanelLeft className="h-3.5 w-3.5" />
                </button>
              )}
              <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[var(--role-soft)] text-[var(--role-soft-ink)]">
                <Sparkles className="h-4 w-4" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5 sm:flex-wrap">
                  <h2 className="truncate text-sm font-bold text-[var(--ink-primary)]">
                    {activeDetail?.session.title || t.student.aiTutorTitle}
                  </h2>
                  {hasLinkedContext && (
                    <div className="hidden flex-wrap items-center gap-1.5 sm:inline-flex">
                      {linkedAssignment && (
                        <span className="inline-flex max-w-[180px] items-center gap-1 truncate rounded-md border border-[var(--role-border)] bg-[var(--role-soft)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--role-soft-ink)]">
                          <ClipboardCheck className="h-2.5 w-2.5 shrink-0" />
                          <span className="truncate">
                            {pick(linkedAssignment.titleZh, linkedAssignment.titleEn)}
                          </span>
                        </span>
                      )}
                      {linkedMistake && (
                        <span className="inline-flex max-w-[180px] items-center gap-1 truncate rounded-md border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--tone-warning-ink)]">
                          <BookMarked className="h-2.5 w-2.5 shrink-0" />
                          <span className="truncate">{linkedMistake.knowledgePoint}</span>
                        </span>
                      )}
                      {(activeDetail?.session.textbookTitle || activeDetail?.session.chapterTitle) && (
                        <span className="inline-flex max-w-[180px] items-center truncate rounded-md border border-[var(--role-border)] bg-[var(--role-soft)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--role-soft-ink)]">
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
                  )}
                </div>
                {!focusMode && !compact && (
                  <p className="hidden truncate text-[11px] text-[var(--ink-muted)] sm:block">
                    {t.student.tutorSocraticNotice}
                  </p>
                )}
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <span className="hidden rounded-full bg-[var(--role-soft)] px-2 py-0.5 text-[11px] font-semibold text-[var(--role-soft-ink)] sm:inline-flex">
                {compact ? t.student.tutorModeSideBadge : t.student.tutorModeFocusBadge}
              </span>
              <span className="rounded-full border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] px-2 py-0.5 text-[11px] font-semibold text-[var(--tone-warning-ink)] tabular-nums">
                {t.student.tutorHintCounterLabel
                  .replace("{used}", String(hintsUsed))
                  .replace("{max}", String(maxHintLevel))}
              </span>
            </div>
          </div>

          {/* Mobile (< 640px) Single-Line Compact Stage Indicator + Collapsible Context Capsule */}
          <div className="mt-1.5 flex items-center justify-between gap-2 sm:hidden">
            <div
              data-testid="socratic-mobile-stage-indicator"
              className="inline-flex min-w-0 items-center gap-1.5 rounded-full bg-[var(--surface-muted)] px-2 py-0.5 text-[11px] font-semibold text-[var(--ink-primary)]"
            >
              <span className="inline-flex items-center gap-1" aria-hidden="true">
                {SCAFFOLD_STAGES.map((stage, idx) => (
                  <span
                    key={stage}
                    className={`h-1.5 w-1.5 rounded-full ${
                      idx === currentStageIdx
                        ? "bg-[var(--role-primary)]"
                        : idx < currentStageIdx
                          ? "bg-[var(--role-soft-ink)]/60"
                          : "bg-[var(--ink-muted)]/35"
                    }`}
                  />
                ))}
              </span>
              <span className="tabular-nums text-[var(--role-soft-ink)]">
                {currentStageIdx + 1}/{SCAFFOLD_STAGES.length}
              </span>
              <span className="truncate">{stageLabels[activeStage]}</span>
            </div>

            {hasMobileCollapsibleContext && (
              <button
                type="button"
                data-testid="socratic-mobile-context-toggle"
                aria-expanded={mobileContextExpanded}
                onClick={() => setMobileContextExpanded((prev) => !prev)}
                className="inline-flex min-w-0 shrink items-center gap-1 rounded-full border border-[var(--role-border)] bg-[var(--role-soft)] px-2 py-0.5 text-[11px] font-semibold text-[var(--role-soft-ink)] transition hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
              >
                <Layers className="h-3 w-3 shrink-0" aria-hidden="true" />
                <span className="max-w-[120px] truncate">
                  {mobileContextSummary || t.student.tutorLiveContextLabel}
                </span>
                {mobileContextExpanded ? (
                  <ChevronUp className="h-3 w-3 shrink-0" aria-hidden="true" />
                ) : (
                  <ChevronDown className="h-3 w-3 shrink-0" aria-hidden="true" />
                )}
              </button>
            )}
          </div>

          {mobileContextExpanded && hasMobileCollapsibleContext && (
            <div
              data-testid="socratic-mobile-context-drawer"
              className="mt-1.5 flex flex-wrap items-center gap-1.5 rounded-lg border border-[var(--role-border)] bg-[var(--role-soft)]/50 px-2 py-1.5 text-[11px] sm:hidden"
            >
              {linkedAssignment && (
                <span className="inline-flex max-w-full items-center gap-1 truncate rounded-md border border-[var(--role-border)] bg-[var(--surface-card)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--role-soft-ink)]">
                  <ClipboardCheck className="h-2.5 w-2.5 shrink-0" />
                  <span className="truncate">
                    {pick(linkedAssignment.titleZh, linkedAssignment.titleEn)}
                  </span>
                </span>
              )}
              {linkedMistake && (
                <span className="inline-flex max-w-full items-center gap-1 truncate rounded-md border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--tone-warning-ink)]">
                  <BookMarked className="h-2.5 w-2.5 shrink-0" />
                  <span className="truncate">{linkedMistake.knowledgePoint}</span>
                </span>
              )}
              {(activeDetail?.session.textbookTitle || activeDetail?.session.chapterTitle) && (
                <span className="inline-flex max-w-full items-center truncate rounded-md border border-[var(--role-border)] bg-[var(--surface-card)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--role-soft-ink)]">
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
              {hasLiveContext && effectiveAgentContext && (
                <>
                  {liveEntities.slice(0, 2).map((entity) => {
                    const key = getEntityKey(entity);
                    const isFocused = effectiveFocusedKey === key;
                    return (
                      <span
                        key={key}
                        className={`max-w-[160px] truncate rounded-full px-2 py-0.5 text-[10px] font-medium ${
                          isFocused
                            ? "bg-[var(--role-primary)] text-[var(--role-primary-ink)]"
                            : "border border-[var(--role-border)] bg-[var(--surface-card)] text-[var(--role-soft-ink)]"
                        }`}
                      >
                        {entity.label}
                      </span>
                    );
                  })}
                  {liveEntities.length === 0 && effectiveAgentContext.summary && (
                    <span className="max-w-full truncate text-[10px] text-[var(--role-soft-ink)]">
                      {effectiveAgentContext.summary}
                    </span>
                  )}
                </>
              )}
            </div>
          )}

          {/* Desktop/Tablet (sm+) Row 2: 4-Stage Socratic Stepper + Inline Real-Time Workspace Context */}
          <div className="mt-2 hidden flex-wrap items-center justify-between gap-2 sm:flex">
            <div
              data-testid="socratic-scaffold-stepper"
              className="flex items-center gap-1 overflow-x-auto"
            >
              {SCAFFOLD_STAGES.map((stage, idx) => {
                const isCompleted = idx < currentStageIdx;
                const isCurrent = idx === currentStageIdx;
                return (
                  <div key={stage} className="flex items-center gap-1">
                    <span
                      className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold transition ${
                        isCurrent
                          ? "bg-[var(--role-primary)] text-[var(--role-primary-ink)] shadow-2xs"
                          : isCompleted
                            ? "bg-[var(--role-soft)] text-[var(--role-soft-ink)]"
                            : "bg-[var(--surface-muted)] text-[var(--ink-muted)]"
                      }`}
                    >
                      <span>{idx + 1}.</span>
                      <span>{stageLabels[stage]}</span>
                    </span>
                    {idx < SCAFFOLD_STAGES.length - 1 && (
                      <span className="text-[10px] text-[var(--ink-muted)]" aria-hidden="true">
                        →
                      </span>
                    )}
                  </div>
                );
              })}
            </div>

            {hasLiveContext && effectiveAgentContext && (
              <div
                data-testid="socratic-live-context-strip"
                className="flex flex-wrap items-center gap-1 rounded-lg border border-[var(--role-border)] bg-[var(--role-soft)] px-2 py-0.5 text-[11px]"
              >
                <span className="inline-flex items-center gap-1 font-semibold text-[var(--role-soft-ink)]">
                  <Layers className="h-3 w-3" />
                  {t.student.tutorLiveContextLabel}:
                </span>
                {liveEntities.slice(0, 2).map((entity) => {
                  const key = getEntityKey(entity);
                  const isFocused = effectiveFocusedKey === key;
                  return (
                    <span
                      key={key}
                      className={`max-w-[140px] truncate rounded-full px-2 py-0.5 font-medium ${
                        isFocused
                          ? "bg-[var(--role-primary)] text-[var(--role-primary-ink)]"
                          : "border border-[var(--role-border)] bg-[var(--surface-card)] text-[var(--role-soft-ink)]"
                      }`}
                    >
                      {entity.label}
                    </span>
                  );
                })}
                {liveEntities.length === 0 && effectiveAgentContext.summary && (
                  <span className="max-w-[180px] truncate text-[var(--role-soft-ink)]">
                    {effectiveAgentContext.summary}
                  </span>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Shared @assistant-ui/react AIThreadSurface (Messages Feed + Composer) */}
        <AIThreadSurface
          runtime={tutorRuntime}
          variant="full"
          dataTestId="socratic-tutor-thread"
          ariaLabel={t.student.aiTutorTitle}
          viewportRef={containerRef}
          onViewportScroll={handleScroll}
          showScrollToBottom
          scrollToBottomLabel={locale === "en" ? "Scroll to bottom" : "回到底部"}
          beforeMessagesSlot={
            <AIFallbackBanner
              degraded={aiDegradation?.degraded}
              reason={aiDegradation?.reason}
              provider={aiDegradation?.provider}
              model={aiDegradation?.model}
            />
          }
          emptySlot={
            <div className="flex h-full min-h-[180px] flex-col items-center justify-center rounded-xl bg-[var(--student-soft-card)] p-5 text-center">
              <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--role-soft)] text-[var(--role-soft-ink)]">
                <Sparkles className="h-6 w-6" />
              </div>
              <p className="mt-3 max-w-md text-sm text-[var(--ink-secondary)]">
                {t.student.tutorEmptySession}
              </p>
              <div className="mt-4 flex flex-wrap justify-center gap-2">
                {scaffoldChips.map((chip) => (
                  <button
                    key={chip.label}
                    type="button"
                    disabled={sending}
                    onClick={() => void handleSend({ overrideText: chip.prompt })}
                    className="rounded-full border border-[var(--role-border)] bg-[var(--surface-card)] px-3.5 py-1.5 text-xs font-medium text-[var(--role-soft-ink)] shadow-2xs transition hover:bg-[var(--role-soft)] disabled:opacity-50"
                  >
                    {chip.label}
                  </button>
                ))}
              </div>
            </div>
          }
          renderUserMessage={renderTutorMessage}
          renderAssistantMessage={renderTutorMessage}
          runningIndicator={
            showThinkingBubble ? (
              <ThinkingBubble label={t.ai.thinkingLabel} accent="emerald" />
            ) : null
          }
          customComposerSlot={
            <>
        {error && (
          <InlineErrorAlert
            message={error}
            errorCode={errorCode}
            onDismiss={() => {
              setError(null);
              setErrorCode(undefined);
            }}
            dismissLabel={t.common.dismiss}
            className="mx-4 mb-2"
          />
        )}

        {/* Inline 1-Question Variant Mastery Self-Check Card */}
        {(masteryLoading || masteryCheck) && (
          <div
            data-testid="socratic-mastery-check-card"
            className="mx-3 mb-2 rounded-xl border border-[var(--role-border)] bg-[var(--role-soft)]/60 p-3 text-xs sm:mx-4"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 font-bold text-[var(--role-soft-ink)]">
                <CheckCircle2 className="h-4 w-4 text-[var(--role-soft-ink)]" />
                <span>{t.student.tutorMasteryCheckTitle}</span>
                {masteryCheck?.knowledgePoint && (
                  <span className="rounded-full border border-[var(--role-border)] bg-[var(--surface-card)] px-2 py-0.5 text-[10px] font-semibold text-[var(--role-soft-ink)]">
                    {masteryCheck.knowledgePoint}
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={() => {
                  setMasteryCheck(null);
                  setMasteryResult(null);
                  setMasteryAnswer("");
                }}
                className="rounded p-0.5 text-[var(--role-soft-ink)] hover:bg-[var(--surface-hover)]"
                aria-label={t.common.dismiss}
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>

            {masteryLoading ? (
              <div className="mt-2 flex items-center gap-2 text-[var(--role-soft-ink)]">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                <span>{t.student.tutorMasteryCheckLoading}</span>
              </div>
            ) : masteryCheck ? (
              <div className="mt-2 space-y-2">
                <div className="rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] p-2.5 text-[var(--ink-primary)]">
                  <RichContentRenderer content={masteryCheck.question.prompt} />
                </div>

                {!masteryResult ? (
                  <>
                    {masteryCheck.question.options && masteryCheck.question.options.length > 0 ? (
                      <div className="grid gap-1.5 sm:grid-cols-2">
                        {masteryCheck.question.options.map((opt) => (
                          <button
                            key={opt}
                            type="button"
                            onClick={() => setMasteryAnswer(opt)}
                            className={`rounded-lg border px-2.5 py-1.5 text-left transition ${
                              masteryAnswer === opt
                                ? "border-[var(--role-primary)] bg-[var(--role-soft)] font-semibold text-[var(--role-soft-ink)]"
                                : "border-[var(--surface-border)] bg-[var(--surface-card)] text-[var(--ink-primary)] hover:border-[var(--role-border)] hover:bg-[var(--surface-hover)]"
                            }`}
                          >
                            {opt}
                          </button>
                        ))}
                      </div>
                    ) : (
                      <input
                        type="text"
                        value={masteryAnswer}
                        onChange={(e) => setMasteryAnswer(e.target.value)}
                        placeholder={t.student.tutorMasteryCheckPlaceholder}
                        className="w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface-input)] px-3 py-2 text-xs text-[var(--ink-primary)] focus:border-[var(--surface-border-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
                      />
                    )}
                    <div className="flex justify-end">
                      <button
                        type="button"
                        disabled={!masteryAnswer.trim() || masterySubmitting}
                        onClick={() => void handleSubmitMasteryCheck()}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--role-primary)] px-3 py-1.5 text-xs font-semibold text-[var(--role-primary-ink)] hover:bg-[var(--role-primary-hover)] disabled:opacity-50"
                      >
                        {masterySubmitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                        <span>{t.student.tutorMasteryCheckSubmitBtn}</span>
                      </button>
                    </div>
                  </>
                ) : (
                  <div className="space-y-1.5 rounded-lg border border-[var(--role-border)] bg-[var(--surface-card)] p-2.5">
                    <p
                      className={`font-semibold ${
                        masteryResult.isCorrect
                          ? "text-[var(--tone-success-ink)]"
                          : "text-[var(--tone-warning-ink)]"
                      }`}
                    >
                      {masteryResult.isCorrect
                        ? t.student.tutorMasteryCheckPassed
                        : t.student.tutorMasteryCheckRetry}
                    </p>
                    <p className="text-[var(--ink-primary)]">{masteryResult.feedback}</p>
                    {masteryResult.explanation && (
                      <p className="text-[11px] text-[var(--ink-secondary)]">
                        <span className="font-semibold text-[var(--ink-primary)]">
                          {t.student.tutorMasteryCheckRefAnswer}:{" "}
                        </span>
                        {masteryResult.referenceAnswer} · {masteryResult.explanation}
                      </p>
                    )}
                    {masteryResult.bktUpdate && (
                      <p className="inline-flex items-center gap-1 rounded-full border border-[var(--role-border)] bg-[var(--role-soft)] px-2.5 py-0.5 text-[11px] font-semibold text-[var(--role-soft-ink)]">
                        <Sparkles className="h-3 w-3" />
                        {t.student.tutorBktUpdatedNotice
                          .replace("{node}", masteryResult.bktUpdate.nodeTitle)
                          .replace(
                            "{prev}",
                            String(Math.round(masteryResult.bktUpdate.previousMastery * 100)),
                          )
                          .replace(
                            "{next}",
                            String(Math.round(masteryResult.bktUpdate.newMastery * 100)),
                          )}
                      </p>
                    )}
                  </div>
                )}
              </div>
            ) : null}
          </div>
        )}

        {showFormulaBar && (
          <div className="border-t border-[var(--surface-border)] bg-[var(--surface-muted)]/70 px-4 py-2.5">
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

        {/* Shared Multi-Line Composer with Secondary Action Toolbar */}
        <ChatComposer
          value={input}
          onChange={setInput}
          onSubmit={() => void handleSend({ requestHint: false })}
          onStop={handleStop}
          placeholder={t.student.tutorInputPlaceholder}
          sendLabel={t.ai.send}
          sendingLabel={t.ai.sending}
          stopLabel={t.ai.stopGenerating}
          hintText={hintsUsed >= maxHintLevel ? t.student.tutorHintCapReached : t.ai.composerHint}
          sending={sending}
          accent="emerald"
          containerClassName={compact ? undefined : "p-2.5 pb-2 sm:p-4 sm:pb-4"}
          enableImageUpload
          attachments={imageAttachments}
          onAddAttachments={(items) => setImageAttachments((prev) => [...prev, ...items])}
          onRemoveAttachment={(id) =>
            setImageAttachments((prev) => prev.filter((item) => item.id !== id))
          }
          locale={locale}
          secondaryToolbar={
            <div className="flex w-full min-w-0 flex-col gap-1.5">
              {scaffoldChips.length > 0 && (
                <div
                  data-testid="socratic-quick-prompts-strip"
                  className="flex flex-nowrap items-center gap-1.5 overflow-x-auto pb-0.5 sm:flex-wrap sm:overflow-visible sm:pb-0"
                >
                  {scaffoldChips.map((chip) => (
                    <button
                      key={chip.label}
                      type="button"
                      disabled={sending}
                      onClick={() => void handleSend({ overrideText: chip.prompt })}
                      className="shrink-0 whitespace-nowrap rounded-full border border-[var(--role-border)] bg-[var(--role-soft)]/70 px-2.5 py-1 text-[11px] font-medium text-[var(--role-soft-ink)] transition hover:bg-[var(--role-soft)] disabled:opacity-50 sm:text-xs"
                    >
                      {chip.label}
                    </button>
                  ))}
                </div>
              )}
              <div
                data-testid="socratic-scaffold-toolbar"
                className="flex flex-nowrap items-center gap-1.5 overflow-x-auto sm:flex-wrap sm:overflow-visible"
              >
                <button
                  type="button"
                  onClick={() => setShowFormulaBar((v) => !v)}
                  className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border px-2 py-1 text-[11px] font-semibold transition sm:px-2.5 sm:py-1.5 sm:text-xs ${
                    showFormulaBar
                      ? "border-[var(--role-border)] bg-[var(--role-soft)] text-[var(--role-soft-ink)]"
                      : "border-[var(--surface-border)] bg-[var(--surface-card)] text-[var(--ink-secondary)] hover:border-[var(--role-border)] hover:bg-[var(--role-soft)]/70 hover:text-[var(--role-soft-ink)]"
                  }`}
                >
                  <Sigma className="h-3.5 w-3.5" />
                  <span>{locale === "en" ? "Formula" : "公式"}</span>
                </button>
                <button
                  type="button"
                  disabled={sending}
                  onClick={() => void handleSend({ requestHint: true })}
                  title={hintsUsed >= maxHintLevel ? t.student.tutorHintCapReached : undefined}
                  className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] px-2 py-1 text-[11px] font-semibold text-[var(--tone-warning-ink)] transition hover:opacity-90 disabled:opacity-50 sm:gap-1.5 sm:px-2.5 sm:py-1.5 sm:text-xs"
                >
                  <Lightbulb className="h-3.5 w-3.5" />
                  <span>{t.student.tutorNeedHintBtn}</span>
                  <span className="rounded-full border border-[var(--tone-warning-border)] bg-[var(--surface-card)]/60 px-1.5 py-0.2 text-[10px] tabular-nums">
                    {hintsUsed}/{maxHintLevel}
                  </span>
                </button>
                {activeDetail && (
                  <button
                    type="button"
                    data-testid="socratic-mastered-check-btn"
                    disabled={sending || masteryLoading}
                    onClick={() => void handleStartMasteryCheck()}
                    className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-[var(--role-border)] bg-[var(--role-soft)] px-2 py-1 text-[11px] font-semibold text-[var(--role-soft-ink)] transition hover:bg-[var(--surface-hover)] disabled:opacity-50 sm:gap-1.5 sm:px-2.5 sm:py-1.5 sm:text-xs"
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    <span>{t.student.tutorMasteredBtn}</span>
                  </button>
                )}
              </div>
            </div>
          }
        />
            </>
          }
        />
      </section>
    </div>
  );
}
