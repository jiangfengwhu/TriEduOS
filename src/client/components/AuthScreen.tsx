import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  BarChart3,
  BookOpen,
  CheckCircle2,
  ChevronRight,
  Eye,
  EyeOff,
  Globe,
  GraduationCap,
  HeartHandshake,
  KeyRound,
  Lightbulb,
  Lock,
  Mail,
  Moon,
  School,
  Sparkles,
  Sun,
  User,
  UserPlus,
} from "lucide-react";
import { useEffect, useId, useState, type SubmitEvent } from "react";
import type { AuthUser, WorkspaceRole } from "../../shared/types";
import { useI18n } from "../i18n/context";
import {
  classifyForgotPasswordError,
  extractResetTokenFromLocation,
  stripResetTokenFromURL,
} from "../lib/account-recovery";
import {
  getAuthRecoveryStatus,
  loginAccount,
  loginDemoAccount,
  registerAccount,
  requestPasswordResetApi,
  resetPasswordApi,
} from "../lib/api";
import { getLocalizedErrorMessage } from "../lib/errors";
import { cn } from "../lib/utils";
import { useTheme, type AppearanceTheme } from "../theme/context";
import { AnimatedGridPattern } from "./magicui/AnimatedGridPattern";
import { BlurFade } from "./magicui/BlurFade";
import { BorderBeam } from "./magicui/BorderBeam";
import { DotPattern } from "./magicui/DotPattern";
import { Badge } from "./ui/Badge";
import { Button } from "./ui/Button";
import { Input } from "./ui/Input";
import { Label } from "./ui/Label";
import { SegmentedControl } from "./ui/Tabs";

interface AuthScreenProps {
  onAuthenticated: (user: AuthUser) => void;
  sessionExpired?: boolean;
  onDismissSessionExpired?: () => void;
}

type AuthViewMode = "login" | "register" | "forgot" | "reset";

function getInitialResetToken(): string {
  if (typeof window === "undefined") return "";
  return extractResetTokenFromLocation(window.location);
}

export function AuthScreen({
  onAuthenticated,
  sessionExpired = false,
  onDismissSessionExpired,
}: AuthScreenProps) {
  const { locale, setLocale, t } = useI18n();
  const { theme, setTheme } = useTheme();

  const initialResetToken = getInitialResetToken();
  const [mode, setMode] = useState<AuthViewMode>(initialResetToken ? "reset" : "login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [displayName, setDisplayName] = useState("");
  const [role, setRole] = useState<WorkspaceRole>("teacher");
  const [previewRole, setPreviewRole] = useState<WorkspaceRole | null>(null);
  const [registerConfirmPassword, setRegisterConfirmPassword] = useState("");

  // Password recovery state
  const [resetToken, setResetToken] = useState(initialResetToken);
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [infoNotice, setInfoNotice] = useState<string | null>(null);
  const [warningNotice, setWarningNotice] = useState<string | null>(null);
  const [emailResetEnabled, setEmailResetEnabled] = useState<boolean | null>(null);
  const [demoLoginEnabled, setDemoLoginEnabled] = useState<boolean>(true);

  const [submitting, setSubmitting] = useState(false);
  const [demoLoading, setDemoLoading] = useState<WorkspaceRole | null>(null);
  const [error, setError] = useState<string | null>(null);

  const displayNameId = useId();
  const emailId = useId();
  const passwordId = useId();
  const registerConfirmPasswordId = useId();
  const forgotEmailId = useId();
  const resetTokenId = useId();
  const newPasswordId = useId();
  const confirmPasswordId = useId();

  const activeVisualRole: WorkspaceRole = previewRole ?? role;

  useEffect(() => {
    if (typeof document !== "undefined") {
      document.documentElement.dataset.role = activeVisualRole;
    }
  }, [activeVisualRole]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const cleaned = stripResetTokenFromURL(window.location.href);
    if (cleaned !== null) {
      window.history.replaceState({}, "", cleaned);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    void getAuthRecoveryStatus()
      .then((res) => {
        if (!cancelled) {
          setEmailResetEnabled(res.emailResetEnabled);
          if (typeof res.demoLoginEnabled === "boolean") {
            setDemoLoginEnabled(res.demoLoginEnabled);
          }
        }
      })
      .catch(() => {
        // Keep defaults so form submission remains available and server error code governs UI state.
      });
    return () => {
      cancelled = true;
    };
  }, []);

  function switchMode(next: AuthViewMode) {
    setMode(next);
    setError(null);
    setInfoNotice(null);
    setWarningNotice(null);
  }

  async function handleSubmit(e: SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    setInfoNotice(null);
    if (mode === "register") {
      if (password.length < 8) {
        setError(t.errors.WEAK_PASSWORD);
        return;
      }
      if (password !== registerConfirmPassword) {
        setError(t.auth.passwordMismatch);
        return;
      }
    }
    setSubmitting(true);
    try {
      const res =
        mode === "login"
          ? await loginAccount({ email, password })
          : await registerAccount({
              email,
              password,
              displayName,
              role,
              preferredLocale: locale,
            });
      onAuthenticated(res.user);
    } catch (err) {
      setError(getLocalizedErrorMessage(err, t, t.auth.authErrorDefault));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleForgotSubmit(e: SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    setInfoNotice(null);
    setWarningNotice(null);
    setSubmitting(true);
    try {
      await requestPasswordResetApi(email);
      setInfoNotice(t.auth.forgotPasswordSent);
    } catch (err) {
      const classified = classifyForgotPasswordError(err, t);
      if (classified.kind === "degraded") {
        setWarningNotice(classified.message);
        if (classified.code === "MAIL_SERVICE_UNCONFIGURED") {
          setEmailResetEnabled(false);
        }
      } else {
        setError(classified.message);
      }
    } finally {
      setSubmitting(false);
    }
  }

  async function handleResetSubmit(e: SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    setInfoNotice(null);
    if (newPassword.length < 8) {
      setError(t.errors.WEAK_PASSWORD);
      return;
    }
    if (newPassword !== confirmPassword) {
      setError(t.auth.passwordMismatch);
      return;
    }
    setSubmitting(true);
    try {
      await resetPasswordApi({ token: resetToken, newPassword });
      setResetToken("");
      setNewPassword("");
      setConfirmPassword("");
      if (typeof window !== "undefined") {
        const cleaned = stripResetTokenFromURL(window.location.href);
        if (cleaned !== null) {
          window.history.replaceState({}, "", cleaned);
        }
      }
      setMode("login");
      setInfoNotice(t.auth.resetPasswordSuccess);
    } catch (err) {
      setError(getLocalizedErrorMessage(err, t));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleDemoLogin(targetRole: WorkspaceRole) {
    setError(null);
    setInfoNotice(null);
    setDemoLoading(targetRole);
    try {
      const res = await loginDemoAccount(targetRole);
      onAuthenticated(res.user);
    } catch (err) {
      setError(getLocalizedErrorMessage(err, t, t.auth.authErrorDefault));
    } finally {
      setDemoLoading(null);
    }
  }

  const themeOptions: Array<{
    id: AppearanceTheme;
    title: string;
    icon: typeof Sun;
    activeClass: string;
  }> = [
    { id: "light", title: t.theme.light, icon: Sun, activeClass: "text-[var(--tone-warning-ink)]" },
    { id: "eyecare", title: t.theme.eyecare, icon: Eye, activeClass: "text-[var(--tone-warning-ink)]" },
    { id: "dark", title: t.theme.dark, icon: Moon, activeClass: "text-[var(--tone-info-ink)]" },
  ];

  const roleSegmentOptions: Array<{
    value: WorkspaceRole;
    label: string;
    icon: React.ReactNode;
  }> = [
    { value: "teacher", label: t.roles.teacher, icon: <School className="h-3.5 w-3.5 shrink-0" /> },
    { value: "student", label: t.roles.student, icon: <GraduationCap className="h-3.5 w-3.5 shrink-0" /> },
    { value: "parent", label: t.roles.parent, icon: <HeartHandshake className="h-3.5 w-3.5 shrink-0" /> },
  ];

  const demoEntries: Array<{
    role: WorkspaceRole;
    label: string;
    icon: typeof School;
    badgeTone: string;
  }> = [
    {
      role: "teacher",
      label: t.auth.demoTeacherBtn,
      icon: School,
      badgeTone: "bg-indigo-600 text-white",
    },
    {
      role: "student",
      label: t.auth.demoStudentBtn,
      icon: GraduationCap,
      badgeTone: "bg-emerald-700 text-white",
    },
    {
      role: "parent",
      label: t.auth.demoParentBtn,
      icon: HeartHandshake,
      badgeTone: "bg-amber-800 text-white",
    },
  ];

  const renderUtilityControls = (compact = false) => (
    <div className="flex shrink-0 items-center gap-2">
      {/* 3-State Appearance Toggle */}
      <div
        role="group"
        aria-label={t.theme.label}
        className={cn(
          "inline-flex shrink-0 items-center rounded-full border p-0.5",
          compact
            ? "auth-obsidian-badge"
            : "border-[var(--surface-border)] bg-[var(--surface-muted)]",
        )}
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
              className={cn(
                "flex h-7 w-7 items-center justify-center rounded-full transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]",
                active
                  ? compact
                    ? "bg-indigo-600 text-white shadow-xs"
                    : cn("bg-[var(--surface-card)] shadow-xs", activeClass)
                  : compact
                    ? "text-[var(--auth-obsidian-secondary)] hover:text-white"
                    : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]",
              )}
            >
              <Icon className="h-3.5 w-3.5" />
            </button>
          );
        })}
      </div>

      {/* Bilingual Language Switcher */}
      <div
        className={cn(
          "inline-flex shrink-0 items-center gap-1 rounded-full border px-2.5 py-1.5 text-xs whitespace-nowrap",
          compact
            ? "auth-obsidian-badge"
            : "border-[var(--surface-border)] bg-[var(--surface-card)] shadow-2xs",
        )}
        aria-label={t.locale.label}
      >
        <Globe
          className={cn(
            "hidden h-3.5 w-3.5 sm:block",
            compact ? "text-[var(--auth-obsidian-secondary)]" : "text-[var(--ink-secondary)]",
          )}
        />
        <button
          type="button"
          onClick={() => setLocale("zh-CN")}
          className={cn(
            "rounded px-1 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]",
            locale === "zh-CN"
              ? compact
                ? "font-semibold text-white"
                : "font-semibold text-[var(--ink-primary)]"
              : compact
                ? "font-medium text-[var(--auth-obsidian-secondary)] hover:text-white"
                : "font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]",
          )}
        >
          {t.locale.zhCN}
        </button>
        <span
          className={compact ? "text-[var(--auth-obsidian-muted)]" : "text-[var(--surface-border)]"}
          aria-hidden="true"
        >
          |
        </span>
        <button
          type="button"
          onClick={() => setLocale("en")}
          className={cn(
            "rounded px-1 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]",
            locale === "en"
              ? compact
                ? "font-semibold text-white"
                : "font-semibold text-[var(--ink-primary)]"
              : compact
                ? "font-medium text-[var(--auth-obsidian-secondary)] hover:text-white"
                : "font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]",
          )}
        >
          {t.locale.en}
        </button>
      </div>
    </div>
  );

  return (
    <div className="grid min-h-screen w-full grid-cols-1 overflow-x-clip bg-[var(--surface-canvas)] text-[var(--ink-primary)] lg:grid-cols-12">
      {/* =====================================================================
       * Mobile Compact Obsidian Brand Header (< lg)
       * Keeps login form immediately visible above the fold on 390x844
       * =================================================================== */}
      <header
        data-active-role={activeVisualRole}
        className="auth-obsidian-stage sticky top-0 z-30 border-b border-[var(--surface-hairline)] lg:hidden"
      >
        <div className="auth-obsidian-aurora" aria-hidden="true" />
        <div className="relative z-10 flex h-16 items-center justify-between gap-2 px-4">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="auth-indigo-btn flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-white">
              <GraduationCap className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <span className="truncate text-[15px] font-bold tracking-tight text-white">
                  {t.brand.name}
                </span>
                <Badge variant="obsidian" className="hidden px-2 py-0 text-[10px] sm:inline-flex">
                  {t.brand.k12Badge}
                </Badge>
              </div>
              <p className="truncate text-[11px] text-[var(--auth-obsidian-secondary)]">
                {t.brand.subtitle}
              </p>
            </div>
          </div>
          {renderUtilityControls(true)}
        </div>
      </header>

      {/* =====================================================================
       * Desktop Left Panel: Deep Obsidian (#07090F) Brand & 3 Floating Cards
       * =================================================================== */}
      <aside
        data-active-role={activeVisualRole}
        className="auth-obsidian-stage relative hidden flex-col justify-between p-10 lg:col-span-6 lg:flex xl:col-span-7 xl:p-12"
      >
        {/* Subtle Aurora + Animated Micro-Grid + Dot Texture */}
        <div className="auth-obsidian-aurora" aria-hidden="true" />
        <AnimatedGridPattern
          width={44}
          height={44}
          maxOpacity={0.18}
          className="text-[var(--auth-obsidian-grid)] [mask-image:radial-gradient(620px_circle_at_40%_45%,white,transparent)]"
        />
        <DotPattern
          width={22}
          height={22}
          cr={0.9}
          className="text-[var(--auth-obsidian-dots)] opacity-55 [mask-image:radial-gradient(560px_circle_at_30%_25%,white,transparent)]"
        />

        {/* Brand Bar */}
        <div className="relative z-10 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="auth-indigo-btn flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-white">
              <GraduationCap className="h-5 w-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className="text-[17px] font-bold tracking-tight text-white">
                  {t.brand.name}
                </span>
                <Badge variant="obsidian">{t.brand.k12Badge}</Badge>
              </div>
              <p className="text-xs text-[var(--auth-obsidian-secondary)]">{t.brand.subtitle}</p>
            </div>
          </div>

          <Badge variant="obsidian" className="gap-2 px-3 py-1">
            <span className="h-2 w-2 rounded-full bg-emerald-400" aria-hidden="true" />
            <span>{t.brand.engineReadyPill}</span>
          </Badge>
        </div>

        {/* Hero Headline & 3 Floating Product Preview Cards */}
        <div className="relative z-10 my-8 flex flex-col gap-6">
          <BlurFade delay={0.04} yOffset={6}>
            <h1 className="max-w-xl text-3xl leading-[1.18] font-bold tracking-tight text-white xl:text-[38px]">
              {t.auth.welcomeTitle}
              <br />
              <span className="text-[var(--auth-obsidian-secondary)]">
                {t.auth.welcomeTitleLine2}
              </span>
            </h1>
            <p className="mt-3 max-w-lg text-sm leading-relaxed text-[var(--auth-obsidian-secondary)]">
              {t.auth.welcomeSubtitle}
            </p>
          </BlurFade>

          {/* 3 Staggered Floating Glassmorphic Preview Cards */}
          <div
            data-testid="auth-trirole-anchor"
            data-active-role={activeVisualRole}
            className="mt-1 flex max-w-[580px] flex-col gap-3.5"
          >
            {/* Card 1: Teacher AI Lesson Prep */}
            <BlurFade delay={0.1} yOffset={10}>
              <div
                role="button"
                tabIndex={0}
                onClick={() => setRole("teacher")}
                onMouseEnter={() => setPreviewRole("teacher")}
                onMouseLeave={() => setPreviewRole(null)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    setRole("teacher");
                  }
                }}
                className={cn(
                  "auth-obsidian-card cursor-pointer rounded-2xl p-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400",
                  activeVisualRole === "teacher" && "auth-obsidian-card-active",
                )}
              >
                {activeVisualRole === "teacher" && <BorderBeam tone="indigo" duration={7.5} />}
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-start gap-3">
                    <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-indigo-500/20 text-indigo-300 ring-1 ring-indigo-400/30">
                      <Sparkles className="h-4 w-4" />
                    </div>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-semibold text-white">
                          {t.auth.previewTeacherTitle}
                        </span>
                        <span className="auth-obsidian-pill-indigo rounded-full border px-2 py-0.5 text-[10px] font-medium">
                          {t.auth.previewTeacherTag}
                        </span>
                      </div>
                      <p className="mt-1 text-xs text-[var(--auth-obsidian-secondary)]">
                        {t.auth.previewTeacherDetail}
                      </p>
                    </div>
                  </div>
                  <span className="shrink-0 text-[11px] font-semibold text-indigo-300 tabular-nums">
                    98%
                  </span>
                </div>
                <div className="mt-3 flex items-center gap-3">
                  <div className="auth-obsidian-progress-track h-1.5 flex-1 overflow-hidden rounded-full">
                    <div className="h-full w-4/5 rounded-full bg-gradient-to-r from-indigo-400 to-sky-400" />
                  </div>
                  <span className="text-[11px] font-medium text-[var(--auth-obsidian-secondary)]">
                    {t.auth.previewTeacherMetric}
                  </span>
                </div>
              </div>
            </BlurFade>

            {/* Card 2: Student Knowledge Star Map */}
            <BlurFade delay={0.18} yOffset={10}>
              <div
                role="button"
                tabIndex={0}
                onClick={() => setRole("student")}
                onMouseEnter={() => setPreviewRole("student")}
                onMouseLeave={() => setPreviewRole(null)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    setRole("student");
                  }
                }}
                className={cn(
                  "auth-obsidian-card cursor-pointer rounded-2xl p-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 xl:ml-6",
                  activeVisualRole === "student" && "auth-obsidian-card-active",
                )}
              >
                {activeVisualRole === "student" && <BorderBeam tone="emerald" duration={7.5} />}
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-start gap-3">
                    <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-emerald-500/20 text-emerald-300 ring-1 ring-emerald-400/30">
                      <Lightbulb className="h-4 w-4" />
                    </div>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-semibold text-white">
                          {t.auth.previewStudentTitle}
                        </span>
                        <span className="auth-obsidian-pill-emerald rounded-full border px-2 py-0.5 text-[10px] font-medium">
                          {t.auth.previewStudentTag}
                        </span>
                      </div>
                      <p className="mt-1 text-xs text-[var(--auth-obsidian-secondary)]">
                        {t.auth.previewStudentDetail}
                      </p>
                      <p className="mt-1.5 text-[11px] font-medium text-emerald-300">
                        {t.auth.previewStudentMetric}
                      </p>
                    </div>
                  </div>
                  {/* Mini Knowledge Star Map Constellation SVG */}
                  <svg
                    viewBox="0 0 88 52"
                    fill="none"
                    aria-hidden="true"
                    className="h-12 w-20 shrink-0 text-emerald-300"
                  >
                    <path
                      d="M12 36 L34 18 L56 26 L76 12 M34 18 L48 42 L76 34"
                      stroke="currentColor"
                      strokeOpacity="0.45"
                      strokeWidth="1.25"
                    />
                    <circle cx="12" cy="36" r="3" fill="currentColor" fillOpacity="0.85" />
                    <circle cx="34" cy="18" r="4" fill="currentColor" />
                    <circle cx="56" cy="26" r="3.5" fill="currentColor" fillOpacity="0.9" />
                    <circle cx="76" cy="12" r="3" fill="currentColor" fillOpacity="0.85" />
                    <circle cx="48" cy="42" r="2.5" fill="currentColor" fillOpacity="0.55" />
                    <circle cx="76" cy="34" r="2.5" fill="currentColor" fillOpacity="0.55" />
                  </svg>
                </div>
              </div>
            </BlurFade>

            {/* Card 3: Parent Growth Weekly Report */}
            <BlurFade delay={0.26} yOffset={10}>
              <div
                role="button"
                tabIndex={0}
                onClick={() => setRole("parent")}
                onMouseEnter={() => setPreviewRole("parent")}
                onMouseLeave={() => setPreviewRole(null)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    setRole("parent");
                  }
                }}
                className={cn(
                  "auth-obsidian-card cursor-pointer rounded-2xl p-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 xl:ml-2",
                  activeVisualRole === "parent" && "auth-obsidian-card-active",
                )}
              >
                {activeVisualRole === "parent" && <BorderBeam tone="amber" duration={7.5} />}
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-start gap-3">
                    <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-amber-500/20 text-amber-300 ring-1 ring-amber-400/30">
                      <BarChart3 className="h-4 w-4" />
                    </div>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-semibold text-white">
                          {t.auth.previewParentTitle}
                        </span>
                        <span className="auth-obsidian-pill-amber rounded-full border px-2 py-0.5 text-[10px] font-medium">
                          {t.auth.previewParentTag}
                        </span>
                      </div>
                      <p className="mt-1 text-xs text-[var(--auth-obsidian-secondary)]">
                        {t.auth.previewParentDetail}
                      </p>
                      <p className="mt-1.5 text-[11px] font-medium text-amber-300">
                        {t.auth.previewParentMetric}
                      </p>
                    </div>
                  </div>
                  {/* Gentle Weekly Focus Sparkline Bars */}
                  <div className="flex h-11 shrink-0 items-end gap-1.5" aria-hidden="true">
                    <span className="h-4 w-2 rounded-full bg-amber-400/35" />
                    <span className="h-6 w-2 rounded-full bg-amber-400/50" />
                    <span className="h-5 w-2 rounded-full bg-amber-400/60" />
                    <span className="h-8 w-2 rounded-full bg-amber-400/80" />
                    <span className="h-10 w-2 rounded-full bg-amber-300" />
                  </div>
                </div>
              </div>
            </BlurFade>
          </div>
        </div>

        {/* Bottom Value Pillars */}
        <div className="relative z-10 flex flex-wrap items-center gap-x-6 gap-y-2 text-xs text-[var(--auth-obsidian-secondary)]">
          <div className="inline-flex items-center gap-1.5">
            <BookOpen className="h-3.5 w-3.5 text-indigo-300" />
            <span>{t.brand.highlightTeacher}</span>
          </div>
          <div className="inline-flex items-center gap-1.5">
            <Lightbulb className="h-3.5 w-3.5 text-emerald-300" />
            <span>{t.brand.highlightStudent}</span>
          </div>
          <div className="inline-flex items-center gap-1.5">
            <BarChart3 className="h-3.5 w-3.5 text-amber-300" />
            <span>{t.brand.highlightParent}</span>
          </div>
        </div>
      </aside>

      {/* =====================================================================
       * Right Panel: High-Craft Floating Login Card
       * =================================================================== */}
      <main className="k12-auth-canvas flex flex-1 flex-col justify-between px-4 py-5 sm:px-6 lg:col-span-6 lg:px-10 lg:py-8 xl:col-span-5">
        {/* Desktop Top Utility Controls */}
        <div className="hidden items-center justify-end lg:flex">
          {renderUtilityControls(false)}
        </div>

        <div className="mx-auto flex w-full max-w-[440px] flex-1 flex-col justify-center py-2 sm:py-4">
          <BlurFade delay={0.05} yOffset={8}>
            <div className="auth-floating-card rounded-2xl p-5 sm:p-7">
              {sessionExpired && (
                <div
                  role="alert"
                  className="mb-4 flex items-start justify-between gap-2 rounded-xl border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] px-3.5 py-2.5 text-xs text-[var(--tone-warning-ink)]"
                >
                  <div className="flex items-start gap-2">
                    <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                    <span>{t.auth.sessionExpiredBanner}</span>
                  </div>
                  {onDismissSessionExpired && (
                    <button
                      type="button"
                      onClick={onDismissSessionExpired}
                      className="shrink-0 rounded font-semibold hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                    >
                      {t.common.dismiss}
                    </button>
                  )}
                </div>
              )}

              {(mode === "login" || mode === "register") && (
                <>
                  {/* Card Heading */}
                  <div className="mb-5">
                    <h2 className="text-lg font-bold tracking-tight text-[var(--ink-primary)] sm:text-xl">
                      {mode === "login" ? t.auth.signInTab : t.auth.registerTab}
                    </h2>
                    <p className="mt-1 text-xs text-[var(--ink-secondary)]">
                      {t.brand.subtitle}
                    </p>
                  </div>

                  {/* Tri-Role Segmented Switcher (Teacher / Student / Parent) */}
                  <div className="mb-4">
                    <span className="mb-1.5 block text-[11px] font-semibold tracking-tight text-[var(--ink-secondary)]">
                      {mode === "register"
                        ? t.auth.selectRoleLabel
                        : t.auth.rolePerspectiveLabel}
                    </span>
                    <SegmentedControl
                      value={role}
                      onValueChange={setRole}
                      options={roleSegmentOptions}
                      ariaLabel={
                        mode === "register"
                          ? t.auth.selectRoleLabel
                          : t.auth.rolePerspectiveLabel
                      }
                      size="sm"
                    />
                  </div>

                  {/* Sign In / Register Tab Switcher */}
                  <div
                    role="tablist"
                    className="relative mb-5 grid grid-cols-2 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] p-1 text-sm font-medium"
                  >
                    <span
                      aria-hidden="true"
                      className={cn(
                        "pointer-events-none absolute top-1 bottom-1 left-1 w-[calc(50%-0.25rem)] rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] shadow-xs transition-transform duration-200 ease-out",
                        mode === "register" ? "translate-x-full" : "translate-x-0",
                      )}
                    />
                    <button
                      type="button"
                      role="tab"
                      aria-selected={mode === "login"}
                      onClick={() => switchMode("login")}
                      className={cn(
                        "relative z-10 inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-lg px-3 py-2 text-[13px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]",
                        mode === "login"
                          ? "font-semibold text-[var(--ink-primary)]"
                          : "font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]",
                      )}
                    >
                      <KeyRound
                        className={cn(
                          "h-3.5 w-3.5 shrink-0",
                          mode === "login" ? "text-[var(--role-primary)]" : "",
                        )}
                      />
                      <span>{t.auth.signInTab}</span>
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={mode === "register"}
                      onClick={() => switchMode("register")}
                      className={cn(
                        "relative z-10 inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-lg px-3 py-2 text-[13px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]",
                        mode === "register"
                          ? "font-semibold text-[var(--ink-primary)]"
                          : "font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]",
                      )}
                    >
                      <UserPlus
                        className={cn(
                          "h-3.5 w-3.5 shrink-0",
                          mode === "register" ? "text-[var(--role-primary)]" : "",
                        )}
                      />
                      <span>{t.auth.registerTab}</span>
                    </button>
                  </div>

                  {/* Login / Register Form */}
                  <form onSubmit={handleSubmit} className="space-y-3.5">
                    {mode === "register" && (
                      <div>
                        <Label htmlFor={displayNameId} className="mb-1.5">
                          {t.auth.displayNameLabel}
                        </Label>
                        <Input
                          id={displayNameId}
                          type="text"
                          required
                          autoComplete="name"
                          value={displayName}
                          onChange={(e) => setDisplayName(e.target.value)}
                          placeholder={t.auth.displayNamePlaceholder}
                          leadingIcon={<User className="h-4 w-4" />}
                        />
                      </div>
                    )}

                    <div>
                      <Label htmlFor={emailId} className="mb-1.5">
                        {t.auth.emailLabel}
                      </Label>
                      <Input
                        id={emailId}
                        type="email"
                        required
                        autoComplete="email"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        placeholder={t.auth.emailPlaceholder}
                        leadingIcon={<Mail className="h-4 w-4" />}
                      />
                    </div>

                    <div>
                      <div className="mb-1.5 flex items-center justify-between">
                        <Label htmlFor={passwordId}>{t.auth.passwordLabel}</Label>
                        {mode === "login" && (
                          <button
                            type="button"
                            onClick={() => switchMode("forgot")}
                            className="rounded text-xs font-medium text-[var(--role-soft-ink)] transition hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                          >
                            {t.auth.forgotPasswordLink}
                          </button>
                        )}
                      </div>
                      <Input
                        id={passwordId}
                        type={showPassword ? "text" : "password"}
                        required
                        minLength={8}
                        autoComplete={mode === "login" ? "current-password" : "new-password"}
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        placeholder={t.auth.passwordPlaceholder}
                        leadingIcon={<Lock className="h-4 w-4" />}
                        trailingSlot={
                          <button
                            type="button"
                            onClick={() => setShowPassword((v) => !v)}
                            aria-label={showPassword ? t.auth.hidePassword : t.auth.showPassword}
                            className="flex h-full items-center rounded-r-xl px-3 text-[var(--ink-muted)] transition hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                          >
                            {showPassword ? (
                              <EyeOff className="h-4 w-4" />
                            ) : (
                              <Eye className="h-4 w-4" />
                            )}
                          </button>
                        }
                      />
                      {mode === "register" && (
                        <p className="mt-1.5 text-[11px] text-[var(--ink-muted)]">
                          {t.auth.passwordMinLengthHint}
                        </p>
                      )}
                    </div>

                    {mode === "register" && (
                      <div>
                        <Label htmlFor={registerConfirmPasswordId} className="mb-1.5">
                          {t.auth.confirmPasswordLabel}
                        </Label>
                        <Input
                          id={registerConfirmPasswordId}
                          type={showPassword ? "text" : "password"}
                          required
                          minLength={8}
                          autoComplete="new-password"
                          value={registerConfirmPassword}
                          onChange={(e) => setRegisterConfirmPassword(e.target.value)}
                          placeholder={t.auth.confirmPasswordPlaceholder}
                          leadingIcon={<Lock className="h-4 w-4" />}
                        />
                      </div>
                    )}

                    {infoNotice && (
                      <div className="flex items-start gap-2 rounded-xl border border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] px-3.5 py-2.5 text-xs text-[var(--tone-success-ink)]">
                        <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
                        <span>{infoNotice}</span>
                      </div>
                    )}

                    {error && (
                      <div
                        role="alert"
                        className="rounded-xl border border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] px-3.5 py-2.5 text-xs text-[var(--tone-danger-ink)]"
                      >
                        {error}
                      </div>
                    )}

                    <div className="pt-1">
                      <Button
                        type="submit"
                        variant="indigo"
                        size="lg"
                        loading={submitting}
                        className="w-full"
                      >
                        {mode === "login"
                          ? submitting
                            ? t.auth.signingIn
                            : t.auth.signInButton
                          : submitting
                            ? t.auth.registering
                            : t.auth.registerButton}
                      </Button>
                    </div>
                  </form>

                  {/* Quick Demo Mode Access (preserved when demoLoginEnabled is true) */}
                  {demoLoginEnabled && (
                    <div className="mt-5 border-t border-[var(--surface-border)] pt-4">
                      <div className="mb-2.5 flex items-center justify-between gap-2">
                        <span className="text-[11px] font-semibold text-[var(--ink-secondary)]">
                          {t.auth.quickDemoCompactTitle}
                        </span>
                        <Badge variant="neutral" className="text-[10px]">
                          {t.auth.demoBadge}
                        </Badge>
                      </div>
                      <div className="space-y-2">
                        {demoEntries.map(({ role: targetRole, label, icon: Icon, badgeTone }) => {
                          const isThisLoading = demoLoading === targetRole;
                          return (
                            <button
                              key={targetRole}
                              type="button"
                              disabled={demoLoading !== null}
                              onMouseEnter={() => setPreviewRole(targetRole)}
                              onMouseLeave={() => setPreviewRole(null)}
                              onFocus={() => setPreviewRole(targetRole)}
                              onBlur={() => setPreviewRole(null)}
                              onClick={() => void handleDemoLogin(targetRole)}
                              className="group flex w-full items-center justify-between gap-2 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-input)] px-3 py-2 text-left transition duration-150 hover:border-[var(--role-primary)] hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] disabled:opacity-60"
                            >
                              <div className="flex min-w-0 items-center gap-2.5">
                                <span
                                  className={cn(
                                    "flex h-7 w-7 shrink-0 items-center justify-center rounded-lg shadow-2xs",
                                    badgeTone,
                                  )}
                                >
                                  <Icon className="h-3.5 w-3.5" />
                                </span>
                                <span className="truncate text-xs font-semibold text-[var(--ink-primary)]">
                                  {label}
                                </span>
                              </div>
                              {isThisLoading ? (
                                <span className="shrink-0 text-[11px] font-medium text-[var(--role-soft-ink)]">
                                  {t.auth.signingIn}
                                </span>
                              ) : (
                                <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--ink-muted)] transition group-hover:translate-x-0.5 group-hover:text-[var(--ink-primary)]" />
                              )}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </>
              )}

              {mode === "forgot" && (
                <div className="space-y-4">
                  <button
                    type="button"
                    onClick={() => switchMode("login")}
                    className="inline-flex items-center gap-1.5 rounded text-xs font-medium text-[var(--ink-secondary)] transition hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                  >
                    <ArrowLeft className="h-3.5 w-3.5" />
                    <span>{t.auth.backToSignIn}</span>
                  </button>
                  <div>
                    <h2 className="text-lg font-bold text-[var(--ink-primary)]">
                      {t.auth.forgotPasswordTitle}
                    </h2>
                    <p className="mt-1 text-xs leading-relaxed text-[var(--ink-secondary)]">
                      {t.auth.forgotPasswordSubtitle}
                    </p>
                  </div>

                  {(emailResetEnabled === false || warningNotice) && (
                    <div
                      role="status"
                      data-testid="forgot-password-degraded-banner"
                      className="space-y-2.5 rounded-xl border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] px-3.5 py-3 text-xs leading-relaxed text-[var(--tone-warning-ink)]"
                    >
                      <div className="flex items-start gap-2">
                        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                        <div className="space-y-1">
                          <div className="font-semibold">{t.auth.forgotPasswordDegradedTitle}</div>
                          <p>{warningNotice ?? t.auth.forgotPasswordDegradedHint}</p>
                        </div>
                      </div>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => switchMode("reset")}
                        className="w-full border-[var(--tone-warning-border)] text-[var(--tone-warning-ink)]"
                      >
                        <KeyRound className="h-3.5 w-3.5" />
                        <span>{t.auth.forgotPasswordUseTokenCta}</span>
                      </Button>
                    </div>
                  )}

                  <form onSubmit={handleForgotSubmit} className="space-y-4">
                    <div>
                      <Label htmlFor={forgotEmailId} className="mb-1.5">
                        {t.auth.emailLabel}
                      </Label>
                      <Input
                        id={forgotEmailId}
                        type="email"
                        required
                        autoComplete="email"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        placeholder={t.auth.emailPlaceholder}
                        leadingIcon={<Mail className="h-4 w-4" />}
                      />
                    </div>

                    {infoNotice && (
                      <div className="flex items-start gap-2 rounded-xl border border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] px-3.5 py-2.5 text-xs text-[var(--tone-success-ink)]">
                        <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
                        <span>{infoNotice}</span>
                      </div>
                    )}

                    {error && (
                      <div
                        role="alert"
                        className="rounded-xl border border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] px-3.5 py-2.5 text-xs text-[var(--tone-danger-ink)]"
                      >
                        {error}
                      </div>
                    )}

                    <Button
                      type="submit"
                      variant="indigo"
                      size="lg"
                      loading={submitting}
                      className="w-full"
                    >
                      {submitting ? t.auth.forgotPasswordSending : t.auth.forgotPasswordSubmit}
                    </Button>
                  </form>

                  <div className="border-t border-[var(--surface-border)] pt-3 text-center">
                    <button
                      type="button"
                      onClick={() => switchMode("reset")}
                      className="rounded text-xs font-medium text-[var(--role-soft-ink)] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                    >
                      {t.auth.hasResetTokenLink}
                    </button>
                  </div>
                </div>
              )}

              {mode === "reset" && (
                <div className="space-y-4">
                  <button
                    type="button"
                    onClick={() => switchMode("login")}
                    className="inline-flex items-center gap-1.5 rounded text-xs font-medium text-[var(--ink-secondary)] transition hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                  >
                    <ArrowLeft className="h-3.5 w-3.5" />
                    <span>{t.auth.backToSignIn}</span>
                  </button>
                  <div>
                    <h2 className="text-lg font-bold text-[var(--ink-primary)]">
                      {t.auth.resetPasswordTitle}
                    </h2>
                    <p className="mt-1 text-xs leading-relaxed text-[var(--ink-secondary)]">
                      {t.auth.resetPasswordSubtitle}
                    </p>
                  </div>
                  <form onSubmit={handleResetSubmit} className="space-y-4">
                    <div>
                      <Label htmlFor={resetTokenId} className="mb-1.5">
                        {t.auth.resetTokenLabel}
                      </Label>
                      <Input
                        id={resetTokenId}
                        type="text"
                        required
                        value={resetToken}
                        onChange={(e) => setResetToken(e.target.value)}
                        placeholder={t.auth.resetTokenPlaceholder}
                        leadingIcon={<KeyRound className="h-4 w-4" />}
                        className="font-mono text-xs placeholder:font-sans"
                      />
                    </div>

                    <div>
                      <Label htmlFor={newPasswordId} className="mb-1.5">
                        {t.auth.newPasswordLabel}
                      </Label>
                      <Input
                        id={newPasswordId}
                        type={showNewPassword ? "text" : "password"}
                        required
                        minLength={8}
                        autoComplete="new-password"
                        value={newPassword}
                        onChange={(e) => setNewPassword(e.target.value)}
                        placeholder={t.auth.newPasswordPlaceholder}
                        leadingIcon={<Lock className="h-4 w-4" />}
                        trailingSlot={
                          <button
                            type="button"
                            onClick={() => setShowNewPassword((v) => !v)}
                            aria-label={showNewPassword ? t.auth.hidePassword : t.auth.showPassword}
                            className="flex h-full items-center rounded-r-xl px-3 text-[var(--ink-muted)] transition hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                          >
                            {showNewPassword ? (
                              <EyeOff className="h-4 w-4" />
                            ) : (
                              <Eye className="h-4 w-4" />
                            )}
                          </button>
                        }
                      />
                    </div>

                    <div>
                      <Label htmlFor={confirmPasswordId} className="mb-1.5">
                        {t.auth.confirmPasswordLabel}
                      </Label>
                      <Input
                        id={confirmPasswordId}
                        type={showNewPassword ? "text" : "password"}
                        required
                        minLength={8}
                        autoComplete="new-password"
                        value={confirmPassword}
                        onChange={(e) => setConfirmPassword(e.target.value)}
                        placeholder={t.auth.confirmPasswordPlaceholder}
                        leadingIcon={<Lock className="h-4 w-4" />}
                      />
                    </div>

                    {error && (
                      <div
                        role="alert"
                        className="rounded-xl border border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] px-3.5 py-2.5 text-xs text-[var(--tone-danger-ink)]"
                      >
                        {error}
                      </div>
                    )}

                    <Button
                      type="submit"
                      variant="indigo"
                      size="lg"
                      loading={submitting}
                      className="w-full"
                    >
                      {submitting ? t.auth.resetPasswordSubmitting : t.auth.resetPasswordSubmit}
                    </Button>
                  </form>
                </div>
              )}
            </div>
          </BlurFade>
        </div>

        {/* Subtle Spacer for Visual Balance on Desktop */}
        <div className="hidden h-4 lg:block" aria-hidden="true" />
      </main>
    </div>
  );
}
