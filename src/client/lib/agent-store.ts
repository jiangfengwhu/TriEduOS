import type {
  AgentContextPayload,
  AgentEditableField,
  AgentFocusedEntity,
  AgentPendingActionItem,
  AgentRunItem,
  AgentRunStepItem,
  NotificationItem,
  ParentAIChatContext,
  WorkspaceRole,
} from "../../shared/types";

export interface AgentContextLayer {
  tabLabel?: string;
  classId?: string;
  className?: string;
  studentId?: string;
  studentName?: string;
  entities?: AgentFocusedEntity[];
  summary?: string;
  parentContext?: ParentAIChatContext;
}

export interface AgentNotificationTarget {
  isAgentNotification: boolean;
  runId?: string;
  actionId?: string;
  sessionId?: string;
  childStudentId?: string | null;
}

/**
 * Strictly isolates sessions and context snapshots by userId + role + scopeId.
 * - Parent role scopes by selectedChildId (prevents cross-child leakage).
 * - Teacher & student roles scope by "default" (or explicit scopeId if provided).
 */
export function buildAgentScopeKey(
  userId: string,
  role: WorkspaceRole,
  scopeId?: string | null,
): string {
  const normalizedScope =
    role === "parent" ? (scopeId?.trim() || "no-child") : (scopeId?.trim() || "default");
  return `${userId}::${role}::${normalizedScope}`;
}

export function getEntityKey(entity: Pick<AgentFocusedEntity, "type" | "id">): string {
  return `${entity.type}:${entity.id}`;
}

/**
 * Merges base workspace context (role, activeTab, selectedChildId) with
 * declarative context layers registered via useAgentContextBridge, applying
 * user detachments and focused-entity selection.
 */
export function buildAgentContextPayload(params: {
  role: WorkspaceRole;
  activeTab: string;
  tabLabel?: string;
  selectedChildId?: string;
  layers: Record<string, AgentContextLayer>;
  detachedKeys?: ReadonlySet<string>;
  focusedEntityKey?: string | null;
}): {
  payload: AgentContextPayload;
  allEntities: AgentFocusedEntity[];
  attachedEntities: AgentFocusedEntity[];
} {
  const { role, activeTab, tabLabel, selectedChildId, layers, detachedKeys, focusedEntityKey } =
    params;

  let resolvedTabLabel = tabLabel;
  let classId: string | undefined;
  let className: string | undefined;
  let studentId: string | undefined = role === "parent" ? selectedChildId : undefined;
  let studentName: string | undefined;
  let summary: string | undefined;
  let parentContext: ParentAIChatContext | undefined;

  const entityMap = new Map<string, AgentFocusedEntity>();

  for (const layer of Object.values(layers)) {
    if (layer.tabLabel) resolvedTabLabel = layer.tabLabel;
    if (layer.classId) classId = layer.classId;
    if (layer.className) className = layer.className;
    if (layer.studentId) studentId = layer.studentId;
    if (layer.studentName) studentName = layer.studentName;
    if (layer.summary) summary = layer.summary;
    if (layer.parentContext) parentContext = layer.parentContext;
    if (layer.entities) {
      for (const ent of layer.entities) {
        if (!ent.id || !ent.label) continue;
        entityMap.set(getEntityKey(ent), ent);
      }
    }
  }

  const allEntities = Array.from(entityMap.values());
  const detached = detachedKeys ?? new Set<string>();

  const attachedEntities = allEntities.filter((ent) => !detached.has(getEntityKey(ent)));

  // Place explicitly focused entity first so backend & UI prioritize it
  if (focusedEntityKey) {
    attachedEntities.sort((a, b) => {
      const aMatch = getEntityKey(a) === focusedEntityKey ? -1 : 0;
      const bMatch = getEntityKey(b) === focusedEntityKey ? -1 : 0;
      return aMatch - bMatch;
    });
  }

  const classDetached = classId ? detached.has(`class:${classId}`) : false;
  const studentDetached = studentId ? detached.has(`student:${studentId}`) : false;

  const payload: AgentContextPayload = {
    role,
    activeTab,
    ...(resolvedTabLabel ? { tabLabel: resolvedTabLabel } : {}),
    ...(!classDetached && classId ? { classId, className } : {}),
    ...(!studentDetached && studentId ? { studentId, studentName } : {}),
    ...(attachedEntities.length > 0 ? { entities: attachedEntities } : {}),
    ...(summary ? { summary } : {}),
    ...(parentContext ? { parentContext } : {}),
  };

  return { payload, allEntities, attachedEntities };
}

/**
 * Deduplicates and orders AgentRunStepItem entries by monotonically increasing `seq`,
 * supporting incremental `afterSeq` recovery without duplicate or out-of-order steps.
 */
export function mergeRunStepsBySeq(
  existing: readonly AgentRunStepItem[],
  incoming: readonly AgentRunStepItem[],
): { steps: AgentRunStepItem[]; lastSeq: number } {
  const bySeq = new Map<number, AgentRunStepItem>();
  for (const step of existing) {
    bySeq.set(step.seq, step);
  }
  for (const step of incoming) {
    bySeq.set(step.seq, step);
  }
  const steps = Array.from(bySeq.values()).sort((a, b) => a.seq - b.seq);
  const lastSeq = steps.length > 0 ? steps[steps.length - 1].seq : 0;
  return { steps, lastSeq };
}

/**
 * Merges incoming pending actions with existing ones keyed by `id`, preserving recency order.
 */
export function mergePendingActions(
  existing: readonly AgentPendingActionItem[],
  incoming: readonly AgentPendingActionItem[],
): AgentPendingActionItem[] {
  const map = new Map<string, AgentPendingActionItem>();
  for (const action of existing) {
    map.set(action.id, action);
  }
  for (const action of incoming) {
    map.set(action.id, action);
  }
  return Array.from(map.values()).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/**
 * Strictly scopes pending confirmation actions for parent role:
 * requires a non-empty `paramsSnapshot.studentId` matching the currently selected child.
 * Prevents cross-child visibility when `studentId` is missing or belongs to a sibling.
 */
export function filterParentPendingActions(
  actions: readonly AgentPendingActionItem[],
  selectedChildId?: string | null,
): AgentPendingActionItem[] {
  const targetId = selectedChildId?.trim();
  if (!targetId) return [];
  return actions.filter((action) => {
    const snapStudentId = action.paramsSnapshot?.studentId;
    return typeof snapStudentId === "string" && snapStudentId.trim() === targetId;
  });
}

export function isRunActiveStatus(status: AgentRunItem["status"]): boolean {
  return status === "queued" || status === "running";
}

export function computeAgentBadges(
  runs: readonly AgentRunItem[],
  pendingActions: readonly AgentPendingActionItem[],
): { runningCount: number; pendingActionCount: number } {
  const runningCount = runs.filter((r) => isRunActiveStatus(r.status)).length;
  const pendingActionCount = pendingActions.filter((a) => a.status === "pending").length;
  return { runningCount, pendingActionCount };
}

/**
 * Parses an in-app notification to determine whether it targets the Global Agent Drawer
 * and extracts run/action/session identifiers from `targetEntityId`.
 */
export function resolveAgentNotificationTarget(
  item: Pick<NotificationItem, "category" | "targetView" | "targetEntityId" | "childStudentId">,
): AgentNotificationTarget {
  const isAgentNotification =
    item.category === "agent" || item.targetView === "ai_assistant";
  if (!isAgentNotification) {
    return { isAgentNotification: false };
  }

  const entityId = item.targetEntityId?.trim() || "";
  const target: AgentNotificationTarget = {
    isAgentNotification: true,
    childStudentId: item.childStudentId ?? null,
  };

  if (entityId.startsWith("agrun_")) {
    target.runId = entityId;
  } else if (entityId.startsWith("agact_")) {
    target.actionId = entityId;
  } else if (entityId.startsWith("agses_")) {
    target.sessionId = entityId;
  } else if (entityId) {
    target.runId = entityId;
  }

  return target;
}

/**
 * Builds initial string/boolean form draft values for an AgentPendingActionItem's editableFields.
 */
export function buildInitialHitlDraftValues(
  action: Pick<AgentPendingActionItem, "paramsSnapshot" | "editedParams" | "editableFields">,
): Record<string, string | boolean> {
  const source = action.editedParams ?? action.paramsSnapshot;
  const draft: Record<string, string | boolean> = {};

  for (const field of action.editableFields) {
    const rawVal = source[field.name];
    if (field.type === "boolean") {
      draft[field.name] = Boolean(rawVal);
    } else if (field.type === "array" || field.type === "object") {
      draft[field.name] =
        rawVal !== undefined && rawVal !== null ? JSON.stringify(rawVal, null, 2) : "";
    } else if (rawVal !== undefined && rawVal !== null) {
      draft[field.name] = String(rawVal);
    } else {
      draft[field.name] = "";
    }
  }

  return draft;
}

/**
 * Parses form draft values according to each AgentEditableField's schema type
 * and returns a clean `editedParams` payload containing only whitelisted editable fields.
 */
export function parseHitlEditedParams(
  editableFields: readonly AgentEditableField[],
  draftValues: Record<string, string | boolean>,
): { ok: true; editedParams: Record<string, unknown> } | { ok: false; fieldName: string; message: string } {
  const editedParams: Record<string, unknown> = {};

  for (const field of editableFields) {
    const raw = draftValues[field.name];
    if (field.type === "boolean") {
      editedParams[field.name] = Boolean(raw);
      continue;
    }

    const strVal = typeof raw === "string" ? raw : String(raw ?? "");
    const trimmed = strVal.trim();

    if (!trimmed) {
      if (field.required) {
        return {
          ok: false,
          fieldName: field.name,
          message: `${field.label} 为必填项`,
        };
      }
      continue;
    }

    if (field.type === "number" || field.type === "integer") {
      const num = Number(trimmed);
      if (!Number.isFinite(num)) {
        return {
          ok: false,
          fieldName: field.name,
          message: `${field.label} 必须为有效数字`,
        };
      }
      editedParams[field.name] = field.type === "integer" ? Math.round(num) : num;
      continue;
    }

    if (field.type === "array" || field.type === "object") {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (field.type === "array" && !Array.isArray(parsed)) {
          return {
            ok: false,
            fieldName: field.name,
            message: `${field.label} 必须为有效的 JSON 数组`,
          };
        }
        if (
          field.type === "object" &&
          (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
        ) {
          return {
            ok: false,
            fieldName: field.name,
            message: `${field.label} 必须为有效的 JSON 对象`,
          };
        }
        editedParams[field.name] = parsed;
      } catch {
        return {
          ok: false,
          fieldName: field.name,
          message: `${field.label} 的 JSON 格式无效`,
        };
      }
      continue;
    }

    editedParams[field.name] = strVal;
  }

  return { ok: true, editedParams };
}
