import { useState, type ReactNode } from "react";
import { Download, FileText, Languages, Loader2 } from "lucide-react";
import type { HomeSchoolThreadMessage, Locale } from "@shared/types";
import { buildStorageDownloadUrl } from "@/api";
import { Bubble, BubbleContent, BubbleGroup } from "@/components/ui/bubble";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from "@/components/ui/message-scroller";
import { VoiceAudioBubble } from "@/features/shared/VoiceAudioBubble";
import { isAudioAttachmentMime } from "@/lib/messaging-utils";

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
  onTranslateMessage?: (msg: HomeSchoolThreadMessage) => void | Promise<void>;
  translationsByMessageId?: Record<string, MessageTranslationViewState>;
  showSenderHeader?: boolean;
  recalledText: string;
  recallIcon: ReactNode;
  recallButtonClassName: string;
  loading?: boolean;
  loadingText?: string;
  emptyText: string;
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
  onTranslateMessage,
  translationsByMessageId,
  showSenderHeader = false,
  recalledText,
  recallIcon,
  recallButtonClassName,
  loading = false,
  loadingText = "正在加载...",
  emptyText,
  wrapperClassName,
  scrollerClassName,
  contentClassName,
  bodyClassName = "whitespace-pre-wrap text-sm",
}: MessageTimelineBubbleListProps) {
  const [previewImage, setPreviewImage] = useState<{ src: string; name: string } | null>(null);

  const scroller = (
    <>
      <MessageScrollerProvider>
        <MessageScroller className={scrollerClassName}>
          <MessageScrollerViewport>
            <MessageScrollerContent className={contentClassName}>
              {loading ? (
                <p className="py-8 text-center text-sm text-ink-muted">{loadingText}</p>
              ) : messages.length === 0 ? (
                <p className="py-8 text-center text-sm text-ink-muted">{emptyText}</p>
              ) : (
                messages.map((msg) => {
                  const mine = isMine(msg);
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

                  const translateButton =
                    onTranslateMessage && hasTranslatableBody ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        disabled={isTranslating}
                        data-testid={`message-translate-btn-${msg.id}`}
                        onClick={() => void onTranslateMessage(msg)}
                        className="h-auto gap-1 px-1 py-0 font-sans text-xs font-normal text-ink-muted hover:bg-transparent hover:text-ink"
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
                              <p className="text-xs font-bold text-ink-muted">
                                {msg.senderName} · {formatDate(msg.createdAt)}
                              </p>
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
                                      setPreviewImage({
                                        src: attachmentInlineUrl,
                                        name: msg.attachmentName?.trim() || "图片附件",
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
                                    <a
                                      href={attachmentDownloadUrl}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      download={msg.attachmentName || undefined}
                                      className="inline-flex shrink-0 items-center gap-1 rounded-sm border border-line-soft bg-paper px-2 py-1 text-xs font-medium text-ink hover:bg-paper-shade"
                                    >
                                      <Download className="size-3" />
                                      <span>下载</span>
                                    </a>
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
                                <div className="flex items-center justify-end gap-2">
                                  {translateButton}
                                  {mine && !msg.isRecalled ? (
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
                              <div className="flex items-center justify-between gap-3 text-xs text-ink-muted">
                                <span>{formatDate(msg.createdAt)}</span>
                                <div className="flex items-center gap-2">
                                  {translateButton}
                                  {mine && !msg.isRecalled ? (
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
                })
              )}
            </MessageScrollerContent>
          </MessageScrollerViewport>
          <MessageScrollerButton />
        </MessageScroller>
      </MessageScrollerProvider>

      <Dialog open={Boolean(previewImage)} onOpenChange={(open) => !open && setPreviewImage(null)}>
        <DialogContent
          className="max-w-3xl"
          data-testid="message-image-preview-dialog"
        >
          <DialogHeader>
            <DialogTitle className="truncate font-hand text-base">
              {previewImage?.name || "图片预览"}
            </DialogTitle>
          </DialogHeader>
          {previewImage ? (
            <div className="flex flex-col items-center gap-3">
              <img
                src={previewImage.src}
                alt={previewImage.name}
                className="max-h-[70vh] w-auto rounded-sm border border-line-soft object-contain"
              />
              <a
                href={previewImage.src}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 text-xs text-ink-you underline underline-offset-2"
              >
                <Download className="size-3.5" />
                <span>在新窗口查看原图</span>
              </a>
            </div>
          ) : null}
        </DialogContent>
      </Dialog>
    </>
  );

  if (wrapperClassName) {
    return <div className={wrapperClassName}>{scroller}</div>;
  }

  return scroller;
}
