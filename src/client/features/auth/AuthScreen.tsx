import { useEffect, useState, type SyntheticEvent } from "react";
import { ArrowLeft, BookOpen, Building2, Check, CheckCircle2, Eye, Globe, GraduationCap, HeartHandshake, IdCard, KeyRound, Link2, LogIn, Moon, ShieldAlert, Sparkles, Sun, UserPlus } from "lucide-react";
import type { AuthUser, OAuthProviderInfo, WorkspaceRole } from "@shared/types";
import {
  bootstrapSchool,
  buildOAuthStartUrl,
  claimStudentAccount,
  completeTeacherActivation,
  extractTeacherActivationTokenFromLocation,
  fetchOAuthProvidersApi,
  formatOAuthErrorMessage,
  getAuthRecoveryStatus,
  getLocalizedErrorInfo,
  getOAuthProviderDisplayName,
  getSchoolOnboardingStatus,
  inspectTeacherActivationToken,
  loginAccount,
  loginDemoAccount,
  redeemParentLinkCode,
  registerAccount,
  startSandboxTour,
  stripTeacherActivationTokenFromURL,
  type SchoolOnboardingStatus,
  type TeacherActivationPreview,
} from "@/api";
import {
  clearPendingCodeFromBrowser,
  parseStudentClaimDeepLink,
  readPendingLinkCodeFromStorage,
  resolveAuthDeepLinkLock,
} from "@/lib/invite-codes";
import { useI18n, useTheme } from "@/core";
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
import { Folder, FolderContent, FolderTab, FolderTabs } from "@/components/ui/folder";
import { Highlight } from "@/components/ui/highlight";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Notebook, NotebookTitle } from "@/components/ui/notebook";
import { Paper } from "@/components/ui/paper";
import { PeelCorner, PeelCornerPage, PeelCornerUnder } from "@/components/ui/peel-corner";
import { Seal } from "@/components/ui/seal";
import { Separator } from "@/components/ui/separator";
import { Stamp } from "@/components/ui/stamp";
import { StickyNote, StickyNoteContent, StickyNoteFooter, StickyNoteTitle } from "@/components/ui/sticky-note";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

export interface AuthScreenProps {
  onAuthenticated: (user: AuthUser) => void;
  initialNotice?: string | null;
  demoLoginEnabled?: boolean;
  sandboxTourEnabled?: boolean;
}

const ROLE_HIGHLIGHTS: Array<{
  role: WorkspaceRole;
  title: string;
  subtitle: string;
  color: "yellow" | "green" | "blue";
  note: string;
  tag: string;
}> = [
  {
    role: "teacher",
    title: "教师端 · 备课与批改台",
    subtitle: "班级花名册、课表考勤、作业批改与成绩册一页摊开",
    color: "yellow",
    note: "AI 助教嵌入教案与作业旁，随手润色、出题与学情归因。",
    tag: "教研手账",
  },
  {
    role: "student",
    title: "学生端 · 沉浸自习本",
    subtitle: "作业作答、教材精读、科学间隔错题复习与苏格拉底追问",
    color: "blue",
    note: "不直接给答案，像同桌一样循循善诱，帮你把薄弱点真正嚼透。",
    tag: "自习活页",
  },
  {
    role: "parent",
    title: "家长端 · 温暖陪伴信笺",
    subtitle: "低焦虑成长周报、课堂正向亮点、请假与家校对话",
    color: "green",
    note: "告别冷冰冰的分数排名，看见孩子每天的进步与闪光点。",
    tag: "家校信笺",
  },
];

export function AuthScreen({
  onAuthenticated,
  initialNotice,
  demoLoginEnabled: demoLoginEnabledProp,
  sandboxTourEnabled: sandboxTourEnabledProp,
}: AuthScreenProps) {
  const { theme, setTheme } = useTheme();
  const { t, locale, setLocale } = useI18n();
  const [authTab, setAuthTab] = useState<"login" | "claim" | "register">("login");
  const [panelMode, setPanelMode] = useState<"standard" | "bootstrap" | "activate">("standard");
  const [onboardingStatus, setOnboardingStatus] = useState<SchoolOnboardingStatus | null>(null);
  const [probedDemoLoginEnabled, setProbedDemoLoginEnabled] = useState(false);
  const [probedSandboxTourEnabled, setProbedSandboxTourEnabled] = useState(false);

  // School first-time bootstrap wizard state
  const [bootSchoolName, setBootSchoolName] = useState("");
  const [bootSchoolNameEn, setBootSchoolNameEn] = useState("");
  const [bootSchoolCode, setBootSchoolCode] = useState("");
  const [bootStageRange, setBootStageRange] = useState<"elementary" | "middle" | "high" | "k12">("k12");
  const [bootTimezone, setBootTimezone] = useState("Asia/Shanghai");
  const [bootDefaultLocale, setBootDefaultLocale] = useState<"zh-CN" | "en">("zh-CN");
  const [bootToken, setBootToken] = useState("");
  const [bootAdminName, setBootAdminName] = useState("");
  const [bootAdminEmail, setBootAdminEmail] = useState("");
  const [bootAdminPassword, setBootAdminPassword] = useState("");

  // Teacher invite activation state
  const [activationToken, setActivationToken] = useState("");
  const [activationPreview, setActivationPreview] = useState<TeacherActivationPreview | null>(null);
  const [activationInspecting, setActivationInspecting] = useState(false);
  const [activationPassword, setActivationPassword] = useState("");
  const [activationConfirmPassword, setActivationConfirmPassword] = useState("");
  const [identifier, setIdentifier] = useState("");
  const [classCode, setClassCode] = useState("");
  const [showOptionalClassCode, setShowOptionalClassCode] = useState(false);
  const [password, setPassword] = useState("");
  const [registerRole, setRegisterRole] = useState<"student" | "parent">("student");
  const [displayName, setDisplayName] = useState("");
  const [registerEmail, setRegisterEmail] = useState("");
  const [registerPassword, setRegisterPassword] = useState("");
  // Student Claim state
  const [claimCode, setClaimCode] = useState("");
  const [claimName, setClaimName] = useState("");
  const [claimStudentNo, setClaimStudentNo] = useState("");
  const [claimPersonalCode, setClaimPersonalCode] = useState("");
  const [claimPassword, setClaimPassword] = useState("");
  const [claimOptionalEmail, setClaimOptionalEmail] = useState("");
  const [claimPrefilledFromLink, setClaimPrefilledFromLink] = useState(false);
  const [pendingParentLinkCode, setPendingParentLinkCode] = useState<string | null>(null);
  const [parentLinkRelationship, setParentLinkRelationship] = useState<"mother" | "father" | "guardian">("mother");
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

  useEffect(() => {
    if (typeof window === "undefined") return;
    const rawToken = extractTeacherActivationTokenFromLocation(window.location);
    if (!rawToken) return;

    const cleanedUrl = stripTeacherActivationTokenFromURL(window.location.href);
    if (cleanedUrl) {
      window.history.replaceState(null, "", cleanedUrl);
    }

    setActivationToken(rawToken);
    setPanelMode("activate");
    setActivationInspecting(true);
    setErrorMsg(null);
    setErrorCode(null);

    let active = true;
    void inspectTeacherActivationToken(rawToken)
      .then((preview) => {
        if (active) {
          setActivationPreview(preview);
        }
      })
      .catch((err) => {
        if (active) {
          const info = getLocalizedErrorInfo(err, t, t.staffOnboarding.activateInvalidLink);
          setActivationPreview(null);
          setErrorCode(info.code ?? null);
          setErrorMsg(info.message);
        }
      })
      .finally(() => {
        if (active) setActivationInspecting(false);
      });

    return () => {
      active = false;
    };
  }, [t]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const claimLink = parseStudentClaimDeepLink(window.location.search);
    if (claimLink.isClaimTab) {
      setAuthTab("claim");
      if (claimLink.joinCode) {
        setClaimCode(claimLink.joinCode);
      }
      if (claimLink.studentNo) {
        setClaimStudentNo(claimLink.studentNo);
      }
      if (claimLink.joinCode || claimLink.studentNo) {
        setClaimPrefilledFromLink(true);
      }
      return;
    }

    const storedLinkCode = readPendingLinkCodeFromStorage();
    if (!storedLinkCode) return;
    const lock = resolveAuthDeepLinkLock(null, storedLinkCode);
    if (lock.kind === "link" && lock.code) {
      setPendingParentLinkCode(lock.code.toUpperCase());
      setAuthTab("register");
      setRegisterRole("parent");
    }
  }, []);

  useEffect(() => {
    if (demoLoginEnabledProp !== undefined && sandboxTourEnabledProp !== undefined) return;
    let active = true;
    void getAuthRecoveryStatus()
      .then((res) => {
        if (!active) return;
        if (demoLoginEnabledProp === undefined) {
          setProbedDemoLoginEnabled(res?.demoLoginEnabled === true);
        }
        if (sandboxTourEnabledProp === undefined) {
          setProbedSandboxTourEnabled(res?.sandboxTourEnabled === true);
        }
      })
      .catch(() => {
        if (!active) return;
        if (demoLoginEnabledProp === undefined) {
          setProbedDemoLoginEnabled(false);
        }
        if (sandboxTourEnabledProp === undefined) {
          setProbedSandboxTourEnabled(false);
        }
      });
    return () => {
      active = false;
    };
  }, [demoLoginEnabledProp, sandboxTourEnabledProp]);

  const demoLoginEnabled =
    demoLoginEnabledProp !== undefined ? demoLoginEnabledProp === true : probedDemoLoginEnabled;
  const sandboxTourEnabled =
    sandboxTourEnabledProp !== undefined ? sandboxTourEnabledProp === true : probedSandboxTourEnabled;
  const canBootstrapSchool = onboardingStatus?.bootstrapEnabled !== false;

  const isBusy = busyKey !== null;

  function switchToStudentNoLogin(prefillStudentNo?: string, prefillClassCode?: string) {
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
      setErrorMsg("请输入邮箱、手机号或学号以及登录密码。");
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
      const info = getLocalizedErrorInfo(err, t, "登录失败，请检查账号或密码。");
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

  async function handleClaimSubmit(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmedCode = claimCode.trim().toUpperCase();
    const trimmedName = claimName.trim();
    const trimmedStudentNo = claimStudentNo.trim();
    const normalizedPersonalCode = claimPersonalCode.replace(/\s+/g, "").toUpperCase();
    if (!trimmedCode || !trimmedName || !trimmedStudentNo || !normalizedPersonalCode || claimPassword.length < 8) {
      setErrorMsg("请填写班级码/学校码、姓名、学号、专属认领码及至少 8 位登录密码。");
      setErrorCode("VALIDATION_ERROR");
      return;
    }
    setErrorMsg(null);
    setErrorCode(null);
    setBusyKey("claim");
    try {
      const isClassJoinCode = trimmedCode.startsWith("CLS-") || trimmedCode.startsWith("CLS");
      const res = await claimStudentAccount({
        joinCode: isClassJoinCode ? trimmedCode : undefined,
        schoolCode: isClassJoinCode ? undefined : trimmedCode,
        displayName: trimmedName,
        studentNo: trimmedStudentNo,
        claimCode: normalizedPersonalCode,
        password: claimPassword,
        email: claimOptionalEmail.trim() || undefined,
        preferredLocale: locale,
      });
      onAuthenticated(res.user);
    } catch (err) {
      const info = getLocalizedErrorInfo(
        err,
        t,
        "无法完成账号认领，请核对班级码/学校码、姓名、学号与专属认领码，或联系班主任重置认领码。",
      );
      setErrorCode(info.code ?? null);
      setErrorMsg(info.message);
    } finally {
      setBusyKey(null);
    }
  }

  async function handleRegisterSubmit(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!displayName.trim() || !registerEmail.trim() || registerPassword.length < 8) {
      setErrorMsg("请填写姓名、有效邮箱及至少 8 位密码。");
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
      const info = getLocalizedErrorInfo(err, t, "注册失败，请稍后重试。");
      setErrorCode(info.code ?? null);
      setErrorMsg(info.message);
    } finally {
      setBusyKey(null);
    }
  }

  async function handleBootstrapSubmit(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!bootSchoolName.trim() || !bootSchoolCode.trim() || !bootAdminName.trim() || !bootAdminEmail.trim() || bootAdminPassword.length < 8) {
      setErrorMsg("请完整填写学校名称、唯一学校代码、管理员姓名、邮箱及至少 8 位密码。");
      setErrorCode("VALIDATION_ERROR");
      return;
    }
    setErrorMsg(null);
    setErrorCode(null);
    setBusyKey("bootstrap");
    try {
      const res = await bootstrapSchool({
        schoolName: bootSchoolName.trim(),
        schoolNameEn: bootSchoolNameEn.trim() || undefined,
        schoolCode: bootSchoolCode.trim().toUpperCase(),
        stageRange: bootStageRange,
        timezone: bootTimezone.trim() || "Asia/Shanghai",
        defaultLocale: bootDefaultLocale,
        adminName: bootAdminName.trim(),
        adminEmail: bootAdminEmail.trim(),
        adminPassword: bootAdminPassword,
        bootstrapToken: bootToken.trim() || undefined,
      });
      onAuthenticated(res.user);
    } catch (err) {
      const info = getLocalizedErrorInfo(err, t, "建校初始化失败，请核对填写信息后重试。");
      setErrorCode(info.code ?? null);
      setErrorMsg(info.message);
    } finally {
      setBusyKey(null);
    }
  }

  async function handleTeacherActivationSubmit(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!activationToken) {
      setErrorMsg(t.staffOnboarding.activateInvalidLink);
      setErrorCode("INVALID_ACTIVATION_TOKEN");
      return;
    }
    if (activationPassword.length < 8) {
      setErrorMsg("密码至少需要 8 位字符。");
      setErrorCode("WEAK_PASSWORD");
      return;
    }
    if (activationPassword !== activationConfirmPassword) {
      setErrorMsg(t.staffOnboarding.activatePasswordMismatch);
      setErrorCode("VALIDATION_ERROR");
      return;
    }
    setErrorMsg(null);
    setErrorCode(null);
    setBusyKey("activate");
    try {
      const res = await completeTeacherActivation({
        token: activationToken,
        password: activationPassword,
      });
      onAuthenticated(res.user);
    } catch (err) {
      const info = getLocalizedErrorInfo(err, t, t.staffOnboarding.activateInvalidLink);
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
      setErrorMsg(err instanceof Error ? err.message : "演示账号登录暂不可用，请尝试只读沙盒或正式登录。");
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
      setErrorMsg(err instanceof Error ? err.message : "无法启动 30 秒只读沙盒体验，请稍后再试。");
    } finally {
      setBusyKey(null);
    }
  }

  return (
    <Desk
      as="main"
      seed="trieduos-auth-desk"
      data-testid="auth-screen"
      className="min-h-svh w-full overflow-x-clip px-4 py-6 sm:px-8 sm:py-10"
    >
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-6">
        {/* Top Desk Strip */}
        <header className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <Seal
              variant="scallop"
              text="TriEduOS"
              sub="K12"
              tone="marker"
              size={54}
              seed="auth-brand-seal"
              decorative
            />
            <div>
              <p className="font-hand text-xl font-bold tracking-tight text-ink">
                三元教育活页工作台
              </p>
              <p className="text-sm text-ink-muted">
                TriEduOS · 教师 · 学生 · 家长 · 真实纸墨手感
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Stamp
              text="活页纸墨"
              shape="rect"
              ink="ink-you"
              w={116}
              h={38}
              tilt={-3}
              seed="auth-stamp-ll"
            />
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  data-testid="auth-locale-trigger"
                  aria-label={locale === "en" ? "Switch language" : "切换界面语言"}
                >
                  <Globe className="size-4" />
                  <span>{locale === "en" ? "EN (Beta)" : "简体中文"}</span>
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-56">
                <DropdownMenuLabel className="text-xs text-ink-muted">
                  界面语言 / Language
                </DropdownMenuLabel>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  data-testid="auth-locale-zh"
                  className="flex items-center justify-between gap-2 whitespace-nowrap"
                  onSelect={() => setLocale("zh-CN")}
                >
                  <span>简体中文（默认）</span>
                  {locale === "zh-CN" ? <Check className="size-4 text-green" /> : null}
                </DropdownMenuItem>
                <DropdownMenuItem
                  data-testid="auth-locale-en"
                  className="flex items-center justify-between gap-2 whitespace-nowrap"
                  onSelect={() => setLocale("en")}
                >
                  <span>English（Beta 实验版）</span>
                  {locale === "en" ? <Check className="size-4 text-green" /> : null}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-testid="auth-theme-toggle"
              onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
              aria-label={theme === "dark" ? "切换到日间暖纸模式" : "切换到夜间暖炭模式"}
            >
              {theme === "dark" ? <Sun className="size-4" /> : <Moon className="size-4" />}
              <span>{theme === "dark" ? "日间暖纸" : "夜间暖炭"}</span>
            </Button>
          </div>
        </header>

        {/* Main Spread: Left Open Looseleaf Notebook, Right Clean Paper Auth Card */}
        <div className="grid grid-cols-1 items-start gap-8 lg:grid-cols-12">
          {/* Left Spread: Open Notebook + Role Sticky Notes + PeelCorner Sandbox */}
          <section className="flex flex-col gap-6 lg:col-span-7" aria-label="产品亮点与三端活页">
            <Notebook
              binding="spiral"
              side="start"
              pages={2}
              rules="ruled"
              seed="auth-hero-notebook"
              className="w-full"
            >
              <div className="flex flex-col gap-5">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="space-y-2">
                    <NotebookTitle className="text-2xl sm:text-3xl">
                      把教研、自习与家校陪伴，摊开在{" "}
                      <Highlight tone="yellow">同一张书桌上</Highlight>
                    </NotebookTitle>
                    <p className="max-w-xl text-base text-ink-soft">
                      远离冰冷繁杂的后台报表。每一页教案、每一张作业纸、每一封家长周报，都以真实纸张与手绘墨线的温度呈现。
                    </p>
                  </div>
                  <Doodle name="sparkle" size={40} accent="hi" seed="auth-hero-doodle" />
                </div>

                <Bubble variant="tinted" shape="note" align="start">
                  <BubbleContent>
                    <span className="inline-flex items-center gap-1.5 font-bold text-ink">
                      <Sparkles className="size-4 text-marker" />
                      嵌入式纸条 AI 助教：
                    </span>{" "}
                    不遮挡视线、不悬浮打扰，在当前活页旁随时提供备课灵感、苏格拉底追问与成长解读。
                  </BubbleContent>
                </Bubble>

                <Separator />

                {/* Three Role Sticky Notes */}
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                  {ROLE_HIGHLIGHTS.map((item) => (
                    <StickyNote
                      key={item.role}
                      color={item.color}
                      seed={`auth-sticky-${item.role}`}
                      tilt
                      className="min-h-40"
                    >
                      <StickyNoteTitle className="text-base font-bold">
                        {item.title}
                      </StickyNoteTitle>
                      <StickyNoteContent className="text-sm leading-relaxed">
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

            {/* PeelCorner 30s Read-Only Sandbox Experience (rendered only when backend enables sandboxTourEnabled) */}
            {sandboxTourEnabled ? (
              <PeelCorner
                seed="auth-sandbox-peel"
                corner="bottom-right"
                data-testid="auth-sandbox-card"
                className="w-full"
              >
                <PeelCornerPage stock="index-card" className="p-5 pb-6">
                  <div className="flex flex-col gap-3">
                    <div className="space-y-1">
                      <div className="flex items-center gap-2">
                        <Eye className="size-4 shrink-0 text-ink-you" />
                        <h2 className="font-hand text-lg font-bold text-ink">
                          30 秒免注册 · 只读沙盒体验
                        </h2>
                      </div>
                      <p className="text-sm text-ink-muted">
                        无需输入密码，立即以只读模式漫游教师、学生或家长工作台（不修改真实数据）。
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 pr-10 sm:flex-nowrap">
                      <Button
                        type="button"
                        size="sm"
                        variant="secondary"
                        className="shrink-0 whitespace-nowrap"
                        data-testid="auth-sandbox-teacher"
                        disabled={isBusy}
                        onClick={() => void handleSandboxStart("teacher")}
                      >
                        <GraduationCap className="size-4 shrink-0" />
                        <span>{busyKey === "sandbox:teacher" ? "进入中..." : "教师沙盒"}</span>
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="secondary"
                        className="shrink-0 whitespace-nowrap"
                        data-testid="auth-sandbox-student"
                        disabled={isBusy}
                        onClick={() => void handleSandboxStart("student")}
                      >
                        <BookOpen className="size-4 shrink-0" />
                        <span>{busyKey === "sandbox:student" ? "进入中..." : "学生沙盒"}</span>
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="secondary"
                        className="shrink-0 whitespace-nowrap"
                        data-testid="auth-sandbox-parent"
                        disabled={isBusy}
                        onClick={() => void handleSandboxStart("parent")}
                      >
                        <HeartHandshake className="size-4 shrink-0" />
                        <span>{busyKey === "sandbox:parent" ? "进入中..." : "家长沙盒"}</span>
                      </Button>
                    </div>
                  </div>
                </PeelCornerPage>
                <PeelCornerUnder className="flex items-end justify-end p-4 text-xs font-bold text-ink-you">
                  只读体验模式 · 安全只读保护
                </PeelCornerUnder>
              </PeelCorner>
            ) : null}
          </section>

          {/* Right Spread: Clean Paper Auth Card + Quick Demo Folder */}
          <section className="order-first flex flex-col gap-5 lg:order-none lg:col-span-5" aria-label="登录与注册">
            <Paper
              stock="paper"
              tape="top"
              seed="auth-form-paper"
              className="w-full p-6 sm:p-7"
            >
              <div className="mb-5 flex items-center justify-between gap-2">
                <div>
                  <h1 className="font-hand text-2xl font-bold text-ink">欢迎回到书桌</h1>
                  <p className="text-sm text-ink-muted">使用正式账号登录，或创建新的学习档案</p>
                </div>
                <Stamp text="WELCOME" shape="round" ink="red" size={62} tilt={6} seed="auth-checkin" />
              </div>

              {initialNotice ? (
                <Alert className="mb-4">
                  <AlertTitle>提示</AlertTitle>
                  <AlertDescription>{initialNotice}</AlertDescription>
                </Alert>
              ) : null}

              {errorMsg ? (
                <Alert variant="destructive" className="mb-4" data-testid="auth-error-alert">
                  <AlertTitle>操作未完成</AlertTitle>
                  <AlertDescription className="space-y-2">
                    <p>{errorMsg}</p>
                    {errorCode === "STUDENT_ALREADY_CLAIMED" || errorCode === "CLAIM_VERIFICATION_FAILED" ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        data-testid="auth-already-claimed-login-btn"
                        onClick={() => switchToStudentNoLogin(claimStudentNo.trim(), claimCode.trim().toUpperCase())}
                      >
                        <KeyRound className="size-3.5" />
                        <span>{t.auth.alreadyClaimedLoginCta}</span>
                      </Button>
                    ) : null}
                  </AlertDescription>
                </Alert>
              ) : null}

              {onboardingStatus && !onboardingStatus.initialized && panelMode === "standard" ? (
                canBootstrapSchool ? (
                  <Alert className="mb-4 border-amber-500/40 bg-amber-50/70 dark:bg-amber-950/30" data-testid="auth-school-bootstrap-banner">
                    <Building2 className="size-4" />
                    <AlertTitle>{t.staffOnboarding.bootstrapBannerTitle}</AlertTitle>
                    <AlertDescription className="space-y-2.5">
                      <p>{t.staffOnboarding.bootstrapBannerDesc}</p>
                      <Button
                        type="button"
                        size="sm"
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
                    </AlertDescription>
                  </Alert>
                ) : (
                  <Alert className="mb-4 border-amber-500/40 bg-amber-50/70 dark:bg-amber-950/30" data-testid="auth-school-bootstrap-locked-banner">
                    <ShieldAlert className="size-4" />
                    <AlertTitle>{t.staffOnboarding.bootstrapLockedTitle}</AlertTitle>
                    <AlertDescription>
                      <p>{t.staffOnboarding.bootstrapLockedDesc}</p>
                    </AlertDescription>
                  </Alert>
                )
              ) : null}

              {panelMode === "activate" ? (
                <div className="space-y-4" data-testid="auth-teacher-activate-panel">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <h2 className="font-hand text-xl font-bold text-ink">
                        {t.staffOnboarding.activateTitle}
                      </h2>
                      <p className="text-xs text-ink-muted">
                        {t.staffOnboarding.activateSubtitle}
                      </p>
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        setPanelMode("standard");
                        setErrorMsg(null);
                        setErrorCode(null);
                      }}
                    >
                      <ArrowLeft className="size-3.5" />
                      <span>{t.staffOnboarding.activateBackToLogin}</span>
                    </Button>
                  </div>

                  {activationInspecting ? (
                    <div className="rounded-md border border-dashed border-ink/20 bg-paper-soft/50 p-4 text-sm text-ink-muted">
                      {t.staffOnboarding.activateLoading}
                    </div>
                  ) : activationPreview ? (
                    <form
                      className="flex flex-col gap-3.5"
                      data-testid="auth-teacher-activate-form"
                      onSubmit={(e) => void handleTeacherActivationSubmit(e)}
                    >
                      <div className="rounded-md border border-ink/15 bg-paper-soft/60 p-3 text-xs space-y-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-ink-muted">{t.staffOnboarding.activateSchoolLabel}</span>
                          <span className="font-semibold text-ink">
                            {activationPreview.schoolName} ({activationPreview.schoolCode})
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-ink-muted">{t.staffOnboarding.activateNameLabel}</span>
                          <span className="font-semibold text-ink">{activationPreview.displayName}</span>
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-ink-muted">{t.staffOnboarding.activateEmailLabel}</span>
                          <span className="font-mono text-ink">{activationPreview.email}</span>
                        </div>
                      </div>

                      <div className="flex flex-col gap-1.5">
                        <Label htmlFor="auth-activate-password">
                          {t.staffOnboarding.activatePasswordLabel}
                        </Label>
                        <Input
                          id="auth-activate-password"
                          type="password"
                          autoComplete="new-password"
                          data-testid="auth-activate-password-input"
                          value={activationPassword}
                          onChange={(e) => setActivationPassword(e.target.value)}
                          disabled={isBusy}
                          minLength={8}
                          required
                        />
                      </div>

                      <div className="flex flex-col gap-1.5">
                        <Label htmlFor="auth-activate-confirm-password">
                          {t.staffOnboarding.activateConfirmPasswordLabel}
                        </Label>
                        <Input
                          id="auth-activate-confirm-password"
                          type="password"
                          autoComplete="new-password"
                          data-testid="auth-activate-confirm-password-input"
                          value={activationConfirmPassword}
                          onChange={(e) => setActivationConfirmPassword(e.target.value)}
                          disabled={isBusy}
                          minLength={8}
                          required
                        />
                      </div>

                      <Button
                        type="submit"
                        className="mt-1 w-full"
                        data-testid="auth-activate-submit-btn"
                        disabled={isBusy}
                      >
                        <CheckCircle2 className="size-4" />
                        <span>
                          {busyKey === "activate"
                            ? t.staffOnboarding.activateSubmittingBtn
                            : t.staffOnboarding.activateSubmitBtn}
                        </span>
                      </Button>
                    </form>
                  ) : (
                    <div className="rounded-md border border-dashed border-destructive/40 bg-destructive/5 p-4 text-sm text-destructive">
                      {t.staffOnboarding.activateInvalidLink}
                    </div>
                  )}
                </div>
              ) : panelMode === "bootstrap" ? (
                <div className="space-y-4" data-testid="auth-school-bootstrap-panel">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <h2 className="font-hand text-xl font-bold text-ink">
                        {t.staffOnboarding.bootstrapTitle}
                      </h2>
                      <p className="text-xs text-ink-muted">
                        {t.staffOnboarding.bootstrapSubtitle}
                      </p>
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        setPanelMode("standard");
                        setErrorMsg(null);
                        setErrorCode(null);
                      }}
                    >
                      <ArrowLeft className="size-3.5" />
                      <span>{t.staffOnboarding.bootstrapBackToLogin}</span>
                    </Button>
                  </div>

                  <form
                    className="flex flex-col gap-3"
                    data-testid="auth-school-bootstrap-form"
                    onSubmit={(e) => void handleBootstrapSubmit(e)}
                  >
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div className="flex flex-col gap-1.5">
                        <Label htmlFor="boot-school-name">{t.staffOnboarding.schoolNameLabel}</Label>
                        <Input
                          id="boot-school-name"
                          data-testid="boot-school-name-input"
                          placeholder={locale === "en" ? "e.g. Maple Leaf School" : "例如：星河实验中学"}
                          value={bootSchoolName}
                          onChange={(e) => setBootSchoolName(e.target.value)}
                          disabled={isBusy}
                          required
                        />
                      </div>
                      <div className="flex flex-col gap-1.5">
                        <Label htmlFor="boot-school-code">{t.staffOnboarding.schoolCodeLabel}</Label>
                        <Input
                          id="boot-school-code"
                          data-testid="boot-school-code-input"
                          placeholder="e.g. XHSY01"
                          value={bootSchoolCode}
                          onChange={(e) => setBootSchoolCode(e.target.value.toUpperCase())}
                          disabled={isBusy}
                          required
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div className="flex flex-col gap-1.5">
                        <Label htmlFor="boot-school-name-en">{t.staffOnboarding.schoolNameEnLabel}</Label>
                        <Input
                          id="boot-school-name-en"
                          placeholder="Optional English Name"
                          value={bootSchoolNameEn}
                          onChange={(e) => setBootSchoolNameEn(e.target.value)}
                          disabled={isBusy}
                        />
                      </div>
                      <div className="flex flex-col gap-1.5">
                        <Label htmlFor="boot-stage-range">{t.staffOnboarding.stageRangeLabel}</Label>
                        <select
                          id="boot-stage-range"
                          className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm"
                          value={bootStageRange}
                          onChange={(e) =>
                            setBootStageRange(e.target.value as "elementary" | "middle" | "high" | "k12")
                          }
                          disabled={isBusy}
                        >
                          <option value="k12">K-12 全学段</option>
                          <option value="elementary">小学 (Elementary)</option>
                          <option value="middle">初中 (Middle School)</option>
                          <option value="high">高中 (High School)</option>
                        </select>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div className="flex flex-col gap-1.5">
                        <Label htmlFor="boot-timezone">{t.staffOnboarding.timezoneLabel}</Label>
                        <Input
                          id="boot-timezone"
                          value={bootTimezone}
                          onChange={(e) => setBootTimezone(e.target.value)}
                          disabled={isBusy}
                        />
                      </div>
                      <div className="flex flex-col gap-1.5">
                        <Label htmlFor="boot-default-locale">{t.staffOnboarding.defaultLocaleLabel}</Label>
                        <select
                          id="boot-default-locale"
                          className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm"
                          value={bootDefaultLocale}
                          onChange={(e) => setBootDefaultLocale(e.target.value as "zh-CN" | "en")}
                          disabled={isBusy}
                        >
                          <option value="zh-CN">简体中文 (zh-CN)</option>
                          <option value="en">English (en)</option>
                        </select>
                      </div>
                    </div>

                    {onboardingStatus?.requiresBootstrapToken ? (
                      <div className="flex flex-col gap-1.5">
                        <Label htmlFor="boot-token">{t.staffOnboarding.bootstrapTokenLabel}</Label>
                        <Input
                          id="boot-token"
                          type="password"
                          data-testid="boot-token-input"
                          placeholder={t.staffOnboarding.bootstrapTokenHint}
                          value={bootToken}
                          onChange={(e) => setBootToken(e.target.value)}
                          disabled={isBusy}
                          required
                        />
                        <p className="text-xs text-ink-muted">{t.staffOnboarding.bootstrapTokenHint}</p>
                      </div>
                    ) : null}

                    <Separator className="my-1" />

                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div className="flex flex-col gap-1.5">
                        <Label htmlFor="boot-admin-name">{t.staffOnboarding.adminNameLabel}</Label>
                        <Input
                          id="boot-admin-name"
                          data-testid="boot-admin-name-input"
                          value={bootAdminName}
                          onChange={(e) => setBootAdminName(e.target.value)}
                          disabled={isBusy}
                          required
                        />
                      </div>
                      <div className="flex flex-col gap-1.5">
                        <Label htmlFor="boot-admin-email">{t.staffOnboarding.adminEmailLabel}</Label>
                        <Input
                          id="boot-admin-email"
                          type="email"
                          data-testid="boot-admin-email-input"
                          value={bootAdminEmail}
                          onChange={(e) => setBootAdminEmail(e.target.value)}
                          disabled={isBusy}
                          required
                        />
                      </div>
                    </div>

                    <div className="flex flex-col gap-1.5">
                      <Label htmlFor="boot-admin-password">{t.staffOnboarding.adminPasswordLabel}</Label>
                      <Input
                        id="boot-admin-password"
                        type="password"
                        autoComplete="new-password"
                        data-testid="boot-admin-password-input"
                        value={bootAdminPassword}
                        onChange={(e) => setBootAdminPassword(e.target.value)}
                        disabled={isBusy}
                        minLength={8}
                        required
                      />
                    </div>

                    <Button
                      type="submit"
                      className="mt-1 w-full"
                      data-testid="boot-submit-btn"
                      disabled={isBusy}
                    >
                      <Building2 className="size-4" />
                      <span>
                        {busyKey === "bootstrap"
                          ? t.staffOnboarding.bootstrapSubmittingBtn
                          : t.staffOnboarding.bootstrapSubmitBtn}
                      </span>
                    </Button>
                  </form>
                </div>
              ) : (
              <Tabs
                value={authTab}
                onValueChange={(v) => {
                  setAuthTab(v as "login" | "claim" | "register");
                  setErrorMsg(null);
                  setErrorCode(null);
                }}
              >
                <TabsList className="mb-5 w-full">
                  <TabsTrigger value="login" className="flex-1" data-testid="auth-tab-login">
                    <LogIn className="size-4" />
                    <span>账号登录</span>
                  </TabsTrigger>
                  <TabsTrigger value="claim" className="flex-1" data-testid="auth-tab-claim">
                    <IdCard className="size-4" />
                    <span>{t.auth.claimStudentTab}</span>
                  </TabsTrigger>
                  <TabsTrigger value="register" className="flex-1" data-testid="auth-tab-register">
                    <UserPlus className="size-4" />
                    <span>新用户注册</span>
                  </TabsTrigger>
                </TabsList>

                <TabsContent value="login">
                  <form className="flex flex-col gap-4" onSubmit={(e) => void handleLoginSubmit(e)}>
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
                              className="h-auto p-0 text-xs font-normal text-ink-muted underline underline-offset-2"
                              onClick={() => {
                                setClassCode("");
                                setShowOptionalClassCode(false);
                              }}
                            >
                              收起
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
                      <div className="flex items-center justify-between text-xs text-ink-muted">
                        <span>支持邮箱、11位手机号、学号或「学校码:学号」登录</span>
                        <Button
                          type="button"
                          variant="link"
                          size="xs"
                          className="h-auto p-0 text-xs font-medium text-ink-you underline underline-offset-2"
                          data-testid="auth-toggle-optional-class-code"
                          onClick={() => setShowOptionalClassCode(true)}
                        >
                          填写班级码
                        </Button>
                      </div>
                    )}

                    <div className="flex flex-col gap-1.5">
                      <Label htmlFor="auth-login-password">密码</Label>
                      <Input
                        id="auth-login-password"
                        name="password"
                        type="password"
                        autoComplete="current-password"
                        data-testid="auth-login-password-input"
                        placeholder="请输入登录密码"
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
                      <span>{busyKey === "login" ? "正在打开工作台..." : "登录工作台"}</span>
                    </Button>
                  </form>

                  {oauthProviders.length > 0 ? (
                    <div className="mt-5 space-y-3" data-testid="auth-oauth-providers-section">
                      <div className="relative flex items-center justify-center">
                        <Separator className="w-full" />
                        <span className="absolute bg-paper px-2.5 text-xs text-ink-muted">
                          或使用校园 / 社交账号免登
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
                                ? "正在跳转..."
                                : provider.displayName || `${getOAuthProviderDisplayName(provider.id)} 登录`}
                            </span>
                          </Button>
                        ))}
                      </div>
                    </div>
                  ) : null}
                </TabsContent>

                <TabsContent value="claim">
                  <form className="flex flex-col gap-3.5" onSubmit={(e) => void handleClaimSubmit(e)}>
                    {claimPrefilledFromLink ? (
                      <Alert data-testid="auth-claim-prefill-notice">
                        <IdCard className="size-4" />
                        <AlertTitle>已自动识别学生扫码认领信息</AlertTitle>
                        <AlertDescription>
                          已为您预填班级码与学号，请核对后补充姓名、纸质卡上的一次性专属认领码并设置登录密码。
                        </AlertDescription>
                      </Alert>
                    ) : null}
                    <p className="text-xs leading-relaxed text-ink-muted">
                      {t.auth.claimStudentSubtitle}
                    </p>
                    <div className="flex flex-col gap-1.5">
                      <Label htmlFor="auth-claim-code">{t.auth.claimCodeLabel}</Label>
                      <Input
                        id="auth-claim-code"
                        name="claimCode"
                        type="text"
                        data-testid="auth-claim-code-input"
                        placeholder={t.auth.claimCodePlaceholder}
                        value={claimCode}
                        onChange={(e) => setClaimCode(e.target.value.toUpperCase())}
                        disabled={isBusy}
                        required
                      />
                    </div>

                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div className="flex flex-col gap-1.5">
                        <Label htmlFor="auth-claim-name">学生姓名</Label>
                        <Input
                          id="auth-claim-name"
                          name="claimName"
                          type="text"
                          data-testid="auth-claim-name-input"
                          placeholder="请输入花名册姓名"
                          value={claimName}
                          onChange={(e) => setClaimName(e.target.value)}
                          disabled={isBusy}
                          required
                        />
                      </div>
                      <div className="flex flex-col gap-1.5">
                        <Label htmlFor="auth-claim-student-no">{t.auth.claimStudentNoLabel}</Label>
                        <Input
                          id="auth-claim-student-no"
                          name="claimStudentNo"
                          type="text"
                          data-testid="auth-claim-student-no-input"
                          placeholder={t.auth.claimStudentNoPlaceholder}
                          value={claimStudentNo}
                          onChange={(e) => setClaimStudentNo(e.target.value)}
                          disabled={isBusy}
                          required
                        />
                      </div>
                    </div>

                    <div className="flex flex-col gap-1.5">
                      <Label htmlFor="auth-claim-personal-code">{t.auth.claimPersonalCodeLabel}</Label>
                      <Input
                        id="auth-claim-personal-code"
                        name="claimPersonalCode"
                        type="text"
                        autoComplete="one-time-code"
                        data-testid="auth-claim-personal-code-input"
                        placeholder={t.auth.claimPersonalCodePlaceholder}
                        value={claimPersonalCode}
                        onChange={(e) => setClaimPersonalCode(e.target.value.replace(/\s+/g, "").toUpperCase())}
                        disabled={isBusy}
                        required
                      />
                      <p className="text-xs text-ink-muted">{t.auth.claimPersonalCodeHint}</p>
                    </div>

                    <div className="flex flex-col gap-1.5">
                      <Label htmlFor="auth-claim-password">设置登录密码（至少 8 位）</Label>
                      <Input
                        id="auth-claim-password"
                        name="claimPassword"
                        type="password"
                        autoComplete="new-password"
                        data-testid="auth-claim-password-input"
                        placeholder="请设置登录密码（至少 8 位）"
                        value={claimPassword}
                        onChange={(e) => setClaimPassword(e.target.value)}
                        disabled={isBusy}
                        minLength={8}
                        required
                      />
                    </div>

                    <div className="flex flex-col gap-1.5">
                      <Label htmlFor="auth-claim-email">{t.auth.claimOptionalEmailLabel}</Label>
                      <Input
                        id="auth-claim-email"
                        name="claimEmail"
                        type="email"
                        placeholder="可留空，后续可用学号 + 班级码登录"
                        value={claimOptionalEmail}
                        onChange={(e) => setClaimOptionalEmail(e.target.value)}
                        disabled={isBusy}
                      />
                    </div>

                    <Button
                      type="submit"
                      data-testid="auth-claim-submit"
                      className="mt-1 w-full"
                      disabled={isBusy}
                    >
                      <IdCard className="size-4" />
                      <span>{busyKey === "claim" ? t.auth.claimingButton : t.auth.claimSubmitButton}</span>
                    </Button>
                  </form>
                </TabsContent>

                <TabsContent value="register">
                  <form className="flex flex-col gap-4" onSubmit={(e) => void handleRegisterSubmit(e)}>
                    {pendingParentLinkCode ? (
                      <Alert data-testid="auth-parent-link-lock-banner">
                        <Link2 className="size-4" />
                        <AlertTitle>已识别家长直达绑定码：{pendingParentLinkCode}</AlertTitle>
                        <AlertDescription className="space-y-2">
                          <p>系统已自动锁定家长注册身份，完成注册后将自动关联孩子档案。</p>
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2">
                              <Label htmlFor="auth-parent-link-rel" className="text-xs">
                                与孩子关系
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
                                <option value="mother">妈妈</option>
                                <option value="father">爸爸</option>
                                <option value="guardian">监护人</option>
                              </select>
                            </div>
                            <Button
                              type="button"
                              size="xs"
                              variant="ghost"
                              data-testid="auth-clear-parent-link-btn"
                              onClick={() => {
                                clearPendingCodeFromBrowser("link");
                                setPendingParentLinkCode(null);
                              }}
                            >
                              清除绑定码
                            </Button>
                          </div>
                        </AlertDescription>
                      </Alert>
                    ) : null}
                    <div className="flex flex-col gap-1.5">
                      <Label>选择身份</Label>
                      <div className="grid grid-cols-2 gap-2">
                        <Button
                          type="button"
                          variant={registerRole === "student" ? "default" : "outline"}
                          onClick={() => setRegisterRole("student")}
                          disabled={isBusy || Boolean(pendingParentLinkCode)}
                        >
                          <BookOpen className="size-4" />
                          <span>我是学生</span>
                        </Button>
                        <Button
                          type="button"
                          variant={registerRole === "parent" ? "default" : "outline"}
                          onClick={() => setRegisterRole("parent")}
                          disabled={isBusy}
                        >
                          <HeartHandshake className="size-4" />
                          <span>我是家长</span>
                        </Button>
                      </div>
                    </div>

                    <div className="flex flex-col gap-1.5">
                      <Label htmlFor="auth-reg-name">姓名</Label>
                      <Input
                        id="auth-reg-name"
                        type="text"
                        placeholder="请输入真实姓名"
                        value={displayName}
                        onChange={(e) => setDisplayName(e.target.value)}
                        disabled={isBusy}
                        required
                      />
                    </div>

                    <div className="flex flex-col gap-1.5">
                      <Label htmlFor="auth-reg-email">电子邮箱</Label>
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
                      <Label htmlFor="auth-reg-password">设置密码（至少 8 位）</Label>
                      <Input
                        id="auth-reg-password"
                        type="password"
                        autoComplete="new-password"
                        placeholder="请设置登录密码（至少 8 位）"
                        value={registerPassword}
                        onChange={(e) => setRegisterPassword(e.target.value)}
                        disabled={isBusy}
                        minLength={8}
                        required
                      />
                    </div>

                    <Button type="submit" className="mt-1 w-full" disabled={isBusy}>
                      <UserPlus className="size-4" />
                      <span>{busyKey === "register" ? "正在创建档案..." : "创建并进入工作台"}</span>
                    </Button>
                    <p className="text-xs text-ink-muted" data-testid="teacher-admin-provision-notice">
                      {t.auth.teacherAccountAdminOnlyHint}
                    </p>
                  </form>
                </TabsContent>
              </Tabs>
              )}
            </Paper>

            {/* Quick Demo Accounts Folder (only rendered when backend explicitly enables demo login) */}
            {demoLoginEnabled ? (
              <Folder
                defaultValue="demo"
                stock="kraft"
                data-testid="auth-demo-folder"
                className="w-full max-w-none"
              >
                <FolderTabs>
                  <FolderTab value="demo" data-testid="auth-demo-accounts-toggle">
                    演示账号一键体验
                  </FolderTab>
                </FolderTabs>
                <FolderContent value="demo" seed="auth-demo-folder" className="min-h-0 px-5 pt-6 pb-5">
                  <p className="mb-3 text-sm text-ink-soft">
                    直接切入预置演示学校数据，体验完整三端交互：
                  </p>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      data-testid="auth-demo-teacher"
                      disabled={isBusy}
                      onClick={() => void handleDemoLogin("teacher")}
                    >
                      <GraduationCap className="size-4" />
                      <span>{busyKey === "demo:teacher" ? "登录中..." : "林老师"}</span>
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      data-testid="auth-demo-student"
                      disabled={isBusy}
                      onClick={() => void handleDemoLogin("student")}
                    >
                      <BookOpen className="size-4" />
                      <span>{busyKey === "demo:student" ? "登录中..." : "陈同学"}</span>
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      data-testid="auth-demo-parent"
                      disabled={isBusy}
                      onClick={() => void handleDemoLogin("parent")}
                    >
                      <HeartHandshake className="size-4" />
                      <span>{busyKey === "demo:parent" ? "登录中..." : "陈家长"}</span>
                    </Button>
                  </div>
                </FolderContent>
              </Folder>
            ) : null}
          </section>
        </div>
      </div>
    </Desk>
  );
}
