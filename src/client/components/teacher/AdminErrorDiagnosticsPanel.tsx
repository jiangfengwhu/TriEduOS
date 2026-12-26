import {
  Activity,
  AlertCircle,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Copy,
  EyeOff,
  Filter,
  Loader2,
  RefreshCw,
  RotateCcw,
  Search,
  Server,
  ShieldAlert,
  Terminal,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type SubmitEvent } from "react";
import { useI18n } from "../../i18n/context";
import {
  fetchObservabilityErrorEventsApi,
  fetchObservabilityErrorGroupDetailApi,
  fetchObservabilityErrorGroupsApi,
  updateObservabilityErrorGroupStatusApi,
  type ObservabilityErrorEvent,
  type ObservabilityErrorGroup,
  type ObservabilityErrorGroupDetailResponse,
  type ObservabilityErrorGroupStatus,
  type ObservabilityErrorGroupsSummary,
  type ObservabilityErrorScope,
} from "../../lib/api";
import { formatLocalDateTime } from "../../lib/datetime";
import { getLocalizedErrorInfo, type LocalizedErrorInfo } from "../../lib/errors";
import { sanitizeErrorText } from "../../lib/errorReporter";
import { useOverlayA11y } from "../../lib/motion";
import { EmptyState } from "../ui/EmptyState";
import { buildSanitizedDiagnosticSummary } from "../ui/ErrorBoundary";
import { InlineErrorAlert } from "../ui/InlineErrorAlert";

export type DiagnosticsTimeRangePreset = "1h" | "24h" | "7d" | "30d" | "all";
export type DiagnosticsTraceLookupMode = "auto" | "eventId" | "requestId";

export interface DiagnosticsGroupsSummary {
  totalGroups: number;
  totalOccurrences: number;
  frontendGroups: number;
  backendGroups: number;
  latestRelease: string;
}

export interface FormattedEventMetadata {
  componentStack?: string;
  activeTab?: string;
  method?: string;
  durationMs?: string;
  extras: Array<{ key: string; value: string }>;
}

const SENSITIVE_META_KEY_RE =
  /(token|secret|password|passwd|cookie|authorization|session|csrf|xsrf|apikey|api_key|private|phone|email|idcard|id_card)/i;

export function computeTimeRangeFromPreset(
  preset: DiagnosticsTimeRangePreset,
  nowMs = Date.now(),
): string | undefined {
  const durations: Record<Exclude<DiagnosticsTimeRangePreset, "all">, number> = {
    "1h": 60 * 60 * 1000,
    "24h": 24 * 60 * 60 * 1000,
    "7d": 7 * 24 * 60 * 60 * 1000,
    "30d": 30 * 24 * 60 * 60 * 1000,
  };
  if (preset === "all") return undefined;
  return new Date(nowMs - durations[preset]).toISOString();
}

export function summarizeErrorGroups(
  groups: ObservabilityErrorGroup[],
  total: number,
): DiagnosticsGroupsSummary {
  let totalOccurrences = 0;
  let frontendGroups = 0;
  let backendGroups = 0;
  let latestRelease = "—";
  let latestSeenTs = -1;

  for (const g of groups) {
    totalOccurrences += Number(g.occurrenceCount || 0);
    const src = (g.source || "").toLowerCase();
    if (src === "frontend" || src === "client") {
      frontendGroups += 1;
    } else if (src) {
      backendGroups += 1;
    }
    const ts = Date.parse(g.lastSeenAt || "");
    if (g.releaseVersion && (!Number.isNaN(ts) ? ts >= latestSeenTs : latestRelease === "—")) {
      latestSeenTs = Number.isNaN(ts) ? latestSeenTs : ts;
      latestRelease = g.releaseVersion;
    }
  }

  return {
    totalGroups: Math.max(total, groups.length),
    totalOccurrences,
    frontendGroups,
    backendGroups,
    latestRelease,
  };
}

export function resolveTraceLookupQuery(
  rawInput: string,
  mode: DiagnosticsTraceLookupMode = "auto",
): { eventId?: string; requestId?: string; kind: "eventId" | "requestId" } {
  const trimmed = rawInput.trim();
  if (mode === "eventId" || (mode === "auto" && /^evt_/i.test(trimmed))) {
    return { eventId: trimmed, kind: "eventId" };
  }
  return { requestId: trimmed, kind: "requestId" };
}

function stringifyMetaValue(val: unknown, maxLen = 320): string {
  if (val === null || val === undefined) return "";
  if (typeof val === "string") return sanitizeErrorText(val, maxLen);
  if (typeof val === "number" || typeof val === "boolean") return String(val);
  try {
    return sanitizeErrorText(JSON.stringify(val), maxLen);
  } catch {
    return "[Unserializable]";
  }
}

export function formatSanitizedMetadata(
  metadata?: Record<string, unknown>,
): FormattedEventMetadata | null {
  if (!metadata || typeof metadata !== "object") return null;
  const entries = Object.entries(metadata);
  if (entries.length === 0) return null;

  const result: FormattedEventMetadata = { extras: [] };
  for (const [rawKey, rawVal] of entries) {
    if (rawVal === undefined || rawVal === null || rawVal === "") continue;
    if (rawKey === "componentStack") {
      const cleaned = stringifyMetaValue(rawVal, 2000).trim();
      if (cleaned) result.componentStack = cleaned;
      continue;
    }
    if (rawKey === "activeTab") {
      const cleaned = stringifyMetaValue(rawVal, 120).trim();
      if (cleaned) result.activeTab = cleaned;
      continue;
    }
    if (rawKey === "method") {
      const cleaned = stringifyMetaValue(rawVal, 32).trim();
      if (cleaned) result.method = cleaned;
      continue;
    }
    if (rawKey === "durationMs") {
      const cleaned = stringifyMetaValue(rawVal, 32).trim();
      if (cleaned) result.durationMs = cleaned;
      continue;
    }
    if (result.extras.length >= 12) continue;
    const safeValue = SENSITIVE_META_KEY_RE.test(rawKey)
      ? "[REDACTED]"
      : stringifyMetaValue(rawVal, 320).trim();
    if (safeValue) {
      result.extras.push({ key: rawKey, value: safeValue });
    }
  }

  if (
    !result.componentStack &&
    !result.activeTab &&
    !result.method &&
    !result.durationMs &&
    result.extras.length === 0
  ) {
    return null;
  }
  return result;
}

export interface AdminErrorDiagnosticsPanelProps {
  isAdmin: boolean;
}

const PAGE_SIZE = 20;
const FILTER_DEBOUNCE_MS = 300;

async function copyText(text: string): Promise<boolean> {
  if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) {
    return false;
  }
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

function renderStatusBadge(status: ObservabilityErrorGroupStatus | undefined, isZh: boolean) {
  const normalized = status ?? "open";
  if (normalized === "resolved") {
    return (
      <span className="inline-flex items-center gap-1 rounded-md bg-emerald-50 px-1.5 py-0.5 text-[11px] font-semibold text-emerald-700">
        <CheckCircle2 className="h-3 w-3" />
        <span>{isZh ? "已解决" : "Resolved"}</span>
      </span>
    );
  }
  if (normalized === "ignored") {
    return (
      <span className="inline-flex items-center gap-1 rounded-md bg-[var(--surface-muted)] px-1.5 py-0.5 text-[11px] font-semibold text-[var(--ink-secondary)]">
        <EyeOff className="h-3 w-3" />
        <span>{isZh ? "已忽略" : "Ignored"}</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-md bg-amber-100 px-1.5 py-0.5 text-[11px] font-semibold text-amber-800">
      <span>{isZh ? "待处理" : "Open"}</span>
    </span>
  );
}

function EventMetadataBlock({
  metadata,
  isZh,
}: {
  metadata?: Record<string, unknown>;
  isZh: boolean;
}) {
  const formatted = useMemo(() => formatSanitizedMetadata(metadata), [metadata]);
  if (!formatted) return null;

  return (
    <div
      data-testid="diagnostics-event-metadata"
      className="mt-2 space-y-1.5 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] p-2.5 text-[11px]"
    >
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="font-semibold text-[var(--ink-secondary)]">
          {isZh ? "诊断元数据" : "Metadata"}
        </span>
        {formatted.method && (
          <span className="rounded bg-[var(--role-primary)]/10 px-1.5 py-0.5 font-mono font-semibold text-[var(--role-primary)]">
            method: {formatted.method}
          </span>
        )}
        {formatted.activeTab && (
          <span className="rounded bg-[var(--surface-muted)] px-1.5 py-0.5 font-mono text-[var(--ink-primary)]">
            activeTab: {formatted.activeTab}
          </span>
        )}
        {formatted.durationMs && (
          <span className="rounded bg-[var(--surface-muted)] px-1.5 py-0.5 font-mono text-[var(--ink-primary)]">
            durationMs: {formatted.durationMs}
          </span>
        )}
        {formatted.extras.map((item) => (
          <span
            key={item.key}
            className="max-w-full truncate rounded bg-[var(--surface-muted)] px-1.5 py-0.5 font-mono text-[var(--ink-secondary)]"
            title={`${item.key}: ${item.value}`}
          >
            {item.key}: {item.value}
          </span>
        ))}
      </div>
      {formatted.componentStack && (
        <div>
          <p className="mb-1 text-[10px] font-semibold text-[var(--ink-muted)]">
            {isZh ? "组件调用栈 (componentStack，已脱敏)" : "Component Stack (Sanitized)"}
          </p>
          <pre
            data-testid="diagnostics-event-component-stack"
            className="max-h-32 overflow-auto rounded-md border border-[var(--surface-border)] bg-slate-950 p-2 font-mono text-[11px] leading-relaxed text-slate-100"
          >
            {formatted.componentStack}
          </pre>
        </div>
      )}
    </div>
  );
}

export function AdminErrorDiagnosticsPanel({ isAdmin }: AdminErrorDiagnosticsPanelProps) {
  const { locale, t } = useI18n();
  const isZh = locale !== "en";

  // Group filter state
  const [scopeFilter, setScopeFilter] = useState<ObservabilityErrorScope>("school");
  const [statusFilter, setStatusFilter] = useState<ObservabilityErrorGroupStatus | "all">("open");
  const [sourceFilter, setSourceFilter] = useState<string>("");
  const [roleFilter, setRoleFilter] = useState<string>("");
  const [releaseFilter, setReleaseFilter] = useState<string>("");
  const [routeFilter, setRouteFilter] = useState<string>("");
  const [debouncedReleaseFilter, setDebouncedReleaseFilter] = useState<string>("");
  const [debouncedRouteFilter, setDebouncedRouteFilter] = useState<string>("");
  const [timeRange, setTimeRange] = useState<DiagnosticsTimeRangePreset>("24h");
  const [sortBy, setSortBy] = useState<"last_seen" | "count">("last_seen");
  const [offset, setOffset] = useState<number>(0);

  // Groups query state
  const [groups, setGroups] = useState<ObservabilityErrorGroup[]>([]);
  const [groupsTotal, setGroupsTotal] = useState<number>(0);
  const [serverSummary, setServerSummary] = useState<ObservabilityErrorGroupsSummary | null>(null);
  const [canAccessSystemScope, setCanAccessSystemScope] = useState<boolean | null>(null);
  const [groupsLoading, setGroupsLoading] = useState<boolean>(false);
  const [groupsError, setGroupsError] = useState<LocalizedErrorInfo | null>(null);
  const [updatingGroupId, setUpdatingGroupId] = useState<string | null>(null);
  const [triageError, setTriageError] = useState<LocalizedErrorInfo | null>(null);

  // Trace ID (eventId / requestId) direct lookup state
  const [traceIdInput, setTraceIdInput] = useState<string>("");
  const [traceLookupMode, setTraceLookupMode] = useState<DiagnosticsTraceLookupMode>("auto");
  const [activeTraceId, setActiveTraceId] = useState<string>("");
  const [activeTraceKind, setActiveTraceKind] = useState<"eventId" | "requestId">("requestId");
  const [lookupEvents, setLookupEvents] = useState<ObservabilityErrorEvent[]>([]);
  const [lookupTotal, setLookupTotal] = useState<number>(0);
  const [lookupOffset, setLookupOffset] = useState<number>(0);
  const [lookupLoading, setLookupLoading] = useState<boolean>(false);
  const [lookupError, setLookupError] = useState<LocalizedErrorInfo | null>(null);

  // Group detail drawer state
  const [selectedGroupId, setSelectedGroupId] = useState<string | null>(null);
  const [groupDetail, setGroupDetail] = useState<ObservabilityErrorGroupDetailResponse | null>(
    null,
  );
  const [detailEventsOffset, setDetailEventsOffset] = useState<number>(0);
  const [detailLoading, setDetailLoading] = useState<boolean>(false);
  const [detailError, setDetailError] = useState<LocalizedErrorInfo | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // 300ms debounce for text inputs (releaseFilter & routeFilter)
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedReleaseFilter(releaseFilter.trim());
      setDebouncedRouteFilter(routeFilter.trim());
      setOffset(0);
    }, FILTER_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [releaseFilter, routeFilter]);

  const loadGroups = useCallback(
    async (signal?: AbortSignal) => {
      if (!isAdmin) return;
      setGroupsLoading(true);
      setGroupsError(null);
      try {
        const res = await fetchObservabilityErrorGroupsApi(
          {
            scope: scopeFilter,
            status: statusFilter,
            source: sourceFilter || undefined,
            role: roleFilter || undefined,
            releaseVersion: debouncedReleaseFilter || undefined,
            route: debouncedRouteFilter || undefined,
            from: computeTimeRangeFromPreset(timeRange),
            sortBy,
            limit: PAGE_SIZE,
            offset,
          },
          signal,
        );
        if (signal?.aborted) return;
        setGroups(res.groups ?? []);
        setGroupsTotal(res.total ?? 0);
        setServerSummary(res.summary ?? null);
        if (typeof res.canAccessSystemScope === "boolean") {
          setCanAccessSystemScope(res.canAccessSystemScope);
        }
      } catch (err) {
        if (signal?.aborted) return;
        setGroupsError(
          getLocalizedErrorInfo(
            err,
            t,
            isZh ? "加载错误分组列表失败" : "Failed to load error groups",
          ),
        );
      } finally {
        if (!signal?.aborted) {
          setGroupsLoading(false);
        }
      }
    },
    [
      isAdmin,
      scopeFilter,
      statusFilter,
      sourceFilter,
      roleFilter,
      debouncedReleaseFilter,
      debouncedRouteFilter,
      timeRange,
      sortBy,
      offset,
      t,
      isZh,
    ],
  );

  useEffect(() => {
    if (!isAdmin) return;
    const controller = new AbortController();
    void loadGroups(controller.signal);
    return () => controller.abort();
  }, [isAdmin, loadGroups]);

  const loadGroupDetail = useCallback(
    async (groupId: string, eventsOffset: number, signal?: AbortSignal) => {
      if (!isAdmin) return;
      setDetailLoading(true);
      setDetailError(null);
      try {
        const detail = await fetchObservabilityErrorGroupDetailApi(
          groupId,
          PAGE_SIZE,
          signal,
          eventsOffset,
        );
        if (signal?.aborted) return;
        setGroupDetail(detail);
      } catch (err) {
        if (signal?.aborted) return;
        setDetailError(
          getLocalizedErrorInfo(
            err,
            t,
            isZh ? "加载错误分组详情失败" : "Failed to load error group detail",
          ),
        );
      } finally {
        if (!signal?.aborted) {
          setDetailLoading(false);
        }
      }
    },
    [isAdmin, t, isZh],
  );

  useEffect(() => {
    if (!isAdmin || !selectedGroupId) {
      setGroupDetail(null);
      setDetailError(null);
      return;
    }
    const controller = new AbortController();
    void loadGroupDetail(selectedGroupId, detailEventsOffset, controller.signal);
    return () => controller.abort();
  }, [isAdmin, selectedGroupId, detailEventsOffset, loadGroupDetail]);

  const detailDrawerRef = useRef<HTMLDivElement | null>(null);
  useOverlayA11y({
    open: Boolean(selectedGroupId),
    onClose: () => setSelectedGroupId(null),
    panelRef: detailDrawerRef,
  });

  const runTraceLookup = useCallback(
    async (rawInput: string, mode: DiagnosticsTraceLookupMode, nextOffset: number) => {
      if (!isAdmin) return;
      const trimmed = rawInput.trim();
      if (!trimmed) {
        setActiveTraceId("");
        setLookupEvents([]);
        setLookupTotal(0);
        setLookupOffset(0);
        setLookupError(null);
        return;
      }
      const resolved = resolveTraceLookupQuery(trimmed, mode);
      setActiveTraceId(trimmed);
      setActiveTraceKind(resolved.kind);
      setLookupOffset(nextOffset);
      setLookupLoading(true);
      setLookupError(null);
      try {
        const res = await fetchObservabilityErrorEventsApi({
          scope: scopeFilter,
          eventId: resolved.eventId,
          requestId: resolved.requestId,
          limit: PAGE_SIZE,
          offset: nextOffset,
        });
        setLookupEvents(res.events ?? []);
        setLookupTotal(res.total ?? 0);
      } catch (err) {
        setLookupError(
          getLocalizedErrorInfo(
            err,
            t,
            isZh ? "按追踪号检索事件失败" : "Failed to search events by trace ID",
          ),
        );
      } finally {
        setLookupLoading(false);
      }
    },
    [isAdmin, scopeFilter, t, isZh],
  );

  const handleTraceSearch = async (e?: SubmitEvent<HTMLFormElement>) => {
    e?.preventDefault();
    await runTraceLookup(traceIdInput, traceLookupMode, 0);
  };

  const handleClearTraceLookup = () => {
    setTraceIdInput("");
    setActiveTraceId("");
    setLookupEvents([]);
    setLookupTotal(0);
    setLookupOffset(0);
    setLookupError(null);
  };

  const handleUpdateGroupStatus = async (
    group: ObservabilityErrorGroup,
    nextStatus: ObservabilityErrorGroupStatus,
  ) => {
    if (!isAdmin || updatingGroupId) return;
    setUpdatingGroupId(group.id);
    setTriageError(null);
    try {
      const res = await updateObservabilityErrorGroupStatusApi(group.id, {
        status: nextStatus,
        resolvedInRelease: nextStatus === "resolved" ? group.releaseVersion : undefined,
      });
      if (groupDetail?.group.id === group.id) {
        setGroupDetail((prev) => (prev ? { ...prev, group: res.group } : prev));
      }
      await loadGroups();
    } catch (err) {
      setTriageError(
        getLocalizedErrorInfo(
          err,
          t,
          isZh ? "更新错误分组处置状态失败" : "Failed to update error group status",
        ),
      );
    } finally {
      setUpdatingGroupId(null);
    }
  };

  const handleOpenGroup = (groupId: string) => {
    setDetailEventsOffset(0);
    setSelectedGroupId(groupId);
  };

  const handleResetFilters = () => {
    setScopeFilter("school");
    setStatusFilter("open");
    setSourceFilter("");
    setRoleFilter("");
    setReleaseFilter("");
    setRouteFilter("");
    setDebouncedReleaseFilter("");
    setDebouncedRouteFilter("");
    setTimeRange("24h");
    setSortBy("last_seen");
    setOffset(0);
  };

  const handleCopyDiagnostic = (key: string, summary: string) => {
    void copyText(summary).then((ok) => {
      if (ok) {
        setCopiedId(key);
        window.setTimeout(() => {
          setCopiedId((prev) => (prev === key ? null : prev));
        }, 2200);
      }
    });
  };

  const summary = useMemo<DiagnosticsGroupsSummary>(() => {
    if (serverSummary) {
      return {
        totalGroups: serverSummary.totalGroups,
        totalOccurrences: serverSummary.totalOccurrences,
        frontendGroups: serverSummary.frontendGroups,
        backendGroups: serverSummary.backendGroups,
        latestRelease: serverSummary.latestRelease || "—",
      };
    }
    return summarizeErrorGroups(groups, groupsTotal);
  }, [serverSummary, groups, groupsTotal]);

  // Strict admin-only gate: never render or fetch for non-admin roles
  if (!isAdmin) {
    return null;
  }

  const totalPages = Math.max(1, Math.ceil(groupsTotal / PAGE_SIZE));
  const currentPage = Math.floor(offset / PAGE_SIZE) + 1;
  const lookupTotalPages = Math.max(1, Math.ceil(lookupTotal / PAGE_SIZE));
  const lookupCurrentPage = Math.floor(lookupOffset / PAGE_SIZE) + 1;
  const detailEventsTotal = groupDetail?.eventsTotal ?? groupDetail?.events.length ?? 0;
  const detailEventsTotalPages = Math.max(1, Math.ceil(detailEventsTotal / PAGE_SIZE));
  const detailEventsCurrentPage = Math.floor(detailEventsOffset / PAGE_SIZE) + 1;

  return (
    <section
      data-testid="admin-error-diagnostics-panel"
      aria-label={isZh ? "管理员异常诊断与错误日志检索" : "Admin Error Diagnostics"}
      className="space-y-4"
    >
      {/* Header Banner in Teacher/Admin Deep Blue #0F4C81 */}
      <div className="rounded-2xl border border-[var(--role-primary)]/20 bg-gradient-to-r from-[var(--role-primary)] to-[var(--role-primary-hover)] p-5 text-white shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-white/15 text-white">
              <ShieldAlert className="h-5 w-5" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-base font-bold tracking-tight">
                  {isZh ? "系统异常诊断与错误日志检索" : "System Error Diagnostics"}
                </h2>
                <span className="rounded-full bg-white/15 px-2.5 py-0.5 text-[11px] font-semibold">
                  {isZh ? "仅管理员可见" : "Admin Only"}
                </span>
              </div>
              <p className="mt-1 text-xs text-blue-100">
                {isZh
                  ? "聚合查看本校与已授权系统级异常分组、统一版本归因与处置闭环，支持按 Event ID（evt_...）或 Request ID（req_...）精准检索。"
                  : "Inspect school & authorized system error groups, unified release attribution, triage lifecycle, and trace exact events by Event ID or Request ID."}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => void loadGroups()}
            disabled={groupsLoading}
            className="inline-flex items-center gap-1.5 rounded-xl border border-white/25 bg-white/10 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-white/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/80 disabled:opacity-60"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${groupsLoading ? "animate-spin" : ""}`} />
            <span>{isZh ? "刷新诊断数据" : "Refresh"}</span>
          </button>
        </div>

        {/* Status Summary KPI Strip (Server-side full aggregate across all matching groups) */}
        <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
          <div className="rounded-xl bg-white/10 px-3.5 py-2.5 backdrop-blur-xs">
            <p className="text-[11px] text-blue-100">{isZh ? "异常分组数" : "Error Groups"}</p>
            <p
              data-testid="diagnostics-kpi-total-groups"
              className="mt-0.5 text-xl font-bold tabular-nums"
            >
              {summary.totalGroups}
            </p>
          </div>
          <div className="rounded-xl bg-white/10 px-3.5 py-2.5 backdrop-blur-xs">
            <p className="text-[11px] text-blue-100">
              {isZh ? "累计触发次数" : "Total Occurrences"}
            </p>
            <p
              data-testid="diagnostics-kpi-total-occurrences"
              className="mt-0.5 text-xl font-bold tabular-nums"
            >
              {summary.totalOccurrences}
            </p>
          </div>
          <div className="rounded-xl bg-white/10 px-3.5 py-2.5 backdrop-blur-xs">
            <p className="text-[11px] text-blue-100">
              {isZh ? "前端 / 后端分组" : "Frontend / Backend"}
            </p>
            <p className="mt-0.5 text-xl font-bold tabular-nums">
              {summary.frontendGroups} <span className="text-sm font-normal opacity-75">/</span>{" "}
              {summary.backendGroups}
            </p>
          </div>
          <div className="rounded-xl bg-white/10 px-3.5 py-2.5 backdrop-blur-xs">
            <p className="text-[11px] text-blue-100">{isZh ? "最近上报版本" : "Latest Release"}</p>
            <p className="mt-0.5 truncate font-mono text-sm font-semibold leading-7">
              {summary.latestRelease}
            </p>
          </div>
        </div>
      </div>

      {/* Direct Trace ID (Event ID / Request ID) Lookup Card */}
      <div className="rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-4 shadow-2xs">
        <form
          onSubmit={(e) => void handleTraceSearch(e)}
          className="flex flex-wrap items-center gap-2.5"
        >
          <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--role-primary)]">
            <Terminal className="h-4 w-4" />
            <span>{isZh ? "按追踪号直查事件" : "Lookup by Event / Request ID"}</span>
          </div>
          <select
            aria-label={isZh ? "追踪号类型" : "Trace ID type"}
            data-testid="diagnostics-trace-mode-select"
            value={traceLookupMode}
            onChange={(e) => setTraceLookupMode(e.target.value as DiagnosticsTraceLookupMode)}
            className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-canvas)] px-2.5 py-2 text-xs text-[var(--ink-primary)] focus:border-[var(--surface-border-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
          >
            <option value="auto">{isZh ? "自动识别 (evt_ / req_)" : "Auto (evt_ / req_)"}</option>
            <option value="eventId">{isZh ? "按 Event ID" : "Event ID"}</option>
            <option value="requestId">{isZh ? "按 Request ID" : "Request ID"}</option>
          </select>
          <div className="relative min-w-[220px] flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-[var(--ink-muted)]" />
            <input
              type="text"
              data-testid="diagnostics-request-id-input"
              value={traceIdInput}
              onChange={(e) => setTraceIdInput(e.target.value)}
              placeholder={
                isZh
                  ? "粘贴用户反馈的 Event ID（evt_...）或 Request ID（req_...）精准检索事件与元数据"
                  : "Paste Event ID (evt_...) or Request ID (req_...) to inspect events and metadata"
              }
              className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-canvas)] py-2 pr-3 pl-8 font-mono text-xs text-[var(--ink-primary)] placeholder:font-sans placeholder:text-[var(--ink-muted)] focus:border-[var(--surface-border-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
            />
          </div>
          <button
            type="submit"
            data-testid="diagnostics-request-id-submit"
            disabled={lookupLoading}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--role-primary)] px-4 py-2 text-xs font-semibold text-white transition hover:bg-[var(--role-primary-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] disabled:opacity-60"
          >
            {lookupLoading ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Search className="h-3.5 w-3.5" />
            )}
            <span>{isZh ? "精准检索" : "Lookup"}</span>
          </button>
          {activeTraceId && (
            <button
              type="button"
              onClick={handleClearTraceLookup}
              className="rounded-xl border border-[var(--surface-border)] px-3 py-2 text-xs font-medium text-[var(--ink-secondary)] transition hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
            >
              {isZh ? "清空检索" : "Clear"}
            </button>
          )}
        </form>

        {lookupError && (
          <InlineErrorAlert
            message={lookupError.message}
            requestId={lookupError.requestId}
            errorCode={lookupError.code}
            onRetry={() => void runTraceLookup(traceIdInput, traceLookupMode, lookupOffset)}
            retryLabel={t.common.retry}
            className="mt-3"
          />
        )}

        {activeTraceId && !lookupLoading && !lookupError && (
          <div className="mt-3 space-y-2 border-t border-[var(--surface-border)] pt-3">
            <div className="flex items-center justify-between text-xs text-[var(--ink-secondary)]">
              <span>
                {activeTraceKind === "eventId"
                  ? isZh
                    ? "事件编号 (Event ID)"
                    : "Event ID"
                  : isZh
                    ? "请求追踪号 (Request ID)"
                    : "Request ID"}{" "}
                <code className="rounded bg-[var(--surface-muted)] px-1.5 py-0.5 font-mono text-[var(--ink-primary)]">
                  {activeTraceId}
                </code>{" "}
                {isZh ? `共命中 ${lookupTotal} 条采样事件` : `matched ${lookupTotal} event(s)`}
              </span>
            </div>

            {lookupEvents.length === 0 ? (
              <EmptyState
                illustration="notifications"
                title={
                  isZh
                    ? "未检索到该追踪号对应的异常事件"
                    : "No error events matched this trace ID."
                }
                description={
                  isZh
                    ? "请核对 Event ID / Request ID，或切换查询范围（如已授权的系统与认证前异常）后重试。"
                    : "Verify the Event ID / Request ID or switch diagnostic scope and try again."
                }
                compact
              />
            ) : (
              <div className="space-y-2">
                {lookupEvents.map((ev) => (
                  <div
                    key={ev.id}
                    data-testid="diagnostics-lookup-event"
                    className="rounded-xl border border-[var(--role-primary)]/20 bg-[var(--surface-canvas)] p-3 text-xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="rounded-md bg-[var(--role-primary)]/10 px-2 py-0.5 font-semibold text-[var(--role-primary)]">
                          {ev.source}
                        </span>
                        {!ev.schoolId && (
                          <span className="rounded-md bg-amber-100 px-1.5 py-0.5 text-[11px] font-semibold text-amber-800">
                            {isZh ? "系统 / 认证前" : "System / Pre-auth"}
                          </span>
                        )}
                        <span className="font-mono font-semibold text-[var(--ink-primary)]">
                          {ev.errorType}
                        </span>
                        {typeof ev.httpStatus === "number" && (
                          <span className="rounded-md bg-rose-100 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-rose-700">
                            HTTP {ev.httpStatus}
                          </span>
                        )}
                        <span className="rounded-md bg-[var(--surface-muted)] px-1.5 py-0.5 text-[11px] text-[var(--ink-secondary)]">
                          {ev.role}
                        </span>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="text-[11px] text-[var(--ink-muted)]">
                          {formatLocalDateTime(ev.createdAt, locale)}
                        </span>
                        {ev.groupId && (
                          <button
                            type="button"
                            onClick={() => handleOpenGroup(ev.groupId)}
                            className="rounded-lg border border-[var(--role-primary)]/30 px-2 py-1 text-[11px] font-semibold text-[var(--role-primary)] transition hover:bg-[var(--role-primary)] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                          >
                            {isZh ? "查看所属分组" : "Open Group"}
                          </button>
                        )}
                      </div>
                    </div>
                    <p className="mt-1.5 break-words text-[var(--ink-primary)]">
                      {sanitizeErrorText(ev.message)}
                    </p>
                    <div className="mt-1.5 flex flex-wrap gap-3 font-mono text-[11px] text-[var(--ink-muted)]">
                      <span>route: {ev.route}</span>
                      <span>release: {ev.releaseVersion}</span>
                      {ev.eventId && <span>eventId: {ev.eventId}</span>}
                      {ev.requestId && <span>requestId: {ev.requestId}</span>}
                    </div>
                    <EventMetadataBlock metadata={ev.metadata} isZh={isZh} />
                    {ev.stack && (
                      <pre className="mt-2 max-h-40 overflow-auto rounded-lg border border-[var(--surface-border)] bg-slate-950 p-2.5 font-mono text-[11px] leading-relaxed text-slate-100">
                        {sanitizeErrorText(ev.stack, 3000)}
                      </pre>
                    )}
                  </div>
                ))}

                {lookupTotal > PAGE_SIZE && (
                  <div className="flex items-center justify-between pt-2 text-xs text-[var(--ink-secondary)]">
                    <span>
                      {isZh
                        ? `检索结果第 ${lookupCurrentPage} / ${lookupTotalPages} 页（共 ${lookupTotal} 条）`
                        : `Page ${lookupCurrentPage} of ${lookupTotalPages} (${lookupTotal} events)`}
                    </span>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={lookupOffset <= 0 || lookupLoading}
                        onClick={() =>
                          void runTraceLookup(
                            activeTraceId,
                            activeTraceKind,
                            Math.max(0, lookupOffset - PAGE_SIZE),
                          )
                        }
                        className="inline-flex items-center gap-1 rounded-lg border border-[var(--surface-border)] px-2.5 py-1 font-medium transition hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] disabled:opacity-45"
                      >
                        <ChevronLeft className="h-3.5 w-3.5" />
                        <span>{isZh ? "上一页" : "Prev"}</span>
                      </button>
                      <button
                        type="button"
                        disabled={lookupOffset + PAGE_SIZE >= lookupTotal || lookupLoading}
                        onClick={() =>
                          void runTraceLookup(
                            activeTraceId,
                            activeTraceKind,
                            lookupOffset + PAGE_SIZE,
                          )
                        }
                        className="inline-flex items-center gap-1 rounded-lg border border-[var(--surface-border)] px-2.5 py-1 font-medium transition hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] disabled:opacity-45"
                      >
                        <span>{isZh ? "下一页" : "Next"}</span>
                        <ChevronRight className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Filter Bar for Error Groups */}
      <div className="rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-4 shadow-2xs">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--ink-primary)]">
            <Filter className="h-3.5 w-3.5 text-[var(--role-primary)]" />
            <span>{isZh ? "筛选错误分组" : "Filter Error Groups"}</span>
          </div>
          <button
            type="button"
            onClick={handleResetFilters}
            className="text-xs font-medium text-[var(--role-primary)] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
          >
            {isZh ? "重置筛选" : "Reset Filters"}
          </button>
        </div>

        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
          <select
            aria-label={isZh ? "诊断范围" : "Diagnostic scope"}
            data-testid="diagnostics-scope-select"
            value={scopeFilter}
            onChange={(e) => {
              setScopeFilter(e.target.value as ObservabilityErrorScope);
              setOffset(0);
            }}
            className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-canvas)] px-3 py-2 text-xs text-[var(--ink-primary)] focus:border-[var(--surface-border-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
          >
            <option value="school">{isZh ? "本校异常" : "School Only"}</option>
            <option value="system" disabled={canAccessSystemScope === false}>
              {isZh
                ? canAccessSystemScope === false
                  ? "系统与认证前异常（未授权）"
                  : "系统与认证前异常"
                : canAccessSystemScope === false
                  ? "System & Pre-auth (No Access)"
                  : "System & Pre-auth"}
            </option>
            <option value="all" disabled={canAccessSystemScope === false}>
              {isZh
                ? canAccessSystemScope === false
                  ? "本校与系统异常（未授权）"
                  : "本校与系统异常"
                : canAccessSystemScope === false
                  ? "School + System (No Access)"
                  : "School + System"}
            </option>
          </select>

          <select
            aria-label={isZh ? "处置状态" : "Triage status"}
            data-testid="diagnostics-status-select"
            value={statusFilter}
            onChange={(e) => {
              setStatusFilter(e.target.value as ObservabilityErrorGroupStatus | "all");
              setOffset(0);
            }}
            className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-canvas)] px-3 py-2 text-xs text-[var(--ink-primary)] focus:border-[var(--surface-border-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
          >
            <option value="open">{isZh ? "活跃未处理 (open)" : "Open"}</option>
            <option value="resolved">{isZh ? "已解决 (resolved)" : "Resolved"}</option>
            <option value="ignored">{isZh ? "已忽略 (ignored)" : "Ignored"}</option>
            <option value="all">{isZh ? "全部状态" : "All Statuses"}</option>
          </select>

          <select
            aria-label={isZh ? "错误来源" : "Error source"}
            value={sourceFilter}
            onChange={(e) => {
              setSourceFilter(e.target.value);
              setOffset(0);
            }}
            className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-canvas)] px-3 py-2 text-xs text-[var(--ink-primary)] focus:border-[var(--surface-border-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
          >
            <option value="">{isZh ? "全部来源" : "All Sources"}</option>
            <option value="frontend">{isZh ? "前端 (frontend)" : "Frontend"}</option>
            <option value="backend">{isZh ? "后端 (backend)" : "Backend"}</option>
          </select>

          <select
            aria-label={isZh ? "受影响角色" : "Affected role"}
            value={roleFilter}
            onChange={(e) => {
              setRoleFilter(e.target.value);
              setOffset(0);
            }}
            className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-canvas)] px-3 py-2 text-xs text-[var(--ink-primary)] focus:border-[var(--surface-border-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
          >
            <option value="">{isZh ? "全部角色" : "All Roles"}</option>
            <option value="teacher">{isZh ? "教师" : "Teacher"}</option>
            <option value="student">{isZh ? "学生" : "Student"}</option>
            <option value="parent">{isZh ? "家长" : "Parent"}</option>
            <option value="admin">{isZh ? "管理员" : "Admin"}</option>
            <option value="anonymous">{isZh ? "匿名" : "Anonymous"}</option>
          </select>

          <select
            aria-label={isZh ? "时间范围" : "Time range"}
            value={timeRange}
            onChange={(e) => {
              setTimeRange(e.target.value as DiagnosticsTimeRangePreset);
              setOffset(0);
            }}
            className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-canvas)] px-3 py-2 text-xs text-[var(--ink-primary)] focus:border-[var(--surface-border-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
          >
            <option value="1h">{isZh ? "近 1 小时" : "Last 1h"}</option>
            <option value="24h">{isZh ? "近 24 小时" : "Last 24h"}</option>
            <option value="7d">{isZh ? "近 7 天" : "Last 7d"}</option>
            <option value="30d">{isZh ? "近 30 天" : "Last 30d"}</option>
            <option value="all">{isZh ? "全部时间" : "All Time"}</option>
          </select>

          <select
            aria-label={isZh ? "排序方式" : "Sort order"}
            value={sortBy}
            onChange={(e) => {
              setSortBy(e.target.value as "last_seen" | "count");
              setOffset(0);
            }}
            className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-canvas)] px-3 py-2 text-xs text-[var(--ink-primary)] focus:border-[var(--surface-border-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
          >
            <option value="last_seen">{isZh ? "按最近发生排序" : "Sort: Last Seen"}</option>
            <option value="count">{isZh ? "按触发频次排序" : "Sort: Occurrences"}</option>
          </select>

          <input
            type="text"
            aria-label={isZh ? "发版版本号" : "Release version"}
            data-testid="diagnostics-release-filter-input"
            value={releaseFilter}
            onChange={(e) => setReleaseFilter(e.target.value)}
            placeholder={isZh ? "版本号（12 位 SHA 或 Tag）" : "Release version (SHA or Tag)"}
            className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-canvas)] px-3 py-2 font-mono text-xs text-[var(--ink-primary)] placeholder:font-sans placeholder:text-[var(--ink-muted)] focus:border-[var(--surface-border-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
          />

          <input
            type="text"
            aria-label={isZh ? "路由筛选" : "Route filter"}
            data-testid="diagnostics-route-filter-input"
            value={routeFilter}
            onChange={(e) => setRouteFilter(e.target.value)}
            placeholder={isZh ? "路由（如 /api/v1/...）" : "Route path"}
            className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-canvas)] px-3 py-2 font-mono text-xs text-[var(--ink-primary)] placeholder:font-sans placeholder:text-[var(--ink-muted)] focus:border-[var(--surface-border-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
          />
        </div>
      </div>

      {/* Groups Error State */}
      {groupsError && (
        <InlineErrorAlert
          message={groupsError.message}
          requestId={groupsError.requestId}
          errorCode={groupsError.code}
          retryLabel={t.common.retry}
          onRetry={() => void loadGroups()}
        />
      )}

      {triageError && (
        <InlineErrorAlert
          message={triageError.message}
          requestId={triageError.requestId}
          errorCode={triageError.code}
        />
      )}

      {/* Groups List */}
      <div className="rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-card)] shadow-2xs">
        <div className="flex items-center justify-between border-b border-[var(--surface-border)] px-4 py-3">
          <div className="flex items-center gap-2">
            <Activity className="h-4 w-4 text-[var(--role-primary)]" />
            <h3 className="text-sm font-bold text-[var(--ink-primary)]">
              {isZh ? "聚合异常分组列表" : "Aggregated Error Groups"}
            </h3>
            <span className="rounded-full bg-[var(--role-primary)]/10 px-2 py-0.5 text-[11px] font-semibold text-[var(--role-primary)]">
              {groupsTotal}
            </span>
          </div>
          {groupsLoading && (
            <span className="inline-flex items-center gap-1.5 text-xs text-[var(--ink-muted)]">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--role-primary)]" />
              <span>{isZh ? "加载中..." : "Loading..."}</span>
            </span>
          )}
        </div>

        {!groupsLoading && groups.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2 px-6 py-12 text-center">
            <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-emerald-50 text-emerald-600">
              <Check className="h-5 w-5" />
            </div>
            <p className="text-sm font-semibold text-[var(--ink-primary)]">
              {isZh ? "当前筛选条件下无异常记录" : "No error groups match the current filters"}
            </p>
            <p className="text-xs text-[var(--ink-muted)]">
              {isZh
                ? "系统运行状态平稳，您可切换状态、范围或时间窗口查看更多历史记录。"
                : "Try switching status, scope, or expanding the time window to inspect historical events."}
            </p>
          </div>
        ) : (
          <div className="divide-y divide-[var(--surface-border)]">
            {groups.map((group) => {
              const isFrontend =
                group.source?.toLowerCase() === "frontend" ||
                group.source?.toLowerCase() === "client";
              const groupStatus = group.status ?? "open";
              const isUpdating = updatingGroupId === group.id;
              return (
                <div
                  key={group.id}
                  data-testid="diagnostics-error-group-row"
                  className="flex flex-col gap-2.5 px-4 py-3.5 transition hover:bg-[var(--surface-hover)]/60 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span
                        className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-semibold ${
                          isFrontend
                            ? "bg-[var(--role-primary)]/10 text-[var(--role-primary)]"
                            : "bg-amber-100 text-amber-800"
                        }`}
                      >
                        {isFrontend ? (
                          <AlertCircle className="h-3 w-3" />
                        ) : (
                          <Server className="h-3 w-3" />
                        )}
                        <span>{group.source}</span>
                      </span>
                      {!group.schoolId && (
                        <span
                          data-testid="diagnostics-system-scope-badge"
                          className="rounded-md bg-amber-100 px-1.5 py-0.5 text-[11px] font-semibold text-amber-800"
                        >
                          {isZh ? "系统 / 认证前" : "System / Pre-auth"}
                        </span>
                      )}
                      {renderStatusBadge(groupStatus, isZh)}
                      <span className="font-mono text-xs font-bold text-[var(--ink-primary)]">
                        {group.errorType}
                      </span>
                      {typeof group.statusCode === "number" && (
                        <span className="rounded-md bg-rose-100 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-rose-700">
                          {group.statusCode}
                        </span>
                      )}
                      {group.releaseVersion && (
                        <span className="rounded-md bg-[var(--surface-muted)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--ink-secondary)]">
                          {group.releaseVersion}
                        </span>
                      )}
                    </div>
                    <p className="line-clamp-2 break-words text-xs text-[var(--ink-primary)]">
                      {sanitizeErrorText(group.sampleMessage || group.normalizedMessage)}
                    </p>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[var(--ink-muted)]">
                      <span className="truncate font-mono">{group.route || "/"}</span>
                      <span className="inline-flex items-center gap-1">
                        <Clock className="h-3 w-3" />
                        {isZh ? "最近:" : "Last:"} {formatLocalDateTime(group.lastSeenAt, locale)}
                      </span>
                      {group.affectedRoles?.length > 0 && (
                        <span>
                          {isZh ? "角色:" : "Roles:"} {group.affectedRoles.join(", ")}
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 sm:justify-end">
                    <div className="mr-1 text-right">
                      <p className="text-base font-bold tabular-nums text-[var(--role-primary)]">
                        {group.occurrenceCount}
                      </p>
                      <p className="text-[10px] text-[var(--ink-muted)]">
                        {isZh ? "累计次数" : "events"}
                      </p>
                    </div>
                    {groupStatus === "open" ? (
                      <>
                        <button
                          type="button"
                          disabled={isUpdating}
                          onClick={() => void handleUpdateGroupStatus(group, "resolved")}
                          className="inline-flex items-center gap-1 rounded-xl border border-emerald-200 bg-emerald-50 px-2.5 py-1.5 text-xs font-semibold text-emerald-700 transition hover:bg-emerald-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] disabled:opacity-50"
                        >
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          <span>{isZh ? "标记已解决" : "Resolve"}</span>
                        </button>
                        <button
                          type="button"
                          disabled={isUpdating}
                          onClick={() => void handleUpdateGroupStatus(group, "ignored")}
                          className="inline-flex items-center gap-1 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-canvas)] px-2.5 py-1.5 text-xs font-medium text-[var(--ink-secondary)] transition hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] disabled:opacity-50"
                        >
                          <EyeOff className="h-3.5 w-3.5" />
                          <span>{isZh ? "忽略" : "Ignore"}</span>
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        disabled={isUpdating}
                        onClick={() => void handleUpdateGroupStatus(group, "open")}
                        className="inline-flex items-center gap-1 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-canvas)] px-2.5 py-1.5 text-xs font-medium text-[var(--ink-secondary)] transition hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] disabled:opacity-50"
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                        <span>{isZh ? "重新打开" : "Reopen"}</span>
                      </button>
                    )}
                    <button
                      type="button"
                      data-testid={`diagnostics-open-group-${group.id}`}
                      onClick={() => handleOpenGroup(group.id)}
                      className="rounded-xl border border-[var(--role-primary)]/30 bg-[var(--surface-card)] px-3 py-1.5 text-xs font-semibold text-[var(--role-primary)] transition hover:bg-[var(--role-primary)] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                    >
                      {isZh ? "查看详情" : "Inspect"}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Pagination Footer */}
        {groupsTotal > PAGE_SIZE && (
          <div className="flex items-center justify-between border-t border-[var(--surface-border)] px-4 py-2.5 text-xs text-[var(--ink-secondary)]">
            <span>
              {isZh
                ? `第 ${currentPage} / ${totalPages} 页（共 ${groupsTotal} 个分组）`
                : `Page ${currentPage} of ${totalPages} (${groupsTotal} groups)`}
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={offset <= 0 || groupsLoading}
                onClick={() => setOffset((prev) => Math.max(0, prev - PAGE_SIZE))}
                className="inline-flex items-center gap-1 rounded-lg border border-[var(--surface-border)] px-2.5 py-1 font-medium transition hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] disabled:opacity-45"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
                <span>{isZh ? "上一页" : "Prev"}</span>
              </button>
              <button
                type="button"
                disabled={offset + PAGE_SIZE >= groupsTotal || groupsLoading}
                onClick={() => setOffset((prev) => prev + PAGE_SIZE)}
                className="inline-flex items-center gap-1 rounded-lg border border-[var(--surface-border)] px-2.5 py-1 font-medium transition hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] disabled:opacity-45"
              >
                <span>{isZh ? "下一页" : "Next"}</span>
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Group Detail Slide-over Drawer */}
      {selectedGroupId && (
        <div
          className="k12-backdrop-enter fixed inset-0 z-50 flex justify-end bg-slate-950/50 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          aria-label={isZh ? "异常分组详情" : "Error Group Details"}
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              setSelectedGroupId(null);
            }
          }}
        >
          <div
            ref={detailDrawerRef}
            tabIndex={-1}
            data-testid="diagnostics-group-detail-drawer"
            className="k12-drawer-enter-right flex h-full w-full max-w-2xl flex-col bg-[var(--surface-card)] shadow-2xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-inset"
          >
            <div className="flex items-center justify-between border-b border-[var(--surface-border)] bg-[var(--role-primary)] px-5 py-4 text-white">
              <div className="min-w-0">
                <p className="text-[11px] font-medium text-blue-100">
                  {isZh ? "异常分组诊断详情" : "Error Group Diagnostics"}
                </p>
                <h3 className="truncate font-mono text-sm font-bold">
                  {groupDetail?.group.errorType ?? selectedGroupId}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setSelectedGroupId(null)}
                aria-label={t.common.closeDialog}
                className="rounded-lg p-1.5 text-white/80 transition hover:bg-white/15 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/80"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 space-y-4 overflow-y-auto p-5">
              {detailLoading && (
                <div className="flex items-center justify-center gap-2 py-12 text-xs text-[var(--ink-muted)]">
                  <Loader2 className="h-4 w-4 animate-spin text-[var(--role-primary)]" />
                  <span>{isZh ? "正在加载分组详情与采样事件..." : "Loading group details..."}</span>
                </div>
              )}

              {detailError && (
                <InlineErrorAlert
                  message={detailError.message}
                  requestId={detailError.requestId}
                  errorCode={detailError.code}
                  retryLabel={t.common.retry}
                  onRetry={() => void loadGroupDetail(selectedGroupId, detailEventsOffset)}
                />
              )}

              {!detailLoading && groupDetail && (
                <>
                  {/* Group Metadata Overview & Triage Controls */}
                  <div className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-canvas)] p-4">
                    <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {!groupDetail.group.schoolId && (
                          <span className="rounded-md bg-amber-100 px-1.5 py-0.5 text-[11px] font-semibold text-amber-800">
                            {isZh ? "系统 / 认证前" : "System / Pre-auth"}
                          </span>
                        )}
                        {renderStatusBadge(groupDetail.group.status, isZh)}
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {(groupDetail.group.status ?? "open") === "open" ? (
                          <>
                            <button
                              type="button"
                              disabled={updatingGroupId === groupDetail.group.id}
                              onClick={() =>
                                void handleUpdateGroupStatus(groupDetail.group, "resolved")
                              }
                              className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-[11px] font-semibold text-emerald-700 transition hover:bg-emerald-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] disabled:opacity-50"
                            >
                              <CheckCircle2 className="h-3 w-3" />
                              <span>{isZh ? "标记已解决" : "Resolve"}</span>
                            </button>
                            <button
                              type="button"
                              disabled={updatingGroupId === groupDetail.group.id}
                              onClick={() =>
                                void handleUpdateGroupStatus(groupDetail.group, "ignored")
                              }
                              className="inline-flex items-center gap-1 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] px-2.5 py-1 text-[11px] font-medium text-[var(--ink-secondary)] transition hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] disabled:opacity-50"
                            >
                              <EyeOff className="h-3 w-3" />
                              <span>{isZh ? "忽略" : "Ignore"}</span>
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            disabled={updatingGroupId === groupDetail.group.id}
                            onClick={() => void handleUpdateGroupStatus(groupDetail.group, "open")}
                            className="inline-flex items-center gap-1 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] px-2.5 py-1 text-[11px] font-medium text-[var(--ink-secondary)] transition hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] disabled:opacity-50"
                          >
                            <RotateCcw className="h-3 w-3" />
                            <span>{isZh ? "重新打开" : "Reopen"}</span>
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <p className="break-words text-sm font-semibold text-[var(--ink-primary)]">
                        {sanitizeErrorText(
                          groupDetail.group.sampleMessage || groupDetail.group.normalizedMessage,
                        )}
                      </p>
                      <button
                        type="button"
                        onClick={() =>
                          handleCopyDiagnostic(
                            `group-${groupDetail.group.id}`,
                            buildSanitizedDiagnosticSummary({
                              errorName: groupDetail.group.errorType,
                              errorMessage: groupDetail.group.sampleMessage,
                              stack: groupDetail.group.sampleStack,
                              route: groupDetail.group.route,
                              occurredAt: groupDetail.group.lastSeenAt,
                            }),
                          )
                        }
                        className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-[var(--role-primary)]/30 bg-[var(--surface-card)] px-2.5 py-1 text-[11px] font-semibold text-[var(--role-primary)] transition hover:bg-[var(--role-primary)] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                      >
                        {copiedId === `group-${groupDetail.group.id}` ? (
                          <Check className="h-3 w-3" />
                        ) : (
                          <Copy className="h-3 w-3" />
                        )}
                        <span>
                          {copiedId === `group-${groupDetail.group.id}`
                            ? isZh
                              ? "已复制"
                              : "Copied"
                            : isZh
                              ? "复制脱敏摘要"
                              : "Copy Summary"}
                        </span>
                      </button>
                    </div>

                    <dl className="mt-3 grid grid-cols-2 gap-2.5 text-xs sm:grid-cols-3">
                      <div>
                        <dt className="text-[11px] text-[var(--ink-muted)]">
                          {isZh ? "来源" : "Source"}
                        </dt>
                        <dd className="font-semibold text-[var(--ink-primary)]">
                          {groupDetail.group.source}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-[11px] text-[var(--ink-muted)]">
                          {isZh ? "累计次数" : "Occurrences"}
                        </dt>
                        <dd className="font-bold text-[var(--role-primary)]">
                          {groupDetail.group.occurrenceCount}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-[11px] text-[var(--ink-muted)]">
                          {isZh ? "版本号" : "Release"}
                        </dt>
                        <dd className="font-mono text-[var(--ink-primary)]">
                          {groupDetail.group.releaseVersion || "—"}
                        </dd>
                      </div>
                      <div className="col-span-2 sm:col-span-3">
                        <dt className="text-[11px] text-[var(--ink-muted)]">
                          {isZh ? "路由" : "Route"}
                        </dt>
                        <dd className="break-all font-mono text-[var(--ink-primary)]">
                          {groupDetail.group.route || "/"}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-[11px] text-[var(--ink-muted)]">
                          {isZh ? "首次发现" : "First Seen"}
                        </dt>
                        <dd className="text-[var(--ink-secondary)]">
                          {formatLocalDateTime(groupDetail.group.firstSeenAt, locale)}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-[11px] text-[var(--ink-muted)]">
                          {isZh ? "最近发生" : "Last Seen"}
                        </dt>
                        <dd className="text-[var(--ink-secondary)]">
                          {formatLocalDateTime(groupDetail.group.lastSeenAt, locale)}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-[11px] text-[var(--ink-muted)]">
                          {isZh ? "受影响角色" : "Affected Roles"}
                        </dt>
                        <dd className="text-[var(--ink-secondary)]">
                          {groupDetail.group.affectedRoles?.join(", ") || "—"}
                        </dd>
                      </div>
                      {groupDetail.group.resolvedAt && (
                        <div className="col-span-2 sm:col-span-3">
                          <dt className="text-[11px] text-[var(--ink-muted)]">
                            {isZh ? "处置记录" : "Triage Record"}
                          </dt>
                          <dd className="font-mono text-[11px] text-[var(--ink-secondary)]">
                            {formatLocalDateTime(groupDetail.group.resolvedAt, locale)}
                            {groupDetail.group.resolvedBy
                              ? ` · ${groupDetail.group.resolvedBy}`
                              : ""}
                            {groupDetail.group.resolvedInRelease
                              ? ` · release: ${groupDetail.group.resolvedInRelease}`
                              : ""}
                          </dd>
                        </div>
                      )}
                    </dl>

                    {groupDetail.group.sampleStack && (
                      <div className="mt-3">
                        <p className="mb-1 text-[11px] font-semibold text-[var(--ink-secondary)]">
                          {isZh ? "样本堆栈（已脱敏）" : "Sample Stack (Sanitized)"}
                        </p>
                        <pre className="max-h-52 overflow-auto rounded-lg border border-[var(--surface-border)] bg-slate-950 p-3 font-mono text-[11px] leading-relaxed text-slate-100">
                          {sanitizeErrorText(groupDetail.group.sampleStack, 4000)}
                        </pre>
                      </div>
                    )}
                  </div>

                  {/* Sampled Events List with Pagination & Metadata */}
                  <div className="space-y-2.5">
                    <div className="flex items-center justify-between">
                      <h4 className="text-xs font-bold text-[var(--ink-primary)]">
                        {isZh
                          ? `最近采样事件 (${detailEventsTotal})`
                          : `Recent Sampled Events (${detailEventsTotal})`}
                      </h4>
                      {detailEventsTotal > PAGE_SIZE && (
                        <span className="text-[11px] text-[var(--ink-muted)]">
                          {isZh
                            ? `第 ${detailEventsCurrentPage} / ${detailEventsTotalPages} 页`
                            : `Page ${detailEventsCurrentPage} / ${detailEventsTotalPages}`}
                        </span>
                      )}
                    </div>
                    {groupDetail.events.length === 0 ? (
                      <EmptyState
                        illustration="notifications"
                        title={isZh ? "暂无采样事件明细" : "No sampled events available"}
                        compact
                      />
                    ) : (
                      groupDetail.events.map((ev) => (
                        <div
                          key={ev.id}
                          className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-canvas)] p-3 text-xs"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11px]">
                              {!ev.schoolId && (
                                <span className="rounded bg-amber-100 px-1.5 py-0.5 font-sans font-semibold text-amber-800">
                                  {isZh ? "系统 / 认证前" : "System / Pre-auth"}
                                </span>
                              )}
                              {ev.requestId && (
                                <span className="rounded bg-[var(--role-primary)]/10 px-1.5 py-0.5 font-semibold text-[var(--role-primary)]">
                                  req:{ev.requestId}
                                </span>
                              )}
                              {ev.eventId && (
                                <span className="rounded bg-[var(--surface-muted)] px-1.5 py-0.5 text-[var(--ink-secondary)]">
                                  {ev.eventId}
                                </span>
                              )}
                              <span className="rounded bg-[var(--surface-muted)] px-1.5 py-0.5 text-[var(--ink-secondary)]">
                                {ev.role}
                              </span>
                            </div>
                            <span className="text-[11px] text-[var(--ink-muted)]">
                              {formatLocalDateTime(ev.createdAt, locale)}
                            </span>
                          </div>
                          <p className="mt-1.5 break-words text-[var(--ink-primary)]">
                            {sanitizeErrorText(ev.message)}
                          </p>
                          <EventMetadataBlock metadata={ev.metadata} isZh={isZh} />
                          {ev.stack && (
                            <pre className="mt-2 max-h-36 overflow-auto rounded-lg bg-slate-950 p-2.5 font-mono text-[11px] text-slate-100">
                              {sanitizeErrorText(ev.stack, 2500)}
                            </pre>
                          )}
                        </div>
                      ))
                    )}

                    {detailEventsTotal > PAGE_SIZE && (
                      <div className="flex items-center justify-end gap-1.5 pt-1 text-xs">
                        <button
                          type="button"
                          disabled={detailEventsOffset <= 0 || detailLoading}
                          onClick={() =>
                            setDetailEventsOffset((prev) => Math.max(0, prev - PAGE_SIZE))
                          }
                          className="inline-flex items-center gap-1 rounded-lg border border-[var(--surface-border)] px-2.5 py-1 font-medium text-[var(--ink-secondary)] transition hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] disabled:opacity-45"
                        >
                          <ChevronLeft className="h-3.5 w-3.5" />
                          <span>{isZh ? "上一页" : "Prev"}</span>
                        </button>
                        <button
                          type="button"
                          disabled={detailEventsOffset + PAGE_SIZE >= detailEventsTotal || detailLoading}
                          onClick={() => setDetailEventsOffset((prev) => prev + PAGE_SIZE)}
                          className="inline-flex items-center gap-1 rounded-lg border border-[var(--surface-border)] px-2.5 py-1 font-medium text-[var(--ink-secondary)] transition hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] disabled:opacity-45"
                        >
                          <span>{isZh ? "下一页" : "Next"}</span>
                          <ChevronRight className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    )}
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
