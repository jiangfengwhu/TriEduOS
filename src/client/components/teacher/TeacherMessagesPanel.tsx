import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  Eye,
  Loader2,
  MessageSquareHeart,
  RefreshCw,
  RotateCcw,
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
import {
  useAgentWorkspaceRefresh,
  useWorkspaceDraftConsumer,
} from "../../agent/useWorkspaceDraftConsumer";
import { AiPrefillBanner } from "../agent/AiPrefillBanner";
import { InlineContextualAgentBar } from "../agent/InlineContextualAgentBar";
import { InlineAIPolishTextarea } from "../common/InlineAIPolishTextarea";
import { DividerRule, Paper, Stamp } from "../looseleaf";
import {
  applyHomeSchoolDraftFields,
  useHomeSchoolMessaging,
} from "../../hooks/useHomeSchoolMessaging";
import { useI18n } from "../../i18n/context";
import {
  fetchTeacherMessageThreads,
  fetchTeacherThreadMessages,
  sendTeacherThreadMessageApi,
} from "../../lib/api";
import {
  type BatchRecipientResultState,
  type BatchSummaryState,
  createBatchIdempotencyKey,
  executeBatchRetryFailedFlow,
  extractFailedBatchRecipients,
  getBatchRecipientKey,
  MAX_BATCH_MESSAGE_RECIPIENTS,
  mergeBatchResultsWithResponse,
  resolveBatchPreviewContact,
  sendTeacherBatchMessagesApi,
} from "../../lib/batch-messaging-api";
import { getLocalizedErrorMessage } from "../../lib/errors";
import { runInFlightDedup } from "../../lib/polling";
import {
  BATCH_MESSAGE_VARIABLES,
  type BatchMessageVariableToken,
  buildBatchTeacherReplyTemplate,
  buildTeacherReplyTemplate,
  filterTeacherContacts,
  renderBatchMessageTemplate,
  TEACHER_REPLY_TEMPLATES,
  type TeacherReplyTemplateId,
} from "../../lib/ui-semantics";
import { useVisibilityPolling } from "../../lib/useVisibilityPolling";
import { HomeSchoolThreadView } from "../messaging/HomeSchoolThreadView";
import { Dialog } from "../ui/Dialog";
import { EmptyState } from "../ui/EmptyState";
import { CardListSkeleton, ContentFadeIn } from "../ui/Skeleton";
import { useSelectedClassId } from "./useSelectedClassId";

export function resolveMessagesClassFilter({
  classes,
  controlledClassId,
  allClassesOverride,
}: {
  classes: ReadonlyArray<Pick<SchoolClassSummary, "id">>;
  controlledClassId?: string;
  allClassesOverride: boolean;
}): string | undefined {
  if (allClassesOverride) {
    return "";
  }
  if (controlledClassId === undefined) {
    return undefined;
  }
  if (!controlledClassId) {
    return "";
  }
  return classes.some((c) => c.id === controlledClassId) ? controlledClassId : "";
}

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
  const [allClassesOverride, setAllClassesOverride] = useState(false);
  const [mobileDetailVisible, setMobileDetailVisible] = useState(false);
  const prevControlledClassIdRef = useRef<string | undefined>(controlledClassId);

  useEffect(() => {
    if (prevControlledClassIdRef.current !== controlledClassId) {
      prevControlledClassIdRef.current = controlledClassId;
      if (controlledClassId && classes.some((c) => c.id === controlledClassId)) {
        setAllClassesOverride(false);
      }
    }
  }, [controlledClassId, classes]);

  const effectiveControlledClassId = resolveMessagesClassFilter({
    classes,
    controlledClassId,
    allClassesOverride,
  });

  const handleSelectClassId = useCallback(
    (next: string) => {
      if (!next) {
        setAllClassesOverride(true);
        return;
      }
      setAllClassesOverride(false);
      onSelectClassId?.(next);
    },
    [onSelectClassId],
  );

  const [selectedClassId, setSelectedClassId] = useSelectedClassId({
    classes,
    controlledClassId: effectiveControlledClassId,
    onSelectClassId: handleSelectClassId,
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
  const [batchIdempotencyKey, setBatchIdempotencyKey] = useState(() => createBatchIdempotencyKey());
  const [batchPreviewKey, setBatchPreviewKey] = useState<string | null>(null);
  const [batchRequestError, setBatchRequestError] = useState<string | null>(null);
  const [batchSummary, setBatchSummary] = useState<BatchSummaryState | null>(null);
  const [batchResults, setBatchResults] = useState<Record<string, BatchRecipientResultState>>({});
  const batchBodyTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const batchModalTitleId = useId();
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [loadingContacts, setLoadingContacts] = useState(false);
  const [contactsLoaded, setContactsLoaded] = useState(false);

  const contactsRef = useRef<HomeSchoolContactParent[]>([]);
  contactsRef.current = contacts;
  const contactsSeqRef = useRef(0);
  const setMessagingErrorRef = useRef<(value: string | null) => void>(() => {});

  const contactKey = (c: HomeSchoolContactParent) => getBatchRecipientKey(c.studentId, c.parentId);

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
  // Context bridge registered via msgDraftConsumer below once messaging state is initialized.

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
        if (seq === contactsSeqRef.current) {
          setContactsLoaded(true);
          if (!silent) {
            setLoadingContacts(false);
          }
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

  const msgDraftConsumer = useWorkspaceDraftConsumer({
    sourceId: "teacher-messages",
    contextLayer: messagesAgentContext,
    targetTab: "messages",
    formKeys: ["home_school_message"],
    isReady: contactsLoaded && !loadingContacts,
    captureSnapshot: () => ({
      subject: messaging.subject,
      body: messaging.body,
      selectedKey,
    }),
    restoreSnapshot: (snap) => {
      setSubject(snap.subject);
      setBody(snap.body);
      if (snap.selectedKey) setSelectedKey(snap.selectedKey);
    },
    onApplyDraft: (values) => {
      const targetStudentId =
        typeof values.studentId === "string" ? values.studentId.trim() : "";
      const targetParentId =
        typeof values.parentId === "string" ? values.parentId.trim() : "";
      if (targetStudentId || targetParentId) {
        const matched = contactsRef.current.find(
          (c) =>
            (!targetStudentId || c.studentId === targetStudentId) &&
            (!targetParentId || c.parentId === targetParentId),
        );
        if (matched) {
          setSelectedKey(contactKey(matched));
        }
      }
      applyHomeSchoolDraftFields(values, setSubject, setBody);
      return true;
    },
  });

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

  const batchSelectedContacts = useMemo(
    () => contacts.filter((c) => batchSelectedKeys.includes(getBatchRecipientKey(c.studentId, c.parentId))),
    [contacts, batchSelectedKeys],
  );

  const batchPreviewContact = useMemo(
    () => resolveBatchPreviewContact(batchSelectedContacts, batchPreviewKey),
    [batchSelectedContacts, batchPreviewKey],
  );

  const batchPreviewRendered = useMemo(() => {
    if (!batchPreviewContact) return { subject: "", body: "" };
    const ctx = {
      parentName: pick(batchPreviewContact.parentName, batchPreviewContact.parentNameEn),
      studentName: pick(batchPreviewContact.studentName, batchPreviewContact.studentNameEn),
      className: pick(batchPreviewContact.className, batchPreviewContact.classNameEn),
    };
    return {
      subject: renderBatchMessageTemplate(batchSubject, locale, ctx),
      body: renderBatchMessageTemplate(batchBody, locale, ctx),
    };
  }, [batchPreviewContact, batchSubject, batchBody, locale, pick]);

  const batchFailedContacts = useMemo(
    () => extractFailedBatchRecipients(contacts, batchResults),
    [contacts, batchResults],
  );

  function resetBatchDraftIdempotency() {
    setBatchConfirmStep(false);
    setBatchRequestError(null);
    setBatchIdempotencyKey(createBatchIdempotencyKey());
  }

  function handleInsertBatchVariable(token: BatchMessageVariableToken) {
    const textarea = batchBodyTextareaRef.current;
    if (textarea && typeof textarea.selectionStart === "number") {
      const start = textarea.selectionStart;
      const end = textarea.selectionEnd ?? start;
      const next = `${batchBody.slice(0, start)}${token}${batchBody.slice(end)}`;
      setBatchBody(next);
      resetBatchDraftIdempotency();
      requestAnimationFrame(() => {
        textarea.focus();
        const cursor = start + token.length;
        textarea.setSelectionRange(cursor, cursor);
      });
      return;
    }
    setBatchBody((prev) => `${prev}${token}`);
    resetBatchDraftIdempotency();
  }

  function openBatchNotifyModal() {
    const initialKeys = filteredContacts.map((c) => contactKey(c));
    setBatchSelectedKeys(initialKeys);
    setBatchPreviewKey(initialKeys[0] ?? null);
    setBatchSubject("");
    setBatchBody("");
    setBatchConfirmStep(false);
    setBatchRequestError(null);
    setBatchSummary(null);
    setBatchResults({});
    setBatchIdempotencyKey(createBatchIdempotencyKey());
    setBatchModalOpen(true);
  }

  async function handleExecuteBatchSend() {
    const targets = batchSelectedContacts;
    if (targets.length === 0 || !batchBody.trim()) return;
    if (targets.length > MAX_BATCH_MESSAGE_RECIPIENTS) {
      setBatchRequestError(
        locale === "en"
          ? `A single batch cannot exceed ${MAX_BATCH_MESSAGE_RECIPIENTS} recipients.`
          : `单次批量发送最多支持 ${MAX_BATCH_MESSAGE_RECIPIENTS} 位收件人，请分批发送。`,
      );
      return;
    }

    setBatchSending(true);
    setBatchRequestError(null);
    const initialStatus: Record<string, BatchRecipientResultState> = {};
    for (const c of targets) {
      initialStatus[contactKey(c)] = { status: "pending" };
    }
    setBatchResults(initialStatus);

    try {
      const res = await sendTeacherBatchMessagesApi({
        idempotencyKey: batchIdempotencyKey,
        recipients: targets.map((c) => ({
          studentId: c.studentId,
          parentId: c.parentId,
          classId: c.classId,
        })),
        subjectTemplate: batchSubject.trim(),
        bodyTemplate: batchBody.trim(),
        locale,
      });
      const merged = mergeBatchResultsWithResponse({}, res);
      setBatchResults(merged.nextResults);
      setBatchSummary(merged.summary);
      setBatchConfirmStep(false);
      await loadContacts(selectedClassId, { silent: true });
      if (activeStudentId && activeParentId) {
        await loadMessages({ silent: true });
      }
    } catch (err) {
      // Keep the same batchIdempotencyKey on network/timeout failure so retrying is safe and idempotent.
      setBatchRequestError(getLocalizedErrorMessage(err, t));
      setBatchResults({});
    } finally {
      setBatchSending(false);
    }
  }

  async function handleRetryFailedBatchSend() {
    if (batchFailedContacts.length === 0 || !batchBody.trim()) return;
    setBatchSending(true);
    setBatchRequestError(null);
    setBatchResults((prev) => {
      const next = { ...prev };
      for (const c of batchFailedContacts) {
        next[contactKey(c)] = { status: "pending" };
      }
      return next;
    });

    try {
      const retryOut = await executeBatchRetryFailedFlow({
        contacts,
        prevResults: batchResults,
        subjectTemplate: batchSubject,
        bodyTemplate: batchBody,
        locale,
      });
      if (retryOut) {
        setBatchIdempotencyKey(retryOut.idempotencyKey);
        setBatchResults(retryOut.nextResults);
        setBatchSummary(retryOut.summary);
      }
      await loadContacts(selectedClassId, { silent: true });
      if (activeStudentId && activeParentId) {
        await loadMessages({ silent: true });
      }
    } catch (err) {
      setBatchRequestError(getLocalizedErrorMessage(err, t));
      setBatchResults((prev) => {
        const next = { ...prev };
        for (const c of batchFailedContacts) {
          const k = contactKey(c);
          if (next[k]?.status === "pending") {
            next[k] = { status: "failed", error: getLocalizedErrorMessage(err, t) };
          }
        }
        return next;
      });
    } finally {
      setBatchSending(false);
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

  useAgentWorkspaceRefresh(["messages"], () => {
    syncSilent();
  });

  const relationshipLabel = (rel: "mother" | "father" | "guardian") => {
    if (rel === "mother") return t.parent.relMother;
    if (rel === "father") return t.parent.relFather;
    return t.parent.relGuardian;
  };

  return (
    <div className="space-y-3">
      <Paper variant="plain" elevation="card" className="flex flex-wrap items-center justify-between gap-2.5 px-4 py-2.5">
        <div className="flex items-center gap-2">
          <MessageSquareHeart className="h-4 w-4 text-[var(--role-soft-ink)]" />
          <h2 className="text-sm font-semibold text-[var(--ink-primary)]">{t.teacher.messagesTitle}</h2>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label={t.teacher.messagesFilterClass}
            value={selectedClassId}
            onChange={(e) => setSelectedClassId(e.target.value)}
            className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-input)] px-3 py-1.5 text-xs font-medium text-[var(--ink-primary)]"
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
            className="inline-flex items-center gap-1 rounded-xl border border-[var(--role-border)] bg-[var(--role-soft)] px-3 py-1.5 text-xs font-semibold text-[var(--role-soft-ink)] transition hover:opacity-90 disabled:opacity-50"
          >
            <Users className="h-3.5 w-3.5" />
            <span>{locale === "en" ? "Batch Notify" : "批量发送通知"}</span>
          </button>
          <button
            type="button"
            data-testid="teacher-messages-refresh-button"
            onClick={() => void handleManualRefresh()}
            disabled={refreshing}
            className="inline-flex items-center gap-1 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] px-2.5 py-1.5 text-xs font-medium text-[var(--ink-secondary)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] disabled:opacity-60"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`} />
            <span className="hidden sm:inline">
              {refreshing ? t.teacher.messagesRefreshingBtn : t.teacher.messagesRefreshBtn}
            </span>
          </button>
        </div>
      </Paper>

      <AiPrefillBanner
        appliedDraft={msgDraftConsumer.appliedDraft}
        canUndo={msgDraftConsumer.canUndo}
        onUndo={msgDraftConsumer.undoDraft}
        onDismiss={msgDraftConsumer.dismissBanner}
      />

      <InlineContextualAgentBar
        slotId="teacher-messages-ai"
        role="teacher"
        compact
        title={
          locale === "en"
            ? "Home-School Communication AI"
            : "家校沟通 · 原位 AI 起草与润色"
        }
        subtitle={
          activeContact
            ? locale === "en"
              ? `Drafting for ${pick(activeContact.studentName, activeContact.studentNameEn)}'s parent — apply directly to composer`
              : `当前对象：${pick(activeContact.studentName, activeContact.studentNameEn)}家长，结果可一键填入消息输入框`
            : locale === "en"
              ? "Draft notices, polish replies, or generate concise learning briefs in place"
              : "就地起草家校通知、润色回复话术或生成学情简报"
        }
        actions={[
          {
            id: "draft-notice",
            label: locale === "en" ? "AI Draft Notice" : "AI 起草家校通知",
            prompt: activeContact
              ? locale === "en"
                ? `Draft a warm, constructive message to ${pick(activeContact.studentName, activeContact.studentNameEn)}'s parent sharing recent progress and gentle home support tips.`
                : `请帮我给${pick(activeContact.studentName, activeContact.studentNameEn)}家长起草一条温和、真诚的家校沟通消息，说明近期学习状态与家庭配合建议。`
              : locale === "en"
                ? "Draft a warm, clear home-school class notice regarding recent learning progress and upcoming reminders."
                : "请帮我起草一条温和清晰的家校通知，说明近期班级学习进展与配合事项。",
          },
          {
            id: "polish-reply",
            label: locale === "en" ? "Polish Reply" : "润色当前回复",
            prompt: messaging.body.trim()
              ? locale === "en"
                ? `Please polish this teacher message to be warmer, clearer, and more supportive while preserving the original meaning:\n\n${messaging.body.trim()}`
                : `请将下面这条家校回复润色得更温和、清晰、有鼓励感，保留原意：\n\n${messaging.body.trim()}`
              : locale === "en"
                ? "Provide 2 concise, warm teacher reply templates for acknowledging parent feedback."
                : "请提供 2 条简洁温和的教师回复话术，用于回应家长反馈并表达家校协同支持。",
          },
          {
            id: "student-brief",
            label: locale === "en" ? "Learning Brief" : "生成学情简报",
            prompt: activeContact
              ? locale === "en"
                ? `Generate a brief, parent-friendly learning summary for ${pick(activeContact.studentName, activeContact.studentNameEn)} highlighting strengths and 1 actionable home tip.`
                : `请为${pick(activeContact.studentName, activeContact.studentNameEn)}生成一份家长易懂的学情简报，突出亮点并给出 1 条具体可落地的家庭支持建议。`
              : locale === "en"
                ? "Generate a concise class learning brief suitable for home-school messaging."
                : "请生成一份适合家校沟通发送的班级近期学情简报。",
          },
        ]}
        onApplyResult={(text) => {
          setBody(text);
        }}
        applyLabel={locale === "en" ? "Insert into Reply" : "一键填入回复框"}
        testId="teacher-messages-inline-ai"
      />

      <div className="grid gap-5 lg:grid-cols-12">
        {/* Left: Bound Parents of Enrolled Students */}
        <Paper
          variant="plain"
          elevation="card"
          data-testid="teacher-messages-roster-pane"
          className={`k12-card-surface min-w-0 rounded-2xl p-4 lg:col-span-4 ll-paper ${
            mobileDetailVisible ? "hidden lg:block" : "block"
          }`}
        >
          <div className="mb-3 space-y-2">
            <div className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-[var(--ink-muted)]" />
              <input
                type="text"
                value={contactSearch}
                onChange={(e) => setContactSearch(e.target.value)}
                placeholder={t.teacher.messagesSearchPlaceholder}
                className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-input)] py-1.5 pr-3 pl-8 text-xs text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:border-[var(--surface-border-focus)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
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
                    className={`rounded-full px-1.5 py-0.5 text-xs font-bold tabular-nums ${
                      unreadOnly
                        ? "bg-black/20 text-white"
                        : "bg-[var(--badge-unread-bg)] text-[var(--badge-unread-ink)]"
                    }`}
                  >
                    {unreadThreadCount}
                  </span>
                )}
              </button>
              <span className="text-xs text-[var(--ink-muted)] tabular-nums">
                {locale === "en"
                  ? `${filteredContacts.length} thread(s)`
                  : `共 ${filteredContacts.length} 个会话`}
              </span>
            </div>
          </div>
          <DividerRule className="mb-3" />
          {loadingContacts ? (
            <CardListSkeleton count={4} />
          ) : filteredContacts.length === 0 ? (
            <EmptyState
              illustration="messages"
              title={t.teacher.messagesNoContacts}
              compact
            />
          ) : (
            <ContentFadeIn className="space-y-2">
              {filteredContacts.map((contact) => {
                const key = contactKey(contact);
                const active = key === selectedKey;
                return (
                  <button
                    key={key}
                    type="button"
                    onClick={() => {
                      setSelectedKey(key);
                      setMobileDetailVisible(true);
                    }}
                    className={`w-full rounded-xl border p-3 text-left transition ${
                      active
                        ? "border-[var(--role-primary)] bg-[var(--role-soft)]/80 ring-1 ring-[var(--role-border)]"
                        : "border-[var(--surface-border-subtle)] bg-[var(--surface-muted)]/60 hover:bg-[var(--surface-hover)]"
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2">
                        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--role-soft)] text-[var(--role-soft-ink)]">
                          <UserRound className="h-4 w-4" />
                        </div>
                        <div className="min-w-0">
                          <p className="truncate text-sm font-semibold text-[var(--ink-primary)]">
                            {pick(contact.parentName, contact.parentNameEn)}
                          </p>
                          <p className="truncate text-xs text-[var(--ink-secondary)]">
                            {t.teacher.messagesStudentLabel}:{" "}
                            {pick(contact.studentName, contact.studentNameEn)} (
                            {relationshipLabel(contact.relationship)})
                          </p>
                        </div>
                      </div>
                      {contact.unreadCount > 0 && (
                        <Stamp tone="red" className="shrink-0 tabular-nums">
                          {contact.unreadCount} {t.teacher.messagesUnreadBadge}
                        </Stamp>
                      )}
                    </div>
                    <p className="mt-1 truncate text-xs text-[var(--role-soft-ink)]">
                      {pick(contact.className, contact.classNameEn)}
                    </p>
                    {contact.lastMessagePreview && (
                      <p className="mt-1 line-clamp-1 text-xs text-[var(--ink-secondary)]">
                        {contact.lastMessagePreview}
                      </p>
                    )}
                  </button>
                );
              })}
            </ContentFadeIn>
          )}
        </Paper>

        {/* Right: Conversation Thread */}
        <Paper
          variant="ruled"
          elevation="card"
          data-testid="teacher-messages-thread-pane"
          className={`k12-card-surface flex min-h-[480px] max-h-[680px] min-w-0 flex-col rounded-2xl lg:col-span-8 ll-paper ${
            mobileDetailVisible ? "flex" : "hidden lg:flex"
          }`}
        >
          {!activeContact ? (
            <div className="flex flex-1 items-center justify-center p-8 text-center text-sm text-[var(--ink-secondary)]">
              {t.teacher.messagesSelectPrompt}
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--ll-border)] bg-[var(--ll-paper-pad)]/50 px-4 py-3.5 sm:px-5">
                <div className="flex min-w-0 items-center gap-2.5">
                  <button
                    type="button"
                    data-testid="teacher-messages-back-btn"
                    onClick={() => setMobileDetailVisible(false)}
                    className="inline-flex items-center gap-1 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-muted)] px-2 py-1 text-xs font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] lg:hidden"
                  >
                    <ArrowLeft className="h-3.5 w-3.5" />
                    <span>{t.common.backToList}</span>
                  </button>
                  <div className="min-w-0">
                    <h3 className="truncate font-serif text-sm font-bold text-[var(--ink-primary)]">
                      {pick(activeContact.parentName, activeContact.parentNameEn)}
                    </h3>
                    <p className="truncate text-xs text-[var(--ink-secondary)]">
                      {t.teacher.messagesStudentLabel}:{" "}
                      {pick(activeContact.studentName, activeContact.studentNameEn)} ·{" "}
                      {pick(activeContact.className, activeContact.classNameEn)}
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <Stamp tone="ink" className="hidden sm:inline-flex">
                    {activeContact.parentEmail}
                  </Stamp>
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
        </Paper>
      </div>

      {/* Batch Notification Dialog (Idempotent Server Batch Endpoint + Personalized Preview + Retry Failed) */}
      <Dialog
        open={batchModalOpen}
        onClose={() => {
          if (!batchSending) setBatchModalOpen(false);
        }}
        labelledBy={batchModalTitleId}
        maxWidthClassName="max-w-2xl"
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

        <div className="max-h-[78vh] space-y-4 overflow-y-auto px-5 py-4">
          {/* Recipient Selection */}
          <div>
            <div className="mb-1.5 flex items-center justify-between text-xs">
              <span className="font-semibold text-[var(--ink-secondary)]">
                {locale === "en"
                  ? `Recipients (${batchSelectedKeys.length}/${filteredContacts.length}, max ${MAX_BATCH_MESSAGE_RECIPIENTS})`
                  : `接收家长（已选 ${batchSelectedKeys.length}/${filteredContacts.length} 人，单次上限 ${MAX_BATCH_MESSAGE_RECIPIENTS} 人）`}
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={batchSending}
                  onClick={() => {
                    const allKeys = filteredContacts.map((c) => contactKey(c));
                    setBatchSelectedKeys(allKeys);
                    setBatchPreviewKey((prev) => prev ?? allKeys[0] ?? null);
                    resetBatchDraftIdempotency();
                  }}
                  className="text-xs font-medium text-[var(--role-primary)] hover:underline"
                >
                  {locale === "en" ? "Select all" : "全选"}
                </button>
                <button
                  type="button"
                  disabled={batchSending}
                  onClick={() => {
                    setBatchSelectedKeys([]);
                    setBatchPreviewKey(null);
                    resetBatchDraftIdempotency();
                  }}
                  className="text-xs font-medium text-[var(--ink-muted)] hover:underline"
                >
                  {locale === "en" ? "Clear" : "清空"}
                </button>
              </div>
            </div>
            <div className="max-h-40 space-y-1 overflow-y-auto rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] p-2">
              {filteredContacts.map((c) => {
                const k = contactKey(c);
                const checked = batchSelectedKeys.includes(k);
                const res = batchResults[k];
                return (
                  <div
                    key={k}
                    className="rounded-lg bg-[var(--surface-card)] px-2.5 py-1.5 text-xs"
                  >
                    <label className="flex cursor-pointer items-center justify-between gap-2">
                      <span className="flex min-w-0 items-center gap-2">
                        <input
                          type="checkbox"
                          disabled={batchSending}
                          checked={checked}
                          onChange={(e) => {
                            resetBatchDraftIdempotency();
                            setBatchSelectedKeys((prev) =>
                              e.target.checked ? [...prev, k] : prev.filter((item) => item !== k),
                            );
                          }}
                          className="h-3.5 w-3.5 rounded accent-[var(--role-primary)]"
                        />
                        <span className="truncate font-medium text-[var(--ink-primary)]">
                          {pick(c.parentName, c.parentNameEn)}
                        </span>
                        <span className="truncate text-xs text-[var(--ink-muted)]">
                          ({pick(c.studentName, c.studentNameEn)} · {pick(c.className, c.classNameEn)})
                        </span>
                      </span>
                      {res && (
                        <span
                          className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-semibold ${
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
                    {res?.status === "failed" && res.error && (
                      <p
                        data-testid={`batch-item-error-${k}`}
                        className="mt-1 pl-5 text-xs text-[var(--tone-danger-ink)]"
                      >
                        {locale === "en" ? "Reason: " : "失败原因："}
                        {res.error}
                      </p>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {/* Quick Templates & Variable Insertion Tags */}
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-xs font-medium text-[var(--ink-muted)]">
                {locale === "en" ? "Quick Template:" : "快捷模板:"}
              </span>
              {TEACHER_REPLY_TEMPLATES.map((tpl) => (
                <button
                  key={tpl.id}
                  type="button"
                  data-testid={`batch-template-${tpl.id}`}
                  disabled={batchSending}
                  onClick={() => {
                    const built = buildBatchTeacherReplyTemplate(tpl.id, locale);
                    setBatchSubject(built.subject);
                    setBatchBody(built.body);
                    resetBatchDraftIdempotency();
                  }}
                  className="rounded-full border border-[var(--role-border)] bg-[var(--role-soft)] px-2.5 py-0.5 text-xs font-medium text-[var(--role-soft-ink)] transition hover:opacity-90"
                >
                  {locale === "en" ? tpl.labelEn : tpl.labelZh}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-xs font-medium text-[var(--ink-muted)]">
                {locale === "en" ? "Insert Variable:" : "插入个性化变量:"}
              </span>
              {BATCH_MESSAGE_VARIABLES.map((v) => (
                <button
                  key={v.token}
                  type="button"
                  data-testid={`batch-var-${v.token.replace(/[{}]/g, "")}`}
                  disabled={batchSending}
                  onClick={() => handleInsertBatchVariable(v.token)}
                  className="rounded-lg border border-[var(--surface-border)] bg-[var(--surface-muted)] px-2 py-0.5 font-mono text-xs text-[var(--ink-primary)] transition hover:bg-[var(--surface-hover)]"
                >
                  {v.token} · {locale === "en" ? v.labelEn : v.labelZh}
                </button>
              ))}
            </div>
          </div>

          <input
            type="text"
            disabled={batchSending}
            value={batchSubject}
            onChange={(e) => {
              setBatchSubject(e.target.value);
              resetBatchDraftIdempotency();
            }}
            placeholder={
              locale === "en"
                ? "Subject (supports {{studentName}}, {{parentName}}, {{className}})"
                : "主题（可选，支持 {{studentName}}、{{parentName}}、{{className}}）"
            }
            className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-input)] px-3 py-1.5 text-xs text-[var(--ink-primary)] focus:bg-[var(--surface-input-focus)] focus:border-[var(--surface-border-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
          />

          <InlineAIPolishTextarea
            textareaRef={batchBodyTextareaRef}
            rows={4}
            disabled={batchSending}
            value={batchBody}
            onValueChange={(nextValue) => {
              setBatchBody(nextValue);
              resetBatchDraftIdempotency();
            }}
            aiSettings={aiSettings}
            userId={currentUserId}
            role="teacher"
            polishScenario="batch_message"
            contextHint={
              locale === "en"
                ? "Batch Parent Message Template (preserve {{parentName}}, {{studentName}}, {{className}})"
                : "批量群发家长私信正文（必须保留 {{parentName}}、{{studentName}}、{{className}} 模板变量）"
            }
            testId="batch-message-body-polish"
            placeholder={
              locale === "en"
                ? "Message body (supports {{parentName}}, {{studentName}}, {{className}})"
                : "私信正文（支持插入 {{parentName}}、{{studentName}}、{{className}}，发送时自动按收件人渲染）"
            }
            className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-input)] px-3 py-2 text-xs text-[var(--ink-primary)] focus:bg-[var(--surface-input-focus)] focus:border-[var(--surface-border-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
          />

          {/* Live Per-Recipient Personalized Preview */}
          {batchPreviewContact && (batchSubject.trim() || batchBody.trim()) && (
            <div
              data-testid="batch-preview-box"
              className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] p-3 text-xs"
            >
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 font-semibold text-[var(--ink-secondary)]">
                  <Eye className="h-3.5 w-3.5 text-[var(--role-primary)]" />
                  <span>{locale === "en" ? "Personalized Preview" : "逐人实时预览"}</span>
                </span>
                <select
                  data-testid="batch-preview-select"
                  value={contactKey(batchPreviewContact)}
                  onChange={(e) => setBatchPreviewKey(e.target.value)}
                  className="rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] px-2 py-1 text-xs font-medium text-[var(--ink-primary)]"
                >
                  {batchSelectedContacts.map((c) => {
                    const k = contactKey(c);
                    return (
                      <option key={k} value={k}>
                        {pick(c.parentName, c.parentNameEn)}（{pick(c.studentName, c.studentNameEn)} ·{" "}
                        {pick(c.className, c.classNameEn)}）
                      </option>
                    );
                  })}
                </select>
              </div>
              {batchPreviewRendered.subject && (
                <p className="mb-1 font-semibold text-[var(--ink-primary)]">
                  {batchPreviewRendered.subject}
                </p>
              )}
              <p className="whitespace-pre-wrap text-[var(--ink-secondary)]">
                {batchPreviewRendered.body}
              </p>
            </div>
          )}

          {/* Top-level Request Error (e.g. 429 rate limit, >200 limit, network error) */}
          {batchRequestError && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-xl border border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] px-3 py-2 text-xs text-[var(--tone-danger-ink)]"
            >
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>{batchRequestError}</span>
            </div>
          )}

          {/* Batch Execution Summary */}
          {batchSummary && (
            <div
              data-testid="batch-result-summary"
              className={`flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3 py-2 text-xs ${
                batchSummary.failedCount === 0
                  ? "border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] text-[var(--tone-success-ink)]"
                  : "border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] text-[var(--tone-warning-ink)]"
              }`}
            >
              <div className="flex items-center gap-1.5 font-medium">
                {batchSummary.failedCount === 0 ? (
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                ) : (
                  <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                )}
                <span>
                  {locale === "en"
                    ? `Batch ${batchSummary.batchId}: ${batchSummary.sentCount}/${batchSummary.totalCount} sent, ${batchSummary.failedCount} failed`
                    : `批次 ${batchSummary.batchId}：共 ${batchSummary.totalCount} 人，成功 ${batchSummary.sentCount} 人，失败 ${batchSummary.failedCount} 人`}
                </span>
              </div>
              {batchSummary.idempotentReplay && (
                <span className="rounded-full border border-current/30 px-2 py-0.5 text-xs font-semibold">
                  {locale === "en" ? "Idempotent Replay" : "幂等回放（未重复发送）"}
                </span>
              )}
            </div>
          )}

          {batchConfirmStep && (
            <div className="rounded-xl border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] px-3 py-2 text-xs text-[var(--tone-warning-ink)]">
              {locale === "en"
                ? `Please confirm: send personalized messages to ${batchSelectedKeys.length} selected parent(s)?`
                : `发送前确认：即将向已选的 ${batchSelectedKeys.length} 位家长发送个性化私信（服务端按幂等键去重，不会重复推送），请确认无误后点击确认发送。`}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
            {batchFailedContacts.length > 0 && !batchSending && (
              <button
                type="button"
                data-testid="batch-retry-failed-button"
                onClick={() => void handleRetryFailedBatchSend()}
                className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] px-3.5 py-1.5 text-xs font-semibold text-[var(--tone-warning-ink)] transition hover:opacity-90"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                <span>
                  {locale === "en"
                    ? `Retry Failed Only (${batchFailedContacts.length})`
                    : `仅重试失败项 (${batchFailedContacts.length})`}
                </span>
              </button>
            )}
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
                data-testid="batch-review-confirm-button"
                disabled={batchSending || batchSelectedKeys.length === 0 || !batchBody.trim()}
                onClick={() => setBatchConfirmStep(true)}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--role-primary)] px-4 py-1.5 text-xs font-semibold text-white hover:bg-[var(--role-primary-hover)] disabled:opacity-50"
              >
                <Send className="h-3.5 w-3.5" />
                <span>{locale === "en" ? "Review & Confirm" : "核对接收清单"}</span>
              </button>
            ) : (
              <button
                type="button"
                data-testid="batch-confirm-send-button"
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
                      : "正在批量发送..."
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
