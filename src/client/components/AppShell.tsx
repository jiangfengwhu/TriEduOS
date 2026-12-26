import {
  BookOpen,
  Calendar,
  ClipboardCheck,
  Globe,
  GraduationCap,
  HeartHandshake,
  HelpCircle,
  KeyRound,
  LayoutDashboard,
  Library,
  Lock,
  LogOut,
  Megaphone,
  Menu,
  MessageSquareHeart,
  Moon,
  School,
  Search,
  SlidersHorizontal,
  Sparkles,
  Sun,
  TrendingUp,
  Users,
  X,
} from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type {
  AIProvidersResponse,
  AuthUser,
  ClientAISettings,
  NotificationItem,
  SavedAccountItem,
  WorkspaceDashboardResponse,
  WorkspaceRole,
} from "../../shared/types";
import {
  useOptionalGlobalAgentActions,
  useOptionalGlobalAgentShell,
} from "../agent/GlobalAgentProvider";
import { useI18n } from "../i18n/context";
import { isBrowserConfigured } from "../lib/ai-settings";
import { isEditableShortcutTarget } from "../lib/shortcut-utils";
import type { GlobalSearchItem } from "../lib/search-api";
import { useTheme, type AppearanceTheme } from "../theme/context";
import { AccountSwitcherSection } from "./AccountSwitcherSection";
import { GlobalAgentFloatingTrigger } from "./agent/GlobalAgentFloatingTrigger";
import { NotificationCenterPopover } from "./NotificationCenterPopover";
import { Avatar, AvatarFallback } from "./ui/Avatar";
import { Badge } from "./ui/Badge";
import { ErrorBoundary } from "./ui/ErrorBoundary";
import { Separator } from "./ui/Separator";
import { WorkspaceBreadcrumbs } from "./WorkspaceBreadcrumbs";

const LazyGlobalAgentDrawer = lazy(() =>
  import("./agent/GlobalAgentDrawer").then((m) => ({ default: m.GlobalAgentDrawer })),
);
const LazyCommandCenterDialog = lazy(() =>
  import("./CommandCenterDialog").then((m) => ({ default: m.CommandCenterDialog })),
);
const LazyShortcutHelpModal = lazy(() =>
  import("./ShortcutHelpModal").then((m) => ({ default: m.ShortcutHelpModal })),
);

export interface NavItem {
  id: string;
  label: string;
  icon: ReactNode;
  badgeCount?: number;
}

interface AppShellProps {
  authUser: AuthUser;
  role: WorkspaceRole;
  onSwitchDemoRole: (role: WorkspaceRole) => void;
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
  activeEntityLabel?: string | null;
  onClearEntityFocus?: () => void;
  onSelectSearchResult?: (item: GlobalSearchItem) => void;
  children: ReactNode;
}

const DRAWER_FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled]):not([type='hidden'])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "[tabindex]:not([tabindex='-1'])",
].join(", ");

const THEME_CYCLE: readonly AppearanceTheme[] = ["light", "dark"];

export function AppShell({
  authUser,
  role,
  onSwitchDemoRole,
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
  activeEntityLabel,
  onClearEntityFocus,
  onSelectSearchResult,
  children,
}: AppShellProps) {
  const { locale, setLocale, t, pick } = useI18n();
  const { theme, setTheme } = useTheme();
  const agentActions = useOptionalGlobalAgentActions();
  const agentShell = useOptionalGlobalAgentShell();
  const isExamAILocked = Boolean(agentShell?.examLockState?.locked);
  const examAILockedRef = useRef(isExamAILocked);
  examAILockedRef.current = isExamAILocked;
  const drawerOpen = Boolean(agentShell?.drawerOpen) && !isExamAILocked;
  const drawerOpenRef = useRef(drawerOpen);
  drawerOpenRef.current = drawerOpen;
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const [commandCenterOpen, setCommandCenterOpen] = useState(false);
  const commandCenterOpenRef = useRef(commandCenterOpen);
  commandCenterOpenRef.current = commandCenterOpen;
  const [shortcutHelpOpen, setShortcutHelpOpen] = useState(false);
  const shortcutHelpOpenRef = useRef(shortcutHelpOpen);
  shortcutHelpOpenRef.current = shortcutHelpOpen;
  const menuButtonRef = useRef<HTMLButtonElement | null>(null);
  const drawerRef = useRef<HTMLElement | null>(null);
  const agentTriggerRef = useRef<HTMLButtonElement | null>(null);
  const accountMenuWrapperRef = useRef<HTMLDivElement | null>(null);
  const accountTriggerRef = useRef<HTMLButtonElement | null>(null);
  const accountMenuRef = useRef<HTMLDivElement | null>(null);
  const selectedProvider = aiSettings.activeProvider;

  // Mutual exclusion between mobile nav drawer, account dropdown, command center, and global agent drawer
  useEffect(() => {
    if (drawerOpen && mobileMenuOpen) {
      setMobileMenuOpen(false);
    }
    if (drawerOpen && accountMenuOpen) {
      setAccountMenuOpen(false);
    }
    if (drawerOpen && commandCenterOpen) {
      setCommandCenterOpen(false);
    }
    if (drawerOpen && shortcutHelpOpen) {
      setShortcutHelpOpen(false);
    }
  }, [drawerOpen, mobileMenuOpen, accountMenuOpen, commandCenterOpen, shortcutHelpOpen]);

  // Close all menus & overlays when switching accounts or roles
  useEffect(() => {
    setAccountMenuOpen(false);
    setMobileMenuOpen(false);
    setCommandCenterOpen(false);
    setShortcutHelpOpen(false);
  }, [authUser.id, role]);

  // Keyboard navigation (Escape, ArrowUp/Down, Home/End) & outside-click close for desktop account menu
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

  // Global Cmd/Ctrl+K (Command Center), Cmd/Ctrl+J (Global AI Agent), & layered Escape priority
  useEffect(() => {
    function handleGlobalShortcut(e: KeyboardEvent) {
      const keyLower = e.key.toLowerCase();
      if ((e.metaKey || e.ctrlKey) && keyLower === "k") {
        e.preventDefault();
        setMobileMenuOpen(false);
        setAccountMenuOpen(false);
        setShortcutHelpOpen(false);
        setCommandCenterOpen((open) => !open);
        return;
      }

      if ((e.metaKey || e.ctrlKey) && keyLower === "j" && agentActions) {
        e.preventDefault();
        if (examAILockedRef.current) {
          return;
        }
        setMobileMenuOpen(false);
        setAccountMenuOpen(false);
        setCommandCenterOpen(false);
        setShortcutHelpOpen(false);
        if (drawerOpenRef.current) {
          const textarea = document.querySelector<HTMLTextAreaElement>(
            "#global-agent-drawer textarea:not([disabled])",
          );
          textarea?.focus();
        } else {
          agentActions.openDrawer();
        }
        return;
      }

      // 非输入态下按 ? 打开或关闭全站快捷键帮助弹窗
      if (
        e.key === "?" &&
        !e.metaKey &&
        !e.ctrlKey &&
        !e.altKey &&
        !isEditableShortcutTarget(e.target)
      ) {
        e.preventDefault();
        setMobileMenuOpen(false);
        setAccountMenuOpen(false);
        setCommandCenterOpen(false);
        setShortcutHelpOpen((open) => !open);
        return;
      }

      if (
        e.key === "Escape" &&
        drawerOpenRef.current &&
        !commandCenterOpenRef.current &&
        !shortcutHelpOpenRef.current
      ) {
        // Respect any higher modal dialog (e.g. ConfirmDialog, AIProviderModal, NotificationPopover)
        const modalDialogs = Array.from(
          document.querySelectorAll<HTMLElement>(
            "[role='dialog'][aria-modal='true'], [data-testid='notification-popover']",
          ),
        ).filter((el) => el.id !== "mobile-nav-drawer" && el.id !== "global-agent-drawer");
        if (modalDialogs.length > 0) return;

        e.preventDefault();
        e.stopPropagation();
        agentActions?.closeDrawer();
      }
    }

    document.addEventListener("keydown", handleGlobalShortcut);
    return () => {
      document.removeEventListener("keydown", handleGlobalShortcut);
    };
  }, [agentActions]);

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
      if (role === "parent" && childStudentId) {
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

  // Escape key, focus trap, focus restoration, body scroll lock & resize close for mobile drawer
  useEffect(() => {
    if (!mobileMenuOpen) return;

    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    const focusTimer = window.setTimeout(() => {
      const drawer = drawerRef.current;
      if (!drawer) return;
      const focusables = drawer.querySelectorAll<HTMLElement>(DRAWER_FOCUSABLE_SELECTOR);
      if (focusables.length > 0) {
        focusables[0].focus();
      } else {
        drawer.focus();
      }
    }, 0);

    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.preventDefault();
        setMobileMenuOpen(false);
        return;
      }
      if (e.key === "Tab" && drawerRef.current) {
        const focusables = Array.from(
          drawerRef.current.querySelectorAll<HTMLElement>(DRAWER_FOCUSABLE_SELECTOR),
        ).filter((el) => el.offsetParent !== null);
        if (focusables.length === 0) {
          e.preventDefault();
          return;
        }
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (e.shiftKey) {
          if (
            document.activeElement === first ||
            !drawerRef.current.contains(document.activeElement)
          ) {
            e.preventDefault();
            last.focus();
          }
        } else if (
          document.activeElement === last ||
          !drawerRef.current.contains(document.activeElement)
        ) {
          e.preventDefault();
          first.focus();
        }
      }
    }

    function handleResize() {
      if (window.innerWidth >= 1024) {
        setMobileMenuOpen(false);
      }
    }

    const triggerButton = menuButtonRef.current;
    document.addEventListener("keydown", handleKeyDown);
    window.addEventListener("resize", handleResize);

    return () => {
      window.clearTimeout(focusTimer);
      document.body.style.overflow = prevOverflow;
      document.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("resize", handleResize);
      triggerButton?.focus();
    };
  }, [mobileMenuOpen]);

  const navItems: NavItem[] =
    role === "teacher"
      ? [
          { id: "overview", label: t.nav.teacher.overview, icon: <LayoutDashboard className="h-4 w-4 shrink-0" /> },
          { id: "textbooks", label: t.nav.teacher.textbooks, icon: <Library className="h-4 w-4 shrink-0" /> },
          { id: "lesson-prep", label: t.nav.teacher.lessonPrep, icon: <BookOpen className="h-4 w-4 shrink-0" /> },
          { id: "classes", label: t.nav.teacher.classes, icon: <Users className="h-4 w-4 shrink-0" /> },
          { id: "grading", label: t.nav.teacher.grading, icon: <ClipboardCheck className="h-4 w-4 shrink-0" /> },
          { id: "admin", label: t.nav.teacher.admin, icon: <Megaphone className="h-4 w-4 shrink-0" /> },
          {
            id: "messages",
            label: t.nav.teacher.messages,
            icon: <MessageSquareHeart className="h-4 w-4 shrink-0" />,
            badgeCount: unreadMessageCount > 0 ? unreadMessageCount : undefined,
          },
        ]
      : role === "student"
        ? [
            { id: "overview", label: t.nav.student.overview, icon: <Calendar className="h-4 w-4 shrink-0" /> },
            { id: "textbooks", label: t.nav.student.textbooks, icon: <Library className="h-4 w-4 shrink-0" /> },
            { id: "homework", label: t.nav.student.homework, icon: <ClipboardCheck className="h-4 w-4 shrink-0" /> },
            { id: "mistakes", label: t.nav.student.mistakes, icon: <BookOpen className="h-4 w-4 shrink-0" /> },
            { id: "ai-tutor", label: t.nav.student.aiTutor, icon: <Sparkles className="h-4 w-4 shrink-0" /> },
            { id: "progress", label: t.nav.student.progress, icon: <TrendingUp className="h-4 w-4 shrink-0" /> },
          ]
        : [
            { id: "overview", label: t.nav.parent.overview, icon: <TrendingUp className="h-4 w-4 shrink-0" /> },
            { id: "textbooks", label: t.nav.parent.textbooks, icon: <Library className="h-4 w-4 shrink-0" /> },
            { id: "weekly-reports", label: t.nav.parent.weeklyReports, icon: <Sparkles className="h-4 w-4 shrink-0" /> },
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
          ];

  const roleAccent: Record<WorkspaceRole, string> = {
    teacher: "bg-[var(--role-primary)] text-white",
    student: "bg-[var(--role-primary)] text-white",
    parent: "bg-[var(--role-primary)] text-white",
  };

  const navActiveAccent: Record<WorkspaceRole, string> = {
    teacher:
      "bg-[var(--role-soft)] text-[var(--role-soft-ink)] border border-[var(--role-border)] font-semibold",
    student:
      "bg-[var(--role-soft)] text-[var(--role-soft-ink)] border border-[var(--role-border)] font-semibold",
    parent:
      "bg-[var(--role-soft)] text-[var(--role-soft-ink)] border border-[var(--role-border)] font-semibold",
  };

  const roleBrandSurface: Record<WorkspaceRole, string> = {
    teacher: "bg-[var(--role-primary)]",
    student: "bg-[var(--role-primary)]",
    parent: "bg-[var(--role-primary)]",
  };

  const displayName = dashboard
    ? pick(dashboard.currentUser.displayName, dashboard.currentUser.displayNameEn)
    : t.roles[role];
  const avatarInitial = (displayName || t.roles[role]).trim().charAt(0).toUpperCase() || "T";

  const activeProviderObj = providersData?.providers.find((p) => p.id === selectedProvider);
  const providerIsReady =
    Boolean(activeProviderObj?.configured) || isBrowserConfigured(selectedProvider, aiSettings);

  const themeOptions: Array<{ id: AppearanceTheme; title: string; icon: typeof Sun; activeClass: string }> = [
    { id: "light", title: t.theme.light, icon: Sun, activeClass: "text-[var(--ink-primary)]" },
    { id: "dark", title: t.theme.dark, icon: Moon, activeClass: "text-[var(--ink-primary)]" },
  ];

  const currentThemeOption =
    themeOptions.find((opt) => opt.id === theme) ?? themeOptions[0];
  const CurrentThemeIcon = currentThemeOption.icon;

  function cycleTheme() {
    const idx = THEME_CYCLE.indexOf(theme);
    const next = THEME_CYCLE[(idx + 1) % THEME_CYCLE.length];
    setTheme(next);
  }

  const sidebarContent = (
    <div className="space-y-3.5">
      {/* School & Persona Card */}
      <div className="k12-card-surface rounded-2xl p-3.5">
        <div className="flex items-start gap-2.5">
          <Avatar size="md" className="border-[var(--role-border)] bg-[var(--role-soft)]">
            <AvatarFallback className="bg-[var(--role-soft)] text-[var(--role-soft-ink)]">
              {avatarInitial}
            </AvatarFallback>
          </Avatar>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge variant="role">{t.roles[role]}</Badge>
              {authUser.isDemo && (
                <Badge variant="warning" className="text-[10px]">
                  {t.auth.demoBadge}
                </Badge>
              )}
            </div>
            <p className="mt-1.5 truncate text-sm font-semibold tracking-tight text-[var(--ink-primary)]">
              {displayName}
            </p>
            <p className="mt-0.5 truncate text-xs text-[var(--ink-muted)]">
              {dashboard
                ? pick(dashboard.school.name, dashboard.school.nameEn)
                : t.brand.subtitle}
            </p>
          </div>
        </div>
        {dashboard?.currentUser.className && (
          <>
            <Separator className="my-2.5" />
            <p className="inline-block max-w-full truncate rounded-lg border border-[var(--surface-border)] bg-[var(--surface-muted)] px-2.5 py-1 text-xs font-medium text-[var(--ink-secondary)]">
              {pick(
                dashboard.currentUser.className,
                dashboard.currentUser.classNameEn ?? dashboard.currentUser.className,
              )}
            </p>
          </>
        )}
      </div>

      {/* Role Navigation */}
      <nav aria-label={t.roles[role]} className="k12-card-surface rounded-2xl p-1.5">
        <ul className="space-y-0.5">
          {navItems.map((item) => {
            const active = activeTab === item.id;
            return (
              <li key={item.id}>
                <button
                  type="button"
                  aria-current={active ? "page" : undefined}
                  onClick={() => {
                    onChangeTab(item.id);
                    setMobileMenuOpen(false);
                  }}
                  className={`flex w-full items-center justify-between gap-2 rounded-xl border px-3 py-2 text-left text-sm font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] ${
                    active
                      ? navActiveAccent[role]
                      : "border-transparent text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
                  }`}
                >
                  <span className="flex min-w-0 items-center gap-2.5">
                    {item.icon}
                    <span className="truncate">{item.label}</span>
                  </span>
                  {typeof item.badgeCount === "number" && item.badgeCount > 0 && (
                    <span
                      data-testid={`nav-badge-${item.id}`}
                      className="inline-flex min-w-[20px] shrink-0 items-center justify-center rounded-full border border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] px-1.5 py-0.5 text-[10px] font-semibold leading-none text-[var(--tone-danger-ink)] tabular-nums"
                    >
                      {item.badgeCount > 99 ? "99+" : item.badgeCount}
                    </span>
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      </nav>

      {/* Mobile Drawer Footer Utilities (Appearance + Language + Account Security + Sign Out) */}
      <div className="space-y-2 border-t border-[var(--surface-border)] pt-3 lg:hidden">
        <div className="flex items-center justify-between px-1">
          <span className="text-xs font-medium text-[var(--ink-muted)]">{t.theme.label}</span>
          <div
            role="group"
            aria-label={t.theme.label}
            className="inline-flex items-center rounded-full border border-[var(--surface-border)] bg-[var(--surface-muted)] p-0.5"
          >
            {themeOptions.map(({ id, title, icon: Icon, activeClass }) => {
              const active = theme === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => setTheme(id)}
                  title={title}
                  aria-label={title}
                  aria-pressed={active}
                  className={`flex h-7 w-7 items-center justify-center rounded-full transition ${
                    active ? `bg-[var(--surface-card)] shadow-xs ${activeClass}` : "text-[var(--ink-muted)]"
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex items-center justify-between px-1 sm:hidden">
          <span className="inline-flex items-center gap-1 text-xs font-medium text-[var(--ink-muted)]">
            <Globe className="h-3.5 w-3.5" />
            {t.common.languageGroup}
          </span>
          <div
            role="group"
            aria-label={t.common.languageGroup}
            className="inline-flex items-center rounded-full border border-[var(--surface-border)] bg-[var(--surface-muted)] p-0.5 text-xs font-medium"
          >
            <button
              type="button"
              aria-pressed={locale === "zh-CN"}
              onClick={() => setLocale("zh-CN")}
              className={`rounded-full px-2.5 py-1 transition ${
                locale === "zh-CN"
                  ? "bg-[var(--surface-card)] text-[var(--ink-primary)] shadow-2xs"
                  : "text-[var(--ink-secondary)]"
              }`}
            >
              {t.locale.zhCN}
            </button>
            <button
              type="button"
              aria-pressed={locale === "en"}
              onClick={() => setLocale("en")}
              className={`rounded-full px-2.5 py-1 transition ${
                locale === "en"
                  ? "bg-[var(--surface-card)] text-[var(--ink-primary)] shadow-2xs"
                  : "text-[var(--ink-secondary)]"
              }`}
            >
              {t.locale.en}
            </button>
          </div>
        </div>

        {onSwitchAccount && onAddAccount && onRemoveAccount && (
          <div className="border-t border-[var(--surface-border)] pt-2.5">
            <AccountSwitcherSection
              authUser={authUser}
              dashboard={dashboard}
              savedAccounts={savedAccounts}
              switchingUserId={switchingUserId}
              variant="drawer"
              onSwitchAccount={(acc) => {
                setMobileMenuOpen(false);
                onSwitchAccount(acc);
              }}
              onAddAccount={() => {
                setMobileMenuOpen(false);
                onAddAccount();
              }}
              onRemoveAccount={onRemoveAccount}
            />
          </div>
        )}

        {onOpenChangePassword && (
          <button
            type="button"
            onClick={() => {
              setMobileMenuOpen(false);
              onOpenChangePassword();
            }}
            className="flex w-full items-center gap-2 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] px-3.5 py-2 text-xs font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
          >
            <KeyRound className="h-4 w-4 text-[var(--ink-muted)]" />
            <span>{t.auth.accountSecurityButton}</span>
          </button>
        )}

        <button
          type="button"
          data-testid="mobile-drawer-signout-button"
          onClick={() => {
            setMobileMenuOpen(false);
            onSignOut();
          }}
          className="flex w-full items-center gap-2 rounded-xl border border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] px-3.5 py-2 text-xs font-medium text-[var(--tone-danger-ink)] hover:opacity-90"
        >
          <LogOut className="h-4 w-4" />
          <span>
            {savedAccounts.length > 1 ? t.auth.signOutCurrentAccount : t.auth.signOut}
          </span>
        </button>

        {onSignOutAll && savedAccounts.length > 1 && (
          <button
            type="button"
            data-testid="mobile-drawer-signout-all-button"
            onClick={() => {
              setMobileMenuOpen(false);
              onSignOutAll();
            }}
            className="flex w-full items-center gap-2 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] px-3.5 py-2 text-xs font-medium text-[var(--tone-danger-ink)] hover:bg-[var(--tone-danger-bg)]"
          >
            <LogOut className="h-4 w-4" />
            <span>{t.auth.signOutAllAccounts}</span>
          </button>
        )}
      </div>
    </div>
  );

  return (
    <div data-role={role} className="min-h-screen bg-[var(--surface-canvas)] text-[var(--ink-primary)]">
      {/* Skip to Main Content Link */}
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-[70] focus:rounded-xl focus:bg-[var(--role-primary)] focus:px-4 focus:py-2 focus:text-xs focus:font-semibold focus:text-white focus:shadow-lg"
      >
        {t.common.skipToMain}
      </a>

      {/* Top Navigation Bar */}
      <header className="sticky top-0 z-30 border-b border-[var(--surface-border)] bg-[var(--surface-card)]/95 backdrop-blur-sm">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-2 px-3 py-2.5 sm:gap-3 sm:px-6 sm:py-3">
          <div className="flex shrink-0 items-center gap-2 sm:gap-2.5">
            <button
              ref={menuButtonRef}
              type="button"
              onClick={() => setMobileMenuOpen((v) => !v)}
              className="shrink-0 rounded-lg p-2 text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] lg:hidden"
              aria-label={mobileMenuOpen ? t.common.closeMenu : t.common.toggleMenu}
              aria-expanded={mobileMenuOpen}
              aria-controls="mobile-nav-drawer"
            >
              {mobileMenuOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
            </button>

            <div className="flex shrink-0 items-center gap-2 sm:gap-2.5">
              <div
                className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-black/10 ${roleBrandSurface[role]} text-white shadow-2xs sm:h-9 sm:w-9`}
              >
                {role === "teacher" && <School className="h-4 w-4 sm:h-5 sm:w-5" />}
                {role === "student" && <GraduationCap className="h-4 w-4 sm:h-5 sm:w-5" />}
                {role === "parent" && <HeartHandshake className="h-4 w-4 sm:h-5 sm:w-5" />}
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span
                    data-testid="topbar-brand-name"
                    className="shrink-0 whitespace-nowrap text-sm font-bold tracking-tight text-[var(--ink-primary)] sm:text-base"
                  >
                    {t.brand.name}
                  </span>
                  <span className="hidden shrink-0 rounded-full border border-[var(--role-border)] bg-[var(--role-soft)] px-2 py-0.5 text-[11px] font-semibold whitespace-nowrap text-[var(--role-soft-ink)] 2xl:inline-block">
                    {t.brand.k12Badge}
                  </span>
                </div>
                <p className="hidden truncate text-xs text-[var(--ink-muted)] 2xl:block">
                  {t.brand.subtitle}
                </p>
              </div>
            </div>
          </div>

          {/* Demo Persona Switcher (shown in Demo Mode) or Active Role Pill */}
          {authUser.isDemo ? (
            <div
              className="hidden shrink-0 items-center rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] p-1 md:flex"
              role="tablist"
              aria-label={t.roles.switchWorkspace}
            >
              {(["teacher", "student", "parent"] as const).map((item) => {
                const active = role === item;
                return (
                  <button
                    key={item}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => onSwitchDemoRole(item)}
                    className={`inline-flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-xs font-medium whitespace-nowrap transition xl:px-3 xl:text-sm ${
                      active
                        ? `${roleAccent[item]} shadow-xs`
                        : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                    }`}
                  >
                    {item === "teacher" && <School className="h-4 w-4" />}
                    {item === "student" && <GraduationCap className="h-4 w-4" />}
                    {item === "parent" && <HeartHandshake className="h-4 w-4" />}
                    <span>{t.roles[item]}</span>
                  </button>
                );
              })}
            </div>
          ) : (
            <div className="hidden min-w-0 items-center gap-2 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] px-3 py-1.5 text-xs font-semibold text-[var(--ink-secondary)] md:flex">
              <span className={`inline-flex shrink-0 items-center gap-1 rounded-lg px-2 py-0.5 text-xs ${roleAccent[role]}`}>
                {t.roles[role]}
              </span>
              <span className="truncate text-[var(--ink-muted)]">{authUser.email}</span>
            </div>
          )}

          {/* Right Controls: ⌘K Command Center + Global AI Trigger + AI Settings + Theme + Locale + Notifications + Account */}
          <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
            {/* Restrained Architectural Matte ⌘K Command Center Trigger */}
            <button
              type="button"
              data-testid="command-center-trigger"
              onClick={() => {
                setMobileMenuOpen(false);
                setAccountMenuOpen(false);
                setCommandCenterOpen(true);
              }}
              title={`${t.commandCenter.triggerLabel} (⌘K)`}
              aria-label={`${t.commandCenter.triggerLabel} (⌘K)`}
              aria-keyshortcuts="Meta+K Control+K"
              className="inline-flex h-8 shrink-0 items-center gap-2 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-input)] px-2 text-xs font-medium whitespace-nowrap text-[var(--ink-muted)] transition hover:border-[var(--role-border)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] sm:px-2.5"
            >
              <Search className="h-3.5 w-3.5 shrink-0" />
              <span className="hidden 2xl:inline">{t.commandCenter.triggerPlaceholder}</span>
              <kbd className="hidden rounded border border-[var(--surface-border)] bg-[var(--surface-card)] px-1.5 py-0.5 font-mono text-[10px] font-medium text-[var(--ink-secondary)] sm:inline-block">
                ⌘K
              </kbd>
            </button>

            {/* 快捷键帮助入口按钮 (?) */}
            <button
              type="button"
              data-testid="shortcut-help-trigger"
              onClick={() => {
                setMobileMenuOpen(false);
                setAccountMenuOpen(false);
                setCommandCenterOpen(false);
                setShortcutHelpOpen(true);
              }}
              title={`${t.shortcutHelp.triggerLabel} (?)`}
              aria-label={`${t.shortcutHelp.triggerLabel} (?)`}
              aria-keyshortcuts="?"
              className="hidden h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] text-[var(--ink-secondary)] transition hover:border-[var(--role-border)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] sm:inline-flex"
            >
              <HelpCircle className="h-3.5 w-3.5" />
            </button>

            {agentActions && agentShell && (
              isExamAILocked ? (
                <span
                  data-testid="exam-ai-locked-badge"
                  title={
                    locale === "en"
                      ? "Timed quiz in progress — AI assistant locked"
                      : "限时测验进行中，AI 助手已锁定"
                  }
                  className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-xl border border-amber-300 bg-amber-50 px-2.5 text-xs font-semibold whitespace-nowrap text-amber-800"
                >
                  <Lock className="h-3.5 w-3.5 shrink-0" />
                  <span className="hidden sm:inline">
                    {locale === "en" ? "AI Locked (Exam)" : "考中已锁定 AI"}
                  </span>
                </span>
              ) : (
                <GlobalAgentFloatingTrigger
                  buttonRef={agentTriggerRef}
                  isOnAiTutorPage={role === "student" && activeTab === "ai-tutor"}
                />
              )
            )}

            <button
              type="button"
              data-testid="topbar-ai-settings-btn"
              onClick={onOpenAIModal}
              title={t.ai.friendlyEngineName}
              aria-label={t.ai.friendlyEngineName}
              className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] px-2 text-xs font-medium whitespace-nowrap text-[var(--ink-secondary)] transition hover:border-[var(--role-border)] hover:bg-[var(--role-soft)] sm:h-auto sm:px-3 sm:py-1.5"
            >
              {providerIsReady && (
                <span className="h-2 w-2 rounded-full bg-[var(--tone-success-ink)]" />
              )}
              <SlidersHorizontal className="h-3.5 w-3.5 text-[var(--role-soft-ink)]" />
              <span className="hidden xl:inline">{t.ai.friendlyEngineName}</span>
            </button>

            {/* Tablet Top-Bar Compact Theme Cycle Button (Mobile < sm uses drawer) */}
            <button
              type="button"
              onClick={cycleTheme}
              title={`${t.common.switchTheme}: ${currentThemeOption.title}`}
              aria-label={`${t.common.switchTheme}: ${currentThemeOption.title}`}
              className="hidden h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] text-[var(--ink-secondary)] transition hover:bg-[var(--surface-hover)] sm:inline-flex lg:hidden"
            >
              <CurrentThemeIcon className={`h-4 w-4 ${currentThemeOption.activeClass}`} />
            </button>

            {/* Compact Single-Line Language Switcher (Tablet only; Desktop consolidated into account menu on lg+) */}
            <div
              role="group"
              aria-label={t.common.languageGroup}
              className="hidden shrink-0 items-center rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] p-0.5 text-xs font-medium whitespace-nowrap sm:inline-flex lg:hidden"
            >
              <Globe className="mx-1.5 hidden h-3.5 w-3.5 text-[var(--ink-muted)] 2xl:block" />
              <button
                type="button"
                aria-pressed={locale === "zh-CN"}
                onClick={() => setLocale("zh-CN")}
                className={`rounded-lg px-2 py-1 whitespace-nowrap transition sm:px-2.5 ${
                  locale === "zh-CN"
                    ? "bg-[var(--surface-card)] text-[var(--ink-primary)] shadow-2xs"
                    : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                }`}
              >
                {t.locale.zhCN}
              </button>
              <button
                type="button"
                aria-pressed={locale === "en"}
                onClick={() => setLocale("en")}
                className={`rounded-lg px-2 py-1 whitespace-nowrap transition sm:px-2.5 ${
                  locale === "en"
                    ? "bg-[var(--surface-card)] text-[var(--ink-primary)] shadow-2xs"
                    : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                }`}
              >
                {t.locale.en}
              </button>
            </div>

            {/* Notification Center Bell (All 3 Roles, keyed by authUser.id for strict isolation) */}
            <NotificationCenterPopover
              key={authUser.id}
              role={role}
              unreadCount={unreadNotificationCount}
              linkedChildren={dashboard?.linkedChildren}
              onUnreadCountChange={handleUnreadNotificationCountChange}
              onNavigate={handleNotificationNavigate}
            />

            {/* Desktop Consolidated Account Menu for All 3 Roles (Multi-Account Switcher, Theme, Language, Security, Sign Out) */}
            <div ref={accountMenuWrapperRef} className="relative hidden lg:block">
              <button
                ref={accountTriggerRef}
                type="button"
                data-testid="desktop-account-menu-btn"
                aria-expanded={accountMenuOpen}
                aria-haspopup="menu"
                aria-controls="desktop-account-menu"
                aria-label={displayName}
                title={displayName}
                onClick={() => setAccountMenuOpen((open) => !open)}
                className="relative flex h-8 w-8 items-center justify-center rounded-full border border-[var(--role-primary-hover)] bg-[var(--role-primary)] text-xs font-semibold text-white shadow-2xs transition hover:bg-[var(--role-primary-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-2"
              >
                {avatarInitial}
                {savedAccounts.length > 1 && (
                  <span
                    aria-label={t.auth.savedAccountsCountLabel.replace(
                      "{count}",
                      String(savedAccounts.length),
                    )}
                    className="absolute -right-1 -bottom-1 flex h-4 min-w-4 items-center justify-center rounded-full border border-[var(--surface-card)] bg-[var(--ink-primary)] px-1 text-[9px] font-bold leading-none text-[var(--surface-card)] tabular-nums"
                  >
                    {savedAccounts.length}
                  </span>
                )}
              </button>

              {accountMenuOpen && (
                <div
                  ref={accountMenuRef}
                  id="desktop-account-menu"
                  data-testid="desktop-account-menu"
                  role="menu"
                  aria-label={displayName}
                  className="absolute right-0 z-50 mt-2 max-h-[82vh] w-72 overflow-y-auto rounded-xl border border-[var(--surface-border)] bg-[var(--surface-elevated)] py-1.5 text-xs text-[var(--ink-primary)] shadow-lg"
                >
                  <div className="border-b border-[var(--surface-border)] px-3.5 py-2">
                    <p className="truncate font-semibold text-[var(--ink-primary)]">{displayName}</p>
                    <p className="mt-0.5 truncate text-[11px] text-[var(--ink-muted)]">
                      {dashboard?.currentUser.className
                        ? pick(
                            dashboard.currentUser.className,
                            dashboard.currentUser.classNameEn ?? dashboard.currentUser.className,
                          )
                        : authUser.email}
                    </p>
                  </div>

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
                    <p className="mb-1.5 text-[11px] font-medium text-[var(--ink-muted)]">
                      {t.theme.label}
                    </p>
                    <div className="grid grid-cols-2 gap-1.5">
                      {themeOptions.map(({ id, title, icon: Icon, activeClass }) => {
                        const active = theme === id;
                        return (
                          <button
                            key={id}
                            type="button"
                            role="menuitemradio"
                            aria-checked={active}
                            onClick={() => setTheme(id)}
                            className={`flex items-center justify-center gap-1 rounded-lg border px-2 py-1.5 text-[11px] font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] ${
                              active
                                ? "border-[var(--role-border)] bg-[var(--role-soft)] text-[var(--role-soft-ink)]"
                                : "border-transparent bg-[var(--surface-muted)] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
                            }`}
                          >
                            <Icon className={`h-3.5 w-3.5 ${active ? activeClass : ""}`} />
                            <span className="truncate">{title}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Language Section */}
                  <div className="border-b border-[var(--surface-border)] px-3.5 py-2">
                    <p className="mb-1.5 flex items-center gap-1 text-[11px] font-medium text-[var(--ink-muted)]">
                      <Globe className="h-3 w-3" />
                      <span>{t.common.languageGroup}</span>
                    </p>
                    <div className="grid grid-cols-2 gap-1">
                      <button
                        type="button"
                        role="menuitemradio"
                        aria-checked={locale === "zh-CN"}
                        onClick={() => setLocale("zh-CN")}
                        className={`rounded-lg border px-2 py-1.5 text-[11px] font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] ${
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
                        className={`rounded-lg border px-2 py-1.5 text-[11px] font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] ${
                          locale === "en"
                            ? "border-[var(--role-border)] bg-[var(--role-soft)] text-[var(--role-soft-ink)]"
                            : "border-transparent bg-[var(--surface-muted)] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
                        }`}
                      >
                        {t.locale.en}
                      </button>
                    </div>
                  </div>

                  {/* Account Actions */}
                  <div className="py-1">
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

            {/* Account & Security Button (Tablet only; Mobile uses drawer, Desktop uses account menu) */}
            {onOpenChangePassword && (
              <button
                type="button"
                onClick={onOpenChangePassword}
                title={t.auth.accountSecurityButton}
                aria-label={t.auth.accountSecurityButton}
                className="hidden shrink-0 items-center gap-1.5 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] px-2.5 py-1.5 text-xs font-medium whitespace-nowrap text-[var(--ink-secondary)] transition hover:border-[var(--role-border)] hover:bg-[var(--role-soft)] hover:text-[var(--role-soft-ink)] sm:inline-flex lg:hidden"
              >
                <KeyRound className="h-3.5 w-3.5" />
              </button>
            )}

            {/* Sign Out Button (Tablet only; Mobile < sm uses drawer footer, Desktop lg+ uses account menu) */}
            <button
              type="button"
              data-testid="topbar-signout-button"
              onClick={onSignOut}
              title={t.auth.signOut}
              aria-label={t.auth.signOut}
              className={`hidden shrink-0 items-center gap-1.5 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] px-2.5 py-1.5 text-xs font-medium whitespace-nowrap text-[var(--ink-secondary)] transition hover:border-[var(--tone-danger-border)] hover:bg-[var(--tone-danger-bg)] hover:text-[var(--tone-danger-ink)] sm:inline-flex lg:hidden`}
            >
              <LogOut className="h-3.5 w-3.5" />
              <span>{t.auth.signOut}</span>
            </button>
          </div>
        </div>

        {/* Mobile Demo Persona Switcher */}
        {authUser.isDemo && (
          <div
            role="tablist"
            aria-label={t.roles.switchWorkspace}
            className="flex items-center justify-center gap-1 border-t border-[var(--surface-border)] bg-[var(--surface-muted)]/80 px-3 py-2 md:hidden"
          >
            {(["teacher", "student", "parent"] as const).map((item) => {
              const active = role === item;
              return (
                <button
                  key={item}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => onSwitchDemoRole(item)}
                  className={`inline-flex min-h-[44px] flex-1 items-center justify-center rounded-lg px-2.5 py-2 text-xs font-medium whitespace-nowrap transition ${
                    active ? roleAccent[item] : "bg-[var(--surface-card)] text-[var(--ink-secondary)]"
                  }`}
                >
                  {t.roles[item]}
                </button>
              );
            })}
          </div>
        )}
      </header>

      {/* Mobile Overlay Backdrop */}
      {mobileMenuOpen && (
        <div
          className="k12-backdrop-enter fixed inset-0 z-40 bg-slate-950/50 backdrop-blur-xs lg:hidden"
          aria-hidden="true"
          onClick={() => setMobileMenuOpen(false)}
        />
      )}

      {/* Main Layout */}
      <div className="mx-auto flex max-w-7xl flex-col gap-6 px-4 py-5 sm:px-6 sm:py-6 lg:flex-row">
        {/* Mobile Overlay Drawer / Desktop Static Sidebar */}
        <aside
          ref={drawerRef}
          id="mobile-nav-drawer"
          tabIndex={mobileMenuOpen ? -1 : undefined}
          role={mobileMenuOpen ? "dialog" : undefined}
          aria-modal={mobileMenuOpen ? true : undefined}
          aria-label={mobileMenuOpen ? t.roles[role] : undefined}
          className={`${
            mobileMenuOpen
              ? "k12-drawer-enter-left fixed inset-y-0 left-0 z-50 block w-72 max-w-[85vw] overflow-y-auto bg-[var(--surface-canvas)] p-4 shadow-2xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--surface-canvas)] lg:animate-none"
              : "hidden"
          } shrink-0 lg:static lg:z-auto lg:block lg:w-72 lg:overflow-visible lg:bg-transparent lg:p-0 lg:shadow-none`}
        >
          <div className="mb-3 flex items-center justify-between lg:hidden">
            <span className="text-sm font-bold text-[var(--ink-primary)]">{t.brand.name}</span>
            <button
              type="button"
              onClick={() => setMobileMenuOpen(false)}
              aria-label={t.common.closeMenu}
              className="rounded-lg p-1.5 text-[var(--ink-muted)] hover:bg-[var(--surface-hover)]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          <div className="lg:sticky lg:top-24">{sidebarContent}</div>
        </aside>

        {/* Workspace Content */}
        <main
          id="main-content"
          tabIndex={-1}
          className="min-w-0 flex-1 pb-16 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--surface-canvas)] sm:pb-12"
        >
          <WorkspaceBreadcrumbs
            role={role}
            activeTab={activeTab}
            activeTabLabel={
              navItems.find((item) => item.id === activeTab)?.label ??
              navItems[0]?.label ??
              activeTab
            }
            contextLabel={
              activeEntityLabel ??
              (role === "parent" && selectedChildId && dashboard?.linkedChildren
                ? (() => {
                    const matched = dashboard.linkedChildren.find(
                      (c) => c.studentId === selectedChildId,
                    );
                    return matched ? pick(matched.displayName, matched.displayNameEn) : null;
                  })()
                : null)
            }
            onClearContext={activeEntityLabel ? onClearEntityFocus : undefined}
            onNavigateTab={onChangeTab}
          />
          {children}
        </main>
      </div>

      {/* Global ⌘K Command Center Dialog (Lazy-loaded on open) */}
      {commandCenterOpen && (
        <Suspense fallback={null}>
          <LazyCommandCenterDialog
            open={commandCenterOpen}
            onOpenChange={setCommandCenterOpen}
            role={role}
            activeTab={activeTab}
            navItems={navItems}
            onChangeTab={onChangeTab}
            onSelectSearchResult={onSelectSearchResult}
            onOpenAIModal={onOpenAIModal}
            onOpenChangePassword={onOpenChangePassword}
            onOpenShortcutHelp={() => setShortcutHelpOpen(true)}
          />
        </Suspense>
      )}

      {/* Global ? Keyboard Shortcut Help Modal (Lazy-loaded on open) */}
      {shortcutHelpOpen && (
        <Suspense fallback={null}>
          <LazyShortcutHelpModal
            open={shortcutHelpOpen}
            onClose={() => setShortcutHelpOpen(false)}
            role={role}
          />
        </Suspense>
      )}

      {/* Lazy Global Agent Drawer (Triggered from Top Bar, Command Center, or Cmd/Ctrl+J) */}
      {agentActions && drawerOpen && !isExamAILocked && (
        <ErrorBoundary
          resetKeys={[drawerOpen, locale]}
          title={locale === "en" ? "AI Assistant drawer failed to load" : "AI 助手抽屉加载异常"}
          description={
            locale === "en"
              ? "The AI drawer error was safely isolated. Your workspace remains active."
              : "已隔离 AI 助手抽屉异常，主工作台不受影响。您可以关闭抽屉后重试。"
          }
          retryLabel={locale === "en" ? "Close Drawer" : "关闭抽屉"}
          onReset={() => agentActions.closeDrawer()}
        >
          <Suspense fallback={null}>
            <LazyGlobalAgentDrawer
              triggerRef={agentTriggerRef}
              studentCourses={dashboard?.courses ?? []}
            />
          </Suspense>
        </ErrorBoundary>
      )}
    </div>
  );
}
