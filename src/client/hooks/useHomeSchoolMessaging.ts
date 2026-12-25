import { useCallback, useEffect, useRef, useState, type SubmitEvent } from "react";
import type {
  ClientAISettings,
  HomeSchoolThreadMessage,
  Locale,
  SendHomeSchoolThreadMessageRequest,
  ThreadMessagesResponse,
} from "../../shared/types";
import { useI18n } from "../i18n/context";
import { getActiveProviderRequestConfig } from "../lib/ai-settings";
import { recallMessageApi, translateMessageApi, uploadStorageFile } from "../lib/api";
import { getLocalizedErrorMessage } from "../lib/errors";
import { safeScrollTo } from "../lib/motion";
import {
  isPlaceholderSubject,
  resolveDefaultTranslationTargetLocale,
  validateAttachmentFile,
} from "../lib/messaging-utils";
import { runInFlightDedup } from "../lib/polling";
import { isAbortError } from "../lib/useAsyncResource";
import { useConfirm } from "../components/ui/ConfirmDialog";

export const MESSAGE_RECALL_WINDOW_MS = 120_000;
export const NEAR_BOTTOM_THRESHOLD_PX = 120;

export interface PendingMessageAttachment {
  key: string;
  name: string;
  mime: string;
  size: number;
}

export interface VisibleMessageTranslation {
  text: string;
  locale: Locale;
}

export interface ScrollMetrics {
  scrollHeight: number;
  scrollTop: number;
  clientHeight: number;
}

export interface ThreadRequestToken {
  seq: number;
  signal: AbortSignal;
  cleanup: () => void;
}

export interface ThreadRequestGuard {
  begin: (options?: { externalSignal?: AbortSignal; abortPrevious?: boolean }) => ThreadRequestToken;
  isCurrent: (token: Pick<ThreadRequestToken, "seq" | "signal">) => boolean;
  cancelAll: () => void;
}

export function getDisplayMessageSubject(subject: string | null | undefined): string {
  if (!subject || isPlaceholderSubject(subject)) return "";
  return subject.trim();
}

export function canRecallMessage(
  msg: Pick<HomeSchoolThreadMessage, "senderId" | "isRecalled" | "createdAt">,
  currentUserId: string,
  nowMs: number = Date.now(),
): boolean {
  if (msg.senderId !== currentUserId || msg.isRecalled) return false;
  const createdMs = new Date(msg.createdAt).getTime();
  if (!Number.isFinite(createdMs)) return false;
  return nowMs - createdMs <= MESSAGE_RECALL_WINDOW_MS;
}

export function formatMessagePreview(
  msg: Pick<HomeSchoolThreadMessage, "body" | "attachmentName">,
): string {
  return msg.body.slice(0, 80) || (msg.attachmentName ? `[${msg.attachmentName}]` : "");
}

export function isContainerNearBottom(
  metrics: ScrollMetrics | null | undefined,
  thresholdPx: number = NEAR_BOTTOM_THRESHOLD_PX,
): boolean {
  if (!metrics) return true;
  return metrics.scrollHeight - metrics.scrollTop - metrics.clientHeight < thresholdPx;
}

export function applyRecalledMessage(
  messages: HomeSchoolThreadMessage[],
  messageId: string,
  recalledAt: string,
): HomeSchoolThreadMessage[] {
  return messages.map((m) =>
    m.id === messageId
      ? {
          ...m,
          isRecalled: true,
          recalledAt,
          body: "",
          attachmentKey: null,
          attachmentName: null,
          attachmentMime: null,
          attachmentSize: null,
        }
      : m,
  );
}

export function applyMessageTranslation(
  messages: HomeSchoolThreadMessage[],
  messageId: string,
  targetLocale: Locale,
  translatedText: string,
): HomeSchoolThreadMessage[] {
  return messages.map((m) =>
    m.id === messageId
      ? {
          ...m,
          translations: { ...(m.translations ?? {}), [targetLocale]: translatedText },
        }
      : m,
  );
}

/**
 * Manages an AbortController + monotonically increasing sequence number so rapid
 * thread switches abort superseded requests (when the fetcher supports AbortSignal)
 * and discard stale responses/errors even when the underlying fetcher ignores signal.
 */
export function createThreadRequestGuard(): ThreadRequestGuard {
  let seq = 0;
  let activeController: AbortController | null = null;

  return {
    begin(options) {
      const abortPrevious = options?.abortPrevious ?? true;
      if (abortPrevious && activeController) {
        activeController.abort();
      }
      const nextSeq = ++seq;
      const controller = new AbortController();
      if (abortPrevious) {
        activeController = controller;
      }

      const externalSignal = options?.externalSignal;
      const onExternalAbort = () => controller.abort();
      if (externalSignal) {
        if (externalSignal.aborted) {
          controller.abort();
        } else {
          externalSignal.addEventListener("abort", onExternalAbort, { once: true });
        }
      }

      const cleanup = () => {
        if (externalSignal) {
          externalSignal.removeEventListener("abort", onExternalAbort);
        }
        if (activeController === controller) {
          activeController = null;
        }
      };

      return { seq: nextSeq, signal: controller.signal, cleanup };
    },

    isCurrent(token) {
      return !token.signal.aborted && token.seq === seq;
    },

    cancelAll() {
      seq += 1;
      if (activeController) {
        activeController.abort();
        activeController = null;
      }
    },
  };
}

export interface AttachFileFlowParams {
  file: File;
  scopeId: string;
  unsupportedErrorText: string;
  upload: (params: {
    file: File;
    category: "messages";
    scopeId: string;
  }) => Promise<{ object: { key: string } }>;
  formatError: (err: unknown) => string;
  setUploadingFile: (value: boolean) => void;
  setError: (value: string | null) => void;
  setPendingAttachment: (value: PendingMessageAttachment | null) => void;
}

export async function executeAttachFileFlow(params: AttachFileFlowParams): Promise<boolean> {
  const validation = validateAttachmentFile(params.file, "message");
  if (!validation.valid) {
    params.setError(params.unsupportedErrorText);
    return false;
  }
  params.setUploadingFile(true);
  params.setError(null);
  try {
    const uploaded = await params.upload({
      file: params.file,
      category: "messages",
      scopeId: params.scopeId,
    });
    params.setPendingAttachment({
      key: uploaded.object.key,
      name: params.file.name,
      mime: params.file.type || "application/octet-stream",
      size: params.file.size,
    });
    return true;
  } catch (err) {
    params.setError(params.formatError(err));
    return false;
  } finally {
    params.setUploadingFile(false);
  }
}

export interface RecallMessageFlowParams {
  msg: HomeSchoolThreadMessage;
  confirmRecall: () => Promise<boolean>;
  recallApi: (messageId: string) => Promise<{ recalledAt: string }>;
  formatError: (err: unknown) => string;
  setRecallingId: (value: string | null) => void;
  setError: (value: string | null) => void;
  setMessages: (updater: (prev: HomeSchoolThreadMessage[]) => HomeSchoolThreadMessage[]) => void;
}

export async function executeRecallMessageFlow(params: RecallMessageFlowParams): Promise<boolean> {
  const ok = await params.confirmRecall();
  if (!ok) return false;
  params.setRecallingId(params.msg.id);
  params.setError(null);
  try {
    const res = await params.recallApi(params.msg.id);
    params.setMessages((prev) => applyRecalledMessage(prev, params.msg.id, res.recalledAt));
    return true;
  } catch (err) {
    params.setError(params.formatError(err));
    return false;
  } finally {
    params.setRecallingId(null);
  }
}

export interface TranslateMessageFlowParams {
  msg: HomeSchoolThreadMessage;
  uiLocale: Locale;
  overrideTargetLocale?: Locale;
  visibleTranslations: Record<string, VisibleMessageTranslation>;
  translateApi: (
    messageId: string,
    targetLocale: Locale,
  ) => Promise<{ translatedText: string }>;
  formatError: (err: unknown) => string;
  setTranslatingId: (value: string | null) => void;
  setError: (value: string | null) => void;
  setVisibleTranslations: (
    updater: (
      prev: Record<string, VisibleMessageTranslation>,
    ) => Record<string, VisibleMessageTranslation>,
  ) => void;
  setMessages: (updater: (prev: HomeSchoolThreadMessage[]) => HomeSchoolThreadMessage[]) => void;
}

export async function executeTranslateMessageFlow(
  params: TranslateMessageFlowParams,
): Promise<boolean> {
  if (!params.overrideTargetLocale && params.visibleTranslations[params.msg.id]) {
    params.setVisibleTranslations((prev) => {
      const next = { ...prev };
      delete next[params.msg.id];
      return next;
    });
    return true;
  }
  const targetLocale: Locale =
    params.overrideTargetLocale ??
    resolveDefaultTranslationTargetLocale(params.msg.body, params.uiLocale);
  const cached = params.msg.translations?.[targetLocale];
  if (cached) {
    params.setVisibleTranslations((prev) => ({
      ...prev,
      [params.msg.id]: { text: cached, locale: targetLocale },
    }));
    return true;
  }
  params.setTranslatingId(params.msg.id);
  params.setError(null);
  try {
    const res = await params.translateApi(params.msg.id, targetLocale);
    params.setVisibleTranslations((prev) => ({
      ...prev,
      [params.msg.id]: { text: res.translatedText, locale: targetLocale },
    }));
    params.setMessages((prev) =>
      applyMessageTranslation(prev, params.msg.id, targetLocale, res.translatedText),
    );
    return true;
  } catch (err) {
    params.setError(params.formatError(err));
    return false;
  } finally {
    params.setTranslatingId(null);
  }
}

export interface SendMessageFlowParams {
  canSend: boolean;
  subject: string;
  body: string;
  pendingAttachment: PendingMessageAttachment | null;
  sendMessage: (
    payload: SendHomeSchoolThreadMessageRequest,
  ) => Promise<{ message: HomeSchoolThreadMessage }>;
  formatError: (err: unknown) => string;
  setSending: (value: boolean) => void;
  setError: (value: string | null) => void;
  onAppended: (message: HomeSchoolThreadMessage, preview: string) => void;
  onResetComposer: () => void;
}

export async function executeSendMessageFlow(params: SendMessageFlowParams): Promise<boolean> {
  if (!params.canSend || (!params.body.trim() && !params.pendingAttachment)) return false;
  params.setSending(true);
  params.setError(null);
  try {
    const res = await params.sendMessage({
      subject: params.subject.trim() || undefined,
      body: params.body.trim(),
      attachmentKey: params.pendingAttachment?.key,
      attachmentName: params.pendingAttachment?.name,
      attachmentMime: params.pendingAttachment?.mime,
      attachmentSize: params.pendingAttachment?.size,
    });
    params.onAppended(res.message, formatMessagePreview(res.message));
    params.onResetComposer();
    return true;
  } catch (err) {
    params.setError(params.formatError(err));
    return false;
  } finally {
    params.setSending(false);
  }
}

export interface UseHomeSchoolMessagingOptions {
  threadKey: string | null;
  dedupKeyPrefix: string;
  currentUserId: string;
  aiSettings: ClientAISettings;
  canRefresh?: boolean;
  fetchMessages: (signal: AbortSignal) => Promise<ThreadMessagesResponse>;
  sendMessage: (
    payload: SendHomeSchoolThreadMessageRequest,
  ) => Promise<{ message: HomeSchoolThreadMessage }>;
  refreshContacts?: () => Promise<void>;
  onMarkedRead?: (markedReadCount: number, threadKey: string) => void;
  onMessageSent?: (message: HomeSchoolThreadMessage, preview: string) => void;
}

export function useHomeSchoolMessaging({
  threadKey,
  dedupKeyPrefix,
  currentUserId,
  aiSettings,
  canRefresh = true,
  fetchMessages,
  sendMessage,
  refreshContacts,
  onMarkedRead,
  onMessageSent,
}: UseHomeSchoolMessagingOptions) {
  const { locale, t } = useI18n();
  const confirm = useConfirm();
  const l9 = t.loop9;

  const [messages, setMessages] = useState<HomeSchoolThreadMessage[]>([]);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [pendingAttachment, setPendingAttachment] = useState<PendingMessageAttachment | null>(null);
  const [uploadingFile, setUploadingFile] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [recallingId, setRecallingId] = useState<string | null>(null);
  const [translatingId, setTranslatingId] = useState<string | null>(null);
  const [visibleTranslations, setVisibleTranslations] = useState<
    Record<string, VisibleMessageTranslation>
  >({});
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);

  const messagesContainerRef = useRef<HTMLDivElement | null>(null);
  const requestGuardRef = useRef<ThreadRequestGuard>(createThreadRequestGuard());
  const forceScrollNextRef = useRef(true);
  const prevMsgCountRef = useRef(0);

  const fetchMessagesRef = useRef(fetchMessages);
  fetchMessagesRef.current = fetchMessages;
  const sendMessageRef = useRef(sendMessage);
  sendMessageRef.current = sendMessage;
  const refreshContactsRef = useRef(refreshContacts);
  refreshContactsRef.current = refreshContacts;
  const onMarkedReadRef = useRef(onMarkedRead);
  onMarkedReadRef.current = onMarkedRead;
  const onMessageSentRef = useRef(onMessageSent);
  onMessageSentRef.current = onMessageSent;
  const tRef = useRef(t);
  tRef.current = t;

  const scrollToBottom = useCallback((behavior: ScrollBehavior = "smooth") => {
    const el = messagesContainerRef.current;
    if (!el) return;
    safeScrollTo(el, { top: el.scrollHeight, behavior });
  }, []);

  const isNearBottom = useCallback(() => {
    const el = messagesContainerRef.current;
    if (!el) return true;
    return isContainerNearBottom({
      scrollHeight: el.scrollHeight,
      scrollTop: el.scrollTop,
      clientHeight: el.clientHeight,
    });
  }, []);

  const resetThreadState = useCallback(() => {
    requestGuardRef.current.cancelAll();
    setMessages([]);
    setLoadingMessages(false);
    setSubject("");
    setBody("");
    setPendingAttachment(null);
    setVisibleTranslations({});
    setError(null);
    setLightboxUrl(null);
    prevMsgCountRef.current = 0;
  }, []);

  const loadMessages = useCallback(
    async (options?: { signal?: AbortSignal; silent?: boolean }) => {
      if (!threadKey) return;
      const silent = Boolean(options?.silent);
      const token = requestGuardRef.current.begin({
        externalSignal: options?.signal,
        abortPrevious: !silent,
      });
      const wasNearBottom = isNearBottom();
      if (!silent) {
        setLoadingMessages(true);
        setError(null);
        forceScrollNextRef.current = true;
      }
      try {
        const dedupKey = `${dedupKeyPrefix}:${threadKey}`;
        const res = silent
          ? await runInFlightDedup(dedupKey, () => fetchMessagesRef.current(token.signal))
          : await fetchMessagesRef.current(token.signal);
        if (!requestGuardRef.current.isCurrent(token)) return;
        const nextMessages = res.messages ?? [];
        setMessages(nextMessages);
        if ((res.markedReadCount ?? 0) > 0) {
          onMarkedReadRef.current?.(res.markedReadCount, threadKey);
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
        if (isAbortError(err) || !requestGuardRef.current.isCurrent(token)) return;
        if (!silent) {
          setError(getLocalizedErrorMessage(err, tRef.current));
        }
      } finally {
        token.cleanup();
        if (!silent && requestGuardRef.current.isCurrent(token)) {
          setLoadingMessages(false);
        }
      }
    },
    [threadKey, dedupKeyPrefix, isNearBottom, scrollToBottom],
  );

  useEffect(() => {
    if (!threadKey) {
      requestGuardRef.current.cancelAll();
      setMessages([]);
      setLoadingMessages(false);
      prevMsgCountRef.current = 0;
      return;
    }
    forceScrollNextRef.current = true;
    const controller = new AbortController();
    void loadMessages({ signal: controller.signal });
    return () => {
      controller.abort();
    };
  }, [threadKey, loadMessages]);

  const handleManualRefresh = useCallback(async () => {
    if (!canRefresh || refreshing) return;
    setRefreshing(true);
    try {
      await Promise.all([
        refreshContactsRef.current ? refreshContactsRef.current() : Promise.resolve(),
        threadKey ? loadMessages({ silent: true }) : Promise.resolve(),
      ]);
    } finally {
      setRefreshing(false);
    }
  }, [canRefresh, refreshing, threadKey, loadMessages]);

  const handleAttachFile = useCallback(
    async (file: File) => {
      await executeAttachFileFlow({
        file,
        scopeId: currentUserId,
        unsupportedErrorText: l9.msgAttachmentUnsupported,
        upload: uploadStorageFile,
        formatError: (err) => getLocalizedErrorMessage(err, tRef.current),
        setUploadingFile,
        setError,
        setPendingAttachment,
      });
    },
    [currentUserId, l9.msgAttachmentUnsupported],
  );

  const handleRecall = useCallback(
    async (msg: HomeSchoolThreadMessage) => {
      await executeRecallMessageFlow({
        msg,
        confirmRecall: () =>
          confirm({
            title: l9.msgRecallConfirmTitle,
            description: l9.msgRecallConfirmDesc,
            confirmLabel: l9.msgRecallBtn,
            variant: "danger",
          }),
        recallApi: recallMessageApi,
        formatError: (err) => getLocalizedErrorMessage(err, tRef.current),
        setRecallingId,
        setError,
        setMessages,
      });
    },
    [confirm, l9.msgRecallBtn, l9.msgRecallConfirmDesc, l9.msgRecallConfirmTitle],
  );

  const handleTranslate = useCallback(
    async (msg: HomeSchoolThreadMessage, overrideTargetLocale?: Locale) => {
      await executeTranslateMessageFlow({
        msg,
        uiLocale: locale,
        overrideTargetLocale,
        visibleTranslations,
        translateApi: (messageId, targetLocale) =>
          translateMessageApi(messageId, {
            targetLocale,
            ...getActiveProviderRequestConfig(aiSettings),
          }),
        formatError: (err) => getLocalizedErrorMessage(err, tRef.current),
        setTranslatingId,
        setError,
        setVisibleTranslations,
        setMessages,
      });
    },
    [aiSettings, locale, visibleTranslations],
  );

  const handleSend = useCallback(
    async (e: SubmitEvent<HTMLFormElement>) => {
      e.preventDefault();
      await executeSendMessageFlow({
        canSend: Boolean(threadKey),
        subject,
        body,
        pendingAttachment,
        sendMessage: (payload) => sendMessageRef.current(payload),
        formatError: (err) => getLocalizedErrorMessage(err, tRef.current),
        setSending,
        setError,
        onAppended: (message, preview) => {
          setMessages((prev) => {
            const next = [...prev, message];
            prevMsgCountRef.current = next.length;
            return next;
          });
          requestAnimationFrame(() => scrollToBottom("smooth"));
          onMessageSentRef.current?.(message, preview);
        },
        onResetComposer: () => {
          setSubject("");
          setBody("");
          setPendingAttachment(null);
        },
      });
    },
    [body, pendingAttachment, scrollToBottom, subject, threadKey],
  );

  return {
    messages,
    setMessages,
    loadingMessages,
    refreshing,
    subject,
    setSubject,
    body,
    setBody,
    pendingAttachment,
    setPendingAttachment,
    uploadingFile,
    sending,
    error,
    setError,
    recallingId,
    translatingId,
    visibleTranslations,
    lightboxUrl,
    setLightboxUrl,
    messagesContainerRef,
    scrollToBottom,
    isNearBottom,
    resetThreadState,
    loadMessages,
    handleManualRefresh,
    handleAttachFile,
    handleRecall,
    handleTranslate,
    handleSend,
  };
}

export function applyHomeSchoolDraftFields(
  values: Record<string, unknown>,
  setSubject: (value: string) => void,
  setBody: (value: string) => void,
): void {
  if (typeof values.subject === "string" && values.subject.trim()) {
    setSubject(values.subject.trim());
  }
  if (typeof values.body === "string" && values.body.trim()) {
    setBody(values.body.trim());
  }
}
