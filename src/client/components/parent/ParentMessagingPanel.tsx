import { ArrowLeft, Check, CheckCheck, MessageSquareHeart, Send, UserRound } from "lucide-react";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import type {
  HomeSchoolContactTeacher,
  HomeSchoolThreadMessage,
} from "../../../shared/types";
import { useI18n } from "../../i18n/context";
import {
  fetchParentThreadMessages,
  fetchParentThreads,
  sendParentThreadMessageApi,
} from "../../lib/api";
import { formatLocalDateTime } from "../../lib/datetime";
import { getLocalizedErrorMessage } from "../../lib/errors";
import { isAbortError } from "../../lib/useAsyncResource";

const LEGACY_PLACEHOLDER_SUBJECTS = new Set([
  "家校沟通 / Home-School Message",
  "教师家校沟通 / Teacher Update",
]);

interface ParentMessagingPanelProps {
  studentId?: string;
  currentUserId: string;
}

export function ParentMessagingPanel({ studentId, currentUserId }: ParentMessagingPanelProps) {
  const { locale, t, pick } = useI18n();
  const [teachers, setTeachers] = useState<HomeSchoolContactTeacher[]>([]);
  const [selectedTeacherId, setSelectedTeacherId] = useState<string | null>(null);
  const [mobileThreadOpen, setMobileThreadOpen] = useState(false);
  const [messages, setMessages] = useState<HomeSchoolThreadMessage[]>([]);
  const [loadingThreads, setLoadingThreads] = useState(false);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadThreads = useCallback(
    async (targetStudentId: string, signal?: AbortSignal) => {
      setLoadingThreads(true);
      setError(null);
      try {
        const res = await fetchParentThreads(targetStudentId, signal);
        if (signal?.aborted) return;
        setTeachers(res.teachers);
        setSelectedTeacherId(res.teachers[0]?.teacherId ?? null);
      } catch (err) {
        if (isAbortError(err) || signal?.aborted) return;
        setError(getLocalizedErrorMessage(err, t));
      } finally {
        if (!signal?.aborted) {
          setLoadingThreads(false);
        }
      }
    },
    [t],
  );

  const loadMessages = useCallback(
    async (targetStudentId: string, teacherId: string, signal?: AbortSignal) => {
      setLoadingMessages(true);
      setError(null);
      try {
        const res = await fetchParentThreadMessages(targetStudentId, teacherId, signal);
        if (signal?.aborted) return;
        setMessages(res.messages);
        if (res.markedReadCount > 0) {
          setTeachers((prev) =>
            prev.map((item) =>
              item.teacherId === teacherId ? { ...item, unreadCount: 0 } : item,
            ),
          );
        }
      } catch (err) {
        if (isAbortError(err) || signal?.aborted) return;
        setError(getLocalizedErrorMessage(err, t));
      } finally {
        if (!signal?.aborted) {
          setLoadingMessages(false);
        }
      }
    },
    [t],
  );

  useEffect(() => {
    // Synchronously clear previous child's teacher selection and messages to prevent cross-child 403
    setSelectedTeacherId(null);
    setMobileThreadOpen(false);
    setMessages([]);
    setTeachers([]);
    if (!studentId) return;
    const controller = new AbortController();
    void loadThreads(studentId, controller.signal);
    return () => controller.abort();
  }, [studentId, loadThreads]);

  useEffect(() => {
    if (!studentId || !selectedTeacherId) {
      setMessages([]);
      return;
    }
    const controller = new AbortController();
    void loadMessages(studentId, selectedTeacherId, controller.signal);
    return () => controller.abort();
  }, [studentId, selectedTeacherId, loadMessages]);

  async function handleSend(e: FormEvent) {
    e.preventDefault();
    if (!studentId || !selectedTeacherId || !body.trim()) return;
    setSending(true);
    setError(null);
    try {
      const activeTeacher = teachers.find((item) => item.teacherId === selectedTeacherId);
      const res = await sendParentThreadMessageApi(studentId, selectedTeacherId, {
        subject: subject.trim() || undefined,
        body: body.trim(),
        classId: activeTeacher?.classId,
      });
      setMessages((prev) => [...prev, res.message]);
      setTeachers((prev) =>
        prev.map((item) =>
          item.teacherId === selectedTeacherId
            ? {
                ...item,
                lastMessageAt: res.message.createdAt,
                lastMessagePreview: res.message.body.slice(0, 80),
              }
            : item,
        ),
      );
      setSubject("");
      setBody("");
    } catch (err) {
      setError(getLocalizedErrorMessage(err, t));
    } finally {
      setSending(false);
    }
  }

  if (!studentId) {
    return (
      <section className="rounded-2xl border border-amber-200 bg-amber-50/50 p-5 text-sm text-amber-900">
        {t.parent.noLinkedChildren}
      </section>
    );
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
        className={`rounded-2xl border border-slate-200 bg-white p-4 shadow-2xs lg:col-span-4 ${
          mobileThreadOpen ? "hidden lg:block" : "block"
        }`}
      >
        <div className="mb-3 flex items-center gap-2">
          <MessageSquareHeart className="h-5 w-5 text-amber-600" />
          <h2 className="text-sm font-semibold text-slate-900">{t.parent.chatTeachersTitle}</h2>
        </div>

        {loadingThreads ? (
          <p className="py-6 text-center text-xs text-slate-500">{t.common.loading}</p>
        ) : teachers.length === 0 ? (
          <p className="rounded-xl border border-dashed border-slate-200 p-4 text-center text-xs text-slate-500">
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
                  }}
                  className={`w-full rounded-xl border p-3 text-left transition ${
                    active
                      ? "border-amber-400 bg-amber-50/70 ring-1 ring-amber-400/30"
                      : "border-slate-100 bg-slate-50/70 hover:bg-slate-100"
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-amber-100 text-amber-700">
                        <UserRound className="h-4 w-4" />
                      </div>
                      <div className="min-w-0">
                        <p className="truncate text-sm font-semibold text-slate-900">
                          {pick(teacher.displayName, teacher.displayNameEn)}
                        </p>
                        <p className="truncate text-[11px] text-slate-500">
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
                    <p className="mt-1.5 truncate text-[11px] text-amber-700">
                      {subjectsList.join(" · ")}
                    </p>
                  )}
                  {teacher.lastMessagePreview && (
                    <p className="mt-1 line-clamp-1 text-xs text-slate-500">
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
        className={`flex min-h-[480px] flex-col rounded-2xl border border-slate-200 bg-white shadow-2xs lg:col-span-8 ${
          mobileThreadOpen ? "flex" : "hidden lg:flex"
        }`}
      >
        {!activeTeacher ? (
          <div className="flex flex-1 items-center justify-center p-8 text-center text-sm text-slate-500">
            {t.parent.chatSelectTeacher}
          </div>
        ) : (
          <>
            {/* Thread Header */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-4 py-3.5 sm:px-5">
              <div className="flex min-w-0 items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => setMobileThreadOpen(false)}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2 py-1 text-xs font-medium text-slate-600 hover:bg-slate-50 lg:hidden"
                >
                  <ArrowLeft className="h-3.5 w-3.5" />
                  <span>{t.common.backToList}</span>
                </button>
                <div className="min-w-0">
                  <h3 className="truncate text-sm font-bold text-slate-900">
                    {pick(activeTeacher.displayName, activeTeacher.displayNameEn)}
                  </h3>
                  <p className="truncate text-xs text-slate-500">
                    {pick(activeTeacher.className, activeTeacher.classNameEn)}
                    {getTeacherSubjects(activeTeacher).length > 0
                      ? ` · ${getTeacherSubjects(activeTeacher).join(", ")}`
                      : ""}
                  </p>
                </div>
              </div>
              <span className="hidden text-[11px] text-slate-400 sm:inline">
                {activeTeacher.email}
              </span>
            </div>

            {/* Messages Area */}
            <div className="flex-1 space-y-3 overflow-y-auto bg-slate-50/40 p-4 sm:p-5">
              {loadingMessages ? (
                <p className="py-8 text-center text-xs text-slate-500">{t.common.loading}</p>
              ) : messages.length === 0 ? (
                <p className="py-12 text-center text-xs text-slate-500">
                  {t.parent.chatEmptyThread}
                </p>
              ) : (
                messages.map((msg) => {
                  const isMine = msg.senderId === currentUserId;
                  const cleanSubject =
                    msg.subject && !LEGACY_PLACEHOLDER_SUBJECTS.has(msg.subject.trim())
                      ? msg.subject.trim()
                      : "";
                  return (
                    <div
                      key={msg.id}
                      className={`flex flex-col ${isMine ? "items-end" : "items-start"}`}
                    >
                      <div
                        className={`max-w-[85%] rounded-2xl px-4 py-3 text-sm shadow-2xs ${
                          isMine
                            ? "bg-amber-600 text-white"
                            : "border border-slate-200 bg-white text-slate-800"
                        }`}
                      >
                        {cleanSubject && (
                          <p
                            className={`mb-1 text-xs font-semibold ${
                              isMine ? "text-amber-100" : "text-slate-900"
                            }`}
                          >
                            {cleanSubject}
                          </p>
                        )}
                        <p className="whitespace-pre-wrap text-xs leading-relaxed">{msg.body}</p>
                      </div>
                      <div className="mt-1 flex items-center gap-1.5 text-[10px] text-slate-400 tabular-nums">
                        <span>{pick(msg.senderName, msg.senderNameEn)}</span>
                        <span>·</span>
                        <span>{formatLocalDateTime(msg.createdAt, locale)}</span>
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

            {/* Composer */}
            <form onSubmit={handleSend} className="space-y-2.5 border-t border-slate-100 p-4">
              {error && <p className="text-xs font-medium text-rose-600">{error}</p>}
              <input
                type="text"
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                placeholder={t.parent.chatSubjectOptional}
                className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs focus:border-amber-500 focus:bg-white focus:outline-none"
              />
              <div className="flex items-end gap-2">
                <textarea
                  rows={2}
                  value={body}
                  onChange={(e) => setBody(e.target.value)}
                  placeholder={t.parent.chatReplyPlaceholder}
                  className="flex-1 resize-none rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs focus:border-amber-500 focus:bg-white focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={sending || !body.trim()}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-amber-600 px-4 py-2.5 text-xs font-semibold text-white transition hover:bg-amber-700 disabled:opacity-50"
                >
                  <Send className="h-3.5 w-3.5" />
                  <span>{sending ? t.common.saving : t.parent.sendMessage}</span>
                </button>
              </div>
            </form>
          </>
        )}
      </section>
    </div>
  );
}
