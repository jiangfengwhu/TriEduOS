import { useEffect, useState } from "react";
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
import { Button } from "@/components/ui/button";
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
import { AccountSecurityPanel } from "./AccountSecurityDialog";
import { NotificationPreferencesPanel } from "./NotificationPreferencesDialog";

export type PreferenceCenterSection = "appearance" | "notifications" | "security";

export interface UnifiedPreferencesDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialSection?: PreferenceCenterSection;
  sectionRequestId?: number;
  role: WorkspaceRole;
  user: AuthUser;
  onOpenAISettings: () => void;
  canUseParentFamilyPack?: boolean;
  onOpenParentFamilyPack?: () => void;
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
    description: "日夜纸面主题、3 档排版密度、界面语言与个人 AI 联动",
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
];

function renderSectionIcon(id: PreferenceCenterSection) {
  switch (id) {
    case "appearance":
      return <Palette className="size-4 shrink-0" aria-hidden="true" />;
    case "notifications":
      return <BellRing className="size-4 shrink-0" aria-hidden="true" />;
    case "security":
      return <ShieldCheck className="size-4 shrink-0" aria-hidden="true" />;
  }
}

export function UnifiedPreferencesDrawer({
  open,
  onOpenChange,
  initialSection = "appearance",
  sectionRequestId = 0,
  role,
  user,
  onOpenAISettings,
  canUseParentFamilyPack = false,
  onOpenParentFamilyPack,
  onLogout,
}: UnifiedPreferencesDrawerProps) {
  const { theme, setTheme, density, setDensity } = useTheme();
  const { locale, setLocale } = useI18n();
  const [activeSection, setActiveSection] = useState<PreferenceCenterSection>(initialSection);
  const navScrollCue = useScrollCue<HTMLElement>("horizontal", { enabled: open });

  useEffect(() => {
    if (!open) return;
    setActiveSection(initialSection);
  }, [open, initialSection, sectionRequestId]);

  const currentSectionMeta =
    PREFERENCE_SECTIONS.find((sec) => sec.id === activeSection) ?? PREFERENCE_SECTIONS[0];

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
            统一管理纸面外观、界面语言、通知免打扰与账号登录设备安全，修改即刻生效。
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
            {PREFERENCE_SECTIONS.map((sec) => {
              const isActive = activeSection === sec.id;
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

            <Separator className="my-2 hidden md:block" />

            <div className="hidden flex-col gap-1.5 md:flex">
              <p className="px-2 text-xs font-medium text-ink-muted">关联配置</p>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="justify-start gap-2 text-xs text-ink"
                data-testid="preferences-open-ai-settings"
                onClick={() => {
                  onOpenChange(false);
                  onOpenAISettings();
                }}
              >
                <Bot className="size-4 text-ink-you" aria-hidden="true" />
                <span className="truncate">
                  {user.role === "student" || user.role === "parent"
                    ? "AI 额度与扩容申请"
                    : "个人 AI 配置与配额"}
                </span>
              </Button>
              {canUseParentFamilyPack && onOpenParentFamilyPack ? (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="justify-start gap-2 text-xs text-ink"
                  data-testid="preferences-open-family-pack"
                  onClick={() => {
                    onOpenChange(false);
                    onOpenParentFamilyPack();
                  }}
                >
                  <ShoppingBag className="size-4 text-ink-you" aria-hidden="true" />
                  <span className="truncate">家庭 AI 额度与加量包</span>
                </Button>
              ) : null}
            </div>
          </nav>

          {/* Right Content Pane */}
          <ScrollArea className="min-h-0 flex-1">
            <div className="space-y-5 p-5" data-testid={`preferences-panel-${activeSection}`}>
              <div className="space-y-1">
                <h3 className="flex items-center gap-2 font-hand text-lg font-bold text-ink">
                  {renderSectionIcon(currentSectionMeta.id)}
                  <span>{currentSectionMeta.label}</span>
                </h3>
                <p className="text-xs text-ink-muted">{currentSectionMeta.description}</p>
              </div>

              <Separator />

              {activeSection === "appearance" ? (
                <div className="space-y-5">
                  {/* Theme Mode */}
                  <Paper stock="slip" seed="prefs-theme-card" className="space-y-3 p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <p className="text-sm font-bold text-ink">纸面明暗主题</p>
                        <p className="text-xs text-ink-muted">
                          支持日间暖纸与夜间暖炭双主题，全站实时同步
                        </p>
                      </div>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        data-testid="app-shell-theme-toggle"
                        onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
                      >
                        {theme === "dark" ? (
                          <Sun className="size-4" aria-hidden="true" />
                        ) : (
                          <Moon className="size-4" aria-hidden="true" />
                        )}
                        <span>切换为{theme === "dark" ? "日间暖纸" : "夜间暖炭"}模式</span>
                      </Button>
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

                  {/* Mobile quick link to Personal AI */}
                  <div className="flex flex-wrap items-center gap-2 md:hidden">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        onOpenChange(false);
                        onOpenAISettings();
                      }}
                    >
                      <Bot className="size-4" aria-hidden="true" />
                      <span>
                        {user.role === "student" || user.role === "parent"
                          ? "AI 额度与扩容申请"
                          : "个人 AI 配置与配额"}
                      </span>
                    </Button>
                    {canUseParentFamilyPack && onOpenParentFamilyPack ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          onOpenChange(false);
                          onOpenParentFamilyPack();
                        }}
                      >
                        <ShoppingBag className="size-4" aria-hidden="true" />
                        <span>家庭 AI 额度与加量包</span>
                      </Button>
                    ) : null}
                  </div>
                </div>
              ) : null}

              {activeSection === "notifications" ? (
                <NotificationPreferencesPanel
                  active={open && activeSection === "notifications"}
                  onSaved={() => onOpenChange(false)}
                />
              ) : null}

              {activeSection === "security" ? (
                <AccountSecurityPanel
                  active={open && activeSection === "security"}
                  user={user}
                  onClose={() => onOpenChange(false)}
                  onLogout={onLogout}
                />
              ) : null}
            </div>
          </ScrollArea>
        </div>
      </DialogContent>
    </Dialog>
  );
}
