import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  BarChart3,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Eye,
  EyeOff,
  Globe,
  GraduationCap,
  Hash,
  HeartHandshake,
  KeyRound,
  Lightbulb,
  Lock,
  Mail,
  Moon,
  Phone,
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
  claimStudentAccount,
  getAuthRecoveryStatus,
  loginAccount,
  loginDemoAccount,
  registerAccount,
  registerParentWithPhone,
  requestPasswordResetApi,
  resetPasswordApi,
  startSandboxTour,
} from "../lib/api";
import { getLocalizedErrorMessage } from "../lib/errors";
import {
  clearPendingCodeFromBrowser,
  resolveAuthDeepLinkLock,
} from "../lib/invite-codes";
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
  initialMode?: AuthViewMode;
  pendingJoinCode?: string | null;
  pendingLinkCode?: string | null;
  onClearInviteCode?: () => void;
}

export type AuthViewMode = "login" | "register" | "claim" | "forgot" | "reset";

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
  const [role, setRole] = useState<WorkspaceRole>(deepLinkLock.lockedRole ?? "student");
  const [activeSlideIndex, setActiveSlideIndex] = useState(0);
  const [isCarouselPaused, setIsCarouselPaused] = useState(false);
  const [registerConfirmPassword, setRegisterConfirmPassword] = useState("");
  const [parentRegMethod, setParentRegMethod] = useState<"phone" | "email">(
    deepLinkLock.kind === "link" ? "phone" : "email",
  );
  const [parentPhone, setParentPhone] = useState("");
  const [parentLinkCodeInput, setParentLinkCodeInput] = useState(
    deepLinkLock.kind === "link" ? (deepLinkLock.code ?? "") : "",
  );
  const [claimCode, setClaimCode] = useState(
    deepLinkLock.kind === "join" ? (deepLinkLock.code ?? "") : "",
  );
  const [claimStudentNo, setClaimStudentNo] = useState("");
  const [claimOptionalEmail, setClaimOptionalEmail] = useState("");

  // Password recovery state
  const [resetToken, setResetToken] = useState(initialResetToken);
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [infoNotice, setInfoNotice] = useState<string | null>(null);
  const [warningNotice, setWarningNotice] = useState<string | null>(null);
  const [emailResetEnabled, setEmailResetEnabled] = useState<boolean | null>(null);
  const [demoLoginEnabled, setDemoLoginEnabled] = useState<boolean>(true);
  const [sandboxTourEnabled, setSandboxTourEnabled] = useState<boolean>(true);
  const [aiStatus, setAiStatus] = useState<AIStatusResponse | null>(null);
  const [aiStatusLoaded, setAiStatusLoaded] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [demoLoading, setDemoLoading] = useState<WorkspaceRole | null>(null);
  const [sandboxLoading, setSandboxLoading] = useState<WorkspaceRole | null>(null);
  const [demoAccountsExpanded, setDemoAccountsExpanded] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const displayNameId = useId();
  const emailId = useId();
  const passwordId = useId();
  const registerConfirmPasswordId = useId();
  const parentPhoneId = useId();
  const parentLinkCodeId = useId();
  const claimCodeId = useId();
  const claimStudentNoId = useId();
  const claimOptionalEmailId = useId();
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
    if (deepLinkLock.kind === "link" && deepLinkLock.code) {
      setParentRegMethod("phone");
      setParentLinkCodeInput(deepLinkLock.code);
    }
    if (deepLinkLock.kind === "join" && deepLinkLock.code) {
      setClaimCode(deepLinkLock.code);
    }
  }, [deepLinkLock.lockedRole, deepLinkLock.kind, deepLinkLock.code]);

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
          if (typeof res.sandboxTourEnabled === "boolean") {
            setSandboxTourEnabled(res.sandboxTourEnabled);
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
    if (mode === "register" || mode === "claim") {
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
      if (mode === "claim") {
        const trimmedCode = claimCode.trim().toUpperCase();
        const isJoinCode = trimmedCode.startsWith("CLS-") || Boolean(deepLinkLock.kind === "join" && deepLinkLock.code === trimmedCode);
        const res = await claimStudentAccount({
          joinCode: isJoinCode ? trimmedCode : undefined,
          schoolCode: isJoinCode ? undefined : trimmedCode,
          displayName: displayName.trim(),
          studentNo: claimStudentNo.trim(),
          password,
          email: claimOptionalEmail.trim() || undefined,
          preferredLocale: locale,
        });
        onAuthenticated(res.user);
        return;
      }

      if (mode === "register" && effectiveRole === "parent" && parentRegMethod === "phone") {
        const linkCodeToUse = (deepLinkLock.kind === "link" ? deepLinkLock.code : "") || parentLinkCodeInput.trim();
        const res = await registerParentWithPhone({
          phone: parentPhone.trim(),
          password,
          displayName: displayName.trim(),
          linkCode: linkCodeToUse,
          preferredLocale: locale,
        });
        onAuthenticated(res.user);
        return;
      }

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

  async function handleSandboxTour(targetRole: WorkspaceRole) {
    setError(null);
    setInfoNotice(null);
    setSandboxLoading(targetRole);
    try {
      const res = await startSandboxTour(targetRole);
      onAuthenticated(res.user);
    } catch (err) {
      setError(getLocalizedErrorMessage(err, t, t.auth.authErrorDefault));
    } finally {
      setSandboxLoading(null);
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
  const ActiveSlideIcon = activeSlide.icon;
  const carouselDurationStyle = {
    "--carousel-duration": `${AUTH_CAROUSEL_INTERVAL_MS}ms`,
  } as CSSProperties;

  const renderUtilityControls = (compact = false) => (
    <div className={cn("flex shrink-0 items-center", compact ? "gap-1.5" : "gap-2.5")}>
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
                "inline-flex h-7 items-center justify-center gap-1.5 rounded-full transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]",
                compact ? "w-7" : "px-3 text-[13px] font-medium",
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
          "inline-flex shrink-0 items-center gap-1 rounded-full border text-[13px] whitespace-nowrap",
          compact
            ? "auth-obsidian-badge px-2 py-1"
            : "border-[var(--surface-border)] bg-[var(--surface-card)] px-3 py-1",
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
        <div className="relative z-10 flex min-h-16 items-center justify-between gap-2.5 px-4 py-2.5">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-zinc-100/12 bg-zinc-100/[0.06] text-zinc-100">
              <GraduationCap className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <div className="text-[15px] leading-snug font-bold tracking-tight text-white">
                {t.brand.name}
              </div>
              <p className="text-[13px] leading-snug text-[var(--auth-obsidian-secondary)]">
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

        <div className="relative z-10 mx-auto flex h-full w-full max-w-[580px] flex-col justify-between">
          {/* Brand Bar */}
          <div className="flex items-center justify-between gap-4">
            <div className="flex items-center gap-3.5">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-zinc-100/12 bg-zinc-100/[0.06] text-zinc-100">
                <GraduationCap className="h-5 w-5" />
              </div>
              <div>
                <div className="text-[16px] leading-snug font-bold tracking-tight text-zinc-50">
                  {t.brand.name}
                </div>
                <p className="mt-0.5 text-[13px] leading-snug text-[var(--auth-obsidian-secondary)]">
                  {t.brand.subtitle}
                </p>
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
              className="gap-2 px-3.5 py-1.5 text-[13px] font-medium"
            >
              <span
                className={cn(
                  "h-2 w-2 rounded-full",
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

          {/* Vertically Centered Brand Narrative + Architectural Auto-Rotating Showcase Card */}
          <div className="my-auto py-6">
            <BlurFade delay={0.04} yOffset={6}>
              <h1 className="max-w-lg text-[32px] leading-[1.2] font-bold tracking-tight text-zinc-50 xl:text-[36px]">
                {t.auth.welcomeTitle}
                <br />
                <span className="text-[var(--auth-obsidian-secondary)]">
                  {t.auth.welcomeTitleLine2}
                </span>
              </h1>
              <p className="mt-3 max-w-md text-[14px] leading-relaxed text-[var(--auth-obsidian-secondary)]">
                {t.auth.welcomeSubtitle}
              </p>
            </BlurFade>

            {/* Architectural Auto-Rotating Role Showcase Frame */}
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
                className="auth-bento-shell relative mt-7 overflow-hidden rounded-2xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-300"
              >
                <BorderBeam tone={activeSlide.beamTone} duration={9} />

                {/* Auto-Rotating Role Showcase Body */}
                <div
                  data-testid="auth-role-carousel"
                  className="relative min-h-[272px] p-6"
                >
                  <AnimatePresence mode="wait" initial={false}>
                    <motion.div
                      key={activeSlide.role}
                      data-testid={`auth-carousel-slide-${activeSlide.role}`}
                      initial={shouldReduceMotion ? false : { opacity: 0, y: 8 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={shouldReduceMotion ? undefined : { opacity: 0, y: -8 }}
                      transition={
                        shouldReduceMotion
                          ? { duration: 0 }
                          : { duration: 0.34, ease: [0.16, 1, 0.3, 1] }
                      }
                      className="flex h-full flex-col justify-between gap-4"
                    >
                      {/* Slide Header & Core Narrative */}
                      <div>
                        <div className="flex items-start justify-between gap-4">
                          <div className="flex items-start gap-3.5">
                            <div
                              className={cn(
                                "mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-zinc-100/[0.08] bg-zinc-100/[0.05]",
                                activeSlide.iconClass,
                              )}
                            >
                              <ActiveSlideIcon className="h-5 w-5" />
                            </div>
                            <div className="min-w-0">
                              <h2 className="text-[16px] leading-snug font-semibold tracking-tight text-zinc-100">
                                {activeSlide.title}
                              </h2>
                              <div className="mt-1.5 flex items-center gap-2">
                                <span
                                  className={cn(
                                    "rounded-full border px-2.5 py-0.5 text-[13px] font-medium",
                                    activeSlide.pillClass,
                                  )}
                                >
                                  {activeSlide.tag}
                                </span>
                              </div>
                            </div>
                          </div>
                          <span
                            className={cn(
                              "shrink-0 text-[18px] font-semibold tabular-nums",
                              activeSlide.kpiClass,
                            )}
                          >
                            {activeSlide.kpi}
                          </span>
                        </div>

                        <p className="mt-4 text-[14px] leading-relaxed text-[var(--auth-obsidian-secondary)]">
                          {activeSlide.detail}
                        </p>
                      </div>

                      {/* Architectural Visual Progress Band (Uniform Height Across Slides) */}
                      <div className="auth-obsidian-card flex h-[80px] flex-col justify-between rounded-xl px-4 py-3.5">
                        <div className="flex items-center justify-between gap-3">
                          <span className="truncate text-[13px] font-medium text-zinc-200">
                            {activeSlide.visualHeading}
                          </span>
                          <span className="shrink-0 text-[13px] text-[var(--auth-obsidian-secondary)] tabular-nums">
                            {activeSlide.metricLabel}
                          </span>
                        </div>

                        {activeSlide.role === "teacher" && (
                          <div className="flex items-center gap-2">
                            <div className="auth-obsidian-progress-track h-1.5 flex-1 overflow-hidden rounded-full">
                              <div className="h-full w-[86%] rounded-full bg-zinc-200" />
                            </div>
                            <div className="auth-obsidian-progress-track h-1.5 w-20 overflow-hidden rounded-full">
                              <div className="h-full w-[72%] rounded-full bg-zinc-400" />
                            </div>
                            <div className="auth-obsidian-progress-track h-1.5 w-14 overflow-hidden rounded-full">
                              <div className="h-full w-[94%] rounded-full bg-zinc-300" />
                            </div>
                          </div>
                        )}

                        {activeSlide.role === "student" && (
                          <div className="flex items-center justify-between gap-3">
                            <svg
                              viewBox="0 0 220 26"
                              fill="none"
                              aria-hidden="true"
                              className="h-6 w-full text-emerald-300/85"
                            >
                              <path
                                d="M12 19 L52 7 L96 15 L142 6 L184 14 L208 8 M52 7 L78 21 L142 6"
                                stroke="currentColor"
                                strokeOpacity="0.35"
                                strokeWidth="1.2"
                              />
                              <circle cx="12" cy="19" r="2.5" fill="currentColor" fillOpacity="0.7" />
                              <circle cx="52" cy="7" r="3" fill="currentColor" />
                              <circle cx="78" cy="21" r="2" fill="currentColor" fillOpacity="0.45" />
                              <circle cx="96" cy="15" r="2.6" fill="currentColor" fillOpacity="0.85" />
                              <circle cx="142" cy="6" r="3" fill="currentColor" />
                              <circle cx="184" cy="14" r="2.4" fill="currentColor" fillOpacity="0.8" />
                              <circle cx="208" cy="8" r="2.2" fill="currentColor" fillOpacity="0.65" />
                            </svg>
                          </div>
                        )}

                        {activeSlide.role === "parent" && (
                          <div className="flex items-end justify-between gap-4">
                            <svg
                              viewBox="0 0 180 26"
                              fill="none"
                              aria-hidden="true"
                              className="h-6 flex-1 text-amber-300/85"
                            >
                              <path
                                d="M4 21 C 32 19, 46 16, 74 14 C 102 12, 126 9, 176 5"
                                stroke="currentColor"
                                strokeWidth="1.6"
                                strokeLinecap="round"
                              />
                              <circle cx="74" cy="14" r="2.4" fill="currentColor" fillOpacity="0.7" />
                              <circle cx="128" cy="9" r="2.4" fill="currentColor" fillOpacity="0.85" />
                              <circle cx="176" cy="5" r="3" fill="currentColor" />
                            </svg>
                            <div className="flex h-5 shrink-0 items-end gap-1" aria-hidden="true">
                              <span className="h-2 w-1.5 rounded-xs bg-amber-300/30" />
                              <span className="h-3 w-1.5 rounded-xs bg-amber-300/45" />
                              <span className="h-3.5 w-1.5 rounded-xs bg-amber-300/60" />
                              <span className="h-4 w-1.5 rounded-xs bg-amber-300/80" />
                              <span className="h-5 w-1.5 rounded-xs bg-amber-300" />
                            </div>
                          </div>
                        )}
                      </div>

                      {/* Two-Column Structured Metric Tiles */}
                      <div className="grid grid-cols-2 gap-3.5">
                        <div className="auth-carousel-stat-tile rounded-xl px-4 py-3">
                          <div className="text-[13px] text-[var(--auth-obsidian-muted)]">
                            {activeSlide.stat1Label}
                          </div>
                          <div className="mt-1 text-[15px] font-bold text-zinc-100 tabular-nums">
                            {activeSlide.stat1Value}
                          </div>
                        </div>
                        <div className="auth-carousel-stat-tile rounded-xl px-4 py-3">
                          <div className="text-[13px] text-[var(--auth-obsidian-muted)]">
                            {activeSlide.stat2Label}
                          </div>
                          <div className="mt-1 text-[15px] font-bold text-zinc-100 tabular-nums">
                            {activeSlide.stat2Value}
                          </div>
                        </div>
                      </div>
                    </motion.div>
                  </AnimatePresence>
                </div>

                {/* Bottom Role Tabs & Auto-Progress Strip */}
                <div className="border-t border-[var(--auth-obsidian-border)] px-6 py-4">
                  <div className="grid grid-cols-3 gap-4" role="tablist" aria-label={t.auth.carouselAriaLabel}>
                    {showcaseSlides.map((slide, idx) => {
                      const isActive = idx === activeSlideIndex;
                      const isCompleted = idx < activeSlideIndex;
                      return (
                        <button
                          key={slide.role}
                          type="button"
                          role="tab"
                          aria-selected={isActive}
                          onClick={() => setActiveSlideIndex(idx)}
                          className="group space-y-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-300 rounded-sm"
                        >
                          <div className="flex items-center justify-between gap-2 text-[13px]">
                            <span
                              className={cn(
                                "truncate font-medium transition-colors duration-200",
                                isActive
                                  ? "text-zinc-100"
                                  : "text-[var(--auth-obsidian-muted)] group-hover:text-zinc-200",
                              )}
                            >
                              {t.roles[slide.role]}
                            </span>
                            {isActive && isCarouselPaused && !shouldReduceMotion && (
                              <span className="shrink-0 text-[13px] text-[var(--auth-obsidian-muted)]">
                                {t.auth.carouselPausedLabel}
                              </span>
                            )}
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
                                  "h-full rounded-full transition-[width] duration-300",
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

          {/* Bottom Value Pillars */}
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-[var(--auth-obsidian-border)] pt-5 text-[13px] text-[var(--auth-obsidian-secondary)]">
            <div className="inline-flex items-center gap-2">
              <BookOpen className="h-4 w-4 text-zinc-300" />
              <span>{t.brand.highlightTeacher}</span>
            </div>
            <div className="inline-flex items-center gap-2">
              <Lightbulb className="h-4 w-4 text-emerald-300/85" />
              <span>{t.brand.highlightStudent}</span>
            </div>
            <div className="inline-flex items-center gap-2">
              <BarChart3 className="h-4 w-4 text-amber-300/85" />
              <span>{t.brand.highlightParent}</span>
            </div>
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
                      className="shrink-0 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] px-2 py-1 text-xs font-medium text-[var(--ink-secondary)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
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

              {(mode === "login" || mode === "register" || mode === "claim") && (
                <>
                  {/* Card Heading */}
                  <div className="mb-5">
                    <h2 className="text-[22px] font-bold tracking-tight text-[var(--ink-primary)]">
                      {mode === "login"
                        ? t.auth.signInTab
                        : mode === "claim"
                          ? t.auth.claimStudentTitle
                          : t.auth.registerTab}
                    </h2>
                    <p className="mt-1 text-[13px] text-[var(--ink-secondary)]">
                      {mode === "claim" ? t.auth.claimStudentSubtitle : t.brand.subtitle}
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
                        mode === "register" || mode === "claim" ? "translate-x-full" : "translate-x-0",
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
                      aria-selected={mode === "register" || mode === "claim"}
                      onClick={() => switchMode("register")}
                      className={cn(
                        "relative z-10 inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-lg px-3 py-2 text-[13px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]",
                        mode === "register" || mode === "claim"
                          ? "font-semibold text-[var(--ink-primary)]"
                          : "font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]",
                      )}
                    >
                      <UserPlus
                        className={cn(
                          "h-3.5 w-3.5 shrink-0",
                          mode === "register" || mode === "claim" ? "text-[var(--role-primary)]" : "",
                        )}
                      />
                      <span>{t.auth.registerTab}</span>
                    </button>
                  </div>

                  {/* Login / Register / Claim Form */}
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
                            <span className="mb-1.5 block text-xs font-semibold tracking-tight text-[var(--ink-secondary)]">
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
                                <span className="rounded-md bg-[var(--surface-card)] px-2 py-0.5 text-xs text-[var(--ink-primary)]">
                                  {deepLinkLock.lockedRole === "student"
                                    ? t.roles.student
                                    : t.roles.parent}
                                </span>
                              </div>
                            ) : (
                              <>
                                <SegmentedControl
                                  value={role}
                                  onValueChange={setRole}
                                  options={roleSegmentOptions}
                                  ariaLabel={t.auth.selectRoleLabel}
                                  size="sm"
                                />
                                <p
                                  data-testid="teacher-admin-provision-notice"
                                  className="mt-2 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-muted)]/60 px-2.5 py-1.5 text-xs leading-relaxed text-[var(--ink-secondary)]"
                                >
                                  {t.auth.teacherAccountAdminOnlyHint}
                                </p>
                              </>
                            )}
                          </div>
                        </motion.div>
                      )}
                    </AnimatePresence>

                    {/* Student Claim Account shortcut or Parent Phone/Email toggle */}
                    {mode === "register" && effectiveRole === "student" && (
                      <div className="flex justify-end">
                        <button
                          type="button"
                          data-testid="auth-switch-to-claim"
                          onClick={() => switchMode("claim")}
                          className="rounded text-xs font-medium text-[var(--role-primary)] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                        >
                          {t.auth.switchToClaimLink}
                        </button>
                      </div>
                    )}

                    {mode === "register" && effectiveRole === "parent" && (
                      <div className="space-y-1.5">
                        <div className="grid grid-cols-2 gap-1.5 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] p-1 text-xs">
                          <button
                            type="button"
                            data-testid="auth-parent-phone-toggle"
                            onClick={() => setParentRegMethod("phone")}
                            className={cn(
                              "rounded-lg px-2.5 py-1.5 font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]",
                              parentRegMethod === "phone"
                                ? "bg-[var(--surface-card)] font-semibold text-[var(--ink-primary)] shadow-xs"
                                : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]",
                            )}
                          >
                            {t.auth.parentPhoneRegisterToggle}
                          </button>
                          <button
                            type="button"
                            data-testid="auth-parent-email-toggle"
                            onClick={() => setParentRegMethod("email")}
                            className={cn(
                              "rounded-lg px-2.5 py-1.5 font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]",
                              parentRegMethod === "email"
                                ? "bg-[var(--surface-card)] font-semibold text-[var(--ink-primary)] shadow-xs"
                                : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]",
                            )}
                          >
                            {t.auth.parentEmailRegisterToggle}
                          </button>
                        </div>
                        {parentRegMethod === "phone" && (
                          <p className="text-xs text-[var(--ink-muted)]">
                            {t.auth.parentPhoneRegisterHint}
                          </p>
                        )}
                      </div>
                    )}

                    {mode === "claim" && (
                      <>
                        <div className="flex justify-end">
                          <button
                            type="button"
                            data-testid="auth-switch-to-email-register"
                            onClick={() => switchMode("register")}
                            className="rounded text-xs font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                          >
                            {t.auth.switchToEmailRegisterLink}
                          </button>
                        </div>
                        <div>
                          <Label htmlFor={claimCodeId} className="mb-1.5">
                            {t.auth.claimCodeLabel}
                          </Label>
                          <Input
                            id={claimCodeId}
                            type="text"
                            required
                            value={claimCode}
                            onChange={(e) => setClaimCode(e.target.value)}
                            placeholder={t.auth.claimCodePlaceholder}
                            leadingIcon={<School className="h-4 w-4" />}
                          />
                        </div>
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
                        <div>
                          <Label htmlFor={claimStudentNoId} className="mb-1.5">
                            {t.auth.claimStudentNoLabel}
                          </Label>
                          <Input
                            id={claimStudentNoId}
                            type="text"
                            required
                            value={claimStudentNo}
                            onChange={(e) => setClaimStudentNo(e.target.value)}
                            placeholder={t.auth.claimStudentNoPlaceholder}
                            leadingIcon={<Hash className="h-4 w-4" />}
                          />
                        </div>
                        <div>
                          <Label htmlFor={claimOptionalEmailId} className="mb-1.5">
                            {t.auth.claimOptionalEmailLabel}
                          </Label>
                          <Input
                            id={claimOptionalEmailId}
                            type="email"
                            autoComplete="email"
                            value={claimOptionalEmail}
                            onChange={(e) => setClaimOptionalEmail(e.target.value)}
                            placeholder={t.auth.emailPlaceholder}
                            leadingIcon={<Mail className="h-4 w-4" />}
                          />
                        </div>
                      </>
                    )}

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

                    {mode === "register" && effectiveRole === "parent" && parentRegMethod === "phone" ? (
                      <>
                        <div>
                          <Label htmlFor={parentPhoneId} className="mb-1.5">
                            {t.auth.parentPhoneLabel}
                          </Label>
                          <Input
                            id={parentPhoneId}
                            type="tel"
                            required
                            autoComplete="tel"
                            value={parentPhone}
                            onChange={(e) => setParentPhone(e.target.value)}
                            placeholder={t.auth.parentPhonePlaceholder}
                            leadingIcon={<Phone className="h-4 w-4" />}
                          />
                        </div>
                        {!deepLinkLock.code && (
                          <div>
                            <Label htmlFor={parentLinkCodeId} className="mb-1.5">
                              {t.auth.parentLinkCodeLabel}
                            </Label>
                            <Input
                              id={parentLinkCodeId}
                              type="text"
                              required
                              value={parentLinkCodeInput}
                              onChange={(e) => setParentLinkCodeInput(e.target.value)}
                              placeholder={t.auth.parentLinkCodePlaceholder}
                              leadingIcon={<KeyRound className="h-4 w-4" />}
                            />
                          </div>
                        )}
                      </>
                    ) : mode !== "claim" ? (
                      <div>
                        <Label htmlFor={emailId} className="mb-1.5 text-[13px]">
                          {mode === "login" ? t.auth.emailOrPhoneLabel : t.auth.emailLabel}
                        </Label>
                        <Input
                          id={emailId}
                          name={mode === "login" ? "identifier" : "email"}
                          data-testid={
                            mode === "login"
                              ? "auth-login-identifier-input"
                              : "auth-register-email-input"
                          }
                          type={mode === "login" ? "text" : "email"}
                          required
                          autoComplete={mode === "login" ? "username" : "email"}
                          value={email}
                          onChange={(e) => setEmail(e.target.value)}
                          placeholder={mode === "login" ? t.auth.emailOrPhonePlaceholder : t.auth.emailPlaceholder}
                          leadingIcon={<Mail className="h-4 w-4" />}
                        />
                      </div>
                    ) : null}

                    <div>
                      <div className="mb-1.5 flex items-center justify-between">
                        <Label htmlFor={passwordId} className="text-[13px]">{t.auth.passwordLabel}</Label>
                        {mode === "login" && emailResetEnabled !== false && (
                          <button
                            type="button"
                            data-testid="auth-forgot-password-link"
                            onClick={() => switchMode("forgot")}
                            className="rounded text-[13px] font-medium text-[var(--role-soft-ink)] transition hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                          >
                            {t.auth.forgotPasswordLink}
                          </button>
                        )}
                        {mode === "login" && emailResetEnabled === false && (
                          <button
                            type="button"
                            data-testid="auth-admin-reset-link"
                            title={t.auth.adminResetTokenHint}
                            onClick={() => {
                              switchMode("reset");
                              setInfoNotice(t.auth.adminResetTokenHint);
                            }}
                            className="inline-flex items-center gap-1 rounded text-[13px] font-medium text-[var(--ink-secondary)] transition hover:text-[var(--ink-primary)] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                          >
                            <KeyRound className="h-3.5 w-3.5" />
                            <span>{t.auth.adminResetTokenLink}</span>
                          </button>
                        )}
                      </div>
                      <Input
                        id={passwordId}
                        name="password"
                        data-testid={
                          mode === "login"
                            ? "auth-login-password-input"
                            : "auth-register-password-input"
                        }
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
                      {(mode === "register" || mode === "claim") && (
                        <p className="mt-1.5 text-xs text-[var(--ink-muted)]">
                          {t.auth.passwordMinLengthHint}
                        </p>
                      )}
                    </div>

                    {(mode === "register" || mode === "claim") && (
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
                        data-testid={
                          mode === "login"
                            ? "auth-login-submit"
                            : mode === "claim"
                              ? "auth-claim-submit"
                              : "auth-register-submit"
                        }
                        variant="default"
                        size="lg"
                        loading={submitting}
                        className="w-full"
                      >
                        {mode === "login"
                          ? submitting
                            ? t.auth.signingIn
                            : t.auth.signInButton
                          : mode === "claim"
                            ? submitting
                              ? t.auth.claimingButton
                              : t.auth.claimSubmitButton
                            : submitting
                              ? t.auth.registering
                              : t.auth.registerButton}
                      </Button>
                    </div>
                  </form>

                  {/* 30-Second Read-Only Sandbox Tour (available in production even when demoLoginEnabled is false) */}
                  {sandboxTourEnabled && (
                    <div
                      data-testid="auth-sandbox-tour-section"
                      className="mt-5 border-t border-[var(--surface-border)] pt-4"
                    >
                      <div className="mb-1.5 flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-[var(--ink-primary)]">
                          <Sparkles className="h-3.5 w-3.5 text-[var(--role-primary)]" />
                          <span>{t.auth.sandboxTourTitle}</span>
                        </span>
                        <Badge variant="neutral" className="text-[13px]">
                          {t.auth.sandboxTourBadge}
                        </Badge>
                      </div>
                      <p className="mb-2.5 text-[13px] leading-relaxed text-[var(--ink-muted)]">
                        {t.auth.sandboxTourHint}
                      </p>
                      <div className="grid grid-cols-3 gap-1.5">
                        {(
                          [
                            {
                              role: "teacher" as WorkspaceRole,
                              label: t.auth.sandboxTourTeacherBtn,
                              icon: School,
                            },
                            {
                              role: "student" as WorkspaceRole,
                              label: t.auth.sandboxTourStudentBtn,
                              icon: GraduationCap,
                            },
                            {
                              role: "parent" as WorkspaceRole,
                              label: t.auth.sandboxTourParentBtn,
                              icon: HeartHandshake,
                            },
                          ] as const
                        ).map(({ role: targetRole, label, icon: Icon }) => {
                          const isThisLoading = sandboxLoading === targetRole;
                          return (
                            <button
                              key={targetRole}
                              type="button"
                              data-testid={`auth-sandbox-tour-${targetRole}`}
                              disabled={sandboxLoading !== null}
                              onClick={() => void handleSandboxTour(targetRole)}
                              className="flex flex-col items-center justify-center gap-1 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-input)] px-2 py-2 text-center transition duration-150 hover:border-[var(--role-primary)] hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] disabled:opacity-60"
                            >
                              <Icon className="h-3.5 w-3.5 text-[var(--role-soft-ink)]" />
                              <span className="text-[13px] font-semibold leading-tight text-[var(--ink-primary)]">
                                {isThisLoading ? t.auth.signingIn : label}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                      {/* Secondary collapsible writable demo accounts when both sandbox & demo are enabled */}
                      {demoLoginEnabled && (
                        <details
                          data-testid="auth-demo-accounts-details"
                          open={demoAccountsExpanded}
                          onToggle={(e) => setDemoAccountsExpanded(e.currentTarget.open)}
                          className="group/demo mt-3 border-t border-[var(--surface-border-subtle)] pt-2.5"
                        >
                          <summary
                            data-testid="auth-demo-accounts-toggle"
                            className="flex cursor-pointer list-none items-center justify-between gap-2 rounded-lg px-1.5 py-1 text-left text-xs font-medium text-[var(--ink-muted)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] [&::-webkit-details-marker]:hidden"
                          >
                            <span>
                              {demoAccountsExpanded
                                ? t.auth.sandboxDemoAccountsToggleHide
                                : t.auth.sandboxDemoAccountsToggleShow}
                            </span>
                            <ChevronDown
                              className={cn(
                                "h-3.5 w-3.5 shrink-0 transition-transform",
                                demoAccountsExpanded && "rotate-180",
                              )}
                            />
                          </summary>
                          <div
                            data-testid="auth-demo-accounts-panel"
                            className="mt-2 space-y-2"
                          >
                            <div className="flex items-center justify-between gap-2 px-1">
                              <span className="text-xs text-[var(--ink-muted)]">
                                {t.auth.sandboxDemoAccountsHint}
                              </span>
                              <Badge variant="neutral" className="text-xs">
                                {t.auth.demoBadge}
                              </Badge>
                            </div>
                            <div className="space-y-1.5">
                              {demoEntries.map(({ role: targetRole, label, icon: Icon, badgeTone }) => {
                                const isThisLoading = demoLoading === targetRole;
                                return (
                                  <button
                                    key={targetRole}
                                    type="button"
                                    data-testid={`auth-demo-login-${targetRole}`}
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
                                      <span className="truncate text-[13px] font-semibold text-[var(--ink-primary)]">
                                        {label}
                                      </span>
                                    </div>
                                    {isThisLoading ? (
                                      <span className="shrink-0 text-[13px] font-medium text-[var(--role-soft-ink)]">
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
                        </details>
                      )}
                    </div>
                  )}

                  {/* Quick Demo Mode Access (standalone fallback only when sandboxTourEnabled is false) */}
                  {!sandboxTourEnabled && demoLoginEnabled && (
                    <div className="mt-5 border-t border-[var(--surface-border)] pt-4">
                      <div className="mb-2.5 flex items-center justify-between gap-2">
                        <span className="text-[13px] font-semibold text-[var(--ink-secondary)]">
                          {t.auth.quickDemoCompactTitle}
                        </span>
                        <Badge variant="neutral" className="text-[13px]">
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
                                <span className="truncate text-[13px] font-semibold text-[var(--ink-primary)]">
                                  {label}
                                </span>
                              </div>
                              {isThisLoading ? (
                                <span className="shrink-0 text-[13px] font-medium text-[var(--role-soft-ink)]">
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
                      variant="default"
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
                      variant="default"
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
