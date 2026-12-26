import {
  Activity,
  BarChart3,
  CheckCircle2,
  Coins,
  Cpu,
  Filter,
  Gauge,
  Info,
  KeyRound,
  Layers,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Trash2,
  Zap,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState, type SubmitEvent } from "react";
import { useI18n } from "../../i18n/context";
import {
  AI_QUOTA_ROLES,
  deleteAdminAIQuota,
  fetchAdminAIQuotas,
  fetchAdminAIUsageSummary,
  upsertAdminAIQuota,
  validateQuotaPolicyInput,
  type AIQuotaPolicy,
  type AIQuotaRole,
  type AIUsageReport,
} from "../../lib/ai-governance-api";
import { getLocalizedErrorInfo, type LocalizedErrorInfo } from "../../lib/errors";
import { useConfirm } from "../ui/ConfirmDialog";
import { EmptyState } from "../ui/EmptyState";
import { InlineErrorAlert } from "../ui/InlineErrorAlert";

export type GovernanceDatePreset = "today" | "7d" | "30d" | "custom";
type BreakdownTab = "endpoint" | "model" | "role";

export interface AdminAIGovernancePanelProps {
  isAdmin: boolean;
}

interface QuotaFormState {
  role: AIQuotaRole;
  dailyTokenLimit: string;
  rpmLimit: string;
  maxConcurrent: string;
  enabled: boolean;
}

function formatUtcDateYmd(date: Date): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, "0");
  const d = String(date.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function computeGovernanceDateRange(
  preset: Exclude<GovernanceDatePreset, "custom">,
  now: Date = new Date(),
): { from: string; to: string } {
  const to = formatUtcDateYmd(now);
  const offsetDays = preset === "today" ? 0 : preset === "7d" ? 6 : 29;
  const fromDate = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - offsetDays),
  );
  return { from: formatUtcDateYmd(fromDate), to };
}

function formatTokenCount(n: number): string {
  if (!Number.isFinite(n)) return "0";
  return Math.round(n).toLocaleString();
}

function formatPercent(ratio: number): string {
  if (!Number.isFinite(ratio) || ratio <= 0) return "0.0%";
  return `${(ratio * 100).toFixed(1)}%`;
}

export function formatCostMicros(micros?: number): string {
  if (typeof micros !== "number" || !Number.isFinite(micros) || micros <= 0) {
    return "$0.00";
  }
  const usd = micros / 1_000_000;
  if (usd < 0.01) {
    return `$${usd.toFixed(4)}`;
  }
  if (usd < 1) {
    return `$${usd.toFixed(3)}`;
  }
  return `$${usd.toFixed(2)}`;
}

export function AdminAIGovernancePanel({ isAdmin }: AdminAIGovernancePanelProps) {
  const { t } = useI18n();
  const confirm = useConfirm();
  const g = t.aiGovernance;

  const initialRange = useMemo(() => computeGovernanceDateRange("7d"), []);
  const [datePreset, setDatePreset] = useState<GovernanceDatePreset>("7d");
  const [fromDate, setFromDate] = useState<string>(initialRange.from);
  const [toDate, setToDate] = useState<string>(initialRange.to);
  const [roleFilter, setRoleFilter] = useState<string>("");
  const [modelFilter, setModelFilter] = useState<string>("");
  const [keySourceFilter, setKeySourceFilter] = useState<string>("");
  const [breakdownTab, setBreakdownTab] = useState<BreakdownTab>("endpoint");

  // Usage report state
  const [usageReport, setUsageReport] = useState<AIUsageReport | null>(null);
  const [usageLoading, setUsageLoading] = useState<boolean>(false);
  const [usageError, setUsageError] = useState<LocalizedErrorInfo | null>(null);

  // Quota policies state
  const [todayPlatformTokens, setTodayPlatformTokens] = useState<number>(0);
  const [policies, setPolicies] = useState<AIQuotaPolicy[]>([]);
  const [quotasLoading, setQuotasLoading] = useState<boolean>(false);
  const [quotasError, setQuotasError] = useState<LocalizedErrorInfo | null>(null);

  // Quota editor state
  const [editingForm, setEditingForm] = useState<QuotaFormState | null>(null);
  const [formValidationError, setFormValidationError] = useState<string | null>(null);
  const [quotaActionError, setQuotaActionError] = useState<LocalizedErrorInfo | null>(null);
  const [quotaNotice, setQuotaNotice] = useState<string | null>(null);
  const [savingPolicy, setSavingPolicy] = useState<boolean>(false);
  const [busyRole, setBusyRole] = useState<string | null>(null);

  const loadUsage = useCallback(
    async (signal?: AbortSignal) => {
      if (!isAdmin) return;
      setUsageLoading(true);
      setUsageError(null);
      try {
        const report = await fetchAdminAIUsageSummary(
          {
            from: fromDate || undefined,
            to: toDate || undefined,
            role: roleFilter || undefined,
            model: modelFilter.trim() || undefined,
            keySource: keySourceFilter || undefined,
          },
          signal,
        );
        if (signal?.aborted) return;
        setUsageReport(report);
      } catch (err) {
        if (signal?.aborted) return;
        setUsageError(getLocalizedErrorInfo(err, t, g.usageLoadFailed));
      } finally {
        if (!signal?.aborted) {
          setUsageLoading(false);
        }
      }
    },
    [isAdmin, fromDate, toDate, roleFilter, modelFilter, keySourceFilter, t, g.usageLoadFailed],
  );

  const loadQuotas = useCallback(
    async (signal?: AbortSignal) => {
      if (!isAdmin) return;
      setQuotasLoading(true);
      setQuotasError(null);
      try {
        const res = await fetchAdminAIQuotas(signal);
        if (signal?.aborted) return;
        setTodayPlatformTokens(res.todayPlatformTokens ?? 0);
        setPolicies(res.policies ?? []);
      } catch (err) {
        if (signal?.aborted) return;
        setQuotasError(getLocalizedErrorInfo(err, t, g.quotaLoadFailed));
      } finally {
        if (!signal?.aborted) {
          setQuotasLoading(false);
        }
      }
    },
    [isAdmin, t, g.quotaLoadFailed],
  );

  useEffect(() => {
    if (!isAdmin) return;
    const controller = new AbortController();
    void loadUsage(controller.signal);
    return () => controller.abort();
  }, [isAdmin, loadUsage]);

  useEffect(() => {
    if (!isAdmin) return;
    const controller = new AbortController();
    void loadQuotas(controller.signal);
    return () => controller.abort();
  }, [isAdmin, loadQuotas]);

  const policyByRole = useMemo(() => {
    const map = new Map<AIQuotaRole, AIQuotaPolicy>();
    for (const p of policies) {
      map.set(p.role, p);
    }
    return map;
  }, [policies]);

  const knownModels = useMemo(() => {
    const set = new Set<string>();
    for (const m of usageReport?.byModel ?? []) {
      if (m.model) set.add(m.model);
    }
    return Array.from(set);
  }, [usageReport]);

  if (!isAdmin) return null;

  const roleLabel = (role: string): string => {
    switch (role) {
      case "*":
        return g.quotaRoleAll;
      case "teacher":
        return g.quotaRoleTeacher;
      case "student":
        return g.quotaRoleStudent;
      case "parent":
        return g.quotaRoleParent;
      case "admin":
        return g.quotaRoleAdmin;
      default:
        return role;
    }
  };

  function applyPreset(preset: Exclude<GovernanceDatePreset, "custom">) {
    const next = computeGovernanceDateRange(preset);
    setDatePreset(preset);
    setFromDate(next.from);
    setToDate(next.to);
  }

  function handleResetFilters() {
    const next = computeGovernanceDateRange("7d");
    setDatePreset("7d");
    setFromDate(next.from);
    setToDate(next.to);
    setRoleFilter("");
    setModelFilter("");
    setKeySourceFilter("");
  }

  function openEditorForRole(role: AIQuotaRole) {
    const existing = policyByRole.get(role);
    setFormValidationError(null);
    setQuotaActionError(null);
    setQuotaNotice(null);
    setEditingForm({
      role,
      dailyTokenLimit: existing ? String(existing.dailyTokenLimit) : "0",
      rpmLimit: existing ? String(existing.rpmLimit) : "30",
      maxConcurrent: existing ? String(existing.maxConcurrent) : "4",
      enabled: existing ? existing.enabled : true,
    });
  }

  async function handleSavePolicy(e: SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!editingForm) return;
    setFormValidationError(null);
    setQuotaActionError(null);
    setQuotaNotice(null);

    const parsedDaily = Number(editingForm.dailyTokenLimit.trim());
    const parsedRpm = Number(editingForm.rpmLimit.trim());
    const parsedConcurrent = Number(editingForm.maxConcurrent.trim());

    const validationKey = validateQuotaPolicyInput({
      role: editingForm.role,
      dailyTokenLimit: parsedDaily,
      rpmLimit: parsedRpm,
      maxConcurrent: parsedConcurrent,
    });
    if (validationKey) {
      setFormValidationError(g[validationKey]);
      return;
    }

    setSavingPolicy(true);
    try {
      await upsertAdminAIQuota({
        role: editingForm.role,
        dailyTokenLimit: parsedDaily,
        rpmLimit: parsedRpm,
        maxConcurrent: parsedConcurrent,
        enabled: editingForm.enabled,
      });
      setEditingForm(null);
      setQuotaNotice(g.quotaSavedNotice);
      await loadQuotas();
    } catch (err) {
      setQuotaActionError(getLocalizedErrorInfo(err, t, g.quotaLoadFailed));
    } finally {
      setSavingPolicy(false);
    }
  }

  async function handleTogglePolicyEnabled(policy: AIQuotaPolicy) {
    setBusyRole(policy.role);
    setQuotaActionError(null);
    setQuotaNotice(null);
    try {
      await upsertAdminAIQuota({
        role: policy.role,
        dailyTokenLimit: policy.dailyTokenLimit,
        rpmLimit: policy.rpmLimit,
        maxConcurrent: policy.maxConcurrent,
        enabled: !policy.enabled,
      });
      setQuotaNotice(g.quotaSavedNotice);
      await loadQuotas();
    } catch (err) {
      setQuotaActionError(getLocalizedErrorInfo(err, t, g.quotaLoadFailed));
    } finally {
      setBusyRole(null);
    }
  }

  async function handleDeletePolicy(role: AIQuotaRole) {
    const ok = await confirm({
      title: g.quotaDeleteConfirmTitle,
      description: g.quotaDeleteConfirmDesc,
      variant: "danger",
    });
    if (!ok) return;

    setBusyRole(role);
    setQuotaActionError(null);
    setQuotaNotice(null);
    try {
      await deleteAdminAIQuota(role);
      if (editingForm?.role === role) {
        setEditingForm(null);
      }
      setQuotaNotice(g.quotaDeletedNotice);
      await loadQuotas();
    } catch (err) {
      setQuotaActionError(getLocalizedErrorInfo(err, t, g.quotaLoadFailed));
    } finally {
      setBusyRole(null);
    }
  }

  const summary = usageReport?.summary;
  const dailyTrend = usageReport?.dailyTrend ?? [];
  const maxDailyTokens = dailyTrend.reduce((acc, p) => Math.max(acc, p.totalTokens), 0);

  return (
    <div data-testid="admin-ai-governance-panel" className="space-y-4">
      {/* Header Banner */}
      <div className="rounded-2xl border border-[var(--role-border)] bg-[var(--role-primary)] p-5 text-white shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex min-w-0 flex-1 items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-white/15">
              <Gauge className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-base font-bold tracking-tight">{g.headerTitle}</h2>
                <span className="rounded-full bg-white/15 px-2.5 py-0.5 text-[11px] font-semibold">
                  {g.adminOnlyBadge}
                </span>
              </div>
              <p className="mt-1 text-xs text-white/85">{g.headerSubtitle}</p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="rounded-xl bg-white/12 px-3 py-1.5 text-right">
              <p className="text-[10px] text-white/80">{g.todaySchoolTokensLabel}</p>
              <p
                data-testid="governance-today-platform-tokens"
                className="text-sm font-bold tabular-nums"
              >
                {formatTokenCount(todayPlatformTokens)}
              </p>
            </div>
            <button
              type="button"
              data-testid="governance-refresh-btn"
              onClick={() => {
                void loadUsage();
                void loadQuotas();
              }}
              disabled={usageLoading || quotasLoading}
              className="inline-flex items-center gap-1.5 rounded-xl border border-white/25 bg-white/10 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-white/20 disabled:opacity-60"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${usageLoading || quotasLoading ? "animate-spin" : ""}`}
              />
              <span>{g.refreshBtn}</span>
            </button>
          </div>
        </div>
      </div>

      {/* Filters Card */}
      <div className="rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-4 shadow-2xs">
        <div className="flex flex-wrap items-center justify-between gap-2 pb-3">
          <div className="flex flex-wrap items-center gap-1.5">
            <Filter className="h-4 w-4 text-[var(--role-primary)]" />
            {(
              [
                ["today", g.filterPresetToday],
                ["7d", g.filterPreset7d],
                ["30d", g.filterPreset30d],
              ] as const
            ).map(([preset, label]) => (
              <button
                key={preset}
                type="button"
                data-testid={`governance-preset-${preset}`}
                onClick={() => applyPreset(preset)}
                className={`rounded-lg px-2.5 py-1 text-xs font-semibold transition ${
                  datePreset === preset
                    ? "bg-[var(--role-primary)] text-white shadow-2xs"
                    : "border border-[var(--surface-border)] bg-[var(--surface-canvas)] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={handleResetFilters}
            className="inline-flex items-center gap-1 rounded-lg border border-[var(--surface-border)] px-2.5 py-1 text-xs font-medium text-[var(--ink-secondary)] transition hover:bg-[var(--surface-hover)]"
          >
            <RotateCcw className="h-3 w-3" />
            <span>{g.filterResetBtn}</span>
          </button>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <label className="space-y-1">
            <span className="block text-[11px] font-medium text-[var(--ink-muted)]">
              {g.filterFromLabel}
            </span>
            <input
              type="date"
              data-testid="governance-filter-from"
              value={fromDate}
              onChange={(e) => {
                setDatePreset("custom");
                setFromDate(e.target.value);
              }}
              className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-canvas)] px-3 py-1.5 text-xs text-[var(--ink-primary)] focus:border-[var(--surface-border-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
            />
          </label>

          <label className="space-y-1">
            <span className="block text-[11px] font-medium text-[var(--ink-muted)]">
              {g.filterToLabel}
            </span>
            <input
              type="date"
              data-testid="governance-filter-to"
              value={toDate}
              onChange={(e) => {
                setDatePreset("custom");
                setToDate(e.target.value);
              }}
              className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-canvas)] px-3 py-1.5 text-xs text-[var(--ink-primary)] focus:border-[var(--surface-border-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
            />
          </label>

          <label className="space-y-1">
            <span className="block text-[11px] font-medium text-[var(--ink-muted)]">
              {g.filterRoleLabel}
            </span>
            <select
              data-testid="governance-filter-role"
              value={roleFilter}
              onChange={(e) => setRoleFilter(e.target.value)}
              className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-canvas)] px-3 py-1.5 text-xs text-[var(--ink-primary)] focus:border-[var(--surface-border-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
            >
              <option value="">{g.filterRoleAll}</option>
              <option value="teacher">{g.quotaRoleTeacher}</option>
              <option value="student">{g.quotaRoleStudent}</option>
              <option value="parent">{g.quotaRoleParent}</option>
              <option value="admin">{g.quotaRoleAdmin}</option>
            </select>
          </label>

          <label className="space-y-1">
            <span className="block text-[11px] font-medium text-[var(--ink-muted)]">
              {g.filterModelLabel}
            </span>
            <input
              type="text"
              list="governance-known-models"
              data-testid="governance-filter-model"
              value={modelFilter}
              onChange={(e) => setModelFilter(e.target.value)}
              placeholder={g.filterModelPlaceholder}
              className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-canvas)] px-3 py-1.5 text-xs text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:border-[var(--surface-border-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
            />
            <datalist id="governance-known-models">
              {knownModels.map((m) => (
                <option key={m} value={m} />
              ))}
            </datalist>
          </label>

          <label className="space-y-1">
            <span className="block text-[11px] font-medium text-[var(--ink-muted)]">
              {g.filterKeySourceLabel}
            </span>
            <select
              data-testid="governance-filter-key-source"
              value={keySourceFilter}
              onChange={(e) => setKeySourceFilter(e.target.value)}
              className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-canvas)] px-3 py-1.5 text-xs text-[var(--ink-primary)] focus:border-[var(--surface-border-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
            >
              <option value="">{g.filterKeySourceAll}</option>
              <option value="platform">{g.filterKeySourcePlatform}</option>
              <option value="byok">{g.filterKeySourceByok}</option>
            </select>
          </label>
        </div>
      </div>

      {usageError && (
        <InlineErrorAlert
          message={usageError.message}
          requestId={usageError.requestId}
          errorCode={usageError.code}
          retryLabel={t.common.retry}
          onRetry={() => void loadUsage()}
        />
      )}

      {/* 5 Core KPI Cards */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <div className="rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-4 shadow-2xs">
          <div className="flex items-center justify-between text-xs text-[var(--ink-muted)]">
            <span>{g.kpiTotalRequests}</span>
            <Activity className="h-4 w-4 text-[var(--role-primary)]" />
          </div>
          <p className="mt-2 text-2xl font-bold tabular-nums text-[var(--ink-primary)]">
            {formatTokenCount(summary?.totalRequests ?? 0)}
          </p>
          <p className="mt-1 text-[11px] text-[var(--ink-muted)]">
            {g.kpiSuccessFallbackSub
              .replace("{success}", formatTokenCount(summary?.successCount ?? 0))
              .replace("{fallback}", formatTokenCount(summary?.fallbackCount ?? 0))
              .replace("{error}", formatTokenCount(summary?.errorCount ?? 0))}
          </p>
        </div>

        <div className="rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-4 shadow-2xs">
          <div className="flex items-center justify-between text-xs text-[var(--ink-muted)]">
            <span>{g.kpiTotalTokens}</span>
            <Cpu className="h-4 w-4 text-[var(--role-primary)]" />
          </div>
          <p className="mt-2 text-2xl font-bold tabular-nums text-[var(--ink-primary)]">
            {formatTokenCount(summary?.totalTokens ?? 0)}
          </p>
          <p className="mt-1 text-[11px] text-[var(--ink-muted)]">
            {g.kpiPromptCompletionSub
              .replace("{prompt}", formatTokenCount(summary?.promptTokens ?? 0))
              .replace("{completion}", formatTokenCount(summary?.completionTokens ?? 0))}
          </p>
        </div>

        <div className="rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-4 shadow-2xs">
          <div className="flex items-center justify-between text-xs text-[var(--ink-muted)]">
            <span>{g.kpiPlatformVsByok}</span>
            <KeyRound className="h-4 w-4 text-[var(--role-primary)]" />
          </div>
          <p className="mt-2 text-lg font-bold tabular-nums text-[var(--ink-primary)]">
            {formatTokenCount(summary?.platformTokens ?? 0)}{" "}
            <span className="text-xs font-normal text-[var(--ink-muted)]">/</span>{" "}
            {formatTokenCount(summary?.byokTokens ?? 0)}
          </p>
          <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-muted)]">
            <div
              className="h-full bg-[var(--role-primary)]"
              style={{
                width: `${Math.min(100, Math.round((1 - (summary?.byokRatio ?? 0)) * 100))}%`,
              }}
            />
          </div>
          <p className="mt-1 text-[11px] text-[var(--ink-muted)]">
            {g.kpiByokShareLabel.replace("{ratio}", formatPercent(summary?.byokRatio ?? 0))}
          </p>
        </div>

        <div className="rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-4 shadow-2xs">
          <div className="flex items-center justify-between text-xs text-[var(--ink-muted)]">
            <span>{g.kpiErrorRate}</span>
            <ShieldCheck className="h-4 w-4 text-[var(--role-primary)]" />
          </div>
          <p
            className={`mt-2 text-2xl font-bold tabular-nums ${
              (summary?.errorRate ?? 0) >= 0.05
                ? "text-[var(--tone-danger-ink)]"
                : (summary?.errorRate ?? 0) >= 0.01
                  ? "text-[var(--tone-warning-ink)]"
                  : "text-[var(--ink-primary)]"
            }`}
          >
            {formatPercent(summary?.errorRate ?? 0)}
          </p>
          <p className="mt-1 text-[11px] text-[var(--ink-muted)]">
            {g.colErrors}: {formatTokenCount(summary?.errorCount ?? 0)}
          </p>
        </div>

        <div className="rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-4 shadow-2xs">
          <div className="flex items-center justify-between text-xs text-[var(--ink-muted)]">
            <span>{g.kpiP95Latency}</span>
            <Zap className="h-4 w-4 text-[var(--role-primary)]" />
          </div>
          <p className="mt-2 text-2xl font-bold tabular-nums text-[var(--ink-primary)]">
            {Math.round(summary?.p95LatencyMs ?? 0)}
            <span className="ml-1 text-xs font-medium text-[var(--ink-muted)]">ms</span>
          </p>
          <p className="mt-1 text-[11px] text-[var(--ink-muted)]">
            {g.kpiAvgLatencyTtftSub
              .replace("{avg}", String(Math.round(summary?.avgLatencyMs ?? 0)))
              .replace("{ttft}", String(Math.round(summary?.p95TtftMs ?? 0)))}
          </p>
        </div>
      </div>

      {/* Cost & Cache/Reasoning Token KPI Row */}
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        <div
          data-testid="governance-kpi-estimated-cost"
          className="rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-4 shadow-2xs"
        >
          <div className="flex items-center justify-between text-xs text-[var(--ink-muted)]">
            <span>{g.kpiEstimatedCost}</span>
            <Coins className="h-4 w-4 text-[var(--role-primary)]" />
          </div>
          <p className="mt-2 text-2xl font-bold tabular-nums text-[var(--ink-primary)]">
            {formatCostMicros(summary?.estimatedCostMicros)}
          </p>
          <p className="mt-1 text-[11px] text-[var(--ink-muted)]">
            {(summary?.estimatedCostMicros ?? 0) > 0
              ? g.kpiCostPlatformByokSub
                  .replace("{platform}", formatCostMicros(summary?.platformEstimatedCostMicros))
                  .replace("{byok}", formatCostMicros(summary?.byokEstimatedCostMicros))
              : g.kpiCostNoDataHint}
          </p>
        </div>

        <div
          data-testid="governance-kpi-cache-reasoning"
          className="rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-4 shadow-2xs"
        >
          <div className="flex items-center justify-between text-xs text-[var(--ink-muted)]">
            <span>{g.kpiCacheReasoning}</span>
            <Sparkles className="h-4 w-4 text-[var(--role-primary)]" />
          </div>
          <p className="mt-2 text-lg font-bold tabular-nums text-[var(--ink-primary)]">
            {formatTokenCount(summary?.cachedTokens ?? 0)}{" "}
            <span className="text-xs font-normal text-[var(--ink-muted)]">/</span>{" "}
            {formatTokenCount(summary?.reasoningTokens ?? 0)}
          </p>
          <p className="mt-1 text-[11px] text-[var(--ink-muted)]">
            {g.kpiCacheShareSub
              .replace("{cached}", formatTokenCount(summary?.cachedTokens ?? 0))
              .replace("{ratio}", formatPercent(summary?.cachedTokenRatio ?? 0))
              .replace("{creation}", formatTokenCount(summary?.cacheCreationTokens ?? 0))}
          </p>
          <p className="mt-0.5 text-[11px] text-[var(--ink-muted)]">
            {g.kpiReasoningShareSub
              .replace("{reasoning}", formatTokenCount(summary?.reasoningTokens ?? 0))
              .replace("{ratio}", formatPercent(summary?.reasoningTokenRatio ?? 0))}
          </p>
        </div>
      </div>

      {(summary?.unpricedRequests ?? 0) > 0 && (
        <div
          data-testid="governance-unpriced-models-notice"
          className="flex items-start gap-2 rounded-2xl border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] px-4 py-3 text-xs text-[var(--tone-warning-ink)]"
        >
          <Info className="mt-0.5 h-4 w-4 shrink-0" />
          <span>
            {g.unpricedModelsNotice
              .replace("{count}", formatTokenCount(summary?.unpricedRequests ?? 0))
              .replace("{models}", (summary?.unpricedModels ?? []).slice(0, 5).join(", "))}
          </span>
        </div>
      )}

      {/* Daily Trend & Dimensional Breakdown */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {/* Daily Trend */}
        <div className="rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-4 shadow-2xs">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <BarChart3 className="h-4 w-4 text-[var(--role-primary)]" />
              <h3 className="text-sm font-semibold text-[var(--ink-primary)]">
                {g.dailyTrendTitle}
              </h3>
            </div>
            <div className="flex items-center gap-3 text-[11px] text-[var(--ink-muted)]">
              <span className="inline-flex items-center gap-1">
                <span className="h-2.5 w-2.5 rounded-xs bg-[var(--role-primary)]" />
                {g.dailyTrendPlatformLegend}
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="h-2.5 w-2.5 rounded-xs bg-[var(--tone-success-ink)]" />
                {g.dailyTrendByokLegend}
              </span>
            </div>
          </div>

          {usageLoading && !usageReport ? (
            <div className="flex items-center justify-center gap-2 py-10 text-xs text-[var(--ink-muted)]">
              <Loader2 className="h-4 w-4 animate-spin" />
              <span>{t.common.loading}</span>
            </div>
          ) : dailyTrend.length === 0 ? (
            <EmptyState illustration="ai" title={g.dailyTrendEmpty} compact />
          ) : (
            <div className="space-y-2.5">
              {dailyTrend.map((point) => {
                const denom = maxDailyTokens > 0 ? maxDailyTokens : 1;
                const platformW = Math.round((point.platformTokens / denom) * 100);
                const byokW = Math.round((point.byokTokens / denom) * 100);
                return (
                  <div key={point.date} className="space-y-1">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-mono text-[11px] text-[var(--ink-secondary)]">
                        {point.date}
                      </span>
                      <span className="tabular-nums text-[11px] text-[var(--ink-muted)]">
                        {formatTokenCount(point.totalTokens)} tokens ·{" "}
                        {formatTokenCount(point.requests)} req
                        {(point.estimatedCostMicros ?? 0) > 0
                          ? ` · ${formatCostMicros(point.estimatedCostMicros)}`
                          : ""}
                        {point.errorCount > 0 ? ` · ${point.errorCount} err` : ""}
                      </span>
                    </div>
                    <div className="flex h-2.5 w-full overflow-hidden rounded-full bg-[var(--surface-muted)]">
                      {platformW > 0 && (
                        <div
                          className="h-full bg-[var(--role-primary)]"
                          style={{ width: `${platformW}%` }}
                          title={`${g.dailyTrendPlatformLegend}: ${formatTokenCount(point.platformTokens)}`}
                        />
                      )}
                      {byokW > 0 && (
                        <div
                          className="h-full bg-[var(--tone-success-ink)]"
                          style={{ width: `${byokW}%` }}
                          title={`${g.dailyTrendByokLegend}: ${formatTokenCount(point.byokTokens)}`}
                        />
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Dimensional Breakdown */}
        <div className="rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-4 shadow-2xs">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Layers className="h-4 w-4 text-[var(--role-primary)]" />
              <h3 className="text-sm font-semibold text-[var(--ink-primary)]">
                {g.breakdownTitle}
              </h3>
            </div>
            <div className="inline-flex rounded-xl border border-[var(--surface-border)] bg-[var(--surface-canvas)] p-0.5">
              {(
                [
                  ["endpoint", g.breakdownTabEndpoint],
                  ["model", g.breakdownTabModel],
                  ["role", g.breakdownTabRole],
                ] as const
              ).map(([tab, label]) => (
                <button
                  key={tab}
                  type="button"
                  data-testid={`governance-breakdown-tab-${tab}`}
                  onClick={() => setBreakdownTab(tab)}
                  className={`rounded-lg px-2.5 py-1 text-[11px] font-semibold transition ${
                    breakdownTab === tab
                      ? "bg-[var(--role-primary)] text-white"
                      : "text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {breakdownTab === "endpoint" && (
            (usageReport?.byEndpoint ?? []).length === 0 ? (
              <EmptyState illustration="ai" title={g.breakdownEmpty} compact />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-[var(--surface-border)] text-[11px] text-[var(--ink-muted)]">
                      <th className="py-2 pr-2 font-medium">{g.colEndpoint}</th>
                      <th className="px-2 py-2 text-right font-medium">{g.colRequests}</th>
                      <th className="px-2 py-2 text-right font-medium">{g.colErrors}</th>
                      <th className="px-2 py-2 text-right font-medium">{g.colTokens}</th>
                      <th className="py-2 pl-2 text-right font-medium">{g.colAvgLatency}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--surface-border)]">
                    {(usageReport?.byEndpoint ?? []).map((row) => (
                      <tr key={row.endpoint}>
                        <td className="py-2 pr-2 font-mono text-[11px] text-[var(--ink-primary)]">
                          {row.endpoint}
                        </td>
                        <td className="px-2 py-2 text-right tabular-nums text-[var(--ink-secondary)]">
                          {formatTokenCount(row.requests)}
                        </td>
                        <td className="px-2 py-2 text-right tabular-nums text-[var(--ink-secondary)]">
                          {formatTokenCount(row.errorCount)}
                        </td>
                        <td className="px-2 py-2 text-right tabular-nums font-medium text-[var(--ink-primary)]">
                          {formatTokenCount(row.totalTokens)}
                        </td>
                        <td className="py-2 pl-2 text-right tabular-nums text-[var(--ink-muted)]">
                          {Math.round(row.avgLatencyMs)} ms
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )
          )}

          {breakdownTab === "model" && (
            (usageReport?.byModel ?? []).length === 0 ? (
              <EmptyState illustration="ai" title={g.breakdownEmpty} compact />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-[var(--surface-border)] text-[11px] text-[var(--ink-muted)]">
                      <th className="py-2 pr-2 font-medium">{g.colModel}</th>
                      <th className="px-2 py-2 text-right font-medium">{g.colRequests}</th>
                      <th className="px-2 py-2 text-right font-medium">{g.colTokens}</th>
                      <th className="px-2 py-2 text-right font-medium">{g.colCachedTokens}</th>
                      <th className="px-2 py-2 text-right font-medium">{g.colReasoningTokens}</th>
                      <th className="py-2 pl-2 text-right font-medium">{g.colEstimatedCost}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--surface-border)]">
                    {(usageReport?.byModel ?? []).map((row) => (
                      <tr key={`${row.provider}:${row.model}`}>
                        <td className="py-2 pr-2 font-mono text-[11px] text-[var(--ink-primary)]">
                          <span>
                            {row.provider}/{row.model}
                          </span>
                          {row.errorCount > 0 && (
                            <span className="ml-1.5 text-[10px] text-[var(--tone-danger-ink)]">
                              ({row.errorCount} err)
                            </span>
                          )}
                        </td>
                        <td className="px-2 py-2 text-right tabular-nums text-[var(--ink-secondary)]">
                          {formatTokenCount(row.requests)}
                        </td>
                        <td className="px-2 py-2 text-right tabular-nums font-medium text-[var(--ink-primary)]">
                          {formatTokenCount(row.totalTokens)}
                        </td>
                        <td className="px-2 py-2 text-right tabular-nums text-[var(--ink-secondary)]">
                          {formatTokenCount(row.cachedTokens ?? 0)}
                        </td>
                        <td className="px-2 py-2 text-right tabular-nums text-[var(--ink-secondary)]">
                          {formatTokenCount(row.reasoningTokens ?? 0)}
                        </td>
                        <td className="py-2 pl-2 text-right tabular-nums font-medium text-[var(--ink-primary)]">
                          {row.pricingConfigured === false && row.provider !== "mock" ? (
                            <span className="inline-flex rounded-full bg-[var(--surface-muted)] px-2 py-0.5 text-[10px] font-medium text-[var(--ink-muted)]">
                              {g.unpricedModelBadge}
                            </span>
                          ) : (
                            formatCostMicros(row.estimatedCostMicros)
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )
          )}

          {breakdownTab === "role" && (
            (usageReport?.byRole ?? []).length === 0 ? (
              <EmptyState illustration="ai" title={g.breakdownEmpty} compact />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-[var(--surface-border)] text-[11px] text-[var(--ink-muted)]">
                      <th className="py-2 pr-2 font-medium">{g.colRole}</th>
                      <th className="px-2 py-2 text-right font-medium">{g.colRequests}</th>
                      <th className="px-2 py-2 text-right font-medium">{g.colErrors}</th>
                      <th className="py-2 pl-2 text-right font-medium">{g.colTokens}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--surface-border)]">
                    {(usageReport?.byRole ?? []).map((row) => (
                      <tr key={row.role}>
                        <td className="py-2 pr-2 font-medium text-[var(--ink-primary)]">
                          {roleLabel(row.role)}
                        </td>
                        <td className="px-2 py-2 text-right tabular-nums text-[var(--ink-secondary)]">
                          {formatTokenCount(row.requests)}
                        </td>
                        <td className="px-2 py-2 text-right tabular-nums text-[var(--ink-secondary)]">
                          {formatTokenCount(row.errorCount)}
                        </td>
                        <td className="py-2 pl-2 text-right tabular-nums font-medium text-[var(--ink-primary)]">
                          {formatTokenCount(row.totalTokens)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )
          )}
        </div>
      </div>

      {/* Role Quota Policies Management */}
      <div
        data-testid="governance-quotas-section"
        className="rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-5 shadow-2xs"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-[var(--ink-primary)]">
              {g.quotasSectionTitle}
            </h3>
            <p className="mt-1 text-xs leading-relaxed text-[var(--ink-muted)]">
              {g.quotasSectionDesc}
            </p>
          </div>
          <button
            type="button"
            data-testid="governance-quota-add-btn"
            onClick={() => openEditorForRole("*")}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--role-primary)] px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-[var(--role-primary-hover)]"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>{g.quotaAddOrEditBtn}</span>
          </button>
        </div>

        {quotasError && (
          <InlineErrorAlert
            message={quotasError.message}
            requestId={quotasError.requestId}
            errorCode={quotasError.code}
            retryLabel={t.common.retry}
            onRetry={() => void loadQuotas()}
            className="mt-3"
          />
        )}

        {quotaActionError && (
          <InlineErrorAlert
            message={quotaActionError.message}
            requestId={quotaActionError.requestId}
            errorCode={quotaActionError.code}
            onDismiss={() => setQuotaActionError(null)}
            dismissLabel={t.common.dismiss}
            className="mt-3"
          />
        )}

        {quotaNotice && (
          <div className="mt-3 flex items-center gap-2 rounded-xl border border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] px-3.5 py-2.5 text-xs font-medium text-[var(--tone-success-ink)]">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            <span>{quotaNotice}</span>
          </div>
        )}

        {/* Quota Policy Editor Form */}
        {editingForm && (
          <form
            data-testid="governance-quota-form"
            onSubmit={(e) => void handleSavePolicy(e)}
            className="mt-4 space-y-4 rounded-xl border border-[var(--role-border)] bg-[var(--surface-canvas)] p-4"
          >
            <div className="flex items-center justify-between">
              <h4 className="text-xs font-semibold text-[var(--ink-primary)]">
                {g.quotaFormTitle}
              </h4>
            </div>

            {formValidationError && (
              <div
                role="alert"
                data-testid="governance-quota-validation-error"
                className="rounded-xl border border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] px-3 py-2 text-xs text-[var(--tone-danger-ink)]"
              >
                {formValidationError}
              </div>
            )}

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <label className="space-y-1">
                <span className="block text-xs font-medium text-[var(--ink-primary)]">
                  {g.quotaFormRoleLabel}
                </span>
                <select
                  data-testid="governance-quota-role-select"
                  value={editingForm.role}
                  onChange={(e) => {
                    const nextRole = e.target.value as AIQuotaRole;
                    const existing = policyByRole.get(nextRole);
                    setFormValidationError(null);
                    setEditingForm({
                      role: nextRole,
                      dailyTokenLimit: existing ? String(existing.dailyTokenLimit) : "0",
                      rpmLimit: existing ? String(existing.rpmLimit) : "30",
                      maxConcurrent: existing ? String(existing.maxConcurrent) : "4",
                      enabled: existing ? existing.enabled : true,
                    });
                  }}
                  className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] px-3 py-2 text-xs text-[var(--ink-primary)] focus:border-[var(--surface-border-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
                >
                  {AI_QUOTA_ROLES.map((r) => (
                    <option key={r} value={r}>
                      {roleLabel(r)}
                    </option>
                  ))}
                </select>
              </label>

              <label className="space-y-1">
                <span className="block text-xs font-medium text-[var(--ink-primary)]">
                  {g.quotaFormDailyLimitLabel}
                </span>
                <input
                  type="number"
                  min={0}
                  step={1}
                  data-testid="governance-quota-daily-input"
                  value={editingForm.dailyTokenLimit}
                  onChange={(e) => {
                    setFormValidationError(null);
                    setEditingForm({ ...editingForm, dailyTokenLimit: e.target.value });
                  }}
                  className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] px-3 py-2 font-mono text-xs text-[var(--ink-primary)] focus:border-[var(--surface-border-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
                />
                <span className="block text-[11px] text-[var(--ink-muted)]">
                  {g.quotaFormDailyLimitHint}
                </span>
              </label>

              <label className="space-y-1">
                <span className="block text-xs font-medium text-[var(--ink-primary)]">
                  {g.quotaFormRpmLabel}
                </span>
                <input
                  type="number"
                  min={1}
                  max={10000}
                  step={1}
                  data-testid="governance-quota-rpm-input"
                  value={editingForm.rpmLimit}
                  onChange={(e) => {
                    setFormValidationError(null);
                    setEditingForm({ ...editingForm, rpmLimit: e.target.value });
                  }}
                  className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] px-3 py-2 font-mono text-xs text-[var(--ink-primary)] focus:border-[var(--surface-border-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
                />
                <span className="block text-[11px] text-[var(--ink-muted)]">
                  {g.quotaFormRpmHint}
                </span>
              </label>

              <label className="space-y-1">
                <span className="block text-xs font-medium text-[var(--ink-primary)]">
                  {g.quotaFormConcurrentLabel}
                </span>
                <input
                  type="number"
                  min={1}
                  max={500}
                  step={1}
                  data-testid="governance-quota-concurrent-input"
                  value={editingForm.maxConcurrent}
                  onChange={(e) => {
                    setFormValidationError(null);
                    setEditingForm({ ...editingForm, maxConcurrent: e.target.value });
                  }}
                  className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] px-3 py-2 font-mono text-xs text-[var(--ink-primary)] focus:border-[var(--surface-border-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
                />
                <span className="block text-[11px] text-[var(--ink-muted)]">
                  {g.quotaFormConcurrentHint}
                </span>
              </label>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-[var(--ink-primary)]">
                <input
                  type="checkbox"
                  data-testid="governance-quota-enabled-checkbox"
                  checked={editingForm.enabled}
                  onChange={(e) => setEditingForm({ ...editingForm, enabled: e.target.checked })}
                  className="h-4 w-4 rounded border-[var(--surface-border)] accent-[var(--role-primary)]"
                />
                <span>{g.quotaFormEnabledLabel}</span>
              </label>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setEditingForm(null);
                    setFormValidationError(null);
                  }}
                  className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] px-3.5 py-2 text-xs font-medium text-[var(--ink-secondary)] transition hover:bg-[var(--surface-hover)]"
                >
                  {g.quotaFormCancelBtn}
                </button>
                <button
                  type="submit"
                  data-testid="governance-quota-save-btn"
                  disabled={savingPolicy}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--role-primary)] px-4 py-2 text-xs font-semibold text-white transition hover:bg-[var(--role-primary-hover)] disabled:opacity-60"
                >
                  {savingPolicy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  <span>{savingPolicy ? g.quotaFormSavingBtn : g.quotaFormSaveBtn}</span>
                </button>
              </div>
            </div>
          </form>
        )}

        {/* Role Quota Policy Rows */}
        <div className="mt-4 divide-y divide-[var(--surface-border)] rounded-xl border border-[var(--surface-border)] bg-[var(--surface-canvas)]">
          {AI_QUOTA_ROLES.map((role) => {
            const policy = policyByRole.get(role);
            const isBusy = busyRole === role;
            return (
              <div
                key={role}
                data-testid={`governance-quota-row-${role === "*" ? "all" : role}`}
                className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
              >
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-semibold text-[var(--ink-primary)]">
                      {roleLabel(role)}
                    </span>
                    {policy ? (
                      <span
                        className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                          policy.enabled
                            ? "border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] text-[var(--tone-success-ink)]"
                            : "border-[var(--surface-border)] bg-[var(--surface-card)] text-[var(--ink-muted)]"
                        }`}
                      >
                        {policy.enabled ? g.quotaEnabledBadge : g.quotaDisabledBadge}
                      </span>
                    ) : (
                      <span className="text-[11px] text-[var(--ink-muted)]">
                        {g.quotaUnconfigured}
                      </span>
                    )}
                  </div>
                  {policy && (
                    <div className="flex flex-wrap items-center gap-4 text-xs text-[var(--ink-secondary)] tabular-nums">
                      <span>
                        {g.quotaFormDailyLimitLabel}:{" "}
                        <strong className="font-semibold text-[var(--ink-primary)]">
                          {policy.dailyTokenLimit === 0
                            ? g.quotaUnlimitedText
                            : formatTokenCount(policy.dailyTokenLimit)}
                        </strong>
                      </span>
                      <span>
                        RPM:{" "}
                        <strong className="font-semibold text-[var(--ink-primary)]">
                          {policy.rpmLimit}
                        </strong>
                      </span>
                      <span>
                        {g.quotaFormConcurrentLabel}:{" "}
                        <strong className="font-semibold text-[var(--ink-primary)]">
                          {policy.maxConcurrent}
                        </strong>
                      </span>
                    </div>
                  )}
                </div>

                <div className="flex shrink-0 flex-wrap items-center gap-2">
                  {policy && (
                    <button
                      type="button"
                      data-testid={`governance-quota-toggle-${role === "*" ? "all" : role}`}
                      disabled={isBusy}
                      aria-label={(policy.enabled
                        ? g.quotaToggleDisableAria
                        : g.quotaToggleEnableAria
                      ).replace("{role}", roleLabel(role))}
                      title={(policy.enabled
                        ? g.quotaToggleDisableAria
                        : g.quotaToggleEnableAria
                      ).replace("{role}", roleLabel(role))}
                      onClick={() => void handleTogglePolicyEnabled(policy)}
                      className="rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] px-2.5 py-1.5 text-[11px] font-medium text-[var(--ink-secondary)] transition hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] disabled:opacity-60"
                    >
                      {policy.enabled ? g.quotaDisableAction : g.quotaEnableAction}
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => openEditorForRole(role)}
                    className="inline-flex items-center gap-1 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] px-2.5 py-1.5 text-[11px] font-medium text-[var(--ink-primary)] transition hover:bg-[var(--surface-hover)] disabled:opacity-60"
                  >
                    <Pencil className="h-3 w-3" />
                    <span>{policy ? g.quotaEditBtn : g.quotaAddOrEditBtn}</span>
                  </button>
                  {policy && (
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleDeletePolicy(role)}
                      className="inline-flex items-center gap-1 rounded-lg border border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] px-2.5 py-1.5 text-[11px] font-medium text-[var(--tone-danger-ink)] transition hover:opacity-90 disabled:opacity-60"
                    >
                      <Trash2 className="h-3 w-3" />
                      <span>{g.quotaDeleteBtn}</span>
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
