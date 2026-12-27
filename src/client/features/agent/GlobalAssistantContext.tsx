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
  Locale,
  WorkspaceRole,
} from "@shared/types";

export const OPEN_GLOBAL_ASSISTANT_EVENT = "trieduos:open-global-assistant";

export const AGENT_WORKSPACE_ACTION_EVENT = "trieduos:agent-workspace-action";

export interface AgentWorkspaceActionEventDetail {
  kind: string;
  role: WorkspaceRole;
  cardId?: string;
  actionId: string;
  label: string;
  payload: Record<string, unknown>;
}

export interface OpenGlobalAssistantOptions {
  prompt?: string;
  autoSend?: boolean;
}

export interface AssistantPendingPrompt {
  id: number;
  prompt: string;
  autoSend: boolean;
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
  isExamLocked?: boolean;
  onCardAction?: (card: AgentResultCard, action: AgentResultCardAction) => boolean | void;
  onActionUpdated?: (action: AgentPendingActionItem) => void;
}

export type AssistantContextPatch = Partial<Omit<AssistantPageContext, "role">>;

export interface GlobalAssistantContextValue {
  open: boolean;
  hasOpened: boolean;
  setOpen: (next: boolean) => void;
  toggleOpen: () => void;
  openWithPrompt: (prompt: string, options?: { autoSend?: boolean }) => void;
  pendingPrompt: AssistantPendingPrompt | null;
  consumePendingPrompt: (id: number) => void;
  context: AssistantPageContext;
  setWorkbenchContext: (patch: AssistantContextPatch | null) => void;
  setViewContext: (patch: AssistantContextPatch | null) => void;
}

const DEFAULT_CONTEXT: AssistantPageContext = {
  role: "teacher",
  activeTab: "overview",
  sectionLabel: "教学书桌",
  locale: "zh-CN",
};

const NOOP_CONTEXT_VALUE: GlobalAssistantContextValue = {
  open: false,
  hasOpened: false,
  setOpen: () => {},
  toggleOpen: () => {},
  openWithPrompt: () => {},
  pendingPrompt: null,
  consumePendingPrompt: () => {},
  context: DEFAULT_CONTEXT,
  setWorkbenchContext: () => {},
  setViewContext: () => {},
};

const GlobalAssistantContext = createContext<GlobalAssistantContextValue>(NOOP_CONTEXT_VALUE);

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
  const [open, setOpenState] = useState(false);
  const [hasOpened, setHasOpened] = useState(false);
  const [pendingPrompt, setPendingPrompt] = useState<AssistantPendingPrompt | null>(null);
  const [workbenchPatch, setWorkbenchPatch] = useState<AssistantContextPatch | null>(null);
  const [viewPatch, setViewPatch] = useState<AssistantContextPatch | null>(null);
  const promptSeqRef = useRef(0);

  const setOpen = useCallback((next: boolean) => {
    setOpenState(next);
    if (next) {
      setHasOpened(true);
    }
  }, []);

  const toggleOpen = useCallback(() => {
    setOpenState((prev) => {
      const next = !prev;
      if (next) {
        setHasOpened(true);
      }
      return next;
    });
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

  // 角色或账号切换时清理残留的工作台/子视图上下文补丁
  useEffect(() => {
    setWorkbenchPatch(null);
    setViewPatch(null);
  }, [role, userId]);

  // 切换页签时清理上一页签的细粒度子视图补丁，但保留工作台上下文与面板/会话连续性
  useEffect(() => {
    setViewPatch(null);
  }, [activeTab]);

  // 监听全局事件，允许 ⌘K 命令中心或任意业务模块唤起右侧全局助手并注入提示词
  useEffect(() => {
    if (typeof window === "undefined") return;
    const handleOpenEvent = (event: Event) => {
      const detail = (event as CustomEvent<OpenGlobalAssistantOptions>).detail;
      if (detail?.prompt && detail.prompt.trim()) {
        openWithPrompt(detail.prompt, { autoSend: detail.autoSend });
      } else {
        setOpen(true);
      }
    };
    window.addEventListener(OPEN_GLOBAL_ASSISTANT_EVENT, handleOpenEvent);
    return () => {
      window.removeEventListener(OPEN_GLOBAL_ASSISTANT_EVENT, handleOpenEvent);
    };
  }, [openWithPrompt, setOpen]);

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
    return merged;
  }, [activeTab, locale, role, sectionLabel, userId, viewPatch, workbenchPatch]);

  const value = useMemo<GlobalAssistantContextValue>(
    () => ({
      open,
      hasOpened,
      setOpen,
      toggleOpen,
      openWithPrompt,
      pendingPrompt,
      consumePendingPrompt,
      context,
      setWorkbenchContext: setWorkbenchPatch,
      setViewContext: setViewPatch,
    }),
    [
      consumePendingPrompt,
      context,
      hasOpened,
      open,
      openWithPrompt,
      pendingPrompt,
      setOpen,
      toggleOpen,
    ],
  );

  return (
    <GlobalAssistantContext.Provider value={value}>
      {children}
    </GlobalAssistantContext.Provider>
  );
}

export function useGlobalAssistant(): GlobalAssistantContextValue {
  return useContext(GlobalAssistantContext);
}

/**
 * 在工作台或业务子视图中同步当前页面业务上下文到全局个人助手。
 * - scope="workbench"：工作台级持久上下文（如当前选中班级、子女、通用卡片调度回调）
 * - scope="view"：子视图级细粒度上下文（如当前打开的作业、考试锁状态、特定提示词），卸载时自动清理
 */
export function useRegisterAssistantContext(
  patch: AssistantContextPatch | null,
  scope: "workbench" | "view" = "view",
): void {
  const { setWorkbenchContext, setViewContext } = useGlobalAssistant();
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
