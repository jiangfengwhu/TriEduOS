import type { AgentResultCard, AgentResultCardItem } from "./types";

export const DEFAULT_MAX_LIST_ITEMS = 20;

export function truncateList<T>(
  items: readonly T[],
  maxItems = DEFAULT_MAX_LIST_ITEMS,
): { items: T[]; totalCount: number; truncated: boolean } {
  const safeMax = Math.max(1, Math.min(100, Math.floor(maxItems)));
  const totalCount = items.length;
  if (totalCount <= safeMax) {
    return {
      items: items.slice(),
      totalCount,
      truncated: false,
    };
  }
  return {
    items: items.slice(0, safeMax),
    totalCount,
    truncated: true,
  };
}

export function createAuditId(): string {
  return `agt_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
}

export function createConfirmationToken(toolName: string): string {
  return `cfm_${toolName}_${crypto.randomUUID().replace(/-/g, "").slice(0, 10)}`;
}

export function buildCompactLlmSummary(card: AgentResultCard): string {
  const parts: string[] = [`[${card.status}] ${card.title}: ${card.summary}`];
  if (card.metrics && card.metrics.length > 0) {
    const metricText = card.metrics
      .slice(0, 6)
      .map((m) => `${m.label}=${m.value}${m.unit ?? ""}`)
      .join(", ");
    parts.push(`Metrics: ${metricText}`);
  }
  if (card.items && card.items.length > 0) {
    const previewItems = card.items
      .slice(0, 5)
      .map((item: AgentResultCardItem) =>
        item.subtitle ? `${item.title} (${item.subtitle})` : item.title,
      )
      .join("; ");
    const extra =
      card.totalCount && card.totalCount > 5
        ? ` (+${card.totalCount - 5} more)`
        : card.items.length > 5
          ? ` (+${card.items.length - 5} more)`
          : "";
    parts.push(`Items: ${previewItems}${extra}`);
  }
  if (card.truncated && card.totalCount !== undefined) {
    parts.push(`Note: list truncated to ${card.items?.length ?? 0} of ${card.totalCount} items.`);
  }
  return parts.join(" | ");
}
