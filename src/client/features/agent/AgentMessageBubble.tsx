import type { ReactNode } from "react";
import type {
  AgentCitationItem,
  AgentContextPayload,
  AgentResultCard,
  AgentRunStepItem,
  WorkspaceRole,
} from "@shared/types";
import { Bubble, BubbleContent, BubbleGroup } from "@/components/ui/bubble";
import { RichMarkdownMath } from "@/components/ui/rich-markdown-math";
import {
  dispatchCitationNavigation,
  extractRunSources,
  type AgentSourcePillItem,
} from "./agentCitations";
import { AgentSourcesBar } from "./AgentSourcesBar";

export interface AgentMessageBubbleProps {
  role: "user" | "assistant";
  content: string;
  placeholder?: string;
  workspaceRole?: WorkspaceRole;
  studentId?: string | null;
  sources?: readonly AgentSourcePillItem[];
  citations?: readonly AgentCitationItem[];
  steps?: readonly AgentRunStepItem[];
  resultCards?: readonly AgentResultCard[];
  agentContext?: AgentContextPayload | null;
  onSelectSource?: (source: AgentSourcePillItem) => boolean | void;
  footer?: ReactNode;
  contentClassName?: string;
}

/**
 * 共享 AI 助教消息气泡渲染层（零耦合 InlineContextualAgentBar / AppShell）。
 * 供「全局个人助手」与学生端 `StudentTutorView` 等所有对话容器直接复用，
 * 自动在助教消息底部渲染结构化引用溯源胶囊与点击深链跳转。
 */
export function AgentMessageBubble({
  role,
  content,
  placeholder = "正在结合当前活页上下文思考...",
  workspaceRole = "teacher",
  studentId,
  sources,
  citations,
  steps,
  resultCards,
  agentContext,
  onSelectSource,
  footer,
  contentClassName,
}: AgentMessageBubbleProps) {
  const isUser = role === "user";

  const resolvedSources: readonly AgentSourcePillItem[] = isUser
    ? []
    : sources
      ? sources
      : extractRunSources({
          citations,
          steps,
          resultCards,
          agentContext,
          role: workspaceRole,
        });

  const handleSelectSource = (source: AgentSourcePillItem) => {
    dispatchCitationNavigation({
      source,
      role: workspaceRole,
      activeStudentId: studentId,
      onSelectSource,
    });
  };

  return (
    <BubbleGroup>
      <Bubble
        align={isUser ? "end" : "start"}
        variant={isUser ? "secondary" : "tinted"}
        shape={isUser ? "cloud" : "note"}
      >
        <BubbleContent className={contentClassName}>
          {!isUser && content.trim().length > 0 ? (
            <RichMarkdownMath content={content} />
          ) : (
            <div className="whitespace-pre-wrap">{content || placeholder}</div>
          )}
          {!isUser && resolvedSources.length > 0 ? (
            <AgentSourcesBar sources={resolvedSources} onSelectSource={handleSelectSource} />
          ) : null}
          {footer}
        </BubbleContent>
      </Bubble>
    </BubbleGroup>
  );
}
