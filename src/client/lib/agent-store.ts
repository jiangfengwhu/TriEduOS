import type {
  AgentContextPayload,
  AgentEditableField,
  AgentFocusedEntity,
  AgentPendingActionItem,
  AgentRunItem,
  AgentRunStepItem,
  HitlWorkspacePrefillTarget,
  Locale,
  NotificationItem,
  ParentAIChatContext,
  WorkspaceRole,
} from "../../shared/types";

export type { HitlWorkspacePrefillTarget };

export type HitlFieldWidget =
  | "text"
  | "textarea"
  | "number"
  | "boolean"
  | "select"
  | "segmented"
  | "date"
  | "datetime"
  | "tag_list"
  | "attendance_records"
  | "gradebook_weights";

export interface HitlLocalizedOptionLabel {
  zh: string;
  en: string;
}

export interface HitlEditableFieldMeta extends AgentEditableField {
  labelEn?: string;
  enumLabels?: Record<string, HitlLocalizedOptionLabel>;
  widget?: HitlFieldWidget | string;
  group?: string;
  placeholder?: string;
  placeholderEn?: string;
  min?: number;
  max?: number;
  step?: number;
  itemPlaceholder?: string;
}

export interface HitlAttendanceRecordDraft {
  studentUserId: string;
  status: "present" | "late" | "absent" | "excused";
  noteZh?: string;
  noteEn?: string;
}

export interface HitlGradebookWeightRow {
  category: string;
  weight: string;
}

export type HitlDraftFieldValue =
  | string
  | boolean
  | string[]
  | HitlAttendanceRecordDraft[]
  | HitlGradebookWeightRow[]
  | Record<string, unknown>;

export type HitlDraftValues = Record<string, HitlDraftFieldValue>;

export type HitlPendingActionWithMeta = AgentPendingActionItem & {
  editableFields: HitlEditableFieldMeta[];
  workspaceTarget?: HitlWorkspacePrefillTarget | null;
};

export type AgentWorkspaceActionType =
  | "navigate"
  | "focusEntity"
  | "prefillForm"
  | "runPrompt"
  | "invokeTool";

export interface AgentWorkspaceAction {
  id?: string;
  type: AgentWorkspaceActionType;
  targetTab?: string;
  targetSubtab?: string;
  targetFormKey?: string;
  childStudentId?: string;
  entity?: AgentFocusedEntity;
  entityKey?: string;
  draftValues?: Record<string, unknown>;
  prompt?: string;
  toolName?: string;
  toolArgs?: Record<string, unknown>;
  sourceActionId?: string;
  label?: string;
}

export interface PendingWorkspaceDraft {
  id: string;
  scopeKey: string;
  tab: string;
  formKey: string;
  toolName?: string;
  sourceActionId?: string;
  label?: string;
  values: Record<string, unknown>;
  createdAt: number;
}

export interface QueuedWorkspaceAction {
  id: string;
  scopeKey: string;
  action: AgentWorkspaceAction;
  createdAt: number;
  expiresAt: number;
  onDelivered?: (action: AgentWorkspaceAction) => void;
  onExpired?: (action: AgentWorkspaceAction) => void;
}

export type AgentWorkspaceActionHandler = (
  action: AgentWorkspaceAction,
) => boolean | void | Promise<boolean | void>;

export interface WorkspaceActionHandlerRegistration {
  sourceId: string;
  scopeKey: string;
  targetTab?: string;
  formKeys?: string[];
  handler: AgentWorkspaceActionHandler;
}

export const DEFAULT_WORKSPACE_ACTION_TTL_MS = 30_000;

/**
 * Scope-isolated bidirectional workspace action bus with TTL queue.
 * - Immediately delivers to matching mounted panel handlers.
 * - Queues cross-Tab actions with TTL until the target panel mounts and registers.
 * - Strictly isolates and clears queued actions whenever `scopeKey` changes
 *   (e.g., role switch, sign-out, or parent switching `selectedChildId`).
 */
export class AgentWorkspaceActionBus {
  private handlers = new Map<string, WorkspaceActionHandlerRegistration>();
  private queue: QueuedWorkspaceAction[] = [];
  private seq = 0;

  registerHandler(registration: WorkspaceActionHandlerRegistration, now = Date.now()): number {
    this.handlers.set(registration.sourceId, registration);
    return this.flushForRegistration(registration, now);
  }

  unregisterHandler(sourceId: string): void {
    this.handlers.delete(sourceId);
  }

  dispatch(
    scopeKey: string,
    action: AgentWorkspaceAction,
    options?: {
      ttlMs?: number;
      now?: number;
      onDelivered?: (action: AgentWorkspaceAction) => void;
      onExpired?: (action: AgentWorkspaceAction) => void;
    },
  ): { delivered: boolean; queuedId?: string } {
    const now = options?.now ?? Date.now();
    this.pruneExpired(now);

    for (const reg of this.handlers.values()) {
      if (reg.scopeKey !== scopeKey) continue;
      if (!this.matchesRegistration(reg, action)) continue;
      const result = reg.handler(action);
      if (result !== false) {
        options?.onDelivered?.(action);
        return { delivered: true };
      }
    }

    const ttlMs = options?.ttlMs ?? DEFAULT_WORKSPACE_ACTION_TTL_MS;
    const queuedId = action.id?.trim() || `wsact_${now}_${++this.seq}`;
    const actionWithId: AgentWorkspaceAction = { ...action, id: queuedId };
    // Idempotently replace any existing queued entry with the same id in the same scope
    this.queue = this.queue.filter((item) => !(item.scopeKey === scopeKey && item.id === queuedId));
    this.queue.push({
      id: queuedId,
      scopeKey,
      action: actionWithId,
      createdAt: now,
      expiresAt: now + ttlMs,
      onDelivered: options?.onDelivered,
      onExpired: options?.onExpired,
    });
    return { delivered: false, queuedId };
  }

  markDelivered(scopeKey: string, actionId: string): boolean {
    const idx = this.queue.findIndex(
      (item) => item.scopeKey === scopeKey && item.id === actionId,
    );
    if (idx === -1) return false;
    const [matched] = this.queue.splice(idx, 1);
    matched.onDelivered?.(matched.action);
    return true;
  }

  pruneExpiredNow(now = Date.now()): number {
    return this.pruneExpired(now);
  }

  getQueuedActions(scopeKey: string, now = Date.now()): QueuedWorkspaceAction[] {
    this.pruneExpired(now);
    return this.queue.filter((item) => item.scopeKey === scopeKey);
  }

  clearScope(scopeKey?: string): void {
    if (!scopeKey) {
      this.queue = [];
      return;
    }
    this.queue = this.queue.filter((item) => item.scopeKey !== scopeKey);
  }

  rebindScope(nextScopeKey: string, now = Date.now()): number {
    let deliveredCount = 0;
    for (const [sourceId, reg] of this.handlers.entries()) {
      const updated =
        reg.scopeKey !== nextScopeKey ? { ...reg, scopeKey: nextScopeKey } : reg;
      if (reg.scopeKey !== nextScopeKey) {
        this.handlers.set(sourceId, updated);
      }
      deliveredCount += this.flushForRegistration(updated, now);
    }
    return deliveredCount;
  }

  clearAll(): void {
    this.handlers.clear();
    this.queue = [];
  }

  private pruneExpired(now: number): number {
    const active: QueuedWorkspaceAction[] = [];
    const expired: QueuedWorkspaceAction[] = [];
    for (const item of this.queue) {
      if (item.expiresAt > now) {
        active.push(item);
      } else {
        expired.push(item);
      }
    }
    this.queue = active;
    for (const item of expired) {
      item.onExpired?.(item.action);
    }
    return expired.length;
  }

  private matchesRegistration(
    reg: WorkspaceActionHandlerRegistration,
    action: AgentWorkspaceAction,
  ): boolean {
    if (reg.targetTab && action.targetTab && reg.targetTab !== action.targetTab) {
      return false;
    }
    if (
      reg.formKeys &&
      reg.formKeys.length > 0 &&
      action.targetFormKey &&
      !reg.formKeys.includes(action.targetFormKey)
    ) {
      return false;
    }
    return true;
  }

  private flushForRegistration(reg: WorkspaceActionHandlerRegistration, now: number): number {
    this.pruneExpired(now);
    let deliveredCount = 0;
    const remaining: QueuedWorkspaceAction[] = [];
    for (const item of this.queue) {
      if (item.scopeKey === reg.scopeKey && this.matchesRegistration(reg, item.action)) {
        const result = reg.handler(item.action);
        if (result !== false) {
          deliveredCount++;
          item.onDelivered?.(item.action);
          continue;
        }
      }
      remaining.push(item);
    }
    this.queue = remaining;
    return deliveredCount;
  }
}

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

/**
 * Resolves the target scope key for a workspace action.
 * When a parent triggers a cross-child `prefillForm` or `navigate` action carrying a different
 * `childStudentId`, compute the target child's scopeKey so the draft/action is queued for that
 * child rather than being discarded during the child switch.
 */
export function resolveWorkspaceActionTargetScope(params: {
  userId: string;
  role: WorkspaceRole;
  activeScopeKey: string;
  selectedChildId?: string | null;
  actionChildStudentId?: string | null;
}): string {
  const targetChildId = params.actionChildStudentId?.trim();
  const currentChildId = params.selectedChildId?.trim() || "";
  if (params.role === "parent" && targetChildId && targetChildId !== currentChildId) {
    return buildAgentScopeKey(params.userId, params.role, targetChildId);
  }
  return params.activeScopeKey;
}

/**
 * Validates whether a manually attached context entity belongs to the parent's currently
 * selected child scope. Prevents stale async search responses or cross-child entities from
 * polluting the active child's `__manual__` context layer.
 */
export function validateParentEntityAttachmentScope(params: {
  role: WorkspaceRole;
  selectedChildId?: string | null;
  entity: AgentFocusedEntity;
  locale?: "zh-CN" | "en";
}): { ok: boolean; reason?: string } {
  if (params.role !== "parent") {
    return { ok: true };
  }
  const currentChildId = params.selectedChildId?.trim() || "";
  if (!currentChildId) {
    return { ok: true };
  }
  const metaChildId =
    typeof params.entity.metadata?.childStudentId === "string"
      ? params.entity.metadata.childStudentId.trim()
      : "";
  const effectiveEntityChildId =
    metaChildId || (params.entity.type === "student" ? params.entity.id.trim() : "");
  if (effectiveEntityChildId && effectiveEntityChildId !== currentChildId) {
    return {
      ok: false,
      reason:
        params.locale === "en"
          ? "This item belongs to another child. Switch to that child first before attaching it to this conversation."
          : "该内容属于其他子女，请先切换上方子女后再挂载到当前对话。",
    };
  }
  return { ok: true };
}

export function getEntityKey(entity: Pick<AgentFocusedEntity, "type" | "id">): string {
  return `${entity.type}:${entity.id}`;
}

export function hasEntityKeyInLayers(
  layers: Record<string, AgentContextLayer>,
  entityKey: string,
): boolean {
  for (const layer of Object.values(layers)) {
    if (layer.entities?.some((ent) => ent.id && ent.label && getEntityKey(ent) === entityKey)) {
      return true;
    }
  }
  return false;
}

export function resolveOpenDrawerLaunch(
  role: WorkspaceRole,
  options?: {
    mode?: "agent" | "socratic";
    prompt?: string;
    autoSend?: boolean;
    socraticContext?: { initialPrompt?: string };
  },
): {
  targetMode: "agent" | "socratic" | undefined;
  shouldSetSocraticContext: boolean;
  resolvedPrompt: string | undefined;
} {
  const isStudent = role === "student";
  let targetMode: "agent" | "socratic" | undefined = options?.mode;

  if (options?.mode === "socratic" && !isStudent) {
    targetMode = "agent";
  }

  let shouldSetSocraticContext = false;
  if (options?.socraticContext) {
    if (isStudent) {
      shouldSetSocraticContext = true;
      targetMode = "socratic";
    } else {
      targetMode = "agent";
    }
  }

  const resolvedPrompt =
    options?.prompt ??
    (targetMode !== "socratic" ? options?.socraticContext?.initialPrompt : undefined);

  return {
    targetMode,
    shouldSetSocraticContext,
    resolvedPrompt,
  };
}

export function removeTransientContextLayer(
  layers: Record<string, AgentContextLayer>,
  focusedEntityKey: string | null,
): {
  layers: Record<string, AgentContextLayer>;
  focusedEntityKey: string | null;
  removed: boolean;
} {
  if (!("__transient__" in layers)) {
    return { layers, focusedEntityKey, removed: false };
  }
  const nextLayers = { ...layers };
  delete nextLayers.__transient__;
  const nextFocusedEntityKey =
    focusedEntityKey && hasEntityKeyInLayers(nextLayers, focusedEntityKey)
      ? focusedEntityKey
      : null;
  return {
    layers: nextLayers,
    focusedEntityKey: nextFocusedEntityKey,
    removed: true,
  };
}

export function shouldClearTransientOnTabChange(params: {
  prevTab: string;
  nextTab: string;
  pendingFocusTab: string | null;
}): {
  shouldClear: boolean;
  nextPendingFocusTab: string | null;
} {
  const { prevTab, nextTab, pendingFocusTab } = params;
  if (prevTab === nextTab) {
    return { shouldClear: false, nextPendingFocusTab: pendingFocusTab };
  }
  if (pendingFocusTab && pendingFocusTab === nextTab) {
    return { shouldClear: false, nextPendingFocusTab: null };
  }
  return { shouldClear: true, nextPendingFocusTab: null };
}

export function applyDetachContextKey(params: {
  key: string;
  layers: Record<string, AgentContextLayer>;
  detachedKeys: ReadonlySet<string>;
  role: WorkspaceRole;
  selectedChildId?: string;
}): {
  layers: Record<string, AgentContextLayer>;
  detachedKeys: Set<string>;
  layersChanged: boolean;
  detachedChanged: boolean;
} {
  const { key, layers, detachedKeys, role, selectedChildId } = params;

  let nextLayers = layers;
  let layersChanged = false;

  const manualLayer = layers.__manual__;
  if (manualLayer?.entities?.some((ent) => ent.id && ent.label && getEntityKey(ent) === key)) {
    const remainingManual = manualLayer.entities.filter(
      (ent) => !(ent.id && ent.label && getEntityKey(ent) === key),
    );
    const updatedLayers = { ...layers };
    if (remainingManual.length === 0) {
      delete updatedLayers.__manual__;
    } else {
      updatedLayers.__manual__ = {
        ...manualLayer,
        entities: remainingManual,
      };
    }
    nextLayers = updatedLayers;
    layersChanged = true;
  }

  let existsInLiveOrScope =
    role === "parent" && Boolean(selectedChildId) && key === `student:${selectedChildId}`;

  if (!existsInLiveOrScope) {
    for (const [sourceId, layer] of Object.entries(nextLayers)) {
      if (sourceId === "__manual__") continue;
      if (layer.classId && key === `class:${layer.classId}`) {
        existsInLiveOrScope = true;
        break;
      }
      if (layer.studentId && key === `student:${layer.studentId}`) {
        existsInLiveOrScope = true;
        break;
      }
      if (layer.entities?.some((ent) => ent.id && ent.label && getEntityKey(ent) === key)) {
        existsInLiveOrScope = true;
        break;
      }
    }
  }

  let nextDetached: Set<string>;
  let detachedChanged = false;
  if (existsInLiveOrScope && !detachedKeys.has(key)) {
    nextDetached = new Set(detachedKeys);
    nextDetached.add(key);
    detachedChanged = true;
  } else {
    nextDetached = new Set(detachedKeys);
  }

  return {
    layers: nextLayers,
    detachedKeys: nextDetached,
    layersChanged,
    detachedChanged,
  };
}

/**
 * Determines whether a registered context layer sourceId is permitted for the active workspace role.
 * Prevents unmounting child components from leaking role-prefixed layers (e.g., `parent-workspace`)
 * into another role during fast role switches.
 */
export function isContextLayerAllowedForRole(
  sourceId: string,
  role: WorkspaceRole,
): boolean {
  if (sourceId === "__transient__" || sourceId === "__manual__") {
    return true;
  }
  const normalized = sourceId.trim().toLowerCase();
  if (normalized.startsWith("parent-") || normalized.startsWith("parent:") || normalized === "parent") {
    return role === "parent";
  }
  if (normalized.startsWith("teacher-") || normalized.startsWith("teacher:") || normalized === "teacher") {
    return role === "teacher";
  }
  if (normalized.startsWith("student-") || normalized.startsWith("student:") || normalized === "student") {
    return role === "student";
  }
  return true;
}

/**
 * Returns a copy of `layers` containing only entries allowed for `role`.
 */
export function filterContextLayersForRole(
  layers: Record<string, AgentContextLayer>,
  role: WorkspaceRole,
): Record<string, AgentContextLayer> {
  const next: Record<string, AgentContextLayer> = {};
  for (const [sourceId, layer] of Object.entries(layers)) {
    if (isContextLayerAllowedForRole(sourceId, role)) {
      next[sourceId] = layer;
    }
  }
  return next;
}

/**
 * Merges base workspace context (role, activeTab, selectedChildId) with
 * declarative context layers registered via useAgentContextBridge, applying
 * deterministic 3-stage precedence (__transient__ < live bridge layers < __manual__),
 * role-scoped isolation, user detachments, and focused-entity selection.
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

  const roleFilteredLayers = filterContextLayersForRole(layers, role);

  const orderedLayers: AgentContextLayer[] = [];
  if (roleFilteredLayers.__transient__) {
    orderedLayers.push(roleFilteredLayers.__transient__);
  }
  for (const [sourceId, layer] of Object.entries(roleFilteredLayers)) {
    if (sourceId === "__transient__" || sourceId === "__manual__") continue;
    orderedLayers.push(layer);
  }
  if (roleFilteredLayers.__manual__) {
    orderedLayers.push(roleFilteredLayers.__manual__);
  }

  for (const layer of orderedLayers) {
    const isParentOriginatedLayer = Boolean(layer.parentContext);
    if (layer.tabLabel) resolvedTabLabel = layer.tabLabel;
    if (layer.classId) classId = layer.classId;
    if (layer.className) className = layer.className;
    // Strictly isolate parent-originated studentId/studentName and parentContext from non-parent roles
    if (role === "parent") {
      if (layer.studentId) studentId = layer.studentId;
      if (layer.studentName) studentName = layer.studentName;
      if (layer.parentContext) parentContext = layer.parentContext;
    } else if (role === "teacher" && !isParentOriginatedLayer) {
      if (layer.studentId) studentId = layer.studentId;
      if (layer.studentName) studentName = layer.studentName;
    }
    if (layer.summary) summary = layer.summary;
    if (layer.entities) {
      for (const ent of layer.entities) {
        if (!ent.id || !ent.label) continue;
        if (role !== "parent" && isParentOriginatedLayer && ent.type === "student") {
          continue;
        }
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
 * Rebuilds the persisted streaming draft from `assistant_delta` steps ordered by
 * ascending `seq`, deduplicating by `seq` and ignoring non-delta steps.
 */
export function rebuildStreamingDraftFromSteps(steps: readonly AgentRunStepItem[]): string {
  if (!steps || steps.length === 0) return "";
  const bySeq = new Map<number, string>();
  for (const step of steps) {
    if (step.stepType !== "assistant_delta") continue;
    const delta = step.payload?.delta;
    if (typeof delta !== "string" || delta.length === 0) continue;
    bySeq.set(step.seq, delta);
  }
  if (bySeq.size === 0) return "";
  const sortedSeqs = Array.from(bySeq.keys()).sort((a, b) => a - b);
  let out = "";
  for (const seq of sortedSeqs) {
    out += bySeq.get(seq) ?? "";
  }
  return out;
}

/**
 * Reconciles a persisted draft rebuilt from `assistant_delta` steps with a live
 * in-memory streaming draft, preserving unpersisted tails without duplication or gaps.
 */
export function reconcileStreamingDraft(persistedDraft: string, liveDraft: string): string {
  if (!liveDraft) return persistedDraft || "";
  if (!persistedDraft) return liveDraft;
  if (liveDraft === persistedDraft) return liveDraft;

  if (liveDraft.startsWith(persistedDraft)) return liveDraft;
  if (persistedDraft.startsWith(liveDraft)) return persistedDraft;
  if (persistedDraft.includes(liveDraft)) return persistedDraft;
  if (liveDraft.includes(persistedDraft)) return liveDraft;

  const maxOverlap = Math.min(persistedDraft.length, liveDraft.length);
  const liveFirstChar = liveDraft.charCodeAt(0);
  for (let overlap = maxOverlap; overlap >= 1; overlap--) {
    if (persistedDraft.charCodeAt(persistedDraft.length - overlap) !== liveFirstChar) {
      continue;
    }
    if (persistedDraft.endsWith(liveDraft.slice(0, overlap))) {
      return persistedDraft + liveDraft.slice(overlap);
    }
  }

  // If both drafts share a common leading character without suffix-prefix overlap,
  // liveDraft has diverged (e.g., dropped mid-stream chunk); trust authoritative persistedDraft.
  if (persistedDraft.charCodeAt(0) === liveFirstChar) {
    return persistedDraft;
  }

  return persistedDraft + liveDraft;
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
    const prev = map.get(action.id);
    if (prev && prev.updatedAt === action.updatedAt && prev.status === action.status) {
      continue;
    }
    map.set(action.id, action);
  }
  return Array.from(map.values()).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/**
 * 家长全局作用域工具白名单：此类工具在未显式绑定单一子女 studentId 时（例如全校级公告回执），
 * 允许在归属当前家长会话范围的前提下展示待确认卡片，避免被静默丢弃。
 */
export const PARENT_GLOBAL_SCOPE_TOOLS: ReadonlySet<string> = new Set([
  "acknowledge_parent_announcement",
]);

export type AgentActionTerminalStatus = "executed" | "rejected" | "expired" | "failed";

export interface AgentActionTerminalEvent {
  actionId: string;
  toolName: string;
  status: AgentActionTerminalStatus;
  paramsSnapshot?: Record<string, unknown>;
  editedParams?: Record<string, unknown> | null;
  result?: Record<string, unknown> | null;
  errorMessage?: string | null;
  updatedAt?: string;
}

export type AgentWorkspaceRefreshDomain =
  | "attendance"
  | "leaves"
  | "announcements"
  | "assignments"
  | "mistakes"
  | "messages"
  | "lesson_plans"
  | "gradebook"
  | "behavior"
  | "notifications"
  | "question_bank"
  | "comment_templates";

export const VALID_WORKSPACE_REFRESH_DOMAINS: ReadonlySet<AgentWorkspaceRefreshDomain> = new Set<AgentWorkspaceRefreshDomain>([
  "attendance",
  "leaves",
  "announcements",
  "assignments",
  "mistakes",
  "messages",
  "lesson_plans",
  "gradebook",
  "behavior",
  "notifications",
  "question_bank",
  "comment_templates",
]);

export const AGENT_WORKSPACE_REFRESH_EVENT = "trieduos:agent-workspace-refresh";

export interface AgentWorkspaceRefreshDetail extends AgentActionTerminalEvent {
  domains: AgentWorkspaceRefreshDomain[];
}

export function isTerminalPendingActionStatus(
  status: AgentPendingActionItem["status"],
): status is AgentActionTerminalStatus {
  return (
    status === "executed" ||
    status === "rejected" ||
    status === "expired" ||
    status === "failed"
  );
}

/**
 * 优先解析服务端下发的 refreshDomains（校验并去重），若为空则回退至本地工具名兜底映射。
 */
export function normalizeWorkspaceRefreshDomains(
  serverDomains?: readonly string[] | null,
  fallbackToolName?: string,
): AgentWorkspaceRefreshDomain[] {
  if (Array.isArray(serverDomains) && serverDomains.length > 0) {
    const normalized: AgentWorkspaceRefreshDomain[] = [];
    const seen = new Set<AgentWorkspaceRefreshDomain>();
    for (const raw of serverDomains) {
      if (typeof raw !== "string") continue;
      const trimmed = raw.trim() as AgentWorkspaceRefreshDomain;
      if (VALID_WORKSPACE_REFRESH_DOMAINS.has(trimmed) && !seen.has(trimmed)) {
        seen.add(trimmed);
        normalized.push(trimmed);
      }
    }
    if (normalized.length > 0) {
      return normalized;
    }
  }
  return fallbackToolName ? resolveWorkspaceRefreshDomains(fallbackToolName) : [];
}

/**
 * 将 HITL 工具名映射到受影响的主工作区刷新域，作为历史记录或未下发 refreshDomains 时的兜底映射。
 */
export function resolveWorkspaceRefreshDomains(
  toolName: string,
): AgentWorkspaceRefreshDomain[] {
  switch (toolName.trim()) {
    case "review_leave_request":
    case "create_parent_leave_request":
    case "record_class_attendance":
    case "create_timetable_date_override":
      return ["attendance", "leaves"];
    case "publish_announcement":
    case "remind_unread_parents":
    case "acknowledge_parent_announcement":
      return ["announcements"];
    case "create_class_assignment":
    case "grade_assignment_submission":
    case "remind_missing_submissions":
      return ["assignments"];
    case "add_student_mistake":
    case "schedule_mistake_review":
      return ["mistakes"];
    case "send_home_school_message":
    case "send_batch_parent_messages":
      return ["messages"];
    case "create_and_save_lesson_plan":
      return ["lesson_plans"];
    case "update_class_gradebook_weights":
      return ["gradebook"];
    case "award_class_behavior":
      return ["behavior"];
    case "list_and_ack_notifications":
      return ["notifications"];
    case "collect_questions_to_bank":
      return ["question_bank"];
    case "create_teacher_comment_template":
      return ["comment_templates"];
    default:
      return [];
  }
}

/**
 * 家长待确认动作安全过滤：
 * 1. 当动作显式携带 `paramsSnapshot.studentId` 时，严格要求与当前 `selectedChildId` 完全一致（杜绝跨子女泄露）；
 * 2. 当动作缺失 `studentId` 且属于家长全局作用域工具（如全校公告回执）时，
 *    校验 `action.sessionId` 归属当前家长会话范围后放行展示，杜绝静默丢弃；
 * 3. 其他缺失 `studentId` 的动作一律拦截。
 */
export function filterParentPendingActions(
  actions: readonly AgentPendingActionItem[],
  selectedChildId?: string | null,
  allowedSessionIds?: ReadonlySet<string> | readonly string[],
): AgentPendingActionItem[] {
  const targetId = selectedChildId?.trim() || "";
  let sessionSet: ReadonlySet<string> | null = null;
  if (allowedSessionIds !== undefined) {
    if (Array.isArray(allowedSessionIds)) {
      sessionSet = new Set(
        (allowedSessionIds as readonly string[]).map((id) => id.trim()).filter(Boolean),
      );
    } else {
      sessionSet = allowedSessionIds as ReadonlySet<string>;
    }
  }

  return actions.filter((action) => {
    const rawStudentId = action.paramsSnapshot?.studentId;
    const snapStudentId = typeof rawStudentId === "string" ? rawStudentId.trim() : "";
    if (snapStudentId) {
      return Boolean(targetId) && snapStudentId === targetId;
    }
    if (!PARENT_GLOBAL_SCOPE_TOOLS.has(action.toolName)) {
      return false;
    }
    const actionSessionId = typeof action.sessionId === "string" ? action.sessionId.trim() : "";
    if (!actionSessionId) {
      return false;
    }
    if (sessionSet !== null) {
      return sessionSet.has(actionSessionId);
    }
    return Boolean(targetId);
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

const FALLBACK_ENUM_LABELS: Record<string, HitlLocalizedOptionLabel> = {
  all: { zh: "全员", en: "All" },
  teachers: { zh: "教师", en: "Teachers" },
  students: { zh: "学生", en: "Students" },
  parents: { zh: "家长", en: "Parents" },
  normal: { zh: "普通", en: "Normal" },
  important: { zh: "重要", en: "Important" },
  urgent: { zh: "紧急", en: "Urgent" },
  homework: { zh: "课后作业", en: "Homework" },
  quiz: { zh: "随堂测验", en: "Quiz" },
  draft: { zh: "草稿", en: "Draft" },
  published: { zh: "立即发布", en: "Published" },
  closed: { zh: "已截止", en: "Closed" },
  approved: { zh: "批准", en: "Approve" },
  rejected: { zh: "驳回", en: "Reject" },
  sick: { zh: "病假", en: "Sick Leave" },
  personal: { zh: "事假", en: "Personal Leave" },
  easy: { zh: "基础", en: "Easy" },
  medium: { zh: "中等", en: "Medium" },
  hard: { zh: "拔高", en: "Hard" },
  elementary: { zh: "小学", en: "Elementary" },
  middle: { zh: "初中", en: "Middle School" },
  high: { zh: "高中", en: "High School" },
  present: { zh: "出勤", en: "Present" },
  late: { zh: "迟到", en: "Late" },
  absent: { zh: "缺勤", en: "Absent" },
  excused: { zh: "请假", en: "Excused" },
  grade: { zh: "评分批改", en: "Grade" },
  return: { zh: "打回订正", en: "Return for revision" },
};

const RATING_ENUM_LABELS: Record<string, HitlLocalizedOptionLabel> = {
  "1": { zh: "重来", en: "Again" },
  "2": { zh: "困难", en: "Hard" },
  "3": { zh: "良好", en: "Good" },
  "4": { zh: "简单", en: "Easy" },
};

const TAG_LIST_FIELD_NAMES = new Set([
  "targetClassIds",
  "parentIds",
  "objectives",
  "keyPoints",
  "difficultPoints",
  "knowledgePoints",
  "studentIds",
]);

const DATE_FIELD_NAMES = new Set(["recordDate", "attendanceDate", "startDate", "endDate"]);
const DATETIME_FIELD_NAMES = new Set(["dueAt", "publishAt"]);

export const FALLBACK_WORKSPACE_TARGETS: Record<string, HitlWorkspacePrefillTarget> = {
  create_and_save_lesson_plan: {
    tab: "lesson-prep",
    formKey: "lesson_plan",
    labelZh: "备课室教案表单",
    labelEn: "Lesson Prep Form",
    supportsDraft: true,
  },
  create_class_assignment: {
    tab: "grading",
    formKey: "assignment",
    labelZh: "作业发布表单",
    labelEn: "Assignment Form",
    supportsDraft: true,
  },
  publish_announcement: {
    tab: "admin",
    formKey: "announcement",
    labelZh: "公告发布表单",
    labelEn: "Announcement Form",
    supportsDraft: true,
  },
  record_class_attendance: {
    tab: "classes",
    formKey: "attendance",
    labelZh: "班级考勤录入",
    labelEn: "Class Attendance Form",
    supportsDraft: true,
  },
  create_parent_leave_request: {
    tab: "attendance",
    formKey: "leave_request",
    labelZh: "请假申请表单",
    labelEn: "Leave Request Form",
    supportsDraft: true,
  },
  review_leave_request: {
    tab: "classes",
    formKey: "leave_review",
    labelZh: "请假审批工作区",
    labelEn: "Leave Review Panel",
    supportsDraft: true,
  },
  send_home_school_message: {
    tab: "messages",
    formKey: "home_school_message",
    labelZh: "家校消息草稿",
    labelEn: "Home-School Message",
    supportsDraft: true,
  },
  add_student_mistake: {
    tab: "mistakes",
    formKey: "student_mistake",
    labelZh: "错题本录入",
    labelEn: "Mistake Notebook Form",
    supportsDraft: true,
  },
  collect_questions_to_bank: {
    tab: "grading",
    formKey: "question_bank_collect",
    labelZh: "校本题库收录",
    labelEn: "School Question Bank",
    supportsDraft: true,
  },
  create_teacher_comment_template: {
    tab: "grading",
    formKey: "comment_template",
    labelZh: "高频评语模板库",
    labelEn: "Comment Templates",
    supportsDraft: true,
  },
  update_class_gradebook_weights: {
    tab: "gradebook",
    formKey: "gradebook_weights",
    labelZh: "成绩册权重配置",
    labelEn: "Gradebook Weights",
    supportsDraft: true,
  },
  acknowledge_parent_announcement: {
    tab: "attendance",
    formKey: "announcement_ack",
    labelZh: "学校公告回执",
    labelEn: "Announcement Receipt",
    supportsDraft: true,
  },
};

export function resolveWorkspacePrefillTarget(
  toolName: string,
  role?: WorkspaceRole,
  explicitTarget?: HitlWorkspacePrefillTarget | null,
): HitlWorkspacePrefillTarget | null {
  const candidate = explicitTarget ?? FALLBACK_WORKSPACE_TARGETS[toolName] ?? null;
  if (!candidate || candidate.supportsDraft === false) return null;
  if (toolName === "send_home_school_message" && role === "parent") {
    return { ...candidate, tab: "communication" };
  }
  return candidate;
}

export function resolveHitlFieldWidget(field: HitlEditableFieldMeta): HitlFieldWidget {
  const validWidgets: ReadonlySet<string> = new Set([
    "text",
    "textarea",
    "number",
    "boolean",
    "select",
    "segmented",
    "date",
    "datetime",
    "tag_list",
    "attendance_records",
    "gradebook_weights",
  ]);
  if (field.widget && validWidgets.has(field.widget)) {
    return field.widget as HitlFieldWidget;
  }
  if (field.type === "boolean") return "boolean";
  if (field.type === "array") {
    if (field.name === "records") return "attendance_records";
    if (TAG_LIST_FIELD_NAMES.has(field.name)) return "tag_list";
    return "textarea";
  }
  if (field.type === "object") {
    if (field.name === "weights") return "gradebook_weights";
    return "textarea";
  }
  if (field.enum && field.enum.length > 0) {
    return field.enum.length <= 4 ? "segmented" : "select";
  }
  if (DATE_FIELD_NAMES.has(field.name)) return "date";
  if (DATETIME_FIELD_NAMES.has(field.name)) return "datetime";
  if (field.type === "number" || field.type === "integer") return "number";
  const lower = field.name.toLowerCase();
  if (
    lower.includes("body") ||
    lower.includes("description") ||
    lower.includes("feedback") ||
    lower.includes("reason") ||
    lower.includes("message") ||
    lower.includes("note") ||
    lower.includes("question") ||
    lower.includes("answer")
  ) {
    return "textarea";
  }
  return "text";
}

export function resolveHitlFieldLabel(field: HitlEditableFieldMeta, locale: Locale): string {
  if (locale === "en" && field.labelEn?.trim()) {
    return field.labelEn.trim();
  }
  return field.label;
}

export function resolveHitlEnumLabel(
  field: HitlEditableFieldMeta,
  optionValue: unknown,
  locale: Locale,
): string {
  const key = String(optionValue);
  const fromMeta = field.enumLabels?.[key];
  if (fromMeta) {
    return locale === "en" ? fromMeta.en || fromMeta.zh : fromMeta.zh || fromMeta.en;
  }
  if (field.name === "rating" && RATING_ENUM_LABELS[key]) {
    const lbl = RATING_ENUM_LABELS[key];
    return locale === "en" ? lbl.en : lbl.zh;
  }
  const fallback = FALLBACK_ENUM_LABELS[key];
  if (fallback) {
    return locale === "en" ? fallback.en : fallback.zh;
  }
  return key;
}

function normalizeAttendanceRecord(item: unknown): HitlAttendanceRecordDraft | null {
  if (!item || typeof item !== "object" || Array.isArray(item)) return null;
  const obj = item as Record<string, unknown>;
  const studentUserId =
    typeof obj.studentUserId === "string"
      ? obj.studentUserId
      : typeof obj.studentId === "string"
        ? obj.studentId
        : "";
  const rawStatus = typeof obj.status === "string" ? obj.status : "present";
  const status: HitlAttendanceRecordDraft["status"] =
    rawStatus === "present" ||
    rawStatus === "late" ||
    rawStatus === "absent" ||
    rawStatus === "excused"
      ? rawStatus
      : "present";
  const noteZh = typeof obj.noteZh === "string" ? obj.noteZh : undefined;
  const noteEn = typeof obj.noteEn === "string" ? obj.noteEn : undefined;
  return {
    studentUserId,
    status,
    ...(noteZh !== undefined ? { noteZh } : {}),
    ...(noteEn !== undefined ? { noteEn } : {}),
  };
}

function normalizeGradebookWeightRows(raw: unknown): HitlGradebookWeightRow[] {
  if (Array.isArray(raw)) {
    return raw
      .map((item) => {
        if (!item || typeof item !== "object" || Array.isArray(item)) return null;
        const obj = item as Record<string, unknown>;
        const category = typeof obj.category === "string" ? obj.category : "";
        const weight =
          typeof obj.weight === "number" || typeof obj.weight === "string"
            ? String(obj.weight)
            : "";
        return { category, weight };
      })
      .filter((r): r is HitlGradebookWeightRow => r !== null);
  }
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    return Object.entries(raw as Record<string, unknown>).map(([category, weightVal]) => ({
      category,
      weight:
        weightVal !== undefined && weightVal !== null ? String(weightVal) : "",
    }));
  }
  return [];
}

/**
 * Computes the numeric sum of gradebook weight draft rows (ignoring non-finite entries).
 */
export function computeGradebookWeightsSum(rows: readonly HitlGradebookWeightRow[]): number {
  let sum = 0;
  for (const row of rows) {
    const n = Number(row.weight);
    if (Number.isFinite(n)) {
      sum += n;
    }
  }
  return Math.round(sum * 100) / 100;
}

/**
 * Builds initial typed form draft values for an AgentPendingActionItem's editableFields.
 * Supports native string[] for tag_list, structured rows for attendance_records & gradebook_weights,
 * booleans, and string representations for text/number/date/datetime/fallback fields.
 */
export function buildInitialHitlDraftValues(
  action: Pick<AgentPendingActionItem, "paramsSnapshot" | "editedParams"> & {
    editableFields: readonly HitlEditableFieldMeta[];
  },
): HitlDraftValues {
  const source = action.editedParams ?? action.paramsSnapshot ?? {};
  const draft: HitlDraftValues = {};

  for (const field of action.editableFields ?? []) {
    const rawVal = source[field.name];
    const widget = resolveHitlFieldWidget(field);

    if (field.type === "boolean") {
      draft[field.name] = Boolean(rawVal);
      continue;
    }

    if (widget === "tag_list" && field.type === "array") {
      if (Array.isArray(rawVal)) {
        draft[field.name] = rawVal
          .map((item) => String(item ?? "").trim())
          .filter((item) => item.length > 0);
      } else {
        draft[field.name] = [];
      }
      continue;
    }

    if (widget === "attendance_records" && field.type === "array") {
      if (Array.isArray(rawVal)) {
        const rows = rawVal
          .map(normalizeAttendanceRecord)
          .filter((r): r is HitlAttendanceRecordDraft => r !== null);
        draft[field.name] = rows;
      } else {
        draft[field.name] = [];
      }
      continue;
    }

    if (widget === "gradebook_weights") {
      draft[field.name] = normalizeGradebookWeightRows(rawVal);
      continue;
    }

    if (field.type === "array" || field.type === "object") {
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
 * Parses typed form draft values according to each HitlEditableFieldMeta's schema type
 * and returns a clean `editedParams` payload containing only whitelisted editable fields.
 * Remains backward-compatible with legacy JSON-string drafts for array/object fields.
 */
export function parseHitlEditedParams(
  editableFields: readonly HitlEditableFieldMeta[],
  draftValues: HitlDraftValues,
):
  | { ok: true; editedParams: Record<string, unknown> }
  | { ok: false; fieldName: string; message: string } {
  const editedParams: Record<string, unknown> = {};

  for (const field of editableFields) {
    const raw = draftValues[field.name];
    const widget = resolveHitlFieldWidget(field);

    if (field.type === "boolean") {
      editedParams[field.name] = Boolean(raw);
      continue;
    }

    // Native structured array handling (tag_list & attendance_records)
    if (field.type === "array" && Array.isArray(raw)) {
      if (widget === "attendance_records") {
        const cleaned: Record<string, unknown>[] = [];
        for (let i = 0; i < raw.length; i++) {
          const row = normalizeAttendanceRecord(raw[i]);
          if (!row || !row.studentUserId.trim()) {
            return {
              ok: false,
              fieldName: field.name,
              message: `${field.label} 第 ${i + 1} 行缺少学生 ID`,
            };
          }
          const entry: Record<string, unknown> = {
            studentUserId: row.studentUserId.trim(),
            status: row.status,
          };
          if (row.noteZh?.trim()) entry.noteZh = row.noteZh.trim();
          if (row.noteEn?.trim()) entry.noteEn = row.noteEn.trim();
          cleaned.push(entry);
        }
        if (cleaned.length === 0) {
          if (field.required) {
            return {
              ok: false,
              fieldName: field.name,
              message: `${field.label} 至少需要包含 1 条记录`,
            };
          }
          continue;
        }
        editedParams[field.name] = cleaned;
        continue;
      }

      const items = raw
        .map((item) => String(item ?? "").trim())
        .filter((item) => item.length > 0);
      if (items.length === 0) {
        if (field.required) {
          return {
            ok: false,
            fieldName: field.name,
            message: `${field.label} 为必填项`,
          };
        }
        continue;
      }
      editedParams[field.name] = items;
      continue;
    }

    // Structured gradebook_weights validation (sum must equal 100%)
    if (widget === "gradebook_weights") {
      const rows = normalizeGradebookWeightRows(raw);
      if (rows.length === 0) {
        if (field.required) {
          return {
            ok: false,
            fieldName: field.name,
            message: `${field.label} 至少需要包含 1 个权重分类`,
          };
        }
        continue;
      }
      const weightsObj: Record<string, number> = {};
      let sum = 0;
      for (let i = 0; i < rows.length; i++) {
        const cat = rows[i].category.trim();
        if (!cat) {
          return {
            ok: false,
            fieldName: field.name,
            message: `${field.label} 第 ${i + 1} 行分类名称不能为空`,
          };
        }
        if (Object.prototype.hasOwnProperty.call(weightsObj, cat)) {
          return {
            ok: false,
            fieldName: field.name,
            message: `${field.label} 存在重复的分类「${cat}」`,
          };
        }
        const num = Number(rows[i].weight.trim());
        if (!Number.isFinite(num) || num < 0 || num > 100) {
          return {
            ok: false,
            fieldName: field.name,
            message: `${field.label}「${cat}」的权重必须为 0 ~ 100 之间的有效数字`,
          };
        }
        weightsObj[cat] = Math.round(num * 100) / 100;
        sum += weightsObj[cat];
      }
      const roundedSum = Math.round(sum * 100) / 100;
      if (Math.abs(roundedSum - 100) > 0.01) {
        return {
          ok: false,
          fieldName: field.name,
          message: `${field.label} 总和必须为 100%（当前为 ${roundedSum}%）`,
        };
      }
      editedParams[field.name] = weightsObj;
      continue;
    }

    // Native object handling
    if (
      field.type === "object" &&
      typeof raw === "object" &&
      raw !== null &&
      !Array.isArray(raw)
    ) {
      editedParams[field.name] = raw;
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
      const normalized = field.type === "integer" ? Math.round(num) : num;
      if (typeof field.min === "number" && normalized < field.min) {
        return {
          ok: false,
          fieldName: field.name,
          message: `${field.label} 不能小于 ${field.min}`,
        };
      }
      if (typeof field.max === "number" && normalized > field.max) {
        return {
          ok: false,
          fieldName: field.name,
          message: `${field.label} 不能大于 ${field.max}`,
        };
      }
      editedParams[field.name] = normalized;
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
