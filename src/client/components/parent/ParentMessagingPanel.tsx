import { ArrowLeft, MessageSquareHeart, RefreshCw, UserRound } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { ClientAISettings, HomeSchoolContactTeacher } from "../../../shared/types";
import {
  useAgentWorkspaceRefresh,
  useWorkspaceDraftConsumer,
} from "../../agent/useWorkspaceDraftConsumer";
import { AiPrefillBanner } from "../agent/AiPrefillBanner";
import { applyHomeSchoolDraftFields, useHomeSchoolMessaging } from "../../hooks/useHomeSchoolMessaging";
import { useI18n } from "../../i18n/context";
import {
  fetchParentThreadMessages,
  fetchParentThreads,
  sendParentThreadMessageApi,
} from "../../lib/api";
import { getLocalizedErrorMessage } from "../../lib/errors";
import { runInFlightDedup } from "../../lib/polling";
import { localizeSubjectName } from "../../lib/subject";
import { isAbortError } from "../../lib/useAsyncResource";
import { useVisibilityPolling } from "../../lib/useVisibilityPolling";
import { HomeSchoolThreadView } from "../messaging/HomeSchoolThreadView";
import { DividerRule, Paper, Stamp } from "../looseleaf";
import { EmptyState } from "../ui/EmptyState";
import { CardListSkeleton, ContentFadeIn } from "../ui/Skeleton";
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
  const l9 = t.loop9;
  const [teachers, setTeachers] = useState<HomeSchoolContactTeacher[]>([]);
  const [selectedTeacherId, setSelectedTeacherId] = useState<string | null>(null);
  const [mobileThreadOpen, setMobileThreadOpen] = useState(false);
  const [loadingThreads, setLoadingThreads] = useState(false);
  const [threadsLoaded, setThreadsLoaded] = useState(false);
  const [fallbackNotice, setFallbackNotice] = useState(false);

  const teachersRef = useRef<HomeSchoolContactTeacher[]>([]);
  teachersRef.current = teachers;
  const onUnreadChangeRef = useRef(onUnreadChange);
  onUnreadChangeRef.current = onUnreadChange;
  const onChildUnreadChangeRef = useRef(onChildUnreadChange);
  onChildUnreadChangeRef.current = onChildUnreadChange;
  const onRefreshUnreadRef = useRef(onRefreshUnread);
  onRefreshUnreadRef.current = onRefreshUnread;
  const threadsSeqRef = useRef(0);
  const setMessagingErrorRef = useRef<(value: string | null) => void>(() => {});

  const loadThreads = useCallback(
    async (targetStudentId: string, options?: { signal?: AbortSignal; silent?: boolean }) => {
      const seq = ++threadsSeqRef.current;
      const silent = Boolean(options?.silent);
      if (!silent) {
        setLoadingThreads(true);
        setMessagingErrorRef.current(null);
      }
      try {
        const dedupKey = `parent-threads:${targetStudentId}`;
        const res = silent
          ? await runInFlightDedup(dedupKey, () =>
              fetchParentThreads(targetStudentId, options?.signal),
            )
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
          setMessagingErrorRef.current(getLocalizedErrorMessage(err, t));
        }
      } finally {
        if (!options?.signal?.aborted && seq === threadsSeqRef.current) {
          setThreadsLoaded(true);
          if (!silent) {
            setLoadingThreads(false);
          }
        }
      }
    },
    [t],
  );

  const activeTeacher = teachers.find((item) => item.teacherId === selectedTeacherId) ?? null;
  const threadKey = studentId && selectedTeacherId ? `${studentId}::${selectedTeacherId}` : null;

  const messaging = useHomeSchoolMessaging({
    threadKey,
    dedupKeyPrefix: "parent-messages",
    currentUserId,
    aiSettings,
    canRefresh: Boolean(studentId),
    fetchMessages: (signal) => fetchParentThreadMessages(studentId!, selectedTeacherId!, signal),
    sendMessage: (payload) =>
      sendParentThreadMessageApi(studentId!, selectedTeacherId!, {
        ...payload,
        classId: activeTeacher?.classId,
      }),
    refreshContacts: () =>
      studentId ? loadThreads(studentId, { silent: true }) : Promise.resolve(),
    onMarkedRead: () => {
      if (!studentId || !selectedTeacherId) return;
      const nextTeachers = teachersRef.current.map((item) =>
        item.teacherId === selectedTeacherId ? { ...item, unreadCount: 0 } : item,
      );
      setTeachers(nextTeachers);
      const nextUnread = nextTeachers.reduce((acc, item) => acc + (item.unreadCount || 0), 0);
      if (onChildUnreadChangeRef.current) {
        onChildUnreadChangeRef.current(studentId, nextUnread);
      } else if (onRefreshUnreadRef.current) {
        onRefreshUnreadRef.current();
      } else {
        onUnreadChangeRef.current?.(nextUnread);
      }
    },
    onMessageSent: (message, preview) => {
      if (!selectedTeacherId) return;
      setTeachers((prev) =>
        prev.map((item) =>
          item.teacherId === selectedTeacherId
            ? {
                ...item,
                lastMessageAt: message.createdAt,
                lastMessagePreview: preview,
              }
            : item,
        ),
      );
    },
  });

  const {
    loadMessages,
    resetThreadState,
    setSubject,
    setBody,
    setError,
    refreshing,
    handleManualRefresh,
  } = messaging;
  setMessagingErrorRef.current = setError;

  // Initial load on student change — strictly isolate all child-scoped state
  useEffect(() => {
    setSelectedTeacherId(null);
    setMobileThreadOpen(false);
    setTeachers([]);
    setThreadsLoaded(false);
    setFallbackNotice(false);
    resetThreadState();
    if (!studentId) return;
    const controller = new AbortController();
    void loadThreads(studentId, { signal: controller.signal });
    return () => controller.abort();
  }, [studentId, loadThreads, resetThreadState]);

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
  }, [draft, teachers, onConsumeDraft, setSubject, setBody]);

  // 15s background polling + debounced focus/visibilitychange sync
  const syncSilent = useCallback(() => {
    if (!studentId) return;
    void loadThreads(studentId, { silent: true });
    if (selectedTeacherId) {
      void loadMessages({ silent: true });
    }
  }, [studentId, selectedTeacherId, loadThreads, loadMessages]);

  useVisibilityPolling(syncSilent, 15_000, Boolean(studentId));

  useAgentWorkspaceRefresh(
    ["messages"],
    () => {
      syncSilent();
    },
    Boolean(studentId),
  );

  const parentMsgDraftConsumer = useWorkspaceDraftConsumer({
    sourceId: "parent-messaging",
    contextLayer: null,
    targetTab: "communication",
    formKeys: ["home_school_message"],
    isReady: Boolean(studentId) && threadsLoaded && !loadingThreads,
    captureSnapshot: () => ({
      selectedTeacherId,
      subject: messaging.subject,
      body: messaging.body,
    }),
    restoreSnapshot: (snap) => {
      setSelectedTeacherId(snap.selectedTeacherId);
      setSubject(snap.subject);
      setBody(snap.body);
    },
    onApplyDraft: (values) => {
      const targetTeacherId =
        typeof values.teacherId === "string" ? values.teacherId.trim() : "";
      if (targetTeacherId && teachersRef.current.some((tItem) => tItem.teacherId === targetTeacherId)) {
        setSelectedTeacherId(targetTeacherId);
        setMobileThreadOpen(true);
      } else if (teachersRef.current[0]) {
        setMobileThreadOpen(true);
      }
      applyHomeSchoolDraftFields(values, setSubject, setBody);
      return true;
    },
  });

  if (!studentId) {
    return <ParentUnlinkedGuard onChildLinked={onChildLinked} />;
  }

  const getTeacherSubjects = (teacher: HomeSchoolContactTeacher): string[] =>
    locale === "en" && teacher.subjectsEn && teacher.subjectsEn.length > 0
      ? teacher.subjectsEn
      : teacher.subjects;

  return (
    <div className="space-y-4">
      <AiPrefillBanner
        appliedDraft={parentMsgDraftConsumer.appliedDraft}
        canUndo={parentMsgDraftConsumer.canUndo}
        onUndo={parentMsgDraftConsumer.undoDraft}
        onDismiss={parentMsgDraftConsumer.dismissBanner}
      />
      <div className="grid gap-6 lg:grid-cols-12">
      {/* Left: Eligible Teachers List */}
      <Paper
        as="aside"
        variant="plain"
        elevation="card"
        className={`min-w-0 p-4 lg:col-span-4 ${
          mobileThreadOpen ? "hidden lg:block" : "block"
        }`}
      >
        <div className="mb-3 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <MessageSquareHeart className="h-5 w-5 text-[var(--role-primary)]" />
            <h2 className="text-sm font-bold text-[var(--ink-primary)]">
              {t.parent.chatTeachersTitle}
            </h2>
          </div>
          <button
            type="button"
            onClick={() => void handleManualRefresh()}
            disabled={refreshing}
            className="inline-flex items-center gap-1 rounded-lg border border-[var(--surface-border)] bg-[var(--parent-card-sub)] px-2 py-1 text-xs font-medium text-[var(--parent-soft-pill-ink)] transition hover:bg-[var(--surface-hover)] disabled:opacity-60"
            title={t.parent.chatAutoSyncHint}
          >
            <RefreshCw className={`h-3 w-3 ${refreshing ? "animate-spin" : ""}`} />
            <span>{refreshing ? t.parent.chatRefreshingBtn : t.parent.chatRefreshBtn}</span>
          </button>
        </div>
        <DividerRule className="mb-3" />

        {loadingThreads ? (
          <CardListSkeleton count={3} />
        ) : teachers.length === 0 ? (
          <EmptyState illustration="messages" title={t.parent.chatNoTeachers} compact />
        ) : (
          <ContentFadeIn className="space-y-2">
            {teachers.map((teacher) => (
              <button
                key={teacher.teacherId}
                type="button"
                onClick={() => {
                  setSelectedTeacherId(teacher.teacherId);
                  setMobileThreadOpen(true);
                  setFallbackNotice(false);
                }}
                className={`w-full rounded-xl border p-3 text-left transition ${
                  teacher.teacherId === selectedTeacherId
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
                      <p className="truncate text-xs text-[var(--ink-secondary)]">
                        {pick(teacher.className, teacher.classNameEn)}
                      </p>
                    </div>
                  </div>
                  {teacher.unreadCount > 0 && (
                    <Stamp tone="amber" className="shrink-0 tabular-nums">
                      {teacher.unreadCount} {t.parent.chatUnreadBadge}
                    </Stamp>
                  )}
                </div>
                {getTeacherSubjects(teacher).length > 0 && (
                  <p className="mt-1.5 truncate text-xs font-medium text-[var(--parent-soft-pill-ink)]">
                    {getTeacherSubjects(teacher).join(" · ")}
                  </p>
                )}
                {teacher.lastMessagePreview && (
                  <p className="mt-1 line-clamp-1 text-xs text-[var(--ink-secondary)]">
                    {teacher.lastMessagePreview}
                  </p>
                )}
              </button>
            ))}
          </ContentFadeIn>
        )}
      </Paper>

      {/* Right: Conversation Thread */}
      <Paper
        as="section"
        variant="ruled"
        elevation="card"
        className={`flex min-h-[480px] max-h-[680px] min-w-0 flex-col lg:col-span-8 ${
          mobileThreadOpen ? "flex" : "hidden lg:flex"
        }`}
      >
        {!activeTeacher ? (
          <div className="flex flex-1 items-center justify-center p-6">
            <EmptyState illustration="messages" title={t.parent.chatSelectTeacher} />
          </div>
        ) : (
          <>
            {fallbackNotice && (
              <div className="border-b border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] px-4 py-2 text-xs font-medium text-[var(--tone-warning-ink)]">
                {t.parent.chatFallbackTeacherNotice}
              </div>
            )}
            {/* Thread Header */}
            <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3.5 sm:px-5">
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
                <span className="hidden text-xs text-[var(--ink-muted)] sm:inline">
                  {activeTeacher.email}
                </span>
                <button
                  type="button"
                  onClick={() => void handleManualRefresh()}
                  disabled={refreshing}
                  className="inline-flex items-center gap-1 rounded-lg border border-[var(--surface-border)] bg-[var(--parent-card-sub)] px-2.5 py-1 text-xs font-semibold text-[var(--parent-soft-pill-ink)] transition hover:bg-[var(--surface-hover)] disabled:opacity-60"
                >
                  <RefreshCw className={`h-3 w-3 ${refreshing ? "animate-spin" : ""}`} />
                  <span>{refreshing ? t.parent.chatRefreshingBtn : t.parent.chatRefreshBtn}</span>
                </button>
              </div>
            </div>
            <DividerRule className="mx-4 sm:mx-5" />

            <HomeSchoolThreadView
              variant="parent"
              currentUserId={currentUserId}
              messaging={messaging}
              emptyThreadText={t.parent.chatEmptyThread}
              subjectPlaceholder={t.parent.chatSubjectOptional}
              bodyPlaceholder={t.parent.chatReplyPlaceholder}
              sendLabel={t.parent.sendMessage}
              sendingLabel={t.common.saving}
              quickTemplates={{
                label: `${l9.msgQuickTemplatesLabel}:`,
                items: [
                  {
                    id: "classroom",
                    testId: "parent-quick-template-classroom",
                    label: l9.msgTemplateClassroomLabel,
                    onSelect: () => setBody(l9.msgTemplateClassroomText),
                  },
                  {
                    id: "home-mood",
                    testId: "parent-quick-template-home-mood",
                    label: l9.msgTemplateHomeMoodLabel,
                    onSelect: () => setBody(l9.msgTemplateHomeMoodText),
                  },
                  {
                    id: "thanks",
                    testId: "parent-quick-template-thanks",
                    label: l9.msgTemplateThanksLabel,
                    onSelect: () => setBody(l9.msgTemplateThanksText),
                  },
                ],
              }}
            />
          </>
        )}
      </Paper>
      </div>
    </div>
  );
}
