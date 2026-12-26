import type { AgentFocusedEntity, WorkspaceRole } from "../../../shared/types";
import { InlineContextualAgentBar } from "./InlineContextualAgentBar";

interface AgentQuickLaunchCardProps {
  role: WorkspaceRole;
  title: string;
  subtitle: string;
  quickPrompts: string[];
  transientEntity?: AgentFocusedEntity;
  testId?: string;
}

/**
 * 向后兼容的快捷上下文 AI 卡片：
 * 底层已升级为原位展开的 InlineContextualAgentBar，不再弹出全局对话抽屉。
 */
export function AgentQuickLaunchCard({
  role,
  title,
  subtitle,
  quickPrompts,
  transientEntity,
  testId = "agent-quick-launch-card",
}: AgentQuickLaunchCardProps) {
  return (
    <InlineContextualAgentBar
      slotId={testId}
      role={role}
      title={title}
      subtitle={subtitle}
      actions={quickPrompts.map((prompt, idx) => ({
        id: `quick-${idx}`,
        label: prompt,
        prompt,
      }))}
      transientEntity={transientEntity}
      testId={testId}
    />
  );
}
