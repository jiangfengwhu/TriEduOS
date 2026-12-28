import type { ReactNode } from "react";
import { Languages, Loader2 } from "lucide-react";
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
import { VoiceAudioBubble } from "@/features/shared/VoiceAudioBubble";
import { isAudioAttachmentMime } from "@/lib/messaging-utils";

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
  const scroller = (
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
                const isVoiceMessage =
                  !msg.isRecalled &&
                  Boolean(msg.attachmentKey) &&
                  isAudioAttachmentMime(msg.attachmentMime, msg.attachmentName);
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
                                  src={buildStorageDownloadUrl(msg.attachmentKey, "inline")}
                                  compact
                                  label="语音消息"
                                  testId={`${voiceTestIdPrefix}-${msg.id}`}
                                />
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
  );

  if (wrapperClassName) {
    return <div className={wrapperClassName}>{scroller}</div>;
  }

  return scroller;
}
