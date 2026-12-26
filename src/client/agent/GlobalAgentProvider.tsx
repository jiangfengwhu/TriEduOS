import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type {
  AgentContextPayload,
  AgentFocusedEntity,
  AgentPendingActionItem,
  AgentResultCard,
  AgentResultCardAction,
  AgentRunItem,
  AgentRunStepItem,
  AgentSessionItem,
  AuthUser,
  ChatImageAttachmentPayload,
  ClientAISettings,
  NotificationItem,
  UserRole,
  WorkspaceRole,
} from "../../shared/types";
import { adaptCardNavigateAction } from "./card-navigation-adapter";
import type { TutorLaunchContext } from "../components/student/SocraticTutorPanel";
import { useI18n } from "../i18n/context";
import {
  AGENT_WORKSPACE_REFRESH_EVENT,
  AgentWorkspaceActionBus,
  applyDetachContextKey,
  buildAgentContextPayload,
  buildAgentScopeKey,
  computeAgentBadges,
  filterContextLayersForRole,
  filterParentPendingActions,
  getEntityKey,
  hasEntityKeyInLayers,
  isContextLayerAllowedForRole,
  isRunActiveStatus,
  isTerminalPendingActionStatus,
  mergePendingActions,
  mergeRunStepsBySeq,
  rebuildStreamingDraftFromSteps,
  reconcileStreamingDraft,
  removeTransientContextLayer,
  resolveAgentNotificationTarget,
  resolveWorkspaceActionTargetScope,
  resolveWorkspaceRefreshDomains,
  shouldClearTransientOnTabChange,
  validateParentEntityAttachmentScope,
  type AgentActionTerminalEvent,
  type AgentContextLayer,
  type AgentNotificationTarget,
  type AgentWorkspaceAction,
  type AgentWorkspaceActionHandler,
  type AgentWorkspaceRefreshDetail,
  type PendingWorkspaceDraft,
} from "../lib/agent-store";
import { getActiveProviderRequestConfig } from "../lib/ai-settings";
import { getDefaultImagePrompt, type ChatImageAttachment } from "../lib/chat-attachments";
import {
  buildAgentDraftStorageKey,
  clearAllMemoryChatDrafts,
  createDebouncedDraftWriter,
  isChatDraftCancelledForUser,
  readChatDraft,
  type DebouncedDraftWriter,
} from "../lib/chat-draft-storage";
import { mergeUniqueAgentEntities } from "../lib/composer-commands";
import {
  ApiError,
  archiveAgentSessionApi,
  cancelAgentActionApi,
  cancelAgentRunApi,
  confirmAgentActionApi,
  createAgentRunApi,
  createAgentSessionApi,
  fetchAgentPendingActionApi,
  fetchAgentRunDetailApi,
  fetchAgentSessionDetailApi,
  invokeAgentCardToolApi,
  listAgentPendingActionsApi,
  listAgentRunsApi,
  listAgentSessionsApi,
  renameAgentSessionApi,
  retryAgentRunApi,
  streamAgentRunEventsApi,
} from "../lib/api";
import { getLocalizedErrorInfo, getLocalizedErrorMessage } from "../lib/errors";
import { reportError } from "../lib/errorReporter";
import {
  EXAM_LOCK_ERROR_MESSAGES,
  isExamInProgressAILockedError,
} from "../../shared/error-codes";
import { createKeyedDeltaBatcher, type KeyedDeltaBatcher } from "../lib/rafBatcher";
import { isAbortError } from "../lib/useAsyncResource";

export type GlobalAgentDrawerMode = "agent" | "socratic";

/**
 * 限时测验考中全局 AI 锁定状态。
 * 当学生处于限时测验倒计时作答态时为 locked=true，自动关闭抽屉并屏蔽所有 AI 唤起入口。
 */
export interface ExamLockState {
  locked: boolean;
  assignmentId?: string;
  assignmentTitle?: string;
  reason?: string;
}

export const INITIAL_EXAM_LOCK_STATE: ExamLockState = { locked: false };
export type AgentConnectionState =
  | "idle"
  | "connecting"
  | "streaming"
  | "reconnecting"
  | "disconnected";

export interface OpenAgentDrawerOptions {
  prompt?: string;
  autoSend?: boolean;
  mode?: GlobalAgentDrawerMode;
  socraticContext?: TutorLaunchContext;
  sessionId?: string;
  focusRunId?: string;
  focusActionId?: string;
  transientEntity?: AgentFocusedEntity;
}

export interface InlineAgentPromptRequest {
  id: number;
  prompt: string;
  autoSend?: boolean;
  transientEntity?: AgentFocusedEntity;
  targetSlot?: string;
}

interface ScopeSnapshot {
  sessions: AgentSessionItem[];
  activeSessionId: string | null;
  runs: AgentRunItem[];
  backgroundRuns: AgentRunItem[];
  globalRunningCount: number;
  stepsByRunId: Record<string, AgentRunStepItem[]>;
  streamingDraftByRunId: Record<string, string>;
  lastSeqByRunId: Record<string, number>;
  pendingActions: AgentPendingActionItem[];
  draftInput: string;
}

function createEmptyScopeSnapshot(): ScopeSnapshot {
  return {
    sessions: [],
    activeSessionId: null,
    runs: [],
    backgroundRuns: [],
    globalRunningCount: 0,
    stepsByRunId: {},
    streamingDraftByRunId: {},
    lastSeqByRunId: {},
    pendingActions: [],
    draftInput: "",
  };
}

export function buildHydratedStreamingDrafts(
  runs: readonly AgentRunItem[],
  stepsByRunId: Readonly<Record<string, readonly AgentRunStepItem[]>>,
  existingDrafts?: Readonly<Record<string, string>>,
): Record<string, string> {
  const next: Record<string, string> = {};
  for (const run of runs) {
    if (!isRunActiveStatus(run.status) || run.finalOutput) continue;
    const persisted = rebuildStreamingDraftFromSteps(stepsByRunId[run.id] ?? []);
    const live = existingDrafts?.[run.id] ?? "";
    const reconciled = reconcileStreamingDraft(persisted, live);
    if (reconciled) {
      next[run.id] = reconciled;
    }
  }
  return next;
}

export interface CardActionExecutionResult {
  ok: boolean;
  status?: "completed" | "awaiting_confirmation" | "failed";
  pendingActionId?: string;
  message?: string;
  deliveryStatus?: "delivered" | "queued" | "undelivered";
}

/**
 * Computes a deterministic deduplication key for an AgentResultCard so streamed
 * result_card steps and reconnected sync snapshots merge idempotently.
 */
export function getResultCardStableKey(card: AgentResultCard, fallbackIndex?: number): string {
  if (typeof card.cardId === "string" && card.cardId.trim()) {
    return `id:${card.cardId.trim()}`;
  }
  if (typeof card.auditId === "string" && card.auditId.trim()) {
    return `audit:${card.auditId.trim()}`;
  }
  const kind = String(card.uiComponent ?? card.cardType ?? card.type ?? "card").trim();
  const title = String(card.title ?? card.name ?? "").trim();
  const summary = String(card.summary ?? card.description ?? "").trim();
  if (title || summary) {
    return `sig:${kind}::${title}::${summary}`;
  }
  return `idx:${fallbackIndex ?? 0}`;
}

/**
 * Idempotently merges a single incoming AgentResultCard into an existing card list.
 */
export function mergeResultCardIntoList(
  existing: readonly AgentResultCard[],
  incoming: AgentResultCard,
): AgentResultCard[] {
  const incomingKey = getResultCardStableKey(incoming, existing.length);
  const idx = existing.findIndex((c, i) => getResultCardStableKey(c, i) === incomingKey);
  if (idx === -1) {
    return [...existing, incoming];
  }
  const next = [...existing];
  next[idx] = { ...existing[idx], ...incoming };
  return next;
}

/**
 * Projects a streamed `result_card` step directly into `run.resultCards` without
 * waiting for the final `sync` event at the end of the run.
 */
export function projectResultCardStepIntoRun(
  run: AgentRunItem,
  step: AgentRunStepItem,
): AgentRunItem {
  if (step.stepType !== "result_card") return run;
  const rawCard = step.payload?.card;
  if (!rawCard || typeof rawCard !== "object" || Array.isArray(rawCard)) {
    return run;
  }
  const nextCards = mergeResultCardIntoList(
    Array.isArray(run.resultCards) ? run.resultCards : [],
    rawCard as AgentResultCard,
  );
  return { ...run, resultCards: nextCards };
}

/**
 * Hydrates `run.resultCards` from persisted `result_card` steps so cards streamed before
 * failure, timeout, cancellation, or mid-run reload are never lost on REST hydration.
 */
export function hydrateRunCards(
  run: AgentRunItem,
  steps: readonly AgentRunStepItem[],
): AgentRunItem {
  if (!steps || steps.length === 0) return run;
  let hydrated = run;
  for (const step of steps) {
    if (step.stepType === "result_card") {
      hydrated = projectResultCardStepIntoRun(hydrated, step);
    }
  }
  return hydrated;
}

/**
 * Merges an incoming run snapshot with an existing local run while preserving any
 * locally streamed result cards across both active and terminal transitions.
 */
export function mergeUpsertedRun(
  existing: AgentRunItem | undefined,
  incoming: AgentRunItem,
): AgentRunItem {
  if (!existing) return incoming;
  if (
    Array.isArray(existing.resultCards) &&
    existing.resultCards.length > 0 &&
    (!Array.isArray(incoming.resultCards) ||
      incoming.resultCards.length < existing.resultCards.length)
  ) {
    let mergedCards = [...existing.resultCards];
    for (const c of incoming.resultCards ?? []) {
      mergedCards = mergeResultCardIntoList(mergedCards, c);
    }
    return { ...incoming, resultCards: mergedCards };
  }
  return incoming;
}

export interface SendAgentMessageOptions {
  imageDataUrl?: string;
  attachments?: ChatImageAttachmentPayload[];
}

export interface GlobalAgentActionsContextValue {
  setDraftInput: (value: string) => void;
  setDraftAttachments: (
    updater: ChatImageAttachment[] | ((prev: ChatImageAttachment[]) => ChatImageAttachment[]),
  ) => void;
  setDrawerMode: (mode: GlobalAgentDrawerMode) => void;
  openDrawer: (options?: OpenAgentDrawerOptions) => void;
  closeDrawer: () => void;
  toggleDrawer: () => void;
  sendMessage: (messageText?: string, options?: SendAgentMessageOptions) => Promise<boolean>;
  cancelRun: (runId: string) => Promise<void>;
  retryRun: (runId: string) => Promise<void>;
  refreshBackgroundRuns: () => Promise<void>;
  jumpToRun: (sessionId: string, runId: string) => Promise<void>;
  reconnectRun: (runId: string) => void;
  selectSession: (sessionId: string) => Promise<void>;
  renameSession: (sessionId: string, title: string) => Promise<boolean>;
  searchSessions: (q: string) => Promise<void>;
  archiveSession: (sessionId: string) => Promise<void>;
  startNewSession: () => void;
  openAISettings?: () => void;
  confirmAction: (
    actionId: string,
    editedParams?: Record<string, unknown>,
  ) => Promise<boolean>;
  cancelAction: (actionId: string, reason?: string) => Promise<boolean>;
  syncActionExpiry: (actionId: string) => Promise<void>;
  reinitiateExpiredAction: (payload: {
    action: AgentPendingActionItem;
    editedParams: Record<string, unknown>;
  }) => Promise<boolean>;
  executeCardAction: (
    action: AgentResultCardAction,
    card?: AgentResultCard,
  ) => Promise<CardActionExecutionResult>;
  openFromNotification: (item: NotificationItem) => Promise<void>;
  clearRestoredNotice: () => void;
  clearError: () => void;

  registerContextLayer: (sourceId: string, layer: AgentContextLayer) => void;
  unregisterContextLayer: (sourceId: string) => void;
  attachContextEntity: (entity: AgentFocusedEntity) => { ok: boolean; message?: string };
  detachContextKey: (key: string) => void;
  restoreAllContext: () => void;
  setFocusedEntityKey: (key: string | null) => void;

  dispatchWorkspaceAction: (action: AgentWorkspaceAction) => Promise<CardActionExecutionResult>;
  registerWorkspaceActionHandler: (
    sourceId: string,
    handler: AgentWorkspaceActionHandler,
    options?: { targetTab?: string; formKeys?: string[] },
  ) => void;
  unregisterWorkspaceActionHandler: (sourceId: string) => void;
  peekWorkspaceDraft: (formKey?: string) => PendingWorkspaceDraft | null;
  consumeWorkspaceDraft: (formKey?: string) => PendingWorkspaceDraft | null;
  clearWorkspaceActionNotice: () => void;
  subscribeActionTerminal: (listener: (event: AgentActionTerminalEvent) => void) => () => void;

  setSharedTutorSessionId: (sessionId: string | null) => void;
  notifyTutorSessionsUpdated: () => void;
  consumeSocraticLaunchContext: () => void;
  expandToFocusMode: () => void;
  setExamLockState: (state: ExamLockState) => void;
  setInlineHostActive: (hostId: string, active: boolean) => void;
  triggerInlinePrompt: (options: {
    prompt: string;
    autoSend?: boolean;
    transientEntity?: AgentFocusedEntity;
    targetSlot?: string;
  }) => void;
  consumeInlinePromptRequest: (requestId: number) => void;
}

export interface GlobalAgentShellContextValue {
  scopeKey: string;
  role: WorkspaceRole;
  userRole: UserRole;
  selectedChildId?: string;
  activeTab: string;
  drawerOpen: boolean;
  drawerMode: GlobalAgentDrawerMode;
  examLockState: ExamLockState;
  runningCount: number;
  pendingActionCount: number;
  sharedTutorSessionId: string | null;
  socraticLaunchContext: TutorLaunchContext | null;
  tutorSyncVersion: number;
  inlinePromptRequest: InlineAgentPromptRequest | null;
}

export interface GlobalAgentStreamContextValue {
  sessions: AgentSessionItem[];
  activeSessionId: string | null;
  runs: AgentRunItem[];
  backgroundRuns: AgentRunItem[];
  loadingBackgroundRuns: boolean;
  retryingRunIds: Record<string, boolean>;
  sessionSearchQuery: string;
  searchingSessions: boolean;
  stepsByRunId: Record<string, AgentRunStepItem[]>;
  streamingDraftByRunId: Record<string, string>;
  connectionStateByRunId: Record<string, AgentConnectionState>;
  pendingActions: AgentPendingActionItem[];
  terminalActionsById: Record<string, AgentActionTerminalEvent>;
  sending: boolean;
  loadingSession: boolean;
  draftAttachments: ChatImageAttachment[];
  error: string | null;
  errorCode: string | null;
  errorRequestId: string | null;
  restoredNotice: string | null;
  focusedRunId: string | null;
  focusedActionId: string | null;
  agentContext: AgentContextPayload;
  allContextEntities: AgentFocusedEntity[];
  detachedContextKeys: ReadonlySet<string>;
  focusedEntityKey: string | null;
  pendingWorkspaceDraft: PendingWorkspaceDraft | null;
  workspaceActionNotice: string | null;
  aiSettings: ClientAISettings;
}

export interface GlobalAgentBridgeContextValue {
  agentContext: AgentContextPayload;
  allContextEntities: AgentFocusedEntity[];
  detachedContextKeys: ReadonlySet<string>;
  focusedEntityKey: string | null;
  tutorSyncVersion: number;
}

export interface GlobalAgentContextValue
  extends GlobalAgentActionsContextValue,
    GlobalAgentShellContextValue,
    GlobalAgentStreamContextValue {
  draftInput: string;
}

const GlobalAgentActionsContext = createContext<GlobalAgentActionsContextValue | null>(null);
const GlobalAgentShellContext = createContext<GlobalAgentShellContextValue | null>(null);
const GlobalAgentBridgeContext = createContext<GlobalAgentBridgeContextValue | null>(null);
const GlobalAgentStreamContext = createContext<GlobalAgentStreamContextValue | null>(null);
const GlobalAgentDraftContext = createContext<string | null>(null);

function isDocumentHidden(): boolean {
  return typeof document !== "undefined" && document.hidden === true;
}

interface PendingNotificationIntent {
  targetScopeKey: string;
  item: NotificationItem;
  target: AgentNotificationTarget;
}

interface GlobalAgentProviderProps {
  authUser: AuthUser;
  role: WorkspaceRole;
  activeTab: string;
  selectedChildId?: string;
  aiSettings: ClientAISettings;
  onChangeTab: (tab: string) => void;
  onSelectChild?: (studentId: string | undefined) => void;
  onOpenAISettings?: () => void;
  children: ReactNode;
}

export function GlobalAgentProvider({
  authUser,
  role,
  activeTab,
  selectedChildId,
  aiSettings,
  onChangeTab,
  onSelectChild,
  onOpenAISettings,
  children,
}: GlobalAgentProviderProps) {
  const { locale, t } = useI18n();
  const tRef = useRef(t);
  tRef.current = t;

  const scopeKey = buildAgentScopeKey(
    authUser.id,
    role,
    role === "parent" ? selectedChildId : undefined,
  );
  const scopeKeyRef = useRef(scopeKey);
  scopeKeyRef.current = scopeKey;
  const prevScopeKeyRef = useRef(scopeKey);
  const authUserIdRef = useRef(authUser.id);
  authUserIdRef.current = authUser.id;

  const userIdentityRef = useRef(`${authUser.id}::${role}`);
  const scopeCacheRef = useRef<Map<string, ScopeSnapshot>>(new Map());
  const bootstrappedScopesRef = useRef<Set<string>>(new Set());
  const bootstrappingScopeRef = useRef<string | null>(null);
  const workspaceActionBusRef = useRef<AgentWorkspaceActionBus | null>(null);
  if (!workspaceActionBusRef.current) {
    workspaceActionBusRef.current = new AgentWorkspaceActionBus();
  }
  const runAbortControllersRef = useRef<Map<string, AbortController>>(new Map());
  const pollTimersRef = useRef<Map<string, number>>(new Map());
  const bootstrapAbortRef = useRef<AbortController | null>(null);
  const sessionSelectSeqRef = useRef(0);
  const sessionSelectAbortRef = useRef<AbortController | null>(null);
  const sessionSearchSeqRef = useRef(0);
  const sessionSearchAbortRef = useRef<AbortController | null>(null);
  const notificationAbortRef = useRef<AbortController | null>(null);
  const pendingNotificationIntentRef = useRef<PendingNotificationIntent | null>(null);
  const notificationIntentInFlightRef = useRef<string | null>(null);
  const executeNotificationTargetRef = useRef<
    ((item: NotificationItem, target: AgentNotificationTarget) => Promise<void>) | null
  >(null);
  const deltaBatcherRef = useRef<KeyedDeltaBatcher | null>(null);

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerMode, setDrawerMode] = useState<GlobalAgentDrawerMode>("agent");
  const activeInlineHostsRef = useRef<Set<string>>(new Set());
  const [inlineHostActiveCount, setInlineHostActiveCount] = useState(0);
  const inlinePromptSeqRef = useRef(0);
  const [inlinePromptRequest, setInlinePromptRequest] =
    useState<InlineAgentPromptRequest | null>(null);
  const [examLockState, setExamLockStateInternal] = useState<ExamLockState>(INITIAL_EXAM_LOCK_STATE);
  const examLockStateRef = useRef<ExamLockState>(examLockState);
  examLockStateRef.current = examLockState;
  const [sessions, setSessions] = useState<AgentSessionItem[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [runs, setRuns] = useState<AgentRunItem[]>([]);
  const [backgroundRuns, setBackgroundRuns] = useState<AgentRunItem[]>([]);
  const [globalRunningCount, setGlobalRunningCount] = useState(0);
  const [loadingBackgroundRuns, setLoadingBackgroundRuns] = useState(false);
  const [retryingRunIds, setRetryingRunIds] = useState<Record<string, boolean>>({});
  const retryingRunIdsRef = useRef<Record<string, boolean>>({});
  const [sessionSearchQuery, setSessionSearchQuery] = useState("");
  const [searchingSessions, setSearchingSessions] = useState(false);
  const sessionsRef = useRef<AgentSessionItem[]>(sessions);
  sessionsRef.current = sessions;
  const [stepsByRunId, setStepsByRunId] = useState<Record<string, AgentRunStepItem[]>>({});
  const stepsByRunIdRef = useRef<Record<string, AgentRunStepItem[]>>(stepsByRunId);
  stepsByRunIdRef.current = stepsByRunId;
  const [streamingDraftByRunId, setStreamingDraftByRunId] = useState<Record<string, string>>({});
  if (!deltaBatcherRef.current) {
    deltaBatcherRef.current = createKeyedDeltaBatcher((deltasByRunId) => {
      const entries = Object.entries(deltasByRunId);
      if (entries.length === 0) return;
      setStreamingDraftByRunId((prev) => {
        const next = { ...prev };
        for (const [runId, chunk] of entries) {
          next[runId] = (next[runId] ?? "") + chunk;
        }
        return next;
      });
    });
  }
  const [connectionStateByRunId, setConnectionStateByRunId] = useState<
    Record<string, AgentConnectionState>
  >({});
  const [lastSeqByRunId, setLastSeqByRunId] = useState<Record<string, number>>({});
  const [pendingActions, setPendingActions] = useState<AgentPendingActionItem[]>([]);
  const [draftInput, setDraftInput] = useState(() =>
    readChatDraft(buildAgentDraftStorageKey(scopeKey)),
  );
  const draftWriterRef = useRef<DebouncedDraftWriter | null>(null);
  if (!draftWriterRef.current) {
    draftWriterRef.current = createDebouncedDraftWriter();
  }
  const loadedDraftScopeRef = useRef(scopeKey);
  const [sending, setSending] = useState(false);
  const [loadingSession, setLoadingSession] = useState(false);
  const [draftAttachments, setDraftAttachmentsState] = useState<ChatImageAttachment[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [errorRequestId, setErrorRequestId] = useState<string | null>(null);
  const setErrorFromUnknown = useCallback((err: unknown, fallback?: string) => {
    const info = getLocalizedErrorInfo(err, tRef.current, fallback);
    setError(info.message);
    setErrorCode(info.code ?? (info.isQuotaExceeded ? "AI_DAILY_QUOTA_EXCEEDED" : null));
    setErrorRequestId(info.requestId ?? null);
  }, []);
  const resetError = useCallback(() => {
    setError(null);
    setErrorCode(null);
    setErrorRequestId(null);
  }, []);
  const [restoredNotice, setRestoredNotice] = useState<string | null>(null);
  const [workspaceActionNotice, setWorkspaceActionNotice] = useState<string | null>(null);
  const [pendingWorkspaceDraft, setPendingWorkspaceDraft] =
    useState<PendingWorkspaceDraft | null>(null);
  const pendingWorkspaceDraftRef = useRef<PendingWorkspaceDraft | null>(null);
  const consumedDraftIdsRef = useRef<Set<string>>(new Set());
  const draftExpiryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [terminalActionsById, setTerminalActionsById] = useState<
    Record<string, AgentActionTerminalEvent>
  >({});
  const terminalActionListenersRef = useRef<Set<(event: AgentActionTerminalEvent) => void>>(
    new Set(),
  );
  const emittedTerminalActionKeysRef = useRef<Set<string>>(new Set());
  const [focusedRunId, setFocusedRunId] = useState<string | null>(null);
  const [focusedActionId, setFocusedActionId] = useState<string | null>(null);

  // Student Socratic bridge state
  const [sharedTutorSessionId, setSharedTutorSessionId] = useState<string | null>(null);
  const [socraticLaunchContext, setSocraticLaunchContext] = useState<TutorLaunchContext | null>(
    null,
  );
  const [tutorSyncVersion, setTutorSyncVersion] = useState(0);
  const notifyTutorSessionsUpdated = useCallback(() => {
    setTutorSyncVersion((v) => v + 1);
  }, []);

  // Declarative context bridge registry
  const [contextLayers, setContextLayers] = useState<Record<string, AgentContextLayer>>({});
  const [detachedContextKeys, setDetachedContextKeys] = useState<Set<string>>(() => new Set());
  const [focusedEntityKey, setFocusedEntityKey] = useState<string | null>(null);
  const contextLayersRef = useRef(contextLayers);
  contextLayersRef.current = contextLayers;
  const detachedContextKeysRef = useRef(detachedContextKeys);
  detachedContextKeysRef.current = detachedContextKeys;
  const prevActiveTabRef = useRef(activeTab);
  const pendingFocusEntityTabRef = useRef<string | null>(null);

  // Refs for keeping GlobalAgentActionsContext callbacks reference-stable across renders
  const roleRef = useRef(role);
  roleRef.current = role;
  const activeTabRef = useRef(activeTab);
  activeTabRef.current = activeTab;
  const selectedChildIdRef = useRef(selectedChildId);
  selectedChildIdRef.current = selectedChildId;
  const localeRef = useRef(locale);
  localeRef.current = locale;
  const aiSettingsRef = useRef(aiSettings);
  aiSettingsRef.current = aiSettings;
  const onChangeTabRef = useRef(onChangeTab);
  onChangeTabRef.current = onChangeTab;
  const onSelectChildRef = useRef(onSelectChild);
  onSelectChildRef.current = onSelectChild;
  const onOpenAISettingsRef = useRef(onOpenAISettings);
  onOpenAISettingsRef.current = onOpenAISettings;

  const drawerOpenRef = useRef(drawerOpen);
  drawerOpenRef.current = drawerOpen;
  const activeSessionIdRef = useRef(activeSessionId);
  activeSessionIdRef.current = activeSessionId;
  const runsRef = useRef(runs);
  runsRef.current = runs;
  const pendingActionsRef = useRef(pendingActions);
  pendingActionsRef.current = pendingActions;
  const draftInputRef = useRef(draftInput);
  draftInputRef.current = draftInput;
  const sendingRef = useRef(sending);
  sendingRef.current = sending;
  const lastSeqRef = useRef<Record<string, number>>(lastSeqByRunId);
  lastSeqRef.current = lastSeqByRunId;

  const shouldStreamBeActive = useCallback(() => {
    return (drawerOpenRef.current || activeInlineHostsRef.current.size > 0) && !isDocumentHidden();
  }, []);

  const pauseAllRunStreams = useCallback(() => {
    deltaBatcherRef.current?.cancel();
    for (const controller of runAbortControllersRef.current.values()) {
      controller.abort();
    }
    runAbortControllersRef.current.clear();
    for (const timerId of pollTimersRef.current.values()) {
      clearTimeout(timerId);
    }
    pollTimersRef.current.clear();
  }, []);

  const abortAllActiveConnections = useCallback(() => {
    bootstrapAbortRef.current?.abort();
    bootstrapAbortRef.current = null;
    bootstrappingScopeRef.current = null;
    sessionSelectSeqRef.current += 1;
    sessionSelectAbortRef.current?.abort();
    sessionSelectAbortRef.current = null;
    sessionSearchSeqRef.current += 1;
    sessionSearchAbortRef.current?.abort();
    sessionSearchAbortRef.current = null;
    notificationAbortRef.current?.abort();
    notificationAbortRef.current = null;
    notificationIntentInFlightRef.current = null;
    pauseAllRunStreams();
  }, [pauseAllRunStreams]);

  // Cleanup all active streams/timers on unmount (e.g. sign out)
  useEffect(() => {
    return () => {
      abortAllActiveConnections();
    };
  }, [abortAllActiveConnections]);

  const updateLastSeq = useCallback((runId: string, seq: number) => {
    const current = lastSeqRef.current[runId] ?? 0;
    if (seq <= current) return;
    lastSeqRef.current = { ...lastSeqRef.current, [runId]: seq };
    setLastSeqByRunId((prev) => {
      const prevSeq = prev[runId] ?? 0;
      return seq > prevSeq ? { ...prev, [runId]: seq } : prev;
    });
  }, []);

  const upsertRun = useCallback((incoming: AgentRunItem) => {
    setRuns((prev) => {
      const idx = prev.findIndex((r) => r.id === incoming.id);
      let next: AgentRunItem[];
      if (idx === -1) {
        if (activeSessionIdRef.current && incoming.sessionId !== activeSessionIdRef.current) {
          return prev;
        }
        next = [...prev, incoming];
      } else {
        next = [...prev];
        next[idx] = mergeUpsertedRun(prev[idx], incoming);
      }
      runsRef.current = next;
      return next;
    });
    setBackgroundRuns((prev) => {
      const idx = prev.findIndex((r) => r.id === incoming.id);
      let next: AgentRunItem[];
      if (idx === -1) {
        next = [incoming, ...prev].slice(0, 40);
      } else {
        next = [...prev];
        next[idx] = mergeUpsertedRun(prev[idx], incoming);
      }
      const activeCount = next.filter((r) => isRunActiveStatus(r.status)).length;
      setGlobalRunningCount(activeCount);
      return next;
    });
    if (incoming.finalOutput || !isRunActiveStatus(incoming.status)) {
      deltaBatcherRef.current?.cancel(incoming.id);
      setStreamingDraftByRunId((prev) => {
        if (!(incoming.id in prev)) return prev;
        const next = { ...prev };
        delete next[incoming.id];
        return next;
      });
    }
  }, []);

  const mergeSteps = useCallback(
    (runId: string, incomingSteps: AgentRunStepItem[]): AgentRunStepItem[] => {
      if (incomingSteps.length === 0) return stepsByRunIdRef.current[runId] ?? [];
      const mergedImmediate = mergeRunStepsBySeq(
        stepsByRunIdRef.current[runId] ?? [],
        incomingSteps,
      );
      stepsByRunIdRef.current = { ...stepsByRunIdRef.current, [runId]: mergedImmediate.steps };
      setStepsByRunId((prev) => {
        const merged = mergeRunStepsBySeq(prev[runId] ?? [], incomingSteps);
        return { ...prev, [runId]: merged.steps };
      });
      const maxIncomingSeq = mergedImmediate.lastSeq;
      if (maxIncomingSeq > 0) {
        updateLastSeq(runId, maxIncomingSeq);
      }
      return mergedImmediate.steps;
    },
    [updateLastSeq],
  );

  const getParentAllowedSessionIds = useCallback(
    (extraSessionIds?: readonly string[]): Set<string> => {
      const allowed = new Set<string>();
      for (const s of sessionsRef.current) {
        if (s.id) allowed.add(s.id);
      }
      if (activeSessionIdRef.current) {
        allowed.add(activeSessionIdRef.current);
      }
      if (extraSessionIds) {
        for (const id of extraSessionIds) {
          if (id) allowed.add(id);
        }
      }
      return allowed;
    },
    [],
  );

  const broadcastTerminalAction = useCallback(
    (action: AgentPendingActionItem, explicitResult?: Record<string, unknown> | null) => {
      if (!isTerminalPendingActionStatus(action.status)) return;
      const dedupKey = `${action.id}:${action.status}:${action.updatedAt || ""}`;
      if (emittedTerminalActionKeysRef.current.has(dedupKey)) return;
      emittedTerminalActionKeysRef.current.add(dedupKey);
      if (emittedTerminalActionKeysRef.current.size > 400) {
        const first = emittedTerminalActionKeysRef.current.values().next().value;
        if (first) emittedTerminalActionKeysRef.current.delete(first);
      }

      const event: AgentActionTerminalEvent = {
        actionId: action.id,
        toolName: action.toolName,
        status: action.status,
        paramsSnapshot: action.paramsSnapshot,
        editedParams: action.editedParams ?? null,
        result: explicitResult ?? action.result ?? null,
        errorMessage: action.errorMessage ?? null,
        updatedAt: action.updatedAt,
      };

      setTerminalActionsById((prev) => {
        const existing = prev[action.id];
        if (
          existing &&
          existing.status === event.status &&
          existing.updatedAt === event.updatedAt &&
          existing.result === event.result
        ) {
          return prev;
        }
        return { ...prev, [action.id]: event };
      });

      for (const listener of terminalActionListenersRef.current) {
        try {
          listener(event);
        } catch {
          // 单个订阅者异常不应影响其他终态广播
        }
      }

      if (action.status === "executed" && typeof window !== "undefined") {
        const domains = resolveWorkspaceRefreshDomains(action.toolName);
        if (domains.length > 0) {
          const detail: AgentWorkspaceRefreshDetail = {
            ...event,
            domains,
          };
          window.dispatchEvent(
            new CustomEvent<AgentWorkspaceRefreshDetail>(AGENT_WORKSPACE_REFRESH_EVENT, {
              detail,
            }),
          );
        }
      }
    },
    [],
  );

  const subscribeActionTerminal = useCallback(
    (listener: (event: AgentActionTerminalEvent) => void): (() => void) => {
      terminalActionListenersRef.current.add(listener);
      return () => {
        terminalActionListenersRef.current.delete(listener);
      };
    },
    [],
  );

  const mergeActions = useCallback(
    (incoming: AgentPendingActionItem[]) => {
      if (incoming.length === 0) return;
      const scopedIncoming =
        roleRef.current === "parent"
          ? filterParentPendingActions(
              incoming,
              selectedChildIdRef.current,
              getParentAllowedSessionIds(),
            )
          : incoming;
      if (scopedIncoming.length === 0) return;
      setPendingActions((prev) => {
        const next = mergePendingActions(prev, scopedIncoming);
        pendingActionsRef.current = next;
        return next;
      });
      for (const act of scopedIncoming) {
        if (isTerminalPendingActionStatus(act.status)) {
          broadcastTerminalAction(act);
        }
      }
    },
    [broadcastTerminalAction, getParentAllowedSessionIds],
  );

  // Track a running/queued AgentRun via SSE + incremental afterSeq reconnect until terminal/paused
  const trackRun = useCallback(
    (runId: string, initialSeq?: number) => {
      if (!shouldStreamBeActive()) {
        return;
      }
      const capturedScope = scopeKeyRef.current;

      // Flush buffered deltas & cancel any existing tracker for this runId before starting a fresh stream
      deltaBatcherRef.current?.flush(runId);
      const existingCtrl = runAbortControllersRef.current.get(runId);
      if (existingCtrl) {
        existingCtrl.abort();
      }
      const existingTimer = pollTimersRef.current.get(runId);
      if (existingTimer !== undefined) {
        clearTimeout(existingTimer);
        pollTimersRef.current.delete(runId);
      }

      const controller = new AbortController();
      runAbortControllersRef.current.set(runId, controller);

      const setConnState = (state: AgentConnectionState) => {
        if (scopeKeyRef.current !== capturedScope || controller.signal.aborted) return;
        setConnectionStateByRunId((prev) =>
          prev[runId] === state ? prev : { ...prev, [runId]: state },
        );
      };

      const pump = async (cursorSeq: number, attempt: number) => {
        if (
          controller.signal.aborted ||
          scopeKeyRef.current !== capturedScope ||
          !shouldStreamBeActive()
        ) {
          if (runAbortControllersRef.current.get(runId) === controller) {
            runAbortControllersRef.current.delete(runId);
          }
          return;
        }
        setConnState(attempt > 0 ? "reconnecting" : "connecting");
        try {
          const result = await streamAgentRunEventsApi(runId, cursorSeq, {
            signal: controller.signal,
            onSnapshot: (snap) => {
              if (scopeKeyRef.current !== capturedScope || controller.signal.aborted) return;
              upsertRun(snap.run);
              if (snap.pendingActions?.length) mergeActions(snap.pendingActions);
              if (typeof snap.lastSeq === "number") {
                updateLastSeq(runId, snap.lastSeq);
              }
              setConnState(isRunActiveStatus(snap.run.status) ? "streaming" : "idle");
            },
            onDelta: (ev) => {
              if (scopeKeyRef.current !== capturedScope || controller.signal.aborted) return;
              setConnState("streaming");
              deltaBatcherRef.current?.push(runId, ev.delta);
            },
            onStep: (step) => {
              if (scopeKeyRef.current !== capturedScope || controller.signal.aborted) return;
              setConnState("streaming");
              const mergedSteps = mergeSteps(runId, [step]);
              if (step.stepType === "assistant_delta") {
                deltaBatcherRef.current?.flush(runId);
                const persistedDraft = rebuildStreamingDraftFromSteps(mergedSteps);
                if (persistedDraft) {
                  setStreamingDraftByRunId((prev) => {
                    const currentRun = runsRef.current.find((r) => r.id === runId);
                    if (
                      currentRun &&
                      (currentRun.finalOutput || !isRunActiveStatus(currentRun.status))
                    ) {
                      return prev;
                    }
                    const nextDraft = reconcileStreamingDraft(persistedDraft, prev[runId] ?? "");
                    if (prev[runId] === nextDraft) return prev;
                    return { ...prev, [runId]: nextDraft };
                  });
                }
              }
              if (step.stepType === "result_card") {
                setRuns((prev) => {
                  const next = prev.map((r) =>
                    r.id === runId ? projectResultCardStepIntoRun(r, step) : r,
                  );
                  runsRef.current = next;
                  return next;
                });
              }
            },
            onSync: (sync) => {
              if (scopeKeyRef.current !== capturedScope || controller.signal.aborted) return;
              const isTerminalOrFinal = Boolean(
                sync.run && (sync.run.finalOutput || !isRunActiveStatus(sync.run.status)),
              );
              if (isTerminalOrFinal) {
                deltaBatcherRef.current?.cancel(runId);
              } else {
                deltaBatcherRef.current?.flush(runId);
              }
              if (sync.run) {
                upsertRun(sync.run);
                if (!isRunActiveStatus(sync.run.status)) {
                  setConnState("idle");
                }
              }
              if (!isTerminalOrFinal) {
                const persistedDraft = rebuildStreamingDraftFromSteps(
                  stepsByRunIdRef.current[runId] ?? [],
                );
                if (persistedDraft) {
                  setStreamingDraftByRunId((prev) => {
                    const nextDraft = reconcileStreamingDraft(persistedDraft, prev[runId] ?? "");
                    if (prev[runId] === nextDraft) return prev;
                    return { ...prev, [runId]: nextDraft };
                  });
                }
              }
              if (sync.pendingActions?.length) mergeActions(sync.pendingActions);
              updateLastSeq(runId, sync.lastSeq);
            },
            onDone: () => {
              if (scopeKeyRef.current === capturedScope && !controller.signal.aborted) {
                deltaBatcherRef.current?.flush(runId);
              }
              setConnState("idle");
            },
          });

          if (
            controller.signal.aborted ||
            scopeKeyRef.current !== capturedScope ||
            !shouldStreamBeActive()
          ) {
            deltaBatcherRef.current?.cancel(runId);
            if (runAbortControllersRef.current.get(runId) === controller) {
              runAbortControllersRef.current.delete(runId);
            }
            return;
          }

          deltaBatcherRef.current?.flush(runId);

          const nextSeq = Math.max(cursorSeq, lastSeqRef.current[runId] ?? 0, result.lastSeq ?? cursorSeq);
          updateLastSeq(runId, nextSeq);
          const status = result.status ?? result.run?.status;

          if (status && isRunActiveStatus(status)) {
            if (attempt < 40 && shouldStreamBeActive()) {
              setConnState("reconnecting");
              const timerId = setTimeout(() => {
                pollTimersRef.current.delete(runId);
                if (
                  controller.signal.aborted ||
                  scopeKeyRef.current !== capturedScope ||
                  !shouldStreamBeActive()
                ) {
                  return;
                }
                void pump(Math.max(nextSeq, lastSeqRef.current[runId] ?? 0), attempt + 1);
              }, 600) as unknown as number;
              pollTimersRef.current.set(runId, timerId);
            } else {
              const streamActive = shouldStreamBeActive();
              setConnState(streamActive ? "disconnected" : "idle");
              if (streamActive) {
                reportError({
                  errorType: "AgentStreamDisconnected",
                  message: "Agent SSE stream disconnected after reaching reconnect limit",
                  metadata: {
                    runId,
                    attempt,
                    cursorSeq: nextSeq,
                    reason: "stream_reconnect_exhausted",
                  },
                });
              }
              runAbortControllersRef.current.delete(runId);
            }
          } else {
            setConnState("idle");
            runAbortControllersRef.current.delete(runId);
          }
        } catch (err) {
          if (
            isAbortError(err) ||
            controller.signal.aborted ||
            scopeKeyRef.current !== capturedScope ||
            !shouldStreamBeActive()
          ) {
            deltaBatcherRef.current?.cancel(runId);
            if (runAbortControllersRef.current.get(runId) === controller) {
              runAbortControllersRef.current.delete(runId);
            }
            return;
          }
          // Flush any buffered tokens before attempting SSE fallback / reconnect
          deltaBatcherRef.current?.flush(runId);
          // Fallback to incremental GET /api/agent/runs/:runId?afterSeq=... on transient SSE drop
          if (attempt < 15 && shouldStreamBeActive()) {
            setConnState("reconnecting");
            const timerId = setTimeout(async () => {
              pollTimersRef.current.delete(runId);
              if (
                controller.signal.aborted ||
                scopeKeyRef.current !== capturedScope ||
                !shouldStreamBeActive()
              ) {
                return;
              }
              try {
                const effectiveCursor = Math.max(cursorSeq, lastSeqRef.current[runId] ?? 0);
                const detail = await fetchAgentRunDetailApi(runId, effectiveCursor, controller.signal);
                if (scopeKeyRef.current !== capturedScope || controller.signal.aborted) return;
                const hydratedRun = hydrateRunCards(detail.run, detail.steps);
                upsertRun(hydratedRun);
                const mergedSteps = mergeSteps(runId, detail.steps);
                if (isRunActiveStatus(hydratedRun.status) && !hydratedRun.finalOutput) {
                  deltaBatcherRef.current?.flush(runId);
                  const persistedDraft = rebuildStreamingDraftFromSteps(mergedSteps);
                  if (persistedDraft) {
                    setStreamingDraftByRunId((prev) => {
                      const nextDraft = reconcileStreamingDraft(persistedDraft, prev[runId] ?? "");
                      if (prev[runId] === nextDraft) return prev;
                      return { ...prev, [runId]: nextDraft };
                    });
                  }
                }
                mergeActions(detail.pendingActions);
                updateLastSeq(runId, detail.lastSeq);
                if (isRunActiveStatus(detail.run.status) && shouldStreamBeActive()) {
                  void pump(Math.max(effectiveCursor, detail.lastSeq), attempt + 1);
                } else {
                  setConnState("idle");
                  runAbortControllersRef.current.delete(runId);
                }
              } catch (fallbackErr) {
                if (!controller.signal.aborted && !isAbortError(fallbackErr) && shouldStreamBeActive()) {
                  setConnState("disconnected");
                  reportError({
                    error: fallbackErr,
                    errorType: "AgentStreamDisconnected",
                    message:
                      fallbackErr instanceof Error
                        ? fallbackErr.message
                        : "Agent SSE fallback run detail fetch failed",
                    stack: fallbackErr instanceof Error ? fallbackErr.stack : undefined,
                    metadata: {
                      runId,
                      attempt,
                      cursorSeq: Math.max(cursorSeq, lastSeqRef.current[runId] ?? 0),
                      reason: "fallback_fetch_failed",
                    },
                  });
                }
                runAbortControllersRef.current.delete(runId);
              }
            }, 1200) as unknown as number;
            pollTimersRef.current.set(runId, timerId);
          } else {
            setConnState("disconnected");
            reportError({
              error: err,
              errorType: "AgentStreamDisconnected",
              message:
                err instanceof Error
                  ? err.message
                  : "Agent SSE stream disconnected after max retries",
              stack: err instanceof Error ? err.stack : undefined,
              metadata: {
                runId,
                attempt,
                cursorSeq: Math.max(cursorSeq, lastSeqRef.current[runId] ?? 0),
                reason: "max_retries_exhausted",
              },
            });
            runAbortControllersRef.current.delete(runId);
          }
        }
      };

      const startSeq = initialSeq ?? lastSeqRef.current[runId] ?? 0;
      void pump(startSeq, 0);
    },
    [mergeActions, mergeSteps, shouldStreamBeActive, updateLastSeq, upsertRun],
  );

  const resumeActiveRunStreams = useCallback(() => {
    if (!shouldStreamBeActive()) return;
    const activeRuns = runsRef.current.filter((run) => isRunActiveStatus(run.status));
    if (activeRuns.length > 0) {
      setStreamingDraftByRunId((prev) => {
        let changed = false;
        const next = { ...prev };
        for (const run of activeRuns) {
          if (run.finalOutput) continue;
          const persisted = rebuildStreamingDraftFromSteps(stepsByRunIdRef.current[run.id] ?? []);
          if (!persisted) continue;
          const reconciled = reconcileStreamingDraft(persisted, prev[run.id] ?? "");
          if (reconciled !== (prev[run.id] ?? "")) {
            next[run.id] = reconciled;
            changed = true;
          }
        }
        return changed ? next : prev;
      });
    }
    for (const run of activeRuns) {
      if (runAbortControllersRef.current.has(run.id)) continue;
      trackRun(run.id, lastSeqRef.current[run.id] ?? run.lastSeq ?? 0);
    }
  }, [shouldStreamBeActive, trackRun]);

  const reconnectRun = useCallback(
    (runId: string) => {
      trackRun(runId, lastSeqRef.current[runId] ?? 0);
    },
    [trackRun],
  );

  const ensureBootstrapped = useCallback(
    async (targetScope: string) => {
      if (
        bootstrappedScopesRef.current.has(targetScope) ||
        bootstrappingScopeRef.current === targetScope
      ) {
        return;
      }

      bootstrapAbortRef.current?.abort();
      const controller = new AbortController();
      bootstrapAbortRef.current = controller;
      bootstrappingScopeRef.current = targetScope;

      try {
        const studentParam = roleRef.current === "parent" ? selectedChildIdRef.current : undefined;
        const [sessRes, actRes, runsListRes] = await Promise.all([
          listAgentSessionsApi({ studentId: studentParam, limit: 20 }, controller.signal),
          listAgentPendingActionsApi({ status: "pending", limit: 20 }, controller.signal),
          listAgentRunsApi({ studentId: studentParam, limit: 30 }, controller.signal).catch(() => ({
            runs: [] as AgentRunItem[],
            runningCount: 0,
          })),
        ]);
        if (controller.signal.aborted || scopeKeyRef.current !== targetScope) return;

        bootstrappedScopesRef.current.add(targetScope);
        if (bootstrappingScopeRef.current === targetScope) {
          bootstrappingScopeRef.current = null;
        }

        setSessions(sessRes.sessions);
        setBackgroundRuns(runsListRes.runs);
        setGlobalRunningCount(runsListRes.runningCount);
        // 家长作用域安全过滤：显式 studentId 严格匹配当前子女，全局公告回执校验当前家长会话范围
        const scopedActions =
          roleRef.current === "parent"
            ? filterParentPendingActions(
                actRes.actions,
                selectedChildIdRef.current,
                getParentAllowedSessionIds(sessRes.sessions.map((s) => s.id)),
              )
            : actRes.actions;
        setPendingActions((prev) => {
          const next =
            notificationIntentInFlightRef.current === targetScope
              ? mergePendingActions(prev, scopedActions)
              : scopedActions;
          pendingActionsRef.current = next;
          return next;
        });

        // Do not clobber a session that was already opened, created, or targeted by a notification while bootstrapping
        if (
          activeSessionIdRef.current ||
          runsRef.current.length > 0 ||
          notificationIntentInFlightRef.current === targetScope
        ) {
          return;
        }

        const cached = scopeCacheRef.current.get(targetScope);
        const targetSession =
          (cached?.activeSessionId
            ? sessRes.sessions.find((s) => s.id === cached.activeSessionId)
            : null) ?? sessRes.sessions[0];

        if (targetSession && targetSession.lastRunId) {
          const detail = await fetchAgentSessionDetailApi(targetSession.id, controller.signal);
          if (controller.signal.aborted || scopeKeyRef.current !== targetScope) return;
          if (
            activeSessionIdRef.current ||
            runsRef.current.length > 0 ||
            notificationIntentInFlightRef.current === targetScope
          ) {
            return;
          }

          activeSessionIdRef.current = detail.session.id;
          setActiveSessionId(detail.session.id);

          const grouped: Record<string, AgentRunStepItem[]> = {};
          const seqMap: Record<string, number> = {};
          for (const step of detail.steps) {
            if (!grouped[step.runId]) grouped[step.runId] = [];
            grouped[step.runId].push(step);
            seqMap[step.runId] = Math.max(seqMap[step.runId] ?? 0, step.seq);
          }
          const hydratedRuns = detail.runs.map((run) =>
            hydrateRunCards(run, grouped[run.id] ?? []),
          );
          runsRef.current = hydratedRuns;
          setRuns(hydratedRuns);
          for (const run of hydratedRuns) {
            if (typeof run.lastSeq === "number") {
              seqMap[run.id] = Math.max(seqMap[run.id] ?? 0, run.lastSeq);
            }
          }
          stepsByRunIdRef.current = grouped;
          setStepsByRunId(grouped);
          setStreamingDraftByRunId((prev) =>
            buildHydratedStreamingDrafts(hydratedRuns, grouped, prev),
          );
          lastSeqRef.current = seqMap;
          setLastSeqByRunId(seqMap);
          mergeActions(detail.pendingActions);

          if (shouldStreamBeActive()) {
            for (const run of hydratedRuns) {
              if (isRunActiveStatus(run.status)) {
                trackRun(run.id, seqMap[run.id] ?? run.lastSeq);
              }
            }
          }
        }
      } catch (err) {
        if (bootstrappingScopeRef.current === targetScope) {
          bootstrappingScopeRef.current = null;
        }
        if (isAbortError(err) || controller.signal.aborted) return;
        // Silent fallback on initial bootstrap (e.g., if offline)
      }
    },
    [getParentAllowedSessionIds, mergeActions, shouldStreamBeActive, trackRun],
  );

  // Persist current scope snapshot into cache & debounced localStorage whenever state changes (same identity)
  useEffect(() => {
    const currentIdentity = `${authUser.id}::${role}`;
    if (userIdentityRef.current !== currentIdentity) return;
    if (loadedDraftScopeRef.current !== scopeKey) return;
    scopeCacheRef.current.set(scopeKey, {
      sessions,
      activeSessionId,
      runs,
      backgroundRuns,
      globalRunningCount,
      stepsByRunId,
      streamingDraftByRunId,
      lastSeqByRunId,
      pendingActions,
      draftInput,
    });
    draftWriterRef.current?.schedule(buildAgentDraftStorageKey(scopeKey), draftInput);
  }, [
    authUser.id,
    role,
    scopeKey,
    sessions,
    activeSessionId,
    runs,
    backgroundRuns,
    globalRunningCount,
    stepsByRunId,
    streamingDraftByRunId,
    lastSeqByRunId,
    pendingActions,
    draftInput,
  ]);

  // Flush pending debounced draft write before page reload; cancel on unmount so sign-out cleanup is never reverted
  useEffect(() => {
    const handleBeforeUnload = () => {
      draftWriterRef.current?.flush();
    };
    if (typeof window !== "undefined") {
      window.addEventListener("beforeunload", handleBeforeUnload);
    }
    return () => {
      if (typeof window !== "undefined") {
        window.removeEventListener("beforeunload", handleBeforeUnload);
      }
      draftWriterRef.current?.cancel();
    };
  }, []);

  // Strict isolation on userId / role / scopeId (selectedChildId) change
  useEffect(() => {
    const nextIdentity = `${authUser.id}::${role}`;
    const identityChanged = userIdentityRef.current !== nextIdentity;
    const prevScopeKey = prevScopeKeyRef.current;
    prevScopeKeyRef.current = scopeKey;

    // Always abort previous scope's active streams before switching
    abortAllActiveConnections();

    if (identityChanged) {
      // Cross-account or cross-role switch: unconditionally wipe all queued actions, drafts, intents, and caches
      pendingNotificationIntentRef.current = null;
      workspaceActionBusRef.current?.clearAll();
      if (draftExpiryTimerRef.current !== null) {
        clearTimeout(draftExpiryTimerRef.current);
        draftExpiryTimerRef.current = null;
      }
      pendingWorkspaceDraftRef.current = null;
      consumedDraftIdsRef.current.clear();
      setPendingWorkspaceDraft(null);
      setWorkspaceActionNotice(null);

      // Cancel pending draft write if the previous user is departing/removed; otherwise flush
      // to its own scoped key during normal multi-account switches before clearing memory fallback.
      const prevUserId = userIdentityRef.current.split("::")[0];
      if (isChatDraftCancelledForUser(prevUserId)) {
        draftWriterRef.current?.cancel();
      } else {
        draftWriterRef.current?.flush();
      }
      clearAllMemoryChatDrafts();
      userIdentityRef.current = nextIdentity;
      scopeCacheRef.current.clear();
      bootstrappedScopesRef.current.clear();
      bootstrappingScopeRef.current = null;
      drawerOpenRef.current = false;
      setDrawerOpen(false);
      setDrawerMode("agent");
      setSharedTutorSessionId(null);
      setSocraticLaunchContext(null);
      pendingFocusEntityTabRef.current = null;
      contextLayersRef.current = {};
      setContextLayers({});
      const emptyDetached = new Set<string>();
      detachedContextKeysRef.current = emptyDetached;
      setDetachedContextKeys(emptyDetached);
      setFocusedEntityKey(null);
    } else {
      // Same user+role, different scopeId (e.g., parent switched child)
      draftWriterRef.current?.flush();
      // Only clear the previous child's queued actions so target-child drafts queued for
      // `scopeKey` survive the child switch and can be consumed immediately after rebindScope.
      if (prevScopeKey !== scopeKey) {
        workspaceActionBusRef.current?.clearScope(prevScopeKey);
      }
      if (
        pendingWorkspaceDraftRef.current &&
        pendingWorkspaceDraftRef.current.scopeKey !== scopeKey
      ) {
        if (draftExpiryTimerRef.current !== null) {
          clearTimeout(draftExpiryTimerRef.current);
          draftExpiryTimerRef.current = null;
        }
        pendingWorkspaceDraftRef.current = null;
        consumedDraftIdsRef.current.clear();
        setPendingWorkspaceDraft(null);
        setWorkspaceActionNotice(null);
      } else if (!pendingWorkspaceDraftRef.current) {
        if (draftExpiryTimerRef.current !== null) {
          clearTimeout(draftExpiryTimerRef.current);
          draftExpiryTimerRef.current = null;
        }
        setWorkspaceActionNotice(null);
      }
      // Rebind existing handlers to the new scopeKey and flush any queued actions for `scopeKey`
      workspaceActionBusRef.current?.rebindScope(scopeKey);
      // Always clear transient focused-card context and enforce role-scoped layers
      pendingFocusEntityTabRef.current = null;
      setContextLayers((prev) => {
        const filtered = filterContextLayersForRole(prev, role);
        const hadTransientOrManual = "__transient__" in filtered || "__manual__" in filtered;
        const removedCrossRole = Object.keys(filtered).length !== Object.keys(prev).length;
        if (!hadTransientOrManual && !removedCrossRole) return prev;
        const next = { ...filtered };
        delete next["__transient__"];
        delete next["__manual__"];
        contextLayersRef.current = next;
        return next;
      });
      const emptyDetached = new Set<string>();
      detachedContextKeysRef.current = emptyDetached;
      setDetachedContextKeys(emptyDetached);
      setFocusedEntityKey(null);
    }

    const cachedSnapshot = scopeCacheRef.current.get(scopeKey);
    const cached = cachedSnapshot ?? createEmptyScopeSnapshot();
    const restoredDraft = cachedSnapshot
      ? cachedSnapshot.draftInput
      : readChatDraft(buildAgentDraftStorageKey(scopeKey));
    loadedDraftScopeRef.current = scopeKey;
    setSessions(cached.sessions);
    activeSessionIdRef.current = cached.activeSessionId;
    setActiveSessionId(cached.activeSessionId);
    runsRef.current = cached.runs;
    setRuns(cached.runs);
    setBackgroundRuns(cached.backgroundRuns);
    setGlobalRunningCount(cached.globalRunningCount);
    setRetryingRunIds({});
    retryingRunIdsRef.current = {};
    setSessionSearchQuery("");
    stepsByRunIdRef.current = cached.stepsByRunId;
    setStepsByRunId(cached.stepsByRunId);
    setStreamingDraftByRunId(
      buildHydratedStreamingDrafts(
        cached.runs,
        cached.stepsByRunId,
        cached.streamingDraftByRunId,
      ),
    );
    setConnectionStateByRunId({});
    lastSeqRef.current = cached.lastSeqByRunId;
    setLastSeqByRunId(cached.lastSeqByRunId);
    pendingActionsRef.current = cached.pendingActions;
    setPendingActions(cached.pendingActions);
    draftInputRef.current = restoredDraft;
    setDraftInput(restoredDraft);
    setDraftAttachmentsState([]);
    resetError();
    setRestoredNotice(null);
    setFocusedRunId(null);
    setFocusedActionId(null);
    sendingRef.current = false;
    setSending(false);
    setLoadingSession(false);
    setSearchingSessions(false);

    const pendingIntent = pendingNotificationIntentRef.current;
    if (pendingIntent && pendingIntent.targetScopeKey === scopeKey) {
      pendingNotificationIntentRef.current = null;
      void executeNotificationTargetRef.current?.(pendingIntent.item, pendingIntent.target);
    } else if (drawerOpenRef.current || activeInlineHostsRef.current.size > 0) {
      // On-demand bootstrap: fetch Agent sessions & pending actions when drawer or inline host is active
      void ensureBootstrapped(scopeKey);
    }
  }, [
    authUser.id,
    role,
    selectedChildId,
    scopeKey,
    abortAllActiveConnections,
    ensureBootstrapped,
  ]);

  const hasActiveAgentSurface = drawerOpen || inlineHostActiveCount > 0;

  // On-demand bootstrap when drawer or inline contextual AI opens + visibility-aware SSE pause & resume
  useEffect(() => {
    if (hasActiveAgentSurface) {
      void ensureBootstrapped(scopeKey);
      if (!isDocumentHidden()) {
        resumeActiveRunStreams();
      }
    } else {
      pauseAllRunStreams();
    }

    if (typeof document === "undefined") return;
    const handleVisibilityChange = () => {
      if (isDocumentHidden() || (!drawerOpenRef.current && activeInlineHostsRef.current.size === 0)) {
        pauseAllRunStreams();
      } else {
        resumeActiveRunStreams();
      }
    };
    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [hasActiveAgentSurface, scopeKey, ensureBootstrapped, pauseAllRunStreams, resumeActiveRunStreams]);

  // Compute live merged AgentContextPayload
  const tabLabel = useMemo(() => {
    const nav = t.nav[role] as Record<string, string>;
    const keyMap: Record<string, string> = {
      overview: "overview",
      textbooks: "textbooks",
      "lesson-prep": "lessonPrep",
      classes: "classes",
      grading: "grading",
      admin: "admin",
      messages: "messages",
      homework: "homework",
      mistakes: "mistakes",
      "ai-tutor": "aiTutor",
      progress: "progress",
      "weekly-reports": "weeklyReports",
      attendance: "attendanceNotices",
      communication: "communication",
    };
    const dictKey = keyMap[activeTab] ?? activeTab;
    return nav[dictKey] ?? activeTab;
  }, [activeTab, role, t.nav]);

  const { payload: agentContext, allEntities: allContextEntities } = useMemo(
    () =>
      buildAgentContextPayload({
        role,
        activeTab,
        tabLabel,
        selectedChildId: role === "parent" ? selectedChildId : undefined,
        layers: contextLayers,
        detachedKeys: detachedContextKeys,
        focusedEntityKey,
      }),
    [role, activeTab, tabLabel, selectedChildId, contextLayers, detachedContextKeys, focusedEntityKey],
  );
  const agentContextRef = useRef(agentContext);
  agentContextRef.current = agentContext;

  const registerContextLayer = useCallback((sourceId: string, layer: AgentContextLayer) => {
    if (!isContextLayerAllowedForRole(sourceId, roleRef.current)) {
      return;
    }
    setContextLayers((prev) => {
      const prevLayer = prev[sourceId];
      if (prevLayer && JSON.stringify(prevLayer) === JSON.stringify(layer)) {
        return prev;
      }
      const next = { ...prev, [sourceId]: layer };
      contextLayersRef.current = next;
      return next;
    });
  }, []);

  const unregisterContextLayer = useCallback((sourceId: string) => {
    setContextLayers((prev) => {
      if (!(sourceId in prev)) return prev;
      const next = { ...prev };
      delete next[sourceId];
      contextLayersRef.current = next;
      return next;
    });
  }, []);

  const clearDetachedEntityKey = useCallback((key: string) => {
    setDetachedContextKeys((prev) => {
      if (!prev.has(key)) return prev;
      const next = new Set(prev);
      next.delete(key);
      detachedContextKeysRef.current = next;
      return next;
    });
  }, []);

  const clearTransientContextLayer = useCallback(() => {
    const { layers: nextLayers, removed } = removeTransientContextLayer(
      contextLayersRef.current,
      null,
    );
    unregisterContextLayer("__transient__");
    if (removed) {
      contextLayersRef.current = nextLayers;
      setFocusedEntityKey((currentFocused) => {
        if (!currentFocused) return null;
        return hasEntityKeyInLayers(nextLayers, currentFocused) ? currentFocused : null;
      });
    }
  }, [unregisterContextLayer]);

  useEffect(() => {
    const { shouldClear, nextPendingFocusTab } = shouldClearTransientOnTabChange({
      prevTab: prevActiveTabRef.current,
      nextTab: activeTab,
      pendingFocusTab: pendingFocusEntityTabRef.current,
    });
    prevActiveTabRef.current = activeTab;
    pendingFocusEntityTabRef.current = nextPendingFocusTab;
    if (shouldClear) {
      clearTransientContextLayer();
    }
  }, [activeTab, clearTransientContextLayer]);

  const attachContextEntity = useCallback(
    (entity: AgentFocusedEntity): { ok: boolean; message?: string } => {
      if (!entity.id || !entity.label) {
        return { ok: false };
      }
      const scopeCheck = validateParentEntityAttachmentScope({
        role: roleRef.current,
        selectedChildId: selectedChildIdRef.current,
        entity,
        locale: localeRef.current,
      });
      if (!scopeCheck.ok) {
        if (scopeCheck.reason) {
          setWorkspaceActionNotice(scopeCheck.reason);
        }
        return { ok: false, message: scopeCheck.reason };
      }
      const normalized: AgentFocusedEntity = {
        ...entity,
        metadata: {
          ...(entity.metadata ?? {}),
          manualAttached: true,
        },
      };
      const key = getEntityKey(normalized);
      setContextLayers((prev) => {
        const existingManual = prev.__manual__?.entities ?? [];
        const merged = mergeUniqueAgentEntities(existingManual, normalized);
        const next: Record<string, AgentContextLayer> = {
          ...prev,
          __manual__: {
            ...(prev.__manual__ ?? {}),
            entities: merged,
          },
        };
        contextLayersRef.current = next;
        return next;
      });
      clearDetachedEntityKey(key);
      return { ok: true };
    },
    [clearDetachedEntityKey],
  );

  const detachContextKey = useCallback((key: string) => {
    const result = applyDetachContextKey({
      key,
      layers: contextLayersRef.current,
      detachedKeys: detachedContextKeysRef.current,
      role: roleRef.current,
      selectedChildId: selectedChildIdRef.current,
    });
    if (result.layersChanged) {
      contextLayersRef.current = result.layers;
      setContextLayers(result.layers);
      setFocusedEntityKey((currentFocused) => {
        if (!currentFocused) return null;
        return hasEntityKeyInLayers(result.layers, currentFocused) ? currentFocused : null;
      });
    }
    if (result.detachedChanged) {
      detachedContextKeysRef.current = result.detachedKeys;
      setDetachedContextKeys(result.detachedKeys);
    }
  }, []);

  const restoreAllContext = useCallback(() => {
    const empty = new Set<string>();
    detachedContextKeysRef.current = empty;
    setDetachedContextKeys(empty);
  }, []);

  const selectSession = useCallback(
    async (sessionId: string) => {
      const capturedScope = scopeKeyRef.current;
      const requestSeq = ++sessionSelectSeqRef.current;
      sessionSelectAbortRef.current?.abort();
      const controller = new AbortController();
      sessionSelectAbortRef.current = controller;

      pauseAllRunStreams();
      setStreamingDraftByRunId({});
      setConnectionStateByRunId({});
      setLoadingSession(true);
      setError(null);
      try {
        const detail = await fetchAgentSessionDetailApi(sessionId, controller.signal);
        if (
          controller.signal.aborted ||
          scopeKeyRef.current !== capturedScope ||
          sessionSelectSeqRef.current !== requestSeq
        ) {
          return;
        }
        activeSessionIdRef.current = detail.session.id;
        setActiveSessionId(detail.session.id);

        const grouped: Record<string, AgentRunStepItem[]> = {};
        const seqMap: Record<string, number> = {};
        for (const step of detail.steps) {
          if (!grouped[step.runId]) grouped[step.runId] = [];
          grouped[step.runId].push(step);
          seqMap[step.runId] = Math.max(seqMap[step.runId] ?? 0, step.seq);
        }
        const hydratedRuns = detail.runs.map((run) =>
          hydrateRunCards(run, grouped[run.id] ?? []),
        );
        runsRef.current = hydratedRuns;
        setRuns(hydratedRuns);
        for (const run of hydratedRuns) {
          if (typeof run.lastSeq === "number") {
            seqMap[run.id] = Math.max(seqMap[run.id] ?? 0, run.lastSeq);
          }
        }
        stepsByRunIdRef.current = grouped;
        setStepsByRunId(grouped);
        setStreamingDraftByRunId((prev) =>
          buildHydratedStreamingDrafts(hydratedRuns, grouped, prev),
        );
        lastSeqRef.current = seqMap;
        setLastSeqByRunId(seqMap);
        mergeActions(detail.pendingActions);

        for (const run of hydratedRuns) {
          if (isRunActiveStatus(run.status)) {
            trackRun(run.id, seqMap[run.id] ?? run.lastSeq);
          }
        }
      } catch (err) {
        if (
          isAbortError(err) ||
          controller.signal.aborted ||
          scopeKeyRef.current !== capturedScope ||
          sessionSelectSeqRef.current !== requestSeq
        ) {
          return;
        }
        setError(getLocalizedErrorMessage(err, tRef.current, tRef.current.common.loadFailed));
      } finally {
        if (sessionSelectAbortRef.current === controller) {
          sessionSelectAbortRef.current = null;
        }
        if (
          scopeKeyRef.current === capturedScope &&
          sessionSelectSeqRef.current === requestSeq
        ) {
          setLoadingSession(false);
        }
      }
    },
    [mergeActions, pauseAllRunStreams, trackRun],
  );

  const startNewSession = useCallback(() => {
    sessionSelectSeqRef.current += 1;
    sessionSelectAbortRef.current?.abort();
    sessionSelectAbortRef.current = null;
    pauseAllRunStreams();
    setLoadingSession(false);
    activeSessionIdRef.current = null;
    setActiveSessionId(null);
    runsRef.current = [];
    setRuns([]);
    stepsByRunIdRef.current = {};
    setStepsByRunId({});
    setStreamingDraftByRunId({});
    setConnectionStateByRunId({});
    setFocusedRunId(null);
    setFocusedActionId(null);
    setRestoredNotice(null);
    setError(null);
    clearTransientContextLayer();
  }, [clearTransientContextLayer, pauseAllRunStreams]);

  const archiveSession = useCallback(
    async (sessionId: string) => {
      const capturedScope = scopeKeyRef.current;
      setError(null);
      try {
        await archiveAgentSessionApi(sessionId);
        if (scopeKeyRef.current !== capturedScope) return;
        const remaining = sessionsRef.current.filter((s) => s.id !== sessionId);
        setSessions(remaining);
        if (activeSessionIdRef.current === sessionId) {
          if (remaining.length > 0) {
            await selectSession(remaining[0].id);
          } else {
            startNewSession();
          }
        }
      } catch (err) {
        if (scopeKeyRef.current !== capturedScope) return;
        setError(getLocalizedErrorMessage(err, tRef.current, tRef.current.common.actionFailed));
      }
    },
    [selectSession, startNewSession],
  );

  const renameSession = useCallback(async (sessionId: string, title: string): Promise<boolean> => {
    const trimmed = title.trim();
    if (!trimmed) return false;
    const capturedScope = scopeKeyRef.current;
    setError(null);
    try {
      const res = await renameAgentSessionApi(sessionId, trimmed);
      if (scopeKeyRef.current !== capturedScope) return false;
      setSessions((prev) => prev.map((s) => (s.id === sessionId ? res.session : s)));
      setBackgroundRuns((prev) =>
        prev.map((r) => (r.sessionId === sessionId ? { ...r, sessionTitle: res.session.title } : r)),
      );
      return true;
    } catch (err) {
      if (scopeKeyRef.current !== capturedScope) return false;
      setError(getLocalizedErrorMessage(err, tRef.current, tRef.current.common.actionFailed));
      return false;
    }
  }, []);

  const searchSessions = useCallback(async (q: string) => {
    const capturedScope = scopeKeyRef.current;
    const requestSeq = ++sessionSearchSeqRef.current;
    sessionSearchAbortRef.current?.abort();
    const controller = new AbortController();
    sessionSearchAbortRef.current = controller;

    setSessionSearchQuery(q);
    setSearchingSessions(true);
    try {
      const studentParam = roleRef.current === "parent" ? selectedChildIdRef.current : undefined;
      const res = await listAgentSessionsApi(
        {
          studentId: studentParam,
          q: q.trim() || undefined,
          limit: 20,
        },
        controller.signal,
      );
      if (
        controller.signal.aborted ||
        scopeKeyRef.current !== capturedScope ||
        sessionSearchSeqRef.current !== requestSeq
      ) {
        return;
      }
      setSessions(res.sessions);
    } catch (err) {
      if (
        isAbortError(err) ||
        controller.signal.aborted ||
        scopeKeyRef.current !== capturedScope ||
        sessionSearchSeqRef.current !== requestSeq
      ) {
        return;
      }
      setError(getLocalizedErrorMessage(err, tRef.current, tRef.current.common.loadFailed));
    } finally {
      if (sessionSearchAbortRef.current === controller) {
        sessionSearchAbortRef.current = null;
      }
      if (
        scopeKeyRef.current === capturedScope &&
        sessionSearchSeqRef.current === requestSeq
      ) {
        setSearchingSessions(false);
      }
    }
  }, []);

  const refreshBackgroundRuns = useCallback(async () => {
    const capturedScope = scopeKeyRef.current;
    setLoadingBackgroundRuns(true);
    try {
      const studentParam = roleRef.current === "parent" ? selectedChildIdRef.current : undefined;
      const res = await listAgentRunsApi({ studentId: studentParam, limit: 30 });
      if (scopeKeyRef.current !== capturedScope) return;
      setBackgroundRuns(res.runs);
      setGlobalRunningCount(res.runningCount);
    } catch (err) {
      if (scopeKeyRef.current !== capturedScope) return;
      setError(getLocalizedErrorMessage(err, tRef.current, tRef.current.common.loadFailed));
    } finally {
      if (scopeKeyRef.current === capturedScope) {
        setLoadingBackgroundRuns(false);
      }
    }
  }, []);

  const retryRun = useCallback(
    async (runId: string) => {
      if (retryingRunIdsRef.current[runId]) return;
      const capturedScope = scopeKeyRef.current;
      retryingRunIdsRef.current = { ...retryingRunIdsRef.current, [runId]: true };
      setRetryingRunIds((prev) => ({ ...prev, [runId]: true }));
      setError(null);
      try {
        const providerCfg = getActiveProviderRequestConfig(aiSettingsRef.current);
        const created = await retryAgentRunApi(runId, {
          provider: providerCfg.provider,
          model: providerCfg.model,
          apiKey: providerCfg.apiKey,
          baseUrl: providerCfg.baseUrl,
          allowFallback: true,
          agentContext: agentContextRef.current,
        });
        if (scopeKeyRef.current !== capturedScope) return;
        setSessions((prev) => {
          const filtered = prev.filter((s) => s.id !== created.session.id);
          return [created.session, ...filtered];
        });
        if (activeSessionIdRef.current === created.session.id) {
          upsertRun(created.run);
        } else {
          setBackgroundRuns((prev) => {
            const next = [created.run, ...prev.filter((r) => r.id !== created.run.id)].slice(0, 40);
            setGlobalRunningCount(next.filter((r) => isRunActiveStatus(r.status)).length);
            return next;
          });
        }
        updateLastSeq(created.run.id, created.lastSeq);
        trackRun(created.run.id, 0);
      } catch (err) {
        if (scopeKeyRef.current !== capturedScope) return;
        setErrorFromUnknown(err, tRef.current.common.actionFailed);
      } finally {
        if (scopeKeyRef.current === capturedScope) {
          const nextMap = { ...retryingRunIdsRef.current };
          delete nextMap[runId];
          retryingRunIdsRef.current = nextMap;
          setRetryingRunIds(nextMap);
        }
      }
    },
    [setErrorFromUnknown, trackRun, updateLastSeq, upsertRun],
  );

  const jumpToRun = useCallback(
    async (sessionId: string, runId: string) => {
      setFocusedRunId(runId);
      setFocusedActionId(null);
      if (activeSessionIdRef.current !== sessionId) {
        await selectSession(sessionId);
      }
    },
    [selectSession],
  );

  const sendMessage = useCallback(
    async (overrideText?: string, options?: SendAgentMessageOptions): Promise<boolean> => {
      if (examLockStateRef.current.locked) {
        const msg =
          localeRef.current === "en"
            ? EXAM_LOCK_ERROR_MESSAGES.en
            : EXAM_LOCK_ERROR_MESSAGES["zh-CN"];
        setError(msg);
        return false;
      }
      const rawText = overrideText ?? draftInputRef.current;
      const trimmedText = rawText.trim();
      const effectiveAttachments: ChatImageAttachmentPayload[] | undefined =
        options?.attachments && options.attachments.length > 0
          ? options.attachments
          : options?.imageDataUrl?.trim()
            ? [{ dataUrl: options.imageDataUrl.trim() }]
            : undefined;
      if ((!trimmedText && !effectiveAttachments) || sendingRef.current) return false;

      const message = trimmedText || getDefaultImagePrompt("agent", localeRef.current);
      const capturedScope = scopeKeyRef.current;
      const draftStorageKey = buildAgentDraftStorageKey(capturedScope);
      sendingRef.current = true;
      setSending(true);
      resetError();
      if (overrideText === undefined) {
        draftInputRef.current = "";
        setDraftInput("");
      }

      try {
        const providerCfg = getActiveProviderRequestConfig(aiSettingsRef.current);
        const created = await createAgentRunApi({
          sessionId: activeSessionIdRef.current ?? undefined,
          studentId: roleRef.current === "parent" ? (selectedChildIdRef.current ?? null) : null,
          message,
          attachments: effectiveAttachments,
          locale: localeRef.current,
          provider: providerCfg.provider,
          model: providerCfg.model,
          apiKey: providerCfg.apiKey,
          baseUrl: providerCfg.baseUrl,
          allowFallback: true,
          agentContext: agentContextRef.current,
        });

        if (overrideText === undefined) {
          draftWriterRef.current?.clear(draftStorageKey);
          setDraftAttachmentsState([]);
        }

        if (scopeKeyRef.current !== capturedScope) return true;

        activeSessionIdRef.current = created.session.id;
        setActiveSessionId(created.session.id);
        setSessions((prev) => {
          const filtered = prev.filter((s) => s.id !== created.session.id);
          return [created.session, ...filtered];
        });
        upsertRun(created.run);
        updateLastSeq(created.run.id, created.lastSeq);
        trackRun(created.run.id, 0);
        return true;
      } catch (err) {
        if (scopeKeyRef.current !== capturedScope) return false;
        if (isExamInProgressAILockedError(err)) {
          setError(
            localeRef.current === "en"
              ? EXAM_LOCK_ERROR_MESSAGES.en
              : EXAM_LOCK_ERROR_MESSAGES["zh-CN"],
          );
          setErrorCode(null);
          setErrorRequestId(null);
        } else {
          setErrorFromUnknown(err, tRef.current.ai.errorMessage);
        }
        if (overrideText === undefined) {
          draftInputRef.current = rawText;
          setDraftInput(rawText);
          draftWriterRef.current?.schedule(draftStorageKey, rawText);
        }
        return false;
      } finally {
        if (scopeKeyRef.current === capturedScope) {
          sendingRef.current = false;
          setSending(false);
        }
      }
    },
    [resetError, setErrorFromUnknown, trackRun, updateLastSeq, upsertRun],
  );

  const cancelRun = useCallback(
    async (runId: string) => {
      const ctrl = runAbortControllersRef.current.get(runId);
      ctrl?.abort();
      runAbortControllersRef.current.delete(runId);
      const timer = pollTimersRef.current.get(runId);
      if (timer !== undefined) {
        clearTimeout(timer);
        pollTimersRef.current.delete(runId);
      }
      deltaBatcherRef.current?.cancel(runId);
      setConnectionStateByRunId((prev) => ({ ...prev, [runId]: "idle" }));
      setStreamingDraftByRunId((prev) => {
        if (!(runId in prev)) return prev;
        const next = { ...prev };
        delete next[runId];
        return next;
      });
      try {
        const res = await cancelAgentRunApi(runId);
        upsertRun(res.run);
      } catch (err) {
        setError(getLocalizedErrorMessage(err, tRef.current, tRef.current.common.actionFailed));
      }
    },
    [upsertRun],
  );

  const syncActionExpiry = useCallback(
    async (actionId: string) => {
      const capturedScope = scopeKeyRef.current;
      try {
        const { action } = await fetchAgentPendingActionApi(actionId);
        if (scopeKeyRef.current !== capturedScope) return;
        mergeActions([action]);
        const detail = await fetchAgentRunDetailApi(action.runId, 0);
        if (scopeKeyRef.current !== capturedScope) return;
        upsertRun(hydrateRunCards(detail.run, detail.steps));
        mergeSteps(detail.run.id, detail.steps);
        mergeActions(detail.pendingActions);
      } catch {
        // Optimistically mark locally expired if backend sync is temporarily unavailable
        if (scopeKeyRef.current !== capturedScope) return;
        const existing = pendingActionsRef.current.find((a) => a.id === actionId);
        if (existing && existing.status === "pending") {
          mergeActions([{ ...existing, status: "expired" }]);
        }
      }
    },
    [mergeActions, mergeSteps, upsertRun],
  );

  const confirmAction = useCallback(
    async (actionId: string, editedParams?: Record<string, unknown>): Promise<boolean> => {
      const capturedScope = scopeKeyRef.current;
      setError(null);
      try {
        const existingAction = pendingActionsRef.current.find((a) => a.id === actionId);
        const res = await confirmAgentActionApi(actionId, {
          editedParams,
          idempotencyKey: existingAction?.idempotencyKey,
        });
        if (scopeKeyRef.current !== capturedScope) return false;
        mergeActions([res.action]);
        broadcastTerminalAction(res.action, res.result ?? null);
        upsertRun(res.run);
        if (isRunActiveStatus(res.run.status)) {
          trackRun(res.run.id, lastSeqRef.current[res.run.id] ?? res.run.lastSeq);
        }
        return true;
      } catch (err) {
        if (scopeKeyRef.current !== capturedScope) return false;
        if (
          err instanceof ApiError &&
          (err.status === 410 || err.status === 409 || err.code === "ACTION_EXPIRED")
        ) {
          void syncActionExpiry(actionId);
        }
        setError(getLocalizedErrorMessage(err, tRef.current, tRef.current.common.actionFailed));
        return false;
      }
    },
    [broadcastTerminalAction, mergeActions, syncActionExpiry, trackRun, upsertRun],
  );

  const cancelAction = useCallback(
    async (actionId: string, reason?: string): Promise<boolean> => {
      const capturedScope = scopeKeyRef.current;
      setError(null);
      try {
        const res = await cancelAgentActionApi(actionId, { reason });
        if (scopeKeyRef.current !== capturedScope) return false;
        mergeActions([res.action]);
        broadcastTerminalAction(res.action);
        upsertRun(res.run);
        return true;
      } catch (err) {
        if (scopeKeyRef.current !== capturedScope) return false;
        if (
          err instanceof ApiError &&
          (err.status === 410 || err.status === 409 || err.code === "ACTION_EXPIRED")
        ) {
          void syncActionExpiry(actionId);
        }
        setError(getLocalizedErrorMessage(err, tRef.current, tRef.current.common.actionFailed));
        return false;
      }
    },
    [broadcastTerminalAction, mergeActions, syncActionExpiry, upsertRun],
  );

  const registerWorkspaceActionHandler = useCallback(
    (
      sourceId: string,
      handler: AgentWorkspaceActionHandler,
      options?: { targetTab?: string; formKeys?: string[] },
    ) => {
      workspaceActionBusRef.current?.registerHandler({
        sourceId,
        scopeKey: scopeKeyRef.current,
        targetTab: options?.targetTab,
        formKeys: options?.formKeys,
        handler,
      });
    },
    [],
  );

  const unregisterWorkspaceActionHandler = useCallback((sourceId: string) => {
    workspaceActionBusRef.current?.unregisterHandler(sourceId);
  }, []);

  const peekWorkspaceDraft = useCallback((formKey?: string): PendingWorkspaceDraft | null => {
    const current = pendingWorkspaceDraftRef.current;
    if (!current) return null;
    if (current.scopeKey !== scopeKeyRef.current) {
      pendingWorkspaceDraftRef.current = null;
      setPendingWorkspaceDraft(null);
      return null;
    }
    if (formKey && current.formKey !== formKey) {
      return null;
    }
    if (consumedDraftIdsRef.current.has(current.id)) {
      pendingWorkspaceDraftRef.current = null;
      setPendingWorkspaceDraft(null);
      return null;
    }
    return current;
  }, []);

  const consumeWorkspaceDraft = useCallback((formKey?: string): PendingWorkspaceDraft | null => {
    const current = pendingWorkspaceDraftRef.current;
    if (!current) return null;
    if (current.scopeKey !== scopeKeyRef.current) {
      pendingWorkspaceDraftRef.current = null;
      setPendingWorkspaceDraft(null);
      return null;
    }
    if (formKey && current.formKey !== formKey) {
      return null;
    }
    if (consumedDraftIdsRef.current.has(current.id)) {
      pendingWorkspaceDraftRef.current = null;
      setPendingWorkspaceDraft(null);
      return null;
    }
    consumedDraftIdsRef.current.add(current.id);
    pendingWorkspaceDraftRef.current = null;
    setPendingWorkspaceDraft(null);
    if (draftExpiryTimerRef.current !== null) {
      clearTimeout(draftExpiryTimerRef.current);
      draftExpiryTimerRef.current = null;
    }
    workspaceActionBusRef.current?.markDelivered(current.scopeKey, current.id);
    const isEn = localeRef.current === "en";
    const confirmedMsg = isEn
      ? `Draft prefilled in ${current.label || current.tab} (pending action not executed)`
      : `草稿已预填至${current.label || "主工作区"}，原待确认操作尚未执行落库`;
    setWorkspaceActionNotice(confirmedMsg);
    return current;
  }, []);

  const dispatchWorkspaceAction = useCallback(
    async (action: AgentWorkspaceAction): Promise<CardActionExecutionResult> => {
      const activeScope = scopeKeyRef.current;
      const isEn = localeRef.current === "en";

      switch (action.type) {
        case "runPrompt": {
          const prompt = action.prompt?.trim() || action.label?.trim() || "";
          if (!prompt) {
            return { ok: false, message: tRef.current.common.actionFailed };
          }
          await sendMessage(prompt);
          return { ok: true, message: action.label || prompt };
        }
        case "invokeTool": {
          const toolName = action.toolName?.trim() || "";
          if (toolName) {
            try {
              setError(null);
              let sessionId = activeSessionIdRef.current;
              if (!sessionId) {
                const created = await createAgentSessionApi({
                  title: action.label || toolName,
                  studentId:
                    roleRef.current === "parent" ? selectedChildIdRef.current : undefined,
                });
                sessionId = created.session.id;
                activeSessionIdRef.current = sessionId;
                setActiveSessionId(sessionId);
                setSessions((prev) => [
                  created.session,
                  ...prev.filter((s) => s.id !== created.session.id),
                ]);
              }
              const res = await invokeAgentCardToolApi(sessionId, {
                toolName,
                args: action.toolArgs ?? {},
                label: action.label,
                locale: localeRef.current,
                agentContext: agentContextRef.current,
              });
              if (res.session) {
                setSessions((prev) => [
                  res.session,
                  ...prev.filter((s) => s.id !== res.session.id),
                ]);
              }
              if (res.run) {
                upsertRun(hydrateRunCards(res.run, res.steps ?? []));
              }
              if (res.steps && res.steps.length > 0 && res.run) {
                mergeSteps(res.run.id, res.steps);
              }
              if (res.pendingAction) {
                mergeActions([res.pendingAction]);
                setFocusedActionId(res.pendingAction.id);
              }
              if (res.status === "failed") {
                const errMsg = res.errorMessage || tRef.current.common.actionFailed;
                setError(errMsg);
                return { ok: false, status: "failed", message: errMsg };
              }
              if (res.status === "awaiting_confirmation") {
                return {
                  ok: true,
                  status: "awaiting_confirmation",
                  pendingActionId: res.pendingAction?.id,
                  message: isEn
                    ? "Pending confirmation in AI Assistant"
                    : "已生成待确认操作，请在 AI 助手中确认",
                };
              }
              return { ok: true, status: "completed", message: action.label || toolName };
            } catch (err) {
              const msg = getLocalizedErrorMessage(err, tRef.current, tRef.current.common.actionFailed);
              setError(msg);
              return { ok: false, status: "failed", message: msg };
            }
          }
          const explicitPrompt = action.prompt?.trim() || "";
          const prompt = explicitPrompt || action.label || "";
          if (!prompt) {
            return { ok: false, message: tRef.current.common.actionFailed };
          }
          await sendMessage(prompt);
          return { ok: true, message: action.label || prompt };
        }
        case "navigate": {
          const targetScope = resolveWorkspaceActionTargetScope({
            userId: authUserIdRef.current,
            role: roleRef.current,
            activeScopeKey: activeScope,
            selectedChildId: selectedChildIdRef.current,
            actionChildStudentId: action.childStudentId,
          });
          if (
            roleRef.current === "parent" &&
            action.childStudentId &&
            action.childStudentId !== selectedChildIdRef.current
          ) {
            onSelectChildRef.current?.(action.childStudentId);
          }
          if (action.targetTab) {
            onChangeTabRef.current(action.targetTab);
          }
          const busRes = workspaceActionBusRef.current?.dispatch(targetScope, action);
          const delivered = Boolean(busRes?.delivered || action.targetTab);
          const msg =
            action.label ||
            (isEn
              ? `Switched to ${action.targetTab ?? "workspace"}`
              : `已切换至 ${action.targetTab ?? "目标工作区"}`);
          setWorkspaceActionNotice(msg);
          return {
            ok: delivered,
            deliveryStatus: delivered ? "delivered" : "queued",
            message: msg,
          };
        }
        case "focusEntity": {
          if (action.targetTab) {
            if (action.entity && action.targetTab !== activeTabRef.current) {
              pendingFocusEntityTabRef.current = action.targetTab;
            }
            onChangeTabRef.current(action.targetTab);
          }
          if (action.entity) {
            const transientKey = getEntityKey(action.entity);
            registerContextLayer("__transient__", { entities: [action.entity] });
            clearDetachedEntityKey(transientKey);
            setFocusedEntityKey(action.entityKey || transientKey);
          } else if (action.entityKey) {
            setFocusedEntityKey(action.entityKey);
          }
          const confirmedMsg =
            action.label ||
            (isEn ? "Located entity in workspace" : "已在工作区定位对应实体");
          const pendingMsg = isEn
            ? `Switching to ${action.targetTab ?? "workspace"} to locate target…`
            : `正在切换至目标工作区并定位实体…`;
          const failedMsg = isEn
            ? "Target panel did not mount in time; unable to locate entity."
            : "目标面板未在时限内挂载，未能定位对应实体。";
          const busRes = workspaceActionBusRef.current?.dispatch(activeScope, action, {
            onDelivered: () => {
              if (scopeKeyRef.current === activeScope) {
                setWorkspaceActionNotice(confirmedMsg);
              }
            },
            onExpired: () => {
              if (scopeKeyRef.current === activeScope) {
                setWorkspaceActionNotice(failedMsg);
              }
            },
          });
          if (busRes?.delivered) {
            setWorkspaceActionNotice(confirmedMsg);
            return { ok: true, deliveryStatus: "delivered", message: confirmedMsg };
          }
          setWorkspaceActionNotice(pendingMsg);
          return { ok: true, deliveryStatus: "queued", message: pendingMsg };
        }
        case "prefillForm": {
          const targetScope = resolveWorkspaceActionTargetScope({
            userId: authUserIdRef.current,
            role: roleRef.current,
            activeScopeKey: activeScope,
            selectedChildId: selectedChildIdRef.current,
            actionChildStudentId: action.childStudentId,
          });
          if (
            roleRef.current === "parent" &&
            action.childStudentId &&
            action.childStudentId !== selectedChildIdRef.current
          ) {
            onSelectChildRef.current?.(action.childStudentId);
          }
          const targetTab = action.targetTab?.trim() || activeTabRef.current;
          if (action.targetTab) {
            onChangeTabRef.current(action.targetTab);
          }
          const draftId = action.id?.trim() || `draft_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
          const draft: PendingWorkspaceDraft = {
            id: draftId,
            scopeKey: targetScope,
            tab: targetTab,
            formKey: action.targetFormKey?.trim() || "generic",
            toolName: action.toolName,
            sourceActionId: action.sourceActionId,
            label: action.label,
            values: action.draftValues ?? {},
            createdAt: Date.now(),
          };
          // Strictly draft-only handoff: never executes confirmAgentActionApi automatically
          pendingWorkspaceDraftRef.current = draft;
          setPendingWorkspaceDraft(draft);
          if (draftExpiryTimerRef.current !== null) {
            clearTimeout(draftExpiryTimerRef.current);
            draftExpiryTimerRef.current = null;
          }

          const confirmedMsg = isEn
            ? `Draft prefilled in ${action.label || targetTab} (pending action not executed)`
            : `草稿已预填至${action.label || "主工作区"}，原待确认操作尚未执行落库`;
          const pendingMsg = isEn
            ? `Switching to ${action.label || targetTab} and applying draft…`
            : `正在切换至${action.label || "目标表单"}并填入草稿…`;
          const expiredMsg = isEn
            ? `Draft could not be delivered to ${action.label || targetTab} (target form not mounted).`
            : `未能将草稿送达${action.label || "目标表单"}（目标表单未挂载或超时未消费）。`;

          const actionWithId: AgentWorkspaceAction = { ...action, id: draftId };
          const busRes = workspaceActionBusRef.current?.dispatch(targetScope, actionWithId, {
            onDelivered: () => {
              if (draftExpiryTimerRef.current !== null) {
                clearTimeout(draftExpiryTimerRef.current);
                draftExpiryTimerRef.current = null;
              }
              if (pendingWorkspaceDraftRef.current?.id === draftId) {
                consumedDraftIdsRef.current.add(draftId);
                pendingWorkspaceDraftRef.current = null;
                setPendingWorkspaceDraft(null);
              }
              if (scopeKeyRef.current === targetScope) {
                setWorkspaceActionNotice(confirmedMsg);
              }
            },
            onExpired: () => {
              if (pendingWorkspaceDraftRef.current?.id === draftId) {
                pendingWorkspaceDraftRef.current = null;
                setPendingWorkspaceDraft(null);
              }
              if (scopeKeyRef.current === targetScope) {
                setWorkspaceActionNotice(expiredMsg);
              }
            },
          });

          if (busRes?.delivered) {
            setWorkspaceActionNotice(confirmedMsg);
            return { ok: true, deliveryStatus: "delivered", message: confirmedMsg };
          }

          // Schedule TTL expiration prune so caller & notice reflect undelivered timeout
          draftExpiryTimerRef.current = setTimeout(() => {
            draftExpiryTimerRef.current = null;
            workspaceActionBusRef.current?.pruneExpiredNow(Date.now());
            if (pendingWorkspaceDraftRef.current?.id === draftId) {
              pendingWorkspaceDraftRef.current = null;
              setPendingWorkspaceDraft(null);
              if (scopeKeyRef.current === targetScope) {
                setWorkspaceActionNotice(expiredMsg);
              }
            }
          }, 30_050);

          setWorkspaceActionNotice(pendingMsg);
          return { ok: true, deliveryStatus: "queued", message: pendingMsg };
        }
        default:
          return { ok: false, message: tRef.current.common.actionFailed };
      }
    },
    [clearDetachedEntityKey, mergeActions, mergeSteps, registerContextLayer, sendMessage, upsertRun],
  );

  const executeCardAction = useCallback(
    async (
      action: AgentResultCardAction,
      card?: AgentResultCard,
    ): Promise<CardActionExecutionResult> => {
      const payload = action.payload ?? {};
      switch (action.kind) {
        case "navigate": {
          const adapted = adaptCardNavigateAction({
            action,
            card,
            role: roleRef.current,
          });
          if (adapted.kind === "socratic_drawer") {
            setSharedTutorSessionId(adapted.sessionId);
            setDrawerMode("socratic");
            return { ok: true, message: adapted.message };
          }
          if (adapted.kind === "workspace_action") {
            if (adapted.sharedTutorSessionId) {
              setSharedTutorSessionId(adapted.sharedTutorSessionId);
            }
            return dispatchWorkspaceAction(adapted.workspaceAction);
          }
          return { ok: false, message: tRef.current.common.actionFailed };
        }
        case "confirm": {
          const actionId =
            typeof payload.actionId === "string" ? payload.actionId.trim() : "";
          if (actionId) {
            const editedParams =
              payload.editedParams &&
              typeof payload.editedParams === "object" &&
              !Array.isArray(payload.editedParams)
                ? (payload.editedParams as Record<string, unknown>)
                : undefined;
            const ok = await confirmAction(actionId, editedParams);
            return { ok, message: ok ? action.label : tRef.current.common.actionFailed };
          }
          const prompt =
            typeof payload.prompt === "string" && payload.prompt.trim()
              ? payload.prompt.trim()
              : action.label;
          await sendMessage(prompt);
          return { ok: true, message: action.label };
        }
        case "cancel": {
          const actionId =
            typeof payload.actionId === "string" ? payload.actionId.trim() : "";
          if (actionId) {
            const reason =
              typeof payload.reason === "string" ? payload.reason.trim() : undefined;
            const ok = await cancelAction(actionId, reason);
            return { ok, message: ok ? action.label : tRef.current.common.actionFailed };
          }
          return { ok: true, message: action.label };
        }
        case "prefill_form": {
          const tab = typeof payload.tab === "string" ? payload.tab.trim() : "";
          const formKey = typeof payload.formKey === "string" ? payload.formKey.trim() : "";
          const draftObj =
            payload.draftValues &&
            typeof payload.draftValues === "object" &&
            !Array.isArray(payload.draftValues)
              ? (payload.draftValues as Record<string, unknown>)
              : undefined;
          if (tab || formKey || draftObj) {
            const childStudentId =
              typeof payload.childStudentId === "string" && payload.childStudentId.trim()
                ? payload.childStudentId.trim()
                : typeof payload.studentId === "string" && payload.studentId.trim()
                  ? payload.studentId.trim()
                  : undefined;
            const res = await dispatchWorkspaceAction({
              type: "prefillForm",
              targetTab: tab || undefined,
              targetFormKey: formKey || undefined,
              childStudentId,
              draftValues: draftObj ?? payload,
              label: action.label,
            });
            const promptDraft =
              (typeof payload.prompt === "string" && payload.prompt.trim()) ||
              (typeof payload.draft === "string" && payload.draft.trim()) ||
              "";
            if (promptDraft) {
              draftInputRef.current = promptDraft;
              setDraftInput(promptDraft);
            }
            return res;
          }
          const draft =
            (typeof payload.prompt === "string" && payload.prompt.trim()) ||
            (typeof payload.draft === "string" && payload.draft.trim()) ||
            action.label;
          draftInputRef.current = draft;
          setDraftInput(draft);
          return { ok: true, message: action.label };
        }
        case "invoke_tool": {
          // Always route tool invocations through the deterministic backend endpoint when toolName is present
          // so RBAC, JSON Schema validation, multi-tenant guards, and HITL confirmation apply with zero LLM prompt injection.
          const toolName =
            typeof payload.toolName === "string" ? payload.toolName.trim() : "";
          const explicitPrompt =
            !toolName && typeof payload.prompt === "string" && payload.prompt.trim()
              ? payload.prompt.trim()
              : "";
          const args =
            payload.args && typeof payload.args === "object" && !Array.isArray(payload.args)
              ? (payload.args as Record<string, unknown>)
              : undefined;
          return dispatchWorkspaceAction({
            type: "invokeTool",
            toolName,
            toolArgs: args,
            prompt: explicitPrompt || undefined,
            label: action.label,
          });
        }
        case "prompt":
        default: {
          const prompt =
            typeof payload.prompt === "string" && payload.prompt.trim()
              ? payload.prompt.trim()
              : action.label;
          return dispatchWorkspaceAction({
            type: "runPrompt",
            prompt,
            label: action.label,
          });
        }
      }
    },
    [cancelAction, confirmAction, dispatchWorkspaceAction, sendMessage],
  );

  const setExamLockState = useCallback((next: ExamLockState) => {
    const normalized: ExamLockState = next.locked
      ? {
          locked: true,
          assignmentId: next.assignmentId,
          assignmentTitle: next.assignmentTitle,
          reason: next.reason,
        }
      : INITIAL_EXAM_LOCK_STATE;
    const prev = examLockStateRef.current;
    if (
      prev.locked === normalized.locked &&
      prev.assignmentId === normalized.assignmentId &&
      prev.assignmentTitle === normalized.assignmentTitle &&
      prev.reason === normalized.reason
    ) {
      return;
    }
    examLockStateRef.current = normalized;
    setExamLockStateInternal(normalized);
    if (normalized.locked) {
      // 考中锁定激活时立即自动关闭全局 Agent 抽屉并清除内联触发请求
      drawerOpenRef.current = false;
      setDrawerOpen(false);
      setInlinePromptRequest(null);
    }
  }, []);

  const setInlineHostActive = useCallback((hostId: string, active: boolean) => {
    const hosts = activeInlineHostsRef.current;
    const changed = active ? !hosts.has(hostId) : hosts.has(hostId);
    if (!changed) return;
    if (active) {
      hosts.add(hostId);
    } else {
      hosts.delete(hostId);
    }
    setInlineHostActiveCount(hosts.size);
  }, []);

  const triggerInlinePrompt = useCallback(
    (options: {
      prompt: string;
      autoSend?: boolean;
      transientEntity?: AgentFocusedEntity;
      targetSlot?: string;
    }) => {
      if (examLockStateRef.current.locked) return;
      const trimmed = options.prompt.trim();
      if (!trimmed) return;
      if (options.transientEntity) {
        registerContextLayer("__transient__", {
          entities: [options.transientEntity],
        });
        clearDetachedEntityKey(getEntityKey(options.transientEntity));
      }
      const nextId = ++inlinePromptSeqRef.current;
      setInlinePromptRequest({
        id: nextId,
        prompt: trimmed,
        autoSend: options.autoSend ?? true,
        transientEntity: options.transientEntity,
        targetSlot: options.targetSlot,
      });
    },
    [clearDetachedEntityKey, registerContextLayer],
  );

  const consumeInlinePromptRequest = useCallback((requestId: number) => {
    setInlinePromptRequest((prev) => (prev && prev.id === requestId ? null : prev));
  }, []);

  const openDrawer = useCallback(
    (options?: OpenAgentDrawerOptions) => {
      if (examLockStateRef.current.locked) {
        return;
      }
      drawerOpenRef.current = true;
      setDrawerOpen(true);

      let targetMode: GlobalAgentDrawerMode | undefined = options?.mode;
      if (options?.mode) {
        if (options.mode !== "socratic" || roleRef.current === "student") {
          setDrawerMode(options.mode);
        } else {
          targetMode = "agent";
          setDrawerMode("agent");
        }
      }
      if (options?.transientEntity) {
        registerContextLayer("__transient__", {
          entities: [options.transientEntity],
        });
        clearDetachedEntityKey(getEntityKey(options.transientEntity));
      }
      if (options?.socraticContext) {
        if (roleRef.current === "student") {
          setSocraticLaunchContext(options.socraticContext);
          setDrawerMode("socratic");
          targetMode = "socratic";
        } else {
          targetMode = "agent";
          setDrawerMode("agent");
        }
      }
      if (options?.sessionId) {
        void selectSession(options.sessionId);
      }
      if (options?.focusRunId) {
        setFocusedRunId(options.focusRunId);
      }
      if (options?.focusActionId) {
        setFocusedActionId(options.focusActionId);
      }
      const resolvedPrompt =
        options?.prompt ??
        (targetMode !== "socratic" ? options?.socraticContext?.initialPrompt : undefined);
      if (resolvedPrompt && targetMode !== "socratic") {
        if (options?.autoSend) {
          void sendMessage(resolvedPrompt);
        } else {
          draftInputRef.current = resolvedPrompt;
          setDraftInput(resolvedPrompt);
        }
      }
    },
    [clearDetachedEntityKey, registerContextLayer, selectSession, sendMessage],
  );

  const closeDrawer = useCallback(() => {
    drawerOpenRef.current = false;
    setDrawerOpen(false);
    clearTransientContextLayer();
  }, [clearTransientContextLayer]);

  const toggleDrawer = useCallback(() => {
    if (examLockStateRef.current.locked) {
      drawerOpenRef.current = false;
      setDrawerOpen(false);
      clearTransientContextLayer();
      return;
    }
    const nextOpen = !drawerOpenRef.current;
    drawerOpenRef.current = nextOpen;
    setDrawerOpen(nextOpen);
    if (!nextOpen) {
      clearTransientContextLayer();
    }
  }, [clearTransientContextLayer]);

  const executeNotificationTarget = useCallback(
    async (item: NotificationItem, target: AgentNotificationTarget) => {
      if (examLockStateRef.current.locked) {
        return;
      }
      const capturedScope = scopeKeyRef.current;
      notificationAbortRef.current?.abort();
      const controller = new AbortController();
      notificationAbortRef.current = controller;
      notificationIntentInFlightRef.current = capturedScope;

      setDrawerMode("agent");
      drawerOpenRef.current = true;
      setDrawerOpen(true);
      setRestoredNotice(item.title || tRef.current.agent.notificationRestoredBanner);

      try {
        if (target.actionId) {
          setFocusedActionId(target.actionId);
          const { action } = await fetchAgentPendingActionApi(target.actionId, controller.signal);
          if (controller.signal.aborted || scopeKeyRef.current !== capturedScope) return;
          mergeActions([action]);
          setFocusedRunId(action.runId);
          await selectSession(action.sessionId);
          return;
        }
        if (target.runId) {
          setFocusedRunId(target.runId);
          const detail = await fetchAgentRunDetailApi(target.runId, 0, controller.signal);
          if (controller.signal.aborted || scopeKeyRef.current !== capturedScope) return;
          upsertRun(hydrateRunCards(detail.run, detail.steps));
          mergeSteps(detail.run.id, detail.steps);
          mergeActions(detail.pendingActions);
          await selectSession(detail.run.sessionId);
          return;
        }
        if (target.sessionId) {
          activeSessionIdRef.current = target.sessionId;
          await selectSession(target.sessionId);
        }
      } catch (err) {
        if (
          isAbortError(err) ||
          controller.signal.aborted ||
          scopeKeyRef.current !== capturedScope
        ) {
          return;
        }
        setError(getLocalizedErrorMessage(err, tRef.current, tRef.current.common.loadFailed));
      } finally {
        if (notificationAbortRef.current === controller) {
          notificationAbortRef.current = null;
        }
        if (notificationIntentInFlightRef.current === capturedScope) {
          notificationIntentInFlightRef.current = null;
        }
      }
    },
    [mergeActions, mergeSteps, selectSession, upsertRun],
  );
  executeNotificationTargetRef.current = executeNotificationTarget;

  const openFromNotification = useCallback(
    async (item: NotificationItem) => {
      if (examLockStateRef.current.locked) {
        return;
      }
      const target = resolveAgentNotificationTarget(item);
      if (!target.isAgentNotification) return;

      if (
        roleRef.current === "parent" &&
        target.childStudentId &&
        target.childStudentId !== selectedChildIdRef.current
      ) {
        const targetScopeKey = buildAgentScopeKey(
          authUserIdRef.current,
          roleRef.current,
          target.childStudentId,
        );
        pendingNotificationIntentRef.current = {
          targetScopeKey,
          item,
          target,
        };
        onSelectChildRef.current?.(target.childStudentId);
        return;
      }

      pendingNotificationIntentRef.current = null;
      await executeNotificationTarget(item, target);
    },
    [executeNotificationTarget],
  );

  const expandToFocusMode = useCallback(() => {
    drawerOpenRef.current = false;
    setDrawerOpen(false);
    if (examLockStateRef.current.locked) {
      return;
    }
    onChangeTabRef.current("ai-tutor");
  }, []);

  const setDraftInputStable = useCallback((value: string) => {
    draftInputRef.current = value;
    setDraftInput(value);
  }, []);

  const clearRestoredNotice = useCallback(() => setRestoredNotice(null), []);
  const clearError = useCallback(() => {
    resetError();
  }, [resetError]);
  const clearWorkspaceActionNotice = useCallback(() => setWorkspaceActionNotice(null), []);
  const consumeSocraticLaunchContext = useCallback(() => setSocraticLaunchContext(null), []);
  const openAISettingsStable = useCallback(() => {
    onOpenAISettingsRef.current?.();
  }, []);
  const hasOpenAISettings = Boolean(onOpenAISettings);

  const reinitiateExpiredAction = useCallback(
    async (payload: {
      action: AgentPendingActionItem;
      editedParams: Record<string, unknown>;
    }): Promise<boolean> => {
      const res = await dispatchWorkspaceAction({
        type: "invokeTool",
        toolName: payload.action.toolName,
        toolArgs: payload.editedParams,
        label: payload.action.title,
      });
      return res.ok;
    },
    [dispatchWorkspaceAction],
  );

  const { runningCount: currentSessionRunningCount, pendingActionCount } = useMemo(
    () => computeAgentBadges(runs, pendingActions),
    [runs, pendingActions],
  );

  const runningCount = useMemo(() => {
    const activeIds = new Set<string>();
    for (const r of runs) {
      if (isRunActiveStatus(r.status)) activeIds.add(r.id);
    }
    for (const r of backgroundRuns) {
      if (isRunActiveStatus(r.status)) activeIds.add(r.id);
    }
    return Math.max(activeIds.size, currentSessionRunningCount, globalRunningCount);
  }, [runs, backgroundRuns, currentSessionRunningCount, globalRunningCount]);

  const actionsValue = useMemo<GlobalAgentActionsContextValue>(
    () => ({
      setDraftInput: setDraftInputStable,
      setDraftAttachments: setDraftAttachmentsState,
      setDrawerMode,
      openDrawer,
      closeDrawer,
      toggleDrawer,
      sendMessage,
      cancelRun,
      retryRun,
      refreshBackgroundRuns,
      jumpToRun,
      reconnectRun,
      selectSession,
      renameSession,
      searchSessions,
      archiveSession,
      startNewSession,
      openAISettings: hasOpenAISettings ? openAISettingsStable : undefined,
      confirmAction,
      cancelAction,
      syncActionExpiry,
      reinitiateExpiredAction,
      executeCardAction,
      openFromNotification,
      clearRestoredNotice,
      clearError,
      registerContextLayer,
      unregisterContextLayer,
      attachContextEntity,
      detachContextKey,
      restoreAllContext,
      setFocusedEntityKey,
      dispatchWorkspaceAction,
      registerWorkspaceActionHandler,
      unregisterWorkspaceActionHandler,
      peekWorkspaceDraft,
      consumeWorkspaceDraft,
      clearWorkspaceActionNotice,
      subscribeActionTerminal,
      setSharedTutorSessionId,
      notifyTutorSessionsUpdated,
      consumeSocraticLaunchContext,
      expandToFocusMode,
      setExamLockState,
      setInlineHostActive,
      triggerInlinePrompt,
      consumeInlinePromptRequest,
    }),
    [
      setDraftInputStable,
      openDrawer,
      closeDrawer,
      toggleDrawer,
      sendMessage,
      cancelRun,
      retryRun,
      refreshBackgroundRuns,
      jumpToRun,
      reconnectRun,
      selectSession,
      renameSession,
      searchSessions,
      archiveSession,
      startNewSession,
      hasOpenAISettings,
      openAISettingsStable,
      confirmAction,
      cancelAction,
      syncActionExpiry,
      reinitiateExpiredAction,
      executeCardAction,
      openFromNotification,
      clearRestoredNotice,
      clearError,
      registerContextLayer,
      unregisterContextLayer,
      attachContextEntity,
      detachContextKey,
      restoreAllContext,
      dispatchWorkspaceAction,
      registerWorkspaceActionHandler,
      unregisterWorkspaceActionHandler,
      peekWorkspaceDraft,
      consumeWorkspaceDraft,
      clearWorkspaceActionNotice,
      subscribeActionTerminal,
      notifyTutorSessionsUpdated,
      consumeSocraticLaunchContext,
      expandToFocusMode,
      setExamLockState,
      setInlineHostActive,
      triggerInlinePrompt,
      consumeInlinePromptRequest,
    ],
  );

  const shellValue = useMemo<GlobalAgentShellContextValue>(
    () => ({
      scopeKey,
      role,
      userRole: authUser.role,
      selectedChildId: role === "parent" ? selectedChildId : undefined,
      activeTab,
      drawerOpen,
      drawerMode,
      examLockState,
      runningCount,
      pendingActionCount,
      sharedTutorSessionId,
      socraticLaunchContext,
      tutorSyncVersion,
      inlinePromptRequest,
    }),
    [
      scopeKey,
      role,
      authUser.role,
      selectedChildId,
      activeTab,
      drawerOpen,
      drawerMode,
      examLockState,
      runningCount,
      pendingActionCount,
      sharedTutorSessionId,
      socraticLaunchContext,
      tutorSyncVersion,
      inlinePromptRequest,
    ],
  );

  const streamValue = useMemo<GlobalAgentStreamContextValue>(
    () => ({
      sessions,
      activeSessionId,
      runs,
      backgroundRuns,
      loadingBackgroundRuns,
      retryingRunIds,
      sessionSearchQuery,
      searchingSessions,
      stepsByRunId,
      streamingDraftByRunId,
      connectionStateByRunId,
      pendingActions,
      terminalActionsById,
      sending,
      loadingSession,
      draftAttachments,
      error,
      errorCode,
      errorRequestId,
      restoredNotice,
      focusedRunId,
      focusedActionId,
      agentContext,
      allContextEntities,
      detachedContextKeys,
      focusedEntityKey,
      pendingWorkspaceDraft,
      workspaceActionNotice,
      aiSettings,
    }),
    [
      sessions,
      activeSessionId,
      runs,
      backgroundRuns,
      loadingBackgroundRuns,
      retryingRunIds,
      sessionSearchQuery,
      searchingSessions,
      stepsByRunId,
      streamingDraftByRunId,
      connectionStateByRunId,
      pendingActions,
      terminalActionsById,
      sending,
      loadingSession,
      draftAttachments,
      error,
      errorCode,
      errorRequestId,
      restoredNotice,
      focusedRunId,
      focusedActionId,
      agentContext,
      allContextEntities,
      detachedContextKeys,
      focusedEntityKey,
      pendingWorkspaceDraft,
      workspaceActionNotice,
      aiSettings,
    ],
  );

  const bridgeValue = useMemo<GlobalAgentBridgeContextValue>(
    () => ({
      agentContext,
      allContextEntities,
      detachedContextKeys,
      focusedEntityKey,
      tutorSyncVersion,
    }),
    [agentContext, allContextEntities, detachedContextKeys, focusedEntityKey, tutorSyncVersion],
  );

  return (
    <GlobalAgentActionsContext value={actionsValue}>
      <GlobalAgentShellContext value={shellValue}>
        <GlobalAgentBridgeContext value={bridgeValue}>
          <GlobalAgentStreamContext value={streamValue}>
            <GlobalAgentDraftContext value={draftInput}>
              {children}
            </GlobalAgentDraftContext>
          </GlobalAgentStreamContext>
        </GlobalAgentBridgeContext>
      </GlobalAgentShellContext>
    </GlobalAgentActionsContext>
  );
}

export function useGlobalAgentActions(): GlobalAgentActionsContextValue {
  const ctx = useContext(GlobalAgentActionsContext);
  if (!ctx) {
    throw new Error("useGlobalAgentActions must be used inside GlobalAgentProvider");
  }
  return ctx;
}

export function useOptionalGlobalAgentActions(): GlobalAgentActionsContextValue | null {
  return useContext(GlobalAgentActionsContext);
}

export function useGlobalAgentShell(): GlobalAgentShellContextValue {
  const ctx = useContext(GlobalAgentShellContext);
  if (!ctx) {
    throw new Error("useGlobalAgentShell must be used inside GlobalAgentProvider");
  }
  return ctx;
}

export function useOptionalGlobalAgentShell(): GlobalAgentShellContextValue | null {
  return useContext(GlobalAgentShellContext);
}

export function useGlobalAgentBridge(): GlobalAgentBridgeContextValue {
  const ctx = useContext(GlobalAgentBridgeContext);
  if (!ctx) {
    throw new Error("useGlobalAgentBridge must be used inside GlobalAgentProvider");
  }
  return ctx;
}

export function useOptionalGlobalAgentBridge(): GlobalAgentBridgeContextValue | null {
  return useContext(GlobalAgentBridgeContext);
}

export function useGlobalAgentStream(): GlobalAgentStreamContextValue {
  const ctx = useContext(GlobalAgentStreamContext);
  if (!ctx) {
    throw new Error("useGlobalAgentStream must be used inside GlobalAgentProvider");
  }
  return ctx;
}

export function useOptionalGlobalAgentStream(): GlobalAgentStreamContextValue | null {
  return useContext(GlobalAgentStreamContext);
}

export function useGlobalAgentDraft(): string {
  const ctx = useContext(GlobalAgentDraftContext);
  if (ctx === null) {
    throw new Error("useGlobalAgentDraft must be used inside GlobalAgentProvider");
  }
  return ctx;
}

export function useOptionalGlobalAgentDraft(): string | null {
  return useContext(GlobalAgentDraftContext);
}

export function useGlobalAgent(): GlobalAgentContextValue {
  const actions = useGlobalAgentActions();
  const shell = useGlobalAgentShell();
  const stream = useGlobalAgentStream();
  const draftInput = useGlobalAgentDraft();
  return useMemo(
    () => ({ ...actions, ...shell, ...stream, draftInput }),
    [actions, shell, stream, draftInput],
  );
}

export function useOptionalGlobalAgent(): GlobalAgentContextValue | null {
  const actions = useContext(GlobalAgentActionsContext);
  const shell = useContext(GlobalAgentShellContext);
  const stream = useContext(GlobalAgentStreamContext);
  const draftInput = useContext(GlobalAgentDraftContext);
  return useMemo(() => {
    if (!actions || !shell || !stream || draftInput === null) return null;
    return { ...actions, ...shell, ...stream, draftInput };
  }, [actions, shell, stream, draftInput]);
}
