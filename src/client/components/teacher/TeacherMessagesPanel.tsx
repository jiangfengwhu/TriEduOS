import {
  Loader2,
  MessageSquareHeart,
  RefreshCw,
  Search,
  Send,
  UserRound,
  Users,
  X,
} from "lucide-react";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import type {
  AgentFocusedEntity,
  ClientAISettings,
  HomeSchoolContactParent,
  SchoolClassSummary,
} from "../../../shared/types";
import { useAgentContextBridge } from "../../agent/useAgentContextBridge";
import { useHomeSchoolMessaging } from "../../hooks/useHomeSchoolMessaging";
import { useI18n } from "../../i18n/context";
import {
  fetchTeacherMessageThreads,
  fetchTeacherThreadMessages,
  sendTeacherThreadMessageApi,
} from "../../lib/api";
import { getLocalizedErrorMessage } from "../../lib/errors";
import { runInFlightDedup } from "../../lib/polling";
import {
  buildTeacherReplyTemplate,
  filterTeacherContacts,
  TEACHER_REPLY_TEMPLATES,
  type TeacherReplyTemplateId,
} from "../../lib/ui-semantics";
import { useVisibilityPolling } from "../../lib/useVisibilityPolling";
import { HomeSchoolThreadView } from "../messaging/HomeSchoolThreadView";
import { Dialog } from "../ui/Dialog";
import { CardListSkeleton } from "../ui/Skeleton";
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
  const [loadingContacts, setLoadingContacts] = useState(false);

  const contactsRef = useRef<HomeSchoolContactParent[]>([]);
  contactsRef.current = contacts;
  const contactsSeqRef = useRef(0);
  const setMessagingErrorRef = useRef<(value: string | null) => void>(() => {});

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

  const loadContacts = useCallback(
    async (classId?: string, options?: { silent?: boolean }) => {
      const seq = ++contactsSeqRef.current;
      const silent = Boolean(options?.silent);
      if (!silent) {
        setLoadingContacts(true);
        setMessagingErrorRef.current(null);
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
          setMessagingErrorRef.current(getLocalizedErrorMessage(err, t));
        }
      } finally {
        if (!silent && seq === contactsSeqRef.current) {
          setLoadingContacts(false);
        }
      }
    },
    [t],
  );

  useEffect(() => {
    void loadContacts(selectedClassId);
  }, [selectedClassId, loadContacts]);

  const activeContact = contacts.find((c) => contactKey(c) === selectedKey) ?? null;
  const activeStudentId = activeContact?.studentId ?? null;
  const activeParentId = activeContact?.parentId ?? null;
  const threadKey = activeStudentId && activeParentId ? `${activeStudentId}::${activeParentId}` : null;

  const messaging = useHomeSchoolMessaging({
    threadKey,
    dedupKeyPrefix: "teacher-messages",
    currentUserId,
    aiSettings,
    canRefresh: true,
    fetchMessages: () => fetchTeacherThreadMessages(activeStudentId!, activeParentId!),
    sendMessage: (payload) =>
      sendTeacherThreadMessageApi(activeContact!.studentId, activeContact!.parentId, {
        ...payload,
        classId: activeContact!.classId,
      }),
    refreshContacts: () => loadContacts(selectedClassId, { silent: true }),
    onMarkedRead: () => {
      if (!activeStudentId || !activeParentId) return;
      const nextContacts = contactsRef.current.map((c) =>
        c.studentId === activeStudentId && c.parentId === activeParentId
          ? { ...c, unreadCount: 0 }
          : c,
      );
      setContacts(nextContacts);
      const nextUnread = nextContacts.reduce((acc, item) => acc + (item.unreadCount || 0), 0);
      onUnreadChangeRef.current?.(nextUnread);
    },
    onMessageSent: (message, preview) => {
      if (!activeContact) return;
      setContacts((prev) =>
        prev.map((c) =>
          c.studentId === activeContact.studentId && c.parentId === activeContact.parentId
            ? {
                ...c,
                lastMessageAt: message.createdAt,
                lastMessagePreview: preview,
              }
            : c,
        ),
      );
    },
  });

  const { loadMessages, setSubject, setBody, setError, refreshing, handleManualRefresh } =
    messaging;
  setMessagingErrorRef.current = setError;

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
    const initialStatus: Record<string, { status: "pending" | "sent" | "failed"; error?: string }> =
      {};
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
      await loadMessages({ silent: true });
    }
  }

  // 15s background polling + debounced focus/visibilitychange sync
  const syncSilent = useCallback(() => {
    void loadContacts(selectedClassId, { silent: true });
    if (activeStudentId && activeParentId) {
      void loadMessages({ silent: true });
    }
  }, [selectedClassId, activeStudentId, activeParentId, loadContacts, loadMessages]);

  useVisibilityPolling(syncSilent, 15_000, true);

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

              <HomeSchoolThreadView
                variant="teacher"
                currentUserId={currentUserId}
                messaging={messaging}
                emptyThreadText={t.teacher.messagesEmptyThread}
                subjectPlaceholder={t.teacher.messagesSubjectPlaceholder}
                bodyPlaceholder={t.teacher.messagesBodyPlaceholder}
                sendLabel={t.teacher.messagesSendBtn}
                sendingLabel={t.teacher.messagesSendingBtn}
                quickTemplates={{
                  label: locale === "en" ? "Templates:" : "常用模板:",
                  items: TEACHER_REPLY_TEMPLATES.map((tpl) => ({
                    id: tpl.id,
                    testId: `reply-template-${tpl.id}`,
                    label: locale === "en" ? tpl.labelEn : tpl.labelZh,
                    onSelect: () => handleApplyTemplate(tpl.id),
                  })),
                }}
              />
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
