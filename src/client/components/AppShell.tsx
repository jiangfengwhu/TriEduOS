import {
  BookOpen,
  Calendar,
  ClipboardCheck,
  Eye,
  Globe,
  GraduationCap,
  HeartHandshake,
  KeyRound,
  LayoutDashboard,
  Library,
  LogOut,
  Megaphone,
  Menu,
  MessageSquareHeart,
  Moon,
  School,
  Sparkles,
  Sun,
  TrendingUp,
  Users,
  X,
} from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import type {
  AIProvidersResponse,
  AuthUser,
  ClientAISettings,
  WorkspaceDashboardResponse,
  WorkspaceRole,
} from "../../shared/types";
import { useI18n } from "../i18n/context";
import { isBrowserConfigured } from "../lib/ai-settings";
import { useTheme, type AppearanceTheme } from "../theme/context";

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
  activeTab: string;
  onChangeTab: (tab: string) => void;
  dashboard: WorkspaceDashboardResponse | null;
  providersData: AIProvidersResponse | null;
  aiSettings: ClientAISettings;
  onOpenAIModal: () => void;
  onOpenChangePassword?: () => void;
  unreadMessageCount?: number;
  children: ReactNode;
}

export function AppShell({
  authUser,
  role,
  onSwitchDemoRole,
  onSignOut,
  activeTab,
  onChangeTab,
  dashboard,
  providersData,
  aiSettings,
  onOpenAIModal,
  onOpenChangePassword,
  unreadMessageCount = 0,
  children,
}: AppShellProps) {
  const { locale, setLocale, t, pick } = useI18n();
  const { theme, setTheme } = useTheme();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const selectedProvider = aiSettings.activeProvider;

  // Escape key & body scroll lock for mobile drawer + auto-close on resize to lg
  useEffect(() => {
    if (!mobileMenuOpen) return;

    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        setMobileMenuOpen(false);
      }
    }

    function handleResize() {
      if (window.innerWidth >= 1024) {
        setMobileMenuOpen(false);
      }
    }

    document.addEventListener("keydown", handleKeyDown);
    window.addEventListener("resize", handleResize);

    return () => {
      document.body.style.overflow = prevOverflow;
      document.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("resize", handleResize);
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
            { id: "attendance", label: t.nav.parent.attendanceNotices, icon: <Calendar className="h-4 w-4 shrink-0" /> },
            {
              id: "communication",
              label: t.nav.parent.communication,
              icon: <MessageSquareHeart className="h-4 w-4 shrink-0" />,
              badgeCount: unreadMessageCount > 0 ? unreadMessageCount : undefined,
            },
          ];

  const roleAccent: Record<WorkspaceRole, string> = {
    teacher: "bg-indigo-600 text-white",
    student: "bg-emerald-600 text-white",
    parent: "bg-[#C86D2D] text-white",
  };

  const navActiveAccent: Record<WorkspaceRole, string> = {
    teacher: "bg-indigo-600 text-white",
    student: "bg-emerald-600 text-white",
    parent: "bg-[#4A2E1B] text-white",
  };

  const roleBrandGradient: Record<WorkspaceRole, string> = {
    teacher: "from-indigo-600 to-sky-500",
    student: "from-emerald-600 to-teal-500",
    parent: "from-[#C86D2D] to-[#6E4226]",
  };

  const roleSoftBadge: Record<WorkspaceRole, string> = {
    teacher: "bg-indigo-50 text-indigo-700",
    student: "bg-emerald-50 text-emerald-700",
    parent: "bg-[#F4EFE6] text-[#6E4226]",
  };

  const activeProviderObj = providersData?.providers.find((p) => p.id === selectedProvider);
  const providerIsReady =
    Boolean(activeProviderObj?.configured) || isBrowserConfigured(selectedProvider, aiSettings);

  const themeOptions: Array<{ id: AppearanceTheme; title: string; icon: typeof Sun; activeClass: string }> = [
    { id: "light", title: t.theme.light, icon: Sun, activeClass: "text-amber-500" },
    { id: "eyecare", title: t.theme.eyecare, icon: Eye, activeClass: "text-amber-700" },
    { id: "dark", title: t.theme.dark, icon: Moon, activeClass: "text-indigo-500" },
  ];

  const sidebarContent = (
    <div className="space-y-4">
      {/* School & Persona Card */}
      <div className="k12-card-surface rounded-2xl p-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${roleSoftBadge[role]}`}>
              {t.roles[role]}
            </span>
            {authUser.isDemo && (
              <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-semibold text-amber-800">
                {t.auth.demoBadge}
              </span>
            )}
          </div>
        </div>
        <p className="mt-2.5 truncate text-sm font-semibold text-slate-900">
          {dashboard
            ? pick(dashboard.currentUser.displayName, dashboard.currentUser.displayNameEn)
            : t.roles[role]}
        </p>
        <p className="mt-0.5 truncate text-xs text-slate-500">
          {dashboard
            ? pick(dashboard.school.name, dashboard.school.nameEn)
            : t.brand.subtitle}
        </p>
        {dashboard?.currentUser.className && (
          <p className="mt-2 inline-block max-w-full truncate rounded-lg bg-slate-50 px-2.5 py-1 text-xs font-medium text-slate-600">
            {pick(
              dashboard.currentUser.className,
              dashboard.currentUser.classNameEn ?? dashboard.currentUser.className,
            )}
          </p>
        )}
      </div>

      {/* Role Navigation */}
      <nav
        aria-label={t.roles[role]}
        className="k12-card-surface rounded-2xl p-2"
      >
        <ul className="space-y-1">
          {navItems.map((item) => {
            const active = activeTab === item.id;
            return (
              <li key={item.id}>
                <button
                  type="button"
                  onClick={() => {
                    onChangeTab(item.id);
                    setMobileMenuOpen(false);
                  }}
                  className={`flex w-full items-center justify-between gap-2 rounded-xl px-3.5 py-2.5 text-left text-sm font-medium transition ${
                    active
                      ? `${navActiveAccent[role]} shadow-xs`
                      : role === "parent"
                        ? "text-[#6E655C] hover:bg-[#F4EFE6] hover:text-[#2D2620]"
                        : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                  }`}
                >
                  <span className="flex min-w-0 items-center gap-2.5">
                    {item.icon}
                    <span className="truncate">{item.label}</span>
                  </span>
                  {typeof item.badgeCount === "number" && item.badgeCount > 0 && (
                    <span
                      data-testid={`nav-badge-${item.id}`}
                      className="inline-flex min-w-[20px] shrink-0 items-center justify-center rounded-full bg-rose-500 px-1.5 py-0.5 text-[10px] font-bold leading-none text-white tabular-nums"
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

      {/* Mobile Drawer Footer Utilities (Appearance + Account Security + Sign Out) */}
      <div className="space-y-2 border-t border-slate-200 pt-3 lg:hidden">
        <div className="flex items-center justify-between px-1">
          <span className="text-xs font-medium text-slate-500">{t.theme.label}</span>
          <div
            role="group"
            aria-label={t.theme.label}
            className="inline-flex items-center rounded-full border border-slate-200 bg-slate-100/90 p-0.5"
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
                    active ? `bg-white shadow-xs ${activeClass}` : "text-slate-400"
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                </button>
              );
            })}
          </div>
        </div>

        {!authUser.isDemo && onOpenChangePassword && (
          <button
            type="button"
            onClick={() => {
              setMobileMenuOpen(false);
              onOpenChangePassword();
            }}
            className="flex w-full items-center gap-2 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            <KeyRound className="h-4 w-4 text-slate-500" />
            <span>{t.auth.accountSecurityButton}</span>
          </button>
        )}

        <button
          type="button"
          onClick={() => {
            setMobileMenuOpen(false);
            onSignOut();
          }}
          className="flex w-full items-center gap-2 rounded-xl border border-rose-200 bg-rose-50/70 px-3.5 py-2 text-xs font-medium text-rose-700 hover:bg-rose-100"
        >
          <LogOut className="h-4 w-4" />
          <span>{t.auth.signOut}</span>
        </button>
      </div>
    </div>
  );

  return (
    <div
      className={`min-h-screen text-slate-900 ${
        role === "parent" ? "bg-[var(--surface-canvas)]" : "bg-slate-50"
      }`}
    >
      {/* Top Navigation Bar */}
      <header className="sticky top-0 z-30 border-b border-slate-200 bg-white/95 backdrop-blur-sm">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-2 px-3 py-2.5 sm:gap-3 sm:px-6 sm:py-3">
          <div className="flex min-w-0 items-center gap-2 sm:gap-3">
            <button
              type="button"
              onClick={() => setMobileMenuOpen((v) => !v)}
              className="shrink-0 rounded-lg p-2 text-slate-600 hover:bg-slate-100 lg:hidden"
              aria-label={mobileMenuOpen ? t.common.closeMenu : t.common.toggleMenu}
              aria-expanded={mobileMenuOpen}
              aria-controls="mobile-nav-drawer"
            >
              {mobileMenuOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
            </button>

            <div className="flex min-w-0 items-center gap-2 sm:gap-2.5">
              <div
                className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br ${roleBrandGradient[role]} text-white shadow-sm sm:h-9 sm:w-9`}
              >
                {role === "teacher" && <School className="h-4 w-4 sm:h-5 sm:w-5" />}
                {role === "student" && <GraduationCap className="h-4 w-4 sm:h-5 sm:w-5" />}
                {role === "parent" && <HeartHandshake className="h-4 w-4 sm:h-5 sm:w-5" />}
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="truncate text-sm font-bold tracking-tight text-slate-900 sm:text-base">
                    {t.brand.name}
                  </span>
                  <span className={`hidden shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold sm:inline-block ${roleSoftBadge[role]}`}>
                    {t.brand.k12Badge}
                  </span>
                </div>
                <p className="hidden truncate text-xs text-slate-500 xl:block">{t.brand.subtitle}</p>
              </div>
            </div>
          </div>

          {/* Demo Persona Switcher (shown in Demo Mode) or Active Role Pill */}
          {authUser.isDemo ? (
            <div
              className="hidden shrink-0 items-center rounded-xl border border-slate-200 bg-slate-100/80 p-1 md:flex"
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
                    className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium whitespace-nowrap transition lg:text-sm ${
                      active
                        ? `${roleAccent[item]} shadow-xs`
                        : "text-slate-600 hover:text-slate-900"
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
            <div className="hidden min-w-0 items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-semibold text-slate-700 md:flex">
              <span className={`inline-flex shrink-0 items-center gap-1 rounded-lg px-2 py-0.5 text-xs ${roleAccent[role]}`}>
                {t.roles[role]}
              </span>
              <span className="truncate text-slate-500">{authUser.email}</span>
            </div>
          )}

          {/* Right Controls: Scoped AI Button (Teacher only) + Theme + Locale + Security + Sign Out */}
          <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
            {role === "teacher" && (
              <button
                type="button"
                onClick={onOpenAIModal}
                title={t.ai.friendlyEngineName}
                aria-label={t.ai.friendlyEngineName}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium whitespace-nowrap text-slate-700 shadow-2xs transition hover:border-indigo-300 hover:bg-indigo-50/40 sm:px-3"
              >
                {providerIsReady && <span className="h-2 w-2 rounded-full bg-emerald-500" />}
                <Sparkles className="h-3.5 w-3.5 text-indigo-600" />
                <span className="hidden sm:inline">{t.ai.friendlyEngineName}</span>
              </button>
            )}

            {/* Desktop Appearance Toggle */}
            <div
              role="group"
              aria-label={t.theme.label}
              className="hidden shrink-0 items-center rounded-xl border border-slate-200 bg-slate-100/80 p-0.5 lg:inline-flex"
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
                    className={`flex h-7 w-7 items-center justify-center rounded-lg transition ${
                      active
                        ? `bg-white shadow-2xs ${activeClass}`
                        : "text-slate-500 hover:text-slate-800"
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5" />
                  </button>
                );
              })}
            </div>

            {/* Compact Single-Line Language Switcher */}
            <div
              className="inline-flex shrink-0 items-center rounded-xl border border-slate-200 bg-slate-100/80 p-0.5 text-xs font-medium whitespace-nowrap"
              aria-label={t.locale.label}
            >
              <Globe className="mx-1.5 hidden h-3.5 w-3.5 text-slate-500 sm:block" />
              <button
                type="button"
                onClick={() => setLocale("zh-CN")}
                className={`rounded-lg px-2 py-1 whitespace-nowrap transition sm:px-2.5 ${
                  locale === "zh-CN"
                    ? "bg-white text-slate-900 shadow-2xs"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                {t.locale.zhCN}
              </button>
              <button
                type="button"
                onClick={() => setLocale("en")}
                className={`rounded-lg px-2 py-1 whitespace-nowrap transition sm:px-2.5 ${
                  locale === "en"
                    ? "bg-white text-slate-900 shadow-2xs"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                {t.locale.en}
              </button>
            </div>

            {/* Non-demo Account Security Button */}
            {!authUser.isDemo && onOpenChangePassword && (
              <button
                type="button"
                onClick={onOpenChangePassword}
                title={t.auth.accountSecurityButton}
                aria-label={t.auth.accountSecurityButton}
                className="hidden shrink-0 items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium whitespace-nowrap text-slate-600 transition hover:border-indigo-200 hover:bg-indigo-50 hover:text-indigo-700 sm:inline-flex"
              >
                <KeyRound className="h-3.5 w-3.5" />
                <span className="hidden lg:inline">{t.auth.accountSecurityButton}</span>
              </button>
            )}

            <button
              type="button"
              onClick={onSignOut}
              title={t.auth.signOut}
              aria-label={t.auth.signOut}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-2 py-1.5 text-xs font-medium whitespace-nowrap text-slate-600 transition hover:border-rose-200 hover:bg-rose-50 hover:text-rose-700 sm:px-2.5"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">{t.auth.signOut}</span>
            </button>
          </div>
        </div>

        {/* Mobile Demo Persona Switcher */}
        {authUser.isDemo && (
          <div className="flex items-center justify-center gap-1 border-t border-slate-100 bg-slate-50/80 px-3 py-2 md:hidden">
            {(["teacher", "student", "parent"] as const).map((item) => {
              const active = role === item;
              return (
                <button
                  key={item}
                  type="button"
                  onClick={() => onSwitchDemoRole(item)}
                  className={`flex-1 rounded-lg px-2.5 py-1.5 text-xs font-medium whitespace-nowrap transition ${
                    active ? roleAccent[item] : "bg-white text-slate-600"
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
          className="fixed inset-0 z-40 bg-slate-900/45 backdrop-blur-xs lg:hidden"
          aria-hidden="true"
          onClick={() => setMobileMenuOpen(false)}
        />
      )}

      {/* Main Layout */}
      <div className="mx-auto flex max-w-7xl flex-col gap-6 px-4 py-5 sm:px-6 sm:py-6 lg:flex-row">
        {/* Mobile Overlay Drawer / Desktop Static Sidebar */}
        <aside
          id="mobile-nav-drawer"
          className={`${
            mobileMenuOpen
              ? "fixed inset-y-0 left-0 z-50 block w-72 max-w-[85vw] overflow-y-auto bg-slate-50 p-4 shadow-2xl"
              : "hidden"
          } shrink-0 lg:static lg:z-auto lg:block lg:w-64 lg:overflow-visible lg:bg-transparent lg:p-0 lg:shadow-none`}
        >
          <div className="mb-3 flex items-center justify-between lg:hidden">
            <span className="text-sm font-bold text-slate-900">{t.brand.name}</span>
            <button
              type="button"
              onClick={() => setMobileMenuOpen(false)}
              aria-label={t.common.closeMenu}
              className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-200/70"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          <div className="lg:sticky lg:top-24">{sidebarContent}</div>
        </aside>

        {/* Workspace Content */}
        <main className="min-w-0 flex-1">{children}</main>
      </div>
    </div>
  );
}
