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
import { classifyForgotPasswordError } from "../lib/account-recovery";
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
  const params = new URLSearchParams(window.location.search);
  return params.get("resetToken")?.trim() || "";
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
  const [registerConfirmPassword, setRegisterConfirmPassword] = useState("");

  // Password recovery state
  const [resetToken, setResetToken] = useState(initialResetToken);
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [infoNotice, setInfoNotice] = useState<string | null>(null);
  const [warningNotice, setWarningNotice] = useState<string | null>(null);
  const [emailResetEnabled, setEmailResetEnabled] = useState<boolean | null>(null);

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

  useEffect(() => {
    if (typeof document !== "undefined") {
      document.documentElement.dataset.role = mode === "register" ? role : "teacher";
    }
  }, [mode, role]);

  useEffect(() => {
    if (mode !== "forgot") return;
    let cancelled = false;
    void getAuthRecoveryStatus()
      .then((res) => {
        if (!cancelled) {
          setEmailResetEnabled(res.emailResetEnabled);
        }
      })
      .catch(() => {
        // Keep null so form submission remains available and server error code governs UI state.
      });
    return () => {
      cancelled = true;
    };
  }, [mode]);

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
      if (typeof window !== "undefined" && window.location.search.includes("resetToken=")) {
        const url = new URL(window.location.href);
        url.searchParams.delete("resetToken");
        window.history.replaceState({}, "", url.pathname + url.search);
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
    teacher: "border-indigo-500 bg-indigo-50 text-indigo-700 ring-2 ring-indigo-500/15",
    student: "border-emerald-500 bg-emerald-50 text-emerald-700 ring-2 ring-emerald-500/15",
    parent: "border-amber-500 bg-amber-50 text-amber-800 ring-2 ring-amber-500/15",
  };

  const themeOptions: Array<{ id: AppearanceTheme; title: string; icon: typeof Sun; activeClass: string }> = [
    { id: "light", title: t.theme.light, icon: Sun, activeClass: "text-amber-500" },
    { id: "eyecare", title: t.theme.eyecare, icon: Eye, activeClass: "text-amber-700" },
    { id: "dark", title: t.theme.dark, icon: Moon, activeClass: "text-indigo-500" },
  ];

  return (
    <div className="k12-auth-canvas flex min-h-screen flex-col text-slate-900">
      {/* Top Bar */}
      <header className="sticky top-0 z-30 border-b border-slate-200/75 bg-white/80 backdrop-blur-md">
        <div className="mx-auto flex h-[68px] max-w-[1280px] items-center justify-between gap-2 px-4 sm:px-6 lg:px-10">
          <div className="flex min-w-0 items-center gap-2.5 sm:gap-3.5">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-indigo-500 to-indigo-600 text-white shadow-sm shadow-indigo-500/25 sm:h-10 sm:w-10">
              <GraduationCap className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="truncate text-base font-bold tracking-tight text-slate-900 sm:text-[17px]">
                  {t.brand.name}
                </span>
                <span className="hidden shrink-0 rounded-full border border-indigo-100/80 bg-indigo-50 px-2 py-0.5 text-[11px] font-semibold text-indigo-600 sm:inline-flex">
                  {t.brand.k12Badge}
                </span>
              </div>
              <p className="hidden truncate text-xs text-slate-500 md:block">{t.brand.subtitle}</p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2 sm:gap-3">
            {/* Smart Teaching Engine Status Pill (no raw provider enum, no config modal) */}
            <div className="hidden items-center gap-2 rounded-full border border-emerald-200/70 bg-emerald-50/70 px-3.5 py-1.5 text-xs font-medium whitespace-nowrap text-slate-700 shadow-2xs sm:inline-flex">
              <span className="relative flex h-2 w-2">
                <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-500" />
              </span>
              <span>{t.brand.engineReadyPill}</span>
            </div>

            {/* 3-State Appearance Toggle */}
            <div
              role="group"
              aria-label={t.theme.label}
              className="inline-flex shrink-0 items-center rounded-full border border-slate-200/80 bg-slate-100/90 p-0.5 sm:p-1"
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
                        ? `bg-white shadow-xs ${activeClass}`
                        : "text-slate-400 hover:text-slate-600"
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5" />
                  </button>
                );
              })}
            </div>

            {/* Language Switcher */}
            <div
              className="inline-flex shrink-0 items-center gap-1 rounded-full border border-slate-200/90 bg-white px-2.5 py-1.5 text-xs whitespace-nowrap shadow-2xs"
              aria-label={t.locale.label}
            >
              <Globe className="hidden h-3.5 w-3.5 text-slate-400 sm:block" />
              <button
                type="button"
                onClick={() => setLocale("zh-CN")}
                className={`px-1 transition ${
                  locale === "zh-CN"
                    ? "font-semibold text-slate-900"
                    : "font-medium text-slate-400 hover:text-slate-600"
                }`}
              >
                {t.locale.zhCN}
              </button>
              <span className="text-slate-300" aria-hidden="true">
                |
              </span>
              <button
                type="button"
                onClick={() => setLocale("en")}
                className={`px-1 transition ${
                  locale === "en"
                    ? "font-semibold text-slate-900"
                    : "font-medium text-slate-400 hover:text-slate-600"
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
          {/* Left: Brand Narrative & Quick Experience */}
          <section className="flex flex-col justify-center lg:col-span-6">
            <h1 className="text-3xl leading-[1.22] font-bold tracking-tight text-slate-900 sm:text-[38px]">
              {t.auth.welcomeTitle}
              <br />
              <span className="text-slate-800">{t.auth.welcomeTitleLine2}</span>
            </h1>
            <p className="mt-3.5 text-[15px] leading-relaxed text-slate-600">
              {t.auth.welcomeSubtitle}
            </p>

            {/* Three Value Proposition Highlights */}
            <div className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-2 text-[13px] font-medium text-slate-600">
              <div className="inline-flex items-center gap-1.5">
                <span className="flex h-5 w-5 items-center justify-center rounded-md bg-indigo-50 text-indigo-600">
                  <BookOpen className="h-3.5 w-3.5" />
                </span>
                <span>{t.brand.highlightTeacher}</span>
              </div>
              <div className="inline-flex items-center gap-1.5">
                <span className="flex h-5 w-5 items-center justify-center rounded-md bg-emerald-50 text-emerald-600">
                  <Lightbulb className="h-3.5 w-3.5" />
                </span>
                <span>{t.brand.highlightStudent}</span>
              </div>
              <div className="inline-flex items-center gap-1.5">
                <span className="flex h-5 w-5 items-center justify-center rounded-md bg-amber-50 text-amber-600">
                  <BarChart3 className="h-3.5 w-3.5" />
                </span>
                <span>{t.brand.highlightParent}</span>
              </div>
            </div>

            {/* Quick Experience Mode Card */}
            <div className="k12-card-surface mt-7 rounded-2xl p-5 sm:p-6">
              <div className="mb-4">
                <h2 className="text-[15px] font-bold text-slate-900">{t.auth.demoSectionTitle}</h2>
                <p className="mt-1 text-xs text-slate-500">{t.auth.demoSectionSubtitle}</p>
              </div>

              <div className="space-y-3">
                <button
                  type="button"
                  disabled={demoLoading !== null}
                  onClick={() => void handleDemoLogin("teacher")}
                  className="group flex w-full items-center justify-between rounded-xl border border-indigo-200/80 bg-indigo-50/45 p-3.5 text-left transition duration-200 hover:-translate-y-0.5 hover:border-indigo-300 hover:bg-indigo-50/90 disabled:opacity-60"
                >
                  <div className="flex items-center gap-3.5">
                    <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-indigo-600 text-white shadow-sm shadow-indigo-500/25">
                      <School className="h-5 w-5" />
                    </div>
                    <div>
                      <p className="text-sm font-bold text-slate-900">{t.auth.demoTeacherBtn}</p>
                      <p className="mt-0.5 text-xs text-slate-500">{t.roles.teacherDesc}</p>
                    </div>
                  </div>
                  {demoLoading === "teacher" ? (
                    <span className="text-xs font-medium text-indigo-700">{t.auth.signingIn}</span>
                  ) : (
                    <ChevronRight className="h-4 w-4 shrink-0 text-indigo-400 transition group-hover:translate-x-0.5 group-hover:text-indigo-600" />
                  )}
                </button>

                <button
                  type="button"
                  disabled={demoLoading !== null}
                  onClick={() => void handleDemoLogin("student")}
                  className="group flex w-full items-center justify-between rounded-xl border border-emerald-200/80 bg-emerald-50/45 p-3.5 text-left transition duration-200 hover:-translate-y-0.5 hover:border-emerald-300 hover:bg-emerald-50/90 disabled:opacity-60"
                >
                  <div className="flex items-center gap-3.5">
                    <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-emerald-600 text-white shadow-sm shadow-emerald-500/25">
                      <GraduationCap className="h-5 w-5" />
                    </div>
                    <div>
                      <p className="text-sm font-bold text-slate-900">{t.auth.demoStudentBtn}</p>
                      <p className="mt-0.5 text-xs text-slate-500">{t.roles.studentDesc}</p>
                    </div>
                  </div>
                  {demoLoading === "student" ? (
                    <span className="text-xs font-medium text-emerald-700">{t.auth.signingIn}</span>
                  ) : (
                    <ChevronRight className="h-4 w-4 shrink-0 text-emerald-400 transition group-hover:translate-x-0.5 group-hover:text-emerald-600" />
                  )}
                </button>

                <button
                  type="button"
                  disabled={demoLoading !== null}
                  onClick={() => void handleDemoLogin("parent")}
                  className="group flex w-full items-center justify-between rounded-xl border border-amber-200/80 bg-amber-50/45 p-3.5 text-left transition duration-200 hover:-translate-y-0.5 hover:border-amber-300 hover:bg-amber-50/90 disabled:opacity-60"
                >
                  <div className="flex items-center gap-3.5">
                    <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-amber-500 text-white shadow-sm shadow-amber-500/25">
                      <HeartHandshake className="h-5 w-5" />
                    </div>
                    <div>
                      <p className="text-sm font-bold text-slate-900">{t.auth.demoParentBtn}</p>
                      <p className="mt-0.5 text-xs text-slate-500">{t.roles.parentDesc}</p>
                    </div>
                  </div>
                  {demoLoading === "parent" ? (
                    <span className="text-xs font-medium text-amber-700">{t.auth.signingIn}</span>
                  ) : (
                    <ChevronRight className="h-4 w-4 shrink-0 text-amber-400 transition group-hover:translate-x-0.5 group-hover:text-amber-600" />
                  )}
                </button>
              </div>
            </div>
          </section>

          {/* Right: Login / Register / Forgot / Reset Form Card */}
          <section className="flex justify-center lg:col-span-6 lg:justify-end">
            <div className="k12-elevated-surface w-full max-w-[460px] rounded-2xl p-6 sm:p-8">
              {sessionExpired && (
                <div
                  role="alert"
                  className="mb-5 flex items-start justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900"
                >
                  <div className="flex items-start gap-2">
                    <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
                    <span>{t.auth.sessionExpiredBanner}</span>
                  </div>
                  {onDismissSessionExpired && (
                    <button
                      type="button"
                      onClick={onDismissSessionExpired}
                      className="shrink-0 font-semibold text-amber-700 hover:underline"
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
                    className="mb-6 grid grid-cols-2 rounded-xl border border-slate-200/70 bg-slate-100/90 p-1 text-sm font-medium"
                  >
                    <button
                      type="button"
                      role="tab"
                      aria-selected={mode === "login"}
                      onClick={() => switchMode("login")}
                      className={`inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-lg px-3 py-2.5 text-[13.5px] transition ${
                        mode === "login"
                          ? "bg-white font-semibold text-slate-900 shadow-xs"
                          : "font-medium text-slate-500 hover:text-slate-700"
                      }`}
                    >
                      <KeyRound className={`h-4 w-4 shrink-0 ${mode === "login" ? "text-indigo-600" : ""}`} />
                      <span>{t.auth.signInTab}</span>
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={mode === "register"}
                      onClick={() => switchMode("register")}
                      className={`inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-lg px-3 py-2.5 text-[13.5px] transition ${
                        mode === "register"
                          ? "bg-white font-semibold text-slate-900 shadow-xs"
                          : "font-medium text-slate-500 hover:text-slate-700"
                      }`}
                    >
                      <UserPlus className="h-4 w-4 shrink-0" />
                      <span>{t.auth.registerTab}</span>
                    </button>
                  </div>

                  <form onSubmit={handleSubmit} className="space-y-4">
                    {mode === "register" && (
                      <>
                        <div>
                          <span className="mb-1.5 block text-xs font-semibold text-slate-700">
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
                                    : "border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100"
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
                            className="mb-1.5 block text-xs font-semibold text-slate-700"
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
                            className="h-11 w-full rounded-xl border border-slate-200/90 bg-slate-50/70 px-3.5 text-sm text-slate-900 placeholder:text-slate-400 transition focus:border-indigo-500 focus:bg-[var(--surface-input-focus)] focus:ring-4 focus:ring-indigo-500/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1"
                          />
                        </div>
                      </>
                    )}

                    <div>
                      <label
                        htmlFor={emailId}
                        className="mb-1.5 block text-xs font-semibold text-slate-700"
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
                        className="h-11 w-full rounded-xl border border-slate-200/90 bg-slate-50/70 px-3.5 text-sm text-slate-900 placeholder:text-slate-400 transition focus:border-indigo-500 focus:bg-[var(--surface-input-focus)] focus:ring-4 focus:ring-indigo-500/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1"
                      />
                    </div>

                    <div>
                      <div className="mb-1.5 flex items-center justify-between">
                        <label
                          htmlFor={passwordId}
                          className="block text-xs font-semibold text-slate-700"
                        >
                          {t.auth.passwordLabel}
                        </label>
                        {mode === "login" && (
                          <button
                            type="button"
                            onClick={() => switchMode("forgot")}
                            className="text-xs font-medium text-indigo-600 transition hover:text-indigo-700 hover:underline"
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
                          className="h-11 w-full rounded-xl border border-slate-200/90 bg-slate-50/70 pr-11 pl-3.5 text-sm text-slate-900 placeholder:text-slate-400 transition focus:border-indigo-500 focus:bg-[var(--surface-input-focus)] focus:ring-4 focus:ring-indigo-500/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1"
                        />
                        <button
                          type="button"
                          onClick={() => setShowPassword((v) => !v)}
                          aria-label={showPassword ? t.auth.hidePassword : t.auth.showPassword}
                          className="absolute inset-y-0 right-0 flex items-center px-3.5 text-slate-400 transition hover:text-slate-600"
                        >
                          {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                        </button>
                      </div>
                      {mode === "register" && (
                        <p className="mt-1.5 text-[11px] text-slate-500">
                          {t.auth.passwordMinLengthHint}
                        </p>
                      )}
                    </div>

                    {mode === "register" && (
                      <div>
                        <label
                          htmlFor={registerConfirmPasswordId}
                          className="mb-1.5 block text-xs font-semibold text-slate-700"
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
                          className="h-11 w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-input)] px-3.5 text-sm text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] transition focus:border-[var(--role-primary)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1"
                        />
                      </div>
                    )}

                    {infoNotice && (
                      <div className="flex items-start gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs text-emerald-800">
                        <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
                        <span>{infoNotice}</span>
                      </div>
                    )}

                    {error && (
                      <div
                        role="alert"
                        className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-700"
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
                    className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 transition hover:text-slate-800"
                  >
                    <ArrowLeft className="h-3.5 w-3.5" />
                    <span>{t.auth.backToSignIn}</span>
                  </button>
                  <div>
                    <h2 className="text-lg font-bold text-slate-900">{t.auth.forgotPasswordTitle}</h2>
                    <p className="mt-1 text-xs leading-relaxed text-slate-500">
                      {t.auth.forgotPasswordSubtitle}
                    </p>
                  </div>

                  {(emailResetEnabled === false || warningNotice) && (
                    <div
                      role="status"
                      data-testid="forgot-password-degraded-banner"
                      className="space-y-2.5 rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-3 text-xs leading-relaxed text-amber-950"
                    >
                      <div className="flex items-start gap-2">
                        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
                        <div className="space-y-1">
                          <div className="font-semibold text-amber-900">
                            {t.auth.forgotPasswordDegradedTitle}
                          </div>
                          <p className="text-amber-800">
                            {warningNotice ?? t.auth.forgotPasswordDegradedHint}
                          </p>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => switchMode("reset")}
                        className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-amber-300 bg-white px-3 py-2 text-xs font-semibold text-amber-900 transition hover:bg-amber-100/70"
                      >
                        <KeyRound className="h-3.5 w-3.5 text-amber-700" />
                        <span>{t.auth.forgotPasswordUseTokenCta}</span>
                      </button>
                    </div>
                  )}

                  <form onSubmit={handleForgotSubmit} className="space-y-4">
                    <div>
                      <label
                        htmlFor={forgotEmailId}
                        className="mb-1.5 block text-xs font-semibold text-slate-700"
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
                        className="h-11 w-full rounded-xl border border-slate-200/90 bg-slate-50/70 px-3.5 text-sm text-slate-900 placeholder:text-slate-400 transition focus:border-indigo-500 focus:bg-[var(--surface-input-focus)] focus:ring-4 focus:ring-indigo-500/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1"
                      />
                    </div>

                    {infoNotice && (
                      <div className="flex items-start gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs text-emerald-800">
                        <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
                        <span>{infoNotice}</span>
                      </div>
                    )}

                    {error && (
                      <div
                        role="alert"
                        className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-700"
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

                  <div className="border-t border-slate-100 pt-3 text-center">
                    <button
                      type="button"
                      onClick={() => switchMode("reset")}
                      className="text-xs font-medium text-indigo-600 hover:underline"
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
                    className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 transition hover:text-slate-800"
                  >
                    <ArrowLeft className="h-3.5 w-3.5" />
                    <span>{t.auth.backToSignIn}</span>
                  </button>
                  <div>
                    <h2 className="text-lg font-bold text-slate-900">{t.auth.resetPasswordTitle}</h2>
                    <p className="mt-1 text-xs leading-relaxed text-slate-500">
                      {t.auth.resetPasswordSubtitle}
                    </p>
                  </div>
                  <form onSubmit={handleResetSubmit} className="space-y-4">
                    <div>
                      <label
                        htmlFor={resetTokenId}
                        className="mb-1.5 block text-xs font-semibold text-slate-700"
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
                        className="h-11 w-full rounded-xl border border-slate-200/90 bg-slate-50/70 px-3.5 font-mono text-xs text-slate-900 placeholder:font-sans placeholder:text-slate-400 transition focus:border-indigo-500 focus:bg-[var(--surface-input-focus)] focus:ring-4 focus:ring-indigo-500/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1"
                      />
                    </div>

                    <div>
                      <label
                        htmlFor={newPasswordId}
                        className="mb-1.5 block text-xs font-semibold text-slate-700"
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
                          className="h-11 w-full rounded-xl border border-slate-200/90 bg-slate-50/70 pr-11 pl-3.5 text-sm text-slate-900 placeholder:text-slate-400 transition focus:border-indigo-500 focus:bg-[var(--surface-input-focus)] focus:ring-4 focus:ring-indigo-500/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1"
                        />
                        <button
                          type="button"
                          onClick={() => setShowNewPassword((v) => !v)}
                          aria-label={showNewPassword ? t.auth.hidePassword : t.auth.showPassword}
                          className="absolute inset-y-0 right-0 flex items-center px-3.5 text-slate-400 transition hover:text-slate-600"
                        >
                          {showNewPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                        </button>
                      </div>
                    </div>

                    <div>
                      <label
                        htmlFor={confirmPasswordId}
                        className="mb-1.5 block text-xs font-semibold text-slate-700"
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
                        className="h-11 w-full rounded-xl border border-slate-200/90 bg-slate-50/70 px-3.5 text-sm text-slate-900 placeholder:text-slate-400 transition focus:border-indigo-500 focus:bg-[var(--surface-input-focus)] focus:ring-4 focus:ring-indigo-500/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1"
                      />
                    </div>

                    {error && (
                      <div
                        role="alert"
                        className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-700"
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
