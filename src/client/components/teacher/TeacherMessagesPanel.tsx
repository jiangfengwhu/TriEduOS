import {
  Check,
  CheckCheck,
  Download,
  FileText,
  Languages,
  Loader2,
  MessageSquareHeart,
  Paperclip,
  RefreshCw,
  Search,
  Send,
  Sparkles,
  Undo2,
  UserRound,
  Users,
  X,
} from "lucide-react";
import { useCallback, useEffect, useId, useMemo, useRef, useState, type SubmitEvent } from "react";
import type {
  AgentFocusedEntity,
  ClientAISettings,
  HomeSchoolContactParent,
  HomeSchoolThreadMessage,
  SchoolClassSummary,
} from "../../../shared/types";
import { useAgentContextBridge } from "../../agent/useAgentContextBridge";
import { useI18n } from "../../i18n/context";
import { getActiveProviderRequestConfig } from "../../lib/ai-settings";
import {
  buildStorageDownloadUrl,
  fetchTeacherMessageThreads,
  fetchTeacherThreadMessages,
  recallMessageApi,
  sendTeacherThreadMessageApi,
  translateMessageApi,
  uploadStorageFile,
} from "../../lib/api";
import { getLocalizedErrorMessage } from "../../lib/errors";
import {
  isPlaceholderSubject,
  MESSAGE_ATTACHMENT_ACCEPT,
  resolveDefaultTranslationTargetLocale,
  validateAttachmentFile,
} from "../../lib/messaging-utils";
import { runInFlightDedup } from "../../lib/polling";
import {
  buildTeacherReplyTemplate,
  filterTeacherContacts,
  TEACHER_REPLY_TEMPLATES,
  type TeacherReplyTemplateId,
} from "../../lib/ui-semantics";
import { useVisibilityPolling } from "../../lib/useVisibilityPolling";
import { useConfirm } from "../ui/ConfirmDialog";
import { Dialog } from "../ui/Dialog";
import { CardListSkeleton, TimelineSkeleton } from "../ui/Skeleton";
import { useSelectedClassId } from "./useSelectedClassId";

interface TeacherMessagesPanelProps {
  classes: SchoolClassSummary[];
  currentUserId: string;
  aiSettings: ClientAISettings;
  selectedClassId?: string;
  onSelectClassId?: (classId: string) => void;
  onUnreadChange?: (count: number) => void;
}

export function TeacherMessagesPanel({
  classes,
  currentUserId,
  aiSettings,
  selectedClassId: controlledClassId,
  onSelectClassId,
  onUnreadChange,
}: TeacherMessagesPanelProps) {
  const { locale, t, pick } = useI18n();
  const confirm = useConfirm();
  const l9 = t.loop9;
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const onUnreadChangeRef = useRef(onUnreadChange);
  onUnreadChangeRef.current = onUnreadChange;
  const [selectedClassId, setSelectedClassId] = useSelectedClassId({
    classes,
    controlledClassId,
    onSelectClassId,
    allowEmpty: true,
  });
  const [contactSearch, setContactSearch] = useState("");
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [contacts, setContacts] = useState<HomeSchoolContactParent[]>([]);
  const [batchModalOpen, setBatchModalOpen] = useState(false);
  const [batchSelectedKeys, setBatchSelectedKeys] = useState<string[]>([]);
  const [batchSubject, setBatchSubject] = useState("");
  const [batchBody, setBatchBody] = useState("");
  const [batchConfirmStep, setBatchConfirmStep] = useState(false);
  const [batchSending, setBatchSending] = useState(false);
  const [batchResults, setBatchResults] = useState<
    Record<string, { status: "pending" | "sent" | "failed"; error?: string }>
  >({});
  const batchModalTitleId = useId();
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [messages, setMessages] = useState<HomeSchoolThreadMessage[]>([]);
  const [loadingContacts, setLoadingContacts] = useState(false);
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
  const [recallingId, setRecallingId] = useState<string | null>(null);
  const [translatingId, setTranslatingId] = useState<string | null>(null);
  const [visibleTranslations, setVisibleTranslations] = useState<
    Record<string, { text: string; locale: "zh-CN" | "en" }>
  >({});
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);

  const messagesContainerRef = useRef<HTMLDivElement | null>(null);
  const contactsRef = useRef<HomeSchoolContactParent[]>([]);
  contactsRef.current = contacts;
  const contactsSeqRef = useRef(0);
  const messagesSeqRef = useRef(0);
  const forceScrollNextRef = useRef(true);
  const prevMsgCountRef = useRef(0);

  const contactKey = (c: HomeSchoolContactParent) => `${c.studentId}::${c.parentId}`;

  // Privacy-safe context bridge: expose only class/student/parent IDs & display names, never private message bodies.
  const messagesAgentContext = useMemo(() => {
    const activeContact = selectedKey
      ? contacts.find((c) => `${c.studentId}::${c.parentId}` === selectedKey)
      : undefined;
    const effectiveClassId = activeContact?.classId || selectedClassId || "";
    const activeClass = classes.find((c) => c.id === effectiveClassId);
    const entities: AgentFocusedEntity[] = [];
    if (activeContact) {
      const studentLabel = pick(activeContact.studentName, activeContact.studentNameEn);
      const parentLabel = pick(activeContact.parentName, activeContact.parentNameEn);
      entities.push({
        type: "message_thread",
        id: `${activeContact.studentId}::${activeContact.parentId}`,
        label: `${studentLabel} / ${parentLabel}`,
        sublabel: activeContact.relationship,
      });
      entities.push({
        type: "student",
        id: activeContact.studentId,
        label: studentLabel,
      });
    }
    if (!effectiveClassId && entities.length === 0) return null;
    return {
      classId: effectiveClassId || undefined,
      className: activeClass
        ? pick(activeClass.className, activeClass.classNameEn)
        : activeContact
          ? pick(activeContact.className, activeContact.classNameEn)
          : undefined,
      studentId: activeContact?.studentId,
      studentName: activeContact
        ? pick(activeContact.studentName, activeContact.studentNameEn)
        : undefined,
      entities,
    };
  }, [classes, contacts, selectedKey, selectedClassId, pick]);
  useAgentContextBridge("teacher-messages", messagesAgentContext);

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

  const loadContacts = useCallback(
    async (classId?: string, options?: { silent?: boolean }) => {
      const seq = ++contactsSeqRef.current;
      const silent = Boolean(options?.silent);
      if (!silent) {
        setLoadingContacts(true);
        setError(null);
      }
      try {
        const dedupKey = `teacher-threads:${classId || "all"}`;
        const res = silent
          ? await runInFlightDedup(dedupKey, () => fetchTeacherMessageThreads(classId || undefined))
          : await fetchTeacherMessageThreads(classId || undefined);
        if (seq !== contactsSeqRef.current) return;
        const nextContacts = res.contacts ?? [];
        setContacts(nextContacts);
        onUnreadChangeRef.current?.(res.totalUnread ?? 0);
        setSelectedKey((prev) =>
          prev && nextContacts.some((c) => contactKey(c) === prev)
            ? prev
            : nextContacts[0]
              ? contactKey(nextContacts[0])
              : null,
        );
      } catch (err) {
        if (seq !== contactsSeqRef.current) return;
        if (!silent) {
          setError(err instanceof Error ? err.message : t.common.retry);
        }
      } finally {
        if (!silent && seq === contactsSeqRef.current) {
          setLoadingContacts(false);
        }
      }
    },
    [t.common.retry],
  );

  useEffect(() => {
    void loadContacts(selectedClassId);
  }, [selectedClassId, loadContacts]);

  const activeContact = contacts.find((c) => contactKey(c) === selectedKey) ?? null;
  const activeStudentId = activeContact?.studentId ?? null;
  const activeParentId = activeContact?.parentId ?? null;

  const unreadThreadCount = useMemo(
    () => contacts.filter((c) => (c.unreadCount ?? 0) > 0).length,
    [contacts],
  );

  const filteredContacts = useMemo(
    () => filterTeacherContacts(contacts, contactSearch, unreadOnly),
    [contacts, contactSearch, unreadOnly],
  );

  function handleApplyTemplate(templateId: TeacherReplyTemplateId) {
    const parentName = activeContact
      ? pick(activeContact.parentName, activeContact.parentNameEn)
      : undefined;
    const studentName = activeContact
      ? pick(activeContact.studentName, activeContact.studentNameEn)
      : undefined;
    const tpl = buildTeacherReplyTemplate(templateId, locale, { parentName, studentName });
    setSubject(tpl.subject);
    setBody(tpl.body);
  }

  function openBatchNotifyModal() {
    setBatchSelectedKeys(filteredContacts.map((c) => contactKey(c)));
    setBatchSubject("");
    setBatchBody("");
    setBatchConfirmStep(false);
    setBatchResults({});
    setBatchModalOpen(true);
  }

  async function handleExecuteBatchSend() {
    const targets = contacts.filter((c) => batchSelectedKeys.includes(contactKey(c)));
    if (targets.length === 0 || !batchBody.trim()) return;
    setBatchSending(true);
    const initialStatus: Record<string, { status: "pending" | "sent" | "failed"; error?: string }> = {};
    for (const c of targets) {
      initialStatus[contactKey(c)] = { status: "pending" };
    }
    setBatchResults(initialStatus);

    for (const c of targets) {
      const k = contactKey(c);
      try {
        await sendTeacherThreadMessageApi(c.studentId, c.parentId, {
          subject: batchSubject.trim() || undefined,
          body: batchBody.trim(),
          classId: c.classId,
        });
        setBatchResults((prev) => ({ ...prev, [k]: { status: "sent" } }));
      } catch (err) {
        setBatchResults((prev) => ({
          ...prev,
          [k]: { status: "failed", error: getLocalizedErrorMessage(err, t) },
        }));
      }
    }
    setBatchSending(false);
    await loadContacts(selectedClassId, { silent: true });
    if (activeStudentId && activeParentId) {
      await loadMessages(activeStudentId, activeParentId, { silent: true });
    }
  }

  const loadMessages = useCallback(
    async (studentId: string, parentId: string, options?: { silent?: boolean }) => {
      const seq = ++messagesSeqRef.current;
      const silent = Boolean(options?.silent);
      const wasNearBottom = isNearBottom();
      if (!silent) {
        setLoadingMessages(true);
        setError(null);
        forceScrollNextRef.current = true;
      }
      try {
        const dedupKey = `teacher-messages:${studentId}::${parentId}`;
        const res = silent
          ? await runInFlightDedup(dedupKey, () => fetchTeacherThreadMessages(studentId, parentId))
          : await fetchTeacherThreadMessages(studentId, parentId);
        if (seq !== messagesSeqRef.current) return;
        const nextMessages = res.messages ?? [];
        setMessages(nextMessages);
        if ((res.markedReadCount ?? 0) > 0) {
          const nextContacts = contactsRef.current.map((c) =>
            c.studentId === studentId && c.parentId === parentId ? { ...c, unreadCount: 0 } : c,
          );
          setContacts(nextContacts);
          const nextUnread = nextContacts.reduce((acc, item) => acc + (item.unreadCount || 0), 0);
          onUnreadChangeRef.current?.(nextUnread);
        }
        if (
          forceScrollNextRef.current ||
          (wasNearBottom && nextMessages.length > prevMsgCountRef.current)
        ) {
          forceScrollNextRef.current = false;
          requestAnimationFrame(() => scrollToBottom(silent ? "smooth" : "auto"));
        }
        prevMsgCountRef.current = nextMessages.length;
      } catch (err) {
        if (seq !== messagesSeqRef.current) return;
        if (!silent) {
          setError(err instanceof Error ? err.message : t.common.retry);
        }
      } finally {
        if (!silent && seq === messagesSeqRef.current) {
          setLoadingMessages(false);
        }
      }
    },
    [t.common.retry, isNearBottom, scrollToBottom],
  );

  useEffect(() => {
    if (!activeStudentId || !activeParentId) {
      setMessages([]);
      prevMsgCountRef.current = 0;
      return;
    }
    forceScrollNextRef.current = true;
    void loadMessages(activeStudentId, activeParentId);
  }, [activeStudentId, activeParentId, loadMessages]);

  // 15s background polling + debounced focus/visibilitychange sync
  const syncSilent = useCallback(() => {
    void loadContacts(selectedClassId, { silent: true });
    if (activeStudentId && activeParentId) {
      void loadMessages(activeStudentId, activeParentId, { silent: true });
    }
  }, [selectedClassId, activeStudentId, activeParentId, loadContacts, loadMessages]);

  useVisibilityPolling(syncSilent, 15_000, true);

  async function handleManualRefresh() {
    if (refreshing) return;
    setRefreshing(true);
    try {
      await Promise.all([
        loadContacts(selectedClassId, { silent: true }),
        activeStudentId && activeParentId
          ? loadMessages(activeStudentId, activeParentId, { silent: true })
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
    if (!activeContact || (!body.trim() && !pendingAttachment)) return;
    setSending(true);
    setError(null);
    try {
      const res = await sendTeacherThreadMessageApi(
        activeContact.studentId,
        activeContact.parentId,
        {
          subject: subject.trim() || undefined,
          body: body.trim(),
          classId: activeContact.classId,
          attachmentKey: pendingAttachment?.key,
          attachmentName: pendingAttachment?.name,
          attachmentMime: pendingAttachment?.mime,
          attachmentSize: pendingAttachment?.size,
        },
      );
      setMessages((prev) => {
        const next = [...prev, res.message];
        prevMsgCountRef.current = next.length;
        return next;
      });
      requestAnimationFrame(() => scrollToBottom("smooth"));
      setContacts((prev) =>
        prev.map((c) =>
          c.studentId === activeContact.studentId && c.parentId === activeContact.parentId
            ? {
                ...c,
                lastMessageAt: res.message.createdAt,
                lastMessagePreview:
                  res.message.body.slice(0, 80) ||
                  (res.message.attachmentName ? `[${res.message.attachmentName}]` : ""),
              }
            : c,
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

  const relationshipLabel = (rel: "mother" | "father" | "guardian") => {
    if (rel === "mother") return t.parent.relMother;
    if (rel === "father") return t.parent.relFather;
    return t.parent.relGuardian;
  };

  return (
    <div className="space-y-4">
      <section className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
        <div>
          <div className="flex items-center gap-2">
            <MessageSquareHeart className="h-5 w-5 text-indigo-600" />
            <h2 className="text-base font-semibold text-slate-900">{t.teacher.messagesTitle}</h2>
          </div>
          <p className="mt-0.5 text-xs text-slate-500">{t.teacher.messagesSubtitle}</p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <label className="text-xs font-medium text-slate-600">
            {t.teacher.messagesFilterClass}:
          </label>
          <select
            value={selectedClassId}
            onChange={(e) => setSelectedClassId(e.target.value)}
            className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-700"
          >
            <option value="">{t.teacher.allClassesOption}</option>
            {classes.map((cls) => (
              <option key={cls.id} value={cls.id}>
                {pick(cls.className, cls.classNameEn)}
              </option>
            ))}
          </select>
          <button
            type="button"
            data-testid="teacher-batch-notify-button"
            onClick={openBatchNotifyModal}
            disabled={filteredContacts.length === 0}
            className="inline-flex items-center gap-1 rounded-xl border border-indigo-200 bg-indigo-50 px-3 py-1.5 text-xs font-semibold text-indigo-700 transition hover:bg-indigo-100 disabled:opacity-50"
          >
            <Users className="h-3.5 w-3.5" />
            <span>{locale === "en" ? "Batch Notify" : "批量发送通知"}</span>
          </button>
          <button
            type="button"
            data-testid="teacher-messages-refresh-button"
            onClick={() => void handleManualRefresh()}
            disabled={refreshing}
            className="inline-flex items-center gap-1 rounded-xl border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-100 disabled:opacity-60"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`} />
            <span>
              {refreshing ? t.teacher.messagesRefreshingBtn : t.teacher.messagesRefreshBtn}
            </span>
          </button>
        </div>
      </section>

      <div className="grid gap-6 lg:grid-cols-12">
        {/* Left: Bound Parents of Enrolled Students */}
        <aside className="rounded-2xl border border-slate-200 bg-white p-4 shadow-2xs lg:col-span-4">
          <div className="mb-3 space-y-2">
            <div className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={contactSearch}
                onChange={(e) => setContactSearch(e.target.value)}
                placeholder={t.teacher.messagesSearchPlaceholder}
                className="w-full rounded-xl border border-slate-200 bg-slate-50 py-1.5 pr-3 pl-8 text-xs focus:border-indigo-500 focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1"
              />
            </div>
            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                data-testid="teacher-messages-unread-filter"
                aria-pressed={unreadOnly}
                onClick={() => setUnreadOnly((prev) => !prev)}
                className={`inline-flex items-center gap-1.5 rounded-xl border px-2.5 py-1 text-xs font-semibold transition ${
                  unreadOnly
                    ? "border-[var(--role-primary)] bg-[var(--role-primary)] text-white shadow-2xs"
                    : "border-[var(--surface-border)] bg-[var(--surface-muted)] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
                }`}
              >
                <span>{locale === "en" ? "Unread Only" : "仅看未读"}</span>
                {unreadThreadCount > 0 && (
                  <span
                    className={`rounded-full px-1.5 py-0.5 text-[10px] font-bold tabular-nums ${
                      unreadOnly ? "bg-white/20 text-white" : "bg-rose-500 text-white"
                    }`}
                  >
                    {unreadThreadCount}
                  </span>
                )}
              </button>
              <span className="text-[11px] text-[var(--ink-muted)] tabular-nums">
                {locale === "en"
                  ? `${filteredContacts.length} thread(s)`
                  : `共 ${filteredContacts.length} 个会话`}
              </span>
            </div>
          </div>
          {loadingContacts ? (
            <CardListSkeleton count={4} />
          ) : filteredContacts.length === 0 ? (
            <p className="rounded-xl border border-dashed border-slate-200 p-4 text-center text-xs text-slate-500">
              {t.teacher.messagesNoContacts}
            </p>
          ) : (
            <div className="space-y-2">
              {filteredContacts.map((contact) => {
                const key = contactKey(contact);
                const active = key === selectedKey;
                return (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setSelectedKey(key)}
                    className={`w-full rounded-xl border p-3 text-left transition ${
                      active
                        ? "border-indigo-400 bg-indigo-50/70 ring-1 ring-indigo-400/30"
                        : "border-slate-100 bg-slate-50/70 hover:bg-slate-100"
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-indigo-100 text-indigo-700">
                          <UserRound className="h-4 w-4" />
                        </div>
                        <div className="min-w-0">
                          <p className="truncate text-sm font-semibold text-slate-900">
                            {pick(contact.parentName, contact.parentNameEn)}
                          </p>
                          <p className="truncate text-[11px] text-slate-500">
                            {t.teacher.messagesStudentLabel}:{" "}
                            {pick(contact.studentName, contact.studentNameEn)} (
                            {relationshipLabel(contact.relationship)})
                          </p>
                        </div>
                      </div>
                      {contact.unreadCount > 0 && (
                        <span className="shrink-0 rounded-full bg-rose-500 px-2 py-0.5 text-[10px] font-bold text-white">
                          {contact.unreadCount} {t.teacher.messagesUnreadBadge}
                        </span>
                      )}
                    </div>
                    <p className="mt-1 truncate text-[11px] text-indigo-700">
                      {pick(contact.className, contact.classNameEn)}
                    </p>
                    {contact.lastMessagePreview && (
                      <p className="mt-1 line-clamp-1 text-xs text-slate-500">
                        {contact.lastMessagePreview}
                      </p>
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </aside>

        {/* Right: Conversation Thread */}
        <section className="flex min-h-[480px] max-h-[680px] flex-col rounded-2xl border border-slate-200 bg-white shadow-2xs lg:col-span-8">
          {!activeContact ? (
            <div className="flex flex-1 items-center justify-center p-8 text-center text-sm text-slate-500">
              {t.teacher.messagesSelectPrompt}
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-5 py-3.5">
                <div>
                  <h3 className="text-sm font-bold text-slate-900">
                    {pick(activeContact.parentName, activeContact.parentNameEn)}
                  </h3>
                  <p className="text-xs text-slate-500">
                    {t.teacher.messagesStudentLabel}:{" "}
                    {pick(activeContact.studentName, activeContact.studentNameEn)} ·{" "}
                    {pick(activeContact.className, activeContact.classNameEn)}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <span className="hidden text-[11px] text-slate-400 sm:inline">
                    {activeContact.parentEmail}
                  </span>
                </div>
              </div>

              <div
                ref={messagesContainerRef}
                className="flex-1 space-y-3 overflow-y-auto bg-slate-50/40 p-5"
              >
                {loadingMessages ? (
                  <TimelineSkeleton count={4} />
                ) : messages.length === 0 ? (
                  <p className="py-12 text-center text-xs text-slate-500">
                    {t.teacher.messagesEmptyThread}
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
                          <div className="max-w-[85%] rounded-2xl border border-dashed border-slate-200 bg-slate-100 px-4 py-2 text-xs italic text-slate-400">
                            {isMine ? l9.msgRecalledMine : l9.msgRecalledOther}
                          </div>
                        ) : (
                          <div
                            className={`max-w-[85%] rounded-2xl px-4 py-3 text-sm shadow-2xs ${
                              isMine
                                ? "bg-indigo-600 text-white"
                                : "border border-slate-200 bg-white text-slate-800"
                            }`}
                          >
                            {cleanSubject && (
                              <p
                                className={`mb-1 text-xs font-semibold ${
                                  isMine ? "text-indigo-100" : "text-slate-900"
                                }`}
                              >
                                {cleanSubject}
                              </p>
                            )}
                            {msg.body && (
                              <p className="whitespace-pre-wrap text-xs leading-relaxed">
                                {msg.body}
                              </p>
                            )}
                            {msg.attachmentKey && (
                              <div className="mt-2">
                                {isImageAttachment ? (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setLightboxUrl(
                                        buildStorageDownloadUrl(msg.attachmentKey!, "inline"),
                                      )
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
                                        : "border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100"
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
                                    ? "border-white/25 bg-black/15 text-indigo-50"
                                    : "border-indigo-200 bg-indigo-50/70 text-slate-700"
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
                        <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10px] text-slate-400">
                          <span>{pick(msg.senderName, msg.senderNameEn)}</span>
                          <span>·</span>
                          <span>{msg.createdAt.slice(0, 16).replace("T", " ")}</span>
                          {isMine && !msg.isRecalled && (
                            <span className="inline-flex items-center gap-0.5">
                              {msg.readAt ? (
                                <>
                                  <CheckCheck className="h-3 w-3 text-emerald-500" />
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
                              className="inline-flex items-center gap-0.5 rounded px-1 py-0.5 text-[10px] font-medium text-slate-500 hover:bg-slate-100 hover:text-slate-800 disabled:opacity-50"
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

              <form onSubmit={handleSend} className="space-y-2.5 border-t border-slate-100 p-4">
                {error && <p className="text-xs font-medium text-rose-600">{error}</p>}
                {/* Quick Reply Templates */}
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--ink-muted)]">
                    <Sparkles className="h-3 w-3 text-[var(--role-primary)]" />
                    {locale === "en" ? "Templates:" : "常用模板:"}
                  </span>
                  {TEACHER_REPLY_TEMPLATES.map((tpl) => (
                    <button
                      key={tpl.id}
                      type="button"
                      data-testid={`reply-template-${tpl.id}`}
                      onClick={() => handleApplyTemplate(tpl.id)}
                      className="rounded-full border border-[var(--role-border)] bg-[var(--role-soft)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--role-soft-ink)] transition hover:opacity-85"
                    >
                      {locale === "en" ? tpl.labelEn : tpl.labelZh}
                    </button>
                  ))}
                </div>
                {pendingAttachment && (
                  <div className="flex items-center justify-between gap-2 rounded-xl border border-indigo-200 bg-indigo-50/70 px-3 py-1.5 text-xs">
                    <span className="inline-flex min-w-0 items-center gap-1.5 font-medium text-indigo-900">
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
                  placeholder={t.teacher.messagesSubjectPlaceholder}
                  className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs focus:border-indigo-500 focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1"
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
                    className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-slate-200 bg-slate-50 text-slate-600 transition hover:bg-slate-100 disabled:opacity-50"
                  >
                    <Paperclip className="h-4 w-4" />
                  </button>
                  <textarea
                    rows={2}
                    value={body}
                    onChange={(e) => setBody(e.target.value)}
                    placeholder={t.teacher.messagesBodyPlaceholder}
                    className="flex-1 resize-none rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs focus:border-indigo-500 focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1"
                  />
                  <button
                    type="submit"
                    disabled={sending || uploadingFile || (!body.trim() && !pendingAttachment)}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2.5 text-xs font-semibold text-white transition hover:bg-indigo-700 disabled:opacity-50"
                  >
                    <Send className="h-3.5 w-3.5" />
                    <span>{sending ? t.teacher.messagesSendingBtn : t.teacher.messagesSendBtn}</span>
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

      {/* Batch Notification Dialog (Uses existing sendTeacherThreadMessageApi) */}
      <Dialog
        open={batchModalOpen}
        onClose={() => {
          if (!batchSending) setBatchModalOpen(false);
        }}
        labelledBy={batchModalTitleId}
        maxWidthClassName="max-w-lg"
      >
        <div className="flex items-center justify-between border-b border-[var(--surface-border)] px-5 py-4">
          <div className="flex items-center gap-2">
            <Users className="h-4 w-4 text-[var(--role-primary)]" />
            <h3 id={batchModalTitleId} className="text-sm font-bold text-[var(--ink-primary)]">
              {locale === "en" ? "Batch Notify Parents" : "批量发送家校通知"}
            </h3>
          </div>
          <button
            type="button"
            disabled={batchSending}
            onClick={() => setBatchModalOpen(false)}
            aria-label={t.common.closeDialog}
            className="rounded-lg p-1 text-[var(--ink-muted)] hover:bg-[var(--surface-hover)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-4 px-5 py-4">
          {/* Recipient Selection */}
          <div>
            <div className="mb-1.5 flex items-center justify-between text-xs">
              <span className="font-semibold text-[var(--ink-secondary)]">
                {locale === "en"
                  ? `Recipients (${batchSelectedKeys.length}/${filteredContacts.length})`
                  : `接收家长（已选 ${batchSelectedKeys.length}/${filteredContacts.length} 人）`}
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={batchSending}
                  onClick={() => setBatchSelectedKeys(filteredContacts.map((c) => contactKey(c)))}
                  className="text-[11px] font-medium text-[var(--role-primary)] hover:underline"
                >
                  {locale === "en" ? "Select all" : "全选"}
                </button>
                <button
                  type="button"
                  disabled={batchSending}
                  onClick={() => setBatchSelectedKeys([])}
                  className="text-[11px] font-medium text-[var(--ink-muted)] hover:underline"
                >
                  {locale === "en" ? "Clear" : "清空"}
                </button>
              </div>
            </div>
            <div className="max-h-36 space-y-1 overflow-y-auto rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] p-2">
              {filteredContacts.map((c) => {
                const k = contactKey(c);
                const checked = batchSelectedKeys.includes(k);
                const res = batchResults[k];
                return (
                  <label
                    key={k}
                    className="flex cursor-pointer items-center justify-between gap-2 rounded-lg bg-[var(--surface-card)] px-2.5 py-1.5 text-xs"
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <input
                        type="checkbox"
                        disabled={batchSending}
                        checked={checked}
                        onChange={(e) => {
                          setBatchConfirmStep(false);
                          setBatchSelectedKeys((prev) =>
                            e.target.checked ? [...prev, k] : prev.filter((item) => item !== k),
                          );
                        }}
                        className="h-3.5 w-3.5 rounded accent-indigo-600"
                      />
                      <span className="truncate font-medium text-[var(--ink-primary)]">
                        {pick(c.parentName, c.parentNameEn)}
                      </span>
                      <span className="truncate text-[11px] text-[var(--ink-muted)]">
                        ({pick(c.studentName, c.studentNameEn)})
                      </span>
                    </span>
                    {res && (
                      <span
                        className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                          res.status === "sent"
                            ? "bg-[var(--tone-success-bg)] text-[var(--tone-success-ink)]"
                            : res.status === "failed"
                              ? "bg-[var(--tone-danger-bg)] text-[var(--tone-danger-ink)]"
                              : "bg-[var(--tone-neutral-bg)] text-[var(--tone-neutral-ink)]"
                        }`}
                      >
                        {res.status === "sent"
                          ? locale === "en"
                            ? "Sent"
                            : "已发送"
                          : res.status === "failed"
                            ? locale === "en"
                              ? "Failed"
                              : "失败"
                            : locale === "en"
                              ? "Sending..."
                              : "发送中"}
                      </span>
                    )}
                  </label>
                );
              })}
            </div>
          </div>

          {/* Quick Templates for Batch */}
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] font-medium text-[var(--ink-muted)]">
              {locale === "en" ? "Quick Template:" : "快捷模板:"}
            </span>
            {TEACHER_REPLY_TEMPLATES.map((tpl) => (
              <button
                key={tpl.id}
                type="button"
                disabled={batchSending}
                onClick={() => {
                  const built = buildTeacherReplyTemplate(tpl.id, locale);
                  setBatchSubject(built.subject);
                  setBatchBody(built.body);
                  setBatchConfirmStep(false);
                }}
                className="rounded-full border border-[var(--role-border)] bg-[var(--role-soft)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--role-soft-ink)]"
              >
                {locale === "en" ? tpl.labelEn : tpl.labelZh}
              </button>
            ))}
          </div>

          <input
            type="text"
            disabled={batchSending}
            value={batchSubject}
            onChange={(e) => {
              setBatchSubject(e.target.value);
              setBatchConfirmStep(false);
            }}
            placeholder={t.teacher.messagesSubjectPlaceholder}
            className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-input)] px-3 py-1.5 text-xs text-[var(--ink-primary)]"
          />

          <textarea
            rows={3}
            disabled={batchSending}
            value={batchBody}
            onChange={(e) => {
              setBatchBody(e.target.value);
              setBatchConfirmStep(false);
            }}
            placeholder={t.teacher.messagesBodyPlaceholder}
            className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-input)] px-3 py-2 text-xs text-[var(--ink-primary)]"
          />

          {batchConfirmStep && (
            <div className="rounded-xl border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] px-3 py-2 text-xs text-[var(--tone-warning-ink)]">
              {locale === "en"
                ? `Please confirm: send this message to ${batchSelectedKeys.length} selected parent(s)?`
                : `发送前确认：即将向已选的 ${batchSelectedKeys.length} 位家长逐条发送以上通知，请确认无误后点击确认发送。`}
            </div>
          )}

          <div className="flex justify-end gap-2 pt-1">
            <button
              type="button"
              disabled={batchSending}
              onClick={() => setBatchModalOpen(false)}
              className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] px-3.5 py-1.5 text-xs font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
            >
              {t.ai.close}
            </button>
            {!batchConfirmStep ? (
              <button
                type="button"
                disabled={batchSending || batchSelectedKeys.length === 0 || !batchBody.trim()}
                onClick={() => setBatchConfirmStep(true)}
                className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
              >
                <Send className="h-3.5 w-3.5" />
                <span>{locale === "en" ? "Review & Confirm" : "核对接收清单"}</span>
              </button>
            ) : (
              <button
                type="button"
                disabled={batchSending || batchSelectedKeys.length === 0 || !batchBody.trim()}
                onClick={() => void handleExecuteBatchSend()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
              >
                {batchSending ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Send className="h-3.5 w-3.5" />
                )}
                <span>
                  {batchSending
                    ? locale === "en"
                      ? "Sending..."
                      : "正在逐条发送..."
                    : locale === "en"
                      ? `Confirm Send (${batchSelectedKeys.length})`
                      : `确认发送 (${batchSelectedKeys.length})`}
                </span>
              </button>
            )}
          </div>
        </div>
      </Dialog>
    </div>
  );
}
