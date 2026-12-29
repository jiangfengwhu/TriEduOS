import { useEffect, useMemo, useState } from "react";
import {
  BellRing,
  Bot,
  Check,
  Globe,
  Moon,
  Palette,
  ShieldCheck,
  ShoppingBag,
  SlidersHorizontal,
  Sun,
} from "lucide-react";
import type { AuthUser, WorkspaceRole } from "@shared/types";
import { useI18n, useTheme, type VisualDensity } from "@/core";
import { Badge } from "@/components/ui/badge";
import { Paper } from "@/components/ui/paper";
import { ScrollArea } from "@/components/ui/scroll-area";
import { useScrollCue } from "@/components/ui/scroll-cue-container";
import { Separator } from "@/components/ui/separator";
import { cn } from "@/lib/utils";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { FamilyAIPackPanel } from "@/features/agent/FamilyAIPackDialog";
import { AccountSecurityPanel } from "./AccountSecurityDialog";
import { NotificationPreferencesPanel } from "./NotificationPreferencesDialog";
import {
  canRoleConfigurePersonalByok,
  PersonalAISettingsPanel,
} from "./PersonalAISettingsDialog";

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
        description: "查看所属学校套餐与今日教学 AI 配额；教学人设与自定义 / 模板已收编至右侧全局助手内管理。",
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
  const navScrollCue = useScrollCue<HTMLElement>("horizontal", { enabled: open });

  useEffect(() => {
    if (!open) return;
    setActiveSection(
      initialSection === "family-ai" && !showFamilyAIPackSection
        ? "appearance"
        : initialSection,
    );
  }, [open, initialSection, sectionRequestId, showFamilyAIPackSection]);

  const effectiveSection: PreferenceCenterSection =
    activeSection === "family-ai" && !showFamilyAIPackSection ? "appearance" : activeSection;

  const currentSectionMeta =
    visibleSections.find((sec) => sec.id === effectiveSection) ?? visibleSections[0];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        stock="paper"
        seed={`unified-prefs-drawer-${role}`}
        data-testid="unified-preferences-drawer"
        data-layout-mode="workspace"
        className="flex h-[86vh] max-h-[86vh] w-full max-w-[min(94vw,1020px)] flex-col gap-0 overflow-hidden p-0 sm:max-w-[min(94vw,1020px)] max-sm:h-[94dvh] max-sm:max-h-[94dvh]"
      >
        <DialogHeader className="border-b border-line-soft bg-paper px-5 py-4">
          <div className="flex flex-wrap items-center gap-2">
            <DialogTitle className="font-hand text-xl font-bold text-ink">
              偏好设置中心
            </DialogTitle>
            <Badge variant="outline" className="text-xs">
              {user.displayName}
            </Badge>
          </div>
          <DialogDescription className="text-xs text-ink-muted">
            统一管理纸面外观、界面语言、通知免打扰、账号安全与 AI 配额，修改即刻生效。
          </DialogDescription>
        </DialogHeader>

        <div className="flex min-h-0 flex-1 flex-col md:flex-row">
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
                        默认使用简体中文，支持切换 English（Beta 实验版）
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
                        <span className="text-sm">English（Beta 实验版）</span>
                        {locale === "en" ? <Check className="size-4 text-green" /> : null}
                      </button>
                    </div>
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
        </div>
      </DialogContent>
    </Dialog>
  );
}
