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
  Moon,
  School,
  Sun,
  UserPlus,
} from "lucide-react";
import { useEffect, useId, useState, type SubmitEvent } from "react";
import type { AuthUser, WorkspaceRole } from "../../shared/types";
import { useI18n } from "../i18n/context";
import {
  getAuthRecoveryStatus,
  loginAccount,
  loginDemoAccount,
  registerAccount,
  requestPasswordResetApi,
  resetPasswordApi,
} from "../lib/api";
import {
  classifyForgotPasswordError,
  extractResetTokenFromLocation,
  stripResetTokenFromURL,
} from "../lib/account-recovery";
import { getLocalizedErrorMessage } from "../lib/errors";
import { useTheme, type AppearanceTheme } from "../theme/context";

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

  const activeVisualRole: WorkspaceRole = previewRole ?? (mode === "register" ? role : "teacher");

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

  const registerRoleActiveStyle: Record<WorkspaceRole, string> = {
    teacher:
      "border-[var(--role-primary)] bg-[var(--role-soft)] text-[var(--role-soft-ink)] ring-2 ring-[var(--focus-ring)]",
    student:
      "border-[var(--role-primary)] bg-[var(--role-soft)] text-[var(--role-soft-ink)] ring-2 ring-[var(--focus-ring)]",
    parent:
      "border-[var(--role-primary)] bg-[var(--role-soft)] text-[var(--role-soft-ink)] ring-2 ring-[var(--focus-ring)]",
  };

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

  const semanticInputClass =
    "h-11 w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-input)] px-3.5 text-sm text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] transition focus:border-[var(--role-primary)] focus:bg-[var(--surface-input-focus)] focus:ring-4 focus:ring-[var(--focus-ring)] focus-visible:outline-none";

  return (
    <div className="k12-auth-canvas flex min-h-screen flex-col text-[var(--ink-primary)]">
      {/* Top Bar */}
      <header className="sticky top-0 z-30 border-b border-[var(--surface-border)] bg-[var(--surface-card)]/85 backdrop-blur-md">
        <div className="mx-auto flex h-[68px] max-w-[1280px] items-center justify-between gap-2 px-4 sm:px-6 lg:px-10">
          <div className="flex min-w-0 items-center gap-2.5 sm:gap-3.5">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[var(--role-primary)] text-white shadow-sm transition-colors sm:h-10 sm:w-10">
              <GraduationCap className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="truncate text-base font-bold tracking-tight text-[var(--ink-primary)] sm:text-[17px]">
                  {t.brand.name}
                </span>
                <span className="hidden shrink-0 rounded-full border border-[var(--role-border)] bg-[var(--role-soft)] px-2 py-0.5 text-[11px] font-semibold text-[var(--role-soft-ink)] sm:inline-flex">
                  {t.brand.k12Badge}
                </span>
              </div>
              <p className="hidden truncate text-xs text-[var(--ink-secondary)] md:block">
                {t.brand.subtitle}
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2 sm:gap-3">
            {/* Smart Teaching Engine Status Pill (no raw provider enum, no config modal) */}
            <div className="hidden items-center gap-2 rounded-full border border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] px-3.5 py-1.5 text-xs font-medium whitespace-nowrap text-[var(--tone-success-ink)] shadow-2xs sm:inline-flex">
              <span className="relative flex h-2 w-2">
                <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-600" />
              </span>
              <span>{t.brand.engineReadyPill}</span>
            </div>

            {/* 3-State Appearance Toggle */}
            <div
              role="group"
              aria-label={t.theme.label}
              className="inline-flex shrink-0 items-center rounded-full border border-[var(--surface-border)] bg-[var(--surface-muted)] p-0.5 sm:p-1"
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
                      active
                        ? `bg-[var(--surface-card)] shadow-xs ${activeClass}`
                        : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5" />
                  </button>
                );
              })}
            </div>

            {/* Language Switcher */}
            <div
              className="inline-flex shrink-0 items-center gap-1 rounded-full border border-[var(--surface-border)] bg-[var(--surface-card)] px-2.5 py-1.5 text-xs whitespace-nowrap shadow-2xs"
              aria-label={t.locale.label}
            >
              <Globe className="hidden h-3.5 w-3.5 text-[var(--ink-secondary)] sm:block" />
              <button
                type="button"
                onClick={() => setLocale("zh-CN")}
                className={`px-1 transition ${
                  locale === "zh-CN"
                    ? "font-semibold text-[var(--ink-primary)]"
                    : "font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                }`}
              >
                {t.locale.zhCN}
              </button>
              <span className="text-[var(--surface-border)]" aria-hidden="true">
                |
              </span>
              <button
                type="button"
                onClick={() => setLocale("en")}
                className={`px-1 transition ${
                  locale === "en"
                    ? "font-semibold text-[var(--ink-primary)]"
                    : "font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                }`}
              >
                {t.locale.en}
              </button>
            </div>
          </div>
        </div>
      </header>

      <main className="mx-auto flex w-full max-w-[1280px] flex-1 items-center justify-center px-4 py-8 sm:px-6 lg:px-10 lg:py-12">
        <div className="grid w-full grid-cols-1 items-center gap-8 lg:grid-cols-12 lg:gap-12">
          {/* Left: Brand Narrative, Tri-Role Visual Anchor & Quick Experience */}
          <section className="flex flex-col justify-center lg:col-span-6">
            <h1 className="text-3xl leading-[1.22] font-bold tracking-tight text-[var(--ink-primary)] sm:text-[38px]">
              {t.auth.welcomeTitle}
              <br />
              <span className="text-[var(--ink-secondary)]">{t.auth.welcomeTitleLine2}</span>
            </h1>
            <p className="mt-3.5 text-[15px] leading-relaxed text-[var(--ink-secondary)]">
              {t.auth.welcomeSubtitle}
            </p>

            {/* Three Value Proposition Highlights */}
            <div className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-2 text-[13px] font-medium text-[var(--ink-secondary)]">
              <div className="inline-flex items-center gap-1.5">
                <span className="flex h-5 w-5 items-center justify-center rounded-md bg-[var(--tone-info-bg)] text-[var(--tone-info-ink)]">
                  <BookOpen className="h-3.5 w-3.5" />
                </span>
                <span>{t.brand.highlightTeacher}</span>
              </div>
              <div className="inline-flex items-center gap-1.5">
                <span className="flex h-5 w-5 items-center justify-center rounded-md bg-[var(--tone-success-bg)] text-[var(--tone-success-ink)]">
                  <Lightbulb className="h-3.5 w-3.5" />
                </span>
                <span>{t.brand.highlightStudent}</span>
              </div>
              <div className="inline-flex items-center gap-1.5">
                <span className="flex h-5 w-5 items-center justify-center rounded-md bg-[var(--tone-warning-bg)] text-[var(--tone-warning-ink)]">
                  <BarChart3 className="h-3.5 w-3.5" />
                </span>
                <span>{t.brand.highlightParent}</span>
              </div>
            </div>

            {/* Lightweight Inline SVG Tri-Role Synergy Visual Anchor (hidden on very compact mobile to keep form immediate) */}
            <div
              data-testid="auth-trirole-anchor"
              data-active-role={activeVisualRole}
              className="k12-card-surface mt-5 hidden rounded-2xl p-4 sm:block"
            >
              <svg
                viewBox="0 0 500 104"
                fill="none"
                role="img"
                aria-label={`${t.roles.teacher} · ${t.roles.student} · ${t.roles.parent}`}
                className="h-auto w-full"
              >
                {/* Connecting synergy arcs */}
                <path
                  d="M96 52 C152 20, 198 20, 250 52"
                  stroke="var(--surface-border)"
                  strokeWidth="1.5"
                  strokeDasharray="4 4"
                />
                <path
                  d="M250 52 C302 84, 348 84, 404 52"
                  stroke="var(--surface-border)"
                  strokeWidth="1.5"
                  strokeDasharray="4 4"
                />
                <path
                  d="M96 52 C176 90, 324 90, 404 52"
                  stroke="var(--role-border)"
                  strokeWidth="1.25"
                  opacity="0.7"
                />

                {/* Teacher Node */}
                <g opacity={activeVisualRole === "teacher" ? 1 : 0.72}>
                  <rect
                    x="8"
                    y="24"
                    width="148"
                    height="56"
                    rx="14"
                    fill={activeVisualRole === "teacher" ? "var(--role-soft)" : "var(--surface-muted)"}
                    stroke={
                      activeVisualRole === "teacher" ? "var(--role-primary)" : "var(--surface-border)"
                    }
                    strokeWidth={activeVisualRole === "teacher" ? "1.75" : "1"}
                  />
                  <circle
                    cx="30"
                    cy="52"
                    r="11"
                    fill={activeVisualRole === "teacher" ? "var(--role-primary)" : "var(--surface-card)"}
                    stroke="var(--role-border)"
                  />
                  <circle
                    cx="30"
                    cy="52"
                    r="4"
                    fill={activeVisualRole === "teacher" ? "#ffffff" : "var(--ink-muted)"}
                  />
                  <text
                    x="49"
                    y="48"
                    fontSize="12"
                    fontWeight="700"
                    fill="var(--ink-primary)"
                  >
                    {t.roles.teacher}
                  </text>
                  <text x="49" y="65" fontSize="10" fill="var(--ink-secondary)">
                    {t.brand.highlightTeacher}
                  </text>
                </g>

                {/* Student Node */}
                <g opacity={activeVisualRole === "student" ? 1 : 0.72}>
                  <rect
                    x="176"
                    y="24"
                    width="148"
                    height="56"
                    rx="14"
                    fill={activeVisualRole === "student" ? "var(--role-soft)" : "var(--surface-muted)"}
                    stroke={
                      activeVisualRole === "student" ? "var(--role-primary)" : "var(--surface-border)"
                    }
                    strokeWidth={activeVisualRole === "student" ? "1.75" : "1"}
                  />
                  <circle
                    cx="198"
                    cy="52"
                    r="11"
                    fill={activeVisualRole === "student" ? "var(--role-primary)" : "var(--surface-card)"}
                    stroke="var(--role-border)"
                  />
                  <circle
                    cx="198"
                    cy="52"
                    r="4"
                    fill={activeVisualRole === "student" ? "#ffffff" : "var(--ink-muted)"}
                  />
                  <text
                    x="217"
                    y="48"
                    fontSize="12"
                    fontWeight="700"
                    fill="var(--ink-primary)"
                  >
                    {t.roles.student}
                  </text>
                  <text x="217" y="65" fontSize="10" fill="var(--ink-secondary)">
                    {t.brand.highlightStudent}
                  </text>
                </g>

                {/* Parent Node */}
                <g opacity={activeVisualRole === "parent" ? 1 : 0.72}>
                  <rect
                    x="344"
                    y="24"
                    width="148"
                    height="56"
                    rx="14"
                    fill={activeVisualRole === "parent" ? "var(--role-soft)" : "var(--surface-muted)"}
                    stroke={
                      activeVisualRole === "parent" ? "var(--role-primary)" : "var(--surface-border)"
                    }
                    strokeWidth={activeVisualRole === "parent" ? "1.75" : "1"}
                  />
                  <circle
                    cx="366"
                    cy="52"
                    r="11"
                    fill={activeVisualRole === "parent" ? "var(--role-primary)" : "var(--surface-card)"}
                    stroke="var(--role-border)"
                  />
                  <circle
                    cx="366"
                    cy="52"
                    r="4"
                    fill={activeVisualRole === "parent" ? "#ffffff" : "var(--ink-muted)"}
                  />
                  <text
                    x="385"
                    y="48"
                    fontSize="12"
                    fontWeight="700"
                    fill="var(--ink-primary)"
                  >
                    {t.roles.parent}
                  </text>
                  <text x="385" y="65" fontSize="10" fill="var(--ink-secondary)">
                    {t.brand.highlightParent}
                  </text>
                </g>
              </svg>
            </div>

            {/* Quick Experience Mode Card (hidden when server disables demo login in production) */}
            {demoLoginEnabled && (
            <div className="k12-card-surface mt-5 rounded-2xl p-5 sm:p-6">
              <div className="mb-4">
                <h2 className="text-[15px] font-bold text-[var(--ink-primary)]">
                  {t.auth.demoSectionTitle}
                </h2>
                <p className="mt-1 text-xs text-[var(--ink-secondary)]">
                  {t.auth.demoSectionSubtitle}
                </p>
              </div>

              <div className="space-y-3">
                <button
                  type="button"
                  disabled={demoLoading !== null}
                  onMouseEnter={() => setPreviewRole("teacher")}
                  onMouseLeave={() => setPreviewRole(null)}
                  onFocus={() => setPreviewRole("teacher")}
                  onBlur={() => setPreviewRole(null)}
                  onClick={() => void handleDemoLogin("teacher")}
                  className="group flex w-full items-center justify-between rounded-xl border border-[var(--tone-info-border)] bg-[var(--tone-info-bg)] p-3.5 text-left transition duration-200 hover:-translate-y-0.5 hover:border-[var(--role-primary)] disabled:opacity-60"
                >
                  <div className="flex items-center gap-3.5">
                    <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-indigo-600 text-white shadow-sm">
                      <School className="h-5 w-5" />
                    </div>
                    <div>
                      <p className="text-sm font-bold text-[var(--ink-primary)]">
                        {t.auth.demoTeacherBtn}
                      </p>
                      <p className="mt-0.5 text-xs text-[var(--ink-secondary)]">
                        {t.roles.teacherDesc}
                      </p>
                    </div>
                  </div>
                  {demoLoading === "teacher" ? (
                    <span className="text-xs font-medium text-[var(--tone-info-ink)]">
                      {t.auth.signingIn}
                    </span>
                  ) : (
                    <ChevronRight className="h-4 w-4 shrink-0 text-[var(--tone-info-ink)] transition group-hover:translate-x-0.5" />
                  )}
                </button>

                <button
                  type="button"
                  disabled={demoLoading !== null}
                  onMouseEnter={() => setPreviewRole("student")}
                  onMouseLeave={() => setPreviewRole(null)}
                  onFocus={() => setPreviewRole("student")}
                  onBlur={() => setPreviewRole(null)}
                  onClick={() => void handleDemoLogin("student")}
                  className="group flex w-full items-center justify-between rounded-xl border border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] p-3.5 text-left transition duration-200 hover:-translate-y-0.5 hover:border-[var(--role-primary)] disabled:opacity-60"
                >
                  <div className="flex items-center gap-3.5">
                    <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-emerald-700 text-white shadow-sm">
                      <GraduationCap className="h-5 w-5" />
                    </div>
                    <div>
                      <p className="text-sm font-bold text-[var(--ink-primary)]">
                        {t.auth.demoStudentBtn}
                      </p>
                      <p className="mt-0.5 text-xs text-[var(--ink-secondary)]">
                        {t.roles.studentDesc}
                      </p>
                    </div>
                  </div>
                  {demoLoading === "student" ? (
                    <span className="text-xs font-medium text-[var(--tone-success-ink)]">
                      {t.auth.signingIn}
                    </span>
                  ) : (
                    <ChevronRight className="h-4 w-4 shrink-0 text-[var(--tone-success-ink)] transition group-hover:translate-x-0.5" />
                  )}
                </button>

                <button
                  type="button"
                  disabled={demoLoading !== null}
                  onMouseEnter={() => setPreviewRole("parent")}
                  onMouseLeave={() => setPreviewRole(null)}
                  onFocus={() => setPreviewRole("parent")}
                  onBlur={() => setPreviewRole(null)}
                  onClick={() => void handleDemoLogin("parent")}
                  className="group flex w-full items-center justify-between rounded-xl border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] p-3.5 text-left transition duration-200 hover:-translate-y-0.5 hover:border-[var(--role-primary)] disabled:opacity-60"
                >
                  <div className="flex items-center gap-3.5">
                    <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-amber-800 text-white shadow-sm">
                      <HeartHandshake className="h-5 w-5" />
                    </div>
                    <div>
                      <p className="text-sm font-bold text-[var(--ink-primary)]">
                        {t.auth.demoParentBtn}
                      </p>
                      <p className="mt-0.5 text-xs text-[var(--ink-secondary)]">
                        {t.roles.parentDesc}
                      </p>
                    </div>
                  </div>
                  {demoLoading === "parent" ? (
                    <span className="text-xs font-medium text-[var(--tone-warning-ink)]">
                      {t.auth.signingIn}
                    </span>
                  ) : (
                    <ChevronRight className="h-4 w-4 shrink-0 text-[var(--tone-warning-ink)] transition group-hover:translate-x-0.5" />
                  )}
                </button>
              </div>
            </div>
            )}
          </section>

          {/* Right: Login / Register / Forgot / Reset Glass Hairline Form Card */}
          <section className="flex justify-center lg:col-span-6 lg:justify-end">
            <div className="k12-auth-glass-card w-full max-w-[460px] rounded-2xl p-6 sm:p-8">
              {sessionExpired && (
                <div
                  role="alert"
                  className="mb-5 flex items-start justify-between gap-2 rounded-xl border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] px-3.5 py-2.5 text-xs text-[var(--tone-warning-ink)]"
                >
                  <div className="flex items-start gap-2">
                    <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                    <span>{t.auth.sessionExpiredBanner}</span>
                  </div>
                  {onDismissSessionExpired && (
                    <button
                      type="button"
                      onClick={onDismissSessionExpired}
                      className="shrink-0 font-semibold hover:underline"
                    >
                      {t.common.dismiss}
                    </button>
                  )}
                </div>
              )}

              {(mode === "login" || mode === "register") && (
                <>
                  <div
                    role="tablist"
                    className="relative mb-6 grid grid-cols-2 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] p-1 text-sm font-medium"
                  >
                    <span
                      aria-hidden="true"
                      className={`pointer-events-none absolute top-1 bottom-1 left-1 w-[calc(50%-0.25rem)] rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] shadow-xs transition-transform duration-200 ease-out ${
                        mode === "register" ? "translate-x-full" : "translate-x-0"
                      }`}
                    />
                    <button
                      type="button"
                      role="tab"
                      aria-selected={mode === "login"}
                      onClick={() => switchMode("login")}
                      className={`relative z-10 inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-lg px-3 py-2.5 text-[13.5px] transition-colors ${
                        mode === "login"
                          ? "font-semibold text-[var(--ink-primary)]"
                          : "font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                      }`}
                    >
                      <KeyRound
                        className={`h-4 w-4 shrink-0 ${
                          mode === "login" ? "text-[var(--role-primary)]" : ""
                        }`}
                      />
                      <span>{t.auth.signInTab}</span>
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={mode === "register"}
                      onClick={() => switchMode("register")}
                      className={`relative z-10 inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-lg px-3 py-2.5 text-[13.5px] transition-colors ${
                        mode === "register"
                          ? "font-semibold text-[var(--ink-primary)]"
                          : "font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                      }`}
                    >
                      <UserPlus
                        className={`h-4 w-4 shrink-0 ${
                          mode === "register" ? "text-[var(--role-primary)]" : ""
                        }`}
                      />
                      <span>{t.auth.registerTab}</span>
                    </button>
                  </div>

                  <form onSubmit={handleSubmit} className="space-y-4">
                    {mode === "register" && (
                      <>
                        <div>
                          <span className="mb-1.5 block text-xs font-semibold text-[var(--ink-secondary)]">
                            {t.auth.selectRoleLabel}
                          </span>
                          <div
                            role="radiogroup"
                            aria-label={t.auth.selectRoleLabel}
                            className="grid grid-cols-3 gap-2"
                          >
                            {(["teacher", "student", "parent"] as const).map((r) => (
                              <button
                                key={r}
                                type="button"
                                role="radio"
                                aria-checked={role === r}
                                onClick={() => setRole(r)}
                                className={`rounded-xl border px-3 py-2 text-xs font-semibold transition ${
                                  role === r
                                    ? registerRoleActiveStyle[r]
                                    : "border-[var(--surface-border)] bg-[var(--surface-input)] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
                                }`}
                              >
                                {t.roles[r]}
                              </button>
                            ))}
                          </div>
                        </div>

                        <div>
                          <label
                            htmlFor={displayNameId}
                            className="mb-1.5 block text-xs font-semibold text-[var(--ink-secondary)]"
                          >
                            {t.auth.displayNameLabel}
                          </label>
                          <input
                            id={displayNameId}
                            type="text"
                            required
                            autoComplete="name"
                            value={displayName}
                            onChange={(e) => setDisplayName(e.target.value)}
                            placeholder={t.auth.displayNamePlaceholder}
                            className={semanticInputClass}
                          />
                        </div>
                      </>
                    )}

                    <div>
                      <label
                        htmlFor={emailId}
                        className="mb-1.5 block text-xs font-semibold text-[var(--ink-secondary)]"
                      >
                        {t.auth.emailLabel}
                      </label>
                      <input
                        id={emailId}
                        type="email"
                        required
                        autoComplete="email"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        placeholder={t.auth.emailPlaceholder}
                        className={semanticInputClass}
                      />
                    </div>

                    <div>
                      <div className="mb-1.5 flex items-center justify-between">
                        <label
                          htmlFor={passwordId}
                          className="block text-xs font-semibold text-[var(--ink-secondary)]"
                        >
                          {t.auth.passwordLabel}
                        </label>
                        {mode === "login" && (
                          <button
                            type="button"
                            onClick={() => switchMode("forgot")}
                            className="text-xs font-medium text-[var(--role-soft-ink)] transition hover:underline"
                          >
                            {t.auth.forgotPasswordLink}
                          </button>
                        )}
                      </div>
                      <div className="relative">
                        <input
                          id={passwordId}
                          type={showPassword ? "text" : "password"}
                          required
                          minLength={8}
                          autoComplete={mode === "login" ? "current-password" : "new-password"}
                          value={password}
                          onChange={(e) => setPassword(e.target.value)}
                          placeholder={t.auth.passwordPlaceholder}
                          className={`${semanticInputClass} pr-11`}
                        />
                        <button
                          type="button"
                          onClick={() => setShowPassword((v) => !v)}
                          aria-label={showPassword ? t.auth.hidePassword : t.auth.showPassword}
                          className="absolute inset-y-0 right-0 flex items-center px-3.5 text-[var(--ink-muted)] transition hover:text-[var(--ink-primary)]"
                        >
                          {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                        </button>
                      </div>
                      {mode === "register" && (
                        <p className="mt-1.5 text-[11px] text-[var(--ink-muted)]">
                          {t.auth.passwordMinLengthHint}
                        </p>
                      )}
                    </div>

                    {mode === "register" && (
                      <div>
                        <label
                          htmlFor={registerConfirmPasswordId}
                          className="mb-1.5 block text-xs font-semibold text-[var(--ink-secondary)]"
                        >
                          {t.auth.confirmPasswordLabel}
                        </label>
                        <input
                          id={registerConfirmPasswordId}
                          type={showPassword ? "text" : "password"}
                          required
                          minLength={8}
                          autoComplete="new-password"
                          value={registerConfirmPassword}
                          onChange={(e) => setRegisterConfirmPassword(e.target.value)}
                          placeholder={t.auth.confirmPasswordPlaceholder}
                          className={semanticInputClass}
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
                      <button
                        type="submit"
                        disabled={submitting}
                        className="k12-btn-primary h-11 w-full rounded-xl text-sm font-semibold tracking-wide text-white transition active:scale-[0.99] disabled:opacity-60"
                      >
                        {mode === "login"
                          ? submitting
                            ? t.auth.signingIn
                            : t.auth.signInButton
                          : submitting
                            ? t.auth.registering
                            : t.auth.registerButton}
                      </button>
                    </div>
                  </form>
                </>
              )}

              {mode === "forgot" && (
                <div className="space-y-4">
                  <button
                    type="button"
                    onClick={() => switchMode("login")}
                    className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--ink-secondary)] transition hover:text-[var(--ink-primary)]"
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
                      <button
                        type="button"
                        onClick={() => switchMode("reset")}
                        className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-[var(--tone-warning-border)] bg-[var(--surface-card)] px-3 py-2 text-xs font-semibold text-[var(--tone-warning-ink)] transition hover:bg-[var(--surface-hover)]"
                      >
                        <KeyRound className="h-3.5 w-3.5" />
                        <span>{t.auth.forgotPasswordUseTokenCta}</span>
                      </button>
                    </div>
                  )}

                  <form onSubmit={handleForgotSubmit} className="space-y-4">
                    <div>
                      <label
                        htmlFor={forgotEmailId}
                        className="mb-1.5 block text-xs font-semibold text-[var(--ink-secondary)]"
                      >
                        {t.auth.emailLabel}
                      </label>
                      <input
                        id={forgotEmailId}
                        type="email"
                        required
                        autoComplete="email"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        placeholder={t.auth.emailPlaceholder}
                        className={semanticInputClass}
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

                    <button
                      type="submit"
                      disabled={submitting}
                      className="k12-btn-primary h-11 w-full rounded-xl text-sm font-semibold text-white transition disabled:opacity-60"
                    >
                      {submitting ? t.auth.forgotPasswordSending : t.auth.forgotPasswordSubmit}
                    </button>
                  </form>

                  <div className="border-t border-[var(--surface-border)] pt-3 text-center">
                    <button
                      type="button"
                      onClick={() => switchMode("reset")}
                      className="text-xs font-medium text-[var(--role-soft-ink)] hover:underline"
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
                    className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--ink-secondary)] transition hover:text-[var(--ink-primary)]"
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
                      <label
                        htmlFor={resetTokenId}
                        className="mb-1.5 block text-xs font-semibold text-[var(--ink-secondary)]"
                      >
                        {t.auth.resetTokenLabel}
                      </label>
                      <input
                        id={resetTokenId}
                        type="text"
                        required
                        value={resetToken}
                        onChange={(e) => setResetToken(e.target.value)}
                        placeholder={t.auth.resetTokenPlaceholder}
                        className={`${semanticInputClass} font-mono text-xs placeholder:font-sans`}
                      />
                    </div>

                    <div>
                      <label
                        htmlFor={newPasswordId}
                        className="mb-1.5 block text-xs font-semibold text-[var(--ink-secondary)]"
                      >
                        {t.auth.newPasswordLabel}
                      </label>
                      <div className="relative">
                        <input
                          id={newPasswordId}
                          type={showNewPassword ? "text" : "password"}
                          required
                          minLength={8}
                          autoComplete="new-password"
                          value={newPassword}
                          onChange={(e) => setNewPassword(e.target.value)}
                          placeholder={t.auth.newPasswordPlaceholder}
                          className={`${semanticInputClass} pr-11`}
                        />
                        <button
                          type="button"
                          onClick={() => setShowNewPassword((v) => !v)}
                          aria-label={showNewPassword ? t.auth.hidePassword : t.auth.showPassword}
                          className="absolute inset-y-0 right-0 flex items-center px-3.5 text-[var(--ink-muted)] transition hover:text-[var(--ink-primary)]"
                        >
                          {showNewPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                        </button>
                      </div>
                    </div>

                    <div>
                      <label
                        htmlFor={confirmPasswordId}
                        className="mb-1.5 block text-xs font-semibold text-[var(--ink-secondary)]"
                      >
                        {t.auth.confirmPasswordLabel}
                      </label>
                      <input
                        id={confirmPasswordId}
                        type={showNewPassword ? "text" : "password"}
                        required
                        minLength={8}
                        autoComplete="new-password"
                        value={confirmPassword}
                        onChange={(e) => setConfirmPassword(e.target.value)}
                        placeholder={t.auth.confirmPasswordPlaceholder}
                        className={semanticInputClass}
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

                    <button
                      type="submit"
                      disabled={submitting}
                      className="k12-btn-primary h-11 w-full rounded-xl text-sm font-semibold text-white transition disabled:opacity-60"
                    >
                      {submitting ? t.auth.resetPasswordSubmitting : t.auth.resetPasswordSubmit}
                    </button>
                  </form>
                </div>
              )}
            </div>
          </section>
        </div>
      </main>
    </div>
  );
}
