import type {
  AgentCardPreviewEvent,
  AgentCitationItem,
  AgentResultCard,
} from "@shared/types";

const TERMINAL_OR_PAUSED_RUN_STATUSES = new Set([
  "completed",
  "failed",
  "cancelled",
  "timed_out",
  "awaiting_confirmation",
]);

export function isAgentRunTerminalOrPausedStatus(status?: string | null): boolean {
  return Boolean(status && TERMINAL_OR_PAUSED_RUN_STATUSES.has(status));
}

function resolvePreviewKey(card: AgentResultCard): string {
  const previewId = typeof card.previewId === "string" ? card.previewId.trim() : "";
  if (previewId) return previewId;
  const cardId = typeof card.cardId === "string" ? card.cardId.trim() : "";
  return cardId;
}

export function cardPreviewToResultCard(preview: AgentCardPreviewEvent): AgentResultCard {
  const baseCard: AgentResultCard = preview.card ? { ...preview.card } : {};
  const previewId =
    preview.previewId?.trim() ||
    (preview.toolCallId?.trim() ? `preview_${preview.toolCallId.trim()}` : undefined);

  const resolvedStatus =
    preview.status === "error"
      ? "error"
      : baseCard.status ?? (preview.status === "ready" ? "ok" : preview.status);

  return {
    ...baseCard,
    cardId: baseCard.cardId || previewId,
    previewId,
    isPreview: preview.status !== "ready" || !preview.card,
    previewStatus: preview.status,
    ...(typeof preview.progress === "number" ? { previewProgress: preview.progress } : {}),
    ...(preview.toolCallId ? { toolCallId: preview.toolCallId } : {}),
    ...(preview.toolName ? { toolName: preview.toolName } : {}),
    cardType: preview.cardType ?? baseCard.cardType,
    uiComponent: preview.uiComponent ?? baseCard.uiComponent,
    title: preview.title ?? baseCard.title,
    summary: preview.summary ?? baseCard.summary,
    status: resolvedStatus,
    ...(preview.metrics !== undefined ? { metrics: preview.metrics } : {}),
    ...(preview.items !== undefined ? { items: preview.items } : {}),
    ...(preview.uiPayload !== undefined ? { uiPayload: preview.uiPayload } : {}),
  };
}

/**
 * 按 previewId 幂等合并渐进式 card_preview 到当前卡片列表。
 * 若已存在同 previewId 卡片则原地更新（并保留未被新事件覆盖的既有字段），否则追加。
 */
export function mergeCardPreviewIntoResultCards(
  existing: readonly AgentResultCard[],
  preview: AgentCardPreviewEvent,
): AgentResultCard[] {
  const nextCard = cardPreviewToResultCard(preview);
  const targetKey = resolvePreviewKey(nextCard);
  if (!targetKey) {
    return [...existing, nextCard];
  }

  const idx = existing.findIndex((card) => {
    const k = resolvePreviewKey(card);
    return k === targetKey || (nextCard.cardId && card.cardId === nextCard.cardId);
  });

  if (idx === -1) {
    return [...existing, nextCard];
  }

  const prevCard = existing[idx];
  const merged: AgentResultCard = {
    ...prevCard,
    ...nextCard,
    metrics: nextCard.metrics ?? prevCard.metrics,
    items: nextCard.items ?? prevCard.items,
    uiPayload: nextCard.uiPayload ?? prevCard.uiPayload,
    title: nextCard.title || prevCard.title,
    summary: nextCard.summary || prevCard.summary,
  };

  const out = existing.slice();
  out[idx] = merged;
  return out;
}

/**
 * 当服务端持久化 resultCards 到达（snapshot/sync）时，平滑替换预览态卡片。
 * 终态/暂停态以权威持久化卡片为准；运行中若仍有未落库的活跃预览卡片则保留在末尾。
 */
export function reconcilePersistedResultCards(
  existing: readonly AgentResultCard[],
  persisted: readonly AgentResultCard[],
  runStatus?: string | null,
): AgentResultCard[] {
  if (persisted.length === 0) {
    return existing.length > 0 ? [...existing] : [];
  }
  if (isAgentRunTerminalOrPausedStatus(runStatus)) {
    return [...persisted];
  }

  const persistedIds = new Set<string>();
  const persistedToolCallIds = new Set<string>();
  for (const card of persisted) {
    if (typeof card.cardId === "string" && card.cardId.trim()) {
      persistedIds.add(card.cardId.trim());
    }
    if (typeof card.toolCallId === "string" && card.toolCallId.trim()) {
      persistedToolCallIds.add(card.toolCallId.trim());
    }
  }

  const remainingActivePreviews = existing.filter((card) => {
    if (card.isPreview !== true) return false;
    if (card.previewStatus === "ready") return false;
    const cardId = typeof card.cardId === "string" ? card.cardId.trim() : "";
    const previewId = typeof card.previewId === "string" ? card.previewId.trim() : "";
    const toolCallId = typeof card.toolCallId === "string" ? card.toolCallId.trim() : "";
    if (cardId && persistedIds.has(cardId)) return false;
    if (previewId && persistedIds.has(previewId)) return false;
    if (toolCallId && persistedToolCallIds.has(toolCallId)) return false;
    return true;
  });

  if (remainingActivePreviews.length === 0) {
    return [...persisted];
  }
  return [...persisted, ...remainingActivePreviews];
}

function getCitationEntityKey(citation: AgentCitationItem): string {
  const entityType = (citation.entityType || "").trim().toLowerCase();
  const entityId = (citation.entityId || "").trim();
  if (entityType && entityId) {
    return `${entityType}::${entityId}`;
  }
  return "";
}

/**
 * 按 citationId 与 entityType::entityId 对来源引用进行幂等去重合并。
 */
export function mergeAgentCitations(
  existing: readonly AgentCitationItem[],
  incoming: readonly AgentCitationItem[],
): AgentCitationItem[] {
  if (incoming.length === 0) {
    return existing as AgentCitationItem[];
  }
  const seenIds = new Set<string>();
  const seenEntityKeys = new Set<string>();

  for (const item of existing) {
    const cid = (item.citationId || "").trim();
    if (cid) seenIds.add(cid);
    const eKey = getCitationEntityKey(item);
    if (eKey) seenEntityKeys.add(eKey);
  }

  const toAppend: AgentCitationItem[] = [];
  for (const item of incoming) {
    const cid = (item.citationId || "").trim();
    const eKey = getCitationEntityKey(item);
    if ((cid && seenIds.has(cid)) || (eKey && seenEntityKeys.has(eKey))) {
      continue;
    }
    if (cid) seenIds.add(cid);
    if (eKey) seenEntityKeys.add(eKey);
    toAppend.push(item);
  }

  if (toAppend.length === 0) {
    return existing as AgentCitationItem[];
  }
  return [...existing, ...toAppend];
}
