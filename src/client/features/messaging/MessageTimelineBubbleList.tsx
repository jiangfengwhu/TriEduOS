import type { ReactNode } from "react";
import type { HomeSchoolThreadMessage } from "@shared/types";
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

export interface MessageTimelineBubbleListProps {
  messages: HomeSchoolThreadMessage[];
  isMine: (msg: HomeSchoolThreadMessage) => boolean;
  voiceTestIdPrefix: string;
  formatDate: (value?: string | null) => string;
  onRecall: (messageId: string) => void | Promise<void>;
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
                            </>
                          )}

                          {showSenderHeader ? (
                            mine && !msg.isRecalled ? (
                              <div className="flex justify-end">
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
                              </div>
                            ) : null
                          ) : (
                            <div className="flex items-center justify-between gap-3 text-xs text-ink-muted">
                              <span>{formatDate(msg.createdAt)}</span>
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
