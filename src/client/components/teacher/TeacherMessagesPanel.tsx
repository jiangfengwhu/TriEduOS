import {
  Check,
  CheckCheck,
  MessageSquareHeart,
  RefreshCw,
  Search,
  Send,
  UserRound,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import type {
  HomeSchoolContactParent,
  HomeSchoolThreadMessage,
  SchoolClassSummary,
} from "../../../shared/types";
import { useI18n } from "../../i18n/context";
import {
  fetchTeacherMessageThreads,
  fetchTeacherThreadMessages,
  sendTeacherThreadMessageApi,
} from "../../lib/api";
import { CardListSkeleton, TimelineSkeleton } from "../ui/Skeleton";

interface TeacherMessagesPanelProps {
  classes: SchoolClassSummary[];
  currentUserId: string;
  selectedClassId?: string;
  onSelectClassId?: (classId: string) => void;
  onUnreadChange?: (count: number) => void;
}

export function TeacherMessagesPanel({
  classes,
  currentUserId,
  selectedClassId: controlledClassId,
  onSelectClassId,
  onUnreadChange,
}: TeacherMessagesPanelProps) {
  const { t, pick } = useI18n();
  const [localClassId, setLocalClassId] = useState<string>(controlledClassId ?? "");
  const selectedClassId = controlledClassId !== undefined ? controlledClassId : localClassId;
  const setSelectedClassId = (next: string) => {
    setLocalClassId(next);
    onSelectClassId?.(next);
  };
  const [contactSearch, setContactSearch] = useState("");
  const [contacts, setContacts] = useState<HomeSchoolContactParent[]>([]);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [messages, setMessages] = useState<HomeSchoolThreadMessage[]>([]);
  const [loadingContacts, setLoadingContacts] = useState(false);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const messagesContainerRef = useRef<HTMLDivElement | null>(null);
  const contactsRef = useRef<HomeSchoolContactParent[]>([]);
  contactsRef.current = contacts;
  const contactsSeqRef = useRef(0);
  const messagesSeqRef = useRef(0);
  const forceScrollNextRef = useRef(true);
  const prevMsgCountRef = useRef(0);

  const contactKey = (c: HomeSchoolContactParent) => `${c.studentId}::${c.parentId}`;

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
        const res = await fetchTeacherMessageThreads(classId || undefined);
        if (seq !== contactsSeqRef.current) return;
        setContacts(res.contacts);
        onUnreadChange?.(res.totalUnread);
        setSelectedKey((prev) =>
          prev && res.contacts.some((c) => contactKey(c) === prev)
            ? prev
            : res.contacts[0]
              ? contactKey(res.contacts[0])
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
    [t.common.retry, onUnreadChange],
  );

  useEffect(() => {
    void loadContacts(selectedClassId);
  }, [selectedClassId, loadContacts]);

  const activeContact = contacts.find((c) => contactKey(c) === selectedKey) ?? null;
  const activeStudentId = activeContact?.studentId ?? null;
  const activeParentId = activeContact?.parentId ?? null;

  const filteredContacts = useMemo(() => {
    const q = contactSearch.trim().toLowerCase();
    if (!q) return contacts;
    return contacts.filter(
      (c) =>
        c.parentName.toLowerCase().includes(q) ||
        c.parentNameEn.toLowerCase().includes(q) ||
        c.studentName.toLowerCase().includes(q) ||
        c.studentNameEn.toLowerCase().includes(q) ||
        c.className.toLowerCase().includes(q),
    );
  }, [contacts, contactSearch]);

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
        const res = await fetchTeacherThreadMessages(studentId, parentId);
        if (seq !== messagesSeqRef.current) return;
        setMessages(res.messages);
        if (res.markedReadCount > 0) {
          const nextContacts = contactsRef.current.map((c) =>
            c.studentId === studentId && c.parentId === parentId ? { ...c, unreadCount: 0 } : c,
          );
          setContacts(nextContacts);
          const nextUnread = nextContacts.reduce((acc, item) => acc + (item.unreadCount || 0), 0);
          onUnreadChange?.(nextUnread);
        }
        if (
          forceScrollNextRef.current ||
          (wasNearBottom && res.messages.length > prevMsgCountRef.current)
        ) {
          forceScrollNextRef.current = false;
          requestAnimationFrame(() => scrollToBottom(silent ? "smooth" : "auto"));
        }
        prevMsgCountRef.current = res.messages.length;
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
    [t.common.retry, isNearBottom, scrollToBottom, onUnreadChange],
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

  // 15s background polling + focus/visibilitychange sync
  useEffect(() => {
    const syncSilent = () => {
      if (typeof document !== "undefined" && document.hidden) return;
      void loadContacts(selectedClassId, { silent: true });
      if (activeStudentId && activeParentId) {
        void loadMessages(activeStudentId, activeParentId, { silent: true });
      }
    };
    const interval = setInterval(syncSilent, 15_000);
    const onVisibility = () => {
      if (!document.hidden) syncSilent();
    };
    const onFocus = () => syncSilent();
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      clearInterval(interval);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [selectedClassId, activeStudentId, activeParentId, loadContacts, loadMessages]);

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

  async function handleSend(e: FormEvent) {
    e.preventDefault();
    if (!activeContact || !body.trim()) return;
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
                lastMessagePreview: res.message.body.slice(0, 80),
              }
            : c,
        ),
      );
      setSubject("");
      setBody("");
    } catch (err) {
      setError(err instanceof Error ? err.message : t.common.retry);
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
          <div className="relative mb-3">
            <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={contactSearch}
              onChange={(e) => setContactSearch(e.target.value)}
              placeholder={t.teacher.messagesSearchPlaceholder}
              className="w-full rounded-xl border border-slate-200 bg-slate-50 py-1.5 pr-3 pl-8 text-xs focus:border-indigo-500 focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1"
            />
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
                  <button
                    type="button"
                    onClick={() => void handleManualRefresh()}
                    disabled={refreshing}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-medium text-slate-700 transition hover:bg-slate-100 disabled:opacity-60"
                  >
                    <RefreshCw className={`h-3 w-3 ${refreshing ? "animate-spin" : ""}`} />
                    <span>
                      {refreshing ? t.teacher.messagesRefreshingBtn : t.teacher.messagesRefreshBtn}
                    </span>
                  </button>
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
                    return (
                      <div
                        key={msg.id}
                        className={`flex flex-col ${isMine ? "items-end" : "items-start"}`}
                      >
                        <div
                          className={`max-w-[85%] rounded-2xl px-4 py-3 text-sm shadow-2xs ${
                            isMine
                              ? "bg-indigo-600 text-white"
                              : "border border-slate-200 bg-white text-slate-800"
                          }`}
                        >
                          {msg.subject && (
                            <p
                              className={`mb-1 text-xs font-semibold ${
                                isMine ? "text-indigo-100" : "text-slate-900"
                              }`}
                            >
                              {msg.subject}
                            </p>
                          )}
                          <p className="whitespace-pre-wrap text-xs leading-relaxed">{msg.body}</p>
                        </div>
                        <div className="mt-1 flex items-center gap-1.5 text-[10px] text-slate-400">
                          <span>{pick(msg.senderName, msg.senderNameEn)}</span>
                          <span>·</span>
                          <span>{msg.createdAt.slice(0, 16).replace("T", " ")}</span>
                          {isMine && (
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
                        </div>
                      </div>
                    );
                  })
                )}
              </div>

              <form onSubmit={handleSend} className="space-y-2.5 border-t border-slate-100 p-4">
                {error && <p className="text-xs font-medium text-rose-600">{error}</p>}
                <input
                  type="text"
                  value={subject}
                  onChange={(e) => setSubject(e.target.value)}
                  placeholder={t.teacher.messagesSubjectPlaceholder}
                  className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs focus:border-indigo-500 focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1"
                />
                <div className="flex items-end gap-2">
                  <textarea
                    rows={2}
                    value={body}
                    onChange={(e) => setBody(e.target.value)}
                    placeholder={t.teacher.messagesBodyPlaceholder}
                    className="flex-1 resize-none rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs focus:border-indigo-500 focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1"
                  />
                  <button
                    type="submit"
                    disabled={sending || !body.trim()}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2.5 text-xs font-semibold text-white transition hover:bg-indigo-700 disabled:opacity-50"
                  >
                    <Send className="h-3.5 w-3.5" />
                    <span>{sending ? t.teacher.messagesSendingBtn : t.teacher.messagesSendBtn}</span>
                  </button>
                </div>
              </form>
            </>
          )}
        </section>
      </div>
    </div>
  );
}
