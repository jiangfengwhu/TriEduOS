import {
  BookOpen,
  Calendar,
  ClipboardCheck,
  Database,
  Globe,
  GraduationCap,
  HeartHandshake,
  LayoutDashboard,
  Library,
  LogOut,
  Megaphone,
  Menu,
  MessageSquareHeart,
  School,
  Sparkles,
  TrendingUp,
  Users,
  X,
} from "lucide-react";
import { useState, type ReactNode } from "react";
import type {
  AIProvidersResponse,
  AuthUser,
  ClientAISettings,
  WorkspaceDashboardResponse,
  WorkspaceRole,
} from "../../shared/types";
import { useI18n } from "../i18n/context";
import { isBrowserConfigured } from "../lib/ai-settings";

export interface NavItem {
  id: string;
  label: string;
  icon: ReactNode;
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
  children,
}: AppShellProps) {
  const { locale, setLocale, t, pick } = useI18n();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const selectedProvider = aiSettings.activeProvider;

  const navItems: NavItem[] =
    role === "teacher"
      ? [
          { id: "overview", label: t.nav.teacher.overview, icon: <LayoutDashboard className="h-4 w-4" /> },
          { id: "textbooks", label: t.nav.teacher.textbooks, icon: <Library className="h-4 w-4" /> },
          { id: "lesson-prep", label: t.nav.teacher.lessonPrep, icon: <BookOpen className="h-4 w-4" /> },
          { id: "classes", label: t.nav.teacher.classes, icon: <Users className="h-4 w-4" /> },
          { id: "grading", label: t.nav.teacher.grading, icon: <ClipboardCheck className="h-4 w-4" /> },
          { id: "admin", label: t.nav.teacher.admin, icon: <Megaphone className="h-4 w-4" /> },
          { id: "messages", label: t.nav.teacher.messages, icon: <MessageSquareHeart className="h-4 w-4" /> },
        ]
      : role === "student"
        ? [
            { id: "overview", label: t.nav.student.overview, icon: <Calendar className="h-4 w-4" /> },
            { id: "textbooks", label: t.nav.student.textbooks, icon: <Library className="h-4 w-4" /> },
            { id: "homework", label: t.nav.student.homework, icon: <ClipboardCheck className="h-4 w-4" /> },
            { id: "mistakes", label: t.nav.student.mistakes, icon: <BookOpen className="h-4 w-4" /> },
            { id: "ai-tutor", label: t.nav.student.aiTutor, icon: <Sparkles className="h-4 w-4" /> },
            { id: "progress", label: t.nav.student.progress, icon: <TrendingUp className="h-4 w-4" /> },
          ]
        : [
            { id: "overview", label: t.nav.parent.overview, icon: <TrendingUp className="h-4 w-4" /> },
            { id: "textbooks", label: t.nav.parent.textbooks, icon: <Library className="h-4 w-4" /> },
            { id: "weekly-reports", label: t.nav.parent.weeklyReports, icon: <Sparkles className="h-4 w-4" /> },
            { id: "attendance", label: t.nav.parent.attendanceNotices, icon: <Calendar className="h-4 w-4" /> },
            { id: "communication", label: t.nav.parent.communication, icon: <MessageSquareHeart className="h-4 w-4" /> },
          ];

  const roleAccent: Record<WorkspaceRole, string> = {
    teacher: "bg-indigo-600 text-white",
    student: "bg-emerald-600 text-white",
    parent: "bg-amber-600 text-white",
  };

  const activeProviderObj = providersData?.providers.find((p) => p.id === selectedProvider);
  const providerIsReady =
    Boolean(activeProviderObj?.configured) || isBrowserConfigured(selectedProvider, aiSettings);

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      {/* Top Navigation Bar */}
      <header className="sticky top-0 z-30 border-b border-slate-200 bg-white/95 backdrop-blur-sm">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setMobileMenuOpen((v) => !v)}
              className="rounded-lg p-2 text-slate-600 hover:bg-slate-100 lg:hidden"
              aria-label="Toggle Menu"
            >
              {mobileMenuOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
            </button>

            <div className="flex items-center gap-2.5">
              <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-indigo-600 to-sky-500 text-white shadow-sm">
                <School className="h-5 w-5" />
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <span className="text-base font-bold tracking-tight text-slate-900">
                    {t.brand.name}
                  </span>
                  <span className="hidden rounded-full bg-indigo-50 px-2 py-0.5 text-[11px] font-semibold text-indigo-700 sm:inline-block">
                    {t.brand.k12Badge}
                  </span>
                </div>
                <p className="hidden text-xs text-slate-500 md:block">{t.brand.subtitle}</p>
              </div>
            </div>
          </div>

          {/* Demo Persona Switcher (shown in Demo Mode) or Active Role Pill */}
          {authUser.isDemo ? (
            <div
              className="hidden items-center rounded-xl border border-slate-200 bg-slate-100/80 p-1 md:flex"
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
                    className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-sm font-medium transition ${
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
            <div className="hidden items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-semibold text-slate-700 md:flex">
              <span className={`inline-flex items-center gap-1 rounded-lg px-2 py-0.5 text-xs ${roleAccent[role]}`}>
                {t.roles[role]}
              </span>
              <span className="text-slate-500">{authUser.email}</span>
            </div>
          )}

          {/* Right Controls: AI Provider Status + Locale Switcher + Sign Out */}
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onOpenAIModal}
              className="inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 shadow-2xs transition hover:border-indigo-300 hover:bg-indigo-50/40"
            >
              <span
                className={`h-2 w-2 rounded-full ${
                  providerIsReady ? "bg-emerald-500" : "bg-amber-500"
                }`}
              />
              <Sparkles className="h-3.5 w-3.5 text-indigo-600" />
              <span className="hidden sm:inline">{t.ai.statusButton}:</span>
              <code className="font-mono text-indigo-700">{selectedProvider}</code>
            </button>

            <div
              className="inline-flex items-center rounded-xl border border-slate-200 bg-slate-100/80 p-0.5 text-xs font-medium"
              aria-label={t.locale.label}
            >
              <Globe className="mx-1.5 hidden h-3.5 w-3.5 text-slate-500 sm:block" />
              <button
                type="button"
                onClick={() => setLocale("zh-CN")}
                className={`rounded-lg px-2.5 py-1 transition ${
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
                className={`rounded-lg px-2.5 py-1 transition ${
                  locale === "en"
                    ? "bg-white text-slate-900 shadow-2xs"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                {t.locale.en}
              </button>
            </div>

            <button
              type="button"
              onClick={onSignOut}
              title={t.auth.signOut}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-600 transition hover:border-rose-200 hover:bg-rose-50 hover:text-rose-700"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">{t.auth.signOut}</span>
            </button>
          </div>
        </div>

        {/* Mobile Demo Persona Switcher */}
        {authUser.isDemo && (
          <div className="flex items-center justify-center gap-1 border-t border-slate-100 bg-slate-50/80 px-4 py-2 md:hidden">
            {(["teacher", "student", "parent"] as const).map((item) => {
              const active = role === item;
              return (
                <button
                  key={item}
                  type="button"
                  onClick={() => onSwitchDemoRole(item)}
                  className={`flex-1 rounded-lg px-3 py-1.5 text-xs font-medium transition ${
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

      {/* Main Layout */}
      <div className="mx-auto flex max-w-7xl gap-6 px-4 py-6 sm:px-6">
        {/* Sidebar */}
        <aside
          className={`${
            mobileMenuOpen ? "block" : "hidden"
          } w-full shrink-0 lg:block lg:w-64`}
        >
          <div className="sticky top-24 space-y-4">
            {/* School & Persona Card */}
            <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-2xs">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-[11px] font-semibold text-slate-600">
                    {t.roles[role]}
                  </span>
                  {authUser.isDemo && (
                    <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-semibold text-amber-800">
                      {t.auth.demoBadge}
                    </span>
                  )}
                </div>
                <span className="text-[11px] font-mono text-slate-400">
                  {t.brand.domainLabel}
                </span>
              </div>
              <p className="mt-2.5 text-sm font-semibold text-slate-900">
                {dashboard
                  ? pick(dashboard.currentUser.displayName, dashboard.currentUser.displayNameEn)
                  : t.roles[role]}
              </p>
              <p className="mt-0.5 text-xs text-slate-500">
                {dashboard
                  ? pick(dashboard.school.name, dashboard.school.nameEn)
                  : t.brand.subtitle}
              </p>
              {dashboard?.currentUser.className && (
                <p className="mt-2 inline-block rounded-lg bg-slate-50 px-2.5 py-1 text-xs font-medium text-slate-600">
                  {pick(
                    dashboard.currentUser.className,
                    dashboard.currentUser.classNameEn ?? dashboard.currentUser.className,
                  )}
                </p>
              )}
            </div>

            {/* Role Navigation */}
            <nav className="rounded-2xl border border-slate-200 bg-white p-2 shadow-2xs">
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
                        className={`flex w-full items-center gap-2.5 rounded-xl px-3.5 py-2.5 text-sm font-medium transition ${
                          active
                            ? "bg-slate-900 text-white"
                            : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                        }`}
                      >
                        {item.icon}
                        <span>{item.label}</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </nav>

            {/* Infrastructure Status Pill */}
            <div className="rounded-2xl border border-slate-200 bg-white p-3.5 text-xs text-slate-500 shadow-2xs">
              <div className="flex items-center gap-2 font-medium text-slate-700">
                <Database className="h-3.5 w-3.5 text-indigo-600" />
                <span>
                  {dashboard?.dataSource === "d1"
                    ? t.common.dataSourceD1
                    : t.common.dataSourceFallback}
                </span>
              </div>
              <p className="mt-1 text-[11px] text-slate-400">{t.brand.phaseBadge}</p>
            </div>
          </div>
        </aside>

        {/* Workspace Content */}
        <main className="min-w-0 flex-1">{children}</main>
      </div>
    </div>
  );
}
