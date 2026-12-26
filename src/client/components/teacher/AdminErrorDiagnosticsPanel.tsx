import {
  Activity,
  AlertCircle,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock,
  Copy,
  Filter,
  Loader2,
  RefreshCw,
  Search,
  Server,
  ShieldAlert,
  Terminal,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { useI18n } from "../../i18n/context";
import {
  fetchObservabilityErrorEventsApi,
  fetchObservabilityErrorGroupDetailApi,
  fetchObservabilityErrorGroupsApi,
  type ObservabilityErrorEvent,
  type ObservabilityErrorGroup,
  type ObservabilityErrorGroupDetailResponse,
} from "../../lib/api";
import { formatLocalDateTime } from "../../lib/datetime";
import { getLocalizedErrorInfo, type LocalizedErrorInfo } from "../../lib/errors";
import { sanitizeErrorText } from "../../lib/errorReporter";
import { EmptyState } from "../ui/EmptyState";
import { useOverlayA11y } from "../../lib/motion";
import { buildSanitizedDiagnosticSummary } from "../ui/ErrorBoundary";
import { InlineErrorAlert } from "../ui/InlineErrorAlert";

export type DiagnosticsTimeRangePreset = "1h" | "24h" | "7d" | "30d" | "all";

export interface DiagnosticsGroupsSummary {
  totalGroups: number;
  totalOccurrences: number;
  frontendGroups: number;
  backendGroups: number;
  latestRelease: string;
}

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

export interface AdminErrorDiagnosticsPanelProps {
  isAdmin: boolean;
}

const PAGE_SIZE = 20;

async function copyText(text: string): Promise<boolean> {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // fallback
    }
  }
  if (typeof document !== "undefined" && document.body) {
    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.setAttribute("readonly", "");
    textarea.style.position = "fixed";
    textarea.style.opacity = "0";
    document.body.appendChild(textarea);
    textarea.select();
    try {
      return Boolean(typeof document.execCommand === "function" && document.execCommand("copy"));
    } catch {
      return false;
    } finally {
      document.body.removeChild(textarea);
    }
  }
  return false;
}

export function AdminErrorDiagnosticsPanel({ isAdmin }: AdminErrorDiagnosticsPanelProps) {
  const { locale, t } = useI18n();
  const isZh = locale !== "en";

  // Group filter state
  const [sourceFilter, setSourceFilter] = useState<string>("");
  const [roleFilter, setRoleFilter] = useState<string>("");
  const [releaseFilter, setReleaseFilter] = useState<string>("");
  const [routeFilter, setRouteFilter] = useState<string>("");
  const [timeRange, setTimeRange] = useState<DiagnosticsTimeRangePreset>("24h");
  const [sortBy, setSortBy] = useState<"last_seen" | "count">("last_seen");
  const [offset, setOffset] = useState<number>(0);

  // Groups query state
  const [groups, setGroups] = useState<ObservabilityErrorGroup[]>([]);
  const [groupsTotal, setGroupsTotal] = useState<number>(0);
  const [groupsLoading, setGroupsLoading] = useState<boolean>(false);
  const [groupsError, setGroupsError] = useState<LocalizedErrorInfo | null>(null);

  // RequestId direct lookup state
  const [requestIdInput, setRequestIdInput] = useState<string>("");
  const [activeRequestId, setActiveRequestId] = useState<string>("");
  const [lookupEvents, setLookupEvents] = useState<ObservabilityErrorEvent[]>([]);
  const [lookupTotal, setLookupTotal] = useState<number>(0);
  const [lookupLoading, setLookupLoading] = useState<boolean>(false);
  const [lookupError, setLookupError] = useState<LocalizedErrorInfo | null>(null);

  // Group detail drawer state
  const [selectedGroupId, setSelectedGroupId] = useState<string | null>(null);
  const [groupDetail, setGroupDetail] = useState<ObservabilityErrorGroupDetailResponse | null>(
    null,
  );
  const [detailLoading, setDetailLoading] = useState<boolean>(false);
  const [detailError, setDetailError] = useState<LocalizedErrorInfo | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const loadGroups = useCallback(
    async (signal?: AbortSignal) => {
      if (!isAdmin) return;
      setGroupsLoading(true);
      setGroupsError(null);
      try {
        const res = await fetchObservabilityErrorGroupsApi(
          {
            source: sourceFilter || undefined,
            role: roleFilter || undefined,
            releaseVersion: releaseFilter.trim() || undefined,
            route: routeFilter.trim() || undefined,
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
    [isAdmin, sourceFilter, roleFilter, releaseFilter, routeFilter, timeRange, sortBy, offset, t, isZh],
  );

  useEffect(() => {
    if (!isAdmin) return;
    const controller = new AbortController();
    void loadGroups(controller.signal);
    return () => controller.abort();
  }, [isAdmin, loadGroups]);

  const loadGroupDetail = useCallback(
    async (groupId: string, signal?: AbortSignal) => {
      if (!isAdmin) return;
      setDetailLoading(true);
      setDetailError(null);
      try {
        const detail = await fetchObservabilityErrorGroupDetailApi(groupId, 20, signal);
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
    void loadGroupDetail(selectedGroupId, controller.signal);
    return () => controller.abort();
  }, [isAdmin, selectedGroupId, loadGroupDetail]);

  const detailDrawerRef = useRef<HTMLDivElement | null>(null);
  useOverlayA11y({
    open: Boolean(selectedGroupId),
    onClose: () => setSelectedGroupId(null),
    panelRef: detailDrawerRef,
  });

  const handleRequestIdSearch = async (e?: FormEvent) => {
    e?.preventDefault();
    if (!isAdmin) return;
    const trimmed = requestIdInput.trim();
    if (!trimmed) {
      setActiveRequestId("");
      setLookupEvents([]);
      setLookupTotal(0);
      setLookupError(null);
      return;
    }
    setActiveRequestId(trimmed);
    setLookupLoading(true);
    setLookupError(null);
    try {
      const res = await fetchObservabilityErrorEventsApi({
        requestId: trimmed,
        limit: 20,
      });
      setLookupEvents(res.events ?? []);
      setLookupTotal(res.total ?? 0);
    } catch (err) {
      setLookupError(
        getLocalizedErrorInfo(
          err,
          t,
          isZh ? "按追踪号检索事件失败" : "Failed to search events by Request ID",
        ),
      );
    } finally {
      setLookupLoading(false);
    }
  };

  const handleClearRequestIdLookup = () => {
    setRequestIdInput("");
    setActiveRequestId("");
    setLookupEvents([]);
    setLookupTotal(0);
    setLookupError(null);
  };

  const handleResetFilters = () => {
    setSourceFilter("");
    setRoleFilter("");
    setReleaseFilter("");
    setRouteFilter("");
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

  const summary = useMemo(
    () => summarizeErrorGroups(groups, groupsTotal),
    [groups, groupsTotal],
  );

  // Strict admin-only gate: never render or fetch for non-admin roles
  if (!isAdmin) {
    return null;
  }

  const totalPages = Math.max(1, Math.ceil(groupsTotal / PAGE_SIZE));
  const currentPage = Math.floor(offset / PAGE_SIZE) + 1;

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
                  ? "聚合查看前后端异常分组、发版回归与堆栈明细，支持按用户反馈的 Request ID 一分钟内定位问题。"
                  : "Inspect aggregated frontend & backend error groups, release regressions, and trace exact events by Request ID."}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => void loadGroups()}
            disabled={groupsLoading}
            className="inline-flex items-center gap-1.5 rounded-xl border border-white/25 bg-white/10 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-white/20 disabled:opacity-60"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${groupsLoading ? "animate-spin" : ""}`} />
            <span>{isZh ? "刷新诊断数据" : "Refresh"}</span>
          </button>
        </div>

        {/* Status Summary KPI Strip */}
        <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
          <div className="rounded-xl bg-white/10 px-3.5 py-2.5 backdrop-blur-xs">
            <p className="text-[11px] text-blue-100">{isZh ? "异常分组数" : "Error Groups"}</p>
            <p className="mt-0.5 text-xl font-bold tabular-nums">{summary.totalGroups}</p>
          </div>
          <div className="rounded-xl bg-white/10 px-3.5 py-2.5 backdrop-blur-xs">
            <p className="text-[11px] text-blue-100">
              {isZh ? "当前页累计触发" : "Page Occurrences"}
            </p>
            <p className="mt-0.5 text-xl font-bold tabular-nums">{summary.totalOccurrences}</p>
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

      {/* Direct Request ID Lookup Card */}
      <div className="rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-4 shadow-2xs">
        <form
          onSubmit={(e) => void handleRequestIdSearch(e)}
          className="flex flex-wrap items-center gap-2.5"
        >
          <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--role-primary)]">
            <Terminal className="h-4 w-4" />
            <span>{isZh ? "按追踪号直查事件" : "Lookup by Request ID"}</span>
          </div>
          <div className="relative min-w-[220px] flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-[var(--ink-muted)]" />
            <input
              type="text"
              data-testid="diagnostics-request-id-input"
              value={requestIdInput}
              onChange={(e) => setRequestIdInput(e.target.value)}
              placeholder={
                isZh
                  ? "粘贴用户反馈的 Request ID（如 req_8f2a...）精准检索事件堆栈"
                  : "Paste Request ID (e.g. req_8f2a...) to inspect exact events"
              }
              className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-canvas)] py-2 pr-3 pl-8 font-mono text-xs text-[var(--ink-primary)] placeholder:font-sans placeholder:text-[var(--ink-muted)] focus:border-[var(--surface-border-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
            />
          </div>
          <button
            type="submit"
            data-testid="diagnostics-request-id-submit"
            disabled={lookupLoading}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--role-primary)] px-4 py-2 text-xs font-semibold text-white transition hover:bg-[var(--role-primary-hover)] disabled:opacity-60"
          >
            {lookupLoading ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Search className="h-3.5 w-3.5" />
            )}
            <span>{isZh ? "精准检索" : "Lookup"}</span>
          </button>
          {activeRequestId && (
            <button
              type="button"
              onClick={handleClearRequestIdLookup}
              className="rounded-xl border border-[var(--surface-border)] px-3 py-2 text-xs font-medium text-[var(--ink-secondary)] transition hover:bg-[var(--surface-hover)]"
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
            onRetry={() => void handleRequestIdSearch()}
            retryLabel={t.common.retry}
            className="mt-3"
          />
        )}

        {activeRequestId && !lookupLoading && !lookupError && (
          <div className="mt-3 space-y-2 border-t border-[var(--surface-border)] pt-3">
            <div className="flex items-center justify-between text-xs text-[var(--ink-secondary)]">
              <span>
                {isZh ? "追踪号" : "Request ID"}{" "}
                <code className="rounded bg-[var(--surface-muted)] px-1.5 py-0.5 font-mono text-[var(--ink-primary)]">
                  {activeRequestId}
                </code>{" "}
                {isZh ? `共命中 ${lookupTotal} 条采样事件` : `matched ${lookupTotal} event(s)`}
              </span>
            </div>

            {lookupEvents.length === 0 ? (
              <EmptyState
                illustration="notifications"
                title={
                  isZh
                    ? "未检索到该 Request ID 对应的异常事件"
                    : "No error events matched this Request ID."
                }
                description={
                  isZh
                    ? "请核对追踪号或扩大时间范围后重试。"
                    : "Verify the trace ID or expand the time range and try again."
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
                            onClick={() => setSelectedGroupId(ev.groupId)}
                            className="rounded-lg border border-[var(--role-primary)]/30 px-2 py-1 text-[11px] font-semibold text-[var(--role-primary)] transition hover:bg-[var(--role-primary)] hover:text-white"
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
                    </div>
                    {ev.stack && (
                      <pre className="mt-2 max-h-40 overflow-auto rounded-lg border border-[var(--surface-border)] bg-slate-950 p-2.5 font-mono text-[11px] leading-relaxed text-slate-100">
                        {sanitizeErrorText(ev.stack, 3000)}
                      </pre>
                    )}
                  </div>
                ))}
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
            className="text-xs font-medium text-[var(--role-primary)] hover:underline"
          >
            {isZh ? "重置筛选" : "Reset Filters"}
          </button>
        </div>

        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-6">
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
            value={releaseFilter}
            onChange={(e) => {
              setReleaseFilter(e.target.value);
              setOffset(0);
            }}
            placeholder={isZh ? "版本号（如 v0.1.0）" : "Release version"}
            className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-canvas)] px-3 py-2 font-mono text-xs text-[var(--ink-primary)] placeholder:font-sans placeholder:text-[var(--ink-muted)] focus:border-[var(--surface-border-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
          />

          <input
            type="text"
            aria-label={isZh ? "路由筛选" : "Route filter"}
            value={routeFilter}
            onChange={(e) => {
              setRouteFilter(e.target.value);
              setOffset(0);
            }}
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
                ? "系统运行状态平稳，您可切换时间范围或清空筛选条件查看更多历史记录。"
                : "Try expanding the time window or resetting filters to inspect historical events."}
            </p>
          </div>
        ) : (
          <div className="divide-y divide-[var(--surface-border)]">
            {groups.map((group) => {
              const isFrontend =
                group.source?.toLowerCase() === "frontend" ||
                group.source?.toLowerCase() === "client";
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

                  <div className="flex shrink-0 items-center justify-between gap-3 sm:justify-end">
                    <div className="text-right">
                      <p className="text-base font-bold tabular-nums text-[var(--role-primary)]">
                        {group.occurrenceCount}
                      </p>
                      <p className="text-[10px] text-[var(--ink-muted)]">
                        {isZh ? "累计次数" : "events"}
                      </p>
                    </div>
                    <button
                      type="button"
                      data-testid={`diagnostics-open-group-${group.id}`}
                      onClick={() => setSelectedGroupId(group.id)}
                      className="rounded-xl border border-[var(--role-primary)]/30 bg-[var(--surface-card)] px-3 py-1.5 text-xs font-semibold text-[var(--role-primary)] transition hover:bg-[var(--role-primary)] hover:text-white"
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
                className="inline-flex items-center gap-1 rounded-lg border border-[var(--surface-border)] px-2.5 py-1 font-medium transition hover:bg-[var(--surface-hover)] disabled:opacity-45"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
                <span>{isZh ? "上一页" : "Prev"}</span>
              </button>
              <button
                type="button"
                disabled={offset + PAGE_SIZE >= groupsTotal || groupsLoading}
                onClick={() => setOffset((prev) => prev + PAGE_SIZE)}
                className="inline-flex items-center gap-1 rounded-lg border border-[var(--surface-border)] px-2.5 py-1 font-medium transition hover:bg-[var(--surface-hover)] disabled:opacity-45"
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
                className="rounded-lg p-1.5 text-white/80 transition hover:bg-white/15 hover:text-white"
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
                  onRetry={() => void loadGroupDetail(selectedGroupId)}
                />
              )}

              {!detailLoading && groupDetail && (
                <>
                  {/* Group Metadata Overview */}
                  <div className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-canvas)] p-4">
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
                        className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-[var(--role-primary)]/30 bg-[var(--surface-card)] px-2.5 py-1 text-[11px] font-semibold text-[var(--role-primary)] transition hover:bg-[var(--role-primary)] hover:text-white"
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

                  {/* Sampled Events List */}
                  <div className="space-y-2.5">
                    <h4 className="text-xs font-bold text-[var(--ink-primary)]">
                      {isZh
                        ? `最近采样事件 (${groupDetail.events.length})`
                        : `Recent Sampled Events (${groupDetail.events.length})`}
                    </h4>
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
                          {ev.stack && (
                            <pre className="mt-2 max-h-36 overflow-auto rounded-lg bg-slate-950 p-2.5 font-mono text-[11px] text-slate-100">
                              {sanitizeErrorText(ev.stack, 2500)}
                            </pre>
                          )}
                        </div>
                      ))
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
