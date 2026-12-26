import {
  AlertTriangle,
  BookOpen,
  ClipboardCheck,
  Clock,
  FileText,
  Library,
  Loader2,
  Megaphone,
  RefreshCw,
  RotateCcw,
  Search,
  Trash2,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { useI18n } from "../../i18n/context";
import { formatLocalDateTime } from "../../lib/datetime";
import { getLocalizedErrorMessage } from "../../lib/errors";
import {
  listRecycleBin,
  permanentDeleteRecycleBinItem,
  purgeExpiredRecycleBin,
  restoreRecycleBinItem,
  type RecycleBinCounts,
  type RecycleBinEntityType,
  type RecycleBinFilterType,
  type RecycleBinItem,
} from "../../lib/recycle-bin-api";
import { isAbortError } from "../../lib/useAsyncResource";
import { useConfirm } from "../ui/ConfirmDialog";
import { EmptyState } from "../ui/EmptyState";
import { CardListSkeleton, ContentFadeIn } from "../ui/Skeleton";

export interface RecycleBinPanelProps {
  isAdmin?: boolean;
  onDataChanged?: () => void | Promise<void>;
}

const EMPTY_COUNTS: RecycleBinCounts = {
  all: 0,
  assignment: 0,
  lesson_plan: 0,
  announcement: 0,
  textbook_document: 0,
};

function renderEntityIcon(entityType: RecycleBinEntityType) {
  switch (entityType) {
    case "assignment":
      return <ClipboardCheck className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />;
    case "lesson_plan":
      return <BookOpen className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />;
    case "announcement":
      return <Megaphone className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />;
    case "textbook_document":
      return <Library className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />;
    default:
      return <FileText className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />;
  }
}

export function RecycleBinPanel({ isAdmin = false, onDataChanged }: RecycleBinPanelProps) {
  const { t, locale } = useI18n();
  const confirm = useConfirm();

  const [filter, setFilter] = useState<RecycleBinFilterType>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [items, setItems] = useState<RecycleBinItem[]>([]);
  const [counts, setCounts] = useState<RecycleBinCounts>(EMPTY_COUNTS);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [purging, setPurging] = useState(false);

  const loadItems = useCallback(
    async (activeFilter: RecycleBinFilterType, signal?: AbortSignal, silent = false) => {
      if (!silent) {
        setLoading(true);
      } else {
        setRefreshing(true);
      }
      setError(null);
      try {
        const res = await listRecycleBin(activeFilter, signal);
        setItems(res.items ?? []);
        setCounts(res.counts ?? EMPTY_COUNTS);
      } catch (err) {
        if (isAbortError(err)) return;
        setError(getLocalizedErrorMessage(err, t, t.recycleBin.loadFailed));
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [t],
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadItems(filter, controller.signal);
    return () => controller.abort();
  }, [filter, loadItems]);

  const entityLabel = useCallback(
    (entityType: RecycleBinEntityType): string => {
      switch (entityType) {
        case "assignment":
          return t.recycleBin.entityAssignment;
        case "lesson_plan":
          return t.recycleBin.entityLessonPlan;
        case "announcement":
          return t.recycleBin.entityAnnouncement;
        case "textbook_document":
          return t.recycleBin.entityTextbookDocument;
      }
    },
    [t],
  );

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return items;
    return items.filter((item) => {
      const hay = [
        item.titleZh,
        item.titleEn,
        item.subtitle ?? "",
        item.className ?? "",
        item.classNameEn ?? "",
        item.deletedByName ?? "",
        item.deletedByNameEn ?? "",
      ]
        .join(" ")
        .toLowerCase();
      return hay.includes(q);
    });
  }, [items, searchQuery]);

  async function handleRestore(item: RecycleBinItem) {
    const key = `restore:${item.entityType}:${item.id}`;
    setBusyKey(key);
    try {
      await restoreRecycleBinItem(item.entityType, item.id);
      toast.success(t.recycleBin.restoredToast);
      await loadItems(filter, undefined, true);
      await onDataChanged?.();
    } catch (err) {
      toast.error(getLocalizedErrorMessage(err, t));
    } finally {
      setBusyKey(null);
    }
  }

  async function handlePermanentDelete(item: RecycleBinItem) {
    const ok = await confirm({
      title: t.recycleBin.permanentDeleteConfirmTitle,
      description:
        item.entityType === "assignment"
          ? t.recycleBin.permanentDeleteAssignmentDesc
          : t.recycleBin.permanentDeleteConfirmDesc,
      confirmLabel: t.recycleBin.permanentDeleteBtn,
      cancelLabel: t.confirm.cancel,
      variant: "danger",
    });
    if (!ok) return;

    const key = `delete:${item.entityType}:${item.id}`;
    setBusyKey(key);
    try {
      await permanentDeleteRecycleBinItem(item.entityType, item.id);
      toast.success(t.recycleBin.permanentDeletedToast);
      await loadItems(filter, undefined, true);
      await onDataChanged?.();
    } catch (err) {
      toast.error(getLocalizedErrorMessage(err, t));
    } finally {
      setBusyKey(null);
    }
  }

  async function handlePurgeExpired() {
    const ok = await confirm({
      title: t.recycleBin.purgeConfirmTitle,
      description: t.recycleBin.purgeConfirmDesc,
      confirmLabel: t.recycleBin.purgeExpiredBtn,
      cancelLabel: t.confirm.cancel,
      variant: "danger",
    });
    if (!ok) return;

    setPurging(true);
    try {
      const res = await purgeExpiredRecycleBin();
      toast.success(t.recycleBin.purgedToast.replace("{count}", String(res.total)));
      await loadItems(filter, undefined, true);
      await onDataChanged?.();
    } catch (err) {
      toast.error(getLocalizedErrorMessage(err, t));
    } finally {
      setPurging(false);
    }
  }

  const filterTabs: Array<{ id: RecycleBinFilterType; label: string; count: number }> = [
    { id: "all", label: t.recycleBin.filterAll, count: counts.all },
    { id: "assignment", label: t.recycleBin.filterAssignment, count: counts.assignment },
    { id: "lesson_plan", label: t.recycleBin.filterLessonPlan, count: counts.lesson_plan },
    { id: "announcement", label: t.recycleBin.filterAnnouncement, count: counts.announcement },
    {
      id: "textbook_document",
      label: t.recycleBin.filterTextbookDocument,
      count: counts.textbook_document,
    },
  ];

  return (
    <section
      data-testid="recycle-bin-panel"
      className="space-y-4 rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-5 shadow-2xs"
    >
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="inline-flex h-8 w-8 items-center justify-center rounded-xl bg-[var(--role-tint)] text-[var(--role-primary)]">
              <Trash2 className="h-4 w-4" aria-hidden="true" />
            </span>
            <h2 className="text-lg font-bold tracking-tight text-[var(--ink-primary)]">
              {t.recycleBin.title}
            </h2>
          </div>
          <p className="mt-1.5 text-sm text-[var(--ink-secondary)]">{t.recycleBin.subtitle}</p>
          <p className="mt-1 text-xs text-[var(--ink-muted)]">{t.recycleBin.retentionNote}</p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void loadItems(filter, undefined, true)}
            disabled={refreshing || loading}
            className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] px-3 py-1.5 text-xs font-medium text-[var(--ink-primary)] transition hover:bg-[var(--surface-subtle)] disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`} aria-hidden="true" />
            {t.recycleBin.refreshBtn}
          </button>

          {isAdmin && (
            <button
              type="button"
              onClick={() => void handlePurgeExpired()}
              disabled={purging}
              data-testid="recycle-bin-purge-expired-btn"
              className="inline-flex items-center gap-1.5 rounded-xl border border-rose-300 bg-rose-50 px-3 py-1.5 text-xs font-semibold text-rose-800 transition hover:bg-rose-100 disabled:opacity-50 dark:border-rose-500/40 dark:bg-rose-950/40 dark:text-rose-200 dark:hover:bg-rose-950/70"
            >
              {purging ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              {purging ? t.recycleBin.purgingBtn : t.recycleBin.purgeExpiredBtn}
            </button>
          )}
        </div>
      </div>

      {/* Filter Tabs + Search */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--surface-border)] pb-3">
        <div role="tablist" aria-label={t.recycleBin.title} className="flex flex-wrap items-center gap-1.5">
          {filterTabs.map((tab) => {
            const active = filter === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                data-testid={`recycle-bin-filter-${tab.id}`}
                onClick={() => setFilter(tab.id)}
                className={`inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold transition ${
                  active
                    ? "bg-[var(--role-primary)] text-white shadow-2xs"
                    : "bg-[var(--surface-subtle)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                }`}
              >
                <span>{tab.label}</span>
                <span
                  className={`rounded-full px-1.5 py-0.5 text-[10px] font-bold ${
                    active
                      ? "bg-white/20 text-white"
                      : "bg-[var(--surface-card)] text-[var(--ink-muted)]"
                  }`}
                >
                  {tab.count}
                </span>
              </button>
            );
          })}
        </div>

        <div className="relative w-full sm:w-64">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--ink-muted)]"
            aria-hidden="true"
          />
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={t.recycleBin.searchPlaceholder}
            aria-label={t.recycleBin.searchPlaceholder}
            className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-subtle)] py-1.5 pl-8 pr-3 text-xs text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:border-[var(--surface-border-focus)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
          />
        </div>
      </div>

      {/* Error */}
      {error && (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 rounded-xl border border-rose-300 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-900 dark:border-rose-500/40 dark:bg-rose-950/40 dark:text-rose-200"
        >
          <span className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
            {error}
          </span>
          <button
            type="button"
            onClick={() => void loadItems(filter)}
            className="rounded-lg border border-rose-300 px-2.5 py-1 font-semibold hover:bg-rose-100 dark:border-rose-500/40 dark:hover:bg-rose-900/50"
          >
            {t.common.retry}
          </button>
        </div>
      )}

      {/* List / Loading / Empty */}
      {loading ? (
        <CardListSkeleton count={3} />
      ) : filteredItems.length === 0 ? (
        <EmptyState
          illustration="assignments"
          title={t.recycleBin.emptyTitle}
          description={
            counts.all === 0 ? t.recycleBin.emptyDesc : t.recycleBin.emptyFilteredDesc
          }
        />
      ) : (
        <ContentFadeIn>
        <ul className="space-y-2.5" data-testid="recycle-bin-list">
          {filteredItems.map((item) => {
            const title =
              locale === "en"
                ? item.titleEn || item.titleZh
                : item.titleZh || item.titleEn;
            const className =
              locale === "en"
                ? item.classNameEn || item.className
                : item.className || item.classNameEn;
            const deletedByName =
              locale === "en"
                ? item.deletedByNameEn || item.deletedByName
                : item.deletedByName || item.deletedByNameEn;
            const submissionCount =
              typeof item.meta?.submissionCount === "number" ? item.meta.submissionCount : 0;
            const isExpiringSoon = item.remainingDays <= 3;
            const restoring = busyKey === `restore:${item.entityType}:${item.id}`;
            const deleting = busyKey === `delete:${item.entityType}:${item.id}`;
            const itemBusy = restoring || deleting;

            return (
              <li
                key={`${item.entityType}:${item.id}`}
                data-testid={`recycle-bin-item-${item.entityType}-${item.id}`}
                className="flex flex-col justify-between gap-3 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-subtle)]/50 p-4 transition hover:border-[var(--role-border)] sm:flex-row sm:items-center"
              >
                <div className="min-w-0 flex-1 space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="inline-flex items-center gap-1 rounded-lg bg-[var(--role-tint)] px-2 py-0.5 text-[11px] font-semibold text-[var(--role-primary)]">
                      {renderEntityIcon(item.entityType)}
                      {entityLabel(item.entityType)}
                    </span>

                    {className && (
                      <span className="inline-flex items-center rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] px-2 py-0.5 text-[11px] font-medium text-[var(--ink-secondary)]">
                        {className}
                      </span>
                    )}

                    <span
                      className={`inline-flex items-center gap-1 rounded-lg px-2 py-0.5 text-[11px] font-semibold ${
                        isExpiringSoon
                          ? "bg-amber-100 text-amber-900 dark:bg-amber-900/50 dark:text-amber-200"
                          : "bg-[var(--surface-card)] text-[var(--ink-secondary)]"
                      }`}
                    >
                      <Clock className="h-3 w-3 shrink-0" aria-hidden="true" />
                      {item.remainingDays <= 0
                        ? t.recycleBin.expiringTodayLabel
                        : t.recycleBin.remainingDaysLabel.replace("{days}", String(item.remainingDays))}
                    </span>

                    {item.entityType === "assignment" && submissionCount > 0 && (
                      <span className="inline-flex items-center rounded-lg bg-emerald-100 px-2 py-0.5 text-[11px] font-semibold text-emerald-900 dark:bg-emerald-900/40 dark:text-emerald-200">
                        {t.recycleBin.submissionCountLabel.replace("{count}", String(submissionCount))}
                      </span>
                    )}
                  </div>

                  <p className="truncate text-sm font-semibold text-[var(--ink-primary)]" title={title}>
                    {title}
                  </p>

                  {item.subtitle && (
                    <p className="line-clamp-1 text-xs text-[var(--ink-secondary)]">{item.subtitle}</p>
                  )}

                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[var(--ink-muted)]">
                    <span>
                      {t.recycleBin.deletedAtLabel}: {formatLocalDateTime(item.deletedAt, locale)}
                    </span>
                    {deletedByName && (
                      <span>
                        {t.recycleBin.deletedByLabel}: {deletedByName}
                      </span>
                    )}
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-2">
                  <button
                    type="button"
                    disabled={itemBusy}
                    onClick={() => void handleRestore(item)}
                    data-testid={`recycle-bin-restore-${item.entityType}-${item.id}`}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--role-primary)] px-3 py-1.5 text-xs font-semibold text-white shadow-2xs transition hover:opacity-95 disabled:opacity-50"
                  >
                    {restoring ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                    ) : (
                      <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                    {restoring ? t.recycleBin.restoringBtn : t.recycleBin.restoreBtn}
                  </button>

                  <button
                    type="button"
                    disabled={itemBusy}
                    onClick={() => void handlePermanentDelete(item)}
                    data-testid={`recycle-bin-permanent-delete-${item.entityType}-${item.id}`}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-rose-300 bg-rose-50 px-3 py-1.5 text-xs font-semibold text-rose-800 transition hover:bg-rose-100 disabled:opacity-50 dark:border-rose-500/40 dark:bg-rose-950/40 dark:text-rose-200 dark:hover:bg-rose-950/70"
                  >
                    {deleting ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                    ) : (
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                    {deleting ? t.recycleBin.deletingBtn : t.recycleBin.permanentDeleteBtn}
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
        </ContentFadeIn>
      )}
    </section>
  );
}
