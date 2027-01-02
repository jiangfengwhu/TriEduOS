import { useCallback, useLayoutEffect, useRef, useState, type ReactNode, type UIEvent } from "react";
import { Check, CheckCheck, Clock, Download, Eye, FileText, History, Languages, Loader2, Send, X } from "lucide-react";
import type { HomeSchoolThreadMessage, Locale } from "@shared/types";
import { buildStorageDownloadUrl } from "@/api";
import { Bubble, BubbleContent, BubbleGroup } from "@/components/ui/bubble";
import { Button } from "@/components/ui/button";
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from "@/components/ui/message-scroller";
import { InAppDocumentPreviewDialog } from "@/features/shared/InAppDocumentPreviewDialog";
import { VoiceAudioBubble } from "@/features/shared/VoiceAudioBubble";
import { isAudioAttachmentMime } from "@/lib/messaging-utils";
import { getScrollBehavior } from "@/lib/scroll-behavior";
import { cn } from "@/lib/utils";

const IMAGE_EXT_RE = /\.(png|jpe?g|gif|webp|bmp|svg|heic|avif)$/i;

export function isImageAttachmentMime(
  mime?: string | null,
  filename?: string | null,
): boolean {
  const normalizedMime = (mime ?? "").split(";")[0].trim().toLowerCase();
  if (normalizedMime.startsWith("image/")) {
    return true;
  }
  const normalizedName = (filename ?? "").trim();
  return normalizedName !== "" && IMAGE_EXT_RE.test(normalizedName);
}

export function formatAttachmentSize(bytes?: number | null): string {
  if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes <= 0) {
    return "";
  }
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function mergeOlderThreadMessages(
  older: HomeSchoolThreadMessage[],
  current: HomeSchoolThreadMessage[],
): HomeSchoolThreadMessage[] {
  if (older.length === 0) return current;
  if (current.length === 0) return older;
  const currentIds = new Set(current.map((msg) => msg.id));
  const seenOlderIds = new Set<string>();
  const uniqueOlder: HomeSchoolThreadMessage[] = [];
  for (const msg of older) {
    if (currentIds.has(msg.id) || seenOlderIds.has(msg.id)) {
      continue;
    }
    seenOlderIds.add(msg.id);
    uniqueOlder.push(msg);
  }
  return uniqueOlder.length === 0 ? current : [...uniqueOlder, ...current];
}

export interface MessageTranslationViewState {
  translatedText: string;
  targetLocale: Locale;
  visible: boolean;
  loading?: boolean;
}

export interface MessageTimelineBubbleListProps {
  messages: HomeSchoolThreadMessage[];
  isMine: (msg: HomeSchoolThreadMessage) => boolean;
  voiceTestIdPrefix: string;
  formatDate: (value?: string | null) => string;
  onRecall: (messageId: string) => void | Promise<void>;
  onCancelScheduled?: (messageId: string) => void | Promise<void>;
  onSendScheduledNow?: (messageId: string) => void | Promise<void>;
  scheduledActionBusyId?: string | null;
  isSandbox?: boolean;
  onTranslateMessage?: (msg: HomeSchoolThreadMessage) => void | Promise<void>;
  translationsByMessageId?: Record<string, MessageTranslationViewState>;
  showSenderHeader?: boolean;
  recalledText: string;
  recallIcon: ReactNode;
  recallButtonClassName: string;
  loading?: boolean;
  loadingText?: string;
  hasMore?: boolean;
  loadingMore?: boolean;
  onLoadMore?: () => void | Promise<void>;
  loadMoreText?: string;
  loadingMoreText?: string;
  loadMoreTestId?: string;
  emptyText: string;
  threadKey?: string | null;
  wrapperClassName?: string;
  scrollerClassName: string;
  contentClassName: string;
  bodyClassName?: string;
}

export function MessageTimelineBubbleList({
  messages,
  isMine,
  voiceTestIdPrefix,
  formatDate,
  onRecall,
  onCancelScheduled,
  onSendScheduledNow,
  scheduledActionBusyId = null,
  isSandbox = false,
  onTranslateMessage,
  translationsByMessageId,
  showSenderHeader = false,
  recalledText,
  recallIcon,
  recallButtonClassName,
  loading = false,
  loadingText = "正在加载...",
  hasMore = false,
  loadingMore = false,
  onLoadMore,
  loadMoreText = "加载更早消息",
  loadingMoreText = "正在加载更早消息...",
  loadMoreTestId = "thread-load-more-btn",
  emptyText,
  threadKey,
  wrapperClassName,
  scrollerClassName,
  contentClassName,
  bodyClassName = "whitespace-pre-wrap text-sm",
}: MessageTimelineBubbleListProps) {
  const [previewAttachment, setPreviewAttachment] = useState<{
    src: string;
    downloadUrl: string;
    name: string;
    mimeType?: string | null;
    sizeBytes?: number | null;
    isImage: boolean;
  } | null>(null);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const lastScrollTopRef = useRef<number>(0);
  const prevThreadKeyRef = useRef<string | null | undefined>(threadKey);
  const initialScrolledForThreadRef = useRef<boolean>(false);
  const prevFirstIdRef = useRef<string | null>(null);
  const prevLastIdRef = useRef<string | null>(null);
  const pendingPrependScrollRef = useRef<{
    scrollHeight: number;
    scrollTop: number;
    firstMessageId: string | null;
  } | null>(null);

  const triggerLoadMore = useCallback(() => {
    if (!hasMore || loadingMore || loading || !onLoadMore) return;
    const viewport = viewportRef.current;
    if (viewport) {
      pendingPrependScrollRef.current = {
        scrollHeight: viewport.scrollHeight,
        scrollTop: viewport.scrollTop,
        firstMessageId: messages[0]?.id ?? null,
      };
    }
    void onLoadMore();
  }, [hasMore, loading, loadingMore, messages, onLoadMore]);

  const handleViewportScroll = useCallback(
    (event: UIEvent<HTMLDivElement>) => {
      const el = event.currentTarget;
      const prevTop = lastScrollTopRef.current;
      const currentTop = el.scrollTop;
      lastScrollTopRef.current = currentTop;

      if (
        hasMore &&
        !loadingMore &&
        !loading &&
        onLoadMore &&
        el.scrollHeight > el.clientHeight &&
        currentTop <= 48 &&
        currentTop < prevTop
      ) {
        triggerLoadMore();
      }
    },
    [hasMore, loading, loadingMore, onLoadMore, triggerLoadMore],
  );

  useLayoutEffect(() => {
    const pending = pendingPrependScrollRef.current;
    const viewport = viewportRef.current;
    if (!pending || !viewport) return;
    const currentFirstId = messages[0]?.id ?? null;
    if (currentFirstId !== pending.firstMessageId) {
      const delta = viewport.scrollHeight - pending.scrollHeight;
      if (delta > 0) {
        viewport.scrollTop = pending.scrollTop + delta;
        lastScrollTopRef.current = viewport.scrollTop;
      }
      pendingPrependScrollRef.current = null;
    } else if (!loadingMore) {
      pendingPrependScrollRef.current = null;
    }
  }, [messages, loadingMore]);

  useLayoutEffect(() => {
    if (prevThreadKeyRef.current !== threadKey) {
      prevThreadKeyRef.current = threadKey;
      initialScrolledForThreadRef.current = false;
      prevFirstIdRef.current = null;
      prevLastIdRef.current = null;
    }

    if (loading) {
      initialScrolledForThreadRef.current = false;
      return;
    }
    if (messages.length === 0) {
      return;
    }

    const viewport = viewportRef.current;
    const firstId = messages[0]?.id ?? null;
    const lastMsg = messages[messages.length - 1] ?? null;
    const lastId = lastMsg?.id ?? null;

    const scrollViewportToBottom = (usePreferredBehavior: boolean) => {
      const el = viewportRef.current;
      if (!el) return;
      const targetTop = Math.max(0, el.scrollHeight - el.clientHeight);
      if (usePreferredBehavior && typeof el.scrollTo === "function") {
        el.scrollTo({ top: targetTop, behavior: getScrollBehavior(el) });
      } else {
        el.scrollTop = targetTop;
      }
      lastScrollTopRef.current = targetTop;
    };

    let rafId: number | null = null;
    let rafId2: number | null = null;

    if (!initialScrolledForThreadRef.current) {
      initialScrolledForThreadRef.current = true;
      if (viewport) {
        scrollViewportToBottom(false);
        if (typeof window !== "undefined") {
          rafId = window.requestAnimationFrame(() => {
            scrollViewportToBottom(false);
            rafId2 = window.requestAnimationFrame(() => {
              scrollViewportToBottom(false);
            });
          });
        }
      }
    } else if (
      lastId &&
      lastId !== prevLastIdRef.current &&
      (prevFirstIdRef.current === null || firstId === prevFirstIdRef.current)
    ) {
      if (lastMsg && isMine(lastMsg)) {
        scrollViewportToBottom(true);
      }
    }

    prevFirstIdRef.current = firstId;
    prevLastIdRef.current = lastId;

    return () => {
      if (rafId !== null && typeof window !== "undefined") {
        window.cancelAnimationFrame(rafId);
      }
      if (rafId2 !== null && typeof window !== "undefined") {
        window.cancelAnimationFrame(rafId2);
      }
    };
  }, [isMine, loading, messages, threadKey]);

  const scroller = (
    <>
      <MessageScrollerProvider autoScroll scrollEdgeThreshold={64}>
        <MessageScroller className={scrollerClassName}>
          <MessageScrollerViewport ref={viewportRef} onScroll={handleViewportScroll}>
            <MessageScrollerContent className={cn(contentClassName, "pb-12")}>
              {loading ? (
                <div
                  role="status"
                  aria-live="polite"
                  data-testid="thread-messages-loading"
                  className="flex items-center justify-center gap-2 py-10 text-sm text-ink-muted"
                >
                  <Loader2 className="size-4 animate-spin text-ink-muted" />
                  <span>{loadingText}</span>
                </div>
              ) : messages.length === 0 ? (
                <p className="py-8 text-center text-sm text-ink-muted">{emptyText}</p>
              ) : (
                <>
                  {hasMore && onLoadMore ? (
                    <div className="flex justify-center pb-1">
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost"
                        disabled={loadingMore}
                        data-testid={loadMoreTestId}
                        onClick={triggerLoadMore}
                        className="h-7 gap-1.5 rounded-full border border-line-soft bg-paper/85 px-3 text-xs font-normal text-ink-muted hover:bg-paper hover:text-ink"
                      >
                        {loadingMore ? (
                          <Loader2 className="size-3 animate-spin" />
                        ) : (
                          <History className="size-3" />
                        )}
                        <span>{loadingMore ? loadingMoreText : loadMoreText}</span>
                      </Button>
                    </div>
                  ) : null}
                  {messages.map((msg) => {
                  const mine = isMine(msg);
                  const isScheduled =
                    mine && !msg.isRecalled && msg.deliveryStatus === "scheduled";
                  const scheduledActionBusy = scheduledActionBusyId === msg.id;
                  const hasAttachment = !msg.isRecalled && Boolean(msg.attachmentKey);
                  const isVoiceMessage =
                    hasAttachment && isAudioAttachmentMime(msg.attachmentMime, msg.attachmentName);
                  const isImageMessage =
                    hasAttachment &&
                    !isVoiceMessage &&
                    isImageAttachmentMime(msg.attachmentMime, msg.attachmentName);
                  const isFileMessage = hasAttachment && !isVoiceMessage && !isImageMessage;
                  const attachmentInlineUrl = msg.attachmentKey
                    ? buildStorageDownloadUrl(msg.attachmentKey, "inline")
                    : "";
                  const attachmentDownloadUrl = msg.attachmentKey
                    ? buildStorageDownloadUrl(msg.attachmentKey, "attachment")
                    : "";
                  const readableSize = formatAttachmentSize(msg.attachmentSize);
                  const hasTranslatableBody = !msg.isRecalled && msg.body.trim().length > 0;
                  const translation = translationsByMessageId?.[msg.id];
                  const isTranslating = Boolean(translation?.loading);
                  const showTranslation = Boolean(
                    translation?.visible && translation.translatedText.trim().length > 0,
                  );

                  const showReadReceipt = mine && !msg.isRecalled && !isScheduled;
                  const isRead = Boolean(msg.readAt);
                  const readReceiptIndicator = showReadReceipt ? (
                    <span
                      data-testid={`message-read-receipt-${msg.id}`}
                      data-read-status={isRead ? "read" : "unread"}
                      title={isRead ? `已读于 ${formatDate(msg.readAt)}` : "对方暂未阅读"}
                      className={`inline-flex items-center gap-0.5 text-xs leading-none ${
                        isRead
                          ? "text-emerald-700 dark:text-emerald-400"
                          : "text-ink-muted"
                      }`}
                    >
                      {isRead ? (
                        <CheckCheck className="size-3.5 shrink-0" aria-hidden="true" />
                      ) : (
                        <Check className="size-3.5 shrink-0" aria-hidden="true" />
                      )}
                      <span>{isRead ? "已读" : "未读"}</span>
                    </span>
                  ) : null;

                  const translateButton =
                    onTranslateMessage && hasTranslatableBody ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        disabled={isTranslating}
                        data-testid={`message-translate-btn-${msg.id}`}
                        onClick={() => void onTranslateMessage(msg)}
                        className={`h-auto gap-1 px-1 py-0 font-sans text-xs font-normal hover:bg-transparent hover:text-ink ${
                          mine ? "text-ink-soft dark:text-ink" : "text-ink-muted"
                        }`}
                      >
                        {isTranslating ? (
                          <Loader2 className="size-3 animate-spin" />
                        ) : (
                          <Languages className="size-3" />
                        )}
                        <span>
                          {isTranslating ? "翻译中..." : showTranslation ? "收起译文" : "译文"}
                        </span>
                      </Button>
                    ) : null;

                  return (
                    <MessageScrollerItem key={msg.id}>
                      <BubbleGroup>
                        <Bubble
                          align={mine ? "end" : "start"}
                          variant={mine ? "secondary" : "tinted"}
                          shape={mine ? "cloud" : "note"}
                        >
                          <BubbleContent className="space-y-1.5">
                            {showSenderHeader ? (
                              <p
                                className={`text-xs font-bold ${
                                  mine ? "text-ink-soft dark:text-ink" : "text-ink-muted"
                                }`}
                              >
                                {msg.senderName} · {formatDate(msg.createdAt)}
                              </p>
                            ) : null}

                            {isScheduled ? (
                              <div
                                data-testid={`scheduled-message-badge-${msg.id}`}
                                className="inline-flex flex-wrap items-center gap-1.5 rounded-sm border border-amber-300/80 bg-amber-50/90 px-2 py-0.5 text-xs font-medium text-amber-900 dark:border-amber-700/60 dark:bg-amber-950/50 dark:text-amber-200"
                              >
                                <Clock className="size-3 shrink-0" />
                                <span>
                                  待送达
                                  {msg.scheduledAt
                                    ? ` · 预计 ${formatDate(msg.scheduledAt)} 送达`
                                    : ""}
                                </span>
                              </div>
                            ) : null}

                            {msg.isRecalled ? (
                              <p className="italic text-xs text-ink-muted">{recalledText}</p>
                            ) : (
                              <>
                                {isVoiceMessage && msg.attachmentKey ? (
                                  <VoiceAudioBubble
                                    src={attachmentInlineUrl}
                                    compact
                                    label="语音消息"
                                    testId={`${voiceTestIdPrefix}-${msg.id}`}
                                  />
                                ) : null}
                                {isImageMessage && msg.attachmentKey ? (
                                  <button
                                    type="button"
                                    data-testid={`message-image-attachment-${msg.id}`}
                                    onClick={() =>
                                      setPreviewAttachment({
                                        src: attachmentInlineUrl,
                                        downloadUrl: attachmentDownloadUrl,
                                        name: msg.attachmentName?.trim() || "图片附件",
                                        mimeType: msg.attachmentMime,
                                        sizeBytes: msg.attachmentSize,
                                        isImage: true,
                                      })
                                    }
                                    className="group block max-w-60 overflow-hidden rounded-sm border border-line-soft bg-paper text-left transition-[opacity,transform] hover:opacity-95 active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink"
                                  >
                                    <img
                                      src={attachmentInlineUrl}
                                      alt={msg.attachmentName?.trim() || "消息图片附件"}
                                      loading="lazy"
                                      className="max-h-48 w-full object-cover"
                                    />
                                    {msg.attachmentName ? (
                                      <span className="block truncate border-t border-line-soft px-2 py-1 text-xs text-ink-muted">
                                        {msg.attachmentName}
                                        {readableSize ? ` · ${readableSize}` : ""}
                                      </span>
                                    ) : null}
                                  </button>
                                ) : null}
                                {isFileMessage && msg.attachmentKey ? (
                                  <div
                                    data-testid={`message-file-attachment-${msg.id}`}
                                    className="flex items-center justify-between gap-2.5 rounded-sm border border-line-soft bg-paper/85 px-2.5 py-2 text-xs"
                                  >
                                    <div className="flex min-w-0 items-center gap-2">
                                      <FileText className="size-4 shrink-0 text-ink-you" />
                                      <div className="min-w-0">
                                        <p className="truncate font-medium text-ink">
                                          {msg.attachmentName?.trim() || "附件文件"}
                                        </p>
                                        {readableSize ? (
                                          <p className="text-xs text-ink-muted">{readableSize}</p>
                                        ) : null}
                                      </div>
                                    </div>
                                    <div className="flex shrink-0 items-center gap-1.5">
                                      <button
                                        type="button"
                                        data-testid={`message-file-preview-btn-${msg.id}`}
                                        onClick={() =>
                                          setPreviewAttachment({
                                            src: attachmentInlineUrl,
                                            downloadUrl: attachmentDownloadUrl,
                                            name: msg.attachmentName?.trim() || "附件文件",
                                            mimeType: msg.attachmentMime,
                                            sizeBytes: msg.attachmentSize,
                                            isImage: false,
                                          })
                                        }
                                        className="inline-flex shrink-0 items-center gap-1 rounded-sm border border-line-soft bg-paper px-2 py-1 text-xs font-medium text-ink hover:bg-paper-shade"
                                      >
                                        <Eye className="size-3" />
                                        <span>预览</span>
                                      </button>
                                      <a
                                        href={attachmentDownloadUrl}
                                        download={msg.attachmentName || undefined}
                                        className="inline-flex shrink-0 items-center gap-1 rounded-sm border border-line-soft bg-paper px-2 py-1 text-xs font-medium text-ink hover:bg-paper-shade"
                                      >
                                        <Download className="size-3" />
                                        <span>下载</span>
                                      </a>
                                    </div>
                                  </div>
                                ) : null}
                                {msg.body.trim().length > 0 ? (
                                  <p className={bodyClassName}>{msg.body}</p>
                                ) : null}
                                {showTranslation && translation ? (
                                  <div
                                    data-testid={`message-translation-box-${msg.id}`}
                                    className="rounded-sm border border-line-soft bg-paper-soft/75 px-2.5 py-1.5 text-xs leading-relaxed text-ink-soft"
                                  >
                                    <span className="mr-1.5 font-bold text-ink-muted">
                                      {translation.targetLocale === "en" ? "[EN]" : "[中文]"}
                                    </span>
                                    <span className="whitespace-pre-wrap">
                                      {translation.translatedText}
                                    </span>
                                  </div>
                                ) : null}
                              </>
                            )}

                            {showSenderHeader ? (
                              (mine && !msg.isRecalled) || translateButton ? (
                                <div className="flex flex-wrap items-center justify-end gap-2">
                                  {readReceiptIndicator}
                                  {translateButton}
                                  {isScheduled ? (
                                    <>
                                      {onSendScheduledNow ? (
                                        <Button
                                          type="button"
                                          size="sm"
                                          variant="ghost"
                                          disabled={isSandbox || scheduledActionBusy}
                                          data-testid={`scheduled-message-send-now-${msg.id}`}
                                          className="h-6 gap-1 px-1.5 text-xs text-ink-you hover:text-ink"
                                          onClick={() => void onSendScheduledNow(msg.id)}
                                        >
                                          <Send className="size-3" />
                                          <span>立即发送</span>
                                        </Button>
                                      ) : null}
                                      {onCancelScheduled ? (
                                        <Button
                                          type="button"
                                          size="sm"
                                          variant="ghost"
                                          disabled={isSandbox || scheduledActionBusy}
                                          data-testid={`scheduled-message-cancel-${msg.id}`}
                                          className={recallButtonClassName}
                                          onClick={() => void onCancelScheduled(msg.id)}
                                        >
                                          <X className="size-3" />
                                          <span>取消定时</span>
                                        </Button>
                                      ) : null}
                                    </>
                                  ) : mine && !msg.isRecalled ? (
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="ghost"
                                      className={recallButtonClassName}
                                      onClick={() => void onRecall(msg.id)}
                                    >
                                      {recallIcon}
                                      <span>撤回</span>
                                    </Button>
                                  ) : null}
                                </div>
                              ) : null
                            ) : (
                              <div
                                className={`flex items-center justify-between gap-3 text-xs ${
                                  mine ? "text-ink-soft dark:text-ink" : "text-ink-muted"
                                }`}
                              >
                                <div className="flex items-center gap-2">
                                  <span>{formatDate(msg.createdAt)}</span>
                                  {readReceiptIndicator}
                                </div>
                                <div className="flex items-center gap-2">
                                  {translateButton}
                                  {isScheduled ? (
                                    <>
                                      {onSendScheduledNow ? (
                                        <Button
                                          type="button"
                                          variant="ghost"
                                          size="sm"
                                          disabled={isSandbox || scheduledActionBusy}
                                          data-testid={`scheduled-message-send-now-${msg.id}`}
                                          onClick={() => void onSendScheduledNow(msg.id)}
                                          className="h-6 gap-1 px-1.5 text-xs text-ink-you hover:text-ink"
                                        >
                                          <Send className="size-3" />
                                          <span>立即发送</span>
                                        </Button>
                                      ) : null}
                                      {onCancelScheduled ? (
                                        <Button
                                          type="button"
                                          variant="ghost"
                                          size="sm"
                                          disabled={isSandbox || scheduledActionBusy}
                                          data-testid={`scheduled-message-cancel-${msg.id}`}
                                          onClick={() => void onCancelScheduled(msg.id)}
                                          className={recallButtonClassName}
                                        >
                                          <X className="size-3" />
                                          <span>取消定时</span>
                                        </Button>
                                      ) : null}
                                    </>
                                  ) : mine && !msg.isRecalled ? (
                                    <Button
                                      type="button"
                                      variant="ghost"
                                      size="sm"
                                      onClick={() => void onRecall(msg.id)}
                                      className={recallButtonClassName}
                                    >
                                      {recallIcon}
                                      <span>撤回</span>
                                    </Button>
                                  ) : null}
                                </div>
                              </div>
                            )}
                          </BubbleContent>
                        </Bubble>
                      </BubbleGroup>
                    </MessageScrollerItem>
                  );
                })}
                </>
              )}
            </MessageScrollerContent>
          </MessageScrollerViewport>
          <MessageScrollerButton
            aria-label="回到底部"
            title="回到底部"
            data-testid="message-scroll-to-bottom-btn"
            className="inset-s-auto end-3 bottom-3 translate-x-0 shadow-md"
          />
        </MessageScroller>
      </MessageScrollerProvider>

      <InAppDocumentPreviewDialog
        open={Boolean(previewAttachment)}
        onOpenChange={(open) => {
          if (!open) setPreviewAttachment(null);
        }}
        url={previewAttachment?.src ?? null}
        downloadUrl={previewAttachment?.downloadUrl ?? null}
        title={previewAttachment?.name || "附件预览"}
        filename={previewAttachment?.name}
        mimeType={previewAttachment?.mimeType}
        fileSizeBytes={previewAttachment?.sizeBytes}
        testId={
          previewAttachment?.isImage
            ? "message-image-preview-dialog"
            : "message-attachment-preview-dialog"
        }
      />
    </>
  );

  if (wrapperClassName) {
    return <div className={wrapperClassName}>{scroller}</div>;
  }

  return scroller;
}
