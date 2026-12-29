import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  EXAM_IN_PROGRESS_AI_LOCKED_CODE,
  isExamInProgressAILockedError,
} from "@shared/error-codes";
import type {
  TutorMessageItem,
  TutorScaffoldStage,
  TutorSessionItem,
} from "@shared/types";
import {
  createStudentMistake,
  createTutorSession,
  deleteTutorSession,
  fetchTutorSessionDetail,
  listTutorSessions,
  streamTutorMessage,
} from "@/api";
import { toast } from "@/components/ui/sonner";
import {
  buildMultimodalRequestFields,
  getDefaultImagePrompt,
  isVisionModelUnsupportedError,
  requestStopReadAloud,
  toAttachmentPayloads,
  type ChatImageAttachment,
} from "@/lib/chat-attachments";
import type { TutorLaunchContext } from "@/features/student/shared";
import { useRoleSandboxWriteGuard } from "@/features/shared/workbench-primitives";
import {
  normalizeTutorSubject,
  SUBJECT_OPTIONS,
} from "@/features/student/socraticTutorUtils";
import { createKeyedDeltaBatcher, type KeyedDeltaBatcher } from "@/lib/rafBatcher";

export interface UseStudentSocraticTutorOptions {
  enabled: boolean;
  activeTab?: string;
  sectionLabel?: string;
  examLocked?: boolean;
  onRestoreDraft?: (draft: string, attachments: ChatImageAttachment[]) => void;
  onClearComposer?: () => void;
}

export function useStudentSocraticTutor({
  enabled,
  activeTab = "overview",
  sectionLabel = "学习书桌",
  examLocked = false,
  onRestoreDraft,
  onClearComposer,
}: UseStudentSocraticTutorOptions) {
  const { isSandbox, guardWrite } = useRoleSandboxWriteGuard("学生");
  const [sessions, setSessions] = useState<TutorSessionItem[]>([]);
  const sessionsRef = useRef<TutorSessionItem[]>(sessions);
  sessionsRef.current = sessions;
  const [sessionsLoading, setSessionsLoading] = useState(false);
  const [activeSession, setActiveSession] = useState<TutorSessionItem | null>(null);
  const activeSessionRef = useRef<TutorSessionItem | null>(null);
  const loadSeqRef = useRef(0);
  const detailSeqRef = useRef(0);
  const streamSeqRef = useRef(0);
  const hasLoadedOnceRef = useRef(false);
  const isolatedByLaunchContextRef = useRef(false);
  const pendingResumeSessionIdRef = useRef<string | null>(null);
  const lastRequestHintRef = useRef(false);
  const lastDraftRef = useRef("");
  const lastAttachmentsRef = useRef<ChatImageAttachment[]>([]);
  const abortRef = useRef<AbortController | null>(null);
  const deltaBatcherRef = useRef<KeyedDeltaBatcher | null>(null);

  const [messages, setMessages] = useState<TutorMessageItem[]>([]);
  const [scaffoldStage, setScaffoldStage] = useState<TutorScaffoldStage>("understand");
  const [subject, setSubject] = useState("数学");
  const [knowledgePoint, setKnowledgePoint] = useState("");
  const [contextSourceLabel, setContextSourceLabel] = useState<string | null>(null);
  const [contextExcerpt, setContextExcerpt] = useState<string | null>(null);
  const [contextPageSnippet, setContextPageSnippet] = useState<string | null>(null);
  const [serverExamLocked, setServerExamLocked] = useState(false);
  const [status, setStatus] = useState<"ready" | "submitted" | "streaming" | "error">("ready");
  const [lastStreamError, setLastStreamError] = useState<string | null>(null);
  const [lastStreamErrorIsVision, setLastStreamErrorIsVision] = useState(false);
  const [savedNotes, setSavedNotes] = useState<Record<string, boolean>>({});
  const savedNotesRef = useRef<Record<string, boolean>>(savedNotes);
  savedNotesRef.current = savedNotes;
  const subjectRef = useRef(subject);
  subjectRef.current = subject;
  const knowledgePointRef = useRef(knowledgePoint);
  knowledgePointRef.current = knowledgePoint;

  const getDeltaBatcher = useCallback((): KeyedDeltaBatcher => {
    if (!deltaBatcherRef.current) {
      deltaBatcherRef.current = createKeyedDeltaBatcher((deltasByKey) => {
        setMessages((prev) => {
          let changed = false;
          const next = prev.map((m) => {
            const chunk = deltasByKey[m.id];
            if (!chunk) return m;
            changed = true;
            return { ...m, content: m.content + chunk };
          });
          return changed ? next : prev;
        });
      });
    }
    return deltaBatcherRef.current;
  }, []);

  const effectiveExamLocked = examLocked || serverExamLocked;

  const setActiveSessionSync = useCallback((next: TutorSessionItem | null) => {
    activeSessionRef.current = next;
    setActiveSession(next);
  }, []);

  const subjectSelectOptions = useMemo(() => {
    const options: string[] = [...SUBJECT_OPTIONS];
    if (subject && !options.includes(subject)) {
      options.unshift(subject);
    }
    return options;
  }, [subject]);

  const loadSessions = useCallback(async (force = false) => {
    if (!enabled && !force) return;
    const seq = ++loadSeqRef.current;
    setSessionsLoading(true);
    try {
      const res = await listTutorSessions();
      if (seq !== loadSeqRef.current) return;
      const list = res.sessions ?? [];
      setSessions(list);
      hasLoadedOnceRef.current = true;
      if (
        list.length > 0 &&
        !activeSessionRef.current &&
        !isolatedByLaunchContextRef.current &&
        !pendingResumeSessionIdRef.current
      ) {
        const preferred = list[0];
        setActiveSessionSync(preferred);
        setSubject(normalizeTutorSubject(preferred.subject));
        setKnowledgePoint(preferred.knowledgePoint || "");
        const detailSeq = ++detailSeqRef.current;
        const detail = await fetchTutorSessionDetail(preferred.id);
        if (seq !== loadSeqRef.current || detailSeq !== detailSeqRef.current) return;
        setMessages(detail.messages ?? []);
        if (detail.scaffoldStage) setScaffoldStage(detail.scaffoldStage);
      }
    } catch {
      // 保持干净空态，避免影响主学习视图
    } finally {
      if (seq === loadSeqRef.current) {
        setSessionsLoading(false);
      }
    }
  }, [enabled, setActiveSessionSync]);

  useEffect(() => {
    if (!enabled || hasLoadedOnceRef.current) return;
    void loadSessions();
  }, [enabled, loadSessions]);

  const abortActiveStream = useCallback(() => {
    streamSeqRef.current += 1;
    deltaBatcherRef.current?.cancel();
    abortRef.current?.abort();
    abortRef.current = null;
    setStatus("ready");
  }, []);

  // 组件卸载时中止可能仍在进行的流式助教请求、取消帧合批器并停止语音朗读
  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      abortRef.current = null;
      deltaBatcherRef.current?.cancel();
      requestStopReadAloud();
      loadSeqRef.current += 1;
      detailSeqRef.current += 1;
      streamSeqRef.current += 1;
    };
  }, []);

  const applyLaunchContext = useCallback(
    (launchContext: TutorLaunchContext | null | undefined) => {
      if (!launchContext) return;
      abortActiveStream();
      const targetSessionId =
        typeof launchContext.sessionId === "string" ? launchContext.sessionId.trim() : "";
      if (targetSessionId) {
        requestStopReadAloud();
        isolatedByLaunchContextRef.current = false;
        pendingResumeSessionIdRef.current = targetSessionId;
        setLastStreamError(null);
        setLastStreamErrorIsVision(false);

        const matched = sessionsRef.current.find((item) => item.id === targetSessionId) ?? null;
        if (matched) {
          setActiveSessionSync(matched);
          setSubject(normalizeTutorSubject(matched.subject));
          setKnowledgePoint(matched.knowledgePoint || "");
        } else {
          if (launchContext.subject) {
            setSubject(normalizeTutorSubject(launchContext.subject));
          }
          if (launchContext.knowledgePoint !== undefined) {
            setKnowledgePoint(launchContext.knowledgePoint);
          }
        }
        if (launchContext.sourceLabel !== undefined) {
          setContextSourceLabel(launchContext.sourceLabel);
        }
        if (launchContext.excerpt !== undefined) {
          setContextExcerpt(launchContext.excerpt);
        }
        if (launchContext.pageContext !== undefined) {
          setContextPageSnippet(launchContext.pageContext);
        }

        const detailSeq = ++detailSeqRef.current;
        void fetchTutorSessionDetail(targetSessionId)
          .then((detail) => {
            if (detailSeq !== detailSeqRef.current) return;
            pendingResumeSessionIdRef.current = null;
            const resolvedSession = detail.session ?? matched;
            if (resolvedSession) {
              setActiveSessionSync(resolvedSession);
              setSubject(normalizeTutorSubject(resolvedSession.subject));
              setKnowledgePoint(resolvedSession.knowledgePoint || "");
              setSessions((prev) =>
                prev.some((item) => item.id === resolvedSession.id)
                  ? prev
                  : [resolvedSession, ...prev],
              );
            }
            setMessages(detail.messages ?? []);
            if (detail.scaffoldStage) setScaffoldStage(detail.scaffoldStage);
          })
          .catch((err) => {
            if (detailSeq !== detailSeqRef.current) return;
            pendingResumeSessionIdRef.current = null;
            toast.error(err instanceof Error ? err.message : "加载历史对话失败");
          });
        return;
      }

      pendingResumeSessionIdRef.current = null;
      const hasExplicitContext = Boolean(
        launchContext.subject ||
          launchContext.sourceLabel ||
          launchContext.knowledgePoint ||
          launchContext.sourceTab,
      );
      if (hasExplicitContext) {
        isolatedByLaunchContextRef.current = true;
        detailSeqRef.current += 1;
        setActiveSessionSync(null);
        setMessages([]);
        setScaffoldStage("understand");
        setLastStreamError(null);
        setLastStreamErrorIsVision(false);
      }
      if (launchContext.subject) {
        setSubject(normalizeTutorSubject(launchContext.subject));
      }
      if (launchContext.knowledgePoint !== undefined) {
        setKnowledgePoint(launchContext.knowledgePoint);
      }
      if (launchContext.sourceLabel !== undefined) {
        setContextSourceLabel(launchContext.sourceLabel);
      }
      if (launchContext.excerpt !== undefined) {
        setContextExcerpt(launchContext.excerpt);
      }
      if (launchContext.pageContext !== undefined) {
        setContextPageSnippet(launchContext.pageContext);
      }
    },
    [abortActiveStream, setActiveSessionSync],
  );

  const clearContextExcerpt = useCallback(() => {
    setContextExcerpt(null);
    setContextPageSnippet(null);
  }, []);

  const handleSelectSession = useCallback(
    async (session: TutorSessionItem) => {
      abortActiveStream();
      requestStopReadAloud();
      isolatedByLaunchContextRef.current = false;
      pendingResumeSessionIdRef.current = null;
      setLastStreamError(null);
      setLastStreamErrorIsVision(false);
      setActiveSessionSync(session);
      setSubject(normalizeTutorSubject(session.subject));
      setKnowledgePoint(session.knowledgePoint || "");
      const detailSeq = ++detailSeqRef.current;
      try {
        const detail = await fetchTutorSessionDetail(session.id);
        if (detailSeq !== detailSeqRef.current) return;
        setMessages(detail.messages ?? []);
        if (detail.scaffoldStage) setScaffoldStage(detail.scaffoldStage);
      } catch (err) {
        if (detailSeq !== detailSeqRef.current) return;
        toast.error(err instanceof Error ? err.message : "加载历史对话失败");
      }
    },
    [abortActiveStream, setActiveSessionSync],
  );

  const handleCreateSession = useCallback(async () => {
    if (effectiveExamLocked) {
      toast.warning("限时测验进行中，AI 助教已锁定。");
      return;
    }
    if (!guardWrite("新建苏格拉底启发对话")) return;
    abortActiveStream();
    requestStopReadAloud();
    try {
      const detail = await createTutorSession({
        title: knowledgePoint.trim()
          ? `${subject} · ${knowledgePoint.trim()}`
          : contextSourceLabel
            ? `${subject} · ${contextSourceLabel}`
            : `${subject}启发自习`,
        subject,
        knowledgePoint: knowledgePoint.trim() || undefined,
        locale: "zh-CN",
      });
      abortActiveStream();
      isolatedByLaunchContextRef.current = false;
      pendingResumeSessionIdRef.current = null;
      setLastStreamError(null);
      setLastStreamErrorIsVision(false);
      detailSeqRef.current += 1;
      setActiveSessionSync(detail.session);
      setMessages(detail.messages ?? []);
      setScaffoldStage(detail.scaffoldStage ?? "understand");
      setSessions((prev) => [detail.session, ...prev]);
      toast.success("已铺好一张新的启发对话活页纸");
    } catch (err) {
      if (isExamInProgressAILockedError(err)) {
        setServerExamLocked(true);
        toast.warning(`限时测验进行中，AI 助教已锁定（${EXAM_IN_PROGRESS_AI_LOCKED_CODE}）。`);
        return;
      }
      toast.error(err instanceof Error ? err.message : "创建对话失败");
    }
  }, [
    abortActiveStream,
    contextSourceLabel,
    effectiveExamLocked,
    guardWrite,
    knowledgePoint,
    setActiveSessionSync,
    subject,
  ]);

  const handleDeleteSession = useCallback(
    async (sessionId: string) => {
      if (!guardWrite("删除历史启发对话")) return;
      if (activeSessionRef.current?.id === sessionId) {
        abortActiveStream();
        requestStopReadAloud();
      }
      try {
        await deleteTutorSession(sessionId);
        setSessions((prev) => prev.filter((s) => s.id !== sessionId));
        if (activeSessionRef.current?.id === sessionId) {
          abortActiveStream();
          requestStopReadAloud();
          detailSeqRef.current += 1;
          setActiveSessionSync(null);
          setMessages([]);
        }
        toast.success("已删除该历史对话");
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "删除对话失败");
      }
    },
    [abortActiveStream, guardWrite, setActiveSessionSync],
  );

  const handleStop = useCallback(() => {
    deltaBatcherRef.current?.cancel();
    abortRef.current?.abort();
    abortRef.current = null;
    setStatus("ready");
  }, []);

  const handleSend = useCallback(
    async (
      rawText: string,
      requestHint = false,
      incomingAttachments: ChatImageAttachment[] = [],
      overrideContext?: TutorLaunchContext | null,
    ) => {
      const rawTrimmed = rawText.trim();
      if (!rawTrimmed && incomingAttachments.length === 0) return;
      if (effectiveExamLocked) {
        toast.warning("限时测验进行中，交卷前 AI 助教已锁定。");
        return;
      }
      if (!guardWrite("向苏格拉底助教发送提问")) return;

      requestStopReadAloud();

      const effectiveSubject = overrideContext?.subject
        ? normalizeTutorSubject(overrideContext.subject)
        : subject;
      const effectiveKnowledgePoint =
        overrideContext?.knowledgePoint !== undefined
          ? overrideContext.knowledgePoint
          : knowledgePoint;
      const effectiveSourceLabel =
        overrideContext?.sourceLabel !== undefined
          ? overrideContext.sourceLabel
          : contextSourceLabel;
      const effectiveExcerpt =
        overrideContext?.excerpt !== undefined ? overrideContext.excerpt : contextExcerpt;
      const effectivePageSnippet =
        overrideContext?.pageContext !== undefined
          ? overrideContext.pageContext
          : contextPageSnippet;

      const content = rawTrimmed || getDefaultImagePrompt("tutor", "zh-CN");
      const prevDraft = rawTrimmed;
      const prevAttachments = incomingAttachments;
      const prevExcerpt = effectiveExcerpt;
      const prevPageSnippet = effectivePageSnippet;
      lastRequestHintRef.current = requestHint;
      lastDraftRef.current = prevDraft;
      lastAttachmentsRef.current = prevAttachments;
      setLastStreamError(null);
      setLastStreamErrorIsVision(false);

      const contextLines: string[] = [];
      if (effectiveSourceLabel) {
        contextLines.push(`学习来源：${effectiveSourceLabel}（${sectionLabel || activeTab}）`);
      }
      if (prevExcerpt) {
        contextLines.push(`选中摘录：「${prevExcerpt.slice(0, 240)}」`);
      }
      if (prevPageSnippet) {
        contextLines.push(`页面上下文参考：${prevPageSnippet.slice(0, 420)}`);
      }
      const payloadContent =
        contextLines.length > 0 ? `${contextLines.join("\n")}\n\n${content}` : content;
      const multimodalFields = buildMultimodalRequestFields(incomingAttachments);
      const optimisticAttachmentPayloads =
        incomingAttachments.length > 0 ? toAttachmentPayloads(incomingAttachments) : undefined;

      const streamSeq = ++streamSeqRef.current;
      deltaBatcherRef.current?.cancel();
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      setStatus("streaming");

      let targetSession = activeSessionRef.current;
      let tempUserId: string | null = null;
      let tempAssistantId: string | null = null;
      let receivedAssistantDelta = false;

      const isStaleStream = () =>
        streamSeqRef.current !== streamSeq ||
        (targetSession !== null && activeSessionRef.current?.id !== targetSession.id);

      const rollbackFailedTurn = () => {
        if (isStaleStream()) return;
        deltaBatcherRef.current?.cancel();
        if (tempAssistantId) {
          const assistantIdToClean = tempAssistantId;
          const userIdToClean = tempUserId;
          setMessages((prev) =>
            prev.filter((m) => {
              if (m.id === assistantIdToClean) {
                return receivedAssistantDelta && m.content.trim().length > 0;
              }
              if (!receivedAssistantDelta && userIdToClean && m.id === userIdToClean) {
                return false;
              }
              return true;
            }),
          );
        }
        if (!receivedAssistantDelta) {
          onRestoreDraft?.(prevDraft, prevAttachments);
          setContextExcerpt(prevExcerpt);
          setContextPageSnippet(prevPageSnippet);
        }
      };

      try {
        if (!targetSession) {
          const trimmedKp = effectiveKnowledgePoint.trim();
          const created = await createTutorSession({
            title: trimmedKp
              ? `${effectiveSubject} · ${trimmedKp}`
              : effectiveSourceLabel
                ? `${effectiveSubject} · ${effectiveSourceLabel}`
                : `${effectiveSubject}启发自习`,
            subject: effectiveSubject,
            knowledgePoint: trimmedKp || undefined,
            locale: "zh-CN",
          });
          if (streamSeqRef.current !== streamSeq) return;
          targetSession = created.session;
          isolatedByLaunchContextRef.current = false;
          detailSeqRef.current += 1;
          setActiveSessionSync(created.session);
          setSessions((prev) => [created.session, ...prev]);
        }

        if (isStaleStream()) return;

        tempUserId = `temp-u-${Date.now()}`;
        tempAssistantId = `temp-a-${Date.now() + 1}`;
        const nowIso = new Date().toISOString();

        setMessages((prev) => [
          ...prev,
          {
            id: tempUserId!,
            sessionId: targetSession!.id,
            role: "user",
            content,
            attachments: optimisticAttachmentPayloads,
            hintLevel: 0,
            aiProvider: null,
            aiModel: null,
            createdAt: nowIso,
          },
          {
            id: tempAssistantId!,
            sessionId: targetSession!.id,
            role: "assistant",
            content: "",
            hintLevel: requestHint ? 1 : 0,
            aiProvider: null,
            aiModel: null,
            createdAt: nowIso,
          },
        ]);
        onClearComposer?.();
        setContextExcerpt((prev) => (prev === effectiveExcerpt ? null : prev));
        setContextPageSnippet((prev) => (prev === effectivePageSnippet ? null : prev));

        const batcher = getDeltaBatcher();
        const assistantId = tempAssistantId;
        const res = await streamTutorMessage(
          targetSession.id,
          {
            content: payloadContent,
            requestHint,
            stream: true,
            ...multimodalFields,
          },
          {
            signal: controller.signal,
            onDelta: (delta) => {
              if (!delta || isStaleStream()) return;
              receivedAssistantDelta = true;
              batcher.push(assistantId, delta);
            },
          },
        );

        if (isStaleStream()) return;
        batcher.flush(assistantId);

        const finalAssistantContent = res?.assistantMessage?.content?.trim() ?? "";
        if (!receivedAssistantDelta && !finalAssistantContent) {
          rollbackFailedTurn();
          const emptyMsg = "苏格拉底助教未返回有效回复，已为你保留提问草稿，请重试。";
          setLastStreamError(emptyMsg);
          setStatus("error");
          toast.error(emptyMsg);
          return;
        }

        if (res?.assistantMessage) {
          setMessages((prev) =>
            prev.map((m) => {
              if (m.id === tempUserId && res.userMessage) {
                return {
                  ...res.userMessage,
                  attachments:
                    res.userMessage.attachments && res.userMessage.attachments.length > 0
                      ? res.userMessage.attachments
                      : optimisticAttachmentPayloads,
                };
              }
              if (m.id === tempAssistantId) return res.assistantMessage;
              return m;
            }),
          );
        }
        if (res?.scaffoldStage) setScaffoldStage(res.scaffoldStage);
        setStatus("ready");
      } catch (err) {
        if (isStaleStream()) return;
        deltaBatcherRef.current?.cancel();
        if (err instanceof Error && err.name === "AbortError") {
          rollbackFailedTurn();
          setStatus("ready");
          return;
        }
        if (isExamInProgressAILockedError(err)) {
          rollbackFailedTurn();
          setServerExamLocked(true);
          setStatus("ready");
          toast.warning("限时测验进行中，AI 助教已锁定。");
          return;
        }
        rollbackFailedTurn();
        const errMsg = err instanceof Error ? err.message : "苏格拉底助教暂时无法连接";
        const errCode =
          err && typeof err === "object" && "code" in err && typeof err.code === "string"
            ? err.code
            : undefined;
        setLastStreamErrorIsVision(
          isVisionModelUnsupportedError({ code: errCode, message: errMsg }),
        );
        setLastStreamError(errMsg);
        setStatus("error");
        toast.error(errMsg);
      } finally {
        if (abortRef.current === controller) abortRef.current = null;
      }
    },
    [
      activeTab,
      contextExcerpt,
      contextPageSnippet,
      contextSourceLabel,
      effectiveExamLocked,
      getDeltaBatcher,
      guardWrite,
      knowledgePoint,
      onClearComposer,
      onRestoreDraft,
      sectionLabel,
      setActiveSessionSync,
      subject,
    ],
  );

  const handleSaveInspirationNote = useCallback(
    async (msg: TutorMessageItem) => {
      if (savedNotesRef.current[msg.id]) return;
      if (!guardWrite("收藏启发笔记到错题本")) return;
      try {
        await createStudentMistake({
          subject: activeSessionRef.current?.subject || subjectRef.current || "数学",
          knowledgePoint:
            activeSessionRef.current?.knowledgePoint ||
            knowledgePointRef.current.trim() ||
            "苏格拉底启发笔记",
          questionText: activeSessionRef.current?.title || "启发式问答思路整理",
          correctAnswer: msg.content.slice(0, 400),
          notes: "来自苏格拉底启发式助教的一键收藏笔记",
          difficulty: "medium",
        });
        setSavedNotes((prev) => {
          if (prev[msg.id]) return prev;
          const next = { ...prev, [msg.id]: true };
          savedNotesRef.current = next;
          return next;
        });
        toast.success("已将该启发笔记一键收藏到活页错题本");
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "收藏启发笔记失败");
      }
    },
    [guardWrite],
  );

  const retryLastSend = useCallback(
    (stripImages = false) => {
      const nextAttachments = stripImages ? [] : lastAttachmentsRef.current;
      if (stripImages) {
        lastAttachmentsRef.current = [];
        setLastStreamError(null);
        setLastStreamErrorIsVision(false);
        if (!lastDraftRef.current.trim()) return;
      }
      void handleSend(lastDraftRef.current, lastRequestHintRef.current, nextAttachments);
    },
    [handleSend],
  );

  return {
    isSandbox,
    sessions,
    sessionsLoading,
    activeSession,
    messages,
    scaffoldStage,
    subject,
    setSubject: (v: string) => setSubject(normalizeTutorSubject(v)),
    subjectSelectOptions,
    knowledgePoint,
    setKnowledgePoint,
    contextSourceLabel,
    contextExcerpt,
    clearContextExcerpt,
    effectiveExamLocked,
    status,
    lastStreamError,
    lastStreamErrorIsVision,
    savedNotes,
    loadSessions,
    applyLaunchContext,
    handleSelectSession,
    handleCreateSession,
    handleDeleteSession,
    handleStop,
    handleSend,
    handleSaveInspirationNote,
    retryLastSend,
    lastAttachmentsCount: lastAttachmentsRef.current.length,
    lastDraftText: lastDraftRef.current,
  };
}
