import {
  ArrowLeft,
  Bell,
  BookOpen,
  CheckCheck,
  CheckCircle2,
  ClipboardCheck,
  Megaphone,
  MessageSquareHeart,
  Settings,
  ShieldAlert,
  Sparkles,
  X,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type {
  LinkedChildSummary,
  NotificationCategory,
  NotificationItem,
  NotificationPreferences,
  WorkspaceRole,
} from "../../shared/types";
import { useI18n } from "../i18n/context";
import { useAgentWorkspaceRefresh } from "../agent/useWorkspaceDraftConsumer";
import {
  fetchNotificationPreferencesApi,
  fetchNotificationsApi,
  markAllNotificationsReadApi,
  markNotificationReadApi,
  updateNotificationPreferencesApi,
} from "../lib/api";
import { getLocalizedErrorMessage } from "../lib/errors";
import { EmptyState } from "./ui/EmptyState";
import { CardListSkeleton, ContentFadeIn } from "./ui/Skeleton";
import { Switch } from "./ui/Switch";

interface NotificationCenterPopoverProps {
  role: WorkspaceRole;
  unreadCount: number;
  linkedChildren?: LinkedChildSummary[];
  onUnreadCountChange: (count: number) => void;
  onNavigate?: (
    targetView: string | null,
    childStudentId?: string | null,
    item?: NotificationItem,
  ) => void;
}

const CATEGORY_FILTER_OPTIONS: Array<"all" | NotificationCategory> = [
  "all",
  "grade",
  "assignment",
  "announcement",
  "attendance",
  "message",
  "agent",
];

function formatRelativeTime(iso: string, locale: string): string {
  try {
    const date = new Date(iso);
    const diffSec = Math.floor((Date.now() - date.getTime()) / 1000);
    if (diffSec < 60) return locale === "zh-CN" ? "刚刚" : "Just now";
    if (diffSec < 3600) {
      const m = Math.floor(diffSec / 60);
      return locale === "zh-CN" ? `${m} 分钟前` : `${m}m ago`;
    }
    if (diffSec < 86400) {
      const h = Math.floor(diffSec / 3600);
      return locale === "zh-CN" ? `${h} 小时前` : `${h}h ago`;
    }
    return date.toLocaleDateString(locale === "zh-CN" ? "zh-CN" : "en-US", {
      month: "short",
      day: "numeric",
    });
  } catch {
    return "";
  }
}

function getCategoryIcon(category: NotificationCategory) {
  switch (category) {
    case "grade":
      return <ClipboardCheck className="h-4 w-4 text-[var(--role-soft-ink)]" />;
    case "assignment":
      return <BookOpen className="h-4 w-4 text-sky-500" />;
    case "attendance":
      return <ShieldAlert className="h-4 w-4 text-amber-500" />;
    case "message":
      return <MessageSquareHeart className="h-4 w-4 text-rose-500" />;
    case "announcement":
      return <Megaphone className="h-4 w-4 text-emerald-500" />;
    case "agent":
      return <Sparkles className="h-4 w-4 text-violet-500" />;
    default:
      return <Sparkles className="h-4 w-4 text-[var(--ink-muted)]" />;
  }
}

export function NotificationCenterPopover({
  role,
  unreadCount,
  linkedChildren,
  onUnreadCountChange,
  onNavigate,
}: NotificationCenterPopoverProps) {
  const { locale, t } = useI18n();
  const l9 = t.loop9;

  const [open, setOpen] = useState(false);
  const [viewMode, setViewMode] = useState<"list" | "prefs">("list");
  const [filterTab, setFilterTab] = useState<"all" | "unread">("all");
  const [categoryFilter, setCategoryFilter] = useState<"all" | NotificationCategory>("all");

  const [items, setItems] = useState<NotificationItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [markingAll, setMarkingAll] = useState(false);

  const [prefs, setPrefs] = useState<NotificationPreferences | null>(null);
  const [prefsLoading, setPrefsLoading] = useState(false);
  const [prefsSaving, setPrefsSaving] = useState(false);
  const [prefsSaved, setPrefsSaved] = useState(false);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const onUnreadCountChangeRef = useRef(onUnreadCountChange);
  onUnreadCountChangeRef.current = onUnreadCountChange;

  const loadNotifications = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetchNotificationsApi({
        unreadOnly: filterTab === "unread",
        category: categoryFilter === "all" ? undefined : categoryFilter,
        limit: 30,
      });
      setItems(res.notifications);
      onUnreadCountChangeRef.current(res.unreadCount);
    } catch (err) {
      setError(getLocalizedErrorMessage(err, t, t.common.loadFailed));
    } finally {
      setLoading(false);
    }
  }, [filterTab, categoryFilter, t]);

  const loadPreferences = useCallback(async () => {
    setPrefsLoading(true);
    setError(null);
    try {
      const res = await fetchNotificationPreferencesApi();
      setPrefs(res.preferences);
    } catch (err) {
      setError(getLocalizedErrorMessage(err, t, t.common.loadFailed));
    } finally {
      setPrefsLoading(false);
    }
  }, [t]);

  useAgentWorkspaceRefresh(["notifications"], () => {
    void loadNotifications();
  });

  useEffect(() => {
    if (!open) return;
    if (viewMode === "list") {
      void loadNotifications();
    } else {
      void loadPreferences();
    }
  }, [open, viewMode, loadNotifications, loadPreferences]);

  useEffect(() => {
    if (!open) return;
    function handleOutside(e: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    function handleKey(e: KeyboardEvent) {
      if (e.key === "Escape") {
        setOpen(false);
      }
    }
    document.addEventListener("mousedown", handleOutside);
    document.addEventListener("keydown", handleKey);
    return () => {
      document.removeEventListener("mousedown", handleOutside);
      document.removeEventListener("keydown", handleKey);
    };
  }, [open]);

  async function handleItemClick(item: NotificationItem) {
    if (!item.isRead) {
      try {
        await markNotificationReadApi(item.id);
        setItems((prev) =>
          prev.map((n) => (n.id === item.id ? { ...n, isRead: true } : n)),
        );
        onUnreadCountChange(Math.max(0, unreadCount - 1));
      } catch {
        // Ignore transient mark-read failure
      }
    }
    setOpen(false);
    onNavigate?.(item.targetView || null, item.childStudentId ?? null, item);
  }

  async function handleMarkAllRead() {
    setMarkingAll(true);
    try {
      await markAllNotificationsReadApi();
      setItems((prev) => prev.map((n) => ({ ...n, isRead: true })));
      onUnreadCountChange(0);
    } catch (err) {
      setError(getLocalizedErrorMessage(err, t, t.common.actionFailed));
    } finally {
      setMarkingAll(false);
    }
  }

  async function handleSavePreferences() {
    if (!prefs) return;
    setPrefsSaving(true);
    setPrefsSaved(false);
    setError(null);
    try {
      const res = await updateNotificationPreferencesApi({
        enableGradeAlerts: prefs.enableGradeAlerts,
        gradeThreshold: prefs.gradeThreshold,
        enableAssignmentAlerts: prefs.enableAssignmentAlerts,
        enableAnnouncementAlerts: prefs.enableAnnouncementAlerts,
        enableAttendanceAlerts: prefs.enableAttendanceAlerts,
        enableMessageAlerts: prefs.enableMessageAlerts,
        enableAgentAlerts: prefs.enableAgentAlerts,
        quietHoursStart: prefs.quietHoursStart,
        quietHoursEnd: prefs.quietHoursEnd,
      });
      setPrefs(res.preferences);
      setPrefsSaved(true);
      window.setTimeout(() => setPrefsSaved(false), 2500);
    } catch (err) {
      setError(getLocalizedErrorMessage(err, t, t.common.actionFailed));
    } finally {
      setPrefsSaving(false);
    }
  }

  function getCategoryLabel(cat: "all" | NotificationCategory): string {
    switch (cat) {
      case "all":
        return l9.notifCategoryAll;
      case "grade":
        return l9.notifCategoryGrade;
      case "assignment":
        return l9.notifCategoryAssignment;
      case "announcement":
        return l9.notifCategoryAnnouncement;
      case "attendance":
        return l9.notifCategoryAttendance;
      case "message":
        return l9.notifCategoryMessage;
      case "agent":
        return l9.notifCategoryAgent;
    }
  }

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        data-testid="notification-bell-button"
        onClick={() => {
          setOpen((v) => !v);
          setViewMode("list");
        }}
        title={l9.notifBellAria}
        aria-label={l9.notifBellAria}
        aria-expanded={open}
        className="relative inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] text-[var(--ink-secondary)] transition hover:border-[var(--role-border)] hover:bg-[var(--role-soft)] hover:text-[var(--role-soft-ink)] sm:h-9 sm:w-9"
      >
        <Bell className="h-4 w-4" />
        {unreadCount > 0 && (
          <span
            data-testid="notification-unread-badge"
            className="absolute -top-1 -right-1 inline-flex min-w-[18px] items-center justify-center rounded-full bg-[var(--badge-unread-bg)] px-1 py-0.5 text-xs font-bold leading-none text-[var(--badge-unread-ink)] shadow-xs ring-1 ring-[var(--surface-card)] tabular-nums"
          >
            {unreadCount > 99 ? "99+" : unreadCount}
          </span>
        )}
      </button>

      {open && (
        <div
          role="dialog"
          aria-label={l9.notifTitle}
          data-testid="notification-popover"
          className="k12-popover-enter k12-elevated-surface fixed top-14 right-3 left-3 z-50 flex max-h-[80vh] flex-col overflow-hidden rounded-2xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--surface-canvas)] sm:absolute sm:top-full sm:right-0 sm:left-auto sm:mt-2 sm:w-96"
        >
          {/* Header */}
          <div className="flex items-center justify-between border-b border-[var(--surface-border)] px-4 py-3">
            <div className="flex items-center gap-2">
              {viewMode === "prefs" && (
                <button
                  type="button"
                  onClick={() => setViewMode("list")}
                  className="rounded-lg p-1 text-[var(--ink-muted)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
                  aria-label={l9.notifPrefsBackBtn}
                >
                  <ArrowLeft className="h-4 w-4" />
                </button>
              )}
              <h3 className="text-sm font-semibold text-[var(--ink-primary)]">
                {viewMode === "list" ? l9.notifTitle : l9.notifPrefsTitle}
              </h3>
              {viewMode === "list" && unreadCount > 0 && (
                <span className="rounded-full border border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] px-2 py-0.5 text-xs font-semibold text-[var(--tone-danger-ink)] tabular-nums">
                  {unreadCount}
                </span>
              )}
            </div>
            <div className="flex items-center gap-1">
              {viewMode === "list" && unreadCount > 0 && (
                <button
                  type="button"
                  disabled={markingAll}
                  onClick={() => void handleMarkAllRead()}
                  title={l9.notifMarkAllRead}
                  className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium text-[var(--role-soft-ink)] transition hover:bg-[var(--role-soft)] disabled:opacity-50"
                >
                  <CheckCheck className="h-3.5 w-3.5" />
                  <span>{l9.notifMarkAllRead}</span>
                </button>
              )}
              {viewMode === "list" && (
                <button
                  type="button"
                  data-testid="notification-prefs-button"
                  onClick={() => setViewMode("prefs")}
                  title={l9.notifPrefsBtn}
                  aria-label={l9.notifPrefsBtn}
                  className="rounded-lg p-1.5 text-[var(--ink-muted)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
                >
                  <Settings className="h-4 w-4" />
                </button>
              )}
              <button
                type="button"
                onClick={() => setOpen(false)}
                aria-label={t.common.closeDialog}
                className="rounded-lg p-1.5 text-[var(--ink-muted)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>

          {error && (
            <div className="border-b border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] px-4 py-2 text-xs text-[var(--tone-danger-ink)]">
              {error}
            </div>
          )}

          {viewMode === "list" ? (
            <>
              {/* Filter bar */}
              <div className="space-y-2 border-b border-[var(--surface-border)] bg-[var(--surface-muted)]/60 px-4 py-2.5">
                <div className="flex items-center gap-1.5">
                  {(["all", "unread"] as const).map((tab) => (
                    <button
                      key={tab}
                      type="button"
                      onClick={() => setFilterTab(tab)}
                      className={`rounded-lg px-2.5 py-1 text-xs font-medium transition ${
                        filterTab === tab
                          ? "bg-[var(--surface-card)] text-[var(--ink-primary)] shadow-2xs"
                          : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                      }`}
                    >
                      {tab === "all" ? l9.notifTabAll : l9.notifTabUnread}
                    </button>
                  ))}
                </div>
                <div className="flex flex-wrap gap-1">
                  {CATEGORY_FILTER_OPTIONS.map((cat) => (
                    <button
                      key={cat}
                      type="button"
                      onClick={() => setCategoryFilter(cat)}
                      className={`rounded-full px-2.5 py-0.5 text-xs font-medium transition ${
                        categoryFilter === cat
                          ? "bg-[var(--role-primary)] text-white"
                          : "bg-[var(--surface-card)] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
                      }`}
                    >
                      {getCategoryLabel(cat)}
                    </button>
                  ))}
                </div>
              </div>

              {/* List body */}
              <div className="flex-1 divide-y divide-[var(--surface-border)] overflow-y-auto">
                {loading ? (
                  <div className="p-4">
                    <CardListSkeleton count={3} />
                  </div>
                ) : items.length === 0 ? (
                  <div className="p-4">
                    <EmptyState
                      illustration="notifications"
                      title={filterTab === "unread" ? l9.notifEmptyUnread : l9.notifEmpty}
                      compact
                    />
                  </div>
                ) : (
                  <ContentFadeIn className="divide-y divide-[var(--surface-border)]">
                    {items.map((item) => {
                    const matchedChild =
                      item.childStudentId && linkedChildren
                        ? linkedChildren.find((c) => c.studentId === item.childStudentId)
                        : undefined;
                    const displayTitle =
                      locale === "en" && item.titleEn?.trim() ? item.titleEn : item.title;
                    const displayBody =
                      locale === "en" && item.bodyEn?.trim() ? item.bodyEn : item.body;
                    return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => void handleItemClick(item)}
                      className={`flex w-full items-start gap-3 px-4 py-3 text-left transition hover:bg-[var(--surface-hover)] ${
                        item.isRead ? "opacity-75" : "bg-[var(--role-soft)]/30"
                      }`}
                    >
                      <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[var(--surface-muted)]">
                        {getCategoryIcon(item.category)}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex min-w-0 items-center gap-1.5">
                            <span className="truncate text-xs font-semibold text-[var(--ink-primary)]">
                              {displayTitle}
                            </span>
                            {matchedChild && (
                              <span className="shrink-0 rounded-full border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] px-1.5 py-0.5 text-xs font-semibold text-[var(--tone-warning-ink)]">
                                {locale === "en" && matchedChild.displayNameEn
                                  ? matchedChild.displayNameEn
                                  : matchedChild.displayName}
                              </span>
                            )}
                            {item.isSilent && (
                              <span className="shrink-0 rounded-full bg-[var(--surface-muted)] px-1.5 py-0.5 text-xs font-medium text-[var(--ink-muted)]">
                                {l9.notifSilentBadge}
                              </span>
                            )}
                          </div>
                          <span className="shrink-0 text-xs text-[var(--ink-muted)]">
                            {formatRelativeTime(item.createdAt, locale)}
                          </span>
                        </div>
                        <p className="mt-0.5 line-clamp-2 text-xs text-[var(--ink-secondary)]">
                          {displayBody}
                        </p>
                      </div>
                      {!item.isRead && !item.isSilent && (
                        <span className="mt-2 h-2 w-2 shrink-0 rounded-full bg-[var(--badge-unread-bg)]" />
                      )}
                    </button>
                    );
                  })}
                  </ContentFadeIn>
                )}
              </div>
            </>
          ) : (
            /* Preferences View */
            <div className="flex-1 space-y-4 overflow-y-auto p-4">
              {prefsLoading || !prefs ? (
                <div className="p-6 text-center text-xs text-[var(--ink-muted)]">
                  {t.common.loading}
                </div>
              ) : (
                <>
                  <div className="space-y-2.5">
                    {(
                      [
                        { key: "enableGradeAlerts", label: l9.notifPrefGrade },
                        { key: "enableAssignmentAlerts", label: l9.notifPrefAssignment },
                        { key: "enableAnnouncementAlerts", label: l9.notifPrefAnnouncement },
                        { key: "enableAttendanceAlerts", label: l9.notifPrefAttendance },
                        { key: "enableMessageAlerts", label: l9.notifPrefMessage },
                        { key: "enableAgentAlerts", label: l9.notifPrefAgent },
                      ] as const
                    ).map(({ key, label }) => (
                      <div
                        key={key}
                        className="flex items-center justify-between gap-3 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)]/40 px-3 py-2.5"
                      >
                        <span className="text-xs font-medium text-[var(--ink-primary)]">
                          {label}
                        </span>
                        <Switch
                          size="sm"
                          aria-label={label}
                          checked={prefs[key]}
                          onCheckedChange={(checked) =>
                            setPrefs((prev) => (prev ? { ...prev, [key]: checked } : prev))
                          }
                        />
                      </div>
                    ))}
                  </div>

                  {/* Grade alert threshold */}
                  {(role === "parent" || role === "student" || role === "teacher") && (
                    <div className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)]/40 p-3">
                      <div className="flex items-center justify-between gap-2">
                        <label
                          htmlFor="notif-grade-threshold"
                          className="text-xs font-semibold text-[var(--ink-primary)]"
                        >
                          {l9.notifPrefGradeThreshold}
                        </label>
                        <input
                          id="notif-grade-threshold"
                          type="number"
                          min={0}
                          max={100}
                          value={prefs.gradeThreshold}
                          onChange={(e) => {
                            const val = Math.max(0, Math.min(100, Number(e.target.value) || 0));
                            setPrefs((prev) =>
                              prev ? { ...prev, gradeThreshold: val } : prev,
                            );
                          }}
                          className="w-20 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] px-2.5 py-1 text-right text-xs font-semibold text-[var(--ink-primary)] tabular-nums"
                        />
                      </div>
                      <p className="mt-1 text-xs text-[var(--ink-muted)]">
                        {l9.notifPrefGradeThresholdHint}
                      </p>
                    </div>
                  )}

                  {/* Quiet hours */}
                  <div className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)]/40 p-3">
                    <p className="text-xs font-semibold text-[var(--ink-primary)]">
                      {l9.notifPrefQuietHours}
                    </p>
                    <div className="mt-2 flex items-center gap-2">
                      <input
                        type="time"
                        value={prefs.quietHoursStart ?? ""}
                        onChange={(e) =>
                          setPrefs((prev) =>
                            prev ? { ...prev, quietHoursStart: e.target.value || null } : prev,
                          )
                        }
                        aria-label={l9.notifPrefQuietStart}
                        className="flex-1 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] px-2.5 py-1.5 text-xs text-[var(--ink-primary)]"
                      />
                      <span className="text-xs text-[var(--ink-muted)]">–</span>
                      <input
                        type="time"
                        value={prefs.quietHoursEnd ?? ""}
                        onChange={(e) =>
                          setPrefs((prev) =>
                            prev ? { ...prev, quietHoursEnd: e.target.value || null } : prev,
                          )
                        }
                        aria-label={l9.notifPrefQuietEnd}
                        className="flex-1 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] px-2.5 py-1.5 text-xs text-[var(--ink-primary)]"
                      />
                    </div>
                  </div>

                  {prefsSaved && (
                    <div className="flex items-center gap-2 rounded-xl border border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] px-3 py-2 text-xs font-medium text-[var(--tone-success-ink)]">
                      <CheckCircle2 className="h-4 w-4 shrink-0" />
                      <span>{l9.notifPrefSavedSuccess}</span>
                    </div>
                  )}

                  <div className="flex justify-end">
                    <button
                      type="button"
                      disabled={prefsSaving}
                      onClick={() => void handleSavePreferences()}
                      className="k12-btn-primary rounded-xl px-4 py-2 text-xs font-semibold text-white transition disabled:opacity-60"
                    >
                      {prefsSaving ? t.common.saving : l9.notifPrefSaveBtn}
                    </button>
                  </div>
                </>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
