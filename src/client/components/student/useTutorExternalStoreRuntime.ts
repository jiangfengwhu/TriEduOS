import {
  useExternalStoreRuntime,
  type AppendMessage,
  type AssistantRuntime,
  type ExternalStoreAdapter,
  type ThreadMessageLike,
} from "@assistant-ui/react";
import { useMemo } from "react";
import type { TutorMessageItem, TutorSessionItem } from "../../../shared/types";
import { toAttachmentPayloads, type ChatImageAttachment } from "../../lib/chat-attachments";

export interface TutorExternalMessage extends TutorMessageItem {
  optimistic?: boolean;
  failed?: boolean;
  requestHint?: boolean;
  streaming?: boolean;
  stopped?: boolean;
  pendingAttachments?: ChatImageAttachment[];
}

export function convertTutorExternalMessage(msg: TutorExternalMessage): ThreadMessageLike {
  const parts: Array<{ type: "text"; text: string } | { type: "image"; image: string }> = [];

  const attachments =
    msg.attachments && msg.attachments.length > 0
      ? msg.attachments
      : msg.pendingAttachments && msg.pendingAttachments.length > 0
        ? toAttachmentPayloads(msg.pendingAttachments)
        : [];

  for (const att of attachments) {
    if (typeof att.dataUrl === "string" && att.dataUrl.trim()) {
      parts.push({ type: "image", image: att.dataUrl });
    }
  }

  parts.push({
    type: "text",
    text: msg.content ?? "",
  });

  const createdAt = msg.createdAt ? new Date(msg.createdAt) : new Date();

  if (msg.role === "user") {
    return {
      id: msg.id,
      role: "user",
      createdAt,
      content: parts,
      metadata: {
        custom: {
          failed: Boolean(msg.failed),
          optimistic: Boolean(msg.optimistic),
          requestHint: Boolean(msg.requestHint),
        },
      },
    };
  }

  const status: ThreadMessageLike["status"] = msg.streaming
    ? { type: "running" }
    : msg.stopped
      ? { type: "incomplete", reason: "cancelled" }
      : { type: "complete", reason: "stop" };

  return {
    id: msg.id,
    role: "assistant",
    createdAt,
    content: parts,
    status,
    metadata: {
      custom: {
        hintLevel: msg.hintLevel ?? 0,
        stopped: Boolean(msg.stopped),
      },
    },
  };
}

export interface UseTutorExternalStoreRuntimeOptions {
  messages: readonly TutorExternalMessage[];
  sessions: readonly TutorSessionItem[];
  activeSessionId: string | null;
  sending: boolean;
  loadingSession: boolean;
  onSendText: (text: string) => Promise<void>;
  onStop: () => void;
  onSelectSession: (sessionId: string) => Promise<void>;
  onNewSession: () => void;
  onDeleteSession?: (sessionId: string) => Promise<void>;
}

/**
 * Isomorphic `@assistant-ui/react` ExternalStoreRuntime adapter for `SocraticTutorPanel`,
 * keeping Go `/api/tutor/*` SSE streaming, Socratic scaffolding, and image attachments zero-change.
 */
export function useTutorExternalStoreRuntime({
  messages,
  sessions,
  activeSessionId,
  sending,
  loadingSession,
  onSendText,
  onStop,
  onSelectSession,
  onNewSession,
  onDeleteSession,
}: UseTutorExternalStoreRuntimeOptions): AssistantRuntime {
  const adapter: ExternalStoreAdapter<TutorExternalMessage> = useMemo(
    () => ({
      messages,
      isRunning: sending,
      isLoading: loadingSession,
      convertMessage: convertTutorExternalMessage,
      onNew: async (appendMessage: AppendMessage) => {
        const text = appendMessage.content
          .filter((part): part is { type: "text"; text: string } => part.type === "text")
          .map((part) => part.text)
          .join("\n")
          .trim();
        if (text) {
          await onSendText(text);
        }
      },
      onCancel: async () => {
        onStop();
      },
      adapters: {
        threadList: {
          threadId: activeSessionId ?? undefined,
          threads: sessions.map((s) => ({
            id: s.id,
            status: "regular" as const,
            title: s.title,
          })),
          onSwitchToNewThread: () => {
            onNewSession();
          },
          onSwitchToThread: async (threadId: string) => {
            await onSelectSession(threadId);
          },
          onDelete: onDeleteSession
            ? async (threadId: string) => {
                await onDeleteSession(threadId);
              }
            : undefined,
        },
      },
    }),
    [
      messages,
      sending,
      loadingSession,
      onSendText,
      onStop,
      activeSessionId,
      sessions,
      onNewSession,
      onSelectSession,
      onDeleteSession,
    ],
  );

  return useExternalStoreRuntime(adapter);
}
