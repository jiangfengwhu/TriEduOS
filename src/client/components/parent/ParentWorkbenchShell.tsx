import {
  BarChart3,
  BookOpen,
  Calendar,
  Check,
  ChevronDown,
  Globe,
  GraduationCap,
  HeartHandshake,
  HelpCircle,
  KeyRound,
  LayoutGrid,
  Library,
  Lock,
  LogOut,
  MessageSquareHeart,
  Moon,
  Plus,
  School,
  Search,
  Settings2,
  SlidersHorizontal,
  Sparkles,
  Sun,
  UserPlus,
} from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type {
  AIProvidersResponse,
  AuthUser,
  ClientAISettings,
  NotificationItem,
  SavedAccountItem,
  WorkspaceDashboardResponse,
  WorkspaceRole,
} from "../../../shared/types";
import {
  useOptionalGlobalAgentActions,
  useOptionalGlobalAgentShell,
} from "../../agent/GlobalAgentProvider";
import { useI18n } from "../../i18n/context";
import { isBrowserConfigured } from "../../lib/ai-settings";
import { resolveEffectiveFeatureRole, useFeatureFlags } from "../../lib/featureFlags";
import { safeScrollIntoView } from "../../lib/motion";
import type { GlobalSearchItem } from "../../lib/search-api";
import { isEditableShortcutTarget } from "../../lib/shortcut-utils";
import { useTheme, type AppearanceTheme } from "../../theme/context";
import { AccountSwitcherSection } from "../AccountSwitcherSection";
import type { NavItem } from "../AppShell";
import { NotificationCenterPopover } from "../NotificationCenterPopover";
import { SandboxReadOnlyBanner } from "../SandboxReadOnlyBanner";
import { WorkspaceBreadcrumbs } from "../WorkspaceBreadcrumbs";
import { WorkspaceModulesDrawer } from "../WorkspaceModulesDrawer";

const LazyCommandCenterDialog = lazy(() =>
  import("../CommandCenterDialog").then((m) => ({ default: m.CommandCenterDialog })),
);
const LazyShortcutHelpModal = lazy(() =>
  import("../ShortcutHelpModal").then((m) => ({ default: m.ShortcutHelpModal })),
);

export interface ParentWorkbenchShellProps {
  authUser: AuthUser;
  role: WorkspaceRole;
  onSwitchDemoRole: (role: WorkspaceRole) => void;
  onUpgradeFromSandbox?: () => void;
  onSignOut: () => void;
  onSignOutAll?: () => void;
  savedAccounts?: SavedAccountItem[];
  switchingUserId?: string | null;
  onSwitchAccount?: (account: SavedAccountItem) => void;
  onAddAccount?: () => void;
  onRemoveAccount?: (account: SavedAccountItem) => void;
  activeTab: string;
  onChangeTab: (tab: string) => void;
  dashboard: WorkspaceDashboardResponse | null;
  providersData: AIProvidersResponse | null;
  aiSettings: ClientAISettings;
  onOpenAIModal: () => void;
  onOpenChangePassword?: () => void;
  unreadMessageCount?: number;
  unreadAttendanceCount?: number;
  unreadNotificationCount?: number;
  onUnreadNotificationCountChange?: (count: number) => void;
  onNavigateNotification?: (
    targetView: string | null,
    childStudentId?: string | null,
    item?: NotificationItem,
  ) => void;
  selectedChildId?: string;
  onSelectChild?: (studentId: string | undefined) => void;
  unreadByChild?: Record<string, number>;
  onRequestBindChild?: () => void;
  onRequestManageChildren?: () => void;
  activeEntityLabel?: string | null;
  onClearEntityFocus?: () => void;
  onSelectSearchResult?: (item: GlobalSearchItem) => void;
  children: ReactNode;
}

export function ParentWorkbenchShell({
  authUser,
  role,
  onSwitchDemoRole,
  onUpgradeFromSandbox,
  onSignOut,
  onSignOutAll,
  savedAccounts = [],
  switchingUserId = null,
  onSwitchAccount,
  onAddAccount,
  onRemoveAccount,
  activeTab,
  onChangeTab,
  dashboard,
  providersData,
  aiSettings,
  onOpenAIModal,
  onOpenChangePassword,
  unreadMessageCount = 0,
  unreadAttendanceCount = 0,
  unreadNotificationCount = 0,
  onUnreadNotificationCountChange,
  onNavigateNotification,
  selectedChildId,
  onSelectChild,
  unreadByChild,
  onRequestBindChild,
  onRequestManageChildren,
  activeEntityLabel,
  onClearEntityFocus,
  onSelectSearchResult,
  children,
}: ParentWorkbenchShellProps) {
  const { locale, setLocale, t, pick } = useI18n();
  const { theme, setTheme, density, setDensity } = useTheme();
  const effectiveFeatureRole = resolveEffectiveFeatureRole(role, authUser.role);
  const featureFlags = useFeatureFlags(effectiveFeatureRole, authUser.id);
  const showDevShortcutsRef = useRef(featureFlags.showDevShortcuts);
  showDevShortcutsRef.current = featureFlags.showDevShortcuts;
  const agentActions = useOptionalGlobalAgentActions();
  const agentShell = useOptionalGlobalAgentShell();
  const isExamAILocked = Boolean(agentShell?.examLockState?.locked);
  const examAILockedRef = useRef(isExamAILocked);
  examAILockedRef.current = isExamAILocked;

  const [childMenuOpen, setChildMenuOpen] = useState(false);
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const [modulesDrawerOpen, setModulesDrawerOpen] = useState(false);
  const [commandCenterOpen, setCommandCenterOpen] = useState(false);
  const commandCenterOpenRef = useRef(commandCenterOpen);
  commandCenterOpenRef.current = commandCenterOpen;
  const [shortcutHelpOpen, setShortcutHelpOpen] = useState(false);
  const shortcutHelpOpenRef = useRef(shortcutHelpOpen);
  shortcutHelpOpenRef.current = shortcutHelpOpen;

  const childMenuWrapperRef = useRef<HTMLDivElement | null>(null);
  const childTriggerRef = useRef<HTMLButtonElement | null>(null);
  const accountMenuWrapperRef = useRef<HTMLDivElement | null>(null);
  const accountTriggerRef = useRef<HTMLButtonElement | null>(null);
  const accountMenuRef = useRef<HTMLDivElement | null>(null);

  const selectedProvider = aiSettings.activeProvider;
  const activeProviderObj = providersData?.providers.find((p) => p.id === selectedProvider);
  const providerIsReady =
    Boolean(activeProviderObj?.configured) || isBrowserConfigured(selectedProvider, aiSettings);

  const linkedChildren = useMemo(
    () => dashboard?.linkedChildren ?? [],
    [dashboard?.linkedChildren],
  );
  const activeChildId =
    selectedChildId || dashboard?.childSummary?.studentId || linkedChildren[0]?.studentId;
  const activeChild = useMemo(
    () => linkedChildren.find((c) => c.studentId === activeChildId) ?? linkedChildren[0] ?? null,
    [linkedChildren, activeChildId],
  );

  const activeChildName = activeChild
    ? pick(activeChild.displayName, activeChild.displayNameEn)
    : dashboard?.childSummary
      ? pick(dashboard.childSummary.displayName, dashboard.childSummary.displayNameEn)
      : null;
  const activeChildClass = activeChild
    ? pick(activeChild.className, activeChild.classNameEn)
    : dashboard?.childSummary
      ? pick(dashboard.childSummary.className, dashboard.childSummary.classNameEn)
      : null;

  const otherChildrenUnread = useMemo(
    () =>
      linkedChildren.reduce((sum, child) => {
        if (child.studentId === activeChildId) return sum;
        return sum + (unreadByChild?.[child.studentId] ?? 0);
      }, 0),
    [linkedChildren, activeChildId, unreadByChild],
  );

  // Reset menus when switching account or role
  useEffect(() => {
    setChildMenuOpen(false);
    setAccountMenuOpen(false);
    setModulesDrawerOpen(false);
    setCommandCenterOpen(false);
    setShortcutHelpOpen(false);
  }, [authUser.id, role]);

  // Close child switcher popover on Escape or outside click
  useEffect(() => {
    if (!childMenuOpen) return;

    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setChildMenuOpen(false);
        childTriggerRef.current?.focus();
      }
    }

    function handleOutsideClick(e: MouseEvent) {
      if (
        childMenuWrapperRef.current &&
        !childMenuWrapperRef.current.contains(e.target as Node)
      ) {
        setChildMenuOpen(false);
      }
    }

    document.addEventListener("keydown", handleKeyDown);
    document.addEventListener("mousedown", handleOutsideClick);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      document.removeEventListener("mousedown", handleOutsideClick);
    };
  }, [childMenuOpen]);

  // Keyboard navigation & outside-click close for account menu
  useEffect(() => {
    if (!accountMenuOpen) return;

    const focusTimer = window.setTimeout(() => {
      const firstItem = accountMenuRef.current?.querySelector<HTMLElement>(
        "button:not([disabled]), [role='menuitem']:not([disabled]), [role='menuitemradio']:not([disabled])",
      );
      firstItem?.focus();
    }, 0);

    function handleAccountMenuKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setAccountMenuOpen(false);
        accountTriggerRef.current?.focus();
        return;
      }
      if (!accountMenuRef.current) return;
      const items = Array.from(
        accountMenuRef.current.querySelectorAll<HTMLElement>(
          "button:not([disabled]), [role='menuitem']:not([disabled]), [role='menuitemradio']:not([disabled])",
        ),
      );
      if (items.length === 0) return;
      const currentIdx = items.indexOf(document.activeElement as HTMLElement);
      if (e.key === "ArrowDown") {
        e.preventDefault();
        items[(currentIdx + 1) % items.length]?.focus();
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        items[(currentIdx - 1 + items.length) % items.length]?.focus();
      } else if (e.key === "Home") {
        e.preventDefault();
        items[0]?.focus();
      } else if (e.key === "End") {
        e.preventDefault();
        items[items.length - 1]?.focus();
      }
    }

    function handleOutsideClick(e: MouseEvent) {
      if (
        accountMenuWrapperRef.current &&
        !accountMenuWrapperRef.current.contains(e.target as Node)
      ) {
        setAccountMenuOpen(false);
      }
    }

    document.addEventListener("keydown", handleAccountMenuKeyDown);
    document.addEventListener("mousedown", handleOutsideClick);
    return () => {
      window.clearTimeout(focusTimer);
      document.removeEventListener("keydown", handleAccountMenuKeyDown);
      document.removeEventListener("mousedown", handleOutsideClick);
    };
  }, [accountMenuOpen]);

  // Global Cmd/Ctrl+K (Command Center), Cmd/Ctrl+J (Global AI Agent), ? (Shortcuts), & Escape
  useEffect(() => {
    function handleGlobalShortcut(e: KeyboardEvent) {
      const keyLower = e.key.toLowerCase();
      if ((e.metaKey || e.ctrlKey) && keyLower === "k") {
        if (!showDevShortcutsRef.current) return;
        e.preventDefault();
        setChildMenuOpen(false);
        setAccountMenuOpen(false);
        setShortcutHelpOpen(false);
        setCommandCenterOpen((open) => !open);
        return;
      }

      if ((e.metaKey || e.ctrlKey) && keyLower === "j") {
        e.preventDefault();
        if (examAILockedRef.current) {
          return;
        }
        setChildMenuOpen(false);
        setAccountMenuOpen(false);
        setCommandCenterOpen(false);
        setShortcutHelpOpen(false);
        const inlineTarget = document.querySelector<HTMLElement>(
          "[data-inline-ai-focus-target='true']",
        );
        if (inlineTarget) {
          safeScrollIntoView(inlineTarget, { behavior: "smooth", block: "nearest" });
          const askToggle = inlineTarget.querySelector<HTMLButtonElement>(
            "[data-testid$='-ask-toggle']",
          );
          const inlineInput = inlineTarget.querySelector<HTMLInputElement>(
            "input:not([disabled])",
          );
          if (inlineInput) {
            inlineInput.focus();
          } else {
            askToggle?.click();
          }
        }
        return;
      }

      if (
        e.key === "?" &&
        !e.metaKey &&
        !e.ctrlKey &&
        !e.altKey &&
        !isEditableShortcutTarget(e.target)
      ) {
        if (!showDevShortcutsRef.current) return;
        e.preventDefault();
        setChildMenuOpen(false);
        setAccountMenuOpen(false);
        setCommandCenterOpen(false);
        setShortcutHelpOpen((open) => !open);
        return;
      }
    }

    document.addEventListener("keydown", handleGlobalShortcut);
    return () => {
      document.removeEventListener("keydown", handleGlobalShortcut);
    };
  }, []);

  function handleNotificationNavigate(
    targetView: string | null,
    childStudentId?: string | null,
    item?: NotificationItem,
  ) {
    if (
      agentActions &&
      item &&
      (item.category === "agent" || targetView === "ai_assistant")
    ) {
      if (childStudentId) {
        onNavigateNotification?.(null, childStudentId, item);
      }
      void agentActions.openFromNotification(item);
      return;
    }
    onNavigateNotification?.(targetView, childStudentId, item);
  }

  const handleUnreadNotificationCountChange = useCallback(
    (count: number) => {
      onUnreadNotificationCountChange?.(count);
    },
    [onUnreadNotificationCountChange],
  );

  // Desktop 5-item editorial navigation (matches t.nav.parent.* labels)
  const desktopNavItems: NavItem[] = [
    { id: "overview", label: t.nav.parent.overview, icon: <BookOpen className="h-4 w-4 shrink-0" /> },
    {
      id: "weekly-reports",
      label: t.nav.parent.weeklyReports,
      icon: <Sparkles className="h-4 w-4 shrink-0" />,
    },
    {
      id: "attendance",
      label: t.nav.parent.attendanceNotices,
      icon: <Calendar className="h-4 w-4 shrink-0" />,
      badgeCount: unreadAttendanceCount > 0 ? unreadAttendanceCount : undefined,
    },
    {
      id: "communication",
      label: t.nav.parent.communication,
      icon: <MessageSquareHeart className="h-4 w-4 shrink-0" />,
      badgeCount: unreadMessageCount > 0 ? unreadMessageCount : undefined,
    },
    ...(featureFlags.enableParentTextbooksNav
      ? [
          {
            id: "textbooks",
            label: t.nav.parent.textbooks,
            icon: <Library className="h-4 w-4 shrink-0" />,
          },
        ]
      : []),
  ];

  // Mobile 4-item fixed bottom thumb navigation
  const mobileBottomNavItems: Array<{
    id: string;
    label: string;
    icon: ReactNode;
    badgeCount?: number;
  }> = [
    {
      id: "overview",
      label: locale === "en" ? "Home" : "伴学",
      icon: <BookOpen className="h-5 w-5 shrink-0" />,
    },
    {
      id: "weekly-reports",
      label: locale === "en" ? "Reports" : "周报",
      icon: <BarChart3 className="h-5 w-5 shrink-0" />,
    },
    {
      id: "attendance",
      label: locale === "en" ? "Schedule" : "课表",
      icon: <Calendar className="h-5 w-5 shrink-0" />,
      badgeCount: unreadAttendanceCount > 0 ? unreadAttendanceCount : undefined,
    },
    {
      id: "communication",
      label: locale === "en" ? "Messages" : "家校",
      icon: <MessageSquareHeart className="h-5 w-5 shrink-0" />,
      badgeCount: unreadMessageCount > 0 ? unreadMessageCount : undefined,
    },
  ];

  const displayName = dashboard
    ? pick(dashboard.currentUser.displayName, dashboard.currentUser.displayNameEn)
    : pick(authUser.displayName, authUser.displayNameEn) || t.roles.parent;
  const avatarInitial = (displayName || t.roles.parent).trim().charAt(0).toUpperCase() || "P";

  const themeOptions: Array<{ id: AppearanceTheme; title: string; icon: typeof Sun }> = [
    { id: "light", title: t.theme.light, icon: Sun },
    { id: "dark", title: t.theme.dark, icon: Moon },
  ];

  return (
    <div
      data-role="parent"
      data-testid="parent-workbench-shell"
      className="min-h-screen overflow-x-clip bg-[var(--surface-canvas)] text-[var(--ink-primary)]"
    >
      {/* Skip to Main Content Link */}
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-[70] focus:rounded-xl focus:bg-[var(--role-primary)] focus:px-4 focus:py-2 focus:text-xs focus:font-semibold focus:text-[var(--role-primary-ink)] focus:shadow-lg"
      >
        {t.common.skipToMain}
      </a>

      {/* Sticky Looseleaf Editorial Companion Header */}
      <header
        data-testid="parent-workbench-header"
        className="sticky top-0 z-30 border-b border-[var(--ll-border)] bg-[var(--ll-paper-pad)]/95 shadow-[var(--ll-shadow-card)] backdrop-blur-md"
      >
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-2 px-3.5 py-2.5 sm:px-6 lg:gap-4 lg:px-8 lg:py-3">
          {/* Left: Desktop Brand Mark + Compact Multi-Child Switcher Capsule */}
          <div className="flex min-w-0 flex-1 items-center gap-2 lg:gap-3">
            {/* Brand Mark (Desktop >= lg) */}
            <div className="hidden shrink-0 items-center gap-2 lg:flex">
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[var(--role-primary)] text-[var(--role-primary-ink)] shadow-2xs">
                <HeartHandshake className="h-4 w-4" />
              </div>
              <span
                data-testid="topbar-brand-name"
                className="shrink-0 whitespace-nowrap text-sm font-bold tracking-tight text-[var(--ink-primary)]"
              >
                {t.brand.name}
              </span>
            </div>

            <div className="hidden h-4 w-px bg-[var(--surface-border)] lg:block" />

            {/* Multi-Child Quick-Switch Capsule */}
            <div
              ref={childMenuWrapperRef}
              className="relative flex min-w-0 max-w-full flex-1 items-center gap-1.5 sm:flex-initial"
            >
              {activeChildName ? (
                <button
                  ref={childTriggerRef}
                  type="button"
                  data-testid="parent-child-switcher-trigger"
                  aria-expanded={childMenuOpen}
                  aria-haspopup="menu"
                  onClick={() => {
                    setAccountMenuOpen(false);
                    setChildMenuOpen((open) => !open);
                  }}
                  className={`inline-flex min-w-0 items-center gap-1.5 rounded-full border border-[var(--role-border)] bg-[var(--role-soft)] py-1.5 pr-2.5 pl-3 text-xs font-semibold text-[var(--role-soft-ink)] transition hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] sm:max-w-[260px] ${
                    onRequestBindChild ? "max-w-[calc(100%-2.25rem)]" : "max-w-full"
                  }`}
                >
                  <span className="truncate">
                    {activeChildName}
                    {activeChildClass ? ` · ${activeChildClass}` : ""}
                  </span>
                  {otherChildrenUnread > 0 && (
                    <span
                      data-testid="parent-other-children-unread"
                      className="inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full bg-[var(--badge-unread-bg)] px-1 text-xs font-bold leading-none text-[var(--badge-unread-ink)] tabular-nums"
                    >
                      {otherChildrenUnread > 99 ? "99+" : otherChildrenUnread}
                    </span>
                  )}
                  <ChevronDown
                    className={`h-3.5 w-3.5 shrink-0 opacity-80 transition-transform ${
                      childMenuOpen ? "rotate-180" : ""
                    }`}
                  />
                </button>
              ) : (
                <button
                  type="button"
                  data-testid="parent-header-bind-empty-btn"
                  onClick={() => onRequestBindChild?.()}
                  className="inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-full border border-[var(--role-border)] bg-[var(--role-soft)] px-3 py-1.5 text-xs font-semibold text-[var(--role-soft-ink)] transition hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                >
                  <UserPlus className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">{t.parent.bindAnotherChildBtn}</span>
                </button>
              )}

              {/* Compact "+" button to bind another child */}
              {activeChildName && onRequestBindChild && (
                <button
                  type="button"
                  data-testid="parent-header-add-child-btn"
                  onClick={() => {
                    setChildMenuOpen(false);
                    onRequestBindChild();
                  }}
                  title={t.parent.bindAnotherChildBtn}
                  aria-label={t.parent.bindAnotherChildBtn}
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-[var(--surface-border)] bg-[var(--surface-card)] text-[var(--ink-secondary)] transition hover:border-[var(--role-border)] hover:text-[var(--role-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                >
                  <Plus className="h-3.5 w-3.5" />
                </button>
              )}

              {/* Child Switcher Popover Menu */}
              {childMenuOpen && (
                <div
                  data-testid="parent-child-switcher-menu"
                  role="menu"
                  aria-label={t.parent.linkedChildrenTitle}
                  className="k12-popover-enter absolute top-full left-0 z-50 mt-2 w-64 rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-elevated)] p-1.5 text-xs text-[var(--ink-primary)] shadow-lg"
                >
                  <p className="px-2.5 py-1.5 text-xs font-medium text-[var(--ink-muted)]">
                    {t.parent.linkedChildrenTitle}
                  </p>
                  <div className="space-y-0.5">
                    {linkedChildren.map((child) => {
                      const isActive = child.studentId === activeChildId;
                      const childUnread = unreadByChild?.[child.studentId] ?? 0;
                      return (
                        <button
                          key={child.studentId}
                          type="button"
                          role="menuitemradio"
                          aria-checked={isActive}
                          data-testid={`parent-switch-child-${child.studentId}`}
                          onClick={() => {
                            onSelectChild?.(child.studentId);
                            setChildMenuOpen(false);
                          }}
                          className={`flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] ${
                            isActive
                              ? "bg-[var(--role-soft)] font-semibold text-[var(--role-soft-ink)]"
                              : "text-[var(--ink-primary)] hover:bg-[var(--surface-hover)]"
                          }`}
                        >
                          <div className="min-w-0">
                            <p className="truncate font-semibold">
                              {pick(child.displayName, child.displayNameEn)}
                            </p>
                            <p className="truncate text-xs text-[var(--ink-muted)]">
                              {pick(child.className, child.classNameEn)}
                            </p>
                          </div>
                          <div className="flex shrink-0 items-center gap-1.5">
                            {childUnread > 0 && (
                              <span className="inline-flex min-w-[18px] items-center justify-center rounded-full bg-[var(--badge-unread-bg)] px-1.5 py-0.5 text-xs font-bold leading-none text-[var(--badge-unread-ink)] tabular-nums">
                                {childUnread > 99 ? "99+" : childUnread}
                              </span>
                            )}
                            {isActive && <Check className="h-3.5 w-3.5 text-[var(--role-primary)]" />}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                  {(onRequestBindChild || onRequestManageChildren) && (
                    <div className="mt-1.5 space-y-0.5 border-t border-[var(--surface-border)] pt-1.5">
                      {onRequestBindChild && (
                        <button
                          type="button"
                          role="menuitem"
                          data-testid="parent-menu-bind-child-btn"
                          onClick={() => {
                            setChildMenuOpen(false);
                            onRequestBindChild();
                          }}
                          className="flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-left font-medium text-[var(--role-soft-ink)] transition hover:bg-[var(--role-soft)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                        >
                          <Plus className="h-3.5 w-3.5 shrink-0" />
                          <span>{t.parent.bindAnotherChildBtn}</span>
                        </button>
                      )}
                      {onRequestManageChildren && linkedChildren.length > 0 && (
                        <button
                          type="button"
                          role="menuitem"
                          data-testid="parent-menu-manage-children-btn"
                          onClick={() => {
                            setChildMenuOpen(false);
                            onRequestManageChildren();
                          }}
                          className="flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-left font-medium text-[var(--ink-secondary)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                        >
                          <Settings2 className="h-3.5 w-3.5 shrink-0" />
                          <span>{t.loop9.manageChildrenBtn}</span>
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Right: Minimal Tool Icons (Search, AI Companion, Notifications, Account Avatar Menu) */}
          <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
            {/* Global Search / Command Center (Gated by showDevShortcuts) */}
            {featureFlags.showDevShortcuts && (
              <button
                type="button"
                data-testid="command-center-trigger"
                onClick={() => {
                  setChildMenuOpen(false);
                  setAccountMenuOpen(false);
                  setCommandCenterOpen(true);
                }}
                title={`${t.commandCenter.triggerLabel} (⌘K)`}
                aria-label={`${t.commandCenter.triggerLabel} (⌘K)`}
                aria-keyshortcuts="Meta+K Control+K"
                className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-[var(--surface-border)] bg-[var(--surface-card)] text-[var(--ink-secondary)] transition hover:border-[var(--role-border)] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] xl:w-auto xl:gap-1.5 xl:px-2.5"
              >
                <Search className="h-3.5 w-3.5 shrink-0" />
                <kbd className="hidden rounded border border-[var(--surface-border)] bg-[var(--surface-muted)] px-1 py-0.5 font-mono text-xs font-medium text-[var(--ink-secondary)] xl:inline-block">
                  ⌘K
                </kbd>
              </button>
            )}

            {/* Exam AI Lock Indicator */}
            {isExamAILocked && (
              <span
                data-testid="exam-ai-locked-badge"
                className="inline-flex h-8 shrink-0 items-center gap-1 rounded-full border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] px-2.5 text-xs font-semibold text-[var(--tone-warning-ink)]"
              >
                <Lock className="h-3.5 w-3.5 shrink-0" />
              </span>
            )}

            {/* Notification Center Bell */}
            <NotificationCenterPopover
              key={authUser.id}
              role="parent"
              unreadCount={unreadNotificationCount}
              linkedChildren={dashboard?.linkedChildren}
              onUnreadCountChange={handleUnreadNotificationCountChange}
              onNavigate={handleNotificationNavigate}
            />

            {/* Consolidated Parent Avatar Menu (Mobile & Desktop) */}
            <div ref={accountMenuWrapperRef} className="relative">
              <button
                ref={accountTriggerRef}
                type="button"
                data-testid="desktop-account-menu-btn"
                aria-expanded={accountMenuOpen}
                aria-haspopup="menu"
                aria-controls="parent-account-menu"
                aria-label={displayName}
                title={displayName}
                onClick={() => {
                  setChildMenuOpen(false);
                  setAccountMenuOpen((open) => !open);
                }}
                className="relative flex h-8 w-8 items-center justify-center rounded-full border border-[var(--surface-border)] bg-[var(--parent-card-sub)] text-xs font-semibold text-[var(--ink-primary)] transition hover:border-[var(--role-border)] hover:bg-[var(--role-soft)] hover:text-[var(--role-soft-ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-2"
              >
                {avatarInitial}
                {savedAccounts.length > 1 && (
                  <span
                    aria-label={t.auth.savedAccountsCountLabel.replace(
                      "{count}",
                      String(savedAccounts.length),
                    )}
                    className="absolute -right-1 -bottom-1 flex h-4 min-w-4 items-center justify-center rounded-full border border-[var(--surface-card)] bg-[var(--ink-primary)] px-1 text-xs font-bold leading-none text-[var(--ink-inverse)] tabular-nums"
                  >
                    {savedAccounts.length}
                  </span>
                )}
              </button>

              {accountMenuOpen && (
                <div
                  ref={accountMenuRef}
                  id="parent-account-menu"
                  data-testid="desktop-account-menu"
                  role="menu"
                  aria-label={displayName}
                  className="k12-popover-enter absolute right-0 z-50 mt-2 max-h-[82vh] w-72 overflow-y-auto rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-elevated)] py-1.5 text-xs text-[var(--ink-primary)] shadow-lg"
                >
                  {/* Profile Header */}
                  <div className="border-b border-[var(--surface-border)] px-3.5 py-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <p className="truncate font-semibold text-[var(--ink-primary)]">{displayName}</p>
                      <div className="flex shrink-0 items-center gap-1">
                        {authUser.isSandbox ? (
                          <span
                            data-testid="parent-sandbox-badge"
                            className="shrink-0 rounded-full border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] px-2 py-0.5 text-xs font-semibold text-[var(--tone-warning-ink)]"
                          >
                            {t.auth.sandboxBadge}
                          </span>
                        ) : authUser.isDemo ? (
                          <span className="shrink-0 rounded-full border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] px-2 py-0.5 text-xs font-semibold text-[var(--tone-warning-ink)]">
                            {t.auth.demoBadge}
                          </span>
                        ) : null}
                        <span className="shrink-0 rounded-full border border-[var(--role-border)] bg-[var(--role-soft)] px-2 py-0.5 text-xs font-semibold text-[var(--role-soft-ink)]">
                          {t.roles.parent}
                        </span>
                      </div>
                    </div>
                    <p className="mt-0.5 truncate text-xs text-[var(--ink-muted)]">
                      {authUser.email}
                    </p>
                  </div>

                  {/* Demo / Sandbox Mode Role Switcher (Converged into Avatar Menu) */}
                  {(authUser.isDemo || authUser.isSandbox) && (
                    <div
                      data-testid="parent-demo-role-switcher"
                      className="border-b border-[var(--surface-border)] px-3.5 py-2.5"
                    >
                      <p className="mb-1.5 text-xs font-medium text-[var(--ink-muted)]">
                        {t.roles.switchWorkspace}
                      </p>
                      <div className="grid grid-cols-3 gap-1">
                        {(["teacher", "student", "parent"] as const).map((item) => {
                          const active = role === item;
                          return (
                            <button
                              key={item}
                              type="button"
                              role="menuitemradio"
                              aria-checked={active}
                              data-testid={`parent-demo-switch-${item}`}
                              onClick={() => {
                                setAccountMenuOpen(false);
                                onSwitchDemoRole(item);
                              }}
                              className={`flex items-center justify-center gap-1 rounded-lg border px-2 py-1.5 text-xs font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] ${
                                active
                                  ? "border-[var(--role-primary)] bg-[var(--role-primary)] text-[var(--role-primary-ink)]"
                                  : "border-transparent bg-[var(--surface-muted)] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
                              }`}
                            >
                              {item === "teacher" && <School className="h-3 w-3 shrink-0" />}
                              {item === "student" && <GraduationCap className="h-3 w-3 shrink-0" />}
                              {item === "parent" && <HeartHandshake className="h-3 w-3 shrink-0" />}
                              <span className="truncate">{t.roles[item]}</span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {/* Multi-Account Switcher Section */}
                  {onSwitchAccount && onAddAccount && onRemoveAccount && (
                    <AccountSwitcherSection
                      authUser={authUser}
                      dashboard={dashboard}
                      savedAccounts={savedAccounts}
                      switchingUserId={switchingUserId}
                      variant="menu"
                      onSwitchAccount={(acc) => {
                        setAccountMenuOpen(false);
                        onSwitchAccount(acc);
                      }}
                      onAddAccount={() => {
                        setAccountMenuOpen(false);
                        onAddAccount();
                      }}
                      onRemoveAccount={onRemoveAccount}
                    />
                  )}

                  {/* Theme Section */}
                  <div className="border-b border-[var(--surface-border)] px-3.5 py-2">
                    <p className="mb-1.5 text-xs font-medium text-[var(--ink-muted)]">
                      {t.theme.label}
                    </p>
                    <div className="grid grid-cols-2 gap-1.5">
                      {themeOptions.map(({ id, title, icon: Icon }) => {
                        const active = theme === id;
                        return (
                          <button
                            key={id}
                            type="button"
                            role="menuitemradio"
                            aria-checked={active}
                            onClick={() => setTheme(id)}
                            className={`flex items-center justify-center gap-1 rounded-lg border px-2 py-1.5 text-xs font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] ${
                              active
                                ? "border-[var(--role-border)] bg-[var(--role-soft)] text-[var(--role-soft-ink)]"
                                : "border-transparent bg-[var(--surface-muted)] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
                            }`}
                          >
                            <Icon className="h-3.5 w-3.5" />
                            <span className="truncate">{title}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Visual Density Section */}
                  <div className="border-b border-[var(--surface-border)] px-3.5 py-2">
                    <p className="mb-1.5 text-xs font-medium text-[var(--ink-muted)]">
                      {t.theme.densityLabel}
                    </p>
                    <div className="grid grid-cols-3 gap-1">
                      {(
                        [
                          { id: "calm" as const, label: t.theme.densityCalm },
                          { id: "default" as const, label: t.theme.densityDefault },
                          { id: "compact" as const, label: t.theme.densityCompact },
                        ]
                      ).map((opt) => {
                        const active = density === opt.id;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            role="menuitemradio"
                            aria-checked={active}
                            data-testid={`parent-density-${opt.id}`}
                            onClick={() => setDensity(opt.id)}
                            className={`rounded-lg border px-2 py-1.5 text-xs font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] ${
                              active
                                ? "border-[var(--role-border)] bg-[var(--role-soft)] font-semibold text-[var(--role-soft-ink)]"
                                : "border-transparent bg-[var(--surface-muted)] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
                            }`}
                          >
                            {opt.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Language Section */}
                  <div className="border-b border-[var(--surface-border)] px-3.5 py-2">
                    <p className="mb-1.5 flex items-center gap-1 text-xs font-medium text-[var(--ink-muted)]">
                      <Globe className="h-3 w-3" />
                      <span>{t.common.languageGroup}</span>
                    </p>
                    <div className="grid grid-cols-2 gap-1">
                      <button
                        type="button"
                        role="menuitemradio"
                        aria-checked={locale === "zh-CN"}
                        onClick={() => setLocale("zh-CN")}
                        className={`rounded-lg border px-2 py-1.5 text-xs font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] ${
                          locale === "zh-CN"
                            ? "border-[var(--role-border)] bg-[var(--role-soft)] text-[var(--role-soft-ink)]"
                            : "border-transparent bg-[var(--surface-muted)] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
                        }`}
                      >
                        {t.locale.zhCN}
                      </button>
                      <button
                        type="button"
                        role="menuitemradio"
                        aria-checked={locale === "en"}
                        onClick={() => setLocale("en")}
                        className={`rounded-lg border px-2 py-1.5 text-xs font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] ${
                          locale === "en"
                            ? "border-[var(--role-border)] bg-[var(--role-soft)] text-[var(--role-soft-ink)]"
                            : "border-transparent bg-[var(--surface-muted)] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
                        }`}
                      >
                        {t.locale.en}
                      </button>
                    </div>
                  </div>

                  {/* Tools & Account Actions */}
                  <div className="py-1">
                    <button
                      type="button"
                      role="menuitem"
                      data-testid="workspace-modules-menu-btn"
                      onClick={() => {
                        setAccountMenuOpen(false);
                        setModulesDrawerOpen(true);
                      }}
                      className="flex w-full items-center gap-2 px-3.5 py-2 text-left text-xs font-medium text-[var(--ink-secondary)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--role-primary)]"
                    >
                      <LayoutGrid className="h-3.5 w-3.5 text-[var(--ink-muted)]" />
                      <span>{t.workspaceModules.menuEntry}</span>
                    </button>

                    {featureFlags.showTopbarAiSettings && (
                      <button
                        type="button"
                        role="menuitem"
                        data-testid="topbar-ai-settings-btn"
                        onClick={() => {
                          setAccountMenuOpen(false);
                          onOpenAIModal();
                        }}
                        className="flex w-full items-center justify-between gap-2 px-3.5 py-2 text-left text-xs font-medium text-[var(--ink-secondary)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--role-primary)]"
                      >
                        <span className="flex items-center gap-2">
                          <SlidersHorizontal className="h-3.5 w-3.5 text-[var(--role-soft-ink)]" />
                          <span>{t.ai.friendlyEngineName}</span>
                        </span>
                        {providerIsReady && (
                          <span className="h-2 w-2 rounded-full bg-[var(--tone-success-ink)]" />
                        )}
                      </button>
                    )}

                    {featureFlags.showDevShortcuts && (
                      <button
                        type="button"
                        role="menuitem"
                        data-testid="shortcut-help-trigger"
                        onClick={() => {
                          setAccountMenuOpen(false);
                          setShortcutHelpOpen(true);
                        }}
                        className="flex w-full items-center gap-2 px-3.5 py-2 text-left text-xs font-medium text-[var(--ink-secondary)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--role-primary)]"
                      >
                        <HelpCircle className="h-3.5 w-3.5 text-[var(--ink-muted)]" />
                        <span>{t.shortcutHelp.triggerLabel}</span>
                      </button>
                    )}

                    {onOpenChangePassword && (
                      <button
                        type="button"
                        role="menuitem"
                        data-testid="account-settings-button"
                        onClick={() => {
                          setAccountMenuOpen(false);
                          onOpenChangePassword();
                        }}
                        className="flex w-full items-center gap-2 px-3.5 py-2 text-left text-xs font-medium text-[var(--ink-secondary)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--role-primary)]"
                      >
                        <KeyRound className="h-3.5 w-3.5 text-[var(--ink-muted)]" />
                        <span>{t.auth.accountSecurityButton}</span>
                      </button>
                    )}

                    <button
                      type="button"
                      role="menuitem"
                      data-testid="desktop-signout-current-btn"
                      onClick={() => {
                        setAccountMenuOpen(false);
                        onSignOut();
                      }}
                      className="flex w-full items-center gap-2 px-3.5 py-2 text-left text-xs font-medium text-[var(--tone-danger-ink)] transition hover:bg-[var(--tone-danger-bg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--role-primary)]"
                    >
                      <LogOut className="h-3.5 w-3.5" />
                      <span>
                        {savedAccounts.length > 1 ? t.auth.signOutCurrentAccount : t.auth.signOut}
                      </span>
                    </button>

                    {onSignOutAll && savedAccounts.length > 1 && (
                      <button
                        type="button"
                        role="menuitem"
                        data-testid="desktop-signout-all-btn"
                        onClick={() => {
                          setAccountMenuOpen(false);
                          onSignOutAll();
                        }}
                        className="flex w-full items-center gap-2 px-3.5 py-2 text-left text-xs font-medium text-[var(--tone-danger-ink)] transition hover:bg-[var(--tone-danger-bg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--role-primary)]"
                      >
                        <LogOut className="h-3.5 w-3.5" />
                        <span>{t.auth.signOutAllAccounts}</span>
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Desktop Looseleaf Folder-Tab Horizontal Navigation Bar (>= lg) */}
        <div className="hidden border-t border-[var(--ll-border-subtle)] bg-[var(--ll-paper)]/85 lg:block">
          <nav
            data-testid="parent-desktop-nav"
            aria-label={t.roles.parent}
            className="mx-auto flex max-w-6xl items-center justify-between gap-2 overflow-x-auto px-8 py-1.5 xl:max-w-7xl"
          >
            <div className="flex items-center gap-1.5" data-testid="parent-desktop-nav-core">
              {desktopNavItems
                .filter((item) => item.id !== "textbooks")
                .map((item) => {
                  const active = activeTab === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      data-testid={`parent-desktop-nav-${item.id}`}
                      aria-current={active ? "page" : undefined}
                      onClick={() => onChangeTab(item.id)}
                      className={`ll-folder-tab inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap border px-3.5 py-1.5 text-xs font-medium cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] ${
                        active
                          ? "border-[var(--role-border)] bg-[var(--role-soft)] font-semibold text-[var(--role-soft-ink)] shadow-[var(--ll-shadow-card)]"
                          : "border-transparent text-[var(--ink-secondary)] hover:border-[var(--ll-border)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
                      }`}
                    >
                      {item.icon}
                      <span>{item.label}</span>
                      {typeof item.badgeCount === "number" && item.badgeCount > 0 && (
                        <span
                          data-testid={`nav-badge-${item.id}`}
                          className="inline-flex min-w-[18px] shrink-0 items-center justify-center rounded-full bg-[var(--role-primary)] px-1.5 py-0.5 text-xs font-semibold leading-none text-[var(--role-primary-ink)] tabular-nums"
                        >
                          {item.badgeCount > 99 ? "99+" : item.badgeCount}
                        </span>
                      )}
                    </button>
                  );
                })}
            </div>
            {featureFlags.enableParentTextbooksNav && (
              <div
                className="flex shrink-0 items-center gap-2 border-l border-[var(--surface-border-subtle)] pl-3"
                data-testid="parent-desktop-nav-reference"
              >
                <span className="hidden text-xs font-semibold text-[var(--ink-muted)] xl:inline">
                  {t.nav.sections.parentReference}
                </span>
                {desktopNavItems
                  .filter((item) => item.id === "textbooks")
                  .map((item) => {
                    const active = activeTab === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        data-testid={`parent-desktop-nav-${item.id}`}
                        aria-current={active ? "page" : undefined}
                        onClick={() => onChangeTab(item.id)}
                        className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-3 py-1.5 text-xs font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] ${
                          active
                            ? "border-[var(--role-border)] bg-[var(--role-soft)] font-semibold text-[var(--role-soft-ink)]"
                            : "border-[var(--surface-border-subtle)] bg-[var(--surface-muted)]/60 text-[var(--ink-secondary)] hover:border-[var(--surface-border)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
                        }`}
                      >
                        {item.icon}
                        <span>{item.label}</span>
                      </button>
                    );
                  })}
              </div>
            )}
          </nav>
        </div>
      </header>

      {/* Global Read-Only Sandbox Banner (with inline 3-role quick switcher for Parent Shell) */}
      {authUser.isSandbox && (
        <SandboxReadOnlyBanner
          role={role}
          onSwitchRole={onSwitchDemoRole}
          onUpgradeToAuth={onUpgradeFromSandbox ?? onSignOut}
          showRoleSwitcher
        />
      )}

      {/* Main Magazine Editorial Reading Stream (No Static 288px Left Sidebar) */}
      <main
        id="main-content"
        tabIndex={-1}
        className="parent-main-safe-bottom mx-auto w-full max-w-5xl px-4 pt-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--surface-canvas)] sm:px-6 sm:pt-5 lg:max-w-6xl lg:px-8 lg:pb-24 xl:max-w-7xl"
      >
        {(activeEntityLabel || activeTab !== "overview") && (
          <div className="hidden lg:block">
            <WorkspaceBreadcrumbs
              role="parent"
              activeTab={activeTab}
              activeTabLabel={
                desktopNavItems.find((item) => item.id === activeTab)?.label ??
                (activeTab === "textbooks"
                  ? t.nav.parent.textbooks
                  : (desktopNavItems[0]?.label ?? activeTab))
              }
              contextLabel={activeEntityLabel ?? activeChildName}
              onClearContext={activeEntityLabel ? onClearEntityFocus : undefined}
              onNavigateTab={onChangeTab}
            />
          </div>
        )}
        {children}
      </main>

      {/* Mobile Fixed 4-Tab Thumb Navigation Bar (< lg) */}
      <nav
        data-testid="parent-bottom-nav"
        aria-label={locale === "en" ? "Primary navigation" : "主导航"}
        className="parent-bottom-nav print-hidden fixed inset-x-0 bottom-0 z-40 border-t border-[var(--surface-border)] bg-[var(--surface-card)]/95 px-2 pt-1.5 backdrop-blur-md lg:hidden"
      >
        <ul className="mx-auto grid max-w-md grid-cols-4 items-center">
          {mobileBottomNavItems.map((item) => {
            const active = activeTab === item.id;
            return (
              <li key={item.id}>
                <button
                  type="button"
                  data-testid={`parent-bottom-nav-${item.id}`}
                  aria-current={active ? "page" : undefined}
                  onClick={() => onChangeTab(item.id)}
                  className={`flex min-h-[48px] w-full flex-col items-center justify-center gap-0.5 rounded-xl px-1 py-1 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] ${
                    active
                      ? "font-semibold text-[var(--role-accent-fg)]"
                      : "font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                  }`}
                >
                  <span className="relative inline-flex items-center justify-center">
                    {item.icon}
                    {typeof item.badgeCount === "number" && item.badgeCount > 0 && (
                      <span
                        data-testid={`parent-bottom-nav-badge-${item.id}`}
                        className="absolute -top-1.5 -right-2.5 inline-flex h-[16px] min-w-[16px] items-center justify-center rounded-full bg-[var(--role-primary)] px-1 text-xs font-semibold leading-none text-[var(--role-primary-ink)] tabular-nums"
                      >
                        {item.badgeCount > 99 ? "99+" : item.badgeCount}
                      </span>
                    )}
                  </span>
                  <span className="text-xs leading-tight">{item.label}</span>
                </button>
              </li>
            );
          })}
        </ul>
      </nav>

      {/* Global ⌘K Command Center Dialog */}
      {commandCenterOpen && (
        <Suspense fallback={null}>
          <LazyCommandCenterDialog
            open={commandCenterOpen}
            onOpenChange={setCommandCenterOpen}
            role="parent"
            activeTab={activeTab}
            navItems={desktopNavItems}
            onChangeTab={onChangeTab}
            onSelectSearchResult={onSelectSearchResult}
            onOpenAIModal={onOpenAIModal}
            onOpenChangePassword={onOpenChangePassword}
            onOpenShortcutHelp={() => setShortcutHelpOpen(true)}
          />
        </Suspense>
      )}

      {/* Global ? Keyboard Shortcut Help Modal */}
      {shortcutHelpOpen && (
        <Suspense fallback={null}>
          <LazyShortcutHelpModal
            open={shortcutHelpOpen}
            onClose={() => setShortcutHelpOpen(false)}
            role="parent"
          />
        </Suspense>
      )}

      {/* Workspace Modules Drawer (Per-User Feature Flag Settings) */}
      <WorkspaceModulesDrawer
        open={modulesDrawerOpen}
        onClose={() => setModulesDrawerOpen(false)}
        role={effectiveFeatureRole}
        userId={authUser.id}
        displayName={displayName}
      />
    </div>
  );
}
