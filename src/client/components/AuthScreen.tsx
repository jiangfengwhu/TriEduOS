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
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useEffect, useId, useRef, useState, type CSSProperties, type SubmitEvent } from "react";
import type { AuthUser, WorkspaceRole } from "../../shared/types";
import { useI18n } from "../i18n/context";
import {
  classifyForgotPasswordError,
  extractResetTokenFromLocation,
  stripResetTokenFromURL,
} from "../lib/account-recovery";
import { type AIStatusResponse, fetchAIStatus } from "../lib/ai-settings-api";
import {
  getAuthRecoveryStatus,
  loginAccount,
  loginDemoAccount,
  registerAccount,
  requestPasswordResetApi,
  resetPasswordApi,
} from "../lib/api";
import { getLocalizedErrorMessage } from "../lib/errors";
import {
  clearPendingCodeFromBrowser,
  resolveAuthDeepLinkLock,
} from "../lib/invite-codes";
import { cn } from "../lib/utils";
import { useTheme, type AppearanceTheme } from "../theme/context";
import {
  AuthParentTrendSvg,
  AuthStudentConstellationSvg,
  AuthTeacherPreviewSvg,
} from "./common/EduIllustrations";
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
  initialMode?: AuthViewMode;
  pendingJoinCode?: string | null;
  pendingLinkCode?: string | null;
  onClearInviteCode?: () => void;
}

export type AuthViewMode = "login" | "register" | "forgot" | "reset";

export const AUTH_CAROUSEL_INTERVAL_MS = 5000;
export const AUTH_SHOWCASE_ORDER: readonly WorkspaceRole[] = ["teacher", "student", "parent"];

export function shouldShowRoleSelector(mode: AuthViewMode): boolean {
  return mode === "register";
}

function getInitialResetToken(): string {
  if (typeof window === "undefined") return "";
  return extractResetTokenFromLocation(window.location);
}

export function AuthScreen({
  onAuthenticated,
  sessionExpired = false,
  onDismissSessionExpired,
  initialMode,
  pendingJoinCode = null,
  pendingLinkCode = null,
  onClearInviteCode,
}: AuthScreenProps) {
  const { locale, setLocale, t } = useI18n();
  const { theme, setTheme } = useTheme();
  const shouldReduceMotion = useReducedMotion();

  const [inviteDismissed, setInviteDismissed] = useState(false);
  const deepLinkLock = resolveAuthDeepLinkLock(
    inviteDismissed ? null : pendingJoinCode,
    inviteDismissed ? null : pendingLinkCode,
  );

  const initialResetToken = getInitialResetToken();
  const [mode, setMode] = useState<AuthViewMode>(
    initialMode ??
      (initialResetToken
        ? "reset"
        : deepLinkLock.kind
          ? "register"
          : "login"),
  );
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [displayName, setDisplayName] = useState("");
  const [role, setRole] = useState<WorkspaceRole>(deepLinkLock.lockedRole ?? "teacher");
  const [activeSlideIndex, setActiveSlideIndex] = useState(0);
  const [isCarouselPaused, setIsCarouselPaused] = useState(false);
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
  const [aiStatus, setAiStatus] = useState<AIStatusResponse | null>(null);
  const [aiStatusLoaded, setAiStatusLoaded] = useState(false);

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

  const activeShowcaseRole: WorkspaceRole = AUTH_SHOWCASE_ORDER[activeSlideIndex];
  const effectiveRole: WorkspaceRole = deepLinkLock.lockedRole ?? role;
  const activeFormRole: WorkspaceRole = mode === "register" ? effectiveRole : (deepLinkLock.lockedRole ?? "teacher");

  useEffect(() => {
    if (deepLinkLock.lockedRole) {
      setRole(deepLinkLock.lockedRole);
    }
  }, [deepLinkLock.lockedRole]);

  function handleClearInvite() {
    setInviteDismissed(true);
    clearPendingCodeFromBrowser("join");
    clearPendingCodeFromBrowser("link");
    onClearInviteCode?.();
  }

  const remainingMsRef = useRef(AUTH_CAROUSEL_INTERVAL_MS);
  const slideStartedAtRef = useRef<number | null>(null);

  useEffect(() => {
    remainingMsRef.current = AUTH_CAROUSEL_INTERVAL_MS;
  }, [activeSlideIndex]);

  useEffect(() => {
    if (shouldReduceMotion || isCarouselPaused) {
      if (slideStartedAtRef.current !== null) {
        const elapsed = Date.now() - slideStartedAtRef.current;
        remainingMsRef.current = Math.max(250, remainingMsRef.current - elapsed);
        slideStartedAtRef.current = null;
      }
      return;
    }

    slideStartedAtRef.current = Date.now();
    const timerId = window.setTimeout(() => {
      slideStartedAtRef.current = null;
      remainingMsRef.current = AUTH_CAROUSEL_INTERVAL_MS;
      setActiveSlideIndex((prev) => (prev + 1) % AUTH_SHOWCASE_ORDER.length);
    }, remainingMsRef.current);

    return () => {
      window.clearTimeout(timerId);
    };
  }, [activeSlideIndex, isCarouselPaused, shouldReduceMotion]);

  useEffect(() => {
    if (typeof document !== "undefined") {
      document.documentElement.dataset.role = activeFormRole;
    }
  }, [activeFormRole]);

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

  useEffect(() => {
    const controller = new AbortController();
    void fetchAIStatus(controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) {
          setAiStatus(res);
          setAiStatusLoaded(true);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setAiStatus(null);
          setAiStatusLoaded(true);
        }
      });
    return () => controller.abort();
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
              role: effectiveRole,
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
  }> = [
    { id: "light", title: t.theme.light, icon: Sun },
    { id: "dark", title: t.theme.dark, icon: Moon },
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
      badgeTone: "border border-[var(--tone-info-border)] bg-[var(--tone-info-bg)] text-[var(--tone-info-ink)]",
    },
    {
      role: "student",
      label: t.auth.demoStudentBtn,
      icon: GraduationCap,
      badgeTone: "border border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] text-[var(--tone-success-ink)]",
    },
    {
      role: "parent",
      label: t.auth.demoParentBtn,
      icon: HeartHandshake,
      badgeTone: "border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] text-[var(--tone-warning-ink)]",
    },
  ];

  const showcaseSlides: Array<{
    indexLabel: string;
    role: WorkspaceRole;
    beamTone: "indigo" | "emerald" | "amber";
    dotClass: string;
    iconClass: string;
    pillClass: string;
    kpiClass: string;
    progressBarClass: string;
    icon: typeof Sparkles;
    title: string;
    tag: string;
    detail: string;
    kpi: string;
    visualHeading: string;
    metricLabel: string;
    stat1Label: string;
    stat1Value: string;
    stat2Label: string;
    stat2Value: string;
  }> = [
    {
      indexLabel: "01",
      role: "teacher",
      beamTone: "indigo",
      dotClass: "bg-zinc-200",
      iconClass: "text-zinc-200",
      pillClass: "auth-obsidian-pill-indigo",
      kpiClass: "text-zinc-100",
      progressBarClass: "bg-zinc-200",
      icon: Sparkles,
      title: t.auth.previewTeacherTitle,
      tag: t.auth.previewTeacherTag,
      detail: t.auth.previewTeacherDetail,
      kpi: "98%",
      visualHeading: t.auth.carouselTeacherHeading,
      metricLabel: t.auth.previewTeacherMetric,
      stat1Label: t.auth.carouselTeacherStat1Label,
      stat1Value: t.auth.carouselTeacherStat1Value,
      stat2Label: t.auth.carouselTeacherStat2Label,
      stat2Value: t.auth.carouselTeacherStat2Value,
    },
    {
      indexLabel: "02",
      role: "student",
      beamTone: "emerald",
      dotClass: "bg-emerald-400",
      iconClass: "text-emerald-300",
      pillClass: "auth-obsidian-pill-emerald",
      kpiClass: "text-emerald-300",
      progressBarClass: "bg-emerald-300",
      icon: Lightbulb,
      title: t.auth.previewStudentTitle,
      tag: t.auth.previewStudentTag,
      detail: t.auth.previewStudentDetail,
      kpi: "14 / 16",
      visualHeading: t.auth.carouselStudentHeading,
      metricLabel: t.auth.previewStudentMetric,
      stat1Label: t.auth.carouselStudentStat1Label,
      stat1Value: t.auth.carouselStudentStat1Value,
      stat2Label: t.auth.carouselStudentStat2Label,
      stat2Value: t.auth.carouselStudentStat2Value,
    },
    {
      indexLabel: "03",
      role: "parent",
      beamTone: "amber",
      dotClass: "bg-amber-300",
      iconClass: "text-amber-300",
      pillClass: "auth-obsidian-pill-amber",
      kpiClass: "text-amber-300",
      progressBarClass: "bg-amber-300",
      icon: BarChart3,
      title: t.auth.previewParentTitle,
      tag: t.auth.previewParentTag,
      detail: t.auth.previewParentDetail,
      kpi: "+18%",
      visualHeading: t.auth.carouselParentHeading,
      metricLabel: t.auth.previewParentMetric,
      stat1Label: t.auth.carouselParentStat1Label,
      stat1Value: t.auth.carouselParentStat1Value,
      stat2Label: t.auth.carouselParentStat2Label,
      stat2Value: t.auth.carouselParentStat2Value,
    },
  ];

  const activeSlide = showcaseSlides[activeSlideIndex];
  const carouselDurationStyle = {
    "--carousel-duration": `${AUTH_CAROUSEL_INTERVAL_MS}ms`,
  } as CSSProperties;

  const renderUtilityControls = (compact = false) => (
    <div className="flex shrink-0 items-center gap-2">
      {/* 2-State Day / Dark Appearance Toggle */}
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
        {themeOptions.map(({ id, title, icon: Icon }) => {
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
                "inline-flex h-7 items-center justify-center gap-1 rounded-full transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]",
                compact ? "w-7" : "px-2.5 text-xs font-medium",
                active
                  ? compact
                    ? "bg-zinc-100/15 text-zinc-50"
                    : "border border-[var(--surface-border)] bg-[var(--surface-card)] text-[var(--ink-primary)] shadow-2xs"
                  : compact
                    ? "text-[var(--auth-obsidian-secondary)] hover:text-zinc-50"
                    : "border border-transparent text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]",
              )}
            >
              <Icon className="h-3.5 w-3.5 shrink-0" />
              {!compact && <span>{title}</span>}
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
            : "border-[var(--surface-border)] bg-[var(--surface-card)]",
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
                ? "font-semibold text-zinc-50"
                : "font-semibold text-[var(--ink-primary)]"
              : compact
                ? "font-medium text-[var(--auth-obsidian-secondary)] hover:text-zinc-50"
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
                ? "font-semibold text-zinc-50"
                : "font-semibold text-[var(--ink-primary)]"
              : compact
                ? "font-medium text-[var(--auth-obsidian-secondary)] hover:text-zinc-50"
                : "font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]",
          )}
        >
          {t.locale.en}
        </button>
      </div>
    </div>
  );

  return (
    <div className="grid min-h-screen w-full grid-cols-1 grid-rows-[auto_1fr] overflow-x-clip bg-[var(--surface-canvas)] text-[var(--ink-primary)] lg:grid-cols-12 lg:grid-rows-1">
      {/* =====================================================================
       * Mobile Compact Obsidian Brand Header (< lg)
       * Keeps login form immediately visible above the fold on 390x844
       * =================================================================== */}
      <header
        data-active-role={activeFormRole}
        className="auth-obsidian-stage sticky top-0 z-30 border-b border-[var(--surface-hairline)] lg:hidden"
      >
        <div className="auth-obsidian-aurora" aria-hidden="true" />
        <div className="relative z-10 flex h-16 items-center justify-between gap-2 px-4">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-zinc-100/12 bg-zinc-100/[0.06] text-zinc-100">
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
       * Desktop Left Panel: Matte Obsidian (#09090B) & Auto-Rotating Role Showcase
       * =================================================================== */}
      <aside
        data-active-role={activeShowcaseRole}
        className="auth-obsidian-stage relative hidden flex-col border-r border-[var(--auth-obsidian-border)] px-10 py-8 lg:col-span-6 lg:flex xl:col-span-7 xl:px-14 xl:py-10"
      >
        {/* Subtle Top Spotlight + Micro-Grid + Dot Texture */}
        <div className="auth-obsidian-aurora" aria-hidden="true" />
        <AnimatedGridPattern
          width={48}
          height={48}
          maxOpacity={0.09}
          className="text-[var(--auth-obsidian-grid)] [mask-image:radial-gradient(640px_circle_at_50%_38%,white,transparent)]"
        />
        <DotPattern
          width={24}
          height={24}
          cr={0.8}
          className="text-[var(--auth-obsidian-dots)] opacity-45 [mask-image:radial-gradient(540px_circle_at_32%_22%,white,transparent)]"
        />

        <div className="relative z-10 mx-auto flex h-full w-full max-w-[560px] flex-col justify-between">
          {/* Brand Bar */}
          <div className="flex items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-zinc-100/12 bg-zinc-100/[0.06] text-zinc-100">
                <GraduationCap className="h-4.5 w-4.5" />
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <span className="text-[16px] font-semibold tracking-tight text-zinc-50">
                    {t.brand.name}
                  </span>
                  <Badge variant="obsidian" className="text-[10px] font-medium">
                    {t.brand.k12Badge}
                  </Badge>
                </div>
                <p className="text-xs text-[var(--auth-obsidian-secondary)]">{t.brand.subtitle}</p>
              </div>
            </div>

            <Badge
              variant="obsidian"
              data-testid="auth-ai-status-badge"
              title={
                aiStatus
                  ? `${aiStatus.provider}${aiStatus.model ? ` · ${aiStatus.model}` : ""}${aiStatus.degradeReason ? ` — ${aiStatus.degradeReason}` : ""}`
                  : undefined
              }
              className="gap-2 px-2.5 py-1 text-[11px] font-medium"
            >
              <span
                className={cn(
                  "h-1.5 w-1.5 rounded-full",
                  !aiStatusLoaded
                    ? "bg-zinc-400"
                    : aiStatus?.ready && !aiStatus.degraded
                      ? "bg-emerald-400"
                      : "bg-amber-400",
                )}
                aria-hidden="true"
              />
              <span>
                {!aiStatusLoaded
                  ? t.brand.engineCheckingPill
                  : aiStatus?.ready && !aiStatus.degraded
                    ? t.brand.engineReadyPill
                    : t.brand.engineMockPill}
              </span>
            </Badge>
          </div>

          {/* Vertically Centered Brand Narrative + v3 Tri-Role Layered Product Preview Deck */}
          <div className="my-auto py-4">
            <BlurFade delay={0.04} yOffset={6}>
              <h1 className="max-w-xl text-[30px] leading-[1.18] font-semibold tracking-tight text-zinc-50 xl:text-[36px]">
                {t.auth.welcomeTitle}
                <br />
                <span className="text-[var(--auth-obsidian-secondary)]">
                  {t.auth.welcomeTitleLine2}
                </span>
              </h1>
              <p className="mt-2.5 max-w-md text-[13px] leading-relaxed text-[var(--auth-obsidian-secondary)]">
                {t.auth.welcomeSubtitle}
              </p>
            </BlurFade>

            {/* v3 Layered 3-Role Product Preview Stage (Auto-Spotlight + Clickable Focus) */}
            <BlurFade delay={0.1} yOffset={8}>
              <section
                data-testid="auth-trirole-anchor"
                data-active-role={activeShowcaseRole}
                data-slide-index={activeSlideIndex}
                data-carousel-paused={isCarouselPaused ? "true" : "false"}
                role="region"
                aria-roledescription="carousel"
                aria-label={t.auth.carouselAriaLabel}
                tabIndex={0}
                onMouseEnter={() => setIsCarouselPaused(true)}
                onMouseLeave={() => setIsCarouselPaused(false)}
                onFocus={() => setIsCarouselPaused(true)}
                onBlur={() => setIsCarouselPaused(false)}
                className="auth-bento-shell relative mt-6 overflow-hidden rounded-2xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-300"
              >
                <BorderBeam tone={activeSlide.beamTone} duration={9} />

                {/* Minimal Architectural Header Strip */}
                <div className="flex items-center justify-between border-b border-[var(--auth-obsidian-border)] px-5 py-2.5">
                  <div className="flex items-center gap-2 text-[11px] font-medium text-[var(--auth-obsidian-secondary)]">
                    <span
                      className={cn(
                        "h-1.5 w-1.5 rounded-full transition-colors duration-300",
                        activeSlide.dotClass,
                      )}
                      aria-hidden="true"
                    />
                    <span>{t.brand.name}</span>
                    <span className="text-[var(--auth-obsidian-muted)]" aria-hidden="true">
                      /
                    </span>
                    <span className="text-zinc-200">{t.roles[activeShowcaseRole]}</span>
                  </div>
                  <div className="flex items-center gap-2.5 font-mono text-[10px] tracking-wider text-[var(--auth-obsidian-muted)] uppercase tabular-nums">
                    <span>
                      {isCarouselPaused && !shouldReduceMotion
                        ? t.auth.carouselPausedLabel
                        : "K12 · OS"}
                    </span>
                    <span className="text-zinc-300">{activeSlide.indexLabel} / 03</span>
                  </div>
                </div>

                {/* Sculpted Layered 3-Card Product Preview Deck */}
                <div data-testid="auth-role-carousel" className="relative p-4 xl:p-5">
                  <div className="grid grid-cols-1 gap-3 xl:grid-cols-12">
                    {/* Card 01: Teacher AI Lesson Prep */}
                    {(() => {
                      const slide = showcaseSlides[0];
                      const isActive = activeSlideIndex === 0;
                      const Icon = slide.icon;
                      return (
                        <button
                          type="button"
                          onClick={() => setActiveSlideIndex(0)}
                          data-testid="auth-carousel-slide-teacher"
                          aria-pressed={isActive}
                          className={cn(
                            "auth-preview-deck-card rounded-xl p-3.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-300 xl:col-span-6",
                            isActive && "auth-preview-deck-card-active",
                          )}
                        >
                          <div className="flex flex-col gap-2">
                            <div className="flex items-center gap-2">
                              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-zinc-100/10 bg-zinc-100/[0.05] text-zinc-200">
                                <Icon className="h-3.5 w-3.5" />
                              </span>
                              <span className="text-xs font-semibold leading-snug text-zinc-100">
                                {slide.title}
                              </span>
                            </div>
                            <span
                              className={cn(
                                "w-fit rounded-full border px-2 py-0.5 text-[10px] font-medium",
                                slide.pillClass,
                              )}
                            >
                              {slide.tag}
                            </span>
                          </div>
                          <div className="mt-2.5 rounded-lg border border-zinc-100/[0.06] bg-zinc-950/45 px-3 py-2.5">
                            <p className="truncate text-[11px] font-medium text-zinc-200">
                              {slide.visualHeading}
                            </p>
                            <AuthTeacherPreviewSvg className="mt-2 h-8 w-full text-zinc-200" />
                          </div>
                          <div className="mt-2.5 flex flex-wrap items-center justify-between gap-1 text-[11px]">
                            <span className="text-[var(--auth-obsidian-secondary)]">
                              {slide.stat1Label}
                            </span>
                            <span className="shrink-0 font-mono font-semibold text-emerald-300 tabular-nums">
                              {slide.kpi}
                            </span>
                          </div>
                        </button>
                      );
                    })()}

                    {/* Card 02: Student Knowledge Constellation (gently staggered on xl) */}
                    {(() => {
                      const slide = showcaseSlides[1];
                      const isActive = activeSlideIndex === 1;
                      const Icon = slide.icon;
                      return (
                        <button
                          type="button"
                          onClick={() => setActiveSlideIndex(1)}
                          data-testid="auth-carousel-slide-student"
                          aria-pressed={isActive}
                          className={cn(
                            "auth-preview-deck-card rounded-xl p-3.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-300 xl:col-span-6 xl:mt-5",
                            isActive && "auth-preview-deck-card-active",
                          )}
                        >
                          <div className="flex flex-col gap-2">
                            <div className="flex items-center gap-2">
                              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-emerald-400/20 bg-emerald-400/10 text-emerald-300">
                                <Icon className="h-3.5 w-3.5" />
                              </span>
                              <span className="text-xs font-semibold leading-snug text-zinc-100">
                                {slide.title}
                              </span>
                            </div>
                            <span
                              className={cn(
                                "w-fit rounded-full border px-2 py-0.5 text-[10px] font-medium",
                                slide.pillClass,
                              )}
                            >
                              {slide.tag}
                            </span>
                          </div>
                          <div className="mt-2.5 rounded-lg border border-zinc-100/[0.06] bg-zinc-950/45 px-3 py-2">
                            <AuthStudentConstellationSvg className="h-11 w-full text-zinc-200" />
                          </div>
                          <div className="mt-2.5 flex flex-wrap items-center justify-between gap-1 text-[11px]">
                            <span className="text-[var(--auth-obsidian-secondary)]">
                              {slide.visualHeading}
                            </span>
                            <span className="shrink-0 font-mono font-semibold text-emerald-300 tabular-nums">
                              {slide.kpi}
                            </span>
                          </div>
                        </button>
                      );
                    })()}

                    {/* Card 03: Parent Growth Journal (spanning bottom-left with depth balance) */}
                    {(() => {
                      const slide = showcaseSlides[2];
                      const isActive = activeSlideIndex === 2;
                      const Icon = slide.icon;
                      return (
                        <button
                          type="button"
                          onClick={() => setActiveSlideIndex(2)}
                          data-testid="auth-carousel-slide-parent"
                          aria-pressed={isActive}
                          className={cn(
                            "auth-preview-deck-card rounded-xl p-3.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-300 xl:col-span-12",
                            isActive && "auth-preview-deck-card-active",
                          )}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex min-w-0 items-center gap-2">
                              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-amber-400/20 bg-amber-400/10 text-amber-300">
                                <Icon className="h-3.5 w-3.5" />
                              </span>
                              <span className="truncate text-xs font-semibold text-zinc-100">
                                {slide.title}
                              </span>
                              <span
                                className={cn(
                                  "rounded-full border px-2 py-0.5 text-[10px] font-medium",
                                  slide.pillClass,
                                )}
                              >
                                {slide.tag}
                              </span>
                            </div>
                            <span className="font-mono text-xs font-semibold text-amber-300 tabular-nums">
                              {slide.kpi} · {slide.metricLabel}
                            </span>
                          </div>
                          <div className="mt-2.5 grid grid-cols-1 items-center gap-3 sm:grid-cols-12">
                            <p className="text-[11px] leading-relaxed text-[var(--auth-obsidian-secondary)] sm:col-span-7">
                              {slide.detail}
                            </p>
                            <div className="rounded-lg border border-zinc-100/[0.06] bg-zinc-950/45 px-2.5 py-1.5 sm:col-span-5">
                              <AuthParentTrendSvg className="h-7 w-full" />
                            </div>
                          </div>
                        </button>
                      );
                    })()}
                  </div>

                  {/* Active Spotlight Narrative Strip */}
                  <div className="mt-3 rounded-xl border border-[var(--auth-obsidian-border)] bg-zinc-950/40 px-3.5 py-2.5">
                    <AnimatePresence mode="wait" initial={false}>
                      <motion.div
                        key={activeSlide.role}
                        initial={shouldReduceMotion ? false : { opacity: 0, y: 4 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={shouldReduceMotion ? undefined : { opacity: 0, y: -4 }}
                        transition={
                          shouldReduceMotion
                            ? { duration: 0 }
                            : { duration: 0.24, ease: [0.16, 1, 0.3, 1] }
                        }
                        className="flex flex-wrap items-center justify-between gap-2 text-[11px]"
                      >
                        <div className="flex min-w-0 items-center gap-2">
                          <span className="font-mono font-semibold text-zinc-300 tabular-nums">
                            {activeSlide.indexLabel}
                          </span>
                          <span className="truncate text-[var(--auth-obsidian-secondary)]">
                            {activeSlide.detail}
                          </span>
                        </div>
                        <div className="flex shrink-0 items-center gap-2 font-mono text-[11px] text-zinc-200 tabular-nums">
                          <span>{activeSlide.stat1Value}</span>
                          <span className="text-[var(--auth-obsidian-muted)]">·</span>
                          <span>{activeSlide.stat2Value}</span>
                        </div>
                      </motion.div>
                    </AnimatePresence>
                  </div>
                </div>

                {/* Bottom Ultra-Thin Auto-Progress Strip & 01 / 02 / 03 Role Index */}
                <div className="border-t border-[var(--auth-obsidian-border)] px-5 py-2.5">
                  <div className="grid grid-cols-3 gap-3">
                    {showcaseSlides.map((slide, idx) => {
                      const isActive = idx === activeSlideIndex;
                      const isCompleted = idx < activeSlideIndex;
                      return (
                        <button
                          key={slide.role}
                          type="button"
                          onClick={() => setActiveSlideIndex(idx)}
                          className="space-y-1.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-300"
                        >
                          <div className="flex items-center justify-between text-[10px]">
                            <span
                              className={cn(
                                "font-mono font-semibold tabular-nums transition-colors duration-200",
                                isActive ? "text-zinc-100" : "text-[var(--auth-obsidian-muted)]",
                              )}
                            >
                              {slide.indexLabel}
                            </span>
                            <span
                              className={cn(
                                "truncate transition-colors duration-200",
                                isActive
                                  ? "text-zinc-300"
                                  : "text-[var(--auth-obsidian-muted)]",
                              )}
                            >
                              {t.roles[slide.role]}
                            </span>
                          </div>
                          <div className="auth-obsidian-progress-track h-[2px] w-full overflow-hidden rounded-full">
                            {isActive ? (
                              <div
                                key={`progress-${activeSlideIndex}`}
                                style={carouselDurationStyle}
                                data-paused={isCarouselPaused || shouldReduceMotion ? "true" : "false"}
                                className={cn(
                                  "auth-carousel-progress-fill h-full w-full rounded-full",
                                  slide.progressBarClass,
                                )}
                              />
                            ) : (
                              <div
                                className={cn(
                                  "h-full rounded-full transition-opacity duration-300",
                                  isCompleted ? "w-full bg-zinc-500/45" : "w-0",
                                )}
                              />
                            )}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              </section>
            </BlurFade>
          </div>

          {/* Bottom Value Pillars & Editorial Motto */}
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-[var(--auth-obsidian-border)] pt-4 text-xs text-[var(--auth-obsidian-secondary)]">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
              <div className="inline-flex items-center gap-1.5">
                <BookOpen className="h-3.5 w-3.5 text-zinc-300" />
                <span>{t.brand.highlightTeacher}</span>
              </div>
              <div className="inline-flex items-center gap-1.5">
                <Lightbulb className="h-3.5 w-3.5 text-emerald-300/85" />
                <span>{t.brand.highlightStudent}</span>
              </div>
              <div className="inline-flex items-center gap-1.5">
                <BarChart3 className="h-3.5 w-3.5 text-amber-300/85" />
                <span>{t.brand.highlightParent}</span>
              </div>
            </div>
            <span className="hidden text-[11px] text-[var(--auth-obsidian-muted)] xl:inline">
              {t.auth.v3BrandFooterMotto}
            </span>
          </div>
        </div>
      </aside>

      {/* =====================================================================
       * Right Panel: Matte Architectural Login Card
       * =================================================================== */}
      <main className="k12-auth-canvas flex flex-1 flex-col justify-between px-4 py-5 sm:px-6 lg:col-span-6 lg:px-10 lg:py-8 xl:col-span-5 xl:px-12 xl:py-10">
        {/* Desktop Top Utility Controls */}
        <div className="hidden items-center justify-end lg:flex">
          {renderUtilityControls(false)}
        </div>

        <div className="mx-auto flex w-full max-w-[420px] flex-1 flex-col justify-center py-2 sm:py-4">
          <BlurFade delay={0.05} yOffset={8}>
            <div className="auth-floating-card rounded-2xl p-5 sm:p-7">
              {deepLinkLock.kind && deepLinkLock.code && (
                <div
                  role="status"
                  data-testid="auth-invite-banner"
                  className="mb-4 rounded-xl border border-[var(--role-border)] bg-[var(--role-soft)] px-3.5 py-3 text-xs text-[var(--ink-primary)]"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="space-y-1">
                      <p className="font-semibold text-[var(--role-primary)]">
                        {deepLinkLock.kind === "join"
                          ? t.auth.joinInviteBannerTitle
                          : t.auth.linkInviteBannerTitle}
                      </p>
                      <p className="leading-relaxed text-[var(--ink-secondary)]">
                        {(deepLinkLock.kind === "join"
                          ? t.auth.joinInviteBannerDesc
                          : t.auth.linkInviteBannerDesc
                        ).replace("{code}", deepLinkLock.code)}
                      </p>
                    </div>
                    <button
                      type="button"
                      data-testid="auth-clear-invite-btn"
                      onClick={handleClearInvite}
                      className="shrink-0 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] px-2 py-1 text-[11px] font-medium text-[var(--ink-secondary)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                    >
                      {t.auth.clearInviteCodeBtn}
                    </button>
                  </div>
                </div>
              )}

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
                      {mode === "login" ? t.auth.v3CardWelcomeTitle : t.auth.v3CardRegisterTitle}
                    </h2>
                    <p className="mt-1 text-xs text-[var(--ink-secondary)]">
                      {mode === "login"
                        ? t.auth.v3CardWelcomeSubtitle
                        : t.auth.v3CardRegisterSubtitle}
                    </p>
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
                    <AnimatePresence initial={false}>
                      {shouldShowRoleSelector(mode) && (
                        <motion.div
                          key="register-role-selector"
                          data-testid="register-role-selector"
                          initial={shouldReduceMotion ? false : { opacity: 0, height: 0, y: -4 }}
                          animate={{ opacity: 1, height: "auto", y: 0 }}
                          exit={shouldReduceMotion ? undefined : { opacity: 0, height: 0, y: -4 }}
                          transition={
                            shouldReduceMotion
                              ? { duration: 0 }
                              : { duration: 0.22, ease: [0.16, 1, 0.3, 1] }
                          }
                          className="overflow-hidden"
                        >
                          <div className="pb-0.5">
                            <span className="mb-1.5 block text-[11px] font-semibold tracking-tight text-[var(--ink-secondary)]">
                              {t.auth.selectRoleLabel}
                            </span>
                            {deepLinkLock.lockedRole ? (
                              <div
                                data-testid="auth-role-locked-badge"
                                className="flex items-center justify-between gap-2 rounded-xl border border-[var(--role-border)] bg-[var(--role-soft)] px-3 py-2 text-xs font-semibold text-[var(--role-primary)]"
                              >
                                <span className="inline-flex items-center gap-1.5">
                                  <Lock className="h-3.5 w-3.5 shrink-0" />
                                  <span>
                                    {deepLinkLock.lockedRole === "student"
                                      ? t.auth.roleLockedStudentHint
                                      : t.auth.roleLockedParentHint}
                                  </span>
                                </span>
                                <span className="rounded-md bg-[var(--surface-card)] px-2 py-0.5 text-[11px] text-[var(--ink-primary)]">
                                  {deepLinkLock.lockedRole === "student"
                                    ? t.roles.student
                                    : t.roles.parent}
                                </span>
                              </div>
                            ) : (
                              <SegmentedControl
                                value={role}
                                onValueChange={setRole}
                                options={roleSegmentOptions}
                                ariaLabel={t.auth.selectRoleLabel}
                                size="sm"
                              />
                            )}
                          </div>
                        </motion.div>
                      )}
                    </AnimatePresence>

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

        {/* Subtle Security & Privacy Footer */}
        <p className="mt-4 text-center text-[11px] text-[var(--ink-muted)]">
          {t.auth.v3SecurityFooter}
        </p>
      </main>
    </div>
  );
}
