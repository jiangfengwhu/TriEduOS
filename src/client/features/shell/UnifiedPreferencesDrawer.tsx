import { useEffect, useMemo, useState } from "react";
import {
  BellRing,
  Bot,
  Check,
  Cpu,
  Globe,
  Loader2,
  Mic,
  Moon,
  Palette,
  Play,
  ShieldCheck,
  ShoppingBag,
  SlidersHorizontal,
  Square,
  Sun,
  Trash2,
  Volume2,
} from "lucide-react";
import type { AuthUser, WorkspaceRole } from "@shared/types";
import { useI18n, useTheme, type VisualDensity } from "@/core";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Paper } from "@/components/ui/paper";
import { ScrollArea } from "@/components/ui/scroll-area";
import { useScrollCue } from "@/components/ui/scroll-cue-container";
import { Separator } from "@/components/ui/separator";
import {
  readSttEnginePreference,
  writeSttEnginePreference,
  type SttEnginePreference,
} from "@/lib/stt-preference";
import type { TinyAsrCacheStatus } from "@/lib/tinyasr/types";
import {
  PIPER_XIAOYA_APPROX_SIZE_MB,
  PIPER_XIAOYA_LICENSE_NOTICE_EN,
  PIPER_XIAOYA_LICENSE_NOTICE_ZH,
  clearCachedPiperModel,
  getCachedPiperModelStatus,
  getTtsEnginePreference,
  isAnyTtsSupported,
  setTtsEnginePreference,
  stopAllTts,
  ttsService,
  type PiperModelCacheStatus,
  type TtsEnginePreference,
  type TtsPlaybackSnapshot,
} from "@/lib/tts";
import { cn } from "@/lib/utils";
import { WorkspacePageView } from "./WorkspaceRouteContext";
import { FamilyAIPackPanel } from "@/features/agent/FamilyAIPackDialog";
import { AccountSecurityPanel } from "./AccountSecurityDialog";
import { NotificationPreferencesPanel } from "./NotificationPreferencesDialog";
import { canRoleConfigurePersonalByok } from "./personal-byok-access";
import { PersonalAISettingsPanel } from "./PersonalAISettingsDialog";

export type PreferenceCenterSection =
  | "appearance"
  | "notifications"
  | "security"
  | "ai"
  | "family-ai";

export interface UnifiedPreferencesDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialSection?: PreferenceCenterSection;
  sectionRequestId?: number;
  role: WorkspaceRole;
  user: AuthUser;
  canUseParentFamilyPack?: boolean;
  familyPackStudentId?: string | null;
  onLogout: () => void;
}

const DENSITY_OPTIONS: Array<{ value: VisualDensity; label: string; hint: string }> = [
  { value: "calm", label: "舒朗", hint: "留白更多、笔触克制" },
  { value: "default", label: "标准", hint: "标准活页纸墨节奏" },
  { value: "compact", label: "紧凑", hint: "一屏容纳更多教务信息" },
];

const STT_ENGINE_OPTIONS: Array<{
  value: SttEnginePreference;
  label: string;
  labelEn: string;
  hint: string;
  hintEn: string;
}> = [
  {
    value: "auto",
    label: "自动（优先本地 TinyASR）",
    labelEn: "Auto (Local TinyASR first)",
    hint: "离线 WASM 识别，受限时自动降级浏览器原生语音",
    hintEn: "On-device WASM first, auto-fallback to Browser Voice",
  },
  {
    value: "tinyasr",
    label: "本地 TinyASR（离线 WASM）",
    labelEn: "Local TinyASR (Offline WASM)",
    hint: "音频不出设备，首次自动缓存模型权重",
    hintEn: "Audio stays on device; caches model locally on first use",
  },
  {
    value: "browser",
    label: "浏览器原生语音识别",
    labelEn: "Browser SpeechRecognition",
    hint: "零模型下载，依赖浏览器内置语音服务",
    hintEn: "Zero model download via browser speech service",
  },
];

export const PREFERENCE_SECTIONS: ReadonlyArray<{
  id: PreferenceCenterSection;
  label: string;
  description: string;
}> = [
  {
    id: "appearance",
    label: "外观与语言",
    description: "日夜纸面主题、3 档排版密度与界面语言设置",
  },
  {
    id: "notifications",
    label: "通知与免打扰",
    description: "按分类管理站内提醒与夜间免打扰静默窗口",
  },
  {
    id: "security",
    label: "账号与安全",
    description: "活跃登录设备下线、第三方免登绑定与密码管理",
  },
  {
    id: "ai",
    label: "AI 配额与模型",
    description: "查看今日学校 AI 配额、扩容申请与模型相关配置",
  },
  {
    id: "family-ai",
    label: "家庭 AI 加量包",
    description: "家长按需自愿开通家庭 AI 加量包，与绑定子女共享并支持未消耗退款",
  },
];

function renderSectionIcon(id: PreferenceCenterSection) {
  switch (id) {
    case "appearance":
      return <Palette className="size-4 shrink-0" aria-hidden="true" />;
    case "notifications":
      return <BellRing className="size-4 shrink-0" aria-hidden="true" />;
    case "security":
      return <ShieldCheck className="size-4 shrink-0" aria-hidden="true" />;
    case "ai":
      return <Bot className="size-4 shrink-0" aria-hidden="true" />;
    case "family-ai":
      return <ShoppingBag className="size-4 shrink-0" aria-hidden="true" />;
  }
}

export function UnifiedPreferencesDrawer({
  open,
  onOpenChange,
  initialSection = "appearance",
  sectionRequestId = 0,
  role,
  user,
  canUseParentFamilyPack = false,
  familyPackStudentId = null,
  onLogout,
}: UnifiedPreferencesDrawerProps) {
  const { theme, setTheme, density, setDensity } = useTheme();
  const { locale, setLocale } = useI18n();
  const [sttEngine, setSttEngine] = useState<SttEnginePreference>(() => readSttEnginePreference());
  const [sttCacheStatus, setSttCacheStatus] = useState<TinyAsrCacheStatus | null>(null);
  const [clearingSttCache, setClearingSttCache] = useState(false);
  const showFamilyAIPackSection = canUseParentFamilyPack && role === "parent";
  const isStudentOrParent = user.role === "student" || user.role === "parent";
  const canUseByok = canRoleConfigurePersonalByok(user.role);

  const visibleSections = useMemo(() => {
    return PREFERENCE_SECTIONS.filter((sec) =>
      sec.id === "family-ai" ? showFamilyAIPackSection : true,
    ).map((sec) => {
      if (sec.id !== "ai") return sec;
      if (isStudentOrParent) {
        return {
          ...sec,
          label: "AI 额度与扩容",
          description: "查看今日校园 AI 辅导是否可用；若额度紧张，可一键向学校申请支持。",
        };
      }
      if (canUseByok) {
        return {
          ...sec,
          label: "AI 配额与模型",
          description: "查看所属学校套餐与今日配额，并可按需配置校级管理员个人模型密钥。",
        };
      }
      return {
        ...sec,
        label: "AI 配额与模型",
        description: "查看所属学校套餐与今日教学 AI 配额；教学人设与自定义 / 模板已收编至全局个人助手与 AI 自动化中心管理。",
      };
    });
  }, [canUseByok, isStudentOrParent, showFamilyAIPackSection]);

  const resolveValidSection = (candidate: PreferenceCenterSection): PreferenceCenterSection => {
    if (candidate === "family-ai" && !showFamilyAIPackSection) {
      return "appearance";
    }
    return candidate;
  };

  const [activeSection, setActiveSection] = useState<PreferenceCenterSection>(() =>
    resolveValidSection(initialSection),
  );
  const [ttsEngine, setTtsEngine] = useState<TtsEnginePreference>(() =>
    getTtsEnginePreference(),
  );
  const [piperCacheStatus, setPiperCacheStatus] = useState<PiperModelCacheStatus | null>(null);
  const [clearingPiperCache, setClearingPiperCache] = useState(false);
  const [ttsPreviewState, setTtsPreviewState] = useState<TtsPlaybackSnapshot>({
    engine: ttsEngine,
    status: "idle",
    progress: null,
    fallbackReason: null,
  });
  const navScrollCue = useScrollCue<HTMLElement>("horizontal", { enabled: open });

  useEffect(() => {
    if (!open) {
      stopAllTts();
      setTtsPreviewState((prev) =>
        prev.status === "idle"
          ? prev
          : { engine: prev.engine, status: "idle", progress: null, fallbackReason: null },
      );
      return;
    }
    setActiveSection(
      initialSection === "family-ai" && !showFamilyAIPackSection
        ? "appearance"
        : initialSection,
    );
    setTtsEngine(getTtsEnginePreference());
    let cancelled = false;
    void getCachedPiperModelStatus().then((status) => {
      if (!cancelled) {
        setPiperCacheStatus(status);
      }
    });
    return () => {
      cancelled = true;
      stopAllTts();
    };
  }, [open, initialSection, sectionRequestId, showFamilyAIPackSection]);

  const handleSelectTtsEngine = (next: TtsEnginePreference) => {
    setTtsEngine(next);
    setTtsEnginePreference(next);
    stopAllTts();
    setTtsPreviewState({
      engine: next,
      status: "idle",
      progress: null,
      fallbackReason: null,
    });
  };

  const handleToggleTtsPreview = () => {
    if (ttsPreviewState.status === "loading" || ttsPreviewState.status === "speaking") {
      stopAllTts();
      setTtsPreviewState({
        engine: ttsEngine,
        status: "idle",
        progress: null,
        fallbackReason: null,
      });
      return;
    }

    const sampleText =
      locale === "en"
        ? "Hello! This is a TriEduOS voice readout preview."
        : "你好，我是三元智慧校园朗读助手小雅，正在为你试听当前语音引擎效果。";

    ttsService.speak(sampleText, 1, {
      onStateChange: (snapshot) => {
        setTtsPreviewState(snapshot);
      },
      onEnd: () => {
        setTtsPreviewState((prev) => ({
          ...prev,
          status: "idle",
          progress: null,
        }));
        void getCachedPiperModelStatus().then((status) => {
          setPiperCacheStatus(status);
        });
      },
    });
  };

  const ttsSupported = isAnyTtsSupported();
  const isTtsPreviewBusy =
    ttsPreviewState.status === "loading" || ttsPreviewState.status === "speaking";

  const handleClearPiperCache = async () => {
    setClearingPiperCache(true);
    try {
      stopAllTts();
      await clearCachedPiperModel();
      const refreshed = await getCachedPiperModelStatus();
      setPiperCacheStatus(refreshed);
    } finally {
      setClearingPiperCache(false);
    }
  };

  const effectiveSection: PreferenceCenterSection =
    activeSection === "family-ai" && !showFamilyAIPackSection ? "appearance" : activeSection;

  const currentSectionMeta =
    visibleSections.find((sec) => sec.id === effectiveSection) ?? visibleSections[0];

  return (
    <WorkspacePageView
      open={open}
      onClose={() => onOpenChange(false)}
      subviewId="preferences"
      subtab={effectiveSection}
      data-testid="unified-preferences-drawer"
      dataRole={role}
      breadcrumbLabel="偏好设置中心"
      title="偏好设置中心"
      description="统一管理纸面外观、界面语言、通知免打扰、账号安全与 AI 配额，修改即刻生效。"
      headerActions={
        <Badge variant="outline" className="text-xs">
          {user.displayName}
        </Badge>
      }
    >
      <Paper
        stock="paper"
        seed={`unified-prefs-drawer-${role}`}
        className="flex min-h-[60vh] flex-1 flex-col overflow-hidden p-0 md:flex-row"
      >
          {/* Left Navigation Rail (Horizontal on mobile, vertical on md+) */}
          <nav
            ref={navScrollCue.ref}
            aria-label="偏好设置分栏导航"
            data-testid="preferences-section-nav"
            {...navScrollCue.scrollCueProps}
            className={cn(
              navScrollCue.scrollCueProps.className,
              "flex shrink-0 gap-1 overflow-x-auto border-b border-line-soft bg-paper-shade/40 p-3 md:w-52 md:flex-col md:border-r md:border-b-0",
            )}
          >
            {visibleSections.map((sec) => {
              const isActive = effectiveSection === sec.id;
              return (
                <button
                  key={sec.id}
                  type="button"
                  data-testid={`preferences-tab-${sec.id}`}
                  aria-current={isActive ? "page" : undefined}
                  onClick={() => setActiveSection(sec.id)}
                  className={`flex shrink-0 items-center gap-2.5 rounded-md border px-3 py-2 text-left text-sm transition-[background-color,border-color,color,transform] active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                    isActive
                      ? "border-line bg-paper font-hand font-bold text-ink shadow-xs"
                      : "border-transparent text-ink-muted hover:bg-paper/60 hover:text-ink"
                  }`}
                >
                  {renderSectionIcon(sec.id)}
                  <span className="whitespace-nowrap">{sec.label}</span>
                </button>
              );
            })}
          </nav>

          {/* Right Content Pane */}
          <ScrollArea className="min-h-0 flex-1">
            <div className="space-y-5 p-5" data-testid={`preferences-panel-${effectiveSection}`}>
              <div className="space-y-1">
                <h3 className="flex items-center gap-2 font-hand text-lg font-bold text-ink">
                  {renderSectionIcon(currentSectionMeta.id)}
                  <span>{currentSectionMeta.label}</span>
                </h3>
                <p className="text-xs text-ink-muted">{currentSectionMeta.description}</p>
              </div>

              <Separator />

              {effectiveSection === "appearance" ? (
                <div className="space-y-5">
                  {/* Theme Mode */}
                  <Paper stock="slip" seed="prefs-theme-card" className="space-y-3 p-4">
                    <div>
                      <p className="text-sm font-bold text-ink">纸面明暗主题</p>
                      <p className="text-xs text-ink-muted">
                        支持日间暖纸与夜间暖炭双主题，全站实时同步
                      </p>
                    </div>
                    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                      <button
                        type="button"
                        data-testid="preferences-theme-light"
                        aria-pressed={theme !== "dark"}
                        onClick={() => setTheme("light")}
                        className={`flex items-center justify-between rounded-md border px-3.5 py-2.5 text-left transition-[background-color,border-color,color,transform] active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-pencil-mark focus-visible:ring-offset-1 ${
                          theme !== "dark"
                            ? "border-ink-you bg-paper font-bold text-ink"
                            : "border-line-soft bg-paper/60 text-ink-muted hover:text-ink"
                        }`}
                      >
                        <div className="flex items-center gap-2">
                          <Sun className="size-4 text-marker" aria-hidden="true" />
                          <div>
                            <div className="text-sm">日间暖纸</div>
                            <div className="text-xs font-normal text-ink-muted">
                              自然纸面底色，适合日间阅读与批改
                            </div>
                          </div>
                        </div>
                        {theme !== "dark" ? <Check className="size-4 text-green" /> : null}
                      </button>
                      <button
                        type="button"
                        data-testid="preferences-theme-dark"
                        aria-pressed={theme === "dark"}
                        onClick={() => setTheme("dark")}
                        className={`flex items-center justify-between rounded-md border px-3.5 py-2.5 text-left transition-[background-color,border-color,color,transform] active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-pencil-mark focus-visible:ring-offset-1 ${
                          theme === "dark"
                            ? "border-ink-you bg-paper font-bold text-ink"
                            : "border-line-soft bg-paper/60 text-ink-muted hover:text-ink"
                        }`}
                      >
                        <div className="flex items-center gap-2">
                          <Moon className="size-4 text-ink-you" aria-hidden="true" />
                          <div>
                            <div className="text-sm">夜间暖炭</div>
                            <div className="text-xs font-normal text-ink-muted">
                              低眩光暖炭色阶，缓解夜间备课疲劳
                            </div>
                          </div>
                        </div>
                        {theme === "dark" ? <Check className="size-4 text-green" /> : null}
                      </button>
                    </div>
                  </Paper>

                  {/* Visual Density */}
                  <Paper stock="slip" seed="prefs-density-card" className="space-y-3 p-4">
                    <div>
                      <p className="flex items-center gap-1.5 text-sm font-bold text-ink">
                        <SlidersHorizontal className="size-4 text-ink-muted" aria-hidden="true" />
                        <span>排版密度</span>
                      </p>
                      <p className="text-xs text-ink-muted">
                        根据屏幕尺寸与信息阅读习惯切换页面留白与行高节奏
                      </p>
                    </div>
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                      {DENSITY_OPTIONS.map((opt) => {
                        const selected = density === opt.value;
                        return (
                          <button
                            key={opt.value}
                            type="button"
                            data-testid={`app-shell-density-${opt.value}`}
                            aria-pressed={selected}
                            onClick={() => setDensity(opt.value)}
                            className={`flex flex-col justify-between gap-1.5 rounded-md border p-3 text-left transition-[background-color,border-color,color,transform] active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-pencil-mark focus-visible:ring-offset-1 ${
                              selected
                                ? "border-ink-you bg-paper text-ink"
                                : "border-line-soft bg-paper/60 text-ink-muted hover:text-ink"
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-sm font-bold text-ink">{opt.label}</span>
                              {selected ? <Check className="size-4 text-green" /> : null}
                            </div>
                            <span className="text-xs text-ink-muted">{opt.hint}</span>
                          </button>
                        );
                      })}
                    </div>
                  </Paper>

                  {/* Language Switcher */}
                  <Paper stock="slip" seed="prefs-locale-card" className="space-y-3 p-4">
                    <div>
                      <p className="flex items-center gap-1.5 text-sm font-bold text-ink">
                        <Globe className="size-4 text-ink-muted" aria-hidden="true" />
                        <span>界面语言 / Language</span>
                      </p>
                      <p className="text-xs text-ink-muted">
                        {locale === "en"
                          ? "Switch between Simplified Chinese and full English bilingual interface"
                          : "默认使用简体中文，支持切换完整双语 English 界面"}
                      </p>
                    </div>
                    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                      <button
                        type="button"
                        data-testid="app-shell-locale-zh"
                        aria-pressed={locale === "zh-CN"}
                        onClick={() => setLocale("zh-CN")}
                        className={`flex items-center justify-between rounded-md border px-3.5 py-2.5 text-left transition-[background-color,border-color,color,transform] active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-pencil-mark focus-visible:ring-offset-1 ${
                          locale === "zh-CN"
                            ? "border-ink-you bg-paper font-bold text-ink"
                            : "border-line-soft bg-paper/60 text-ink-muted hover:text-ink"
                        }`}
                      >
                        <span className="text-sm">简体中文（默认）</span>
                        {locale === "zh-CN" ? <Check className="size-4 text-green" /> : null}
                      </button>
                      <button
                        type="button"
                        data-testid="app-shell-locale-en"
                        aria-pressed={locale === "en"}
                        onClick={() => setLocale("en")}
                        className={`flex items-center justify-between rounded-md border px-3.5 py-2.5 text-left transition-[background-color,border-color,color,transform] active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-pencil-mark focus-visible:ring-offset-1 ${
                          locale === "en"
                            ? "border-ink-you bg-paper font-bold text-ink"
                            : "border-line-soft bg-paper/60 text-ink-muted hover:text-ink"
                        }`}
                      >
                        <span className="text-sm">English</span>
                        {locale === "en" ? <Check className="size-4 text-green" /> : null}
                      </button>
                    </div>
                  </Paper>

                  {/* Local STT Engine & Model Cache */}
                  <Paper
                    stock="slip"
                    seed="prefs-stt-card"
                    data-testid="preferences-stt-card"
                    className="space-y-3 p-4"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <p className="flex items-center gap-1.5 text-sm font-bold text-ink">
                          <Mic className="size-4 text-ink-muted" aria-hidden="true" />
                          <span>
                            {locale === "en"
                              ? "Voice Dictation Engine (TinyASR)"
                              : "语音转文字引擎与本地缓存"}
                          </span>
                        </p>
                        <p className="text-xs text-ink-muted">
                          {locale === "en"
                            ? "Choose between on-device TinyASR WebAssembly and browser native SpeechRecognition."
                            : "优先使用浏览器端本地 TinyASR（WASM 离线转写），并支持随时切换浏览器原生语音识别。"}
                        </p>
                      </div>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        data-testid="preferences-stt-refresh-cache-btn"
                        className="h-8 gap-1 px-2.5 text-xs"
                        onClick={() => {
                          void import("@/lib/tinyasr/cache")
                            .then((m) => m.getTinyAsrCacheStatus())
                            .then((status) => setSttCacheStatus(status))
                            .catch(() => {});
                        }}
                      >
                        <Cpu className="size-3.5 text-ink-you" aria-hidden="true" />
                        <span>{locale === "en" ? "Check Cache" : "查看模型缓存"}</span>
                      </Button>
                    </div>

                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                      {STT_ENGINE_OPTIONS.map((opt) => {
                        const selected = sttEngine === opt.value;
                        return (
                          <button
                            key={opt.value}
                            type="button"
                            data-testid={`preferences-stt-engine-${opt.value}`}
                            aria-pressed={selected}
                            onClick={() => {
                              setSttEngine(opt.value);
                              writeSttEnginePreference(opt.value);
                            }}
                            className={`flex flex-col justify-between gap-1.5 rounded-md border p-3 text-left transition-[background-color,border-color,color,transform] active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-pencil-mark focus-visible:ring-offset-1 ${
                              selected
                                ? "border-ink-you bg-paper text-ink"
                                : "border-line-soft bg-paper/60 text-ink-muted hover:text-ink"
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-xs font-bold text-ink">
                                {locale === "en" ? opt.labelEn : opt.label}
                              </span>
                              {selected ? <Check className="size-4 shrink-0 text-green" /> : null}
                            </div>
                            <span className="text-xs text-ink-muted">
                              {locale === "en" ? opt.hintEn : opt.hint}
                            </span>
                          </button>
                        );
                      })}
                    </div>

                    {sttCacheStatus ? (
                      <div
                        data-testid="preferences-stt-cache-status"
                        className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-line-soft bg-paper/70 px-3 py-2 text-xs text-ink-muted"
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          <span>
                            {locale === "en" ? "Storage:" : "缓存方式："}
                            <strong className="text-ink">{sttCacheStatus.backend}</strong>
                          </span>
                          <span>·</span>
                          <span className="tabular-nums">
                            {sttCacheStatus.entries.length > 0
                              ? locale === "en"
                                ? `${sttCacheStatus.entries.length} files (${(sttCacheStatus.totalBytes / (1024 * 1024)).toFixed(1)} MB)`
                                : `已缓存 ${sttCacheStatus.entries.length} 个文件（${(sttCacheStatus.totalBytes / (1024 * 1024)).toFixed(1)} MB）`
                              : locale === "en"
                                ? "No local voice models cached yet"
                                : "暂未缓存本地语音模型（首次点击语音输入时按需下载）"}
                          </span>
                        </div>
                        {sttCacheStatus.entries.length > 0 ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            disabled={clearingSttCache}
                            data-testid="preferences-stt-clear-cache-btn"
                            className="h-7 gap-1 px-2 text-xs text-red hover:text-red"
                            onClick={() => {
                              setClearingSttCache(true);
                              void import("@/lib/tinyasr/cache")
                                .then(async (m) => {
                                  await m.clearTinyAsrCache();
                                  const next = await m.getTinyAsrCacheStatus();
                                  setSttCacheStatus(next);
                                })
                                .catch(() => {})
                                .finally(() => setClearingSttCache(false));
                            }}
                          >
                            <Trash2 className="size-3.5" aria-hidden="true" />
                            <span>
                              {clearingSttCache
                                ? locale === "en"
                                  ? "Clearing..."
                                  : "清除中..."
                                : locale === "en"
                                  ? "Clear Cache"
                                  : "清除缓存"}
                            </span>
                          </Button>
                        ) : null}
                      </div>
                    ) : null}
                  </Paper>

                  {/* TTS Voice Engine & Offline Model Cache */}
                  <Paper
                    stock="slip"
                    seed="prefs-tts-card"
                    data-testid="preferences-tts-card"
                    className="space-y-3 p-4"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <p className="flex flex-wrap items-center gap-1.5 text-sm font-bold text-ink">
                          <Volume2 className="size-4 text-ink-muted" aria-hidden="true" />
                          <span>
                            {locale === "en"
                              ? "Voice Readout Engine (Piper TTS)"
                              : "语音朗读引擎与本地小雅音色（TTS）"}
                          </span>
                          <Badge
                            variant="secondary"
                            data-testid="preferences-tts-engine-status"
                            className="text-xs font-normal"
                          >
                            {ttsPreviewState.status === "loading"
                              ? locale === "en"
                                ? "Loading Piper..."
                                : "加载小雅音色中..."
                              : ttsPreviewState.status === "speaking"
                                ? ttsPreviewState.engine === "piper"
                                  ? locale === "en"
                                    ? "Playing · Piper Xiaoya"
                                    : "试听中 · Piper 小雅"
                                  : locale === "en"
                                    ? "Playing · Browser TTS"
                                    : "试听中 · 浏览器朗读"
                                : ttsEngine === "piper"
                                  ? locale === "en"
                                    ? "Auto: Piper Xiaoya"
                                    : "当前：自动优先 Piper 小雅"
                                  : locale === "en"
                                    ? "Browser Native TTS"
                                    : "当前：浏览器原生朗读"}
                          </Badge>
                        </p>
                        <p className="text-xs text-ink-muted">
                          {locale === "en"
                            ? "Defaults to on-device Piper Xiaoya Chinese voice (offline-ready); automatically falls back to browser speech when needed."
                            : "默认优先使用浏览器本地 Piper 小雅（xiaoya）中文音色，离线可用；下载受限或英文内容将自动回退浏览器原生朗读。"}
                        </p>
                      </div>
                      <Button
                        type="button"
                        size="sm"
                        variant={isTtsPreviewBusy ? "secondary" : "outline"}
                        disabled={!ttsSupported}
                        data-testid="preferences-tts-preview-btn"
                        aria-label={
                          isTtsPreviewBusy
                            ? locale === "en"
                              ? "Stop voice preview"
                              : "停止语音试听"
                            : locale === "en"
                              ? "Preview voice readout"
                              : "一键试听当前语音朗读"
                        }
                        onClick={handleToggleTtsPreview}
                        className="h-8 gap-1.5 px-2.5 text-xs"
                      >
                        {ttsPreviewState.status === "loading" ? (
                          <Loader2 className="size-3.5 animate-spin text-ink-you" aria-hidden="true" />
                        ) : ttsPreviewState.status === "speaking" ? (
                          <Square className="size-3 text-red" aria-hidden="true" />
                        ) : (
                          <Play className="size-3.5 text-ink-you" aria-hidden="true" />
                        )}
                        <span>
                          {ttsPreviewState.status === "loading"
                            ? locale === "en"
                              ? "Loading..."
                              : "准备试听..."
                            : ttsPreviewState.status === "speaking"
                              ? locale === "en"
                                ? "Stop Preview"
                                : "停止试听"
                              : locale === "en"
                                ? "Preview Voice"
                                : "一键试听"}
                        </span>
                      </Button>
                    </div>
                    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                      <button
                        type="button"
                        data-testid="preferences-tts-piper"
                        aria-pressed={ttsEngine === "piper"}
                        onClick={() => handleSelectTtsEngine("piper")}
                        className={`flex items-center justify-between rounded-md border px-3.5 py-2.5 text-left transition-[background-color,border-color,color,transform] active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-pencil-mark focus-visible:ring-offset-1 ${
                          ttsEngine === "piper"
                            ? "border-ink-you bg-paper font-bold text-ink"
                            : "border-line-soft bg-paper/60 text-ink-muted hover:text-ink"
                        }`}
                      >
                        <div>
                          <div className="text-sm">
                            {locale === "en"
                              ? "Auto (Piper Xiaoya First)"
                              : "自动优先 Piper 本地小雅音色（默认）"}
                          </div>
                          <div className="text-xs font-normal text-ink-muted">
                            {locale === "en"
                              ? `Downloads ~${PIPER_XIAOYA_APPROX_SIZE_MB} MB once and caches locally`
                              : `首次朗读按需下载约 ${PIPER_XIAOYA_APPROX_SIZE_MB} MB 并持久化缓存`}
                          </div>
                        </div>
                        {ttsEngine === "piper" ? <Check className="size-4 shrink-0 text-green" /> : null}
                      </button>
                      <button
                        type="button"
                        data-testid="preferences-tts-browser"
                        aria-pressed={ttsEngine === "browser"}
                        onClick={() => handleSelectTtsEngine("browser")}
                        className={`flex items-center justify-between rounded-md border px-3.5 py-2.5 text-left transition-[background-color,border-color,color,transform] active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-pencil-mark focus-visible:ring-offset-1 ${
                          ttsEngine === "browser"
                            ? "border-ink-you bg-paper font-bold text-ink"
                            : "border-line-soft bg-paper/60 text-ink-muted hover:text-ink"
                        }`}
                      >
                        <div>
                          <div className="text-sm">
                            {locale === "en" ? "Browser Native Readout" : "浏览器原生朗读"}
                          </div>
                          <div className="text-xs font-normal text-ink-muted">
                            {locale === "en"
                              ? "Uses OS built-in speech engine with zero model download"
                              : "直接使用操作系统内置朗读引擎，无需下载本地模型"}
                          </div>
                        </div>
                        {ttsEngine === "browser" ? (
                          <Check className="size-4 shrink-0 text-green" />
                        ) : null}
                      </button>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-line-soft bg-paper/50 px-3 py-2">
                      <div className="text-xs text-ink-muted" data-testid="preferences-tts-cache-status">
                        {piperCacheStatus?.cached
                          ? locale === "en"
                            ? `Local cache: Piper Xiaoya cached (${(piperCacheStatus.sizeBytes / (1024 * 1024)).toFixed(1)} MB)`
                            : `本地缓存：已缓存小雅语音模型（${(piperCacheStatus.sizeBytes / (1024 * 1024)).toFixed(1)} MB）`
                          : locale === "en"
                            ? "Local cache: Not downloaded yet (fetches on first readout)"
                            : "本地缓存：尚未下载小雅语音模型（首次点击朗读或试听时自动下载）"}
                      </div>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={!piperCacheStatus?.cached || clearingPiperCache}
                        onClick={() => void handleClearPiperCache()}
                        data-testid="preferences-tts-clear-cache"
                        className="h-7 gap-1 text-xs"
                      >
                        <Trash2 className="size-3.5" aria-hidden="true" />
                        <span>
                          {clearingPiperCache
                            ? locale === "en"
                              ? "Clearing..."
                              : "清理中..."
                            : locale === "en"
                              ? "Clear Cached Voice"
                              : "清理已缓存语音模型"}
                        </span>
                      </Button>
                    </div>
                    <p className="text-xs leading-relaxed text-ink-muted">
                      {locale === "en" ? PIPER_XIAOYA_LICENSE_NOTICE_EN : PIPER_XIAOYA_LICENSE_NOTICE_ZH}
                    </p>
                  </Paper>
                </div>
              ) : null}

              {effectiveSection === "notifications" ? (
                <NotificationPreferencesPanel
                  active={open && effectiveSection === "notifications"}
                  onSaved={() => onOpenChange(false)}
                />
              ) : null}

              {effectiveSection === "security" ? (
                <AccountSecurityPanel
                  active={open && effectiveSection === "security"}
                  user={user}
                  onClose={() => onOpenChange(false)}
                  onLogout={onLogout}
                />
              ) : null}

              {effectiveSection === "ai" ? (
                <PersonalAISettingsPanel
                  active={open && effectiveSection === "ai"}
                  userId={user.id}
                  userRole={user.role}
                  onClose={() => onOpenChange(false)}
                  footerMode="embedded"
                />
              ) : null}

              {effectiveSection === "family-ai" && showFamilyAIPackSection ? (
                <FamilyAIPackPanel
                  active={open && effectiveSection === "family-ai"}
                  role={role}
                  studentId={familyPackStudentId}
                />
              ) : null}
            </div>
          </ScrollArea>
      </Paper>
    </WorkspacePageView>
  );
}
