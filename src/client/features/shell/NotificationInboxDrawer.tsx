import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Bell,
  BellOff,
  BookOpen,
  CalendarClock,
  CheckCheck,
  ClipboardCheck,
  Loader2,
  Mail,
  Megaphone,
  MessageSquare,
  Moon,
  RefreshCw,
  Settings,
  Sparkles,
} from "lucide-react";
import type {
  NotificationCategory,
  NotificationItem,
  WorkspaceRole,
} from "@shared/types";
import {
  fetchNotificationsApi,
  getLocalizedErrorInfo,
  markAllNotificationsReadApi,
  markNotificationReadApi,
} from "@/api";
import { useI18n, useIsSandbox } from "@/core";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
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
import { Reveal } from "@/components/ui/reveal";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/sonner";

export const NOTIFICATION_PAGE_SIZE = 20;

export type NotificationCategoryFilter = "all" | NotificationCategory;

export const NOTIFICATION_CATEGORY_OPTIONS: ReadonlyArray<{
  value: NotificationCategoryFilter;
  label: string;
}> = [
  { value: "all", label: "全部" },
  { value: "grade", label: "成绩" },
  { value: "assignment", label: "作业" },
  { value: "announcement", label: "公告" },
  { value: "attendance", label: "考勤" },
  { value: "message", label: "家校消息" },
  { value: "agent", label: "AI 助手" },
];

export const NOTIFICATION_CATEGORY_LABELS: Record<NotificationCategory, string> = {
  grade: "成绩",
  assignment: "作业",
  announcement: "公告",
  attendance: "考勤",
  message: "家校消息",
  agent: "AI 助手",
  conference: "家长会",
};

export interface ResolvedAppNotificationTarget {
  tab: string;
  targetEntityId: string | null;
  childStudentId: string | null;
  category: NotificationCategory;
}

/**
 * 格式化顶栏未读角标文本：0 或负数返回空串，超过 99 返回 "99+"。
 */
export function formatUnreadBadgeCount(count: number): string {
  if (!Number.isFinite(count) || count <= 0) return "";
  if (count > 99) return "99+";
  return String(Math.floor(count));
}

/**
 * 剥离通知摘要中的原始 Markdown 语法（标题、加粗/斜体、表格分隔符、列表符号、代码块等），
 * 仅保留整洁自然的纯文本摘要，避免原始符号直接暴露在通知卡片中。
 */
export function stripNotificationMarkdown(raw?: string | null): string {
  if (!raw) return "";
  const lines = raw.replace(/\r\n?/g, "\n").split("\n");
  const cleanedLines: string[] = [];

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    // 跳过代码块围栏行（``` 或 ~~~）
    if (/^(`{3,}|~{3,})/.test(trimmed)) continue;
    // 跳过 Markdown 表格分隔行（如 |---|---| 或 --- | ---）
    if (/^\|?[\s:]*-{2,}[\s:]*(\|[\s:]*-{2,}[\s:]*)+\|?$/.test(trimmed)) continue;
    // 跳过水平分割线
    if (/^([-*_])\1{2,}$/.test(trimmed)) continue;

    let line = trimmed;
    // 去除标题符号（# ## ### ...）
    line = line.replace(/^#{1,6}\s+/, "");
    // 去除引用前缀（> ）
    line = line.replace(/^>+\s?/, "");
    // 去除无序/有序列表前缀与任务列表勾选框
    line = line.replace(/^[-*+]\s+(?:\[[ xX]\]\s+)?/, "");
    line = line.replace(/^\d+[.)]\s+/, "");
    // 图片与链接：保留可读文本
    line = line.replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1");
    line = line.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");
    // 行内代码反引号
    line = line.replace(/`([^`]*)`/g, "$1");
    // 加粗、斜体、删除线
    line = line.replace(/(\*\*|__|~~)(.*?)\1/g, "$2");
    line = line.replace(/(^|[\s(（])(\*|_)(?=\S)(.+?)(?<=\S)\2(?=[\s)）.,!?;:，。！？；：]|$)/g, "$1$3");
    // 表格单元格竖线转为自然空格
    line = line.replace(/\|+/g, " ");
    // 残留孤立的加粗/反引号标记
    line = line.replace(/\*\*|__|~~|`/g, "");

    const collapsed = line.replace(/\s+/g, " ").trim();
    if (collapsed) {
      cleanedLines.push(collapsed);
    }
  }

  return cleanedLines.join(" ").replace(/\s+/g, " ").trim();
}

/**
 * 将后端通知的 targetView 与三端当前 Looseleaf 工作台实际 Tab 对齐，
 * 确保任意角色点击通知都能落位到有效页签而非空白页。
 */
export function resolveAppNotificationNavigation(
  role: WorkspaceRole,
  item: Pick<NotificationItem, "category" | "targetView" | "targetEntityId" | "childStudentId">,
): ResolvedAppNotificationTarget {
  const rawView = (item.targetView ?? "").trim().toLowerCase();
  const targetEntityId = item.targetEntityId ?? null;
  const childStudentId = item.childStudentId ?? null;

  if (role === "teacher") {
    let tab = "overview";
    if (rawView === "grading" || rawView === "assignments") {
      tab = "assignments";
    } else if (rawView === "gradebook") {
      tab = "gradebook";
    } else if (
      rawView === "attendance" ||
      rawView === "classes:attendance" ||
      rawView === "classes:timetable" ||
      rawView === "timetable"
    ) {
      tab = "timetable";
    } else if (rawView === "communication" || rawView === "messages" || rawView === "admin") {
      tab = "messages";
    } else if (rawView === "lesson-prep" || rawView === "textbooks") {
      tab = "lesson-prep";
    } else if (rawView === "classes") {
      tab = item.category === "attendance" ? "timetable" : "classes";
    } else if (rawView === "system") {
      tab = "system";
    } else if (item.category === "assignment" || item.category === "grade") {
      tab = "assignments";
    } else if (item.category === "attendance") {
      tab = "timetable";
    } else if (item.category === "announcement" || item.category === "message" || item.category === "conference") {
      tab = "messages";
    }
    return { tab, targetEntityId, childStudentId: null, category: item.category };
  }

  if (role === "parent") {
    let tab = "overview";
    if (rawView === "notices" || item.category === "announcement") {
      tab = "messages";
    } else if (rawView === "weekly-report" || rawView === "weekly-reports" || rawView === "reports") {
      tab = "weekly-report";
    } else if (rawView === "timetable" || rawView === "attendance" || rawView === "schedule") {
      tab = "timetable";
    } else if (rawView === "messages" || rawView === "communication") {
      tab = "messages";
    } else if (item.category === "attendance") {
      tab = "timetable";
    } else if (item.category === "message" || item.category === "conference") {
      tab = "messages";
    }
    return { tab, targetEntityId, childStudentId, category: item.category };
  }

  // student
  let tab = "overview";
  if (rawView === "assignments" || rawView === "homework") {
    tab = "assignments";
  } else if (rawView === "mistakes" || rawView === "knowledge-graph" || rawView === "progress") {
    tab = "mistakes";
  } else if (rawView === "tutor" || rawView === "ai-tutor") {
    tab = "overview";
  } else if (rawView === "textbooks") {
    tab = "textbooks";
  } else if (rawView === "schedule" || rawView === "timetable" || rawView === "attendance") {
    tab = "schedule";
  } else if (item.category === "assignment" || item.category === "grade") {
    tab = "assignments";
  } else if (item.category === "announcement" || item.category === "attendance" || item.category === "message") {
    tab = "schedule";
  }
  return { tab, targetEntityId, childStudentId: null, category: item.category };
}

function renderCategoryIcon(category: NotificationCategory) {
  switch (category) {
    case "grade":
      return <BookOpen className="size-3.5 shrink-0" aria-hidden="true" />;
    case "assignment":
      return <ClipboardCheck className="size-3.5 shrink-0" aria-hidden="true" />;
    case "announcement":
      return <Megaphone className="size-3.5 shrink-0" aria-hidden="true" />;
    case "attendance":
      return <CalendarClock className="size-3.5 shrink-0" aria-hidden="true" />;
    case "message":
      return <MessageSquare className="size-3.5 shrink-0" aria-hidden="true" />;
    case "agent":
      return <Sparkles className="size-3.5 shrink-0" aria-hidden="true" />;
    case "conference":
      return <CalendarClock className="size-3.5 shrink-0" aria-hidden="true" />;
  }
}

function formatNotificationTime(iso?: string | null): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso.slice(0, 16);
  const diffMs = Date.now() - date.getTime();
  if (diffMs >= 0 && diffMs < 60_000) return "刚刚";
  if (diffMs >= 60_000 && diffMs < 3_600_000) {
    return `${Math.floor(diffMs / 60_000)} 分钟前`;
  }
  if (diffMs >= 3_600_000 && diffMs < 86_400_000) {
    return `${Math.floor(diffMs / 3_600_000)} 小时前`;
  }
  return date.toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function getRoleDrawerDescription(role: WorkspaceRole): string {
  switch (role) {
    case "teacher":
      return "集中查看作业动态、成绩预警、考勤请假与家校消息";
    case "student":
      return "清晰查看作业反馈、班级公告与学习提醒，不遗漏关键节点";
    case "parent":
      return "温和呈现孩子的学习进展、校园公告与家校留言";
  }
}

export interface NotificationInboxDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  role: WorkspaceRole;
  unreadCount: number;
  unreadAnnouncements?: number;
  unreadMessages?: number;
  onNavigateParentUnread?: (section: "notices" | "letters") => void;
  onUnreadCountChange?: (nextCount: number) => void;
  onNotificationsMutated?: () => void;
  onSelectNotification?: (item: NotificationItem) => void;
  onOpenPreferences: () => void;
}

export function NotificationInboxDrawer({
  open,
  onOpenChange,
  role,
  unreadCount,
  unreadAnnouncements = 0,
  unreadMessages = 0,
  onNavigateParentUnread,
  onUnreadCountChange,
  onNotificationsMutated,
  onSelectNotification,
  onOpenPreferences,
}: NotificationInboxDrawerProps) {
  const { t } = useI18n();
  const isSandbox = useIsSandbox();

  const [unreadOnly, setUnreadOnly] = useState(false);
  const [category, setCategory] = useState<NotificationCategoryFilter>("all");
  const [items, setItems] = useState<NotificationItem[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [markingAll, setMarkingAll] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const drawerContentRef = useRef<HTMLDivElement | null>(null);

  const loadNotifications = useCallback(
    async (opts?: { append?: boolean; offset?: number }) => {
      const append = opts?.append ?? false;
      const offset = opts?.offset ?? 0;

      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      if (append) {
        setLoadingMore(true);
      } else {
        setLoading(true);
        setErrorText(null);
      }

      try {
        const res = await fetchNotificationsApi(
          {
            unreadOnly,
            category: category === "all" ? undefined : category,
            limit: NOTIFICATION_PAGE_SIZE,
            offset,
          },
          controller.signal,
        );
        if (controller.signal.aborted) return;

        const nextList = res.notifications ?? [];
        setItems((prev) => (append ? [...prev, ...nextList] : nextList));
        setTotal(res.total ?? nextList.length);
        if (typeof res.unreadCount === "number") {
          onUnreadCountChange?.(res.unreadCount);
        }
      } catch (err) {
        if (controller.signal.aborted) return;
        const info = getLocalizedErrorInfo(err, t, "加载通知收件箱失败，请稍后重试。");
        setErrorText(info.message);
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
          setLoadingMore(false);
        }
      }
    },
    [category, onUnreadCountChange, t, unreadOnly],
  );

  useEffect(() => {
    if (!open) return;
    void loadNotifications({ append: false, offset: 0 });
    return () => {
      abortRef.current?.abort();
    };
  }, [open, loadNotifications]);

  // 抽屉打开时将焦点移入内容容器，并兜底支持按 Escape 立即关闭
  useEffect(() => {
    if (!open) return;
    const rafId =
      typeof window !== "undefined" && typeof window.requestAnimationFrame === "function"
        ? window.requestAnimationFrame(() => {
            drawerContentRef.current?.focus({ preventScroll: true });
          })
        : null;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      onOpenChange(false);
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      if (rafId !== null && typeof window.cancelAnimationFrame === "function") {
        window.cancelAnimationFrame(rafId);
      }
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [open, onOpenChange]);

  const handleMarkAllRead = useCallback(async () => {
    if (isSandbox) {
      toast.warning(
        "当前处于 30 秒只读体验模式，已拦截「全部已读」。请登录正式账号后继续。",
      );
      return;
    }
    if (markingAll) return;
    setMarkingAll(true);
    try {
      const res = await markAllNotificationsReadApi();
      const nextUnread = typeof res.unreadCount === "number" ? res.unreadCount : 0;
      const markedReadCount = typeof res.markedReadCount === "number" ? res.markedReadCount : 0;
      onUnreadCountChange?.(nextUnread);
      onNotificationsMutated?.();
      if (unreadOnly) {
        setItems([]);
        setTotal(0);
      } else {
        const nowIso = new Date().toISOString();
        setItems((prev) =>
          prev.map((item) => (item.isRead ? item : { ...item, isRead: true, readAt: nowIso })),
        );
      }
      toast.success(
        markedReadCount > 0 ? `已将 ${markedReadCount} 条通知标记为已读` : "当前没有未读通知",
      );
    } catch (err) {
      const info = getLocalizedErrorInfo(err, t, "全部已读操作失败，请稍后重试。");
      toast.error(info.message);
    } finally {
      setMarkingAll(false);
    }
  }, [isSandbox, markingAll, onNotificationsMutated, onUnreadCountChange, t, unreadOnly]);

  const handleClickItem = useCallback(
    async (item: NotificationItem) => {
      if (!item.isRead) {
        if (isSandbox) {
          toast.info("只读沙盒模式下不会写入已读状态，已为您跳转目标栏目。");
        } else {
          const nowIso = new Date().toISOString();
          setItems((prev) =>
            unreadOnly
              ? prev.filter((n) => n.id !== item.id)
              : prev.map((n) => (n.id === item.id ? { ...n, isRead: true, readAt: nowIso } : n)),
          );
          if (unreadOnly) {
            setTotal((prev) => Math.max(0, prev - 1));
          }
          onUnreadCountChange?.(Math.max(0, unreadCount - 1));
          onNotificationsMutated?.();
          try {
            await markNotificationReadApi(item.id);
          } catch (err) {
            const info = getLocalizedErrorInfo(err, t, "标记通知已读失败。");
            toast.error(info.message);
          }
        }
      }
      onOpenChange(false);
      onSelectNotification?.(item);
    },
    [
      isSandbox,
      onNotificationsMutated,
      onOpenChange,
      onSelectNotification,
      onUnreadCountChange,
      t,
      unreadCount,
      unreadOnly,
    ],
  );

  const safeUnreadAnnouncements =
    Number.isFinite(unreadAnnouncements) && unreadAnnouncements > 0
      ? Math.floor(unreadAnnouncements)
      : 0;
  const safeUnreadMessages =
    Number.isFinite(unreadMessages) && unreadMessages > 0 ? Math.floor(unreadMessages) : 0;
  const hasParentUnreadSummary =
    role === "parent" && (safeUnreadAnnouncements > 0 || safeUnreadMessages > 0);

  const handleQuickNavigateParentUnread = useCallback(
    (section: "notices" | "letters") => {
      onOpenChange(false);
      onNavigateParentUnread?.(section);
    },
    [onNavigateParentUnread, onOpenChange],
  );

  const hasMore = items.length < total;
  const accentUnreadBorder =
    role === "student"
      ? "border-l-2 border-l-green"
      : role === "parent"
        ? "border-l-2 border-l-marker"
        : "border-l-2 border-l-ink-you";

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        ref={drawerContentRef}
        tabIndex={-1}
        side="right"
        stock="paper"
        rules="none"
        seed={`notification-inbox-${role}`}
        data-testid="notification-inbox-drawer"
        onEscapeKeyDown={(event) => {
          event.preventDefault();
          onOpenChange(false);
        }}
        className="flex w-full max-w-full flex-col gap-0 overflow-x-hidden pl-9 sm:max-w-md sm:pl-10"
      >
        <SheetHeader className="space-y-2 py-0 pt-5 pb-3 pl-2 pr-12 sm:pl-3 sm:pr-12">
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <Bell className="size-4 shrink-0 text-ink" aria-hidden="true" />
              <SheetTitle className="font-hand text-lg font-bold text-ink">
                通知收件箱
              </SheetTitle>
              {unreadCount > 0 ? (
                <Badge variant="secondary" data-testid="notification-drawer-unread-badge">
                  {unreadCount > 99 ? "99+" : unreadCount} 条未读
                </Badge>
              ) : null}
            </div>
          </div>
          <SheetDescription className="text-xs text-ink-muted">
            {getRoleDrawerDescription(role)}
          </SheetDescription>
        </SheetHeader>

        {/* Top Controls: All/Unread toggle + Mark all read + Settings */}
        <div
          className="flex min-w-0 flex-wrap items-center justify-between gap-2 pb-3 pl-2 pr-4 sm:pl-3 sm:pr-5"
          data-testid="notification-drawer-controls"
        >
          <div
            className="flex min-w-0 flex-wrap items-center gap-1.5"
            role="group"
            aria-label="通知已读状态筛选"
          >
            <Button
              type="button"
              size="sm"
              variant={!unreadOnly ? "default" : "outline"}
              className="px-2.5 text-xs"
              data-testid="notification-filter-all"
              aria-pressed={!unreadOnly}
              onClick={() => setUnreadOnly(false)}
            >
              全部
            </Button>
            <Button
              type="button"
              size="sm"
              variant={unreadOnly ? "default" : "outline"}
              className="px-2.5 text-xs"
              data-testid="notification-filter-unread"
              aria-pressed={unreadOnly}
              onClick={() => setUnreadOnly(true)}
            >
              仅未读
            </Button>
          </div>

          <div className="flex min-w-0 flex-wrap items-center gap-1">
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="px-2.5 text-xs"
              disabled={markingAll || (unreadCount === 0 && !isSandbox)}
              data-testid="notification-mark-all-read"
              aria-label="将全部通知标记为已读"
              onClick={() => void handleMarkAllRead()}
            >
              {markingAll ? (
                <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <CheckCheck className="size-3.5" aria-hidden="true" />
              )}
              <span>全部已读</span>
            </Button>
            <Button
              type="button"
              size="icon-sm"
              variant="ghost"
              data-testid="notification-open-preferences-btn"
              aria-label="打开通知与免打扰设置"
              onClick={() => onOpenPreferences()}
            >
              <Settings className="size-4" aria-hidden="true" />
            </Button>
            <Button
              type="button"
              size="icon-sm"
              variant="ghost"
              disabled={loading}
              data-testid="notification-refresh-btn"
              aria-label="刷新通知列表"
              onClick={() => void loadNotifications({ append: false, offset: 0 })}
            >
              <RefreshCw className={`size-3.5 ${loading ? "animate-spin" : ""}`} aria-hidden="true" />
            </Button>
          </div>
        </div>

        {/* Category filter chips */}
        <div
          className="flex flex-wrap items-center gap-1.5 pb-3 pl-2 pr-4 sm:pl-3 sm:pr-5"
          role="group"
          aria-label="按通知分类筛选"
        >
          {NOTIFICATION_CATEGORY_OPTIONS.map((opt) => {
            const active = category === opt.value;
            return (
              <Button
                key={opt.value}
                type="button"
                size="sm"
                variant={active ? "secondary" : "ghost"}
                data-testid={`notification-category-${opt.value}`}
                aria-pressed={active}
                className="h-7 px-2.5 text-xs"
                onClick={() => setCategory(opt.value)}
              >
                {opt.label}
              </Button>
            );
          })}
        </div>

        <div className="pl-2 pr-4 sm:pl-3 sm:pr-5">
          <Separator />
        </div>

        {/* Read-only Parent Unread Summary Slip */}
        {hasParentUnreadSummary ? (
          <div className="pt-3 pb-1 pl-2 pr-4 sm:pl-3 sm:pr-5">
            <Paper
              stock="slip"
              rules="none"
              seed="parent-inbox-unread-summary"
              data-testid="notification-parent-unread-summary"
              className="space-y-2 border border-line-soft p-3"
            >
              <p className="text-xs font-bold text-ink">待查看未读摘要</p>
              <div className="space-y-1.5">
                {safeUnreadAnnouncements > 0 ? (
                  <div
                    data-testid="notification-unread-summary-announcements"
                    className="flex items-center justify-between gap-2 rounded-md border border-line-soft bg-paper-shade/55 px-2.5 py-1.5"
                  >
                    <div className="flex min-w-0 items-center gap-1.5">
                      <Megaphone className="size-3.5 shrink-0 text-marker" aria-hidden="true" />
                      <span className="text-xs font-medium text-ink">班级公告</span>
                      <Badge variant="secondary" className="px-1.5 py-0 text-xs tabular-nums">
                        {safeUnreadAnnouncements > 99 ? "99+" : safeUnreadAnnouncements} 条未读
                      </Badge>
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      data-testid="notification-summary-goto-announcements"
                      className="h-7 shrink-0 px-2 text-xs font-medium text-marker hover:text-marker"
                      onClick={() => handleQuickNavigateParentUnread("notices")}
                    >
                      查看未读公告
                    </Button>
                  </div>
                ) : null}
                {safeUnreadMessages > 0 ? (
                  <div
                    data-testid="notification-unread-summary-messages"
                    className="flex items-center justify-between gap-2 rounded-md border border-line-soft bg-paper-shade/55 px-2.5 py-1.5"
                  >
                    <div className="flex min-w-0 items-center gap-1.5">
                      <Mail className="size-3.5 shrink-0 text-ink-soft" aria-hidden="true" />
                      <span className="text-xs font-medium text-ink">家校消息</span>
                      <Badge variant="secondary" className="px-1.5 py-0 text-xs tabular-nums">
                        {safeUnreadMessages > 99 ? "99+" : safeUnreadMessages} 条未读
                      </Badge>
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      data-testid="notification-summary-goto-messages"
                      className="h-7 shrink-0 px-2 text-xs font-medium text-marker hover:text-marker"
                      onClick={() => handleQuickNavigateParentUnread("letters")}
                    >
                      前往家校信箱
                    </Button>
                  </div>
                ) : null}
              </div>
            </Paper>
          </div>
        ) : null}

        {/* Notification List */}
        <ScrollArea className="min-h-0 flex-1">
          <div className="flex flex-col gap-2.5 py-4 pl-2 pr-4 sm:pl-3 sm:pr-5">
            {loading ? (
              <div className="space-y-3" data-testid="notification-list-loading">
                {[0, 1, 2].map((idx) => (
                  <Paper
                    key={idx}
                    stock="slip"
                    rules="none"
                    seed={`notif-skeleton-${idx}`}
                    className="space-y-2 p-3.5"
                  >
                    <Skeleton className="h-4 w-1/3" />
                    <Skeleton className="h-4 w-5/6" />
                    <Skeleton className="h-3.5 w-2/3" />
                  </Paper>
                ))}
              </div>
            ) : errorText ? (
              <Paper stock="slip" rules="none" seed="notif-error" className="space-y-2 p-4 text-center">
                <p className="text-sm text-red">{errorText}</p>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => void loadNotifications({ append: false, offset: 0 })}
                >
                  重新加载
                </Button>
              </Paper>
            ) : items.length === 0 ? (
              <div
                className="flex flex-col items-center justify-center gap-2 py-12 text-center"
                data-testid="notification-list-empty"
              >
                <BellOff className="size-8 text-ink-muted" aria-hidden="true" />
                <p className="text-sm font-bold text-ink">
                  {unreadOnly ? "暂无未读通知" : "暂无站内通知"}
                </p>
                <p className="text-xs text-ink-muted">
                  {unreadOnly
                    ? "所有提醒都已处理完毕，可以安心专注当前任务。"
                    : hasParentUnreadSummary
                      ? "历史站内推送记录会汇总在这里，上方未读公告与消息可直接前往处理。"
                      : "后续的成绩预警、作业动态、公告与家校消息会汇总在这里。"}
                </p>
              </div>
            ) : (
              <Reveal effect="soak" threshold={0.01} className="space-y-2.5">
                {items.map((item) => {
                  const isUrgent = item.severity === "urgent";
                  const isWarning = item.severity === "warning";
                  const isSilent = Boolean(item.isSilent);
                  const cleanTitle = stripNotificationMarkdown(item.title) || item.title;
                  const cleanBody = stripNotificationMarkdown(item.body);
                  const borderClass = isUrgent
                    ? "border-l-[3px] border-l-red"
                    : !item.isRead
                      ? accentUnreadBorder
                      : "";

                  return (
                    <button
                      key={item.id}
                      type="button"
                      data-testid={`notification-item-${item.id}`}
                      data-read={item.isRead ? "true" : "false"}
                      data-severity={item.severity}
                      data-silent={isSilent ? "true" : "false"}
                      onClick={() => void handleClickItem(item)}
                      className={`group w-full rounded-md border p-3.5 text-left transition-[background-color,border-color,transform] hover:bg-paper-shade active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink ${borderClass} ${
                        item.isRead
                          ? "border-line-soft bg-paper-shade/55"
                          : "border-line bg-paper shadow-xs"
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Badge
                            variant={isUrgent ? "destructive" : "secondary"}
                            className="gap-1 text-xs"
                          >
                            {isUrgent ? (
                              <AlertTriangle className="size-3 shrink-0" aria-hidden="true" />
                            ) : (
                              renderCategoryIcon(item.category)
                            )}
                            <span>{NOTIFICATION_CATEGORY_LABELS[item.category]}</span>
                          </Badge>
                          {isUrgent ? (
                            <Badge variant="destructive" className="text-xs">
                              紧急提醒
                            </Badge>
                          ) : isWarning ? (
                            <Badge variant="outline" className="border-marker text-xs text-marker">
                              关注提醒
                            </Badge>
                          ) : null}
                          {isSilent ? (
                            <Badge
                              variant="outline"
                              data-testid={`notification-silent-badge-${item.id}`}
                              className="gap-1 text-xs text-ink-soft"
                            >
                              <Moon className="size-3 shrink-0" aria-hidden="true" />
                              <span>免打扰静默</span>
                            </Badge>
                          ) : null}
                        </div>
                        <div className="flex items-center gap-1.5">
                          {!item.isRead ? (
                            <span
                              aria-label="未读"
                              className={`inline-block size-2 rounded-full ${
                                isUrgent ? "bg-red" : "bg-marker"
                              }`}
                            />
                          ) : null}
                          <span className="text-xs font-medium text-ink-muted">
                            {formatNotificationTime(item.createdAt)}
                          </span>
                        </div>
                      </div>

                      <p
                        className={`mt-1.5 text-sm leading-snug ${
                          item.isRead ? "font-semibold text-ink-soft" : "font-bold text-ink"
                        }`}
                      >
                        {cleanTitle}
                      </p>
                      {cleanBody ? (
                        <p
                          className={`mt-1 line-clamp-2 text-xs leading-relaxed ${
                            item.isRead ? "text-ink-muted" : "text-ink-soft"
                          }`}
                        >
                          {cleanBody}
                        </p>
                      ) : null}
                    </button>
                  );
                })}

                {hasMore ? (
                  <div className="pt-1 text-center">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={loadingMore}
                      data-testid="notification-load-more"
                      onClick={() =>
                        void loadNotifications({ append: true, offset: items.length })
                      }
                    >
                      {loadingMore ? (
                        <>
                          <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                          <span>加载中...</span>
                        </>
                      ) : (
                        <span>
                          加载更多（已显示 {items.length} / {total}）
                        </span>
                      )}
                    </Button>
                  </div>
                ) : null}
              </Reveal>
            )}
          </div>
        </ScrollArea>
      </SheetContent>
    </Sheet>
  );
}
