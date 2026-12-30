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
  AgentFocusedEntity,
  AgentPendingActionItem,
  AgentResultCard,
  AgentResultCardAction,
  AgentRunItem,
  AgentRunStatus,
  Locale,
  SchoolClassSummary,
  WorkspaceRole,
} from "@shared/types";
import { listAgentPendingActionsApi, listAgentRunsApi } from "@/api";
import { toast } from "@/components/ui/sonner";
import { useIsSandbox } from "@/core";
import {
  buildAgentScopeKey,
  computeAgentBadges,
  filterParentPendingActions,
  isRunActiveStatus,
} from "@/lib/agent-store";
import type { TutorLaunchContext } from "@/features/student/shared";
import { openAIAutomationHub } from "@/features/shell/ai-automation-hub-events";

export const OPEN_GLOBAL_ASSISTANT_EVENT = "trieduos:open-global-assistant";

export const AGENT_WORKSPACE_ACTION_EVENT = "trieduos:agent-workspace-action";

export const BACKGROUND_STATUS_POLL_INTERVAL_MS = 6000;

export type AssistantTerminalRunStatus =
  | "completed"
  | "awaiting_confirmation"
  | "failed"
  | "timed_out";

export interface AgentWorkspaceActionEventDetail {
  kind: string;
  role: WorkspaceRole;
  cardId?: string;
  actionId: string;
  label: string;
  payload: Record<string, unknown>;
}

export type StudentAssistantMode = "general" | "socratic";

export type AssistantSubview = "chat" | "instructions" | "automation";

export interface OpenGlobalAssistantOptions {
  prompt?: string;
  autoSend?: boolean;
  sessionId?: string;
  runId?: string;
  actionId?: string;
  mode?: StudentAssistantMode;
  tutorContext?: TutorLaunchContext;
  subview?: AssistantSubview;
  prefillTemplateContent?: string;
}

export interface AssistantPendingSubviewRequest {
  id: number;
  subview: AssistantSubview;
  prefillTemplateContent?: string;
}

export interface AssistantPendingSocraticLaunch {
  id: number;
  mode: StudentAssistantMode;
  sessionId?: string;
  tutorContext?: TutorLaunchContext;
  prompt?: string;
  autoSend: boolean;
}

export interface AssistantPendingPrompt {
  id: number;
  prompt: string;
  autoSend: boolean;
}

export interface AssistantFocusTarget {
  id: number;
  sessionId?: string;
  runId?: string;
  actionId?: string;
}

export interface LocalAssistantRunStatePatch {
  runningCount?: number;
  pendingActionCount?: number;
  activeRunId?: string | null;
  activeSessionId?: string | null;
}

export interface AssistantPageContext {
  role: WorkspaceRole;
  activeTab: string;
  sectionLabel: string;
  userId?: string | null;
  locale?: Locale;
  classId?: string | null;
  classNameLabel?: string;
  studentId?: string | null;
  studentName?: string | null;
  entities?: AgentFocusedEntity[];
  contextSummary?: string;
  quickPrompts?: string[];
  prioritySlashIntents?: string[];
  isExamLocked?: boolean;
  classes?: SchoolClassSummary[];
  onSelectClassId?: (classId: string) => void;
  onRefreshWorkspace?: () => void;
  onCardAction?: (card: AgentResultCard, action: AgentResultCardAction) => boolean | void;
  onActionUpdated?: (action: AgentPendingActionItem) => void;
}

export type AssistantContextPatch = Partial<Omit<AssistantPageContext, "role">>;

export interface GlobalAssistantActionsContextValue {
  setOpen: (next: boolean) => void;
  toggleOpen: () => void;
  setWorkspaceExpanded: (next: boolean) => void;
  openWithPrompt: (prompt: string, options?: { autoSend?: boolean }) => void;
  consumePendingPrompt: (id: number) => void;
  openWithFocusTarget: (target: Omit<AssistantFocusTarget, "id">) => void;
  consumePendingFocusTarget: (id: number) => void;
  openWithSocraticLaunch: (launch: Omit<AssistantPendingSocraticLaunch, "id">) => void;
  consumePendingSocraticLaunch: (id: number) => void;
  openWithSubview: (subview: AssistantSubview, options?: { prefillTemplateContent?: string }) => void;
  consumePendingSubviewRequest: (id: number) => void;
  clearUnreadCompletions: () => void;
  reportLocalRunState: (patch: LocalAssistantRunStatePatch) => void;
  setWorkbenchContext: (patch: AssistantContextPatch | null) => void;
  setViewContext: (patch: AssistantContextPatch | null) => void;
}

export interface GlobalAssistantStateContextValue {
  open: boolean;
  hasOpened: boolean;
  workspaceExpanded: boolean;
  pendingPrompt: AssistantPendingPrompt | null;
  pendingFocusTarget: AssistantFocusTarget | null;
  pendingSocraticLaunch: AssistantPendingSocraticLaunch | null;
  pendingSubviewRequest: AssistantPendingSubviewRequest | null;
  runningCount: number;
  pendingActionCount: number;
  unreadCompletionCount: number;
  context: AssistantPageContext;
}

export interface GlobalAssistantContextValue
  extends GlobalAssistantStateContextValue,
    GlobalAssistantActionsContextValue {}

export function isAssistantNotifiableTerminalStatus(
  status: string,
): status is AssistantTerminalRunStatus {
  return (
    status === "completed" ||
    status === "awaiting_confirmation" ||
    status === "failed" ||
    status === "timed_out"
  );
}

export function buildRunTerminalNotificationKey(runId: string, status: string): string {
  return `${runId}:${status}`;
}

/**
 * 识别从运行态（或本地已追踪活跃态）跃迁至终态/待审批态且尚未提醒过的后台运行记录。
 */
export function detectNewlyTerminalRuns(
  runs: readonly AgentRunItem[],
  prevStatusMap: ReadonlyMap<string, AgentRunStatus>,
  trackedActiveRunIds: ReadonlySet<string>,
  notifiedKeys: ReadonlySet<string>,
): AgentRunItem[] {
  const newlyTerminal: AgentRunItem[] = [];
  for (const run of runs) {
    if (!run.id || !isAssistantNotifiableTerminalStatus(run.status)) continue;
    const dedupKey = buildRunTerminalNotificationKey(run.id, run.status);
    if (notifiedKeys.has(dedupKey)) continue;

    const prevStatus = prevStatusMap.get(run.id);
    const transitionedFromActive =
      (prevStatus !== undefined && isRunActiveStatus(prevStatus)) ||
      trackedActiveRunIds.has(run.id);

    if (transitionedFromActive) {
      newlyTerminal.push(run);
    }
  }
  return newlyTerminal;
}

const NOTIFIED_STORAGE_PREFIX = "trieduos:agent-notified-runs:";

function loadNotifiedKeysFromStorage(scopeKey: string): Set<string> {
  if (typeof window === "undefined") return new Set();
  try {
    const raw = window.sessionStorage.getItem(`${NOTIFIED_STORAGE_PREFIX}${scopeKey}`);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return new Set(parsed.filter((item): item is string => typeof item === "string").slice(-100));
    }
  } catch {
    // 容忍无痕模式或存储受限环境
  }
  return new Set();
}

function saveNotifiedKeysToStorage(scopeKey: string, keys: ReadonlySet<string>): void {
  if (typeof window === "undefined") return;
  try {
    const list = Array.from(keys).slice(-100);
    window.sessionStorage.setItem(`${NOTIFIED_STORAGE_PREFIX}${scopeKey}`, JSON.stringify(list));
  } catch {
    // 容忍存储配额或无痕模式限制
  }
}

function truncateToastSnippet(raw: string | null | undefined, maxLen = 36): string {
  const cleaned = (raw ?? "").replace(/\s+/g, " ").trim();
  if (!cleaned) return "后台 AI 助教任务";
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen)}…` : cleaned;
}

const DEFAULT_CONTEXT: AssistantPageContext = {
  role: "teacher",
  activeTab: "overview",
  sectionLabel: "教学书桌",
  locale: "zh-CN",
};

const NOOP_ACTIONS_VALUE: GlobalAssistantActionsContextValue = {
  setOpen: () => {},
  toggleOpen: () => {},
  setWorkspaceExpanded: () => {},
  openWithPrompt: () => {},
  consumePendingPrompt: () => {},
  openWithFocusTarget: () => {},
  consumePendingFocusTarget: () => {},
  openWithSocraticLaunch: () => {},
  consumePendingSocraticLaunch: () => {},
  openWithSubview: () => {},
  consumePendingSubviewRequest: () => {},
  clearUnreadCompletions: () => {},
  reportLocalRunState: () => {},
  setWorkbenchContext: () => {},
  setViewContext: () => {},
};

const NOOP_STATE_VALUE: GlobalAssistantStateContextValue = {
  open: false,
  hasOpened: false,
  workspaceExpanded: false,
  pendingPrompt: null,
  pendingFocusTarget: null,
  pendingSocraticLaunch: null,
  pendingSubviewRequest: null,
  runningCount: 0,
  pendingActionCount: 0,
  unreadCompletionCount: 0,
  context: DEFAULT_CONTEXT,
};

export const GlobalAssistantActionsContext =
  createContext<GlobalAssistantActionsContextValue>(NOOP_ACTIONS_VALUE);

export const GlobalAssistantStateContext =
  createContext<GlobalAssistantStateContextValue>(NOOP_STATE_VALUE);

export const GlobalAssistantExamLockContext = createContext<boolean>(false);

export const GlobalAssistantWorkspaceExpandedContext = createContext<boolean>(false);

function areFocusedEntitiesShallowEqual(
  a?: readonly AgentFocusedEntity[],
  b?: readonly AgentFocusedEntity[],
): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const left = a[i];
    const right = b[i];
    if (left.type !== right.type || left.id !== right.id || left.label !== right.label) {
      return false;
    }
  }
  return true;
}

function areStringListsShallowEqual(
  a?: readonly string[],
  b?: readonly string[],
): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/**
 * 浅比较两个页面上下文补丁是否语义等价，避免重复写入等价对象触发状态扇出。
 */
export function areAssistantContextPatchesShallowEqual(
  prev: AssistantContextPatch | null,
  next: AssistantContextPatch | null,
): boolean {
  if (prev === next) return true;
  if (!prev || !next) return false;
  const prevKeys = Object.keys(prev) as Array<keyof AssistantContextPatch>;
  const nextKeys = Object.keys(next) as Array<keyof AssistantContextPatch>;
  if (prevKeys.length !== nextKeys.length) return false;
  for (const key of prevKeys) {
    if (!Object.prototype.hasOwnProperty.call(next, key)) return false;
    if (key === "entities") {
      if (!areFocusedEntitiesShallowEqual(prev.entities, next.entities)) return false;
      continue;
    }
    if (key === "quickPrompts") {
      if (!areStringListsShallowEqual(prev.quickPrompts, next.quickPrompts)) return false;
      continue;
    }
    if (key === "prioritySlashIntents") {
      if (!areStringListsShallowEqual(prev.prioritySlashIntents, next.prioritySlashIntents)) return false;
      continue;
    }
    if (!Object.is(prev[key], next[key])) return false;
  }
  return true;
}

export function openGlobalAssistant(options?: OpenGlobalAssistantOptions): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent<OpenGlobalAssistantOptions>(OPEN_GLOBAL_ASSISTANT_EVENT, {
      detail: options ?? {},
    }),
  );
}

export interface GlobalAssistantProviderProps {
  role: WorkspaceRole;
  activeTab: string;
  sectionLabel: string;
  userId?: string | null;
  locale?: Locale;
  children: ReactNode;
}

export function GlobalAssistantProvider({
  role,
  activeTab,
  sectionLabel,
  userId = null,
  locale = "zh-CN",
  children,
}: GlobalAssistantProviderProps) {
  const isSandbox = useIsSandbox();
  const [open, setOpenState] = useState(false);
  const [hasOpened, setHasOpened] = useState(false);
  const [workspaceExpanded, setWorkspaceExpandedState] = useState(false);
  const [pendingPrompt, setPendingPrompt] = useState<AssistantPendingPrompt | null>(null);
  const [pendingFocusTarget, setPendingFocusTarget] = useState<AssistantFocusTarget | null>(null);
  const [pendingSocraticLaunch, setPendingSocraticLaunch] =
    useState<AssistantPendingSocraticLaunch | null>(null);
  const [pendingSubviewRequest, setPendingSubviewRequest] =
    useState<AssistantPendingSubviewRequest | null>(null);
  const [workbenchPatch, setWorkbenchPatch] = useState<AssistantContextPatch | null>(null);
  const [viewPatch, setViewPatch] = useState<AssistantContextPatch | null>(null);
  const [runningCount, setRunningCount] = useState(0);
  const [pendingActionCount, setPendingActionCount] = useState(0);
  const [unreadCompletionCount, setUnreadCompletionCount] = useState(0);
  const [trackedActiveCount, setTrackedActiveCount] = useState(0);

  const promptSeqRef = useRef(0);
  const focusSeqRef = useRef(0);
  const socraticLaunchSeqRef = useRef(0);
  const subviewSeqRef = useRef(0);
  const openRef = useRef(open);
  openRef.current = open;

  const knownRunStatusRef = useRef<Map<string, AgentRunStatus>>(new Map());
  const trackedActiveRunIdsRef = useRef<Set<string>>(new Set());
  const notifiedTerminalRunsRef = useRef<Set<string>>(new Set());
  const pollTimerRef = useRef<number | null>(null);
  const syncAbortRef = useRef<AbortController | null>(null);

  const setOpen = useCallback((next: boolean) => {
    setOpenState(next);
    if (next) {
      setHasOpened(true);
      setUnreadCompletionCount(0);
      setWorkspaceExpandedState(true);
    } else {
      setWorkspaceExpandedState(false);
    }
  }, []);

  const toggleOpen = useCallback(() => {
    setOpenState((prev) => {
      const next = !prev;
      if (next) {
        setHasOpened(true);
        setUnreadCompletionCount(0);
        setWorkspaceExpandedState(true);
      } else {
        setWorkspaceExpandedState(false);
      }
      return next;
    });
  }, []);

  const setWorkspaceExpanded = useCallback((next: boolean) => {
    setWorkspaceExpandedState(next);
  }, []);

  const openWithPrompt = useCallback(
    (prompt: string, options?: { autoSend?: boolean }) => {
      const trimmed = prompt.trim();
      setOpen(true);
      if (trimmed) {
        promptSeqRef.current += 1;
        setPendingPrompt({
          id: promptSeqRef.current,
          prompt: trimmed,
          autoSend: options?.autoSend ?? false,
        });
      }
    },
    [setOpen],
  );

  const consumePendingPrompt = useCallback((id: number) => {
    setPendingPrompt((prev) => (prev && prev.id === id ? null : prev));
  }, []);

  const openWithFocusTarget = useCallback(
    (target: Omit<AssistantFocusTarget, "id">) => {
      setOpen(true);
      if (target.sessionId || target.runId || target.actionId) {
        focusSeqRef.current += 1;
        setPendingFocusTarget({
          id: focusSeqRef.current,
          sessionId: target.sessionId,
          runId: target.runId,
          actionId: target.actionId,
        });
      }
    },
    [setOpen],
  );

  const consumePendingFocusTarget = useCallback((id: number) => {
    setPendingFocusTarget((prev) => (prev && prev.id === id ? null : prev));
  }, []);

  const openWithSocraticLaunch = useCallback(
    (launch: Omit<AssistantPendingSocraticLaunch, "id">) => {
      setOpen(true);
      socraticLaunchSeqRef.current += 1;
      setPendingSocraticLaunch({
        id: socraticLaunchSeqRef.current,
        mode: launch.mode,
        sessionId: launch.sessionId?.trim() ? launch.sessionId.trim() : undefined,
        tutorContext: launch.tutorContext,
        prompt: launch.prompt?.trim() ? launch.prompt.trim() : undefined,
        autoSend: launch.autoSend,
      });
    },
    [setOpen],
  );

  const consumePendingSocraticLaunch = useCallback((id: number) => {
    setPendingSocraticLaunch((prev) => (prev && prev.id === id ? null : prev));
  }, []);

  const openWithSubview = useCallback(
    (subview: AssistantSubview, options?: { prefillTemplateContent?: string }) => {
      if (subview === "instructions" || subview === "automation") {
        openAIAutomationHub({
          section: subview,
          prefillTemplateContent: options?.prefillTemplateContent,
        });
        return;
      }
      setOpen(true);
      subviewSeqRef.current += 1;
      setPendingSubviewRequest({
        id: subviewSeqRef.current,
        subview,
        prefillTemplateContent: options?.prefillTemplateContent,
      });
    },
    [setOpen],
  );

  const consumePendingSubviewRequest = useCallback((id: number) => {
    setPendingSubviewRequest((prev) => (prev && prev.id === id ? null : prev));
  }, []);

  const clearUnreadCompletions = useCallback(() => {
    setUnreadCompletionCount(0);
  }, []);

  const reportLocalRunState = useCallback((patch: LocalAssistantRunStatePatch) => {
    if (typeof patch.runningCount === "number") {
      setRunningCount(Math.max(0, patch.runningCount));
    }
    if (typeof patch.pendingActionCount === "number") {
      setPendingActionCount(Math.max(0, patch.pendingActionCount));
    }
    if (patch.activeRunId) {
      trackedActiveRunIdsRef.current.add(patch.activeRunId);
      knownRunStatusRef.current.set(patch.activeRunId, "running");
      setTrackedActiveCount(trackedActiveRunIdsRef.current.size);
    } else if (patch.activeRunId === null && patch.runningCount === 0) {
      trackedActiveRunIdsRef.current.clear();
      setTrackedActiveCount(0);
    }
  }, []);

  // 角色或账号切换时清理残留的工作台/子视图上下文补丁
  useEffect(() => {
    setWorkbenchPatch(null);
    setViewPatch(null);
  }, [role, userId]);

  // 切换页签时清理上一页签的细粒度子视图补丁，但保留工作台上下文与面板/会话连续性
  useEffect(() => {
    setViewPatch(null);
  }, [activeTab]);

  // 监听全局事件，允许 ⌘K 命令中心或任意业务模块唤起右侧全局助手并注入提示词或聚焦目标
  useEffect(() => {
    if (typeof window === "undefined") return;
    const handleOpenEvent = (event: Event) => {
      const detail = (event as CustomEvent<OpenGlobalAssistantOptions>).detail;
      if (detail?.subview) {
        openWithSubview(detail.subview, {
          prefillTemplateContent: detail.prefillTemplateContent,
        });
        return;
      }
      if (detail?.mode === "socratic" || detail?.tutorContext) {
        openWithSocraticLaunch({
          mode: detail.mode ?? "socratic",
          sessionId: detail.sessionId,
          tutorContext: detail.tutorContext,
          prompt: detail.prompt,
          autoSend: detail.autoSend ?? false,
        });
      } else if (detail?.sessionId || detail?.runId || detail?.actionId) {
        openWithFocusTarget({
          sessionId: detail.sessionId,
          runId: detail.runId,
          actionId: detail.actionId,
        });
      } else if (detail?.prompt && detail.prompt.trim()) {
        if (detail.mode === "general") {
          openWithSocraticLaunch({
            mode: "general",
            prompt: detail.prompt,
            autoSend: detail.autoSend ?? false,
          });
        } else {
          openWithPrompt(detail.prompt, { autoSend: detail.autoSend });
        }
      } else if (detail?.mode === "general") {
        openWithSocraticLaunch({
          mode: "general",
          autoSend: false,
        });
      } else {
        setOpen(true);
      }
    };
    window.addEventListener(OPEN_GLOBAL_ASSISTANT_EVENT, handleOpenEvent);
    return () => {
      window.removeEventListener(OPEN_GLOBAL_ASSISTANT_EVENT, handleOpenEvent);
    };
  }, [openWithFocusTarget, openWithPrompt, openWithSocraticLaunch, openWithSubview, setOpen]);

  const context = useMemo<AssistantPageContext>(() => {
    const merged: AssistantPageContext = {
      role,
      activeTab,
      sectionLabel,
      userId,
      locale,
      ...(workbenchPatch ?? {}),
      ...(viewPatch ?? {}),
    };
    // 确保切页后若工作台未显式覆盖，仍以最新页签标签为准
    if (!viewPatch?.sectionLabel && !workbenchPatch?.sectionLabel) {
      merged.sectionLabel = sectionLabel;
    }
    if (!viewPatch?.activeTab) {
      merged.activeTab = activeTab;
    }
    merged.isExamLocked = Boolean(workbenchPatch?.isExamLocked || viewPatch?.isExamLocked);
    return merged;
  }, [activeTab, locale, role, sectionLabel, userId, viewPatch, workbenchPatch]);

  const activeStudentId = context.studentId ?? null;
  const scopeKey = useMemo(
    () => buildAgentScopeKey(userId ?? "anon", role, activeStudentId),
    [activeStudentId, role, userId],
  );
  const scopeKeyRef = useRef(scopeKey);
  scopeKeyRef.current = scopeKey;

  const stopBackgroundPolling = useCallback(() => {
    if (pollTimerRef.current !== null && typeof window !== "undefined") {
      window.clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
    syncAbortRef.current?.abort();
    syncAbortRef.current = null;
  }, []);

  // 账号、角色或绑定子女切换时彻底销毁后台轮询定时器与未读提醒，严防跨作用域串扰
  useEffect(() => {
    stopBackgroundPolling();
    knownRunStatusRef.current.clear();
    trackedActiveRunIdsRef.current.clear();
    notifiedTerminalRunsRef.current = loadNotifiedKeysFromStorage(scopeKey);
    setTrackedActiveCount(0);
    setRunningCount(0);
    setPendingActionCount(0);
    setUnreadCompletionCount(0);
    setPendingFocusTarget(null);
    setPendingSocraticLaunch(null);
    setPendingSubviewRequest(null);
  }, [scopeKey, stopBackgroundPolling]);

  const syncBackgroundStatus = useCallback(async () => {
    if (isSandbox || !userId || openRef.current) return;
    if (typeof document !== "undefined" && document.hidden) return;

    const capturedScopeKey = scopeKeyRef.current;
    syncAbortRef.current?.abort();
    const controller = new AbortController();
    syncAbortRef.current = controller;

    try {
      const [runsRes, actionsRes] = await Promise.all([
        listAgentRunsApi(
          {
            limit: 20,
            ...(role === "parent" && activeStudentId ? { studentId: activeStudentId } : {}),
          },
          controller.signal,
        ),
        listAgentPendingActionsApi({ status: "pending", limit: 20 }, controller.signal),
      ]);

      if (controller.signal.aborted || scopeKeyRef.current !== capturedScopeKey) {
        return;
      }

      const runs = Array.isArray(runsRes.runs) ? runsRes.runs : [];
      const rawActions = Array.isArray(actionsRes.actions) ? actionsRes.actions : [];
      const scopedSessionIds = new Set(runs.map((r) => r.sessionId).filter(Boolean));
      const scopedActions =
        role === "parent"
          ? filterParentPendingActions(rawActions, activeStudentId, scopedSessionIds)
          : rawActions;

      const badges = computeAgentBadges(runs, scopedActions);
      const nextRunningCount =
        typeof runsRes.runningCount === "number"
          ? Math.max(runsRes.runningCount, badges.runningCount)
          : badges.runningCount;
      setRunningCount(nextRunningCount);
      setPendingActionCount(badges.pendingActionCount);

      const newlyTerminal = detectNewlyTerminalRuns(
        runs,
        knownRunStatusRef.current,
        trackedActiveRunIdsRef.current,
        notifiedTerminalRunsRef.current,
      );

      for (const run of runs) {
        if (!run.id) continue;
        knownRunStatusRef.current.set(run.id, run.status);
        if (!isRunActiveStatus(run.status)) {
          trackedActiveRunIdsRef.current.delete(run.id);
        }
      }
      setTrackedActiveCount(trackedActiveRunIdsRef.current.size);

      if (newlyTerminal.length > 0 && !openRef.current) {
        let addedUnread = 0;
        for (const run of newlyTerminal) {
          const dedupKey = buildRunTerminalNotificationKey(run.id, run.status);
          if (notifiedTerminalRunsRef.current.has(dedupKey)) continue;
          notifiedTerminalRunsRef.current.add(dedupKey);
          addedUnread += 1;

          const matchingAction = scopedActions.find(
            (act) => act.runId === run.id && act.status === "pending",
          );
          const snippet = truncateToastSnippet(run.sessionTitle || run.inputMessage);
          const handleJump = () => {
            setUnreadCompletionCount(0);
            openWithFocusTarget({
              sessionId: run.sessionId,
              runId: run.id,
              actionId: matchingAction?.id,
            });
          };

          if (run.status === "awaiting_confirmation") {
            toast.warning(`AI 助教待审批：${snippet}`, {
              description: matchingAction?.title || "有待确认的写操作，点击一键打开抽屉核对。",
              action: {
                label: "去审批",
                onClick: handleJump,
              },
            });
          } else if (run.status === "failed" || run.status === "timed_out") {
            toast.error(
              run.status === "timed_out"
                ? `AI 助教任务超时：${snippet}`
                : `AI 助教任务失败：${snippet}`,
              {
                description: run.errorMessage || "点击打开抽屉查看详情或重试。",
                action: {
                  label: "查看详情",
                  onClick: handleJump,
                },
              },
            );
          } else {
            toast.success(`AI 助教已完成：${snippet}`, {
              description: "点击一键打开抽屉查看完整回复与结构化卡片。",
              action: {
                label: "查看结果",
                onClick: handleJump,
              },
            });
          }
        }
        if (addedUnread > 0) {
          saveNotifiedKeysToStorage(capturedScopeKey, notifiedTerminalRunsRef.current);
          setUnreadCompletionCount((prev) => prev + addedUnread);
        }
      }
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") {
        return;
      }
      // 后台轻量同步容忍瞬时网络波动，避免弹出干扰主工作区的错误提示
    } finally {
      if (syncAbortRef.current === controller) {
        syncAbortRef.current = null;
      }
    }
  }, [activeStudentId, isSandbox, openWithFocusTarget, role, userId]);

  const hasBackgroundWork = runningCount > 0 || pendingActionCount > 0 || trackedActiveCount > 0;

  // 抽屉关闭且存在活跃后台任务或待审批动作时，按页面可见性执行低频轻量状态摘要同步
  useEffect(() => {
    if (typeof window === "undefined" || typeof document === "undefined") return;
    if (open || isSandbox || !userId || !hasBackgroundWork) {
      stopBackgroundPolling();
      return;
    }

    const startPolling = () => {
      if (document.hidden || pollTimerRef.current !== null) return;
      pollTimerRef.current = window.setInterval(() => {
        if (!document.hidden && !openRef.current) {
          void syncBackgroundStatus();
        }
      }, BACKGROUND_STATUS_POLL_INTERVAL_MS);
    };

    const handleVisibilityChange = () => {
      if (document.hidden) {
        stopBackgroundPolling();
      } else if (!openRef.current) {
        void syncBackgroundStatus();
        startPolling();
      }
    };

    if (!document.hidden) {
      void syncBackgroundStatus();
      startPolling();
    }

    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      stopBackgroundPolling();
    };
  }, [hasBackgroundWork, isSandbox, open, stopBackgroundPolling, syncBackgroundStatus, userId]);

  const setWorkbenchContext = useCallback((patch: AssistantContextPatch | null) => {
    setWorkbenchPatch((prev) => (areAssistantContextPatchesShallowEqual(prev, patch) ? prev : patch));
  }, []);

  const setViewContext = useCallback((patch: AssistantContextPatch | null) => {
    setViewPatch((prev) => (areAssistantContextPatchesShallowEqual(prev, patch) ? prev : patch));
  }, []);

  const actionsValue = useMemo<GlobalAssistantActionsContextValue>(
    () => ({
      setOpen,
      toggleOpen,
      setWorkspaceExpanded,
      openWithPrompt,
      consumePendingPrompt,
      openWithFocusTarget,
      consumePendingFocusTarget,
      openWithSocraticLaunch,
      consumePendingSocraticLaunch,
      openWithSubview,
      consumePendingSubviewRequest,
      clearUnreadCompletions,
      reportLocalRunState,
      setWorkbenchContext,
      setViewContext,
    }),
    [
      clearUnreadCompletions,
      consumePendingFocusTarget,
      consumePendingPrompt,
      consumePendingSocraticLaunch,
      consumePendingSubviewRequest,
      openWithFocusTarget,
      openWithPrompt,
      openWithSocraticLaunch,
      openWithSubview,
      reportLocalRunState,
      setOpen,
      setViewContext,
      setWorkbenchContext,
      setWorkspaceExpanded,
      toggleOpen,
    ],
  );

  const stateValue = useMemo<GlobalAssistantStateContextValue>(
    () => ({
      open,
      hasOpened,
      workspaceExpanded,
      pendingPrompt,
      pendingFocusTarget,
      pendingSocraticLaunch,
      pendingSubviewRequest,
      runningCount,
      pendingActionCount,
      unreadCompletionCount,
      context,
    }),
    [
      context,
      hasOpened,
      open,
      pendingActionCount,
      pendingFocusTarget,
      pendingPrompt,
      pendingSocraticLaunch,
      pendingSubviewRequest,
      runningCount,
      unreadCompletionCount,
      workspaceExpanded,
    ],
  );

  const isExamLocked = Boolean(context.isExamLocked);
  const isWorkspaceExpandedModal = open && workspaceExpanded;

  return (
    <GlobalAssistantActionsContext value={actionsValue}>
      <GlobalAssistantStateContext value={stateValue}>
        <GlobalAssistantExamLockContext value={isExamLocked}>
          <GlobalAssistantWorkspaceExpandedContext value={isWorkspaceExpandedModal}>
            {children}
          </GlobalAssistantWorkspaceExpandedContext>
        </GlobalAssistantExamLockContext>
      </GlobalAssistantStateContext>
    </GlobalAssistantActionsContext>
  );
}

export function useGlobalAssistantActions(): GlobalAssistantActionsContextValue {
  return useContext(GlobalAssistantActionsContext);
}

export function useGlobalAssistantState(): GlobalAssistantStateContextValue {
  return useContext(GlobalAssistantStateContext);
}

export function useGlobalAssistantExamLocked(): boolean {
  return useContext(GlobalAssistantExamLockContext);
}

export function useGlobalAssistantWorkspaceExpanded(): boolean {
  return useContext(GlobalAssistantWorkspaceExpandedContext);
}

export function useGlobalAssistant(): GlobalAssistantContextValue {
  const state = useGlobalAssistantState();
  const actions = useGlobalAssistantActions();
  return useMemo(
    () => ({
      ...state,
      ...actions,
    }),
    [actions, state],
  );
}

/**
 * 在工作台或业务子视图中同步当前页面业务上下文到全局个人助手。
 * - scope="workbench"：工作台级持久上下文（如当前选中班级、子女、通用卡片调度回调）
 * - scope="view"：子视图级细粒度上下文（如当前打开的作业、考试锁状态、特定提示词），卸载时自动清理
 *
 * 仅订阅引用稳定的动作注册 Context，不因助手开关或后台轮询计数变化触发业务组件重渲染。
 */
export function useRegisterAssistantContext(
  patch: AssistantContextPatch | null,
  scope: "workbench" | "view" = "view",
): void {
  const { setWorkbenchContext, setViewContext } = useGlobalAssistantActions();
  const setter = scope === "workbench" ? setWorkbenchContext : setViewContext;

  useEffect(() => {
    setter(patch);
  }, [patch, setter]);

  useEffect(() => {
    return () => {
      setter(null);
    };
  }, [setter]);
}
