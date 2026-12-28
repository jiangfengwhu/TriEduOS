import { type SyntheticEvent, useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  BookOpen,
  Check,
  CheckCircle2,
  ClipboardCheck,
  Copy,
  Eye,
  HelpCircle,
  Keyboard,
  MessageSquarePlus,
  Search,
  Send,
  Sparkles,
  Wifi,
  WifiOff,
} from "lucide-react";
import type { AuthUser, WorkspaceRole } from "@shared/types";
import {
  buildSafeDiagnosticSnapshot,
  formatDiagnosticSummaryText,
  submitUserFeedbackApi,
  type UserFeedbackCategory,
} from "@/api";
import { useI18n } from "@/core";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Paper } from "@/components/ui/paper";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Separator } from "@/components/ui/separator";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { toast } from "@/components/ui/sonner";
import { Stamp } from "@/components/ui/stamp";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import {
  KEYBOARD_SHORTCUTS,
  loadTeacherOnboardingProgress,
  saveTeacherOnboardingProgress,
  searchHelpArticles,
  TEACHER_ONBOARDING_STEPS,
} from "./help-content";

export type HelpFeedbackTab = "guide" | "shortcuts" | "feedback";

export interface HelpFeedbackDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialTab?: HelpFeedbackTab;
  tabRequestId?: number;
  role: WorkspaceRole;
  user: AuthUser;
  activeTab: string;
  onSelectTab: (tabId: string) => void;
  isSandbox: boolean;
  onUpgradeToAuth?: () => void;
  isOnline: boolean;
  offlineQueueCount: number;
}

const ROLE_VISUAL_META: Record<
  WorkspaceRole,
  {
    badgeLabel: string;
    subtitle: string;
    stampInk: "ink-you" | "green" | "marker";
    accentClass: string;
    accentBorder: string;
  }
> = {
  teacher: {
    badgeLabel: "教师端指南",
    subtitle: "开班初始化清单、课堂批改与弱网同步支持",
    stampInk: "ink-you",
    accentClass: "text-ink-you",
    accentBorder: "border-ink-you/30 bg-ink-you/5",
  },
  student: {
    badgeLabel: "学生端指南",
    subtitle: "清爽无干扰的作业提交、错题复习与专注学习帮助",
    stampInk: "green",
    accentClass: "text-green",
    accentBorder: "border-green/30 bg-green/5",
  },
  parent: {
    badgeLabel: "家长端指南",
    subtitle: "温暖省心的伴学手账、成长周报与家校沟通指南",
    stampInk: "marker",
    accentClass: "text-marker",
    accentBorder: "border-marker/30 bg-marker/5",
  },
};

const FEEDBACK_CATEGORIES: Array<{
  value: UserFeedbackCategory;
  label: string;
  hint: string;
}> = [
  { value: "bug", label: "功能异常", hint: "页面报错、按钮无响应或数据展示异常" },
  { value: "suggestion", label: "体验建议", hint: "希望优化流程、补充功能或改进文案" },
  { value: "network_sync", label: "网络同步问题", hint: "校园弱网、断网暂存或队列同步异常" },
];

export function HelpFeedbackDrawer({
  open,
  onOpenChange,
  initialTab = "guide",
  tabRequestId = 0,
  role,
  user,
  activeTab,
  onSelectTab,
  isSandbox,
  onUpgradeToAuth,
  isOnline,
  offlineQueueCount,
}: HelpFeedbackDrawerProps) {
  const { locale } = useI18n();
  const [tab, setTab] = useState<HelpFeedbackTab>(initialTab);
  const [searchQuery, setSearchQuery] = useState("");
  const [onboardingProgress, setOnboardingProgress] = useState<Record<string, boolean>>(() =>
    role === "teacher" ? loadTeacherOnboardingProgress(user.id, user.schoolId) : {},
  );
  const [showOnboarding, setShowOnboarding] = useState(true);

  // Feedback form state
  const [category, setCategory] = useState<UserFeedbackCategory>("bug");
  const [description, setDescription] = useState("");
  const [includeDiagnostics, setIncludeDiagnostics] = useState(true);
  const [showDiagPreview, setShowDiagPreview] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [copiedDiag, setCopiedDiag] = useState(false);
  const [receiptCode, setReceiptCode] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setTab(initialTab);
  }, [open, initialTab, tabRequestId]);

  useEffect(() => {
    if (role === "teacher") {
      setOnboardingProgress(loadTeacherOnboardingProgress(user.id, user.schoolId));
    }
  }, [role, user.id, user.schoolId]);

  const visual = ROLE_VISUAL_META[role];

  const searchResults = useMemo(
    () => searchHelpArticles(role, activeTab, searchQuery),
    [role, activeTab, searchQuery],
  );

  const diagnosticSnapshot = useMemo(
    () =>
      buildSafeDiagnosticSnapshot({
        role,
        activeTab: open ? activeTab : activeTab,
        isOnline,
        offlineQueueCount,
        locale,
      }),
    [role, activeTab, isOnline, offlineQueueCount, locale, open],
  );

  const completedOnboardingCount = useMemo(
    () => TEACHER_ONBOARDING_STEPS.filter((step) => Boolean(onboardingProgress[step.id])).length,
    [onboardingProgress],
  );

  const handleToggleOnboardingStep = useCallback(
    (stepId: string, checked: boolean) => {
      setOnboardingProgress((prev) => {
        const next = { ...prev, [stepId]: checked };
        saveTeacherOnboardingProgress(user.id, user.schoolId, next);
        return next;
      });
    },
    [user.id, user.schoolId],
  );

  const handleCopyDiagnostics = useCallback(async () => {
    const text = formatDiagnosticSummaryText(diagnosticSnapshot);
    try {
      await navigator.clipboard.writeText(text);
      setCopiedDiag(true);
      toast.success("已复制脱敏诊断摘要到剪贴板");
      window.setTimeout(() => setCopiedDiag(false), 2000);
    } catch {
      toast.error("复制失败，请手动展开诊断摘要复制");
    }
  }, [diagnosticSnapshot]);

  const handleSubmitFeedback = async (e: SyntheticEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (isSandbox) {
      toast.info("只读沙盒模式暂不支持提交正式反馈，请登录正式账号或复制诊断摘要联系管理员。");
      return;
    }
    const trimmed = description.trim();
    if (!trimmed) {
      setSubmitError("请简要描述您遇到的问题或改进建议");
      return;
    }
    setSubmitting(true);
    setSubmitError(null);
    try {
      const res = await submitUserFeedbackApi({
        category,
        description: trimmed,
        diagnostics: includeDiagnostics
          ? (diagnosticSnapshot as unknown as Record<string, unknown>)
          : undefined,
      });
      setReceiptCode(res.receiptCode);
      setDescription("");
      toast.success(`反馈已提交，回执编号：${res.receiptCode}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "提交反馈失败，请稍后重试";
      setSubmitError(msg);
      toast.error(msg);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        stock="paper"
        seed={`help-feedback-drawer-${role}`}
        data-testid="help-feedback-drawer"
        data-role={role}
        className="flex h-full w-full flex-col gap-0 p-0 sm:max-w-2xl"
      >
        <SheetHeader className="border-b border-line-soft bg-paper px-5 py-4">
          <div className="flex flex-wrap items-center justify-between gap-2 pr-8">
            <div className="flex items-center gap-2">
              <HelpCircle className={`size-5 ${visual.accentClass}`} aria-hidden="true" />
              <SheetTitle className="font-hand text-xl font-bold text-ink">
                帮助中心与问题反馈
              </SheetTitle>
            </div>
            <Stamp
              text={visual.badgeLabel}
              shape="rect"
              ink={visual.stampInk}
              w={88}
              h={26}
              tilt={-2}
              seed={`help-drawer-stamp-${role}`}
            />
          </div>
          <SheetDescription className="text-xs text-ink-muted">
            {visual.subtitle}
          </SheetDescription>
        </SheetHeader>

        <Tabs
          value={tab}
          onValueChange={(v) => setTab(v as HelpFeedbackTab)}
          className="flex min-h-0 flex-1 flex-col"
        >
          <div className="border-b border-line-soft bg-paper px-5 py-2.5">
            <TabsList className="grid w-full grid-cols-3">
              <TabsTrigger value="guide" data-testid="help-drawer-tab-guide">
                <BookOpen className="mr-1.5 size-3.5" aria-hidden="true" />
                <span>帮助指南</span>
              </TabsTrigger>
              <TabsTrigger value="shortcuts" data-testid="help-drawer-tab-shortcuts">
                <Keyboard className="mr-1.5 size-3.5" aria-hidden="true" />
                <span>快捷键速查</span>
              </TabsTrigger>
              <TabsTrigger value="feedback" data-testid="help-drawer-tab-feedback">
                <MessageSquarePlus className="mr-1.5 size-3.5" aria-hidden="true" />
                <span>问题反馈</span>
              </TabsTrigger>
            </TabsList>
          </div>

          {/* 1. 帮助指南 */}
          <TabsContent
            value="guide"
            className="mt-0 flex min-h-0 flex-1 flex-col overflow-hidden"
          >
            <div className="border-b border-line-soft bg-paper px-5 py-3">
              <div className="relative">
                <Search
                  className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-muted"
                  aria-hidden="true"
                />
                <Input
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="搜索操作指南、常见问题（如：批改、交作业、弱网、401、建班）..."
                  className="pl-9"
                  data-testid="help-drawer-search-input"
                  aria-label="搜索帮助指南与常见问题"
                />
              </div>
            </div>

            <ScrollArea className="min-h-0 flex-1 px-5 py-4">
              <div className="space-y-4 pb-6">
                {/* 教师开班初始化与核心教学流程检查清单（随时可重新唤起） */}
                {role === "teacher" && !searchQuery.trim() ? (
                  <Paper
                    stock="ledger"
                    rules="ruled"
                    seed="teacher-onboarding-checklist-card"
                    data-testid="teacher-onboarding-checklist"
                    className={`space-y-3 border p-4 ${visual.accentBorder}`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <ClipboardCheck className="size-4 text-ink-you" aria-hidden="true" />
                        <h3 className="font-hand text-base font-bold text-ink">
                          教师开班初始化检查清单
                        </h3>
                        <Badge variant="outline" className="tabular-nums">
                          {completedOnboardingCount} / {TEACHER_ONBOARDING_STEPS.length}
                        </Badge>
                      </div>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => setShowOnboarding((prev) => !prev)}
                      >
                        {showOnboarding ? "收起清单" : "展开清单"}
                      </Button>
                    </div>
                    {showOnboarding ? (
                      <div className="space-y-2.5">
                        {TEACHER_ONBOARDING_STEPS.map((step) => {
                          const checked = Boolean(onboardingProgress[step.id]);
                          return (
                            <div
                              key={step.id}
                              className="flex items-start justify-between gap-3 rounded-md border border-line-soft bg-paper/80 p-2.5"
                            >
                              <label className="flex min-w-0 flex-1 cursor-pointer items-start gap-2.5">
                                <Checkbox
                                  checked={checked}
                                  onCheckedChange={(v) =>
                                    handleToggleOnboardingStep(step.id, Boolean(v))
                                  }
                                  className="mt-0.5"
                                />
                                <div className="min-w-0 flex-1">
                                  <p
                                    className={`text-sm font-medium ${
                                      checked ? "text-ink-muted line-through" : "text-ink"
                                    }`}
                                  >
                                    {step.title}
                                  </p>
                                  <p className="mt-0.5 text-xs leading-relaxed text-ink-muted">
                                    {step.description}
                                  </p>
                                </div>
                              </label>
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                className="shrink-0"
                                onClick={() => {
                                  onSelectTab(step.targetTab);
                                  onOpenChange(false);
                                }}
                              >
                                {step.actionLabel}
                              </Button>
                            </div>
                          );
                        })}
                      </div>
                    ) : null}
                  </Paper>
                ) : null}

                {/* 检索/推荐结果 */}
                {searchResults.length === 0 ? (
                  <Paper
                    stock="paper"
                    seed="help-empty-result"
                    className="space-y-3 p-6 text-center"
                  >
                    <p className="text-sm font-medium text-ink">
                      未找到与「{searchQuery}」匹配的指南条目
                    </p>
                    <p className="text-xs text-ink-muted">
                      您可以尝试换一个关键词，或直接切换至「问题反馈」页签联系技术支持。
                    </p>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => setTab("feedback")}
                    >
                      <MessageSquarePlus className="mr-1.5 size-3.5" aria-hidden="true" />
                      <span>提交问题反馈</span>
                    </Button>
                  </Paper>
                ) : (
                  <div className="space-y-3" data-testid="help-drawer-article-list">
                    {searchResults.map(({ article, isPinnedForTab }) => (
                      <Paper
                        key={article.id}
                        stock="paper"
                        seed={`help-art-${article.id}`}
                        data-testid={`help-article-${article.id}`}
                        className="space-y-2.5 border border-line-soft p-4"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-1.5">
                            {isPinnedForTab ? (
                              <Badge variant="default" className="text-xs">
                                <Sparkles className="mr-1 size-3" aria-hidden="true" />
                                当前活页推荐
                              </Badge>
                            ) : null}
                            <Badge variant="outline" className="text-xs">
                              {article.kind === "quickstart" ? "快速入门" : "高频 FAQ"}
                            </Badge>
                          </div>
                          {article.targetTab && article.targetTab !== activeTab ? (
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              onClick={() => {
                                onSelectTab(article.targetTab!);
                                onOpenChange(false);
                              }}
                            >
                              前往对应活页
                            </Button>
                          ) : null}
                        </div>
                        <h4 className="font-hand text-base font-bold text-ink">
                          {article.title}
                        </h4>
                        <p className="text-xs leading-relaxed text-ink-muted">
                          {article.summary}
                        </p>
                        <ol className="list-decimal space-y-1 pl-4 text-xs leading-relaxed text-ink">
                          {article.steps.map((step, idx) => (
                            <li key={idx}>{step}</li>
                          ))}
                        </ol>
                      </Paper>
                    ))}
                  </div>
                )}
              </div>
            </ScrollArea>
          </TabsContent>

          {/* 2. 快捷键速查 */}
          <TabsContent
            value="shortcuts"
            className="mt-0 flex min-h-0 flex-1 flex-col overflow-hidden"
          >
            <ScrollArea className="min-h-0 flex-1 px-5 py-4">
              <div className="space-y-3 pb-6" data-testid="help-drawer-shortcuts-list">
                <p className="text-xs text-ink-muted">
                  以下全局快捷键在三端桌面工作台通用（macOS 使用 ⌘ 键，Windows / Linux 使用 Ctrl 键）：
                </p>
                {KEYBOARD_SHORTCUTS.filter((sc) => sc.roles.includes(role)).map((sc) => (
                  <Paper
                    key={sc.id}
                    stock="paper"
                    seed={`shortcut-${sc.id}`}
                    className="flex flex-wrap items-center justify-between gap-3 border border-line-soft p-3.5"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-semibold text-ink">{sc.label}</p>
                      <p className="mt-0.5 text-xs text-ink-muted">{sc.description}</p>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      {sc.keys.map((k, idx) => (
                        <kbd
                          key={idx}
                          className="inline-flex min-w-7 items-center justify-center rounded border border-line bg-paper-shade px-2 py-1 font-mono text-xs font-bold text-ink shadow-xs"
                        >
                          {k}
                        </kbd>
                      ))}
                    </div>
                  </Paper>
                ))}
              </div>
            </ScrollArea>
          </TabsContent>

          {/* 3. 问题反馈 */}
          <TabsContent
            value="feedback"
            className="mt-0 flex min-h-0 flex-1 flex-col overflow-hidden"
          >
            <ScrollArea className="min-h-0 flex-1 px-5 py-4">
              <div className="space-y-4 pb-6">
                {isSandbox ? (
                  <Alert data-testid="help-feedback-sandbox-notice">
                    <Eye className="size-4" aria-hidden="true" />
                    <AlertTitle>当前为 30 秒只读沙盒模式</AlertTitle>
                    <AlertDescription className="mt-1 space-y-2 text-xs">
                      <p>
                        沙盒体验模式下可以自由浏览帮助指南、快捷键并一键复制脱敏诊断摘要，但不会向生产数据库提交正式工单。
                      </p>
                      {onUpgradeToAuth ? (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => {
                            onOpenChange(false);
                            onUpgradeToAuth();
                          }}
                        >
                          登录正式账号提交反馈
                        </Button>
                      ) : null}
                    </AlertDescription>
                  </Alert>
                ) : null}

                {receiptCode ? (
                  <Paper
                    stock="ledger"
                    seed="feedback-receipt-card"
                    data-testid="help-feedback-receipt"
                    className="space-y-3 border border-green/40 bg-green/5 p-4"
                  >
                    <div className="flex items-center gap-2 text-green">
                      <CheckCircle2 className="size-5" aria-hidden="true" />
                      <h4 className="font-hand text-base font-bold">感谢反馈，已生成受理回执</h4>
                    </div>
                    <p className="text-xs text-ink">
                      您的反馈已安全送达本校管理员运维台，后续将优先跟进处理。
                    </p>
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-line-soft bg-paper px-3 py-2">
                      <span className="text-xs text-ink-muted">回执编号：</span>
                      <code
                        className="font-mono text-sm font-bold text-ink"
                        data-testid="help-feedback-receipt-code"
                      >
                        {receiptCode}
                      </code>
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => setReceiptCode(null)}
                    >
                      继续提交新反馈
                    </Button>
                  </Paper>
                ) : null}

                <form onSubmit={handleSubmitFeedback} className="space-y-4">
                  <div className="space-y-2">
                    <Label className="text-sm font-semibold text-ink">问题类型</Label>
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                      {FEEDBACK_CATEGORIES.map((item) => {
                        const selected = category === item.value;
                        return (
                          <button
                            key={item.value}
                            type="button"
                            data-testid={`feedback-category-${item.value}`}
                            onClick={() => setCategory(item.value)}
                            className={`rounded-md border p-2.5 text-left transition-colors ${
                              selected
                                ? "border-ink bg-paper-shade font-medium text-ink"
                                : "border-line-soft bg-paper text-ink-muted hover:border-line hover:text-ink"
                            }`}
                          >
                            <div className="text-sm font-semibold">{item.label}</div>
                            <div className="mt-0.5 text-xs leading-snug text-ink-muted">
                              {item.hint}
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <Label htmlFor="help-feedback-desc" className="text-sm font-semibold text-ink">
                        问题描述或建议
                      </Label>
                      <span className="text-xs tabular-nums text-ink-muted">
                        {description.length} / 2000
                      </span>
                    </div>
                    <Textarea
                      id="help-feedback-desc"
                      data-testid="help-feedback-description"
                      value={description}
                      onChange={(e) => setDescription(e.target.value.slice(0, 2000))}
                      rows={5}
                      placeholder="请简述您正在进行的操作、看到的提示或希望改进的地方（请勿填写密码、手机号或学生隐私信息）..."
                      disabled={submitting || isSandbox}
                    />
                  </div>

                  {/* 诊断上下文开关与脱敏预览 */}
                  <Paper
                    stock="paper"
                    seed="feedback-diagnostics-box"
                    className="space-y-3 border border-line-soft p-3.5"
                  >
                    <label className="flex cursor-pointer items-start gap-2.5">
                      <Checkbox
                        checked={includeDiagnostics}
                        onCheckedChange={(v) => setIncludeDiagnostics(Boolean(v))}
                        data-testid="help-feedback-include-diagnostics"
                        className="mt-0.5"
                      />
                      <div className="min-w-0 flex-1">
                        <p className="text-sm font-medium text-ink">
                          附带安全脱敏的诊断上下文
                        </p>
                        <p className="mt-0.5 text-xs leading-relaxed text-ink-muted">
                          仅包含当前页面路由、角色、浏览器环境、最近 API 追踪号与离线队列条数；严禁且不会采集登录凭证、Cookie、个人 AI 密钥或学生隐私数据。
                        </p>
                      </div>
                    </label>

                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-ink-muted">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="inline-flex items-center gap-1">
                          {isOnline ? (
                            <Wifi className="size-3.5 text-green" aria-hidden="true" />
                          ) : (
                            <WifiOff className="size-3.5 text-red" aria-hidden="true" />
                          )}
                          {isOnline ? "在线" : "离线"}
                        </span>
                        <span>·</span>
                        <span>待同步队列：{offlineQueueCount} 条</span>
                        {diagnosticSnapshot.lastRequestId ? (
                          <>
                            <span>·</span>
                            <code className="font-mono text-ink">
                              req:{diagnosticSnapshot.lastRequestId}
                            </code>
                          </>
                        ) : null}
                      </div>
                      <div className="flex items-center gap-1.5">
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => setShowDiagPreview((prev) => !prev)}
                        >
                          {showDiagPreview ? "收起详情" : "预览内容"}
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          data-testid="help-feedback-copy-diagnostics"
                          onClick={() => void handleCopyDiagnostics()}
                        >
                          {copiedDiag ? (
                            <Check className="mr-1 size-3.5 text-green" aria-hidden="true" />
                          ) : (
                            <Copy className="mr-1 size-3.5" aria-hidden="true" />
                          )}
                          <span>{copiedDiag ? "已复制" : "一键复制诊断摘要"}</span>
                        </Button>
                      </div>
                    </div>

                    {showDiagPreview ? (
                      <>
                        <Separator />
                        <pre className="max-h-40 overflow-auto rounded bg-paper-shade p-2.5 font-mono text-xs text-ink">
                          {JSON.stringify(diagnosticSnapshot, null, 2)}
                        </pre>
                      </>
                    ) : null}
                  </Paper>

                  {submitError ? (
                    <div
                      role="alert"
                      className="flex items-center gap-2 rounded-md border border-red/40 bg-red/5 px-3 py-2 text-xs text-red"
                    >
                      <AlertCircle className="size-4 shrink-0" aria-hidden="true" />
                      <span>{submitError}</span>
                    </div>
                  ) : null}

                  <div className="flex items-center justify-end gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => onOpenChange(false)}
                    >
                      关闭
                    </Button>
                    <Button
                      type="submit"
                      disabled={submitting || isSandbox || !description.trim()}
                      data-testid="help-feedback-submit-btn"
                    >
                      <Send className="mr-1.5 size-3.5" aria-hidden="true" />
                      <span>{submitting ? "正在提交..." : "提交反馈"}</span>
                    </Button>
                  </div>
                </form>
              </div>
            </ScrollArea>
          </TabsContent>
        </Tabs>
      </SheetContent>
    </Sheet>
  );
}
