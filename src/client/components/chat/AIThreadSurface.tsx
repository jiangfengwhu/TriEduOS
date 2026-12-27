import {
  AssistantRuntimeProvider,
  AuiIf,
  ComposerPrimitive,
  getExternalStoreMessages,
  MessagePrimitive,
  ThreadPrimitive,
  useAuiState,
  type AssistantRuntime,
  type ThreadMessage,
} from "@assistant-ui/react";
import { ArrowDown, CornerDownLeft, Square } from "lucide-react";
import {
  type ReactNode,
  type RefObject,
  type UIEventHandler,
} from "react";
import { cn } from "../../lib/utils";
import { Paper } from "../looseleaf";
import { RichContentRenderer } from "../ui/RichContentRenderer";

export interface AIThreadMessageRenderContext {
  message: ThreadMessage;
  externalMessages: readonly unknown[];
  isRunning: boolean;
}

export interface AIThreadSurfaceProps {
  runtime: AssistantRuntime;
  variant?: "inline" | "full";
  className?: string;
  viewportClassName?: string;
  viewportRef?: RefObject<HTMLDivElement | null>;
  onViewportScroll?: UIEventHandler<HTMLDivElement>;
  dataTestId?: string;
  ariaLabel?: string;
  emptySlot?: ReactNode;
  beforeMessagesSlot?: ReactNode;
  afterMessagesSlot?: ReactNode;
  runningIndicator?: ReactNode;
  renderUserMessage?: (ctx: AIThreadMessageRenderContext) => ReactNode;
  renderAssistantMessage?: (ctx: AIThreadMessageRenderContext) => ReactNode;
  showScrollToBottom?: boolean;
  scrollToBottomLabel?: string;
  showComposer?: boolean;
  composerPlaceholder?: string;
  composerSendLabel?: string;
  composerCancelLabel?: string;
  composerInputId?: string;
  composerInputRef?: RefObject<HTMLTextAreaElement | null>;
  composerInputTestId?: string;
  composerSendTestId?: string;
  composerCancelTestId?: string;
  composerDisabled?: boolean;
  composerTopSlot?: ReactNode;
  composerFooterSlot?: ReactNode;
  customComposerSlot?: ReactNode;
}

function extractMessagePlainText(message: ThreadMessage): string {
  const parts = Array.isArray(message.content) ? message.content : [];
  return parts
    .filter((p): p is { type: "text"; text: string } => p.type === "text" && typeof p.text === "string")
    .map((p) => p.text)
    .join("\n")
    .trim();
}

function DefaultUserMessage({ compact }: { compact: boolean }) {
  const message = useAuiState((s) => s.message);
  const text = extractMessagePlainText(message);
  if (!text) return null;
  return (
    <div className="flex justify-end">
      <Paper
        variant="plain"
        elevation="flat"
        className={cn(
          "max-w-[85%] rounded-2xl border-[var(--role-primary-hover)] bg-[var(--role-primary)] text-[var(--role-primary-ink)]",
          compact ? "px-3 py-1.5 text-xs" : "px-4 py-2.5 text-sm leading-relaxed",
        )}
      >
        <RichContentRenderer content={text} inverted compact={compact} />
      </Paper>
    </div>
  );
}

function DefaultAssistantMessage({ compact }: { compact: boolean }) {
  const message = useAuiState((s) => s.message);
  const text = extractMessagePlainText(message);
  if (!text) return null;
  return (
    <div className="flex justify-start">
      <Paper
        variant="plain"
        elevation="card"
        className={cn(
          "max-w-[92%] text-[var(--ink-primary)]",
          compact ? "px-3 py-2 text-xs leading-relaxed" : "px-4 py-3 text-sm leading-relaxed",
        )}
      >
        <RichContentRenderer content={text} compact={compact} />
      </Paper>
    </div>
  );
}

/**
 * Shared `@assistant-ui/react` thread surface built on `ThreadPrimitive`, `MessagePrimitive`,
 * and `ComposerPrimitive`.
 * - Adapts seamlessly to both compact inline contextual AI (`InlineContextualAgentBar`)
 *   and full-height Socratic tutoring (`SocraticTutorPanel`).
 * - Uses 100% semantic dual-theme matte CSS tokens (Day `#F8F7F4`/`#FFFFFF` & Dark Obsidian `#09090B`).
 */
function AIThreadMessageItem({
  isInline,
  renderUserMessage,
  renderAssistantMessage,
}: {
  isInline: boolean;
  renderUserMessage?: (ctx: AIThreadMessageRenderContext) => ReactNode;
  renderAssistantMessage?: (ctx: AIThreadMessageRenderContext) => ReactNode;
}) {
  const message = useAuiState((s) => s.message);
  const isRunning = useAuiState((s) => s.thread.isRunning);
  const externalMessages = getExternalStoreMessages(message);

  if (message.role === "user") {
    const rendered = renderUserMessage ? (
      renderUserMessage({ message, externalMessages, isRunning })
    ) : (
      <DefaultUserMessage compact={isInline} />
    );
    if (rendered === null || rendered === undefined) return null;
    return (
      <MessagePrimitive.Root data-role="user" className="w-full">
        {rendered}
      </MessagePrimitive.Root>
    );
  }

  if (message.role === "assistant") {
    const rendered = renderAssistantMessage ? (
      renderAssistantMessage({ message, externalMessages, isRunning })
    ) : (
      <DefaultAssistantMessage compact={isInline} />
    );
    if (rendered === null || rendered === undefined) return null;
    return (
      <MessagePrimitive.Root data-role="assistant" className="w-full">
        {rendered}
      </MessagePrimitive.Root>
    );
  }

  return null;
}

export function AIThreadSurface({
  runtime,
  variant = "full",
  className,
  viewportClassName,
  viewportRef,
  onViewportScroll,
  dataTestId = "ai-thread-surface",
  ariaLabel,
  emptySlot,
  beforeMessagesSlot,
  afterMessagesSlot,
  runningIndicator,
  renderUserMessage,
  renderAssistantMessage,
  showScrollToBottom = false,
  scrollToBottomLabel = "回到底部",
  showComposer = true,
  composerPlaceholder = "输入问题或指令…",
  composerSendLabel = "发送",
  composerCancelLabel = "停止",
  composerInputId,
  composerInputRef,
  composerInputTestId,
  composerSendTestId,
  composerCancelTestId,
  composerDisabled = false,
  composerTopSlot,
  composerFooterSlot,
  customComposerSlot,
}: AIThreadSurfaceProps) {
  const isInline = variant === "inline";

  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <ThreadPrimitive.Root
        data-testid={dataTestId}
        data-ai-thread-variant={variant}
        aria-label={ariaLabel}
        className={cn("relative flex min-h-0 flex-1 flex-col", className)}
      >
        <ThreadPrimitive.Viewport
          ref={viewportRef}
          onScroll={onViewportScroll}
          autoScroll
          className={cn(
            isInline
              ? "space-y-2.5"
              : "min-h-0 flex-1 space-y-3.5 overflow-y-auto p-3.5 sm:p-4",
            viewportClassName,
          )}
        >
          {beforeMessagesSlot}

          {emptySlot && (
            <AuiIf condition={(s) => s.thread.isEmpty}>{emptySlot}</AuiIf>
          )}

          <ThreadPrimitive.Messages>
            {() => (
              <AIThreadMessageItem
                isInline={isInline}
                renderUserMessage={renderUserMessage}
                renderAssistantMessage={renderAssistantMessage}
              />
            )}
          </ThreadPrimitive.Messages>

          {runningIndicator && (
            <AuiIf condition={(s) => s.thread.isRunning}>{runningIndicator}</AuiIf>
          )}

          {afterMessagesSlot}

          {showScrollToBottom && (
            <div className="pointer-events-none sticky bottom-2 flex justify-center">
              <ThreadPrimitive.ScrollToBottom
                aria-label={scrollToBottomLabel}
                className="pointer-events-auto inline-flex items-center gap-1 rounded-full border border-[var(--surface-border)] bg-[var(--surface-elevated)] px-3 py-1 text-xs font-medium text-[var(--ink-secondary)] shadow-[var(--shadow-card)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] disabled:hidden"
              >
                <ArrowDown className="h-3 w-3" aria-hidden="true" />
                <span>{scrollToBottomLabel}</span>
              </ThreadPrimitive.ScrollToBottom>
            </div>
          )}
        </ThreadPrimitive.Viewport>

        {customComposerSlot ? (
          customComposerSlot
        ) : showComposer ? (
          <div className={cn(isInline ? "mt-2.5" : "border-t border-[var(--surface-border)] p-3")}>
            {composerTopSlot}
            <ComposerPrimitive.Root
              className={cn(
                "flex items-center gap-2",
                !isInline &&
                  "rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-input)] p-2 focus-within:border-[var(--surface-border-focus)]",
              )}
            >
              {composerInputId && (
                <label htmlFor={composerInputId} className="sr-only">
                  {composerPlaceholder}
                </label>
              )}
              <ComposerPrimitive.Input
                ref={composerInputRef}
                id={composerInputId}
                data-testid={composerInputTestId}
                rows={1}
                disabled={composerDisabled}
                placeholder={composerPlaceholder}
                className={cn(
                  "min-w-0 flex-1 resize-none bg-[var(--surface-input)] text-xs text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] transition-colors focus-visible:outline-none disabled:opacity-60",
                  isInline
                    ? "rounded-xl border border-[var(--surface-border)] px-3 py-1.5 focus:border-[var(--role-border)] focus:bg-[var(--surface-input-focus)]"
                    : "max-h-36 bg-transparent px-2 py-1.5 text-sm",
                )}
              />
              <AuiIf condition={(s) => s.thread.isRunning}>
                <ComposerPrimitive.Cancel
                  data-testid={composerCancelTestId}
                  className="inline-flex shrink-0 items-center gap-1 rounded-xl border border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] px-3 py-1.5 text-xs font-semibold text-[var(--tone-danger-ink)] transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                >
                  <Square className="h-3 w-3" aria-hidden="true" />
                  <span>{composerCancelLabel}</span>
                </ComposerPrimitive.Cancel>
              </AuiIf>
              <AuiIf condition={(s) => !s.thread.isRunning}>
                <ComposerPrimitive.Send
                  data-testid={composerSendTestId}
                  className="inline-flex shrink-0 items-center gap-1 rounded-xl bg-[var(--role-primary)] px-3 py-1.5 text-xs font-semibold text-[var(--role-primary-ink)] transition-colors hover:bg-[var(--role-primary-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <CornerDownLeft className="h-3 w-3" aria-hidden="true" />
                  <span>{composerSendLabel}</span>
                </ComposerPrimitive.Send>
              </AuiIf>
            </ComposerPrimitive.Root>
            {composerFooterSlot}
          </div>
        ) : null}
      </ThreadPrimitive.Root>
    </AssistantRuntimeProvider>
  );
}
