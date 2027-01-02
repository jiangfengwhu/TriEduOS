import { lazy, Suspense, useEffect, useState, type SyntheticEvent } from "react";
import {
  BookOpen,
  Building2,
  Check,
  ChevronDown,
  ChevronUp,
  Globe,
  HeartHandshake,
  IdCard,
  KeyRound,
  Link2,
  LogIn,
  Mail,
  Moon,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  Sun,
  UserPlus,
} from "lucide-react";
import type { AuthUser, OAuthProviderInfo, WorkspaceRole } from "@shared/types";
import {
  buildOAuthStartUrl,
  fetchOAuthProvidersApi,
  formatOAuthErrorMessage,
  getAuthRecoveryStatus,
  getLocalizedErrorInfo,
  getOAuthProviderDisplayName,
  getSchoolOnboardingStatus,
  loginAccount,
  loginDemoAccount,
  redeemParentLinkCode,
  registerAccount,
  startSandboxTour,
  type SchoolOnboardingStatus,
} from "@/api";
import {
  clearPendingCodeFromBrowser,
  readPendingJoinCodeFromStorage,
  readPendingLinkCodeFromStorage,
} from "@/lib/invite-codes";
import { useI18nNamespace, useTheme } from "@/core";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Bubble, BubbleContent } from "@/components/ui/bubble";
import { Button } from "@/components/ui/button";
import { Desk } from "@/components/ui/desk";
import { Doodle } from "@/components/ui/doodle";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Highlight } from "@/components/ui/highlight";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Notebook, NotebookTitle } from "@/components/ui/notebook";
import { Paper } from "@/components/ui/paper";
import { Seal } from "@/components/ui/seal";
import { Separator } from "@/components/ui/separator";
import { Stamp } from "@/components/ui/stamp";
import { StickyNote, StickyNoteContent, StickyNoteFooter, StickyNoteTitle } from "@/components/ui/sticky-note";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { resolveAuthEntryDeepLink } from "./auth-deeplinks";
import { RoleExperienceBar } from "./RoleExperienceBar";

const SchoolBootstrapPanel = lazy(() => import("./SchoolBootstrapPanel"));
const TeacherActivationPanel = lazy(() => import("./TeacherActivationPanel"));
const StudentClaimPanel = lazy(() => import("./StudentClaimPanel"));
const PasswordRecoveryPanel = lazy(() => import("./PasswordRecoveryPanel"));

export interface AuthScreenProps {
  onAuthenticated: (user: AuthUser) => void;
  initialNotice?: string | null;
  demoLoginEnabled?: boolean;
  sandboxTourEnabled?: boolean;
  emailResetEnabled?: boolean;
  initialOnboardingStatus?: SchoolOnboardingStatus | null;
}

function LazyPanelFallback() {
  const { tn } = useI18nNamespace("auth");
  return (
    <div
      className="rounded-md border border-dashed border-ink/20 bg-paper-soft/50 p-5 text-center text-sm text-ink-muted"
      data-testid="auth-lazy-panel-loading"
    >
      {tn("lazyPanelLoading", "正在展开活页表单...")}
    </div>
  );
}

export function AuthScreen({
  onAuthenticated,
  initialNotice,
  demoLoginEnabled: demoLoginEnabledProp,
  sandboxTourEnabled: sandboxTourEnabledProp,
  emailResetEnabled: emailResetEnabledProp,
  initialOnboardingStatus = null,
}: AuthScreenProps) {
  const { theme, setTheme } = useTheme();
  const { t, tn, locale, setLocale } = useI18nNamespace("auth");

  const [authTab, setAuthTab] = useState<"login" | "register">("login");
  const [panelMode, setPanelMode] = useState<
    "standard" | "claim" | "recovery" | "bootstrap" | "activate"
  >("standard");
  const [onboardingStatus, setOnboardingStatus] = useState<SchoolOnboardingStatus | null>(
    initialOnboardingStatus,
  );
  const [probedCapabilities, setProbedCapabilities] = useState({
    demoLoginEnabled: false,
    sandboxTourEnabled: false,
    emailResetEnabled: false,
  });

  // Deep-link handoff state for lazy-loaded sub-modules
  const [activationToken, setActivationToken] = useState("");
  const [resetToken, setResetToken] = useState("");
  const [claimPrefill, setClaimPrefill] = useState({
    joinCode: "",
    studentNo: "",
    fromLink: false,
  });

  // Core login / register form state
  const [identifier, setIdentifier] = useState("");
  const [classCode, setClassCode] = useState("");
  const [showOptionalClassCode, setShowOptionalClassCode] = useState(false);
  const [password, setPassword] = useState("");
  const [registerRole, setRegisterRole] = useState<"student" | "parent">("student");
  const [displayName, setDisplayName] = useState("");
  const [registerEmail, setRegisterEmail] = useState("");
  const [registerPassword, setRegisterPassword] = useState("");
  const [pendingParentLinkCode, setPendingParentLinkCode] = useState<string | null>(null);
  const [pendingClassJoinCode, setPendingClassJoinCode] = useState<string | null>(null);
  const [parentLinkRelationship, setParentLinkRelationship] = useState<
    "mother" | "father" | "guardian"
  >("mother");

  // Shell UI state
  const [showMobileHighlights, setShowMobileHighlights] = useState(false);
  const [showBootstrapAdminHint, setShowBootstrapAdminHint] = useState(false);
  const [recheckingOnboarding, setRecheckingOnboarding] = useState(false);
  const [onboardingRecheckFeedback, setOnboardingRecheckFeedback] = useState<
    "still-locked" | "error" | null
  >(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [oauthProviders, setOauthProviders] = useState<OAuthProviderInfo[]>([]);

  useEffect(() => {
    let active = true;
    void fetchOAuthProvidersApi()
      .then((res) => {
        if (active) {
          setOauthProviders(Array.isArray(res?.providers) ? res.providers.filter((p) => p.enabled) : []);
        }
      })
      .catch(() => {
        if (active) setOauthProviders([]);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const oauthErr = params.get("oauth_error");
    if (!oauthErr) return;
    const oauthProvider = params.get("oauth_provider");
    setErrorCode(oauthErr);
    setErrorMsg(formatOAuthErrorMessage(oauthErr, oauthProvider));
    params.delete("oauth_error");
    params.delete("oauth_provider");
    const nextSearch = params.toString();
    const cleaned = `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ""}${window.location.hash}`;
    window.history.replaceState(null, "", cleaned);
  }, []);

  useEffect(() => {
    let active = true;
    void getSchoolOnboardingStatus()
      .then((res) => {
        if (active) {
          setOnboardingStatus(res);
        }
      })
      .catch(() => {
        if (active) setOnboardingStatus(null);
      });
    return () => {
      active = false;
    };
  }, []);

  // Unified entry deep-link resolution with strict priority:
  // teacher activation > password reset > student claim > parent link code
  useEffect(() => {
    if (typeof window === "undefined") return;
    const applyDeepLink = (hashOnly: boolean) => {
      const entry = resolveAuthEntryDeepLink(
        window.location,
        hashOnly ? null : readPendingLinkCodeFromStorage(),
        hashOnly ? null : readPendingJoinCodeFromStorage(),
      );
      if (entry.kind === "activate") {
        if (entry.cleanedUrl) {
          window.history.replaceState(null, "", entry.cleanedUrl);
        }
        setActivationToken(entry.token);
        setPanelMode("activate");
        setErrorMsg(null);
        setErrorCode(null);
        return;
      }
      if (entry.kind === "reset") {
        if (entry.cleanedUrl) {
          window.history.replaceState(null, "", entry.cleanedUrl);
        }
        setResetToken(entry.token);
        setPanelMode("recovery");
        setErrorMsg(null);
        setErrorCode(null);
        return;
      }
      if (hashOnly) return;
      if (entry.kind === "claim") {
        setClaimPrefill({
          joinCode: entry.joinCode,
          studentNo: entry.studentNo,
          fromLink: Boolean(entry.joinCode || entry.studentNo),
        });
        setPanelMode("claim");
        return;
      }
      if (entry.kind === "class-join") {
        setPendingClassJoinCode(entry.joinCode);
        setRegisterRole("student");
        return;
      }
      if (entry.kind === "parent-link") {
        setPendingParentLinkCode(entry.linkCode);
        setAuthTab("register");
        setRegisterRole("parent");
      }
    };

    applyDeepLink(false);
    const onHashChange = () => applyDeepLink(true);
    window.addEventListener("hashchange", onHashChange);
    return () => {
      window.removeEventListener("hashchange", onHashChange);
    };
  }, []);

  useEffect(() => {
    if (
      demoLoginEnabledProp !== undefined &&
      sandboxTourEnabledProp !== undefined &&
      emailResetEnabledProp !== undefined
    ) {
      return;
    }
    let active = true;
    void getAuthRecoveryStatus()
      .then((res) => {
        if (!active) return;
        setProbedCapabilities({
          demoLoginEnabled: res?.demoLoginEnabled === true,
          sandboxTourEnabled: res?.sandboxTourEnabled === true,
          emailResetEnabled: res?.emailResetEnabled === true,
        });
      })
      .catch(() => {
        if (!active) return;
        setProbedCapabilities({
          demoLoginEnabled: false,
          sandboxTourEnabled: false,
          emailResetEnabled: false,
        });
      });
    return () => {
      active = false;
    };
  }, [demoLoginEnabledProp, sandboxTourEnabledProp, emailResetEnabledProp]);

  const demoLoginEnabled =
    demoLoginEnabledProp !== undefined
      ? demoLoginEnabledProp === true
      : probedCapabilities.demoLoginEnabled;
  const sandboxTourEnabled =
    sandboxTourEnabledProp !== undefined
      ? sandboxTourEnabledProp === true
      : probedCapabilities.sandboxTourEnabled;
  const emailResetEnabled =
    emailResetEnabledProp !== undefined
      ? emailResetEnabledProp === true
      : probedCapabilities.emailResetEnabled;
  const canBootstrapSchool = onboardingStatus?.bootstrapEnabled !== false;
  const isBusy = busyKey !== null;

  async function handleRecheckOnboardingStatus() {
    if (recheckingOnboarding) return;
    setRecheckingOnboarding(true);
    setOnboardingRecheckFeedback(null);
    try {
      const [nextOnboarding, nextRecovery] = await Promise.all([
        getSchoolOnboardingStatus(),
        demoLoginEnabledProp === undefined ||
        sandboxTourEnabledProp === undefined ||
        emailResetEnabledProp === undefined
          ? getAuthRecoveryStatus().catch(() => null)
          : Promise.resolve(null),
      ]);
      setOnboardingStatus(nextOnboarding);
      if (nextRecovery) {
        setProbedCapabilities({
          demoLoginEnabled: nextRecovery.demoLoginEnabled === true,
          sandboxTourEnabled: nextRecovery.sandboxTourEnabled === true,
          emailResetEnabled: nextRecovery.emailResetEnabled === true,
        });
      }
      if (!nextOnboarding.initialized && nextOnboarding.bootstrapEnabled === false) {
        setOnboardingRecheckFeedback("still-locked");
      }
    } catch {
      setOnboardingRecheckFeedback("error");
    } finally {
      setRecheckingOnboarding(false);
    }
  }

  function returnToLogin(prefillEmail?: string) {
    setPanelMode("standard");
    setAuthTab("login");
    setResetToken("");
    if (prefillEmail) {
      setIdentifier(prefillEmail);
    }
    setErrorMsg(null);
    setErrorCode(null);
  }

  function switchToStudentNoLogin(prefillStudentNo?: string, prefillClassCode?: string) {
    setPanelMode("standard");
    setAuthTab("login");
    if (prefillStudentNo !== undefined) {
      setIdentifier(prefillStudentNo);
    }
    if (prefillClassCode !== undefined) {
      setClassCode(prefillClassCode);
    }
    setShowOptionalClassCode(true);
    setErrorMsg(null);
    setErrorCode(null);
  }

  async function handleLoginSubmit(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmedIdentifier = identifier.trim();
    const trimmedClassCode = classCode.trim().toUpperCase();
    if (!trimmedIdentifier || !password) {
      setErrorMsg(tn("missingCredentialsErr", "请输入邮箱、手机号或学号以及登录密码。"));
      setErrorCode("MISSING_CREDENTIALS");
      return;
    }
    setErrorMsg(null);
    setErrorCode(null);
    setBusyKey("login");
    try {
      const res = await loginAccount(
        trimmedClassCode
          ? {
              identifier: trimmedIdentifier,
              studentNo: trimmedIdentifier,
              classCode: trimmedClassCode,
              password,
            }
          : {
              email: trimmedIdentifier,
              identifier: trimmedIdentifier,
              password,
            },
      );
      onAuthenticated(res.user);
    } catch (err) {
      const info = getLocalizedErrorInfo(err, t, tn("loginFailedFallback", "登录失败，请检查账号或密码。"));
      setErrorCode(info.code ?? null);
      if (info.code === "AMBIGUOUS_STUDENT_NO") {
        setShowOptionalClassCode(true);
        setErrorMsg(t.auth.ambiguousStudentNoHint);
      } else {
        setErrorMsg(info.message);
      }
    } finally {
      setBusyKey(null);
    }
  }

  async function handleRegisterSubmit(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!displayName.trim() || !registerEmail.trim() || registerPassword.length < 8) {
      setErrorMsg(tn("registerValidationErr", "请填写姓名、有效邮箱及至少 8 位密码。"));
      setErrorCode("VALIDATION_ERROR");
      return;
    }
    setErrorMsg(null);
    setErrorCode(null);
    setBusyKey("register");
    try {
      const effectiveRole = pendingParentLinkCode ? "parent" : registerRole;
      const res = await registerAccount({
        role: effectiveRole,
        displayName: displayName.trim(),
        email: registerEmail.trim(),
        password: registerPassword,
      });
      if (effectiveRole === "parent" && pendingParentLinkCode) {
        try {
          await redeemParentLinkCode({
            code: pendingParentLinkCode,
            relationship: parentLinkRelationship,
          });
          clearPendingCodeFromBrowser("link");
          setPendingParentLinkCode(null);
        } catch {
          // Keep user authenticated even if link code expired; parent can re-enter in workspace.
        }
      }
      onAuthenticated(res.user);
    } catch (err) {
      const info = getLocalizedErrorInfo(err, t, tn("registerFailedFallback", "注册失败，请稍后重试。"));
      setErrorCode(info.code ?? null);
      setErrorMsg(info.message);
    } finally {
      setBusyKey(null);
    }
  }

  async function handleDemoLogin(role: WorkspaceRole) {
    setErrorMsg(null);
    setBusyKey(`demo:${role}`);
    try {
      const res = await loginDemoAccount(role);
      onAuthenticated(res.user);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : tn("demoFailedFallback", "演示账号登录暂不可用，请尝试只读沙盒或正式登录。"));
    } finally {
      setBusyKey(null);
    }
  }

  async function handleSandboxStart(role: WorkspaceRole) {
    setErrorMsg(null);
    setBusyKey(`sandbox:${role}`);
    try {
      const res = await startSandboxTour(role);
      onAuthenticated(res.user);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : tn("sandboxFailedFallback", "无法启动 30 秒只读沙盒体验，请稍后再试。"));
    } finally {
      setBusyKey(null);
    }
  }

  const roleHighlights: Array<{
    role: WorkspaceRole;
    title: string;
    color: "yellow" | "green" | "blue";
    note: string;
    tag: string;
  }> = [
    {
      role: "teacher",
      title: tn("highlightTeacherTitle", "教师端 · 备课批改台"),
      color: "yellow",
      note: tn("highlightTeacherNote", "花名册、课表考勤、作业批改与成绩册一页摊开，AI 助教随手润色与出题。"),
      tag: tn("highlightTeacherTag", "教研手账"),
    },
    {
      role: "student",
      title: tn("highlightStudentTitle", "学生端 · 沉浸自习本"),
      color: "blue",
      note: tn("highlightStudentNote", "作业作答、教材精读、间隔错题复习与苏格拉底追问，帮你把薄弱点嚼透。"),
      tag: tn("highlightStudentTag", "自习活页"),
    },
    {
      role: "parent",
      title: tn("highlightParentTitle", "家长端 · 温暖陪伴笺"),
      color: "green",
      note: tn("highlightParentNote", "低焦虑成长周报、课堂正向亮点与请假家校对话，告别冷冰冰的分数排名。"),
      tag: tn("highlightParentTag", "家校信笺"),
    },
  ];

  return (
    <Desk
      as="main"
      seed="trieduos-auth-desk"
      data-testid="auth-screen"
      className="min-h-svh w-full overflow-x-clip px-4 py-3 sm:px-6 sm:py-4"
    >
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-3 sm:gap-3.5">
        {/* Top Desk Strip */}
        <header className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="ll-desk-paper-tray flex items-center gap-2.5 px-3 py-1.5">
            <Seal
              variant="scallop"
              text="TriEduOS"
              sub="K12"
              tone="marker"
              size={42}
              seed="auth-brand-seal"
              decorative
            />
            <div className="leading-tight">
              <p className="font-hand text-base font-bold tracking-tight text-ink sm:text-lg">
                {tn("brandTitle", "三元教育活页工作台")}
              </p>
              <p className="text-xs text-ink-muted">
                {tn("brandSubtitle", "TriEduOS · 教师 · 学生 · 家长 · 真实纸墨手感")}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Stamp
              text={tn("stampLooseLeaf", "活页纸墨")}
              shape="rect"
              ink="ink-you"
              w={128}
              h={34}
              tilt={-2}
              seed="auth-stamp-ll"
              className="hidden sm:inline-flex"
            />
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="min-h-9 bg-paper sm:min-h-0"
                  data-testid="auth-locale-trigger"
                  aria-label={tn("localeSwitchAria", "切换界面语言")}
                >
                  <Globe className="size-4" />
                  <span>{locale === "en" ? "English" : "简体中文"}</span>
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-52">
                <DropdownMenuLabel className="text-xs text-ink-muted">
                  {tn("localeMenuLabel", "界面语言 / Language")}
                </DropdownMenuLabel>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  data-testid="auth-locale-zh"
                  className="flex items-center justify-between gap-2 whitespace-nowrap"
                  onSelect={() => setLocale("zh-CN")}
                >
                  <span>{tn("localeZhLabel", "简体中文（默认）")}</span>
                  {locale === "zh-CN" ? <Check className="size-4 text-green" /> : null}
                </DropdownMenuItem>
                <DropdownMenuItem
                  data-testid="auth-locale-en"
                  className="flex items-center justify-between gap-2 whitespace-nowrap"
                  onSelect={() => setLocale("en")}
                >
                  <span>{tn("localeEnLabel", "English")}</span>
                  {locale === "en" ? <Check className="size-4 text-green" /> : null}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="min-h-9 bg-paper sm:min-h-0"
              data-testid="auth-theme-toggle"
              onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
              aria-label={
                theme === "dark"
                  ? tn("themeToLightAria", "切换到日间暖纸模式")
                  : tn("themeToDarkAria", "切换到夜间暖炭模式")
              }
            >
              {theme === "dark" ? <Sun className="size-4" /> : <Moon className="size-4" />}
              <span>
                {theme === "dark"
                  ? tn("themeLightLabel", "日间暖纸")
                  : tn("themeDarkLabel", "夜间暖炭")}
              </span>
            </Button>
          </div>
        </header>

        {/* Compact Single-Row Cold-Start School Bootstrap Paper Notification Bar (above 2-col spread) */}
        {onboardingStatus && !onboardingStatus.initialized && panelMode === "standard" ? (
          canBootstrapSchool ? (
            <section
              aria-label={t.staffOnboarding.bootstrapBannerTitle}
              className="ll-desk-paper-tray flex flex-wrap items-center justify-between gap-2.5 px-3.5 py-2 sm:flex-nowrap"
              data-testid="auth-school-bootstrap-banner"
            >
              <div className="flex min-w-0 items-center gap-2 text-xs text-ink">
                <span className="inline-flex size-6 shrink-0 items-center justify-center rounded-full border border-line bg-paper-shade">
                  <Building2 className="size-3.5 text-ink-muted" />
                </span>
                <p className="min-w-0 truncate sm:whitespace-normal">
                  <strong className="font-semibold text-ink">
                    {t.staffOnboarding.bootstrapBannerTitle}
                  </strong>
                  <span className="text-ink-muted">
                    {" — "}
                    {t.staffOnboarding.bootstrapBannerDesc}
                  </span>
                </p>
              </div>
              <Button
                type="button"
                size="sm"
                className="min-h-9 shrink-0 whitespace-nowrap sm:min-h-0 sm:h-8"
                data-testid="auth-open-bootstrap-btn"
                onClick={() => {
                  setErrorMsg(null);
                  setErrorCode(null);
                  setPanelMode("bootstrap");
                }}
              >
                <Building2 className="size-3.5" />
                <span>{t.staffOnboarding.bootstrapOpenBtn}</span>
              </Button>
            </section>
          ) : (
            <section
              aria-label={t.staffOnboarding.bootstrapLockedTitle}
              className="ll-desk-paper-tray flex flex-col gap-2.5 px-3.5 py-2.5"
              data-testid="auth-school-bootstrap-locked-banner"
            >
              <div className="flex flex-wrap items-start justify-between gap-2.5">
                <div className="flex min-w-0 flex-1 items-start gap-2.5 text-xs text-ink">
                  <span className="mt-0.5 inline-flex size-6 shrink-0 items-center justify-center rounded-full border border-line bg-paper-shade">
                    <ShieldAlert className="size-3.5 text-ink-muted" />
                  </span>
                  <div className="flex min-w-0 flex-col gap-1.5">
                    <p className="min-w-0 leading-relaxed">
                      <strong className="font-semibold text-ink">
                        {t.staffOnboarding.bootstrapLockedTitle}
                      </strong>
                      <span className="text-ink-muted">
                        {" — "}
                        {t.staffOnboarding.bootstrapLockedSummary}
                      </span>
                    </p>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span
                        data-testid="auth-bootstrap-status-pill"
                        className="inline-flex items-center gap-1 rounded-full border border-line bg-paper px-2 py-0.5 text-xs font-medium text-ink"
                      >
                        <ShieldAlert className="size-3 text-red" />
                        <span>{t.staffOnboarding.bootstrapLockedStatusBadge}</span>
                      </span>
                      <span
                        data-testid="auth-mail-status-pill"
                        className="inline-flex items-center gap-1 rounded-full border border-line bg-paper px-2 py-0.5 text-xs font-medium text-ink"
                      >
                        <Mail
                          className={
                            onboardingStatus.mailConfigured
                              ? "size-3 text-green"
                              : "size-3 text-ink-muted"
                          }
                        />
                        <span>
                          {onboardingStatus.mailConfigured
                            ? t.staffOnboarding.bootstrapMailReadyBadge
                            : t.staffOnboarding.bootstrapMailMissingBadge}
                        </span>
                      </span>
                    </div>
                  </div>
                </div>
                <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
                  {sandboxTourEnabled ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="min-h-9 text-xs sm:min-h-0 sm:h-7"
                      data-testid="auth-bootstrap-locked-sandbox-btn"
                      disabled={isBusy}
                      onClick={() => void handleSandboxStart("teacher")}
                    >
                      <Sparkles className="size-3.5 text-marker" />
                      <span>{t.staffOnboarding.bootstrapLockedSandboxBtn}</span>
                    </Button>
                  ) : null}
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="min-h-9 text-xs sm:min-h-0 sm:h-7"
                    data-testid="auth-bootstrap-recheck-btn"
                    disabled={recheckingOnboarding}
                    onClick={() => void handleRecheckOnboardingStatus()}
                  >
                    <RefreshCw className="size-3.5" />
                    <span>
                      {recheckingOnboarding
                        ? t.staffOnboarding.bootstrapRecheckingBtn
                        : t.staffOnboarding.bootstrapRecheckBtn}
                    </span>
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="min-h-9 px-2 text-xs font-medium text-ink-you sm:min-h-0 sm:h-7"
                    data-testid="auth-bootstrap-admin-hint-toggle"
                    aria-expanded={showBootstrapAdminHint}
                    onClick={() => setShowBootstrapAdminHint((prev) => !prev)}
                  >
                    <span>{t.staffOnboarding.bootstrapAdminHintToggle}</span>
                    {showBootstrapAdminHint ? (
                      <ChevronUp className="size-3.5" />
                    ) : (
                      <ChevronDown className="size-3.5" />
                    )}
                  </Button>
                </div>
              </div>
              {onboardingRecheckFeedback ? (
                <p
                  data-testid="auth-bootstrap-recheck-feedback"
                  role="status"
                  className="text-xs text-ink-muted"
                >
                  {onboardingRecheckFeedback === "error"
                    ? t.staffOnboarding.bootstrapRecheckFailedHint
                    : t.staffOnboarding.bootstrapStillLockedHint}
                </p>
              ) : null}
              {showBootstrapAdminHint ? (
                <div
                  data-testid="auth-bootstrap-admin-hint-detail"
                  className="flex flex-col gap-1.5 rounded-sm border border-line-soft bg-paper-shade/60 px-3 py-2 text-xs leading-relaxed text-ink-muted"
                >
                  <p>{t.staffOnboarding.bootstrapLockedDesc}</p>
                  <p>
                    {onboardingStatus.mailConfigured
                      ? t.staffOnboarding.bootstrapMailGuideReady
                      : t.staffOnboarding.bootstrapMailGuideMissing}
                  </p>
                </div>
              ) : null}
            </section>
          )
        ) : null}

        {/* Main Spread: Balanced 6:6 on Desktop; Auth Card + Single Role Bar First on Mobile */}
        <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-12 lg:gap-6">
          {/* Primary Column: Auth Card + Unified Single Role Experience Bar */}
          <section
            className="order-first flex flex-col gap-3 lg:order-2 lg:col-span-6"
            aria-label={tn("sectionAuthAria", "登录与注册")}
          >
            <Paper
              stock="paper"
              tape="top"
              seed="auth-form-paper"
              className="w-full p-4 sm:p-5"
            >
              <div className="mb-3 flex items-center justify-between gap-2">
                <div>
                  <h1 className="font-hand text-xl font-bold text-ink sm:text-2xl">
                    {tn("welcomeTitle", "欢迎回到书桌")}
                  </h1>
                  <p className="text-xs text-ink-muted sm:text-sm">
                    {tn("welcomeSubtitle", "使用正式账号登录，或创建新的学习档案")}
                  </p>
                </div>
                <Stamp
                  text={locale === "en" ? "WELCOME" : "欢迎"}
                  shape="round"
                  ink="red"
                  size={52}
                  tilt={6}
                  seed="auth-checkin"
                />
              </div>

              {initialNotice ? (
                <Alert className="mb-3">
                  <AlertTitle>{tn("noticeTitle", "提示")}</AlertTitle>
                  <AlertDescription>{initialNotice}</AlertDescription>
                </Alert>
              ) : null}

              {errorMsg && panelMode === "standard" ? (
                <Alert variant="destructive" className="mb-3" data-testid="auth-error-alert">
                  <AlertTitle>{tn("errorTitle", "操作未完成")}</AlertTitle>
                  <AlertDescription>{errorMsg}</AlertDescription>
                </Alert>
              ) : null}

              {panelMode === "activate" ? (
                <Suspense fallback={<LazyPanelFallback />}>
                  <TeacherActivationPanel
                    token={activationToken}
                    onAuthenticated={onAuthenticated}
                    onBackToLogin={() => returnToLogin()}
                  />
                </Suspense>
              ) : panelMode === "bootstrap" ? (
                <Suspense fallback={<LazyPanelFallback />}>
                  <SchoolBootstrapPanel
                    onboardingStatus={onboardingStatus}
                    onAuthenticated={onAuthenticated}
                    onBackToLogin={() => returnToLogin()}
                  />
                </Suspense>
              ) : panelMode === "claim" ? (
                <Suspense fallback={<LazyPanelFallback />}>
                  <StudentClaimPanel
                    initialJoinCode={claimPrefill.joinCode}
                    initialStudentNo={claimPrefill.studentNo}
                    prefilledFromLink={claimPrefill.fromLink}
                    onAuthenticated={onAuthenticated}
                    onBackToLogin={() => returnToLogin()}
                    onSwitchToStudentNoLogin={switchToStudentNoLogin}
                  />
                </Suspense>
              ) : panelMode === "recovery" ? (
                <Suspense fallback={<LazyPanelFallback />}>
                  <PasswordRecoveryPanel
                    emailResetEnabled={emailResetEnabled}
                    initialToken={resetToken}
                    initialEmail={identifier}
                    onBackToLogin={(prefillEmail) => returnToLogin(prefillEmail)}
                  />
                </Suspense>
              ) : (
                <Tabs
                  value={authTab}
                  onValueChange={(v) => {
                    setAuthTab(v as "login" | "register");
                    setErrorMsg(null);
                    setErrorCode(null);
                  }}
                >
                  <TabsList className="mb-3 grid w-full grid-cols-2 overflow-x-visible">
                    <TabsTrigger value="login" className="min-w-0 flex-1" data-testid="auth-tab-login">
                      <LogIn className="size-4" />
                      <span>{tn("tabLogin", "账号登录")}</span>
                    </TabsTrigger>
                    <TabsTrigger value="register" className="min-w-0 flex-1" data-testid="auth-tab-register">
                      <UserPlus className="size-4" />
                      <span>{tn("tabRegister", "新用户注册")}</span>
                    </TabsTrigger>
                  </TabsList>

                  {pendingClassJoinCode ? (
                    <Alert className="mb-3" data-testid="auth-class-join-banner">
                      <Link2 className="size-4" />
                      <AlertTitle>
                        {tn("classJoinLockTitlePrefix", "已识别班级邀请码：")}
                        {pendingClassJoinCode}
                      </AlertTitle>
                      <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
                        <span>
                          {tn(
                            "classJoinLockDesc",
                            "请使用学生账号登录或注册，进入工作台后将自动弹出入班确认窗口。",
                          )}
                        </span>
                        <Button
                          type="button"
                          size="xs"
                          variant="ghost"
                          className="min-h-9 sm:min-h-0"
                          data-testid="auth-clear-class-join-btn"
                          onClick={() => {
                            clearPendingCodeFromBrowser("join");
                            setPendingClassJoinCode(null);
                          }}
                        >
                          {tn("clearJoinCodeBtn", "清除邀请码")}
                        </Button>
                      </AlertDescription>
                    </Alert>
                  ) : null}

                  <TabsContent value="login">
                    <form className="flex flex-col gap-3" onSubmit={(e) => void handleLoginSubmit(e)}>
                      <div className="flex flex-col gap-1.5">
                        <Label htmlFor="auth-login-email">{t.auth.identifierAllLabel}</Label>
                        <Input
                          id="auth-login-email"
                          name="identifier"
                          type="text"
                          autoComplete="username"
                          data-testid="auth-login-identifier-input"
                          placeholder={t.auth.identifierAllPlaceholder}
                          value={identifier}
                          onChange={(e) => setIdentifier(e.target.value)}
                          disabled={isBusy}
                          required
                        />
                      </div>

                      {showOptionalClassCode ? (
                        <div className="flex flex-col gap-1.5">
                          <div className="flex items-center justify-between gap-2">
                            <Label htmlFor="auth-login-class-code">
                              {errorCode === "AMBIGUOUS_STUDENT_NO"
                                ? t.auth.classCodeForLoginLabel
                                : t.auth.optionalClassOrSchoolCodeLabel}
                            </Label>
                            {errorCode !== "AMBIGUOUS_STUDENT_NO" ? (
                              <Button
                                type="button"
                                variant="link"
                                size="xs"
                                className="min-h-9 px-2 py-1 text-xs font-normal text-ink-muted underline underline-offset-2 sm:min-h-0 sm:h-auto sm:p-0"
                                onClick={() => {
                                  setClassCode("");
                                  setShowOptionalClassCode(false);
                                }}
                              >
                                {tn("collapseBtn", "收起")}
                              </Button>
                            ) : null}
                          </div>
                          <Input
                            id="auth-login-class-code"
                            name="classCode"
                            type="text"
                            data-testid="auth-login-class-code-input"
                            placeholder={
                              errorCode === "AMBIGUOUS_STUDENT_NO"
                                ? t.auth.classCodeForLoginPlaceholder
                                : t.auth.optionalClassOrSchoolCodePlaceholder
                            }
                            value={classCode}
                            onChange={(e) => setClassCode(e.target.value.toUpperCase())}
                            disabled={isBusy}
                            required={errorCode === "AMBIGUOUS_STUDENT_NO"}
                          />
                        </div>
                      ) : (
                        <div className="flex items-center justify-between gap-2 text-xs text-ink-muted">
                          <span>{tn("identifierFormatsHint", "支持邮箱、手机号、学号或「学校码:学号」")}</span>
                          <Button
                            type="button"
                            variant="link"
                            size="xs"
                            className="min-h-9 shrink-0 px-2 py-1 text-xs font-medium text-ink-you underline underline-offset-2 sm:min-h-0 sm:h-auto sm:p-0"
                            data-testid="auth-toggle-optional-class-code"
                            onClick={() => setShowOptionalClassCode(true)}
                          >
                            {tn("enterClassCodeBtn", "填写班级码")}
                          </Button>
                        </div>
                      )}

                      <div className="flex flex-col gap-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <Label htmlFor="auth-login-password">{tn("passwordLabel", "密码")}</Label>
                          <Button
                            type="button"
                            variant="link"
                            size="xs"
                            className="min-h-9 px-2 py-1 text-xs font-medium text-ink-you underline underline-offset-2 sm:min-h-0 sm:h-auto sm:p-0"
                            data-testid="auth-forgot-password-trigger"
                            disabled={isBusy}
                            onClick={() => {
                              setErrorMsg(null);
                              setErrorCode(null);
                              setResetToken("");
                              setPanelMode("recovery");
                            }}
                          >
                            {t.auth.forgotPasswordLink}
                          </Button>
                        </div>
                        <Input
                          id="auth-login-password"
                          name="password"
                          type="password"
                          autoComplete="current-password"
                          data-testid="auth-login-password-input"
                          placeholder={tn("passwordPlaceholder", "请输入登录密码")}
                          value={password}
                          onChange={(e) => setPassword(e.target.value)}
                          disabled={isBusy}
                          required
                        />
                      </div>

                      <Button
                        type="submit"
                        data-testid="auth-login-submit"
                        className="mt-1 w-full"
                        disabled={isBusy}
                      >
                        <LogIn className="size-4" />
                        <span>
                          {busyKey === "login"
                            ? tn("loginSubmittingBtn", "正在打开工作台...")
                            : tn("loginSubmitBtn", "登录工作台")}
                        </span>
                      </Button>
                    </form>

                    {oauthProviders.length > 0 ? (
                      <div className="mt-4 space-y-2.5" data-testid="auth-oauth-providers-section">
                        <div className="relative flex items-center justify-center">
                          <Separator className="w-full" />
                          <span className="absolute bg-paper px-2.5 text-xs text-ink-muted">
                            {tn("oauthDivider", "或使用校园 / 社交账号免登")}
                          </span>
                        </div>
                        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                          {oauthProviders.map((provider) => (
                            <Button
                              key={provider.id}
                              type="button"
                              variant="outline"
                              className="w-full justify-center"
                              data-testid={`auth-oauth-btn-${provider.id}`}
                              disabled={isBusy}
                              onClick={() => {
                                setBusyKey(`oauth-${provider.id}`);
                                setErrorMsg(null);
                                setErrorCode(null);
                                if (typeof window !== "undefined") {
                                  window.location.assign(buildOAuthStartUrl(provider.id));
                                }
                              }}
                            >
                              <KeyRound className="size-3.5" />
                              <span>
                                {busyKey === `oauth-${provider.id}`
                                  ? tn("oauthRedirecting", "正在跳转...")
                                  : provider.displayName ||
                                    `${getOAuthProviderDisplayName(provider.id)} ${tn("oauthLoginSuffix", "登录")}`}
                              </span>
                            </Button>
                          ))}
                        </div>
                      </div>
                    ) : null}

                    {/* Secondary Footer Action: First-Time Student Card Claim */}
                    <div className="mt-3 flex items-center justify-between gap-2 border-t border-dashed border-ink/15 pt-2.5 text-xs text-ink-muted">
                      <span>{tn("studentCardPrompt", "持有班主任发放的纸质账号卡？")}</span>
                      <Button
                        type="button"
                        variant="link"
                        size="xs"
                        className="min-h-9 shrink-0 gap-1 px-2 py-1 text-xs font-medium text-ink-you underline underline-offset-2 sm:min-h-0 sm:h-auto sm:p-0"
                        data-testid="auth-tab-claim"
                        disabled={isBusy}
                        onClick={() => {
                          setErrorMsg(null);
                          setErrorCode(null);
                          setPanelMode("claim");
                        }}
                      >
                        <IdCard className="size-3.5" />
                        <span>{t.auth.claimLinkCta}</span>
                      </Button>
                    </div>
                  </TabsContent>

                  <TabsContent value="register">
                    <form className="flex flex-col gap-3" onSubmit={(e) => void handleRegisterSubmit(e)}>
                      {pendingParentLinkCode ? (
                        <Alert data-testid="auth-parent-link-lock-banner">
                          <Link2 className="size-4" />
                          <AlertTitle>
                            {tn("parentLinkLockTitlePrefix", "已识别家长直达绑定码：")}
                            {pendingParentLinkCode}
                          </AlertTitle>
                          <AlertDescription className="space-y-2">
                            <p>{tn("parentLinkLockDesc", "系统已自动锁定家长注册身份，完成注册后将自动关联孩子档案。")}</p>
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex items-center gap-2">
                                <Label htmlFor="auth-parent-link-rel" className="text-xs">
                                  {tn("relationshipLabel", "与孩子关系")}
                                </Label>
                                <select
                                  id="auth-parent-link-rel"
                                  data-testid="auth-parent-link-relationship"
                                  className="h-8 rounded-md border border-input bg-background px-2 text-xs"
                                  value={parentLinkRelationship}
                                  onChange={(e) =>
                                    setParentLinkRelationship(
                                      e.target.value as "mother" | "father" | "guardian",
                                    )
                                  }
                                  disabled={isBusy}
                                >
                                  <option value="mother">{tn("relMother", "妈妈")}</option>
                                  <option value="father">{tn("relFather", "爸爸")}</option>
                                  <option value="guardian">{tn("relGuardian", "监护人")}</option>
                                </select>
                              </div>
                              <Button
                                type="button"
                                size="xs"
                                variant="ghost"
                                className="min-h-9 sm:min-h-0"
                                data-testid="auth-clear-parent-link-btn"
                                onClick={() => {
                                  clearPendingCodeFromBrowser("link");
                                  setPendingParentLinkCode(null);
                                }}
                              >
                                {tn("clearLinkCodeBtn", "清除绑定码")}
                              </Button>
                            </div>
                          </AlertDescription>
                        </Alert>
                      ) : null}

                      <div className="flex flex-col gap-1.5">
                        <Label>{tn("chooseRoleLabel", "选择身份")}</Label>
                        <div className="grid grid-cols-2 gap-2">
                          <Button
                            type="button"
                            variant={registerRole === "student" ? "default" : "outline"}
                            onClick={() => setRegisterRole("student")}
                            disabled={isBusy || Boolean(pendingParentLinkCode)}
                          >
                            <BookOpen className="size-4" />
                            <span>{tn("roleStudentBtn", "我是学生")}</span>
                          </Button>
                          <Button
                            type="button"
                            variant={registerRole === "parent" ? "default" : "outline"}
                            onClick={() => setRegisterRole("parent")}
                            disabled={isBusy}
                          >
                            <HeartHandshake className="size-4" />
                            <span>{tn("roleParentBtn", "我是家长")}</span>
                          </Button>
                        </div>
                      </div>

                      <div className="flex flex-col gap-1.5">
                        <Label htmlFor="auth-reg-name">{tn("nameLabel", "姓名")}</Label>
                        <Input
                          id="auth-reg-name"
                          type="text"
                          placeholder={tn("namePlaceholder", "请输入真实姓名")}
                          value={displayName}
                          onChange={(e) => setDisplayName(e.target.value)}
                          disabled={isBusy}
                          required
                        />
                      </div>

                      <div className="flex flex-col gap-1.5">
                        <Label htmlFor="auth-reg-email">{tn("emailLabel", "电子邮箱")}</Label>
                        <Input
                          id="auth-reg-email"
                          type="email"
                          autoComplete="email"
                          placeholder="name@example.com"
                          value={registerEmail}
                          onChange={(e) => setRegisterEmail(e.target.value)}
                          disabled={isBusy}
                          required
                        />
                      </div>

                      <div className="flex flex-col gap-1.5">
                        <Label htmlFor="auth-reg-password">{tn("setPasswordLabel", "设置密码（至少 8 位）")}</Label>
                        <Input
                          id="auth-reg-password"
                          type="password"
                          autoComplete="new-password"
                          placeholder={tn("setPasswordPlaceholder", "请设置登录密码（至少 8 位）")}
                          value={registerPassword}
                          onChange={(e) => setRegisterPassword(e.target.value)}
                          disabled={isBusy}
                          minLength={8}
                          required
                        />
                      </div>

                      <Button type="submit" className="mt-1 w-full" disabled={isBusy}>
                        <UserPlus className="size-4" />
                        <span>
                          {busyKey === "register"
                            ? tn("registerSubmittingBtn", "正在创建档案...")
                            : tn("registerSubmitBtn", "创建并进入工作台")}
                        </span>
                      </Button>
                      <p className="text-xs text-ink-muted" data-testid="teacher-admin-provision-notice">
                        {t.auth.teacherAccountAdminOnlyHint}
                      </p>
                    </form>
                  </TabsContent>
                </Tabs>
              )}
            </Paper>

            {/* Unified Single Role Experience Bar (Sandbox / Demo — max 3 role buttons at any time) */}
            <RoleExperienceBar
              sandboxTourEnabled={sandboxTourEnabled}
              demoLoginEnabled={demoLoginEnabled}
              busyKey={busyKey}
              onStartSandbox={(role) => void handleSandboxStart(role)}
              onDemoLogin={(role) => void handleDemoLogin(role)}
            />
          </section>

          {/* Secondary Column: Compact Looseleaf Notebook Highlights (collapsible on mobile) */}
          <section
            className="order-last flex flex-col gap-3 lg:order-1 lg:col-span-6"
            aria-label={tn("highlightsAria", "产品亮点与三端活页")}
          >
            <div className="lg:hidden">
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="min-h-10 w-full justify-between bg-paper sm:min-h-0"
                data-testid="auth-mobile-highlights-toggle"
                aria-expanded={showMobileHighlights}
                onClick={() => setShowMobileHighlights((prev) => !prev)}
              >
                <span className="inline-flex items-center gap-1.5 text-sm font-medium text-ink">
                  <Sparkles className="size-4 text-marker" />
                  <span>{tn("mobileHighlightsToggle", "了解三端活页工作台（教师 · 学生 · 家长）")}</span>
                </span>
                {showMobileHighlights ? (
                  <ChevronUp className="size-4 text-ink-muted" />
                ) : (
                  <ChevronDown className="size-4 text-ink-muted" />
                )}
              </Button>
            </div>

            <div className={showMobileHighlights ? "block" : "hidden lg:block"}>
              <Notebook
                binding="spiral"
                side="start"
                pages={2}
                rules="none"
                seed="auth-hero-notebook"
                className="w-full"
              >
                <div className="flex flex-col gap-4">
                  <div className="flex flex-wrap items-start justify-between gap-2.5">
                    <div className="space-y-1.5">
                      <NotebookTitle className="text-xl sm:text-2xl">
                        {tn("heroTitlePrefix", "把教研、自习与家校陪伴，摊开在")}{" "}
                        <Highlight tone="yellow">{tn("heroTitleHighlight", "同一张书桌上")}</Highlight>
                      </NotebookTitle>
                      <p className="max-w-lg text-sm leading-relaxed text-ink-soft">
                        {tn("heroSubtitle", "远离冰冷繁杂的后台报表。每一页教案、每一张作业纸、每一封家长周报，都以真实纸张与手绘墨线的温度呈现。")}
                      </p>
                    </div>
                    <Doodle name="sparkle" size={34} accent="hi" seed="auth-hero-doodle" />
                  </div>

                  <Bubble variant="tinted" shape="note" align="start">
                    <BubbleContent className="text-sm">
                      <span className="inline-flex items-center gap-1.5 font-bold text-ink">
                        <Sparkles className="size-4 text-marker" />
                        {tn("heroAiTitle", "全局个人 AI 助手（⌘J）：")}
                      </span>{" "}
                      {tn("heroAiDesc", "随时在当前活页展开全局个人助手，自动感知上下文，提供备课灵感、苏格拉底追问与成长解读。")}
                    </BubbleContent>
                  </Bubble>

                  <Separator />

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                    {roleHighlights.map((item) => (
                      <StickyNote
                        key={item.role}
                        color={item.color}
                        seed={`auth-sticky-${item.role}`}
                        tilt
                        className="min-h-32 w-full max-w-none"
                      >
                        <StickyNoteTitle className="text-sm font-bold">
                          {item.title}
                        </StickyNoteTitle>
                        <StickyNoteContent className="text-xs leading-relaxed">
                          {item.note}
                        </StickyNoteContent>
                        <StickyNoteFooter className="text-xs text-ink-muted">
                          #{item.tag}
                        </StickyNoteFooter>
                      </StickyNote>
                    ))}
                  </div>
                </div>
              </Notebook>
            </div>
          </section>
        </div>
      </div>
    </Desk>
  );
}
