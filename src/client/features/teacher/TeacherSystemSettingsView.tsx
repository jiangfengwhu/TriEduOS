import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  Bot,
  CheckCircle2,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  KeyRound,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldAlert,
  Trash2,
  Users,
} from "lucide-react";
import type { AIProviderId, UserRole } from "@shared/types";
import {
  fetchAdminAIQuotas,
  fetchAdminAIUsageSummary,
  fetchMyAIQuota,
  fetchObservabilityErrorEventsApi,
  fetchObservabilityErrorGroupDetailApi,
  fetchObservabilityErrorGroupsApi,
  fetchSchoolAISettings,
  isBrowserConfigured,
  listRecycleBin,
  loadClientAISettings,
  openAISettingsModal,
  permanentDeleteRecycleBinItem,
  purgeExpiredRecycleBin,
  restoreRecycleBinItem,
  saveSchoolAISettings,
  testSchoolAISettings,
  updateObservabilityErrorGroupStatusApi,
  type AIQuotaPolicy,
  type AIUsageReport,
  type MyAIQuotaResponse,
  type ObservabilityErrorEvent,
  type ObservabilityErrorGroup,
  type ObservabilityErrorGroupDetailResponse,
  type ObservabilityErrorGroupStatus,
  type ObservabilityErrorGroupsQuery,
  type ObservabilityErrorGroupsSummary,
  type ObservabilityErrorScope,
  type RecycleBinItem,
  type SchoolAISettingsView,
} from "@/api";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CodeBlock } from "@/components/ui/code-block";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import {
  IndexCard,
  IndexCardContent,
  IndexCardHeader,
  IndexCardTitle,
} from "@/components/ui/index-card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Pagination,
  PaginationContent,
  PaginationItem,
  PaginationNext,
  PaginationPrevious,
} from "@/components/ui/pagination";
import { Paper } from "@/components/ui/paper";
import { ScrollArea } from "@/components/ui/scroll-area";
import { ScrollCueContainer } from "@/components/ui/scroll-cue-container";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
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
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { formatShortDate, useSandboxWriteGuard } from "./shared";
import {
  AI_SETTINGS_UPDATED_EVENT,
  BYOK_PROVIDERS,
  getDefaultModelForProvider,
} from "../shell/PersonalAISettingsDialog";
import { SchoolPlanAndQuotaPanel } from "./SchoolPlanAndQuotaPanel";
import { SchoolStaffManagementPanel } from "./SchoolStaffManagementPanel";

export interface TeacherSystemSettingsViewProps {
  userId: string;
  userRole: UserRole;
}

type ExternalProvider = Exclude<AIProviderId, "mock">;

const PROVIDERS: Array<{ id: ExternalProvider; label: string; defaultModel: string }> = [
  { id: "openai", label: "OpenAI", defaultModel: "gpt-4o-mini" },
  { id: "gemini", label: "Google Gemini", defaultModel: "gemini-2.5-flash" },
  { id: "anthropic", label: "Anthropic Claude", defaultModel: "claude-3-5-sonnet-latest" },
  { id: "custom", label: "自定义兼容接口 (DeepSeek / Qwen / GLM)", defaultModel: "deepseek-chat" },
];

export const OBSERVABILITY_PAGE_SIZE = 20;
export const OBSERVABILITY_DETAIL_EVENTS_LIMIT = 10;
export const OBSERVABILITY_SEARCH_DEBOUNCE_MS = 300;

export function isSchoolScopeRequiredError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? "");
  return /SCHOOL_SCOPE_REQUIRED|school scope|未绑定所属学校/i.test(msg);
}

export function resolveObservabilityDisplayScope(
  explicitScope: ObservabilityErrorScope | undefined,
  responseScope: ObservabilityErrorScope | undefined,
  groups: ObservabilityErrorGroup[] = [],
  hasBoundSchool?: boolean,
): ObservabilityErrorScope {
  if (explicitScope === "school" || explicitScope === "system" || explicitScope === "all") {
    return explicitScope;
  }
  if (responseScope === "school" || responseScope === "system" || responseScope === "all") {
    return responseScope;
  }
  if (hasBoundSchool === false) {
    return "system";
  }
  if (groups.length > 0 && groups.every((g) => !g.schoolId)) {
    return "system";
  }
  return "school";
}

export interface ObservabilityWorkbenchFilters {
  scope?: ObservabilityErrorScope;
  status: ObservabilityErrorGroupStatus | "all";
  source: "all" | "frontend" | "backend";
  role: "all" | "admin" | "teacher" | "student" | "parent" | "anonymous";
  releaseVersion: string;
  route: string;
  from: string;
  to: string;
  sortBy: "last_seen" | "count";
}

export function toOptionalIsoTimestamp(localDateTime: string): string | undefined {
  const trimmed = localDateTime.trim();
  if (!trimmed) return undefined;
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) return undefined;
  return parsed.toISOString();
}

export function buildObservabilityGroupsQuery(
  filters: ObservabilityWorkbenchFilters,
  page: number,
  pageSize = OBSERVABILITY_PAGE_SIZE,
): ObservabilityErrorGroupsQuery {
  const safePage = Math.max(1, Math.floor(page));
  const safeLimit = Math.max(1, Math.min(100, Math.floor(pageSize)));
  return {
    scope: filters.scope,
    status: filters.status,
    source: filters.source === "all" ? undefined : filters.source,
    role: filters.role === "all" ? undefined : filters.role,
    releaseVersion: filters.releaseVersion.trim() || undefined,
    route: filters.route.trim() || undefined,
    from: toOptionalIsoTimestamp(filters.from),
    to: toOptionalIsoTimestamp(filters.to),
    sortBy: filters.sortBy,
    limit: safeLimit,
    offset: (safePage - 1) * safeLimit,
  };
}

export function getPaginationMeta(total: number, page: number, pageSize: number) {
  const safeTotal = Math.max(0, Math.floor(total));
  const safeSize = Math.max(1, Math.floor(pageSize));
  const totalPages = Math.max(1, Math.ceil(safeTotal / safeSize));
  const currentPage = Math.min(Math.max(1, Math.floor(page)), totalPages);
  const startItem = safeTotal === 0 ? 0 : (currentPage - 1) * safeSize + 1;
  const endItem = Math.min(safeTotal, currentPage * safeSize);
  return {
    totalPages,
    currentPage,
    startItem,
    endItem,
    hasPrev: currentPage > 1,
    hasNext: currentPage < totalPages,
  };
}

export function extractComponentStackFromEvents(events: ObservabilityErrorEvent[]): string {
  for (const ev of events) {
    const raw = ev.metadata?.componentStack;
    if (typeof raw === "string" && raw.trim()) {
      return raw.trim();
    }
  }
  return "";
}

export function formatObservabilityStatusLabel(status?: ObservabilityErrorGroupStatus): string {
  switch (status) {
    case "resolved":
      return "已解决";
    case "ignored":
      return "已忽略";
    default:
      return "待处理";
  }
}

export function formatObservabilitySourceLabel(source?: string): string {
  const normalized = (source || "").toLowerCase();
  if (normalized === "frontend" || normalized === "client") return "前端";
  if (normalized === "backend" || normalized === "server") return "后端";
  return source || "未知";
}

const DEFAULT_FILTERS: ObservabilityWorkbenchFilters = {
  scope: undefined,
  status: "open",
  source: "all",
  role: "all",
  releaseVersion: "",
  route: "",
  from: "",
  to: "",
  sortBy: "last_seen",
};

interface AdminObservabilityWorkbenchProps {
  quotasCount: number;
  guardWrite: (actionLabel: string) => boolean;
  onOpenErrorsTotalChange: (total: number) => void;
}

function AdminObservabilityWorkbench({
  quotasCount,
  guardWrite,
  onOpenErrorsTotalChange,
}: AdminObservabilityWorkbenchProps) {
  const [subView, setSubView] = useState<"groups" | "events">("groups");

  // Filter state (text inputs debounced by 300ms)
  const [filters, setFilters] = useState<ObservabilityWorkbenchFilters>(DEFAULT_FILTERS);
  const [routeInput, setRouteInput] = useState("");
  const [releaseInput, setReleaseInput] = useState("");
  const [fromInput, setFromInput] = useState("");
  const [toInput, setToInput] = useState("");

  // Groups list state
  const [page, setPage] = useState(1);
  const [groups, setGroups] = useState<ObservabilityErrorGroup[]>([]);
  const [groupsTotal, setGroupsTotal] = useState(0);
  const [summary, setSummary] = useState<ObservabilityErrorGroupsSummary | null>(null);
  const [canAccessSystemScope, setCanAccessSystemScope] = useState(false);
  const [resolvedScope, setResolvedScope] = useState<ObservabilityErrorScope>("school");
  const [loadingGroups, setLoadingGroups] = useState(false);
  const [groupsError, setGroupsError] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);

  // Detail Sheet state
  const [activeGroupId, setActiveGroupId] = useState<string | null>(null);
  const [detail, setDetail] = useState<ObservabilityErrorGroupDetailResponse | null>(null);
  const [detailEventsPage, setDetailEventsPage] = useState(1);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);

  // Resolve confirmation dialog state
  const [resolveTarget, setResolveTarget] = useState<ObservabilityErrorGroup | null>(null);
  const [resolvedInReleaseInput, setResolvedInReleaseInput] = useState("");
  const [mutatingGroupId, setMutatingGroupId] = useState<string | null>(null);

  // Event lookup state (text inputs debounced by 300ms)
  const [eventRequestId, setEventRequestId] = useState("");
  const [eventIdQuery, setEventIdQuery] = useState("");
  const [eventSourceFilter, setEventSourceFilter] = useState<"all" | "frontend" | "backend">("all");
  const [eventReleaseFilter, setEventReleaseFilter] = useState("");
  const [debouncedEventFilters, setDebouncedEventFilters] = useState({
    requestId: "",
    eventId: "",
    releaseVersion: "",
  });
  const [eventsPage, setEventsPage] = useState(1);
  const [eventsList, setEventsList] = useState<ObservabilityErrorEvent[]>([]);
  const [eventsTotal, setEventsTotal] = useState(0);
  const [loadingEvents, setLoadingEvents] = useState(false);
  const [eventsError, setEventsError] = useState<string | null>(null);
  const [eventsSearched, setEventsSearched] = useState(false);
  const [eventsReloadNonce, setEventsReloadNonce] = useState(0);

  const openTotalSyncRef = useRef(onOpenErrorsTotalChange);
  openTotalSyncRef.current = onOpenErrorsTotalChange;

  // 300ms debounce for text & time range filters
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setFilters((prev) => {
        if (
          prev.route === routeInput &&
          prev.releaseVersion === releaseInput &&
          prev.from === fromInput &&
          prev.to === toInput
        ) {
          return prev;
        }
        return {
          ...prev,
          route: routeInput,
          releaseVersion: releaseInput,
          from: fromInput,
          to: toInput,
        };
      });
      setPage(1);
    }, OBSERVABILITY_SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [routeInput, releaseInput, fromInput, toInput]);

  // 300ms debounce for event lookup text inputs
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedEventFilters((prev) => {
        if (
          prev.requestId === eventRequestId &&
          prev.eventId === eventIdQuery &&
          prev.releaseVersion === eventReleaseFilter
        ) {
          return prev;
        }
        return {
          requestId: eventRequestId,
          eventId: eventIdQuery,
          releaseVersion: eventReleaseFilter,
        };
      });
      setEventsPage(1);
    }, OBSERVABILITY_SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [eventRequestId, eventIdQuery, eventReleaseFilter]);

  // Fetch paginated error groups
  useEffect(() => {
    const controller = new AbortController();
    setLoadingGroups(true);
    setGroupsError(null);

    const query = buildObservabilityGroupsQuery(filters, page, OBSERVABILITY_PAGE_SIZE);
    fetchObservabilityErrorGroupsApi(query, controller.signal)
      .then((res) => {
        const nextGroups = res.groups ?? [];
        setGroups(nextGroups);
        setGroupsTotal(res.total ?? 0);
        setSummary(res.summary ?? null);
        setCanAccessSystemScope(Boolean(res.canAccessSystemScope));
        const responseScope = (res as { scope?: ObservabilityErrorScope }).scope;
        setResolvedScope(
          resolveObservabilityDisplayScope(filters.scope, responseScope, nextGroups),
        );

        const isDefaultOpenOverview =
          filters.status === "open" &&
          filters.source === "all" &&
          filters.role === "all" &&
          !filters.route.trim() &&
          !filters.releaseVersion.trim() &&
          !filters.from.trim() &&
          !filters.to.trim();
        if (isDefaultOpenOverview) {
          openTotalSyncRef.current(res.total ?? 0);
        }
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        const msg = err instanceof Error ? err.message : "加载运行异常分组失败";
        // Pure platform super-admin without a bound school: gracefully switch to system scope
        if (filters.scope !== "system" && isSchoolScopeRequiredError(err)) {
          setResolvedScope("system");
          setFilters((prev) => ({ ...prev, scope: "system" }));
          return;
        }
        setGroupsError(msg);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoadingGroups(false);
      });

    return () => controller.abort();
  }, [filters, page, reloadNonce]);

  // Fetch group detail & paginated sampled events when Sheet is open
  useEffect(() => {
    if (!activeGroupId) {
      setDetail(null);
      setDetailError(null);
      return;
    }
    const controller = new AbortController();
    setLoadingDetail(true);
    setDetailError(null);
    const offset = (detailEventsPage - 1) * OBSERVABILITY_DETAIL_EVENTS_LIMIT;

    fetchObservabilityErrorGroupDetailApi(
      activeGroupId,
      OBSERVABILITY_DETAIL_EVENTS_LIMIT,
      controller.signal,
      offset,
    )
      .then((res) => {
        setDetail(res);
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        setDetailError(err instanceof Error ? err.message : "加载错误分组详情失败");
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoadingDetail(false);
      });

    return () => controller.abort();
  }, [activeGroupId, detailEventsPage, reloadNonce]);

  // Fetch event lookup results when on events sub-view
  useEffect(() => {
    if (subView !== "events") return;
    const controller = new AbortController();
    setLoadingEvents(true);
    setEventsError(null);

    const offset = (eventsPage - 1) * OBSERVABILITY_PAGE_SIZE;
    fetchObservabilityErrorEventsApi(
      {
        scope: filters.scope,
        eventId: debouncedEventFilters.eventId.trim() || undefined,
        requestId: debouncedEventFilters.requestId.trim() || undefined,
        source: eventSourceFilter === "all" ? undefined : eventSourceFilter,
        releaseVersion: debouncedEventFilters.releaseVersion.trim() || undefined,
        limit: OBSERVABILITY_PAGE_SIZE,
        offset,
      },
      controller.signal,
    )
      .then((res) => {
        setEventsList(res.events ?? []);
        setEventsTotal(res.total ?? 0);
        setEventsSearched(true);
        const responseScope = (res as { scope?: ObservabilityErrorScope }).scope;
        if (responseScope === "school" || responseScope === "system" || responseScope === "all") {
          setResolvedScope(responseScope);
        }
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        if (filters.scope !== "system" && isSchoolScopeRequiredError(err)) {
          setResolvedScope("system");
          setFilters((prev) => ({ ...prev, scope: "system" }));
          return;
        }
        setEventsError(err instanceof Error ? err.message : "检索原始错误事件失败");
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoadingEvents(false);
      });

    return () => controller.abort();
  }, [
    subView,
    filters.scope,
    debouncedEventFilters,
    eventSourceFilter,
    eventsPage,
    eventsReloadNonce,
  ]);

  const openGroupDetail = useCallback((groupId: string) => {
    setActiveGroupId(groupId);
    setDetailEventsPage(1);
  }, []);

  const refreshOpenErrorsKpi = useCallback(async (scope?: ObservabilityErrorScope) => {
    try {
      const res = await fetchObservabilityErrorGroupsApi({
        scope,
        status: "open",
        limit: 1,
        offset: 0,
      });
      openTotalSyncRef.current(res.total ?? 0);
    } catch {
      // ignore background KPI refresh errors
    }
  }, []);

  const handleStatusTransition = useCallback(
    async (
      group: ObservabilityErrorGroup,
      nextStatus: ObservabilityErrorGroupStatus,
      resolvedInRelease?: string,
    ) => {
      const label = formatObservabilityStatusLabel(nextStatus);
      if (!guardWrite(`将错误分组标记为「${label}」`)) return;
      setMutatingGroupId(group.id);
      try {
        const res = await updateObservabilityErrorGroupStatusApi(group.id, {
          status: nextStatus,
          resolvedInRelease: resolvedInRelease?.trim() || undefined,
        });
        toast.success(`已将「${group.errorType}」更新为${label}`);
        if (detail && detail.group.id === group.id) {
          setDetail({ ...detail, group: res.group });
        }
        setReloadNonce((n) => n + 1);
        void refreshOpenErrorsKpi(filters.scope);
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "更新错误分组状态失败");
      } finally {
        setMutatingGroupId(null);
      }
    },
    [detail, filters.scope, guardWrite, refreshOpenErrorsKpi],
  );

  const handleConfirmResolve = async () => {
    if (!resolveTarget) return;
    const target = resolveTarget;
    const release = resolvedInReleaseInput.trim();
    setResolveTarget(null);
    await handleStatusTransition(target, "resolved", release);
  };

  const handleResetFilters = () => {
    setFilters((prev) => ({
      ...DEFAULT_FILTERS,
      scope: prev.scope,
    }));
    setRouteInput("");
    setReleaseInput("");
    setFromInput("");
    setToInput("");
    setPage(1);
  };

  const handleCopyText = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(`已复制${label}`);
    } catch {
      toast.error(`复制${label}失败`);
    }
  };

  const groupsPagination = useMemo(
    () => getPaginationMeta(groupsTotal, page, OBSERVABILITY_PAGE_SIZE),
    [groupsTotal, page],
  );
  const eventsPagination = useMemo(
    () => getPaginationMeta(eventsTotal, eventsPage, OBSERVABILITY_PAGE_SIZE),
    [eventsTotal, eventsPage],
  );
  const detailEventsPagination = useMemo(
    () =>
      getPaginationMeta(
        detail?.eventsTotal ?? detail?.events.length ?? 0,
        detailEventsPage,
        OBSERVABILITY_DETAIL_EVENTS_LIMIT,
      ),
    [detail, detailEventsPage],
  );
  const componentStack = useMemo(
    () => extractComponentStackFromEvents(detail?.events ?? []),
    [detail],
  );

  return (
    <div className="space-y-4" data-testid="admin-observability-workbench">
      {/* 真实聚合统计 KPI */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <IndexCard seed="obs-kpi-groups" hole>
          <IndexCardHeader className="pb-1">
            <IndexCardTitle className="text-xs text-ink-muted">当前筛选分组总数</IndexCardTitle>
          </IndexCardHeader>
          <IndexCardContent className="font-hand text-2xl font-bold tabular-nums text-ink">
            {summary?.totalGroups ?? groupsTotal}
          </IndexCardContent>
        </IndexCard>

        <IndexCard seed="obs-kpi-occurrences" hole>
          <IndexCardHeader className="pb-1">
            <IndexCardTitle className="text-xs text-ink-muted">累计触发次数</IndexCardTitle>
          </IndexCardHeader>
          <IndexCardContent className="font-hand text-2xl font-bold tabular-nums text-ink">
            {summary?.totalOccurrences ?? 0}
          </IndexCardContent>
        </IndexCard>

        <IndexCard seed="obs-kpi-split" hole>
          <IndexCardHeader className="pb-1">
            <IndexCardTitle className="text-xs text-ink-muted">前端 / 后端分组</IndexCardTitle>
          </IndexCardHeader>
          <IndexCardContent className="font-hand text-2xl font-bold tabular-nums text-ink">
            {summary?.frontendGroups ?? 0} / {summary?.backendGroups ?? 0}
          </IndexCardContent>
        </IndexCard>

        <IndexCard seed="obs-kpi-release" hole>
          <IndexCardHeader className="pb-1">
            <IndexCardTitle className="text-xs text-ink-muted">最新异常版本</IndexCardTitle>
          </IndexCardHeader>
          <IndexCardContent className="truncate font-mono text-sm font-semibold text-ink">
            {summary?.latestRelease || "—"}
          </IndexCardContent>
        </IndexCard>
      </div>

      <Paper stock="ledger" rules="ledger" seed="admin-diag-paper" className="space-y-4 p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="font-hand text-xl font-bold text-ink">管理员可观测性处置工作台</h3>
            <p className="text-xs text-ink-muted">
              生效 AI 配额策略 {quotasCount} 条 · 支持多维筛选、堆栈抽屉排查、状态闭环与全链路事件追踪
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {canAccessSystemScope ? (
              <Select
                value={filters.scope ?? resolvedScope}
                onValueChange={(v) => {
                  const nextScope = v as ObservabilityErrorScope;
                  setResolvedScope(nextScope);
                  setFilters((prev) => ({
                    ...prev,
                    scope: nextScope,
                  }));
                  setPage(1);
                  setEventsPage(1);
                }}
              >
                <SelectTrigger className="w-40" aria-label="诊断范围">
                  <SelectValue placeholder="选择范围" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="school">本校范围</SelectItem>
                  <SelectItem value="system">系统与认证前</SelectItem>
                  <SelectItem value="all">全部范围</SelectItem>
                </SelectContent>
              </Select>
            ) : null}

            <div className="inline-flex items-center gap-1 rounded-md border border-dashed border-line p-0.5">
              <Button
                type="button"
                size="sm"
                variant={subView === "groups" ? "secondary" : "ghost"}
                onClick={() => setSubView("groups")}
              >
                错误分组处置
              </Button>
              <Button
                type="button"
                size="sm"
                variant={subView === "events" ? "secondary" : "ghost"}
                onClick={() => setSubView("events")}
              >
                事件追踪检索
              </Button>
            </div>
          </div>
        </div>

        <Separator />

        {subView === "groups" ? (
          <div className="space-y-4">
            {/* 多维筛选工具栏 */}
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
              <Select
                value={filters.status}
                onValueChange={(v) => {
                  setFilters((prev) => ({
                    ...prev,
                    status: v as ObservabilityWorkbenchFilters["status"],
                  }));
                  setPage(1);
                }}
              >
                <SelectTrigger aria-label="按状态筛选">
                  <SelectValue placeholder="状态" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="open">待处理 (open)</SelectItem>
                  <SelectItem value="resolved">已解决 (resolved)</SelectItem>
                  <SelectItem value="ignored">已忽略 (ignored)</SelectItem>
                  <SelectItem value="all">全部状态</SelectItem>
                </SelectContent>
              </Select>

              <Select
                value={filters.source}
                onValueChange={(v) => {
                  setFilters((prev) => ({
                    ...prev,
                    source: v as ObservabilityWorkbenchFilters["source"],
                  }));
                  setPage(1);
                }}
              >
                <SelectTrigger aria-label="按来源筛选">
                  <SelectValue placeholder="来源" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">全部来源</SelectItem>
                  <SelectItem value="frontend">前端 (frontend)</SelectItem>
                  <SelectItem value="backend">后端 (backend)</SelectItem>
                </SelectContent>
              </Select>

              <Select
                value={filters.role}
                onValueChange={(v) => {
                  setFilters((prev) => ({
                    ...prev,
                    role: v as ObservabilityWorkbenchFilters["role"],
                  }));
                  setPage(1);
                }}
              >
                <SelectTrigger aria-label="按角色筛选">
                  <SelectValue placeholder="影响角色" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">全部角色</SelectItem>
                  <SelectItem value="admin">管理员 (admin)</SelectItem>
                  <SelectItem value="teacher">教师 (teacher)</SelectItem>
                  <SelectItem value="student">学生 (student)</SelectItem>
                  <SelectItem value="parent">家长 (parent)</SelectItem>
                  <SelectItem value="anonymous">匿名/认证前 (anonymous)</SelectItem>
                </SelectContent>
              </Select>

              <Select
                value={filters.sortBy}
                onValueChange={(v) => {
                  setFilters((prev) => ({
                    ...prev,
                    sortBy: v as ObservabilityWorkbenchFilters["sortBy"],
                  }));
                  setPage(1);
                }}
              >
                <SelectTrigger aria-label="排序方式">
                  <SelectValue placeholder="排序" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="last_seen">按最近发生排序</SelectItem>
                  <SelectItem value="count">按触发次数排序</SelectItem>
                </SelectContent>
              </Select>

              <Input
                value={routeInput}
                onChange={(e) => setRouteInput(e.target.value)}
                placeholder="路由关键词（如 /api/classes）"
                aria-label="路由关键词"
              />
              <Input
                value={releaseInput}
                onChange={(e) => setReleaseInput(e.target.value)}
                placeholder="发布版本（如 v1.2.0）"
                aria-label="发布版本"
              />
              <Input
                type="datetime-local"
                value={fromInput}
                onChange={(e) => setFromInput(e.target.value)}
                aria-label="起始时间"
              />
              <Input
                type="datetime-local"
                value={toInput}
                onChange={(e) => setToInput(e.target.value)}
                aria-label="结束时间"
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-ink-muted">
              <span>
                显示第 {groupsPagination.startItem}–{groupsPagination.endItem} 条，共{" "}
                <strong className="font-mono text-ink">{groupsTotal}</strong> 条错误分组
              </span>
              <div className="flex items-center gap-2">
                <Button type="button" size="sm" variant="outline" onClick={handleResetFilters}>
                  重置筛选
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={loadingGroups}
                  onClick={() => setReloadNonce((n) => n + 1)}
                >
                  <RefreshCw className="size-3.5" />
                  <span>{loadingGroups ? "加载中..." : "刷新"}</span>
                </Button>
              </div>
            </div>

            {groupsError ? (
              <Paper stock="slip" edge="cut" tilt={false} seed="obs-groups-error" className="p-4 text-sm text-red">
                加载错误分组失败：{groupsError}
              </Paper>
            ) : groups.length === 0 && !loadingGroups ? (
              <Empty seed="obs-groups-empty">
                <EmptyHeader>
                  <EmptyMedia doodle="key" size={56} />
                  <EmptyTitle>当前筛选条件下无运行异常</EmptyTitle>
                  <EmptyDescription>系统运行平稳，或可尝试放宽状态/时间/版本筛选条件。</EmptyDescription>
                </EmptyHeader>
              </Empty>
            ) : (
              <ScrollCueContainer direction="horizontal">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>状态</TableHead>
                      <TableHead>来源与类型</TableHead>
                      <TableHead>异常摘要与路由</TableHead>
                      <TableHead className="text-right">次数</TableHead>
                      <TableHead>最近发生</TableHead>
                      <TableHead className="text-right">处置操作</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {groups.map((g) => {
                      const status = g.status ?? "open";
                      const busy = mutatingGroupId === g.id;
                      return (
                        <TableRow
                          key={g.id}
                          className="cursor-pointer"
                          onClick={() => openGroupDetail(g.id)}
                        >
                          <TableCell>
                            <Badge
                              variant={
                                status === "resolved"
                                  ? "secondary"
                                  : status === "ignored"
                                    ? "outline"
                                    : "destructive"
                              }
                            >
                              {formatObservabilityStatusLabel(status)}
                            </Badge>
                          </TableCell>
                          <TableCell>
                            <div className="flex flex-col gap-1">
                              <div className="flex items-center gap-1.5">
                                <Badge variant="outline">
                                  {formatObservabilitySourceLabel(g.source)}
                                </Badge>
                                {g.statusCode ? (
                                  <Badge variant="outline" className="font-mono tabular-nums">
                                    HTTP {g.statusCode}
                                  </Badge>
                                ) : null}
                              </div>
                              <span className="font-mono text-xs font-semibold text-ink">
                                {g.errorType}
                              </span>
                            </div>
                          </TableCell>
                          <TableCell className="max-w-md">
                            <p className="truncate font-mono text-xs text-ink">
                              {g.sampleMessage || g.normalizedMessage}
                            </p>
                            <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-ink-muted">
                              <span className="truncate font-mono">{g.route || "/"}</span>
                              {g.releaseVersion ? (
                                <span className="font-mono">@{g.releaseVersion}</span>
                              ) : null}
                              {g.schoolId === "" ? <Badge variant="outline">系统级</Badge> : null}
                            </div>
                          </TableCell>
                          <TableCell className="text-right font-mono text-xs font-bold tabular-nums text-ink">
                            {g.occurrenceCount}
                          </TableCell>
                          <TableCell className="whitespace-nowrap text-xs text-ink-muted">
                            {formatShortDate(g.lastSeenAt)}
                          </TableCell>
                          <TableCell
                            className="text-right"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <div className="flex items-center justify-end gap-1">
                              <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                onClick={() => openGroupDetail(g.id)}
                                title="查看详情与堆栈"
                              >
                                <Eye className="size-3.5" />
                                <span>详情</span>
                              </Button>
                              {status !== "resolved" ? (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  disabled={busy}
                                  onClick={() => {
                                    setResolveTarget(g);
                                    setResolvedInReleaseInput(g.releaseVersion || "");
                                  }}
                                >
                                  <CheckCircle2 className="size-3.5" />
                                  <span>解决</span>
                                </Button>
                              ) : null}
                              {status !== "ignored" ? (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="ghost"
                                  disabled={busy}
                                  onClick={() => void handleStatusTransition(g, "ignored")}
                                >
                                  <EyeOff className="size-3.5" />
                                  <span>忽略</span>
                                </Button>
                              ) : null}
                              {status !== "open" ? (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  disabled={busy}
                                  onClick={() => void handleStatusTransition(g, "open")}
                                >
                                  <RotateCcw className="size-3.5" />
                                  <span>重开</span>
                                </Button>
                              ) : null}
                            </div>
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </ScrollCueContainer>
            )}

            {/* 分页条 */}
            {groupsTotal > OBSERVABILITY_PAGE_SIZE ? (
              <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
                <span className="text-xs text-ink-muted tabular-nums">
                  第 {groupsPagination.currentPage} / {groupsPagination.totalPages} 页
                </span>
                <Pagination className="mx-0 w-auto justify-end">
                  <PaginationContent>
                    <PaginationItem>
                      <PaginationPrevious
                        href="#obs-prev"
                        disabled={!groupsPagination.hasPrev}
                        onClick={(e) => {
                          e.preventDefault();
                          if (groupsPagination.hasPrev) setPage((p) => Math.max(1, p - 1));
                        }}
                      />
                    </PaginationItem>
                    <PaginationItem>
                      <PaginationNext
                        href="#obs-next"
                        disabled={!groupsPagination.hasNext}
                        onClick={(e) => {
                          e.preventDefault();
                          if (groupsPagination.hasNext) {
                            setPage((p) => Math.min(groupsPagination.totalPages, p + 1));
                          }
                        }}
                      />
                    </PaginationItem>
                  </PaginationContent>
                </Pagination>
              </div>
            ) : null}
          </div>
        ) : (
          /* 事件追踪检索子视图（按 requestId / eventId 反查全链路日志） */
          <div className="space-y-4" data-testid="admin-observability-events-view">
            <form
              className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-5"
              onSubmit={(e) => {
                e.preventDefault();
                setDebouncedEventFilters({
                  requestId: eventRequestId,
                  eventId: eventIdQuery,
                  releaseVersion: eventReleaseFilter,
                });
                setEventsPage(1);
                setEventsReloadNonce((n) => n + 1);
              }}
            >
              <Input
                value={eventRequestId}
                onChange={(e) => setEventRequestId(e.target.value)}
                placeholder="按 requestId 检索全链路日志"
                aria-label="requestId"
              />
              <Input
                value={eventIdQuery}
                onChange={(e) => setEventIdQuery(e.target.value)}
                placeholder="按前端 eventId 精准反查"
                aria-label="eventId"
              />
              <Select
                value={eventSourceFilter}
                onValueChange={(v) => {
                  setEventSourceFilter(v as "all" | "frontend" | "backend");
                  setEventsPage(1);
                }}
              >
                <SelectTrigger aria-label="事件来源">
                  <SelectValue placeholder="来源" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">全部来源</SelectItem>
                  <SelectItem value="frontend">前端</SelectItem>
                  <SelectItem value="backend">后端</SelectItem>
                </SelectContent>
              </Select>
              <Input
                value={eventReleaseFilter}
                onChange={(e) => setEventReleaseFilter(e.target.value)}
                placeholder="发布版本（选填）"
                aria-label="事件发布版本"
              />
              <Button type="submit" size="sm" disabled={loadingEvents}>
                <Search className="size-3.5" />
                <span>{loadingEvents ? "检索中..." : "检索事件"}</span>
              </Button>
            </form>

            {eventsError ? (
              <Paper stock="slip" edge="cut" tilt={false} seed="obs-events-error" className="p-4 text-sm text-red">
                事件检索失败：{eventsError}
              </Paper>
            ) : eventsList.length === 0 && eventsSearched && !loadingEvents ? (
              <Empty seed="obs-events-empty">
                <EmptyHeader>
                  <EmptyMedia doodle="light-bulb" size={56} />
                  <EmptyTitle>未找到匹配的错误事件</EmptyTitle>
                  <EmptyDescription>请检查 requestId / eventId 拼写或切换诊断范围后重试。</EmptyDescription>
                </EmptyHeader>
              </Empty>
            ) : (
              <ScrollCueContainer direction="horizontal">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>追踪号 (eventId / requestId)</TableHead>
                      <TableHead>来源 / 状态</TableHead>
                      <TableHead>路由与摘要</TableHead>
                      <TableHead>角色</TableHead>
                      <TableHead>发生时间</TableHead>
                      <TableHead className="text-right">所属分组</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {eventsList.map((ev) => (
                      <TableRow key={ev.id}>
                        <TableCell className="font-mono text-xs text-ink">
                          {ev.requestId ? <div>req: {ev.requestId}</div> : null}
                          {ev.eventId ? <div className="text-ink-muted">evt: {ev.eventId}</div> : null}
                          {!ev.requestId && !ev.eventId ? <span className="text-ink-muted">—</span> : null}
                        </TableCell>
                        <TableCell>
                          <div className="flex flex-wrap items-center gap-1">
                            <Badge variant="outline">{formatObservabilitySourceLabel(ev.source)}</Badge>
                            {ev.httpStatus ? (
                              <Badge variant="outline" className="font-mono tabular-nums">
                                {ev.httpStatus}
                              </Badge>
                            ) : null}
                          </div>
                        </TableCell>
                        <TableCell className="max-w-md">
                          <p className="truncate font-mono text-xs text-ink">{ev.message}</p>
                          <p className="truncate font-mono text-xs text-ink-muted">
                            {ev.route || "/"} {ev.releaseVersion ? `@${ev.releaseVersion}` : ""}
                          </p>
                        </TableCell>
                        <TableCell>
                          <Badge variant="outline">{ev.role || "anonymous"}</Badge>
                        </TableCell>
                        <TableCell className="whitespace-nowrap text-xs text-ink-muted">
                          {formatShortDate(ev.createdAt)}
                        </TableCell>
                        <TableCell className="text-right">
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() => openGroupDetail(ev.groupId)}
                          >
                            <ExternalLink className="size-3.5" />
                            <span>查看分组</span>
                          </Button>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </ScrollCueContainer>
            )}

            {eventsTotal > OBSERVABILITY_PAGE_SIZE ? (
              <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
                <span className="text-xs text-ink-muted tabular-nums">
                  共 {eventsTotal} 条 · 第 {eventsPagination.currentPage} / {eventsPagination.totalPages} 页
                </span>
                <Pagination className="mx-0 w-auto justify-end">
                  <PaginationContent>
                    <PaginationItem>
                      <PaginationPrevious
                        href="#ev-prev"
                        disabled={!eventsPagination.hasPrev}
                        onClick={(e) => {
                          e.preventDefault();
                          if (eventsPagination.hasPrev) setEventsPage((p) => Math.max(1, p - 1));
                        }}
                      />
                    </PaginationItem>
                    <PaginationItem>
                      <PaginationNext
                        href="#ev-next"
                        disabled={!eventsPagination.hasNext}
                        onClick={(e) => {
                          e.preventDefault();
                          if (eventsPagination.hasNext) {
                            setEventsPage((p) => Math.min(eventsPagination.totalPages, p + 1));
                          }
                        }}
                      />
                    </PaginationItem>
                  </PaginationContent>
                </Pagination>
              </div>
            ) : null}
          </div>
        )}
      </Paper>

      {/* 错误分组详情与堆栈样本抽屉 (Looseleaf Sheet) */}
      <Sheet
        open={Boolean(activeGroupId)}
        onOpenChange={(open) => {
          if (!open) setActiveGroupId(null);
        }}
      >
        <SheetContent side="right" seed="obs-detail-sheet" className="w-full p-0 sm:max-w-2xl">
          <ScrollArea className="h-full">
            <div className="space-y-5 p-5">
              <SheetHeader className="p-0">
                <div className="flex flex-wrap items-center gap-2">
                  <SheetTitle className="font-hand text-xl">
                    {detail?.group.errorType || "错误分组详情"}
                  </SheetTitle>
                  {detail?.group ? (
                    <Stamp
                      text={formatObservabilityStatusLabel(detail.group.status)}
                      shape="rect"
                      ink={
                        detail.group.status === "resolved"
                          ? "green"
                          : detail.group.status === "ignored"
                            ? "ink"
                            : "red"
                      }
                      w={68}
                      h={24}
                      tilt={-2}
                      seed={`obs-stamp-${detail.group.id}`}
                    />
                  ) : null}
                </div>
                <SheetDescription className="font-mono text-xs">
                  {detail?.group.sampleMessage || detail?.group.normalizedMessage || "正在加载异常明细..."}
                </SheetDescription>
              </SheetHeader>

              {loadingDetail && !detail ? (
                <p className="text-sm text-ink-muted">正在加载分组详情与采样事件...</p>
              ) : detailError ? (
                <Paper stock="slip" edge="cut" tilt={false} seed="obs-detail-err" className="p-4 text-sm text-red">
                  {detailError}
                </Paper>
              ) : detail ? (
                <>
                  {/* 元信息卡片 */}
                  <Paper stock="slip" edge="cut" tilt={false} seed={`obs-meta-${detail.group.id}`} className="space-y-2 p-4 text-xs">
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      <div>
                        <span className="text-ink-muted">来源：</span>
                        <Badge variant="outline">{formatObservabilitySourceLabel(detail.group.source)}</Badge>
                      </div>
                      <div>
                        <span className="text-ink-muted">累计次数：</span>
                        <strong className="font-mono tabular-nums text-ink">
                          {detail.group.occurrenceCount}
                        </strong>
                      </div>
                      <div>
                        <span className="text-ink-muted">路由：</span>
                        <span className="font-mono text-ink">{detail.group.route || "/"}</span>
                      </div>
                      <div>
                        <span className="text-ink-muted">发布版本：</span>
                        <span className="font-mono text-ink">{detail.group.releaseVersion || "—"}</span>
                      </div>
                      <div>
                        <span className="text-ink-muted">首次发生：</span>
                        <span>{formatShortDate(detail.group.firstSeenAt)}</span>
                      </div>
                      <div>
                        <span className="text-ink-muted">最近发生：</span>
                        <span>{formatShortDate(detail.group.lastSeenAt)}</span>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 pt-1">
                      <span className="text-ink-muted">受影响角色：</span>
                      {(detail.group.affectedRoles ?? []).length > 0 ? (
                        detail.group.affectedRoles.map((r) => (
                          <Badge key={r} variant="secondary">
                            {r}
                          </Badge>
                        ))
                      ) : (
                        <span className="text-ink-muted">—</span>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                      <span className="truncate font-mono text-xs text-ink-muted">
                        Fingerprint: {detail.group.fingerprint}
                      </span>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={() => void handleCopyText(detail.group.fingerprint, "错误指纹")}
                      >
                        <Copy className="size-3.5" />
                        <span>复制指纹</span>
                      </Button>
                    </div>

                    {detail.group.resolvedAt || detail.group.resolvedInRelease ? (
                      <div className="border-t border-dashed border-line pt-2 text-xs text-ink-muted">
                        处置记录：{detail.group.resolvedBy || "管理员"} ·{" "}
                        {detail.group.resolvedAt ? formatShortDate(detail.group.resolvedAt) : ""}
                        {detail.group.resolvedInRelease
                          ? ` · 修复版本 ${detail.group.resolvedInRelease}`
                          : ""}
                      </div>
                    ) : null}
                  </Paper>

                  {/* 状态流转按钮 */}
                  <div className="flex flex-wrap items-center gap-2">
                    {detail.group.status !== "resolved" ? (
                      <Button
                        type="button"
                        size="sm"
                        disabled={mutatingGroupId === detail.group.id}
                        onClick={() => {
                          setResolveTarget(detail.group);
                          setResolvedInReleaseInput(detail.group.releaseVersion || "");
                        }}
                      >
                        <CheckCircle2 className="size-3.5" />
                        <span>标记已解决</span>
                      </Button>
                    ) : null}
                    {detail.group.status !== "ignored" ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={mutatingGroupId === detail.group.id}
                        onClick={() => void handleStatusTransition(detail.group, "ignored")}
                      >
                        <EyeOff className="size-3.5" />
                        <span>忽略此分组</span>
                      </Button>
                    ) : null}
                    {detail.group.status !== "open" ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={mutatingGroupId === detail.group.id}
                        onClick={() => void handleStatusTransition(detail.group, "open")}
                      >
                        <RotateCcw className="size-3.5" />
                        <span>重新打开</span>
                      </Button>
                    ) : null}
                  </div>

                  {/* 堆栈样本 */}
                  <div className="space-y-2">
                    <h4 className="font-hand text-base font-bold text-ink">堆栈样本 (sampleStack)</h4>
                    {detail.group.sampleStack ? (
                      <CodeBlock
                        code={detail.group.sampleStack}
                        filename="sampleStack.log"
                        tone="paper"
                        tape={false}
                        wrap
                        copyable
                        seed={`obs-stack-${detail.group.id}`}
                      />
                    ) : (
                      <p className="text-xs text-ink-muted">该错误分组未采集到堆栈样本。</p>
                    )}
                  </div>

                  {/* React Component Stack */}
                  {componentStack ? (
                    <div className="space-y-2">
                      <h4 className="font-hand text-base font-bold text-ink">
                        组件树堆栈 (componentStack)
                      </h4>
                      <CodeBlock
                        code={componentStack}
                        filename="componentStack.txt"
                        tone="paper"
                        tape={false}
                        wrap
                        copyable
                        seed={`obs-comp-stack-${detail.group.id}`}
                      />
                    </div>
                  ) : null}

                  {/* 分页采样事件列表 */}
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <h4 className="font-hand text-base font-bold text-ink">
                        采样事件明细 ({detail.eventsTotal ?? detail.events.length})
                      </h4>
                      <span className="text-xs text-ink-muted tabular-nums">
                        第 {detailEventsPagination.currentPage} / {detailEventsPagination.totalPages} 页
                      </span>
                    </div>

                    {detail.events.length === 0 ? (
                      <p className="text-xs text-ink-muted">暂无采样事件记录。</p>
                    ) : (
                      <div className="space-y-2">
                        {detail.events.map((ev) => (
                          <Paper
                            key={ev.id}
                            stock="slip"
                            edge="cut"
                            tilt={false}
                            seed={`obs-ev-${ev.id}`}
                            className="space-y-1 p-3 text-xs"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <Badge variant="outline">{ev.role || "anonymous"}</Badge>
                                {ev.httpStatus ? (
                                  <Badge variant="outline" className="font-mono tabular-nums">
                                    HTTP {ev.httpStatus}
                                  </Badge>
                                ) : null}
                                {ev.releaseVersion ? (
                                  <span className="font-mono text-xs text-ink-muted">
                                    @{ev.releaseVersion}
                                  </span>
                                ) : null}
                              </div>
                              <span className="text-xs text-ink-muted">
                                {formatShortDate(ev.createdAt)}
                              </span>
                            </div>
                            <p className="font-mono text-xs text-ink">{ev.message}</p>
                            <div className="flex flex-wrap items-center gap-3 font-mono text-xs text-ink-muted">
                              <span>route: {ev.route || "/"}</span>
                              {ev.eventId ? <span>eventId: {ev.eventId}</span> : null}
                              {ev.requestId ? <span>requestId: {ev.requestId}</span> : null}
                            </div>
                          </Paper>
                        ))}
                      </div>
                    )}

                    {(detail.eventsTotal ?? 0) > OBSERVABILITY_DETAIL_EVENTS_LIMIT ? (
                      <div className="flex items-center justify-end gap-2 pt-1">
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={!detailEventsPagination.hasPrev || loadingDetail}
                          onClick={() => setDetailEventsPage((p) => Math.max(1, p - 1))}
                        >
                          上一页
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={!detailEventsPagination.hasNext || loadingDetail}
                          onClick={() =>
                            setDetailEventsPage((p) =>
                              Math.min(detailEventsPagination.totalPages, p + 1),
                            )
                          }
                        >
                          下一页
                        </Button>
                      </div>
                    ) : null}
                  </div>
                </>
              ) : null}
            </div>
          </ScrollArea>
        </SheetContent>
      </Sheet>

      {/* 标记已解决确认弹窗（可填修复版本号） */}
      <AlertDialog
        open={Boolean(resolveTarget)}
        onOpenChange={(open) => {
          if (!open) setResolveTarget(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>标记错误分组为「已解决」？</AlertDialogTitle>
            <AlertDialogDescription>
              将「{resolveTarget?.errorType}」标记为已解决并写入审计日志。若后续在新版本中再次出现，系统会自动重新打开该分组。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="grid gap-1.5 py-2">
            <Label htmlFor="obs-resolved-release">修复版本号 resolvedInRelease（选填）</Label>
            <Input
              id="obs-resolved-release"
              value={resolvedInReleaseInput}
              onChange={(e) => setResolvedInReleaseInput(e.target.value)}
              placeholder="例如 v1.2.4 或 git commit sha"
            />
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction onClick={() => void handleConfirmResolve()}>
              确认标记已解决
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

export function TeacherSystemSettingsView({
  userId,
  userRole,
}: TeacherSystemSettingsViewProps) {
  const { guardWrite } = useSandboxWriteGuard();
  const isAdmin = userRole === "admin";

  // Personal BYOK read-only summary (managed via global PersonalAISettingsDialog)
  const [personalByok, setPersonalByok] = useState(() => loadClientAISettings(userId));

  // School AI settings (Admin)
  const [schoolAI, setSchoolAI] = useState<SchoolAISettingsView | null>(null);
  const [schoolProvider, setSchoolProvider] = useState<ExternalProvider>("openai");
  const [schoolModel, setSchoolModel] = useState("gpt-4o-mini");
  const [schoolApiKey, setSchoolApiKey] = useState("");
  const [schoolBaseUrl, setSchoolBaseUrl] = useState("");
  const [savingSchoolAI, setSavingSchoolAI] = useState(false);

  // Recycle Bin
  const [recycleItems, setRecycleItems] = useState<RecycleBinItem[]>([]);
  const [deleteTarget, setDeleteTarget] = useState<RecycleBinItem | null>(null);

  // AI Governance & Diagnostics
  const [myQuota, setMyQuota] = useState<MyAIQuotaResponse | null>(null);
  const [usageReport, setUsageReport] = useState<AIUsageReport | null>(null);
  const [quotas, setQuotas] = useState<AIQuotaPolicy[]>([]);
  const [openErrorsTotal, setOpenErrorsTotal] = useState<number>(0);

  useEffect(() => {
    const refreshPersonalByok = () => {
      setPersonalByok(loadClientAISettings(userId));
    };
    refreshPersonalByok();
    window.addEventListener(AI_SETTINGS_UPDATED_EVENT, refreshPersonalByok);
    return () => {
      window.removeEventListener(AI_SETTINGS_UPDATED_EVENT, refreshPersonalByok);
    };
  }, [userId]);

  const loadSystemData = useCallback(async () => {
    const [binRes, quotaRes] = await Promise.allSettled([
      listRecycleBin("all"),
      fetchMyAIQuota(),
    ]);
    if (binRes.status === "fulfilled") setRecycleItems(binRes.value.items ?? []);
    if (quotaRes.status === "fulfilled") setMyQuota(quotaRes.value);

    if (isAdmin) {
      const [schRes, useRes, polRes, openErrRes] = await Promise.allSettled([
        fetchSchoolAISettings(),
        fetchAdminAIUsageSummary({}),
        fetchAdminAIQuotas(),
        fetchObservabilityErrorGroupsApi({ status: "open", limit: 1, offset: 0 }),
      ]);
      if (schRes.status === "fulfilled") {
        setSchoolAI(schRes.value);
        if (
          schRes.value.provider === "openai" ||
          schRes.value.provider === "gemini" ||
          schRes.value.provider === "anthropic" ||
          schRes.value.provider === "custom"
        ) {
          setSchoolProvider(schRes.value.provider);
        }
        if (schRes.value.model) setSchoolModel(schRes.value.model);
        if (schRes.value.baseUrl) setSchoolBaseUrl(schRes.value.baseUrl);
      }
      if (useRes.status === "fulfilled") setUsageReport(useRes.value);
      if (polRes.status === "fulfilled") setQuotas(polRes.value.policies ?? []);
      if (openErrRes.status === "fulfilled") {
        setOpenErrorsTotal(openErrRes.value.total ?? 0);
      }
    }
  }, [isAdmin]);

  useEffect(() => {
    void loadSystemData();
  }, [loadSystemData]);

  const activePersonalProvider: ExternalProvider =
    personalByok.activeProvider === "mock" ? "openai" : personalByok.activeProvider;
  const activePersonalConfig = personalByok.providers[activePersonalProvider];
  const activePersonalProviderLabel =
    BYOK_PROVIDERS.find((p) => p.id === activePersonalProvider)?.label ?? activePersonalProvider;
  const activePersonalModel =
    activePersonalConfig?.model?.trim() || getDefaultModelForProvider(activePersonalProvider);
  const personalByokConfigured = isBrowserConfigured(activePersonalProvider, personalByok);

  const handleSaveSchoolAI = async () => {
    if (!isAdmin || !guardWrite("保存学校级 AI 配置")) return;
    setSavingSchoolAI(true);
    try {
      const updated = await saveSchoolAISettings({
        provider: schoolProvider,
        model: schoolModel.trim(),
        apiKey: schoolApiKey.trim(),
        baseUrl: schoolBaseUrl.trim(),
        isEnabled: true,
      });
      setSchoolAI(updated);
      setSchoolApiKey("");
      toast.success("已加密保存学校级 AI 引擎配置");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "保存学校 AI 配置失败");
    } finally {
      setSavingSchoolAI(false);
    }
  };

  const handleTestSchoolAI = async () => {
    if (!isAdmin || !guardWrite("测试学校级 AI 连通性")) return;
    try {
      const res = await testSchoolAISettings({
        provider: schoolProvider,
        model: schoolModel.trim() || "gpt-4o-mini",
        apiKey: schoolApiKey.trim() || undefined,
        baseUrl: schoolBaseUrl.trim() || undefined,
      });
      if (res.ok) toast.success("学校级 AI 引擎连通正常");
      else toast.error(res.error || "连通性检测失败");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "检测失败");
    }
  };

  const handleRestoreRecycle = async (item: RecycleBinItem) => {
    if (!guardWrite("从回收站恢复项目")) return;
    try {
      await restoreRecycleBinItem(item.entityType, item.id);
      setRecycleItems((prev) => prev.filter((i) => !(i.id === item.id && i.entityType === item.entityType)));
      toast.success(`已恢复「${item.titleZh}」`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "恢复失败");
    }
  };

  const handlePermanentDelete = async () => {
    if (!deleteTarget || !guardWrite("彻底删除回收站项目")) return;
    try {
      await permanentDeleteRecycleBinItem(deleteTarget.entityType, deleteTarget.id);
      setRecycleItems((prev) =>
        prev.filter((i) => !(i.id === deleteTarget.id && i.entityType === deleteTarget.entityType)),
      );
      toast.success("已彻底删除该项目");
      setDeleteTarget(null);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "删除失败");
    }
  };

  const handlePurgeExpired = async () => {
    if (!guardWrite("清理回收站过期项目")) return;
    try {
      const res = await purgeExpiredRecycleBin();
      toast.success(`已清理 ${res.total ?? 0} 条过期记录`);
      await loadSystemData();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "清理失败");
    }
  };

  return (
    <div className="flex flex-col gap-6">
      <Paper stock="paper" rules="ruled" seed="system-header-paper" className="p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-hand text-2xl font-bold text-ink">回收站、AI 模型配置与治理中心</h2>
            <p className="text-xs text-ink-muted">
              管理个人与学校级 AI 密钥、恢复误删教案/作业/公告，以及查看配额与运行诊断
            </p>
          </div>
          <Stamp
            text={isAdmin ? "管理员" : "教师"}
            shape="rect"
            ink={isAdmin ? "red" : "ink-you"}
            w={74}
            h={26}
            tilt={-2}
            seed="sys-role-stamp"
          />
        </div>
      </Paper>

      <Tabs defaultValue={isAdmin ? "staff" : "ai-settings"} className="w-full">
        <TabsList className="w-full flex-wrap sm:w-auto">
          {isAdmin ? (
            <TabsTrigger value="staff" className="gap-1.5" data-testid="system-tab-staff">
              <Users className="size-4" />
              <span>教职工管理与开通交接</span>
            </TabsTrigger>
          ) : null}
          <TabsTrigger value="ai-settings" className="gap-1.5">
            <KeyRound className="size-4" />
            <span>个人模型密钥与学校 AI 配置</span>
          </TabsTrigger>
          <TabsTrigger value="recycle-bin" className="gap-1.5">
            <Trash2 className="size-4" />
            <span>回收站 ({recycleItems.length})</span>
          </TabsTrigger>
          <TabsTrigger value="governance" className="gap-1.5">
            <Activity className="size-4" />
            <span>AI 配额与系统诊断</span>
          </TabsTrigger>
        </TabsList>

        {isAdmin ? (
          <TabsContent value="staff" className="mt-4">
            <SchoolStaffManagementPanel currentUserId={userId} guardWrite={guardWrite} />
          </TabsContent>
        ) : null}

        {/* BYOK 与学校 AI 配置 */}
        <TabsContent value="ai-settings" className="mt-4">
          <div className={isAdmin ? "grid grid-cols-1 gap-6 lg:grid-cols-2" : "max-w-2xl"}>
            <Paper
              stock="paper"
              seed="byok-personal-paper"
              data-testid="teacher-personal-byok-summary"
              className="space-y-4 p-5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="flex items-center gap-1.5 font-hand text-lg font-bold text-ink">
                  <Bot className="size-5 text-ink-you" />
                  <span>个人模型密钥配置</span>
                </h3>
                <Badge variant={personalByokConfigured ? "secondary" : "outline"}>
                  {personalByokConfigured ? "已配置个人通道" : "未配置 · 使用学校通道"}
                </Badge>
              </div>
              <p className="text-xs leading-relaxed text-ink-muted">
                个人 AI 密钥已统一收口至全局配置弹窗，按当前账号隔离保存在本机浏览器中，不写入学校公共配置。
              </p>
              <div className="space-y-2 rounded-sm border border-line-soft bg-paper-shade/40 p-3.5 text-sm">
                <div className="flex items-center justify-between gap-3">
                  <span className="text-xs text-ink-muted">当前模型提供商</span>
                  <span className="font-hand font-bold text-ink">
                    {activePersonalProviderLabel}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-3">
                  <span className="text-xs text-ink-muted">当前默认模型</span>
                  <span className="font-mono text-xs text-ink">{activePersonalModel}</span>
                </div>
                <div className="flex items-center justify-between gap-3">
                  <span className="text-xs text-ink-muted">个人 API Key</span>
                  <span className="text-xs text-ink">
                    {activePersonalConfig?.apiKey?.trim()
                      ? "已配置（仅存本机浏览器）"
                      : "未填写（自动使用学校默认 AI 通道）"}
                  </span>
                </div>
                {activePersonalProvider === "custom" && activePersonalConfig?.baseUrl?.trim() ? (
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-xs text-ink-muted">自定义 Base URL</span>
                    <span className="truncate font-mono text-xs text-ink">
                      {activePersonalConfig.baseUrl.trim()}
                    </span>
                  </div>
                ) : null}
                {myQuota ? (
                  <div className="flex items-center justify-between gap-3 border-t border-line-soft pt-2">
                    <span className="text-xs text-ink-muted">今日学校配额</span>
                    <span className="text-xs text-ink">
                      已用 {myQuota.todayPlatformTokens ?? 0} Tokens
                      {myQuota.unlimited ? " · 不限额" : ` / 上限 ${myQuota.dailyTokenLimit} Tokens`}
                    </span>
                  </div>
                ) : null}
              </div>
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <Button
                  type="button"
                  size="sm"
                  data-testid="teacher-manage-personal-ai-btn"
                  onClick={() => openAISettingsModal("personal")}
                >
                  <KeyRound className="size-3.5" />
                  <span>管理个人 AI 配置</span>
                </Button>
              </div>
            </Paper>

            {isAdmin ? (
              <Paper
                stock="paper"
                seed="school-ai-paper"
                data-testid="admin-school-ai-card"
                className="space-y-4 p-5"
              >
                <div className="flex items-center justify-between">
                  <h3 className="flex items-center gap-1.5 font-hand text-lg font-bold text-ink">
                    <ShieldAlert className="size-5 text-marker" />
                    <span>学校级 AI 引擎配置</span>
                  </h3>
                  <Badge variant={schoolAI?.configured ? "secondary" : "outline"}>
                    {schoolAI?.configured ? `已配置 (${schoolAI.keyHint || "加密"})` : "未配置"}
                  </Badge>
                </div>

                <div className="grid gap-3">
                  <div className="grid gap-1.5">
                    <Label>学校默认提供商</Label>
                    <Select
                      value={schoolProvider}
                      onValueChange={(v) => setSchoolProvider(v as Exclude<AIProviderId, "mock">)}
                    >
                      <SelectTrigger>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {PROVIDERS.map((p) => (
                          <SelectItem key={p.id} value={p.id}>{p.label}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="grid gap-1.5">
                    <Label htmlFor="sch-model">默认模型</Label>
                    <Input id="sch-model" value={schoolModel} onChange={(e) => setSchoolModel(e.target.value)} />
                  </div>
                  <div className="grid gap-1.5">
                    <Label htmlFor="sch-key">新 API Key（后端 AES 加密存储）</Label>
                    <Input
                      id="sch-key"
                      type="password"
                      value={schoolApiKey}
                      onChange={(e) => setSchoolApiKey(e.target.value)}
                      placeholder={schoolAI?.keyHint || "输入新的学校 API Key"}
                    />
                  </div>
                  <div className="grid gap-1.5">
                    <Label htmlFor="sch-url">Base URL（选填）</Label>
                    <Input
                      id="sch-url"
                      value={schoolBaseUrl}
                      onChange={(e) => setSchoolBaseUrl(e.target.value)}
                    />
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <Button type="button" size="sm" disabled={savingSchoolAI} onClick={() => void handleSaveSchoolAI()}>
                    {savingSchoolAI ? "保存中..." : "加密保存学校配置"}
                  </Button>
                  <Button type="button" size="sm" variant="outline" onClick={() => void handleTestSchoolAI()}>
                    测试学校连通性
                  </Button>
                </div>
              </Paper>
            ) : null}
          </div>
        </TabsContent>

        {/* 回收站 Table + AlertDialog */}
        <TabsContent value="recycle-bin" className="mt-4">
          <Paper stock="ledger" rules="ledger" seed="recycle-bin-paper" className="p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="font-hand text-xl font-bold text-ink">教务回收站</h3>
                <p className="text-xs text-ink-muted">误删的教案、作业、公告与附件均可一键恢复</p>
              </div>
              <Button type="button" size="sm" variant="outline" onClick={() => void handlePurgeExpired()}>
                清理过期项
              </Button>
            </div>
            <Separator className="my-4" />

            {recycleItems.length === 0 ? (
              <Empty seed="recycle-empty">
                <EmptyHeader>
                  <EmptyMedia doodle="leaf" size={56} />
                  <EmptyTitle>回收站空空如也</EmptyTitle>
                  <EmptyDescription>目前没有待恢复或待清理的删除项。</EmptyDescription>
                </EmptyHeader>
              </Empty>
            ) : (
              <ScrollCueContainer direction="horizontal">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>类型</TableHead>
                      <TableHead>名称</TableHead>
                      <TableHead>删除时间</TableHead>
                      <TableHead className="text-right">操作</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {recycleItems.map((item) => (
                      <TableRow key={`${item.entityType}-${item.id}`}>
                        <TableCell>
                          <Badge variant="outline">{item.entityType}</Badge>
                        </TableCell>
                        <TableCell className="font-hand font-bold text-ink">{item.titleZh}</TableCell>
                        <TableCell className="text-xs text-ink-muted">
                          {formatShortDate(item.deletedAt)}
                        </TableCell>
                        <TableCell className="text-right">
                          <div className="flex items-center justify-end gap-1.5">
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              onClick={() => void handleRestoreRecycle(item)}
                            >
                              <RotateCcw className="size-3.5" />
                              <span>恢复</span>
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              className="text-red"
                              onClick={() => setDeleteTarget(item)}
                            >
                              <Trash2 className="size-3.5" />
                              <span>彻底删除</span>
                            </Button>
                          </div>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </ScrollCueContainer>
            )}
          </Paper>
        </TabsContent>

        {/* AI 配额治理与管理员可观测性处置工作台 */}
        <TabsContent value="governance" className="mt-4 space-y-5">
          <div className={isAdmin ? "grid grid-cols-1 gap-4 md:grid-cols-3" : "grid grid-cols-1 gap-4 md:max-w-sm"}>
            <IndexCard seed="gov-my-quota" hole>
              <IndexCardHeader>
                <IndexCardTitle className="text-sm text-ink-muted">我的今日 AI 请求</IndexCardTitle>
              </IndexCardHeader>
              <IndexCardContent className="font-hand text-3xl font-bold tabular-nums text-ink">
                {myQuota?.todayPlatformTokens ?? 0} / {myQuota?.unlimited ? "∞" : (myQuota?.dailyTokenLimit ?? "∞")}
              </IndexCardContent>
            </IndexCard>

            {isAdmin ? (
              <>
                <IndexCard seed="gov-total-req" hole data-testid="admin-kpi-total-ai-requests">
                  <IndexCardHeader>
                    <IndexCardTitle className="text-sm text-ink-muted">全校周期 AI 调用</IndexCardTitle>
                  </IndexCardHeader>
                  <IndexCardContent className="font-hand text-3xl font-bold tabular-nums text-ink">
                    {usageReport?.summary?.totalRequests ?? 0}
                  </IndexCardContent>
                </IndexCard>

                <IndexCard seed="gov-open-errs" hole data-testid="admin-kpi-open-errors">
                  <IndexCardHeader>
                    <IndexCardTitle className="text-sm text-ink-muted">待排查运行异常</IndexCardTitle>
                  </IndexCardHeader>
                  <IndexCardContent className="font-hand text-3xl font-bold tabular-nums text-ink">
                    {openErrorsTotal}
                  </IndexCardContent>
                </IndexCard>
              </>
            ) : null}
          </div>

          <SchoolPlanAndQuotaPanel
            userRole={userRole}
            myQuota={myQuota}
            usageReport={usageReport}
            quotas={quotas}
            guardWrite={guardWrite}
            onRefreshParent={loadSystemData}
          />

          {isAdmin ? (
            <AdminObservabilityWorkbench
              quotasCount={quotas.length}
              guardWrite={guardWrite}
              onOpenErrorsTotalChange={setOpenErrorsTotal}
            />
          ) : null}
        </TabsContent>
      </Tabs>

      {/* 彻底删除确认 AlertDialog */}
      <AlertDialog open={Boolean(deleteTarget)} onOpenChange={(open) => !open && setDeleteTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>确认彻底删除该项目？</AlertDialogTitle>
            <AlertDialogDescription>
              彻底删除「{deleteTarget?.titleZh}」后将无法恢复，请谨慎确认。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction onClick={() => void handlePermanentDelete()}>
              确认彻底删除
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
