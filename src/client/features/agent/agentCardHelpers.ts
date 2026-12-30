import type {
  AgentResultCard,
  AgentResultCardAction,
  AgentResultCardMetric,
} from "@shared/types";

export type CardActionLockStatus = "invoking" | "completed" | "awaiting_confirmation";

export interface CardActionLockState {
  status: CardActionLockStatus;
  pendingActionId?: string;
  decision?: string;
}

export type CardActionStatesMap = Record<string, CardActionLockState>;

const READ_ONLY_CARD_TOOL_PREFIXES = [
  "query_",
  "get_",
  "list_",
  "fetch_",
  "search_",
  "preview_",
  "analyze_",
  "read_",
  "inspect_",
];

const REPEATABLE_LEARNING_CARD_TOOLS: ReadonlySet<string> = new Set([
  "generate_weak_point_practice",
  "start_or_resume_socratic_tutor",
]);

export function resolveNormalizedCardId(
  card: Pick<AgentResultCard, "cardId">,
  index: number,
  scopePrefix?: string,
): string {
  const explicit = typeof card.cardId === "string" ? card.cardId.trim() : "";
  if (explicit) return explicit;
  const cleanPrefix = typeof scopePrefix === "string" ? scopePrefix.trim() : "";
  return cleanPrefix ? `${cleanPrefix}-genui-card-${index}` : `genui-card-${index}`;
}

export function buildCardActionKey(cardId: string, actionId: string): string {
  return `${cardId}::${actionId}`;
}

export function shouldPersistCardActionLock(action: AgentResultCardAction): boolean {
  if (action.kind !== "invoke_tool") return false;
  const payload =
    action.payload && typeof action.payload === "object" ? action.payload : {};
  const lockPolicy =
    typeof payload.lockPolicy === "string" ? payload.lockPolicy.trim().toLowerCase() : "";
  if (lockPolicy === "repeatable" || payload.repeatable === true) {
    return false;
  }
  const toolName =
    typeof payload.toolName === "string" ? payload.toolName.trim().toLowerCase() : "";
  if (!toolName) return true;
  if (REPEATABLE_LEARNING_CARD_TOOLS.has(toolName)) {
    return false;
  }
  if (READ_ONLY_CARD_TOOL_PREFIXES.some((prefix) => toolName.startsWith(prefix))) {
    return false;
  }
  return true;
}

const LEAVE_STATUS_LABELS: Record<
  string,
  { label: string; variant: "destructive" | "secondary" | "outline" }
> = {
  pending: { label: "待审批", variant: "destructive" },
  awaiting_confirmation: { label: "待确认", variant: "outline" },
  approved: { label: "已批准", variant: "secondary" },
  rejected: { label: "已驳回", variant: "outline" },
  cancelled: { label: "已取消", variant: "outline" },
  canceled: { label: "已取消", variant: "outline" },
  completed: { label: "已处理", variant: "secondary" },
};

export function resolveLeaveStatusDisplay(status: string): {
  label: string;
  variant: "destructive" | "secondary" | "outline";
} {
  const normalized = status.trim().toLowerCase();
  return LEAVE_STATUS_LABELS[normalized] ?? { label: status, variant: "secondary" };
}

export function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export function asArray<T = Record<string, unknown>>(value: unknown): T[] {
  return Array.isArray(value) ? (value as T[]) : [];
}

export function strVal(rec: Record<string, unknown>, key: string, fallback = ""): string {
  const v = rec[key];
  return typeof v === "string" && v.trim() ? v.trim() : fallback;
}

export function numVal(rec: Record<string, unknown>, key: string, fallback = 0): number {
  const v = rec[key];
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() !== "") {
    const parsed = Number(v);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

export function formatMetricValue(metric: AgentResultCardMetric): string {
  if (metric.value === null || metric.value === undefined) return "—";
  const base = String(metric.value);
  return metric.unit ? `${base}${metric.unit}` : base;
}

export function parseEmbeddedActions(raw: unknown): AgentResultCardAction[] {
  if (!Array.isArray(raw)) return [];
  const out: AgentResultCardAction[] = [];
  for (const item of raw) {
    const rec = asRecord(item);
    const id = strVal(rec, "id");
    const label = strVal(rec, "label");
    const kind = strVal(rec, "kind");
    if (id && label && kind) {
      out.push({
        id,
        label,
        kind,
        variant: strVal(rec, "variant") || undefined,
        disabled: typeof rec.disabled === "boolean" ? rec.disabled : undefined,
        payload: asRecord(rec.payload),
      });
    }
  }
  return out;
}

export function parseSingleEmbeddedAction(raw: unknown): AgentResultCardAction | null {
  const rec = asRecord(raw);
  const id = strVal(rec, "id");
  const label = strVal(rec, "label");
  const kind = strVal(rec, "kind");
  if (!id || !label || !kind) return null;
  return {
    id,
    label,
    kind,
    variant: strVal(rec, "variant") || undefined,
    disabled: typeof rec.disabled === "boolean" ? rec.disabled : undefined,
    payload: asRecord(rec.payload),
  };
}
