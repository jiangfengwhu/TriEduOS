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
  ClientAISettings,
  NotificationItem,
  WorkspaceRole,
} from "../../shared/types";
import type { TutorLaunchContext } from "../components/student/SocraticTutorPanel";
import { useI18n } from "../i18n/context";
import {
  AgentWorkspaceActionBus,
  buildAgentContextPayload,
  buildAgentScopeKey,
  computeAgentBadges,
  filterParentPendingActions,
  getEntityKey,
  isRunActiveStatus,
  mergePendingActions,
  mergeRunStepsBySeq,
  resolveAgentNotificationTarget,
  type AgentContextLayer,
  type AgentWorkspaceAction,
  type AgentWorkspaceActionHandler,
  type PendingWorkspaceDraft,
} from "../lib/agent-store";
import { getActiveProviderRequestConfig } from "../lib/ai-settings";
import {
  archiveAgentSessionApi,
  cancelAgentActionApi,
  cancelAgentRunApi,
  confirmAgentActionApi,
  createAgentRunApi,
  fetchAgentPendingActionApi,
  fetchAgentRunDetailApi,
  fetchAgentSessionDetailApi,
  listAgentPendingActionsApi,
  listAgentSessionsApi,
  streamAgentRunEventsApi,
} from "../lib/api";
import { getLocalizedErrorMessage } from "../lib/errors";
import { isAbortError } from "../lib/useAsyncResource";

export type GlobalAgentDrawerMode = "agent" | "socratic";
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

interface ScopeSnapshot {
  sessions: AgentSessionItem[];
  activeSessionId: string | null;
  runs: AgentRunItem[];
  stepsByRunId: Record<string, AgentRunStepItem[]>;
  lastSeqByRunId: Record<string, number>;
  pendingActions: AgentPendingActionItem[];
  draftInput: string;
}

function createEmptyScopeSnapshot(): ScopeSnapshot {
  return {
    sessions: [],
    activeSessionId: null,
    runs: [],
    stepsByRunId: {},
    lastSeqByRunId: {},
    pendingActions: [],
    draftInput: "",
  };
}

export interface CardActionExecutionResult {
  ok: boolean;
  message?: string;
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

export interface GlobalAgentContextValue {
  scopeKey: string;
  role: WorkspaceRole;
  activeTab: string;
  drawerOpen: boolean;
  drawerMode: GlobalAgentDrawerMode;
  sessions: AgentSessionItem[];
  activeSessionId: string | null;
  runs: AgentRunItem[];
  stepsByRunId: Record<string, AgentRunStepItem[]>;
  streamingDraftByRunId: Record<string, string>;
  connectionStateByRunId: Record<string, AgentConnectionState>;
  pendingActions: AgentPendingActionItem[];
  runningCount: number;
  pendingActionCount: number;
  sending: boolean;
  loadingSession: boolean;
  draftInput: string;
  error: string | null;
  restoredNotice: string | null;
  focusedRunId: string | null;
  focusedActionId: string | null;
  agentContext: AgentContextPayload;
  allContextEntities: AgentFocusedEntity[];
  detachedContextKeys: ReadonlySet<string>;
  focusedEntityKey: string | null;
  sharedTutorSessionId: string | null;
  socraticLaunchContext: TutorLaunchContext | null;
  tutorSyncVersion: number;
  aiSettings: ClientAISettings;

  setDraftInput: (value: string) => void;
  setDrawerMode: (mode: GlobalAgentDrawerMode) => void;
  openDrawer: (options?: OpenAgentDrawerOptions) => void;
  closeDrawer: () => void;
  toggleDrawer: () => void;
  sendMessage: (messageText?: string) => Promise<void>;
  cancelRun: (runId: string) => Promise<void>;
  reconnectRun: (runId: string) => void;
  selectSession: (sessionId: string) => Promise<void>;
  archiveSession: (sessionId: string) => Promise<void>;
  startNewSession: () => void;
  openAISettings?: () => void;
  confirmAction: (
    actionId: string,
    editedParams?: Record<string, unknown>,
  ) => Promise<boolean>;
  cancelAction: (actionId: string, reason?: string) => Promise<boolean>;
  executeCardAction: (
    action: AgentResultCardAction,
    card?: AgentResultCard,
  ) => Promise<CardActionExecutionResult>;
  openFromNotification: (item: NotificationItem) => Promise<void>;
  clearRestoredNotice: () => void;
  clearError: () => void;

  registerContextLayer: (sourceId: string, layer: AgentContextLayer) => void;
  unregisterContextLayer: (sourceId: string) => void;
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
  pendingWorkspaceDraft: PendingWorkspaceDraft | null;
  consumeWorkspaceDraft: (formKey?: string) => PendingWorkspaceDraft | null;
  workspaceActionNotice: string | null;
  clearWorkspaceActionNotice: () => void;

  setSharedTutorSessionId: (sessionId: string | null) => void;
  notifyTutorSessionsUpdated: () => void;
  consumeSocraticLaunchContext: () => void;
  expandToFocusMode: () => void;
}

const GlobalAgentContext = createContext<GlobalAgentContextValue | null>(null);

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

  const userIdentityRef = useRef(`${authUser.id}::${role}`);
  const scopeCacheRef = useRef<Map<string, ScopeSnapshot>>(new Map());
  const workspaceActionBusRef = useRef<AgentWorkspaceActionBus | null>(null);
  if (!workspaceActionBusRef.current) {
    workspaceActionBusRef.current = new AgentWorkspaceActionBus();
  }
  const runAbortControllersRef = useRef<Map<string, AbortController>>(new Map());
  const pollTimersRef = useRef<Map<string, number>>(new Map());
  const bootstrapAbortRef = useRef<AbortController | null>(null);

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerMode, setDrawerMode] = useState<GlobalAgentDrawerMode>("agent");
  const [sessions, setSessions] = useState<AgentSessionItem[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [runs, setRuns] = useState<AgentRunItem[]>([]);
  const [stepsByRunId, setStepsByRunId] = useState<Record<string, AgentRunStepItem[]>>({});
  const [streamingDraftByRunId, setStreamingDraftByRunId] = useState<Record<string, string>>({});
  const [connectionStateByRunId, setConnectionStateByRunId] = useState<
    Record<string, AgentConnectionState>
  >({});
  const [lastSeqByRunId, setLastSeqByRunId] = useState<Record<string, number>>({});
  const [pendingActions, setPendingActions] = useState<AgentPendingActionItem[]>([]);
  const [draftInput, setDraftInput] = useState("");
  const [sending, setSending] = useState(false);
  const [loadingSession, setLoadingSession] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [restoredNotice, setRestoredNotice] = useState<string | null>(null);
  const [workspaceActionNotice, setWorkspaceActionNotice] = useState<string | null>(null);
  const [pendingWorkspaceDraft, setPendingWorkspaceDraft] =
    useState<PendingWorkspaceDraft | null>(null);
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

  const lastSeqRef = useRef<Record<string, number>>(lastSeqByRunId);
  lastSeqRef.current = lastSeqByRunId;

  const abortAllActiveConnections = useCallback(() => {
    bootstrapAbortRef.current?.abort();
    bootstrapAbortRef.current = null;
    for (const controller of runAbortControllersRef.current.values()) {
      controller.abort();
    }
    runAbortControllersRef.current.clear();
    for (const timerId of pollTimersRef.current.values()) {
      window.clearTimeout(timerId);
    }
    pollTimersRef.current.clear();
  }, []);

  // Cleanup all active streams/timers on unmount (e.g. sign out)
  useEffect(() => {
    return () => {
      abortAllActiveConnections();
    };
  }, [abortAllActiveConnections]);

  const upsertRun = useCallback((incoming: AgentRunItem) => {
    setRuns((prev) => {
      const idx = prev.findIndex((r) => r.id === incoming.id);
      if (idx === -1) return [...prev, incoming];
      const existing = prev[idx];
      let mergedRun = incoming;
      // While active, preserve any locally streamed cards if snapshot hasn't caught up yet
      if (
        isRunActiveStatus(incoming.status) &&
        Array.isArray(existing.resultCards) &&
        existing.resultCards.length > 0 &&
        (!Array.isArray(incoming.resultCards) ||
          incoming.resultCards.length < existing.resultCards.length)
      ) {
        let mergedCards = [...existing.resultCards];
        for (const c of incoming.resultCards ?? []) {
          mergedCards = mergeResultCardIntoList(mergedCards, c);
        }
        mergedRun = { ...incoming, resultCards: mergedCards };
      }
      const next = [...prev];
      next[idx] = mergedRun;
      return next;
    });
    if (incoming.finalOutput || !isRunActiveStatus(incoming.status)) {
      setStreamingDraftByRunId((prev) => {
        if (!(incoming.id in prev)) return prev;
        const next = { ...prev };
        delete next[incoming.id];
        return next;
      });
    }
  }, []);

  const mergeSteps = useCallback((runId: string, incomingSteps: AgentRunStepItem[]) => {
    if (incomingSteps.length === 0) return;
    setStepsByRunId((prev) => {
      const merged = mergeRunStepsBySeq(prev[runId] ?? [], incomingSteps);
      setLastSeqByRunId((seqPrev) => ({
        ...seqPrev,
        [runId]: Math.max(seqPrev[runId] ?? 0, merged.lastSeq),
      }));
      return { ...prev, [runId]: merged.steps };
    });
  }, []);

  const mergeActions = useCallback(
    (incoming: AgentPendingActionItem[]) => {
      if (incoming.length === 0) return;
      const scopedIncoming =
        role === "parent" ? filterParentPendingActions(incoming, selectedChildId) : incoming;
      if (scopedIncoming.length === 0) return;
      setPendingActions((prev) => mergePendingActions(prev, scopedIncoming));
    },
    [role, selectedChildId],
  );

  // Track a running/queued AgentRun via SSE + incremental afterSeq reconnect until terminal/paused
  const trackRun = useCallback(
    (runId: string, initialSeq?: number) => {
      const capturedScope = scopeKeyRef.current;

      // Cancel any existing tracker for this runId before starting a fresh stream
      const existingCtrl = runAbortControllersRef.current.get(runId);
      if (existingCtrl) {
        existingCtrl.abort();
      }
      const existingTimer = pollTimersRef.current.get(runId);
      if (existingTimer !== undefined) {
        window.clearTimeout(existingTimer);
        pollTimersRef.current.delete(runId);
      }

      const controller = new AbortController();
      runAbortControllersRef.current.set(runId, controller);

      const setConnState = (state: AgentConnectionState) => {
        if (scopeKeyRef.current !== capturedScope) return;
        setConnectionStateByRunId((prev) =>
          prev[runId] === state ? prev : { ...prev, [runId]: state },
        );
      };

      const pump = async (cursorSeq: number, attempt: number) => {
        if (controller.signal.aborted || scopeKeyRef.current !== capturedScope) return;
        setConnState(attempt > 0 ? "reconnecting" : "connecting");
        try {
          const result = await streamAgentRunEventsApi(runId, cursorSeq, {
            signal: controller.signal,
            onSnapshot: (snap) => {
              if (scopeKeyRef.current !== capturedScope) return;
              upsertRun(snap.run);
              if (snap.pendingActions?.length) mergeActions(snap.pendingActions);
              if (typeof snap.lastSeq === "number") {
                setLastSeqByRunId((prev) => ({
                  ...prev,
                  [runId]: Math.max(prev[runId] ?? 0, snap.lastSeq!),
                }));
              }
              setConnState(isRunActiveStatus(snap.run.status) ? "streaming" : "idle");
            },
            onDelta: (ev) => {
              if (scopeKeyRef.current !== capturedScope) return;
              setConnState("streaming");
              setStreamingDraftByRunId((prev) => ({
                ...prev,
                [runId]: (prev[runId] ?? "") + ev.delta,
              }));
            },
            onStep: (step) => {
              if (scopeKeyRef.current !== capturedScope) return;
              setConnState("streaming");
              mergeSteps(runId, [step]);
              if (step.stepType === "result_card") {
                setRuns((prev) =>
                  prev.map((r) => (r.id === runId ? projectResultCardStepIntoRun(r, step) : r)),
                );
              }
            },
            onSync: (sync) => {
              if (scopeKeyRef.current !== capturedScope) return;
              if (sync.run) {
                upsertRun(sync.run);
                if (!isRunActiveStatus(sync.run.status)) {
                  setConnState("idle");
                }
              }
              if (sync.pendingActions?.length) mergeActions(sync.pendingActions);
              setLastSeqByRunId((prev) => ({
                ...prev,
                [runId]: Math.max(prev[runId] ?? 0, sync.lastSeq),
              }));
            },
            onDone: () => {
              setConnState("idle");
            },
          });

          if (controller.signal.aborted || scopeKeyRef.current !== capturedScope) return;

          const nextSeq = Math.max(cursorSeq, result.lastSeq ?? cursorSeq);
          const status = result.status ?? result.run?.status;

          if (status && isRunActiveStatus(status)) {
            if (attempt < 40) {
              setConnState("reconnecting");
              const timerId = window.setTimeout(() => {
                pollTimersRef.current.delete(runId);
                void pump(nextSeq, attempt + 1);
              }, 600);
              pollTimersRef.current.set(runId, timerId);
            } else {
              setConnState("disconnected");
              runAbortControllersRef.current.delete(runId);
            }
          } else {
            setConnState("idle");
            runAbortControllersRef.current.delete(runId);
          }
        } catch (err) {
          if (isAbortError(err) || controller.signal.aborted || scopeKeyRef.current !== capturedScope) {
            return;
          }
          // Fallback to incremental GET /api/agent/runs/:runId?afterSeq=... on transient SSE drop
          if (attempt < 15) {
            setConnState("reconnecting");
            const timerId = window.setTimeout(async () => {
              pollTimersRef.current.delete(runId);
              if (controller.signal.aborted || scopeKeyRef.current !== capturedScope) return;
              try {
                const detail = await fetchAgentRunDetailApi(runId, cursorSeq, controller.signal);
                if (scopeKeyRef.current !== capturedScope) return;
                upsertRun(detail.run);
                mergeSteps(runId, detail.steps);
                mergeActions(detail.pendingActions);
                if (isRunActiveStatus(detail.run.status)) {
                  void pump(Math.max(cursorSeq, detail.lastSeq), attempt + 1);
                } else {
                  setConnState("idle");
                  runAbortControllersRef.current.delete(runId);
                }
              } catch {
                setConnState("disconnected");
                runAbortControllersRef.current.delete(runId);
              }
            }, 1200);
            pollTimersRef.current.set(runId, timerId);
          } else {
            setConnState("disconnected");
            runAbortControllersRef.current.delete(runId);
          }
        }
      };

      const startSeq = initialSeq ?? lastSeqRef.current[runId] ?? 0;
      void pump(startSeq, 0);
    },
    [mergeActions, mergeSteps, upsertRun],
  );

  const reconnectRun = useCallback(
    (runId: string) => {
      trackRun(runId, lastSeqRef.current[runId] ?? 0);
    },
    [trackRun],
  );

  // Persist current scope snapshot into cache whenever state changes (same identity)
  useEffect(() => {
    const currentIdentity = `${authUser.id}::${role}`;
    if (userIdentityRef.current !== currentIdentity) return;
    scopeCacheRef.current.set(scopeKey, {
      sessions,
      activeSessionId,
      runs,
      stepsByRunId,
      lastSeqByRunId,
      pendingActions,
      draftInput,
    });
  }, [
    authUser.id,
    role,
    scopeKey,
    sessions,
    activeSessionId,
    runs,
    stepsByRunId,
    lastSeqByRunId,
    pendingActions,
    draftInput,
  ]);

  // Strict isolation on userId / role / scopeId (selectedChildId) change
  useEffect(() => {
    const nextIdentity = `${authUser.id}::${role}`;
    const identityChanged = userIdentityRef.current !== nextIdentity;

    // Always abort previous scope's active streams and clear queued workspace actions/drafts
    // before switching so cross-user, cross-role, or cross-child leakage is impossible.
    abortAllActiveConnections();
    workspaceActionBusRef.current?.clearScope();
    setPendingWorkspaceDraft(null);
    setWorkspaceActionNotice(null);

    if (identityChanged) {
      // Clear all cached scopes & student tutor handles on user/role switch
      userIdentityRef.current = nextIdentity;
      scopeCacheRef.current.clear();
      workspaceActionBusRef.current?.clearAll();
      setDrawerOpen(false);
      setDrawerMode("agent");
      setSharedTutorSessionId(null);
      setSocraticLaunchContext(null);
      setContextLayers({});
      setDetachedContextKeys(new Set());
      setFocusedEntityKey(null);
    } else {
      // Same user+role, different scopeId (e.g., parent switched child)
      // Always clear transient focused-card context so sibling cards never leak across scopes
      setContextLayers((prev) => {
        if (!("__transient__" in prev)) return prev;
        const next = { ...prev };
        delete next["__transient__"];
        return next;
      });
      setDetachedContextKeys(new Set());
      setFocusedEntityKey(null);
    }

    const cached = scopeCacheRef.current.get(scopeKey) ?? createEmptyScopeSnapshot();
    setSessions(cached.sessions);
    setActiveSessionId(cached.activeSessionId);
    setRuns(cached.runs);
    setStepsByRunId(cached.stepsByRunId);
    setStreamingDraftByRunId({});
    setConnectionStateByRunId({});
    setLastSeqByRunId(cached.lastSeqByRunId);
    setPendingActions(cached.pendingActions);
    setDraftInput(cached.draftInput);
    setError(null);
    setRestoredNotice(null);
    setFocusedRunId(null);
    setFocusedActionId(null);
    setSending(false);

    // Bootstrap sessions and pending actions for the new scope from backend
    const controller = new AbortController();
    bootstrapAbortRef.current = controller;
    const capturedScope = scopeKey;

    const bootstrap = async () => {
      try {
        const studentParam = role === "parent" ? selectedChildId : undefined;
        const [sessRes, actRes] = await Promise.all([
          listAgentSessionsApi({ studentId: studentParam, limit: 20 }, controller.signal),
          listAgentPendingActionsApi({ status: "pending", limit: 20 }, controller.signal),
        ]);
        if (controller.signal.aborted || scopeKeyRef.current !== capturedScope) return;

        setSessions(sessRes.sessions);
        // Strictly filter pending actions for parent scope: require non-empty studentId === selectedChildId
        const scopedActions =
          role === "parent"
            ? filterParentPendingActions(actRes.actions, selectedChildId)
            : actRes.actions;
        setPendingActions(scopedActions);

        // If latest session has an active/awaiting run and no session is currently loaded, restore it
        const targetSession =
          (cached.activeSessionId
            ? sessRes.sessions.find((s) => s.id === cached.activeSessionId)
            : null) ?? sessRes.sessions[0];

        if (targetSession && targetSession.lastRunId) {
          const detail = await fetchAgentSessionDetailApi(targetSession.id, controller.signal);
          if (controller.signal.aborted || scopeKeyRef.current !== capturedScope) return;
          setActiveSessionId(detail.session.id);
          setRuns(detail.runs);

          const grouped: Record<string, AgentRunStepItem[]> = {};
          const seqMap: Record<string, number> = {};
          for (const step of detail.steps) {
            if (!grouped[step.runId]) grouped[step.runId] = [];
            grouped[step.runId].push(step);
            seqMap[step.runId] = Math.max(seqMap[step.runId] ?? 0, step.seq);
          }
          setStepsByRunId(grouped);
          setLastSeqByRunId(seqMap);
          mergeActions(detail.pendingActions);

          for (const run of detail.runs) {
            if (isRunActiveStatus(run.status)) {
              trackRun(run.id, seqMap[run.id] ?? run.lastSeq);
            }
          }
        }
      } catch (err) {
        if (isAbortError(err) || controller.signal.aborted) return;
        // Silent fallback on initial bootstrap (e.g., if offline)
      }
    };

    void bootstrap();

    return () => {
      controller.abort();
    };
  }, [
    authUser.id,
    role,
    selectedChildId,
    scopeKey,
    abortAllActiveConnections,
    mergeActions,
    trackRun,
  ]);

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

  const registerContextLayer = useCallback((sourceId: string, layer: AgentContextLayer) => {
    setContextLayers((prev) => {
      const prevLayer = prev[sourceId];
      if (prevLayer && JSON.stringify(prevLayer) === JSON.stringify(layer)) {
        return prev;
      }
      return { ...prev, [sourceId]: layer };
    });
  }, []);

  const unregisterContextLayer = useCallback((sourceId: string) => {
    setContextLayers((prev) => {
      if (!(sourceId in prev)) return prev;
      const next = { ...prev };
      delete next[sourceId];
      return next;
    });
  }, []);

  const detachContextKey = useCallback((key: string) => {
    setDetachedContextKeys((prev) => {
      const next = new Set(prev);
      next.add(key);
      return next;
    });
  }, []);

  const restoreAllContext = useCallback(() => {
    setDetachedContextKeys(new Set());
  }, []);

  const selectSession = useCallback(
    async (sessionId: string) => {
      const capturedScope = scopeKeyRef.current;
      setLoadingSession(true);
      setError(null);
      try {
        const detail = await fetchAgentSessionDetailApi(sessionId);
        if (scopeKeyRef.current !== capturedScope) return;
        setActiveSessionId(detail.session.id);
        setRuns(detail.runs);

        const grouped: Record<string, AgentRunStepItem[]> = {};
        const seqMap: Record<string, number> = {};
        for (const step of detail.steps) {
          if (!grouped[step.runId]) grouped[step.runId] = [];
          grouped[step.runId].push(step);
          seqMap[step.runId] = Math.max(seqMap[step.runId] ?? 0, step.seq);
        }
        setStepsByRunId(grouped);
        setLastSeqByRunId(seqMap);
        mergeActions(detail.pendingActions);

        for (const run of detail.runs) {
          if (isRunActiveStatus(run.status)) {
            trackRun(run.id, seqMap[run.id] ?? run.lastSeq);
          }
        }
      } catch (err) {
        if (scopeKeyRef.current !== capturedScope) return;
        setError(getLocalizedErrorMessage(err, tRef.current, tRef.current.common.loadFailed));
      } finally {
        if (scopeKeyRef.current === capturedScope) {
          setLoadingSession(false);
        }
      }
    },
    [mergeActions, trackRun],
  );

  const startNewSession = useCallback(() => {
    setActiveSessionId(null);
    setRuns([]);
    setStreamingDraftByRunId({});
    setConnectionStateByRunId({});
    setFocusedRunId(null);
    setFocusedActionId(null);
    setRestoredNotice(null);
    setError(null);
  }, []);

  const archiveSession = useCallback(
    async (sessionId: string) => {
      const capturedScope = scopeKeyRef.current;
      setError(null);
      try {
        await archiveAgentSessionApi(sessionId);
        if (scopeKeyRef.current !== capturedScope) return;
        setSessions((prev) => prev.filter((s) => s.id !== sessionId));
        if (activeSessionId === sessionId) {
          startNewSession();
        }
      } catch (err) {
        if (scopeKeyRef.current !== capturedScope) return;
        setError(getLocalizedErrorMessage(err, tRef.current, tRef.current.common.actionFailed));
      }
    },
    [activeSessionId, startNewSession],
  );

  const sendMessage = useCallback(
    async (overrideText?: string) => {
      const message = (overrideText ?? draftInput).trim();
      if (!message || sending) return;

      const capturedScope = scopeKeyRef.current;
      setSending(true);
      setError(null);
      if (overrideText === undefined) {
        setDraftInput("");
      }

      try {
        const providerCfg = getActiveProviderRequestConfig(aiSettings);
        const created = await createAgentRunApi({
          sessionId: activeSessionId ?? undefined,
          studentId: role === "parent" ? (selectedChildId ?? null) : null,
          message,
          locale,
          provider: providerCfg.provider,
          model: providerCfg.model,
          apiKey: providerCfg.apiKey,
          baseUrl: providerCfg.baseUrl,
          allowFallback: true,
          agentContext,
        });

        if (scopeKeyRef.current !== capturedScope) return;

        setActiveSessionId(created.session.id);
        setSessions((prev) => {
          const filtered = prev.filter((s) => s.id !== created.session.id);
          return [created.session, ...filtered];
        });
        upsertRun(created.run);
        setLastSeqByRunId((prev) => ({
          ...prev,
          [created.run.id]: Math.max(prev[created.run.id] ?? 0, created.lastSeq),
        }));
        trackRun(created.run.id, 0);
      } catch (err) {
        if (scopeKeyRef.current !== capturedScope) return;
        setError(getLocalizedErrorMessage(err, tRef.current, tRef.current.ai.errorMessage));
        if (overrideText === undefined) {
          setDraftInput(message);
        }
      } finally {
        if (scopeKeyRef.current === capturedScope) {
          setSending(false);
        }
      }
    },
    [
      activeSessionId,
      agentContext,
      aiSettings,
      draftInput,
      locale,
      role,
      selectedChildId,
      sending,
      trackRun,
      upsertRun,
    ],
  );

  const cancelRun = useCallback(
    async (runId: string) => {
      const ctrl = runAbortControllersRef.current.get(runId);
      ctrl?.abort();
      runAbortControllersRef.current.delete(runId);
      const timer = pollTimersRef.current.get(runId);
      if (timer !== undefined) {
        window.clearTimeout(timer);
        pollTimersRef.current.delete(runId);
      }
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

  const confirmAction = useCallback(
    async (actionId: string, editedParams?: Record<string, unknown>): Promise<boolean> => {
      const capturedScope = scopeKeyRef.current;
      setError(null);
      try {
        const existingAction = pendingActions.find((a) => a.id === actionId);
        const res = await confirmAgentActionApi(actionId, {
          editedParams,
          idempotencyKey: existingAction?.idempotencyKey,
        });
        if (scopeKeyRef.current !== capturedScope) return false;
        mergeActions([res.action]);
        upsertRun(res.run);
        if (isRunActiveStatus(res.run.status)) {
          trackRun(res.run.id, lastSeqRef.current[res.run.id] ?? res.run.lastSeq);
        }
        return true;
      } catch (err) {
        if (scopeKeyRef.current !== capturedScope) return false;
        setError(getLocalizedErrorMessage(err, tRef.current, tRef.current.common.actionFailed));
        return false;
      }
    },
    [mergeActions, pendingActions, trackRun, upsertRun],
  );

  const cancelAction = useCallback(
    async (actionId: string, reason?: string): Promise<boolean> => {
      const capturedScope = scopeKeyRef.current;
      setError(null);
      try {
        const res = await cancelAgentActionApi(actionId, { reason });
        if (scopeKeyRef.current !== capturedScope) return false;
        mergeActions([res.action]);
        upsertRun(res.run);
        return true;
      } catch (err) {
        if (scopeKeyRef.current !== capturedScope) return false;
        setError(getLocalizedErrorMessage(err, tRef.current, tRef.current.common.actionFailed));
        return false;
      }
    },
    [mergeActions, upsertRun],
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

  const consumeWorkspaceDraft = useCallback((formKey?: string): PendingWorkspaceDraft | null => {
    let consumed: PendingWorkspaceDraft | null = null;
    setPendingWorkspaceDraft((prev) => {
      if (!prev) return null;
      if (prev.scopeKey !== scopeKeyRef.current) return null;
      if (formKey && prev.formKey !== formKey) return prev;
      consumed = prev;
      return null;
    });
    return consumed;
  }, []);

  const dispatchWorkspaceAction = useCallback(
    async (action: AgentWorkspaceAction): Promise<CardActionExecutionResult> => {
      const activeScope = scopeKeyRef.current;
      const isEn = locale === "en";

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
          const explicitPrompt = action.prompt?.trim() || "";
          const prompt =
            explicitPrompt ||
            (toolName
              ? `请执行工具 ${toolName}${action.toolArgs ? `，参数：${JSON.stringify(action.toolArgs)}` : ""}。`
              : action.label || "");
          if (!prompt) {
            return { ok: false, message: tRef.current.common.actionFailed };
          }
          await sendMessage(prompt);
          return { ok: true, message: action.label || toolName };
        }
        case "navigate": {
          if (
            role === "parent" &&
            action.childStudentId &&
            action.childStudentId !== selectedChildId
          ) {
            onSelectChild?.(action.childStudentId);
          }
          if (action.targetTab) {
            onChangeTab(action.targetTab);
          }
          workspaceActionBusRef.current?.dispatch(activeScope, action);
          const msg =
            action.label ||
            (isEn
              ? `Switched to ${action.targetTab ?? "workspace"}`
              : `已切换至 ${action.targetTab ?? "目标工作区"}`);
          setWorkspaceActionNotice(msg);
          return { ok: true, message: msg };
        }
        case "focusEntity": {
          if (action.targetTab) {
            onChangeTab(action.targetTab);
          }
          if (action.entity) {
            registerContextLayer("__transient__", { entities: [action.entity] });
            setFocusedEntityKey(action.entityKey || getEntityKey(action.entity));
          } else if (action.entityKey) {
            setFocusedEntityKey(action.entityKey);
          }
          workspaceActionBusRef.current?.dispatch(activeScope, action);
          const msg =
            action.label ||
            (isEn ? "Located entity in workspace" : "已在工作区定位对应实体");
          setWorkspaceActionNotice(msg);
          return { ok: true, message: msg };
        }
        case "prefillForm": {
          if (
            role === "parent" &&
            action.childStudentId &&
            action.childStudentId !== selectedChildId
          ) {
            onSelectChild?.(action.childStudentId);
          }
          const targetTab = action.targetTab?.trim() || activeTab;
          if (action.targetTab) {
            onChangeTab(action.targetTab);
          }
          const draft: PendingWorkspaceDraft = {
            id: action.id?.trim() || `draft_${Date.now()}`,
            scopeKey: activeScope,
            tab: targetTab,
            formKey: action.targetFormKey?.trim() || "generic",
            toolName: action.toolName,
            sourceActionId: action.sourceActionId,
            label: action.label,
            values: action.draftValues ?? {},
            createdAt: Date.now(),
          };
          // Strictly draft-only handoff: never executes confirmAgentActionApi automatically
          setPendingWorkspaceDraft(draft);
          workspaceActionBusRef.current?.dispatch(activeScope, action);
          const msg = isEn
            ? `Prefilled draft in ${action.label || targetTab} (pending action not executed)`
            : `已将草稿预填至${action.label || "主工作区"}（原待确认动作尚未执行）`;
          setWorkspaceActionNotice(msg);
          return { ok: true, message: msg };
        }
        default:
          return { ok: false, message: tRef.current.common.actionFailed };
      }
    },
    [
      activeTab,
      locale,
      onChangeTab,
      onSelectChild,
      registerContextLayer,
      role,
      selectedChildId,
      sendMessage,
    ],
  );

  const executeCardAction = useCallback(
    async (
      action: AgentResultCardAction,
      card?: AgentResultCard,
    ): Promise<CardActionExecutionResult> => {
      const payload = action.payload ?? {};
      switch (action.kind) {
        case "navigate": {
          const tab = typeof payload.tab === "string" ? payload.tab.trim() : "";
          const sessionId =
            typeof payload.sessionId === "string" ? payload.sessionId.trim() : "";
          if (sessionId && (tab === "ai-tutor" || card?.cardType === "socratic_tutor")) {
            setSharedTutorSessionId(sessionId);
            if (role === "student") {
              setDrawerMode("socratic");
              return { ok: true, message: action.label };
            }
          }
          if (tab) {
            return dispatchWorkspaceAction({
              type: "navigate",
              targetTab: tab,
              childStudentId:
                typeof payload.studentId === "string" ? payload.studentId.trim() : undefined,
              label: action.label,
            });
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
            const res = await dispatchWorkspaceAction({
              type: "prefillForm",
              targetTab: tab || undefined,
              targetFormKey: formKey || undefined,
              draftValues: draftObj ?? payload,
              label: action.label,
            });
            const promptDraft =
              (typeof payload.prompt === "string" && payload.prompt.trim()) ||
              (typeof payload.draft === "string" && payload.draft.trim()) ||
              "";
            if (promptDraft) {
              setDraftInput(promptDraft);
            }
            return res;
          }
          const draft =
            (typeof payload.prompt === "string" && payload.prompt.trim()) ||
            (typeof payload.draft === "string" && payload.draft.trim()) ||
            action.label;
          setDraftInput(draft);
          return { ok: true, message: action.label };
        }
        case "invoke_tool": {
          // Always route tool invocations through the backend Agent runtime so RBAC,
          // JSON Schema validation, multi-tenant guards, and HITL confirmation apply.
          const toolName =
            typeof payload.toolName === "string" ? payload.toolName.trim() : "";
          const explicitPrompt =
            typeof payload.prompt === "string" && payload.prompt.trim()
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
    [cancelAction, confirmAction, dispatchWorkspaceAction, role, sendMessage],
  );

  const openDrawer = useCallback(
    (options?: OpenAgentDrawerOptions) => {
      setDrawerOpen(true);
      if (options?.mode) {
        setDrawerMode(options.mode);
      }
      if (options?.transientEntity) {
        registerContextLayer("__transient__", {
          entities: [options.transientEntity],
        });
      }
      if (options?.socraticContext) {
        setSocraticLaunchContext(options.socraticContext);
        if (role === "student") {
          setDrawerMode("socratic");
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
      if (options?.prompt) {
        if (options.autoSend) {
          void sendMessage(options.prompt);
        } else {
          setDraftInput(options.prompt);
        }
      }
    },
    [registerContextLayer, role, selectSession, sendMessage],
  );

  const closeDrawer = useCallback(() => {
    setDrawerOpen(false);
  }, []);

  const toggleDrawer = useCallback(() => {
    setDrawerOpen((prev) => !prev);
  }, []);

  const openFromNotification = useCallback(
    async (item: NotificationItem) => {
      const target = resolveAgentNotificationTarget(item);
      if (!target.isAgentNotification) return;

      if (role === "parent" && target.childStudentId && target.childStudentId !== selectedChildId) {
        onSelectChild?.(target.childStudentId);
      }

      setDrawerMode("agent");
      setDrawerOpen(true);
      setRestoredNotice(item.title || tRef.current.agent.notificationRestoredBanner);

      try {
        if (target.actionId) {
          setFocusedActionId(target.actionId);
          const { action } = await fetchAgentPendingActionApi(target.actionId);
          mergeActions([action]);
          setFocusedRunId(action.runId);
          await selectSession(action.sessionId);
          return;
        }
        if (target.runId) {
          setFocusedRunId(target.runId);
          const detail = await fetchAgentRunDetailApi(target.runId, 0);
          upsertRun(detail.run);
          mergeSteps(detail.run.id, detail.steps);
          mergeActions(detail.pendingActions);
          await selectSession(detail.run.sessionId);
          return;
        }
        if (target.sessionId) {
          await selectSession(target.sessionId);
        }
      } catch (err) {
        setError(getLocalizedErrorMessage(err, tRef.current, tRef.current.common.loadFailed));
      }
    },
    [mergeActions, mergeSteps, onSelectChild, role, selectSession, selectedChildId, upsertRun],
  );

  const expandToFocusMode = useCallback(() => {
    setDrawerOpen(false);
    onChangeTab("ai-tutor");
  }, [onChangeTab]);

  const { runningCount, pendingActionCount } = useMemo(
    () => computeAgentBadges(runs, pendingActions),
    [runs, pendingActions],
  );

  const value = useMemo<GlobalAgentContextValue>(
    () => ({
      scopeKey,
      role,
      activeTab,
      drawerOpen,
      drawerMode,
      sessions,
      activeSessionId,
      runs,
      stepsByRunId,
      streamingDraftByRunId,
      connectionStateByRunId,
      pendingActions,
      runningCount,
      pendingActionCount,
      sending,
      loadingSession,
      draftInput,
      error,
      restoredNotice,
      focusedRunId,
      focusedActionId,
      agentContext,
      allContextEntities,
      detachedContextKeys,
      focusedEntityKey,
      sharedTutorSessionId,
      socraticLaunchContext,
      tutorSyncVersion,
      aiSettings,
      setDraftInput,
      setDrawerMode,
      openDrawer,
      closeDrawer,
      toggleDrawer,
      sendMessage,
      cancelRun,
      reconnectRun,
      selectSession,
      archiveSession,
      startNewSession,
      openAISettings: onOpenAISettings,
      confirmAction,
      cancelAction,
      executeCardAction,
      openFromNotification,
      clearRestoredNotice: () => setRestoredNotice(null),
      clearError: () => setError(null),
      registerContextLayer,
      unregisterContextLayer,
      detachContextKey,
      restoreAllContext,
      setFocusedEntityKey,
      dispatchWorkspaceAction,
      registerWorkspaceActionHandler,
      unregisterWorkspaceActionHandler,
      pendingWorkspaceDraft,
      consumeWorkspaceDraft,
      workspaceActionNotice,
      clearWorkspaceActionNotice: () => setWorkspaceActionNotice(null),
      setSharedTutorSessionId,
      notifyTutorSessionsUpdated,
      consumeSocraticLaunchContext: () => setSocraticLaunchContext(null),
      expandToFocusMode,
    }),
    [
      scopeKey,
      role,
      activeTab,
      drawerOpen,
      drawerMode,
      sessions,
      activeSessionId,
      runs,
      stepsByRunId,
      streamingDraftByRunId,
      connectionStateByRunId,
      pendingActions,
      runningCount,
      pendingActionCount,
      sending,
      loadingSession,
      draftInput,
      error,
      restoredNotice,
      focusedRunId,
      focusedActionId,
      agentContext,
      allContextEntities,
      detachedContextKeys,
      focusedEntityKey,
      sharedTutorSessionId,
      socraticLaunchContext,
      tutorSyncVersion,
      aiSettings,
      openDrawer,
      closeDrawer,
      toggleDrawer,
      sendMessage,
      cancelRun,
      reconnectRun,
      selectSession,
      archiveSession,
      startNewSession,
      onOpenAISettings,
      confirmAction,
      cancelAction,
      executeCardAction,
      openFromNotification,
      registerContextLayer,
      unregisterContextLayer,
      detachContextKey,
      restoreAllContext,
      dispatchWorkspaceAction,
      registerWorkspaceActionHandler,
      unregisterWorkspaceActionHandler,
      pendingWorkspaceDraft,
      consumeWorkspaceDraft,
      workspaceActionNotice,
      notifyTutorSessionsUpdated,
      expandToFocusMode,
    ],
  );

  return <GlobalAgentContext.Provider value={value}>{children}</GlobalAgentContext.Provider>;
}

export function useGlobalAgent(): GlobalAgentContextValue {
  const ctx = useContext(GlobalAgentContext);
  if (!ctx) {
    throw new Error("useGlobalAgent must be used inside GlobalAgentProvider");
  }
  return ctx;
}

export function useOptionalGlobalAgent(): GlobalAgentContextValue | null {
  return useContext(GlobalAgentContext);
}
