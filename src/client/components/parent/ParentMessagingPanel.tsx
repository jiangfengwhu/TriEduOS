import {
  ArrowLeft,
  Check,
  CheckCheck,
  Download,
  FileText,
  Languages,
  MessageSquareHeart,
  Paperclip,
  RefreshCw,
  Send,
  Sparkles,
  Undo2,
  UserRound,
  X,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState, type SubmitEvent } from "react";
import type {
  ClientAISettings,
  HomeSchoolContactTeacher,
  HomeSchoolThreadMessage,
} from "../../../shared/types";
import { useI18n } from "../../i18n/context";
import { getActiveProviderRequestConfig } from "../../lib/ai-settings";
import {
  buildStorageDownloadUrl,
  fetchParentThreadMessages,
  fetchParentThreads,
  recallMessageApi,
  sendParentThreadMessageApi,
  translateMessageApi,
  uploadStorageFile,
} from "../../lib/api";
import { formatLocalDateTime } from "../../lib/datetime";
import { getLocalizedErrorMessage } from "../../lib/errors";
import {
  isPlaceholderSubject,
  MESSAGE_ATTACHMENT_ACCEPT,
  resolveDefaultTranslationTargetLocale,
  validateAttachmentFile,
} from "../../lib/messaging-utils";
import { runInFlightDedup } from "../../lib/polling";
import { localizeSubjectName } from "../../lib/subject";
import { isAbortError } from "../../lib/useAsyncResource";
import { useVisibilityPolling } from "../../lib/useVisibilityPolling";
import { useConfirm } from "../ui/ConfirmDialog";
import { CardListSkeleton, TimelineSkeleton } from "../ui/Skeleton";
import { ParentUnlinkedGuard } from "./ParentUnlinkedGuard";

export interface ParentMessagingDraft {
  teacherId?: string;
  classId?: string;
  subjectHint?: string;
  subjectHintEn?: string;
  subject: string;
  body: string;
}

interface ParentMessagingPanelProps {
  studentId?: string;
  currentUserId: string;
  aiSettings: ClientAISettings;
  onChildLinked?: (studentId: string) => Promise<void>;
  draft?: ParentMessagingDraft | null;
  onConsumeDraft?: () => void;
  onUnreadChange?: (count: number) => void;
  onChildUnreadChange?: (studentId: string, count: number) => void;
  onRefreshUnread?: () => void;
}

export function ParentMessagingPanel({
  studentId,
  currentUserId,
  aiSettings,
  onChildLinked,
  draft,
  onConsumeDraft,
  onUnreadChange,
  onChildUnreadChange,
  onRefreshUnread,
}: ParentMessagingPanelProps) {
  const { locale, t, pick } = useI18n();
  const confirm = useConfirm();
  const l9 = t.loop9;
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [teachers, setTeachers] = useState<HomeSchoolContactTeacher[]>([]);
  const [selectedTeacherId, setSelectedTeacherId] = useState<string | null>(null);
  const [mobileThreadOpen, setMobileThreadOpen] = useState(false);
  const [messages, setMessages] = useState<HomeSchoolThreadMessage[]>([]);
  const [loadingThreads, setLoadingThreads] = useState(false);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [pendingAttachment, setPendingAttachment] = useState<{
    key: string;
    name: string;
    mime: string;
    size: number;
  } | null>(null);
  const [uploadingFile, setUploadingFile] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fallbackNotice, setFallbackNotice] = useState(false);
  const [recallingId, setRecallingId] = useState<string | null>(null);
  const [translatingId, setTranslatingId] = useState<string | null>(null);
  const [visibleTranslations, setVisibleTranslations] = useState<
    Record<string, { text: string; locale: "zh-CN" | "en" }>
  >({});
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);

  const messagesContainerRef = useRef<HTMLDivElement | null>(null);
  const teachersRef = useRef<HomeSchoolContactTeacher[]>([]);
  teachersRef.current = teachers;
  const onUnreadChangeRef = useRef(onUnreadChange);
  onUnreadChangeRef.current = onUnreadChange;
  const onChildUnreadChangeRef = useRef(onChildUnreadChange);
  onChildUnreadChangeRef.current = onChildUnreadChange;
  const onRefreshUnreadRef = useRef(onRefreshUnread);
  onRefreshUnreadRef.current = onRefreshUnread;
  const threadsSeqRef = useRef(0);
  const messagesSeqRef = useRef(0);
  const forceScrollNextRef = useRef(true);
  const prevMsgCountRef = useRef(0);

  const scrollToBottom = useCallback((behavior: ScrollBehavior = "smooth") => {
    const el = messagesContainerRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior });
  }, []);

  const isNearBottom = useCallback(() => {
    const el = messagesContainerRef.current;
    if (!el) return true;
    return el.scrollHeight - el.scrollTop - el.clientHeight < 120;
  }, []);

  const loadThreads = useCallback(
    async (targetStudentId: string, options?: { signal?: AbortSignal; silent?: boolean }) => {
      const seq = ++threadsSeqRef.current;
      const silent = Boolean(options?.silent);
      if (!silent) {
        setLoadingThreads(true);
        setError(null);
      }
      try {
        const dedupKey = `parent-threads:${targetStudentId}`;
        const res = silent
          ? await runInFlightDedup(dedupKey, () => fetchParentThreads(targetStudentId, options?.signal))
          : await fetchParentThreads(targetStudentId, options?.signal);
        if (options?.signal?.aborted || seq !== threadsSeqRef.current) return;
        const nextTeachers = res.teachers ?? [];
        const totalUnread = res.totalUnread ?? 0;
        setTeachers(nextTeachers);
        if (onChildUnreadChangeRef.current) {
          onChildUnreadChangeRef.current(targetStudentId, totalUnread);
        } else if (!silent && onRefreshUnreadRef.current) {
          onRefreshUnreadRef.current();
        } else {
          onUnreadChangeRef.current?.(totalUnread);
        }
        setSelectedTeacherId((prev) =>
          prev && nextTeachers.some((item) => item.teacherId === prev)
            ? prev
            : (nextTeachers[0]?.teacherId ?? null),
        );
      } catch (err) {
        if (isAbortError(err) || options?.signal?.aborted || seq !== threadsSeqRef.current) return;
        if (!silent) {
          setError(getLocalizedErrorMessage(err, t));
        }
      } finally {
        if (!silent && !options?.signal?.aborted && seq === threadsSeqRef.current) {
          setLoadingThreads(false);
        }
      }
    },
    [t],
  );

  const loadMessages = useCallback(
    async (
      targetStudentId: string,
      teacherId: string,
      options?: { signal?: AbortSignal; silent?: boolean },
    ) => {
      const seq = ++messagesSeqRef.current;
      const silent = Boolean(options?.silent);
      const wasNearBottom = isNearBottom();
      if (!silent) {
        setLoadingMessages(true);
        setError(null);
        forceScrollNextRef.current = true;
      }
      try {
        const dedupKey = `parent-messages:${targetStudentId}::${teacherId}`;
        const res = silent
          ? await runInFlightDedup(dedupKey, () =>
              fetchParentThreadMessages(targetStudentId, teacherId, options?.signal),
            )
          : await fetchParentThreadMessages(targetStudentId, teacherId, options?.signal);
        if (options?.signal?.aborted || seq !== messagesSeqRef.current) return;
        const nextMessages = res.messages ?? [];
        setMessages(nextMessages);
        if ((res.markedReadCount ?? 0) > 0) {
          const nextTeachers = teachersRef.current.map((item) =>
            item.teacherId === teacherId ? { ...item, unreadCount: 0 } : item,
          );
          setTeachers(nextTeachers);
          const nextUnread = nextTeachers.reduce((acc, item) => acc + (item.unreadCount || 0), 0);
          if (onChildUnreadChangeRef.current) {
            onChildUnreadChangeRef.current(targetStudentId, nextUnread);
          } else if (onRefreshUnreadRef.current) {
            onRefreshUnreadRef.current();
          } else {
            onUnreadChangeRef.current?.(nextUnread);
          }
        }
        if (forceScrollNextRef.current || (wasNearBottom && nextMessages.length > prevMsgCountRef.current)) {
          forceScrollNextRef.current = false;
          requestAnimationFrame(() => scrollToBottom(silent ? "smooth" : "auto"));
        }
        prevMsgCountRef.current = nextMessages.length;
      } catch (err) {
        if (isAbortError(err) || options?.signal?.aborted || seq !== messagesSeqRef.current) return;
        if (!silent) {
          setError(getLocalizedErrorMessage(err, t));
        }
      } finally {
        if (!silent && !options?.signal?.aborted && seq === messagesSeqRef.current) {
          setLoadingMessages(false);
        }
      }
    },
    [t, isNearBottom, scrollToBottom],
  );

  // Initial load on student change — strictly isolate all child-scoped state
  useEffect(() => {
    setSelectedTeacherId(null);
    setMobileThreadOpen(false);
    setMessages([]);
    setTeachers([]);
    setSubject("");
    setBody("");
    setPendingAttachment(null);
    setFallbackNotice(false);
    setVisibleTranslations({});
    setError(null);
    setLightboxUrl(null);
    prevMsgCountRef.current = 0;
    if (!studentId) return;
    const controller = new AbortController();
    void loadThreads(studentId, { signal: controller.signal });
    return () => controller.abort();
  }, [studentId, loadThreads]);

  // Apply incoming draft when teachers are available
  useEffect(() => {
    if (!draft || teachers.length === 0) return;

    const hints = [
      draft.subjectHint,
      draft.subjectHintEn,
      draft.subjectHint ? localizeSubjectName(draft.subjectHint, "zh-CN") : undefined,
      draft.subjectHint ? localizeSubjectName(draft.subjectHint, "en") : undefined,
    ]
      .filter((h): h is string => Boolean(h && h.trim()))
      .map((h) => h.trim().toLowerCase());

    const matchesSubject = (teacher: HomeSchoolContactTeacher) => {
      if (hints.length === 0) return false;
      const teacherSubjs = [...(teacher.subjects ?? []), ...(teacher.subjectsEn ?? [])].map((s) =>
        s.trim().toLowerCase(),
      );
      return teacherSubjs.some((ts) => hints.some((h) => ts.includes(h) || h.includes(ts)));
    };

    const byTeacher = draft.teacherId
      ? teachers.find((item) => item.teacherId === draft.teacherId)
      : undefined;
    const byClassAndSubject =
      draft.classId && hints.length > 0
        ? teachers.find((item) => item.classId === draft.classId && matchesSubject(item))
        : undefined;
    const bySubject = hints.length > 0 ? teachers.find(matchesSubject) : undefined;
    const byClass = draft.classId
      ? teachers.find((item) => item.classId === draft.classId)
      : undefined;

    const matched = byTeacher || byClassAndSubject || bySubject || byClass || teachers[0];
    const usedFallback = Boolean(
      hints.length > 0 && !byTeacher && !byClassAndSubject && !bySubject,
    );
    setFallbackNotice(usedFallback);
    if (matched) {
      setSelectedTeacherId(matched.teacherId);
      setMobileThreadOpen(true);
    }
    setSubject(draft.subject);
    setBody(draft.body);
    onConsumeDraft?.();
  }, [draft, teachers, onConsumeDraft]);

  // Load thread messages when selected teacher changes
  useEffect(() => {
    if (!studentId || !selectedTeacherId) {
      setMessages([]);
      prevMsgCountRef.current = 0;
      return;
    }
    forceScrollNextRef.current = true;
    const controller = new AbortController();
    void loadMessages(studentId, selectedTeacherId, { signal: controller.signal });
    return () => controller.abort();
  }, [studentId, selectedTeacherId, loadMessages]);

  // 15s background polling + debounced focus/visibilitychange sync
  const syncSilent = useCallback(() => {
    if (!studentId) return;
    void loadThreads(studentId, { silent: true });
    if (selectedTeacherId) {
      void loadMessages(studentId, selectedTeacherId, { silent: true });
    }
  }, [studentId, selectedTeacherId, loadThreads, loadMessages]);

  useVisibilityPolling(syncSilent, 15_000, Boolean(studentId));

  async function handleManualRefresh() {
    if (!studentId || refreshing) return;
    setRefreshing(true);
    try {
      await Promise.all([
        loadThreads(studentId, { silent: true }),
        selectedTeacherId
          ? loadMessages(studentId, selectedTeacherId, { silent: true })
          : Promise.resolve(),
      ]);
    } finally {
      setRefreshing(false);
    }
  }

  async function handleAttachFile(file: File) {
    const validation = validateAttachmentFile(file, "message");
    if (!validation.valid) {
      setError(l9.msgAttachmentUnsupported);
      return;
    }
    setUploadingFile(true);
    setError(null);
    try {
      const uploaded = await uploadStorageFile({
        file,
        category: "messages",
        scopeId: currentUserId,
      });
      setPendingAttachment({
        key: uploaded.object.key,
        name: file.name,
        mime: file.type || "application/octet-stream",
        size: file.size,
      });
    } catch (err) {
      setError(getLocalizedErrorMessage(err, t));
    } finally {
      setUploadingFile(false);
    }
  }

  async function handleRecall(msg: HomeSchoolThreadMessage) {
    const ok = await confirm({
      title: l9.msgRecallConfirmTitle,
      description: l9.msgRecallConfirmDesc,
      confirmLabel: l9.msgRecallBtn,
      variant: "danger",
    });
    if (!ok) return;
    setRecallingId(msg.id);
    setError(null);
    try {
      const res = await recallMessageApi(msg.id);
      setMessages((prev) =>
        prev.map((m) =>
          m.id === msg.id
            ? {
                ...m,
                isRecalled: true,
                recalledAt: res.recalledAt,
                body: "",
                attachmentKey: null,
                attachmentName: null,
                attachmentMime: null,
                attachmentSize: null,
              }
            : m,
        ),
      );
    } catch (err) {
      setError(getLocalizedErrorMessage(err, t));
    } finally {
      setRecallingId(null);
    }
  }

  async function handleTranslate(
    msg: HomeSchoolThreadMessage,
    overrideTargetLocale?: "zh-CN" | "en",
  ) {
    if (!overrideTargetLocale && visibleTranslations[msg.id]) {
      setVisibleTranslations((prev) => {
        const next = { ...prev };
        delete next[msg.id];
        return next;
      });
      return;
    }
    const targetLocale: "zh-CN" | "en" =
      overrideTargetLocale ?? resolveDefaultTranslationTargetLocale(msg.body, locale);
    const cached = msg.translations?.[targetLocale];
    if (cached) {
      setVisibleTranslations((prev) => ({
        ...prev,
        [msg.id]: { text: cached, locale: targetLocale },
      }));
      return;
    }
    setTranslatingId(msg.id);
    setError(null);
    try {
      const res = await translateMessageApi(msg.id, {
        targetLocale,
        ...getActiveProviderRequestConfig(aiSettings),
      });
      setVisibleTranslations((prev) => ({
        ...prev,
        [msg.id]: { text: res.translatedText, locale: targetLocale },
      }));
      setMessages((prev) =>
        prev.map((m) =>
          m.id === msg.id
            ? {
                ...m,
                translations: { ...(m.translations ?? {}), [targetLocale]: res.translatedText },
              }
            : m,
        ),
      );
    } catch (err) {
      setError(getLocalizedErrorMessage(err, t));
    } finally {
      setTranslatingId(null);
    }
  }

  async function handleSend(e: SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!studentId || !selectedTeacherId || (!body.trim() && !pendingAttachment)) return;
    setSending(true);
    setError(null);
    try {
      const activeTeacher = teachers.find((item) => item.teacherId === selectedTeacherId);
      const res = await sendParentThreadMessageApi(studentId, selectedTeacherId, {
        subject: subject.trim() || undefined,
        body: body.trim(),
        classId: activeTeacher?.classId,
        attachmentKey: pendingAttachment?.key,
        attachmentName: pendingAttachment?.name,
        attachmentMime: pendingAttachment?.mime,
        attachmentSize: pendingAttachment?.size,
      });
      setMessages((prev) => {
        const next = [...prev, res.message];
        prevMsgCountRef.current = next.length;
        return next;
      });
      requestAnimationFrame(() => scrollToBottom("smooth"));
      setTeachers((prev) =>
        prev.map((item) =>
          item.teacherId === selectedTeacherId
            ? {
                ...item,
                lastMessageAt: res.message.createdAt,
                lastMessagePreview:
                  res.message.body.slice(0, 80) ||
                  (res.message.attachmentName ? `[${res.message.attachmentName}]` : ""),
              }
            : item,
        ),
      );
      setSubject("");
      setBody("");
      setPendingAttachment(null);
    } catch (err) {
      setError(getLocalizedErrorMessage(err, t));
    } finally {
      setSending(false);
    }
  }

  if (!studentId) {
    return <ParentUnlinkedGuard onChildLinked={onChildLinked} />;
  }

  const activeTeacher = teachers.find((item) => item.teacherId === selectedTeacherId) ?? null;

  const getTeacherSubjects = (teacher: HomeSchoolContactTeacher): string[] =>
    locale === "en" && teacher.subjectsEn && teacher.subjectsEn.length > 0
      ? teacher.subjectsEn
      : teacher.subjects;

  return (
    <div className="grid gap-6 lg:grid-cols-12">
      {/* Left: Eligible Teachers List */}
      <aside
        className={`parent-editorial-card min-w-0 rounded-2xl p-4 lg:col-span-4 ${
          mobileThreadOpen ? "hidden lg:block" : "block"
        }`}
      >
        <div className="mb-3 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <MessageSquareHeart className="h-5 w-5 text-[var(--role-primary)]" />
            <h2 className="text-sm font-bold text-[var(--ink-primary)]">{t.parent.chatTeachersTitle}</h2>
          </div>
          <button
            type="button"
            onClick={() => void handleManualRefresh()}
            disabled={refreshing}
            className="inline-flex items-center gap-1 rounded-lg border border-[var(--surface-border)] bg-[var(--parent-card-sub)] px-2 py-1 text-[11px] font-medium text-[var(--parent-soft-pill-ink)] transition hover:bg-[var(--surface-hover)] disabled:opacity-60"
            title={t.parent.chatAutoSyncHint}
          >
            <RefreshCw className={`h-3 w-3 ${refreshing ? "animate-spin" : ""}`} />
            <span>{refreshing ? t.parent.chatRefreshingBtn : t.parent.chatRefreshBtn}</span>
          </button>
        </div>

        {loadingThreads ? (
          <CardListSkeleton count={3} />
        ) : teachers.length === 0 ? (
          <p className="rounded-xl border border-dashed border-[var(--surface-border)] bg-[var(--parent-card-sub)] p-4 text-center text-xs text-[var(--ink-secondary)]">
            {t.parent.chatNoTeachers}
          </p>
        ) : (
          <div className="space-y-2">
            {teachers.map((teacher) => {
              const active = teacher.teacherId === selectedTeacherId;
              const subjectsList = getTeacherSubjects(teacher);
              return (
                <button
                  key={teacher.teacherId}
                  type="button"
                  onClick={() => {
                    setSelectedTeacherId(teacher.teacherId);
                    setMobileThreadOpen(true);
                    setFallbackNotice(false);
                  }}
                  className={`w-full rounded-xl border p-3 text-left transition ${
                    active
                      ? "border-[var(--role-primary)] bg-[var(--role-soft)] ring-1 ring-[var(--role-border)]"
                      : "border-[var(--surface-border)] bg-[var(--parent-card-sub)] hover:bg-[var(--surface-hover)]"
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--parent-soft-pill)] text-[var(--parent-soft-pill-ink)]">
                        <UserRound className="h-4 w-4" />
                      </div>
                      <div className="min-w-0">
                        <p className="truncate text-sm font-semibold text-[var(--ink-primary)]">
                          {pick(teacher.displayName, teacher.displayNameEn)}
                        </p>
                        <p className="truncate text-[11px] text-[var(--ink-secondary)]">
                          {pick(teacher.className, teacher.classNameEn)}
                        </p>
                      </div>
                    </div>
                    {teacher.unreadCount > 0 && (
                      <span className="shrink-0 rounded-full bg-rose-500 px-2 py-0.5 text-[10px] font-bold text-white tabular-nums">
                        {teacher.unreadCount} {t.parent.chatUnreadBadge}
                      </span>
                    )}
                  </div>
                  {subjectsList.length > 0 && (
                    <p className="mt-1.5 truncate text-[11px] font-medium text-[var(--parent-soft-pill-ink)]">
                      {subjectsList.join(" · ")}
                    </p>
                  )}
                  {teacher.lastMessagePreview && (
                    <p className="mt-1 line-clamp-1 text-xs text-[var(--ink-secondary)]">
                      {teacher.lastMessagePreview}
                    </p>
                  )}
                </button>
              );
            })}
          </div>
        )}
      </aside>

      {/* Right: Conversation Thread */}
      <section
        className={`parent-editorial-card flex min-h-[480px] max-h-[680px] min-w-0 flex-col rounded-2xl lg:col-span-8 ${
          mobileThreadOpen ? "flex" : "hidden lg:flex"
        }`}
      >
        {!activeTeacher ? (
          <div className="flex flex-1 items-center justify-center p-8 text-center text-sm text-[var(--ink-secondary)]">
            {t.parent.chatSelectTeacher}
          </div>
        ) : (
          <>
            {fallbackNotice && (
              <div className="border-b border-amber-200 bg-amber-50/90 px-4 py-2 text-xs font-medium text-amber-900">
                {t.parent.chatFallbackTeacherNotice}
              </div>
            )}
            {/* Thread Header */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--surface-border)] px-4 py-3.5 sm:px-5">
              <div className="flex min-w-0 items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => setMobileThreadOpen(false)}
                  className="inline-flex items-center gap-1 rounded-lg border border-[var(--surface-border)] px-2 py-1 text-xs font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] lg:hidden"
                >
                  <ArrowLeft className="h-3.5 w-3.5" />
                  <span>{t.common.backToList}</span>
                </button>
                <div className="min-w-0">
                  <h3 className="truncate text-sm font-bold text-[var(--ink-primary)]">
                    {pick(activeTeacher.displayName, activeTeacher.displayNameEn)}
                  </h3>
                  <p className="truncate text-xs text-[var(--ink-secondary)]">
                    {pick(activeTeacher.className, activeTeacher.classNameEn)}
                    {getTeacherSubjects(activeTeacher).length > 0
                      ? ` · ${getTeacherSubjects(activeTeacher).join(", ")}`
                      : ""}
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <span className="hidden text-[11px] text-[var(--ink-muted)] sm:inline">
                  {activeTeacher.email}
                </span>
                <button
                  type="button"
                  onClick={() => void handleManualRefresh()}
                  disabled={refreshing}
                  className="inline-flex items-center gap-1 rounded-lg border border-[var(--surface-border)] bg-[var(--parent-card-sub)] px-2.5 py-1 text-[11px] font-semibold text-[var(--parent-soft-pill-ink)] transition hover:bg-[var(--surface-hover)] disabled:opacity-60"
                >
                  <RefreshCw className={`h-3 w-3 ${refreshing ? "animate-spin" : ""}`} />
                  <span>{refreshing ? t.parent.chatRefreshingBtn : t.parent.chatRefreshBtn}</span>
                </button>
              </div>
            </div>

            {/* Messages Area */}
            <div
              ref={messagesContainerRef}
              className="flex-1 space-y-3 overflow-y-auto bg-[var(--parent-card-sub)] p-4 sm:p-5"
            >
              {loadingMessages ? (
                <TimelineSkeleton count={4} />
              ) : messages.length === 0 ? (
                <p className="py-12 text-center text-xs text-[var(--ink-secondary)]">
                  {t.parent.chatEmptyThread}
                </p>
              ) : (
                messages.map((msg) => {
                  const isMine = msg.senderId === currentUserId;
                  const cleanSubject =
                    msg.subject && !isPlaceholderSubject(msg.subject)
                      ? msg.subject.trim()
                      : "";
                  const withinRecallWindow =
                    isMine &&
                    !msg.isRecalled &&
                    Date.now() - new Date(msg.createdAt).getTime() <= 120_000;
                  const shownTranslation = visibleTranslations[msg.id];
                  const isImageAttachment = Boolean(
                    msg.attachmentKey && msg.attachmentMime?.startsWith("image/"),
                  );
                  return (
                    <div
                      key={msg.id}
                      className={`flex flex-col ${isMine ? "items-end" : "items-start"}`}
                    >
                      {msg.isRecalled ? (
                        <div className="max-w-[85%] rounded-2xl border border-dashed border-[var(--surface-border)] bg-[var(--surface-muted)] px-4 py-2 text-xs italic text-[var(--ink-muted)]">
                          {isMine ? l9.msgRecalledMine : l9.msgRecalledOther}
                        </div>
                      ) : (
                        <div
                          className={`max-w-[85%] rounded-2xl px-4 py-3 text-sm shadow-2xs ${
                            isMine
                              ? "bg-[var(--role-primary)] text-white"
                              : "border border-[var(--surface-border)] bg-white text-[var(--ink-primary)]"
                          }`}
                        >
                          {cleanSubject && (
                            <p
                              className={`mb-1 text-xs font-semibold ${
                                isMine ? "text-amber-100" : "text-[var(--ink-primary)]"
                              }`}
                            >
                              {cleanSubject}
                            </p>
                          )}
                          {msg.body && (
                            <p className="whitespace-pre-wrap text-xs leading-relaxed">{msg.body}</p>
                          )}
                          {msg.attachmentKey && (
                            <div className="mt-2">
                              {isImageAttachment ? (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setLightboxUrl(buildStorageDownloadUrl(msg.attachmentKey!, "inline"))
                                  }
                                  className="block overflow-hidden rounded-xl border border-black/10"
                                >
                                  <img
                                    src={buildStorageDownloadUrl(msg.attachmentKey, "inline")}
                                    alt={msg.attachmentName || t.common.imagePreviewAlt}
                                    className="max-h-48 max-w-full object-cover"
                                  />
                                </button>
                              ) : (
                                <a
                                  href={buildStorageDownloadUrl(msg.attachmentKey, "inline")}
                                  target="_blank"
                                  rel="noreferrer"
                                  className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium ${
                                    isMine
                                      ? "border-white/30 bg-white/15 text-white hover:bg-white/25"
                                      : "border-[var(--surface-border)] bg-[var(--surface-muted)] text-[var(--ink-primary)] hover:bg-[var(--surface-hover)]"
                                  }`}
                                >
                                  <FileText className="h-3.5 w-3.5 shrink-0" />
                                  <span className="truncate max-w-[180px]">
                                    {msg.attachmentName || l9.msgDownloadAttachment}
                                  </span>
                                  <Download className="h-3 w-3 shrink-0" />
                                </a>
                              )}
                            </div>
                          )}
                          {shownTranslation && (
                            <div
                              className={`mt-2 rounded-xl border px-3 py-2 text-xs ${
                                isMine
                                  ? "border-white/25 bg-black/15 text-amber-50"
                                  : "border-amber-200 bg-amber-50/70 text-slate-700"
                              }`}
                            >
                              <div className="mb-0.5 flex items-center justify-between gap-2">
                                <p className="text-[10px] font-semibold opacity-80">
                                  {l9.msgTranslationLabel}
                                </p>
                                <button
                                  type="button"
                                  disabled={translatingId === msg.id}
                                  onClick={() =>
                                    void handleTranslate(
                                      msg,
                                      shownTranslation.locale === "zh-CN" ? "en" : "zh-CN",
                                    )
                                  }
                                  className="text-[10px] font-semibold underline opacity-85 hover:opacity-100 disabled:opacity-50"
                                >
                                  {shownTranslation.locale === "zh-CN"
                                    ? l9.msgTranslateSwitchToEn
                                    : l9.msgTranslateSwitchToZh}
                                </button>
                              </div>
                              <p className="whitespace-pre-wrap leading-relaxed">
                                {shownTranslation.text}
                              </p>
                            </div>
                          )}
                        </div>
                      )}
                      <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10px] text-[var(--ink-muted)] tabular-nums">
                        <span>{pick(msg.senderName, msg.senderNameEn)}</span>
                        <span>·</span>
                        <span>{formatLocalDateTime(msg.createdAt, locale)}</span>
                        {isMine && !msg.isRecalled && (
                          <span className="inline-flex items-center gap-0.5">
                            {msg.readAt ? (
                              <>
                                <CheckCheck className="h-3 w-3 text-emerald-600" />
                                <span>{t.parent.chatReadStatus}</span>
                              </>
                            ) : (
                              <>
                                <Check className="h-3 w-3" />
                                <span>{t.parent.chatUnreadStatus}</span>
                              </>
                            )}
                          </span>
                        )}
                        {!msg.isRecalled && msg.body.trim() && (
                          <button
                            type="button"
                            disabled={translatingId === msg.id}
                            onClick={() => void handleTranslate(msg)}
                            className="inline-flex items-center gap-0.5 rounded px-1 py-0.5 text-[10px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] disabled:opacity-50"
                          >
                            <Languages className="h-3 w-3" />
                            <span>
                              {translatingId === msg.id
                                ? l9.msgTranslating
                                : shownTranslation
                                  ? l9.msgHideTranslationBtn
                                  : l9.msgTranslateBtn}
                            </span>
                          </button>
                        )}
                        {withinRecallWindow && (
                          <button
                            type="button"
                            disabled={recallingId === msg.id}
                            onClick={() => void handleRecall(msg)}
                            className="inline-flex items-center gap-0.5 rounded px-1 py-0.5 text-[10px] font-medium text-rose-600 hover:bg-rose-50 disabled:opacity-50"
                          >
                            <Undo2 className="h-3 w-3" />
                            <span>{l9.msgRecallBtn}</span>
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            {/* Composer */}
            <form onSubmit={handleSend} className="space-y-2.5 border-t border-[var(--surface-border)] p-4">
              {error && <p className="text-xs font-medium text-rose-600">{error}</p>}
              {/* Gentle Quick Phrase Templates */}
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--ink-muted)]">
                  <Sparkles className="h-3 w-3 text-[var(--role-primary)]" />
                  <span>{l9.msgQuickTemplatesLabel}:</span>
                </span>
                {[
                  {
                    id: "classroom",
                    label: l9.msgTemplateClassroomLabel,
                    text: l9.msgTemplateClassroomText,
                  },
                  {
                    id: "home-mood",
                    label: l9.msgTemplateHomeMoodLabel,
                    text: l9.msgTemplateHomeMoodText,
                  },
                  {
                    id: "thanks",
                    label: l9.msgTemplateThanksLabel,
                    text: l9.msgTemplateThanksText,
                  },
                ].map((tpl) => (
                  <button
                    key={tpl.id}
                    type="button"
                    data-testid={`parent-quick-template-${tpl.id}`}
                    onClick={() => setBody(tpl.text)}
                    className="rounded-full border border-[var(--role-border)] bg-[var(--role-soft)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--role-soft-ink)] transition hover:opacity-85"
                  >
                    {tpl.label}
                  </button>
                ))}
              </div>
              {pendingAttachment && (
                <div className="flex items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50/70 px-3 py-1.5 text-xs">
                  <span className="inline-flex min-w-0 items-center gap-1.5 font-medium text-amber-900">
                    <Paperclip className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate">{pendingAttachment.name}</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => setPendingAttachment(null)}
                    aria-label={l9.msgRemoveAttachment}
                    className="text-rose-600 hover:text-rose-800"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              )}
              <input
                type="text"
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                placeholder={t.parent.chatSubjectOptional}
                className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--parent-card-sub)] px-3 py-1.5 text-xs focus:border-[var(--role-primary)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1"
              />
              <div className="flex items-end gap-2">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept={MESSAGE_ATTACHMENT_ACCEPT}
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) void handleAttachFile(f);
                    e.target.value = "";
                  }}
                />
                <button
                  type="button"
                  disabled={uploadingFile}
                  onClick={() => fileInputRef.current?.click()}
                  title={l9.msgAttachBtn}
                  aria-label={l9.msgAttachBtn}
                  className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-[var(--surface-border)] bg-[var(--parent-card-sub)] text-[var(--ink-secondary)] transition hover:bg-[var(--surface-hover)] disabled:opacity-50"
                >
                  <Paperclip className="h-4 w-4" />
                </button>
                <textarea
                  rows={2}
                  value={body}
                  onChange={(e) => setBody(e.target.value)}
                  placeholder={t.parent.chatReplyPlaceholder}
                  className="flex-1 resize-none rounded-xl border border-[var(--surface-border)] bg-[var(--parent-card-sub)] px-3 py-2 text-xs focus:border-[var(--role-primary)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1"
                />
                <button
                  type="submit"
                  disabled={sending || uploadingFile || (!body.trim() && !pendingAttachment)}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--role-primary)] px-4 py-2.5 text-xs font-semibold text-white transition hover:bg-[var(--role-primary-hover)] disabled:opacity-50"
                >
                  <Send className="h-3.5 w-3.5" />
                  <span>{sending ? t.common.saving : t.parent.sendMessage}</span>
                </button>
              </div>
            </form>

            {lightboxUrl && (
              <div
                role="dialog"
                aria-modal="true"
                className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
                onClick={() => setLightboxUrl(null)}
              >
                <img
                  src={lightboxUrl}
                  alt={t.common.imagePreviewAlt}
                  className="max-h-[85vh] max-w-[90vw] rounded-xl object-contain shadow-2xl"
                />
              </div>
            )}
          </>
        )}
      </section>
    </div>
  );
}
