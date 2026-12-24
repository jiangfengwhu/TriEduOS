import {
  Bot,
  Lightbulb,
  MessageSquarePlus,
  Send,
  Sparkles,
  Trash2,
  User,
} from "lucide-react";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import type {
  ClientAISettings,
  CourseItem,
  MistakeNotebookItem,
  StudentAssignmentDetail,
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
  sendTutorMessage,
} from "../../lib/api";
import { formatLocalDateTime } from "../../lib/datetime";
import { getLocalizedErrorMessage } from "../../lib/errors";
import { TextbookChapterSelector } from "../textbooks/TextbookChapterSelector";
import { useConfirm } from "../ui/ConfirmDialog";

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

interface SocraticTutorPanelProps {
  courses: CourseItem[];
  assignments: StudentAssignmentDetail[];
  aiSettings: ClientAISettings;
  launchContext?: TutorLaunchContext | null;
  onConsumeLaunchContext?: () => void;
}

export function SocraticTutorPanel({
  courses,
  assignments,
  aiSettings,
  launchContext,
  onConsumeLaunchContext,
}: SocraticTutorPanelProps) {
  const { locale, t, pick } = useI18n();
  const confirm = useConfirm();
  const [sessions, setSessions] = useState<TutorSessionItem[]>([]);
  const [activeDetail, setActiveDetail] = useState<TutorSessionDetail | null>(null);
  const [mistakes, setMistakes] = useState<MistakeNotebookItem[]>([]);
  const [loading, setLoading] = useState(true);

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
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadSessions = useCallback(async (selectId?: string) => {
    setLoading(true);
    try {
      const [sRes, mRes] = await Promise.all([listTutorSessions(), listStudentMistakes()]);
      setSessions(sRes.sessions);
      setMistakes(mRes.mistakes);

      const targetId = selectId || sRes.sessions[0]?.id;
      if (targetId) {
        const detail = await fetchTutorSessionDetail(targetId);
        setActiveDetail(detail);
      } else {
        setActiveDetail(null);
      }
    } catch (err) {
      setError(getLocalizedErrorMessage(err, t));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    void loadSessions();
  }, [loadSessions]);

  // Handle deep-link launch context from Homework, Mistake Notebook, or Textbook Library
  useEffect(() => {
    if (!launchContext) return;
    setShowNewForm(true);
    setSubject(launchContext.subject || "");
    setCustomTitle(launchContext.title || "");
    setAssignmentId(launchContext.assignmentId || "");
    setMistakeId(launchContext.mistakeId || "");
    setTextbookId(launchContext.textbookId ?? null);
    setChapterId(launchContext.chapterId ?? null);
    setKnowledgePoint(launchContext.knowledgePoint || "");
    if (launchContext.initialPrompt) {
      setInput(launchContext.initialPrompt);
    }
    onConsumeLaunchContext?.();
  }, [launchContext, onConsumeLaunchContext]);

  async function handleSelectSession(id: string) {
    setError(null);
    try {
      const detail = await fetchTutorSessionDetail(id);
      setActiveDetail(detail);
      setShowNewForm(false);
    } catch (err) {
      setError(getLocalizedErrorMessage(err, t));
    }
  }

  async function handleCreateSession(e: FormEvent) {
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

  async function handleSend(requestHint = false) {
    let targetSessionId = activeDetail?.session.id;
    const text = input.trim() || (requestHint ? t.student.tutorNeedHintBtn : "");
    if (!text) return;

    setSending(true);
    setError(null);
    try {
      if (!targetSessionId) {
        const created = await createTutorSession({
          subject: courses[0] ? pick(courses[0].nameZh, courses[0].nameEn) : undefined,
          locale,
        });
        targetSessionId = created.session.id;
        setActiveDetail(created);
      }

      const providerCfg = getActiveProviderRequestConfig(aiSettings);
      const res = await sendTutorMessage(targetSessionId, {
        ...providerCfg,
        locale,
        content: text,
        requestHint,
      });

      setInput("");
      setActiveDetail((prev) => ({
        session: res.session,
        messages: [...(prev?.messages ?? []), res.userMessage, res.assistantMessage],
      }));
      const listRes = await listTutorSessions();
      setSessions(listRes.sessions);
    } catch (err) {
      setError(getLocalizedErrorMessage(err, t, t.ai.errorMessage));
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="grid gap-6 lg:grid-cols-12">
      {/* Left Sidebar: Persistent Tutor Sessions */}
      <aside className="rounded-2xl border border-slate-200 bg-white p-4 shadow-2xs lg:col-span-4">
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
                className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs focus:border-emerald-500 focus:outline-none"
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
                className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs focus:border-emerald-500 focus:outline-none"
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
                className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs focus:border-emerald-500 focus:outline-none"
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
          <p className="text-xs text-slate-500">{t.common.loading}</p>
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
                      <p className="mt-0.5 truncate text-[11px] text-emerald-700">{s.subject}</p>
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
      <section className="flex min-h-[540px] flex-col rounded-2xl border border-slate-200 bg-white shadow-2xs lg:col-span-8">
        <div className="border-b border-slate-100 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Sparkles className="h-5 w-5 text-emerald-600" />
              <div>
                <h2 className="text-base font-bold text-slate-900">
                  {activeDetail?.session.title || t.student.aiTutorTitle}
                </h2>
                <p className="text-xs text-slate-500">{t.student.tutorSocraticNotice}</p>
                {(activeDetail?.session.textbookTitle || activeDetail?.session.chapterTitle) && (
                  <p className="mt-1 inline-flex items-center gap-1 rounded-md bg-sky-50 px-2 py-0.5 text-[11px] font-medium text-sky-700">
                    <span>
                      {[activeDetail.session.textbookTitle, activeDetail.session.chapterTitle]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                  </p>
                )}
              </div>
            </div>
            <span className="rounded-full bg-emerald-100 px-3 py-1 text-xs font-semibold text-emerald-800">
              {t.student.tutorSocraticBadge}
            </span>
          </div>
        </div>

        {/* Messages Feed */}
        <div className="flex-1 space-y-4 overflow-y-auto p-4">
          {!activeDetail || activeDetail.messages.length === 0 ? (
            <div className="flex h-full min-h-[260px] flex-col items-center justify-center rounded-xl bg-slate-50/70 p-6 text-center">
              <Sparkles className="h-8 w-8 text-emerald-500" />
              <p className="mt-2 max-w-md text-sm text-slate-600">{t.student.tutorEmptySession}</p>
            </div>
          ) : (
            activeDetail.messages.map((msg) => {
              const isUser = msg.role === "user";
              return (
                <div
                  key={msg.id}
                  className={`flex gap-3 ${isUser ? "flex-row-reverse" : "flex-row"}`}
                >
                  <div
                    className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-xl ${
                      isUser ? "bg-slate-900 text-white" : "bg-emerald-100 text-emerald-700"
                    }`}
                  >
                    {isUser ? <User className="h-4 w-4" /> : <Bot className="h-4 w-4" />}
                  </div>
                  <div
                    className={`max-w-[82%] rounded-2xl px-4 py-3 text-sm leading-relaxed whitespace-pre-wrap ${
                      isUser
                        ? "bg-slate-900 text-white"
                        : "border border-emerald-100 bg-emerald-50/50 text-slate-800"
                    }`}
                  >
                    {!isUser && msg.hintLevel > 0 && (
                      <span className="mb-1.5 inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-800">
                        <Lightbulb className="h-3 w-3" />
                        {t.student.tutorHintLevelBadge} #{msg.hintLevel}
                      </span>
                    )}
                    <div>{msg.content}</div>
                    {import.meta.env.DEV && !isUser && msg.aiProvider && (
                      <p className="mt-2 text-[10px] text-slate-400">
                        {msg.aiProvider} · {msg.aiModel}
                      </p>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>

        {error && <p className="px-4 pb-2 text-xs font-medium text-rose-600">{error}</p>}

        {/* Input Composer */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void handleSend(false);
          }}
          className="border-t border-slate-100 p-4"
        >
          <div className="flex flex-col gap-2 sm:flex-row">
            <input
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder={t.student.tutorInputPlaceholder}
              className="flex-1 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-sm focus:border-emerald-500 focus:bg-white focus:outline-none"
            />
            <div className="flex gap-2">
              <button
                type="button"
                disabled={sending}
                onClick={() => void handleSend(true)}
                className="inline-flex items-center gap-1.5 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs font-semibold text-amber-800 hover:bg-amber-100 disabled:opacity-50"
              >
                <Lightbulb className="h-4 w-4" />
                <span>{t.student.tutorNeedHintBtn}</span>
              </button>
              <button
                type="submit"
                disabled={sending || !input.trim()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
              >
                <Send className="h-4 w-4" />
                <span>{sending ? t.ai.sending : t.ai.send}</span>
              </button>
            </div>
          </div>
        </form>
      </section>
    </div>
  );
}
