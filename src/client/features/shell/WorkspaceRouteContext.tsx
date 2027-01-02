import {
  createContext,
  lazy,
  Suspense,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { ArrowLeft, ChevronRight } from "lucide-react";
import type { AuthUser, WorkspaceRole } from "@shared/types";
import { Button } from "@/components/ui/button";
import { Paper } from "@/components/ui/paper";
import { useLazyOverlayMount, useRetainedOverlayData } from "@/hooks/use-lazy-overlay-mount";
import {
  buildStandaloneHashSubView,
  buildWorkspaceHashUrl,
  isSubViewAllowedForRole,
  normalizeTabForRole,
  parseStandaloneHashSubView,
  parseWorkspaceUrl,
} from "@/lib/url-routing";

let dirtyLeaveDialogPreloadStarted = false;

function loadWorkspaceDirtyLeaveDialog() {
  return import("./WorkspaceDirtyLeaveDialog").then((m) => ({
    default: m.WorkspaceDirtyLeaveDialog,
  }));
}

function prefetchWorkspaceDirtyLeaveDialog() {
  if (dirtyLeaveDialogPreloadStarted) return;
  dirtyLeaveDialogPreloadStarted = true;
  void import("./WorkspaceDirtyLeaveDialog").catch(() => {
    dirtyLeaveDialogPreloadStarted = false;
  });
}

const WorkspaceDirtyLeaveDialog = lazy(loadWorkspaceDirtyLeaveDialog);

export interface WorkspaceSubViewState {
  subview: string;
  entityId?: string;
  subtab?: string;
  parentSubview?: string;
}

export interface WorkspaceBreadcrumbItem {
  label: string;
  onClick?: () => void;
}

interface RegisteredSubViewEntry {
  instanceId: string;
  subview: string;
  title: string;
  entityId?: string;
  subtab?: string;
  isDirty: boolean;
  dirtyConfirmTitle?: string;
  dirtyConfirmDescription?: string;
  onRequestClose: () => void;
}

export interface WorkspaceRouteActionsValue {
  setSubViewHostEl: (el: HTMLElement | null) => void;
  /** 同步或推入二级视图状态到 URL Hash */
  syncSubViewUrl: (
    next: WorkspaceSubViewState | null,
    options?: { replace?: boolean },
  ) => void;
  /** 尝试关闭所有激活的二级视图（若存在未保存草稿会弹出确认窗），成功后执行 onCleared */
  requestLeaveAllSubViews: (onCleared: () => void) => void;
  /** 尝试关闭指定实例的二级视图（带未保存草稿确认） */
  requestCloseSubView: (instanceId: string) => void;
  /** 内部使用：注册/更新/注销 WorkspacePageView 实例 */
  registerSubView: (entry: RegisteredSubViewEntry) => void;
  unregisterSubView: (instanceId: string) => void;
}

export interface WorkspaceRouteContextValue extends WorkspaceRouteActionsValue {
  /** 当前工作区模式：app-shell 为业务主工作台，standalone 为 /ops/observability 等独立运维页 */
  mode: "app-shell" | "standalone";
  role: WorkspaceRole;
  userRole?: AuthUser["role"];
  activeTab: string;
  activeTabLabel: string;
  /** URL 当前解析到的二级子视图状态（供各视图在刷新或浏览器前进/后退时恢复状态） */
  urlSubView: WorkspaceSubViewState | null;
  /** 当前已挂载的二级工作区栈（栈顶为当前展示视图） */
  mountedStack: ReadonlyArray<{
    instanceId: string;
    subview: string;
    title: string;
    entityId?: string;
    subtab?: string;
  }>;
  /** 是否存在激活的二级主工作区视图 */
  hasActiveSubView: boolean;
  /** 主内容区 Portal 宿主 DOM 节点 */
  subViewHostEl: HTMLElement | null;
}

interface WorkspaceRoutePageStateValue {
  activeTabLabel: string;
  mountedStack: WorkspaceRouteContextValue["mountedStack"];
  subViewHostEl: HTMLElement | null;
}

interface WorkspaceRouteRefsValue {
  urlSubViewRef: { current: WorkspaceSubViewState | null };
}

const WorkspaceRouteContext = createContext<WorkspaceRouteContextValue | null>(null);
const WorkspaceRouteActionsContext = createContext<WorkspaceRouteActionsValue | null>(null);
const WorkspaceUrlSubViewContext = createContext<WorkspaceSubViewState | null>(null);
const WorkspaceHasActiveSubViewContext = createContext<boolean>(false);
const WorkspaceRoutePageStateContext = createContext<WorkspaceRoutePageStateValue | null>(null);
const WorkspaceRouteRefsContext = createContext<WorkspaceRouteRefsValue | null>(null);

export function useWorkspaceRoute(): WorkspaceRouteContextValue {
  const ctx = useContext(WorkspaceRouteContext);
  if (!ctx) {
    throw new Error("useWorkspaceRoute must be used within WorkspaceRouteProvider");
  }
  return ctx;
}

export function useWorkspaceRouteOptional(): WorkspaceRouteContextValue | null {
  return useContext(WorkspaceRouteContext);
}

/** 订阅稳定的路由操作集合（引用恒定，不随栈状态更新触发重渲染） */
export function useWorkspaceRouteActionsOptional(): WorkspaceRouteActionsValue | null {
  return useContext(WorkspaceRouteActionsContext);
}

/** 仅订阅 URL 恢复用二级子视图状态，隔离栈元信息变更引起的扇出重渲染 */
export function useWorkspaceUrlSubView(): WorkspaceSubViewState | null {
  return useContext(WorkspaceUrlSubViewContext);
}

/** 仅订阅是否存在激活的二级工作区（布尔值，栈内更新不触发壳层重渲染） */
export function useWorkspaceHasActiveSubView(): boolean {
  return useContext(WorkspaceHasActiveSubViewContext);
}

export interface WorkspaceRouteProviderProps {
  mode?: "app-shell" | "standalone";
  role: WorkspaceRole;
  userRole?: AuthUser["role"];
  activeTab: string;
  activeTabLabel?: string;
  /** 浏览器前进/后退切换主标签页时的回调 */
  onUrlTabChange?: (nextTab: string, parsed: ReturnType<typeof parseWorkspaceUrl>) => void;
  /** 检测到未授权或失效深链子视图时的提示回调 */
  onInvalidSubView?: (subview: string) => void;
  children: ReactNode;
}

function readInitialUrlSubView(
  mode: "app-shell" | "standalone",
  role: WorkspaceRole,
  userRole?: AuthUser["role"],
): { subView: WorkspaceSubViewState | null; invalidSubview?: string } {
  if (typeof window === "undefined") return { subView: null };
  if (mode === "standalone") {
    const parsed = parseStandaloneHashSubView(window.location.hash);
    if (!parsed?.subview) return { subView: null };
    return {
      subView: {
        subview: parsed.subview,
        entityId: parsed.entityId,
        subtab: parsed.subtab,
      },
    };
  }
  const parsed = parseWorkspaceUrl(
    window.location.pathname,
    window.location.search,
    window.location.hash,
  );
  if (!parsed.subview) return { subView: null };
  if (!isSubViewAllowedForRole(role, parsed.subview, userRole)) {
    return { subView: null, invalidSubview: parsed.subview };
  }
  return {
    subView: {
      subview: parsed.subview,
      entityId: parsed.entityId,
      subtab: parsed.subtab,
      parentSubview: parsed.parentSubview,
    },
  };
}

function subViewEquals(
  a: WorkspaceSubViewState | null,
  b: WorkspaceSubViewState | null,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.subview === b.subview &&
    (a.entityId ?? "") === (b.entityId ?? "") &&
    (a.subtab ?? "") === (b.subtab ?? "") &&
    (a.parentSubview ?? "") === (b.parentSubview ?? "")
  );
}

function getCurrentFullUrl(): string {
  if (typeof window === "undefined") return "";
  return `${window.location.pathname}${window.location.search}${window.location.hash}`;
}

export function WorkspaceRouteProvider({
  mode = "app-shell",
  role,
  userRole,
  activeTab,
  activeTabLabel = "工作台",
  onUrlTabChange,
  onInvalidSubView,
  children,
}: WorkspaceRouteProviderProps) {
  const [subViewHostEl, setSubViewHostEl] = useState<HTMLElement | null>(null);
  const [entries, setEntries] = useState<RegisteredSubViewEntry[]>([]);
  const entriesRef = useRef<RegisteredSubViewEntry[]>([]);
  entriesRef.current = entries;

  const [urlSubView, setUrlSubView] = useState<WorkspaceSubViewState | null>(() => {
    const initial = readInitialUrlSubView(mode, role, userRole);
    return initial.subView;
  });
  const urlSubViewRef = useRef<WorkspaceSubViewState | null>(urlSubView);
  const routeConfigRef = useRef({ activeTab, mode, role });
  routeConfigRef.current = { activeTab, mode, role };

  const [pendingLeaveConfirm, setPendingLeaveConfirm] = useState<{
    title: string;
    description: string;
    onConfirm: () => void;
  } | null>(null);
  const retainedLeaveConfirm = useRetainedOverlayData(pendingLeaveConfirm);
  const leaveConfirmMounted = useLazyOverlayMount(Boolean(pendingLeaveConfirm));

  const invalidNotifiedRef = useRef<string | null>(null);
  const lastRoleRef = useRef<WorkspaceRole>(role);
  const lastUserRoleRef = useRef<AuthUser["role"] | undefined>(userRole);
  const lastCommittedUrlRef = useRef<string>(getCurrentFullUrl());
  const isRestoringUrlRef = useRef(false);

  // 初始化时若发现未授权或失效的 subview，优雅回退并提示
  useEffect(() => {
    if (typeof window === "undefined") return;
    const check = readInitialUrlSubView(mode, role, userRole);
    if (check.invalidSubview && invalidNotifiedRef.current !== check.invalidSubview) {
      invalidNotifiedRef.current = check.invalidSubview;
      if (mode === "app-shell") {
        const cleanUrl = buildWorkspaceHashUrl(
          { role, tab: activeTab },
          window.location.pathname,
          window.location.search,
        );
        window.history.replaceState(null, "", cleanUrl);
        lastCommittedUrlRef.current = cleanUrl;
      }
      onInvalidSubView?.(check.invalidSubview);
    }
  }, [activeTab, mode, onInvalidSubView, role, userRole]);

  // 角色或身份切换时清理当前 subview 栈并同步干净的 URL
  useEffect(() => {
    if (lastRoleRef.current === role && lastUserRoleRef.current === userRole) return;
    lastRoleRef.current = role;
    lastUserRoleRef.current = userRole;
    urlSubViewRef.current = null;
    setUrlSubView(null);
    setEntries([]);
    setPendingLeaveConfirm(null);
    lastCommittedUrlRef.current = getCurrentFullUrl();
  }, [role, userRole]);

  const syncSubViewUrl = useCallback(
    (next: WorkspaceSubViewState | null, options?: { replace?: boolean }) => {
      urlSubViewRef.current = next;
      setUrlSubView((prev) => {
        if (next === null) {
          return prev === null ? prev : null;
        }
        // UI 主动打开或更新同一子视图的 subtab/title/isDirty 时，不触发仅用于 URL 恢复的 urlSubView 订阅者重渲染
        if (prev === null) {
          return prev;
        }
        if (
          prev.subview === next.subview &&
          (prev.entityId ?? "") === (next.entityId ?? "")
        ) {
          return prev;
        }
        return subViewEquals(prev, next) ? prev : next;
      });
      if (typeof window === "undefined") return;

      const { activeTab: currentTab, mode: currentMode, role: currentRole } =
        routeConfigRef.current;

      let nextUrl: string;
      if (currentMode === "standalone") {
        nextUrl = buildStandaloneHashSubView(
          next ? { subview: next.subview, entityId: next.entityId, subtab: next.subtab } : null,
          window.location.pathname,
          window.location.search,
        );
      } else {
        nextUrl = buildWorkspaceHashUrl(
          {
            role: currentRole,
            tab: currentTab,
            subview: next?.subview,
            entityId: next?.entityId,
            subtab: next?.subtab,
            parentSubview: next?.parentSubview,
          },
          window.location.pathname,
          window.location.search,
        );
      }

      const currentFull = getCurrentFullUrl();
      if (currentFull === nextUrl) {
        lastCommittedUrlRef.current = nextUrl;
        return;
      }

      try {
        if (options?.replace) {
          window.history.replaceState(null, "", nextUrl);
        } else {
          window.history.pushState(null, "", nextUrl);
        }
        lastCommittedUrlRef.current = nextUrl;
      } catch {
        // 忽略受限环境（如 about:blank）下的 history API 异常
      }
    },
    [],
  );

  // 监听浏览器前进/后退（popstate / hashchange）
  useEffect(() => {
    if (typeof window === "undefined") return;

    const restoreUrlSafely = (restoreUrl: string, currentUrl: string) => {
      if (!restoreUrl || restoreUrl === currentUrl) return;
      isRestoringUrlRef.current = true;
      try {
        window.history.pushState(null, "", restoreUrl);
      } catch {
        // ignore
      } finally {
        isRestoringUrlRef.current = false;
      }
    };

    const replaceUrlSafely = (nextUrl: string) => {
      if (!nextUrl || nextUrl === getCurrentFullUrl()) return;
      isRestoringUrlRef.current = true;
      try {
        window.history.replaceState(null, "", nextUrl);
      } catch {
        // ignore
      } finally {
        isRestoringUrlRef.current = false;
      }
    };

    const handleLocationChange = () => {
      if (isRestoringUrlRef.current) return;
      const targetUrl = getCurrentFullUrl();

      if (mode === "standalone") {
        const parsed = parseStandaloneHashSubView(window.location.hash);
        const nextSubView: WorkspaceSubViewState | null = parsed?.subview
          ? { subview: parsed.subview, entityId: parsed.entityId, subtab: parsed.subtab }
          : null;
        const allowedSet = new Set<string>();
        if (nextSubView?.subview) allowedSet.add(nextSubView.subview);

        const applyStandaloneNavigation = (shouldApplyTargetUrl: boolean) => {
          if (shouldApplyTargetUrl) {
            replaceUrlSafely(targetUrl);
          }
          urlSubViewRef.current = nextSubView;
          setUrlSubView((prev) => (subViewEquals(prev, nextSubView) ? prev : nextSubView));

          // 通知已挂载但不再匹配新 URL 的栈顶二级视图关闭
          const latestEntries = entriesRef.current;
          if (latestEntries.length > 0) {
            for (let i = latestEntries.length - 1; i >= 0; i -= 1) {
              const item = latestEntries[i];
              if (!allowedSet.has(item.subview)) {
                item.onRequestClose();
              }
            }
          }
          lastCommittedUrlRef.current = getCurrentFullUrl();
        };

        const currentEntries = entriesRef.current;
        const dirtyEntry = [...currentEntries]
          .reverse()
          .find((item) => !allowedSet.has(item.subview) && item.isDirty);

        if (dirtyEntry) {
          restoreUrlSafely(lastCommittedUrlRef.current, targetUrl);
          prefetchWorkspaceDirtyLeaveDialog();
          let confirmed = false;
          setPendingLeaveConfirm({
            title: dirtyEntry.dirtyConfirmTitle ?? "有未保存的更改，确认离开当前工作区？",
            description:
              dirtyEntry.dirtyConfirmDescription ??
              "当前表单或编辑内容尚未保存，离开后未保存的修改可能会丢失。",
            onConfirm: () => {
              if (confirmed) return;
              confirmed = true;
              setPendingLeaveConfirm(null);
              applyStandaloneNavigation(true);
            },
          });
          return;
        }

        applyStandaloneNavigation(false);
        return;
      }

      const parsed = parseWorkspaceUrl(
        window.location.pathname,
        window.location.search,
        window.location.hash,
      );

      const hasRoleMismatch = Boolean(parsed.roleHint && parsed.roleHint !== role);
      const hasInvalidRole = Boolean(parsed.invalidRoleSegment);
      const hasPathEntityId = Boolean(parsed.pathEntityId);
      const normalizedParsedTab = normalizeTabForRole(role, parsed.tab, { userRole });
      const hasNonCanonicalTab = Boolean(
        parsed.tab &&
          parsed.tab.trim().toLowerCase() !== normalizedParsedTab.toLowerCase(),
      );
      const hasTabChange = Boolean(parsed.tab && parsed.tab !== activeTab);

      let nextSubView: WorkspaceSubViewState | null = null;
      let invalidSubViewToNotify: string | null = null;
      if (parsed.subview && !hasRoleMismatch && !hasInvalidRole) {
        if (isSubViewAllowedForRole(role, parsed.subview, userRole)) {
          nextSubView = {
            subview: parsed.subview,
            entityId: parsed.entityId,
            subtab: parsed.subtab,
            parentSubview: parsed.parentSubview,
          };
        } else {
          invalidSubViewToNotify = parsed.subview;
        }
      }

      const keepSubViews = new Set<string>();
      if (nextSubView?.subview) keepSubViews.add(nextSubView.subview);
      if (nextSubView?.parentSubview) keepSubViews.add(nextSubView.parentSubview);

      const applyAppShellNavigation = (shouldApplyTargetUrl: boolean) => {
        if (shouldApplyTargetUrl) {
          replaceUrlSafely(targetUrl);
        }

        if (
          hasRoleMismatch ||
          hasInvalidRole ||
          hasPathEntityId ||
          hasNonCanonicalTab ||
          hasTabChange
        ) {
          onUrlTabChange?.(parsed.tab ?? "overview", parsed);
        }

        if (invalidSubViewToNotify) {
          const cleanUrl = buildWorkspaceHashUrl(
            { role, tab: activeTab },
            window.location.pathname,
            window.location.search,
          );
          replaceUrlSafely(cleanUrl);
          onInvalidSubView?.(invalidSubViewToNotify);
        }

        urlSubViewRef.current = nextSubView;
        setUrlSubView((prev) => (subViewEquals(prev, nextSubView) ? prev : nextSubView));

        // 若浏览器后退导致当前栈顶二级视图已不在新 URL 中，通知其关闭
        const latestEntries = entriesRef.current;
        if (latestEntries.length > 0) {
          for (let i = latestEntries.length - 1; i >= 0; i -= 1) {
            const item = latestEntries[i];
            if (!keepSubViews.has(item.subview)) {
              item.onRequestClose();
            }
          }
        }

        lastCommittedUrlRef.current = getCurrentFullUrl();
      };

      const currentEntries = entriesRef.current;
      const dirtyEntry = [...currentEntries]
        .reverse()
        .find((item) => !keepSubViews.has(item.subview) && item.isDirty);

      if (dirtyEntry) {
        restoreUrlSafely(lastCommittedUrlRef.current, targetUrl);
        prefetchWorkspaceDirtyLeaveDialog();
        let confirmed = false;
        setPendingLeaveConfirm({
          title: dirtyEntry.dirtyConfirmTitle ?? "有未保存的更改，确认离开当前工作区？",
          description:
            dirtyEntry.dirtyConfirmDescription ??
            "当前表单或编辑内容尚未保存，离开后未保存的修改可能会丢失。",
          onConfirm: () => {
            if (confirmed) return;
            confirmed = true;
            setPendingLeaveConfirm(null);
            applyAppShellNavigation(true);
          },
        });
        return;
      }

      applyAppShellNavigation(false);
    };

    window.addEventListener("popstate", handleLocationChange);
    window.addEventListener("hashchange", handleLocationChange);
    return () => {
      window.removeEventListener("popstate", handleLocationChange);
      window.removeEventListener("hashchange", handleLocationChange);
    };
  }, [activeTab, mode, onInvalidSubView, onUrlTabChange, role, userRole]);

  const registerSubView = useCallback((entry: RegisteredSubViewEntry) => {
    setEntries((prev) => {
      const idx = prev.findIndex((item) => item.instanceId === entry.instanceId);
      if (idx >= 0) {
        const existing = prev[idx];
        if (
          existing.subview === entry.subview &&
          existing.title === entry.title &&
          existing.entityId === entry.entityId &&
          existing.subtab === entry.subtab &&
          existing.isDirty === entry.isDirty &&
          existing.dirtyConfirmTitle === entry.dirtyConfirmTitle &&
          existing.dirtyConfirmDescription === entry.dirtyConfirmDescription &&
          existing.onRequestClose === entry.onRequestClose
        ) {
          return prev;
        }
        const next = prev.slice();
        next[idx] = entry;
        return next;
      }
      return [...prev, entry];
    });
  }, []);

  const unregisterSubView = useCallback((instanceId: string) => {
    setEntries((prev) => {
      const filtered = prev.filter((item) => item.instanceId !== instanceId);
      return filtered.length === prev.length ? prev : filtered;
    });
  }, []);

  const hasDirtySubView = entries.some((item) => item.isDirty);
  useEffect(() => {
    if (hasDirtySubView) {
      prefetchWorkspaceDirtyLeaveDialog();
    }
  }, [hasDirtySubView]);

  const requestCloseSubView = useCallback((instanceId: string) => {
    const target = entriesRef.current.find((item) => item.instanceId === instanceId);
    if (!target) return;
    if (target.isDirty) {
      prefetchWorkspaceDirtyLeaveDialog();
      let confirmed = false;
      setPendingLeaveConfirm({
        title: target.dirtyConfirmTitle ?? "有未保存的更改，确认离开当前工作区？",
        description:
          target.dirtyConfirmDescription ??
          "当前表单或编辑内容尚未保存，离开后未保存的修改可能会丢失。",
        onConfirm: () => {
          if (confirmed) return;
          confirmed = true;
          setPendingLeaveConfirm(null);
          target.onRequestClose();
        },
      });
      return;
    }
    target.onRequestClose();
  }, []);

  const requestLeaveAllSubViews = useCallback((onCleared: () => void) => {
    const current = entriesRef.current;
    if (current.length === 0) {
      onCleared();
      return;
    }
    const dirtyEntry = [...current].reverse().find((item) => item.isDirty);
    const closeAllAndProceed = () => {
      const snapshot = [...entriesRef.current].reverse();
      for (const item of snapshot) {
        item.onRequestClose();
      }
      onCleared();
    };
    if (dirtyEntry) {
      prefetchWorkspaceDirtyLeaveDialog();
      let confirmed = false;
      setPendingLeaveConfirm({
        title: dirtyEntry.dirtyConfirmTitle ?? "有未保存的更改，确认切换页面？",
        description:
          dirtyEntry.dirtyConfirmDescription ??
          "当前工作区存在尚未提交的内容，切换后将收起当前二级视图。",
        onConfirm: () => {
          if (confirmed) return;
          confirmed = true;
          setPendingLeaveConfirm(null);
          closeAllAndProceed();
        },
      });
      return;
    }
    closeAllAndProceed();
  }, []);

  const mountedStack = useMemo(
    () =>
      entries.map((item) => ({
        instanceId: item.instanceId,
        subview: item.subview,
        title: item.title,
        entityId: item.entityId,
        subtab: item.subtab,
      })),
    [entries],
  );

  const hasActiveSubView = entries.length > 0;

  const actionsValue = useMemo<WorkspaceRouteActionsValue>(
    () => ({
      setSubViewHostEl,
      syncSubViewUrl,
      requestLeaveAllSubViews,
      requestCloseSubView,
      registerSubView,
      unregisterSubView,
    }),
    [
      registerSubView,
      requestCloseSubView,
      requestLeaveAllSubViews,
      syncSubViewUrl,
      unregisterSubView,
    ],
  );

  const refsValue = useMemo<WorkspaceRouteRefsValue>(
    () => ({
      urlSubViewRef,
    }),
    [],
  );

  const pageStateValue = useMemo<WorkspaceRoutePageStateValue>(
    () => ({
      activeTabLabel,
      mountedStack,
      subViewHostEl,
    }),
    [activeTabLabel, mountedStack, subViewHostEl],
  );

  const value = useMemo<WorkspaceRouteContextValue>(
    () => ({
      mode,
      role,
      userRole,
      activeTab,
      activeTabLabel,
      urlSubView,
      mountedStack,
      hasActiveSubView,
      subViewHostEl,
      setSubViewHostEl,
      syncSubViewUrl,
      requestLeaveAllSubViews,
      requestCloseSubView,
      registerSubView,
      unregisterSubView,
    }),
    [
      activeTab,
      activeTabLabel,
      hasActiveSubView,
      mode,
      mountedStack,
      registerSubView,
      requestCloseSubView,
      requestLeaveAllSubViews,
      role,
      subViewHostEl,
      syncSubViewUrl,
      unregisterSubView,
      urlSubView,
      userRole,
    ],
  );

  return (
    <WorkspaceRouteActionsContext.Provider value={actionsValue}>
      <WorkspaceRouteRefsContext.Provider value={refsValue}>
        <WorkspaceUrlSubViewContext.Provider value={urlSubView}>
          <WorkspaceHasActiveSubViewContext.Provider value={hasActiveSubView}>
            <WorkspaceRoutePageStateContext.Provider value={pageStateValue}>
              <WorkspaceRouteContext.Provider value={value}>
                {children}
                {/* 统一未保存草稿离开确认单层 AlertDialog（按需懒加载，仅在触发确认时挂载） */}
                {leaveConfirmMounted && retainedLeaveConfirm ? (
                  <Suspense fallback={null}>
                    <WorkspaceDirtyLeaveDialog
                      open={Boolean(pendingLeaveConfirm)}
                      title={retainedLeaveConfirm.title}
                      description={retainedLeaveConfirm.description}
                      onCancel={() => setPendingLeaveConfirm(null)}
                      onConfirm={retainedLeaveConfirm.onConfirm}
                    />
                  </Suspense>
                ) : null}
              </WorkspaceRouteContext.Provider>
            </WorkspaceRoutePageStateContext.Provider>
          </WorkspaceHasActiveSubViewContext.Provider>
        </WorkspaceUrlSubViewContext.Provider>
      </WorkspaceRouteRefsContext.Provider>
    </WorkspaceRouteActionsContext.Provider>
  );
}

export interface WorkspacePageViewProps {
  /** 是否打开该二级工作区 */
  open: boolean;
  /** 关闭回调（点击面包屑返回、浏览器后退或确认离开未保存草稿时触发） */
  onClose: () => void;
  /** URL 子视图标识（如 assignment-editor / student-360 / obs-feedback） */
  subviewId: string;
  /** 页面标题 */
  title: ReactNode;
  /** 纯文本标题（用于面包屑显示） */
  breadcrumbLabel: string;
  /** 页面副标题说明 */
  description?: ReactNode;
  /** 标题左侧图标 */
  icon?: ReactNode;
  /** 顶部右侧自定义操作区（如印章、状态徽章、新建按钮等） */
  headerActions?: ReactNode;
  /** 可选关联实体 ID（同步至 URL entityId 参数） */
  entityId?: string;
  /** 可选内部子标签（同步至 URL subtab 参数） */
  subtab?: string;
  /** 返回按钮文案（默认“返回”） */
  backLabel?: string;
  /** 是否存在未保存更改（开启离开确认守卫） */
  isDirty?: boolean;
  dirtyConfirmTitle?: string;
  dirtyConfirmDescription?: string;
  /** 传递给外层容器的 data-testid（兼容别名） */
  testId?: string;
  /** 标准 data-testid 属性 */
  "data-testid"?: string;
  /** 可选 data-role 属性 */
  dataRole?: string;
  /** 额外容器样式 */
  className?: string;
  /** 主内容区子节点 */
  children: ReactNode;
}

let workspacePageInstanceCounter = 0;

/**
 * 主工作区二级视图统一容器（`data-layout-mode="workspace-page"`）：
 * - 在 `AppShell` 或 `PlatformObservabilityPage` 内自动 Portal 挂载至主内容区（`max-w-7xl`），
 *   保留右侧全局 AI 助手独立停靠能力，同时隐藏并保持下层列表/表单 React 状态；
 * - 支持多级栈式二级视图（如「作业编辑 -> 量规资源库」、「学生 360° 画像 -> 学期报告单」），
 *   自动生成多级面包屑导航；
 * - 双向同步 URL Hash 参数，支持浏览器后退与页面刷新恢复；
 * - 在独立单元测试（无 WorkspaceRouteProvider）下降级为原位渲染，保持测试兼容。
 */
export function WorkspacePageView({
  open,
  onClose,
  subviewId,
  title,
  breadcrumbLabel,
  description,
  icon,
  headerActions,
  entityId,
  subtab,
  backLabel = "返回",
  isDirty = false,
  dirtyConfirmTitle,
  dirtyConfirmDescription,
  testId,
  "data-testid": dataTestId,
  dataRole,
  className = "",
  children,
}: WorkspacePageViewProps) {
  const resolvedTestId = dataTestId ?? testId;
  const routeActions = useWorkspaceRouteActionsOptional();
  const routeState = useContext(WorkspaceRoutePageStateContext);
  const routeRefs = useContext(WorkspaceRouteRefsContext);
  const hasProvider = Boolean(routeActions && routeState);
  const registerSubView = routeActions?.registerSubView;
  const unregisterSubView = routeActions?.unregisterSubView;
  const syncSubViewUrl = routeActions?.syncSubViewUrl;
  const instanceIdRef = useRef<string | null>(null);
  if (!instanceIdRef.current) {
    workspacePageInstanceCounter += 1;
    instanceIdRef.current = `ws-page-${subviewId}-${workspacePageInstanceCounter}`;
  }
  const instanceId = instanceIdRef.current;

  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const stableRequestClose = useCallback(() => {
    onCloseRef.current();
  }, []);

  const [localDirtyConfirmOpen, setLocalDirtyConfirmOpen] = useState(false);
  const localDirtyConfirmMounted = useLazyOverlayMount(!hasProvider && localDirtyConfirmOpen);
  const localDirtyConfirmHandledRef = useRef(false);

  useEffect(() => {
    if (!hasProvider && open && isDirty) {
      prefetchWorkspaceDirtyLeaveDialog();
    }
  }, [hasProvider, isDirty, open]);

  const handleConfirmLocalDirtyLeave = useCallback(() => {
    if (localDirtyConfirmHandledRef.current) return;
    localDirtyConfirmHandledRef.current = true;
    setLocalDirtyConfirmOpen(false);
    onCloseRef.current();
  }, []);

  // 注册 / 注销栈条目（仅依赖稳定操作引用与必要视图属性，切断 entries 变更循环）
  useEffect(() => {
    if (!registerSubView || !unregisterSubView) return;
    if (!open) {
      unregisterSubView(instanceId);
      return;
    }
    registerSubView({
      instanceId,
      subview: subviewId,
      title: breadcrumbLabel,
      entityId,
      subtab,
      isDirty,
      dirtyConfirmTitle,
      dirtyConfirmDescription,
      onRequestClose: stableRequestClose,
    });
  }, [
    breadcrumbLabel,
    dirtyConfirmDescription,
    dirtyConfirmTitle,
    entityId,
    instanceId,
    isDirty,
    open,
    registerSubView,
    stableRequestClose,
    subtab,
    subviewId,
    unregisterSubView,
  ]);

  // 组件卸载时注销（仅依赖稳定的 unregisterSubView 与 instanceId）
  useEffect(() => {
    if (!unregisterSubView) return;
    return () => {
      unregisterSubView(instanceId);
    };
  }, [instanceId, unregisterSubView]);

  // 判断当前实例是否位于栈顶
  const mountedStack = routeState?.mountedStack;
  const stackIndex = mountedStack
    ? mountedStack.findIndex((item) => item.instanceId === instanceId)
    : -1;
  const isTopmost =
    !mountedStack ||
    stackIndex === -1 ||
    stackIndex === mountedStack.length - 1;

  // 栈顶视图与 URL Hash 同步
  const prevOpenRef = useRef(false);
  useEffect(() => {
    if (!syncSubViewUrl || !mountedStack) return;
    const currentUrlSubView = routeRefs?.urlSubViewRef.current ?? null;
    if (open && isTopmost) {
      const parentEntry =
        stackIndex > 0 ? mountedStack[stackIndex - 1] : undefined;
      const shouldReplace =
        prevOpenRef.current ||
        (currentUrlSubView?.subview === subviewId &&
          (currentUrlSubView?.entityId ?? "") === (entityId ?? ""));
      syncSubViewUrl(
        {
          subview: subviewId,
          entityId,
          subtab,
          parentSubview: parentEntry?.subview,
        },
        { replace: shouldReplace },
      );
      prevOpenRef.current = true;
    } else if (!open && prevOpenRef.current) {
      prevOpenRef.current = false;
      // 若关闭后栈中已无其他二级视图且 URL 仍指向当前子视图，则回写主标签 URL
      const remaining = mountedStack.filter((item) => item.instanceId !== instanceId);
      if (remaining.length === 0 && currentUrlSubView?.subview === subviewId) {
        syncSubViewUrl(null, { replace: false });
      } else if (remaining.length > 0 && currentUrlSubView?.subview === subviewId) {
        const nextTop = remaining[remaining.length - 1];
        const nextParent = remaining.length > 1 ? remaining[remaining.length - 2] : undefined;
        syncSubViewUrl(
          {
            subview: nextTop.subview,
            entityId: nextTop.entityId,
            subtab: nextTop.subtab,
            parentSubview: nextParent?.subview,
          },
          { replace: false },
        );
      }
    }
  }, [
    entityId,
    instanceId,
    isTopmost,
    mountedStack,
    open,
    routeRefs,
    stackIndex,
    subtab,
    subviewId,
    syncSubViewUrl,
  ]);

  if (!open) return null;

  const handleBackClick = () => {
    if (routeActions) {
      routeActions.requestCloseSubView(instanceId);
      return;
    }
    if (isDirty) {
      prefetchWorkspaceDirtyLeaveDialog();
      localDirtyConfirmHandledRef.current = false;
      setLocalDirtyConfirmOpen(true);
      return;
    }
    onClose();
  };

  // 构建多级面包屑
  const breadcrumbs: WorkspaceBreadcrumbItem[] = [];
  if (routeActions && routeState) {
    breadcrumbs.push({
      label: routeState.activeTabLabel,
      onClick: () => {
        routeActions.requestLeaveAllSubViews(() => {
          routeActions.syncSubViewUrl(null, { replace: false });
        });
      },
    });
    if (stackIndex > 0) {
      for (let i = 0; i < stackIndex; i += 1) {
        const ancestor = routeState.mountedStack[i];
        breadcrumbs.push({
          label: ancestor.title,
          onClick: handleBackClick,
        });
      }
    }
  }
  breadcrumbs.push({ label: breadcrumbLabel });

  const content = (
    <section
      data-testid={resolvedTestId}
      data-layout-mode="workspace-page"
      data-subview-id={subviewId}
      data-role={dataRole}
      aria-label={breadcrumbLabel}
      className={`${isTopmost ? "flex" : "hidden"} w-full min-w-0 flex-col gap-4 ${className}`}
    >
      {/* 顶部统一面包屑返回栏 + 标题区 */}
      <Paper
        stock="paper"
        rules="none"
        seed={`workspace-page-header-${subviewId}`}
        className="flex flex-col gap-3 px-4 py-3.5 sm:px-5 sm:py-4 print:hidden"
        data-testid="workspace-page-header"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-testid="workspace-page-back-btn"
              onClick={handleBackClick}
              className="shrink-0 gap-1.5"
            >
              <ArrowLeft className="size-3.5" />
              <span>{backLabel}</span>
            </Button>
            <nav
              aria-label="工作区面包屑导航"
              data-testid="workspace-page-breadcrumb"
              className="flex min-w-0 flex-wrap items-center gap-1 text-xs text-ink-muted"
            >
              {breadcrumbs.map((crumb, idx) => {
                const isLast = idx === breadcrumbs.length - 1;
                return (
                  <span key={`${crumb.label}-${idx}`} className="inline-flex min-w-0 items-center gap-1">
                    {idx > 0 ? <ChevronRight className="size-3 shrink-0 opacity-60" aria-hidden="true" /> : null}
                    {isLast || !crumb.onClick ? (
                      <span
                        className={isLast ? "truncate font-medium text-ink" : "truncate"}
                        aria-current={isLast ? "page" : undefined}
                      >
                        {crumb.label}
                      </span>
                    ) : (
                      <button
                        type="button"
                        onClick={crumb.onClick}
                        className="truncate transition-colors hover:text-ink hover:underline"
                      >
                        {crumb.label}
                      </button>
                    )}
                  </span>
                );
              })}
            </nav>
          </div>
          {headerActions ? (
            <div className="flex shrink-0 flex-wrap items-center gap-2">{headerActions}</div>
          ) : null}
        </div>

        <div className="flex min-w-0 flex-col gap-1">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            {icon ? <span className="shrink-0">{icon}</span> : null}
            <h2 className="min-w-0 truncate font-hand text-xl font-bold text-ink">{title}</h2>
          </div>
          {description ? (
            <div className="text-xs leading-relaxed text-ink-muted">{description}</div>
          ) : null}
        </div>
      </Paper>

      {/* 二级工作区主体内容 */}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-4">{children}</div>

      {/* 独立渲染模式（无 Provider）下的未保存草稿离开确认（按需懒加载） */}
      {!hasProvider && localDirtyConfirmMounted ? (
        <Suspense fallback={null}>
          <WorkspaceDirtyLeaveDialog
            open={localDirtyConfirmOpen}
            title={dirtyConfirmTitle ?? "有未保存的更改，确认离开当前工作区？"}
            description={
              dirtyConfirmDescription ??
              "当前表单或编辑内容尚未保存，离开后未保存的修改可能会丢失。"
            }
            onCancel={() => {
              setLocalDirtyConfirmOpen(false);
            }}
            onConfirm={handleConfirmLocalDirtyLeave}
          />
        </Suspense>
      ) : null}
    </section>
  );

  if (routeState?.subViewHostEl) {
    return createPortal(content, routeState.subViewHostEl);
  }

  return content;
}
